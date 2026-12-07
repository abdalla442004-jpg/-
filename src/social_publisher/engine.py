"""Runs one job (publish or login) and records the outcome."""

from __future__ import annotations

import logging
import threading
from datetime import timedelta

from . import db, media, platforms
from .platforms import NeedsUserAction, Post, PublishError

log = logging.getLogger(__name__)

_account_locks: dict[int, threading.Lock] = {}
_locks_guard = threading.Lock()

RETRY_DELAY = timedelta(minutes=2)


def account_lock(account_id: int) -> threading.Lock:
    with _locks_guard:
        return _account_locks.setdefault(account_id, threading.Lock())


def run_job(job: dict) -> dict:
    account = db.get_account(job["account_id"])
    if account is None:
        db.update_job(job["id"], status="failed", error="الحساب اتمسح")
        return db.get_job(job["id"])
    with account_lock(account["id"]):
        try:
            platform = platforms.get(account["platform"])
            if job["kind"] == "login":
                msg = platform.login(account, interactive=True)
                db.update_account(account["id"], status="ok", last_login_at=db.iso(db.now_utc()), last_error=None)
                db.update_job(job["id"], status="done", result_url=None, error=None, caption=msg)
            else:
                files = [media.resolve(m) for m in job["media"]]
                post = Post(files=files, caption=job["caption"], title=job["title"], post_type=job["post_type"])
                result = platform.publish(account, post)
                db.update_account(account["id"], status="ok", last_error=None)
                db.update_job(job["id"], status="done", result_url=result.url, error=result.note)
        except FileNotFoundError as e:
            db.update_job(job["id"], status="failed", error=str(e))
        except NeedsUserAction as e:
            db.update_account(account["id"], status="needs_action", last_error=str(e))
            db.update_job(job["id"], status="needs_action", error=_with_shot(str(e), e.screenshot))
        except PublishError as e:
            _retry_or_fail(job, str(e), e.retryable, e.screenshot)
        except Exception as e:  # noqa: BLE001 - network errors, site changes, etc.
            log.exception("job %s crashed", job["id"])
            _retry_or_fail(job, f"{type(e).__name__}: {e}", True, None)
    return db.get_job(job["id"])


def _with_shot(msg: str, shot: str | None) -> str:
    return f"{msg}\n(صورة الشاشة: {shot})" if shot else msg


def _retry_or_fail(job: dict, msg: str, retryable: bool, shot: str | None) -> None:
    attempts = (db.get_job(job["id"]) or job)["attempts"]
    if retryable and job["kind"] == "publish" and attempts < db.MAX_ATTEMPTS:
        db.update_job(
            job["id"],
            status="pending",
            scheduled_at=db.iso(db.now_utc() + RETRY_DELAY * attempts),
            error=_with_shot(f"محاولة {attempts} فشلت وهتتعاد تلقائياً: {msg}", shot),
        )
    else:
        db.update_job(job["id"], status="failed", error=_with_shot(msg, shot))
