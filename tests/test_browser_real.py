"""Runs the real hidden-browser engine (Chromium via Playwright) against a fake local site."""

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

pytest.importorskip("playwright")

from social_publisher import db  # noqa: E402
from social_publisher.platforms.base import NeedsUserAction, Post  # noqa: E402
from social_publisher.platforms.browser import BrowserPlatform, load_flows  # noqa: E402

LOGIN = """<html><body>
<form id=f><input name=username><input type=password name=pw><button type=submit id=go>دخول</button></form>
<script>
document.getElementById('f').onsubmit = e => {
  e.preventDefault();
  const u = document.querySelector('[name=username]').value, p = document.querySelector('[name=pw]').value;
  if (u === 'brand' && p === 's3cret') { document.cookie = 'sessionid=ok; path=/; max-age=86400'; location.href = '/home'; }
  else document.body.insertAdjacentHTML('beforeend', '<p id=err>wrong</p>');
};
</script></body></html>"""

UPLOAD = """<html><body>
<script>if (!document.cookie.includes('sessionid=ok')) location.href='/login';</script>
<input type=file id=file multiple style="display:none">
<div id=cap contenteditable=true style="min-height:40px;border:1px solid"></div>
<p id=state>waiting</p>
<button id=post disabled>Post</button>
<script>
const f = document.getElementById('file'), b = document.getElementById('post');
f.onchange = () => setTimeout(() => { document.getElementById('state').textContent = 'Uploaded'; b.disabled = false; }, 400);
b.onclick = async () => {
  const body = JSON.stringify({caption: document.getElementById('cap').innerText,
                               files: [...f.files].map(x => x.name)});
  const r = await fetch('/api/publish', {method: 'POST', body});
  const j = await r.json();
  location.href = '/done?id=' + j.id;
};
</script></body></html>"""

DONE = """<html><body><a id=link href="/v/{id}">شوف الفيديو</a></body></html>"""


@pytest.fixture
def site():
    published = []

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, html, code=200):
            data = html.encode()
            self.send_response(code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path.startswith("/login"):
                return self._send(LOGIN)
            if self.path.startswith("/upload") or self.path.startswith("/home"):
                return self._send(UPLOAD)
            if self.path.startswith("/done"):
                return self._send(DONE.replace("{id}", self.path.split("id=")[-1]))
            return self._send("<html>ok</html>")

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            published.append(body)
            data = json.dumps({"id": len(published)}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}", published
    srv.shutdown()


@pytest.fixture(autouse=True)
def chromium(monkeypatch):
    for p in ("/opt/pw-browsers/chromium",):
        if os.path.exists(p):
            monkeypatch.setenv("SOCIAL_PUBLISHER_CHROMIUM", p)


def make_flows(base):
    return {
        "tiktok": {
            "display_name": "Fake TikTok",
            "post_types": ["video"],
            "base_url": base,
            "timeout": 15,
            "logged_in": {"url": f"{base}/upload", "cookie": "sessionid", "not_url_contains": ["/login"]},
            "login": [
                {"do": "goto", "url": f"{base}/login"},
                {"do": "click", "selector": ["#cookie-banner"], "optional": True, "timeout": 1},
                {"do": "fill", "selector": ["[name=username]"], "value": "$username"},
                {"do": "fill", "selector": ["input[type=password]"], "value": "$password"},
                {"do": "click", "selector": ["#does-not-exist", "#go"]},
                {"do": "wait_url", "contains": ["/home"], "timeout": 10},
            ],
            "publish": {"video": [
                {"do": "goto", "url": f"{base}/upload"},
                {"do": "upload", "selector": ["#file"], "files": "$files", "first_only": True},
                {"do": "wait_text", "text": ["Uploaded"], "timeout": 10},
                {"do": "type", "selector": ["#cap"], "value": "$caption"},
                {"do": "wait_enabled", "selector": ["#post"], "timeout": 10},
                {"do": "click", "selector": ["#post"]},
                {"do": "wait_url", "contains": ["/done"], "timeout": 10},
                {"do": "capture", "selector": ["#link"], "attr": "href", "as": "url"},
            ]},
        }
    }


def test_login_then_publish_with_real_browser(site, media_files):
    base, published = site
    acc = db.add_account("tiktok", "brand", "s3cret")
    plat = BrowserPlatform("tiktok", flows=make_flows(base))

    assert "تم تسجيل الدخول" in plat.login(acc, interactive=False)
    # session saved in the account's own profile: second login is instant
    assert "بالفعل" in plat.login(acc, interactive=False)

    caption = "أقوى عرض في الرياض 🔥\n#السعودية #عروض"
    res = plat.publish(acc, Post([media_files / "clip.mp4"], caption, "", "auto"))
    assert res.url == f"{base}/v/1"
    assert published[0]["files"] == ["clip.mp4"]
    assert "أقوى عرض في الرياض 🔥" in published[0]["caption"]
    assert "#السعودية #عروض" in published[0]["caption"]


def test_wrong_password_needs_user(site, media_files):
    base, _ = site
    acc = db.add_account("tiktok", "brand", "WRONG")
    plat = BrowserPlatform("tiktok", flows=make_flows(base))
    with pytest.raises(NeedsUserAction) as e:
        plat.login(acc, interactive=False)
    assert e.value.screenshot and Path(e.value.screenshot).exists()
    with pytest.raises(NeedsUserAction):
        plat.publish(acc, Post([media_files / "clip.mp4"], "x", "", "video"))


def test_broken_selector_gives_screenshot(site, media_files):
    from social_publisher.platforms.base import PublishError

    base, _ = site
    flows = make_flows(base)
    flows["tiktok"]["publish"]["video"][4]["selector"] = ["#renamed-button"]
    flows["tiktok"]["publish"]["video"][4]["timeout"] = 2
    acc = db.add_account("tiktok", "brand", "s3cret")
    plat = BrowserPlatform("tiktok", flows=flows)
    with pytest.raises(PublishError) as e:
        plat.publish(acc, Post([media_files / "clip.mp4"], "x", "", "video"))
    assert "#renamed-button" in str(e.value) and Path(e.value.screenshot).exists()


def test_builtin_flows_are_valid():
    """Every step in the shipped flows uses a known action."""
    from social_publisher.platforms.browser import FlowRunner

    known = {n[5:] for n in dir(FlowRunner) if n.startswith("step_")}

    def walk(steps):
        for s in steps:
            assert s["do"] in known, s
            for key in ("then", "else", "steps"):
                if key in s:
                    walk(s[key])

    flows = load_flows()
    assert set(flows) == {"tiktok", "youtube", "facebook", "snapchat"}
    for name, f in flows.items():
        walk(f["login"])
        for t, steps in f["publish"].items():
            walk(steps)
        for t in f["post_types"]:
            alias = f.get("publish_aliases", {}).get(t)
            assert t in f["publish"] or alias in f["publish"] or "default" in f["publish"], (name, t)
