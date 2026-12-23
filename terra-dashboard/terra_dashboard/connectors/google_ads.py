"""Google Ads: campaigns, budgets and daily results, and the two changes the
owner can make from here (on/off and budget)."""

from __future__ import annotations

import logging
import re
from collections import defaultdict
from datetime import timedelta

from .. import db, util
from ..net import ApiError
from ..profit import accounts_read, ads_known
from . import google_auth

log = logging.getLogger("terra.google")

BASE = "https://googleads.googleapis.com"
FIRST_VERSION, LAST_VERSION = 26, 40
PLATFORM = "google"
HISTORY_DAYS, REFRESH_DAYS = 400, 30
MICRO = 1_000_000
STATES = {"ENABLED": "on", "PAUSED": "off", "REMOVED": "removed"}
ACCESS = {
    "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION", "CLOUD_PROJECT_NOT_FOUND", "PROJECT_DISABLED",
    "DEVELOPER_TOKEN_NOT_APPROVED", "DEVELOPER_TOKEN_PROHIBITED", "DEVELOPER_TOKEN_PARAMETER_MISSING",
}
WORDS = {
    "NOT_ADS_USER": ("email", "الإيميل اللي دخلت بيه مالوش حساب جوجل ادز. ادخل بالإيميل اللي بتفتح بيه الإعلانات."),
    "CUSTOMER_NOT_ENABLED": ("closed", "حساب جوجل ادز ده مقفول أو لسه متفعّلش."),
    "ACTION_NOT_PERMITTED": ("view_only", "صلاحيتك على حساب جوجل ادز مشاهدة بس. لازم تكون Standard أو Admin."),
    "BUDGET_BELOW_PER_DAY_MINIMUM": ("amount", "الميزانية أقل من الحد الأدنى عند جوجل."),
    "MONEY_AMOUNT_TOO_LARGE": ("amount", "الميزانية أكبر من المسموح عند جوجل."),
}


def _call(service: str, method: str, path: str, *, body=None, login: str = "", retries: int = 3) -> dict:
    """Google retires a version about a year after it comes out, so when the one
    in use is refused the next ones are tried and the working one remembered."""
    version = db.setting("gads_version", FIRST_VERSION)
    headers = {"login-customer-id": login} if login else {}
    first_error = None
    for candidate in range(version, LAST_VERSION + 1):
        try:
            answer = google_auth.call(
                service, method, f"{BASE}/v{candidate}/{path}", body=body, headers=headers, retries=retries
            )
        except ApiError as error:
            if not _retired(error):
                raise _explain(error) from None
            first_error = first_error or error
            continue
        if candidate != version:
            db.set_setting("gads_version", candidate)
        return answer
    raise ApiError("نسخة ربط جوجل ادز قديمة. حدّث اللوحة من ملف التثبيت.", code="version",
                   detail=first_error.detail if first_error else "")


def _retired(error: ApiError) -> bool:
    if "UNSUPPORTED_VERSION" in error.detail or "deprecated" in error.detail.lower():
        return True
    return error.status == 404 and not re.search(r"[A-Z]+_[A-Z]+", error.detail)


def _explain(error: ApiError) -> ApiError:
    if any(code in error.detail for code in ACCESS):
        error.message = "جوجل ادز لسه ما وافقش على مشروعك. اطلب تصريح الإعلانات من «خطوات التجهيز»."
        error.code = "access"
        return error
    for word, (code, message) in WORDS.items():
        if word in error.detail:
            error.message, error.code = message, code
            break
    return error


def search(account: dict, query: str) -> list[dict]:
    """Asks about one account, with the sign-in that opens it."""
    found, token = [], None
    while True:
        body = {"query": " ".join(query.split())}
        if token:
            body["pageToken"] = token
        answer = _call(account["sign_in"], "POST", f"customers/{account['id']}/googleAds:search", body=body,
                       login=account["login_id"])
        found += answer.get("results", [])
        token = answer.get("nextPageToken")
        if not token:
            return found


def accounts(service: str = PLATFORM) -> list[dict]:
    """Every advertising account that the person of one sign-in can open."""
    names = _call(service, "GET", "customers:listAccessibleCustomers").get("resourceNames", [])
    found: dict[str, dict] = {}
    problem = None
    for name in names:
        customer = {"id": name.split("/")[-1], "login_id": "", "sign_in": service}
        try:
            rows = search(customer, "SELECT customer.id, customer.descriptive_name, customer.currency_code, "
                                    "customer.manager, customer.status FROM customer LIMIT 1")
            if not rows:
                continue
            details = rows[0]["customer"]
            if not details.get("manager"):
                found.setdefault(customer["id"], _account(details, customer))
                continue
            manager = {**customer, "login_id": customer["id"]}
            for row in search(
                manager,
                "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, "
                "customer_client.manager, customer_client.status FROM customer_client "
                "WHERE customer_client.manager = FALSE",
            ):
                child = row["customerClient"]
                found.setdefault(str(child["id"]), _account(child, manager))
        except ApiError as error:
            if error.code in ("reconnect", "client", "disabled", "access", "scope", "quota", "offline"):
                raise
            problem = problem or error
    if not found and problem:
        raise problem
    return list(found.values())


def _account(details: dict, through: dict) -> dict:
    return {
        "platform": PLATFORM, "id": str(details["id"]), "name": details.get("descriptiveName") or "حساب جوجل ادز",
        "currency": details.get("currencyCode", ""), "status": details.get("status", ""),
        "login_id": through["login_id"], "sign_in": through["sign_in"],
    }


CAMPAIGNS = """
  SELECT campaign.id, campaign.name, campaign.status, campaign.primary_status, campaign.advertising_channel_type,
    campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.total_amount_micros,
    campaign_budget.period, campaign_budget.explicitly_shared, campaign_budget.reference_count
  FROM campaign
"""


def read_campaign(row: dict, account: str) -> dict:
    campaign, budget = row["campaign"], row.get("campaignBudget", {})
    whole = budget.get("period") == "CUSTOM_PERIOD"
    micros = budget.get("totalAmountMicros") if whole else budget.get("amountMicros")
    shared = bool(budget.get("explicitlyShared")) or int(budget.get("referenceCount") or 0) > 1
    return {
        "platform": PLATFORM, "account_id": account, "id": str(campaign["id"]), "name": campaign.get("name", ""),
        "state": STATES.get(campaign.get("status"), "unknown"), "delivery": campaign.get("primaryStatus", ""),
        "kind": campaign.get("advertisingChannelType", ""), "budget": int(micros) / MICRO if micros else None,
        "budget_kind": "total" if whole else "daily", "budget_ref": budget.get("resourceName", ""),
        "budget_shared": int(budget.get("referenceCount") or 2) if shared else 0, "smart": 0,
        "updated_at": util.now_iso(),
    }


def sync(progress=lambda text, share=None: None, service: str = PLATFORM) -> str:
    accounts_used = accounts_read(service)
    if not accounts_used:
        raise ApiError("اختار حساب جوجل ادز من الربط والإعدادات.", code="choose")
    since = end = util.today()
    total, goals = 0, []
    for account in accounts_used:
        customer = account["id"]
        progress(f"بنقرا حملات {account['name']}")
        campaigns = [read_campaign(row, customer) for row in search(account, CAMPAIGNS)]
        passed = db.days_since_read(f"gads_history:{customer}", customer)
        start = end - timedelta(days=HISTORY_DAYS if passed is None else REFRESH_DAYS + passed)
        rows = search(account, f"""
          SELECT segments.date, campaign.id, metrics.cost_micros, metrics.impressions, metrics.clicks,
            metrics.conversions, metrics.conversions_value
          FROM campaign WHERE segments.date BETWEEN '{start}' AND '{end}'
        """)
        daily = [{
            "platform": PLATFORM, "account_id": customer, "campaign_id": str(row["campaign"]["id"]),
            "day": row["segments"]["date"], "currency": account["currency"],
            "spend": int(row["metrics"].get("costMicros") or 0) / MICRO,
            "impressions": float(row["metrics"].get("impressions") or 0),
            "clicks": float(row["metrics"].get("clicks") or 0),
            "purchases": float(row["metrics"].get("conversions") or 0),
            "value": float(row["metrics"].get("conversionsValue") or 0), "source": "api",
        } for row in rows]
        bought = _purchases(account, start, end)
        if bought is not None:
            for item in daily:
                item["purchases"], item["value"] = bought.get((item["campaign_id"], item["day"]), (0.0, 0.0))
        save_daily(PLATFORM, customer, start.isoformat(), end.isoformat(), campaigns, daily)
        since = min(since, start)
        db.was_read(f"gads_history:{customer}", customer, end)
        total += len(campaigns)
        goals.append(_goals(account))
    if None not in goals:
        db.set_setting(f"gads_goals:{service}", {name: sum(item[name] for item in goals) for name in goals[0]})
    ads_known(service, since.isoformat(), end.isoformat())
    return util.campaigns(total)


def _purchases(account: dict, start, end) -> dict[tuple[str, str], list[float]] | None:
    """The purchases of each campaign and day, and their value.

    Google's `conversions` adds up every goal, an opened page too. It only tells
    the goals apart in a question that leaves out spend and clicks. When it
    refuses to, the caller keeps Google's own total.
    """
    try:
        rows = search(account, f"""
          SELECT segments.date, segments.conversion_action_category, campaign.id,
            metrics.conversions, metrics.conversions_value
          FROM campaign WHERE segments.date BETWEEN '{start}' AND '{end}'
        """)
    except ApiError as error:
        log.warning("purchases: %s (%s)", error.message, error.detail)
        return None
    found = defaultdict(lambda: [0.0, 0.0])
    for row in rows:
        if row["segments"].get("conversionActionCategory") == "PURCHASE":
            entry = found[str(row["campaign"]["id"]), row["segments"]["date"]]
            entry[0] += float(row["metrics"].get("conversions") or 0)
            entry[1] += float(row["metrics"].get("conversionsValue") or 0)
    return found


def save_daily(platform: str, account: str, start: str, end: str, campaigns: list[dict], daily: list[dict]) -> None:
    """Replaces what was known about these days, including rows from a file."""
    with db.writing() as connection:
        connection.execute(
            "DELETE FROM ad_daily WHERE platform=? AND account_id IN (?, '') AND day BETWEEN ? AND ?",
            (platform, account, start, end),
        )
        db.upsert(connection, "campaigns", ("platform", "account_id", "id"), campaigns)
        db.upsert(connection, "ad_daily", ("platform", "account_id", "campaign_id", "day"), daily)


def _goals(account: dict) -> dict | None:
    """Whether Google Ads is told about purchases at all. Without that, zero
    purchases says nothing about the ads."""
    try:
        rows = search(account, """
          SELECT conversion_action.name, conversion_action.category, conversion_action.primary_for_goal
          FROM conversion_action WHERE conversion_action.status = 'ENABLED'
        """)
    except ApiError:
        return None
    goals = [row["conversionAction"] for row in rows]
    purchase = [goal for goal in goals if goal.get("category") == "PURCHASE"]
    return {
        "count": len(goals), "purchase": len(purchase),
        "primary": sum(bool(goal.get("primaryForGoal")) for goal in purchase),
    }


# ------------------------------------------------------------ changes


def look(account: dict, campaign_id: str) -> dict:
    """The campaign as Google has it right now."""
    rows = search(account, CAMPAIGNS + f" WHERE campaign.id = {int(campaign_id)}")
    if not rows:
        raise ApiError("الحملة دي مش موجودة في جوجل ادز.", code="gone")
    return read_campaign(rows[0], account["id"])


def _change(account: dict, what: str, body: dict) -> None:
    _call(account["sign_in"], "POST", f"customers/{account['id']}/{what}:mutate", login=account["login_id"], retries=0, body=body)


def set_state(account: dict, campaign_id: str, on: bool, check_only: bool) -> None:
    _change(account, "campaigns", {
        "operations": [{
            "updateMask": "status",
            "update": {
                "resourceName": f"customers/{account['id']}/campaigns/{int(campaign_id)}",
                "status": "ENABLED" if on else "PAUSED",
            },
        }],
        "validateOnly": check_only,
    })


def set_budget(account: dict, campaign: dict, amount: float, check_only: bool) -> None:
    field, mask = ("totalAmountMicros", "total_amount_micros") if campaign["budget_kind"] == "total" else (
        "amountMicros", "amount_micros")
    _change(account, "campaignBudgets", {
        "operations": [{
            "updateMask": mask,
            "update": {"resourceName": campaign["budget_ref"], field: str(round(amount * 100) * (MICRO // 100))},
        }],
        "validateOnly": check_only,
    })
