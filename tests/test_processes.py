"""Real subprocesses: the MCP server over stdio (like Claude Desktop starts it) and the background worker."""

import asyncio
import os
import sys
import time

from social_publisher import db, worker


def test_mcp_stdio_server_like_claude_desktop(home, media_files):
    from mcp.client.session import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client

    env = {**os.environ}
    params = StdioServerParameters(command=sys.executable, args=["-m", "social_publisher", "mcp"], env=env)

    async def go():
        async with stdio_client(params) as streams:
            async with ClientSession(*streams) as s:
                await s.initialize()
                tools = {t.name for t in (await s.list_tools()).tools}
                added = await s.call_tool("add_account", {"platform": "instagram", "username": "brand",
                                                         "password": "pw"})
                media = await s.call_tool("list_media", {})
                return tools, added, media

    tools, added, media = asyncio.run(go())
    assert {"publish", "add_account", "login_account", "set_proxy", "submit_verification_code"} <= tools
    assert not added.is_error
    assert "clip.mp4" in media.content[0].text
    assert db.list_accounts()[0]["username"] == "brand"


def test_background_worker_process_runs_jobs(home, monkeypatch):
    monkeypatch.setenv("SOCIAL_PUBLISHER_PORT", str(worker.LOCK_PORT))
    acc = db.add_account("tiktok", "brand", "pw")
    job = db.create_job("publish", acc["id"], media=["does-not-exist.mp4"])
    try:
        assert worker.ensure_running(wait=15)
        assert worker.ensure_running()  # second call finds the running one
        deadline = time.time() + 30
        while time.time() < deadline and db.get_job(job["id"])["status"] in ("pending", "running"):
            time.sleep(0.3)
        j = db.get_job(job["id"])
        assert j["status"] == "failed" and "does-not-exist.mp4" in j["error"]
    finally:
        _stop_worker()


def _stop_worker():
    import signal
    import subprocess

    out = subprocess.run(["pgrep", "-f", "social_publisher worker"], capture_output=True, text=True).stdout
    for pid in out.split():
        try:
            os.kill(int(pid), signal.SIGTERM)
        except OSError:
            pass


def test_install_claude_keeps_other_servers(home, monkeypatch):
    import json

    from social_publisher import cli

    cfg = home / "Claude" / "claude_desktop_config.json"
    cfg.parent.mkdir(parents=True)
    cfg.write_text(json.dumps({"mcpServers": {"other": {"command": "x"}}, "theme": "dark"}))
    monkeypatch.setattr(cli, "claude_desktop_configs", lambda: [cfg])
    monkeypatch.setattr(cli.shutil, "which", lambda name: None)
    cli.install_claude()
    data = json.loads(cfg.read_text())
    assert data["theme"] == "dark" and "other" in data["mcpServers"]
    entry = data["mcpServers"]["social-publisher"]
    assert entry["command"] == sys.executable and entry["args"] == ["-m", "social_publisher", "mcp"]
