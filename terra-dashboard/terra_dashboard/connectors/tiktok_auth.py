"""Sign-in with TikTok: the ordinary page, with no developer app to make.

TikTok runs a server for programs like this one, its "Ads MCP server". The
dashboard introduces itself to it, TikTok's own page asks the owner to agree,
and the browser comes back to this computer. The password is typed at TikTok
only. The calls after that give the same replies as TikTok's Marketing API.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
import urllib.parse

from .. import __version__, net, vault
from ..net import ApiError
from . import signin

log = logging.getLogger("terra.tiktok")

SERVER = "https://business-api.tiktok.com/open_mcp/tt-ads-mcp-layer"
SCOPE = "mcp:tt4b"
PROTOCOL = "2025-06-18"
# The replies that mean "sign in again", as TikTok numbers them.
SIGNED_OUT = {40102, 40103, 40104, 40105}
ENDED = "دخول تيك توك انتهى. سجّل دخول تاني، وأرقامك القديمة موجودة."
_lock = threading.RLock()
_talk: dict = {}  # the open conversation with the server


def connected() -> bool:
    return bool((vault.get("tiktok") or {}).get("access"))


# ------------------------------------------------------------ signing in


def _theirs(address) -> str:
    """An address from the server's own description, if it is really TikTok's."""
    address = str(address or "")
    there, home = urllib.parse.urlsplit(address), urllib.parse.urlsplit(SERVER)
    host = there.hostname or ""
    own = (there.scheme, there.netloc) == (home.scheme, home.netloc)
    return address if own or (there.scheme == "https" and (host == "tiktok.com" or host.endswith(".tiktok.com"))) else ""


def _get(address: str) -> dict:
    if not address:
        return {}
    status, content = net.request("GET", address, retries=1, timeout=30)
    return content if status == 200 and isinstance(content, dict) else {}


def _places() -> dict:
    """Where to introduce ourselves, sign in and collect the key. The server says
    so itself, and the addresses it is known by are used if it does not."""
    _, headers, _ = net.fetch("POST", SERVER, headers=_headers(""), data=_hello(), retries=1, timeout=30)
    pointer = re.search(r'resource_metadata="([^"]+)"', headers.get("WWW-Authenticate") or "")
    about = _get(_theirs(pointer[1]) if pointer else "")
    issuer = _theirs(next(iter(about.get("authorization_servers") or []), "")) or f"{SERVER}/oauth"
    host, path = "://".join(urllib.parse.urlsplit(issuer)[:2]), urllib.parse.urlsplit(issuer).path.strip("/")
    found = {}
    for address in (
        f"{host}/.well-known/oauth-authorization-server/{path}", f"{host}/.well-known/openid-configuration/{path}",
        f"{host}/{path}/.well-known/openid-configuration",
    ):
        found = _get(address)
        if found.get("token_endpoint"):
            break
    known = {"register": f"{SERVER}/oauth/register", "token": f"{SERVER}/oauth/token", "revoke": f"{SERVER}/oauth/revoke",
             "agree": urllib.parse.urljoin(SERVER, "/portal/mcp-tt4b-authorize")}
    names = {"register": "registration_endpoint", "token": "token_endpoint", "revoke": "revocation_endpoint",
             "agree": "authorization_endpoint"}
    return {
        **{key: _theirs(found.get(name)) or known[key] for key, name in names.items()},
        "scope": " ".join(about.get("scopes_supported") or found.get("scopes_supported") or [SCOPE]),
        "resource": about.get("resource") or SERVER,
    }


def begin(redirect: str) -> str:
    """The address of TikTok's own sign-in page."""
    places = _places()
    status, made = net.request("POST", places["register"], retries=1, timeout=30, body={
        "client_name": "Terra Dashboard", "redirect_uris": [redirect], "response_types": ["code"],
        "grant_types": ["authorization_code", "refresh_token"], "token_endpoint_auth_method": "none",
        "scope": places["scope"],
    })
    if status not in (200, 201) or not made.get("client_id"):
        raise ApiError("تيك توك مفتحش صفحة الدخول دلوقتي. جرّب تاني بعد شوية.", status=status, code="register",
                       detail=str(made.get("error_description") or made.get("error") or made)[:300])
    client = {"id": made["client_id"], "secret": made.get("client_secret") or "", "token": places["token"],
              "revoke": places["revoke"], "resource": places["resource"]}
    return places["agree"] + ("&" if "?" in places["agree"] else "?") + urllib.parse.urlencode({
        "response_type": "code", "client_id": client["id"], "redirect_uri": redirect, "scope": places["scope"],
        "resource": client["resource"], **signin.leave("tiktok", client=client, redirect=redirect),
    })


def finish(state: str, code: str = "", error: str = "") -> str:
    waiting = signin.back(state, "tiktok")
    if waiting is None:
        raise ApiError("طلب الدخول ده قديم. اضغط «سجّل دخول بتيك توك» تاني.", code="state")
    if error or not code:
        raise ApiError("الموافقة اتلغت من صفحة تيك توك. تقدر تجرّب تاني.", code=error or "denied")
    status, content = _ask_key(waiting["client"], {
        "grant_type": "authorization_code", "code": code, "redirect_uri": waiting["redirect"],
        "code_verifier": waiting["proof"],
    })
    if status != 200 or not content.get("access_token"):
        raise ApiError("تيك توك مكملش الدخول. جرّب تاني.", status=status, code=str(content.get("error", "")),
                       detail=str(content.get("error_description", ""))[:300])
    with _lock:
        _talk.clear()
        _keep(waiting["client"], content)
    return "tiktok"


def _ask_key(client: dict, form: dict) -> tuple[int, dict]:
    form = {**form, "client_id": client["id"], "resource": client["resource"]}
    if client["secret"]:
        form["client_secret"] = client["secret"]
    status, content = net.request("POST", client["token"], form=form, retries=1, timeout=30)
    return status, content if isinstance(content, dict) else {}


def _keep(client: dict, content: dict, refresh: str = "") -> str:
    lasts = content.get("expires_in")
    vault.put("tiktok", {
        "client": client, "access": content["access_token"], "refresh": content.get("refresh_token") or refresh,
        "until": time.time() + int(lasts) if lasts else None,
    })
    return content["access_token"]


def _key(refused: str = "") -> str:
    """The key for a call. `refused` is one TikTok no longer takes."""
    with _lock:
        held = vault.get("tiktok") or {}
        if not held.get("access"):
            raise ApiError("تيك توك مش مربوط.", code="not_connected")
        fresh = not held["until"] or held["until"] - 120 > time.time()
        if held["access"] != refused and fresh:
            return held["access"]
        if not held["refresh"]:
            raise ApiError(ENDED, code="reconnect", detail="no refresh token")
        status, content = _ask_key(held["client"], {"grant_type": "refresh_token", "refresh_token": held["refresh"]})
        if status == 200 and content.get("access_token"):
            return _keep(held["client"], content, held["refresh"])
        words = f"{content.get('error', '')} {content.get('error_description', '')}"
        if status in (400, 401, 403):
            raise ApiError(ENDED, status=status, code="reconnect", detail=words)
        raise ApiError("تيك توك مردش على تجديد الدخول. هنجرّب في التحديث الجاي.", status=status, detail=words)


def disconnect() -> None:
    """Forgets the keys here, and tells TikTok that they are no longer good."""
    with _lock:
        held = vault.get("tiktok") or {}
        vault.drop("tiktok")
        _talk.clear()
    client = held.get("client") or {}
    for key in filter(None, (held.get("refresh"), held.get("access"))) if client.get("revoke") else ():
        try:
            net.request("POST", client["revoke"], form={"token": key, "client_id": client["id"]}, retries=0, timeout=15)
        except ApiError:
            break


# ------------------------------------------------------------ calling


def _headers(key: str) -> dict:
    return {
        "Accept": "application/json, text/event-stream", "Content-Type": "application/json",
        **({"Authorization": f"Bearer {key}"} if key else {}),
        **({"Mcp-Session-Id": _talk["id"]} if _talk.get("id") else {}),
        **({"MCP-Protocol-Version": _talk["version"]} if _talk.get("version") else {}),
    }


def _message(method: str, number: int | None = None, params: dict | None = None) -> bytes:
    content = {"jsonrpc": "2.0", "method": method}
    if number is not None:
        content["id"] = number
    if params is not None:
        content["params"] = params
    return json.dumps(content, ensure_ascii=False).encode("utf-8")


def _hello() -> bytes:
    return _message("initialize", 1, {
        "protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": {"name": "terra-dashboard", "version": __version__},
    })


def _reply_to(number: int):
    """Reads the reply to one message. It comes whole, or inside a stream that may stay open after it."""
    def read(answer) -> bytes:
        if "event-stream" not in (answer.headers.get("Content-Type") or ""):
            return answer.read(net.MAX_BYTES + 1)
        parts: list[bytes] = []
        for line in answer:
            line = line.rstrip(b"\r\n")
            if line.startswith(b"data:"):
                parts.append(line[5:].strip())
            elif not line and parts:
                whole, parts = b"\n".join(parts), []
                content = net.parse(whole)
                if isinstance(content, dict) and content.get("id") == number:
                    return whole
        return b"\n".join(parts)
    return read


def _open_talk(key: str) -> int:
    """The protocol starts with a greeting, and the server may number the conversation."""
    status, headers, content = net.fetch("POST", SERVER, headers=_headers(key), data=_hello(), read=_reply_to(1))
    if status == 200:
        result = net.parse(content).get("result") or {}
        _talk.update(open=True, id=headers.get("Mcp-Session-Id"), version=result.get("protocolVersion") or PROTOCOL)
        net.fetch("POST", SERVER, headers=_headers(key), data=_message("notifications/initialized"))
    return status


def _send(tool: str, values: dict, key: str, retries: int) -> tuple[int, dict]:
    with _lock:
        status = 200 if _talk.get("open") else _open_talk(key)
        headers = _headers(key)
    if status != 200:
        return status, {}
    message = _message("tools/call", 2, {"name": "tool_execute", "arguments": {"tool_name": tool, "params": values}})
    status, _, content = net.fetch("POST", SERVER, headers=headers, data=message, retries=retries, timeout=120,
                                   read=_reply_to(2))
    return status, net.parse(content) if status == 200 else {}


def call(tool: str, values: dict, retries: int = 3) -> dict:
    """Runs one of TikTok's tools and returns its reply, as the Marketing API words it."""
    key, reply = _key(), {}
    for turn in range(3):
        status, answer = _send(tool, values, key, retries)
        reply = _read_reply(tool, answer) if status == 200 else {}
        if status == 401 or reply.get("code") in SIGNED_OUT:
            if turn == 2:
                break
            with _lock:
                _talk.clear()
            key = _key(refused=key)
        elif status in (400, 404) and _talk.get("open"):  # the server forgot the conversation
            with _lock:
                _talk.clear()
        elif status == 200:
            return reply
        else:
            break
    detail = f"{tool}: {status} {reply.get('code', '')} {reply.get('message', '')}"
    if status == 401 or reply.get("code") in SIGNED_OUT:
        raise ApiError(ENDED, status=status, code="reconnect", detail=detail)
    raise ApiError(f"تيك توك رد بخطأ ({status}). هنجرّب في التحديث الجاي.", status=status, detail=detail)


def _read_reply(tool: str, answer: dict) -> dict:
    answer = answer if isinstance(answer, dict) else {}
    result = answer.get("result") or {}
    text = "".join(part.get("text", "") for part in result.get("content") or [] if part.get("type") == "text")
    reply = net.parse(text.encode("utf-8")) if text else result.get("structuredContent")
    if isinstance(reply, dict) and "code" in reply:
        return reply
    words = text or (answer.get("error") or {}).get("message", "")
    raise ApiError("تيك توك رد بشكل مش متوقع. هنجرّب في التحديث الجاي.", code="unreadable", detail=f"{tool}: {words[:300]}")
