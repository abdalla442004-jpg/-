"""HTTPS calls to the store, Google and TikTok, with the standard library."""

from __future__ import annotations

import json
import logging
import random
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from . import __version__, paths

log = logging.getLogger("terra.net")
MAX_BYTES = 128 * 1024 * 1024
_context: ssl.SSLContext | None = None
_context_lock = threading.Lock()


class ApiError(Exception):
    """A failed call. `message` is Arabic and safe to show; `detail` is the
    service's own words, for the problem report."""

    def __init__(self, message: str, *, status: int = 0, code: str = "", detail: str = "", body=None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = str(code or "")
        self.detail = str(detail or "")[:600]
        self.body = body


def tls() -> ssl.SSLContext:
    """Windows only keeps the root certificates it has already needed, so a
    bundled list is added to the computer's own."""
    global _context
    with _context_lock:
        if _context is None:
            context = ssl.create_default_context()
            if paths.CA_FILE.is_file():
                try:
                    context.load_verify_locations(cafile=str(paths.CA_FILE))
                except ssl.SSLError:
                    log.warning("the bundled certificate list could not be read")
            _context = context
        return _context


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Follows a redirect only inside the same host, so a key never leaves it."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        before, after = urllib.parse.urlsplit(req.full_url), urllib.parse.urlsplit(newurl)
        if (before.scheme, before.netloc) != (after.scheme, after.netloc):
            return None
        if code in (307, 308) and req.get_method() == "POST":  # these two mean: send the same thing there
            return urllib.request.Request(newurl, data=req.data, headers=dict(req.header_items()), method="POST")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open(request, timeout):
    opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=tls()), _NoRedirect())
    return opener.open(request, timeout=timeout)


def _wait(attempt: int, retry_after) -> float:
    try:
        asked = float(retry_after)
    except (TypeError, ValueError):
        asked = 0
    return min(60.0, max(asked, (2**attempt) + random.random()))


def fetch(
    method: str,
    url: str,
    *,
    headers: dict | None = None,
    data: bytes | None = None,
    timeout: float = 60,
    retries: int = 3,
    read=lambda answer: answer.read(MAX_BYTES + 1),
):
    """Returns (status, headers, bytes). Raises ApiError when the service could
    not be reached. `read` takes the content out of an open answer."""
    sent = {"Accept": "application/json", "User-Agent": f"TerraDashboard/{__version__}", **(headers or {})}
    host = urllib.parse.urlsplit(url).netloc
    attempt = 0
    while True:
        try:
            call = urllib.request.Request(url, data=data, headers=sent, method=method)
            with _open(call, timeout) as answer:
                status, given, content = answer.status, answer.headers, read(answer)
        except urllib.error.HTTPError as error:
            status, given, content = error.code, error.headers, error.read(MAX_BYTES + 1)
            if status in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(_wait(attempt, given.get("Retry-After")))
                attempt += 1
                continue
        except (urllib.error.URLError, socket.timeout, ssl.SSLError, ConnectionError, OSError) as error:
            if attempt < retries:
                time.sleep(_wait(attempt, None))
                attempt += 1
                continue
            reason = getattr(error, "reason", error)
            log.warning("%s could not be reached: %s", host, reason)
            raise ApiError(_offline_message(host, reason), code="offline", detail=f"{host}: {reason}") from None
        if len(content) > MAX_BYTES:
            raise ApiError("الرد أكبر من المتوقع، فاتلغى.", status=status, code="too_large", detail=host)
        return status, given, content


def parse(content: bytes):
    """The JSON of an answer, or its first words when it is something else."""
    try:
        return json.loads(content.decode("utf-8-sig")) if content.strip() else {}
    except (ValueError, UnicodeDecodeError):
        return {"_text": content[:400].decode("utf-8", "replace")}


def request(
    method: str,
    url: str,
    *,
    headers: dict | None = None,
    params: dict | None = None,
    body=None,
    form: dict | None = None,
    timeout: float = 60,
    retries: int = 3,
):
    """Returns (status, parsed JSON). HTTP errors are returned, not raised, so
    that each connector can explain them in its own terms."""
    if params:
        clean = {k: v for k, v in params.items() if v is not None}
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(clean, doseq=True)
    sent, data = {}, None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        sent["Content-Type"] = "application/json"
    elif form is not None:
        data = urllib.parse.urlencode(form).encode()
        sent["Content-Type"] = "application/x-www-form-urlencoded"
    status, _, content = fetch(method, url, headers={**sent, **(headers or {})}, data=data, timeout=timeout, retries=retries)
    return status, parse(content)


def _offline_message(host: str, reason) -> str:
    text = str(reason).lower()
    if isinstance(reason, ssl.SSLError) or "certificate" in text:
        return f"الاتصال الآمن بـ {host} اترفض. راجع تاريخ وساعة الجهاز وبرنامج الحماية."
    if isinstance(reason, (socket.timeout, TimeoutError)) or "timed out" in text:
        return f"{host} اتأخر في الرد. هنجرّب تاني لوحدنا."
    return f"معرفناش نوصل لـ {host}. راجع الإنترنت."
