# -*- coding: utf-8 -*-
"""
طلبات تيرا قيد المراجعة
========================

بيفتح داش بورد إدارة المتجر في كروم، ويعدّي على الطلبات، ويطلّع كل طلب
لسه متسلّمش في عمود واحد:

    رقم الطلب
    بيانات العميل
    اسم المنتج
    البيانات اللي اختارها العميل (كاملة)
    ----------------------------------------

التشغيل:
    python terra_orders.py                 يدوّر على الطلبات قيد المراجعة لوحده
    python terra_orders.py 220584 220571   طلبات معينة بالرقم
    python terra_orders.py --reset         يمسح تسجيل الدخول ويبدأ من الأول

أول مرة هتتفتح نافذة كروم: سجّل دخول الداش بورد فيها، والسكربت يكمّل لوحده.
كل حاجة السكربت بيحفظها بتبقى جوه نفس الفولدر بتاعه.
"""

import argparse
import os
import re
import shutil
import sys

# ============================================================
#                        الإعدادات
#        (عدّل هنا بس، ومتلمسش باقي الكود لو مش محتاج)
# ============================================================

# رابط صفحة الطلبات في الداش بورد.
# لو الصفحة فيها فلتر "قيد المراجعة"، اختاره وانسخ الرابط وحطه هنا.
ORDERS_LIST_URL = "https://terra-stores.com/dashboard/orders"

# رابط صفحة الطلب الواحد
ORDER_PAGE_URL = "https://terra-stores.com/dashboard/orders/{number}"

# كام طلب من الأحدث يعدّي عليهم
MAX_ORDERS_TO_CHECK = 30

# الطلب يتحسب "قيد المراجعة" لو صفحته فيها الجملة دي
PENDING_MARKER = "لم يتم تسليم أكواد بعد"

# عنوان القسم اللي فيه اختيارات العميل
FIELDS_TITLE = "تفاصيل اختارها العميل"

# سطور في القسم ده مش بيانات عميل، فبيتجاهلها
IGNORE_LINES_STARTING_WITH = ["فعّل المنتج", "فعل المنتج"]

# بيانات العميل اللي بتتقري من كارت "العميل": (الكلمة في الصفحة, العنوان في النتيجة)
CUSTOMER_LABELS = [
    ("الاسم", "اسم العميل"),
    ("البريد", "إيميل العميل"),
    ("الجوال", "جوال العميل"),
]

# إيه اللي يظهر لكل طلب وبأي ترتيب. امسح أي سطر مش عايزه.
SHOW = [
    "order_number",     # رقم الطلب
    "customer",         # بيانات العميل
    "product_name",     # اسم المنتج
    "customer_fields",  # البيانات اللي اختارها العميل
]

# لو عايز منتجات معينة بس: كلمة من اسم المنتج، مثلًا ["شاهد"]. فاضية = كله.
ONLY_PRODUCT_NAME_CONTAINS = []

# لو عايز خانات معينة بس من اختيارات العميل، مثلًا ["البريد"]. فاضية = كله.
ONLY_FIELDS_CONTAINS = []

# الخط اللي بين كل طلب والتاني
SEPARATOR = "-" * 40

# كل ملفات السكربت بتتحفظ جوه فولدره
HERE = os.path.dirname(os.path.abspath(__file__))
OUTPUT_FILE = os.path.join(HERE, "النتيجة.txt")
BROWSER_PROFILE_DIR = os.path.join(HERE, "browser_login")

# True = كروم يشتغل مخفي (جرّبه بعد أول مرة). False = تشوف النافذة.
HEADLESS = False

# ============================================================
#                     نهاية الإعدادات
# ============================================================


def norm(s):
    return " ".join(str(s).split())


# بيجيب نص عنصر من غير أزرار النسخ والأيقونات
_TEXT_WITHOUT_BUTTONS = r"""
(el) => {
  const hide = Array.from(el.querySelectorAll('button,svg'));
  const prev = hide.map(b => b.style.display);
  hide.forEach(b => b.style.display = 'none');
  const t = el.innerText;
  hide.forEach((b, i) => b.style.display = prev[i]);
  return t;
}
"""

# بيلاقي العنصر اللي نصه بالظبط = الكلمة، ويطلع لفوق لحد ما يلاقي "الصف" بتاعه
_FIND_BLOCK = r"""
([word, minLines]) => {
  const leaf = Array.from(document.querySelectorAll('body *'))
    .find(e => e.childElementCount === 0 && e.textContent.trim() === word);
  if (!leaf) return null;
  let box = leaf;
  for (let i = 0; i < 8 && box.parentElement; i++) {
    box = box.parentElement;
    const n = box.innerText.split('\n').filter(s => s.trim()).length;
    if (n >= minLines) break;
  }
  const hide = Array.from(box.querySelectorAll('button,svg'));
  const prev = hide.map(b => b.style.display);
  hide.forEach(b => b.style.display = 'none');
  const t = box.innerText;
  hide.forEach((b, i) => b.style.display = prev[i]);
  return t;
}
"""


# بيلاقي الكلمة (زي "الاسم") ويرجّع القيمة اللي جنبها في نفس الصف
_LABEL_VALUE = r"""
(word) => {
  const leaf = Array.from(document.querySelectorAll('body *'))
    .find(e => e.childElementCount === 0 && e.textContent.trim() === word);
  if (!leaf) return "";
  let box = leaf;
  for (let i = 0; i < 4 && box.parentElement; i++) {
    box = box.parentElement;
    const rest = box.textContent.replace(word, '').trim();
    if (rest) return rest;
  }
  return "";
}
"""


def read_customer(page):
    return [(title, norm(page.evaluate(_LABEL_VALUE, word) or "")) for word, title in CUSTOMER_LABELS]


def read_fields(page):
    """يرجّع [(اسم المنتج, [(الخانة, القيمة)...])...] من قسم اختيارات العميل."""
    text = page.evaluate(_FIND_BLOCK, [FIELDS_TITLE, 4]) or ""
    lines = [norm(l) for l in text.split("\n") if l.strip()]
    if lines and lines[0] == FIELDS_TITLE:
        lines = lines[1:]
    lines = [l for l in lines if not any(l.startswith(w) for w in IGNORE_LINES_STARTING_WITH)]
    if not lines:
        return []

    # اسم المنتج بيتكرر في الصفحة (في كارت المنتجات كمان)، والخانات لأ
    body = [norm(l) for l in page.evaluate("document.body.innerText").split("\n") if l.strip()]
    products, current = [], None
    i = 0
    while i < len(lines):
        line = lines[i]
        # أول سطر = اسم المنتج، وأي سطر متكرر في الصفحة = منتج جديد
        if current is None or body.count(line) >= 2:
            current = (line, [])
            products.append(current)
            i += 1
        elif i + 1 < len(lines):
            current[1].append((line, lines[i + 1]))
            i += 2
        else:
            current[1].append(("", line))
            i += 1
    return products


def find_order_numbers(page):
    page.goto(ORDERS_LIST_URL, wait_until="domcontentloaded")
    ensure_logged_in(page, ORDERS_LIST_URL)
    page.wait_for_timeout(3000)
    hrefs = page.eval_on_selector_all("a[href]", "els => els.map(e => e.getAttribute('href'))")
    nums = []
    for h in hrefs:
        m = re.search(r"/dashboard/orders/(\d+)", h or "")
        if m and m.group(1) not in nums:
            nums.append(m.group(1))
    if not nums:  # لو الصفوف مش لينكات، ندوّر على أرقام الطلبات في النص
        for m in re.finditer(r"#\s?(\d{4,})", page.evaluate("document.body.innerText")):
            if m.group(1) not in nums:
                nums.append(m.group(1))
    return nums[:MAX_ORDERS_TO_CHECK]


def ensure_logged_in(page, url):
    if "/dashboard" in page.url and "login" not in page.url.lower():
        return
    print("سجّل دخول الداش بورد في نافذة كروم اللي اتفتحت... (مستنيك لحد 5 دقايق)")
    page.wait_for_url(lambda u: "/dashboard" in u and "login" not in u.lower(), timeout=300_000)
    page.goto(url, wait_until="domcontentloaded")


def read_order(page, number):
    url = ORDER_PAGE_URL.format(number=number)
    page.goto(url, wait_until="domcontentloaded")
    ensure_logged_in(page, url)
    try:
        page.get_by_text("العميل", exact=True).first.wait_for(timeout=20_000)
        page.wait_for_timeout(800)
    except Exception:
        print(f"⚠ الطلب {number}: الصفحة مفتحتش صح")
        return None
    body = page.evaluate("document.body.innerText")
    return {
        "number": number,
        "pending": PENDING_MARKER in body,
        "customer": read_customer(page),
        "products": read_fields(page) if FIELDS_TITLE in body else [],
    }


def format_order(o):
    products = o["products"]
    if ONLY_PRODUCT_NAME_CONTAINS:
        products = [p for p in products if any(w in p[0] for w in ONLY_PRODUCT_NAME_CONTAINS)]
        if not products:
            return None
    lines = []
    for key in SHOW:
        if key == "order_number":
            lines.append(f"رقم الطلب: {o['number']}")
        elif key == "customer":
            lines += [f"{t}: {v}" for t, v in o["customer"]]
    for name, fields in products:
        if "product_name" in SHOW:
            lines.append(f"المنتج: {name}")
        if "customer_fields" in SHOW:
            if ONLY_FIELDS_CONTAINS:
                fields = [f for f in fields if any(w in f[0] for w in ONLY_FIELDS_CONTAINS)]
            lines += [f"{k}: {v}" if k else v for k, v in fields]
    if not products:
        lines.append("⚠ الطلب ده مفيهوش اختيارات عميل")
    return "\n".join(lines)


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="طلبات تيرا قيد المراجعة")
    ap.add_argument("orders", nargs="*", help="أرقام طلبات معينة (اختياري)")
    ap.add_argument("--reset", action="store_true", help="امسح تسجيل الدخول وابدأ من الأول")
    args = ap.parse_args()

    if args.reset and os.path.isdir(BROWSER_PROFILE_DIR):
        shutil.rmtree(BROWSER_PROFILE_DIR)
        print("اتمسح تسجيل الدخول القديم.")

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        sys.exit("لازم تسطّب Playwright الأول:\n   python -m pip install playwright")

    with sync_playwright() as p:
        kw = dict(user_data_dir=BROWSER_PROFILE_DIR, headless=HEADLESS, no_viewport=True)
        try:
            ctx = p.chromium.launch_persistent_context(channel="chrome", **kw)
        except Exception:
            try:
                ctx = p.chromium.launch_persistent_context(**kw)
            except Exception:
                sys.exit("مش لاقي كروم. سطّب Google Chrome، أو شغّل:\n   python -m playwright install chromium")
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            numbers = args.orders or find_order_numbers(page)
            if not numbers:
                print("مش لاقي طلبات في صفحة الطلبات. جرّب تكتب أرقام الطلبات بنفسك.")
                return
            print(f"بعدّي على {len(numbers)} طلب...")
            results = []
            for n in numbers:
                o = read_order(page, n)
                if o and (args.orders or o["pending"]):
                    results.append(o)
                    print(f"  ✓ {n}")
        finally:
            ctx.close()

    blocks = [b for b in (format_order(o) for o in results) if b]
    if not blocks:
        print("مفيش طلبات قيد المراجعة.")
        return
    text = ("\n" + SEPARATOR + "\n").join(blocks) + "\n" + SEPARATOR + "\n"
    text += f"\nعدد الطلبات: {len(blocks)}\n"
    print("\n" + text)
    with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"اتحفظت في: {OUTPUT_FILE}")


if __name__ == "__main__":
    main()
