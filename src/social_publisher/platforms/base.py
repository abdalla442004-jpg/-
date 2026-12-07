"""Common platform interface."""

from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path

from .. import db


class PublishError(Exception):
    """Publishing failed. retryable=False means trying again won't help."""

    def __init__(self, message: str, retryable: bool = True, screenshot: str | None = None):
        super().__init__(message)
        self.retryable = retryable
        self.screenshot = screenshot


class NeedsUserAction(PublishError):
    """The platform needs the human (code, captcha, password)."""

    def __init__(self, message: str, screenshot: str | None = None):
        super().__init__(message, retryable=False, screenshot=screenshot)


@dataclass
class PublishResult:
    url: str | None = None
    media_id: str | None = None
    note: str | None = None


@dataclass
class Post:
    files: list[Path]
    caption: str
    title: str
    post_type: str  # photo | carousel | reel | video | story


def ask_user(account_id: int | None, message: str, timeout: float = 600, poll: float = 2.0) -> str:
    """Create a prompt the user answers from Claude (submit_verification_code) and wait for it."""
    prompt_id = db.create_prompt(message, account_id)
    deadline = time.monotonic() + timeout
    try:
        while time.monotonic() < deadline:
            p = db.get_prompt(prompt_id)
            if p and p["status"] == "answered":
                return (p["answer"] or "").strip()
            time.sleep(poll)
    finally:
        db.close_prompt(prompt_id)
    raise NeedsUserAction(f"انتهى وقت انتظار الرد على: {message}")


def wait_for_user(account_id: int | None, message: str, done, timeout: float = 600, poll: float = 2.0,
                  sleep=time.sleep) -> bool:
    """Show a prompt and wait until done() is true or the user answers it.

    Pass sleep=lambda s: page.wait_for_timeout(s * 1000) while a browser page is open.
    """
    prompt_id = db.create_prompt(message, account_id)
    deadline = time.monotonic() + timeout
    try:
        while time.monotonic() < deadline:
            try:
                if done():
                    return True
            except Exception:  # noqa: BLE001
                pass
            p = db.get_prompt(prompt_id)
            if p and p["status"] == "answered":
                return bool(done())
            sleep(poll)
        return False
    finally:
        db.close_prompt(prompt_id)


class Platform:
    name: str = ""
    display_name: str = ""
    post_types: tuple[str, ...] = ()

    def login(self, account: dict, interactive: bool = True) -> str:
        raise NotImplementedError

    def publish(self, account: dict, post: Post) -> PublishResult:
        raise NotImplementedError

    def normalize_type(self, post_type: str, files: list[Path]) -> str:
        return post_type
