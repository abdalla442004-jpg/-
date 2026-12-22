"""Reads the files Google Ads, TikTok Ads and the store export (CSV or Excel).

The columns are recognised by name, in Arabic or English, and shown to the owner
before anything is saved.
"""

from __future__ import annotations

import csv
import io
import re
import secrets
import time
import zipfile
from collections import defaultdict
from datetime import date, timedelta
from xml.etree import ElementTree

from . import db, util
from .money import ALWAYS, CURRENCIES
from .net import ApiError
from .profit import PLATFORMS, ads_known

MAX_UNPACKED = 120 * 1024 * 1024
FIELDS = {
    "day": ("day", "date", "by day", "stat time day", "التاريخ", "تاريخ", "اليوم", "يوم", "حسب اليوم"),
    "campaign": ("campaign name", "campaign", "اسم الحملة", "الحملة", "الحملة الاعلانية", "اسم الحملة الاعلانية"),
    "campaign_id": ("campaign id", "معرف الحملة", "رقم الحملة", "معرف الحملة الاعلانية"),
    "spend": ("spend", "cost", "amount spent", "total cost", "التكلفة", "الكلفة", "المبلغ المنفق", "الانفاق",
              "الصرف", "المصروف", "التكلفة الاجمالية"),
    "impressions": ("impressions", "impr", "مرات الظهور", "الظهور", "عدد مرات الظهور", "مرات ظهور"),
    "clicks": ("clicks", "clicks destination", "clicks all", "link clicks", "النقرات", "نقرات", "النقرات الوجهة",
               "النقرات الكل", "عدد النقرات", "نقرات الوجهة"),
    "purchases": ("purchases", "purchases website", "complete payment", "website purchases", "conversions",
                  "total purchase", "المشتريات", "عمليات الشراء", "عمليات الشراء الموقع الالكتروني",
                  "الاحالات الناجحة", "التحويلات", "اتمام الدفع", "عدد المشتريات"),
    "value": ("value", "purchase value", "purchase value website", "total purchase value website", "total purchase value", "conv value", "conversion value",
              "conversions value", "total complete payment value", "قيمة الشراء", "قيمة المشتريات", "قيمة التحويل",
              "قيمة التحويلات", "قيمة الاحالات الناجحة", "اجمالي قيمة الشراء"),
    "currency": ("currency", "currency code", "العملة", "رمز العملة"),
    "account": ("account name", "account", "اسم الحساب", "الحساب"),
    "account_id": ("account id", "customer id", "advertiser id", "معرف الحساب", "رقم الحساب", "رقم العميل"),
    "platform": ("platform", "المنصة"),
}
COST_FIELDS = {
    "product_id": ("id", "product id", "معرف المنتج", "رقم المنتج", "المعرف"),
    "name": ("name", "product", "product name", "title", "اسم المنتج", "المنتج", "الاسم"),
    "amount": ("costprice", "cost price", "cost", "unit cost", "سعر التكلفة", "التكلفة", "تكلفة", "سعر الشراء",
               "سعر الحساب", "تكلفة الحساب"),
    "customers": ("salesperaccount", "sales per account", "customers", "customers per account", "المبيعات لكل حساب",
                  "عدد العملاء", "عملاء الحساب", "عدد العملاء في الحساب"),
    "currency": ("currency", "cost currency", "العملة", "عملة التكلفة"),
}
# Names that vary from one export to the next. Averages and rates are never these.
LOOSE = {
    "value": re.compile(r"(purchase|payment|conv\w*) value|قيمه .*(شراء|مشتريات|تحويل)"),
    "purchases": re.compile(r"^(website )?purchases?\b|^complete payments?\b|^(عمليات )?(ال)?(مشتريات|شراء)"),
    "clicks": re.compile(r"^(link )?clicks?\b|^(ال)?نقرات"),
    "spend": re.compile(r"^(amount spent|total spend|ad spend|spend|cost)( |$)(?!per)|^(المبلغ المنفق|الانفاق)"),
}
NOT_TOTALS = re.compile(r"\b(per|rate|roas|average|avg|cpc|cpm|cpa|ctr|cvr|share)\b|لكل|معدل|متوسط|عائد")
REQUIRED = {"ads": ("day", "campaign", "spend"), "costs": ("amount",)}
MONTHS = {
    name: index + 1 for index, name in enumerate(
        ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"))
}
MONTHS.update({util.clean_name(name): index + 1 for index, name in enumerate(util.MONTHS_AR)})
_held: dict[str, dict] = {}


class FileProblem(ApiError):
    """The file cannot be used; the message says what to do about it."""


# ------------------------------------------------------------ reading tables


def read_table(content: bytes) -> list[list[str]]:
    if content[:2] == b"PK":
        rows = _read_xlsx(content)
    elif content[:4] == b"\xd0\xcf\x11\xe0":
        raise FileProblem("ده ملف Excel قديم (xls). افتحه واحفظه بصيغة xlsx أو CSV.")
    else:
        rows = _read_csv(content)
    rows = [[cell.strip() for cell in row] for row in rows]
    return [row for row in rows if any(row)]


def _read_csv(content: bytes) -> list[list[str]]:
    text = None
    if content[:2] in (b"\xff\xfe", b"\xfe\xff"):
        text = content.decode("utf-16", "replace")
    else:
        for encoding in ("utf-8-sig", "cp1256"):
            try:
                text = content.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
    if text is None:
        text = content.decode("utf-8", "replace")
    head = [line for line in text.splitlines()[:30] if line.strip()]
    if not head:
        raise FileProblem("الملف فاضي.")
    mark = max(",;\t|", key=lambda sign: sum(line.count(sign) for line in head))
    csv.field_size_limit(1_000_000)
    try:
        return list(csv.reader(io.StringIO(text), delimiter=mark))
    except csv.Error:
        raise FileProblem("مقدرناش نقرا الملف. احفظه تاني بصيغة CSV وجرّب.") from None


def _tag(element) -> str:
    return element.tag.rsplit("}", 1)[-1]


def _read_xlsx(content: bytes) -> list[list[str]]:
    try:
        book = zipfile.ZipFile(io.BytesIO(content))
        if sum(item.file_size for item in book.infolist()) > MAX_UNPACKED:
            raise FileProblem("الملف كبير زيادة. قسّمه على فترات أصغر.")
        names = set(book.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            for entry in ElementTree.fromstring(book.read("xl/sharedStrings.xml")):
                shared.append("".join(
                    part.text or "" for part in entry.iter() if _tag(part) == "t" and part.text
                ))
        sheets = sorted(
            (name for name in names if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name)),
            key=lambda name: int(re.search(r"\d+", name.rsplit("/", 1)[-1]).group()),
        )
        best: list[list[str]] = []
        for name in sheets:
            rows = _read_sheet(book.read(name), shared)
            if len(rows) > len(best):
                best = rows
        return best
    except (zipfile.BadZipFile, ElementTree.ParseError, KeyError, ValueError, IndexError):
        raise FileProblem("مقدرناش نقرا ملف Excel ده. احفظه بصيغة CSV وجرّب.") from None


def _read_sheet(xml: bytes, shared: list[str]) -> list[list[str]]:
    rows = []
    for row in (element for element in ElementTree.fromstring(xml).iter() if _tag(element) == "row"):
        cells: list[str] = []
        for cell in (element for element in row if _tag(element) == "c"):
            letters = re.match(r"[A-Z]+", cell.get("r", ""))
            column = len(cells)
            if letters:
                column = 0
                for letter in letters.group():
                    column = column * 26 + ord(letter) - 64
                column -= 1
            kind, text = cell.get("t", ""), ""
            for part in cell.iter():
                if _tag(part) in ("v", "t") and part.text is not None:
                    text += part.text
            if kind == "s" and text:
                text = shared[int(text)]
            if column > 400:
                continue
            cells += [""] * (column + 1 - len(cells))
            cells[column] = text
        rows.append(cells)
    return rows


# ------------------------------------------------------------ recognising it


def _match(cell: str, fields: dict) -> tuple[str, int] | None:
    """The field a column names, and how exact the name is (less is better)."""
    name = util.clean_name(cell)
    for field, words in fields.items():
        order = [util.clean_name(word) for word in words]
        if name in order:
            return field, order.index(name)
    if fields is FIELDS and name and not NOT_TOTALS.search(name):
        return next(((field, 1000) for field, pattern in LOOSE.items() if pattern.search(name)), None)
    return None


def _header(rows: list[list[str]], fields: dict) -> tuple[int, dict[str, int]]:
    """The row that names the columns: exports often put a title above it."""
    best = (0, {})
    for index, row in enumerate(rows[:20]):
        mapping: dict[str, int] = {}
        exact: dict[str, int] = {}
        for column, cell in enumerate(row):
            found = _match(cell, fields)
            # "Purchases (website)" is more exact than "Conversions", which the
            # list of names puts later.
            if found and found[1] < exact.get(found[0], 10_000):
                exact[found[0]], mapping[found[0]] = found[1], column
        if len(mapping) > len(best[1]):
            best = (index, mapping)
    return best


def read_day(text: str) -> tuple[int, int, int] | date | None:
    """A date, or its three numbers when their order is not certain."""
    text = text.strip()
    if re.fullmatch(r"\d{5}(\.\d+)?", text) and 30000 < float(text) < 60000:
        return date(1899, 12, 30) + timedelta(days=int(float(text)))
    plain = util.clean_name(text)
    parts = re.findall(r"\d+", plain)
    words = [word for word in re.findall(r"[^\W\d_]+", plain) if word[:3] in MONTHS or word in MONTHS]
    try:
        if words and len(parts) >= 2:
            month = MONTHS.get(words[0]) or MONTHS[words[0][:3]]
            year = next(int(part) for part in parts if len(part) == 4)
            day = next(int(part) for part in parts if len(part) < 4)
            return date(year, month, day)
        if len(parts) == 1 and len(parts[0]) == 8:
            return date(int(parts[0][:4]), int(parts[0][4:6]), int(parts[0][6:]))
        if len(parts) >= 3 and len(parts[0]) == 4:
            return date(int(parts[0]), int(parts[1]), int(parts[2]))
        if len(parts) >= 3 and len(parts[2]) in (2, 4):
            year = int(parts[2]) + (2000 if len(parts[2]) == 2 else 0)
            return int(parts[0]), int(parts[1]), year
    except (ValueError, StopIteration, KeyError):
        return None
    return None


def read_days(texts: list[str]) -> list[date | None]:
    """Decides once for the whole column whether 3/4 is the third or the fourth."""
    raw = [read_day(text) for text in texts]

    def settle(day_first: bool) -> list[date | None]:
        settled = []
        for item in raw:
            if isinstance(item, tuple):
                first, second, year = item
                try:
                    item = date(year, second, first) if day_first else date(year, first, second)
                except ValueError:
                    item = None
            settled.append(item)
        return settled

    def score(settled: list[date | None]):
        found = [item for item in settled if item]
        spread = (max(found) - min(found)).days if found else 0
        return -len(found), spread

    return min((settle(True), settle(False)), key=score)


def preview(content: bytes, kind: str) -> dict:
    """What the file seems to hold, for the owner to check before saving."""
    rows = read_table(content)
    if len(rows) < 2:
        raise FileProblem("الملف مفيهوش صفوف كفاية.")
    fields = FIELDS if kind == "ads" else COST_FIELDS
    index, mapping = _header(rows, fields)
    header = rows[index]
    body = [row + [""] * (len(header) - len(row)) for row in rows[index + 1:]]
    for old in [key for key, item in _held.items() if time.time() - item["at"] > 3600]:
        del _held[old]
    token = secrets.token_urlsafe(16)
    _held[token] = {"at": time.time(), "kind": kind, "rows": body}
    result = {
        "token": token, "kind": kind, "columns": header, "mapping": mapping,
        "sample": [row[:len(header)] for row in body[:4]], "rows": len(body),
        "missing": [name for name in REQUIRED[kind] if name not in mapping],
    }
    if kind == "ads":
        result.update(_guess_ads(rows[:index + 1], header, mapping, body))
    elif "product_id" not in mapping and "name" not in mapping:
        result["missing"].append("name")
    return result


def _guess_ads(top: list[list[str]], header: list[str], mapping: dict, body: list[list[str]]) -> dict:
    text = util.clean_name(" ".join(cell for row in top for cell in row))
    platform = ""
    if "platform" in mapping:
        platform = "file"
    elif "tiktok" in text or "تيك توك" in text or "by day" in text or "destination" in text:
        platform = "tiktok"
    elif "conv value" in text or "impr" in text.split() or "currency code" in text or "campaign status" in text:
        platform = "google"
    currency = ""
    if "currency" in mapping:
        currency = "file"
    else:
        found = re.search(r"\b(egp|sar|usd)\b", text)
        currency = found.group(1).upper() if found else ""
    return {"platform": platform, "currency": currency}


# ------------------------------------------------------------ saving


def commit(token: str, mapping: dict, platform: str = "", currency: str = "") -> dict:
    held = _held.get(token)
    if not held:
        raise FileProblem("الملف ده قديم. اختاره تاني.")
    mapping = {field: int(column) for field, column in mapping.items() if column not in (None, "", -1)}
    done = _commit_ads(held["rows"], mapping, platform, currency) if held["kind"] == "ads" else _commit_costs(
        held["rows"], mapping, currency)
    _held.pop(token, None)
    return done


def _cell(row: list[str], mapping: dict, field: str) -> str:
    column = mapping.get(field)
    return row[column] if column is not None and 0 <= column < len(row) else ""


def _long_numbers(texts: list[str]) -> list[str]:
    """Account or campaign numbers, each empty when Excel has rounded it.

    Excel keeps 15 digits: 7512345678901234567 comes back as 7.51235E+18 or as
    7512345678901230000. A wrong number would count the same spend twice once
    the platform is linked. Some real numbers of 16 digits do end in a zero, so
    those are only doubted when every long number of the column ends that way.
    """
    numbers = [re.sub(r"\D", "", text) for text in texts]
    tails = [number[15:] for number in numbers]
    excel = not any(tail.strip("0") for tail in tails)

    def rounded(text: str, tail: str) -> bool:
        return bool(re.search(r"\d[eE]\+?\d", text) or tail and not tail.strip("0") and (excel or len(tail) > 2))
    return ["" if rounded(text, tail) else number for text, number, tail in zip(texts, numbers, tails)]


def _platform_of(text: str) -> str:
    name = util.clean_name(text)
    if "tiktok" in name or "tik tok" in name or "تيك" in name:
        return "tiktok"
    return "google" if "google" in name or "جوجل" in name or "قوقل" in name else ""


def _commit_ads(rows: list[list[str]], mapping: dict, platform: str, currency: str) -> dict:
    for field, label in (("day", "اليوم"), ("campaign", "اسم الحملة"), ("spend", "الصرف")):
        if field not in mapping:
            raise FileProblem(f"اختار عمود {label} من الملف.")
    days = read_days([_cell(row, mapping, "day") for row in rows])
    known = {
        (item["platform"], util.clean_name(item["name"])): item
        for item in db.rows("SELECT platform, account_id, id, name FROM campaigns")
    }
    table: dict[tuple, dict] = {}
    campaigns: dict[tuple, dict] = {}
    accounts: dict[tuple, dict] = {}
    skipped = 0
    numbers = [_long_numbers([_cell(row, mapping, field) for row in rows]) for field in ("account_id", "campaign_id")]
    for row, day, account, campaign in zip(rows, days, *numbers):
        name = _cell(row, mapping, "campaign")
        spend = util.num(_cell(row, mapping, "spend"))
        if day is None or spend is None or not name:
            skipped += 1
            continue
        where = platform if platform in PLATFORMS else _platform_of(_cell(row, mapping, "platform"))
        money = (currency if currency in CURRENCIES else _cell(row, mapping, "currency")).upper()
        if where not in PLATFORMS:
            raise FileProblem("اختار المنصة: تيك توك ولا جوجل.")
        if money not in CURRENCIES:
            raise FileProblem("اختار عملة المبالغ اللي في الملف.")
        same = known.get((where, util.clean_name(name)))
        if not campaign and same:
            account, campaign = account or same["account_id"], same["id"]
        campaign = campaign or f"name:{name}"
        key = (where, account, campaign, day.isoformat())
        entry = table.setdefault(key, {
            "platform": where, "account_id": account, "campaign_id": campaign, "day": day.isoformat(),
            "currency": money, "spend": 0.0, "impressions": 0.0, "clicks": 0.0, "purchases": 0.0, "value": 0.0,
            "source": "file",
        })
        entry["spend"] += spend
        for field in ("impressions", "clicks", "purchases", "value"):
            entry[field] += util.num(_cell(row, mapping, field), 0) or 0
        campaigns[key[:3]] = {"platform": where, "account_id": account, "id": campaign, "name": name,
                              "updated_at": util.now_iso()}
        accounts[(where, account)] = {
            "platform": where, "id": account, "name": _cell(row, mapping, "account") or f"{PLATFORMS[where]} (من ملف)",
            "currency": money,
        }
    if not table:
        raise FileProblem("مفيش صف واحد فيه يوم وحملة وصرف. لو التقرير إجمالي، نزّله مقسّم «حسب اليوم».")
    with db.writing() as connection:
        for item in accounts.values():
            connection.execute(
                "INSERT INTO ad_accounts (platform, id, name, currency) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (platform, id) DO NOTHING", tuple(item.values()),
            )
        for item in campaigns.values():
            connection.execute(
                "INSERT INTO campaigns (platform, account_id, id, name, updated_at) VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT (platform, account_id, id) DO NOTHING", tuple(item.values()),
            )
        saved = kept = 0
        for item in table.values():
            # Numbers read directly from the platform are newer than any file.
            changed = connection.execute(
                f"INSERT INTO ad_daily ({', '.join(item)}) VALUES ({', '.join('?' for _ in item)}) "
                "ON CONFLICT (platform, account_id, campaign_id, day) DO UPDATE SET "
                "currency=excluded.currency, spend=excluded.spend, impressions=excluded.impressions, "
                "clicks=excluded.clicks, purchases=excluded.purchases, value=excluded.value "
                "WHERE ad_daily.source='file'", tuple(item.values()),
            ).rowcount
            saved += changed > 0
            kept += changed <= 0
    spans = defaultdict(list)
    for item in table.values():
        spans[item["platform"]].append(item["day"])
    for where, found in spans.items():
        ads_known(where, min(found), max(found))
    every = [item["day"] for item in table.values()]
    return {"saved": saved, "kept": kept, "skipped": skipped, "from": min(every), "to": max(every),
            "campaigns": len(campaigns)}


def _commit_costs(rows: list[list[str]], mapping: dict, currency: str) -> dict:
    if "amount" not in mapping or not {"product_id", "name"} & set(mapping):
        raise FileProblem("اختار عمود التكلفة وعمود اسم المنتج أو رقمه.")
    ids = {item["id"]: item["id"] for item in db.rows("SELECT id FROM products")}
    names = {util.clean_name(item["name"]): item["id"] for item in db.rows("SELECT id, name FROM products")}
    found: dict[str, dict] = {}
    skipped = 0
    for row in rows:
        amount = util.num(_cell(row, mapping, "amount"))
        product = ids.get(_cell(row, mapping, "product_id")) or names.get(util.clean_name(_cell(row, mapping, "name")))
        money = (_cell(row, mapping, "currency") or currency or "SAR").upper()
        customers = util.num(_cell(row, mapping, "customers"), 1) or 1
        if not product or not amount or amount < 0 or money not in CURRENCIES:
            skipped += 1
            continue
        found[product] = {
            "product_id": product, "valid_from": ALWAYS, "amount": amount, "currency": money,
            "customers": max(customers, 1), "created_at": util.now_iso(),
        }
    if not found:
        raise FileProblem("مفيش منتج في الملف اسمه أو رقمه مطابق لمنتجات المتجر. اربط المتجر الأول.")
    with db.writing() as connection:
        db.upsert(connection, "product_costs", ("product_id", "valid_from"), list(found.values()))
    return {"saved": len(found), "skipped": skipped}
