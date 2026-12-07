"""Encrypts passwords at rest.

A random Fernet key lives in the data folder. On Windows the key itself is
additionally protected with DPAPI, so it only works for the same Windows user
on the same machine.
"""

from __future__ import annotations

import sys
from functools import lru_cache

from cryptography.fernet import Fernet

from . import paths

_DPAPI_MAGIC = b"DPAPI1:"


def _dpapi(data: bytes, protect: bool) -> bytes:
    import ctypes
    from ctypes import wintypes

    class BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    buf = ctypes.create_string_buffer(data, len(data))
    blob_in = BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    blob_out = BLOB()
    crypt32 = ctypes.windll.crypt32
    fn = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    ok = fn(ctypes.byref(blob_in), None, None, None, None, 0, ctypes.byref(blob_out))
    if not ok:
        raise OSError("DPAPI failed")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(blob_out.pbData)


@lru_cache(maxsize=None)
def _fernet_for(path_str: str) -> Fernet:
    from pathlib import Path

    key_file = Path(path_str)
    if key_file.exists():
        raw = key_file.read_bytes()
        if raw.startswith(_DPAPI_MAGIC):
            raw = _dpapi(raw[len(_DPAPI_MAGIC):], protect=False)
        return Fernet(raw)
    key = Fernet.generate_key()
    stored = key
    if sys.platform == "win32":
        try:
            stored = _DPAPI_MAGIC + _dpapi(key, protect=True)
        except OSError:
            stored = key
    key_file.write_bytes(stored)
    try:
        key_file.chmod(0o600)
    except OSError:
        pass
    return Fernet(key)


def _fernet() -> Fernet:
    return _fernet_for(str(paths.data_dir() / "secret.key"))


def encrypt(text: str) -> str:
    return _fernet().encrypt(text.encode("utf-8")).decode("ascii")


def decrypt(token: str) -> str:
    return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
