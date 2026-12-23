"""Google Search Console: what people typed in Google, and where the store showed up."""

from __future__ import annotations

import urllib.parse
from datetime import timedelta

from .. import db, util
from ..net import ApiError
from . import google_auth
from .store import SITE

BASE = "https://searchconsole.googleapis.com/webmasters/v3"
HISTORY_DAYS, REFRESH_DAYS, CHUNK = 480, 5, 30  # Google itself keeps 16 months
ROWS = 25_000
KINDS = {"all": (), "query": ("query",), "page": ("page",)}


def sites() -> list[dict]:
    """The sites this person may read. The store's own come first, and a whole
    domain before one address of it."""
    found = []
    for item in google_auth.call("search", "GET", f"{BASE}/sites").get("siteEntry", []):
        address, whole = item["siteUrl"], item["siteUrl"].startswith("sc-domain:")
        if "unverified" in item.get("permissionLevel", "").lower() or not whole and not address.startswith("http"):
            continue
        name = address.removeprefix("sc-domain:").split("//")[-1].strip("/")
        found.append({"id": address, "name": name, "account": "الدومين كله" if whole else "",
                      "own": name.removeprefix("www.") == SITE})
    return sorted(found, key=lambda item: (not item["own"], not item["account"]))


def report(site: str, start: str, end: str, dimensions: tuple) -> list[dict]:
    found = []
    while True:
        rows = google_auth.call(
            "search", "POST", f"{BASE}/sites/{urllib.parse.quote(site, safe='')}/searchAnalytics/query", body={
                "startDate": start, "endDate": end, "dimensions": ["date", *dimensions], "type": "web",
                "dataState": "final", "rowLimit": ROWS, "startRow": len(found),
            }).get("rows", [])
        found += rows
        if len(rows) < ROWS:
            return found


def sync(progress=lambda text, share=None: None) -> str:
    chosen = db.setting("search_site")
    if not chosen:
        raise ApiError("اختار موقعك من سيرش كونسول في الربط والإعدادات.", code="choose")
    site, end = chosen["id"], util.today() - timedelta(days=1)
    same = db.setting("search_history") == site
    held = db.value("SELECT max(day) FROM searches WHERE kind='all'") if same else None
    start = util.to_date(held) - timedelta(days=REFRESH_DAYS) if held else end - timedelta(days=HISTORY_DAYS)
    if not same:
        db.set_setting("search_history", None)  # until this site is read completely, no other one is either
    pieces = list(util.chunks(start, end, CHUNK))
    for index, (first, last) in enumerate(pieces):
        progress("بنقرا كلمات البحث", index / len(pieces))
        found = [{
            "day": row["keys"][0], "kind": kind, "label": "".join(row["keys"][1:]), "clicks": row.get("clicks", 0),
            "impressions": row.get("impressions", 0), "position": row.get("position", 0),
        } for kind, dimensions in KINDS.items() for row in report(site, first, last, dimensions)]
        with db.writing() as connection:
            if not same and not index:  # the numbers of another site
                connection.execute("DELETE FROM searches")
            connection.execute("DELETE FROM searches WHERE day BETWEEN ? AND ?", (first, last))
            db.upsert(connection, "searches", ("kind", "day", "label"), found)
    db.set_setting("search_history", site)
    until = db.value("SELECT max(day) FROM searches WHERE kind='all'")
    return f"لحد {util.day_name(until)}" if until else "المتجر لسه مظهرش في بحث جوجل"
