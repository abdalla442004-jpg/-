"""The parts that live in Windows itself: shortcuts, starting with Windows, and
the entry in the list of installed programs.

Shortcuts are written through IShellLinkW, because the usual script object
loses Arabic letters in names and folders on a computer set to English.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
import threading
import uuid
from pathlib import Path

from . import __version__, paths

NAME = "لوحة تيرا ستور"
PLACES = {
    "desktop": "B4BFCC3A-DB2C-424C-B029-7FE99A87C641",
    "menu": "A77F5D77-2E2B-44C3-A6A2-ABA601054A51",
    "startup": "B97D20BB-F46A-4C97-BA10-5E3608430854",
}
UNINSTALL_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\TerraDashboard"

log = logging.getLogger("terra.windows")
_lock = threading.Lock()


def root() -> Path | None:
    """The folder the installer made, or None when the program runs from elsewhere."""
    if not paths.is_windows():
        return None
    folder = Path(sys.executable).resolve().parent.parent
    return folder if paths.WEB_DIR.parent.parent == folder / "app" else None


def _shortcut(place: str) -> Path | None:
    folder = paths.windows_folder(PLACES[place])
    return folder / f"{NAME}.lnk" if folder else None


def _write_shortcut(to: Path, arguments: str) -> None:
    import ctypes

    text, pointer, number = ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_int
    ole32 = ctypes.WinDLL("ole32")
    ole32.CoInitializeEx.argtypes = [pointer, ctypes.c_uint32]
    ole32.CoInitializeEx.restype = ctypes.c_long
    ole32.CoCreateInstance.argtypes = [pointer, pointer, ctypes.c_uint32, pointer, pointer]
    ole32.CoCreateInstance.restype = ctypes.HRESULT

    def identifier(value: str):
        return (ctypes.c_ubyte * 16).from_buffer_copy(uuid.UUID(value).bytes_le)

    def call(place: int, item, *values, types=()) -> None:
        ctypes.WINFUNCTYPE(ctypes.HRESULT, *types)(place, "call")(item, *values)

    def release(item) -> None:
        if item:
            ctypes.WINFUNCTYPE(ctypes.c_ulong)(2, "Release")(item)

    program = Path(sys.executable).with_name("pythonw.exe")
    link, file = pointer(), pointer()
    started = ole32.CoInitializeEx(None, 0x2) >= 0
    try:
        ole32.CoCreateInstance(
            ctypes.byref(identifier("00021401-0000-0000-C000-000000000046")), None, 1,
            ctypes.byref(identifier("000214F9-0000-0000-C000-000000000046")), ctypes.byref(link))
        call(20, link, str(program), types=(text,))  # SetPath
        call(11, link, arguments, types=(text,))  # SetArguments
        call(9, link, str(paths.WEB_DIR.parent.parent), types=(text,))  # SetWorkingDirectory
        call(17, link, str(paths.WEB_DIR / "icon.ico"), 0, types=(text, number))  # SetIconLocation
        call(0, link, ctypes.byref(identifier("0000010B-0000-0000-C000-000000000046")), ctypes.byref(file),
             types=(pointer, pointer))  # QueryInterface: IPersistFile
        call(6, file, str(to), 1, types=(text, number))  # Save
    finally:
        release(file)
        release(link)
        if started:
            ole32.CoUninitialize()


def _has_program(kind: str) -> bool:
    """Whether some program on this computer opens files of this kind."""
    import ctypes

    ask = ctypes.WinDLL("shlwapi").AssocQueryStringW
    ask.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_uint32)]
    ask.restype = ctypes.c_long
    known_only, program, packaged = 0x400, 2, 21
    for what in (program, packaged):
        size, found = ctypes.c_uint32(1024), ctypes.create_unicode_buffer(1024)
        if ask(known_only, what, kind, None, found, ctypes.byref(size)) == 0 and found.value and "openwith" not in found.value.lower():
            return True
    return False


def open_or_show(file: Path) -> str:
    """Opens a file with the program made for it ("app"). Without one, shows it in its folder ("folder")."""
    if not paths.is_windows():
        return ""
    try:
        if _has_program(file.suffix):
            os.startfile(file)  # noqa: S606 - a file this program has just made
            return "app"
        subprocess.Popen(f'explorer /select,"{file}"')  # Explorer reads only this form
        return "folder"
    except OSError:
        log.warning("%s could not be opened", file.name, exc_info=True)
        return ""


def starts_with_windows() -> bool | None:
    """None when this copy was not put here by the installer."""
    if not root():
        return None
    file = _shortcut("startup")
    return bool(file and file.exists())


def start_with_windows(wanted: bool) -> None:
    file = _shortcut("startup") if root() else None
    if not file:
        return
    with _lock:
        if wanted:
            file.parent.mkdir(parents=True, exist_ok=True)
            _write_shortcut(file, "-m terra_dashboard")
        else:
            file.unlink(missing_ok=True)


def _list_as_installed(folder: Path) -> bool:
    """Adds or refreshes our line in the list of installed programs; True when it is new."""
    import winreg

    script = folder / "app" / "windows" / "uninstall.ps1"
    shell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
    size = sum(file.stat().st_size for part in ("app", "python") for file in (folder / part).rglob("*") if file.is_file())
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY, 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
        try:
            new = not winreg.QueryValueEx(key, "DisplayName")[0]
        except OSError:
            new = True
        for name, value in (
            ("DisplayName", NAME), ("DisplayVersion", __version__), ("Publisher", "Terra Store"),
            ("DisplayIcon", str(paths.WEB_DIR / "icon.ico")), ("InstallLocation", str(folder)),
            ("UninstallString", f'"{shell}" -NoProfile -ExecutionPolicy Bypass -File "{script}"'),
        ):
            winreg.SetValueEx(key, name, 0, winreg.REG_SZ, value)
        for name, value in (("NoModify", 1), ("NoRepair", 1), ("EstimatedSize", size // 1024)):
            winreg.SetValueEx(key, name, 0, winreg.REG_DWORD, value)
    return new


def setup() -> int:
    """The installer's last step, after the files are in place. Returns an exit code."""
    folder = root()
    if not folder:
        print("This copy was not placed by the installer.")
        return 1
    # Turning off "start with Windows" must survive an update.
    if _list_as_installed(folder) or starts_with_windows():
        start_with_windows(True)
    made = 0
    for place in ("desktop", "menu"):
        try:
            file = _shortcut(place)
            if file:
                file.parent.mkdir(parents=True, exist_ok=True)
                _write_shortcut(file, "-m terra_dashboard open")
                made += 1
        except OSError as error:
            print(f"The {place} shortcut could not be written: {error}")
    return 0 if made else 1
