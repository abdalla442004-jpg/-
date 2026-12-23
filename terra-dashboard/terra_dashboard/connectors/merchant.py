"""Google Merchant Center: which products Google shows, and why it refuses some."""

from __future__ import annotations

import json
from datetime import timedelta

from .. import db, util
from ..net import ApiError
from . import google_auth

BASE = "https://merchantapi.googleapis.com"
HISTORY_DAYS, REFRESH_DAYS = 90, 7


def accounts() -> list[dict]:
    found, token = [], None
    while True:
        answer = google_auth.call(
            "merchant", "GET", f"{BASE}/accounts/v1/accounts", params={"pageSize": 250, "pageToken": token})
        for item in answer.get("accounts", []):
            found.append({
                "id": str(item.get("accountId") or item.get("name", "").split("/")[-1]),
                "name": item.get("accountName", ""),
            })
        token = answer.get("nextPageToken")
        if not token:
            return found


def register(account_id: str, email: str) -> None:
    """Google asks for this once: it links the owner's project to the store."""
    google_auth.call(
        "merchant", "POST", f"{BASE}/accounts/v1/accounts/{account_id}/developerRegistration:registerGcp",
        body={"developerEmail": email}, retries=0,
    )


def _search(account_id: str, query: str) -> list[dict]:
    found, token = [], None
    while True:
        body = {"query": " ".join(query.split()), "pageSize": 1000}
        if token:
            body["pageToken"] = token
        answer = google_auth.call("merchant", "POST", f"{BASE}/reports/v1/accounts/{account_id}/reports:search", body=body)
        found += answer.get("results", [])
        token = answer.get("nextPageToken")
        if not token:
            return found


def read_product(view: dict) -> dict:
    price = view.get("price") or {}
    issues = [{
        "code": issue.get("type", {}).get("code", ""),
        "field": issue.get("type", {}).get("canonicalAttribute", ""),
        "severity": issue.get("severity", {}).get("aggregatedSeverity", ""),
        "resolution": issue.get("resolution", ""),
    } for issue in view.get("itemIssues", [])]
    micros = price.get("amountMicros")
    image = view.get("thumbnailLink", "")
    return {
        "id": view["id"], "offer_id": view.get("offerId", ""), "title": view.get("title", ""),
        "price": int(micros) / 1_000_000 if micros else None, "currency": price.get("currencyCode", ""),
        "availability": view.get("availability", ""), "status": view.get("aggregatedReportingContextStatus", ""),
        "image": image if image.startswith("https://") else "", "issues": json.dumps(issues, ensure_ascii=False),
    }


def sync(progress=lambda text, share=None: None) -> str:
    chosen = db.setting("merchant_account")
    if not chosen:
        raise ApiError("اختار حساب ميرشنت من الربط والإعدادات.", code="choose")
    account_id = chosen["id"]
    progress("بنقرا حالة المنتجات في ميرشنت")
    products = [read_product(row["productView"]) for row in _search(account_id, """
      SELECT id, offer_id, title, price, availability, aggregated_reporting_context_status, item_issues, thumbnail_link
      FROM product_view
    """)]
    end = util.today()
    passed = db.days_since_read("merchant_history", account_id)
    start = end - timedelta(days=HISTORY_DAYS if passed is None else REFRESH_DAYS + passed)
    daily: dict[tuple, dict] = {}
    for row in _search(account_id, f"""
      SELECT date, offer_id, title, clicks, impressions FROM product_performance_view
      WHERE date BETWEEN '{start}' AND '{end}'
    """):
        view = row["productPerformanceView"]
        date = view["date"]
        key = (f"{date['year']:04d}-{date['month']:02d}-{date['day']:02d}", view.get("offerId", ""))
        entry = daily.setdefault(key, {
            "day": key[0], "offer_id": key[1], "title": view.get("title", ""), "clicks": 0.0, "impressions": 0.0,
        })
        entry["clicks"] += float(view.get("clicks") or 0)
        entry["impressions"] += float(view.get("impressions") or 0)
    issues = google_auth.call(
        "merchant", "GET", f"{BASE}/accounts/v1/accounts/{account_id}/issues",
        params={"pageSize": 100, "languageCode": "ar"},
    ).get("accountIssues", [])
    with db.writing() as connection:
        connection.execute("DELETE FROM merchant_products")
        db.upsert(connection, "merchant_products", ("id",), products)
        if passed is None:  # the numbers of another account
            connection.execute("DELETE FROM merchant_daily")
        connection.execute("DELETE FROM merchant_daily WHERE day BETWEEN ? AND ?", (start.isoformat(), end.isoformat()))
        db.upsert(connection, "merchant_daily", ("day", "offer_id"), list(daily.values()))
        connection.execute("DELETE FROM merchant_issues")
        for item in issues:
            link = str(item.get("documentationUri", ""))
            connection.execute(
                "INSERT INTO merchant_issues (title, detail, severity, link) VALUES (?, ?, ?, ?)",
                (item.get("title", ""), item.get("detail", ""), item.get("severity", ""),
                 link if link.startswith("https://") else ""),
            )
    db.was_read("merchant_history", account_id, end)
    return f"{util.products(len(products))} في ميرشنت"
