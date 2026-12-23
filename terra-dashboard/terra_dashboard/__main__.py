"""Starts the dashboard.

    python -m terra_dashboard          run it (does nothing if already running)
    python -m terra_dashboard open     run it if needed, then open the browser
    python -m terra_dashboard health   print the version that is running
    python -m terra_dashboard setup    shortcuts and such, called by the installer
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from logging.handlers import RotatingFileHandler

from . import __version__, paths


def _log_to_file() -> None:
    handler = RotatingFileHandler(paths.log_file(), maxBytes=1_000_000, backupCount=2, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logging.basicConfig(level=logging.INFO, handlers=[handler])


def running() -> str | None:
    """The version answering on our port, or None."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"http://{paths.HOST}:{paths.PORT}/health", timeout=3) as answer:
            content = json.loads(answer.read(2000))
    except (OSError, ValueError, urllib.error.URLError):
        return None
    return content.get("version") if content.get("app") == "terra-dashboard" else None


def serve() -> int:
    from . import reports, server
    from .connectors import google_auth
    from .sync import keeper

    _log_to_file()
    log = logging.getLogger("terra")
    if running():
        return 0
    try:
        service = server.create()
    except OSError as error:
        log.error("port %s is taken: %s", paths.PORT, error)
        return 1
    log.info("version %s started", __version__)
    keeper.after = reports.after_refresh
    keeper.start()
    threading.Thread(target=google_auth.drop_merchant, name="merchant", daemon=True).start()
    try:
        service.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        keeper.stop()
    return 0


def start_in_background() -> bool:
    if running():
        return True
    options = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    program = sys.executable
    if os.name == "nt":
        quiet = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
        program = quiet if os.path.exists(quiet) else sys.executable
        options["creationflags"] = subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS
        options["close_fds"] = True
    else:
        options["start_new_session"] = True
    subprocess.Popen([program, "-m", "terra_dashboard"], cwd=str(paths.WEB_DIR.parent.parent), **options)
    for _ in range(60):
        time.sleep(0.5)
        if running():
            return True
    return False


def main(arguments: list[str]) -> int:
    action = arguments[0] if arguments else "serve"
    if action == "open":
        if not start_in_background():
            if os.name == "nt":
                import ctypes

                ctypes.windll.user32.MessageBoxW(
                    None, "لوحة تيرا مفتحتش. اعمل إعادة تشغيل للجهاز وجرّب تاني، ولو فضلت كده شغّل ملف التثبيت.",
                    "لوحة تيرا ستور", 0x10 | 0x180000,
                )
            return 1
        webbrowser.open(f"http://{paths.HOST}:{paths.PORT}/")
        return 0
    if action == "health":
        version = running()
        if sys.stdout:
            print(version or "not running")
        return 0 if version else 1
    if action == "setup":
        from . import windows

        return windows.setup()
    return serve()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
