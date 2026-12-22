"""Daily exchange rates from a free public list, with two backups.

Nothing is sent: these are plain files holding every currency for one day.
"""

from __future__ import annotations

from datetime import timedelta

from .. import db, net, util
from ..money import CURRENCIES
from ..net import ApiError

LATEST = (
    "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/sar.min.json",
    "https://latest.currency-api.pages.dev/v1/currencies/sar.min.json",
)
PAST = (
    "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@{day}/v1/currencies/sar.min.json",
    "https://{day}.currency-api.pages.dev/v1/currencies/sar.min.json",
)
OTHER = "https://open.er-api.com/v6/latest/SAR"
PAST_PER_RUN = 60
WANTED = [code for code in CURRENCIES if code != "SAR"]
# A rate outside these is a broken file, not a real change.
SANE = {"EGP": (5, 60), "USD": (0.2, 0.33)}


def _read(url: str) -> tuple[str, dict] | None:
    try:
        status, content = net.request("GET", url, retries=1, timeout=20)
    except ApiError:
        return None
    if status != 200 or not isinstance(content, dict):
        return None
    table = content.get("sar") or content.get("rates") or {}
    rates = {}
    for code in WANTED:
        value = util.num(table.get(code.lower()) or table.get(code))
        low, high = SANE[code]
        if value and low <= value <= high:
            rates[code] = value
    return (str(content.get("date") or util.today().isoformat())[:10], rates) if rates else None


def _save(day: str, rates: dict) -> None:
    with db.writing() as connection:
        db.upsert(connection, "fx", ("currency", "day"), [
            {"currency": code, "day": day, "per_sar": value} for code, value in rates.items()
        ])


def sync(progress=lambda text, share=None: None) -> str:
    progress("بنقرا سعر الصرف")
    found = None
    for url in (*LATEST, OTHER):
        found = _read(url)
        if found:
            break
    if not found:
        saved = db.value("SELECT max(day) FROM fx")
        raise ApiError("مقدرناش نجيب سعر الصرف النهارده. " + (
            "آخر سعر محفوظ شغّال." if saved else "اكتبه بإيدك من الإعدادات لحد ما يرجع."), code="offline")
    _save(util.today().isoformat(), found[1])
    _fill_past(progress)
    return f"الريال = {found[1].get('EGP', 0):.2f} جنيه"


def _fill_past(progress) -> None:
    """The rate of each past day that has ads, newest first, a few on each run."""
    first = (util.today() - timedelta(days=800)).isoformat()
    waiting = [row["day"] for row in db.rows(
        "SELECT DISTINCT day FROM ad_daily WHERE currency='EGP' AND spend > 0 AND day >= ? AND day < ? "
        "AND day NOT IN (SELECT day FROM fx WHERE currency='EGP') ORDER BY day DESC LIMIT ?",
        first, util.today().isoformat(), PAST_PER_RUN,
    )]
    skipped, good = [], None
    for index, day in enumerate(waiting):
        found = next(filter(None, (_read(url.format(day=day)) for url in PAST)), None)
        if found:
            good = found[1]
            _save(day, good)
        else:
            skipped.append(day)
            if len(skipped) >= 5 and good is None:
                return
        progress("بنجيب سعر الصرف القديم", (index + 1) / len(waiting))
    if good:
        # The list misses a day now and then; the closest day read stands in.
        for day in skipped:
            _save(day, good)
