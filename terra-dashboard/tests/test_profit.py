import unittest

from terra_dashboard import db, money, profit

from .base import DashboardTest

DAY = "2026-11-10"


class ProfitTest(DashboardTest):
    def example(self):
        """One day whose every figure can be worked out by hand."""
        db.set_setting("fx_manual", {"EGP": 10})
        db.set_setting("fees", {"default": {"percent": 2, "fixed": 1, "vat": 15}})
        self.product(1, "شاهد شهر", 10)
        self.product(2, "شاهد سنة", 60)
        self.cost(1, 200, "EGP", customers=5)  # 40 EGP a customer = 4 SAR
        self.cost(2, 30)
        self.order(101, DAY, 10, [(1, 1, 10)])
        self.order(102, DAY, 56, [(1, 1, 10), (2, 1, 60)])  # a 20% coupon on 70
        self.order(103, DAY, 60, [(2, 1, 60)], status="refunded")
        self.order(104, DAY, 60, [(2, 1, 60)], status="pending")
        self.order(105, DAY, 10, [(1, 1, 10)], method="customer_wallet")
        self.campaign("tiktok", "t1", "Terra | Sales")
        self.campaign("google", "g1", "Terra | Search")
        self.spend("tiktok", "t1", DAY, 100, purchases=2, value=700, clicks=40, impressions=1000)
        self.spend("google", "g1", DAY, 50, clicks=10, impressions=100)
        self.expense("إيجار", 300, start="2026-11")
        self.expense("انتهى", 600, "EGP", start="2026-10", end="2026-10")

    def test_one_day_by_hand(self):
        self.example()
        result = profit.summary(DAY, DAY)
        totals = result["totals"]
        self.assertAlmostEqual(totals["sales"], 76)
        self.assertEqual(totals["orders"], 3)
        self.assertAlmostEqual(totals["fees"], 1.38 + (0.02 * 56 + 1) * 1.15)
        self.assertAlmostEqual(totals["cost"], 4 + 34 + 4)
        self.assertAlmostEqual(totals["ads"], 15)
        self.assertAlmostEqual(totals["fixed"], 10)
        self.assertAlmostEqual(totals["profit"], 76 - 3.818 - 42 - 15 - 10)
        self.assertAlmostEqual(totals["ad_per_order"], 5)
        self.assertEqual(result["verdict"], "win")
        self.assertFalse(profit.has_gap(result["gaps"]))

    def test_the_month_carries_the_whole_expense_and_days_add_up(self):
        self.example()
        result = profit.summary("2026-11-01", "2026-11-30")
        self.assertAlmostEqual(result["totals"]["fixed"], 300)
        self.assertAlmostEqual(result["totals"]["profit"], 5.182 + 10 - 300)
        self.assertEqual(result["verdict"], "loss")
        self.assertAlmostEqual(sum(day["profit"] for day in result["days"]), result["totals"]["profit"])

    def test_a_coupon_is_shared_over_the_items(self):
        self.example()
        table = {item["id"]: item for item in profit.products(DAY, DAY)}
        self.assertAlmostEqual(table["1"]["sales"], 10 + 8 + 10)
        self.assertAlmostEqual(table["2"]["sales"], 48)
        self.assertAlmostEqual(table["1"]["cost"], 12)
        self.assertAlmostEqual(table["2"]["profit"], 48 - 30 - (0.02 * 56 + 1) * 1.15 * 48 / 56)
        self.assertAlmostEqual(table["2"]["sale_profit"], 60 - 30 - (0.02 * 60 + 1) * 1.15)
        self.assertAlmostEqual(sum(item["sales"] for item in table.values()), 76)

    def test_a_new_cost_starts_on_its_own_day(self):
        self.example()
        self.cost(2, 45, valid_from="2026-11-15")
        self.order(201, "2026-11-20", 60, [(2, 1, 60)])
        costs = money.Costs(money.Rates())
        self.assertAlmostEqual(costs.unit("2", "2026-11-14"), 30)
        self.assertAlmostEqual(costs.unit("2", "2026-11-15"), 45)
        self.assertAlmostEqual(profit.summary("2026-11-20", "2026-11-20")["totals"]["cost"], 45)
        self.assertAlmostEqual(profit.summary(DAY, DAY)["totals"]["cost"], 42)

    def test_a_missing_cost_is_never_shown_as_a_profit(self):
        self.example()
        self.order(301, DAY, 25, [(9, 1, 25)])
        result = profit.summary(DAY, DAY)
        self.assertEqual(result["verdict"], "so_far")
        self.assertEqual([gap["id"] for gap in result["gaps"]["costs"]], ["9"])
        self.assertAlmostEqual(result["totals"]["known_cost_share"], 76 / 101)
        self.assertIsNone({item["id"]: item for item in profit.products(DAY, DAY)}["9"]["profit"])

    def test_a_loss_with_missing_costs_is_still_a_loss(self):
        self.example()
        self.order(301, DAY, 25, [(9, 1, 25)])
        self.spend("tiktok", "t1", DAY, 2000)
        self.assertEqual(profit.summary(DAY, DAY)["verdict"], "loss")

    def test_missing_fees_and_ads_are_reported(self):
        self.order(1, DAY, 10, [(1, 1, 10)], method="tabby")
        self.cost(1, 3)
        gaps = profit.summary(DAY, DAY)["gaps"]
        self.assertEqual(gaps["fees"], [{"method": "tabby", "name": "تابي", "orders": 1}])
        self.assertTrue(gaps["ads_missing"])
        self.assertTrue(gaps["expenses"])
        self.assertIsNone(profit.margin_rate(profit.paid_orders(DAY, DAY, profit.Book())))

    def test_ads_that_start_inside_the_period_are_a_gap(self):
        """A file of the last days must not turn the days before it into free ads."""
        self.example()
        before = "2026-11-01"
        self.order(1, before, 900, [(1, 1, 900)])
        self.assertTrue(profit.summary(before, DAY)["complete"])
        profit.ads_known("google", DAY, DAY)
        result = profit.summary(before, DAY)
        self.assertEqual(result["gaps"]["ads_before"], [{"platform": "google", "service": "google", "name": "جوجل", "from": DAY}])
        self.assertEqual((result["verdict"], result["complete"]), ("so_far", False))
        self.assertTrue(profit.summary(DAY, DAY)["complete"])
        # Days before the first order of the store need no ads.
        self.assertEqual(profit.ads_gaps("2025-01-01", "2025-02-01")["ads_before"], [])
        # Linking the account reads the older days, and the gap is gone.
        profit.ads_known("google", "2025-11-01", DAY)
        self.assertTrue(profit.summary(before, DAY)["complete"])

    def test_a_missing_exchange_rate_is_reported_not_ignored(self):
        self.example()
        db.set_setting("fx_manual", None)
        result = profit.summary(DAY, DAY)
        self.assertEqual(result["gaps"]["rates"], ["EGP"])
        self.assertEqual(result["verdict"], "so_far")

    def test_the_rate_of_the_day_is_used(self):
        self.example()
        db.set_setting("fx_manual", None)
        with db.writing() as connection:
            db.upsert(connection, "fx", ("currency", "day"), [
                {"currency": "EGP", "day": "2026-11-01", "per_sar": 10},
                {"currency": "EGP", "day": "2026-11-20", "per_sar": 20},
            ])
        rates = money.Rates()
        self.assertEqual(rates.per_sar("EGP", "2026-10-01"), 10)
        self.assertEqual(rates.per_sar("EGP", "2026-11-19"), 10)
        self.assertEqual(rates.per_sar("EGP", "2026-11-25"), 20)
        self.assertAlmostEqual(rates.to_sar(3.75, "USD", DAY) / 3.75, 3.75)

    def test_an_extra_charge_on_ads_is_added_when_set(self):
        self.example()
        db.set_setting("ad_extra_percent", 14)
        self.assertAlmostEqual(profit.summary(DAY, DAY)["totals"]["ads"], 15 * 1.14)

    def test_a_disabled_ad_account_is_left_out(self):
        self.example()
        with db.writing() as connection:
            connection.execute("UPDATE ad_accounts SET enabled=0 WHERE platform='google'")
        self.assertAlmostEqual(profit.summary(DAY, DAY)["totals"]["ads"], 10)
        self.assertEqual({item["platform"] for item in profit.campaigns(DAY, DAY)["campaigns"]}, {"tiktok"})

    def test_months_stop_at_the_first_order(self):
        self.example()
        found = profit.months("2026-11", 6)
        self.assertEqual([item["month"] for item in found], ["2026-11"])


class FeesTest(DashboardTest):
    """What the gateway keeps, when the owner wrote nothing."""

    def kept(self, *orders):
        for number, (total, method, status) in enumerate(orders):
            self.order(number + 1, DAY, total, [(1, 1, total)], method=method, status=status)
        return profit.summary(DAY, DAY)["totals"]["fees"]

    def test_the_examples_larm_publishes(self):
        fees = money.Fees()
        self.assertAlmostEqual(fees.of("mada", 200), 3.22)
        self.assertAlmostEqual(fees.of("visa", 200), 5.75)
        self.assertEqual(fees.of("mada", 0), 0)

    def test_each_way_of_paying_gets_its_own_fee(self):
        kinds = {
            "mada": ("mada", "مدى", "MADA_CARD", "بطاقة مدى"), "cards": ("visa", "Mastercard", "فيزا", "ماستركارد"),
            "card": ("card", "credit_card", "applepay", "Apple Pay", "googlepay", "بطاقة", "bank card", "mada_visa", "شيء جديد", ""),
            "free": ("customer_wallet", "محفظة العميل", "bank_transfer", "تحويل بنكي", "free", "cod"),
            "contract": ("tabby", "تابي", "tamara", "تمارا", "stc_pay", "paypal"),
        }
        for kind, names in kinds.items():
            for name in names:
                self.assertEqual(money.method_kind(name), kind, name)
        self.assertAlmostEqual(self.kept((100, "mada", "completed"), (100, "visa", "completed"), (100, "customer_wallet", "completed")),
                               (0.9 + 1 + 2 + 1) * 1.15)

    def test_a_card_of_an_unknown_network_costs_the_dearer_fee_until_the_share_is_told(self):
        mada, dear = money.Fees().of("mada", 100), money.Fees().of("visa", 100)
        self.assertAlmostEqual(money.Fees().of("card", 100), dear)
        for share, expected in ((0, dear), (100, mada), (60, 0.6 * mada + 0.4 * dear)):
            db.set_setting("fees", {"mada_share": share})
            self.assertAlmostEqual(money.Fees().of("card", 100), expected)
            self.assertAlmostEqual(money.Fees().of("visa", 100), dear)

    def test_giving_the_money_back_has_a_fee_too(self):
        self.assertAlmostEqual(self.kept((100, "card", "refunded"), (50, "customer_wallet", "refunded"), (70, "tabby", "refunded")), 1.15)

    def test_a_refund_costs_nothing_extra_where_the_owner_wrote_the_fees(self):
        db.set_setting("fees", {"default": {"percent": 2, "fixed": 1, "vat": 15}})
        self.assertEqual(self.kept((100, "card", "refunded")), 0)

    def test_published_fees_leave_no_gap_and_an_unpublished_one_does(self):
        self.cost(1, 3)
        self.order(1, DAY, 100, [(1, 1, 100)])
        self.assertEqual(profit.summary(DAY, DAY)["gaps"]["fees"], [])
        self.order(2, DAY, 100, [(1, 1, 100)], method="tamara")
        self.assertEqual([item["method"] for item in profit.summary(DAY, DAY)["gaps"]["fees"]], ["tamara"])
        db.set_setting("fees", {"methods": {"tamara": {"percent": 7, "fixed": 1.5, "vat": 15}}})
        found = profit.summary(DAY, DAY)
        self.assertEqual(found["gaps"]["fees"], [])
        self.assertAlmostEqual(found["totals"]["fees"], (2 + 1 + 7 + 1.5) * 1.15)

    def test_what_the_owner_writes_wins(self):
        db.set_setting("fees", {"default": {"percent": 1, "fixed": 0, "vat": 0}, "methods": {"mada": {"percent": 0.5, "fixed": 0, "vat": 0}}})
        fees = money.Fees()
        self.assertAlmostEqual(fees.of("mada", 100), 0.5)
        self.assertAlmostEqual(fees.of("visa", 100), 1)
        self.assertAlmostEqual(fees.of("tabby", 100), 1)
        self.assertEqual(fees.of("customer_wallet", 100), 0)


class SingleAdsTest(DashboardTest):
    def ad(self, ad_id, spend, *, account="acc", purchases=0, value=0, state="on", delivery="AD_STATUS_DELIVERY_OK"):
        with db.writing() as connection:
            db.upsert(connection, "ads", ("platform", "account_id", "id"), [{
                "platform": "tiktok", "account_id": account, "id": ad_id, "campaign_id": "1", "name": f"إعلان {ad_id}",
                "state": state, "delivery": delivery}])
            db.upsert(connection, "ad_results", ("platform", "account_id", "ad_id", "day"), [{
                "platform": "tiktok", "account_id": account, "ad_id": ad_id, "day": "2026-11-03", "currency": "SAR", "spend": spend,
                "purchases": purchases, "value": value, "plays": 100, "stayed": 25, "seconds": 400}])

    def found(self):
        return {ad["id"]: ad for ad in profit.single_ads("2026-11-01", "2026-11-30")["ads"]}

    def test_each_ad_wins_or_loses_on_its_own(self):
        db.set_setting("fees", {"default": {"percent": 0, "fixed": 0, "vat": 0}, "methods": {}})
        self.product(1, "منتج", 100)
        self.cost(1, 60)  # so 40 of every 100 is left
        self.order(1, "2026-11-03", 100, [(1, 1, 100)])
        self.campaign("tiktok", "1", "حملة", currency="SAR")
        self.ad("11", 100, purchases=5, value=500)
        self.ad("12", 100, purchases=1, value=100)
        self.ad("13", 200)
        self.ad("14", 10, delivery="AD_STATUS_AUDIT_DENY")
        ads = self.found()
        self.assertEqual({key: (ad["result"]["state"], ad["result"]["amount"]) for key, ad in ads.items()},
                         {"11": ("win", 100), "12": ("loss", -60), "13": ("waste", -200), "14": ("early", -10)})
        self.assertEqual((ads["11"]["watched"], ads["11"]["stay_rate"], ads["11"]["state"], ads["14"]["state"]), (4, 0.25, "on", "denied"))

    def test_the_account_of_each_ad(self):
        """Two accounts of one name are told apart, and one that was left out is not shown."""
        for account in ("70001111", "70002222", "70003333"):
            self.campaign("tiktok", "1", "حملة", account=account, currency="SAR")
        with db.writing() as connection:
            connection.execute("UPDATE ad_accounts SET name='تيرا' WHERE id='70003333'")
        for ad_id, account in (("1", "70001111"), ("2", "70002222"), ("3", "70003333")):
            self.ad(ad_id, 10, account=account)
        self.assertEqual({key: ad["account_name"] for key, ad in self.found().items()},
                         {"1": "حساب (1111)", "2": "حساب (2222)", "3": "تيرا"})
        with db.writing() as connection:
            connection.execute("UPDATE ad_accounts SET enabled=0 WHERE id='70003333'")
        self.assertEqual(sorted(self.found()), ["1", "2"])


class CampaignTest(DashboardTest):
    def setUp(self):
        super().setUp()
        db.set_setting("fx_manual", {"EGP": 10})
        db.set_setting("fees", {"default": {"percent": 0, "fixed": 1, "vat": 0}})
        self.cost(1, 4)
        for index in range(10):  # each order leaves 10 - 1 - 4 = 5 SAR
            self.order(500 + index, DAY, 10, [(1, 1, 10)], order_id=9000 + index)
        self.campaign("tiktok", "111", "Terra | Sales | KSA")
        self.campaign("tiktok", "222", "Terra | Traffic")
        self.campaign("google", "333", "Terra | SA | Search")

    def result(self):
        found = profit.campaigns(DAY, DAY)
        return found, {item["id"] or item["platform"]: item for item in found["campaigns"]}

    def test_platform_numbers_alone(self):
        self.spend("tiktok", "111", DAY, 100, purchases=4, value=400)
        self.spend("tiktok", "222", DAY, 400)
        found, table = self.result()
        self.assertEqual(found["basis"], "")
        self.assertAlmostEqual(found["margin_rate"], 0.5)
        self.assertIsNone(table["111"]["store"])
        self.assertEqual(table["111"]["result"]["state"], "win")
        self.assertAlmostEqual(table["111"]["result"]["amount"], 40 * 0.5 - 10)
        self.assertEqual(table["222"]["result"]["state"], "waste")
        self.assertAlmostEqual(table["222"]["result"]["amount"], -40)

    def test_a_small_spend_without_a_sale_is_too_early_to_judge(self):
        self.spend("google", "333", DAY, 100)
        self.assertEqual(self.result()[1]["333"]["result"]["state"], "early")

    def test_store_numbers_next_to_platform_numbers(self):
        self.spend("tiktok", "111", DAY, 100, purchases=9, value=900)
        self.spend("google", "333", DAY, 200, purchases=0)
        for index in range(5):
            self.came_from(500 + index, DAY, campaign="Terra | Sales | KSA", campaign_id="111")
        for index in range(5, 8):
            self.came_from(500 + index, DAY, "google", "cpc", campaign="terra | sa | search")
        self.came_from(508, DAY, "(direct)", "(none)")
        found, table = self.result()
        self.assertEqual(found["basis"], "store")
        self.assertEqual(found["coverage"]["matched"], 9)
        self.assertAlmostEqual(found["coverage"]["share"], 0.9)
        self.assertEqual(table["111"]["purchases"], 9)
        self.assertEqual(table["111"]["store"]["orders"], 5)
        self.assertAlmostEqual(table["111"]["store"]["profit"], 25 - 10)
        self.assertEqual(table["111"]["result"], {"state": "win", "basis": "store", "amount": 15})
        self.assertAlmostEqual(table["333"]["store"]["profit"], 15 - 20)
        self.assertEqual(table["333"]["result"]["state"], "loss")
        names = {item["key"]: item for item in profit.channels(DAY, DAY)["channels"]}
        self.assertEqual(names["direct"]["orders"], 1)
        self.assertEqual(names["tiktok"]["name"], "إعلانات تيك توك")

    def test_orders_can_be_matched_by_id_instead_of_number(self):
        self.spend("tiktok", "111", DAY, 100, purchases=9, value=900)
        for index in range(6):
            self.came_from(9000 + index, DAY, campaign_id="111")
        self.assertEqual(self.result()[1]["111"]["store"]["orders"], 6)

    def test_an_equal_number_from_another_time_is_not_a_match(self):
        self.spend("tiktok", "111", DAY, 100, purchases=9, value=900)
        for index in range(6):
            self.came_from(500 + index, "2026-11-13", campaign_id="111")
        found, _ = self.result()
        self.assertEqual(found["coverage"]["matched"], 0)

    def test_orders_without_a_campaign_name_do_not_condemn_the_campaign(self):
        self.spend("tiktok", "111", DAY, 100, purchases=9, value=900)
        for index in range(8):
            self.came_from(500 + index, DAY, "tiktok", "paid")
        found, table = self.result()
        self.assertIsNone(table["111"]["store"])
        self.assertEqual(table["111"]["result"]["basis"], "platform")
        self.assertEqual(table["tiktok"]["store"]["orders"], 8)
        platform = found["platforms"][0]
        self.assertFalse(platform["named"])
        self.assertEqual(platform["store"]["orders"], 8)

    def test_purchases_counted_by_analytics_without_order_numbers(self):
        self.spend("tiktok", "111", DAY, 100, purchases=9, value=900)
        with db.writing() as connection:
            db.upsert(connection, "visits", ("day", "source", "medium", "campaign", "campaign_id"), [{
                "day": DAY, "source": "tiktok", "medium": "cpc", "campaign": "x", "campaign_id": "111",
                "sessions": 50, "purchases": 6, "revenue": 60,
            }])
        found, table = self.result()
        self.assertEqual(found["basis"], "analytics")
        self.assertEqual(table["111"]["store"]["orders"], 6)
        self.assertAlmostEqual(table["111"]["store"]["profit"], 60 * 0.5 - 10)

    def test_free_visits_are_not_counted_as_ads(self):
        self.assertEqual(profit.channel_of("tiktok.com", "referral")[0], "tiktok_free")
        self.assertEqual(profit.channel_of("google", "organic")[0], "google_free")
        self.assertEqual(profit.channel_of("l.instagram.com", "referral")[1], "انستجرام")
        self.assertTrue(profit.channel_of("snapchat", "paid_social")[2])


if __name__ == "__main__":
    unittest.main()
