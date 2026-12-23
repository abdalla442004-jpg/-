"""Sign-in with ChatGPT, and asking its models on the owner's own plan.

OpenAI offers this to open-source programs that run on the user's own computer:
https://developers.openai.com/siwc/token-sharing-open-source. There is no key to
make and nothing to pay here. The owner signs in on OpenAI's page, the browser
comes back to this computer, and what the models are asked counts against that
ChatGPT plan. The dashboard cannot see the owner's chats.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import json
import logging
import secrets
import threading
import time
import urllib.parse
import uuid

from .. import net, vault
from ..net import ApiError
from . import signin

log = logging.getLogger("terra.chatgpt")

ISSUER = "https://auth.openai.com"
AGREE = "https://auth.openai.com/api/accounts/authorize"
TOKEN = "https://auth.openai.com/api/accounts/oauth/token"
REVOKE = "https://auth.openai.com/api/accounts/oauth/revoke"
SIGNERS = "https://auth.openai.com/.well-known/jwks.json"
API = "https://api.openai.com/v1"
RESOURCE = "https://api.openai.com/v1"
NEW = "dynamic_agent_client"  # what an account that was never linked signs in as; it is then given its own name
NAME = "Terra Dashboard"
PLAN = "chatgpt.tokens.use.direct"  # the owner's yes to using the plan
SCOPES = f"openid profile email offline_access resource.invoke {PLAN}"
CLOCK = 300  # seconds this computer's clock may be off

ENDED = "دخول ChatGPT انتهى. ادخل تاني."
BUSY = "ChatGPT مش متاح دلوقتي. جرّب تاني بعد شوية."
# The replies that mean a renewal can never work again.
SPENT = {"invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated",
         "refresh_token_reused"}
# What OpenAI says went wrong: our own word for it, and what the owner is told.
TROUBLE = {
    "subscription_sharing_usage_limit_exceeded": ("limit", "وصلت لحد الاستخدام. ممكن يكون حد اشتراكك في ChatGPT، أو الحد اللي محدده للوحة. "
                                                           "راجعه من «إدارة الاستخدام»."),
    "subscription_sharing_user_not_eligible": ("not_eligible", "اشتراك الحساب ده مينفعش يتستخدم هنا. لازم يكون ChatGPT Plus أو Pro."),
    "subscription_sharing_usage_unavailable": ("busy", BUSY),
    "subscription_sharing_user_unavailable": ("busy", BUSY),
    "subscription_sharing_unsupported_capability": ("model", "الموديل ده مش بيقبل الطلب. اختار موديل تاني."),
    "subscription_sharing_invalid_user": ("reconnect", ENDED),
    "chatpass_v2_scope_not_authorized": ("no_plan", "مفيش إذن باستخدام اشتراكك. اسمح بيه من صفحة المساعد."),
    "chatpass_v2_invalid_authorization_context": ("no_plan", "مفيش إذن باستخدام اشتراكك. اسمح بيه من صفحة المساعد."),
    "context_length_exceeded": ("long", "المحادثة بقت طويلة زيادة. ابدأ محادثة جديدة."),
    "model_not_found": ("model", "الموديل ده مش متاح لحسابك. اختار موديل تاني."),
    "rate_limit_exceeded": ("busy", "طلبات كتير ورا بعض. استنى شوية وجرّب تاني."),
    "server_error": ("busy", BUSY),
}
_lock = threading.RLock()
_signers: dict[str, dict] = {}
_models: dict[str, tuple[float, list[dict]]] = {}


# ------------------------------------------------------------ the accounts


def _held() -> dict:
    """The number of this computer, and each account that was linked, by the name OpenAI gave the link."""
    return {"host": "", "active": "", "unfinished": "", "accounts": {}, **(vault.get("chatgpt") or {})}


def _save(held: dict) -> None:
    vault.put("chatgpt", held)


def _active() -> dict:
    held = _held()
    return held["accounts"].get(held["active"]) or {}


def connected() -> bool:
    return bool(_active().get("access"))


def active() -> str:
    return _held()["active"]


def about() -> dict:
    """What the page may show. No key leaves this file."""
    held = _held()
    now = held["accounts"].get(held["active"]) or {}
    return {
        "connected": bool(now.get("access")), "plan": bool(now.get("access") and now.get("plan")), "active": held["active"],
        "failure": signin.failure("chatgpt"),
        "accounts": [{"id": client, "name": item["name"], "email": item["email"], "signed_in": bool(item.get("access")),
                      "active": client == held["active"]} for client, item in held["accounts"].items()],
    }


def use(client: str) -> None:
    """Goes over to another linked account."""
    with _lock:
        held = _held()
        if not (held["accounts"].get(client) or {}).get("access"):
            raise ApiError("ادخل بالحساب ده الأول.", code="gone")
        held["active"] = client
        _save(held)


def forget(client: str) -> None:
    """Takes an account that is signed out off the list."""
    with _lock:
        held = _held()
        if (held["accounts"].get(client) or {}).get("access"):
            raise ApiError("اخرج من الحساب ده الأول.", code="bad_request")
        held["accounts"].pop(client, None)
        if held["active"] == client:
            held["active"] = ""
        _save(held)


# ------------------------------------------------------------ signing in


def begin(redirect: str, client: str = "", consent: bool = False) -> str:
    """The address of OpenAI's own sign-in page, for an account that was linked
    before (`client`) or a new one. `consent` asks again for the use of the plan."""
    with _lock:
        held = _held()
        account = held["accounts"].get(client)
        if client and account is None:
            raise ApiError("الحساب ده مش موجود. ادخل بحساب جديد.", code="gone")
        held["host"] = held["host"] or f"urn:uuid:{uuid.uuid4()}"
        started = "" if client else held["unfinished"]  # a link that got its name but not its key
        held["unfinished"] = ""
        _save(held)
    nonce = secrets.token_urlsafe(32)
    asked = {
        "client_id": client or started or NEW, "agent_name_hint": "" if client or started else NAME,
        "id_token_hint": (account or {}).get("id_token"), "login_hint": (account or {}).get("email"),
        "ext_agent_host_id": held["host"], "response_type": "code", "redirect_uri": redirect, "scope": SCOPES,
        "resource": RESOURCE, "nonce": nonce, "prompt": "consent" if consent else "",
        **signin.leave("chatgpt", client=client or started, known=bool(account), nonce=nonce, redirect=redirect),
    }
    return AGREE + "?" + urllib.parse.urlencode({key: value for key, value in asked.items() if value})


def finish(state: str, code: str = "", error: str = "", issued: str = "", issuer: str = "") -> str:
    """Takes the answer of the sign-in page. `issued` is the name OpenAI gave this link."""
    waiting = signin.back(state, "chatgpt")
    if waiting is None:
        raise ApiError("طلب الدخول ده قديم. ابدأه من اللوحة تاني.", code="state")
    if error or not code:
        raise ApiError("الموافقة اتلغت من صفحة ChatGPT. تقدر تجرّب تاني.", code=error or "denied")
    client = waiting["client"] or issued
    if not client or client == NEW or (issued and issued != client) or issuer not in ("", ISSUER):
        raise ApiError("ChatGPT رد بحساب مش متوقع، فالدخول اتلغى. جرّب تاني.", code="mismatch")
    if not waiting["known"]:
        with _lock:
            _save({**_held(), "unfinished": client})
    status, content = net.request("POST", TOKEN, retries=1, timeout=30, form={
        "grant_type": "authorization_code", "client_id": client, "code": code, "code_verifier": waiting["proof"],
        "redirect_uri": waiting["redirect"], "resource": RESOURCE,
    })
    content = content if isinstance(content, dict) else {}
    if status != 200 or not content.get("access_token"):
        raise ApiError("ChatGPT مكملش الدخول. جرّب تاني.", status=status, code="token", detail=_words(content))
    who = _identity(content.get("id_token"), client, waiting["nonce"])
    with _lock:
        held = _held()
        before = held["accounts"].get(client)
        if before and before["subject"] != who["sub"]:
            raise ApiError("ده حساب تاني غير اللي اخترته. لو عاوزه، اضغط «ادخل بحساب تاني».", code="other_account")
        held["accounts"][client] = {
            "subject": who["sub"], "email": str(who.get("email") or ""), "name": str(who.get("name") or ""),
            "id_token": content["id_token"], "plan": PLAN in str(content.get("scope", "")).split(), **_keys(content),
        }
        held.update(active=client, unfinished="")
        _save(held)
        _models.pop(client, None)
    return "chatgpt"


def _keys(content: dict, refresh: str = "") -> dict:
    return {"access": content["access_token"], "refresh": content.get("refresh_token") or refresh,
            "until": time.time() + int(content.get("expires_in") or 3600)}


def _words(content: dict) -> str:
    """What a refusal says, for the problem report. These replies come in three shapes."""
    error = content.get("error")
    parts = [error.get("code"), error.get("message")] if isinstance(error, dict) else [error, content.get("error_description")]
    return " ".join(str(part) for part in [*parts, content.get("detail"), content.get("_text")] if part)[:300]


def _word(content: dict) -> str:
    error = content.get("error")
    return str((error.get("code") or error.get("type") or "") if isinstance(error, dict) else error or "")


# Who signed in is read from a token that OpenAI signs. The dashboard checks the
# signature itself, so that a token from anywhere else is never taken.

SHA256 = bytes.fromhex("3031300d060960864801650304020105000420")  # says "a SHA-256 follows", in the signature's own form


def _bytes(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _signer(name: str) -> dict:
    """OpenAI's public key with this name. The list is read again when the name is new."""
    if name not in _signers:
        status, content = net.request("GET", SIGNERS, retries=2, timeout=30)
        for item in (content.get("keys") or []) if status == 200 and isinstance(content, dict) else []:
            if item.get("kty") == "RSA" and item.get("alg", "RS256") == "RS256" and item.get("use", "sig") == "sig":
                _signers[str(item.get("kid"))] = {"n": int.from_bytes(_bytes(item["n"]), "big"), "e": int.from_bytes(_bytes(item["e"]), "big")}
    return _signers[name]


def _signed(head: str, body: str, signature: bytes, key: dict) -> bool:
    size = (key["n"].bit_length() + 7) // 8
    if size < 256 or len(signature) != size:
        return False
    found = pow(int.from_bytes(signature, "big"), key["e"], key["n"]).to_bytes(size, "big")
    meant = SHA256 + hashlib.sha256(f"{head}.{body}".encode("ascii")).digest()
    return hmac.compare_digest(found, b"\x00\x01" + b"\xff" * (size - len(meant) - 3) + b"\x00" + meant)


def _identity(token, client: str, nonce: str) -> dict:
    wrong, detail = "", ""
    try:
        head, body, signature = str(token).split(".")
        header, claims = json.loads(_bytes(head)), json.loads(_bytes(body))
        for_us = claims.get("aud") if isinstance(claims.get("aud"), list) else [claims.get("aud")]
        if header.get("alg") != "RS256" or not _signed(head, body, _bytes(signature), _signer(str(header.get("kid")))):
            wrong = "signature"
        elif claims.get("iss") != ISSUER or client not in for_us or (len(for_us) > 1 and claims.get("azp") != client):
            wrong = "audience"
        elif not hmac.compare_digest(str(claims.get("nonce", "")), nonce) or not claims.get("sub"):
            wrong = "nonce"
        elif float(claims["exp"]) + CLOCK < time.time():
            raise ApiError("ساعة الجهاز مش مظبوطة، فالدخول اترفض. اظبط التاريخ والوقت وجرّب تاني.", code="clock")
        else:
            return claims
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        wrong, detail = "unreadable", type(error).__name__
    raise ApiError("معرفناش نتأكد من رد ChatGPT، فالدخول اتلغى. جرّب تاني.", code="identity", detail=f"{wrong} {detail}")


def _key(refused: str = "") -> str:
    """The key for a call. `refused` is one OpenAI no longer takes. Only one renewal runs at a time."""
    with _lock:
        held = _held()
        client = held["active"]
        account = held["accounts"].get(client) or {}
        if not account.get("access"):
            raise ApiError(ENDED if account else "ChatGPT مش مربوط.", code="reconnect")
        if account["access"] != refused and account["until"] - 120 > time.time():
            return account["access"]
        status, content = net.request("POST", TOKEN, retries=0, timeout=30, form={
            "grant_type": "refresh_token", "client_id": client, "refresh_token": account["refresh"], "resource": RESOURCE})
        content = content if isinstance(content, dict) else {}
        if status == 200 and content.get("access_token"):
            account.update(_keys(content, account["refresh"]))
            if content.get("scope"):
                account["plan"] = PLAN in content["scope"].split()
            _save(held)
            return account["access"]
        log.warning("the ChatGPT key was not renewed: %s %s", status, _words(content))
        if _word(content) in SPENT or status == 401:
            account.update(access="", refresh="", until=0)
            _save(held)
            raise ApiError(ENDED, status=status, code="reconnect", detail=_words(content))
        raise ApiError(BUSY, status=status, code="busy", detail=_words(content))


def disconnect(client: str = "") -> bool:
    """Signs an account out here and at OpenAI. Says whether OpenAI confirmed it.
    The account stays on the list, so that signing in again is the same link."""
    with _lock:
        held = _held()
        client = client or held["active"]
        account = held["accounts"].get(client)
        if account is None:
            return True
        refresh = account.get("refresh")
        account.update(access="", refresh="", id_token="", until=0)
        if held["active"] == client:
            held["active"] = next((key for key, item in held["accounts"].items() if item.get("access")), client)
        _save(held)
    if not refresh:
        return True
    try:
        status, _ = net.request("POST", REVOKE, retries=2, timeout=15, form={
            "token": refresh, "token_type_hint": "refresh_token", "client_id": client})
        return status == 200
    except ApiError:
        return False


# ------------------------------------------------------------ asking


def _call(method: str, path: str, *, body: dict | None = None, retries: int = 2, timeout: float = 60, **more) -> tuple[int, dict, bytes]:
    """One request with the account's key, renewed once if it is refused."""
    key = _key()
    for turn in range(2):
        headers = {"Authorization": f"Bearer {key}"}
        if body is not None:
            headers.update({"Content-Type": "application/json", "Accept": "text/event-stream"})
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        status, given, content = net.fetch(method, API + path, headers=headers, data=data, retries=retries, timeout=timeout, **more)
        if status != 401 or turn:
            break
        key = _key(refused=key)
    return status, given, content


def _refusal(status: int, content: dict, given=None) -> ApiError:
    """An answer that did not come, in the owner's words."""
    word = _word(content)
    code, message = TROUBLE.get(word) or (
        ("reconnect", ENDED) if status == 401 else
        ("refused", "ChatGPT رفض الطلب للحساب أو البلد ده. جرّب حساب تاني.") if status == 403 else
        ("busy", BUSY) if status in (0, 429) or status >= 500 else
        ("failed", "ChatGPT مقبلش الطلب. ابدأ محادثة جديدة أو اختار موديل تاني."))
    number = (given or {}).get("x-request-id") or ""
    log.warning("ChatGPT did not answer: %s %s %s", status, _words(content), number)
    return ApiError(message, status=status, code=code, detail=f"{status} {_words(content)} {number}")


def models() -> list[dict]:
    """The models this account can use, in OpenAI's own order. They change, so none is written here."""
    client = active()
    at, found = _models.get(client, (0, []))
    if found and time.time() - at < 3600:
        return found
    status, given, content = _call("GET", "/models")
    content = net.parse(content)
    if status != 200 or not isinstance(content, dict):
        raise _refusal(status, content if isinstance(content, dict) else {}, given)
    found = [{"id": str(item["slug"]), "name": str(item.get("display_name") or item["slug"])}
             for item in content.get("models") or [] if item.get("visibility") == "list" and item.get("slug")]
    if not found:
        raise ApiError("ChatGPT مرجّعش موديلات للحساب ده.", code="not_eligible")
    _models[client] = (time.time(), found)
    return found


def _messages(answer):
    """The messages of a stream, one at a time."""
    parts: list[bytes] = []
    try:
        for line in answer:
            line = line.rstrip(b"\r\n")
            if line.startswith(b"data:"):
                parts.append(line[5:].strip())
            elif not line and parts:
                whole, parts = b"\n".join(parts), []
                content = net.parse(whole)
                if isinstance(content, dict) and content.get("type"):
                    yield content
    except http.client.HTTPException as error:
        raise ConnectionError(str(error)) from None


def ask(model: str, instructions: str, history: list[dict], tools: list[dict], *, on_text, stopped, last: bool = False) -> list[dict]:
    """Sends the whole conversation and returns the finished items of the answer.
    `on_text` gets the words as they are written, and `stopped` says when nobody
    is waiting any more. `last` asks for an answer with no further use of tools."""
    body = {"model": model, "instructions": instructions, "input": history, "tools": tools, "store": False, "stream": True}
    if last:
        body["tool_choice"] = "none"
    items: list[dict] = []
    end: dict = {}

    def read(answer) -> bytes:
        for message in _messages(answer):
            kind = message["type"]
            if stopped():
                end["type"] = "stopped"
            elif kind == "response.output_text.delta":
                on_text(str(message.get("delta", "")))
            elif kind == "response.output_item.added" and (message.get("item") or {}).get("type") == "message":
                on_text("\n\n")
            elif kind == "response.output_item.done":
                items.append(message["item"])
            elif kind in ("response.completed", "response.failed", "response.incomplete", "error"):
                end.update(message)
            if end:
                break
        return b""

    status, given, content = _call("POST", "/responses", body=body, retries=0, timeout=300, read=read)
    if status != 200:
        content = net.parse(content)
        raise _refusal(status, content if isinstance(content, dict) else {}, given)
    if end.get("type") == "stopped":
        return []
    answer = end.get("response") or {}
    if end.get("type") == "response.completed":
        return items or answer.get("output") or []
    if end.get("type") == "response.incomplete":
        raise ApiError("الرد وقف في النص. اسأل تاني، أو قسّم السؤال.", code="incomplete", detail=str(answer.get("incomplete_details")))
    if not end:
        raise ApiError("الاتصال بـ ChatGPT اتقطع في النص. جرّب تاني.", code="offline")
    raise _refusal(0, {"error": answer.get("error") or end.get("error") or {"code": end.get("code"), "message": end.get("message")}}, given)
