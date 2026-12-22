"""Files exported by hand: recognised, previewed, then saved once."""

import io
import zipfile

from tests.base import DashboardTest
from terra_dashboard import db, importer
from terra_dashboard.net import ApiError

TIKTOK = """Campaign name,By Day,Cost,Impressions,Clicks (destination),Purchases (website),Purchase value (website),Currency
مبيعات | بحث,2026-12-01,"1,250.50","40,100",900,12,"2,100.75",EGP
مبيعات | بحث,2026-12-02,980,30000,700,9,1500,EGP
زيارات المتجر,2026-12-01,300,90000,2000,0,0,EGP
Total of 3 results,-,"2,530.50",160100,3600,21,3600.75,EGP
"""
GOOGLE = """Campaign report
"November 1, 2026 - November 30, 2026"
Campaign status\tCampaign\tCampaign ID\tDay\tCurrency code\tCost\tImpr.\tClicks\tConversions\tConv. value
Enabled\tSearch | SA\t21000000001\tNov 1, 2026\tEGP\t120.50\t1,200\t40\t2.00\t310.00
Enabled\tSearch | SA\t21000000001\tNov 2, 2026\tEGP\t99.50\t1,000\t30\t1.00\t100.00
Total: Campaigns\t --\t --\t --\tEGP\t220.00\t2,200\t70\t3.00\t410.00
"""


def workbook(rows):
    """A small Excel file, written the way exports write them."""
    strings, lines = [], []
    for number, row in enumerate(rows, 1):
        cells = []
        for column, value in enumerate(row):
            place = f"{chr(65 + column)}{number}"
            if value is None:
                continue
            if isinstance(value, (int, float)):
                cells.append(f'<c r="{place}"><v>{value}</v></c>')
            else:
                strings.append(value)
                cells.append(f'<c r="{place}" t="s"><v>{len(strings) - 1}</v></c>')
        lines.append(f'<row r="{number}">{"".join(cells)}</row>')
    space = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w") as book:
        book.writestr("xl/sharedStrings.xml", f"<sst {space}>" + "".join(f"<si><t>{text}</t></si>" for text in strings) + "</sst>")
        book.writestr("xl/worksheets/sheet1.xml", f"<worksheet {space}><sheetData>{''.join(lines)}</sheetData></worksheet>")
    return held.getvalue()


class ImporterTest(DashboardTest):
    def load(self, content, **choices):
        seen = importer.preview(content if isinstance(content, bytes) else content.encode(), "ads")
        platform = choices.pop("platform", seen["platform"])
        currency = choices.pop("currency", seen["currency"])
        return seen, importer.commit(seen["token"], seen["mapping"], platform, currency)

    def total(self, column="spend"):
        return db.value(f"SELECT sum({column}) FROM ad_daily")

    def test_tiktok_export(self):
        seen, done = self.load(TIKTOK)
        self.assertEqual((seen["platform"], seen["currency"], seen["missing"]), ("tiktok", "file", []))
        self.assertEqual((done["saved"], done["skipped"], done["campaigns"]), (3, 1, 2))
        self.assertEqual((done["from"], done["to"]), ("2026-12-01", "2026-12-02"))
        self.assertAlmostEqual(self.total(), 2530.5)
        self.assertAlmostEqual(self.total("value"), 3600.75)
        self.assertEqual((db.setting("ads_from:tiktok"), db.setting("ads_until:tiktok")), ("2026-12-01", "2026-12-02"))

    def test_google_export_in_its_own_encoding(self):
        seen, done = self.load(GOOGLE.encode("utf-16"))
        self.assertEqual((seen["platform"], done["saved"], done["skipped"]), ("google", 2, 1))
        self.assertAlmostEqual(self.total(), 220)
        self.assertEqual(db.value("SELECT campaign_id FROM ad_daily LIMIT 1"), "21000000001")

    def test_arabic_excel_file(self):
        _, done = self.load(workbook([
            ["تقرير الحملات"], ["اسم الحملة", "التاريخ", "التكلفة", "مرات الظهور", "النقرات", "المشتريات", "العملة"],
            ["حملة شاهد", 46357, 150.5, 1000, 50, 3, "EGP"], ["حملة شاهد", 46358, 100, 900, 40, 1, "EGP"],
        ]), platform="tiktok")
        self.assertEqual((done["from"], done["to"], done["saved"]), ("2026-12-01", "2026-12-02", 2))
        self.assertAlmostEqual(self.total(), 250.5)

    def test_the_same_file_twice_counts_once(self):
        self.load(TIKTOK)
        self.load(TIKTOK)
        self.assertAlmostEqual(self.total(), 2530.5)

    def test_numbers_from_the_platform_win(self):
        self.campaign("tiktok", "77", "مبيعات | بحث", account="acc")
        self.spend("tiktok", "77", "2026-12-01", 1300)
        _, done = self.load(TIKTOK)
        self.assertEqual((done["saved"], done["kept"]), (2, 1))
        self.assertEqual(db.value("SELECT spend FROM ad_daily WHERE campaign_id='77' AND day='2026-12-01'"), 1300)

    def test_numbers_excel_has_rounded_are_not_used(self):
        self.assertEqual(importer._long_numbers(["7512345678901234567", "123-456-7890", ""]), ["7512345678901234567", "1234567890", ""])
        for rounded in ("7.51235E+18", "7512345678901230000", "1.8123456789012E+15", "1812345678901230"):
            self.assertEqual(importer._long_numbers([rounded]), [""], rounded)
        # A real number may end in a zero; its neighbours show that Excel did not write it.
        self.assertEqual(importer._long_numbers(["1812345678901230", "1812345678901237"]), ["1812345678901230", "1812345678901237"])
        self.assertEqual(importer._long_numbers(["1812345678901230", "1812345678901240"]), ["", ""])
        self.assertEqual(importer._long_numbers(["7512345678901230000", "7512345678901234567"]), ["", "7512345678901234567"])
        # Kept without an account, so linking TikTok replaces it instead of adding to it.
        self.load("Campaign name,Campaign ID,Account ID,By Day,Cost,Currency\n"
                  "مبيعات,1.81235E+15,7.51235E+18,2026-12-01,900,EGP\n", platform="tiktok")
        self.assertEqual(db.rows("SELECT account_id, campaign_id FROM ad_daily"),
                         [{"account_id": "", "campaign_id": "name:مبيعات"}])

    def test_report_without_days_is_refused(self):
        with self.assertRaises(ApiError) as caught:
            self.load("Campaign name,Cost\nحملة,500\n", platform="tiktok", currency="EGP")
        self.assertIn("اليوم", caught.exception.message)

    def test_unknown_currency_is_asked(self):
        with self.assertRaises(ApiError) as caught:
            self.load("Campaign name,By Day,Cost\nحملة,2026-12-01,500\n")
        self.assertIn("عملة", caught.exception.message)

    def test_averages_are_never_taken_for_totals(self):
        header = ("Campaign name", "By Day", "CPC (destination)", "Cost per purchase (website)", "Purchase ROAS (website)",
                  "Total Cost", "Purchase rate (website)", "Purchases (all channels)", "Total payment value (all channels)")
        _, mapping = importer._header([list(header)], importer.FIELDS)
        self.assertEqual(mapping, {"campaign": 0, "day": 1, "spend": 5, "purchases": 7, "value": 8})

    def test_unusable_files(self):
        for content in (b"", b"PK\x03\x04broken", b"\xd0\xcf\x11\xe0old", b"\x00\x01\x02\x03", b"one line"):
            with self.assertRaises(ApiError):
                importer.preview(content, "ads")

    def test_a_token_works_once(self):
        seen, _ = self.load(TIKTOK)
        with self.assertRaises(ApiError):
            importer.commit(seen["token"], seen["mapping"], "tiktok", "")

    def test_product_costs(self):
        self.product(84, "اشتراك شاهد VIP شهر", 7.99)
        self.product(85, "كانفا برو", 10)
        content = "id,name,price,costPrice,salesPerAccount\n84,x,7.99,260,5\n,كانفا برو,10,11.5,1\n999,غير موجود,5,1,1\n"
        seen = importer.preview(content.encode(), "costs")
        self.assertEqual(seen["missing"], [])
        done = importer.commit(seen["token"], seen["mapping"], "", "EGP")
        self.assertEqual((done["saved"], done["skipped"]), (2, 1))
        self.assertEqual(db.row("SELECT amount, currency, customers FROM product_costs WHERE product_id='84'"),
                         {"amount": 260, "currency": "EGP", "customers": 5})
