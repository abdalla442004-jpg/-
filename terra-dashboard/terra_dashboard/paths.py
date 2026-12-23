"""Where the dashboard keeps its files."""

from __future__ import annotations

import os
import sys
from pathlib import Path

PORT = int(os.environ.get("TERRA_DASHBOARD_PORT", "8790"))
HOST = "127.0.0.1"
WEB_DIR = Path(__file__).resolve().parent / "web"
CA_FILE = Path(__file__).resolve().parent / "cacert.pem"
REPORTS_FOLDER = "تقارير تيرا ستور"
DOCUMENTS = "FDD39AD0-238F-46AF-ADB4-6C85480369C7"
DOWNLOADS = "374DE290-123F-4565-9164-39C4925E467B"


def data_dir() -> Path:
    override = os.environ.get("TERRA_DASHBOARD_HOME")
    if override:
        folder = Path(override)
    elif os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        folder = Path(base) / "TerraDashboard" / "data"
    else:
        folder = Path.home() / ".terra-dashboard"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def database_file() -> Path:
    return data_dir() / "terra.db"


def windows_folder(identifier: str) -> Path | None:
    """Where Windows really keeps a folder such as Documents, which OneDrive often moves."""
    import ctypes
    import uuid

    guid = (ctypes.c_ubyte * 16).from_buffer_copy(uuid.UUID(identifier).bytes_le)
    shell32, ole32 = ctypes.WinDLL("shell32"), ctypes.WinDLL("ole32")
    shell32.SHGetKnownFolderPath.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_void_p]
    shell32.SHGetKnownFolderPath.restype = ctypes.c_long
    ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    ole32.CoTaskMemFree.restype = None
    pointer = ctypes.c_void_p()
    if shell32.SHGetKnownFolderPath(ctypes.byref(guid), 0, None, ctypes.byref(pointer)) != 0:
        return None
    try:
        return Path(ctypes.wstring_at(pointer.value))
    finally:
        ole32.CoTaskMemFree(pointer)


def reports_dir() -> Path:
    override = os.environ.get("TERRA_DASHBOARD_REPORTS")
    if override:
        folder = Path(override)
    elif os.name == "nt":
        try:
            documents = windows_folder(DOCUMENTS)
        except Exception:
            documents = None
        folder = (documents or Path.home() / "Documents") / REPORTS_FOLDER
    else:
        folder = data_dir() / "reports"
    try:
        folder.mkdir(parents=True, exist_ok=True)
    except OSError:
        folder = data_dir() / "reports"
        folder.mkdir(parents=True, exist_ok=True)
    return folder


def downloads_dir() -> Path:
    """Where the browser puts a file unless it was told otherwise."""
    override = os.environ.get("TERRA_DASHBOARD_DOWNLOADS")
    if override:
        return Path(override)
    if os.name == "nt":
        try:
            return windows_folder(DOWNLOADS) or Path.home() / "Downloads"
        except Exception:
            pass
    return Path.home() / "Downloads"


def log_file() -> Path:
    return data_dir() / "dashboard.log"


def is_windows() -> bool:
    return os.name == "nt" and sys.platform.startswith("win")
