"""Where the tool keeps its data on disk."""

from __future__ import annotations

import os
import sys
from pathlib import Path

APP_NAME = "SocialPublisher"


def data_dir() -> Path:
    override = os.environ.get("SOCIAL_PUBLISHER_HOME")
    if override:
        base = Path(override)
    elif sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) / APP_NAME
    else:
        base = Path.home() / ".social_publisher"
    base.mkdir(parents=True, exist_ok=True)
    return base


def sub(name: str) -> Path:
    p = data_dir() / name
    p.mkdir(parents=True, exist_ok=True)
    return p


def db_path() -> Path:
    return data_dir() / "publisher.db"


def sessions_dir() -> Path:
    return sub("sessions")


def browser_profiles_dir() -> Path:
    return sub("browser_profiles")


def screenshots_dir() -> Path:
    return sub("screenshots")


def logs_dir() -> Path:
    return sub("logs")


def media_dir() -> Path:
    override = os.environ.get("SOCIAL_PUBLISHER_MEDIA")
    if override:
        p = Path(override)
        p.mkdir(parents=True, exist_ok=True)
        return p
    if sys.platform == "win32":
        # Easy to find for the user: Documents\SocialPublisher Media
        p = Path.home() / "Documents" / "SocialPublisher Media"
        p.mkdir(parents=True, exist_ok=True)
        return p
    return sub("media")
