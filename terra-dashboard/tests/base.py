"""Shared pieces for the tests: a throwaway data folder and quick inserts."""

import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from terra_dashboard import db, net, util  # noqa: E402

_real_open = net._open


def _only_this_computer(request, timeout):
    """No test may reach a real service, whatever it asks for."""
    if request.host.split(":")[0] != "127.0.0.1":
        raise AssertionError(f"a test tried to reach {request.host}")
    return _real_open(request, timeout)


net._open = _only_this_computer


class DashboardTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.folder.cleanup)
        previous = {name: os.environ.get(name) for name in ("TERRA_DASHBOARD_HOME", "TERRA_DASHBOARD_REPORTS")}
        os.environ["TERRA_DASHBOARD_HOME"] = self.folder.name
        os.environ["TERRA_DASHBOARD_REPORTS"] = str(Path(self.folder.name) / "reports")

        def restore():
            db.close()
            for name, value in previous.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value

        self.addCleanup(restore)

    def order(self, number, day, total, items, *, status="completed", method="card", order_id=None):
        with db.writing() as connection:
            db.upsert(connection, "orders", ("id",), [{
                "id": str(order_id or f"o{number}"), "number": str(number), "status": status, "total": total,
                "currency": "SAR", "payment_method": method, "coupon": "", "created_at": f"{day}T09:00:00Z",
                "day": day, "updated_at": None, "items_known": 1,
            }])
            db.upsert(connection, "order_items", ("order_id", "line"), [
                {"order_id": str(order_id or f"o{number}"), "line": line, "product_id": str(product),
                 "name": f"منتج {product}", "qty": qty, "price": price}
                for line, (product, qty, price) in enumerate(items)
            ])

    def product(self, product_id, name, price):
        with db.writing() as connection:
            db.upsert(connection, "products", ("id",), [{
                "id": str(product_id), "name": name, "price": price, "status": "active", "category": "",
                "image": "", "position": 0, "updated_at": None,
            }])

    def cost(self, product_id, amount, currency="SAR", customers=1, valid_from="2000-01-01"):
        with db.writing() as connection:
            db.upsert(connection, "product_costs", ("product_id", "valid_from"), [{
                "product_id": str(product_id), "valid_from": valid_from, "amount": amount, "currency": currency,
                "customers": customers, "created_at": util.now_iso(),
            }])

    def expense(self, name, amount, currency="SAR", start="2026-01", end=None):
        with db.writing() as connection:
            connection.execute(
                "INSERT INTO expenses (name, category, amount, currency, start_month, end_month, created_at) "
                "VALUES (?, 'أخرى', ?, ?, ?, ?, ?)",
                (name, amount, currency, start, end, util.now_iso()),
            )

    def campaign(self, platform, campaign_id, name, account="acc", currency="EGP", **extra):
        with db.writing() as connection:
            db.upsert(connection, "ad_accounts", ("platform", "id"), [{
                "platform": platform, "id": account, "name": "حساب", "currency": currency,
            }])
            db.upsert(connection, "campaigns", ("platform", "account_id", "id"), [{
                "platform": platform, "account_id": account, "id": campaign_id, "name": name, "state": "on", **extra,
            }])

    def spend(self, platform, campaign_id, day, amount, *, account="acc", currency="EGP", purchases=0, value=0,
              clicks=0, impressions=0):
        with db.writing() as connection:
            db.upsert(connection, "ad_daily", ("platform", "account_id", "campaign_id", "day"), [{
                "platform": platform, "account_id": account, "campaign_id": campaign_id, "day": day,
                "currency": currency, "spend": amount, "impressions": impressions, "clicks": clicks,
                "purchases": purchases, "value": value, "source": "api",
            }])
        db.set_setting(f"ads_until:{platform}", util.today().isoformat())

    def came_from(self, transaction_id, day, source="tiktok", medium="cpc", campaign="", campaign_id="", revenue=0):
        with db.writing() as connection:
            db.upsert(connection, "order_sources", ("transaction_id",), [{
                "transaction_id": str(transaction_id), "day": day, "source": source, "medium": medium,
                "campaign": campaign, "campaign_id": campaign_id, "revenue": revenue,
            }])
