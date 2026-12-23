"""Keeps the numbers fresh in the background, each service on its own.

A service that fails never stops the others, and its last good numbers stay.
"""

from __future__ import annotations

import logging
import platform as machine
import re
import threading
import time
from functools import partial

from . import __version__, db, util, vault
from .connectors import fx, ga4, google_ads, google_auth, merchant, search_console, store, tiktok, tiktok_auth
from .net import ApiError
from .profit import AD_SERVICES, accounts_read

log = logging.getLogger("terra.sync")
EVERY_MINUTES = 30
TICK_SECONDS = 20
RETRY_SECONDS = 60


def _rate_is_read() -> bool:
    return not (db.setting("fx_manual") or {}).get("EGP")  # a rate written by hand needs no list


def _google(service: str, read, chosen) -> tuple:
    """Each of Google's services waits for its own sign-in and its own choice."""
    return google_auth.NAMES[service], read, lambda: google_auth.connected(service) and bool(chosen())


# What is refreshed: its name, how it is read, and whether it is ready to be.
SOURCES = {
    "store": ("المتجر", store.sync, store.connected),
    "tiktok": ("تيك توك", tiktok.sync, lambda: tiktok_auth.connected() and bool(accounts_read("tiktok"))),
    **{service: _google(service, partial(google_ads.sync, service=service), partial(accounts_read, service))
       for service in google_auth.ADS},
    "analytics": _google("analytics", ga4.sync, lambda: db.setting("ga_property")),
    "search": _google("search", search_console.sync, lambda: db.setting("search_site")),
    "merchant": _google("merchant", merchant.sync, lambda: db.setting("merchant_account")),
    "fx": ("سعر الصرف", fx.sync, _rate_is_read),
}


class Keeper:
    """Runs each service in its own thread, never two runs of the same one."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.running: dict[str, dict] = {}
        self.wake = threading.Event()
        self.stopping = False
        self.last = self.tried = 0.0
        self.pause = RETRY_SECONDS
        self.after = lambda source: None

    def start(self) -> None:
        threading.Thread(target=self._loop, name="keeper", daemon=True).start()

    def stop(self) -> None:
        self.stopping = True
        self.wake.set()

    def _loop(self) -> None:
        while not self.stopping:
            try:
                due = self._due(time.time())
                if due:
                    self.refresh(due)
            except Exception:
                log.exception("the refresh could not start")
            self.wake.wait(TICK_SECONDS)

    def _due(self, now: float) -> list[str]:
        """What to refresh at this moment: everything, only what had no internet, or nothing.

        The clock on the wall is what counts: a computer that slept is brought up
        to date once it wakes. One that started before its internet did tries
        again after a minute, then after longer and longer pauses."""
        every = max(10, util.num(db.setting("sync_minutes"), EVERY_MINUTES)) * 60
        if not 0 <= now - self.last < every:
            self.last, self.tried, self.pause = now, now, RETRY_SECONDS
            return list(SOURCES)
        offline = [source for source in SOURCES if (db.setting(f"problem:{source}") or {}).get("code") == "offline"]
        if not offline or now - self.tried < self.pause:
            return []
        self.tried, self.pause = now, min(self.pause * 2, every)
        return offline

    def refresh(self, sources: list[str] | None = None) -> list[str]:
        """Starts the connected services that are not already running."""
        started = []
        for source in sources or SOURCES:
            if source not in SOURCES or not SOURCES[source][2]():
                continue
            with self.lock:
                if source in self.running:
                    continue
                self.running[source] = {"text": "بنبدأ", "share": None, "since": util.now_iso()}
            started.append(source)
            threading.Thread(target=self._run, args=(source,), name=f"sync-{source}", daemon=True).start()
        return started

    def _run(self, source: str) -> None:
        began = util.now_iso()

        def progress(text: str, share: float | None = None) -> None:
            with self.lock:
                if source in self.running:
                    self.running[source].update(text=text, share=share)

        try:
            message = SOURCES[source][1](progress)
            db.log_sync(source, began, True, message)
            db.set_setting(f"problem:{source}", None)
        except ApiError as error:
            log.warning("%s: %s (%s)", source, error.message, error.detail)
            db.log_sync(source, began, False, error.message)
            db.save_problem(source, error.message, error.code, error.detail)
        except Exception as error:
            log.exception("%s failed", source)
            db.log_sync(source, began, False, "حصلت مشكلة غير متوقعة.")
            db.save_problem(source, "حصلت مشكلة غير متوقعة. ابعت تقرير المشكلة من الإعدادات.", "unexpected",
                            f"{type(error).__name__}: {error}"[:300])
        finally:
            with self.lock:
                self.running.pop(source, None)
            try:
                if source in AD_SERVICES and fx.days_missing():
                    self.refresh(["fx"])
                self.after(source)
            except Exception:
                log.exception("the step after %s failed", source)
            db.close()

    def wait(self, timeout: float = 60) -> bool:
        """Waits for the current runs to end (used when testing)."""
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            with self.lock:
                if not self.running:
                    return True
            time.sleep(0.05)
        return False

    def status(self) -> dict:
        with self.lock:
            running = {source: dict(item) for source, item in self.running.items()}
        result = {}
        for source, (name, _, ready) in SOURCES.items():
            last = db.row("SELECT finished_at, ok, message FROM sync_log WHERE source=? ORDER BY id DESC LIMIT 1", source)
            good = db.value("SELECT finished_at FROM sync_log WHERE source=? AND ok=1 ORDER BY id DESC LIMIT 1", source)
            problem = db.setting(f"problem:{source}")
            result[source] = {
                "name": name, "ready": bool(ready()), "running": running.get(source), "last_good": good,
                "message": last["message"] if last else "",
                "problem": {key: problem[key] for key in ("message", "code", "at")} if problem else None,
            }
        return result


keeper = Keeper()


# ------------------------------------------------------------ problem report


def _mask(text: str) -> str:
    """Hides anything that could be a key, an email or a long number."""
    text = re.sub(r"[\w.+-]+@[\w-]+\.[\w.-]+", "<email>", str(text))
    text = re.sub(r"(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{20,}", "<key>", text)
    return re.sub(r"\d{7,}", "<number>", text)


def problem_report() -> str:
    """What is needed to fix a problem, without keys, customers or amounts."""
    import json

    lines = [
        f"Terra Dashboard {__version__}", f"{machine.system()} {machine.release()} | Python {machine.python_version()}",
        f"time {util.now_iso()} | keys encrypted by Windows: { {True: 'yes', False: 'no', None: 'none saved'}[vault.protected()] }", "",
    ]
    for table in ("orders", "products", "product_costs", "ad_daily", "campaigns", "visits", "order_sources", "searches",
                  "merchant_products"):
        lines.append(f"{table}: {db.value(f'SELECT count(*) FROM {table}', default=0)} rows")
    lines.append(f"google ads version: {db.setting('gads_version', google_ads.FIRST_VERSION)}")
    lines.append("")
    for source, item in keeper.status().items():
        if source in google_auth.ADS[1:] and not google_auth.connected(source):
            continue
        problem = db.setting(f"problem:{source}") or {}
        lines.append(f"[{source}] ready={item['ready']} last_good={item['last_good']}")
        if problem:
            lines.append(f"    {problem.get('code', '')} | {_mask(problem.get('detail', ''))}")
    shape = db.setting("store_shape")
    if shape:
        lines += ["", "store reply, field names only:", json.dumps(shape, ensure_ascii=False, indent=1)]
    return "\n".join(lines)
