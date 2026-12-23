"""Changes an assistant prepared, each waiting for the owner.

An assistant changes nothing by itself. What it asks for is checked here, written
out in plain words from the dashboard's own numbers, and kept until the owner
presses confirm on the dashboard's page. What runs then is what the card said: a
value that moved in the meantime writes the card again, and it asks again.
"""

from __future__ import annotations

import logging
import secrets
import threading
import time

from . import control, db, util, views
from .money import ALWAYS, Costs, Fees, Rates, method_name
from .net import ApiError
from .profit import PLATFORMS
from .sync import keeper

log = logging.getLogger("terra.waiting")
KEY = "assistant_changes"
LIFETIME = 24 * 3600
MOST, KEPT = 30, 40  # how many may wait at once, and how many of the decided are remembered
WHO = {"chatgpt": "ChatGPT", "claude": "Claude"}
UNITS = {"SAR": "ريال", "EGP": "جنيه", "USD": "دولار"}
STATES = {"on": "شغّالة", "off": "واقفة"}
BUDGETS = {"daily": " في اليوم", "total": " إجمالي"}
FINAL = {"gone", "level", "bad_request"}  # trouble that pressing confirm again would not solve
GONE = "التغيير ده مش موجود. ممكن يكون قديم."
MOVED = "القيمة اتغيّرت من ساعة ما اتجهّز التغيير ده. راجعها واضغط تأكيد تاني."
_lock = threading.RLock()
_running: set[str] = set()


# ------------------------------------------------------------ in plain words


def _number(value: float, places: int = 2) -> str:
    text = f"{value:,.{places}f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def _amount(value: float, currency: str) -> str:
    return f"{_number(value)} {UNITS.get(currency, currency)}"


def _cost(item: dict) -> str:
    customers = item["customers"]
    shared = f" على {util.counted(int(customers), 'عميل', 'عميلين', 'عملاء', 'عميل')}" if customers > 1 else ""
    return _amount(item["amount"], item["currency"]) + shared


def _rule(rule: dict | None) -> str:
    if rule is None:
        return "مش مكتوبة"
    parts = [f"{_number(rule['percent'])}%"] if rule["percent"] else []
    parts += [_amount(rule["fixed"], "SAR")] if rule["fixed"] else []
    tax = f"، وعليها ضريبة {_number(rule['vat'])}%" if parts and rule["vat"] else ""
    return (" + ".join(parts) or "من غير عمولة") + tax


def _months(item: dict) -> str:
    since = f"من {util.month_name(item['start_month'])}"
    return f"{since} لحد {util.month_name(item['end_month'])}" if item["end_month"] else since


def _line(label: str, old: str, new: str) -> dict:
    return {"label": label, "old": old, "new": new}


# ------------------------------------------------------------ what can be asked for
#
# Each of these checks a request against the numbers as they are now. It returns
# the words of the card, and `run`, which does it.


def _campaign(request: dict) -> dict:
    plan = control.preview(request)
    what = "المجموعة الإعلانية" if plan["level"] == "group" else "الحملة"
    if plan["action"] == "state":
        title = f"{'شغّل' if plan['new'] == 'on' else 'وقّف'} {what}"
        line = _line("الحالة", STATES.get(plan["old"], plan["old"]), STATES[plan["new"]])
        done = f"{what} {'اشتغلت' if plan['new'] == 'on' else 'وقفت'}."
    else:
        kind = BUDGETS.get(plan["budget_kind"], "")
        title, done = f"غيّر ميزانية {what}", "الميزانية اتغيّرت."
        line = _line("الميزانية", *(_amount(plan[side], plan["currency"]) + kind for side in ("old", "new")))
    return {
        "title": title, "subject": plan["name"], "place": f"{PLATFORMS[plan['platform']]}، {plan['account']}",
        "lines": [line], "warnings": plan["warnings"], "notes": plan["notes"], "danger": plan["new"] == "off",
        "run": lambda: control.apply(plan["token"])["message"] or done,
    }


def _costs(request: dict) -> dict:
    rates = Rates()
    held, products = Costs(rates), {item["id"]: item for item in db.rows("SELECT id, name, price FROM products")}
    today = util.today().isoformat()
    lines, bodies, warnings, notes = [], [], [], []
    for item in request["costs"]:
        body = {**item, "replace_all": not item.get("valid_from")}
        new = views.check_cost(body)
        entries = held.entries.get(new["product_id"], [])
        since = new["valid_from"]
        old = held.entry(new["product_id"], today if since == ALWAYS else since)
        same = old and all(old[key] == new[key] for key in ("amount", "currency", "customers"))
        if same and (len(entries) == 1 or since != ALWAYS):
            continue
        product = products.get(new["product_id"]) or {"price": None, "name": db.value(
            "SELECT name FROM order_items WHERE product_id=? LIMIT 1", new["product_id"], default="")}
        when = "" if since == ALWAYS else f"، من {util.day_name(since)}"
        lines.append(_line(product["name"], _cost(old) if old else "مش مكتوبة", _cost(new) + when))
        bodies.append(body)
        if entries and since == ALWAYS:
            notes.append("التكلفة الجديدة هتتحسب على كل الطلبات، القديم والجديد.")
        elif since != ALWAYS:
            notes.append("الطلبات اللي قبل التاريخ المكتوب بتفضل بالتكلفة القديمة.")
            later = next((entry["valid_from"] for entry in entries if entry["valid_from"] > since), None)
            if later:
                warnings.append(f"«{product['name']}» ليه تكلفة تانية من {util.day_name(later)}، فالجديدة هتمشي لحد اليوم ده بس.")
        unit = rates.to_sar(new["amount"] / new["customers"], new["currency"], today)
        if unit is not None and product["price"] is not None and unit > product["price"]:
            warnings.append(f"«{product['name']}» هيكلّفك أكتر من سعر بيعه، وهو {_amount(product['price'], 'SAR')}.")
    if not lines:
        raise ApiError("التكلفة أصلًا مكتوبة كده، مفيش حاجة تتغيّر.", code="same")
    several = len(lines) > 1
    return {
        "title": "اكتب تكلفة المنتجات" if several else "اكتب تكلفة المنتج",
        "subject": util.products(len(lines)) if several else lines[0]["label"], "place": "", "lines": lines,
        "warnings": warnings, "notes": list(dict.fromkeys(notes)), "danger": False,
        "run": lambda: views.save_costs(bodies) or "التكلفة اتحفظت.",
    }


EXPENSE_PARTS = {
    "name": ("الاسم", lambda item: item["name"]), "category": ("النوع", lambda item: item["category"]),
    "amount": ("المبلغ", lambda item: _amount(item["amount"], item["currency"]) + " كل شهر"),
    "months": ("المدة", _months), "note": ("ملاحظة", lambda item: item["note"]),
}


def _held_expense(number) -> dict:
    found = db.row("SELECT * FROM expenses WHERE id=?", int(number))
    if found is None:
        raise ApiError("المصروف ده مش موجود.", code="gone")
    return found


def _expense(request: dict) -> dict:
    old = _held_expense(request["id"]) if request.get("id") else None
    body = {**(old or {"start_month": util.month_of(util.today())}), **request}
    new = views.check_expense(body)
    lines = []
    for part, (label, words) in EXPENSE_PARTS.items():
        before, after = words(old) if old else "", words(new)
        if before != after and (old or part != "name"):
            lines.append(_line(label, before, after or "فاضي"))
    if not lines:
        raise ApiError("المصروف أصلًا مكتوب كده، مفيش حاجة تتغيّر.", code="same")
    month = util.month_of(util.today())
    notes = ["هيتخصم كمان من ربح الشهور اللي فاتت، من أول شهر مكتوب."] if not old and new["start_month"] < month else []
    return {
        "title": "عدّل مصروف" if old else "ضيف مصروف شهري", "subject": (old or new)["name"], "place": "", "lines": lines,
        "warnings": [], "notes": notes, "danger": False,
        "run": lambda: views.save_expense(body) or "المصروف اتحفظ.",
    }


def _expense_removed(request: dict) -> dict:
    old = _held_expense(request["id"])
    return {
        "title": "امسح مصروف", "subject": old["name"], "place": "",
        "lines": [_line("المبلغ", f"{_amount(old['amount'], old['currency'])} كل شهر، {_months(old)}", "يتمسح")],
        "warnings": ["هيتشال من كل الشهور، فربح الشهور اللي فاتت هيزيد. لو بطّلت تدفعه بس، اكتب له شهر نهاية بدل ما تمسحه."],
        "notes": [], "danger": True,
        "run": lambda: views.drop_expense({"id": old["id"]}) or "المصروف اتمسح.",
    }


def _rate(code: str, manual: float | None) -> str:
    return f"الريال بـ {_number(manual, 4)} {UNITS[code]}، مكتوب بإيدك" if manual else "بيتحدّث لوحده"


def _settings(request: dict) -> dict:
    body, lines, notes = {}, [], []
    if request.get("rates"):
        held = db.setting("fx_manual") or {}
        body["fx_manual"] = {code: value for code, value in {**held, **request["rates"]}.items() if value}
        for code, value in request["rates"].items():
            lines.append(_line(f"سعر ال{UNITS[code]}", _rate(code, held.get(code)), _rate(code, value)))
            now = views.rate_now(code)
            if now and not now["manual"]:
                notes.append(f"السعر دلوقتي: الريال بـ {_number(now['per_sar'], 4)} {UNITS[code]}.")
    if {"fees", "reset_fees", "mada_share"} & set(request):
        old, saved = Fees(), db.setting("fees") or {}
        fees = {"default": None if request.get("reset_fees") else saved.get("default"),
                "methods": {} if request.get("reset_fees") else dict(saved.get("methods") or {}),
                "mada_share": saved.get("mada_share")}
        if request.get("reset_fees"):
            lines.append(_line("عمولة الدفع", "مكتوبة بإيدك" if old.default or old.methods else "رسوم لارم المعلنة",
                               "رسوم لارم المعلنة"))
        for item in request.get("fees") or []:
            method, rule = item["method"], {key: item.get(key) or 0 for key in ("percent", "fixed", "vat")}
            if method == "all":
                lines.append(_line("عمولة كل طرق الدفع", _rule(old.default) if old.default else "رسوم لارم المعلنة", _rule(rule)))
                fees["default"] = rule
            else:
                lines.append(_line(f"عمولة {method_name(method)}", _rule(old.find(method)[1]), _rule(rule)))
                fees["methods"][method] = rule
        if "mada_share" in request:
            lines.append(_line("نسبة مدى من البطاقات", f"{_number(old.mada_share or 0)}%", f"{_number(request['mada_share'])}%"))
            fees["mada_share"] = request["mada_share"]
        body["fees"] = fees
    if "sync_minutes" in request:
        body["sync_minutes"] = request["sync_minutes"]
    if "report_auto" in request:
        body["report_auto"] = request["report_auto"]
    checked = views.check_settings(body)
    if "sync_minutes" in checked:
        lines.append(_line("تحديث الأرقام", f"كل {db.setting('sync_minutes', 30)} دقيقة", f"كل {checked['sync_minutes']} دقيقة"))
    if "report_auto" in checked:
        words = {True: "بيتعمل لوحده", False: "مش بيتعمل لوحده"}
        lines.append(_line("تقرير الشهر", words[bool(db.setting("report_auto", True))], words[checked["report_auto"]]))
    lines = [line for line in lines if line["old"] != line["new"]]
    if not lines:
        raise ApiError("الإعدادات أصلًا كده، مفيش حاجة تتغيّر.", code="same")

    def run() -> str:
        views.save_settings(body)
        if "fx_manual" in body:
            keeper.refresh(["fx"])
        return "الإعدادات اتحفظت."

    notes += ["الربح هيتحسب من جديد على كل الفترات."] if {"fees", "fx_manual"} & set(body) else []
    return {
        "title": "غيّر الإعدادات", "subject": "", "place": "", "lines": lines, "warnings": [], "notes": notes,
        "danger": False, "run": run,
    }


KINDS = {"campaign": _campaign, "costs": _costs, "expense": _expense, "expense_removed": _expense_removed, "settings": _settings}


def _about(kind: str, request: dict) -> str:
    """What a change is about: a newer one about the same thing takes its place."""
    if kind == "campaign":
        return f"campaign:{request['target_id']}:{request['action']}"
    if kind == "costs":
        return "costs:" + ",".join(sorted(item["product_id"] for item in request["costs"]))
    if kind == "settings":
        return "settings:" + ",".join(sorted(request))
    return f"expense:{request.get('id') or request.get('name')}"


# ------------------------------------------------------------ keeping them


def _load() -> list[dict]:
    held, late = db.setting(KEY) or [], False
    for item in held:
        if item["state"] == "waiting" and time.time() > item["until"]:
            _decide(item, "expired", "عدّى عليه يوم من غير تأكيد، فاتلغى.")
            late = True
        elif item["state"] == "running" and item["id"] not in _running:
            _decide(item, "failed", "اللوحة اتقفلت وهو بيتنفّذ. راجع القيمة الحالية.")
            late = True
    if late:
        _save(held)
    return held


def _save(held: list[dict]) -> None:
    decided = [item for item in held if item["state"] not in ("waiting", "running")]
    gone = {item["id"] for item in sorted(decided, key=lambda item: item["decided"])[:-KEPT]}
    db.set_setting(KEY, [item for item in held if item["id"] not in gone])


def _decide(item: dict, state: str, message: str) -> None:
    item.update(state=state, message=message, decided=util.now_iso())


def _pick(held: list[dict], change_id: str) -> dict:
    found = next((item for item in held if item["id"] == change_id), None)
    if found is None:
        raise ApiError(GONE, code="gone")
    return found


def _card(plan: dict) -> dict:
    return {key: plan[key] for key in ("title", "subject", "place", "lines", "warnings", "notes", "danger")}


def _shown(item: dict) -> dict:
    return {**{key: value for key, value in item.items() if key not in ("request", "about", "until")},
            "name": WHO.get(item["who"], item["who"])}


def prepare(who: str, kind: str, request: dict, reason: str = "") -> dict:
    """Checks a change and puts it in front of the owner. Nothing is changed."""
    card = _card(KINDS[kind](request))
    with _lock:
        held, about = _load(), _about(kind, request)
        for item in held:
            if item["state"] == "waiting" and item["about"] == about:
                if item["request"] == request and item["lines"] == card["lines"]:
                    return _shown(item)
                _decide(item, "replaced", "اتجهّز بداله تغيير أحدث.")
        if sum(item["state"] == "waiting" for item in held) >= MOST:
            raise ApiError("فيه تغييرات كتير مستنية. أكّدها أو الغيها الأول.", code="full")
        item = {
            "id": secrets.token_hex(4), "who": who, "kind": kind, "about": about, "request": request, **card,
            "reason": reason.strip()[:400], "at": util.now_iso(), "until": time.time() + LIFETIME,
            "state": "waiting", "message": "", "decided": None,
        }
        _save([*held, item])
    log.info("a change was prepared: %s", kind)
    return _shown(item)


def waiting() -> list[dict]:
    """What the owner has to answer, the oldest first."""
    with _lock:
        return [_shown(item) for item in _load() if item["state"] in ("waiting", "running")]


def everything() -> list[dict]:
    """The changes that wait and those that were decided, the newest first."""
    with _lock:
        return [_shown(item) for item in reversed(_load())]


def find(change_id: str) -> dict:
    with _lock:
        return _shown(_pick(_load(), change_id))


# ------------------------------------------------------------ the owner's answer


def cancel(change_id: str, message: str = "اتلغى من اللوحة.") -> dict:
    with _lock:
        held = _load()
        item = _pick(held, change_id)
        if item["state"] == "waiting":
            _decide(item, "cancelled", message)
            _save(held)
        return _shown(item)


def confirm(change_id: str) -> dict:
    """Does what a card says. Reached only from the dashboard's own page."""
    with _lock:
        held = _load()
        item = _pick(held, change_id)
        if item["state"] != "waiting":
            raise ApiError(item["message"] or "التغيير ده بيتنفّذ دلوقتي.", code="decided")
        _running.add(change_id)
        item["state"] = "running"
        _save(held)
    state, message, card, trouble = "failed", "", {}, None
    try:
        plan = KINDS[item["kind"]](item["request"])
        if plan["lines"] != item["lines"]:
            state, message, card = "waiting", MOVED, _card(plan)
        else:
            state, message = "done", _run(plan)
    except ApiError as error:  # while looking: nothing was touched yet
        message = error.message
        if error.code == "same":
            state = "cancelled"
        elif error.code not in FINAL:
            state, trouble = "waiting", error
    except _Failed as error:
        message = str(error)
    except Exception:
        log.exception("a change could not be made")
        message = "حصلت مشكلة غير متوقعة. راجع القيمة الحالية قبل ما تعيد."
    finally:
        with _lock:
            held = _load()
            item = _pick(held, change_id)
            item.update(card)
            if state == "waiting":
                item.update(state=state, message="" if trouble else message)
            else:
                _decide(item, state, message)
            _save(held)
            _running.discard(change_id)
    if trouble:
        raise trouble
    return _shown(item)


class _Failed(Exception):
    """The change itself failed, after everything before it was fine."""


def _run(plan: dict) -> str:
    try:
        return plan["run"]()
    except ApiError as error:
        raise _Failed(error.message) from None
