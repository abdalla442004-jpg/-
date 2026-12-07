"""TikTok, YouTube, Facebook and Snapchat through the tool's own hidden browser.

This is a separate Chromium that ships with the tool (not your Chrome). Each
account gets its own browser profile, so it logs in once with username and
password and stays logged in. The steps for each site live in flows.json; if a
site changes its page, the steps can be fixed without touching the code
(Claude can do it with the set_flow tool).
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from contextlib import contextmanager
from datetime import datetime
from importlib import resources
from pathlib import Path
from typing import Any

from .. import db, media, paths, proxy
from .base import NeedsUserAction, Platform, Post, PublishError, PublishResult, wait_for_user

log = logging.getLogger(__name__)

USER_FLOWS_FILE = "flows.json"


# ---------------------------------------------------------------- flows
def default_flows() -> dict:
    return json.loads(resources.files("social_publisher").joinpath("flows.json").read_text("utf-8"))


def user_flows_path() -> Path:
    return paths.data_dir() / USER_FLOWS_FILE


def load_flows() -> dict:
    flows = default_flows()
    p = user_flows_path()
    if p.exists():
        try:
            overrides = json.loads(p.read_text("utf-8"))
            for platform, data in overrides.items():
                if isinstance(data, dict) and platform in flows:
                    merged = dict(flows[platform])
                    for k, v in data.items():
                        if k == "publish" and isinstance(v, dict):
                            merged["publish"] = {**flows[platform].get("publish", {}), **v}
                        else:
                            merged[k] = v
                    flows[platform] = merged
                else:
                    flows[platform] = data
        except json.JSONDecodeError as e:
            log.error("ignoring broken %s: %s", p, e)
    return flows


def save_user_flow(platform: str, flow: dict) -> None:
    p = user_flows_path()
    data = json.loads(p.read_text("utf-8")) if p.exists() else {}
    data[platform] = flow
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")


def reset_user_flow(platform: str) -> None:
    p = user_flows_path()
    if not p.exists():
        return
    data = json.loads(p.read_text("utf-8"))
    data.pop(platform, None)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")


# ---------------------------------------------------------------- runner
class FlowError(Exception):
    pass


def _as_list(sel: Any) -> list[str]:
    if sel is None:
        return []
    return [sel] if isinstance(sel, str) else list(sel)


class FlowRunner:
    """Runs a list of steps on a Playwright page."""

    def __init__(self, page, variables: dict[str, Any], default_timeout: float = 30):
        self.page = page
        self.vars = variables
        self.default_timeout = default_timeout
        self.captured: dict[str, str] = {}

    # -------------------------------------------------- helpers
    def _sub(self, value: Any) -> Any:
        if isinstance(value, str) and value.startswith("$"):
            return self.vars.get(value[1:], "")
        if isinstance(value, str):
            return re.sub(r"\{(\w+)\}", lambda m: str(self.vars.get(m.group(1), m.group(0))), value)
        return value

    def _locate(self, selectors: list[str], timeout: float, state: str = "visible"):
        """First selector that reaches `state` within timeout (shared across alternatives)."""
        if not selectors:
            raise FlowError("step without selector")
        deadline = time.monotonic() + timeout
        last_err: Exception | None = None
        while True:
            for sel in selectors:
                loc = self.page.locator(self._sub(sel)).first
                try:
                    loc.wait_for(state=state, timeout=500)
                    return loc
                except Exception as e:  # noqa: BLE001
                    last_err = e
            if time.monotonic() >= deadline:
                raise FlowError(f"مش لاقي العنصر: {selectors} ({last_err})")

    # -------------------------------------------------- steps
    def run(self, steps: list[dict]) -> None:
        for i, step in enumerate(steps):
            action = step.get("do")
            optional = step.get("optional", False)
            try:
                getattr(self, f"step_{action}")(step)
            except AttributeError as e:
                if not hasattr(self, f"step_{action}"):
                    raise FlowError(f"خطوة غير معروفة: {action}") from e
                raise
            except Exception as e:  # noqa: BLE001
                if optional:
                    log.debug("optional step %s (%s) skipped: %s", i, action, e)
                    continue
                raise FlowError(f"الخطوة رقم {i + 1} ({action}) فشلت: {e}") from e

    def _pause(self, seconds: float) -> None:
        # Must go through Playwright: time.sleep() would freeze its event loop,
        # so page.url and page state would never update while we wait.
        self.page.wait_for_timeout(seconds * 1000)

    def _timeout(self, step: dict) -> float:
        return float(step.get("timeout", self.default_timeout))

    def step_goto(self, step: dict) -> None:
        self.page.goto(self._sub(step["url"]), wait_until=step.get("wait_until", "domcontentloaded"),
                       timeout=self._timeout(step) * 1000)

    def step_click(self, step: dict) -> None:
        loc = self._locate(_as_list(step.get("selector")), self._timeout(step))
        loc.click(timeout=self._timeout(step) * 1000)

    def step_fill(self, step: dict) -> None:
        loc = self._locate(_as_list(step.get("selector")), self._timeout(step))
        loc.fill(str(self._sub(step.get("value", ""))))

    def step_type(self, step: dict) -> None:
        """For rich text editors (contenteditable): focus, clear, type."""
        loc = self._locate(_as_list(step.get("selector")), self._timeout(step))
        loc.click()
        if step.get("clear", True):
            self.page.keyboard.press("Control+A")
            self.page.keyboard.press("Delete")
        text = str(self._sub(step.get("value", "")))
        lines = text.split("\n")
        for n, line in enumerate(lines):
            if line:
                self.page.keyboard.insert_text(line)
            if n < len(lines) - 1:
                self.page.keyboard.press("Shift+Enter" if step.get("shift_enter", True) else "Enter")

    def step_upload(self, step: dict) -> None:
        files = self._sub(step.get("files", "$files"))
        if isinstance(files, (str, Path)):
            files = [files]
        files = [str(f) for f in files]
        if step.get("first_only"):
            files = files[:1]
        loc = self._locate(_as_list(step.get("selector", "input[type=file]")), self._timeout(step), state="attached")
        loc.set_input_files(files)

    def step_wait(self, step: dict) -> None:
        self._locate(_as_list(step.get("selector")), self._timeout(step), state=step.get("state", "visible"))

    def step_wait_hidden(self, step: dict) -> None:
        deadline = time.monotonic() + self._timeout(step)
        sels = _as_list(step.get("selector"))
        while time.monotonic() < deadline:
            if all(self.page.locator(self._sub(s)).count() == 0 or
                   not self.page.locator(self._sub(s)).first.is_visible() for s in sels):
                return
            self._pause(0.5)
        raise FlowError(f"العنصر لسه ظاهر: {sels}")

    def step_wait_enabled(self, step: dict) -> None:
        loc = self._locate(_as_list(step.get("selector")), self._timeout(step))
        deadline = time.monotonic() + self._timeout(step)
        while time.monotonic() < deadline:
            disabled = loc.is_disabled() or (loc.get_attribute("aria-disabled") == "true")
            if not disabled:
                return
            self._pause(0.5)
        raise FlowError(f"الزرار لسه مقفول: {step.get('selector')}")

    def step_wait_text(self, step: dict) -> None:
        texts = _as_list(step.get("text"))
        deadline = time.monotonic() + self._timeout(step)
        while time.monotonic() < deadline:
            body = self.page.locator("body").inner_text(timeout=5000)
            if any(t in body for t in texts):
                return
            self._pause(1)
        raise FlowError(f"النص مظهرش: {texts}")

    def step_wait_url(self, step: dict) -> None:
        wanted = _as_list(step.get("contains"))
        deadline = time.monotonic() + self._timeout(step)
        while time.monotonic() < deadline:
            if any(w in self.page.url for w in wanted):
                return
            self._pause(0.5)
        raise FlowError(f"الصفحة مرحتش على {wanted} (الحالية: {self.page.url})")

    def step_press(self, step: dict) -> None:
        self.page.keyboard.press(step["key"])

    def step_sleep(self, step: dict) -> None:
        self._pause(float(step.get("seconds", 1)))

    def step_capture(self, step: dict) -> None:
        name = step.get("as", "url")
        if step.get("selector"):
            loc = self._locate(_as_list(step["selector"]), self._timeout(step), state="attached")
            attr = step.get("attr")
            value = loc.get_attribute(attr) if attr else loc.inner_text()
        else:
            value = self.page.url
        if value:
            self.captured[name] = value.strip()

    def step_if_visible(self, step: dict) -> None:
        try:
            self._locate(_as_list(step.get("selector")), float(step.get("timeout", 3)),
                         state=step.get("state", "visible"))
        except FlowError:
            if step.get("else"):
                self.run(step["else"])
            return
        self.run(step.get("then", []))

    def step_repeat(self, step: dict) -> None:
        for _ in range(int(step.get("times", 1))):
            self.run(step.get("steps", []))


# ---------------------------------------------------------------- platform
class BrowserPlatform(Platform):
    def __init__(self, name: str, flows: dict | None = None, launcher=None):
        self.name = name
        self._flows_override = flows
        self._launcher = launcher  # tests inject a fake/browser launcher
        cfg = self.flow
        self.display_name = cfg.get("display_name", name)
        self.post_types = tuple(cfg.get("post_types", ("video",)))

    @property
    def flow(self) -> dict:
        flows = self._flows_override if self._flows_override is not None else load_flows()
        if self.name not in flows:
            raise PublishError(f"مفيش خطوات محفوظة لمنصة {self.name}", retryable=False)
        return flows[self.name]

    # -------------------------------------------------- browser
    def _profile_dir(self, account: dict) -> Path:
        return paths.browser_profiles_dir() / f"{self.name}_{account['id']}"

    @contextmanager
    def _browser(self, account: dict, headless: bool):
        if self._launcher:
            with self._launcher(account, headless) as page:
                yield page
            return
        from playwright.sync_api import sync_playwright

        cfg = proxy.load()
        with sync_playwright() as pw:
            ctx = pw.chromium.launch_persistent_context(
                str(self._profile_dir(account)),
                headless=headless,
                proxy=cfg.playwright() if cfg else None,
                locale="ar-SA",
                timezone_id="Asia/Riyadh",
                viewport={"width": 1366, "height": 900},
                accept_downloads=False,
                executable_path=os.environ.get("SOCIAL_PUBLISHER_CHROMIUM") or None,
            )
            ctx.set_default_timeout(30_000)
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            try:
                yield page
            finally:
                ctx.close()

    def _screenshot(self, page, tag: str) -> str | None:
        try:
            p = paths.screenshots_dir() / f"{self.name}_{tag}_{datetime.now():%Y%m%d_%H%M%S}.png"
            page.screenshot(path=str(p), full_page=False)
            return str(p)
        except Exception:  # noqa: BLE001
            return None

    def _vars(self, account: dict, post: Post | None = None) -> dict:
        v: dict[str, Any] = {"username": account["username"]}
        if post is not None:
            title = post.title or (post.caption.strip().split("\n")[0] if post.caption else "")
            v.update(
                caption=post.caption,
                title=title[:100],
                files=[str(f) for f in post.files],
                file=str(post.files[0]) if post.files else "",
            )
        return v

    # -------------------------------------------------- login
    def _is_logged_in(self, page, navigate: bool = True) -> bool:
        check = self.flow.get("logged_in", {})
        if navigate and check.get("url"):
            try:
                page.goto(check["url"], wait_until="domcontentloaded", timeout=45_000)
            except Exception:  # noqa: BLE001
                return False
        cookie = check.get("cookie")
        if cookie:
            names = {c["name"] for c in page.context.cookies()}
            if cookie not in names:
                return False
        for bad in _as_list(check.get("not_url_contains")):
            if bad in page.url:
                return False
        sels = _as_list(check.get("selector"))
        if sels:
            runner = FlowRunner(page, {})
            try:
                runner._locate(sels, float(check.get("timeout", 15)), state="attached")
            except FlowError:
                return False
        return True

    def login(self, account: dict, interactive: bool = True) -> str:
        account_vars = {**self._vars(account), "password": db.get_account_password(account["id"])}
        steps = self.flow.get("login", [])
        # 1) try silently (hidden browser)
        with self._browser(account, headless=True) as page:
            if self._is_logged_in(page):
                return f"{self.display_name}: الحساب مسجّل دخول بالفعل"
            try:
                FlowRunner(page, account_vars).run(steps)
                page.wait_for_timeout(3000)
            except Exception as e:  # noqa: BLE001
                log.info("silent login failed for %s: %s", self.name, e)
            if self._is_logged_in(page):
                return f"{self.display_name}: تم تسجيل الدخول"
            shot = self._screenshot(page, "login")
        if not interactive:
            raise NeedsUserAction(
                f"{self.display_name}: تسجيل الدخول محتاج تأكيد منك. استخدم login_account.", screenshot=shot
            )
        # 2) visible window: the tool fills username/password, the user finishes any code/captcha
        with self._browser(account, headless=False) as page:
            try:
                FlowRunner(page, account_vars).run(steps)
            except Exception as e:  # noqa: BLE001
                log.info("prefill in visible window incomplete: %s", e)
            ok = wait_for_user(
                account["id"],
                f"{self.display_name}: فتحت نافذة تسجيل الدخول لحساب {account['username']} على جهازك. "
                "لو طلب كود أو كابتشا كمّلهم في النافذة. ولما تخلص ابعت أي رد (مثلاً: خلصت).",
                done=lambda: self._is_logged_in(page, navigate=False),
                timeout=900,
                sleep=lambda sec: page.wait_for_timeout(sec * 1000),
            )
            if not ok:
                ok = self._is_logged_in(page)
            if not ok:
                raise NeedsUserAction(
                    f"{self.display_name}: تسجيل الدخول ماكملش.", screenshot=self._screenshot(page, "login")
                )
        return f"{self.display_name}: تم تسجيل الدخول وحفظ الجلسة"

    # -------------------------------------------------- publish
    def normalize_type(self, post_type: str, files: list[Path]) -> str:
        t = (post_type or "auto").lower()
        kinds = {media.kind(f) for f in files}
        if t in ("auto", ""):
            if "video" in kinds:
                t = "video"
            elif len(files) > 1:
                t = "carousel"
            else:
                t = "photo"
        t = {"reel": "video", "short": "video", "shorts": "video", "clip": "video", "spotlight": "video",
             "image": "photo", "album": "carousel"}.get(t, t)
        if t not in self.post_types:
            if t == "carousel" and "photo" in self.post_types:
                t = "photo"
            else:
                raise PublishError(f"{self.display_name} مش بيدعم نوع '{post_type}'", retryable=False)
        return t

    def publish(self, account: dict, post: Post) -> PublishResult:
        t = self.normalize_type(post.post_type, post.files)
        flows = self.flow.get("publish", {})
        alias = self.flow.get("publish_aliases", {}).get(t)
        steps = flows.get(t) or (flows.get(alias) if alias else None) or flows.get("default")
        if not steps:
            raise PublishError(f"{self.display_name}: مفيش خطوات نشر لنوع '{t}'", retryable=False)
        variables = self._vars(account, post)
        with self._browser(account, headless=True) as page:
            if not self._is_logged_in(page):
                # one silent attempt with the saved password
                try:
                    FlowRunner(page, {**variables, "password": db.get_account_password(account["id"])}).run(
                        self.flow.get("login", [])
                    )
                    page.wait_for_timeout(3000)
                except Exception:  # noqa: BLE001
                    pass
                if not self._is_logged_in(page):
                    raise NeedsUserAction(
                        f"{self.display_name}: الحساب {account['username']} محتاج تسجيل دخول. "
                        "استخدم login_account وبعدين retry_post.",
                        screenshot=self._screenshot(page, "not_logged_in"),
                    )
            runner = FlowRunner(page, variables, default_timeout=float(self.flow.get("timeout", 60)))
            try:
                runner.run(steps)
            except FlowError as e:
                raise PublishError(
                    f"{self.display_name}: {e}", retryable=True, screenshot=self._screenshot(page, "publish")
                ) from e
            url = runner.captured.get("url")
            if url and url.startswith("/"):
                url = self.flow.get("base_url", "").rstrip("/") + url
            if not url and self.flow.get("profile_url"):
                url = self.flow["profile_url"].format(username=account["username"])
            return PublishResult(url=url, note=self.flow.get("note"))
