"""Changing a campaign from the dashboard: look, confirm, change, check.

`preview` reads the campaign live and changes nothing. It returns a one-time
token, and only `apply` with that token, sent when the owner presses confirm,
touches the platform. There is no way to delete anything from here.
"""

from __future__ import annotations

import secrets
import threading
import time
from datetime import timedelta

from . import db, profit, util
from .connectors import google_ads, google_auth, tiktok, tiktok_auth
from .net import ApiError
from .profit import AD_SERVICES, PLATFORMS

LIFETIME = 600
BIG_CHANGE = 0.5
_waiting: dict[str, dict] = {}
_lock = threading.Lock()


def accounts(platform: str) -> list[dict]:
    """The accounts whose campaigns can be changed from here, whichever sign-in opens them."""
    ready = [service for service, whose in AD_SERVICES.items() if whose == platform
             and (tiktok_auth.connected() if service == "tiktok" else google_auth.connected(service))]
    return [account for service in ready for account in profit.accounts_read(service)]


def _account(platform: str, account_id: str) -> dict:
    account = next((item for item in accounts(platform) if item["id"] == account_id), None)
    if account is None:
        name = PLATFORMS.get(platform, "المنصة")
        raise ApiError(f"التحكم محتاج ربط مباشر مع {name}. الأرقام اللي من ملف أو من دخول قديم للعرض بس.",
                       code="not_connected")
    return account


def _live(request: dict, account: dict) -> dict:
    """The campaign or ad group exactly as the platform has it now."""
    if request["platform"] == "google":
        if request["level"] != "campaign":
            raise ApiError("التحكم في جوجل على مستوى الحملة بس.", code="level")
        return {"target": google_ads.look(account, request["campaign_id"]), "groups": []}
    campaign, groups = tiktok.look(account, request["campaign_id"])
    if request["level"] == "campaign":
        return {"target": campaign, "campaign": campaign, "groups": groups}
    target = next((group for group in groups if group["id"] == request["target_id"]), None)
    if target is None:
        raise ApiError("المجموعة الإعلانية دي مش موجودة عند تيك توك.", code="gone")
    return {"target": target, "campaign": campaign, "groups": groups}


def _value(request: dict, target: dict):
    return target["state"] if request["action"] == "state" else target["budget"]


def _change(request: dict, account: dict, live: dict, check_only: bool) -> None:
    target = live["target"]
    if request["platform"] == "google":
        if request["action"] == "state":
            google_ads.set_state(account, target["id"], request["value"] == "on", check_only)
        else:
            google_ads.set_budget(account, target, request["value"], check_only)
        return
    if check_only:
        return
    smart, group = bool(live["campaign"]["smart"]), request["level"] == "group"
    if request["action"] == "state":
        tiktok.set_state(account, target["id"], request["value"] == "on", smart=smart, group=group)
    else:
        tiktok.set_budget(account, target["id"], request["value"], smart=smart, group=group, kind=target["budget_kind"])


def preview(request: dict) -> dict:
    request = {
        "platform": str(request.get("platform", "")), "account_id": str(request.get("account_id", "")),
        "campaign_id": str(request.get("campaign_id", "")), "level": str(request.get("level", "campaign")),
        "target_id": str(request.get("target_id") or request.get("campaign_id", "")),
        "action": str(request.get("action", "")), "value": request.get("value"),
    }
    if request["level"] not in ("campaign", "group") or request["action"] not in ("state", "budget"):
        raise ApiError("طلب غير معروف.", code="bad_request")
    if request["action"] == "state" and request["value"] not in ("on", "off"):
        raise ApiError("طلب غير معروف.", code="bad_request")
    if request["action"] == "budget":
        amount = util.num(request["value"])
        if not amount or amount <= 0 or amount > 10_000_000:
            raise ApiError("اكتب الميزانية رقم أكبر من صفر.", code="amount")
        request["value"] = round(amount, 2)
    account = _account(request["platform"], request["account_id"])
    live = _live(request, account)
    target, old = live["target"], _value(request, live["target"])
    if target["state"] == "removed":
        raise ApiError("الحملة دي ممسوحة، ومينفعش تتعدّل.", code="gone")
    if request["action"] == "budget" and not old:
        raise ApiError("الميزانية هنا مش على المستوى ده. غيّرها من المجموعات الإعلانية جوه الحملة.", code="level")
    if old == request["value"]:
        raise ApiError("هي أصلًا كده، مفيش حاجة تتغيّر.", code="same")
    _change(request, account, live, check_only=True)
    token = secrets.token_urlsafe(24)
    with _lock:
        for key in [key for key, item in _waiting.items() if time.time() - item["at"] > LIFETIME]:
            del _waiting[key]
        _waiting[token] = {"at": time.time(), "request": request, "old": old}
    return {
        "token": token, "platform": request["platform"], "level": request["level"], "action": request["action"],
        "name": target["name"], "account": account["name"], "currency": account["currency"], "old": old,
        "new": request["value"], "budget_kind": target.get("budget_kind", ""),
        "warnings": _warnings(request, account, live, old), "notes": _notes(request, live),
    }


def _warnings(request: dict, account: dict, live: dict, old) -> list[str]:
    found = []
    target = live["target"]
    if request["action"] == "budget":
        change = request["value"] / old - 1
        if change > BIG_CHANGE:
            found.append(f"زيادة كبيرة: الميزانية هتبقى {request['value'] / old:.1f} ضعف الحالية.")
        elif change < -BIG_CHANGE:
            found.append(f"تخفيض كبير: هيتبقى {request['value'] / old:.0%} من الميزانية الحالية.")
        if target.get("budget_shared"):
            found.append(f"الميزانية دي مشتركة بين {target['budget_shared']} حملات، والتغيير هيمشي عليهم كلهم.")
    more = request["value"] == "on" or (request["action"] == "budget" and request["value"] > old)
    result = _recent_result(request, account)
    if result and result["amount"] is not None:
        amount = f"{abs(result['amount']):,.0f} ريال"
        if more and result["state"] in ("loss", "waste"):
            found.append(f"الحملة دي خسّرت حوالي {amount} في آخر 14 يوم.")
        if not more and result["state"] == "win":
            found.append(f"الحملة دي كسّبت حوالي {amount} في آخر 14 يوم.")
    if request["value"] == "on" and live["groups"] and all(item["state"] != "on" for item in live["groups"]):
        if request["level"] == "campaign":
            found.append("كل المجموعات الإعلانية جوه الحملة متوقفة، فمش هتصرف لحد ما تشغّل مجموعة.")
    if request["value"] == "on" and request["level"] == "group" and live["campaign"]["state"] != "on":
        found.append("الحملة نفسها متوقفة، فالمجموعة مش هتصرف لحد ما تشغّل الحملة.")
    return found


def _notes(request: dict, live: dict) -> list[str]:
    if request["action"] != "budget":
        return []
    if request["platform"] == "google" and live["target"]["budget_kind"] == "daily":
        return ["جوجل ممكن يصرف في يوم واحد لحد ضعف الميزانية، ويعوّضها باقي الشهر."]
    if request["platform"] == "tiktok" and request["level"] == "group":
        if not live["campaign"]["smart"] and live["target"]["budget_kind"] == "daily":
            return ["تيك توك بيطبّق ميزانية المجموعة الجديدة من الساعة 12 بالليل."]
        if live["target"]["budget_kind"] == "daily":
            return ["تيك توك ممكن يصرف في يوم واحد لحد 125% من الميزانية، ويعوّضها باقي الأسبوع."]
    return []


def _recent_result(request: dict, account: dict) -> dict | None:
    end = util.today()
    start = (end - timedelta(days=13)).isoformat()
    for item in profit.campaigns(start, end.isoformat())["campaigns"]:
        if (item["platform"], item["account_id"], item["id"]) == (request["platform"], account["id"], request["campaign_id"]):
            return item["result"]
    return None


def apply(token: str) -> dict:
    with _lock:
        held = _waiting.pop(token, None)
    if held is None or time.time() - held["at"] > LIFETIME:
        raise ApiError("التأكيد ده قديم. راجع التغيير واضغط تأكيد تاني.", code="expired")
    request = held["request"]
    account = _account(request["platform"], request["account_id"])
    live = _live(request, account)
    if _value(request, live["target"]) != held["old"]:
        raise ApiError("القيمة اتغيّرت من مكان تاني من ساعة ما فتحت التأكيد. راجعها وجرّب تاني.", code="changed")
    name = live["target"]["name"]
    try:
        _change(request, account, live, check_only=False)
    except ApiError as error:
        if error.code == "offline":
            error.message = "الاتصال اتقطع وقت التغيير. حدّث الصفحة وشوف القيمة الحالية قبل ما تعيد."
        _record(request, account, name, held["old"], False, error.message)
        raise
    after = _confirm(request, account)
    _keep(request, after)
    seen = _value(request, after["target"]) == request["value"]
    message = "" if seen else "اتبعت للمنصة، ولسه القيمة القديمة ظاهرة عندها. هتتحدّث بعد شوية."
    _record(request, account, name, held["old"], True, message)
    return {"ok": True, "confirmed": seen, "message": message, "name": name, "value": _value(request, after["target"])}


def _confirm(request: dict, account: dict) -> dict:
    live = {}
    for pause in (0, 1.5, 3):
        time.sleep(pause)
        live = _live(request, account)
        if _value(request, live["target"]) == request["value"]:
            break
    return live


def _keep(request: dict, live: dict) -> None:
    table, keys = ("campaigns", ("platform", "account_id", "id"))
    if request["level"] == "group":
        table = "ad_groups"
    with db.writing() as connection:
        db.upsert(connection, table, keys, [live["target"]])


def _record(request: dict, account: dict, name: str, old, ok: bool, message: str) -> None:
    with db.writing() as connection:
        connection.execute(
            "INSERT INTO changes (at, platform, account_id, level, target_id, name, action, old_value, new_value, "
            "currency, ok, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (util.now_iso(), request["platform"], account["id"], request["level"], request["target_id"], name,
             request["action"], str(old), str(request["value"]), account["currency"], int(ok), message),
        )


def history(limit: int = 100) -> list[dict]:
    return db.rows("SELECT * FROM changes ORDER BY id DESC LIMIT ?", limit)
