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
    python pending_orders.py                         (من الـ MCP بتاع المتجر مباشرة)

أول مرة هيفتحلك المتصفح تسجّل دخول المتجر وتوافق، وبعد كده بيفتكرك.

النتيجة بتتطبع على الشاشة وبتتحفظ في ملف (OUTPUT_FILE).

كل حاجة تحب تغيّرها موجودة في جزء "الإعدادات" تحت.
"""

import argparse
import base64
import hashlib
import http.server
import json
import os
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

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

# ---------------- إعدادات الاتصال بالـ MCP ----------------
MCP_URL = "https://terra-stores.com/mcp"
# الصلاحيات اللي السكربت بيطلبها (قراءة بس، مبيعدّلش حاجة في المتجر)
MCP_SCOPES = "orders:read products:read customers:read inventory:read"
# الملف اللي بيتحفظ فيه تسجيل الدخول عشان متسجلش كل مرة
TOKEN_FILE = os.path.join(os.path.expanduser("~"), ".terra_mcp_token.json")
# البورت اللي المتصفح بيرجع عليه بعد تسجيل الدخول
LOGIN_PORT = 8765
# عدد الطلبات الأخيرة اللي بيدوّر فيها (أقصى حاجة 50)
RECENT_ORDERS_LIMIT = 50

# ---------------- إعدادات الداش بورد ----------------
# الـ MCP مش بيرجّع اللي العميل كتبه، فالسكربت بيقراه من صفحة الطلب في الداش بورد.
# خليها False لو مش عايز السكربت يفتح الداش بورد.
READ_FIELDS_FROM_DASHBOARD = True
DASHBOARD_ORDER_URL = "https://terra-stores.com/dashboard/orders/{number}"
DASHBOARD_SECTION_TITLE = "تفاصيل اختارها العميل"
# سطور في القسم ده مش بيانات عميل، فبيتجاهلها
DASHBOARD_IGNORE_LINES = ["فعّل المنتج", "فعل المنتج"]
# فولدر بيتحفظ فيه تسجيل دخولك للداش بورد عشان متسجلش كل مرة
BROWSER_PROFILE_DIR = os.path.join(os.path.expanduser("~"), ".terra_dashboard_browser")
# True = كروم يشتغل مخفي. خليها False لو الموقع رفض أو لو أول مرة
HEADLESS_BROWSER = False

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


# ------------------------------------------------------------
#  تسجيل الدخول للـ MCP (OAuth) — بيحصل مرة واحدة من المتصفح
# ------------------------------------------------------------

def _http(method, url, data=None, headers=None, form=False):
    headers = dict(headers or {})
    body = None
    if data is not None:
        if form:
            body = urllib.parse.urlencode(data).encode()
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        else:
            body = json.dumps(data).encode()
            headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, dict(r.headers), r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode("utf-8", "replace")


def _oauth_meta():
    base = MCP_URL.split("/mcp")[0]
    _, _, txt = _http("GET", base + "/.well-known/oauth-protected-resource")
    issuer = json.loads(txt)["authorization_servers"][0]
    _, _, txt = _http("GET", issuer.rstrip("/") + "/.well-known/oauth-authorization-server")
    return json.loads(txt)


def _save_token(tok):
    tok["saved_at"] = time.time()
    with open(TOKEN_FILE, "w", encoding="utf-8") as f:
        json.dump(tok, f)
    try:
        os.chmod(TOKEN_FILE, 0o600)
    except OSError:
        pass


def login():
    """يفتح المتصفح تسجّل دخول المتجر، ويحفظ التوكن."""
    meta = _oauth_meta()
    redirect = f"http://127.0.0.1:{LOGIN_PORT}/callback"
    code, _, txt = _http("POST", meta["registration_endpoint"], {
        "client_name": "Pending orders script",
        "redirect_uris": [redirect],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
        "scope": MCP_SCOPES,
    })
    if code >= 300:
        sys.exit(f"فشل تسجيل السكربت عند المتجر ({code}): {txt}")
    client_id = json.loads(txt)["client_id"]

    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode()
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    auth_url = meta["authorization_endpoint"] + "?" + urllib.parse.urlencode({
        "response_type": "code", "client_id": client_id, "redirect_uri": redirect,
        "scope": MCP_SCOPES, "state": state, "code_challenge": challenge,
        "code_challenge_method": "S256", "resource": MCP_URL,
    })

    result = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            result.update({k: v[0] for k, v in q.items()})
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write("<h2>تم تسجيل الدخول، ارجع للسكربت.</h2>".encode())

        def log_message(self, *a):
            pass

    server = http.server.HTTPServer(("127.0.0.1", LOGIN_PORT), Handler)
    print("افتح الرابط ده وسجّل دخول المتجر ووافق (لو المتصفح مفتحش لوحده):\n" + auth_url)
    webbrowser.open(auth_url)
    while "code" not in result and "error" not in result:
        server.handle_request()
    server.server_close()
    if result.get("state") != state or "code" not in result:
        sys.exit(f"تسجيل الدخول فشل: {result.get('error_description') or result.get('error') or result}")

    code, _, txt = _http("POST", meta["token_endpoint"], {
        "grant_type": "authorization_code", "code": result["code"],
        "redirect_uri": redirect, "client_id": client_id,
        "code_verifier": verifier, "resource": MCP_URL,
    }, form=True)
    if code >= 300:
        sys.exit(f"فشل استلام التوكن ({code}): {txt}")
    tok = json.loads(txt)
    tok["client_id"] = client_id
    _save_token(tok)
    print("تم تسجيل الدخول واتحفظ.")
    return tok


def _refresh(tok):
    if not tok.get("refresh_token"):
        return None
    meta = _oauth_meta()
    code, _, txt = _http("POST", meta["token_endpoint"], {
        "grant_type": "refresh_token", "refresh_token": tok["refresh_token"],
        "client_id": tok["client_id"], "resource": MCP_URL,
    }, form=True)
    if code >= 300:
        return None
    new = json.loads(txt)
    new["client_id"] = tok["client_id"]
    new.setdefault("refresh_token", tok["refresh_token"])
    _save_token(new)
    return new


def get_token():
    if not os.path.exists(TOKEN_FILE):
        return login()
    with open(TOKEN_FILE, encoding="utf-8") as f:
        tok = json.load(f)
    expires = tok.get("saved_at", 0) + tok.get("expires_in", 10 ** 9) - 60
    if time.time() > expires:
        tok = _refresh(tok) or login()
    return tok


# ------------------------------------------------------------
#  الكلام مع الـ MCP
# ------------------------------------------------------------

class MCP:
    def __init__(self):
        self.tok = get_token()
        self.session = None
        self.next_id = 1
        self._rpc("initialize", {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "pending-orders-script", "version": "1.0"},
        })
        self._rpc("notifications/initialized", None, notify=True)

    def _rpc(self, method, params, notify=False, retried=False):
        msg = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            msg["params"] = params
        if not notify:
            msg["id"] = self.next_id
            self.next_id += 1
        headers = {
            "Authorization": f"Bearer {self.tok['access_token']}",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": "2025-06-18",
        }
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        code, resp_headers, txt = _http("POST", MCP_URL, msg, headers)
        if code == 401 and not retried:
            self.tok = _refresh(self.tok) or login()
            return self._rpc(method, params, notify, retried=True)
        if code >= 300:
            sys.exit(f"الـ MCP رجّع خطأ ({code}): {txt[:500]}")
        sid = {k.lower(): v for k, v in resp_headers.items()}.get("mcp-session-id")
        if sid:
            self.session = sid
        if notify or not txt.strip():
            return None
        # الرد ممكن يبقى JSON عادي أو SSE (سطور data:)
        if txt.lstrip().startswith("{"):
            reply = json.loads(txt)
        else:
            reply = None
            for line in txt.splitlines():
                if line.startswith("data:"):
                    obj = json.loads(line[5:].strip())
                    if obj.get("id") == msg["id"]:
                        reply = obj
        if not reply:
            sys.exit(f"رد مش مفهوم من الـ MCP: {txt[:300]}")
        if "error" in reply:
            sys.exit(f"خطأ من الـ MCP: {reply['error']}")
        return reply.get("result")

    def call(self, tool, args):
        res = self._rpc("tools/call", {"name": tool, "arguments": args}) or {}
        if res.get("structuredContent"):
            data = res["structuredContent"]
        else:
            text = "".join(c.get("text", "") for c in res.get("content", []) if c.get("type") == "text")
            if res.get("isError"):
                sys.exit(f"أداة {tool} رجّعت خطأ: {text}")
            data = json.loads(text) if text.strip().startswith(("{", "[")) else text
        return data.get("data", data) if isinstance(data, dict) else data


def load_from_mcp():
    mcp = MCP()
    recent = mcp.call("list_recent_orders", {"limit": RECENT_ORDERS_LIMIT})
    if isinstance(recent, dict):
        recent = _get(recent, "orders", "items", default=[])
    orders, product_cache = [], {}
    for o in recent:
        if not is_pending(o):
            continue
        detail = mcp.call("get_order", {"order": str(_get(o, "number", "id"))})
        order = detail.get("order", detail) if isinstance(detail, dict) else o
        # لو الطلب مرجّعش قيم الخانات، نجيب أسماء الخانات المطلوبة من صفحة المنتج
        for item in order.get("items") or []:
            pid = item.get("id")
            if pid and not any(item.get(k) for k in FIELD_KEYS):
                if pid not in product_cache:
                    try:
                        product_cache[pid] = mcp.call("get_product", {"productId": int(pid)}) or {}
                    except (SystemExit, ValueError):
                        product_cache[pid] = {}
                item["_required_fields"] = product_cache[pid].get("customerFields") or []
        orders.append(order)
    return orders


# ------------------------------------------------------------
#  قراءة "تفاصيل اختارها العميل" من صفحة الطلب في الداش بورد
#  (بيفتح كروم بحسابك إنت، زي ما بتفتح الصفحة بإيدك بالظبط)
# ------------------------------------------------------------

_SECTION_JS = r"""
(title) => {
  const all = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,div,span,p,strong'));
  const head = all.find(e => e.childElementCount === 0 && e.textContent.trim() === title);
  if (!head) return null;
  let box = head;
  for (let i = 0; i < 6 && box.parentElement; i++) {
    box = box.parentElement;
    const lines = box.innerText.split('\n').filter(s => s.trim());
    if (lines.length >= 4) break;
  }
  const btns = Array.from(box.querySelectorAll('button,svg'));
  const prev = btns.map(b => b.style.display);
  btns.forEach(b => b.style.display = 'none');
  const text = box.innerText;
  btns.forEach((b, i) => b.style.display = prev[i]);
  return text;
}
"""


def _norm(s):
    return " ".join(str(s).split())


def parse_dashboard_section(text, items):
    """يحوّل نص قسم "تفاصيل اختارها العميل" لخانات لكل منتج."""
    lines = [_norm(l) for l in text.split("\n") if l.strip()]
    if lines and lines[0] == DASHBOARD_SECTION_TITLE:
        lines = lines[1:]
    lines = [l for l in lines if not any(l.startswith(w) for w in DASHBOARD_IGNORE_LINES)]

    names = {_norm(_get(i, "name", "productName", "product_name")): i for i in items}
    current = items[0] if len(items) == 1 else None
    i = 0
    while i < len(lines):
        line = lines[i]
        if line in names:
            current = names[line]
            i += 1
            continue
        if current is None:
            i += 1
            continue
        labels = [_norm(x) for x in current.get("_required_fields") or []]
        next_is_label = i + 1 < len(lines) and (lines[i + 1] in labels or lines[i + 1] in names)
        if (line in labels or not labels) and i + 1 < len(lines) and not next_is_label:
            current.setdefault("customerFields", []).append({"label": line, "value": lines[i + 1]})
            i += 2
        else:
            i += 1


def fill_fields_from_dashboard(orders):
    todo = [o for o in orders
            if any(not any(it.get(k) for k in FIELD_KEYS) for it in o.get("items") or [])]
    if not todo:
        return
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("⚠ عشان أقرا بيانات العملاء من الداش بورد لازم تسطّب Playwright مرة واحدة:\n"
              "   pip install playwright\n   python -m playwright install chromium")
        return

    with sync_playwright() as p:
        kwargs = dict(user_data_dir=BROWSER_PROFILE_DIR, headless=HEADLESS_BROWSER)
        try:
            ctx = p.chromium.launch_persistent_context(channel="chrome", **kwargs)
        except Exception:
            ctx = p.chromium.launch_persistent_context(**kwargs)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            for order in todo:
                number = _get(order, "number", "id")
                url = DASHBOARD_ORDER_URL.format(number=number)
                page.goto(url, wait_until="domcontentloaded")
                if "/dashboard/orders" not in page.url:
                    print("سجّل دخول المتجر في نافذة كروم اللي اتفتحت... (مستنيك لحد 5 دقايق)")
                    page.wait_for_url("**/dashboard/**", timeout=300_000)
                    page.goto(url, wait_until="domcontentloaded")
                try:
                    page.get_by_text(DASHBOARD_SECTION_TITLE, exact=True).first.wait_for(timeout=20_000)
                except Exception:
                    print(f"⚠ الطلب {number}: مش لاقي قسم \"{DASHBOARD_SECTION_TITLE}\" في صفحته")
                    continue
                text = page.evaluate(_SECTION_JS, DASHBOARD_SECTION_TITLE)
                if text:
                    parse_dashboard_section(text, order.get("items") or [])
        finally:
            ctx.close()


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
                required = item.get("_required_fields") or []
                if required:
                    lines.append("⚠ الـ MCP مرجّعش اللي العميل كتبه. الخانات المطلوبة في المنتج: " + "، ".join(required))
                else:
                    lines.append("⚠ مفيش بيانات عميل متسجلة للمنتج ده في البيانات اللي وصلت")
            for label, value in pairs:
                lines.append(f"{label}: {value}" if label else str(value))
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(description="سحب بيانات الطلبات قيد المراجعة")
    ap.add_argument("--json", help="ملف JSON فيه الطلبات بدل الـ API")
    ap.add_argument("--login", action="store_true", help="سجّل دخول المتجر من جديد")
    ap.add_argument("--all", action="store_true", help="اعرض كل الطلبات اللي في الملف من غير فلترة قيد المراجعة")
    args = ap.parse_args()

    if args.login:
        login()
    orders = load_from_json(args.json) if args.json else load_from_mcp()
    if not args.json and READ_FIELDS_FROM_DASHBOARD:
        orders = [o for o in orders if is_pending(o)]
        fill_fields_from_dashboard(orders)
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
