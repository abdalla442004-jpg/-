"""Stand-ins for the store, Google, TikTok and ChatGPT, so everything can be tried without
a real key. The replies have the shape of the real services; the shop, its
products and its numbers are invented.
"""

import base64
import hashlib
import http.client
import json
import random
import re
import threading
import time
import urllib.parse
from collections import defaultdict
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from terra_dashboard import util
from terra_dashboard.connectors import chatgpt, fx, ga4, google_ads, google_auth, search_console, store, tiktok_auth

STORE_KEY = "terra_live_test_0123456789abcdef"
PRODUCTS = [
    # name, price, weight, account cost, currency, customers
    ("اشتراك شاهد VIP شهر ملف خاص", 7.99, 46, 260, "EGP", 5),
    ("اشتراك شاهد VIP 3 شهور ملف خاص", 19.99, 12, 700, "EGP", 5),
    ("اشتراك شاهد VIP سنة ملف خاص", 59.99, 3, 2300, "EGP", 5),
    ("شاهد VIP شهر حساب كامل على إيميلك", 29, 5, 300, "EGP", 1),
    ("اشتراك OSN+ شهر", 9.99, 9, 330, "EGP", 4),
    ("اشتراك ديزني بلس شهر", 9.99, 6, 30, "SAR", 4),
    ("ستارزبلاي مشترك شهر", 7.45, 6, 100, "EGP", 4),
    ("اشتراك واتش إت شهر", 8, 4, 95, "EGP", 3),
    ("نور بلاي شهر", 7, 3, 9, "USD", 5),
    ("كانفا برو سنة", 10, 3, 11.5, "SAR", 1),
    ("اشتراك سمارترز", 20, 3, None, None, None),
    ("سيرفر هيدرا سنة", 60, 2, 38, "SAR", 1),
]
CAMPAIGNS = [
    # platform, id, name, daily EGP, share of orders, kind, on, platform overclaim
    ("tiktok", "1890000000000001", "مبيعات | بحث | السعودية", 420, 0.26, "WEB_CONVERSIONS", True, 1.25),
    ("tiktok", "1890000000000002", "مبيعات | فيديوهات البراند", 330, 0.17, "WEB_CONVERSIONS", True, 1.35),
    ("tiktok", "1890000000000003", "كتالوج | 3 منتجات", 140, 0.02, "WEB_CONVERSIONS", True, 1.6),
    ("tiktok", "1890000000000004", "زيارات المتجر", 210, 0.0, "TRAFFIC", False, 0),
    ("google", "21000000001", "Search | SA | Brand", 160, 0.07, "SEARCH", True, 0),
    ("google", "21000000002", "Performance Max | SA", 120, 0.05, "PERFORMANCE_MAX", True, 0),
]
SINGLES = ("فيديو السعر", "فيديو العميل بيجرّب", "كتالوج متحرك", "فيديو قديم")
SPENT, SOLD = (0.5, 0.25, 0.19, 0.06), (0.7, 0.3, 0, 0)  # how a campaign's day is shared among its four ads
TIKTOK_ACCOUNT, GOOGLE_ACCOUNT, MANAGER = "7580000000000000001", "1112223333", "9998887777"
SITE = "sc-domain:terra-stores.com"
SEARCHES = [
    # what was typed (empty when Google hides it), page, times shown a day, share that clicked, place
    ("تيرا ستور", "/", 42, 0.46, 1.2), ("terra store", "/", 18, 0.38, 1.6), ("اشتراك شاهد", "/products/shahid-vip", 130, 0.021, 9.4),
    ("شاهد vip شهر", "/products/shahid-vip", 64, 0.034, 7.8), ("اشتراك osn", "/products/osn", 38, 0.016, 12.5),
    ("ديزني بلس شهر", "/products/disney-plus", 21, 0.012, 17.3), ("نور بلاي", "/products/noor-play", 9, 0.05, 5.1),
    ("كانفا برو", "/products/canva-pro", 26, 0.002, 31.0), ("", "/", 34, 0.03, 14.0), ("", "/products/shahid-vip", 25, 0.02, 22.0),
]


class World:
    """An invented shop: orders, visits and ads that agree with each other."""

    def __init__(self, days=75, per_day=60, seed=11):
        self.random = random.Random(seed)
        self.today = util.today()
        self.products = [
            {"id": 100 + index, "name": name, "price": price, "status": "active", "currency": "SAR",
             "category": name.split()[1] if len(name.split()) > 1 else "", "stock": None}
            for index, (name, price, *_rest) in enumerate(PRODUCTS)
        ]
        self.orders, self.visits, self.transactions = [], [], []
        self.ads = {}
        self.state = {item[1]: "on" if item[6] else "off" for item in CAMPAIGNS}
        self.budget = {item[1]: item[3] * 1.2 for item in CAMPAIGNS if item[0] == "google"}
        self.whose = {item[1]: GOOGLE_ACCOUNT for item in CAMPAIGNS if item[0] == "google"}  # the account of each
        self.groups = {
            f"{item[1][:-1]}{number}": {
                "campaign": item[1], "name": f"مجموعة {number} | {item[2]}", "state": "on" if item[6] else "off",
                "budget": float(round(item[3] * 0.6 / 10) * 10),
            } for item in CAMPAIGNS if item[0] == "tiktok" for number in (int(item[1][-1]) * 10 + 1, int(item[1][-1]) * 10 + 2)
        }
        # Two ads in each group. The first of a campaign sells most, and the last two never sell.
        self.singles = {f"{group}{number}": {
            "campaign": item["campaign"], "group": group, "name": f"{SINGLES[(int(group[-1]) - 1) * 2 + number - 1]} | {item['name']}",
            "place": (int(group[-1]) - 1) * 2 + number - 1,
        } for group, item in self.groups.items() for number in (1, 2)}
        self.calls = []
        self.fail = {}
        # Whom the owner picks on Google's page for each service, and what that person can open there. The ads
        # can be open with several emails, and what each one opens is under "google".
        self.people = {service: f"{service}@example.com" for service in google_auth.SCOPES}
        self.opens = {
            "google": {"google@example.com": {GOOGLE_ACCOUNT: "إعلانات جوجل"}},
            "analytics": {"analytics@example.com": {"333": "الموقع", "444": "قديم"}},
            "search": {"search@example.com": {
                "https://old-shop.example/": "siteOwner", "https://terra-stores.com/": "siteOwner", SITE: "SITE_FULL_USER",
                "https://not-mine.example/": "siteUnverifiedUser"}},
        }
        self.google = {"codes": {}, "refresh": {}, "access": {}, "turn": 0}
        self.testing, self.ticked = True, True  # the project is unpublished, and the owner ticks what is asked
        self.searches = self._searches(random.Random(seed + 1), days)
        self.advertisers = {TIKTOK_ACCOUNT: "حساب الإعلانات"}
        self.tiktok = {"clients": {}, "codes": {}, "access": "", "refresh": "", "turn": 0, "session": 0}
        self.hold = 0  # seconds TikTok keeps a finished reply open
        # ChatGPT: who sits at its sign-in page, and what its models answer. `writes` gets the request and gives the
        # items of the answer, and `ends` replaces the end of the stream.
        self.gpt = {"owner": "owner@example.com", "allows": True, "clients": {}, "codes": {}, "access": {}, "refresh": {}, "turn": 0,
                    "models": [("demo-large", "Demo Large", "list"), ("demo-hidden", "Demo Hidden", "hide"), ("demo-small", "Demo Small", "list")],
                    "writes": thinking, "ends": None, "pace": 0, "asked": []}
        for back in range(days, -1, -1):
            self._day(self.today - timedelta(days=back), per_day * (1 + 0.35 * (days - back) / days))
        self.orders.reverse()

    def _day(self, day, level):
        rng = self.random
        iso = day.isoformat()
        ends_early = day == self.today
        level *= 1.25 if day.weekday() in (3, 4) else 1
        count = max(1, int(rng.gauss(level, level * 0.1) * (0.6 if ends_early else 1)))
        weights = [item[2] for item in PRODUCTS]
        origin = [(item[1], item[4]) for item in CAMPAIGNS if item[4]]
        made = defaultdict(lambda: [0, 0.0])
        for _ in range(count):
            number = 20000 + len(self.orders)
            picks = rng.choices(range(len(PRODUCTS)), weights, k=1 if rng.random() < 0.93 else 2)
            items = [{"id": self.products[pick]["id"], "name": PRODUCTS[pick][0], "qty": 1 if rng.random() < 0.97 else 2,
                      "price": PRODUCTS[pick][1]} for pick in picks]
            total = round(sum(item["qty"] * item["price"] for item in items), 2)
            coupon = None
            if rng.random() < 0.06:
                coupon, total = "TERRA10", round(total * 0.9, 2)
            chance = rng.random()
            status = "completed" if chance < 0.78 else "pending" if chance < 0.98 else "refunded"
            moment = f"{iso}T{rng.randrange(0, 21):02d}:{rng.randrange(60):02d}:{rng.randrange(60):02d}.000Z"
            self.orders.append({
                "id": 500000 + number, "number": f"TR-{number}", "status": status, "fulfillment": "fulfilled",
                "total": total, "currency": "SAR", "paymentMethod": rng.choices(["card", "applepay", "customer_wallet"], [6, 3, 1])[0],
                "coupon": coupon, "customer": {"id": 1, "name": "عميل سري", "phone": "+966500000000", "email": "secret@example.com"},
                "customerNote": "ملاحظة سرية", "items": items, "createdAt": moment, "updatedAt": moment,
            })
            if status != "completed":
                continue
            place, roll = None, rng.random()
            for campaign, share in origin:
                if roll < share:
                    place = campaign
                    break
                roll -= share
            made[place][0] += 1
            made[place][1] += total
            if rng.random() < 0.86:
                source = self._source(place, rng)
                self.transactions.append({"id": f"TR-{number}", "day": iso, "revenue": total, "where": source})
        for platform, campaign, name, daily, _share, _kind, on, over in CAMPAIGNS:
            if not on and day > self.today - timedelta(days=12):
                spend = 0
            else:
                spend = max(0, rng.gauss(daily, daily * 0.18)) * (0.6 if ends_early else 1)
            orders, sales = made.get(campaign, (0, 0))
            clicks = int(spend / rng.uniform(3.6, 5.2))
            self.ads[(platform, campaign, iso)] = {
                "spend": round(spend, 2), "clicks": clicks, "impressions": clicks * rng.randrange(28, 60),
                "purchases": round(orders * over), "value": round(sales * over * 14.2, 2),
            }
            if clicks:
                self.visits.append({"day": iso, "where": self._source(campaign, rng), "sessions": int(clicks * 0.7),
                                    "purchases": int(orders * 0.86), "revenue": round(sales * 0.86, 2)})
        for where, sessions in ((("(direct)", "(none)", "(direct)", "(not set)"), 90), (("google", "organic", "(organic)", "(not set)"), 70),
                                (("tiktok.com", "referral", "(referral)", "(not set)"), 60), (("l.instagram.com", "referral", "(referral)", "(not set)"), 14)):
            self.visits.append({"day": iso, "where": where, "sessions": int(rng.gauss(sessions, 9)),
                                "purchases": sessions // 12, "revenue": sessions * 0.9})

    def _searches(self, rng, days):
        """What Google's search has finished counting: nothing yet of the last two days."""
        found = []
        for back in range(days, 2, -1):
            for typed, page, shown, share, place in SEARCHES:
                times = max(1, round(rng.gauss(shown, shown * 0.2)))
                found.append({
                    "day": (self.today - timedelta(days=back)).isoformat(), "query": typed, "page": f"https://terra-stores.com{page}",
                    "impressions": times, "clicks": sum(rng.random() < share for _ in range(times)),
                    "position": round(max(1, rng.gauss(place, place * 0.1)), 2)})
        return found

    @staticmethod
    def _source(campaign, rng):
        for platform, key, name, *_ in CAMPAIGNS:
            if key == campaign:
                return ("tiktok", "cpc", name, key) if platform == "tiktok" else ("google", "cpc", name, key)
        return rng.choice([("(direct)", "(none)", "(direct)", "(not set)"), ("google", "organic", "(organic)", "(not set)"),
                           ("tiktok.com", "referral", "(referral)", "(not set)")])

    def single_days(self):
        """What each ad did each day: together, exactly what its campaign did."""
        for (platform, campaign, day), item in self.ads.items():
            mine = [(key, ad["place"]) for key, ad in self.singles.items() if ad["campaign"] == campaign]
            first = round(item["purchases"] * SOLD[0])
            sold = (first, item["purchases"] - first, 0, 0)
            for key, place in mine if platform == "tiktok" else ():
                share = SPENT[place]
                yield key, day, {
                    "spend": item["spend"] * share, "impressions": item["impressions"] * share, "clicks": item["clicks"] * share,
                    "purchases": sold[place], "value": item["value"] * sold[place] / item["purchases"] if item["purchases"] else 0,
                    "plays": item["impressions"] * share * 0.9, "stayed": item["impressions"] * share * 0.9 * (0.34, 0.27, 0.12, 0.08)[place],
                    "watch": (6.4, 5.1, 2.3, 1.6)[place]}

    def paid(self, start, end):
        return [order for order in self.orders if order["status"] == "completed" and start <= util.riyadh_day(order["createdAt"]) <= end]


def agree(address: str) -> dict:
    """What the browser brings back once the owner agrees on a sign-in page."""
    split = urllib.parse.urlsplit(address)
    line = http.client.HTTPConnection(split.netloc, timeout=10)
    line.request("GET", f"{split.path}?{split.query}")
    back = line.getresponse().headers["Location"]
    line.close()
    return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(back).query))


# ------------------------------------------------------------ a pretend model


def says(text, phase="final_answer"):
    return {"type": "message", "id": f"msg_{abs(hash(text))}", "role": "assistant", "status": "completed", "phase": phase,
            "content": [{"type": "output_text", "text": text, "annotations": []}]}


def uses(number, name, **arguments):
    return {"type": "function_call", "id": f"fc_{number}", "call_id": f"call_{number}", "namespace": "terra", "name": name,
            "arguments": json.dumps(arguments, ensure_ascii=False), "status": "completed"}


def thinking(body):
    """Works as a real one would: it opens the dashboard, and writes from what that said."""
    last = max(index for index, item in enumerate(body["input"]) if item.get("role") == "user")
    question, after = body["input"][last]["content"], body["input"][last + 1:]
    told = [json.loads(item["output"]) for item in after if item["type"] == "function_call_output"]
    number = len(body["input"])
    thought = {"type": "reasoning", "id": f"rs_{number}", "summary": [], "encrypted_content": f"sealed-{number}"}
    if "إيقاف" in question or "وقّف" in question:
        if not told:
            return [thought, says("بشوف الحملات الأول.", "commentary"), uses(number, "list_campaigns", switch="on")]
        if len(told) == 1:
            worst = min(told[0]["campaigns"], key=lambda item: item.get("profit_or_loss", 0))
            return [thought, uses(number, "change_campaign", campaign_id=worst["campaign_id"], action="turn_off",
                                  reason="صرفت من غير ما تجيب طلبات تغطي مصروفها.")]
        worst = min(told[0]["campaigns"], key=lambda item: item.get("profit_or_loss", 0))
        return [thought, says(f"جهّزت لك إيقاف **{worst['name']}**: صرفت {worst['spend']:,.0f} ريال في آخر 30 يوم، وخسرت {-worst['profit_or_loss']:,.0f}.\n\n"
                              "لسه مفيش حاجة اتنفّذت. راجع الكارت اللي تحت واضغط «تأكيد».")]
    if not told:
        return [thought, uses(number, "get_overview", period="last_30_days")]
    totals, worst = told[0]["totals"], told[0].get("worst_campaigns", [])
    word = "كسبنا" if totals["profit"] >= 0 else "خسرنا"
    lines = "\n".join(f"| {item['name']} | {-item['profit_or_loss']:,.0f} ريال |" for item in worst)
    return [thought, says(f"{word} **{abs(totals['profit']):,.0f} ريال** في آخر 30 يوم.\n\n- المبيعات: {totals['sales']:,.0f} ريال من {totals['orders']:,} طلب.\n"
                          f"- الإعلانات: {totals['ads']:,.0f} ريال.\n\nأكتر حملات خسرت:\n\n| الحملة | الخسارة |\n|---|---|\n{lines}\n\n"
                          "تحب أجهّز لك إيقاف الأخيرة؟")]


# An RSA key for signing the pretend tokens. It is worked out from a fixed seed, and signs nothing real.

_KEY = {}


def _rsa():
    if not _KEY:
        rng, small = random.Random(4), [number for number in range(3, 2000, 2) if all(number % part for part in range(3, int(number ** 0.5) + 1, 2))]

        def prime():
            while True:
                number = rng.getrandbits(1024) | (3 << 1022) | 1
                if all(number % part for part in small) and pow(2, number - 1, number) == 1:
                    return number

        first, second = prime(), prime()
        _KEY.update(n=first * second, d=pow(65537, -1, (first - 1) * (second - 1)))
    return _KEY


def signed(claims, name="test-key", method="RS256"):
    """An ID token as OpenAI signs them."""
    text = ".".join(_part(json.dumps(item).encode()) for item in ({"alg": method, "kid": name, "typ": "JWT"}, claims))
    known = bytes.fromhex("3031300d060960864801650304020105000420") + hashlib.sha256(text.encode()).digest()
    padded = b"\x00\x01" + b"\xff" * (256 - 3 - len(known)) + b"\x00" + known
    return f"{text}.{_part(pow(int.from_bytes(padded, 'big'), _rsa()['d'], _rsa()['n']).to_bytes(256, 'big'))}"


def _compact(day):
    return day.replace("-", "")


def _part(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _proof(verifier):
    """What a sign-in page was shown, made from the word that was kept back."""
    return _part(hashlib.sha256(verifier.encode()).digest())


def _id_token(email):
    person = {"sub": hashlib.sha256(email.encode()).hexdigest()[:21], "email": email, "email_verified": True}
    return ".".join(_part(json.dumps(item).encode()) for item in ({"alg": "RS256"}, person, "signed"))


NO_KEY = 401, {"error": {"code": 401, "message": "Request had invalid authentication credentials.", "status": "UNAUTHENTICATED"}}


def _denied(words="The caller does not have permission", **code):
    details = {"details": [{"errors": [{"errorCode": code}]}]} if code else {}
    return 403, {"error": {"code": 403, "message": words, "status": "PERMISSION_DENIED", **details}}


class FakeServices:
    """Serves a World on this computer and points the connectors at it."""

    def __init__(self, world=None):
        self.world = world or World()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def _serve(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length)
                split = urllib.parse.urlsplit(self.path)
                query = {key: values[0] for key, values in urllib.parse.parse_qs(split.query).items()}
                if "json" in (self.headers.get("Content-Type") or ""):
                    body = json.loads(raw)
                else:
                    body = {key: values[0] for key, values in urllib.parse.parse_qs(raw.decode()).items()}
                with owner.lock:
                    owner.world.calls.append((self.command, split.path, query, body))
                    status, answer, *extra = owner.answer(self.command, split.path, query, body, self.headers)
                headers = {"Content-Type": "application/json", **(extra[0] if extra else {})}
                self.send_response(status)
                for name, value in headers.items():
                    self.send_header(name, value)
                if "event-stream" in headers["Content-Type"]:
                    return self._stream(answer)
                data = json.dumps(answer, ensure_ascii=False).encode() if answer is not None else b""
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _stream(self, messages):
                """Sends each message on its own, and may keep the line open after the last."""
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                for message in messages:
                    time.sleep(owner.world.gpt["pace"])
                    data = f"event: message\ndata: {json.dumps(message, ensure_ascii=False)}\n\n".encode()
                    try:
                        self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
                        self.wfile.flush()
                    except OSError:  # nobody reads any more
                        self.close_connection = True
                        return
                time.sleep(owner.world.hold)
                try:
                    self.wfile.write(b"0\r\n\r\n")
                except OSError:  # the reader had what it wanted and left
                    self.close_connection = True

            do_GET = do_POST = _serve

        self.lock = threading.Lock()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        self.saved = []

    def __enter__(self):
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()  # it stops as soon as asked
        for module, name, value in (
            (store, "DEFAULT_BASE", f"{self.base}/store"), (store, "GAP", 0),
            (google_auth, "AUTH_URL", f"{self.base}/google/auth"), (google_auth, "TOKEN_URL", f"{self.base}/google/token"), (google_auth, "REVOKE_URL", f"{self.base}/google/revoke"),
            (google_ads, "BASE", f"{self.base}/ads"), (ga4, "DATA", f"{self.base}/ga"), (ga4, "ADMIN", f"{self.base}/gaadmin"),
            (search_console, "BASE", f"{self.base}/search"),
            (tiktok_auth, "SERVER", f"{self.base}/tiktok/mcp"),
            (chatgpt, "AGREE", f"{self.base}/chatgpt/authorize"), (chatgpt, "TOKEN", f"{self.base}/chatgpt/token"),
            (chatgpt, "REVOKE", f"{self.base}/chatgpt/revoke"), (chatgpt, "SIGNERS", f"{self.base}/chatgpt/keys"), (chatgpt, "API", f"{self.base}/chatgpt/v1"),
            (fx, "LATEST", (f"{self.base}/fx/latest",)), (fx, "PAST", (f"{self.base}/fx/{{day}}",)), (fx, "OTHER", f"{self.base}/fx/none"),
        ):
            self.saved.append((module, name, getattr(module, name)))
            setattr(module, name, value)
        return self

    def __exit__(self, *_):
        for module, name, value in self.saved:
            setattr(module, name, value)
        self.server.shutdown()
        self.server.server_close()

    # -------------------------------------------------------- answers

    def answer(self, method, path, query, body, headers):
        for prefix, reply in self.world.fail.items():
            if path.startswith(prefix):
                return reply
        area, _, rest = path.lstrip("/").partition("/")
        if area in (".well-known", "portal"):  # TikTok's, at the root of its site
            return self._tiktok(method, path.lstrip("/"), query, body, headers)
        return getattr(self, f"_{area}")(method, rest, query, body, headers)

    def _store(self, method, path, query, body, headers):
        if headers.get("X-API-Key") != STORE_KEY and headers.get("Authorization") != f"Bearer {STORE_KEY}":
            return 401, {"error": {"code": "invalid_api_key", "message": "مفتاح API غير صالح أو غير موجود."}}
        page, limit = int(query.get("page", 1)), min(int(query.get("limit", 20)), 100)
        if path in ("orders", "products"):
            records = self.world.orders if path == "orders" else self.world.products
            part = records[(page - 1) * limit: page * limit]
            return 200, {"data": part, "pagination": {"page": page, "limit": limit, "total": len(records)}}
        if path == "reports/sales":
            paid = self.world.paid(query["from"], query["to"])
            return 200, {"data": {"totals": {"totalSales": round(sum(order["total"] for order in paid), 2), "completed": len(paid)}}}
        return 404, {"error": {"code": "not_found", "message": "غير موجود"}}

    def _google(self, method, path, query, body, headers):
        held = self.world.google
        held["turn"] += 1
        if path == "auth":  # the page: the owner picks an email and agrees at once
            service = next(name for name, scope in google_auth.SCOPES.items() if query["scope"] == f"openid email {scope}")
            assert query["access_type"] == "offline" and "consent" in query["prompt"]
            code = f"code-{held['turn']}"
            picked = self.world.people[query["state"].partition(".")[0]]
            held["codes"][code] = {**query, "service": service, "person": query.get("login_hint") or picked}
            return 302, None, {"Location": f"{query['redirect_uri']}?{urllib.parse.urlencode({'state': query['state'], 'code': code})}"}
        if path == "revoke":  # it ends everything this person opened for the project
            person = held["refresh"].get(body["token"], {}).get("person")
            for kind in ("refresh", "access"):
                held[kind] = {key: item for key, item in held[kind].items() if item["person"] != person}
            return (200, {}) if person else (400, {"error": "invalid_token"})
        answer = {"access_token": f"google-access-{held['turn']}", "expires_in": 3599}
        if body["grant_type"] == "authorization_code":
            asked = held["codes"].pop(body["code"], None)
            if not asked or asked["code_challenge"] != _proof(body["code_verifier"]) or asked["redirect_uri"] != body["redirect_uri"]:
                return 400, {"error": "invalid_grant", "error_description": "Malformed auth code."}
            given = {"person": asked["person"], "service": asked["service"] if self.world.ticked else ""}
            answer.update(
                refresh_token=f"google-refresh-{held['turn']}", id_token=_id_token(given["person"]),
                scope=f"openid https://www.googleapis.com/auth/userinfo.email {google_auth.SCOPES.get(given['service'], '')}",
                **({"refresh_token_expires_in": 604799} if self.world.testing else {}))
            held["refresh"][answer["refresh_token"]] = given
        else:
            given = held["refresh"].get(body["refresh_token"])
            if not given:
                return 400, {"error": "invalid_grant", "error_description": "Token has been expired or revoked."}
        held["access"][answer["access_token"]] = given
        return 200, answer

    def _opens(self, headers, service):
        """What the person behind a call can open, or None when the call has no good key for this service."""
        given = self.world.google["access"].get(headers.get("Authorization", "").removeprefix("Bearer "))
        return self.world.opens[service].get(given["person"], {}) if given and given["service"] == service else None

    def _ads(self, method, path, query, body, headers):
        mine = self._opens(headers, "google")
        if mine is None:
            return NO_KEY
        version, _, rest = path.partition("/")
        if version != "v26":
            return 404, {"error": {"code": 404, "message": "Requested entity was not found.", "status": "NOT_FOUND"}}
        if not mine:
            return 401, {"error": {**NO_KEY[1]["error"], "details": [{"errors": [
                {"errorCode": {"authenticationError": "NOT_ADS_USER"}, "message": "User in the cookie is not a valid Ads user."}]}]}}
        if rest == "customers:listAccessibleCustomers":
            return 200, {"resourceNames": [f"customers/{MANAGER}"]}
        customer = re.match(r"customers/(\d+)/", rest).group(1)
        if customer != MANAGER and (customer not in mine or headers.get("login-customer-id") != MANAGER):
            return _denied(authorizationError="USER_PERMISSION_DENIED")
        if rest.endswith("googleAds:search"):
            return self._ads_search(customer, body["query"], mine)
        return self._ads_change(rest, body)

    def _ads_search(self, customer, query, accounts):
        if " FROM customer " in query:
            return 200, {"results": [{"customer": {"id": customer, "descriptiveName": "مدير", "currencyCode": "EGP",
                                                   "manager": customer == MANAGER, "status": "ENABLED"}}]}
        if " FROM customer_client " in query:
            return 200, {"results": [{"customerClient": {"id": key, "descriptiveName": name, "currencyCode": "EGP",
                                                         "manager": False, "status": "ENABLED"}} for key, name in accounts.items()]}
        if " FROM conversion_action " in query:
            return 200, {"results": [{"conversionAction": {"name": "صفحة", "category": "PAGE_VIEW", "primaryForGoal": True}}]}
        mine = [item for item in CAMPAIGNS if item[0] == "google" and self.world.whose[item[1]] == customer]
        dates = re.search(r"BETWEEN '([\d-]+)' AND '([\d-]+)'", query)
        if dates:
            spent = [(campaign, day, item) for (platform, campaign, day), item in self.world.ads.items()
                     if campaign in {item[1] for item in mine} and dates.group(1) <= day <= dates.group(2) and item["spend"]]
            if "segments.conversion_action_category" in query:
                if re.search(r"metrics\.(cost_micros|clicks|impressions)", query):
                    return 400, {"error": {"code": 400, "message": "Request contains an invalid argument.", "status": "INVALID_ARGUMENT", "details": [
                        {"errors": [{"errorCode": {"queryError": "PROHIBITED_SEGMENT_WITH_METRIC_IN_SELECT_OR_WHERE_CLAUSE"}}]}]}}
                return 200, {"results": [{
                    "campaign": {"id": campaign}, "segments": {"date": day, "conversionActionCategory": category},
                    "metrics": {"conversions": number, "conversionsValue": value},
                } for campaign, day, item in spent for category, number, value in (
                    ("PURCHASE", item["purchases"], item["value"]), ("PAGE_VIEW", item["clicks"], 0.0)) if number]}
            return 200, {"results": [{
                "campaign": {"id": campaign}, "segments": {"date": day}, "metrics": {
                    "costMicros": str(round(item["spend"] * 1e6)), "impressions": str(item["impressions"]), "clicks": str(item["clicks"]),
                    "conversions": item["purchases"] + item["clicks"], "conversionsValue": item["value"]},
            } for campaign, day, item in spent]}
        only = re.search(r"campaign\.id = (\d+)", query)
        return 200, {"results": [{
            "campaign": {"id": campaign, "name": name, "status": "ENABLED" if self.world.state[campaign] == "on" else "PAUSED",
                         "primaryStatus": "ELIGIBLE", "advertisingChannelType": kind},
            "campaignBudget": {"resourceName": f"customers/{customer}/campaignBudgets/{campaign}", "period": "DAILY",
                               "amountMicros": str(round(self.world.budget[campaign] * 1e6)), "referenceCount": "1"},
        } for _, campaign, name, _, _, kind, _, _ in mine if not only or only.group(1) == campaign]}

    def _ads_change(self, rest, body):
        operation = body["operations"][0]
        update, target = operation["update"], operation["update"]["resourceName"].split("/")[-1]
        assert not {"remove", "create"} & set(operation)
        if rest.endswith("campaigns:mutate"):
            assert operation["updateMask"] == "status" and update["status"] in ("ENABLED", "PAUSED")
            if not body["validateOnly"]:
                self.world.state[target] = "on" if update["status"] == "ENABLED" else "off"
        else:
            assert rest.endswith("campaignBudgets:mutate") and operation["updateMask"] == "amount_micros"
            amount = int(update["amountMicros"])
            assert amount % 10000 == 0
            if amount < 5_000_000:
                return 400, {"error": {"code": 400, "message": "Request contains an invalid argument.", "status": "INVALID_ARGUMENT",
                                       "details": [{"errors": [{"errorCode": {"campaignBudgetError": "BUDGET_BELOW_PER_DAY_MINIMUM"}}]}]}}
            if not body["validateOnly"]:
                self.world.budget[target] = amount / 1e6
        return 200, {} if body["validateOnly"] else {"results": [{"resourceName": update["resourceName"]}]}

    def _gaadmin(self, method, path, query, body, headers):
        mine = self._opens(headers, "analytics")
        if mine is None:
            return NO_KEY
        return 200, {"accountSummaries": [{"displayName": "متجري", "propertySummaries": [
            {"property": f"properties/{key}", "displayName": name} for key, name in mine.items()]}]} if mine else {}

    def _ga(self, method, path, query, body, headers):
        mine = self._opens(headers, "analytics")
        if mine is None:
            return NO_KEY
        if path.removeprefix("properties/").removesuffix(":runReport") not in mine:
            return _denied("User does not have sufficient permissions for this property.")
        dimensions = [item["name"] for item in body["dimensions"]]
        metrics = [item["name"] for item in body["metrics"]]
        first, last = body["dateRanges"][0]["startDate"], body["dateRanges"][0]["endDate"]
        rows = []
        if "transactionId" in dimensions:
            for item in self.world.transactions:
                if first <= item["day"] <= last:
                    rows.append(([item["id"], _compact(item["day"]), *item["where"]], [1, item["revenue"]]))
        elif "sessionSource" in dimensions:
            for item in self.world.visits:
                if first <= item["day"] <= last:
                    rows.append(([_compact(item["day"]), *item["where"]],
                                 [item["sessions"], item["sessions"] * 0.9, item["sessions"] * 0.2, item["sessions"] * 0.1, item["purchases"], item["revenue"]]))
        else:
            labels = {"landingPage": ("/", "/product/shahid", "/product/osn"), "deviceCategory": ("mobile", "desktop"),
                      "country": ("Saudi Arabia", "Egypt", "Kuwait")}[dimensions[1]]
            for day in util.day_list(first, last):
                for index, label in enumerate(labels):
                    rows.append(([_compact(day), label], [120 // (index + 1), 20 // (index + 1), 200 / (index + 1)]))
        offset, limit = int(body["offset"]), int(body["limit"])
        return 200, {
            "dimensionHeaders": [{"name": name} for name in dimensions], "metricHeaders": [{"name": name} for name in metrics],
            "rows": [{"dimensionValues": [{"value": str(value)} for value in names], "metricValues": [{"value": str(value)} for value in values]}
                     for names, values in rows[offset:offset + limit]], "rowCount": len(rows),
        }

    def _search(self, method, path, query, body, headers):
        mine = self._opens(headers, "search")
        if mine is None:
            return NO_KEY
        if path == "sites":
            return 200, {"siteEntry": [{"siteUrl": key, "permissionLevel": level} for key, level in mine.items()]} if mine else {}
        site = urllib.parse.unquote(re.fullmatch(r"sites/([^/]+)/searchAnalytics/query", path).group(1))
        if site not in mine or "nverified" in mine[site]:
            return _denied(f"User does not have sufficient permission for site '{site}'.")
        assert (body["dimensions"][0], body["dataState"], body["type"]) == ("date", "final", "web") and body["rowLimit"] <= 25000
        names, found = body["dimensions"][1:], {}
        for item in self.world.searches if site == SITE else ():
            if body["startDate"] <= item["day"] <= body["endDate"] and all(item[name] for name in names):
                entry = found.setdefault((item["day"], *(item[name] for name in names)), [0, 0, 0.0])
                entry[0] += item["clicks"]
                entry[1] += item["impressions"]
                entry[2] += item["position"] * item["impressions"]
        rows = [{"keys": list(keys), "clicks": clicks, "impressions": shown, "ctr": clicks / shown, "position": places / shown}
                for keys, (clicks, shown, places) in sorted(found.items(), key=lambda pair: -pair[1][0])]
        rows = rows[body["startRow"]:body["startRow"] + body["rowLimit"]]
        return 200, {"responseAggregationType": "byProperty", **({"rows": rows} if rows else {})}

    def _fx(self, method, path, query, body, headers):
        if path == "none":
            return 404, {}
        day = self.world.today.isoformat() if path == "latest" else path
        if day.endswith("-13"):
            return 404, {}
        return 200, {"date": day, "sar": {"egp": 14.0 + int(day[-2:]) / 100, "usd": 0.26666667}}

    # What OpenAI refuses in a question that a ChatGPT plan pays for.
    REFUSED = {"background", "conversation", "max_output_tokens", "max_tool_calls", "metadata", "moderation", "multi_agent", "prompt",
               "prompt_cache_retention", "safety_identifier", "temperature", "top_logprobs", "top_p", "truncation", "user", "previous_response_id"}

    def _chatgpt(self, method, path, query, body, headers):
        """OpenAI's sign-in for programs on the owner's computer, and its models on a ChatGPT plan."""
        held, issuer, plan = self.world.gpt, "https://auth.openai.com", "chatgpt.tokens.use.direct"
        if path == "authorize":  # the page: the owner agrees at once
            known, new = query["client_id"] in held["clients"], query["client_id"] == "dynamic_agent_client"
            assert (known and "agent_name_hint" not in query) or (new and query["agent_name_hint"]), query
            assert query["ext_agent_host_id"].startswith("urn:uuid:") and query["resource"] == "https://api.openai.com/v1" and query["nonce"]
            assert query["code_challenge_method"] == "S256" and re.fullmatch(r"http://127\.0\.0\.1:\d+/chatgpt", query["redirect_uri"])
            if not held["owner"]:
                back = {"state": query["state"], "error": "access_denied"}
            else:
                client = query["client_id"] if known else f"oaiapp_test{len(held['clients']) + 1}"
                held["clients"][client] = held["owner"]
                code = f"code-{len(held['codes']) + 1}"
                held["codes"][code] = {**query, "client": client, "owner": held["owner"]}
                back = {"code": code, "scope": query["scope"], "state": query["state"], "iss": issuer, "client_id": client}
            return 302, None, {"Location": f"{query['redirect_uri']}?{urllib.parse.urlencode(back)}"}
        if path == "keys":
            number = _rsa()["n"]
            return 200, {"keys": [{"kty": "RSA", "alg": "RS256", "use": "sig", "kid": "test-key", "e": "AQAB", "n": _part(number.to_bytes(256, "big"))}]}
        if path == "revoke":
            assert body["token_type_hint"] == "refresh_token"
            client = held["refresh"].pop(body["token"], None)
            held["access"] = {key: owner for key, owner in held["access"].items() if owner != client}
            return 200, None
        if path == "token":
            assert body["resource"] == "https://api.openai.com/v1"
            more = {}
            if body["grant_type"] == "authorization_code":
                asked = held["codes"].pop(body["code"], None)
                if not asked or asked["client"] != body["client_id"] or asked["code_challenge"] != _proof(body["code_verifier"]) or asked["redirect_uri"] != body["redirect_uri"]:
                    return 400, {"error": "invalid_grant"}
                now = int(time.time())
                more["id_token"] = signed({"iss": issuer, "aud": body["client_id"], "iat": now, "exp": now + 3600, "nonce": asked["nonce"],
                                           "sub": f"user-{asked['owner']}", "email": asked["owner"], "name": asked["owner"].split("@")[0].title()})
            elif held["refresh"].pop(body["refresh_token"], None) != body["client_id"]:
                return 400, {"error": {"code": "refresh_token_reused", "message": "This refresh token was used."}}
            held["turn"] += 1
            access, refresh = f"gpt-access-{held['turn']}", f"gpt-refresh-{held['turn']}"
            held["access"][access] = held["refresh"][refresh] = body["client_id"]
            scope = "openid profile email offline_access resource.invoke" + (f" {plan}" if held["allows"] else "")
            return 200, {"access_token": access, "refresh_token": refresh, "token_type": "Bearer", "expires_in": 3600, "scope": scope, **more}
        if held["access"].get(headers.get("Authorization", "").removeprefix("Bearer ")) is None:
            return 401, {"detail": "Unauthorized"}
        if path == "v1/models":
            return 200, {"models": [{"slug": slug, "display_name": name, "visibility": seen} for slug, name, seen in held["models"]]}
        assert path == "v1/responses" and body["store"] is False and body["stream"] is True and not self.REFUSED & set(body), body.keys()
        assert isinstance(body["input"], list) and all(item.get("role") != "system" for item in body["input"])
        assert [item["type"] for item in body["tools"]] == ["namespace"] and body["model"] in [slug for slug, *_ in held["models"]]
        waiting = {item["call_id"] for item in body["input"] if item.get("type") == "function_call"}
        assert waiting == {item["call_id"] for item in body["input"] if item.get("type") == "function_call_output"}, "a call without its answer"
        held["asked"].append(body)
        items, messages = held["writes"](body), [{"type": "response.created", "response": {"id": "resp", "status": "in_progress"}}]
        for index, item in enumerate(items):
            messages.append({"type": "response.output_item.added", "output_index": index, "item": {**item, "content": []}})
            if item["type"] == "message":
                messages += [{"type": "response.output_text.delta", "output_index": index, "delta": part}
                             for part in re.findall(r"(?:\S+\s*){1,3}", item["content"][0]["text"])]
            messages.append({"type": "response.output_item.done", "output_index": index, "item": item})
        messages.append({"type": "response.completed", "response": {"id": "resp", "status": "completed", "output": items}})
        if held["ends"]:
            messages[-1:] = held["ends"]
        return 200, messages, {"Content-Type": "text/event-stream; charset=utf-8", "x-request-id": "req_test"}

    def _tiktok(self, method, path, query, body, headers):
        """TikTok's server for programs: a sign-in, then tools whose replies are
        those of its Marketing API."""
        held, where = self.world.tiktok, f"{self.base}/tiktok/mcp"
        about = f"{self.base}/.well-known/oauth-protected-resource/tiktok/mcp"
        if ".well-known/" in path:
            return {
                ".well-known/oauth-protected-resource/tiktok/mcp": (200, {
                    "resource": where, "authorization_servers": [f"{where}/oauth"], "scopes_supported": ["mcp:tt4b"]}),
                ".well-known/oauth-authorization-server/tiktok/mcp/oauth": (200, {
                    "issuer": f"{where}/oauth", "authorization_endpoint": f"{self.base}/portal/mcp-tt4b-authorize",
                    "token_endpoint": f"{where}/oauth/token", "registration_endpoint": f"{where}/oauth/register",
                    "revocation_endpoint": f"{where}/oauth/revoke", "scopes_supported": ["mcp:tt4b"],
                    "code_challenge_methods_supported": ["S256"], "token_endpoint_auth_methods_supported": ["none"]}),
            }.get(path, (404, {}))
        if path == "mcp/oauth/register":
            assert body["token_endpoint_auth_method"] == "none" and body["redirect_uris"][0].startswith("http://127.0.0.1")
            held["clients"][f"client-{len(held['clients']) + 1}"] = body["redirect_uris"]
            return 201, {"client_id": f"client-{len(held['clients'])}", **body}
        if path == "mcp/oauth/revoke":
            assert body["client_id"] in held["clients"]
            held.update({name: "" for name in ("access", "refresh") if held[name] == body["token"]})
            return 200, {"revoked": True}
        if path == "portal/mcp-tt4b-authorize":  # the page: the owner agrees at once
            if query["redirect_uri"] not in held["clients"].get(query["client_id"], ()):
                return 400, {"error": "invalid_redirect_uri"}
            code = f"code-{len(held['codes']) + 1}"
            held["codes"][code] = query
            return 302, None, {"Location": f"{query['redirect_uri']}?{urllib.parse.urlencode({'state': query['state'], 'code': code})}"}
        if path == "mcp/oauth/token":
            if body["grant_type"] == "authorization_code":
                asked = held["codes"].pop(body["code"], None)
                fine = asked and asked["code_challenge"] == _proof(body["code_verifier"]) and asked["redirect_uri"] == body["redirect_uri"]
            else:
                fine = held["refresh"] and body["refresh_token"] == held["refresh"]
            if not fine:
                return 400, {"error": "invalid_grant", "error_description": "refresh token not found"}
            held["turn"] += 1
            held["access"], held["refresh"] = f"access-{held['turn']}", f"refresh-{held['turn']}"
            return 200, {"access_token": held["access"], "refresh_token": held["refresh"], "expires_in": 86400, "token_type": "Bearer"}
        assert path == "mcp" and "event-stream" in headers.get("Accept", "")
        if not held["access"] or headers.get("Authorization") != f"Bearer {held['access']}":
            wrong = 'error="invalid_token", error_description="invalid access token", ' if headers.get("Authorization") else ""
            return 401, {"_text": "unauthorized"}, {"WWW-Authenticate": f'Bearer {wrong}resource_metadata="{about}"'}
        if body["method"] == "initialize":
            held["session"] += 1
            return 200, {"jsonrpc": "2.0", "id": body["id"], "result": {
                "protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "tiktok", "version": "1"},
            }}, {"Mcp-Session-Id": f"session-{held['session']}"}
        if headers.get("Mcp-Session-Id") != f"session-{held['session']}":
            return 404, {"jsonrpc": "2.0", "error": {"code": -32001, "message": "Session not found"}, "id": None}
        if "id" not in body:
            return 202, None
        assert body["method"] == "tools/call" and body["params"]["name"] == "tool_execute" and headers["MCP-Protocol-Version"]
        tool, values = (body["params"]["arguments"][name] for name in ("tool_name", "params"))
        self.world.calls.append(("TOOL", f"/tiktok/tool/{tool}", {}, values))
        failing = next((reply for prefix, reply in self.world.fail.items() if f"/tiktok/tool/{tool}".startswith(prefix)), None)
        reply = failing or self._tiktok_tool(tool, values)
        told = {"content": [{"type": "text", "text": json.dumps(reply, ensure_ascii=False) if reply else f"unknown tool_name: {tool}"}],
                "isError": not reply}
        return 200, [{"jsonrpc": "2.0", "method": "notifications/message", "params": {"level": "info", "data": "working"}},
                     {"jsonrpc": "2.0", "id": body["id"], "result": told}], {"Content-Type": "text/event-stream; charset=utf-8"}

    def _tiktok_tool(self, tool, values):
        world = self.world

        def ok(data):
            return {"code": 0, "message": "OK", "request_id": "1", "data": data}

        def bad(code, words):
            return {"code": code, "message": words, "request_id": "1", "data": {}}

        def pages(rows):
            page, size = values["page"], values["page_size"]
            return ok({"list": rows[(page - 1) * size: page * size],
                       "page_info": {"page": page, "page_size": size, "total_number": len(rows), "total_page": -(-len(rows) // size)}})

        if tool == "auth_advertiser_get":
            return ok({"list": [{"advertiser_id": key, "advertiser_name": name} for key, name in world.advertisers.items()]})
        if tool == "advertiser_info_get":
            return ok({"list": [{"advertiser_id": key, "name": world.advertisers[key], "currency": "EGP", "status": "STATUS_ENABLE"}
                                for key in values["advertiser_ids"]]})
        if values["advertiser_id"] not in world.advertisers:
            return bad(40001, "The advertiser doesn't exist or has been deleted.")
        mine = [item for item in CAMPAIGNS if item[0] == "tiktok"]
        wanted = values.get("filtering") or {}
        if tool == "campaign_get":
            ids = wanted.get("campaign_ids")
            return pages([{
                "campaign_id": key, "campaign_name": name, "operation_status": "ENABLE" if world.state[key] == "on" else "DISABLE",
                "secondary_status": "CAMPAIGN_STATUS_ENABLE" if world.state[key] == "on" else "CAMPAIGN_STATUS_DISABLE", "budget": 0.0,
                "budget_mode": "BUDGET_MODE_INFINITE", "objective_type": kind, "campaign_automation_type": "UPGRADED_SMART_PLUS",
                "is_search_campaign": "بحث" in name, "create_time": "2026-01-01 00:00:00",
            } for _, key, name, _, _, kind, _, _ in mine if not ids or key in ids])
        if tool == "adgroup_get":
            ids = wanted.get("campaign_ids")
            return pages([{
                "adgroup_id": key, "adgroup_name": item["name"], "campaign_id": item["campaign"], "budget": item["budget"],
                "operation_status": "ENABLE" if item["state"] == "on" else "DISABLE", "secondary_status": "ADGROUP_STATUS_DELIVERY_OK",
                "budget_mode": "BUDGET_MODE_DYNAMIC_DAILY_BUDGET", "scheduled_budget": 0.0,
            } for key, item in world.groups.items() if not ids or item["campaign"] in ids])
        if tool == "ad_get":
            assert wanted == {"primary_status": "STATUS_ALL"}
            return pages([{
                "ad_id": key, "ad_name": ad["name"], "adgroup_id": ad["group"], "campaign_id": ad["campaign"], "operation_status": "ENABLE",
                "secondary_status": "AD_STATUS_DELIVERY_OK" if world.state[ad["campaign"]] == "on" else "AD_STATUS_CAMPAIGN_DISABLE",
            } for key, ad in world.singles.items()])
        if tool == "report_integrated_get":
            first, last = values["start_date"], values["end_date"]
            assert (util.to_date(last) - util.to_date(first)).days < 30 and wanted[0]["filter_value"] == '["STATUS_ALL"]'
            if values["data_level"] == "AUCTION_AD":
                assert wanted[0]["field_name"] == "ad_status" and values["dimensions"] == ["ad_id", "stat_time_day"]
                return pages([{
                    "dimensions": {"ad_id": key, "stat_time_day": f"{day} 00:00:00"}, "metrics": {
                        "spend": f"{item['spend']:.4f}", "impressions": str(item["impressions"]), "clicks": str(item["clicks"]), "currency": "EGP",
                        "complete_payment": str(item["purchases"]), "total_complete_payment_rate": f"{item['value']:.4f}",
                        "video_play_actions": str(item["plays"]), "average_video_play": str(item["watch"]), "video_watched_6s": str(item["stayed"])},
                } for key, day, item in world.single_days() if first <= day <= last])
            return pages([{
                "dimensions": {"campaign_id": campaign, "stat_time_day": f"{day} 00:00:00"}, "metrics": {
                    "spend": f"{item['spend']:.2f}", "impressions": str(item["impressions"]), "clicks": str(item["clicks"]), "currency": "EGP",
                    "complete_payment": str(item["purchases"]), "total_complete_payment_rate": f"{item['value']:.2f}"},
            } for (platform, campaign, day), item in world.ads.items() if platform == "tiktok" and first <= day <= last])
        if tool == "smart_plus_campaign_status_update":
            assert values["operation_status"] in ("ENABLE", "DISABLE")
            for key in values["campaign_ids"]:
                world.state[key] = "on" if values["operation_status"] == "ENABLE" else "off"
            return ok({})
        if tool == "smart_plus_adgroup_status_update":
            assert values["operation_status"] in ("ENABLE", "DISABLE")
            for key in values["adgroup_ids"]:
                world.groups[key]["state"] = "on" if values["operation_status"] == "ENABLE" else "off"
            return ok({})
        if tool == "smart_plus_adgroup_budget_update":
            for item in values["budget"]:
                if item["budget"] < 100:
                    return bad(40002, "The budget is below the minimum.")
                world.groups[item["adgroup_id"]]["budget"] = float(item["budget"])
            return ok({})
        return None
