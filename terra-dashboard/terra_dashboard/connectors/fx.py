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
PAST_DAYS = 800
WANTED = [code for code in CURRENCIES if code != "SAR"]
# A rate outside these is a broken file, not a real change.
SANE = {"EGP": (5, 60), "USD": (0.2, 0.33)}


def _read(url: str) -> dict | None:
    """The rates in one file: {} when it has none, None when it is out of reach."""
    try:
        status, content = net.request("GET", url, retries=1, timeout=20)
    except ApiError:
        return None
    if status == 404:
        return {}
    if status != 200 or not isinstance(content, dict):
        return None
    table = content.get("sar") or content.get("rates") or {}
    rates = {}
    for code in WANTED:
        value = util.num(table.get(code.lower()) or table.get(code))
        low, high = SANE[code]
        if value and low <= value <= high:
            rates[code] = value
    return rates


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
    _save(util.today().isoformat(), found)
    _fill_past(progress)
    return f"الريال = {found.get('EGP', 0):.2f} جنيه"


def days_missing() -> list[str]:
    """Past days that have ads in pounds and no rate of their own yet, newest first."""
    return [row["day"] for row in db.rows(
        "SELECT DISTINCT day FROM ad_daily WHERE currency='EGP' AND spend > 0 AND day >= ? AND day < ? "
        "AND day NOT IN (SELECT day FROM fx WHERE currency='EGP') ORDER BY day DESC",
        (util.today() - timedelta(days=PAST_DAYS)).isoformat(), util.today().isoformat(),
    )]


def _of(day: str) -> dict | None:
    answer = None
    for url in PAST:
        rates = _read(url.format(day=day))
        if rates:
            return rates
        answer = rates if answer is None else answer
    return answer


def _fill_past(progress) -> None:
    """Also reads the days that an ad account brings while this runs."""
    seen, early, near = set(), [], None
    while waiting := [day for day in days_missing() if day not in seen]:
        for index, day in enumerate(waiting):
            rates = _of(day)
            if rates is None:
                return  # The next run goes on from here.
            seen.add(day)
            # The list misses a day now and then; the closest day read stands in.
            near = rates or near
            early.append(day)
            if near:
                for late in early:
                    _save(late, near)
                early = []
            progress("بنجيب سعر الصرف القديم", (index + 1) / len(waiting))
