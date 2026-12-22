"""TikTok Ads: campaigns, ad groups and daily results, and the changes the owner
can make from here (on/off and budget). Nothing here can delete anything."""

from __future__ import annotations

import json
import time
import urllib.parse
from datetime import timedelta

from .. import db, net, util, vault
from ..net import ApiError
from ..profit import ads_known
from .google_ads import save_daily

BASE = "https://business-api.tiktok.com/open_api/v1.3"
PORTAL = "https://business-api.tiktok.com/portal/auth"
PLATFORM = "tiktok"
HISTORY_DAYS, REFRESH_DAYS, WINDOW = 400, 30, 30
BUSY = {40100, 40016, 50000, 50002, 51010}
SIGNED_OUT = {40102, 40103, 40104, 40105}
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


def app() -> dict | None:
    return vault.get("tiktok_app")


def connected() -> bool:
    return bool((vault.get("tiktok") or {}).get("token"))


def _call(method: str, path: str, *, params=None, body=None, token: str | None = None, retries: int = 3) -> dict:
    if token is None:
        saved = vault.get("tiktok") or {}
        token = saved.get("token", "")
        if not token:
            raise ApiError("تيك توك مش مربوط.", code="not_connected")
    ready = {key: json.dumps(value) if isinstance(value, (list, dict)) else value for key, value in (params or {}).items()}
    for attempt in range(retries + 1):
        status, content = net.request(
            method, f"{BASE}/{path}", params=ready or None, body=body, retries=retries,
            headers={"Access-Token": token} if token else {},
        )
        code = content.get("code") if isinstance(content, dict) else None
        if status == 200 and code == 0:
            return content.get("data") or {}
        if code in BUSY and attempt < retries:
            time.sleep(2 ** attempt)
            continue
        break
    words = str(content.get("message", "")) if isinstance(content, dict) else ""
    detail = f"{path}: {code} {words}"
    if code in SIGNED_OUT or status == 401:
        raise ApiError("ربط تيك توك انتهى. اربطه تاني من الربط والإعدادات.", status=status, code="reconnect", detail=detail)
    if code == 40100:
        raise ApiError("تيك توك طلب نهدّى شوية. هنكمّل في التحديث الجاي.", status=status, code="busy", detail=detail)
    if code == 40001:
        raise ApiError("التطبيق ناقصه صلاحية عند تيك توك، أو حساب الإعلانات مش ضمن الموافقة.", status=status,
                       code="permission", detail=detail)
    raise ApiError(f"تيك توك رفض الطلب: {words[:200] or status}", status=status, code=str(code or ""), detail=detail)


# ------------------------------------------------------------ connecting


def save_app(app_id: str, secret: str, redirect: str) -> str:
    """Keeps the developer app and returns the address that asks for permission."""
    app_id, secret, redirect = app_id.strip(), secret.strip(), redirect.strip()
    if not app_id.isdigit() or len(secret) < 20:
        raise ApiError("اكتب App ID (أرقام بس) و Secret زي ما هم في صفحة التطبيق عند تيك توك.", code="app")
    if not redirect.startswith("https://") and not redirect.startswith("http://127.0.0.1"):
        raise ApiError("رابط الرجوع لازم يبدأ بـ https:// وبنفس الشكل المكتوب في التطبيق.", code="app")
    vault.put("tiktok_app", {"id": app_id, "secret": secret, "redirect": redirect})
    return permission_url()


def permission_url() -> str:
    details = app()
    if not details:
        raise ApiError("اكتب بيانات تطبيق تيك توك الأول.", code="app")
    return PORTAL + "?" + urllib.parse.urlencode({
        "app_id": details["id"], "state": "terra", "redirect_uri": details["redirect"],
    })


def read_code(text: str) -> str:
    """The one-time code, from the address TikTok sends the browser back to."""
    text = text.strip()
    if "?" in text or "=" in text:
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(text).query or text.lstrip("?"))
        text = (query.get("auth_code") or query.get("code") or [""])[0]
    if len(text) < 10 or not all(letter.isalnum() or letter in "-_" for letter in text):
        raise ApiError("الرابط ده مفيهوش كود الموافقة. انسخ الرابط كله من فوق بعد ما توافق.", code="auth_code")
    return text


def finish(address: str) -> list[dict]:
    details = app()
    if not details:
        raise ApiError("اكتب بيانات تطبيق تيك توك الأول.", code="app")
    data = _call("POST", "oauth2/access_token/", token="", retries=0, body={
        "app_id": details["id"], "secret": details["secret"], "auth_code": read_code(address),
    })
    token = data.get("access_token")
    if not token:
        raise ApiError("تيك توك مرجعش مفتاح الربط. افتح صفحة الموافقة تاني.", code="auth_code")
    vault.put("tiktok", {"token": token})
    return accounts([str(item) for item in data.get("advertiser_ids", [])])


def disconnect() -> None:
    saved, details = vault.get("tiktok"), app()
    vault.drop("tiktok")
    if saved and details:
        try:
            _call("POST", "oauth2/revoke_token/", retries=0, token=saved["token"], body={
                "app_id": details["id"], "secret": details["secret"], "access_token": saved["token"],
            })
        except ApiError:
            pass


def accounts(ids: list[str] | None = None) -> list[dict]:
    if not ids:
        details = app() or {}
        found = _call("GET", "oauth2/advertiser/get/", params={"app_id": details.get("id"), "secret": details.get("secret")})
        ids = [str(item["advertiser_id"]) for item in found.get("list", [])]
    result = []
    for begin in range(0, len(ids), 100):
        data = _call("GET", "advertiser/info/", params={
            "advertiser_ids": ids[begin:begin + 100], "fields": ["advertiser_id", "name", "currency", "status"],
        })
        for item in data.get("list", []):
            result.append({
                "platform": PLATFORM, "id": str(item["advertiser_id"]), "name": item.get("name") or "حساب تيك توك",
                "currency": item.get("currency", ""), "status": item.get("status", ""), "login_id": "",
            })
    return result


# ------------------------------------------------------------ reading


def _pages(path: str, params: dict) -> list[dict]:
    found, page = [], 1
    while True:
        data = _call("GET", path, params={**params, "page": page, "page_size": 1000})
        found += data.get("list", [])
        if page >= int((data.get("page_info") or {}).get("total_page") or 1):
            return found
        page += 1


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
    chosen = db.rows("SELECT * FROM ad_accounts WHERE platform=? AND enabled=1", PLATFORM)
    if not chosen:
        raise ApiError("اختار حساب تيك توك من الربط والإعدادات.", code="choose")
    end = util.today()
    since = end.isoformat()
    total = 0
    for account in chosen:
        advertiser = {"advertiser_id": account["id"]}
        progress(f"بنقرا حملات {account['name']}")
        campaigns = [read_campaign(raw, account["id"]) for raw in _pages("campaign/get/", {
            **advertiser, "fields": CAMPAIGN_FIELDS, "filtering": {"primary_status": "STATUS_ALL"},
        })]
        groups = [read_group(raw, account["id"]) for raw in _pages("adgroup/get/", {**advertiser, "fields": GROUP_FIELDS})]
        with db.writing() as connection:
            connection.execute("DELETE FROM ad_groups WHERE platform=? AND account_id=?", (PLATFORM, account["id"]))
            db.upsert(connection, "ad_groups", ("platform", "account_id", "id"), groups)
        done = db.setting(f"tiktok_history:{account['id']}")
        windows = list(util.chunks(end - timedelta(days=REFRESH_DAYS - 1 if done else HISTORY_DAYS), end, WINDOW))
        for index, (start, last) in enumerate(windows):
            progress(f"بنقرا أرقام {account['name']}", index / len(windows))
            daily = [read_day(raw, account) for raw in _pages("report/integrated/get/", {
                **advertiser, "report_type": "BASIC", "data_level": "AUCTION_CAMPAIGN",
                "dimensions": ["campaign_id", "stat_time_day"], "metrics": METRICS, "filtering": WITH_DELETED,
                "start_date": start, "end_date": last,
            })]
            used = [row for row in daily if row["spend"] or row["impressions"] or row["purchases"]]
            save_daily(PLATFORM, account["id"], start, last, campaigns if index == 0 else [], used)
        db.set_setting(f"tiktok_history:{account['id']}", True)
        since = min(since, windows[-1][0])
        total += len(campaigns)
    ads_known(PLATFORM, since, end.isoformat())
    return util.campaigns(total)


# ------------------------------------------------------------ changes


def look(account: dict, campaign_id: str) -> tuple[dict, list[dict]]:
    """The campaign and its ad groups as TikTok has them right now."""
    advertiser = {"advertiser_id": account["id"]}
    found = _pages("campaign/get/", {**advertiser, "fields": CAMPAIGN_FIELDS, "filtering": {"campaign_ids": [campaign_id]}})
    if not found:
        raise ApiError("الحملة دي مش موجودة عند تيك توك.", code="gone")
    groups = _pages("adgroup/get/", {**advertiser, "fields": GROUP_FIELDS, "filtering": {"campaign_ids": [campaign_id]}})
    return read_campaign(found[0], account["id"]), [read_group(raw, account["id"]) for raw in groups]


def set_state(account: dict, target_id: str, on: bool, *, smart: bool, group: bool) -> None:
    level = "adgroup" if group else "campaign"
    _call("POST", f"{'smart_plus/' if smart else ''}{level}/status/update/", retries=0, body={
        "advertiser_id": account["id"], f"{level}_ids": [target_id], "operation_status": "ENABLE" if on else "DISABLE",
    })


def set_budget(account: dict, target_id: str, amount: float, *, smart: bool, group: bool, kind: str) -> None:
    prefix, amount = "smart_plus/" if smart else "", round(amount, 2)
    if not group:
        _call("POST", f"{prefix}campaign/update/", retries=0, body={
            "advertiser_id": account["id"], "campaign_id": target_id, "budget": amount,
        })
        return
    # An ordinary ad group's daily budget can only change from the next midnight.
    later = not smart and kind == "daily"
    name = "scheduled_budget" if later else "budget"
    _call("POST", f"{prefix}adgroup/budget/update/", retries=0, body={
        "advertiser_id": account["id"], name: [{"adgroup_id": target_id, name: amount}],
    })
