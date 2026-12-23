"""Winning or losing: turns orders, costs, ads and expenses into profit.

    profit = paid sales - payment fees - product cost - ads - fixed expenses

Every gap in the data (a product without a cost, a fee nobody wrote, ads not yet
imported) can only lower the profit. That gives an honest rule: a loss is a loss
even with gaps, but a profit with gaps is only "what is left so far".
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from datetime import timedelta

from . import db, util
from .connectors import google_auth
from .money import Costs, Expenses, Fees, Rates, ad_extra, method_name

PAID = ("completed", "paid")
PLATFORMS = {"tiktok": "تيك توك", "google": "جوجل"}
AD_SERVICES = {"tiktok": "tiktok", **dict.fromkeys(google_auth.ADS, "google")}  # each sign-in, and whose ads it opens
PAID_MEDIUMS = {
    "cpc", "ppc", "cpm", "cpv", "paid", "paidsocial", "paid social", "paid_social", "paid-social",
    "paidsearch", "paid search", "paid_search", "ads", "ad", "display", "social_paid", "paid_video",
}
EVEN_SHARE = 0.01  # a profit under 1% of sales counts as breaking even
MIN_COVERAGE = 0.2  # Analytics must have seen this share of orders to be used
MIN_NAMED = 0.7  # and this share of a platform's orders must carry a campaign name


class Book:
    """All the money rules, read once for one calculation."""

    def __init__(self) -> None:
        self.rates = Rates()
        self.costs = Costs(self.rates)
        self.fees = Fees()
        self.expenses = Expenses(self.rates)
        self.ad_factor = 1 + ad_extra()

    def ad_sar(self, amount: float, currency: str, day: str) -> float:
        """Spend in riyals. A missing rate is reported in `rates.missing`."""
        return (self.rates.to_sar(amount, currency, day) or 0.0) * self.ad_factor

    def value_sar(self, amount: float, currency: str, day: str) -> float:
        return self.rates.to_sar(amount, currency, day) or 0.0


def paid_orders(start: str, end: str, book: Book) -> list[dict]:
    """Paid orders with their fee and product cost worked out."""
    marks = ", ".join("?" for _ in PAID)
    found = db.rows(
        f"SELECT id, number, day, total, currency, payment_method, items_known FROM orders "
        f"WHERE day BETWEEN ? AND ? AND status IN ({marks}) ORDER BY day, id",
        start, end, *PAID,
    )
    lines: dict[str, list[dict]] = defaultdict(list)
    for item in db.rows(
        f"SELECT i.order_id, i.product_id, i.name, i.qty, i.price FROM order_items i "
        f"JOIN orders o ON o.id = i.order_id WHERE o.day BETWEEN ? AND ? AND o.status IN ({marks}) "
        f"ORDER BY i.order_id, i.line",
        start, end, *PAID,
    ):
        lines[item["order_id"]].append(item)
    for order in found:
        total = book.rates.to_sar(order["total"], order["currency"], order["day"]) or 0.0
        order["total"] = total
        order["fee"] = book.fees.of(order["payment_method"], total)
        order["items"] = _share_out(order, lines.get(order["id"], []), book)
        order["unknown_sales"] = (
            sum(item["sales"] for item in order["items"] if item["cost"] is None) if order["items"] else total
        )
        order["cost"] = sum(item["cost"] or 0.0 for item in order["items"])
        order["left"] = total - (order["fee"] or 0.0) - order["cost"]
        order["sure"] = bool(order["items"]) and order["fee"] is not None and order["unknown_sales"] <= 0
    return found


def _share_out(order: dict, items: list[dict], book: Book) -> list[dict]:
    """Splits what was really paid (after any coupon) over the order's items."""
    weights = [max(item["qty"] * item["price"], 0) for item in items]
    if not sum(weights):
        weights = [max(item["qty"], 0) or 1 for item in items]
    whole = sum(weights) or 1
    result = []
    for item, weight in zip(items, weights):
        unit = book.costs.unit(item["product_id"], order["day"])
        result.append({
            "product_id": item["product_id"],
            "name": item["name"],
            "qty": item["qty"],
            "sales": order["total"] * weight / whole,
            "fee": None if order["fee"] is None else order["fee"] * weight / whole,
            "cost": None if unit is None else unit * item["qty"],
        })
    return result


def _ad_rows(start: str, end: str, platform: str | None = None) -> list[dict]:
    extra, args = (" AND platform=?", [platform]) if platform else ("", [])
    return db.rows(
        "SELECT * FROM ad_daily d WHERE day BETWEEN ? AND ?" + extra
        + " AND NOT EXISTS (SELECT 1 FROM ad_accounts a WHERE a.platform=d.platform AND a.id=d.account_id"
        " AND a.enabled=0) ORDER BY day",
        start, end, *args,
    )


def summary(start: str, end: str, book: Book | None = None, orders: list[dict] | None = None) -> dict:
    """The profit and loss of a period, in total and day by day."""
    book = book or Book()
    orders = paid_orders(start, end, book) if orders is None else orders
    days = util.day_list(start, end)
    by_day = {
        day: {"day": day, "sales": 0.0, "orders": 0, "fees": 0.0, "cost": 0.0, "ads": 0.0, "fixed": 0.0}
        for day in days
    }
    units, no_items = 0.0, 0
    no_cost: dict[str, dict] = {}
    no_fee: dict[str, int] = defaultdict(int)
    unknown_sales = 0.0
    for order in orders:
        entry = by_day[order["day"]]
        entry["sales"] += order["total"]
        entry["orders"] += 1
        entry["fees"] += order["fee"] or 0.0
        entry["cost"] += order["cost"]
        if order["fee"] is None:
            no_fee[order["payment_method"]] += 1
        unknown_sales += order["unknown_sales"]
        no_items += not order["items"]
        for item in order["items"]:
            units += item["qty"]
            if item["cost"] is None:
                gap = no_cost.setdefault(
                    item["product_id"],
                    {"id": item["product_id"], "name": item["name"], "units": 0.0, "sales": 0.0},
                )
                gap["units"] += item["qty"]
                gap["sales"] += item["sales"]

    for item in db.rows(
        "SELECT day, payment_method AS method, count(*) AS orders FROM orders "
        "WHERE day BETWEEN ? AND ? AND status='refunded' AND total > 0 GROUP BY day, payment_method", start, end,
    ):
        by_day[item["day"]]["fees"] += book.fees.refund(item["method"]) * item["orders"]

    platforms: dict[str, dict] = {}
    for item in _ad_rows(start, end):
        spend = book.ad_sar(item["spend"], item["currency"], item["day"])
        by_day[item["day"]]["ads"] += spend
        entry = platforms.setdefault(item["platform"], _empty_ads())
        _add_ads(entry, item, spend, book)
    for day, entry in by_day.items():
        entry["fixed"] = book.expenses.on(day)
        entry["profit"] = entry["sales"] - entry["fees"] - entry["cost"] - entry["ads"] - entry["fixed"]

    totals = {key: sum(entry[key] for entry in by_day.values()) for key in
              ("sales", "orders", "fees", "cost", "ads", "fixed", "profit")}
    sales = totals["sales"]
    totals["left_before_ads"] = sales - totals["fees"] - totals["cost"]
    totals["units"] = units
    totals["average"] = util.ratio(sales, totals["orders"])
    totals["margin"] = util.ratio(totals["profit"], sales)
    totals["return"] = util.ratio(sales, totals["ads"])
    totals["ad_per_order"] = util.ratio(totals["ads"], totals["orders"])
    known = sales - unknown_sales
    totals["known_cost_share"] = util.ratio(known, sales)
    gaps = _gaps(start, end, book, no_cost, no_fee, no_items)
    found = verdict(totals, gaps)
    return {
        "from": start,
        "to": end,
        "totals": totals,
        "days": [by_day[day] for day in days],
        "platforms": [
            {"platform": key, "name": PLATFORMS.get(key, key), **_ad_ratios(entry)}
            for key, entry in sorted(platforms.items(), key=lambda pair: -pair[1]["spend"])
        ],
        "gaps": gaps,
        "verdict": found,
        # Only complete profits can be held against each other.
        "complete": found in ("win", "loss", "even") and not has_gap(gaps),
        "margin_rate": margin_rate(orders),
    }


def margin_rate(orders: list[dict]) -> float | None:
    """What is left of each riyal of sales after fees and product cost, from the
    orders where both are known. None when those are under half the sales."""
    sales = left = all_sales = 0.0
    for order in orders:
        all_sales += order["total"]
        if order["sure"]:
            sales += order["total"]
            left += order["left"]
    if not all_sales or sales < all_sales / 2:
        return None
    return left / sales


def _empty_ads() -> dict:
    return {"spend": 0.0, "impressions": 0.0, "clicks": 0.0, "purchases": 0.0, "value": 0.0}


def _add_ads(entry: dict, item: dict, spend: float, book: Book) -> None:
    entry["spend"] += spend
    entry["impressions"] += item["impressions"]
    entry["clicks"] += item["clicks"]
    entry["purchases"] += item["purchases"]
    entry["value"] += book.value_sar(item["value"], item["currency"], item["day"])


def _ad_ratios(entry: dict) -> dict:
    return {
        **entry,
        "click_rate": util.ratio(entry["clicks"], entry["impressions"]),
        "click_cost": util.ratio(entry["spend"], entry["clicks"]),
        "purchase_cost": util.ratio(entry["spend"], entry["purchases"]),
        "return": util.ratio(entry["value"], entry["spend"]),
    }


def accounts_read(service: str) -> list[dict]:
    """The ad accounts one sign-in keeps up to date: ticked, and open to it."""
    return db.rows("SELECT * FROM ad_accounts WHERE sign_in=? AND enabled=1 AND access='open'", service)


def account_names() -> dict[tuple, str]:
    """What to call each ad account. Two of one name are told apart by their number."""
    found = db.rows("SELECT platform, id, name FROM ad_accounts")
    same = Counter((item["platform"], item["name"]) for item in found)
    return {
        (item["platform"], item["id"]): item["name"] if item["name"] and same[(item["platform"], item["name"])] == 1
        else f"{item['name'] or 'حساب'} ({item['id'][-4:]})" for item in found
    }


def ads_known(service: str, first: str, last: str) -> None:
    """Remembers which days of spend are in the dashboard. Outside them nothing
    spent and nothing known look the same, and the profit has to say which."""
    since, until = db.setting(f"ads_from:{service}"), db.setting(f"ads_until:{service}")
    db.set_setting(f"ads_from:{service}", min(since or first, first))
    db.set_setting(f"ads_until:{service}", max(until or last, last))


def ads_spans() -> dict[str, tuple[str, str]]:
    """The first and last day of spend that each ads sign-in brought, leaving out
    those the owner took out: nothing more is expected from an email of Google's
    that was unlinked beside another one, nor where every account is unticked."""
    linked = [service for service in google_auth.ADS if google_auth.connected(service)]
    found = {}
    for service in ("tiktok", *(linked or google_auth.ADS[:1])):
        until = db.setting(f"ads_until:{service}")
        if until and db.value("SELECT max(enabled) FROM ad_accounts WHERE sign_in=?", service) != 0:
            found[service] = db.setting(f"ads_from:{service}") or "", until
    return found


def ads_gaps(start: str, end: str) -> dict:
    """The days of a period whose ad spend is not in the dashboard."""
    first_needed = max(start, db.value("SELECT min(day) FROM orders") or start)  # no store, no ads to miss
    last_needed = min(end, util.today().isoformat())
    spans = ads_spans()
    found = {"ads_missing": not spans, "ads_before": [], "ads_behind": []}
    for service, (since, until) in spans.items():
        whose = {"platform": AD_SERVICES[service], "service": service,
                 "name": PLATFORMS.get(service) or google_auth.NAMES[service]}
        if first_needed < since and first_needed <= last_needed:
            found["ads_before"].append({**whose, "from": since})
        if until < last_needed:
            found["ads_behind"].append({**whose, "until": until})
    return found


def ads_complete(gaps: dict) -> bool:
    return not (gaps["ads_missing"] or gaps["ads_before"] or gaps["ads_behind"])


def _gaps(start, end, book, no_cost, no_fee, no_items) -> dict:
    return {
        "store": db.value("SELECT count(*) FROM orders", default=0) == 0,
        "store_loading": bool(db.setting("store_history_from")) and (db.setting("store_history_from") > start),
        "fees": [{"method": method, "name": method_name(method), "orders": count}
                 for method, count in sorted(no_fee.items(), key=lambda pair: -pair[1])],
        "costs": sorted(no_cost.values(), key=lambda item: -item["sales"]),
        "items": no_items,
        "expenses": not book.expenses.items,
        "rates": sorted(book.rates.missing),
        **ads_gaps(start, end),
    }


def has_gap(gaps: dict) -> bool:
    """Something that would lower the profit is still unknown."""
    return bool(gaps["fees"] or gaps["costs"] or gaps["items"] or gaps["rates"]) or not ads_complete(gaps)


def verdict(totals: dict, gaps: dict) -> str:
    """win, loss or even; `so_far` when the profit still has unknown costs."""
    if gaps["store"] or (not totals["orders"] and not totals["ads"] and not totals["fixed"]):
        return "none"
    if gaps["store_loading"]:
        return "loading"
    near = abs(totals["profit"]) <= EVEN_SHARE * totals["sales"]
    if has_gap(gaps):
        return "loss" if totals["profit"] < 0 else "so_far"
    if near:
        return "even"
    return "win" if totals["profit"] > 0 else "loss"


# ---------------------------------------------------------------- products


def products(start: str, end: str, book: Book | None = None, orders: list[dict] | None = None) -> list[dict]:
    """Each product with what it earned before ads, and what a sale can afford."""
    book = book or Book()
    orders = paid_orders(start, end, book) if orders is None else orders
    now = util.today().isoformat()
    table: dict[str, dict] = {}
    for item in db.rows("SELECT * FROM products ORDER BY position, name"):
        table[item["id"]] = {
            "id": item["id"], "name": item["name"], "price": item["price"], "status": item["status"],
            "category": item["category"], "image": item["image"], "in_store": True,
        }
    for order in orders:
        for item in order["items"]:
            entry = table.setdefault(item["product_id"], {
                "id": item["product_id"], "name": item["name"], "price": None, "status": "",
                "category": "", "image": "", "in_store": False,
            })
            entry["units"] = entry.get("units", 0.0) + item["qty"]
            entry["orders"] = entry.get("orders", 0) + 1
            entry["sales"] = entry.get("sales", 0.0) + item["sales"]
            entry["fees"] = entry.get("fees", 0.0) + (item["fee"] or 0.0)
            entry["cost"] = entry.get("cost", 0.0) + (item["cost"] or 0.0)
            if item["cost"] is None:
                entry["cost_gap"] = True
    usual = _usual_method(orders)
    result = []
    for entry in table.values():
        for key in ("units", "orders", "sales", "fees", "cost"):
            entry.setdefault(key, 0)
        current = book.costs.entry(entry["id"], now)
        entry["unit_cost"] = book.costs.unit(entry["id"], now)
        entry["cost_entry"] = (
            {key: current[key] for key in ("amount", "currency", "customers", "valid_from")} if current else None
        )
        entry["history"] = [
            {key: item[key] for key in ("id", "amount", "currency", "customers", "valid_from")}
            for item in book.costs.entries.get(entry["id"], ())
        ]
        known = current is not None and not entry.pop("cost_gap", False)
        entry["known"] = known
        entry["profit"] = entry["sales"] - entry["fees"] - entry["cost"] if known else None
        entry["margin"] = util.ratio(entry["profit"], entry["sales"]) if known else None
        fee = book.fees.of(usual, entry["price"]) if entry["price"] else None
        entry["sale_fee"] = fee
        entry["sale_profit"] = (
            entry["price"] - entry["unit_cost"] - (fee or 0.0)
            if entry["price"] is not None and entry["unit_cost"] is not None else None
        )
        result.append(entry)
    result.sort(key=lambda item: (-item["sales"], not item["in_store"], item["status"] != "active", item["name"]))
    return result


def _usual_method(orders: list[dict]) -> str:
    """The payment method most orders use, for the fee of one typical sale."""
    counts: dict[str, int] = defaultdict(int)
    for order in orders:
        counts[order["payment_method"]] += 1
    if counts:
        return max(counts, key=counts.get)
    found = db.row(
        "SELECT payment_method AS method FROM orders WHERE status IN ('completed', 'paid') "
        "GROUP BY payment_method ORDER BY count(*) DESC LIMIT 1"
    )
    return found["method"] if found else ""


# ---------------------------------------------------------------- campaigns


def _campaign_index() -> tuple[dict, dict]:
    by_id: dict[str, tuple] = {}
    by_name: dict[str, set] = defaultdict(set)
    for item in db.rows("SELECT platform, account_id, id, name FROM campaigns"):
        key = (item["platform"], item["account_id"], item["id"])
        by_id[item["id"]] = key
        by_name[util.clean_name(item["name"])].add(key)
    return by_id, by_name


def channel_of(source: str, medium: str) -> tuple[str, str, bool]:
    """(key, Arabic label, paid) for a visit's source and medium."""
    source, medium = (source or "").lower().strip(), (medium or "").lower().strip()
    paid = medium in PAID_MEDIUMS
    if "tiktok" in source:
        return ("tiktok", "إعلانات تيك توك", True) if paid else ("tiktok_free", "تيك توك من غير إعلان", False)
    if source in ("google", "google.com", "adwords", "googleads"):
        if paid:
            return "google", "إعلانات جوجل", True
        return ("google_free", "بحث جوجل المجاني", False)
    if source in ("(direct)", "direct", ""):
        return "direct", "دخول مباشر", False
    if source in ("(not set)", "(other)"):
        return "unknown", "مصدر غير معروف", False
    names = {
        "instagram": "انستجرام", "ig": "انستجرام", "facebook": "فيسبوك", "fb": "فيسبوك", "snapchat": "سناب شات",
        "youtube": "يوتيوب", "twitter": "إكس", "t.co": "إكس", "x.com": "إكس", "whatsapp": "واتساب", "wa.me": "واتساب",
        "telegram": "تيليجرام", "bing": "بحث بينج", "chatgpt": "ChatGPT", "email": "إيميل", "sms": "رسائل SMS",
    }
    for word, label in names.items():
        if source == word or word in source.replace("www.", "").split(".") or (len(word) > 4 and word in source):
            return f"{word}{'_paid' if paid else ''}", f"إعلانات {label}" if paid else label, paid
    return f"{source}|{'paid' if paid else 'free'}", source, paid


def _place(entry: dict, by_id: dict, by_name: dict):
    """The campaign a recorded visit belongs to, or its platform, or None."""
    if entry["campaign_id"] in by_id:
        return by_id[entry["campaign_id"]]
    key, _, paid = channel_of(entry["source"], entry["medium"])
    named = by_name.get(util.clean_name(entry["campaign"]), ())
    if len(named) == 1:
        return next(iter(named))
    if len(named) > 1:
        same = [item for item in named if item[0] == key]
        if len(same) == 1:
            return same[0]
    return (key, "", "") if paid and key in PLATFORMS else None


def order_links(start: str, end: str, orders: list[dict]) -> tuple[dict[str, dict], dict]:
    """Which paid order each Analytics purchase is, keyed by our order id."""
    first = (util.to_date(start) - timedelta(days=2)).isoformat()
    last = (util.to_date(end) + timedelta(days=2)).isoformat()
    seen = db.rows("SELECT * FROM order_sources WHERE day BETWEEN ? AND ?", first, last)
    if not seen:
        return {}, {"seen": 0, "matched": 0, "share": None}

    def matches(read_order, read_seen) -> dict[str, dict]:
        table = {read_order(order): order for order in orders}
        found = {}
        for item in seen:
            order = table.get(read_seen(item["transaction_id"]))
            # An id and a number can be equal for two different orders, so the
            # day has to agree as well.
            if order and abs((util.to_date(order["day"]) - util.to_date(item["day"])).days) <= 2:
                found[order["id"]] = item
        return found

    def plain(text: str) -> str:
        return text.strip().lower().lstrip("#0")

    def digits(text: str) -> str:
        return re.sub(r"\D", "", text).lstrip("0") or text

    links = max(
        matches(lambda order: plain(order["number"]), plain),
        matches(lambda order: plain(order["id"]), plain),
        matches(lambda order: digits(order["number"]), digits),
        key=len,
    )
    share = util.ratio(len(links), len(orders))
    return links, {"seen": len(seen), "matched": len(links), "share": share}


def campaigns(start: str, end: str, book: Book | None = None, orders: list[dict] | None = None) -> dict:
    """Every campaign: what its platform says next to what the store received."""
    book = book or Book()
    orders = paid_orders(start, end, book) if orders is None else orders
    rate, names = margin_rate(orders), account_names()
    table: dict[tuple, dict] = {}
    for item in db.rows(
        "SELECT c.*, a.currency AS account_currency, a.enabled AS account_enabled "
        "FROM campaigns c LEFT JOIN ad_accounts a ON a.platform=c.platform AND a.id=c.account_id"
    ):
        if item["account_enabled"] == 0:
            continue
        table[(item["platform"], item["account_id"], item["id"])] = {
            "platform": item["platform"], "account_id": item["account_id"], "id": item["id"], "name": item["name"],
            "account_name": names.get((item["platform"], item["account_id"]), ""), "currency": item["account_currency"] or "",
            "state": item["state"], "delivery": item["delivery"], "kind": item["kind"], "budget": item["budget"],
            "budget_kind": item["budget_kind"], "budget_shared": item["budget_shared"], "smart": item["smart"],
            "spend_own": 0.0, **_empty_ads(),
        }
    for item in _ad_rows(start, end):
        key = (item["platform"], item["account_id"], item["campaign_id"])
        entry = table.setdefault(key, {
            "platform": item["platform"], "account_id": item["account_id"], "id": item["campaign_id"],
            "name": item["campaign_id"].removeprefix("name:"), "account_name": names.get(key[:2], ""), "currency": item["currency"],
            "state": "unknown", "delivery": "", "kind": "", "budget": None, "budget_kind": "", "budget_shared": 0,
            "smart": 0, "spend_own": 0.0, **_empty_ads(),
        })
        entry["currency"] = entry["currency"] or item["currency"]
        entry["spend_own"] += item["spend"]
        _add_ads(entry, item, book.ad_sar(item["spend"], item["currency"], item["day"]), book)

    links, coverage = order_links(start, end, orders)
    store, basis = _store_sales(start, end, orders, links, coverage, rate)
    platforms = _platform_views(table, store, basis)
    result = []
    for key in {**table, **store}:
        entry = table.get(key) or {
            "platform": key[0], "account_id": "", "id": "", "name": f"{PLATFORMS[key[0]]}: مبيعات من غير اسم حملة",
            "account_name": "", "currency": "", "state": "unknown", "delivery": "", "kind": "unnamed",
            "budget": None, "budget_kind": "", "budget_shared": 0, "smart": 0, "spend_own": 0.0, **_empty_ads(),
        }
        entry = _ad_ratios(entry)
        named = platforms[entry["platform"]]["named"]
        entry["store"] = _store_view(entry, store.get(key), coverage) if basis and (named or not key[2]) else None
        entry["result"] = _campaign_result(entry, rate, basis, _affordable(orders))
        result.append(entry)
    result.sort(key=lambda item: (item["kind"] == "unnamed", -item["spend"], item["state"] != "on", item["name"]))
    return {
        "campaigns": result,
        "platforms": [
            {**entry, "store": _store_view(entry, entry["store"], coverage) if entry["store"] else None}
            for entry in sorted(platforms.values(), key=lambda item: -item["spend"])
        ],
        "coverage": coverage,
        "margin_rate": rate,
        "basis": basis,
    }


def _store_sales(start, end, orders, links, coverage, rate) -> tuple[dict[tuple, dict], str]:
    """Store sales by campaign, and how they were found.

    "store": Analytics named the order, and the money is the order's own.
    "analytics": Analytics counted purchases without a usable order number, so
    the money is what Analytics recorded.
    """
    by_id, by_name = _campaign_index()
    store: dict[tuple, dict] = defaultdict(lambda: {"orders": 0, "sales": 0.0, "left": 0.0, "unsure": 0.0})
    if coverage["share"] is not None and coverage["share"] >= MIN_COVERAGE:
        for order in orders:
            link = links.get(order["id"])
            place = _place(link, by_id, by_name) if link else None
            if place:
                entry = store[place]
                entry["orders"] += 1
                entry["sales"] += order["total"]
                entry["left"] += order["left"]
                entry["unsure"] += 0 if order["sure"] else order["total"]
        return dict(store), "store"
    counted = db.rows(
        "SELECT source, medium, campaign, campaign_id, sum(purchases) AS purchases, sum(revenue) AS revenue "
        "FROM visits WHERE day BETWEEN ? AND ? GROUP BY source, medium, campaign, campaign_id "
        "HAVING sum(purchases) > 0", start, end,
    )
    total = sum(item["purchases"] for item in counted)
    if not orders or total < MIN_COVERAGE * len(orders):
        return {}, ""
    coverage.update(matched=round(total), share=min(total / len(orders), 1.0), counted=True)
    for item in counted:
        place = _place(item, by_id, by_name)
        if place:
            entry = store[place]
            entry["orders"] += round(item["purchases"])
            entry["sales"] += item["revenue"]
            entry["left"] += item["revenue"] * (rate or 0)
            entry["unsure"] += 0 if rate is not None else item["revenue"]
    return dict(store), "analytics"


def _platform_views(table: dict, store: dict, basis: str) -> dict[str, dict]:
    """Totals of each platform, and whether its orders carry campaign names."""
    result: dict[str, dict] = {}
    for key, entry in table.items():
        view = result.setdefault(key[0], {
            "platform": key[0], "name": PLATFORMS.get(key[0], key[0]), "named": True, "store": None, **_empty_ads(),
        })
        for field in _empty_ads():
            view[field] += entry[field]
    for platform in {key[0] for key in store} - set(result):
        result[platform] = {
            "platform": platform, "name": PLATFORMS.get(platform, platform), "named": True, "store": None,
            **_empty_ads(),
        }
    for platform, view in result.items():
        if not basis:
            continue
        total = {"orders": 0, "sales": 0.0, "left": 0.0, "unsure": 0.0}
        named = 0
        for key, entry in store.items():
            if key[0] == platform:
                named += entry["orders"] if key[2] else 0
                for field in total:
                    total[field] += entry[field]
        view["store"] = total
        # Orders seen without a campaign name, or none seen while the platform
        # claims several, mean the links in the ads carry no campaign tag.
        view["named"] = named >= MIN_NAMED * total["orders"] if total["orders"] else view["purchases"] < 3
        view["unnamed_orders"] = total["orders"] - named
    return {platform: _ad_ratios(view) for platform, view in result.items()}


def _store_view(entry: dict, found: dict | None, coverage: dict) -> dict:
    found = found or {"orders": 0, "sales": 0.0, "left": 0.0, "unsure": 0.0}
    known = found["unsure"] <= 0.05 * found["sales"]
    return {
        "orders": found["orders"],
        "sales": found["sales"],
        "left": found["left"],
        "known": known,
        "profit": found["left"] - entry["spend"] if known else None,
        # Analytics misses some orders; this assumes it misses them evenly.
        "likely": found["left"] / coverage["share"] - entry["spend"] if known else None,
        "return": util.ratio(found["sales"], entry["spend"]),
        "order_cost": util.ratio(entry["spend"], found["orders"]),
    }


def _affordable(orders: list[dict]) -> float:
    """Roughly what one average order can pay for ads before losing money."""
    sure = [order for order in orders if order["sure"]]
    if sure and len(sure) >= len(orders) / 2:
        return max(sum(order["left"] for order in sure) / len(sure), 1.0)
    return max(sum(order["total"] for order in orders) / len(orders) / 2, 1.0) if orders else 10.0


def _campaign_result(entry: dict, rate: float | None, basis: str, affordable: float) -> dict:
    """win, loss, even, waste (spend without a sale), early, idle or unknown;
    with the numbers it was judged by."""
    spend, store = entry["spend"], entry["store"]
    if spend < 0.5:
        return {"state": "idle", "basis": "", "amount": None}
    if not entry["purchases"] and not (store and store["orders"]):
        # At break-even, spending three sales' worth without one is a 5% chance.
        state = "waste" if spend >= 3 * affordable else "early"
        return {"state": state, "basis": "both" if store else "platform", "amount": -spend}
    if store:
        if not store["known"]:
            return {"state": "unknown", "basis": "", "amount": None}
        if store["profit"] > 0:
            return {"state": "win", "basis": basis, "amount": store["profit"]}
        state = "loss" if store["likely"] < 0 else "even"
        return {"state": state, "basis": basis, "amount": store["profit"]}
    if rate is None:
        return {"state": "unknown", "basis": "", "amount": None}
    amount = entry["value"] * rate - spend
    if abs(amount) <= 0.1 * spend:
        return {"state": "even", "basis": "platform", "amount": amount}
    return {"state": "win" if amount > 0 else "loss", "basis": "platform", "amount": amount}


def channels(start: str, end: str, book: Book | None = None, orders: list[dict] | None = None) -> dict:
    """Where visits and real store sales came from."""
    book = book or Book()
    orders = paid_orders(start, end, book) if orders is None else orders
    links, coverage = order_links(start, end, orders)
    table: dict[str, dict] = {}

    def entry_for(source: str, medium: str) -> dict:
        key, label, paid = channel_of(source, medium)
        return table.setdefault(key, {
            "key": key, "name": label, "paid": paid, "sessions": 0.0, "seen_purchases": 0.0, "seen_revenue": 0.0,
            "orders": 0, "sales": 0.0, "left": 0.0,
        })

    for item in db.rows(
        "SELECT source, medium, sum(sessions) AS sessions, sum(purchases) AS purchases, sum(revenue) AS revenue "
        "FROM visits WHERE day BETWEEN ? AND ? GROUP BY source, medium", start, end,
    ):
        entry = entry_for(item["source"], item["medium"])
        entry["sessions"] += item["sessions"]
        entry["seen_purchases"] += item["purchases"]
        entry["seen_revenue"] += item["revenue"]
    for order in orders:
        link = links.get(order["id"])
        if link:
            entry = entry_for(link["source"], link["medium"])
            entry["orders"] += 1
            entry["sales"] += order["total"]
            entry["left"] += order["left"]
    result = sorted(table.values(), key=lambda item: (-item["sales"], -item["sessions"]))
    from_store = (coverage["share"] or 0) >= MIN_COVERAGE
    for entry in result:
        entry["rate"] = util.ratio(entry["orders"] if from_store else entry["seen_purchases"], entry["sessions"])
    return {"channels": result, "coverage": coverage, "basis": "store" if from_store else "analytics"}


# What keeps an ad from being shown while everything is switched on, by a word in TikTok's own state.
HELD = (("DENY", "denied"), ("AUDIT", "review"), ("BALANCE", "balance"), ("EXCEED", "budget"), ("NOT_START", "waiting"), ("DONE", "done"))


def _ad_state(item: dict) -> str:
    """on, or what stops the ad: itself, its campaign, its group, or TikTok."""
    if item["state"] != "on":
        return item["state"]
    for level in ("campaign", "group"):
        if item[f"{level}_state"] in ("off", "removed"):
            return level
    # A campaign may have been switched on from here since this was read.
    if not item["delivery"] or "DELIVERY_OK" in item["delivery"] or "DISABLE" in item["delivery"]:
        return "on"
    return next((state for word, state in HELD if word in item["delivery"]), "held")


def single_ads(start: str, end: str, book: Book | None = None, orders: list[dict] | None = None) -> dict:
    """Every single ad by its platform's own numbers: the store knows which
    campaign an order came from, and not which of its ads."""
    book = book or Book()
    orders = paid_orders(start, end, book) if orders is None else orders
    rate, affordable, names = margin_rate(orders), _affordable(orders), account_names()
    left = {(item["platform"], item["id"]) for item in db.rows("SELECT platform, id FROM ad_accounts WHERE enabled=0")}
    table: dict[tuple, dict] = {}
    for item in db.rows(
        "SELECT s.*, c.name AS campaign_name, c.state AS campaign_state, g.name AS group_name, g.state AS group_state FROM ads s "
        "LEFT JOIN campaigns c ON c.platform=s.platform AND c.account_id=s.account_id AND c.id=s.campaign_id "
        "LEFT JOIN ad_groups g ON g.platform=s.platform AND g.account_id=s.account_id AND g.id=s.group_id"
    ):
        table[(item["platform"], item["account_id"], item["id"])] = {
            "platform": item["platform"], "account_id": item["account_id"], "id": item["id"], "name": item["name"],
            "account_name": names.get((item["platform"], item["account_id"]), ""), "campaign_id": item["campaign_id"],
            "campaign_name": item["campaign_name"] or "", "group_name": item["group_name"] or "", "state": _ad_state(item),
            "plays": 0.0, "stayed": 0.0, "seconds": 0.0, **_empty_ads(),
        }
    for item in db.rows("SELECT * FROM ad_results WHERE day BETWEEN ? AND ?", start, end):
        key = (item["platform"], item["account_id"], item["ad_id"])
        entry = table.setdefault(key, {
            "platform": item["platform"], "account_id": item["account_id"], "id": item["ad_id"], "name": "",
            "account_name": names.get(key[:2], ""), "campaign_id": "", "campaign_name": "", "group_name": "", "state": "removed",
            "plays": 0.0, "stayed": 0.0, "seconds": 0.0, **_empty_ads(),
        })
        _add_ads(entry, item, book.ad_sar(item["spend"], item["currency"], item["day"]), book)
        for part in ("plays", "stayed", "seconds"):
            entry[part] += item[part]
    result = []
    for key, entry in table.items():
        if key[:2] in left:
            continue
        entry = {
            **_ad_ratios(entry), "store": None,
            "watched": util.ratio(entry["seconds"], entry["plays"]), "stay_rate": util.ratio(entry["stayed"], entry["plays"]),
        }
        entry["result"] = _campaign_result(entry, rate, "", affordable)
        result.append(entry)
    result.sort(key=lambda item: (-item["spend"], item["state"] != "on", item["name"]))
    return {"ads": result, "margin_rate": rate}


def campaign_days(platform: str, account_id: str, campaign_id: str, start: str, end: str) -> list[dict]:
    """One campaign day by day, by its own platform."""
    book = Book()
    found = {
        item["day"]: item for item in _ad_rows(start, end, platform)
        if item["account_id"] == account_id and item["campaign_id"] == campaign_id
    }
    result = []
    for day in util.day_list(start, end):
        entry = _empty_ads()
        if day in found:
            item = found[day]
            _add_ads(entry, item, book.ad_sar(item["spend"], item["currency"], day), book)
        result.append({"day": day, **entry})
    return result


def months(last: str, count: int, book: Book | None = None) -> list[dict]:
    """Month by month, ending with `last`; months before the first order are left out."""
    book = book or Book()
    first_day = db.value("SELECT min(day) FROM orders") or util.today().isoformat()
    result = []
    for index in range(count - 1, -1, -1):
        month = util.add_months(last, -index)
        start, end = util.month_bounds(month)
        if end < first_day:
            continue
        end = min(end, util.today().isoformat())
        if start > end:
            continue
        found = summary(start, end, book)
        result.append({"month": month, "complete": not has_gap(found["gaps"]), **found["totals"]})
    return result
