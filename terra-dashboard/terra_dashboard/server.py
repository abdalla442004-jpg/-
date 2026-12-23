"""The local web server. It listens on this computer only, and answers only the
dashboard's own page.

Three checks keep other web pages out: the address asked for must be this
computer's, a change must come from the dashboard's own origin, and every data
call must carry a key that only the dashboard's page was given.
"""

from __future__ import annotations

import hmac
import json
import logging
import mimetypes
import re
import secrets
import socket
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import __version__, assistant, control, db, importer, paths, reports, sync, tools, views, waiting
from .connectors import (
    chatgpt, claude, ga4, google_ads, google_auth, search_console, signin, store, tiktok, tiktok_auth,
)
from .net import ApiError
from .profit import AD_SERVICES, accounts_read
from .sync import keeper

log = logging.getLogger("terra.server")
SIGNATURE = "terra-dashboard"
MAX_BODY = 60 * 1024 * 1024
UNSEEN = 130  # seconds without a word from the page after which none is open; a hidden one speaks once a minute
TYPES = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ico": "image/x-icon", ".png": "image/png",
}
POLICY = (
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; "
    "img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
)
_page_key = secrets.token_urlsafe(32)
_page_seen = 0.0


def home_address() -> str:
    return f"http://{paths.HOST}:{paths.PORT}/"


# ------------------------------------------------------------ what can be asked


def _connect_store(body: dict) -> dict:
    found = store.connect(str(body.get("key", "")))
    keeper.refresh(["store"])
    return found


def _begin(body: dict) -> dict:
    """The address of the sign-in page of one service. `other` asks for another email."""
    service = str(body.get("service"))
    if service == "tiktok":
        return {"url": tiktok_auth.begin(home_address() + "tiktok")}
    if service == "chatgpt":
        return {"url": chatgpt.begin(home_address() + "chatgpt", str(body.get("account") or ""), bool(body.get("consent")))}
    return {"url": google_auth.begin(service, home_address(), other=bool(body.get("other")))}


def _disconnect(body: dict) -> dict:
    name = str(body.get("service"))
    if name == "chatgpt":
        return {"ok": True, "confirmed": chatgpt.disconnect(str(body.get("account") or ""))}
    if name == "claude":
        claude.cut()
        return {"ok": True}
    if name in google_auth.SCOPES:
        google_auth.disconnect(name)
    elif name in ("store", "tiktok"):
        {"store": store, "tiktok": tiktok_auth}[name].disconnect()
    else:
        raise ApiError("طلب غير معروف.", code="bad_request")
    db.set_setting(f"problem:{name}", None)
    return {"ok": True}


def _accounts(query: dict) -> dict:
    """The ad accounts one sign-in can open, and those with saved numbers that none
    can (`closed`): they came from an earlier sign-in or a file. An account that was
    never asked about is ticked, so its spending is not left out unnoticed. What
    another email reads already is only named (`elsewhere`), never offered twice."""
    service = query.get("service")
    if service not in AD_SERVICES:
        raise ApiError("طلب غير معروف.", code="bad_request")
    platform = AD_SERVICES[service]
    found = tiktok.accounts() if service == "tiktok" else google_ads.accounts(service)
    taken = {item["id"] for item in control.accounts(platform) if item["sign_in"] != service}
    held = {item["id"]: item for item in db.rows(
        "SELECT * FROM ad_accounts WHERE platform=? AND id<>'' ORDER BY name", platform)}
    options = [{**item, "on": bool(held.get(item["id"], {}).get("enabled", 1)), "known": item["id"] in held, "closed": False}
               for item in found if item["id"] not in taken]
    now = {item["id"] for item in options} | taken
    return {"options": options + [
        {**item, "on": bool(item["enabled"]), "known": item["access"] == "closed", "closed": True}
        for item in held.values() if item["id"] not in now
        and db.row("SELECT 1 FROM ad_daily WHERE platform=? AND account_id=? LIMIT 1", platform, item["id"])],
        "elsewhere": [item["name"] for item in found if item["id"] in taken]}


def _accounts_choose(body: dict) -> dict:
    service = str(body.get("service", ""))
    views.choose_accounts(service, body.get("accounts"))
    keeper.refresh([service, "fx"])
    return {"ok": True}


# Where Google's other services keep the owner's choice, and what there is to choose from.
GOOGLE = {
    "analytics": ("ga_property", ga4.properties), "search": ("search_site", search_console.sites),
}
CHOICE = re.compile(r"\d{1,25}|(?:sc-domain:|https?://)[^\s?#]{1,250}")


def _google_options(query: dict) -> dict:
    service = query.get("service")
    if service not in GOOGLE:
        raise ApiError("طلب غير معروف.", code="bad_request")
    setting, read = GOOGLE[service]
    return {"options": read(), "chosen": db.setting(setting)}


def _google_choose(body: dict) -> dict:
    service, choice = body.get("service"), body.get("choice")
    if service not in GOOGLE:
        raise ApiError("طلب غير معروف.", code="bad_request")
    if not isinstance(choice, dict) or not CHOICE.fullmatch(str(choice.get("id", ""))):
        raise ApiError("اختار من القايمة.", code="bad_request")
    db.set_setting(GOOGLE[service][0], {"id": str(choice["id"]), "name": str(choice.get("name", ""))[:120]})
    keeper.refresh([service])
    return {"ok": True}


def _settle(body: dict) -> dict:
    """Right after a sign-in: whatever leaves no choice is chosen without a
    question. Says whether that was enough, the owner has to choose, or the
    service could not be read."""
    service = str(body.get("service"))
    if service != "tiktok" and service not in google_auth.SCOPES:
        raise ApiError("طلب غير معروف.", code="bad_request")
    db.set_setting(f"problem:{service}", None)
    try:
        settled = (_settle_accounts if service in AD_SERVICES else _settle_one)(service)
    except ApiError as error:
        log.warning("%s after the sign-in: %s (%s)", service, error.message, error.detail)
        db.save_problem(service, error.message, error.code, error.detail)
        return {"result": "failed"}
    return {"result": "done" if settled else "ask"}


def _settle_accounts(service: str) -> bool:
    found = _accounts({"service": service})
    options = found["options"]
    mine = {item["id"] for item in options if not item["closed"]}
    with db.writing() as connection:  # what this sign-in cannot open is not read until the owner says so
        connection.executemany("UPDATE ad_accounts SET access='' WHERE platform=? AND id=?", [
            (AD_SERVICES[service], item["id"]) for item in accounts_read(service) if item["id"] not in mine])
    if not mine and found["elsewhere"]:
        raise ApiError(f"حسابات الإيميل ده مربوطة بالفعل من إيميل تاني: {'، '.join(found['elsewhere'][:3])}. "
                       "ادخل بالإيميل اللي بيفتح الحساب التاني.", code="empty")
    if not mine:
        raise ApiError("الحساب اللي دخلت بيه مفيهوش حسابات إعلانات. ادخل بالحساب اللي بتفتح بيه الإعلانات.", code="empty")
    if len(options) == 1:
        options[0]["on"] = True
    elif not all(item["known"] for item in options) or not any(item["on"] for item in options if not item["closed"]):
        return False
    _accounts_choose({"service": service, "accounts": options})
    return True


def _settle_one(service: str) -> bool:
    found = _google_options({"service": service})
    options, held = found["options"], (found["chosen"] or {}).get("id")
    if not options:
        raise ApiError("مفيش حسابات للإيميل اللي دخلت بيه. ادخل بالإيميل اللي بتفتح بيه الخدمة دي.", code="empty")
    choice = next((item for item in options if item["id"] == held), None) or next(
        (item for item in options if item.get("own") or len(options) == 1), None)
    if not choice:
        db.set_setting(GOOGLE[service][0], None)  # what was chosen belongs to an email that left
        return False
    _google_choose({"service": service, "choice": choice})
    return True


def _google_look(body: dict) -> dict:
    found = google_auth.look(max(float(body.get("since") or 0) / 1000, time.time() - 30 * 86400))
    return {"found": bool(found), **(found or {})}


def _sync(body: dict) -> dict:
    sources = body.get("sources")
    return {"started": keeper.refresh(sources if isinstance(sources, list) else None)}


def _import_commit(body: dict) -> dict:
    done = importer.commit(str(body.get("token", "")), body.get("mapping") or {}, str(body.get("platform", "")),
                           str(body.get("currency", "")))
    if "campaigns" in done:
        keeper.refresh(["fx"])
    return done


def _settings(body: dict) -> dict:
    views.save_settings(body)
    if "fx_manual" in body:
        keeper.refresh(["fx"])
    return {"ok": True}


def _state(query: dict) -> dict:
    global _page_seen
    _page_seen = time.time()
    return {**views.state(), "waiting": waiting.waiting()}


def _show_page() -> None:
    """Opens the dashboard's page if none is open, because a change waits there for the owner."""
    global _page_seen
    if time.time() - _page_seen > UNSEEN:
        _page_seen = time.time()
        threading.Thread(target=webbrowser.open, args=(home_address(),), name="browser", daemon=True).start()


def _apply(body: dict) -> dict:
    return control.apply(str(body.get("token", "")))


def _then(action):
    """An action that has nothing to report but that it was done."""
    def run(body: dict) -> dict:
        action(body)
        return {"ok": True}
    return run


READ = {
    "state": _state,
    "overview": views.overview,
    "ads": views.ads,
    "campaign": views.campaign,
    "products": views.products,
    "expenses": views.expenses,
    "visitors": views.visitors,
    "search": views.search,
    "single": views.single,
    "statement": lambda query: views.statement(views.util.month_of(views.util.today()), 6),
    "reports": lambda query: reports.available(),
    "settings": lambda query: {**views.settings(), "chatgpt": chatgpt.about(), "claude": claude.about()},
    "assistant": lambda query: assistant.page(),
    "assistant/models": lambda query: assistant.models(),
    "changes": lambda query: {"changes": control.history(200)},
    "diagnostics": lambda query: {"text": sync.problem_report()},
    "google/options": _google_options,
    "accounts": _accounts,
}
WRITE = {
    "sync": _sync,
    "store/connect": _connect_store,
    "begin": _begin,
    "disconnect": _disconnect,
    "google/client": lambda body: google_auth.save_client(str(body.get("text", ""))),
    "google/look": _google_look,
    "google/choose": _google_choose,
    "settle": _settle,
    "accounts": _accounts_choose,
    "costs": _then(views.save_cost),
    "costs/drop": _then(views.drop_cost),
    "expenses": _then(views.save_expense),
    "expenses/drop": _then(views.drop_expense),
    "settings": _settings,
    "import/commit": _import_commit,
    "control/preview": control.preview,
    "control/apply": _apply,
    "changes/confirm": lambda body: waiting.confirm(str(body.get("id"))),
    "changes/cancel": lambda body: waiting.cancel(str(body.get("id"))),
    "assistant/ask": _then(lambda body: assistant.ask(str(body.get("question") or ""))),
    "assistant/stop": _then(lambda body: assistant.stop()),
    "assistant/new": _then(lambda body: assistant.clear()),
    "assistant/model": _then(lambda body: assistant.choose(str(body.get("model")))),
    "assistant/welcomed": _then(lambda body: db.set_setting("assistant_welcomed", True)),
    "chatgpt/use": _then(lambda body: chatgpt.use(str(body.get("account")))),
    "chatgpt/forget": _then(lambda body: chatgpt.forget(str(body.get("account")))),
    "claude/link": lambda body: claude.link(home_address()),
    "reports/make": lambda body: reports.make(str(body.get("month", ""))),
    "reports/folder": lambda body: {"opened": reports.open_folder()},
}


BACK = {"/": google_auth, "/tiktok": tiktok_auth, "/chatgpt": chatgpt}  # where each sign-in returns


# ------------------------------------------------------------ serving


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "TerraDashboard"
    sys_version = ""
    timeout = 120

    def log_message(self, pattern, *args):
        log.debug(pattern, *args)

    # Every answer carries the same protective headers.
    def _send(self, status: int, content: bytes, kind: str, extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Content-Security-Policy", POLICY)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        extra = {"Cache-Control": "no-store", **(extra or {})}
        for name, value in extra.items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)

    def _json(self, status: int, content) -> None:
        self._send(status, json.dumps(content, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _refuse(self, status: int = 403) -> None:
        self.close_connection = True
        self._json(status, {"error": {"message": "الطلب ده مش من اللوحة.", "code": "refused"}})

    def _own_host(self) -> bool:
        port = self.server.server_port
        return self.headers.get("Host", "") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def _own_page(self) -> bool:
        """The key alone proves it, and the browser's own headers must agree."""
        port = self.server.server_port
        origin = self.headers.get("Origin")
        if origin is not None and origin not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
            return False
        if self.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "none"):
            return False
        return hmac.compare_digest(self.headers.get("X-Terra-Key", ""), _page_key)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self._own_host():
            return self._refuse()
        split = urllib.parse.urlsplit(self.path)
        query = {key: values[0] for key, values in urllib.parse.parse_qs(split.query).items()}
        path = split.path
        if path == "/health":
            return self._json(200, {"app": SIGNATURE, "version": __version__})
        if path.startswith("/api/"):
            return self._api(READ, path[5:], query)
        if path in BACK and ("code" in query or "error" in query):
            return self._signed_in(BACK[path], query)
        if path == "/":
            return self._page()
        return self._file(path)

    def do_POST(self):
        if not self._own_host():
            return self._refuse()
        split = urllib.parse.urlsplit(self.path)
        if split.path.startswith("/bridge/"):
            return self._bridge(split.path[8:])
        if not split.path.startswith("/api/"):
            return self._refuse(404)
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self._refuse(400)
        if not self._own_page():
            return self._refuse()
        if length < 0 or length > MAX_BODY:
            self.close_connection = True
            return self._json(413, {"error": {"message": "الملف كبير زيادة. قسّمه على فترات أصغر.", "code": "too_large"}})
        raw = self.rfile.read(length)
        name = split.path[5:]
        if name == "import/preview":
            query = urllib.parse.parse_qs(split.query)
            kind = "costs" if query.get("kind") == ["costs"] else "ads"
            return self._api({name: lambda _: importer.preview(raw, kind)}, name, None)
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except (ValueError, UnicodeDecodeError):
            return self._refuse(400)
        if not isinstance(body, dict):
            return self._refuse(400)
        return self._api(WRITE, name, body)

    def _api(self, table: dict, name: str, argument) -> None:
        if not self._own_page():
            return self._refuse()
        if name.startswith("reports/file/") and table is READ:
            return self._report(urllib.parse.unquote(name[len("reports/file/"):]))
        action = table.get(name)
        if action is None:
            return self._json(404, {"error": {"message": "الطلب ده مش موجود في النسخة دي.", "code": "not_found"}})
        try:
            self._json(200, action(argument))
        except ApiError as error:
            self._json(422, {"error": {"message": error.message, "code": error.code}})
        except (BrokenPipeError, ConnectionError):
            raise
        except Exception:
            log.exception("%s failed", name)
            self._json(500, {"error": {"message": "حصلت مشكلة غير متوقعة. ابعت تقرير المشكلة من الإعدادات.", "code": "unexpected"}})

    def _bridge(self, name: str) -> None:
        """The Claude app's way in: it reads, and it prepares changes that wait on the
        page. It carries its own word, and a browser is never let through here."""
        foreign = any(self.headers.get(header) for header in ("Origin", "Sec-Fetch-Site", "Sec-Fetch-Mode"))
        if foreign or name not in ("tools", "call") or not claude.allowed(self.headers.get("X-Terra-Link", "")):
            return self._refuse()
        try:
            body = json.loads(self.rfile.read(min(max(int(self.headers.get("Content-Length") or 0), 0), 1_000_000)).decode("utf-8") or "{}")
            asked, arguments = str(body.get("name")), body.get("arguments")
        except (ValueError, AttributeError):
            return self._refuse(400)
        claude.used()
        if name == "tools":
            return self._json(200, {"tools": tools.listed(), "instructions": tools.guide()})
        ok, text = tools.run(asked, arguments, "claude")
        if ok and tools.prepares(asked):
            _show_page()
        self._json(200, {"ok": ok, "text": text})

    def _signed_in(self, auth, query: dict) -> None:
        """The service sends the browser back here after the owner agrees. `same`
        says the email was linked already, in another place than the one asked for."""
        result, asked = "ok", signin.whose(query.get("state", ""))
        service = {tiktok_auth: "tiktok", chatgpt: "chatgpt"}.get(auth) or (asked if asked in google_auth.SCOPES else "google")
        more = (query.get("client_id", ""), query.get("iss", "")) if auth is chatgpt else ()
        try:
            kept = auth.finish(query.get("state", ""), query.get("code", ""), query.get("error", ""), *more)
            if kept != service:
                service, result = kept, "same"
        except ApiError as error:
            log.warning("%s sign-in: %s (%s)", service, error.message, error.detail)
            signin.failed(service, error.message)
            result = "failed"
        place = "assistant?" if auth is chatgpt else f"settings?section={service}&"
        self._send(302, b"", "text/plain", {"Location": f"/#/{place}signed={result}"})

    def _page(self) -> None:
        text = (paths.WEB_DIR / "index.html").read_text(encoding="utf-8")
        text = text.replace("{{key}}", _page_key).replace("{{version}}", __version__)
        self._send(200, text.encode("utf-8"), TYPES[".html"])

    def _file(self, path: str) -> None:
        root = paths.WEB_DIR.resolve()
        target = (root / urllib.parse.unquote(path).lstrip("/")).resolve()
        if root not in target.parents or not target.is_file() or target.name == "index.html":
            return self._json(404, {"error": {"message": "مش موجود.", "code": "not_found"}})
        kind = TYPES.get(target.suffix) or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        # Fonts never change; code must be fresh after an update.
        keep = "max-age=31536000, immutable" if target.suffix == ".woff2" else "no-cache"
        self._send(200, target.read_bytes(), kind, {"Cache-Control": keep})

    def _report(self, name: str) -> None:
        found = reports.find(name)
        if found is None:
            return self._json(404, {"error": {"message": "التقرير ده مش موجود. اعمله تاني.", "code": "gone"}})
        self._send(200, Path(found).read_bytes(), "application/pdf")


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows a reusable address would let a second copy share the port.
    allow_reuse_address = not paths.is_windows()

    def server_bind(self):
        exclusive = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
        if exclusive is not None:
            self.socket.setsockopt(socket.SOL_SOCKET, exclusive, 1)
        super().server_bind()

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            db.close()

    def handle_error(self, request, client_address):
        log.debug("a connection ended early", exc_info=True)


def create(port: int | None = None) -> Server:
    return Server((paths.HOST, paths.PORT if port is None else port), Handler)
