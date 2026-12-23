"""Google Analytics 4: visits, where they came from, and which visit each order
came from."""

from __future__ import annotations

from datetime import timedelta

from .. import db, util
from ..net import ApiError
from . import google_auth

DATA = "https://analyticsdata.googleapis.com/v1beta"
ADMIN = "https://analyticsadmin.googleapis.com/v1beta"
HISTORY_DAYS, REFRESH_DAYS, WEEKLY_DAYS, CHUNK = 400, 4, 35, 60
ROWS = 50_000
WHERE = ("sessionSource", "sessionMedium", "sessionCampaignName", "sessionCampaignId")
WHERE_EVENT = ("source", "medium", "campaignName", "campaignId")
KINDS = {"page": "landingPage", "device": "deviceCategory", "country": "country"}


def properties() -> list[dict]:
    found, token = [], None
    while True:
        answer = google_auth.call("analytics", "GET", f"{ADMIN}/accountSummaries", params={"pageSize": 200, "pageToken": token})
        for account in answer.get("accountSummaries", []):
            for item in account.get("propertySummaries", []):
                found.append({
                    "id": item["property"].split("/")[-1], "name": item.get("displayName", ""),
                    "account": account.get("displayName", ""),
                })
        token = answer.get("nextPageToken")
        if not token:
            return found


def report(property_id: str, start: str, end: str, dimensions: tuple, metrics: tuple) -> list[dict]:
    found = []
    while True:
        answer = google_auth.call("analytics", "POST", f"{DATA}/properties/{property_id}:runReport", body={
            "dateRanges": [{"startDate": start, "endDate": end}],
            "dimensions": [{"name": name} for name in dimensions],
            "metrics": [{"name": name} for name in metrics],
            "currencyCode": "SAR",
            "limit": str(ROWS),
            "offset": str(len(found)),
        })
        rows = answer.get("rows", [])
        for row in rows:
            entry = {name: cell.get("value", "") for name, cell in zip(dimensions, row.get("dimensionValues", []))}
            entry.update({name: util.num(cell.get("value"), 0) for name, cell in zip(metrics, row.get("metricValues", []))})
            found.append(entry)
        if not rows or len(found) >= int(answer.get("rowCount") or 0):
            return found


def day_of(text: str) -> str:
    return f"{text[:4]}-{text[4:6]}-{text[6:8]}"


def sync(progress=lambda text, share=None: None) -> str:
    chosen = db.setting("ga_property")
    if not chosen:
        raise ApiError("اختار موقعك من Google Analytics في الربط والإعدادات.", code="choose")
    property_id = chosen["id"]
    end = util.today()
    passed, weekly = db.days_since_read("ga_history", property_id), db.setting("ga_weekly")
    if passed is None:
        db.set_setting("ga_history", None)  # until this property is read completely, no other one is either
        days = HISTORY_DAYS
    elif not weekly or (end - util.to_date(weekly)).days >= 7:
        days = WEEKLY_DAYS + passed
    else:
        days = REFRESH_DAYS + passed
    pieces = list(util.chunks(end - timedelta(days=days), end, CHUNK))
    orders = 0
    for index, (start, last) in enumerate(pieces):
        progress("بنقرا الزيارات", index / len(pieces))
        orders += _read(property_id, start, last, clean=passed is None and not index)
    db.was_read("ga_history", property_id, end)
    if days >= WEEKLY_DAYS:
        db.set_setting("ga_weekly", end.isoformat())
    return f"عرفنا مصدر {util.orders(orders)}"


def _read(property_id: str, start: str, end: str, clean: bool = False) -> int:
    visits = report(property_id, start, end, ("date", *WHERE),
                    ("sessions", "totalUsers", "addToCarts", "checkouts", "ecommercePurchases", "purchaseRevenue"))
    pages = {
        kind: report(property_id, start, end, ("date", dimension), ("sessions", "ecommercePurchases", "purchaseRevenue"))
        for kind, dimension in KINDS.items()
    }
    places = WHERE
    try:
        orders = report(property_id, start, end, ("transactionId", "date", *WHERE), ("ecommercePurchases", "purchaseRevenue"))
    except ApiError as error:
        if error.status != 400:
            raise
        places = WHERE_EVENT
        orders = report(property_id, start, end, ("transactionId", "date", *places), ("ecommercePurchases", "purchaseRevenue"))
    merged: dict[tuple, dict] = {}
    for row in visits:
        key = (day_of(row["date"]), *(row[name] for name in WHERE))
        entry = merged.setdefault(key, {
            "day": key[0], "source": key[1], "medium": key[2], "campaign": key[3], "campaign_id": _id(key[4]),
            "sessions": 0, "users": 0, "carts": 0, "checkouts": 0, "purchases": 0, "revenue": 0,
        })
        for column, name in (("sessions", "sessions"), ("users", "totalUsers"), ("carts", "addToCarts"),
                             ("checkouts", "checkouts"), ("purchases", "ecommercePurchases"), ("revenue", "purchaseRevenue")):
            entry[column] += row[name]
    details = [{
        "day": day_of(row["date"]), "kind": kind, "label": row[KINDS[kind]][:300], "sessions": row["sessions"],
        "purchases": row["ecommercePurchases"], "revenue": row["purchaseRevenue"],
    } for kind, rows in pages.items() for row in rows]
    links: dict[str, dict] = {}
    for row in orders:
        number = row["transactionId"].strip()
        if not number or number.startswith("("):
            continue
        current = links.get(number)
        # The same order can be reported twice, for example when its page is
        # reopened later. The first day it was seen is the visit that bought.
        if current is None or row["date"] < current["date"]:
            links[number] = row
    with db.writing() as connection:
        if clean:  # the visits and orders of another property
            for table in ("visits", "visit_pages", "order_sources"):
                connection.execute(f"DELETE FROM {table}")
        connection.execute("DELETE FROM visits WHERE day BETWEEN ? AND ?", (start, end))
        connection.execute("DELETE FROM visit_pages WHERE day BETWEEN ? AND ?", (start, end))
        db.upsert(connection, "visits", ("day", "source", "medium", "campaign", "campaign_id"), _unique(merged))
        db.upsert(connection, "visit_pages", ("day", "kind", "label"), details)
        for number, row in links.items():
            connection.execute(
                "INSERT INTO order_sources (transaction_id, day, source, medium, campaign, campaign_id, revenue) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (transaction_id) DO UPDATE SET day=excluded.day, "
                "source=excluded.source, medium=excluded.medium, campaign=excluded.campaign, "
                "campaign_id=excluded.campaign_id, revenue=excluded.revenue WHERE excluded.day <= order_sources.day",
                (number, day_of(row["date"]), row[places[0]], row[places[1]], row[places[2]], _id(row[places[3]]),
                 row["purchaseRevenue"]),
            )
    return len(links)


def _unique(merged: dict[tuple, dict]) -> list[dict]:
    """Rows whose campaign id was only a placeholder may collapse into one."""
    result: dict[tuple, dict] = {}
    for entry in merged.values():
        key = (entry["day"], entry["source"], entry["medium"], entry["campaign"], entry["campaign_id"])
        if key in result:
            for column in ("sessions", "users", "carts", "checkouts", "purchases", "revenue"):
                result[key][column] += entry[column]
        else:
            result[key] = entry
    return list(result.values())


def _id(value: str) -> str:
    return "" if value.startswith("(") else value
