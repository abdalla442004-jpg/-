"""Schedule times. Anything without a timezone is Saudi time (Asia/Riyadh)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

RIYADH = ZoneInfo("Asia/Riyadh")


def parse_schedule(value: str | None) -> datetime | None:
    """None/''/'now' -> None (publish now). ISO string -> aware UTC datetime."""
    if value is None:
        return None
    v = value.strip()
    if v.lower() in ("", "now", "الان", "الآن", "دلوقتي"):
        return None
    if v.startswith("+") and v[-1] in "mhd":  # relative: +30m, +2h, +1d
        n = int(v[1:-1])
        delta = {"m": timedelta(minutes=n), "h": timedelta(hours=n), "d": timedelta(days=n)}[v[-1]]
        return datetime.now(timezone.utc) + delta
    dt = datetime.fromisoformat(v.replace("Z", "+00:00").replace(" ", "T", 1))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=RIYADH)
    return dt.astimezone(timezone.utc)


def to_riyadh(iso_utc: str) -> str:
    dt = datetime.fromisoformat(iso_utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(RIYADH).strftime("%Y-%m-%d %H:%M")


def now_riyadh() -> str:
    return datetime.now(RIYADH).strftime("%Y-%m-%d %H:%M (%A)")
