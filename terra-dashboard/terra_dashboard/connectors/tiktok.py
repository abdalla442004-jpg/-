"""TikTok Ads: campaigns, ad groups and daily results, and the changes the owner
can make from here (on/off and budget). Nothing here can delete anything."""

from __future__ import annotations

import time
from datetime import timedelta

from .. import db, util
from ..net import ApiError
from ..profit import accounts_read, ads_known
from . import tiktok_auth
from .google_ads import save_daily

PLATFORM = "tiktok"
HISTORY_DAYS, REFRESH_DAYS, WINDOW = 400, 30, 30
PAGE = 150  # replies of this many rows were seen to arrive whole
BUSY = {40100, 40016, 50000, 50002, 51010}
STATES = {"ENABLE": "on", "DISABLE": "off"}
CAMPAIGN_FIELDS = [
    "campaign_id", "campaign_name", "operation_status", "secondary_status", "budget", "budget_mode",
    "budget_optimize_on", "objective_type", "campaign_automation_type", "is_smart_performance_campaign",
    "is_search_campaign", "create_time",
]
GROUP_FIELDS = [
    "adgroup_id", "adgroup_name", "campaign_id", "operation_status", "secondary_status", "budget", "budget_mode",
    "scheduled_budget",
]
METRICS = ["spend", "impressions", "clicks", "complete_payment", "total_complete_payment_rate", "currency"]
# Without this a deleted campaign disappears from the report, and what it spent
# would vanish from the profit.
WITH_DELETED = [{"field_name": "campaign_status", "filter_type": "IN", "filter_value": '["STATUS_ALL"]'}]


def _call(tool: str, values: dict, retries: int = 3) -> dict:
    for attempt in range(retries + 1):
        reply = tiktok_auth.call(tool, values, retries)
        code = reply.get("code")
        if code == 0:
            return reply.get("data") or {}
        if code not in BUSY or attempt == retries:
            break
        time.sleep(2 ** attempt)
    words = str(reply.get("message", ""))
    detail = f"{tool}: {code} {words}"
    if code == 40100:
        raise ApiError("تيك توك طلب نهدّى شوية. هنكمّل في التحديث الجاي.", code="busy", detail=detail)
    if code == 40001:
        raise ApiError("الحساب ده مش ضمن اللي وافقت عليه عند تيك توك، أو الصلاحية ناقصة. سجّل دخول تاني بالحساب اللي "
                       "بيدير الإعلانات ووافق على كل الصلاحيات.", code="permission", detail=detail)
    raise ApiError(f"تيك توك رفض الطلب: {words[:200] or code}", code=str(code or ""), detail=detail)


def accounts() -> list[dict]:
    """Every advertising account the signed-in person agreed to open."""
    ids = [str(item["advertiser_id"]) for item in _call("auth_advertiser_get", {}).get("list", [])]
    result = []
    for begin in range(0, len(ids), 100):
        data = _call("advertiser_info_get", {
            "advertiser_ids": ids[begin:begin + 100], "fields": ["advertiser_id", "name", "currency", "status"],
        })
        for item in data.get("list", []):
            result.append({
                "platform": PLATFORM, "id": str(item["advertiser_id"]), "name": item.get("name") or "حساب تيك توك",
                "currency": item.get("currency", ""), "status": item.get("status", ""), "login_id": "",
                "sign_in": PLATFORM,
            })
    return sorted(result, key=lambda item: ids.index(item["id"]))


# ------------------------------------------------------------ reading


def _pages(tool: str, values: dict) -> list[dict]:
    found, page = [], 1
    while True:
        data = _call(tool, {**values, "page": page, "page_size": PAGE})
        found += data.get("list", [])
        about = data.get("page_info") or {}
        if page >= int(about.get("total_page") or 1):
            break
        page += 1
    if len(found) < int(about.get("total_number") or 0):
        # Rows that went missing would look like money that was never spent.
        raise ApiError("تيك توك رجّع أرقام ناقصة. هنجرّب في التحديث الجاي.", code="partial",
                       detail=f"{tool}: {len(found)} of {about['total_number']} rows")
    return found


def read_campaign(raw: dict, account: str) -> dict:
    budget = util.num(raw.get("budget"), 0) or None
    smart = raw.get("campaign_automation_type") == "UPGRADED_SMART_PLUS"
    status = raw.get("secondary_status", "")
    return {
        "platform": PLATFORM, "account_id": account, "id": str(raw["campaign_id"]), "name": raw.get("campaign_name", ""),
        "state": "removed" if "DELETE" in status else STATES.get(raw.get("operation_status"), "unknown"),
        "delivery": status, "kind": "SEARCH" if raw.get("is_search_campaign") else raw.get("objective_type", ""),
        "budget": budget, "budget_kind": _budget_kind(raw.get("budget_mode", "")) if budget else "",
        "budget_ref": "", "budget_shared": 0, "smart": int(smart), "updated_at": util.now_iso(),
    }


def _budget_kind(mode: str) -> str:
    return {"BUDGET_MODE_TOTAL": "total", "BUDGET_MODE_INFINITE": ""}.get(mode, "daily")


def read_group(raw: dict, account: str) -> dict:
    budget = util.num(raw.get("budget"), 0) or None
    status = raw.get("secondary_status", "")
    return {
        "platform": PLATFORM, "account_id": account, "campaign_id": str(raw["campaign_id"]), "id": str(raw["adgroup_id"]),
        "name": raw.get("adgroup_name", ""),
        "state": "removed" if status == "ADGROUP_STATUS_DELETE" else STATES.get(raw.get("operation_status"), "unknown"),
        "delivery": status, "budget": budget, "budget_kind": _budget_kind(raw.get("budget_mode", "")) if budget else "",
        "updated_at": util.now_iso(),
    }


def read_day(raw: dict, account: dict) -> dict:
    metrics, dimensions = raw["metrics"], raw["dimensions"]
    return {
        "platform": PLATFORM, "account_id": account["id"], "campaign_id": str(dimensions["campaign_id"]),
        "day": dimensions["stat_time_day"][:10], "currency": metrics.get("currency") or account["currency"],
        "spend": util.num(metrics.get("spend"), 0), "impressions": util.num(metrics.get("impressions"), 0),
        "clicks": util.num(metrics.get("clicks"), 0), "purchases": util.num(metrics.get("complete_payment"), 0),
        "value": util.num(metrics.get("total_complete_payment_rate"), 0), "source": "api",
    }


def sync(progress=lambda text, share=None: None) -> str:
    chosen = accounts_read(PLATFORM)
    if not chosen:
        raise ApiError("اختار حساب تيك توك من الربط والإعدادات.", code="choose")
    end = util.today()
    since = end.isoformat()
    total = 0
    for account in chosen:
        advertiser = {"advertiser_id": account["id"]}
        progress(f"بنقرا حملات {account['name']}")
        campaigns = [read_campaign(raw, account["id"]) for raw in _pages("campaign_get", {
            **advertiser, "fields": CAMPAIGN_FIELDS, "filtering": {"primary_status": "STATUS_ALL"},
        })]
        groups = [read_group(raw, account["id"]) for raw in _pages("adgroup_get", {**advertiser, "fields": GROUP_FIELDS})]
        with db.writing() as connection:
            connection.execute("DELETE FROM ad_groups WHERE platform=? AND account_id=?", (PLATFORM, account["id"]))
            db.upsert(connection, "ad_groups", ("platform", "account_id", "id"), groups)
        passed = db.days_since_read(f"tiktok_history:{account['id']}", account["id"])
        days = HISTORY_DAYS if passed is None else REFRESH_DAYS - 1 + passed
        windows = list(util.chunks(end - timedelta(days=days), end, WINDOW))
        for index, (start, last) in enumerate(windows):
            progress(f"بنقرا أرقام {account['name']}", index / len(windows))
            daily = [read_day(raw, account) for raw in _pages("report_integrated_get", {
                **advertiser, "report_type": "BASIC", "data_level": "AUCTION_CAMPAIGN",
                "dimensions": ["campaign_id", "stat_time_day"], "metrics": METRICS, "filtering": WITH_DELETED,
                "start_date": start, "end_date": last,
            })]
            used = [row for row in daily if row["spend"] or row["impressions"] or row["purchases"]]
            save_daily(PLATFORM, account["id"], start, last, campaigns if index == 0 else [], used)
        db.was_read(f"tiktok_history:{account['id']}", account["id"], end)
        since = min(since, windows[-1][0])
        total += len(campaigns)
    ads_known(PLATFORM, since, end.isoformat())
    return util.campaigns(total)


# ------------------------------------------------------------ changes


def look(account: dict, campaign_id: str) -> tuple[dict, list[dict]]:
    """The campaign and its ad groups as TikTok has them right now."""
    advertiser = {"advertiser_id": account["id"]}
    found = _pages("campaign_get", {**advertiser, "fields": CAMPAIGN_FIELDS, "filtering": {"campaign_ids": [campaign_id]}})
    if not found:
        raise ApiError("الحملة دي مش موجودة عند تيك توك.", code="gone")
    groups = _pages("adgroup_get", {**advertiser, "fields": GROUP_FIELDS, "filtering": {"campaign_ids": [campaign_id]}})
    return read_campaign(found[0], account["id"]), [read_group(raw, account["id"]) for raw in groups]


def set_state(account: dict, target_id: str, on: bool, *, smart: bool, group: bool) -> None:
    level = "adgroup" if group else "campaign"
    _call(f"{'smart_plus_' if smart else ''}{level}_status_update", retries=0, values={
        "advertiser_id": account["id"], f"{level}_ids": [target_id], "operation_status": "ENABLE" if on else "DISABLE",
    })


def set_budget(account: dict, target_id: str, amount: float, *, smart: bool, group: bool, kind: str) -> None:
    prefix, amount = "smart_plus_" if smart else "", round(amount, 2)
    if not group:
        _call(f"{prefix}campaign_update", retries=0, values={
            "advertiser_id": account["id"], "campaign_id": target_id, "budget": amount,
        })
        return
    # An ordinary ad group's daily budget can only change from the next midnight.
    later = not smart and kind == "daily"
    name = "scheduled_budget" if later else "budget"
    _call(f"{prefix}adgroup_budget_update", retries=0, values={
        "advertiser_id": account["id"], name: [{"adgroup_id": target_id, name: amount}],
    })
