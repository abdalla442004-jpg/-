"""What every sign-in in the browser shares.

The browser leaves for Google or TikTok and comes back to this computer. The
answer is taken only if it carries the one-time word that left with it, and it
is useless to anyone who does not hold the proof kept here (PKCE).
"""

from __future__ import annotations

import base64
import hashlib
import secrets
import threading
import time

LIFETIME = 1800
TOLD = 600  # how long a failed sign-in is still worth mentioning
_waiting: dict[str, dict] = {}
_failed: dict[str, tuple[float, str]] = {}
_lock = threading.Lock()


def leave(service: str, **kept) -> dict:
    """Remembers a sign-in that is about to start. Returns what its address must carry."""
    state, proof = f"{service}.{secrets.token_urlsafe(24)}", secrets.token_urlsafe(64)
    with _lock:
        for old in [key for key, item in _waiting.items() if time.time() - item["at"] > LIFETIME]:
            del _waiting[old]
        _failed.pop(service, None)
        _waiting[state] = {**kept, "service": service, "proof": proof, "at": time.time()}
    challenge = base64.urlsafe_b64encode(hashlib.sha256(proof.encode()).digest()).decode().rstrip("=")
    return {"state": state, "code_challenge": challenge, "code_challenge_method": "S256"}


def whose(state: str) -> str:
    """The service an answer says it is for, which is known even when it comes too late."""
    return state.partition(".")[0]


def back(state: str, *services: str) -> dict | None:
    """The sign-in an answer belongs to, if it is for one of these services. Each
    one is taken once, and not for long."""
    with _lock:
        item = _waiting.pop(state, None)
    if item is None or item["service"] not in services or time.time() - item["at"] > LIFETIME:
        return None
    return item


def failed(service: str, message: str) -> None:
    _failed[service] = (time.time(), message)


def failure(service: str) -> str | None:
    """What went wrong with the last sign-in, if it was just now."""
    at, message = _failed.get(service, (0, ""))
    return message if time.time() - at < TOLD else None
