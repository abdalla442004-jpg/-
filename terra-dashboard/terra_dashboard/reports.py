"""The monthly PDF: builds the page, prints it with the browser that Windows
already has, and keeps it in a folder the owner can open.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from datetime import timedelta
from pathlib import Path

from . import db, paths, report_page, util
from .net import ApiError
from .profit import PLATFORMS

log = logging.getLogger("terra.reports")
NAME = "تقرير تيرا ستور {month}.pdf"
NAMED = re.compile(r"تقرير تيرا ستور (20\d\d-(?:0[1-9]|1[0-2]))\.pdf")
MOST_MONTHS = 24
WAIT_SECONDS = 90
SETTLED_AFTER = 3  # the platforms still correct their numbers for a couple of days
_one_at_a_time = threading.Lock()


# ------------------------------------------------------------ which months


def _covered(month: str) -> tuple[str, str] | None:
    """The finished days of a month, or None before its first one ends."""
    start, end = util.month_bounds(month)
    end = min(end, (util.today() - timedelta(days=1)).isoformat())
    return (start, end) if start <= end else None


def _file(month: str) -> Path:
    return paths.reports_dir() / NAME.format(month=month)


def available() -> dict:
    first = db.value("SELECT min(day) FROM orders WHERE status IN ('completed', 'paid')")
    months = []
    month = util.month_of(util.today())
    while first and month >= util.month_of(first) and len(months) < MOST_MONTHS:
        covered = _covered(month)
        if covered:
            held = _file(month)
            made = util.iso_utc(held.stat().st_mtime) if held.is_file() else None
            months.append({"month": month, "file": held.name if made else None, "made_at": made,
                           "partial": covered[1] != util.month_bounds(month)[1]})
        month = util.add_months(month, -1)
    return {"months": months, "folder": str(paths.reports_dir()), "auto": bool(db.setting("report_auto", True))}


def find(name: str) -> Path | None:
    """One of our own reports by its exact name, and nothing else on the disk."""
    found = NAMED.fullmatch(name)
    held = _file(found[1]) if found else None
    return held if held and held.is_file() else None


def open_folder() -> bool:
    if not paths.is_windows():
        return False
    try:
        os.startfile(paths.reports_dir())  # noqa: S606 - our own folder
    except OSError:
        log.warning("the reports folder could not be opened", exc_info=True)
        return False
    return True


# ------------------------------------------------------------ making one


def make(month: str) -> dict:
    if not re.fullmatch(r"20\d\d-(0[1-9]|1[0-2])", month):
        raise ApiError("اختار الشهر.", code="month")
    covered = _covered(month)
    if covered is None:
        raise ApiError("الشهر ده لسه مخلصش منه يوم كامل.", code="month")
    with _one_at_a_time:
        content = _print(report_page.build(month, *covered))
        target = _file(month)
        try:
            target.write_bytes(content)
        except OSError as error:
            raise ApiError("مقدرناش نحفظ التقرير. لو الملف القديم مفتوح، اقفله وجرّب تاني.", code="report_open",
                           detail=str(error)) from None
        db.set_setting(f"report:{month}", {"at": util.now_iso(), "until": covered[1]})
    return {"file": target.name}


def browser() -> str | None:
    """Edge comes with Windows; Chrome does the same job."""
    chosen = os.environ.get("TERRA_DASHBOARD_BROWSER")
    if chosen:
        return chosen
    if not paths.is_windows():
        return next((found for found in map(shutil.which, ("microsoft-edge", "google-chrome", "chromium")) if found), None)
    for app in ("msedge.exe", "chrome.exe"):
        found = _registered(app)
        if found:
            return found
    folders = [os.environ.get(name) for name in ("ProgramFiles(x86)", "ProgramFiles", "ProgramW6432", "LOCALAPPDATA")]
    for tail in (r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"):
        for folder in filter(None, folders):
            held = Path(folder) / tail
            if held.is_file():
                return str(held)
    return None


def _registered(app: str) -> str | None:
    import winreg

    key = rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{app}"
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            held = winreg.QueryValue(hive, key).strip('"')
        except OSError:
            continue
        if held and Path(held).is_file():
            return held
    return None


def _print(page: str) -> bytes:
    """Prints the page to PDF in a throwaway folder and returns the file."""
    program = browser()
    if not program:
        raise ApiError("محتاجين Microsoft Edge أو Google Chrome على الجهاز عشان نعمل الـ PDF.", code="no_browser")
    # Windows may still have held some of the last run's files when it ended.
    for old in paths.data_dir().glob("print-*"):
        shutil.rmtree(old, ignore_errors=True)
    with tempfile.TemporaryDirectory(prefix="print-", dir=paths.data_dir(), ignore_cleanup_errors=True) as name:
        folder = Path(name)
        source, target = folder / "report.html", folder / "report.pdf"
        source.write_text(page, encoding="utf-8")
        command = [
            program, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
            "--disable-sync", "--disable-background-networking", "--disable-component-update", f"--user-data-dir={folder / 'browser'}",
            "--no-pdf-header-footer", f"--print-to-pdf={target}", source.as_uri(),
        ]
        extra = os.environ.get("TERRA_DASHBOARD_BROWSER_ARGS", "").split()
        options = {"creationflags": subprocess.CREATE_NO_WINDOW} if paths.is_windows() else {}
        try:
            process = subprocess.Popen(command[:1] + extra + command[1:], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                       stderr=subprocess.DEVNULL, **options)
        except OSError as error:
            raise ApiError("المتصفح مشتغلش عشان يعمل الـ PDF. جرّب تاني.", code="print", detail=str(error)) from None
        try:
            return _wait_for(target, process)
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(10)
                except subprocess.TimeoutExpired:
                    process.kill()


def _wait_for(target: Path, process: subprocess.Popen) -> bytes:
    """The finished file. Edge may hand the work to another process and leave
    early, or stay open after it is done, so the file itself is what counts."""
    until = time.monotonic() + WAIT_SECONDS
    left_at = None
    while time.monotonic() < until:
        try:
            content = target.read_bytes()
        except OSError:
            content = b""
        if content.startswith(b"%PDF") and content.rstrip().endswith(b"%%EOF"):
            return content
        if process.poll() is not None:
            left_at = left_at or time.monotonic()
            if time.monotonic() - left_at > 15:
                break
        time.sleep(0.2)
    raise ApiError("التقرير متعملش. اقفل المتصفح وجرّب تاني.", code="print", detail=f"exit {process.poll()}")


# ------------------------------------------------------------ by itself


def after_refresh(source: str) -> None:
    """Makes last month's report once its numbers are all in. Months that ended
    before the dashboard was first used are left for the owner to ask for."""
    from .sync import keeper

    today = util.today()
    since = db.setting("first_used")
    if not since:
        since = today.isoformat()
        db.set_setting("first_used", since)
    if not db.setting("report_auto", True) or today.day < SETTLED_AFTER:
        return
    month = util.add_months(util.month_of(today), -1)
    end = util.month_bounds(month)[1]
    held = db.setting(f"report:{month}") or {}
    if end < since or held.get("until") == end or held.get("tried") == today.isoformat():
        return
    with keeper.lock:
        if keeper.running:
            return
    good = db.value("SELECT max(finished_at) FROM sync_log WHERE source='store' AND ok=1")
    if not good or util.riyadh_day(good) <= end:
        return
    if any((db.setting(f"ads_until:{platform}") or end) < end for platform in PLATFORMS):
        return
    db.set_setting(f"report:{month}", {**held, "tried": today.isoformat()})
    try:
        make(month)
        log.info("the report of %s was made", month)
    except ApiError as error:
        log.warning("the report of %s: %s (%s)", month, error.message, error.detail)
