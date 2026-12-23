"""The local server answers its own page on this computer, and nobody else."""

import http.client
import json
import os
import re
import threading
import time
import urllib.parse
from pathlib import Path
from unittest import mock

from tests.base import DashboardTest
from tests.fake_apis import GOOGLE_ACCOUNT, TIKTOK_ACCOUNT, FakeServices, World, agree
from terra_dashboard import db, paths, reports, server
from terra_dashboard.connectors import google_auth, tiktok_auth

CLIENT = json.dumps({"installed": {"client_id": "1-a.apps.googleusercontent.com", "client_secret": "s", "project_id": "my-project"}})


class Served(DashboardTest):
    def setUp(self):
        super().setUp()
        self.service = server.create(0)
        self.port = self.service.server_port
        threading.Thread(target=self.service.serve_forever, daemon=True).start()
        self.addCleanup(self.service.server_close)
        self.addCleanup(self.service.shutdown)
        page = self.ask("GET", "/")[2].decode("utf-8")
        self.key = re.search(r'name="terra-key" content="([^"]+)"', page)[1]

    def ask(self, method, path, body=None, headers=None, host=None):
        line = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(line.close)
        line.putrequest(method, path, skip_host=True)
        line.putheader("Host", host or f"127.0.0.1:{self.port}")
        content = body.encode("utf-8") if isinstance(body, str) else json.dumps(body).encode("utf-8") if body is not None else b""
        if method == "POST":
            line.putheader("Content-Length", str(len(content)))
        for name, value in (headers or {}).items():
            line.putheader(name, value)
        line.endheaders(content)
        answer = line.getresponse()
        return answer.status, answer.headers, answer.read()

    def call(self, method, path, body=None, **headers):
        status, _, content = self.ask(method, f"/api/{path}", body, {"X-Terra-Key": self.key, **headers})
        return status, json.loads(content)


class ServerTest(Served):
    def test_the_page_can_read_and_write(self):
        status, state = self.call("GET", "state")
        self.assertEqual((status, state["busy"]), (200, False))
        status, _ = self.call("POST", "expenses", {"name": "مرتب", "amount": "100", "currency": "SAR", "start_month": "2026-10"})
        self.assertEqual((status, db.value("SELECT count(*) FROM expenses")), (200, 1))

    def test_a_call_without_the_key_is_refused(self):
        for headers in ({}, {"X-Terra-Key": "guess"}, {"X-Terra-Key": ""}):
            for method, path in (("GET", "/api/state"), ("POST", "/api/expenses"), ("POST", "/api/control/apply"),
                                 ("GET", "/api/reports/file/x.pdf"), ("POST", "/api/import/preview")):
                self.assertEqual(self.ask(method, path, {} if method == "POST" else None, headers)[0], 403, (path, headers))

    def test_another_site_is_refused_even_with_the_key(self):
        for headers in ({"Origin": "https://evil.example"}, {"Origin": "null"}, {"Sec-Fetch-Site": "cross-site"},
                        {"Origin": f"http://127.0.0.1:{self.port + 1}"}):
            self.assertEqual(self.call("POST", "disconnect", {"service": "store"}, **headers)[0], 403, headers)
        self.assertEqual(self.call("GET", "state", Origin=f"http://localhost:{self.port}")[0], 200)

    def test_a_name_that_was_pointed_at_this_computer_is_refused(self):
        for host in ("evil.example", f"evil.example:{self.port}", "127.0.0.1", f"127.0.0.1:{self.port}.evil.example"):
            self.assertEqual(self.ask("GET", "/", host=host)[0], 403, host)
            self.assertEqual(self.ask("GET", "/api/state", headers={"X-Terra-Key": self.key}, host=host)[0], 403, host)

    def test_only_the_dashboard_files_are_served(self):
        self.assertEqual(self.ask("GET", "/js/app.js")[0], 200)
        for path in ("/../db.py", "/..%2fdb.py", "/%2e%2e/%2e%2e/README.md", "/..\\db.py", "/etc/passwd", "//etc/passwd",
                     "/js/", "/js/../../vault.py", "/index.html", "/C:%5CWindows%5Cwin.ini"):
            self.assertEqual(self.ask("GET", path)[0], 404, path)

    def test_every_answer_carries_the_protective_headers(self):
        for path in ("/", "/js/app.js", "/health", "/missing"):
            headers = self.ask("GET", path)[1]
            self.assertIn("default-src 'none'", headers["Content-Security-Policy"], path)
            self.assertNotIn("unsafe", headers["Content-Security-Policy"], path)
            self.assertEqual((headers["X-Frame-Options"], headers["X-Content-Type-Options"]), ("DENY", "nosniff"), path)
            self.assertIsNone(headers["Access-Control-Allow-Origin"], path)

    def test_it_listens_on_this_computer_only(self):
        self.assertEqual(self.service.server_address[0], "127.0.0.1")

    def test_a_wrong_request_gets_a_plain_answer(self):
        self.assertEqual(self.call("GET", "nothing")[0], 404)
        self.assertEqual(self.call("POST", "expenses", "not json")[0], 400)
        self.assertEqual(self.call("POST", "expenses", [1, 2])[0], 400)
        status, answer = self.call("POST", "expenses", {"name": ""})
        self.assertEqual((status, answer["error"]["code"]), (422, "name"))
        status, answer = self.call("GET", "overview?from=x&to=y")
        self.assertEqual((status, answer["error"]["code"]), (422, "period"))

    def test_an_unexpected_problem_hides_its_details(self):
        with mock.patch.dict(server.READ, {"state": mock.Mock(side_effect=RuntimeError("secret path"))}):
            with self.assertLogs("terra.server", "ERROR"):
                status, answer = self.call("GET", "state")
        self.assertEqual(status, 500)
        self.assertNotIn("secret", json.dumps(answer))

    def test_only_our_reports_can_be_fetched(self):
        name = reports.NAME.format(month="2026-11")
        (paths.reports_dir() / name).write_bytes(b"%PDF-1.4 test")
        (paths.reports_dir() / "other.pdf").write_bytes(b"%PDF private")
        from urllib.parse import quote

        headers = {"X-Terra-Key": self.key}
        status, answer, content = self.ask("GET", f"/api/reports/file/{quote(name)}", headers=headers)
        self.assertEqual((status, answer["Content-Type"], content), (200, "application/pdf", b"%PDF-1.4 test"))
        for wrong in ("other.pdf", "../terra.db", quote("..\\terra.db"), quote("تقرير تيرا ستور 2026-13.pdf"), quote("../reports/" + name)):
            self.assertEqual(self.ask("GET", f"/api/reports/file/{wrong}", headers=headers)[0], 404, wrong)


class SignInTest(Served):
    """The whole way: the button, the service's own page, and back."""

    def setUp(self):
        super().setUp()
        google_auth._token.clear()
        tiktok_auth._talk.clear()
        self.world = World(days=2, per_day=3)
        services = FakeServices(self.world)
        services.__enter__()
        self.addCleanup(services.__exit__, None, None, None)
        patch = mock.patch.object(server.keeper, "refresh", return_value=[])
        self.refresh = patch.start()
        self.addCleanup(patch.stop)

    def sign_in(self, service, **changes):
        status, answer = self.call("POST", f"{service}/begin", {})
        self.assertEqual(status, 200, answer)
        back = {**agree(answer["url"]), **changes}
        status, headers, _ = self.ask("GET", f"{'/tiktok' if service == 'tiktok' else '/'}?{urllib.parse.urlencode(back)}")
        self.assertEqual(status, 302)
        return headers["Location"]

    def settle(self, service):
        status, answer = self.call("POST", "settle", {"service": service})
        self.assertEqual(status, 200, answer)
        return answer["ask"]

    def used(self, platform):
        return {item["id"]: item["enabled"] for item in db.rows("SELECT id, enabled FROM ad_accounts WHERE platform=?", platform)}

    def test_one_account_is_used_without_a_question(self):
        self.assertEqual(self.sign_in("tiktok"), "/#/settings?section=tiktok&signed=ok")
        self.assertEqual(self.settle("tiktok"), [])
        self.assertEqual(self.used("tiktok"), {TIKTOK_ACCOUNT: 1})
        self.refresh.assert_called_with(["tiktok", "fx"])
        self.assertTrue(self.call("GET", "settings")[1]["tiktok"]["connected"])

    def test_a_new_account_is_asked_about_and_an_answer_is_remembered(self):
        first, second, third = TIKTOK_ACCOUNT, "7580000000000000002", "7580000000000000003"
        self.world.advertisers[second] = "حساب متجر تاني"
        self.sign_in("tiktok")
        self.assertEqual(self.settle("tiktok"), ["tiktok"])
        self.assertEqual(self.used("tiktok"), {})
        options = self.call("GET", "accounts?platform=tiktok")[1]["options"]
        self.assertEqual({item["id"]: (item["on"], item["known"]) for item in options}, {first: (True, False), second: (True, False)})
        answer = [{**item, "on": item["id"] == first} for item in options]
        self.assertEqual(self.call("POST", "accounts", {"platform": "tiktok", "accounts": answer})[0], 200)
        self.sign_in("tiktok")
        self.assertEqual(self.settle("tiktok"), [])
        self.assertEqual(self.used("tiktok"), {first: 1, second: 0})
        self.world.advertisers[third] = "حساب جديد"
        self.sign_in("tiktok")
        self.assertEqual(self.settle("tiktok"), ["tiktok"])
        options = self.call("GET", "accounts?platform=tiktok")[1]["options"]
        self.assertEqual({item["id"]: item["on"] for item in options}, {first: True, second: False, third: True})

    def test_a_sign_in_without_ad_accounts_says_so(self):
        self.world.advertisers.clear()
        self.sign_in("tiktok")
        with self.assertLogs("terra.server", "WARNING"):
            self.assertEqual(self.call("POST", "settle", {"service": "tiktok"})[1], {"ask": [], "failed": ["tiktok"]})
        problem = self.call("GET", "settings")[1]["sources"]["tiktok"]["problem"]
        self.assertEqual(problem["code"], "empty")
        self.world.advertisers[TIKTOK_ACCOUNT] = "حساب الإعلانات"
        self.sign_in("tiktok")
        self.settle("tiktok")
        self.assertIsNone(self.call("GET", "settings")[1]["sources"]["tiktok"]["problem"])

    def test_google_after_its_file(self):
        self.assertEqual(self.call("POST", "google/begin", {})[1]["error"]["code"], "client")
        folder = Path(self.folder.name)
        (folder / "client_secret_1.json").write_text(CLIENT, encoding="utf-8")
        with mock.patch.dict(os.environ, {"TERRA_DASHBOARD_DOWNLOADS": str(folder)}):
            self.assertEqual(self.call("POST", "google/look", {"since": (time.time() + 60) * 1000})[1], {"found": False})
            self.assertEqual(self.call("POST", "google/look", {"since": (time.time() - 60) * 1000})[1], {"found": True, "project": "my-project"})
        self.assertEqual(self.sign_in("google"), "/#/settings?section=google&signed=ok")
        self.assertEqual(self.settle("google"), ["analytics"])  # two sites, so the owner says which
        self.assertEqual(self.used("google"), {GOOGLE_ACCOUNT: 1})
        google = self.call("GET", "settings")[1]["google"]
        self.assertEqual((google["property"], google["merchant"]["id"]), (None, "555"))
        self.assertEqual(len(self.call("GET", "google/options?service=analytics")[1]["options"]), 2)
        self.call("POST", "google/choose", {"service": "analytics", "choice": {"id": "333", "name": "الموقع"}})
        self.sign_in("google")
        self.assertEqual(self.settle("google"), [])  # the answer is remembered
        self.assertEqual(self.call("GET", "settings")[1]["google"]["property"]["id"], "333")

    def test_a_failed_sign_in_is_explained_until_the_next_try(self):
        def failure():
            return self.call("GET", "settings")[1]["tiktok"]["failure"]

        self.assertIsNone(failure())
        with self.assertLogs("terra.server", "WARNING"):
            self.assertEqual(self.sign_in("tiktok", code="guess"), "/#/settings?section=tiktok&signed=failed")
        self.assertIn("جرّب تاني", failure())
        with self.assertLogs("terra.server", "WARNING"):
            self.assertEqual(self.ask("GET", "/tiktok?error=access_denied")[1]["Location"], "/#/settings?section=tiktok&signed=failed")
        self.assertFalse(tiktok_auth.connected())
        self.sign_in("tiktok")
        self.assertIsNone(failure())

    def test_the_address_the_browser_returns_to_belongs_to_one_service(self):
        back = agree(self.call("POST", "tiktok/begin", {})[1]["url"])
        with self.assertLogs("terra.server", "WARNING"):
            headers = self.ask("GET", f"/?{urllib.parse.urlencode(back)}")[1]
        self.assertEqual(headers["Location"], "/#/settings?section=google&signed=failed")
        self.assertFalse(tiktok_auth.connected() or google_auth.connected())
        self.assertEqual(self.ask("GET", "/tiktok")[0], 404)

    def test_leaving_a_service_forgets_its_key_and_its_problem(self):
        self.sign_in("tiktok")
        db.set_setting("problem:tiktok", {"message": "x", "code": "reconnect", "detail": "", "at": "2026-12-01T00:00:00Z"})
        self.assertEqual(self.call("POST", "disconnect", {"service": "tiktok"})[0], 200)
        self.assertFalse(tiktok_auth.connected())
        self.assertIsNone(db.setting("problem:tiktok"))
