"""Sign-in with Google, using a client the owner creates in their own account.

The browser goes to Google and comes back to this computer (127.0.0.1), so the
permission never passes through anyone else's server. Google opens the numbers
of an account only to a registered project, so the owner makes a free one once.

Each service has a sign-in of its own after that. The owner may open the ads
with one email and Analytics with another, and a sign-in that ends or is cut
off leaves the others as they are. The ads can be open with several emails at
once: each one after the first is a service of its own here.
"""

from __future__ import annotations

import base64
import json
import re
import threading
import time
import urllib.parse

from .. import db, net, paths, util, vault
from ..net import ApiError
from . import signin

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
ADS = ("google", "google2", "google3", "google4", "google5")
SCOPES = {
    **dict.fromkeys(ADS, "https://www.googleapis.com/auth/adwords"),
    "analytics": "https://www.googleapis.com/auth/analytics.readonly",
    "search": "https://www.googleapis.com/auth/webmasters.readonly",
    "merchant": "https://www.googleapis.com/auth/content",
}
NAMES = {
    "google": "جوجل ادز", **{service: f"جوجل ادز {service[-1]}" for service in ADS[1:]},
    "analytics": "أنلتكس", "search": "سيرش كونسول", "merchant": "ميرشنت",
}
APIS = {
    "googleads.googleapis.com": "Google Ads API",
    "analyticsdata.googleapis.com": "Google Analytics Data API",
    "analyticsadmin.googleapis.com": "Google Analytics Admin API",
    "searchconsole.googleapis.com": "Google Search Console API",
    "merchantapi.googleapis.com": "Merchant API",
}
RECONNECT = "دخول جوجل انتهى. سجّل دخول تاني، وأرقامك القديمة موجودة."
_tokens: dict[str, tuple[str, float]] = {}
_locks = {service: threading.RLock() for service in SCOPES}


def client() -> dict | None:
    return vault.get("google_client")


def connected(service: str) -> bool:
    return bool((vault.get(service) or {}).get("refresh_token"))


def another() -> str | None:
    """Where one more email that opens the ads would go: the first free place."""
    return next((service for service in ADS if not connected(service)), None)


def about(service: str) -> dict:
    """Whose sign-in it is, and the day Google will end it if it told us one."""
    held = vault.get(service) or {}
    return {"connected": connected(service), "email": held.get("email", ""), "until": util.riyadh_day(held.get("until"))}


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


def begin(service: str, redirect: str, other: bool = False) -> str:
    """The address of Google's own sign-in page. It opens on the email in use,
    unless there is none yet or the owner wants another one."""
    if service not in SCOPES:
        raise ApiError("طلب غير معروف.", code="bad_request")
    app = client()
    if not app:
        raise ApiError("كمّل خطوات التجهيز الأول.", code="client")
    email = "" if other else about(service)["email"]
    return AUTH_URL + "?" + urllib.parse.urlencode({
        "client_id": app["id"],
        "redirect_uri": redirect,
        "response_type": "code",
        "scope": f"openid email {SCOPES[service]}",
        "access_type": "offline",
        **({"prompt": "consent", "login_hint": email} if email else {"prompt": "select_account consent"}),
        **signin.leave(service, redirect=redirect),
    })


def finish(state: str, code: str = "", error: str = "") -> str:
    """Completes the sign-in of the one service it was started for. Returns where
    it is kept, which is another place when this email opens the ads already."""
    waiting = signin.back(state, *SCOPES)
    if waiting is None:
        raise ApiError("طلب الدخول ده قديم. اضغط «سجّل دخول» تاني.", code="state")
    if error or not code:
        raise ApiError("الموافقة اتلغت من صفحة جوجل. تقدر تجرّب تاني.", code=error or "denied")
    service = waiting["service"]
    status, content = _ask({
        "grant_type": "authorization_code", "code": code, "code_verifier": waiting["proof"],
        "redirect_uri": waiting["redirect"],
    }, retries=1)
    if status != 200 or not content.get("refresh_token"):
        raise ApiError("جوجل مكملش الدخول. جرّب تاني.", status=status, code=content.get("error", ""),
                       detail=content.get("error_description", ""))
    if SCOPES[service] not in content.get("scope", "").split():
        raise ApiError(f"الموافقة على {_said(service)} ناقصة. سجّل دخول تاني، وعلّم على المربع اللي جوجل بيعرضه.",
                       code="scope")
    owner = _person(content.get("id_token", ""))
    service = _place(service, owner["person"])
    earlier, lasts = vault.get(service), content.get("refresh_token_expires_in")
    with _locks[service]:
        vault.put(service, {
            "refresh_token": content["refresh_token"], "until": time.time() + int(lasts) if lasts else None,
            **owner,
        })
        _keep(service, content)
    db.set_setting(f"problem:{service}", None)
    _let_go(earlier)
    return service


def _place(service: str, person: str) -> str:
    """One person has one place among the ads, or the same accounts would be read twice."""
    if service not in ADS or not person:
        return service
    return next((held for held in ADS if (vault.get(held) or {}).get("person") == person), service)


def _said(service: str) -> str:
    """What a service is called in a sentence, whichever email opens it."""
    return NAMES[ADS[0] if service in ADS else service]


def _ask(form: dict, retries: int = 3) -> tuple[int, dict]:
    """Asks Google for a key, in the name of the owner's project."""
    app = client() or {}
    form = {**form, "client_id": app.get("id", ""), "client_secret": app.get("secret", "")}
    status, content = net.request("POST", TOKEN_URL, form=form, retries=retries)
    content = content if isinstance(content, dict) else {}
    if content.get("error") in ("invalid_client", "deleted_client"):
        raise ApiError("جوجل مبقاش بيقبل ملف مشروعك. نزّل ملف جديد من «خطوات التجهيز».", status=status, code="client",
                       detail=content["error"])
    return status, content


def _person(token: str) -> dict:
    """Who signed in, as Google says in the same reply that carries the key."""
    try:
        part = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except (IndexError, ValueError):
        claims = {}
    return {"person": str(claims.get("sub", "")), "email": str(claims.get("email", ""))}


def _keep(service: str, content: dict) -> str:
    _tokens[service] = content["access_token"], time.time() + int(content.get("expires_in", 3600))
    return content["access_token"]


def access_token(service: str, fresh: bool = False) -> str:
    with _locks[service]:
        held, until = _tokens.get(service, ("", 0))
        if held and not fresh and until - 120 > time.time():
            return held
        saved = vault.get(service)
        if not saved or not client():
            raise ApiError(f"{_said(service)} مش مربوط.", code="not_connected")
        status, content = _ask({"grant_type": "refresh_token", "refresh_token": saved["refresh_token"]})
        if status == 200 and content.get("access_token"):
            return _keep(service, content)
        words = f"{content.get('error', '')} {content.get('error_description', '')}".strip()
        if content.get("error") in ("invalid_grant", "unauthorized_client"):
            db.save_problem(service, RECONNECT, "reconnect", words)
            raise ApiError(RECONNECT, status=status, code="reconnect", detail=words)
        raise ApiError("جوجل مردش على تجديد الدخول. هنجرّب في التحديث الجاي.", status=status, detail=words)


def disconnect(service: str) -> None:
    with _locks[service]:
        held = vault.get(service)
        vault.drop(service)
        _tokens.pop(service, None)
    _let_go(held)


def _let_go(held: dict | None) -> None:
    """Tells Google that a sign-in is over. Google then closes everything the same
    person opened for this project, so nothing is said while another service here
    may be using that person's email."""
    person = (held or {}).get("person")
    others = [item.get("person") for item in map(vault.get, SCOPES) if item]
    if not held or others and (not person or person in others or not all(others)):
        return
    try:
        net.request("POST", REVOKE_URL, form={"token": held["refresh_token"]}, retries=0, timeout=15)
    except ApiError:
        pass


# ------------------------------------------------------------ calling the APIs


def call(service: str, method: str, url: str, *, body=None, params=None, headers=None, retries: int = 3) -> dict:
    """A call with the sign-in of that service. Google's errors come back explained in Arabic."""
    for attempt in (0, 1):
        status, content = net.request(
            method, url, body=body, params=params, retries=retries,
            headers={"Authorization": f"Bearer {access_token(service, fresh=bool(attempt))}", **(headers or {})},
        )
        if status != 401:
            break
    if status == 200:
        return content if isinstance(content, dict) else {}
    raise explain(service, url, status, content)


def explain(service: str, url: str, status: int, content) -> ApiError:
    if isinstance(content, list) and content:
        content = content[0]
    error = content.get("error", {}) if isinstance(content, dict) else {}
    if not isinstance(error, dict):
        error = {"message": str(error)}
    words, kind = str(error.get("message", "")), str(error.get("status", ""))
    text = json.dumps(error, ensure_ascii=False)
    host = urllib.parse.urlsplit(url).netloc
    name, api = _said(service), APIS.get(host, host)
    codes = re.findall(r'"(?:reason|\w+Error)": "([A-Z_0-9]+)"', text)
    code = codes[0] if codes else kind
    detail = f"{words} [{', '.join(dict.fromkeys(codes))}]" if codes else words
    if "SERVICE_DISABLED" in text or "has not been used in project" in words:
        code, message = "disabled", f"خدمة {api} مش متفعّلة في مشروع جوجل بتاعك. فعّلها من «خطوات التجهيز» واستنى دقيقتين."
    elif "not registered with the merchant account" in words or "GCP_NOT_REGISTERED" in text:
        code, message = "unregistered", "ميرشنت محتاج تسجيل مشروعك مرة واحدة. اضغط «سجّل المشروع» في ربط ميرشنت."
    elif "ACCESS_TOKEN_SCOPE_INSUFFICIENT" in text or "insufficient authentication scopes" in words:
        code, message = "scope", f"الموافقة على {name} ناقصة. سجّل دخول تاني ووافق على كل الصلاحيات."
    elif status == 401:
        code, message = "reconnect", RECONNECT
    elif status == 429 or kind == "RESOURCE_EXHAUSTED" or "usageLimits" in text:
        code, message = "quota", f"وصلنا لحد {name} في اليوم. الأرقام هتكمّل لوحدها لما جوجل يفتح الحد."
    elif status == 403:
        code, message = "email", f"الإيميل اللي دخلت بيه مالوش صلاحية على {name}. ادخل بالإيميل اللي بيفتح الحساب ده."
    else:
        message = f"{name} رد بخطأ ({status}). {words[:160]}".strip()
    return ApiError(message, status=status, code=code, detail=detail, body=error)
