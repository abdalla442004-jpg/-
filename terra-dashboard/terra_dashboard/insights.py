"""What the owner should look at first, in plain words and with a place to fix it.

Each one is worked out from the numbers of the period; nothing is guessed.
Amounts inside a sentence are marked, so whoever shows it can write them in the
currency on display.
"""

from __future__ import annotations

import re

from . import db, profit, util
from .connectors import google_auth

ORDER = {"critical": 0, "serious": 1, "warning": 2, "good": 3}
TAG = "utm_source=tiktok&utm_medium=cpc&utm_campaign=__CAMPAIGN_NAME__&utm_id=__CAMPAIGN_ID__"

SMALL = 5.0  # a campaign that lost less than this many riyals is not news


def money(amount: float) -> str:
    """An amount in riyals, marked for the reader to write out."""
    return f"\ue000{abs(amount):.2f}\ue001"


def plain(text: str) -> str:
    """The sentence with its amounts written in riyals."""
    def write(found: re.Match) -> str:
        amount = float(found[1])
        return f"{amount:,.0f} ريال" if amount >= 100 else f"{amount:,.2f}".rstrip("0").rstrip(".") + " ريال"

    return re.sub("\ue000([0-9.]+)\ue001", write, text)


def _quoted(name: str, length: int = 60) -> str:
    """A name kept in its own direction, so Latin and Arabic parts stay in order."""
    return f"«\u2068{name[:length]}\u2069»"


def _names(items: list[dict], limit: int = 2) -> str:
    shown = "، ".join(_quoted(item["name"], 48) for item in items[:limit])
    rest = len(items) - limit
    return shown + (f" و{util.counted(rest, 'واحدة تانية', 'اتنين كمان', 'تانيين', 'تانيين')}" if rest > 0 else "")


def _note(key: str, level: str, title: str, text: str, page: str, label: str, **extra) -> dict:
    return {"key": key, "level": level, "title": title, "text": text, "page": page, "label": label, **extra}


def build(summary: dict, ads: dict, products: list[dict], problems: dict[str, dict]) -> list[dict]:
    found = [
        *_connections(summary, problems), *_missing(summary), *_campaigns(ads), *_products(products, summary),
        *_trend(summary), *_tracking(ads), *_merchant(),
    ]
    return sorted(found, key=lambda item: ORDER[item["level"]])


def _connections(summary: dict, problems: dict[str, dict]) -> list[dict]:
    stopped: dict[tuple, dict[str, str]] = {}
    for source, item in problems.items():  # what stopped Google's services together is said once
        part = "google" if source in google_auth.SCOPES else source
        stopped.setdefault((part, item["code"], item["message"]), {})[source] = item["name"]
    found = [
        _note(f"sync:{'+'.join(names)}", "serious", f"{' و'.join(names.values())}: التحديث واقف", message, "settings",
              "سجّل دخول" if code == "reconnect" else "افتح الربط", section=part if len(names) > 1 else next(iter(names)))
        for (part, code, message), names in stopped.items()
    ]
    for item in summary["gaps"]["ads_behind"]:
        found.append(_note(
            f"behind:{item['service']}", "serious", f"أرقام {item['name']} واقفة عند {util.day_name(item['until'])}",
            "صرف الأيام اللي بعدها مش مخصوم، فالربح الظاهر أكبر من الحقيقي.", "settings", "حدّث الأرقام",
            section=item["service"],
        ))
    check = db.setting("store_check")
    if check and abs(check["theirs"] - check["ours"]) > max(5, 0.01 * check["theirs"]):
        found.append(_note(
            "store_check", "warning", "مجموع الطلبات مختلف عن تقرير المتجر",
            f"تقرير المتجر بيقول {money(check['theirs'])} في آخر 30 يوم، واللوحة حاسبة {money(check['ours'])}.",
            "settings", "شوف التفاصيل", section="store",
        ))
    return found


def _missing(summary: dict) -> list[dict]:
    gaps, totals, found = summary["gaps"], summary["totals"], []
    if gaps["ads_missing"] and totals["orders"]:
        found.append(_note("ads", "serious", "الإعلانات لسه مش مربوطة", "الربح الظاهر قبل خصم صرف الإعلانات.",
                           "settings", "سجّل دخول", section="tiktok"))
    if gaps["costs"]:
        share = sum(item["sales"] for item in gaps["costs"]) / totals["sales"] if totals["sales"] else 0
        single = len(gaps["costs"]) == 1
        found.append(_note("costs", "serious", f"{util.products(len(gaps['costs']))} من غير تكلفة",
                           f"{'عليه' if single else 'عليهم'} {share:.0%} من مبيعات الفترة، و{'مكسبه' if single else 'مكسبهم'} "
                           "الظاهر أكبر من الحقيقي.",
                           "products", "اكتب التكلفة", filter="missing"))
    if gaps["fees"]:
        names = " و".join(item["name"] for item in gaps["fees"][:3])
        found.append(_note("fees", "serious", f"عمولة {names} مش معروفة",
                           f"مش معلنة في رسوم لارم، وعليها {util.orders(sum(item['orders'] for item in gaps['fees']))}. "
                           "اكتبها من عقدك مرة واحدة، وهتتخصم لوحدها.", "settings", "اكتب العمولة", section="fees"))
    if gaps["rates"]:
        found.append(_note("rates", "serious", "سعر الصرف مش موجود",
                           "المبالغ اللي مش بالريال مش محسوبة. حدّث، أو اكتب السعر بإيدك.", "settings", "اكتب السعر",
                           section="fx"))
    if gaps["expenses"] and totals["orders"]:
        found.append(_note("expenses", "warning", "المصروفات الشهرية فاضية",
                           "لو بتدفع اشتراكات أو مرتبات، اكتبها عشان تتخصم من الربح.", "expenses", "اكتب المصروفات"))
    return found


def _campaigns(ads: dict) -> list[dict]:
    found = []
    real = [item for item in ads["campaigns"] if item["kind"] != "unnamed"]
    waste = [item for item in real if item["result"]["state"] == "waste"]
    if waste:
        waste.sort(key=lambda item: -item["spend"])
        many = len(waste) > 1
        found.append(_note(
            "waste", "critical",
            f"{money(sum(item['spend'] for item in waste))} إعلانات من غير ولا عملية شراء",
            f"{_names(waste)} {'صرفوا' if many else 'صرفت'} في الفترة دي، ومحدش سجّل منهم شراء."
            if many else f"{_names(waste)} صرفت في الفترة دي، ومفيش شراء متسجّل منها.",
            "ads", "راجع الحملات" if many else "راجع الحملة", filter="waste",
        ))
    losing = sorted((item for item in real if item["result"]["state"] == "loss" and item["result"]["amount"] <= -SMALL),
                    key=lambda item: item["result"]["amount"])
    if losing:
        total = sum(item["result"]["amount"] for item in losing)
        found.append(_note(
            "losing", "critical", f"{util.counted(len(losing), 'حملة', 'حملتين', 'حملات', 'حملة')} بتخسّر: {money(total)}",
            f"{_names(losing)}. مبيعاتهم مش مغطية التكلفة والصرف." if len(losing) > 1
            else f"{_names(losing)}. مبيعاتها مش مغطية التكلفة والصرف.", "ads", "راجع الحملات", filter="loss",
        ))
    best = max((item for item in real if item["result"]["state"] == "win"), default=None,
               key=lambda item: item["result"]["amount"])
    if best:
        found.append(_note(
            "best", "good", f"أحسن حملة كسّبت {money(best['result']['amount'])}",
            f"{_quoted(best['name'])}، بعد التكلفة والعمولة وصرف الحملة.", "ads", "افتح الحملات", filter="win",
        ))
    return found


def _products(products: list[dict], summary: dict) -> list[dict]:
    found = []
    below = [item for item in products if item["status"] == "active" and item["sale_profit"] is not None
             and item["sale_profit"] < 0]
    if below:
        first = min(below, key=lambda item: item["sale_profit"])
        many = len(below) > 1
        count = util.counted(len(below), "منتج", "منتجين", "منتجات", "منتج")
        found.append(_note(
            "below", "critical", f"{count} سعره أقل من تكلفته" if not many else f"{count} سعرهم أقل من تكلفتهم",
            f"{_quoted(first['name'])} بيخسّر {money(first['sale_profit'])} في كل بيعة، قبل الإعلانات.",
            "products", "راجع الأسعار", filter="below",
        ))
    totals = summary["totals"]
    if totals["orders"] >= 10 and totals["ads"] and not profit.has_gap(summary["gaps"]):
        left, ad = totals["left_before_ads"] / totals["orders"], totals["ad_per_order"]
        if ad > left > 0:
            found.append(_note(
                "ad_cost", "critical", "الإعلانات بتاكل أكتر من ربح الطلب",
                f"الطلب بيسيب {money(left)} قبل الإعلانات، وبياخد {money(ad)} إعلانات.", "ads", "راجع الحملات",
            ))
    return found


def _trend(summary: dict) -> list[dict]:
    if summary["verdict"] not in ("win", "loss", "even") or len(summary["days"]) < 4:
        return []
    # Today is not finished, so it does not count as a losing day.
    days = [day for day in summary["days"] if day["day"] < util.today().isoformat()]
    streak = 0
    for day in reversed(days):
        if day["profit"] >= 0:
            break
        streak += 1
    if streak < 3:
        return []
    lost = sum(day["profit"] for day in days[-streak:])
    return [_note("streak", "serious", f"آخر {util.counted(streak, 'يوم', 'يومين', 'أيام', 'يوم')} كلهم خسارة",
                  f"مجموعهم {money(lost)}.", "home", "شوف الأيام")]


def _tracking(ads: dict) -> list[dict]:
    found = []
    goals = [held for service in google_auth.ADS if google_auth.connected(service)
             and (held := db.setting(f"gads_goals:{service}"))]
    for item in ads["platforms"]:
        if item["platform"] == "google" and item["spend"] >= 1 and goals and not any(held["purchase"] for held in goals):
            found.append(_note(
                "goals", "serious", "جوجل ادز مش بيسجّل المشتريات",
                "مفيش هدف «شراء» متفعّل في الحساب، فجوجل بيصرف من غير ما يعرف مين اشترى. ركّب تتبّع الشراء الأول.",
                "ads", "افتح الحملات",
            ))
        if ads["basis"] and not item["named"]:
            tag = {"tag": TAG} if item["platform"] == "tiktok" else {}
            found.append(_note(
                f"tags:{item['platform']}", "warning", f"روابط إعلانات {item['name']} من غير اسم الحملة",
                "عشان كده مبيعات المتجر ظاهرة للمنصة كلها، مش لكل حملة. ضيف السطر ده آخر رابط الإعلان." if tag
                else "عشان كده مبيعات المتجر ظاهرة للمنصة كلها، مش لكل حملة. فعّل Auto-tagging من إعدادات جوجل ادز.",
                "ads", "افتح الحملات", **tag,
            ))
    return found


def _merchant() -> list[dict]:
    refused = db.value("SELECT count(*) FROM merchant_products WHERE status='NOT_ELIGIBLE_OR_DISAPPROVED'", default=0)
    if not refused:
        return []
    count = util.counted(refused, "منتج واحد مرفوض", "منتجين مرفوضين", "منتجات مرفوضة", "منتج مرفوض")
    return [_note("merchant", "warning", f"{count} في ميرشنت", "مش بيظهروا في تسوّق جوجل لحد ما السبب يتصلح.",
                  "merchant", "شوف الأسباب", filter="refused")]
