"""Sign-in with Google, using a client the owner creates in their own account.

The browser goes to Google and comes back to this computer (127.0.0.1), so the
permission never passes through anyone else's server. Google opens the numbers
of an account only to a registered project, so the owner makes a free one once;
after that it is an ordinary sign-in.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.parse

from .. import db, net, paths, vault
from ..net import ApiError
from . import signin

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
SCOPES = {
    "ads": "https://www.googleapis.com/auth/adwords",
    "analytics": "https://www.googleapis.com/auth/analytics.readonly",
    "merchant": "https://www.googleapis.com/auth/content",
}
SERVICES = {
    "googleads.googleapis.com": "Google Ads API",
    "analyticsdata.googleapis.com": "Google Analytics Data API",
    "analyticsadmin.googleapis.com": "Google Analytics Admin API",
    "merchantapi.googleapis.com": "Merchant API",
}
RECONNECT = "دخول جوجل انتهى. سجّل دخول تاني، وأرقامك القديمة موجودة."
_token: dict = {}
_lock = threading.RLock()


def client() -> dict | None:
    return vault.get("google_client")


def connected() -> bool:
    return bool((vault.get("google") or {}).get("refresh_token"))


def granted(service: str) -> bool:
    return SCOPES[service] in ((vault.get("google") or {}).get("scopes") or [])


def save_client(text: str) -> dict:
    """Accepts the JSON file Google gives when a desktop client is created."""
    try:
        content = json.loads(text)
    except ValueError:
        raise ApiError("ده مش الملف اللي بينزل من جوجل. لازم يكون ملف JSON.", code="client") from None
    if isinstance(content, dict) and "web" in content and "installed" not in content:
        raise ApiError("الملف ده نوعه Web application. اعمل واحد جديد ونوعه Desktop app.", code="client")
    details = content.get("installed", content) if isinstance(content, dict) else {}
    client_id, secret = str(details.get("client_id", "")), str(details.get("client_secret", ""))
    if not client_id.endswith(".apps.googleusercontent.com") or not secret:
        raise ApiError("الملف ناقص. نزّله تاني من صفحة Clients في جوجل كلاود.", code="client")
    vault.put("google_client", {"id": client_id, "secret": secret, "project": str(details.get("project_id", ""))})
    return {"project": str(details.get("project_id", ""))}


def look(since: float) -> dict | None:
    """Takes the newest file Google gave for a client, if it came down after
    `since`. An older one may belong to another project, so it is not touched."""
    newest, at = None, since
    try:
        for file in paths.downloads_dir().glob("client_secret*.json"):
            details = file.stat()
            if details.st_mtime >= at and details.st_size < 20_000:
                newest, at = file, details.st_mtime
        text = newest.read_text(encoding="utf-8") if newest else ""
    except OSError:  # still being written, or a folder that cannot be opened
        return None
    return save_client(text) if text else None


def begin(redirect: str) -> str:
    """The address to open in the browser to give permission."""
    app = client()
    if not app:
        raise ApiError("كمّل خطوات التجهيز الأول.", code="client")
    return AUTH_URL + "?" + urllib.parse.urlencode({
        "client_id": app["id"],
        "redirect_uri": redirect,
        "response_type": "code",
        "scope": " ".join(SCOPES.values()),
        "access_type": "offline",
        "prompt": "consent",
        **signin.leave("google", redirect=redirect),
    })


def finish(state: str, code: str = "", error: str = "") -> list[str]:
    """Completes the sign-in. Returns the services that were allowed."""
    waiting = signin.back("google", state)
    if waiting is None:
        raise ApiError("طلب الدخول ده قديم. اضغط «سجّل دخول بجوجل» تاني.", code="state")
    if error or not code:
        raise ApiError("الموافقة اتلغت من صفحة جوجل. تقدر تجرّب تاني.", code=error or "denied")
    app = client() or {}
    status, content = net.request("POST", TOKEN_URL, form={
        "client_id": app.get("id", ""),
        "client_secret": app.get("secret", ""),
        "code": code,
        "code_verifier": waiting["proof"],
        "grant_type": "authorization_code",
        "redirect_uri": waiting["redirect"],
    }, retries=1)
    if status != 200 or not content.get("refresh_token"):
        raise ApiError("جوجل مكملش الدخول. جرّب تاني.", status=status, code=content.get("error", ""),
                       detail=content.get("error_description", ""))
    scopes = content.get("scope", "").split()
    vault.put("google", {"refresh_token": content["refresh_token"], "scopes": scopes})
    with _lock:
        _token.update(value=content["access_token"], until=time.time() + int(content.get("expires_in", 3600)))
    db.set_setting("google_problem", None)
    return [name for name, scope in SCOPES.items() if scope in scopes]


def access_token(fresh: bool = False) -> str:
    with _lock:
        if not fresh and _token.get("value") and _token["until"] - 120 > time.time():
            return _token["value"]
        saved, app = vault.get("google"), client()
        if not saved or not app:
            raise ApiError("جوجل مش مربوط.", code="not_connected")
        status, content = net.request("POST", TOKEN_URL, form={
            "client_id": app["id"], "client_secret": app["secret"], "refresh_token": saved["refresh_token"],
            "grant_type": "refresh_token",
        })
        if status != 200:
            if content.get("error") in ("invalid_grant", "invalid_client", "unauthorized_client"):
                db.set_setting("google_problem", content.get("error"))
                raise ApiError(RECONNECT, status=status, code="reconnect", detail=content.get("error_description", ""))
            raise ApiError("جوجل مردش على تجديد الدخول. هنجرّب في التحديث الجاي.", status=status,
                           detail=content.get("error", ""))
        _token.update(value=content["access_token"], until=time.time() + int(content.get("expires_in", 3600)))
        return _token["value"]


def disconnect() -> None:
    saved = vault.get("google")
    vault.drop("google")
    db.set_setting("google_problem", None)
    with _lock:
        _token.clear()
    if saved:
        try:
            net.request("POST", REVOKE_URL, form={"token": saved["refresh_token"]}, retries=0, timeout=15)
        except ApiError:
            pass


# ------------------------------------------------------------ calling the APIs


def call(method: str, url: str, *, body=None, params=None, headers=None, retries: int = 3) -> dict:
    """An authorised call. Google's errors come back explained in Arabic."""
    for attempt in (0, 1):
        status, content = net.request(
            method, url, body=body, params=params, retries=retries,
            headers={"Authorization": f"Bearer {access_token(fresh=bool(attempt))}", **(headers or {})},
        )
        if status != 401:
            break
    if status == 200:
        return content if isinstance(content, dict) else {}
    raise explain(url, status, content)


def explain(url: str, status: int, content) -> ApiError:
    if isinstance(content, list) and content:
        content = content[0]
    error = content.get("error", {}) if isinstance(content, dict) else {}
    if not isinstance(error, dict):
        error = {"message": str(error)}
    words, kind = str(error.get("message", "")), str(error.get("status", ""))
    text = json.dumps(error, ensure_ascii=False)
    host = urllib.parse.urlsplit(url).netloc
    service = SERVICES.get(host, host)
    codes = re.findall(r'"(?:reason|\w+Error)": "([A-Z_0-9]+)"', text)
    code = codes[0] if codes else kind
    detail = f"{words} [{', '.join(dict.fromkeys(codes))}]" if codes else words
    if "SERVICE_DISABLED" in text or "has not been used in project" in words:
        code, message = "disabled", f"خدمة {service} مش متفعّلة في مشروع جوجل بتاعك. فعّلها من «خطوات التجهيز» واستنى دقيقتين."
    elif "not registered with the merchant account" in words or "GCP_NOT_REGISTERED" in text:
        code, message = "unregistered", "ميرشنت محتاج تسجيل مشروعك مرة واحدة. اضغط «سجّل المشروع» في ربط ميرشنت."
    elif "ACCESS_TOKEN_SCOPE_INSUFFICIENT" in text or "insufficient authentication scopes" in words:
        code, message = "scope", f"الموافقة على {service} ناقصة. سجّل دخول تاني وعلّم على كل الصلاحيات."
    elif status == 401:
        code, message = "reconnect", RECONNECT
    elif status == 429 or kind == "RESOURCE_EXHAUSTED":
        message = f"وصلنا للحد اليومي من {service}. هنكمّل بكرة لوحدنا."
    elif status == 403:
        message = f"الإيميل اللي دخلت بيه مالوش صلاحية على {service}. ادخل بالإيميل اللي بيفتح الحساب ده."
    else:
        message = f"{service} رد بخطأ ({status}). {words[:160]}".strip()
    return ApiError(message, status=status, code=code, detail=detail, body=error)
