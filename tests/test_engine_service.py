import asyncio
import time

import pytest

from fakes import FakePlatform
from social_publisher import db, engine, platforms, service


def _acc(platform="tiktok", user="brand"):
    return db.add_account(platform, user, "pw")


def test_engine_success_records_url(media_files):
    fake = FakePlatform("tiktok")
    platforms.register(fake)
    a = _acc()
    job = db.create_job("publish", a["id"], media=["clip.mp4"], caption="هلا")
    db.claim_due_jobs()
    out = engine.run_job(job)
    assert out["status"] == "done" and out["result_url"].startswith("https://example.test/tiktok/brand")
    assert fake.published[0][1].files[0].name == "clip.mp4"


def test_engine_retries_then_fails(media_files):
    platforms.register(FakePlatform("tiktok", mode="flaky"))
    a = _acc()
    job = db.create_job("publish", a["id"], media=["clip.mp4"])
    for attempt in range(1, db.MAX_ATTEMPTS + 1):
        db.update_job(job["id"], scheduled_at=db.iso(db.now_utc()))
        claimed = db.claim_due_jobs()
        assert claimed, f"attempt {attempt} not claimed"
        out = engine.run_job(claimed[0])
        expected = "pending" if attempt < db.MAX_ATTEMPTS else "failed"
        assert out["status"] == expected
    assert "network glitch" in out["error"]


def test_engine_needs_action_and_missing_file(media_files):
    platforms.register(FakePlatform("tiktok", mode="needs"))
    a = _acc()
    out = engine.run_job(db.create_job("publish", a["id"], media=["clip.mp4"]))
    assert out["status"] == "needs_action"
    assert db.get_account(a["id"])["status"] == "needs_action"
    out = engine.run_job(db.create_job("publish", a["id"], media=["nope.mp4"]))
    assert out["status"] == "failed" and "nope.mp4" in out["error"]


def test_publish_now_multi_platform_with_captions(media_files, inline_worker):
    tt, ig = FakePlatform("tiktok"), FakePlatform("instagram")
    platforms.register(tt)
    platforms.register(ig)
    _acc("tiktok", "tt_brand")
    _acc("instagram", "ig_brand")
    res = service.publish(["tiktok", "انستا"], ["clip.mp4"], caption="عام",
                          captions={"tiktok": "كابشن تيك توك"}, wait_seconds=20)
    statuses = {p["platform"]: p for p in res["posts"]}
    assert statuses["tiktok"]["status"] == "done" and statuses["instagram"]["status"] == "done"
    assert tt.published[0][1].caption == "كابشن تيك توك"
    assert ig.published[0][1].caption == "عام"


def test_scheduled_publish_waits(media_files, inline_worker):
    platforms.register(FakePlatform("tiktok"))
    _acc()
    res = service.publish("all", ["clip.mp4"], caption="x", schedule_at="2099-01-01 21:00")
    assert res["scheduled_riyadh"] == "2099-01-01 21:00"
    time.sleep(0.6)
    assert service.list_posts()[0]["status"] == "pending"
    pid = res["posts"][0]["post_id"]
    assert service.cancel_post(pid)["cancelled"]
    assert service.list_posts("cancelled")[0]["post_id"] == pid


def test_target_resolution_errors(media_files):
    _acc("tiktok", "one")
    with pytest.raises(ValueError):
        service.resolve_targets(["snapchat"])
    with pytest.raises(ValueError):
        service.resolve_targets(["tiktok:other"])
    assert len(service.resolve_targets("tiktok:@one")) == 1
    with pytest.raises(FileNotFoundError):
        service.publish(["tiktok"], ["missing.mp4"])


def test_login_with_verification_code(inline_worker):
    platforms.register(FakePlatform("tiktok", mode="code"))
    a = _acc()
    res = service.login_account(a["id"], wait_seconds=10)
    assert res["needs_your_action"], res
    pid = res["needs_your_action"][0]["prompt_id"]
    assert service.submit_verification_code(pid, "123456")["accepted"]
    done = service.check_login(res["login_job_id"], wait_seconds=10)
    assert done["status"] == "done" and "123456" in done["message"]
    assert db.get_account(a["id"])["status"] == "ok"


def test_retry_failed_post(media_files, inline_worker):
    fake = FakePlatform("tiktok", mode="fatal")
    platforms.register(fake)
    _acc()
    res = service.publish(["tiktok"], ["clip.mp4"], wait_seconds=10)
    pid = res["posts"][0]["post_id"]
    assert res["posts"][0]["status"] == "failed"
    fake.mode = "ok"
    service.retry_post(pid)
    deadline = time.time() + 10
    while time.time() < deadline and db.get_job(pid)["status"] != "done":
        time.sleep(0.2)
    assert db.get_job(pid)["status"] == "done"


def test_mcp_tools_end_to_end(media_files, inline_worker):
    from social_publisher.mcp_server import mcp

    platforms.register(FakePlatform("tiktok"))

    async def go():
        await mcp.call_tool("add_account", {"platform": "تيك توك", "username": "@brand", "password": "pw"})
        r = await mcp.call_tool("publish", {"targets": ["tiktok"], "media": ["clip.mp4"], "caption": "هلا والله"})
        s = await mcp.call_tool("get_status", {})
        return r, s

    r, s = asyncio.run(go())
    import json

    assert not r.is_error, r
    payload = json.loads(r.content[0].text)
    assert payload["posts"][0]["status"] == "done"
    assert payload["posts"][0]["account"] == "brand"
    assert json.loads(s.content[0].text)["accounts"][0]["platform"] == "tiktok"
