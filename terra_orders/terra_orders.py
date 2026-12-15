# -*- coding: utf-8 -*-
"""
داش بورد طلبات تيرا قيد المراجعة
================================

شغّل run.bat (أو: python terra_orders.py) وهيفتحلك داش بورد في المتصفح.
اضغط "تحديث الطلبات" والسكربت يفتح داش بورد إدارة المتجر في كروم،
يعدّي على الطلبات، ويعرض كل طلب لسه متسلّمش: رقم الطلب، بيانات العميل،
اسم المنتج، والبيانات اللي اختارها العميل كاملة.

أول مرة هتتفتح نافذة كروم: سجّل دخول الداش بورد فيها، والسكربت يكمّل لوحده.
كل حاجة السكربت بيحفظها بتبقى جوه نفس الفولدر بتاعه.
"""

import json
import os
import re
import shutil
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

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

# حالات الطلبات اللي بتختارها من الداش بورد (بتتحفظ عندك ومبتتمسحش مع التحديث).
# تقدر تزوّد حالة أو تغيّر اسمها أو لونها. "subscription": True = تظهر معاها
# خانة نوع الاشتراك وتاريخ انتهائه.
# متغيّرش "key" لحالة مستخدمة، عشان الطلبات اللي متسجلة عليها متضيعش.
ORDER_STATUSES = [
    {"key": "need_account", "label": "يحتاج إلى إنشاء حساب في شاهد", "color": "#3b82f6"},
    {"key": "wrong_password", "label": "كلمة مرور غير صحيحة", "color": "#e5484d"},
    {"key": "has_subscription", "label": "عليه اشتراك", "color": "#22c55e", "subscription": True},
    {"key": "need_subscription", "label": "يحتاج إلى اشتراك", "color": "#f5a524"},
]

# الشيفتات بتوقيت مصر: (اسم الشيفت, من, إلى) بنظام 24 ساعة.
# الشيفت اللي بيعدّي نص الليل (زي 23:00 لـ 05:00) بيتحسب صح.
SHIFTS = [
    ("عبد الرحمن", "23:00", "05:00"),
    ("يمني", "05:00", "13:00"),
    ("عمر", "13:00", "19:00"),
    ("رحمه", "19:00", "23:00"),
]
SHIFTS_TIMEZONE = "Africa/Cairo"

# اقتراحات لنوع الاشتراك (تقدر تكتب أي نوع تاني بإيدك)
SUBSCRIPTION_TYPES = ["شاهد VIP", "شاهد VIP مسلسلات", "شاهد VIP رياضة", "شاهد VIP | BigTime"]

# كل ملفات السكربت بتتحفظ جوه فولدره
HERE = os.path.dirname(os.path.abspath(__file__))
RESULTS_FILE = os.path.join(HERE, "results.json")
STATUSES_FILE = os.path.join(HERE, "statuses.json")
ORDER_TIMES_FILE = os.path.join(HERE, "order_times.json")
BROWSER_PROFILE_DIR = os.path.join(HERE, "browser_login")
DASHBOARD_HTML = os.path.join(HERE, "dashboard.html")
# البورت اللي الداش بورد بيشتغل عليه: http://127.0.0.1:8770
PORT = 8770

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
    set_status("login", "سجّل دخول الداش بورد في نافذة كروم اللي اتفتحت (مستنيك لحد 5 دقايق)")
    page.wait_for_url(lambda u: "/dashboard" in u and "login" not in u.lower(), timeout=300_000)
    page.goto(url, wait_until="domcontentloaded")


_ISO = r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))"


def find_created_at(page, number):
    """بيدوّر على وقت إنشاء الطلب جوه الصفحة. بيرجّع ISO أو None."""
    try:
        html = page.content()
    except Exception:
        return None
    # 1) عناصر <time datetime="...">
    m = re.search(r'<time[^>]*datetime="' + _ISO, html)
    cands = []
    # 2) بيانات الصفحة نفسها: "createdAt":"2026-12-15T15:51:38.587Z" (ممكن تكون متعمل لها escape)
    for m2 in re.finditer(r'\\?"(?:createdAt|created_at|orderDate|placedAt)\\?"\s*:\s*\\?"' + _ISO, html):
        cands.append((m2.start(), m2.group(1)))
    if cands:
        # الأقرب لرقم الطلب (عشان منخدش وقت طلب قديم للعميل)
        spots = [x.start() for x in re.finditer(re.escape(str(number)), html)] or [0]
        return min(cands, key=lambda c: min(abs(c[0] - sp) for sp in spots))[1]
    return m.group(1) if m else None


def read_order(page, number):
    url = ORDER_PAGE_URL.format(number=number)
    page.goto(url, wait_until="domcontentloaded")
    ensure_logged_in(page, url)
    try:
        page.get_by_text("العميل", exact=True).first.wait_for(timeout=20_000)
        page.wait_for_timeout(800)
    except Exception:
        STATE["warnings"].append(f"الطلب {number}: الصفحة مفتحتش صح")
        return None
    body = page.evaluate("document.body.innerText")
    return {
        "number": number,
        "created_at": find_created_at(page, number),
        "pending": PENDING_MARKER in body,
        "customer": read_customer(page),
        "products": read_fields(page) if FIELDS_TITLE in body else [],
    }


def order_text(o):
    """نص الطلب في عمود واحد (ده اللي بيتنسخ بزرار "نسخ الطلب")."""
    lines = []
    for key in SHOW:
        if key == "order_number":
            lines.append(f"رقم الطلب: {o['number']}")
        elif key == "customer":
            lines += [f"{t}: {v}" for t, v in o["customer"]]
    for p in o["products"]:
        if "product_name" in SHOW:
            lines.append(f"المنتج: {p['name']}")
        if "customer_fields" in SHOW:
            lines += [f"{k}: {v}" if k else v for k, v in p["fields"]]
    return "\n".join(lines)


def apply_filters(o):
    products = [{"name": n, "fields": f} for n, f in o["products"]]
    if ONLY_PRODUCT_NAME_CONTAINS:
        products = [p for p in products if any(w in p["name"] for w in ONLY_PRODUCT_NAME_CONTAINS)]
        if not products:
            return None
    if ONLY_FIELDS_CONTAINS:
        for p in products:
            p["fields"] = [f for f in p["fields"] if any(w in f[0] for w in ONLY_FIELDS_CONTAINS)]
    o = dict(o, products=products)
    o["text"] = order_text(o)
    o["url"] = ORDER_PAGE_URL.format(number=o["number"])
    return o


# ------------------------------------------------------------
#  حالة الداش بورد
# ------------------------------------------------------------

STATE = {
    "status": "idle",       # idle / running / login / done / error
    "message": "",
    "orders": [],
    "warnings": [],
    "updated_at": None,
    "separator": SEPARATOR,
    "statuses": {},         # رقم الطلب -> {status, sub_type, sub_end, note, updated_at}
    "status_options": ORDER_STATUSES,
    "subscription_types": SUBSCRIPTION_TYPES,
    "shifts": [{"name": n, "from": a, "to": b} for n, a, b in SHIFTS],
    "timezone": SHIFTS_TIMEZONE,
    "order_times": {},      # رقم الطلب -> وقت انت حددته بإيدك (بتوقيت مصر)
}
LOCK = threading.Lock()


def set_status(status, message=""):
    STATE["status"], STATE["message"] = status, message


def load_saved():
    if os.path.exists(RESULTS_FILE):
        try:
            with open(RESULTS_FILE, encoding="utf-8") as f:
                saved = json.load(f)
            STATE["orders"] = saved.get("orders", [])
            STATE["updated_at"] = saved.get("updated_at")
        except (OSError, ValueError):
            pass
    if os.path.exists(ORDER_TIMES_FILE):
        try:
            with open(ORDER_TIMES_FILE, encoding="utf-8") as f:
                STATE["order_times"] = json.load(f)
        except (OSError, ValueError):
            pass
    if os.path.exists(STATUSES_FILE):
        try:
            with open(STATUSES_FILE, encoding="utf-8") as f:
                STATE["statuses"] = json.load(f)
        except (OSError, ValueError):
            pass


def save_results():
    with open(RESULTS_FILE, "w", encoding="utf-8") as f:
        json.dump({"orders": STATE["orders"], "updated_at": STATE["updated_at"]}, f, ensure_ascii=False)


def save_order_times():
    tmp = ORDER_TIMES_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(STATE["order_times"], f, ensure_ascii=False, indent=1)
    os.replace(tmp, ORDER_TIMES_FILE)


def save_statuses():
    tmp = STATUSES_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(STATE["statuses"], f, ensure_ascii=False, indent=1)
    os.replace(tmp, STATUSES_FILE)


def scrape(numbers=None):
    """بيفتح كروم ويقرا الطلبات. بيشتغل في الخلفية لما تدوس "تحديث"."""
    STATE["warnings"] = []
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        set_status("error", "Playwright مش متسطّب. اقفل وشغّل run.bat تاني.")
        return
    try:
        set_status("running", "بفتح كروم...")
        with sync_playwright() as p:
            kw = dict(user_data_dir=BROWSER_PROFILE_DIR, headless=HEADLESS, no_viewport=True)
            try:
                ctx = p.chromium.launch_persistent_context(channel="chrome", **kw)
            except Exception:
                try:
                    ctx = p.chromium.launch_persistent_context(**kw)
                except Exception:
                    set_status("error", "مش لاقي جوجل كروم على الجهاز. سطّبه وجرّب تاني.")
                    return
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            try:
                if not numbers:
                    set_status("running", "بجيب أرقام الطلبات...")
                    numbers = find_order_numbers(page)
                if not numbers:
                    set_status("error", "مش لاقي طلبات في صفحة الطلبات. اكتب أرقام الطلبات في الخانة وجرّب.")
                    return
                found = []
                for i, n in enumerate(numbers, 1):
                    set_status("running", f"بقرا طلب {n} ({i} من {len(numbers)})")
                    o = read_order(page, n)
                    if o and (o["pending"] or STATE.get("_manual")):
                        o = apply_filters(o)
                        if o:
                            found.append(o)
            finally:
                ctx.close()
        # الطلبات اللي ليها حالة متسجلة بتفضل ظاهرة حتى لو مبقتش قيد المراجعة
        found_nums = {str(o["number"]) for o in found}
        kept = [dict(o, kept=True) for o in STATE["orders"]
                if str(o["number"]) in STATE["statuses"] and str(o["number"]) not in found_nums]
        for o in found:
            o.pop("kept", None)
        STATE["orders"] = found + kept
        STATE["updated_at"] = time.strftime("%Y-%m-%d %H:%M")
        save_results()
        set_status("done", f"خلصت: {len(found)} طلب قيد المراجعة")
    except Exception as e:  # أي خطأ يظهر في الداش بورد بدل ما السكربت يقع
        set_status("error", f"حصل خطأ: {e}")


# ------------------------------------------------------------
#  السيرفر المحلي اللي بيعرض الداش بورد
# ------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/" or self.path.startswith("/?"):
            with open(DASHBOARD_HTML, encoding="utf-8") as f:
                self._send(200, f.read(), "text/html; charset=utf-8")
        elif self.path == "/api/state":
            self._send(200, json.dumps({k: v for k, v in STATE.items() if not k.startswith("_")},
                                       ensure_ascii=False))
        else:
            self._send(404, "{}")

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length) or b"{}") if length else {}
        if self.path == "/api/refresh":
            with LOCK:
                if STATE["status"] in ("running", "login"):
                    return self._send(409, json.dumps({"error": "busy"}))
                numbers = [n for n in re.findall(r"\d{3,}", str(body.get("orders", "")))]
                STATE["_manual"] = bool(numbers)
                set_status("running", "ببدأ...")
                threading.Thread(target=scrape, args=(numbers or None,), daemon=True).start()
            self._send(200, "{}")
        elif self.path == "/api/status":
            num = str(body.get("number", "")).strip()
            if not num:
                return self._send(400, "{}")
            keys = {s["key"] for s in ORDER_STATUSES}
            st = body.get("status") or ""
            with LOCK:
                if st not in keys:
                    STATE["statuses"].pop(num, None)      # مسح الحالة
                else:
                    STATE["statuses"][num] = {
                        "status": st,
                        "sub_type": str(body.get("sub_type", ""))[:100],
                        "sub_end": str(body.get("sub_end", ""))[:20],
                        "note": str(body.get("note", ""))[:500],
                        "updated_at": time.strftime("%Y-%m-%d %H:%M"),
                    }
                save_statuses()
            self._send(200, "{}")
        elif self.path == "/api/order_time":
            num = str(body.get("number", "")).strip()
            local = str(body.get("local", "")).strip()
            if not num or (local and not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", local)):
                return self._send(400, "{}")
            with LOCK:
                if local:
                    STATE["order_times"][num] = local
                else:
                    STATE["order_times"].pop(num, None)
                save_order_times()
            self._send(200, "{}")
        elif self.path == "/api/remove":
            num = str(body.get("number", "")).strip()
            with LOCK:
                STATE["orders"] = [o for o in STATE["orders"] if str(o["number"]) != num]
                STATE["statuses"].pop(num, None)
                save_results()
                save_statuses()
            self._send(200, "{}")
        elif self.path == "/api/reset":
            if STATE["status"] in ("running", "login"):
                return self._send(409, json.dumps({"error": "busy"}))
            shutil.rmtree(BROWSER_PROFILE_DIR, ignore_errors=True)
            set_status("idle", "اتمسح تسجيل الدخول. اضغط تحديث وسجّل دخول من جديد.")
            self._send(200, "{}")
        else:
            self._send(404, "{}")

    def log_message(self, *a):
        pass


def main():
    load_saved()
    url = f"http://127.0.0.1:{PORT}"
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        print(f"Dashboard is already running. Opening {url}")
        webbrowser.open(url)
        return
    print("Terra orders dashboard is running:")
    print("   " + url)
    print("Keep this window open while you use the dashboard. Close it to stop.")
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
