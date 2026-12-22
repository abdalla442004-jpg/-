"""Exchange rates, product costs, payment fees and fixed expenses.

Everything ends up in riyals. A value that is not known stays unknown (None):
it is never replaced with zero, so a missing cost cannot look like a profit.
"""

from __future__ import annotations

from bisect import bisect_right
from calendar import monthrange
from collections import defaultdict

from . import db, util

BASE = "SAR"
CURRENCIES = ("SAR", "EGP", "USD")
USD_PEG = 1 / 3.75  # the riyal has been fixed to the dollar since 1986
ALWAYS = "2000-01-01"
FREE_METHODS = ("wallet", "bank", "transfer", "محفظ", "تحويل", "cash", "cod", "free", "مجان")


class Rates:
    """How many units of a currency one riyal buys, day by day."""

    def __init__(self) -> None:
        manual = db.setting("fx_manual", {}) or {}
        self.manual = {code: value for code, value in manual.items() if value}
        self.days: dict[str, list[str]] = defaultdict(list)
        self.values: dict[str, list[float]] = defaultdict(list)
        for item in db.rows("SELECT currency, day, per_sar FROM fx ORDER BY currency, day"):
            self.days[item["currency"]].append(item["day"])
            self.values[item["currency"]].append(item["per_sar"])
        self.missing: set[str] = set()

    def per_sar(self, currency: str, day: str) -> float | None:
        if currency == BASE:
            return 1.0
        if currency in self.manual:
            return self.manual[currency]
        days = self.days.get(currency)
        if days:
            index = bisect_right(days, day) - 1
            return self.values[currency][max(index, 0)]
        if currency == "USD":
            return USD_PEG
        self.missing.add(currency)
        return None

    def to_sar(self, amount: float, currency: str, day: str) -> float | None:
        if not amount:
            return 0.0
        rate = self.per_sar(currency, day)
        return None if not rate else amount / rate

    def exact(self, currency: str, day: str) -> bool:
        return currency == BASE or day in self.days.get(currency, ())


class Costs:
    """What each product costs, with the date each price started."""

    def __init__(self, rates: Rates) -> None:
        self.rates = rates
        self.entries: dict[str, list[dict]] = defaultdict(list)
        for item in db.rows("SELECT * FROM product_costs ORDER BY product_id, valid_from"):
            self.entries[item["product_id"]].append(item)

    def entry(self, product_id: str, day: str) -> dict | None:
        """The price in force on a day. A day before the first price uses the first."""
        found = None
        for item in self.entries.get(product_id, ()):
            if found is None or item["valid_from"] <= day:
                found = item
        return found

    def unit(self, product_id: str, day: str) -> float | None:
        item = self.entry(product_id, day)
        if item is None:
            return None
        return self.rates.to_sar(item["amount"] / max(item["customers"], 1), item["currency"], day)


class Fees:
    """What the payment gateway keeps from each order."""

    def __init__(self) -> None:
        saved = db.setting("fees", {}) or {}
        self.default = saved.get("default")
        self.methods = saved.get("methods", {}) or {}

    @staticmethod
    def is_free(method: str) -> bool:
        name = (method or "").lower()
        return any(word in name for word in FREE_METHODS)

    def rule(self, method: str) -> dict | None:
        if method in self.methods:
            return self.methods[method]
        if self.is_free(method):
            return {"percent": 0, "fixed": 0, "vat": 0}
        return self.default

    def of(self, method: str, total: float) -> float | None:
        if total <= 0:
            return 0.0
        rule = self.rule(method)
        if rule is None:
            return None
        base = total * (rule.get("percent") or 0) / 100 + (rule.get("fixed") or 0)
        return base * (1 + (rule.get("vat") or 0) / 100)


class Expenses:
    """Fixed monthly expenses, spread evenly over the days of each month."""

    def __init__(self, rates: Rates) -> None:
        self.rates = rates
        self.items = db.rows("SELECT * FROM expenses ORDER BY id")

    @staticmethod
    def active(item: dict, month: str) -> bool:
        return item["start_month"] <= month and (not item["end_month"] or month <= item["end_month"])

    def on(self, day: str) -> float:
        month = util.month_of(day)
        total = 0.0
        for item in self.items:
            if self.active(item, month):
                total += self.share(item, day) or 0.0
        return total

    def share(self, item: dict, day: str) -> float | None:
        year, number = (int(part) for part in day.split("-")[:2])
        return self.rates.to_sar(item["amount"] / monthrange(year, number)[1], item["currency"], day)

    def over(self, days: list[str]) -> list[dict]:
        """What each expense adds up to over the given days."""
        result = []
        for item in self.items:
            counted = [day for day in days if self.active(item, util.month_of(day))]
            if counted:
                result.append({**item, "sar": sum(self.share(item, day) or 0.0 for day in counted)})
        return sorted(result, key=lambda entry: -entry["sar"])


def ad_extra() -> float:
    """Anything charged on top of the ad spend, as a fraction. Zero unless set."""
    return (util.num(db.setting("ad_extra_percent"), 0) or 0) / 100
