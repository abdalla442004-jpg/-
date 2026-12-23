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
from tests.fake_apis import GOOGLE_ACCOUNT, SITE, STORE_KEY, TIKTOK_ACCOUNT, FakeServices, World, agree
from terra_dashboard import control, db, profit, sync, util, vault, views
from terra_dashboard.connectors import (
    fx, ga4, google_ads, google_auth, merchant, search_console, signin, store, tiktok, tiktok_auth,
)
from terra_dashboard.net import ApiError

HOME = "http://127.0.0.1:8790/"
CLIENT = json.dumps({"installed": {
    "client_id": "123-abc.apps.googleusercontent.com", "client_secret": "not-a-real-secret", "project_id": "my-project",
}})


def quiet(text, share=None):
    pass


def connect_google(*services, other=False):
    google_auth.save_client(CLIENT)
    for service in services or ("google", "analytics", "search", "merchant"):
        google_auth.finish(**agree(google_auth.begin(service, HOME, other)))


def connect_tiktok():
    tiktok_auth.finish(**agree(tiktok_auth.begin("http://127.0.0.1:8790/tiktok")))
    return tiktok.accounts()


def choose(accounts):
    with db.writing() as connection:
        db.upsert(connection, "ad_accounts", ("platform", "id"), [{**item, "access": "open"} for item in accounts])


class Connected(DashboardTest):
    days, per_day = 40, 25

    def setUp(self):
        super().setUp()
        google_auth._tokens.clear()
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
    READERS = {"google": google_ads.accounts, "analytics": ga4.properties, "search": search_console.sites, "merchant": merchant.accounts}

    def linked(self):
        """The services that can be read, tried one by one with new keys."""
        google_auth._tokens.clear()
        found = []
        for service, read in self.READERS.items():
            try:
                found += [service] if read() else []
            except ApiError as error:
                self.assertIn(error.code, ("reconnect", "not_connected"))
        return found

    def told_google(self):
        return len(self.called("/google/revoke"))

    def test_each_service_is_opened_by_its_own_email(self):
        connect_google()
        self.assertEqual(self.linked(), ["google", "analytics", "search", "merchant"])
        for service in self.READERS:
            found = google_auth.about(service)
            self.assertEqual((found["connected"], found["email"]), (True, f"{service}@example.com"))
        self.assertEqual(self.told_google(), 0)

    def test_the_page_asks_for_one_service_and_remembers_its_email(self):
        def page(service, other=False):
            address = urllib.parse.urlsplit(google_auth.begin(service, HOME, other))
            return dict(urllib.parse.parse_qsl(address.query))

        google_auth.save_client(CLIENT)
        first = page("analytics")
        self.assertEqual(first["scope"], "openid email https://www.googleapis.com/auth/analytics.readonly")
        self.assertEqual((first["prompt"], first["redirect_uri"], first["access_type"]), ("select_account consent", HOME, "offline"))
        self.assertNotIn("login_hint", first)
        connect_google("analytics")
        self.assertEqual(page("analytics")["login_hint"], "analytics@example.com")
        self.assertNotIn("login_hint", page("analytics", other=True))
        self.assertNotIn("login_hint", page("search"))  # another service may have another email
        with self.assertRaises(ApiError):
            google_auth.begin("drive", HOME)

    def test_one_that_ended_leaves_the_others(self):
        connect_google()
        held = vault.get("analytics")
        vault.put("analytics", {**held, "refresh_token": "ended"})
        self.assertEqual(self.linked(), ["google", "search", "merchant"])
        self.assertEqual(db.setting("problem:analytics")["code"], "reconnect")
        self.assertIn("سجّل دخول", db.setting("problem:analytics")["message"])
        self.assertIsNone(db.setting("problem:google"))
        connect_google("analytics")
        self.assertIsNone(db.setting("problem:analytics"))
        self.assertEqual(self.linked(), ["google", "analytics", "search", "merchant"])

    def test_leaving_one_leaves_the_others(self):
        connect_google()
        google_auth.disconnect("analytics")
        self.assertEqual(self.told_google(), 1)
        self.assertEqual(self.linked(), ["google", "search", "merchant"])
        self.assertEqual(google_auth.about("analytics"), {"connected": False, "email": "", "until": None})
        self.world.fail["/google/revoke"] = (500, {})
        google_auth.disconnect("search")  # an answer from Google is not needed for the key to go
        self.assertFalse(google_auth.connected("search"))
        google_auth.disconnect("search")

    def test_two_services_of_one_email(self):
        both = "both@example.com"
        self.world.people.update(analytics=both, search=both)
        self.world.opens["analytics"][both], self.world.opens["search"][both] = {"333": "الموقع"}, {SITE: "siteOwner"}
        connect_google()
        google_auth.disconnect("analytics")
        # Google would have closed Search Console too, so it was told nothing.
        self.assertEqual((self.told_google(), self.linked()), (0, ["google", "search", "merchant"]))
        google_auth.disconnect("search")
        self.assertEqual((self.told_google(), self.linked()), (1, ["google", "merchant"]))

    def test_another_email_takes_the_place_of_the_first(self):
        connect_google()
        self.world.people["analytics"] = "second@example.com"
        self.world.opens["analytics"]["second@example.com"] = {"777": "موقع تاني"}
        connect_google("analytics")  # it opens on the email in use
        self.assertEqual((google_auth.about("analytics")["email"], self.told_google()), ("analytics@example.com", 0))
        connect_google("analytics", other=True)
        self.assertEqual(google_auth.about("analytics")["email"], "second@example.com")
        self.assertEqual([item["id"] for item in ga4.properties()], ["777"])
        self.assertEqual(self.told_google(), 1)
        self.assertEqual(self.linked(), ["google", "analytics", "search", "merchant"])

    def test_an_answer_without_the_box_ticked_changes_nothing(self):
        self.world.ticked = False
        with self.assertRaises(ApiError) as caught:
            connect_google("search")
        self.assertEqual(caught.exception.code, "scope")
        self.assertIn("سيرش كونسول", caught.exception.message)
        self.assertFalse(google_auth.connected("search"))
        self.world.ticked = True
        connect_google("search")
        self.world.ticked = False
        with self.assertRaises(ApiError):
            connect_google("search")
        self.assertEqual(self.linked(), ["search"])

    def test_the_day_a_sign_in_of_an_unpublished_project_ends(self):
        connect_google("google")
        self.assertEqual(google_auth.about("google")["until"], util.riyadh_day(time.time() + 7 * 86400 - 1))
        self.world.testing = False
        connect_google("google")
        self.assertIsNone(google_auth.about("google")["until"])

    def test_the_sign_in_of_the_version_before_opens_the_ads(self):
        """It had one for all of Google, with no email, saved under the ads' name."""
        google_auth.save_client(CLIENT)
        self.world.google["refresh"]["old"] = {"person": "google@example.com", "service": "google"}
        vault.put("google", {"refresh_token": "old", "scopes": list(google_auth.SCOPES.values())})
        self.assertEqual(self.linked(), ["google"])
        self.assertEqual(google_auth.about("google"), {"connected": True, "email": "", "until": None})
        connect_google("analytics")
        google_auth.disconnect("google")  # whose it was is not known, so Google is told nothing
        self.assertEqual((self.told_google(), self.linked()), (0, ["analytics"]))

    def test_only_an_answer_to_our_own_request_is_taken(self):
        google_auth.save_client(CLIENT)
        back = agree(google_auth.begin("search", HOME))
        for wrong in ({**back, "state": "made-up"}, {**back, "state": back["state"].replace("search", "google")}, {**back, "code": "guess"}):
            with self.assertRaises(ApiError):
                google_auth.finish(**wrong)
        with self.assertRaises(ApiError):  # one state, one try
            google_auth.finish(**back)
        state = agree(google_auth.begin("search", HOME))["state"]
        with self.assertRaises(ApiError) as caught:
            google_auth.finish(state, "", "access_denied")
        self.assertIn("اتلغت", caught.exception.message)
        with self.assertRaises(ApiError):  # TikTok's page has no part in it
            tiktok_auth.finish(**agree(google_auth.begin("search", HOME)))
        self.assertFalse(any(map(google_auth.connected, google_auth.SCOPES)))

    def test_a_project_file_that_no_longer_works(self):
        connect_google("merchant")
        google_auth._tokens.clear()
        self.world.fail["/google/token"] = (401, {"error": "deleted_client", "error_description": "The OAuth client was deleted."})
        with self.assertRaises(ApiError) as caught:
            merchant.accounts()
        self.assertEqual(caught.exception.code, "client")
        self.assertTrue(google_auth.connected("merchant"))

    def test_an_email_that_does_not_open_the_service(self):
        for service in ("google", "analytics"):
            self.world.people[service] = "stranger@example.com"
        connect_google("google", "analytics")
        db.set_setting("ga_property", {"id": "333", "name": "الموقع"})
        for read, word in ((google_ads.accounts, "مالوش حساب جوجل ادز"), (lambda: ga4.sync(quiet), "أنلتكس")):
            with self.assertRaises(ApiError) as caught:
                read()
            self.assertEqual(caught.exception.code, "email")
            self.assertIn(word, caught.exception.message)
        self.assertEqual(ga4.properties(), [])

    def test_a_change_of_property_that_was_cut_is_read_from_the_start(self):
        connect_google("analytics")
        first, second = ({"id": key, "name": key} for key in ("333", "444"))
        db.set_setting("ga_property", first)
        ga4.sync(quiet)
        db.set_setting("ga_property", second)
        with mock.patch.object(ga4, "_read", side_effect=ApiError("انقطع", code="offline")), self.assertRaises(ApiError):
            ga4.sync(quiet)
        db.set_setting("ga_property", first)
        with mock.patch.object(ga4, "_read", return_value=0) as read:
            ga4.sync(quiet)
        self.assertEqual(read.call_args.args[1], (util.today() - timedelta(days=ga4.HISTORY_DAYS)).isoformat())

    def test_nothing_of_the_property_before_stays(self):
        """Its orders could be taken for the store's own, because numbers repeat."""
        connect_google("analytics", "merchant")
        long_ago = (util.today() - timedelta(days=900)).isoformat()
        with db.writing() as connection:
            connection.execute("INSERT INTO order_sources (transaction_id, day, source, medium, campaign, campaign_id, revenue) "
                               "VALUES ('77', ?, 'x', 'y', '', '', 1)", (long_ago,))
            connection.execute("INSERT INTO merchant_daily (day, offer_id, title, clicks, impressions) VALUES (?, '1', '', 1, 1)",
                               (long_ago,))
        for key, account, service in (("ga_property", "333", ga4), ("merchant_account", "555", merchant)):
            db.set_setting(key, {"id": account, "name": account})
            service.sync(quiet)
        self.assertGreater(db.value("SELECT count(*) FROM order_sources"), 100)
        self.assertGreater(db.value("SELECT count(*) FROM merchant_daily"), 100)
        self.assertEqual([db.value(f"SELECT count(*) FROM {table} WHERE day=?", long_ago) for table in ("order_sources", "merchant_daily")],
                         [0, 0])

    def test_the_daily_limit_of_the_project(self):
        connect_google("google")
        choose(google_ads.accounts())
        self.world.fail["/ads/"] = (429, {"error": {"code": 429, "message": "Resource has been exhausted (e.g. check quota).",
            "status": "RESOURCE_EXHAUSTED", "details": [{"errors": [{"errorCode": {"quotaError": "RESOURCE_EXHAUSTED"}}]}]}})
        with mock.patch("terra_dashboard.net.time.sleep"), self.assertRaises(ApiError) as caught:
            google_ads.sync(quiet)
        self.assertEqual(caught.exception.code, "quota")
        self.assertIn("جوجل ادز", caught.exception.message)

    def test_a_refresh_asks_the_ads_little(self):
        """The first level Google gives a project allows 2,880 questions a day."""
        connect_google("google")
        choose(google_ads.accounts())
        google_ads.sync(quiet)
        self.world.calls.clear()
        google_ads.sync(quiet)
        self.assertLessEqual(len(self.called("/ads/")) * 48, 200)

    def test_goals_of_every_ad_account_are_counted(self):
        self.world.opens["google"]["google@example.com"]["2223334444"] = "حساب تاني"
        connect_google("google")
        choose(google_ads.accounts())
        google_ads.sync(quiet)
        self.assertEqual(db.setting("gads_goals:google"), {"count": 2, "purchase": 0, "primary": 0})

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
        self.assertEqual(db.setting("gads_goals:google"), {"count": 1, "purchase": 0, "primary": 0})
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

        def refuse(account, query):
            if "conversion_action_category" in query:
                raise ApiError("لا", status=400)
            return ask(account, query)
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


class SearchTest(Connected):
    def setUp(self):
        super().setUp()
        connect_google("search")
        db.set_setting("search_site", {"id": SITE, "name": "terra-stores.com"})

    def seen(self, field, key="kind", value="all"):
        return db.value(f"SELECT sum({field}) FROM searches WHERE {key}=?", value)

    def test_the_whole_domain_of_the_store_comes_first(self):
        found = search_console.sites()
        self.assertEqual([item["id"] for item in found], [SITE, "https://terra-stores.com/", "https://old-shop.example/"])
        self.assertEqual([(item["name"], item["own"]) for item in found],
                         [("terra-stores.com", True), ("terra-stores.com", True), ("old-shop.example", False)])

    def test_totals_words_and_pages(self):
        self.assertIn("لحد", search_console.sync(quiet))
        for field in ("clicks", "impressions"):
            self.assertEqual(self.seen(field), sum(item[field] for item in self.world.searches))
            self.assertEqual(self.seen(field, value="query"), sum(item[field] for item in self.world.searches if item["query"]))
            self.assertEqual(self.seen(field, value="page"), self.seen(field))
        end = util.today().isoformat()
        found = views.search({"from": (util.today() - timedelta(days=13)).isoformat(), "to": end})
        last = (util.today() - timedelta(days=3)).isoformat()
        self.assertEqual((found["until"], found["last"], len(found["days"])), (last, last, 11))
        mine = [item for item in self.world.searches if item["day"] >= found["days"][0]["day"]]
        self.assertEqual(found["now"]["clicks"], sum(item["clicks"] for item in mine))
        self.assertAlmostEqual(found["now"]["position"], sum(item["position"] * item["impressions"] for item in mine) / found["now"]["impressions"])
        self.assertNotIn("", [item["label"] for item in found["queries"]])
        self.assertLess(found["named"], 1)
        # The earlier period stops at the same distance, so late numbers do not look like a fall.
        before = found["before"]
        self.assertEqual(len(util.day_list(before["from"], before["to"])), 11)
        self.assertGreater(before["totals"]["impressions"], 0)
        self.assertTrue(all(4 <= item["position"] <= 20 for item in found["near"]))
        self.assertIn("اشتراك شاهد", [item["label"] for item in found["near"]])

    def test_a_later_refresh_reads_the_last_days_again(self):
        search_console.sync(quiet)
        self.world.searches[-1]["clicks"] += 50
        self.world.calls.clear()
        search_console.sync(quiet)
        self.assertEqual(len(self.called("/searchAnalytics/")), 3)
        self.assertEqual(self.seen("clicks"), sum(item["clicks"] for item in self.world.searches))

    def test_long_replies_come_in_parts(self):
        with mock.patch.object(search_console, "ROWS", 40):
            search_console.sync(quiet)
        self.assertEqual(self.seen("impressions", value="page"), sum(item["impressions"] for item in self.world.searches))

    def test_a_first_reading_that_was_cut_starts_again(self):
        ask, seen = search_console.report, []

        def cut(*question):
            seen.append(question)
            if len(seen) > 4:
                raise ApiError("انقطع", code="offline")
            return ask(*question)

        with mock.patch.object(search_console, "report", cut), self.assertRaises(ApiError):
            search_console.sync(quiet)
        self.assertGreater(self.seen("clicks"), 0)
        search_console.sync(quiet)
        self.assertEqual(self.seen("clicks"), sum(item["clicks"] for item in self.world.searches))

    def test_another_site_leaves_nothing_of_the_first(self):
        search_console.sync(quiet)
        db.set_setting("search_site", {"id": "https://old-shop.example/", "name": "old-shop.example"})
        self.assertIn("لسه", search_console.sync(quiet))
        self.assertEqual(db.value("SELECT count(*) FROM searches"), 0)
        found = views.search({"from": (util.today() - timedelta(days=6)).isoformat(), "to": util.today().isoformat()})
        self.assertEqual((found["until"], found["now"]["impressions"], found["before"]["totals"]), (None, 0, None))

    def test_a_change_of_site_that_was_cut_mixes_nothing(self):
        other = {"id": "https://old-shop.example/", "name": "old-shop.example"}
        db.set_setting("search_site", other)
        search_console.sync(quiet)
        db.set_setting("search_site", {"id": SITE, "name": "terra-stores.com"})
        ask, seen = search_console.report, []

        def cut(*question):
            seen.append(question)
            if len(seen) > 40:
                raise ApiError("انقطع", code="offline")
            return ask(*question)

        with mock.patch.object(search_console, "report", cut), self.assertRaises(ApiError):
            search_console.sync(quiet)
        self.assertGreater(self.seen("clicks"), 0)
        db.set_setting("search_site", other)  # and back to the first one
        search_console.sync(quiet)
        self.assertEqual(db.value("SELECT count(*) FROM searches"), 0)

    def test_a_site_this_email_cannot_read(self):
        db.set_setting("search_site", {"id": "sc-domain:someone.example", "name": "someone.example"})
        with self.assertRaises(ApiError) as caught:
            search_console.sync(quiet)
        self.assertEqual(caught.exception.code, "email")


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
        self.assertFalse(any(map(google_auth.connected, google_auth.SCOPES)))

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


class SecondAdsTest(Connected):
    """Google Ads opened with two emails at once: both are read, and each lives by itself."""

    OTHER = "4445556666"
    SPENDS = {GOOGLE_ACCOUNT: "21000000001", OTHER: "21000000002"}

    def setUp(self):
        super().setUp()
        self.world.opens["google"]["google2@example.com"] = {self.OTHER: "حساب الإيميل التاني"}
        self.world.whose["21000000002"] = self.OTHER
        connect_google("google", "google2")
        choose(google_ads.accounts() + google_ads.accounts("google2"))
        self.keeper = sync.Keeper()

    def refresh(self):
        google_auth._tokens.clear()
        self.keeper.refresh()
        self.assertTrue(self.keeper.wait(60))

    def saved(self):
        return {row["account_id"]: round(row["total"], 1) for row in db.rows(
            "SELECT account_id, sum(spend) AS total FROM ad_daily WHERE platform='google' GROUP BY account_id")}

    def test_both_are_read_and_both_are_deducted(self):
        self.refresh()
        spent = {account: round(sum(item["spend"] for (_, campaign, _), item in self.world.ads.items() if campaign == only), 1)
                 for account, only in self.SPENDS.items()}
        self.assertEqual(self.saved(), spent)
        self.assertTrue(all(spent.values()))
        end = util.today().isoformat()
        start = (util.today() - timedelta(days=29)).isoformat()
        found = profit.campaigns(start, end)["campaigns"]
        self.assertEqual({item["id"]: item["account_name"] for item in found},
                         {"21000000001": "إعلانات جوجل", "21000000002": "حساب الإيميل التاني"})
        self.assertEqual(profit.ads_gaps(start, end), {"ads_missing": False, "ads_before": [], "ads_behind": []})
        self.assertEqual({source: item["name"] for source, item in self.keeper.status().items() if item["last_good"] and source != "fx"},
                         {"google": "جوجل ادز", "google2": "جوجل ادز 2"})

    def test_one_that_ended_is_named_and_the_other_goes_on(self):
        self.refresh()
        vault.put("google2", {**vault.get("google2"), "refresh_token": "ended"})
        later = util.today() + timedelta(days=3)
        with mock.patch.object(util, "today", return_value=later):
            self.refresh()
            gaps = profit.ads_gaps(later.isoformat(), later.isoformat())
        status = self.keeper.status()
        self.assertIsNone(status["google"]["problem"])
        self.assertEqual(status["google2"]["problem"]["code"], "reconnect")
        self.assertEqual([(item["service"], item["platform"], item["name"]) for item in gaps["ads_behind"]],
                         [("google2", "google", "جوجل ادز 2")])
        self.assertEqual(self.linked("google", "google2"), ["google"])

    def linked(self, *services):
        google_auth._tokens.clear()
        found = []
        for service in services:
            try:
                found += [service] if google_ads.accounts(service) else []
            except ApiError as error:
                self.assertIn(error.code, ("reconnect", "not_connected"))
        return found

    def test_leaving_one_leaves_the_other_and_no_gap(self):
        self.refresh()
        saved = self.saved()
        later = util.today() + timedelta(days=5)
        for gone, stays in (("google2", "google"), ("google", "google2")):
            google_auth.disconnect(gone)
            self.assertEqual(self.linked("google", "google2"), [stays])
            db.set_setting(f"ads_until:{stays}", later.isoformat())
            with mock.patch.object(util, "today", return_value=later):
                self.assertEqual(profit.ads_gaps(later.isoformat(), later.isoformat())["ads_behind"], [])
            connect_google(gone)
        self.assertEqual(self.saved(), saved)  # what was read stays

    def test_the_only_one_that_was_left_is_a_gap(self):
        google_auth.disconnect("google2")
        self.refresh()
        google_auth.disconnect("google")
        later = (util.today() + timedelta(days=5)).isoformat()
        with mock.patch.object(util, "today", return_value=util.today() + timedelta(days=5)):
            self.assertEqual([item["service"] for item in profit.ads_gaps(later, later)["ads_behind"]], ["google"])

    def test_one_email_has_one_place(self):
        self.world.people["google3"] = "google@example.com"
        state = agree(google_auth.begin("google3", HOME, True))
        self.assertEqual(google_auth.finish(**state), "google")
        self.assertFalse(google_auth.connected("google3"))
        self.assertEqual(self.linked("google", "google2"), ["google", "google2"])
        # The same when the first is asked to become the second.
        self.world.people["google"] = "google2@example.com"
        self.assertEqual(google_auth.finish(**agree(google_auth.begin("google", HOME, True))), "google2")
        self.assertEqual([google_auth.about(service)["email"] for service in ("google", "google2")],
                         ["google@example.com", "google2@example.com"])
        self.assertEqual(self.linked("google", "google2"), ["google", "google2"])
        # The other services of the same person are places of their own.
        self.world.people["analytics"] = "google@example.com"
        self.assertEqual(google_auth.finish(**agree(google_auth.begin("analytics", HOME))), "analytics")

    def test_there_is_a_place_for_one_more_until_all_are_taken(self):
        self.assertEqual(google_auth.another(), "google3")
        google_auth.disconnect("google")
        self.assertEqual(google_auth.another(), "google")
        connect_google(*google_auth.ADS)
        self.assertIsNone(google_auth.another())

    def test_a_campaign_is_changed_with_the_email_that_opens_it(self):
        self.refresh()
        request = {"platform": "google", "account_id": self.OTHER, "campaign_id": "21000000002", "action": "state", "value": "off"}
        with mock.patch.object(control.time, "sleep"):
            control.apply(control.preview(request)["token"])
        self.assertEqual((self.world.state["21000000001"], self.world.state["21000000002"]), ("on", "off"))
        google_auth.disconnect("google2")
        with self.assertRaises(ApiError) as caught:
            control.preview({**request, "value": "on"})
        self.assertEqual(caught.exception.code, "not_connected")
        self.assertTrue(control.preview({**request, "account_id": GOOGLE_ACCOUNT, "campaign_id": "21000000001"})["token"])

    def test_goals_of_an_email_that_left_are_not_counted(self):
        self.refresh()
        db.set_setting("gads_goals:google2", {"count": 1, "purchase": 1, "primary": 1})
        query = {"from": (util.today() - timedelta(days=6)).isoformat(), "to": util.today().isoformat()}
        self.assertNotIn("goals", {item["key"].partition(":")[0] for item in views.overview(query)["notes"]})
        google_auth.disconnect("google2")
        self.assertIn("goals", {item["key"].partition(":")[0] for item in views.overview(query)["notes"]})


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

    def test_an_account_the_sign_in_no_longer_opens(self):
        with db.writing() as connection:
            connection.execute("UPDATE ad_accounts SET access='closed' WHERE platform='google'")
        with self.assertRaises(ApiError) as caught:
            control.preview({**self.SEARCH, "action": "state", "value": "off"})
        self.assertEqual(caught.exception.code, "not_connected")
        self.assertTrue(control.preview({**self.CAMPAIGN, "action": "state", "value": "off"})["token"])
        self.assertEqual(self.changes(), [])

    def test_a_change_waiting_while_its_sign_in_ends(self):
        asked = control.preview({**self.SEARCH, "action": "state", "value": "off"})
        google_auth.disconnect("google")
        with self.assertRaises(ApiError):
            control.apply(asked["token"])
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


class LongPauseTest(Connected):
    """Weeks without a refresh, as when a sign-in ended and nobody was there to renew it."""

    days, per_day = 100, 4
    SERVICES = (google_ads, tiktok, ga4, search_console, merchant)
    TABLES = {"ad_daily": "spend", "visits": "sessions", "visit_pages": "sessions", "searches": "impressions",
              "merchant_daily": "impressions"}

    def setUp(self):
        super().setUp()
        connect_google()
        choose(google_ads.accounts() + connect_tiktok())
        db.set_setting("ga_property", {"id": "333", "name": "الموقع"})
        db.set_setting("search_site", {"id": SITE, "name": "terra-stores.com"})
        db.set_setting("merchant_account", {"id": "555", "name": "متجري"})

    def refresh(self, *services, ago=0):
        with mock.patch.object(util, "today", return_value=util.today() - timedelta(days=ago)):
            for service in services or self.SERVICES:
                service.sync(quiet)

    def known(self):
        """What the dashboard holds of the last 85 days, day by day."""
        since = (util.today() - timedelta(days=85)).isoformat()
        return {table: {row["day"]: round(row["total"], 2) for row in db.rows(
            f"SELECT day, sum({field}) AS total FROM {table} WHERE day>=? GROUP BY day", since)}
            for table, field in self.TABLES.items()}

    def spent(self):
        return sum(item["spend"] for (platform, _, _), item in self.world.ads.items() if platform == "tiktok")

    def test_no_day_between_is_skipped(self):
        self.refresh(ago=60)
        before = self.known()
        self.refresh()
        after = self.known()
        with db.writing() as connection:  # and what someone who links everything today would see
            connection.execute("DELETE FROM settings WHERE key LIKE '%!_history%' ESCAPE '!'")
            for table in self.TABLES:
                connection.execute(f"DELETE FROM {table}")
        self.refresh()
        for table, days in self.known().items():
            self.assertGreater(len(days), len(before[table]) + 55, table)
            self.assertEqual(after[table], days, table)

    def test_an_account_that_was_left_and_taken_back(self):
        """Another account was read meanwhile, so the platform as a whole looks up to date."""
        self.refresh(tiktok, ago=60)
        db.set_setting("ads_until:tiktok", util.today().isoformat())
        self.refresh(tiktok)
        self.assertAlmostEqual(db.value("SELECT sum(spend) FROM ad_daily WHERE platform='tiktok'"), self.spent(), places=1)

    def test_what_the_version_before_had_read_is_read_again(self):
        """It only kept that the history had been read, and not until which day."""
        db.set_setting(f"tiktok_history:{TIKTOK_ACCOUNT}", True)
        self.refresh(tiktok)
        self.assertAlmostEqual(db.value("SELECT sum(spend) FROM ad_daily WHERE platform='tiktok'"), self.spent(), places=1)

    def test_a_clock_that_was_ahead(self):
        self.refresh(tiktok, merchant, ago=-20)
        with db.writing() as connection:
            connection.execute("DELETE FROM ad_daily")
        self.refresh(tiktok, merchant)
        self.assertAlmostEqual(db.value("SELECT sum(spend) FROM ad_daily WHERE platform='tiktok'"), self.spent(), places=1)

    def test_a_refresh_soon_after_reads_only_the_last_days(self):
        self.refresh()
        with mock.patch.object(ga4, "_read", return_value=0) as visits, mock.patch.object(tiktok, "save_daily") as ads:
            self.refresh(ga4, tiktok)
            self.assertEqual((visits.call_count, ads.call_count), (1, 1))
            self.assertEqual(visits.call_args.args[1], (util.today() - timedelta(days=ga4.REFRESH_DAYS)).isoformat())


class KeeperTest(Connected):
    def test_everything_together(self):
        store.connect(STORE_KEY)
        connect_google()
        choose(google_ads.accounts() + connect_tiktok())
        db.set_setting("ga_property", {"id": "333", "name": "الموقع"})
        db.set_setting("search_site", {"id": SITE, "name": "terra-stores.com"})
        db.set_setting("merchant_account", {"id": "555", "name": "متجري"})
        keeper = sync.Keeper()
        linked = [source for source in sync.SOURCES if source not in google_auth.ADS[1:]]
        self.assertEqual(sorted(keeper.refresh()), sorted(linked))
        self.assertTrue(keeper.wait(60))
        for source, item in keeper.status().items():
            if source not in linked:
                self.assertEqual((item["ready"], item["last_good"]), (False, None))
                continue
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
