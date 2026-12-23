"""Every connection, tried against stand-in services: reading, repeating,
failing, and changing campaigns only after a confirmation."""

import json
import os
import time
import urllib.parse
from datetime import timedelta
from pathlib import Path
from unittest import mock

from tests.base import DashboardTest
from tests.fake_apis import GOOGLE_ACCOUNT, STORE_KEY, TIKTOK_ACCOUNT, FakeServices, World, agree
from terra_dashboard import control, db, profit, sync, util, vault
from terra_dashboard.connectors import fx, ga4, google_ads, google_auth, merchant, signin, store, tiktok, tiktok_auth
from terra_dashboard.net import ApiError

CLIENT = json.dumps({"installed": {
    "client_id": "123-abc.apps.googleusercontent.com", "client_secret": "not-a-real-secret", "project_id": "my-project",
}})


def quiet(text, share=None):
    pass


def connect_google():
    google_auth.save_client(CLIENT)
    return google_auth.finish(**agree(google_auth.begin("http://127.0.0.1:8790/")))


def connect_tiktok():
    tiktok_auth.finish(**agree(tiktok_auth.begin("http://127.0.0.1:8790/tiktok")))
    return tiktok.accounts()


def choose(accounts):
    with db.writing() as connection:
        db.upsert(connection, "ad_accounts", ("platform", "id"), accounts)


class Connected(DashboardTest):
    days, per_day = 40, 25

    def setUp(self):
        super().setUp()
        google_auth._token.clear()
        tiktok_auth._talk.clear()
        self.services = FakeServices(World(days=self.days, per_day=self.per_day))
        self.world = self.services.world
        self.services.__enter__()
        self.addCleanup(self.services.__exit__)

    def called(self, part, method=None):
        return [call for call in self.world.calls if part in call[1] and method in (None, call[0])]


class StoreTest(Connected):
    def test_connect_and_read_everything(self):
        found = store.connect(f"  {STORE_KEY} ")
        self.assertEqual(found["orders"], len(self.world.orders))
        store.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM orders"), len(self.world.orders))
        self.assertEqual(db.value("SELECT count(*) FROM products"), len(self.world.products))
        start, end = "2000-01-01", util.today().isoformat()
        expected = sum(order["total"] for order in self.world.paid(start, end))
        totals = profit.summary((util.today().replace(day=1)).isoformat(), end)["totals"]
        everything = db.value("SELECT sum(total) FROM orders WHERE status='completed'")
        self.assertAlmostEqual(everything, expected, places=1)
        self.assertGreater(totals["sales"], 0)
        self.assertTrue(db.setting("store_history_done"))
        check = db.setting("store_check")
        self.assertAlmostEqual(check["ours"], check["theirs"], places=1)

    def test_nothing_about_customers_is_saved(self):
        store.connect(STORE_KEY)
        store.sync(quiet)
        db.connect().execute("PRAGMA wal_checkpoint(TRUNCATE)")
        saved = (self.folder.name + "/terra.db")
        with open(saved, "rb") as handle:
            content = handle.read()
        for private in ("سري", "+966500000000", "secret@example.com", "ملاحظة"):
            self.assertNotIn(private.encode(), content)

    def test_wrong_key_is_explained_and_not_saved(self):
        with self.assertRaises(ApiError) as caught:
            store.connect("terra_live_wrong_key_000000")
        self.assertEqual(caught.exception.status, 401)
        self.assertIn("المفتاح", caught.exception.message)
        self.assertFalse(store.connected())

    def test_history_continues_after_it_was_cut(self):
        store.connect(STORE_KEY)
        real, seen = store._get, []

        def cut(path, credentials, **params):
            seen.append(path)
            if len(seen) > 9:
                raise ApiError("انقطع", code="offline")
            return real(path, credentials, **params)

        with mock.patch.object(store, "_get", cut), self.assertRaises(ApiError):
            store.sync(quiet)
        part = db.value("SELECT count(*) FROM orders")
        self.assertTrue(0 < part < len(self.world.orders))
        self.assertTrue(db.setting("store_history_from"))
        self.assertTrue(profit.summary("2000-01-01", "2000-01-02")["gaps"]["store_loading"])
        store.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM orders"), len(self.world.orders))
        self.assertIsNone(db.setting("store_history_from"))

    def test_a_later_refund_is_noticed(self):
        store.connect(STORE_KEY)
        store.sync(quiet)
        order = next(item for item in self.world.orders if item["status"] == "completed")
        order["status"] = "refunded"
        store.sync(quiet)
        self.assertEqual(db.value("SELECT status FROM orders WHERE id=?", str(order["id"])), "refunded")

    def test_a_repeated_refresh_is_short(self):
        store.connect(STORE_KEY)
        store.sync(quiet)
        store.sync(quiet)
        self.world.calls.clear()
        store.sync(quiet)
        self.assertLess(len(self.called("/store/orders")), 4)

    def test_a_store_that_lists_the_oldest_first(self):
        self.world.orders.reverse()
        store.connect(STORE_KEY)
        store.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM orders"), len(self.world.orders))
        store.sync(quiet)
        self.world.orders.append({**self.world.orders[-1], "id": 999999, "number": "TR-999999", "status": "completed"})
        self.world.calls.clear()
        store.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM orders WHERE id='999999'"), 1)
        self.assertLess(len(self.called("/store/orders")), 5)

    def test_nothing_is_skipped_after_a_long_time_off(self):
        store.connect(STORE_KEY)
        store.sync(quiet)
        with db.writing() as connection:
            connection.execute("DELETE FROM orders WHERE day > ?", ((util.today() - timedelta(days=30)).isoformat(),))
        db.set_setting("store_read_until", (util.today() - timedelta(days=30)).isoformat())
        with mock.patch.object(store, "_recheck_days", return_value=3):
            store.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM orders"), len(self.world.orders))

    def test_unexpected_reply_reports_names_only(self):
        self.world.fail["/store/orders"] = (200, {"data": [{"strange": "سري جدا", "money": 5}]})
        with self.assertRaises(ApiError) as caught:
            store.connect(STORE_KEY)
        self.assertEqual(caught.exception.code, "shape")
        report = sync.problem_report()
        self.assertIn("strange", report)
        self.assertNotIn("سري جدا", report)
        self.assertNotIn(STORE_KEY, report)


class GoogleTest(Connected):
    def test_sign_in(self):
        self.assertEqual(connect_google(), ["ads", "analytics", "merchant"])
        self.assertTrue(google_auth.connected())
        self.assertEqual(vault.get("google")["refresh_token"], "refresh-1")

    def test_sign_in_needs_our_own_request(self):
        google_auth.save_client(CLIENT)
        with self.assertRaises(ApiError):
            google_auth.finish("made-up-state", "good-code")

    def test_refused_and_ended_sign_in(self):
        google_auth.save_client(CLIENT)
        state = urllib.parse.parse_qs(urllib.parse.urlsplit(google_auth.begin("http://127.0.0.1:8790/")).query)["state"][0]
        with self.assertRaises(ApiError):
            google_auth.finish(state, "", "access_denied")
        connect_google()
        vault.put("google", {**vault.get("google"), "refresh_token": "expired"})
        google_auth._token.clear()
        with self.assertRaises(ApiError) as caught:
            google_auth.access_token()
        self.assertEqual(caught.exception.code, "reconnect")
        self.assertEqual(db.setting("google_problem"), "invalid_grant")

    def test_the_downloaded_file_is_found_alone(self):
        folder = Path(self.folder.name) / "downloads"
        folder.mkdir()
        now = time.time()

        def file(name, text, at):
            (folder / name).write_text(text, encoding="utf-8")
            os.utime(folder / name, (at, at))

        with mock.patch.dict(os.environ, {"TERRA_DASHBOARD_DOWNLOADS": str(folder)}):
            self.assertIsNone(google_auth.look(now - 60))
            file("client_secret_old.json", CLIENT.replace("my-project", "another"), now - 3600)
            file("invoice.json", CLIENT, now)
            self.assertIsNone(google_auth.look(now - 60))
            file("client_secret_1.json", json.dumps({"web": {}}), now - 5)
            with self.assertRaises(ApiError) as caught:
                google_auth.look(now - 60)
            self.assertIn("Desktop", caught.exception.message)
            self.assertIsNone(google_auth.client())
            file("client_secret_2 (1).json", CLIENT, now)
            self.assertEqual(google_auth.look(now - 60), {"project": "my-project"})
        self.assertEqual(google_auth.client()["project"], "my-project")
        self.assertEqual(len(list(folder.iterdir())), 4)  # the owner's files stay where they are
        with mock.patch.dict(os.environ, {"TERRA_DASHBOARD_DOWNLOADS": str(folder / "missing")}):
            self.assertIsNone(google_auth.look(now - 60))

    def test_wrong_client_file(self):
        for text, word in (("nothing", "JSON"), (json.dumps({"web": {}}), "Desktop"), ("{}", "ناقص")):
            with self.assertRaises(ApiError) as caught:
                google_auth.save_client(text)
            self.assertIn(word, caught.exception.message)

    def test_ads(self):
        connect_google()
        accounts = google_ads.accounts()
        self.assertEqual([item["id"] for item in accounts], [GOOGLE_ACCOUNT])
        choose(accounts)
        google_ads.sync(quiet)
        spent = sum(item["spend"] for (platform, _, _), item in self.world.ads.items() if platform == "google")
        self.assertAlmostEqual(db.value("SELECT sum(spend) FROM ad_daily WHERE platform='google'"), spent, places=1)
        self.assertEqual(db.setting("gads_goals"), {"count": 1, "purchase": 0, "primary": 0})
        self.assertEqual(db.value("SELECT budget FROM campaigns WHERE id='21000000001'"), 192)

    def test_only_purchases_are_counted_as_orders(self):
        connect_google()
        choose(google_ads.accounts())
        day = util.today().isoformat()
        entry = self.world.ads["google", "21000000001", day]
        entry.update(purchases=3, value=120.0, clicks=40)
        saved = "SELECT purchases, value FROM ad_daily WHERE campaign_id='21000000001' AND day=?"
        google_ads.sync(quiet)
        self.assertEqual(db.row(saved, day), {"purchases": 3, "value": 120.0})
        self.assertEqual(db.value("SELECT sum(purchases) FROM ad_daily WHERE platform='google'"), 3)

        # When Google does not tell the goals apart, its own total is kept.
        ask = google_ads.search

        def refuse(customer, query, login=""):
            if "conversion_action_category" in query:
                raise ApiError("لا", status=400)
            return ask(customer, query, login)
        with mock.patch.object(google_ads, "search", refuse), self.assertLogs("terra.google", "WARNING"):
            google_ads.sync(quiet)
        self.assertEqual(db.row(saved, day), {"purchases": 43, "value": 120.0})

    def test_ads_moves_to_the_next_version_when_one_is_retired(self):
        connect_google()
        db.set_setting("gads_version", 24)
        self.assertTrue(google_ads.accounts())
        self.assertEqual(db.setting("gads_version"), 26)

    def test_ads_access_not_given_yet(self):
        connect_google()
        self.world.fail["/ads/"] = (403, {"error": {"code": 403, "message": "Denied", "status": "PERMISSION_DENIED", "details": [
            {"errors": [{"errorCode": {"authorizationError": "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION"}}]}]}})
        with self.assertRaises(ApiError) as caught:
            google_ads.accounts()
        self.assertEqual(caught.exception.code, "access")
        self.assertIn("خطوات التجهيز", caught.exception.message)

    def test_a_service_that_was_not_enabled(self):
        connect_google()
        self.world.fail["/gaadmin/"] = (403, {"error": {"code": 403, "status": "PERMISSION_DENIED",
                                         "message": "Google Analytics Admin API has not been used in project 1 before or it is disabled."}})
        with self.assertRaises(ApiError) as caught:
            ga4.properties()
        self.assertEqual(caught.exception.code, "disabled")
        self.assertIn("خطوات التجهيز", caught.exception.message)

    def test_analytics(self):
        connect_google()
        self.assertEqual([item["id"] for item in ga4.properties()], ["333", "444"])
        db.set_setting("ga_property", {"id": "333", "name": "الموقع"})
        ga4.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM order_sources"), len(self.world.transactions))
        self.assertAlmostEqual(
            db.value("SELECT sum(sessions) FROM visits"), sum(item["sessions"] for item in self.world.visits), places=0)
        before = db.value("SELECT count(*) FROM visits")
        ga4.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM visits"), before)

    def test_merchant(self):
        connect_google()
        self.assertEqual(merchant.accounts(), [{"id": "555", "name": "متجري"}])
        db.set_setting("merchant_account", {"id": "555", "name": "متجري"})
        self.world.fail["/merchant/reports"] = (401, {"error": {"code": 401, "status": "UNAUTHENTICATED",
            "message": "GCP project with id x is not registered with the merchant account."}})
        with self.assertRaises(ApiError) as caught:
            merchant.sync(quiet)
        self.assertEqual(caught.exception.code, "unregistered")
        merchant.register("555", "owner@example.com")
        merchant.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM merchant_products"), len(self.world.products))
        self.assertEqual(db.value("SELECT count(*) FROM merchant_issues"), 1)
        self.assertGreater(db.value("SELECT sum(clicks) FROM merchant_daily"), 0)


class TikTokTest(Connected):
    def test_connect_and_read(self):
        accounts = connect_tiktok()
        self.assertEqual([item["id"] for item in accounts], [TIKTOK_ACCOUNT])
        choose(accounts)
        tiktok.sync(quiet)
        spent = sum(item["spend"] for (platform, _, _), item in self.world.ads.items() if platform == "tiktok")
        self.assertAlmostEqual(db.value("SELECT sum(spend) FROM ad_daily WHERE platform='tiktok'"), spent, places=1)
        self.assertEqual(db.value("SELECT count(*) FROM ad_groups"), len(self.world.groups))
        self.assertEqual(db.value("SELECT kind FROM campaigns WHERE id='1890000000000001'"), "SEARCH")
        self.assertEqual(db.setting("ads_until:tiktok"), util.today().isoformat())
        self.assertEqual(db.setting("ads_from:tiktok"), (util.today() - timedelta(days=tiktok.HISTORY_DAYS)).isoformat())
        tiktok.sync(quiet)
        self.assertEqual(db.setting("ads_from:tiktok"), (util.today() - timedelta(days=tiktok.HISTORY_DAYS)).isoformat())

    def test_the_sign_in_page_is_tiktoks_and_carries_no_secret(self):
        address = tiktok_auth.begin("http://127.0.0.1:8790/tiktok")
        self.assertTrue(address.startswith(f"{self.services.base}/portal/mcp-tt4b-authorize?"))
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(address).query))
        self.assertEqual((query["response_type"], query["scope"], query["code_challenge_method"]), ("code", "mcp:tt4b", "S256"))
        self.assertEqual(query["redirect_uri"], "http://127.0.0.1:8790/tiktok")
        self.assertNotIn(signin._waiting[query["state"]]["proof"], address)
        self.assertFalse(tiktok_auth.connected())

    def test_only_an_answer_to_our_own_request_is_taken(self):
        address = tiktok_auth.begin("http://127.0.0.1:8790/tiktok")
        back = agree(address)
        for wrong in ({**back, "state": "made-up"}, {**back, "code": "guess"}):
            with self.assertRaises(ApiError):
                tiktok_auth.finish(**wrong)
        with self.assertRaises(ApiError):  # one state, one try
            tiktok_auth.finish(**back)
        back = agree(tiktok_auth.begin("http://127.0.0.1:8790/tiktok"))
        with self.assertRaises(ApiError):  # another service's answer
            google_auth.finish(**back)
        back = agree(tiktok_auth.begin("http://127.0.0.1:8790/tiktok"))
        signin._waiting[back["state"]]["at"] -= signin.LIFETIME + 1
        with self.assertRaises(ApiError):
            tiktok_auth.finish(**back)
        self.assertFalse(tiktok_auth.connected())

    def test_the_owner_changed_their_mind(self):
        state = agree(tiktok_auth.begin("http://127.0.0.1:8790/tiktok"))["state"]
        with self.assertRaises(ApiError) as caught:
            tiktok_auth.finish(state, error="access_denied")
        self.assertEqual(caught.exception.code, "access_denied")
        self.assertIn("اتلغت", caught.exception.message)

    def test_an_address_that_is_not_tiktoks_is_ignored(self):
        with mock.patch.object(tiktok_auth, "SERVER", "https://business-api.tiktok.com/open_mcp/tt-ads-mcp-layer"):
            for fine in ("https://business-api.tiktok.com/x", "https://ads.tiktok.com/x"):
                self.assertEqual(tiktok_auth._theirs(fine), fine)
            for wrong in ("https://tiktok.com.evil.example/x", "https://eviltiktok.com/x", "http://ads.tiktok.com/x", "javascript:x", "", None):
                self.assertEqual(tiktok_auth._theirs(wrong), "", wrong)

    def test_the_key_is_renewed_before_it_ends_and_after_a_refusal(self):
        connect_tiktok()
        first = vault.get("tiktok")
        self.assertEqual((first["access"], first["refresh"]), ("access-1", "refresh-1"))
        vault.put("tiktok", {**first, "until": time.time() + 30})
        self.assertEqual(len(tiktok.accounts()), 1)
        self.assertEqual(vault.get("tiktok")["refresh"], "refresh-2")
        self.world.tiktok["access"] = "changed-over-there"
        self.assertEqual(len(tiktok.accounts()), 1)
        self.assertEqual(vault.get("tiktok")["access"], "access-3")

    def test_an_ended_sign_in_asks_for_a_new_one(self):
        choose(connect_tiktok())
        self.world.tiktok.update(access="gone", refresh="gone")
        with self.assertRaises(ApiError) as caught:
            tiktok.sync(quiet)
        self.assertEqual(caught.exception.code, "reconnect")
        self.assertIn("سجّل دخول", caught.exception.message)
        self.assertEqual(connect_tiktok()[0]["id"], TIKTOK_ACCOUNT)
        tiktok.sync(quiet)

    def test_a_forgotten_conversation_starts_again(self):
        connect_tiktok()
        self.world.tiktok["session"] += 5
        self.assertEqual(len(tiktok.accounts()), 1)

    def test_a_reply_is_read_without_waiting_for_the_line_to_close(self):
        connect_tiktok()
        self.world.hold = 4
        began = time.monotonic()
        self.assertEqual(len(tiktok.accounts()), 1)
        self.assertLess(time.monotonic() - began, 3)

    def test_every_page_is_read_and_a_missing_row_is_noticed(self):
        choose(connect_tiktok())
        with mock.patch.object(tiktok, "PAGE", 7):
            tiktok.sync(quiet)
        spent = sum(item["spend"] for (platform, _, _), item in self.world.ads.items() if platform == "tiktok")
        self.assertAlmostEqual(db.value("SELECT sum(spend) FROM ad_daily WHERE platform='tiktok'"), spent, places=1)
        self.world.fail["/tiktok/tool/report_integrated_get"] = {
            "code": 0, "message": "OK", "data": {"list": [], "page_info": {"total_number": 90, "total_page": 1}}}
        with self.assertRaises(ApiError) as caught:
            tiktok.sync(quiet)
        self.assertEqual(caught.exception.code, "partial")
        self.assertAlmostEqual(db.value("SELECT sum(spend) FROM ad_daily WHERE platform='tiktok'"), spent, places=1)

    def test_an_account_that_was_not_agreed_to(self):
        account = {**connect_tiktok()[0], "id": "7580000000000000009"}
        with self.assertRaises(ApiError) as caught:
            tiktok.look(account, "1890000000000001")
        self.assertEqual(caught.exception.code, "permission")

    def test_an_unexpected_reply(self):
        connect_tiktok()
        with self.assertRaises(ApiError) as caught:
            tiktok_auth.call("no_such_tool", {"advertiser_id": TIKTOK_ACCOUNT})
        self.assertEqual(caught.exception.code, "unreadable")

    def test_the_known_addresses_do_when_the_server_does_not_describe_itself(self):
        described = tiktok_auth._places()
        self.world.fail["/.well-known/"] = (404, {})
        self.assertEqual(tiktok_auth._places(), described)
        self.assertEqual(connect_tiktok()[0]["id"], TIKTOK_ACCOUNT)

    def test_leaving_cancels_the_keys_at_tiktok_too(self):
        connect_tiktok()
        tiktok_auth.disconnect()
        self.assertEqual((self.world.tiktok["access"], self.world.tiktok["refresh"]), ("", ""))
        with self.assertRaises(ApiError) as caught:
            tiktok.accounts()
        self.assertEqual(caught.exception.code, "not_connected")
        connect_tiktok()
        self.world.fail["/tiktok/"] = (500, {})
        tiktok_auth.disconnect()  # an answer from TikTok is not needed for the keys to go
        self.assertFalse(tiktok_auth.connected())
        tiktok_auth.disconnect()


class RatesTest(Connected):
    def test_today_and_past_days(self):
        self.campaign("tiktok", "1", "حملة")
        for back in range(1, 25):
            day = util.today() - timedelta(days=back)
            self.spend("tiktok", "1", day.isoformat(), 100)
        fx.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM fx WHERE currency='EGP'"), 25)
        self.assertAlmostEqual(db.value("SELECT per_sar FROM fx WHERE currency='EGP' ORDER BY day DESC LIMIT 1"),
                               14 + util.today().day / 100)
        self.assertEqual(fx.days_missing(), [])
        self.world.calls.clear()
        fx.sync(quiet)
        self.assertEqual(len(self.called("/fx/")), 1)

    def test_a_day_the_list_misses_takes_the_closest_one(self):
        # The list of the fake service has no 13th of any month.
        month = util.add_months(util.month_of(util.today()), -1)
        for day in ("12", "13", "14"):
            self.spend("tiktok", "1", f"{month}-{day}", 100)
        fx.sync(quiet)
        held = {row["day"][-2:]: row["per_sar"] for row in db.rows("SELECT day, per_sar FROM fx WHERE currency='EGP' AND day LIKE ?", f"{month}-%")}
        self.assertEqual(held, {"12": 14.12, "13": 14.14, "14": 14.14})

    def test_days_out_of_reach_wait_for_the_next_run(self):
        month = util.add_months(util.month_of(util.today()), -1)
        for day in ("10", "11"):
            self.spend("tiktok", "1", f"{month}-{day}", 100)
        self.world.fail[f"/fx/{month}-10"] = (503, {})
        fx.sync(quiet)
        self.assertEqual(fx.days_missing(), [f"{month}-10"])
        self.world.fail.clear()
        fx.sync(quiet)
        self.assertEqual(fx.days_missing(), [])

    def test_a_rate_written_by_hand_needs_no_list(self):
        keeper = sync.Keeper()
        db.set_setting("fx_manual", {"EGP": 14.5})
        self.assertEqual(keeper.refresh(["fx"]), [])
        db.set_setting("fx_manual", None)
        self.assertEqual(keeper.refresh(["fx"]), ["fx"])
        self.assertTrue(keeper.wait())

    def test_new_ad_days_get_their_rates_right_away(self):
        choose(connect_tiktok())
        keeper = sync.Keeper()
        self.assertEqual(keeper.refresh(["tiktok"]), ["tiktok"])
        self.assertTrue(keeper.wait())
        self.assertGreater(db.value("SELECT count(DISTINCT day) FROM ad_daily WHERE spend > 0"), 20)
        self.assertEqual(fx.days_missing(), [])

    def test_a_broken_rate_is_not_saved(self):
        self.world.fail["/fx/"] = (200, {"date": "2026-12-22", "sar": {"egp": 0.07, "usd": 3.75}})
        with self.assertRaises(ApiError):
            fx.sync(quiet)
        self.assertIsNone(db.value("SELECT per_sar FROM fx"))


class TimerTest(DashboardTest):
    def setUp(self):
        super().setUp()
        self.keeper = sync.Keeper()
        self.now = 1_800_000_000.0

    def after(self, seconds):
        self.now += seconds
        return self.keeper._due(self.now)

    def test_everything_every_half_hour(self):
        self.assertEqual(self.after(0), list(sync.SOURCES))
        self.assertEqual(self.after(29 * 60), [])
        self.assertEqual(self.after(60), list(sync.SOURCES))
        self.assertEqual(self.after(9 * 3600), list(sync.SOURCES))  # the computer was asleep
        self.assertEqual(self.after(-3600), list(sync.SOURCES))  # its clock was put right

    def test_no_internet_is_tried_again_soon(self):
        self.after(0)
        db.set_setting("problem:store", {"code": "offline", "message": "", "at": ""})
        db.set_setting("problem:google", {"code": "reconnect", "message": "", "at": ""})
        self.assertEqual(self.after(30), [])
        self.assertEqual(self.after(30), ["store"])
        self.assertEqual(self.after(60), [])
        self.assertEqual(self.after(60), ["store"])
        db.set_setting("problem:store", None)
        self.assertEqual(self.after(600), [])


class ControlTest(Connected):
    """Nothing changes without a confirmation, and only what was confirmed."""

    CAMPAIGN = {"platform": "tiktok", "account_id": TIKTOK_ACCOUNT, "campaign_id": "1890000000000001"}
    GROUP = {**CAMPAIGN, "level": "group", "target_id": "18900000000000011"}
    SEARCH = {"platform": "google", "account_id": GOOGLE_ACCOUNT, "campaign_id": "21000000001"}

    def setUp(self):
        super().setUp()
        connect_google()
        choose(google_ads.accounts() + connect_tiktok())
        google_ads.sync(quiet)
        tiktok.sync(quiet)
        self.world.calls.clear()
        patched = mock.patch.object(control.time, "sleep")
        patched.start()
        self.addCleanup(patched.stop)

    def changes(self):
        return [call for call in self.world.calls
                if "update" in call[1] or (":mutate" in call[1] and not call[3]["validateOnly"])]

    def test_looking_changes_nothing(self):
        for request in (
            {**self.CAMPAIGN, "action": "state", "value": "off"}, {**self.GROUP, "action": "budget", "value": 300},
            {**self.SEARCH, "action": "state", "value": "off"}, {**self.SEARCH, "action": "budget", "value": 150},
        ):
            self.assertTrue(control.preview(request)["token"])
        self.assertEqual(self.changes(), [])

    def test_tiktok_pause_and_start(self):
        asked = control.preview({**self.CAMPAIGN, "action": "state", "value": "off"})
        self.assertEqual((asked["old"], asked["new"], asked["name"]), ("on", "off", "مبيعات | بحث | السعودية"))
        done = control.apply(asked["token"])
        self.assertTrue(done["confirmed"])
        self.assertEqual(self.world.state["1890000000000001"], "off")
        self.assertEqual(self.world.state["1890000000000002"], "on")
        self.assertEqual(db.value("SELECT state FROM campaigns WHERE id='1890000000000001'"), "off")
        self.assertEqual(control.history()[0]["new_value"], "off")

    def test_tiktok_group_budget(self):
        asked = control.preview({**self.GROUP, "action": "budget", "value": "300"})
        self.assertEqual(asked["old"], 250)
        control.apply(asked["token"])
        self.assertEqual(self.world.groups["18900000000000011"]["budget"], 300)
        self.assertEqual(db.value("SELECT budget FROM ad_groups WHERE id='18900000000000011'"), 300)

    def test_google_budget_and_pause(self):
        control.apply(control.preview({**self.SEARCH, "action": "budget", "value": 150.255})["token"])
        self.assertAlmostEqual(self.world.budget["21000000001"], 150.25, places=1)
        control.apply(control.preview({**self.SEARCH, "action": "state", "value": "off"})["token"])
        self.assertEqual(self.world.state["21000000001"], "off")
        self.assertEqual(self.world.state["21000000002"], "on")

    def test_a_confirmation_works_once(self):
        token = control.preview({**self.CAMPAIGN, "action": "state", "value": "off"})["token"]
        control.apply(token)
        for used in (token, "made-up"):
            with self.assertRaises(ApiError) as caught:
                control.apply(used)
            self.assertEqual(caught.exception.code, "expired")
        self.assertEqual(len(self.changes()), 1)

    def test_an_old_confirmation_expires(self):
        token = control.preview({**self.CAMPAIGN, "action": "state", "value": "off"})["token"]
        control._waiting[token]["at"] -= control.LIFETIME + 1
        with self.assertRaises(ApiError):
            control.apply(token)
        self.assertEqual(self.changes(), [])

    def test_a_change_made_elsewhere_stops_it(self):
        token = control.preview({**self.GROUP, "action": "budget", "value": 300})["token"]
        self.world.groups["18900000000000011"]["budget"] = 900.0
        with self.assertRaises(ApiError) as caught:
            control.apply(token)
        self.assertEqual(caught.exception.code, "changed")
        self.assertEqual(self.world.groups["18900000000000011"]["budget"], 900)

    def test_refused_values(self):
        for value in ("0", "-5", "abc", None, 99_000_000):
            with self.assertRaises(ApiError):
                control.preview({**self.GROUP, "action": "budget", "value": value})
        with self.assertRaises(ApiError) as caught:
            control.preview({**self.CAMPAIGN, "action": "budget", "value": 500})
        self.assertEqual(caught.exception.code, "level")
        with self.assertRaises(ApiError) as caught:
            control.preview({**self.SEARCH, "action": "budget", "value": 1})
        self.assertIn("الحد الأدنى", caught.exception.message)
        for action in ("delete", "", "name"):
            with self.assertRaises(ApiError):
                control.preview({**self.CAMPAIGN, "action": action, "value": "off"})
        self.assertEqual(self.changes(), [])

    def test_platform_refusal_is_recorded(self):
        asked = control.preview({**self.GROUP, "action": "budget", "value": 50})
        self.assertTrue(any("تخفيض" in item for item in asked["warnings"]))
        with self.assertRaises(ApiError):
            control.apply(asked["token"])
        self.assertEqual(control.history()[0]["ok"], 0)

    def test_big_increase_is_pointed_out(self):
        asked = control.preview({**self.GROUP, "action": "budget", "value": 1000})
        self.assertTrue(any("زيادة كبيرة" in item for item in asked["warnings"]))

    def test_file_numbers_cannot_be_controlled(self):
        tiktok_auth.disconnect()
        with self.assertRaises(ApiError) as caught:
            control.preview({**self.CAMPAIGN, "action": "state", "value": "off"})
        self.assertEqual(caught.exception.code, "not_connected")


class KeeperTest(Connected):
    def test_everything_together(self):
        store.connect(STORE_KEY)
        connect_google()
        choose(google_ads.accounts() + connect_tiktok())
        db.set_setting("gads_chosen", True)
        db.set_setting("ga_property", {"id": "333", "name": "الموقع"})
        db.set_setting("merchant_account", {"id": "555", "name": "متجري"})
        keeper = sync.Keeper()
        self.assertEqual(sorted(keeper.refresh()), sorted(sync.SOURCES))
        self.assertTrue(keeper.wait(60))
        for source, item in keeper.status().items():
            self.assertIsNone(item["problem"], (source, item))
            self.assertTrue(item["last_good"], source)
        end = util.today()
        start = (end - timedelta(days=29)).isoformat()
        found = profit.campaigns(start, end.isoformat())
        self.assertEqual(found["basis"], "store")
        self.assertGreater(found["coverage"]["share"], 0.7)
        real = {}
        for item in self.world.transactions:
            if start <= item["day"] and item["where"][3] != "(not set)":
                real[item["where"][3]] = real.get(item["where"][3], 0) + 1
        for item in found["campaigns"]:
            self.assertEqual(item["store"]["orders"], real.get(item["id"], 0), item["name"])

    def test_one_failure_does_not_stop_the_others(self):
        store.connect(STORE_KEY)
        choose(connect_tiktok())
        self.world.fail["/tiktok/tool/"] = {"code": 40105, "message": "Access token is incorrect", "data": {}}
        keeper = sync.Keeper()
        keeper.refresh()
        self.assertTrue(keeper.wait(60))
        status = keeper.status()
        self.assertEqual(status["tiktok"]["problem"]["code"], "reconnect")
        self.assertIsNone(status["store"]["problem"])
        self.assertGreater(db.value("SELECT count(*) FROM orders"), 0)
