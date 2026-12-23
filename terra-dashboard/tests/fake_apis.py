"""Stand-ins for the store, Google and TikTok, so everything can be tried without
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
from terra_dashboard.connectors import fx, ga4, google_ads, google_auth, merchant, store, tiktok_auth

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
TIKTOK_ACCOUNT, GOOGLE_ACCOUNT, MANAGER = "7580000000000000001", "1112223333", "9998887777"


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
        self.groups = {
            f"{item[1][:-1]}{number}": {
                "campaign": item[1], "name": f"مجموعة {number} | {item[2]}", "state": "on" if item[6] else "off",
                "budget": float(round(item[3] * 0.6 / 10) * 10),
            } for item in CAMPAIGNS if item[0] == "tiktok" for number in (int(item[1][-1]) * 10 + 1, int(item[1][-1]) * 10 + 2)
        }
        self.calls = []
        self.fail = {}
        self.advertisers = {TIKTOK_ACCOUNT: "حساب الإعلانات"}
        self.tiktok = {"clients": {}, "codes": {}, "access": "", "refresh": "", "turn": 0, "session": 0}
        self.hold = 0  # seconds TikTok keeps a finished reply open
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

    @staticmethod
    def _source(campaign, rng):
        for platform, key, name, *_ in CAMPAIGNS:
            if key == campaign:
                return ("tiktok", "cpc", name, key) if platform == "tiktok" else ("google", "cpc", name, key)
        return rng.choice([("(direct)", "(none)", "(direct)", "(not set)"), ("google", "organic", "(organic)", "(not set)"),
                           ("tiktok.com", "referral", "(referral)", "(not set)")])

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


def _compact(day):
    return day.replace("-", "")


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
                    data = f"event: message\ndata: {json.dumps(message, ensure_ascii=False)}\n\n".encode()
                    self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
                    self.wfile.flush()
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
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        for module, name, value in (
            (store, "DEFAULT_BASE", f"{self.base}/store"), (store, "GAP", 0),
            (google_auth, "AUTH_URL", f"{self.base}/google/auth"), (google_auth, "TOKEN_URL", f"{self.base}/google/token"), (google_auth, "REVOKE_URL", f"{self.base}/google/revoke"),
            (google_ads, "BASE", f"{self.base}/ads"), (ga4, "DATA", f"{self.base}/ga"), (ga4, "ADMIN", f"{self.base}/gaadmin"),
            (merchant, "BASE", f"{self.base}/merchant"), (tiktok_auth, "SERVER", f"{self.base}/tiktok/mcp"),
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
        if path == "auth":  # the page: the owner agrees at once
            return 302, None, {"Location": f"{query['redirect_uri']}?{urllib.parse.urlencode({'state': query['state'], 'code': 'good-code'})}"}
        if path == "revoke":
            return 200, {}
        if body.get("grant_type") == "authorization_code":
            if body.get("code") != "good-code" or not body.get("code_verifier"):
                return 400, {"error": "invalid_grant", "error_description": "Malformed auth code."}
            return 200, {"access_token": "access-1", "refresh_token": "refresh-1", "expires_in": 3599,
                         "scope": " ".join(google_auth.SCOPES.values())}
        if body.get("refresh_token") != "refresh-1":
            return 400, {"error": "invalid_grant", "error_description": "Token has been expired or revoked."}
        return 200, {"access_token": "access-2", "expires_in": 3599}

    @staticmethod
    def _signed_in(headers):
        return headers.get("Authorization") in ("Bearer access-1", "Bearer access-2")

    def _ads(self, method, path, query, body, headers):
        if not self._signed_in(headers):
            return 401, {"error": {"code": 401, "message": "Request had invalid authentication credentials.", "status": "UNAUTHENTICATED"}}
        version, _, rest = path.partition("/")
        if version != "v26":
            return 404, {"error": {"code": 404, "message": "Requested entity was not found.", "status": "NOT_FOUND"}}
        if rest == "customers:listAccessibleCustomers":
            return 200, {"resourceNames": [f"customers/{MANAGER}"]}
        customer = re.match(r"customers/(\d+)/", rest).group(1)
        if rest.endswith("googleAds:search"):
            return self._ads_search(customer, body["query"], headers)
        if customer != GOOGLE_ACCOUNT or headers.get("login-customer-id") != MANAGER:
            return 403, {"error": {"code": 403, "message": "The caller does not have permission", "status": "PERMISSION_DENIED",
                                   "details": [{"errors": [{"errorCode": {"authorizationError": "USER_PERMISSION_DENIED"}}]}]}}
        return self._ads_change(rest, body)

    def _ads_search(self, customer, query, headers):
        if " FROM customer " in query:
            return 200, {"results": [{"customer": {"id": customer, "descriptiveName": "مدير", "currencyCode": "EGP",
                                                   "manager": customer == MANAGER, "status": "ENABLED"}}]}
        if " FROM customer_client " in query:
            return 200, {"results": [{"customerClient": {"id": GOOGLE_ACCOUNT, "descriptiveName": "إعلانات جوجل", "currencyCode": "EGP",
                                                         "manager": False, "status": "ENABLED"}}]}
        if " FROM conversion_action " in query:
            return 200, {"results": [{"conversionAction": {"name": "صفحة", "category": "PAGE_VIEW", "primaryForGoal": True}}]}
        mine = [item for item in CAMPAIGNS if item[0] == "google"]
        dates = re.search(r"BETWEEN '([\d-]+)' AND '([\d-]+)'", query)
        if dates:
            spent = [(campaign, day, item) for (platform, campaign, day), item in self.world.ads.items()
                     if platform == "google" and dates.group(1) <= day <= dates.group(2) and item["spend"]]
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
        return 200, {"accountSummaries": [{"displayName": "متجري", "propertySummaries": [
            {"property": "properties/333", "displayName": "الموقع"}, {"property": "properties/444", "displayName": "قديم"}]}]}

    def _ga(self, method, path, query, body, headers):
        assert self._signed_in(headers) and path == "properties/333:runReport"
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

    def _merchant(self, method, path, query, body, headers):
        assert self._signed_in(headers)
        if path == "accounts/v1/accounts":
            return 200, {"accounts": [{"name": "accounts/555", "accountId": "555", "accountName": "متجري"}]}
        if path.endswith(":registerGcp"):
            self.world.fail.pop("/merchant/reports", None)
            return 200, {}
        if path.endswith("/issues"):
            return 200, {"accountIssues": [{"title": "سياسة الاسترجاع ناقصة", "severity": "ERROR", "detail": "أضف سياسة الاسترجاع.",
                                            "documentationUri": "https://support.google.com/merchants/answer/1"}]}
        if "product_performance_view" in body["query"]:
            first, last = re.search(r"BETWEEN '([\d-]+)' AND '([\d-]+)'", body["query"]).groups()
            return 200, {"results": [{"productPerformanceView": {
                "date": dict(zip(("year", "month", "day"), map(int, day.split("-")))), "offerId": str(item["id"]), "title": item["name"],
                "clicks": str(3 + index), "impressions": str(100 + 10 * index)}}
                for day in util.day_list(first, last) for index, item in enumerate(self.world.products[:6])]}
        states = ["ELIGIBLE"] * 7 + ["ELIGIBLE_LIMITED"] * 2 + ["PENDING"] + ["NOT_ELIGIBLE_OR_DISAPPROVED"] * 2
        return 200, {"results": [{"productView": {
            "id": f"online~ar~SA~{item['id']}", "offerId": str(item["id"]), "title": item["name"], "availability": "in stock",
            "price": {"amountMicros": str(round(item["price"] * 1e6)), "currencyCode": "SAR"}, "aggregatedReportingContextStatus": state,
            "itemIssues": [] if state == "ELIGIBLE" else [{
                "type": {"code": "image_link_broken" if state != "PENDING" else "pending_review", "canonicalAttribute": "n:image_link"},
                "severity": {"aggregatedSeverity": "DISAPPROVED" if state.startswith("NOT") else "DEMOTED"}, "resolution": "MERCHANT_ACTION"}],
        }} for item, state in zip(self.world.products, states)]}

    def _fx(self, method, path, query, body, headers):
        if path == "none":
            return 404, {}
        day = self.world.today.isoformat() if path == "latest" else path
        if day.endswith("-13"):
            return 404, {}
        return 200, {"date": day, "sar": {"egp": 14.0 + int(day[-2:]) / 100, "usd": 0.26666667}}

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
                proof = base64.urlsafe_b64encode(hashlib.sha256(body["code_verifier"].encode()).digest()).decode().rstrip("=")
                fine = asked and asked["code_challenge"] == proof and asked["redirect_uri"] == body["redirect_uri"]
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
        if tool == "report_integrated_get":
            first, last = values["start_date"], values["end_date"]
            assert (util.to_date(last) - util.to_date(first)).days < 30 and wanted[0]["filter_value"] == '["STATUS_ALL"]'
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
