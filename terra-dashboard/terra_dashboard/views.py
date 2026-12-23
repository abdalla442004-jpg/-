"""Gathers what each page of the dashboard shows. Every amount is in riyals
unless it sits next to its own currency."""

from __future__ import annotations

import json
import re
from collections import defaultdict
from datetime import timedelta

from . import __version__, control, db, insights, profit, util, vault, windows
from .connectors import google_auth, signin, store, tiktok_auth
from .money import ALWAYS, CURRENCIES, PUBLISHED, PUBLISHED_ON, Fees, Rates, charge, method_kind, method_name
from .net import ApiError
from .profit import AD_SERVICES, PLATFORMS
from .sync import keeper

MAX_DAYS = 800
EXPENSE_KINDS = ("مرتبات", "اشتراكات وأدوات", "المتجر والدومين", "إيجار ومكتب", "تصميم ومحتوى", "أخرى")


class BadRequest(ApiError):
    """Something in the request cannot be used."""


def period(query: dict) -> tuple[str, str]:
    try:
        start, end = util.to_date(query["from"]), util.to_date(query["to"])
    except (KeyError, ValueError):
        raise BadRequest("الفترة مش مظبوطة.", code="period") from None
    if end < start:
        start, end = end, start
    end = min(end, util.today())
    start = min(start, end)
    if (end - start).days > MAX_DAYS:
        start = end - timedelta(days=MAX_DAYS)
    return start.isoformat(), end.isoformat()


def before(query: dict, start: str, end: str) -> dict:
    """The earlier period to hold this one against.

    Today is still running, so it is left out of both sides: `until` is the last
    day that counts. When today is the only day there is nothing fair to compare,
    and `running` says so."""
    today, monthly = util.today(), query.get("compare") == "month"
    if start == end or end != today.isoformat():
        old = util.previous_range(start, end, by_month=monthly)
        return {"from": old[0], "to": old[1], "until": None, "running": start == today.isoformat()}
    until = (today - timedelta(days=1)).isoformat()
    if monthly:
        old = util.previous_range(start, until, by_month=True)
    else:
        first, last = util.previous_range(start, end)
        old = first, (util.to_date(last) - timedelta(days=1)).isoformat()
    return {"from": old[0], "to": old[1], "until": until, "running": False}


# ------------------------------------------------------------ state


def rate_now(currency: str) -> dict | None:
    rates = Rates()
    day = util.today().isoformat()
    value = rates.per_sar(currency, day)
    if not value:
        return None
    held = db.value("SELECT max(day) FROM fx WHERE currency=?", currency)
    return {"per_sar": value, "manual": currency in rates.manual, "day": held}


def state() -> dict:
    sources = keeper.status()
    return {
        "version": __version__,
        "today": util.today().isoformat(),
        "first_day": db.value("SELECT min(day) FROM orders WHERE status IN ('completed', 'paid')"),
        "rates": {code: rate_now(code) for code in CURRENCIES if code != "SAR"},
        "sources": sources,
        "busy": any(item["running"] for item in sources.values()),
        "setup": setup(),
        "setup_hidden": bool(db.setting("setup_hidden")),
    }


def setup() -> list[dict]:
    """The steps that turn an empty dashboard into a true profit."""
    active = db.value("SELECT count(*) FROM products WHERE status='active'", default=0)
    without = db.value(
        "SELECT count(*) FROM products WHERE status='active' AND id NOT IN (SELECT product_id FROM product_costs)", default=0
    )
    ads = db.value("SELECT count(*) FROM ad_daily", default=0)
    unpriced = [item["name"] for item in paid_methods() if item["source"] == "unknown"]
    steps = [
        ("store", "اربط المتجر", "الطلبات والمنتجات بتتقرا لوحدها.", "settings", store.connected() or bool(active)),
        ("costs", "اكتب تكلفة المنتجات",
         f"فاضل {util.counted(without, 'منتج واحد', 'منتجين', 'منتجات', 'منتج')}." if active and without
         else "كل منتج الحساب بتاعه بكام وبيتباع لكام عميل.", "products", bool(active) and not without),
        *([("fees", f"اكتب عمولة {' و'.join(unpriced[:3])}", "مش معلنة في رسوم لارم، فاكتبها من عقدك.", "settings", False)]
          if unpriced else []),
        ("expenses", "اكتب المصروفات الشهرية", "أي حاجة ثابتة بتدفعها كل شهر.", "expenses",
         bool(db.value("SELECT count(*) FROM expenses", default=0)) or bool(db.setting("no_expenses"))),
        ("ads", "اربط الإعلانات", "سجّل دخول بتيك توك وجوجل، أو استورد ملف.", "settings", bool(ads)),
        ("analytics", "اربط Google Analytics", "عشان نعرف كل طلب جه من أنهي حملة.", "settings",
         bool(db.setting("ga_property"))),
    ]
    return [{"key": key, "title": title, "text": text, "page": page, "done": bool(done)}
            for key, title, text, page, done in steps]


def problems() -> dict[str, dict]:
    return {
        source: {"name": item["name"], "message": item["problem"]["message"], "code": item["problem"]["code"]}
        for source, item in keeper.status().items() if item["problem"] and item["ready"]
    }


# ------------------------------------------------------------ pages


def overview(query: dict) -> dict:
    start, end = period(query)
    book = profit.Book()
    orders = profit.paid_orders(start, end, book)
    now = profit.summary(start, end, book, orders)
    old = before(query, start, end)
    earlier = profit.summary(old["from"], old["to"], book)
    if not profit.ads_complete(earlier["gaps"]):
        earlier["totals"].update(ads=None, ad_per_order=None)
    whole = now if not old["until"] else profit.summary(
        start, old["until"], book, [order for order in orders if order["day"] <= old["until"]])
    ads = profit.campaigns(start, end, book, orders)
    products = profit.products(start, end, book, orders)
    judged = [item for item in ads["campaigns"] if item["result"]["amount"] is not None and item["kind"] != "unnamed"
              and item["result"]["state"] not in ("idle", "early")]
    judged.sort(key=lambda item: -item["result"]["amount"])
    return {
        "now": now,
        "before": {**old, "totals": earlier["totals"], "complete": earlier["complete"], "now": whole["totals"]},
        "even_sales": break_even(now),
        "notes": insights.build(now, ads, products, problems()),
        "campaigns": judged,
        "products": [item for item in products if item["units"]][:8],
        "months": profit.months(util.month_of(util.today()), 6, book),
    }


def break_even(summary: dict) -> dict | None:
    """The daily sales that would cover the ads and expenses of the period."""
    totals, rate = summary["totals"], summary["margin_rate"]
    burden = totals["ads"] + totals["fixed"]
    if not rate or rate <= 0 or not burden:
        return None
    days = max(len([day for day in summary["days"] if day["day"] <= util.today().isoformat()]), 1)
    return {"needed": burden / rate / days, "actual": totals["sales"] / days}


def ads(query: dict) -> dict:
    start, end = period(query)
    book = profit.Book()
    orders = profit.paid_orders(start, end, book)
    found = profit.campaigns(start, end, book, orders)
    old = before(query, start, end)
    earlier = profit.campaigns(old["from"], old["to"], book)
    days = {day: {"day": day, **{key: 0.0 for key in PLATFORMS}} for day in util.day_list(start, end)}
    for item in profit._ad_rows(start, end):
        days[item["day"]][item["platform"]] += book.ad_sar(item["spend"], item["currency"], item["day"])
    summary = profit.summary(start, end, book, orders)
    whole = [item for day, item in days.items() if day <= (old["until"] or end)]
    spent = {item["platform"]: item["spend"] for item in earlier["platforms"]}
    known = profit.ads_complete(profit.ads_gaps(old["from"], old["to"]))
    return {
        **found,
        "before": {**old, "spend": {key: spent.get(key, 0.0) if known else None for key in PLATFORMS},
                   "now": {key: sum(item[key] for item in whole) for key in PLATFORMS}},
        "days": list(days.values()),
        "totals": summary["totals"],
        "gaps": summary["gaps"],
        "notes": [note for note in insights.build(summary, found, [], {}) if note["page"] == "ads" and note["key"] != "best"],
        "can_change": {platform: [item["id"] for item in control.accounts(platform)] for platform in PLATFORMS},
        "changes": control.history(30),
    }


def campaign(query: dict) -> dict:
    start, end = period(query)
    key = (query.get("platform", ""), query.get("account", ""), query.get("id", ""))
    found = next((item for item in profit.campaigns(start, end)["campaigns"]
                  if (item["platform"], item["account_id"], item["id"]) == key), None)
    if found is None:
        raise BadRequest("الحملة دي مش موجودة.", code="gone")
    return {
        "campaign": found,
        "days": profit.campaign_days(*key, start, end),
        "groups": db.rows(
            "SELECT id, name, state, delivery, budget, budget_kind FROM ad_groups "
            "WHERE platform=? AND account_id=? AND campaign_id=? AND state<>'removed' ORDER BY state DESC, name", *key),
        "changes": db.rows(
            "SELECT * FROM changes WHERE platform=? AND account_id=? AND (target_id=? OR target_id IN "
            "(SELECT id FROM ad_groups WHERE platform=? AND account_id=? AND campaign_id=?)) ORDER BY id DESC LIMIT 20",
            *key, *key),
    }


def products(query: dict) -> dict:
    start, end = period(query)
    book = profit.Book()
    orders = profit.paid_orders(start, end, book)
    summary = profit.summary(start, end, book, orders)
    return {
        "products": profit.products(start, end, book, orders),
        "totals": summary["totals"],
        "always": ALWAYS,
    }


def expenses(_query: dict) -> dict:
    book = profit.Book()
    month = util.month_of(util.today())
    months = []
    for index in range(-6, 6):
        current = util.add_months(month, index)
        start, end = util.month_bounds(current)
        parts = book.expenses.over(util.day_list(start, end))
        kinds: dict[str, float] = defaultdict(float)
        for item in parts:
            kinds[item["category"]] += item["sar"]
        months.append({"month": current, "total": sum(kinds.values()), "kinds": kinds})
    day = util.today().isoformat()
    items = [{**item, "sar": book.rates.to_sar(item["amount"], item["currency"], day),
              "active": book.expenses.active(item, month)} for item in book.expenses.items]
    start = (util.today() - timedelta(days=30)).isoformat()
    end = (util.today() - timedelta(days=1)).isoformat()
    return {
        "items": items, "month": month, "months": months, "kinds": EXPENSE_KINDS,
        "recent": profit.summary(start, end, book)["totals"], "none": bool(db.setting("no_expenses")),
    }


def visitors(query: dict) -> dict:
    start, end = period(query)
    old = before(query, start, end)
    found = profit.channels(start, end)

    def funnel(first: str, last: str) -> dict:
        return db.row(
            "SELECT coalesce(sum(sessions), 0) AS sessions, coalesce(sum(carts), 0) AS carts, "
            "coalesce(sum(checkouts), 0) AS checkouts, coalesce(sum(purchases), 0) AS purchases, "
            "coalesce(sum(revenue), 0) AS revenue FROM visits WHERE day BETWEEN ? AND ?", first, last) or {}

    def top(kind: str, limit: int) -> list[dict]:
        return db.rows(
            "SELECT label, sum(sessions) AS sessions, sum(purchases) AS purchases, sum(revenue) AS revenue "
            "FROM visit_pages WHERE kind=? AND day BETWEEN ? AND ? GROUP BY label ORDER BY sessions DESC LIMIT ?",
            kind, start, end, limit)

    seen = {item["day"]: item for item in db.rows(
        "SELECT day, sum(sessions) AS sessions, sum(purchases) AS purchases FROM visits "
        "WHERE day BETWEEN ? AND ? GROUP BY day", start, end)}
    return {
        **found, "ready": bool(db.setting("ga_property")), "funnel": funnel(start, end),
        "before": {**old, "funnel": funnel(old["from"], old["to"]), "now": funnel(start, old["until"] or end)},
        "days": [seen.get(day, {"day": day, "sessions": 0, "purchases": 0}) for day in util.day_list(start, end)],
        "pages": top("page", 12), "devices": top("device", 4), "countries": top("country", 8),
    }


def search(query: dict) -> dict:
    """What Google's search brought. Google finishes a day's numbers two or three
    days later, so both periods stop at the same distance from their start."""
    start, end = period(query)
    first, until = (db.value(f"SELECT {edge}(day) FROM searches WHERE kind='all'") for edge in ("min", "max"))
    last, monthly = min(end, until or end), query.get("compare") == "month"
    old = util.previous_range(start, end, by_month=monthly)
    if last != end and start <= last:
        whole = util.to_date(last) - util.to_date(start)
        old = util.previous_range(start, last, by_month=True) if monthly else (
            old[0], (util.to_date(old[0]) + whole).isoformat())

    def totals(begin: str, finish: str) -> dict:
        found = db.row(
            "SELECT coalesce(sum(clicks), 0) AS clicks, coalesce(sum(impressions), 0) AS impressions, "
            "sum(position * impressions) AS places FROM searches WHERE kind='all' AND day BETWEEN ? AND ?", begin, finish)
        places = found.pop("places")
        return {**found, "rate": util.ratio(found["clicks"], found["impressions"]),
                "position": util.ratio(places, found["impressions"])}

    def top(kind: str, limit: int, rule: str = "", order: str = "clicks DESC, impressions DESC") -> list[dict]:
        return db.rows(
            "SELECT * FROM (SELECT label, sum(clicks) AS clicks, sum(impressions) AS impressions, "
            "sum(clicks) / sum(impressions) AS rate, sum(position * impressions) / sum(impressions) AS position "
            "FROM searches WHERE kind=? AND impressions>0 AND day BETWEEN ? AND ? GROUP BY label) "
            f"{rule} ORDER BY {order} LIMIT ?", kind, start, last, limit)

    now = totals(start, last)
    seen = {item["day"]: item for item in db.rows(
        "SELECT day, clicks, impressions FROM searches WHERE kind='all' AND day BETWEEN ? AND ?", start, last)}
    named = db.value("SELECT sum(clicks) FROM searches WHERE kind='query' AND day BETWEEN ? AND ?", start, last, default=0)
    return {
        "ready": bool(db.setting("search_site")), "until": until, "last": last, "now": now,
        "before": {"from": old[0], "to": old[1], "until": None, "running": False,
                   "totals": totals(*old) if first and old[0] >= first else None},
        "days": [seen.get(day, {"day": day, "clicks": 0, "impressions": 0})
                 for day in (util.day_list(start, last) if start <= last else [])],
        "queries": top("query", 200), "pages": top("page", 100),
        "named": util.ratio(named, now["clicks"]),
        "near": top("query", 10, "WHERE position BETWEEN 4 AND 20 AND impressions>=10", "impressions DESC"),
    }


REASONS = {
    "image_link_broken": "رابط الصورة مش شغّال", "image_link_missing": "مفيش صورة", "missing_image": "مفيش صورة",
    "image_too_small": "الصورة صغيرة", "image_link_internal_error": "جوجل مقدرش يحمّل الصورة",
    "promotional_overlay": "على الصورة كتابة أو عرض", "image_single_color": "الصورة لون واحد",
    "price_mismatch": "السعر في ميرشنت غير سعر الموقع", "price_updated": "جوجل عدّل السعر من الموقع",
    "missing_price": "مفيش سعر", "availability_mismatch": "التوفر في ميرشنت غير الموقع",
    "availability_updated": "جوجل عدّل التوفر من الموقع", "landing_page_error": "صفحة المنتج مش بتفتح",
    "landing_page_crawling_error": "جوجل مقدرش يفتح صفحة المنتج", "desktop_landing_page_error": "الصفحة مش بتفتح على الكمبيوتر",
    "mobile_landing_page_error": "الصفحة مش بتفتح على الموبايل", "page_not_crawled": "جوجل لسه مزارش الصفحة",
    "missing_gtin": "رقم المنتج العالمي ناقص", "identifier_exists": "بيانات تعريف المنتج ناقصة",
    "missing_shipping": "الشحن ناقص", "missing_tax": "الضريبة ناقصة", "pending_review": "لسه بيتراجع",
    "pending_initial_policy_review": "لسه بيتراجع", "personalized_advertising_policy": "سياسة الإعلانات المخصصة",
    "description_missing": "الوصف ناقص", "missing_description": "الوصف ناقص", "title_too_long": "الاسم طويل",
    "digital_books_policy": "سياسة المنتجات الرقمية", "copyrighted_content_policy": "سياسة حقوق الملكية",
    "trademark_policy": "سياسة العلامات التجارية", "unsupported_shopping_content": "نوع منتج مش مدعوم",
}


def merchant(query: dict) -> dict:
    start, end = period(query)
    items = db.rows(
        "SELECT p.*, coalesce(d.clicks, 0) AS clicks, coalesce(d.impressions, 0) AS impressions FROM merchant_products p "
        "LEFT JOIN (SELECT offer_id, sum(clicks) AS clicks, sum(impressions) AS impressions FROM merchant_daily "
        "WHERE day BETWEEN ? AND ? GROUP BY offer_id) d ON d.offer_id=p.offer_id ORDER BY clicks DESC, title", start, end)
    counts: dict[str, int] = defaultdict(int)
    reasons: dict[str, dict] = {}
    for item in items:
        item["issues"] = json.loads(item["issues"])
        counts[item["status"]] += 1
        for issue in item["issues"]:
            issue["text"] = REASONS.get(issue["code"], issue["code"].replace("_", " "))
        for issue in {found["code"]: found for found in item["issues"]}.values():
            entry = reasons.setdefault(issue["code"], {"code": issue["code"], "text": issue["text"], "products": 0,
                                                      "severity": issue["severity"]})
            entry["products"] += 1
            if issue["severity"] == "DISAPPROVED":
                entry["severity"] = "DISAPPROVED"
    seen = {item["day"]: item for item in db.rows(
        "SELECT day, sum(clicks) AS clicks, sum(impressions) AS impressions FROM merchant_daily "
        "WHERE day BETWEEN ? AND ? GROUP BY day", start, end)}
    return {
        "ready": bool(db.setting("merchant_account")), "products": items, "counts": counts,
        "reasons": sorted(reasons.values(), key=lambda entry: -entry["products"]),
        "issues": db.rows("SELECT * FROM merchant_issues ORDER BY id"),
        "days": [seen.get(day, {"day": day, "clicks": 0, "impressions": 0}) for day in util.day_list(start, end)],
    }


# ------------------------------------------------------------ statement


def statement(last: str, count: int = 6) -> dict:
    """The profit and loss of each month, line by line."""
    book = profit.Book()
    first_day = db.value("SELECT min(day) FROM orders WHERE status IN ('completed', 'paid')") or util.today().isoformat()
    columns = []
    for index in range(count - 1, -1, -1):
        month = util.add_months(last, -index)
        start, end = util.month_bounds(month)
        end = min(end, util.today().isoformat())
        if end < first_day or start > end:
            continue
        summary = profit.summary(start, end, book)
        columns.append({
            "month": month, "name": util.month_name(month), "partial": end != util.month_bounds(month)[1],
            "totals": summary["totals"], "verdict": summary["verdict"],
            "platforms": {item["platform"]: item["spend"] for item in summary["platforms"]},
            "expenses": [{"id": item["id"], "name": item["name"], "sar": item["sar"]}
                         for item in book.expenses.over(util.day_list(start, end))],
        })
    return {"months": columns}


# ------------------------------------------------------------ settings


def paid_methods(days: int | None = None) -> list[dict]:
    """The ways customers paid, with the fee each one is worked out with."""
    fees, since = Fees(), (util.today() - timedelta(days=days)).isoformat() if days else ""
    found = db.rows(
        "SELECT payment_method AS method, count(*) AS orders, sum(total) AS sales FROM orders "
        "WHERE status IN ('completed', 'paid') AND total > 0 AND day > ? GROUP BY payment_method "
        "ORDER BY count(*) DESC LIMIT 20", since)
    for item in found:
        source, rule = fees.find(item["method"])
        item.update(name=method_name(item["method"]), kind=method_kind(item["method"]), source=source, rule=rule)
    return found


def _fees_page() -> dict:
    """The published fees, what the owner wrote, and what not knowing the
    network of a card is worth in a month."""
    fees = Fees()
    unnamed = [item for item in paid_methods(30) if item["kind"] == "card" and item["source"] == "published"]

    def month(rule: dict) -> float:
        return sum(charge(rule, item["sales"], item["orders"]) for item in unnamed)

    return {
        "published": PUBLISHED, "read_on": PUBLISHED_ON, "default": fees.default, "methods": fees.methods,
        "mada_share": fees.mada_share, "asks_share": bool(unnamed),
        "month": {"mada": month(PUBLISHED["mada"]), "cards": month(PUBLISHED["cards"])},
    }


def _google_page() -> dict:
    """Google's services with the email and the choice of each. The ads show every
    email that is linked, and where one more would go."""
    app, more = google_auth.client(), google_auth.another()
    chosen = {"analytics": "ga_property", "search": "search_site", "merchant": "merchant_account"}
    return {
        "client": {"project": app["project"]} if app else None, "site": store.SITE,
        "services": {
            name: {**google_auth.about(name), "failure": signin.failure(name),
                   "chosen": db.setting(chosen[name]) if name in chosen else None}
            for name in google_auth.SCOPES if name not in google_auth.ADS[1:] or google_auth.connected(name)
        },
        "another": {"service": more, "failure": signin.failure(more) if more != "google" else None} if more else None,
    }


def settings() -> dict:
    return {
        "fees": _fees_page(),
        "methods": paid_methods(),
        "fx": {"manual": db.setting("fx_manual", {}) or {}, "now": {code: rate_now(code) for code in CURRENCIES if code != "SAR"}},
        "sync_minutes": db.setting("sync_minutes", 30),
        "report_auto": db.setting("report_auto", True),
        "startup": windows.starts_with_windows(),
        "protected": vault.protected(),
        "store": {"connected": store.connected(), "check": db.setting("store_check"),
                  "loading_from": db.setting("store_history_from")},
        "google": _google_page(),
        "tiktok": {"connected": tiktok_auth.connected(), "failure": signin.failure("tiktok")},
        "accounts": db.rows(
            "SELECT a.*, (SELECT count(*) FROM ad_daily d WHERE d.platform=a.platform AND d.account_id=a.id) AS days, "
            "(SELECT max(day) FROM ad_daily d WHERE d.platform=a.platform AND d.account_id=a.id) AS last_day "
            "FROM ad_accounts a ORDER BY a.platform, a.name"),
        "sources": keeper.status(),
    }


# ------------------------------------------------------------ saving


def save_cost(body: dict) -> None:
    product = str(body.get("product_id", ""))
    amount, customers = util.num(body.get("amount")), util.num(body.get("customers"), 1)
    currency = str(body.get("currency", ""))
    if not product or db.row("SELECT 1 FROM products WHERE id=? UNION SELECT 1 FROM order_items WHERE product_id=?",
                             product, product) is None:
        raise BadRequest("المنتج ده مش موجود.", code="gone")
    if amount is None or amount < 0 or amount > 10_000_000:
        raise BadRequest("اكتب التكلفة رقم، ولو المنتج مش بيكلّفك حاجة اكتب 0.", code="amount")
    if not customers or customers < 1 or customers > 100_000:
        raise BadRequest("عدد العملاء لازم يكون 1 أو أكتر.", code="customers")
    if currency not in CURRENCIES:
        raise BadRequest("اختار العملة.", code="currency")
    since = str(body.get("valid_from") or ALWAYS)
    try:
        since = util.to_date(since).isoformat()
    except ValueError:
        raise BadRequest("التاريخ مش مظبوط.", code="date") from None
    with db.writing() as connection:
        if body.get("replace_all"):
            connection.execute("DELETE FROM product_costs WHERE product_id=?", (product,))
        db.upsert(connection, "product_costs", ("product_id", "valid_from"), [{
            "product_id": product, "valid_from": since, "amount": amount, "currency": currency, "customers": customers,
            "created_at": util.now_iso(),
        }])


def drop_cost(body: dict) -> None:
    with db.writing() as connection:
        connection.execute("DELETE FROM product_costs WHERE id=?", (int(body.get("id") or 0),))


def save_expense(body: dict) -> None:
    name, kind = str(body.get("name", "")).strip()[:80], str(body.get("category", "")).strip()[:40] or "أخرى"
    amount, currency = util.num(body.get("amount")), str(body.get("currency", ""))
    start, end = str(body.get("start_month", "")), str(body.get("end_month") or "")
    if not name:
        raise BadRequest("اكتب اسم المصروف.", code="name")
    if amount is None or amount <= 0 or amount > 100_000_000:
        raise BadRequest("اكتب المبلغ رقم أكبر من صفر.", code="amount")
    if currency not in CURRENCIES:
        raise BadRequest("اختار العملة.", code="currency")
    for month in filter(None, (start or "?", end)):
        if not re.fullmatch(r"20\d\d-(0[1-9]|1[0-2])", month):
            raise BadRequest("اختار الشهر.", code="month")
    if end and end < start:
        raise BadRequest("شهر النهاية قبل شهر البداية.", code="month")
    held = (name, kind, amount, currency, start, end or None, str(body.get("note", "")).strip()[:200])
    with db.writing() as connection:
        if body.get("id"):
            connection.execute(
                "UPDATE expenses SET name=?, category=?, amount=?, currency=?, start_month=?, end_month=?, note=? WHERE id=?",
                (*held, int(body["id"])))
        else:
            connection.execute(
                "INSERT INTO expenses (name, category, amount, currency, start_month, end_month, note, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (*held, util.now_iso()))
    db.set_setting("no_expenses", None)


def drop_expense(body: dict) -> None:
    with db.writing() as connection:
        connection.execute("DELETE FROM expenses WHERE id=?", (int(body.get("id") or 0),))


def save_settings(body: dict) -> None:
    if "fees" in body:
        db.set_setting("fees", _fees(body["fees"]))
    if "fx_manual" in body:
        manual = {}
        for code, value in (body["fx_manual"] or {}).items():
            number = util.num(value)
            if code in CURRENCIES and code != "SAR" and number:
                if not 0.0001 < number < 100_000:
                    raise BadRequest("سعر الصرف مش مظبوط.", code="fx")
                manual[code] = number
        db.set_setting("fx_manual", manual or None)
    if "sync_minutes" in body:
        db.set_setting("sync_minutes", int(min(max(util.num(body["sync_minutes"], 30), 10), 720)))
    if "startup" in body:
        try:
            windows.start_with_windows(bool(body["startup"]))
        except OSError as error:
            raise ApiError("ويندوز رفض التغيير. جرّب تاني.", code="startup", detail=str(error)) from None
    for name in ("report_auto", "setup_hidden", "no_expenses"):
        if name in body:
            db.set_setting(name, bool(body[name]))


def _fees(content: dict) -> dict | None:
    def rule(raw) -> dict | None:
        if not isinstance(raw, dict):
            return None
        read = {name: util.num(raw.get(name)) for name in ("percent", "fixed", "vat")}
        if read["percent"] is None and read["fixed"] is None:
            return None
        read = {name: value or 0 for name, value in read.items()}
        if not (0 <= read["percent"] <= 50 and 0 <= read["fixed"] <= 1000 and 0 <= read["vat"] <= 50):
            raise BadRequest("راجع أرقام العمولة: النسبة من 0 لـ 50.", code="fees")
        return read

    content = content or {}
    saved = {"default": rule(content.get("default")), "methods": {}, "mada_share": util.num(content.get("mada_share"))}
    if saved["mada_share"] is not None and not 0 <= saved["mada_share"] <= 100:
        raise BadRequest("نسبة مدى لازم تكون من 0 لـ 100.", code="share")
    for method, raw in (content.get("methods") or {}).items():
        found = rule(raw)
        if found:
            saved["methods"][str(method)[:80]] = found
    return saved if any(value not in (None, {}) for value in saved.values()) else None


def choose_accounts(service: str, accounts: list[dict]) -> None:
    """Keeps the accounts of one sign-in that the owner ticked, and leaves out the
    rest. The `closed` ones are not open to it: only their saved numbers count, or
    do not. What the other sign-ins of the same platform read stays as it is."""
    if service not in AD_SERVICES or not isinstance(accounts, list):
        raise BadRequest("طلب غير معروف.", code="bad_request")
    platform, ready = AD_SERVICES[service], []
    apart = [other for other in AD_SERVICES if other != service and AD_SERVICES[other] == platform
             and google_auth.connected(other)]
    for item in accounts:
        if item.get("closed"):
            continue
        if not re.fullmatch(r"\d{5,25}", str(item.get("id", ""))) or not str(item.get("currency", "")):
            raise BadRequest("بيانات الحساب ناقصة.", code="bad_request")
        ready.append({
            "platform": platform, "id": str(item["id"]), "name": str(item.get("name", ""))[:120],
            "currency": str(item["currency"])[:3].upper(), "status": str(item.get("status", ""))[:40],
            "login_id": str(item.get("login_id", "")) if str(item.get("login_id", "")).isdigit() else "",
            "enabled": int(bool(item.get("on", True))), "access": "open", "sign_in": service,
        })
    with db.writing() as connection:
        connection.execute(
            "UPDATE ad_accounts SET access='closed' WHERE platform=? AND id<>'' "
            f"AND sign_in NOT IN ({', '.join('?' for _ in apart)})", (platform, *apart))
        connection.executemany("UPDATE ad_accounts SET enabled=? WHERE platform=? AND id=?", [
            (int(bool(item.get("on"))), platform, str(item.get("id", ""))) for item in accounts if item.get("closed")])
        db.upsert(connection, "ad_accounts", ("platform", "id"), ready)
