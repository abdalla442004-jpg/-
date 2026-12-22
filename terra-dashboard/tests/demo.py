"""Runs the dashboard on invented data, to look at it without any real key.

    python -m tests.demo [port]
"""

import json
import os
import sys
import tempfile
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
HOME = tempfile.mkdtemp(prefix="terra-demo-")
os.environ["TERRA_DASHBOARD_HOME"] = HOME
os.environ.setdefault("TERRA_DASHBOARD_REPORTS", str(Path(HOME) / "reports"))
os.environ["TERRA_DASHBOARD_PORT"] = sys.argv[1] if len(sys.argv) > 1 else "8791"

from terra_dashboard import db, paths, server, sync, util, views  # noqa: E402
from terra_dashboard.connectors import google_ads, google_auth, store, tiktok  # noqa: E402
from tests.fake_apis import PRODUCTS, STORE_KEY, FakeServices, World  # noqa: E402


def connect_everything() -> None:
    store.connect(STORE_KEY)
    google_auth.save_client(json.dumps({"installed": {
        "client_id": "1-demo.apps.googleusercontent.com", "client_secret": "demo-secret", "project_id": "terra-demo"}}))
    query = urllib.parse.parse_qs(urllib.parse.urlsplit(google_auth.begin("http://127.0.0.1/")).query)
    google_auth.finish(query["state"][0], "good-code")
    tiktok.save_app("7500000000000000009", "x" * 40, "https://terra-stores.com/")
    accounts = tiktok.finish("https://terra-stores.com/?auth_code=goodauthcode123")
    views.choose_accounts("tiktok", [{**item, "on": True} for item in accounts])
    views.choose_accounts("google", [{**item, "on": True} for item in google_ads.accounts()])
    db.set_setting("ga_property", {"id": "333", "name": "الموقع"})
    db.set_setting("merchant_account", {"id": "555", "name": "متجري"})


def write_costs(world) -> None:
    for item, (_, _, _, amount, currency, customers) in zip(world.products, PRODUCTS):
        if amount is not None:
            views.save_cost({"product_id": str(item["id"]), "amount": amount, "currency": currency, "customers": customers})
    db.set_setting("fees", {"default": {"percent": 2.2, "fixed": 0.5, "vat": 15}, "methods": {}})
    month = util.month_of(util.today())
    for name, kind, amount, currency in (("مرتب خدمة العملاء", "مرتبات", 9000, "EGP"), ("اشتراك منصة المتجر", "المتجر والدومين", 199, "SAR"),
                                         ("أدوات التصميم", "اشتراكات وأدوات", 25, "USD"), ("إنترنت وكهربا", "إيجار ومكتب", 1500, "EGP")):
        views.save_expense({"name": name, "category": kind, "amount": amount, "currency": currency,
                            "start_month": util.add_months(month, -8)})


def main() -> None:
    world = World(days=int(os.environ.get("DEMO_DAYS", "120")))
    if os.environ.get("DEMO_COMPLETE"):
        # Every product has a cost, so the verdict is final.
        PRODUCTS[10] = (*PRODUCTS[10][:3], 9, "SAR", 1)
    with FakeServices(world):
        if not os.environ.get("DEMO_EMPTY"):
            connect_everything()
            for source in sync.SOURCES:
                sync.keeper.refresh([source])
            sync.keeper.wait(120)
            write_costs(world)
        service = server.create()
        print(f"http://{paths.HOST}:{paths.PORT}/", flush=True)
        service.serve_forever()


if __name__ == "__main__":
    main()
