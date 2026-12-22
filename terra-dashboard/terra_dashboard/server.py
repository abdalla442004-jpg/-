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
import secrets
import socket
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import __version__, control, db, importer, paths, reports, sync, views
from .connectors import ga4, google_ads, google_auth, merchant, store, tiktok
from .net import ApiError
from .sync import keeper

log = logging.getLogger("terra.server")
SIGNATURE = "terra-dashboard"
MAX_BODY = 60 * 1024 * 1024
TYPES = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ico": "image/x-icon", ".png": "image/png",
}
POLICY = (
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; "
    "img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
)
_page_key = secrets.token_urlsafe(32)


def home_address() -> str:
    return f"http://{paths.HOST}:{paths.PORT}/"


# ------------------------------------------------------------ what can be asked


def _connect_store(body: dict) -> dict:
    found = store.connect(str(body.get("key", "")))
    keeper.refresh(["store"])
    return found


def _disconnect(body: dict) -> dict:
    actions = {"store": store.disconnect, "google": google_auth.disconnect, "tiktok": tiktok.disconnect}
    name = body.get("service")
    if name not in actions:
        raise ApiError("طلب غير معروف.", code="bad_request")
    actions[name]()
    for source in {"google": ("google", "analytics", "merchant")}.get(name, (name,)):
        db.set_setting(f"problem:{source}", None)
    return {"ok": True}


def _google_options(query: dict) -> dict:
    """The accounts the owner can choose from, for one Google service."""
    service = query.get("service")
    if service == "ads":
        held = {item["id"]: item["enabled"] for item in db.rows("SELECT id, enabled FROM ad_accounts WHERE platform='google'")}
        return {"options": [{**item, "on": bool(held.get(item["id"], 0))} for item in google_ads.accounts()]}
    if service == "analytics":
        return {"options": ga4.properties(), "chosen": db.setting("ga_property")}
    if service == "merchant":
        return {"options": merchant.accounts(), "chosen": db.setting("merchant_account")}
    raise ApiError("طلب غير معروف.", code="bad_request")


def _google_choose(body: dict) -> dict:
    service, choice = body.get("service"), body.get("choice")
    if service == "ads":
        views.choose_accounts("google", choice)
        keeper.refresh(["google", "fx"])
        return {"ok": True}
    names = {"analytics": ("ga_property", "analytics"), "merchant": ("merchant_account", "merchant")}
    if service not in names:
        raise ApiError("طلب غير معروف.", code="bad_request")
    setting, source = names[service]
    if choice is None:
        db.set_setting(setting, None)
        return {"ok": True}
    if not isinstance(choice, dict) or not str(choice.get("id", "")).isdigit():
        raise ApiError("اختار من القايمة.", code="bad_request")
    db.set_setting(setting, {"id": str(choice["id"]), "name": str(choice.get("name", ""))[:120]})
    keeper.refresh([source])
    return {"ok": True}


def _merchant_register(body: dict) -> dict:
    chosen, email = db.setting("merchant_account"), str(body.get("email", "")).strip()
    if not chosen:
        raise ApiError("اختار حساب ميرشنت الأول.", code="choose")
    if "@" not in email or len(email) > 200 or " " in email:
        raise ApiError("اكتب الإيميل اللي بتفتح بيه ميرشنت.", code="email")
    merchant.register(chosen["id"], email)
    keeper.refresh(["merchant"])
    return {"ok": True}


def _tiktok_app(body: dict) -> dict:
    return {"url": tiktok.save_app(str(body.get("id", "")), str(body.get("secret", "")), str(body.get("redirect", "")))}


def _accounts_choose(body: dict) -> dict:
    platform = str(body.get("platform", ""))
    views.choose_accounts(platform, body.get("accounts"))
    keeper.refresh([platform, "fx"])
    return {"ok": True}


def _tiktok_accounts(_query: dict) -> dict:
    held = {item["id"]: item["enabled"] for item in db.rows("SELECT id, enabled FROM ad_accounts WHERE platform='tiktok'")}
    return {"options": [{**item, "on": bool(held.get(item["id"], 0))} for item in tiktok.accounts()]}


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


def _apply(body: dict) -> dict:
    return control.apply(str(body.get("token", "")))


def _then(action):
    """An action that has nothing to report but that it was done."""
    def run(body: dict) -> dict:
        action(body)
        return {"ok": True}
    return run


READ = {
    "state": lambda query: views.state(),
    "overview": views.overview,
    "ads": views.ads,
    "campaign": views.campaign,
    "products": views.products,
    "expenses": views.expenses,
    "visitors": views.visitors,
    "merchant": views.merchant,
    "statement": lambda query: views.statement(views.util.month_of(views.util.today()), 6),
    "reports": lambda query: reports.available(),
    "settings": lambda query: views.settings(),
    "changes": lambda query: {"changes": control.history(200)},
    "diagnostics": lambda query: {"text": sync.problem_report()},
    "google/options": _google_options,
    "tiktok/accounts": _tiktok_accounts,
}
WRITE = {
    "sync": _sync,
    "store/connect": _connect_store,
    "disconnect": _disconnect,
    "google/client": lambda body: google_auth.save_client(str(body.get("text", ""))),
    "google/begin": lambda body: {"url": google_auth.begin(home_address())},
    "google/choose": _google_choose,
    "merchant/register": _merchant_register,
    "tiktok/app": _tiktok_app,
    "tiktok/permission": lambda body: {"url": tiktok.permission_url()},
    "tiktok/finish": lambda body: {"options": [{**item, "on": True} for item in tiktok.finish(str(body.get("address", "")))]},
    "accounts": _accounts_choose,
    "costs": _then(views.save_cost),
    "costs/drop": _then(views.drop_cost),
    "expenses": _then(views.save_expense),
    "expenses/drop": _then(views.drop_expense),
    "settings": _settings,
    "import/commit": _import_commit,
    "control/preview": control.preview,
    "control/apply": _apply,
    "reports/make": lambda body: reports.make(str(body.get("month", ""))),
    "reports/folder": lambda body: {"opened": reports.open_folder()},
}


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
        if path == "/":
            if "state" in query and ("code" in query or "error" in query):
                return self._google_back(query)
            return self._page()
        return self._file(path)

    def do_POST(self):
        if not self._own_host():
            return self._refuse()
        split = urllib.parse.urlsplit(self.path)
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

    def _google_back(self, query: dict) -> None:
        """Google sends the browser back here after the owner agrees."""
        result = "ok"
        try:
            google_auth.finish(query.get("state", ""), query.get("code", ""), query.get("error", ""))
            db.set_setting("google_back", None)
        except ApiError as error:
            log.warning("google sign-in: %s (%s)", error.message, error.detail)
            db.set_setting("google_back", error.message)
            result = "failed"
        self._send(302, b"", "text/plain", {"Location": f"/#/settings?google={result}"})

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
