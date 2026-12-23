"""What the pages receive: fair comparisons, notes in plain words, and saving."""

from datetime import timedelta
from unittest import mock

from tests.base import DashboardTest
from terra_dashboard import db, insights, profit, util, views, windows
from terra_dashboard.net import ApiError


def ago(days):
    return (util.today() - timedelta(days=days)).isoformat()


class PeriodTest(DashboardTest):
    def test_a_period_never_reaches_past_today_or_too_far_back(self):
        tomorrow = (util.today() + timedelta(days=5)).isoformat()
        self.assertEqual(views.period({"from": ago(3), "to": tomorrow}), (ago(3), ago(0)))
        self.assertEqual(views.period({"from": ago(1), "to": ago(4)}), (ago(4), ago(1)))
        start, _ = views.period({"from": "2001-01-01", "to": ago(0)})
        self.assertEqual(start, ago(views.MAX_DAYS))

    def test_bad_dates_are_refused(self):
        for query in ({}, {"from": "x", "to": ago(0)}, {"from": ago(0)}, {"from": "2026-02-31", "to": ago(0)}):
            with self.assertRaises(ApiError):
                views.period(query)


class BeforeTest(DashboardTest):
    """Today is still running, so it must not be held against a whole day."""

    def test_finished_days_use_the_days_just_before(self):
        self.assertEqual(views.before({}, ago(7), ago(1)), {"from": ago(14), "to": ago(8), "until": None, "running": False})

    def test_a_period_ending_today_leaves_today_out_of_both_sides(self):
        found = views.before({}, ago(6), ago(0))
        self.assertEqual(found, {"from": ago(13), "to": ago(8), "until": ago(1), "running": False})
        both = [len(util.day_list(ago(6), found["until"])), len(util.day_list(found["from"], found["to"]))]
        self.assertEqual(both, [6, 6])

    def test_today_alone_has_nothing_fair_to_compare(self):
        found = views.before({}, ago(0), ago(0))
        self.assertTrue(found["running"])
        self.assertEqual((found["from"], found["to"]), (ago(1), ago(1)))

    def test_part_of_a_month_uses_the_same_days_of_the_month_before(self):
        with mock.patch.object(util, "today", return_value=util.to_date("2026-12-22")):
            found = views.before({"compare": "month"}, "2026-12-01", "2026-12-22")
        self.assertEqual(found, {"from": "2026-11-01", "to": "2026-11-21", "until": "2026-12-21", "running": False})

    def test_the_overview_compares_whole_days_only(self):
        self.product(1, "منتج", 100)
        self.cost(1, 0)
        db.set_setting("fees", {"default": {"percent": 0, "fixed": 0, "vat": 0}, "methods": {}})
        for number, (day, total) in enumerate(((0, 1000), (1, 100), (2, 100), (4, 90), (5, 90))):
            self.order(number + 1, ago(day), total, [(1, 1, total)])
        found = views.overview({"from": ago(2), "to": ago(0)})
        self.assertEqual(found["now"]["totals"]["sales"], 1200)
        self.assertEqual(found["before"]["now"]["sales"], 200)
        self.assertEqual(found["before"]["totals"]["sales"], 180)


    def test_unknown_ads_of_the_earlier_days_are_not_compared(self):
        for back in range(0, 14):
            self.order(back + 1, ago(back), 100, [(1, 1, 100)])
        self.campaign("tiktok", "1", "حملة")
        self.spend("tiktok", "1", ago(2), 50)
        query = {"from": ago(6), "to": ago(0)}
        self.assertIsNotNone(views.overview(query)["before"]["totals"]["ads"])
        profit.ads_known("tiktok", ago(6), ago(0))
        found = views.overview(query)["before"]
        self.assertEqual((found["totals"]["ads"], found["totals"]["ad_per_order"], found["complete"]), (None, None, False))
        self.assertGreater(found["totals"]["sales"], 0)
        self.assertEqual(views.ads(query)["before"]["spend"], {"tiktok": None, "google": None})


class NotesTest(DashboardTest):
    def test_amounts_are_marked_for_the_browser_and_plain_for_paper(self):
        text = f"صرفت {insights.money(-1234.5)} و{insights.money(2.5)} و{insights.money(7)}."
        self.assertNotIn("ريال", text)
        self.assertEqual(insights.plain(text), "صرفت 1,234 ريال و2.5 ريال و7 ريال.")

    def test_names_keep_their_own_direction(self):
        self.campaign("tiktok", "1", "Terra | حملة", state="on")
        self.spend("tiktok", "1", ago(1), 5000)
        self.order(1, ago(1), 20, [(1, 1, 20)])
        with db.writing() as connection:
            db.upsert(connection, "fx", ("currency", "day"), [{"currency": "EGP", "day": ago(1), "per_sar": 14.0}])
        found = views.overview({"from": ago(2), "to": ago(0)})
        note = next(item for item in found["notes"] if item["key"] == "waste")
        self.assertIn("«\u2068Terra | حملة\u2069»", note["text"])

    def test_every_gap_has_a_note_that_leads_to_its_fix(self):
        self.order(1, ago(1), 20, [(1, 1, 20)], method="tabby")
        notes = {item["key"]: item for item in views.overview({"from": ago(2), "to": ago(0)})["notes"]}
        self.assertEqual({"ads", "costs", "fees", "expenses"} & set(notes), {"ads", "costs", "fees", "expenses"})
        self.assertEqual(notes["costs"]["page"], "products")
        self.assertEqual(notes["fees"]["section"], "fees")
        self.assertIn("تابي", notes["fees"]["title"] + notes["fees"]["text"])

    def test_services_that_stopped_for_one_reason_are_one_note(self):
        ended = {"message": "دخول جوجل انتهى.", "code": "reconnect"}
        problems = {"google": {"name": "جوجل ادز", **ended}, "analytics": {"name": "أنلتكس", **ended},
                    "search": {"name": "سيرش كونسول", "message": "إيميل تاني", "code": "email"},
                    "merchant": {"name": "ميرشنت", "message": "مشكلة تانية", "code": ""}, "tiktok": {"name": "تيك توك", **ended}}
        with mock.patch.object(views, "problems", return_value=problems):
            notes = [item for item in views.overview({"from": ago(2), "to": ago(0)})["notes"] if item["key"].startswith("sync:")]
        self.assertEqual([(item["title"], item["section"], item["label"]) for item in notes], [
            ("جوجل ادز وأنلتكس: التحديث واقف", "google", "سجّل دخول"), ("سيرش كونسول: التحديث واقف", "search", "افتح الربط"),
            ("ميرشنت: التحديث واقف", "merchant", "افتح الربط"),
            ("تيك توك: التحديث واقف", "tiktok", "سجّل دخول")])

    def test_a_small_loss_is_not_news(self):
        db.set_setting("fees", {"default": {"percent": 0, "fixed": 0, "vat": 0}, "methods": {}})
        self.product(1, "منتج", 100)
        self.cost(1, 50)
        self.campaign("tiktok", "1", "حملة", currency="SAR")
        self.order(1, ago(1), 100, [(1, 1, 100)])
        self.spend("tiktok", "1", ago(1), 52, currency="SAR", purchases=1, value=95)
        keys = {item["key"] for item in views.overview({"from": ago(2), "to": ago(0)})["notes"]}
        self.assertNotIn("losing", keys)


class ChannelsTest(DashboardTest):
    def test_the_rate_uses_the_same_count_as_the_orders_column(self):
        with db.writing() as connection:
            db.upsert(connection, "visits", ("day", "source", "medium", "campaign", "campaign_id"), [{
                "day": ago(1), "source": "instagram", "medium": "social", "campaign": "", "campaign_id": "", "sessions": 100,
                "purchases": 7, "revenue": 90, "carts": 9, "checkouts": 8,
            }])
        for number in range(10):
            self.order(number + 1, ago(1), 20, [(1, 1, 20)])
        found = profit.channels(ago(2), ago(0))
        self.assertEqual((found["basis"], found["channels"][0]["rate"]), ("analytics", 0.07))
        for number in range(5):
            self.came_from(number + 1, ago(1), source="google")
        found = profit.channels(ago(2), ago(0))
        rates = {item["key"]: item["rate"] for item in found["channels"]}
        self.assertEqual((found["basis"], rates["instagram"]), ("store", 0.0))


class SavingTest(DashboardTest):
    def test_a_cost_is_checked_before_it_is_saved(self):
        self.product(1, "منتج", 20)
        good = {"product_id": "1", "amount": "٢٦٠", "currency": "EGP", "customers": "5"}
        views.save_cost(good)
        self.assertEqual(db.row("SELECT amount, customers FROM product_costs"), {"amount": 260.0, "customers": 5.0})
        for wrong in ({"product_id": "9"}, {"amount": "-1"}, {"amount": "abc"}, {"customers": "0"}, {"currency": "XYZ"},
                      {"valid_from": "2026-13-01"}):
            with self.assertRaises(ApiError, msg=wrong):
                views.save_cost({**good, **wrong})
        self.assertEqual(db.value("SELECT count(*) FROM product_costs"), 1)

    def test_an_expense_is_checked_before_it_is_saved(self):
        good = {"name": "مرتب", "category": "مرتبات", "amount": "3000", "currency": "EGP", "start_month": "2026-10"}
        views.save_expense(good)
        for wrong in ({"name": " "}, {"amount": "0"}, {"currency": ""}, {"start_month": "2026-1"}, {"end_month": "2026-09"}):
            with self.assertRaises(ApiError, msg=wrong):
                views.save_expense({**good, **wrong})
        held = db.row("SELECT id, name FROM expenses")
        views.save_expense({**good, "id": held["id"], "name": "مرتب جديد"})
        self.assertEqual([item["name"] for item in db.rows("SELECT name FROM expenses")], ["مرتب جديد"])

    def test_fees_and_rates_out_of_range_are_refused(self):
        for wrong in ({"fees": {"default": {"percent": 80, "fixed": 0, "vat": 15}}}, {"fx_manual": {"EGP": 1e9}}):
            with self.assertRaises(ApiError, msg=wrong):
                views.save_settings(wrong)
        views.save_settings({"fees": {"default": {"percent": 2.2, "fixed": 0.5, "vat": 15}}, "fx_manual": {"EGP": "14.5"},
                             "sync_minutes": 1})
        self.assertEqual(db.setting("fees")["default"]["percent"], 2.2)
        self.assertEqual(db.setting("fx_manual"), {"EGP": 14.5})
        self.assertEqual(db.setting("sync_minutes"), 10)

    def test_the_owner_is_asked_only_for_fees_nobody_published(self):
        def step():
            return next((item for item in views.setup() if item["key"] == "fees"), None)

        self.order(1, ago(1), 20, [(1, 1, 20)])
        self.assertIsNone(step())
        self.order(2, ago(1), 20, [(1, 1, 20)], method="tamara")
        self.assertIn("تمارا", step()["title"])
        views.save_settings({"fees": {"methods": {"tamara": {"percent": "7", "fixed": "1.5", "vat": "15"}}}})
        self.assertIsNone(step())

    def test_the_fees_page_tells_what_the_network_of_the_cards_is_worth(self):
        self.order(1, ago(1), 100, [(1, 1, 100)])
        self.order(2, ago(40), 100, [(1, 1, 100)])
        self.order(3, ago(1), 100, [(1, 1, 100)], method="mada")
        page = views.settings()
        self.assertTrue(page["fees"]["asks_share"])
        self.assertAlmostEqual(page["fees"]["month"]["mada"], 1.9 * 1.15)
        self.assertAlmostEqual(page["fees"]["month"]["cards"], 3 * 1.15)
        self.assertEqual([(item["method"], item["source"]) for item in page["methods"]], [("card", "published"), ("mada", "published")])
        views.save_settings({"fees": {"default": {"percent": "1", "fixed": "", "vat": "15"}}})
        self.assertFalse(views.settings()["fees"]["asks_share"])

    def test_the_share_of_mada_is_checked_and_empty_fees_mean_the_published_ones(self):
        for wrong in ("101", "-1"):
            with self.assertRaises(ApiError) as caught:
                views.save_settings({"fees": {"mada_share": wrong}})
            self.assertEqual(caught.exception.code, "share")
        views.save_settings({"fees": {"default": None, "methods": {}, "mada_share": "٦٠"}})
        self.assertEqual(db.setting("fees"), {"default": None, "methods": {}, "mada_share": 60.0})
        views.save_settings({"fees": {"mada_share": "0"}})
        self.assertEqual(db.setting("fees")["mada_share"], 0)
        views.save_settings({"fees": {"default": {"percent": "", "fixed": "", "vat": "15"}, "methods": {}, "mada_share": ""}})
        self.assertIsNone(db.setting("fees"))

    def test_the_statement_adds_up_line_by_line(self):
        self.product(1, "منتج", 100)
        self.cost(1, 40)
        db.set_setting("fees", {"default": {"percent": 2, "fixed": 0, "vat": 0}, "methods": {}})
        month = util.add_months(util.month_of(util.today()), -1)
        self.expense("مرتب", 300, start=month)
        self.campaign("tiktok", "1", "حملة", currency="SAR")
        for day in util.day_list(*util.month_bounds(month))[:10]:
            self.order(day, day, 100, [(1, 1, 100)])
            self.spend("tiktok", "1", day, 10, currency="SAR", purchases=1, value=100)
        found = next(item for item in views.statement(month)["months"] if item["month"] == month)
        totals = found["totals"]
        left = totals["sales"] - totals["cost"] - totals["fees"] - sum(found["platforms"].values()) - sum(
            item["sar"] for item in found["expenses"])
        self.assertAlmostEqual(left, totals["profit"], places=6)
        self.assertAlmostEqual(totals["profit"], 1000 - 400 - 20 - 100 - 300, places=6)


class WindowsTest(DashboardTest):
    def test_only_an_installed_copy_can_start_with_windows(self):
        self.assertIsNone(windows.root())
        self.assertIsNone(views.settings()["startup"])
        views.save_settings({"startup": True})
        self.assertIsNone(views.settings()["startup"])
        self.assertEqual(windows.setup(), 1)

    def test_a_refusal_by_windows_is_told_plainly(self):
        with mock.patch.object(windows, "start_with_windows", side_effect=OSError("denied")):
            with self.assertRaises(ApiError) as caught:
                views.save_settings({"startup": True})
        self.assertEqual(caught.exception.code, "startup")
