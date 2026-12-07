"""Background worker: runs due jobs. Started at Windows login, or on demand by the MCP server."""

from __future__ import annotations

import logging
import os
import socket
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from logging.handlers import RotatingFileHandler

from . import db, engine, paths

LOCK_PORT = int(os.environ.get("SOCIAL_PUBLISHER_PORT", "47831"))
POLL_SECONDS = 3

log = logging.getLogger("social_publisher.worker")


def _setup_logging() -> None:
    handler = RotatingFileHandler(paths.logs_dir() / "worker.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)


def is_running() -> bool:
    try:
        with socket.create_connection(("127.0.0.1", LOCK_PORT), timeout=0.5):
            return True
    except OSError:
        return False


def _acquire_instance_lock() -> socket.socket | None:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if sys.platform != "win32":
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("127.0.0.1", LOCK_PORT))
    except OSError:
        s.close()
        return None
    s.listen(8)
    s.setblocking(False)
    return s


def _drain(lock: socket.socket) -> None:
    """Accept and close liveness probes so they don't pile up."""
    while True:
        try:
            conn, _ = lock.accept()
            conn.close()
        except (BlockingIOError, OSError):
            return


def run(once: bool = False, max_workers: int = 3) -> None:
    _setup_logging()
    db.init()
    lock = _acquire_instance_lock()
    if lock is None:
        print("العامل شغال بالفعل.")
        return
    reset = db.reset_stale_running()
    if reset:
        log.info("re-queued %s jobs left running by a previous worker", reset)
    log.info("worker started (data: %s)", paths.data_dir())
    pool = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="job")
    try:
        while True:
            _drain(lock)
            for job in db.claim_due_jobs():
                log.info("running job %s (%s) for account %s", job["id"], job["kind"], job["account_id"])
                pool.submit(_safe_run, job)
            if once:
                break
            time.sleep(POLL_SECONDS)
    except KeyboardInterrupt:
        pass
    finally:
        pool.shutdown(wait=True)
        lock.close()


def _safe_run(job: dict) -> None:
    try:
        result = engine.run_job(job)
        log.info("job %s -> %s %s", job["id"], result["status"], result.get("result_url") or result.get("error") or "")
    except Exception:  # noqa: BLE001
        log.exception("job %s crashed the runner", job["id"])
        db.update_job(job["id"], status="failed", error="خطأ داخلي، راجع worker.log")


def ensure_running(wait: float = 8.0) -> bool:
    """Start the worker in the background if it isn't running."""
    if is_running():
        return True
    exe = sys.executable
    kwargs: dict = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL,
                    "close_fds": True}
    if sys.platform == "win32":
        pythonw = os.path.join(os.path.dirname(exe), "pythonw.exe")
        if os.path.exists(pythonw):
            exe = pythonw
        kwargs["creationflags"] = 0x00000008 | 0x00000200 | 0x08000000  # DETACHED | NEW_GROUP | NO_WINDOW
    else:
        kwargs["start_new_session"] = True
    subprocess.Popen([exe, "-m", "social_publisher", "worker"], **kwargs)
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        if is_running():
            return True
        time.sleep(0.3)
    return is_running()
