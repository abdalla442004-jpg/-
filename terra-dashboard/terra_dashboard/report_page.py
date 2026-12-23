"""The monthly report as one printable A4 page in Arabic.

It is plain HTML with its fonts and charts inside it: nothing runs in it and
nothing is loaded from outside. Names come from the store and the ad platforms,
so every piece of text is escaped on its way in.
"""

from __future__ import annotations

import base64
import math
from html import escape

from . import db, insights, paths, profit, util, views
from .money import PUBLISHED, Fees, Rates, method_kind
from .profit import PLATFORMS

WIDTH = 688  # what an A4 page leaves between its margins, in pixels
MOST_CAMPAIGNS, MOST_PRODUCTS = 30, 60  # rows before the rest is summed up
STATES = {
    "win": ("كسبانة", "good"), "loss": ("خسرانة", "bad"), "even": ("متعادلة", ""), "waste": ("من غير مبيعات", "bad"),
    "early": ("لسه بدري", ""), "idle": ("مصرفتش", ""), "unknown": ("مش معروف", ""),
}
PARTS = (("fees", "عمولة الدفع", "fees"), ("cost", "تكلفة المنتجات", "cost"), ("ads", "الإعلانات", "ads"),
         ("fixed", "المصروفات الشهرية", "fixed"))


# ------------------------------------------------------------ numbers


def digits(value: float, places: int | None = None) -> str:
    size = abs(value)
    if places is None:
        whole = size >= 1000 or (size >= 100 and float(value).is_integer())
        text = f"{size:,.0f}" if whole else f"{size:,.2f}"
        return text.removesuffix(".00")
    text = f"{size:,.{places}f}"
    return text.removesuffix(".0") if places == 1 else text


def number(value: float | None, places: int | None = None, always: bool = False) -> str:
    """A number in its own direction, so its sign stays in front of it."""
    if value is None:
        return '<span class="none">—</span>'
    text = digits(value, places)
    zero = not any(mark in "123456789" for mark in text)
    sign = "" if zero else "−" if value < 0 else "+" if always else ""
    return f'<bdi dir="ltr">{sign}{text}</bdi>'


def money(value: float | None, places: int | None = None, always: bool = False, unit: str = "ريال") -> str:
    return number(value, places, always) + ("" if value is None else f" <small>{unit}</small>")


def percent(value: float | None, places: int = 0) -> str:
    if value is None or not math.isfinite(value):
        return '<span class="none">—</span>'
    size = abs(value * 100)
    text = digits(size, 1 if places or 0 < size < 1 else 0)
    return f'<bdi dir="ltr">{"−" if value < 0 and text != "0" else ""}{text}%</bdi>'


def change(now: float | None, old: float | None, good: str = "up") -> str:
    """How far a number moved from the month before, green only when welcome."""
    if now is None or not old:
        return ""
    moved = now / old - 1
    if abs(moved) < 0.005:
        return '<span class="delta">زي ما هو</span>'
    up = moved > 0
    kind = "" if good == "none" else "good" if up == (good == "up") else "bad"
    size = "أكتر من 10 أضعاف" if abs(moved) > 9.99 else percent(abs(moved))
    return f'<span class="delta {kind}">{"▲" if up else "▼"} {"زاد" if up else "قل"} {size}</span>'


def name_of(text: str, length: int = 70) -> str:
    """A name in its own direction, so Latin and Arabic parts stay in order."""
    return f"<bdi>{escape(text[:length])}</bdi>"


def tone(value: float | None) -> str:
    return "" if value is None or abs(value) < 0.005 else "good" if value > 0 else "bad"


# ------------------------------------------------------------ pieces


def section(title: str, *content: str, note: str = "", fresh: bool = False) -> str:
    return (f'<section class="{"fresh" if fresh else ""}"><h2>{escape(title)}</h2>'
            + (f'<p class="note">{note}</p>' if note else "") + "".join(content) + "</section>")


def table(head: list[str], rows: list[tuple[str, list[str]]], *, foot: list[str] | None = None, kind: str = "",
          groups: str = "") -> str:
    """`rows` are (class, cells); cells are ready HTML. The first column is text."""
    def cells(items: list[str], tag: str = "td") -> str:
        return "".join(f'<{tag} class="{"" if index == 0 else "num"}">{item}</{tag}>' for index, item in enumerate(items))

    return (f'<table class="{kind}"><thead>{groups}<tr>{cells(head, "th")}</tr></thead><tbody>'
            + "".join(f'<tr class="{name}">{cells(items)}</tr>' for name, items in rows) + "</tbody>"
            + (f"<tfoot><tr>{cells(foot)}</tr></tfoot>" if foot else "") + "</table>")


def tiles(items: list[tuple[str, str, str]]) -> str:
    return '<div class="tiles">' + "".join(
        f"<div><span>{escape(label)}</span><strong>{value}</strong>{f'<em>{below}</em>' if below else ''}</div>"
        for label, value, below in items) + "</div>"


# ------------------------------------------------------------ charts


def _ticks(low: float, high: float, steps: int = 4) -> list[float]:
    if low == high:
        high = low + 1
    raw = (high - low) / steps
    power = 10 ** math.floor(math.log10(raw))
    step = next(size * power for size in (1, 2, 2.5, 5, 10) if size * power >= raw * 0.999999)
    first = math.floor(low / step)
    count = math.ceil(high / step - 0.001) - first
    return [round((first + index) * step, 6) for index in range(count + 1)]


def _short(value: float) -> str:
    size = abs(value)
    text = f"{digits(size / 1000, 1)}K" if size >= 10000 else f"{size:,.2f}".rstrip("0").rstrip(".")
    return ("−" if value < 0 else "") + text


def _bar(x: float, width: float, base: float, end: float, kind: str) -> str:
    """A bar with its far end rounded and its foot flat on the baseline."""
    turn = min(4.0, width / 2, abs(end - base)) * (1 if end <= base else -1)
    side = abs(turn)
    return (f'<path class="{kind}" d="M{x:.1f} {base:.1f}V{end + turn:.1f}Q{x:.1f} {end:.1f} {x + side:.1f} {end:.1f}'
            f'H{x + width - side:.1f}Q{x + width:.1f} {end:.1f} {x + width:.1f} {end + turn:.1f}V{base:.1f}Z"/>')


def _frame(days: list[str], low: float, high: float, height: int) -> tuple[list[str], object, object, float]:
    left, right, top, bottom = 44, WIDTH - 4, 8, height - 22
    ticks = _ticks(low, high)
    first, last = ticks[0], ticks[-1]

    def y(value: float) -> float:
        return top + (bottom - top) * (1 - (value - first) / (last - first))

    def x(index: int) -> float:
        return left + (right - left) * (index + 0.5) / len(days)

    parts = []
    for tick in ticks:
        parts.append(f'<line class="{"base" if tick == 0 else "grid"}" x1="{left}" x2="{right}" y1="{y(tick):.1f}" y2="{y(tick):.1f}"/>')
        parts.append(f'<text x="{left - 7}" y="{y(tick) + 3.5:.1f}" text-anchor="end">{_short(tick)}</text>')
    every = max(1, math.ceil(len(days) / 8))
    for index, day in enumerate(days):
        if (len(days) - 1 - index) % every == 0:
            place = min(max(x(index), left + 16), right - 24)
            parts.append(f'<text x="{place:.1f}" y="{height - 5}" text-anchor="middle" class="ar">{util.day_name(day)}</text>')
    return parts, x, y, (right - left) / len(days)


def _svg(parts: list[str], height: int, label: str, width: int = WIDTH) -> str:
    return (f'<svg viewBox="0 0 {width} {height}" width="{width}" height="{height}" role="img" aria-label="{escape(label)}">'
            + "".join(parts) + "</svg>")


def profit_days(days: list[dict]) -> str:
    values = [day["profit"] for day in days]
    height = 176
    parts, x, y, step = _frame([day["day"] for day in days], min(0, *values, 0), max(0, *values, 0), height)
    width = max(2.0, min(24.0, step - 2))
    for index, value in enumerate(values):
        if abs(value) >= 0.005:
            end = y(value) if abs(y(value) - y(0)) >= 1.5 else y(0) - math.copysign(1.5, value)
            parts.append(_bar(x(index) - width / 2, width, y(0), end, "win" if value > 0 else "loss"))
    return _svg(parts, height, "الربح كل يوم في الشهر")


def sales_and_ads(days: list[dict]) -> str:
    height = 180
    parts, x, y, _ = _frame([day["day"] for day in days], 0, max(1, *(max(day["sales"], day["ads"]) for day in days)), height)
    for key in ("sales", "ads"):
        points = [f"{x(index):.1f} {y(day[key]):.1f}" for index, day in enumerate(days)]
        parts.append(f'<path class="line {key}" d="M{"L".join(points)}"/>' if len(points) > 1
                     else f'<circle class="dot {key}" cx="{x(0):.1f}" cy="{y(days[0][key]):.1f}" r="4"/>')
    legend = '<p class="legend"><i class="sales"></i>المبيعات<i class="ads"></i>الإعلانات</p>'
    return legend + _svg(parts, height, "المبيعات والإعلانات كل يوم في الشهر")


def month_columns(title: str, months: list[dict], key: str, current: str) -> str:
    """One number over a few months, written above (or under) each column."""
    width, height, head, foot = 334, 150, 20, 22
    values = [month[key] for month in months]
    high, low = max(0.0, *values, 0.0), min(0.0, *values, 0.0)
    floor = height - foot - (14 if low < 0 else 0)
    span = (high - low) or 1

    def y(value: float) -> float:
        return head + (floor - head) * (1 - (value - low) / span)

    step = width / len(months)
    thick = min(24.0, step * 0.5)
    parts = [f'<line class="base" x1="0" x2="{width}" y1="{y(0):.1f}" y2="{y(0):.1f}"/>']
    for index, (month, value) in enumerate(zip(months, values)):
        middle = step * (index + 0.5)
        kind = "salesbar" if key == "sales" else "win" if value >= 0 else "loss"
        if abs(value) >= 0.5:
            end = y(value) if abs(y(value) - y(0)) >= 2 else y(0) - math.copysign(2, value)
            parts.append(_bar(middle - thick / 2, thick, y(0), end, kind + ("" if month["month"] == current else " soft")))
        place = y(value) - 6 if value >= 0 else y(value) + 14
        parts.append(f'<text x="{middle:.1f}" y="{place:.1f}" text-anchor="middle" class="value">{("−" if value < -0.5 else "") + digits(value, 0)}</text>')
        name = util.MONTHS_AR[int(month["month"][5:7]) - 1]
        parts.append(f'<text x="{middle:.1f}" y="{height - 4}" text-anchor="middle" class="ar{" value" if month["month"] == current else ""}">{name}</text>')
    return f'<figure><figcaption>{escape(title)}</figcaption>{_svg(parts, height, title, width)}</figure>'


def hundred(totals: dict, verdict: str) -> str:
    """Where every 100 riyals of sales went, as one bar for one whole."""
    if totals["sales"] <= 0:
        return ""
    parts = [(name, color, max(totals[key], 0)) for key, name, color in PARTS]
    if totals["profit"] > 0:
        parts.append(("الباقي لحد دلوقتي" if verdict == "so_far" else "بيفضلك", "win", totals["profit"]))
    whole = sum(size for *_, size in parts) or 1
    share = totals["sales"] / 100
    bar = "".join(
        f'<i class="{color}" style="flex-grow:{size / whole:.4f}">{f"<b>{digits(size / share, 1)}</b>" if size / whole > 0.055 else ""}</i>'
        for _, color, size in parts if size > 0)
    key = "".join(
        f'<li><i class="{color}"></i>{name} <b>{number(size / share, 1)}</b><small>{number(size, 0)} ريال</small></li>'
        for name, color, size in parts)
    over = ""
    if totals["profit"] < 0:
        over = f'<li class="bad">زيادة من جيبك <b>{number(-totals["profit"] / share, 1)}</b><small>{number(-totals["profit"], 0)} ريال</small></li>'
    return (f'<div class="hundred"><h3>كل 100 ريال مبيعات راحت فين؟</h3><div class="split">{bar}</div>'
            f'<ul class="key">{key}{over}</ul></div>')


# ------------------------------------------------------------ the report


def build(month: str, start: str, end: str) -> str:
    """The whole report of a month, from its first day to its last finished one."""
    book = profit.Book()
    orders = profit.paid_orders(start, end, book)
    now = profit.summary(start, end, book, orders)
    first, last = util.previous_range(start, end, by_month=True)
    old = profit.summary(first, last, book)
    old = old if old["totals"]["orders"] or old["totals"]["ads"] else None
    ads = profit.campaigns(start, end, book, orders)
    products = profit.products(start, end, book, orders)
    whole = end == util.month_bounds(month)[1]
    query = {"from": start, "to": end, "compare": "month"}
    months = [item for item in profit.months(month, 6, book) if item["month"] != month]
    months.append({"month": month, "complete": not profit.has_gap(now["gaps"]), **now["totals"]})
    names = {"now": util.MONTHS_AR[int(month[5:7]) - 1], "old": util.MONTHS_AR[int(first[5:7]) - 1]}
    pages = [
        _summary(now, old, ads, products, names, whole, end),
        _statement(now, old, book, months, month, names, (start, end), (first, last)),
        _ads(now, ads, start, end),
        _products(now, products),
        _visitors(views.visitors(query)),
        _search(views.search(query)),
        _merchant(views.merchant(query)),
        _method(now, ads, start, end),
    ]
    made = util.today()
    title = f"تقرير {util.month_name(month)}"
    header = (
        '<header><svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true"><rect width="64" height="64" rx="15" class="mark"/>'
        '<path d="M14 45V31m12 14V19m12 26V27" class="bars"/><path d="M50 45V37" class="bars last"/></svg>'
        f'<div><p>تيرا ستور</p><h1>{title}</h1></div><p class="when">من {int(start[8:])} لـ {util.day_name(end)}'
        + ("" if whole else "، والشهر لسه مخلصش") + f"<br>اتعمل يوم {util.day_name(made)} {made.year if made.year == util.today().year else ''}</p></header>")
    return (
        '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">'
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; font-src data:\">"
        f"<title>{title} - تيرا ستور</title><style>{_fonts()}{_style(title)}</style></head><body>{header}{''.join(pages)}</body></html>")


def _verdict(now: dict, whole: bool) -> str:
    totals, verdict = now["totals"], now["verdict"]
    share = totals["profit"] / totals["sales"] * 100 if totals["sales"] else None
    if verdict == "win":
        return (f'<p class="word good">▲ كسبان</p><p class="big good">{money(totals["profit"], 0)}</p>'
                f'<p>من كل 100 ريال مبيعات بيفضلك <b>{number(share, 1)}</b> ريال، بعد التكلفة والإعلانات والمصروفات.</p>')
    if verdict == "loss":
        text = (f"بتدفع <b>{number(100 - share, 1)}</b> ريال عشان تبيع بـ 100 ريال." if share is not None
                else "مفيش مبيعات في الشهر ده، والمصروفات ماشية.")
        return f'<p class="word bad">▼ خسران</p><p class="big bad">{money(-totals["profit"], 0)}</p><p>{text}</p>'
    if verdict == "even":
        return ('<p class="word">لا مكسب ولا خسارة</p><p>المبيعات غطت التكلفة والإعلانات والمصروفات بالظبط تقريبًا.</p>')
    if verdict == "none":
        return '<p class="word">مفيش مبيعات</p><p>مفيش طلبات مدفوعة ولا صرف في الشهر ده.</p>'
    return (f'<p class="word">الربح لحد دلوقتي</p><p class="big">{money(totals["profit"], 0)}</p>'
            "<p>ده الباقي بعد خصم اللي اتكتب بس. الناقص مكتوب تحت، ولما يكمل الرقم هيقل ويبقى أدق.</p>")


def missing_parts(gaps: dict) -> list[str]:
    """What the profit still does not know, in a few words each."""
    found = []
    if gaps["store_loading"]:
        found.append("طلبات قديمة لسه بتتحمّل من المتجر")
    if gaps["costs"]:
        found.append(f"تكلفة {util.products(len(gaps['costs']))}")
    if gaps["fees"]:
        found.append(f"عمولة {' و'.join(item['name'] for item in gaps['fees'][:3])}")
    if gaps["ads_missing"]:
        found.append("صرف الإعلانات")
    found += [f"إعلانات {item['name']} قبل {util.day_name(item['from'])}" for item in gaps["ads_before"]]
    found += [f"إعلانات {item['name']} بعد {util.day_name(item['until'])}" for item in gaps["ads_behind"]]
    if gaps["rates"]:
        found.append("سعر الصرف")
    if gaps["items"]:
        found.append(f"تفاصيل {util.orders(gaps['items'])}")
    if gaps["expenses"]:
        found.append("المصروفات الشهرية")
    return found


def _summary(now: dict, old: dict | None, ads: dict, products: list[dict], names: dict, whole: bool, end: str) -> str:
    totals, before = now["totals"], dict(old["totals"]) if old else {}
    if old and not profit.ads_complete(old["gaps"]):
        before.update(ads=None, ad_per_order=None)
    lines = []
    if old and now["complete"] and old["complete"] and abs(totals["profit"] - before["profit"]) >= 1:
        moved = totals["profit"] - before["profit"]
        same = "" if whole else "نفس الأيام من "
        lines.append(f"{'أحسن' if moved > 0 else 'أقل'} من {same}{names['old']} بـ {money(abs(moved), 0)}.")
    pound = Rates().per_sar("EGP", end)
    if pound and abs(totals["profit"]) >= 1:
        lines.append(f"يعني حوالي {money(abs(totals['profit']) * pound, 0, unit='جنيه')}.")
    even = views.break_even(now)
    if even and even["actual"]:
        gap = even["actual"] - even["needed"]
        lines.append(f"عشان متخسرش محتاج تبيع بـ {money(even['needed'], 0)} في اليوم، وبعت بـ {money(even['actual'], 0)}، "
                     f"{'فوق المطلوب' if gap >= 0 else 'أقل من المطلوب'} بـ {money(abs(gap), 0)}.")
    missing = missing_parts(now["gaps"])
    margin, unknown = totals["margin"], now["gaps"]["ads_missing"]
    items = [
        ("المبيعات", money(totals["sales"], 0), change(totals["sales"], before.get("sales"))),
        ("الطلبات المدفوعة", number(totals["orders"], 0), change(totals["orders"], before.get("orders"))),
        ("متوسط الطلب", money(totals["average"]), change(totals["average"], before.get("average"))),
        ("الإعلانات", money(None if unknown else totals["ads"], 0), change(totals["ads"], before.get("ads"), "none")),
        ("إعلانات كل طلب", money(None if unknown else totals["ad_per_order"]), change(totals["ad_per_order"], before.get("ad_per_order"), "down")),
        ("الصافي من المبيعات", percent(margin, 1), f"كان {percent(before['margin'], 1)}" if old and old["complete"] and before["margin"] is not None else ""),
    ]
    # What concerns today's connection is not news about a past month.
    notes = [note for note in insights.build(now, ads, products, {}) if note["key"] != "store_check"][:6]
    marks = {"critical": "bad", "serious": "warn", "warning": "", "good": "good"}
    points = "".join(
        f'<li class="{marks[note["level"]]}"><b>{escape(insights.plain(note["title"]))}</b><span>{escape(insights.plain(note["text"]))}</span>'
        + (f'<code dir="ltr">{escape(note["tag"])}</code>' if note.get("tag") else "") + "</li>" for note in notes)
    return (
        f'<section class="verdict">{_verdict(now, whole)}' + (f'<p class="soft">{" ".join(lines)}</p>' if lines else "")
        + (f'<p class="missing"><b>الرقم ده لسه ناقصه:</b> {escape("، ".join(missing))}.</p>' if missing else "") + "</section>"
        + hundred(totals, now["verdict"]) + tiles(items)
        + (f'<p class="note">الزيادة والنقص بالمقارنة مع {"" if whole else "نفس الأيام من "}{names["old"]}.</p>' if old else "")
        + section("الربح كل يوم", profit_days(now["days"]))
        + (section("أهم النقط", f'<ul class="points">{points}</ul>') if points else ""))


def _statement(now: dict, old: dict | None, book: profit.Book, months: list[dict], month: str, names: dict,
               range_now: tuple[str, str], range_old: tuple[str, str]) -> str:
    totals, before = now["totals"], old["totals"] if old else None
    sales = totals["sales"]

    def line(label: str, value: float, earlier: float | None, kind: str = "") -> tuple[str, list[str]]:
        # A cost of nothing is most often one that nobody wrote down yet.
        row = [label, number(value, 0) if kind or value else "—"]
        if before is not None:
            moved = value - (earlier or 0.0)
            row += [number(earlier or 0.0, 0), f'<span class="{tone(moved) if abs(moved) >= 0.5 else ""}">{number(moved, 0, True)}</span>']
        return kind, [*row, percent(value / sales, 1) if sales and (kind or value) else "—"]

    spent = {item["platform"]: item["spend"] for item in now["platforms"]}
    earlier_spent = {item["platform"]: item["spend"] for item in old["platforms"]} if old else {}
    bills = {item["id"]: item for item in book.expenses.over(util.day_list(*range_now))}
    earlier_bills = {item["id"]: item for item in book.expenses.over(util.day_list(*range_old))} if old else {}
    get = before or {}
    rows = [
        line("المبيعات", sales, get.get("sales"), "main"),
        line("تكلفة المنتجات", -totals["cost"], -get.get("cost", 0)),
        line("عمولة الدفع", -totals["fees"], -get.get("fees", 0)),
        line("الباقي قبل الإعلانات", totals["left_before_ads"], get.get("left_before_ads"), "main"),
        *(line(f"إعلانات {name}", -spent.get(key, 0), -earlier_spent.get(key, 0))
          for key, name in PLATFORMS.items() if spent.get(key) or earlier_spent.get(key)),
        line("الباقي بعد الإعلانات", totals["left_before_ads"] - totals["ads"],
             get.get("left_before_ads", 0) - get.get("ads", 0), "main"),
        *(line(name_of(item["name"]), -bills.get(key, {"sar": 0})["sar"], -earlier_bills.get(key, {"sar": 0})["sar"])
          for key, item in {**earlier_bills, **bills}.items()),
        line("الصافي", totals["profit"], get.get("profit"), "total"),
    ]
    head = ["بالريال", names["now"], *([names["old"], "الفرق"] if before is not None else []), "من المبيعات"]
    charts = ""
    if len(months) > 1:
        charts = ('<div class="pair">' + month_columns("المبيعات شهر بشهر، بالريال", months, "sales", month)
                  + month_columns("الصافي شهر بشهر، بالريال", months, "profit", month) + "</div>")
        lacking = [util.MONTHS_AR[int(item["month"][5:7]) - 1] for item in months if not item["complete"]]
        if lacking:
            which = "كل الشهور دي" if len(lacking) == len(months) else " و".join(lacking)
            charts += f'<p class="note">صافي {which} محسوب من غير الأرقام الناقصة، يعني الحقيقي أقل.</p>'
    note = f"{util.orders(int(totals['orders']))} مدفوع، فيهم {digits(totals['units'], 0)} قطعة." if totals["orders"] > 2 else ""
    return section("كشف الأرباح والخسائر", table(head, rows, kind="statement"), charts, note=note, fresh=True)


def _ads(now: dict, ads: dict, start: str, end: str) -> str:
    running = [item for item in ads["campaigns"] if item["spend"] >= 0.5 or (item["store"] and item["store"]["orders"])]
    if not running:
        return ""
    known = bool(ads["basis"])

    def cells(item: dict, name: str, store: dict | None) -> list[str]:
        mine = [number(store["orders"], 0), number(store["sales"], 0), number(store["return"], 2)] if store else ["—"] * 3
        return [name, number(item["spend"], 0), *(mine if known else []),
                number(item["purchases"], 0), number(item["value"], 0), number(item["return"], 2)]

    rows = []
    for item in running[:MOST_CAMPAIGNS]:
        label, kind = STATES[item["result"]["state"]]
        amount = item["result"]["amount"]
        verdict = f'<b class="{kind}">{label}</b>' + (f"<small>{number(amount, 0, True)}</small>" if amount is not None else "")
        name = f'{name_of(item["name"])}<small>{PLATFORMS[item["platform"]]}</small>'
        rows.append(("", [*cells(item, name, item["store"]), verdict]))
    rest = running[MOST_CAMPAIGNS:]
    if rest:
        blank = [""] * (7 if known else 4)
        rows.append(("", [f"{util.campaigns(len(rest))} تانية أصغر", number(sum(item["spend"] for item in rest), 0), *blank]))
    span = '<th colspan="3">المتجر</th>' if known else ""
    groups = f'<tr class="groups"><th></th><th></th>{span}<th colspan="3">المنصة بتقول</th><th></th></tr>'
    head = ["الحملة", "الصرف", *(["طلبات", "مبيعات", "العائد"] if known else []), "طلبات", "مبيعات", "العائد", "النتيجة"]
    foot = []
    for item in ads["platforms"]:
        earned = item["store"]["profit"] if item["store"] else None
        foot.append(("sum", [*cells(item, f"كل {item['name']}", item["store"]),
                             f'<b class="{tone(earned)}">{number(earned, 0, True)}</b>' if earned is not None else ""]))
    share = ads["coverage"]["share"]
    if ads["basis"] == "store":
        note = (f"أرقام المتجر طلبات حقيقية اتعرف مصدرها من أنلتكس ({percent(share)} من طلبات الشهر)، فالحقيقي أعلى منها شوية. "
                "النتيجة هي مبيعات الحملة بعد التكلفة والعمولة وصرفها.")
    elif ads["basis"] == "analytics":
        note = f"أرقام المتجر هنا من أنلتكس، وهو سجّل {percent(share)} من طلبات الشهر."
    else:
        note = "النتيجة هنا على كلام المنصة نفسها، لأن أنلتكس مش مربوط أو مش بيسجّل المشتريات."
    changes = [item for item in db.rows("SELECT * FROM changes WHERE ok=1 ORDER BY id") if start <= util.riyadh_day(item["at"]) <= end]
    return section(
        "الحملات الإعلانية", table(head, rows + foot, kind="campaigns", groups=groups), note=note, fresh=True,
    ) + section("المبيعات والإعلانات كل يوم", sales_and_ads(now["days"])) + _changes(changes)


def _changes(changes: list[dict]) -> str:
    if not changes:
        return ""
    words = {"on": "اتشغّلت", "off": "اتوقفت"}
    rows = []
    for item in changes:
        unit = {"EGP": "جنيه", "SAR": "ريال", "USD": "دولار"}.get(item["currency"], escape(item["currency"]))
        what = (f"الميزانية من {money(util.num(item['old_value']), unit=unit)} لـ {money(util.num(item['new_value']), unit=unit)}"
                if item["action"] == "budget" else words.get(item["new_value"], escape(item["new_value"])))
        rows.append(("", [f'{name_of(item["name"])}<small>{PLATFORMS.get(item["platform"], "")}</small>', what,
                          util.day_name(util.riyadh_day(item["at"]))]))
    return section("اللي غيّرته من اللوحة", table(["الحملة", "التغيير", "إمتى"], rows[-20:], kind="words"))


def _products(now: dict, products: list[dict]) -> str:
    sold = [item for item in products if item["units"]]
    if not sold:
        return ""
    rows = []
    for item in sold[:MOST_PRODUCTS]:
        rows.append(("", [
            name_of(item["name"], 90), number(item["units"], 0), number(item["sales"], 0),
            number(item["cost"], 0) if item["known"] else "—", number(item["fees"], 0),
            f'<b class="{tone(item["profit"]) if (item["profit"] or 0) < 0 else ""}">{number(item["profit"], 0)}</b>' if item["known"]
            else '<span class="none">من غير تكلفة</span>', percent(item["margin"]),
        ]))
    rest = sold[MOST_PRODUCTS:]
    if rest:
        rows.append(("", [f"{util.products(len(rest))} تانيين", number(sum(item["units"] for item in rest), 0),
                          number(sum(item["sales"] for item in rest), 0), "", "", "", ""]))
    known = all(item["known"] for item in sold)
    totals = {key: sum(item[key] for item in sold) for key in ("units", "sales", "cost", "fees")}
    left = totals["sales"] - totals["cost"] - totals["fees"]
    foot = ["المجموع", number(totals["units"], 0), number(totals["sales"], 0),
            number(totals["cost"], 0) if any(item["known"] for item in sold) else "—",
            number(totals["fees"], 0), number(left, 0) if known else "—", percent(left / totals["sales"]) if known and totals["sales"] else ""]
    each = now["totals"]["ad_per_order"]
    note = "الربح هنا قبل الإعلانات والمصروفات الشهرية." + (
        f" الطلب الواحد خد في المتوسط {money(each, 2)} إعلانات." if each else "")
    return section("المنتجات", table(["المنتج", "اتباع", "المبيعات", "التكلفة", "العمولة", "الربح", "نسبة الربح"], rows, foot=foot),
                   note=note, fresh=True)


def _visitors(data: dict) -> str:
    funnel = data["funnel"]
    if not funnel["sessions"]:
        return ""
    steps = (("زاروا المتجر", "sessions"), ("ضافوا للسلة", "carts"), ("بدأوا الدفع", "checkouts"), ("اشتروا", "purchases"))
    earlier, top = data["before"]["funnel"], funnel["sessions"]
    bars = "".join(
        f'<li><span>{label}</span><div><i style="width:{max(min(funnel[key] / top, 1) * 100, 0.4):.1f}%"></i></div>'
        f'<b>{number(funnel[key], 0)}</b><em>{change(funnel[key], earlier[key]) or "&nbsp;"}</em></li>' for label, key in steps)
    store = data["basis"] == "store"
    rows = []
    for item in [item for item in data["channels"] if item["sessions"] or item["orders"]][:12]:
        name = escape(item["name"]) + (" <small>إعلان</small>" if item["paid"] else "")
        rows.append(("flat", [
            name, number(item["sessions"], 0), number(item["orders"] if store else item["seen_purchases"], 0),
            percent(item["rate"], 1), number(item["sales"] if store else item["seen_revenue"], 0)]))
    note = (f"من كل 100 زيارة اشترى {number(funnel['purchases'] / top * 100, 1)}. "
            + ("الطلبات والمبيعات من المتجر نفسه، متوصّلة بمصدرها من أنلتكس." if store else "المشتريات والمبيعات هنا من أرقام أنلتكس."))
    return section("الزوّار", f'<ul class="funnel">{bars}</ul>',
                   table(["جايين منين", "زيارات", "طلبات", "نسبة الشراء", "المبيعات"], rows), note=note, fresh=True)


def _search(data: dict) -> str:
    now, earlier = data["now"], data["before"]["totals"] or {}
    if not now["impressions"]:
        return ""
    items = [
        ("دخلوا من البحث", number(now["clicks"], 0), change(now["clicks"], earlier.get("clicks"))),
        ("مرات الظهور", number(now["impressions"], 0), change(now["impressions"], earlier.get("impressions"))),
        ("نسبة اللي داسوا", percent(now["rate"], 1), ""), ("متوسط الترتيب", number(now["position"], 1), ""),
    ]
    rows = [("", [f'<bdi>{escape(item["label"])}</bdi>', number(item["clicks"], 0), number(item["impressions"], 0),
                  number(item["position"], 1)]) for item in data["queries"][:10]]
    return section("بحث جوجل", tiles(items), table(["الناس كتبت إيه", "دخلوا", "ظهور", "الترتيب"], rows) if rows else "",
                   note=f"زيارات مجانية من بحث جوجل، لحد {util.day_name(data['last'])}. جوجل بيخفي الكلمات النادرة.")


def _merchant(data: dict) -> str:
    if not data["products"]:
        return ""
    counts = data["counts"]
    clicks, shown = (sum(day[key] for day in data["days"]) for key in ("clicks", "impressions"))
    items = [
        ("معروضة", number(counts.get("ELIGIBLE", 0), 0), ""), ("معروضة بحدود", number(counts.get("ELIGIBLE_LIMITED", 0), 0), ""),
        ("بتتراجع", number(counts.get("PENDING", 0), 0), ""),
        ("مرفوضة", number(counts.get("NOT_ELIGIBLE_OR_DISAPPROVED", 0), 0), ""), ("نقرات الشهر", number(clicks, 0), ""),
        ("مرات الظهور", number(shown, 0), ""),
    ]
    rows = [("", [escape(item["text"]), number(item["products"], 0), "رفض" if item["severity"] == "DISAPPROVED" else "تنبيه"])
            for item in data["reasons"][:10]]
    return section("Google Merchant", tiles(items),
                   table(["المشكلة", "منتجات", "النوع"], rows) if rows else "", note="حالة المنتجات وقت ما التقرير اتعمل.")


def fees_used(start: str, end: str) -> str:
    """The published fees the month was worked out with, if it used any."""
    fees = Fees()
    methods = [row["method"] for row in db.rows(
        "SELECT DISTINCT payment_method AS method FROM orders WHERE day BETWEEN ? AND ? AND status IN ('completed', 'paid') "
        "AND total > 0", start, end) if fees.find(row["method"])[0] == "published"]
    if not methods:
        return ""
    mada, cards = PUBLISHED["mada"], PUBLISHED["cards"]
    text = (f"عمولة الدفع برسوم لارم المعلنة: مدى {mada['percent']:g}% وريال، وفيزا وماستركارد "
            f"{cards['percent']:g}% وريال، وعليهم ضريبة {cards['vat']:g}%.")
    if any(method_kind(method) == "card" for method in methods):
        text += (f" البطاقات اللي المتجر مش بيقول نوعها محسوبة على إن {fees.mada_share:g}% منها مدى." if fees.mada_share
                 else " البطاقات اللي المتجر مش بيقول نوعها محسوبة بسعر فيزا، وهو الأعلى.")
    return text


def _method(now: dict, ads: dict, start: str, end: str) -> str:
    rates = Rates()
    used = {row["currency"] for row in db.rows("SELECT DISTINCT currency FROM ad_daily WHERE day BETWEEN ? AND ?", start, end)}
    used |= {row["currency"] for row in db.rows("SELECT DISTINCT currency FROM product_costs UNION SELECT currency FROM expenses")}
    shown = []
    for code, unit in (("EGP", "جنيه"), ("USD", "دولار")):
        values = [rates.per_sar(code, day) for day in util.day_list(start, end)] if code in used else []
        values = [value for value in values if value]
        if values:
            mean = sum(values) / len(values)
            shown.append(f"الريال بـ {digits(mean, 2)} {unit}" if mean >= 1 else f"الدولار بـ {digits(1 / mean, 2)} ريال")
    lines = [
        "الصافي = مبيعات الطلبات المدفوعة، ناقص تكلفة المنتجات وعمولة الدفع والإعلانات والمصروفات الشهرية.",
        "الطلبات الملغية واللي متدفعتش مش محسوبة، وأيام الشهر بتوقيت السعودية.",
        "المصروفات الشهرية متقسمة على أيام الشهر بالتساوي.",
    ]
    fees = fees_used(start, end)
    if fees:
        lines.append(fees)
    if shown:
        lines.append(f"كل يوم اتحوّل بسعر الصرف بتاعه. متوسط الشهر: {'، و'.join(shown)}.")
    missing = missing_parts(now["gaps"])
    if missing:
        lines.append(f"الأرقام دي لسه ناقصها: {'، '.join(missing)}. الناقص بيخلّي الربح الظاهر أكبر من الحقيقي.")
    return section("الأرقام اتحسبت إزاي", '<ul class="plain">' + "".join(f"<li>{escape(line)}</li>" for line in lines) + "</ul>")


# ------------------------------------------------------------ looks


ARABIC = "U+0600-06FF, U+0750-077F, U+200C-200E, U+FB50-FDFF, U+FE70-FEFF"


def _fonts() -> str:
    """The dashboard's own fonts, written into the page."""
    rules = []
    for family, name, weights in (("Plex", "plex", (400, 500, 600)), ("Alexandria", "alexandria", (600,))):
        for weight in weights:
            # The Latin file comes first, so the Arabic one wins where both could serve.
            for script, reach in (("latin", ""), ("arabic", f"unicode-range:{ARABIC};")):
                content = (paths.WEB_DIR / "fonts" / f"{name}-{script}-{weight}.woff2").read_bytes()
                rules.append(f"@font-face{{font-family:{family};font-weight:{weight};{reach}"
                             f"src:url(data:font/woff2;base64,{base64.b64encode(content).decode()}) format('woff2')}}")
    return "".join(rules)


def _style(title: str) -> str:
    return """
@page { size: A4; margin: 15mm 14mm 17mm;
  @bottom-right { content: "تيرا ستور، %s"; font: 400 8pt Plex; color: #5b665f; direction: rtl; }
  @bottom-left { content: "صفحة " counter(page) " من " counter(pages); font: 400 8pt Plex; color: #5b665f; direction: rtl; } }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font: 400 10pt/1.6 Plex, "Segoe UI", Tahoma, sans-serif; color: #17201b; background: #fff; }
h1, h2, h3, .big, .word, .tiles strong { font-family: Alexandria, Plex, sans-serif; font-weight: 600; }
b, strong { font-weight: 600; } small { font-size: .82em; font-weight: 400; color: #5b665f; } ul { list-style: none; }
bdi { unicode-bidi: isolate; } .none { color: #5f6b64; font-weight: 400; }
.good { color: #006c10; } .bad { color: #b3211f; } .good small, .bad small { color: inherit; }
header { display: flex; align-items: center; gap: 12px; padding-bottom: 12px; border-bottom: 2px solid #17201b; }
header .mark { fill: #16241d; } header .bars { fill: none; stroke: #8fd6ae; stroke-width: 7; stroke-linecap: round; } header .last { stroke: #f47230; }
h1 { font-size: 17pt; line-height: 1.35; } .when { margin-inline-start: auto; text-align: left; font-size: 9pt; color: #5b665f; }
section { margin-top: 20px; } section.fresh { break-before: page; margin-top: 0; }
h2 { font-size: 13pt; line-height: 1.5; break-after: avoid; } h3 { font-size: 10.5pt; line-height: 1.6; break-after: avoid; }
.note { font-size: 9pt; color: #5b665f; break-after: avoid; } section > .note { margin-bottom: 8px; } .tiles + .note { margin-top: 5px; break-after: auto; } .tiles + table { margin-top: 12px; }
.verdict { margin-top: 14px; } .word { font-size: 13pt; } .big { font-size: 32pt; line-height: 1.3; } .big small { font-size: 13pt; }
.verdict > p:not(.word, .big) { font-size: 10.5pt; } .verdict .soft { color: #5b665f; } .verdict .soft small { color: inherit; font-size: 1em; }
.missing { margin-top: 8px; padding: 7px 12px; border-radius: 7px; background: #fdf1d5; }
.hundred { margin-top: 14px; break-inside: avoid; } .split { display: flex; gap: 2px; height: 34px; border-radius: 6px; overflow: hidden; margin-top: 5px; }
.split i { flex: 0 1 0; min-width: 3px; display: grid; place-items: center; font-style: normal; font-size: 10.5pt; color: #0d1410; } .split .fixed, .split .win { color: #fff; }
.fees { background: #f2a600; } .cost { background: #00b894; } i.ads { background: #f47230; } .fixed { background: #6a4ce2; } i.win { background: #008a17; } i.sales { background: #257de0; }
.key { display: flex; flex-wrap: wrap; gap: 4px 22px; margin-top: 8px; font-size: 9.5pt; } .key i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-inline-end: 5px; }
.key small { display: block; }
.tiles { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; margin-top: 16px; border: 1px solid #c4cdc5; border-radius: 8px; break-inside: avoid; }
.tiles div { padding: 8px 10px; border-inline-start: 1px solid #e2e7e1; } .tiles div:first-child { border: 0; }
.tiles span, .tiles em { display: block; font-size: 8.5pt; font-style: normal; color: #5b665f; } .tiles strong { display: block; font-size: 12.5pt; line-height: 1.5; white-space: nowrap; }
.tiles strong small { font-family: Plex; font-size: 8.5pt; } .tiles em .delta, .funnel .delta { font-size: 8.5pt; } .delta.good { color: #006c10; } .delta.bad { color: #b3211f; }
svg { display: block; direction: ltr; } svg text { font: 400 8.5pt Plex; fill: #5b665f; } svg .ar { direction: rtl; } svg text.value { fill: #17201b; font-weight: 600; }
.grid { stroke: #e2e7e1; } .base { stroke: #9aa59d; } path.win { fill: #008a17; } path.loss { fill: #dc3c3d; } path.salesbar { fill: #257de0; } path.soft { opacity: .5; }
.line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; } .line.sales { stroke: #257de0; } .line.ads { stroke: #f47230; } .dot.sales { fill: #257de0; } .dot.ads { fill: #f47230; }
section > svg, figure { break-inside: avoid; } section:has(> svg) { break-inside: avoid; } .legend { font-size: 9pt; color: #5b665f; } .legend i { display: inline-block; width: 16px; height: 3px; border-radius: 2px; vertical-align: middle; margin: 0 14px 0 6px; } .legend i:first-child { margin-right: 0; }
.points { display: grid; grid-template-columns: 1fr 1fr; gap: 9px 22px; margin-top: 6px; } .points li { padding-right: 10px; border-right: 3px solid #c4cdc5; break-inside: avoid; line-height: 1.55; min-width: 0; } .points b, .points span, .points code { display: block; } .points span { font-size: 9.5pt; color: #5b665f; }
.points .good { border-color: #008a17; color: inherit; } .points .warn { border-color: #f2a600; } .points .bad { border-color: #dc3c3d; color: inherit; } code { font: 8pt Consolas, monospace; text-align: left; overflow-wrap: anywhere; }
table { width: 100%%; border-collapse: collapse; font-size: 9.5pt; } thead { display: table-header-group; } tfoot { display: table-row-group; } tr { break-inside: avoid; }
th { font-weight: 500; font-size: 8.5pt; color: #5b665f; text-align: start; border-bottom: 1px solid #9aa59d; white-space: nowrap; } td { border-bottom: 1px solid #e2e7e1; }
th, td { padding: 5px 7px; vertical-align: middle; } th:first-child, td:first-child { padding-inline-start: 0; } th:last-child, td:last-child { padding-inline-end: 0; }
.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; } td small { display: block; line-height: 1.4; } .flat td small { display: inline; }
.groups th { text-align: center; border-bottom: 0; padding-bottom: 0; color: #17201b; } tfoot td, .sum td { font-weight: 600; border-top: 1.5px solid #17201b; border-bottom: 0; } .sum + .sum td { border-top: 1px solid #e2e7e1; }
.campaigns { font-size: 9pt; } .campaigns td:first-child { max-width: 200px; overflow-wrap: anywhere; line-height: 1.45; }
.words .num { text-align: start; white-space: normal; } .words .num small { display: inline; font-size: 1em; color: inherit; } .statement { font-size: 10pt; } .statement td:first-child { padding-inline-start: 14px; } .statement .main td, .statement .total td { font-weight: 600; background: #eef1ed; } .statement .main td:first-child, .statement .total td:first-child { padding-inline-start: 8px; }
.statement .total td { font-size: 11.5pt; background: none; border-top: 2px solid #17201b; border-bottom: 2px solid #17201b; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 22px; } figcaption { font-weight: 600; font-size: 10pt; margin-bottom: 4px; }
.funnel { margin: 4px 0 18px; } .funnel li { display: grid; grid-template-columns: 90px 1fr 60px 78px; gap: 12px; align-items: center; padding: 5px 0; break-inside: avoid; }
.funnel div { height: 16px; background: #eef1ed; border-radius: 4px; overflow: hidden; } .funnel i { display: block; height: 100%%; background: #257de0; border-radius: 4px 0 0 4px; } .funnel em { font-style: normal; }
.plain li { padding: 3px 12px 3px 0; position: relative; } .plain li::before { content: ""; position: absolute; right: 0; top: 13px; width: 5px; height: 5px; border-radius: 50%%; background: #9aa59d; }
""" % title
