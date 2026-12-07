from datetime import timezone

import pytest

from social_publisher import crypto, db, proxy, timeutil


def test_encrypt_roundtrip():
    token = crypto.encrypt("باسورد سري 123")
    assert "سري" not in token
    assert crypto.decrypt(token) == "باسورد سري 123"


def test_accounts_hide_and_update_password():
    a = db.add_account("instagram", "brand", "pw1")
    assert "password_enc" not in a
    assert db.get_account_password(a["id"]) == "pw1"
    b = db.add_account("instagram", "brand", "pw2")
    assert b["id"] == a["id"]
    assert db.get_account_password(a["id"]) == "pw2"
    with db.connect() as c:
        raw = c.execute("SELECT password_enc FROM accounts").fetchone()[0]
    assert "pw2" not in raw


def test_secret_setting_is_encrypted():
    proxy.save("http", "gw.dataimpulse.com", 823, "user__cr.sa", "p@ss:word")
    with db.connect() as c:
        raw = c.execute("SELECT value FROM settings WHERE key='proxy'").fetchone()[0]
    assert raw.startswith("enc:") and "p@ss" not in raw
    cfg = proxy.load()
    assert cfg.url() == "http://user__cr.sa:p%40ss%3Aword@gw.dataimpulse.com:823"
    assert cfg.playwright() == {"server": "http://gw.dataimpulse.com:823", "username": "user__cr.sa",
                                "password": "p@ss:word"}
    assert cfg.masked()["password"] == "********"


def test_proxy_validation():
    with pytest.raises(ValueError):
        proxy.save("ftp", "h", 1)
    with pytest.raises(ValueError):
        proxy.save("http", "h", 70000)
    assert proxy.save("SOCKS5", "h", 1080).scheme == "socks5"
    proxy.set_enabled(False)
    assert proxy.load() is None


def test_proxy_test_reports_country(monkeypatch):
    import httpx

    seen = {}

    class FakeClient:
        def __init__(self, proxy=None, timeout=None):
            seen["proxy"] = proxy

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url):
            return httpx.Response(200, json={"ip": "5.5.5.5", "country": "SA", "city": "Riyadh"})

    monkeypatch.setattr(httpx, "Client", FakeClient)
    proxy.save("http", "gw.dataimpulse.com", 823, "u", "p")
    r = proxy.test()
    assert r["ok"] and r["is_saudi"] and r["ip"] == "5.5.5.5"
    assert seen["proxy"] == "http://u:p@gw.dataimpulse.com:823"


def test_schedule_parsing_defaults_to_riyadh():
    dt = timeutil.parse_schedule("2026-12-08 21:00")
    assert dt.tzinfo == timezone.utc and dt.hour == 18
    assert timeutil.parse_schedule("") is None
    assert timeutil.parse_schedule("now") is None
    assert timeutil.parse_schedule("2026-12-08T21:00:00Z").hour == 21
    assert timeutil.to_riyadh(db.iso(dt)) == "2026-12-08 21:00"
    assert timeutil.parse_schedule("+2h") > db.now_utc()


def test_claim_due_jobs_only_due_and_once():
    from datetime import timedelta

    a = db.add_account("tiktok", "x", "y")
    due = db.create_job("publish", a["id"])
    db.create_job("publish", a["id"], scheduled_at=db.now_utc() + timedelta(hours=1))
    claimed = db.claim_due_jobs()
    assert [j["id"] for j in claimed] == [due["id"]]
    assert claimed[0]["status"] == "running" and claimed[0]["attempts"] == 1
    assert db.claim_due_jobs() == []
    assert db.reset_stale_running() == 1
