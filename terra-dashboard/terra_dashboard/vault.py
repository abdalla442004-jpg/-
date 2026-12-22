"""Keys and tokens, kept apart from the numbers.

On Windows each value is encrypted with DPAPI, so the file is unreadable to
another Windows user or on another computer. Elsewhere (tests) the file is only
restricted to the current user.
"""

from __future__ import annotations

import base64
import json
import os
import threading
from pathlib import Path

from . import paths

_lock = threading.RLock()
_ENTROPY = b"terra-dashboard-v1"


def _dpapi(data: bytes, protect: bool) -> bytes:
    import ctypes
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]

    def blob(raw: bytes) -> Blob:
        buffer = (ctypes.c_ubyte * len(raw)).from_buffer_copy(raw)
        made = Blob(len(raw), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))
        made.keep = buffer
        return made

    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    call = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    call.restype = wintypes.BOOL
    source, entropy, result = blob(data), blob(_ENTROPY), Blob()
    no_prompt = 0x1
    if not call(ctypes.byref(source), None, ctypes.byref(entropy), None, None, no_prompt, ctypes.byref(result)):
        raise OSError(ctypes.get_last_error(), "DPAPI")
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        kernel32.LocalFree(ctypes.cast(result.data, ctypes.c_void_p))


def _file() -> Path:
    return paths.data_dir() / "keys.json"


def _read() -> dict:
    try:
        content = json.loads(_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return content if isinstance(content, dict) else {}


def _write(content: dict) -> None:
    target = _file()
    temporary = target.with_suffix(".tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(content, handle)
    os.replace(temporary, target)


def _seal(text: str) -> dict:
    raw = text.encode("utf-8")
    if os.name == "nt":
        try:
            sealed = _dpapi(raw, True)
            if _dpapi(sealed, False) == raw:
                return {"kind": "dpapi", "value": base64.b64encode(sealed).decode()}
        except Exception:
            pass
    return {"kind": "file", "value": base64.b64encode(raw).decode()}


def put(name: str, value) -> None:
    with _lock:
        content = _read()
        content[name] = _seal(json.dumps(value, ensure_ascii=False))
        _write(content)


def get(name: str, default=None):
    with _lock:
        entry = _read().get(name)
    if not isinstance(entry, dict):
        return default
    try:
        raw = base64.b64decode(entry["value"])
        if entry.get("kind") == "dpapi":
            raw = _dpapi(raw, False)
        return json.loads(raw.decode("utf-8"))
    except Exception:
        return default


def drop(name: str) -> None:
    with _lock:
        content = _read()
        if content.pop(name, None) is not None:
            _write(content)


def protected() -> bool | None:
    """Whether every stored value is encrypted by Windows; None when nothing is stored."""
    entries = _read().values()
    return all(entry.get("kind") == "dpapi" for entry in entries) if entries else None
