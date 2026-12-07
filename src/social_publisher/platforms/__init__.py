"""Platform registry."""

from __future__ import annotations

from .base import NeedsUserAction, Platform, Post, PublishError, PublishResult

_REGISTRY: dict[str, Platform] = {}

ALIASES = {
    "ig": "instagram", "insta": "instagram", "انستجرام": "instagram", "انستا": "instagram",
    "tt": "tiktok", "تيك توك": "tiktok", "تيكتوك": "tiktok",
    "yt": "youtube", "يوتيوب": "youtube", "shorts": "youtube",
    "fb": "facebook", "فيسبوك": "facebook", "فيس": "facebook",
    "snap": "snapchat", "سناب": "snapchat", "سناب شات": "snapchat",
}

PLATFORMS = ("instagram", "tiktok", "youtube", "facebook", "snapchat")


def canonical(name: str) -> str:
    n = name.strip().lower()
    n = ALIASES.get(n, n)
    if n not in PLATFORMS:
        raise ValueError(f"منصة غير معروفة: {name}. المتاح: {', '.join(PLATFORMS)}")
    return n


def register(platform: Platform) -> None:
    _REGISTRY[platform.name] = platform


def get(name: str) -> Platform:
    name = canonical(name)
    if name not in _REGISTRY:
        if name == "instagram":
            from .instagram import Instagram

            register(Instagram())
        else:
            from .browser import BrowserPlatform

            register(BrowserPlatform(name))
    return _REGISTRY[name]


__all__ = [
    "NeedsUserAction", "Platform", "Post", "PublishError", "PublishResult",
    "PLATFORMS", "canonical", "get", "register",
]
