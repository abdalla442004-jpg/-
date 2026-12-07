"""Finds media files: a full path, a name inside the media folder, or a URL to download."""

from __future__ import annotations

import hashlib
from pathlib import Path
from urllib.parse import urlparse

from . import paths

VIDEO_EXT = {".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic"}


def kind(path: str | Path) -> str:
    ext = Path(str(path)).suffix.lower()
    if ext in VIDEO_EXT:
        return "video"
    if ext in IMAGE_EXT:
        return "image"
    return "unknown"


def resolve(item: str) -> Path:
    item = item.strip().strip('"')
    if item.startswith(("http://", "https://")):
        return download(item)
    p = Path(item).expanduser()
    if p.is_file():
        return p.resolve()
    candidate = paths.media_dir() / item
    if candidate.is_file():
        return candidate.resolve()
    # match by name without extension, or case-insensitively
    lower = item.lower()
    for f in paths.media_dir().rglob("*"):
        if f.is_file() and (f.name.lower() == lower or f.stem.lower() == lower):
            return f.resolve()
    raise FileNotFoundError(f"الملف مش موجود: {item} (دوّرت كمان في فولدر الميديا {paths.media_dir()})")


def download(url: str) -> Path:
    import httpx

    from . import proxy

    target_dir = paths.media_dir() / "downloads"
    target_dir.mkdir(parents=True, exist_ok=True)
    name = Path(urlparse(url).path).name or "file"
    digest = hashlib.sha1(url.encode()).hexdigest()[:8]
    target = target_dir / f"{digest}_{name}"
    if target.exists():
        return target
    cfg = proxy.load()
    with httpx.Client(proxy=cfg.url() if cfg else None, timeout=120, follow_redirects=True) as c:
        with c.stream("GET", url) as r:
            r.raise_for_status()
            if not Path(name).suffix:
                ctype = r.headers.get("content-type", "")
                ext = {"video/mp4": ".mp4", "image/jpeg": ".jpg", "image/png": ".png"}.get(ctype.split(";")[0])
                if ext:
                    target = target.with_suffix(ext)
            with open(target, "wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
    return target


def list_media(limit: int = 50) -> list[dict]:
    root = paths.media_dir()
    files = [f for f in root.rglob("*") if f.is_file() and kind(f) != "unknown"]
    files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
    return [
        {
            "name": str(f.relative_to(root)),
            "path": str(f),
            "kind": kind(f),
            "size_mb": round(f.stat().st_size / 1_048_576, 2),
        }
        for f in files[:limit]
    ]


def infer_post_type(files: list[Path], requested: str = "auto") -> str:
    requested = (requested or "auto").lower()
    if requested != "auto":
        return requested
    kinds = [kind(f) for f in files]
    if len(files) > 1:
        return "carousel"
    if kinds and kinds[0] == "video":
        return "reel"
    return "photo"


def make_thumbnail(video: Path) -> Path:
    """Grab one frame as a JPG cover (uses the ffmpeg that ships with imageio-ffmpeg)."""
    import subprocess

    import imageio_ffmpeg

    out = Path(f"{video}.cover.jpg")
    if out.exists() and out.stat().st_mtime >= Path(video).stat().st_mtime:
        return out
    exe = imageio_ffmpeg.get_ffmpeg_exe()
    flags = 0x08000000 if __import__("sys").platform == "win32" else 0  # no console window
    for seek in ("0.5", "0"):
        r = subprocess.run([exe, "-y", "-ss", seek, "-i", str(video), "-frames:v", "1", "-q:v", "2", str(out)],
                           capture_output=True, creationflags=flags)
        if r.returncode == 0 and out.exists() and out.stat().st_size > 0:
            return out
    raise RuntimeError(f"مقدرتش أطلع صورة غلاف من الفيديو: {r.stderr.decode(errors='ignore')[-300:]}")
