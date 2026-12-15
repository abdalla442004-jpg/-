# -*- coding: utf-8 -*-
"""
سكربت سحب بيانات الطلبات "قيد المراجعة"
=========================================

بيطلّع كل طلب في عمود واحد بالترتيب ده:

    رقم الطلب
    بيانات العميل
    اسم المنتج
    البيانات اللي العميل كتبها في خانات المنتج (كاملة)
    --------------------

وبين كل طلب والتاني شَرطة.

التشغيل:
    python pending_orders.py --json orders.json     (من ملف طلبات)
    python pending_orders.py                         (من الـ API، بعد ما تملا API_BASE و API_TOKEN)

النتيجة بتتطبع على الشاشة وبتتحفظ في ملف (OUTPUT_FILE).

كل حاجة تحب تغيّرها موجودة في جزء "الإعدادات" تحت.
"""

import argparse
import json
import os
import sys
import urllib.parse
import urllib.request

# ============================================================
#                        الإعدادات
#        (عدّل هنا بس، ومتلمسش باقي الكود لو مش محتاج)
# ============================================================

# الخط اللي بيفصل بين كل طلب والتاني
SEPARATOR = "-" * 40

# اسم الملف اللي النتيجة بتتحفظ فيه (خليه "" لو مش عايز ملف)
OUTPUT_FILE = "pending_orders.txt"

# إيه اللي يظهر لكل طلب وبأي ترتيب.
# امسح أي سطر مش عايزه، أو غيّر ترتيبهم.
SHOW = [
    "order_number",     # رقم الطلب
    "customer_name",    # اسم العميل
    "customer_email",   # إيميل العميل
    "customer_phone",   # جوال العميل
    "product_name",     # اسم المنتج
    "customer_fields",  # البيانات اللي العميل كتبها في خانات المنتج
]

# العناوين اللي بتظهر قبل كل معلومة
LABELS = {
    "order_number": "رقم الطلب",
    "customer_name": "اسم العميل",
    "customer_email": "إيميل العميل",
    "customer_phone": "جوال العميل",
    "product_name": "المنتج",
}

# لو عايز منتجات معينة بس: حط أرقام المنتجات، أو كلمة من اسم المنتج.
# مثال: ONLY_PRODUCT_IDS = [77, 81]   أو   ONLY_PRODUCT_NAME_CONTAINS = ["شاهد"]
# سيبهم فاضيين [] عشان يجيب كل المنتجات.
ONLY_PRODUCT_IDS = []
ONLY_PRODUCT_NAME_CONTAINS = []

# لو عايز خانات معينة بس من بيانات العميل (مثلًا الإيميل بس من غير الباسورد)
# اكتب جزء من اسم الخانة. سيبها [] عشان يجيب كل الخانات.
ONLY_FIELDS_CONTAINS = []

# الطلب "قيد المراجعة" = مدفوع ولسه متسلّمش.
PENDING_STATUS = "completed"            # حالة الطلب
PENDING_FULFILLMENT = "pending"         # حالة التسليم

# ---------------- إعدادات الـ API (اختياري) ----------------
# املاهم من لوحة تحكم المتجر عشان السكربت يسحب الطلبات لوحده.
# ممكن تحطهم كمتغيرات بيئة بدل ما تكتبهم هنا: STORE_API_BASE و STORE_API_TOKEN
API_BASE = os.environ.get("STORE_API_BASE", "")      # مثال: https://example.com/api/v1
API_TOKEN = os.environ.get("STORE_API_TOKEN", "")
ORDERS_PATH = "/orders"                 # بيرجّع قائمة الطلبات
ORDER_DETAIL_PATH = "/orders/{id}"      # بيرجّع تفاصيل طلب واحد
PER_PAGE = 50

# الأسماء المحتملة للخانة اللي فيها بيانات العميل داخل كل منتج في الطلب.
# لو الـ API بتاعك بيسميها اسم تاني، زوّده هنا.
FIELD_KEYS = [
    "customerFields", "customer_fields", "fields", "inputs",
    "customFields", "custom_fields", "answers", "options",
]

# ============================================================
#                     نهاية الإعدادات
# ============================================================


def _get(obj, *keys, default=""):
    """يجيب أول مفتاح موجود من كذا اسم محتمل."""
    if not isinstance(obj, dict):
        return default
    for k in keys:
        v = obj.get(k)
        if v not in (None, ""):
            return v
    return default


def _api_get(path, params=None):
    url = API_BASE.rstrip("/") + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {API_TOKEN}",
        "Accept": "application/json",
    })
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.loads(r.read().decode("utf-8"))
    return data.get("data", data) if isinstance(data, dict) else data


def load_from_api():
    if not API_BASE or not API_TOKEN:
        sys.exit("لازم تملا API_BASE و API_TOKEN في الإعدادات، أو تشغّل السكربت بـ --json ملف")
    orders, page = [], 1
    while True:
        batch = _api_get(ORDERS_PATH, {"page": page, "per_page": PER_PAGE})
        if isinstance(batch, dict):
            batch = _get(batch, "orders", "items", "data", default=[])
        if not batch:
            break
        for o in batch:
            if is_pending(o):
                detail = _api_get(ORDER_DETAIL_PATH.format(id=_get(o, "id", "number")))
                if isinstance(detail, dict) and "order" in detail:
                    detail = detail["order"]
                orders.append(detail or o)
        if len(batch) < PER_PAGE:
            break
        page += 1
    return orders


def load_from_json(path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, dict):
        data = _get(data, "orders", "data", default=[])
    return [o.get("order", o) for o in data]


def is_pending(order):
    status = _get(order, "status")
    fulfil = _get(order, "fulfillmentStatus", "fulfillment_status")
    return status == PENDING_STATUS and fulfil == PENDING_FULFILLMENT


def product_wanted(item):
    if ONLY_PRODUCT_IDS and _get(item, "id", "productId", "product_id") not in ONLY_PRODUCT_IDS:
        return False
    if ONLY_PRODUCT_NAME_CONTAINS:
        name = str(_get(item, "name", "productName", "product_name"))
        if not any(w in name for w in ONLY_PRODUCT_NAME_CONTAINS):
            return False
    return True


def field_pairs(item):
    """يرجّع خانات العميل كـ [(اسم الخانة, القيمة)] أيًا كان شكلها في البيانات."""
    raw = None
    for k in FIELD_KEYS:
        if item.get(k) not in (None, "", [], {}):
            raw = item[k]
            break
    pairs = []
    if isinstance(raw, dict):
        pairs = [(str(k), v) for k, v in raw.items()]
    elif isinstance(raw, list):
        for f in raw:
            if isinstance(f, dict):
                name = _get(f, "label", "name", "title", "field", "key")
                value = _get(f, "value", "answer", "text", "content")
                pairs.append((str(name), value))
            else:
                pairs.append(("", f))
    elif raw not in (None, ""):
        pairs = [("", raw)]
    if ONLY_FIELDS_CONTAINS:
        pairs = [p for p in pairs if any(w in p[0] for w in ONLY_FIELDS_CONTAINS)]
    return pairs


def format_order(order):
    customer = order.get("customer") or {}
    values = {
        "order_number": _get(order, "number", "id"),
        "customer_name": _get(customer, "name"),
        "customer_email": _get(customer, "email"),
        "customer_phone": _get(customer, "phone"),
    }
    items = [i for i in (order.get("items") or []) if product_wanted(i)]
    if not items:
        return None

    lines = []
    for key in SHOW:
        if key in ("product_name", "customer_fields"):
            continue
        lines.append(f"{LABELS[key]}: {values[key]}")

    for item in items:
        if "product_name" in SHOW:
            name = _get(item, "name", "productName", "product_name")
            qty = item.get("quantity", 1)
            lines.append(f"{LABELS['product_name']}: {name}" + (f" (x{qty})" if qty and qty != 1 else ""))
        if "customer_fields" in SHOW:
            pairs = field_pairs(item)
            if not pairs:
                lines.append("⚠ مفيش بيانات عميل متسجلة للمنتج ده في البيانات اللي وصلت")
            for label, value in pairs:
                lines.append(f"{label}: {value}" if label else str(value))
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(description="سحب بيانات الطلبات قيد المراجعة")
    ap.add_argument("--json", help="ملف JSON فيه الطلبات بدل الـ API")
    ap.add_argument("--all", action="store_true", help="اعرض كل الطلبات اللي في الملف من غير فلترة قيد المراجعة")
    args = ap.parse_args()

    orders = load_from_json(args.json) if args.json else load_from_api()
    if args.json and not args.all:
        orders = [o for o in orders if is_pending(o)]

    blocks = [b for b in (format_order(o) for o in orders) if b]
    if not blocks:
        print("مفيش طلبات قيد المراجعة.")
        return
    text = ("\n" + SEPARATOR + "\n").join(blocks) + "\n" + SEPARATOR + "\n"
    text += f"\nعدد الطلبات: {len(blocks)}\n"

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    print(text)
    if OUTPUT_FILE:
        with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"اتحفظت في: {os.path.abspath(OUTPUT_FILE)}")


if __name__ == "__main__":
    main()
