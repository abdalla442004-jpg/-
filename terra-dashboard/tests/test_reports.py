"""The monthly PDF: its page, its printing, and when it is made by itself."""

import os
import stat
import sys
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

from tests.base import DashboardTest
from terra_dashboard import db, paths, report_page, reports, util
from terra_dashboard.net import ApiError

MONTH = "2026-11"
PDF = b"%PDF-1.4\n1 0 obj\nendobj\n%%EOF\n"


def on(day):
    return mock.patch.object(util, "today", return_value=date.fromisoformat(day))


class ThreeMonths(DashboardTest):
    def setUp(self):
        super().setUp()
        self.product(1, "منتج", 100)
        self.cost(1, 40)
        db.set_setting("fees", {"default": {"percent": 2, "fixed": 0, "vat": 0}, "methods": {}})
        self.campaign("tiktok", "1", "حملة", currency="SAR")
        for day in util.day_list("2026-10-01", "2026-12-22"):
            self.order(day, day, 100, [(1, 1, 100)])
            self.spend("tiktok", "1", day, 10, currency="SAR", purchases=1, value=100)


class ReportsTest(ThreeMonths):
    def page(self, start="2026-11-01", end="2026-11-30"):
        return report_page.build(MONTH, start, end)

    def browser(self, body):
        """A stand-in for Edge that runs the given Python lines."""
        script = Path(self.folder.name) / "browser"
        script.write_text(f"#!{sys.executable}\nimport sys, time, pathlib\n"
                          "target = pathlib.Path(next(a for a in sys.argv if a.startswith('--print-to-pdf=')).split('=', 1)[1])\n"
                          + body, encoding="utf-8")
        script.chmod(script.stat().st_mode | stat.S_IXUSR)
        return mock.patch.dict(os.environ, {"TERRA_DASHBOARD_BROWSER": str(script), "TERRA_DASHBOARD_BROWSER_ARGS": ""})

    def test_the_page_says_the_same_numbers(self):
        self.expense("مرتب", 300, start=MONTH, end=MONTH)
        text = self.page()
        # 30 orders of 100: 40 cost, 2 fees and 10 ads each, then 300 fixed.
        self.assertIn("كسبان", text)
        self.assertIn('<bdi dir="ltr">1,140</bdi> <small>ريال</small>', text)
        self.assertIn("▼", text)
        self.assertIn("مرتب", text)
        self.assertIn("نوفمبر 2026", text)

    def test_the_page_says_which_fees_it_used(self):
        self.assertNotIn("لارم", self.page())  # the owner wrote their own
        db.set_setting("fees", None)
        text = self.page()
        self.assertIn("رسوم لارم المعلنة: مدى 0.9% وريال، وفيزا وماستركارد 2% وريال", text)
        self.assertIn("محسوبة بسعر فيزا", text)
        db.set_setting("fees", {"mada_share": 60})
        self.assertIn("محسوبة على إن 60% منها مدى", self.page())
        self.order("late", "2026-11-03", 50, [(1, 1, 50)], method="tamara")
        self.assertIn("عمولة تمارا", self.page())

    def test_names_from_outside_are_never_markup(self):
        self.product(2, '<img src=x onerror="alert(1)">', 50)
        self.order("bad", "2026-11-05", 50, [(2, 1, 50)])
        with db.writing() as connection:
            connection.execute("UPDATE order_items SET name='<script>x</script>' WHERE product_id='2'")
            connection.execute("UPDATE campaigns SET name='<b onclick=x>حملة</b>'")
        self.expense("<i>مصروف</i>", 10, start=MONTH)
        text = self.page()
        for wrong in ("<script", "<img", "<b onclick", "<i>مصروف"):
            self.assertNotIn(wrong, text)
        self.assertIn("&lt;img src=x", text)

    def test_google_search_has_a_part_once_it_is_linked(self):
        self.assertNotIn(">بحث جوجل<", self.page())
        with db.writing() as connection:
            connection.executemany("INSERT INTO searches VALUES (?, ?, ?, ?, ?, ?)", [
                ("2026-10-01", "all", "", 100, 2000, 9.0), ("2026-11-03", "all", "", 120, 4000, 7.5),
                ("2026-11-03", "query", "<b>اشتراك</b>", 90, 1000, 3.0), ("2026-11-03", "page", "https://terra-stores.com/x", 90, 1000, 3.0)])
        text = self.page()
        self.assertIn(">بحث جوجل<", text)
        self.assertIn("&lt;b&gt;اشتراك", text)
        self.assertIn("زاد", text.split(">بحث جوجل<")[1][:900])
        self.assertNotIn("https://", text)

    def test_the_page_loads_nothing_from_outside(self):
        text = self.page()
        self.assertIn("default-src 'none'", text)
        self.assertNotIn("http://", text.replace("http://www.w3.org", ""))
        self.assertNotIn("https://", text)

    def test_a_running_month_counts_finished_days_only(self):
        with on("2026-12-22"):
            self.assertEqual(reports._covered("2026-12"), ("2026-12-01", "2026-12-21"))
            self.assertEqual(reports._covered("2026-11"), ("2026-11-01", "2026-11-30"))
        with on("2026-12-01"):
            self.assertIsNone(reports._covered("2026-12"))
            self.assertEqual([item["month"] for item in reports.available()["months"]], ["2026-11", "2026-10"])

    def test_what_is_missing_is_written_on_the_page(self):
        self.order("extra", "2026-11-03", 50, [(7, 1, 50)])
        text = self.page()
        self.assertIn("الربح لحد دلوقتي", text)
        self.assertIn("تكلفة منتج واحد", text)

    def test_months_with_missing_numbers_are_named_under_the_bars(self):
        self.assertNotIn("محسوب من غير الأرقام الناقصة", self.page())
        self.order("extra", "2026-10-03", 50, [(7, 1, 50)])
        self.assertIn("صافي أكتوبر محسوب من غير الأرقام الناقصة", self.page())
        self.order("more", "2026-11-03", 50, [(7, 1, 50)])
        self.assertIn("صافي كل الشهور دي محسوب من غير الأرقام الناقصة", self.page())

    @unittest.skipIf(os.name == "nt", "the stand-in browser is a shell script")
    def test_the_file_is_saved_and_found_again(self):
        with on("2026-12-22"), self.browser(f"target.write_bytes({PDF!r})"):
            name = reports.make(MONTH)["file"]
            self.assertEqual(reports.find(name).read_bytes(), PDF)
            entry = next(item for item in reports.available()["months"] if item["month"] == MONTH)
        self.assertEqual((entry["file"], entry["partial"]), (name, False))
        self.assertEqual(list(paths.data_dir().glob("print-*")), [])

    @unittest.skipIf(os.name == "nt", "the stand-in browser is a shell script")
    def test_a_browser_that_stays_open_is_closed(self):
        with on("2026-12-22"), self.browser(f"target.write_bytes({PDF!r}); time.sleep(60)"):
            self.assertTrue(reports.make(MONTH)["file"])

    @unittest.skipIf(os.name == "nt", "the stand-in browser is a shell script")
    def test_half_a_file_is_not_a_report(self):
        with on("2026-12-22"), mock.patch.object(reports, "WAIT_SECONDS", 1), self.browser("target.write_bytes(b'%PDF-1.4 half')"):
            with self.assertRaises(ApiError) as caught:
                reports.make(MONTH)
        self.assertEqual(caught.exception.code, "print")

    def test_without_a_browser_it_says_what_is_needed(self):
        with on("2026-12-22"), mock.patch.object(reports, "browser", return_value=None):
            with self.assertRaises(ApiError) as caught:
                reports.make(MONTH)
        self.assertEqual(caught.exception.code, "no_browser")

    def test_a_wrong_month_is_refused(self):
        for wrong in ("", "2026-13", "../x", "2026-1", "1999-01"):
            with self.assertRaises(ApiError):
                reports.make(wrong)


class ByItselfTest(ThreeMonths):
    def setUp(self):
        super().setUp()
        self.made = []
        patch = mock.patch.object(reports, "make", side_effect=self._make)
        patch.start()
        self.addCleanup(patch.stop)

    def _make(self, month):
        self.made.append(month)
        db.set_setting(f"report:{month}", {"at": util.now_iso(), "until": util.month_bounds(month)[1]})

    def ready(self, finished="2026-12-03T06:00:00Z", ads="2026-12-03", since="2026-11-10"):
        db.set_setting("first_used", since)
        db.set_setting("ads_until:tiktok", ads)
        db.log_sync("store", finished, True, "")
        with db.writing() as connection:
            connection.execute("UPDATE sync_log SET finished_at=?", (finished,))

    def test_last_month_is_made_once_its_numbers_are_in(self):
        self.ready()
        with on("2026-12-03"):
            reports.after_refresh("store")
            reports.after_refresh("tiktok")
        self.assertEqual(self.made, ["2026-11"])

    def test_it_waits_for_the_numbers_to_settle(self):
        self.ready()
        with on("2026-12-02"):
            reports.after_refresh("store")
        self.assertEqual(self.made, [])
        self.ready(ads="2026-11-28")
        with on("2026-12-04"):
            reports.after_refresh("store")
        self.assertEqual(self.made, [])
        self.ready(finished="2026-11-30T06:00:00Z")
        with on("2026-12-04"):
            reports.after_refresh("store")
        self.assertEqual(self.made, [])

    def test_a_month_before_the_dashboard_is_left_for_the_owner(self):
        self.ready(since="2026-12-22")
        with on("2026-12-22"):
            reports.after_refresh("store")
        self.assertEqual(self.made, [])

    def test_a_failure_is_tried_again_the_next_day_only(self):
        self.ready()
        with mock.patch.object(reports, "make", side_effect=ApiError("لا", code="print")) as make, self.assertLogs("terra.reports"):
            with on("2026-12-03"):
                reports.after_refresh("store")
                reports.after_refresh("store")
            self.assertEqual(make.call_count, 1)
            with on("2026-12-04"):
                reports.after_refresh("store")
            self.assertEqual(make.call_count, 2)

    def test_it_can_be_turned_off(self):
        self.ready()
        db.set_setting("report_auto", False)
        with on("2026-12-03"):
            reports.after_refresh("store")
        self.assertEqual(self.made, [])
