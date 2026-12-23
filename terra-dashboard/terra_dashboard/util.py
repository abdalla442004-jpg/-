"""Dates and numbers, shared by every other module.

Store days are Riyadh days. Riyadh has no summer time, so a fixed offset is
exact and avoids needing a time zone database on Windows.
"""

from __future__ import annotations

import math
import re
from calendar import monthrange
from datetime import date, datetime, timedelta, timezone

RIYADH = timezone(timedelta(hours=3), "Asia/Riyadh")
_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹٫٬", "01234567890123456789.,")
MONTHS_AR = [
    "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
    "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
]


def now() -> datetime:
    return datetime.now(timezone.utc)


def now_iso() -> str:
    return now().strftime("%Y-%m-%dT%H:%M:%SZ")


def today() -> date:
    return now().astimezone(RIYADH).date()


def parse_ts(value) -> datetime | None:
    """Reads the time formats an API may send. A time without a zone is UTC."""
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        seconds = value / 1000 if value > 1e11 else value
        try:
            return datetime.fromtimestamp(seconds, timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    text = str(value).strip().translate(_DIGITS)
    if re.fullmatch(r"\d{10,13}", text):
        return parse_ts(int(text))
    text = text.replace("Z", "+00:00").replace("z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def riyadh_day(value) -> str | None:
    moment = parse_ts(value)
    return moment.astimezone(RIYADH).date().isoformat() if moment else None


def iso_utc(value) -> str | None:
    moment = parse_ts(value)
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if moment else None


def to_date(value) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value)[:10])


def day_list(start, end) -> list[str]:
    first, last = to_date(start), to_date(end)
    return [(first + timedelta(days=i)).isoformat() for i in range((last - first).days + 1)]


def month_bounds(month: str) -> tuple[str, str]:
    year, number = (int(part) for part in month.split("-")[:2])
    return f"{year:04d}-{number:02d}-01", f"{year:04d}-{number:02d}-{monthrange(year, number)[1]:02d}"


def month_of(day) -> str:
    return str(day)[:7]


def add_months(month: str, count: int) -> str:
    year, number = (int(part) for part in month.split("-")[:2])
    index = year * 12 + (number - 1) + count
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


def day_name(day) -> str:
    """22 ديسمبر, with the year only when it is not this one."""
    moment = to_date(day)
    year = "" if moment.year == today().year else f" {moment.year}"
    return f"{moment.day} {MONTHS_AR[moment.month - 1]}{year}"


def month_name(month: str) -> str:
    year, number = month.split("-")[:2]
    return f"{MONTHS_AR[int(number) - 1]} {year}"


def previous_range(start, end, by_month: bool = False) -> tuple[str, str]:
    """The period to compare with: a whole month against the month before it,
    part of a month (when asked) against the same days of the month before, and
    anything else against the same number of days just before."""
    first, last = to_date(start), to_date(end)
    month = month_of(first)
    before = month_bounds(add_months(month, -1))
    if (first.isoformat(), last.isoformat()) == month_bounds(month):
        return before
    if by_month and first.day == 1 and month_of(last) == month:
        return before[0], min(before[1], f"{before[0][:8]}{last.day:02d}")
    length = (last - first).days + 1
    return (first - timedelta(days=length)).isoformat(), (first - timedelta(days=1)).isoformat()


def chunks(start, end, size: int):
    """Splits a range into pieces of at most `size` days, newest first."""
    first, last = to_date(start), to_date(end)
    while last >= first:
        begin = max(first, last - timedelta(days=size - 1))
        yield begin.isoformat(), last.isoformat()
        last = begin - timedelta(days=1)


def num(value, default: float | None = None) -> float | None:
    """Reads a number written in any of the ways exports write them."""
    if value is None or isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(value) else default
    text = str(value).translate(_DIGITS).replace("\u2212", "-").strip()
    negative = bool(re.fullmatch(r"\(.*\)", text))
    text = re.sub(r"(?<=\d)[\s\u00a0\u202f'](?=\d{3}(?!\d))", "", text)
    found = re.search(r"[-+]?(?:\d[\d.,]*|\.\d+)(?:[eE][-+]?\d+)?", text)
    if not found:
        return default
    text = found.group().rstrip(".,")
    if "," in text and "." in text:
        # The separator that comes last is the decimal one.
        if text.rfind(",") > text.rfind("."):
            text = text.replace(".", "").replace(",", ".")
        else:
            text = text.replace(",", "")
    elif "," in text:
        whole, _, tail = text.rpartition(",")
        grouped = re.fullmatch(r"[+-]?\d{1,3}(,\d{3})+", text)
        text = text.replace(",", "") if grouped else whole.replace(",", "") + "." + tail
    try:
        result = float(text)
    except ValueError:
        return default
    if not math.isfinite(result):
        return default
    return -abs(result) if negative else result


def counted(count: int, one: str, two: str, few: str, many: str) -> str:
    """A number with its noun, the way Arabic counts: منتج، منتجين، 3 منتجات، 11 منتج."""
    if count == 1:
        return one
    if count == 2:
        return two
    return f"{count:,} {few if 3 <= count % 100 <= 10 else many}"


def orders(count: int) -> str:
    return counted(count, "طلب واحد", "طلبين", "طلبات", "طلب")


def products(count: int) -> str:
    return counted(count, "منتج واحد", "منتجين", "منتجات", "منتج")


def campaigns(count: int) -> str:
    return counted(count, "حملة واحدة", "حملتين", "حملات", "حملة") if count else "مفيش حملات"


def ratio(top: float | None, bottom: float | None) -> float | None:
    if top is None or not bottom:
        return None
    return top / bottom


def clean_name(value) -> str:
    """A name reduced to what matters when matching it with another copy."""
    text = str(value or "").translate(_DIGITS).lower()
    text = re.sub(r"[\u064b-\u0652\u0640\u200e\u200f\u202a-\u202e\u2066-\u2069]", "", text)
    text = re.sub("[أإآ]", "ا", text).replace("ى", "ي").replace("ة", "ه")
    return re.sub(r"[\W_]+", " ", text, flags=re.UNICODE).strip()
