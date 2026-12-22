"""The local server answers its own page on this computer, and nobody else."""

import http.client
import json
import re
import threading
from unittest import mock

from tests.base import DashboardTest
from terra_dashboard import db, paths, reports, server


class ServerTest(DashboardTest):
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
