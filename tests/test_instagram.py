import threading
import time
from types import SimpleNamespace

import pytest

from social_publisher import db, media
from social_publisher.platforms.base import NeedsUserAction, Post
from social_publisher.platforms.instagram import Instagram, _session_file


class FakeClient:
    instances = []

    def __init__(self, twofa=False, bad_password=False):
        self.calls = []
        self.username = None
        self.twofa = twofa
        self.bad_password = bad_password
        self.challenge_code_handler = None
        FakeClient.instances.append(self)

    def load_settings(self, path):
        self.calls.append(("load_settings", str(path)))

    def dump_settings(self, path):
        self.calls.append(("dump_settings", str(path)))
        path.write_text("{}")

    def get_settings(self):
        return {"uuids": {"uuid": "x"}}

    def set_uuids(self, u):
        pass

    def login(self, username, password, verification_code=""):
        from instagrapi import exceptions as ex

        if self.bad_password:
            raise ex.BadPassword("bad")
        if self.twofa and not verification_code:
            raise ex.TwoFactorRequired("2fa")
        self.calls.append(("login", username, password, verification_code))
        self.username = username
        return True

    def get_timeline_feed(self):
        return {}

    def account_info(self):
        return SimpleNamespace(username=self.username)

    def _media(self, kind, *args, **kw):
        self.calls.append((kind, args, kw))
        return SimpleNamespace(code="ABC123", pk=42)

    def clip_upload(self, path, caption, thumbnail=None):
        assert thumbnail is not None
        return self._media("clip_upload", path, caption=caption)

    def video_upload(self, path, caption, thumbnail=None):
        return self._media("video_upload", path, caption=caption)

    def photo_upload(self, path, caption):
        return self._media("photo_upload", path, caption=caption)

    def album_upload(self, paths, caption):
        return self._media("album_upload", paths, caption=caption)

    def photo_upload_to_story(self, path, caption=""):
        return self._media("photo_upload_to_story", path)

    def video_upload_to_story(self, path, caption="", thumbnail=None):
        return self._media("video_upload_to_story", path)


@pytest.fixture
def account():
    return db.add_account("instagram", "my.brand", "secret")


def test_publish_types(account, media_files, monkeypatch):
    monkeypatch.setattr(media, "make_thumbnail", lambda p: p)
    FakeClient.instances.clear()
    ig = Instagram(client_factory=FakeClient)
    clip = media_files / "clip.mp4"
    pics = [media_files / "pic1.jpg", media_files / "pic2.jpg"]

    r = ig.publish(account, Post([clip], "ريل", "", "auto"))
    assert r.url == "https://www.instagram.com/reel/ABC123/"
    r = ig.publish(account, Post(pics, "كاروسيل", "", "auto"))
    assert r.url == "https://www.instagram.com/p/ABC123/"
    ig.publish(account, Post(pics[:1], "صورة", "", "auto"))
    ig.publish(account, Post([clip], "", "", "story"))
    ig.publish(account, Post([clip], "", "", "video"))

    cl = FakeClient.instances[0]
    kinds = [c[0] for c in cl.calls]
    assert kinds.count("login") == 1  # session reused between posts
    assert ["clip_upload", "album_upload", "photo_upload", "video_upload_to_story", "video_upload"] == [
        k for k in kinds if k.endswith("upload") or k.endswith("story")
    ]
    assert _session_file(account).exists()


def test_wrong_media_for_type(account, media_files, monkeypatch):
    monkeypatch.setattr(media, "make_thumbnail", lambda p: p)
    from social_publisher.platforms.base import PublishError

    ig = Instagram(client_factory=FakeClient)
    with pytest.raises(PublishError):
        ig.publish(account, Post([media_files / "clip.mp4"], "", "", "photo"))
    with pytest.raises(PublishError):
        ig.publish(account, Post([media_files / "clip.mp4"], "", "", "tweet"))


def test_two_factor_asks_user(account):
    ig = Instagram(client_factory=lambda: FakeClient(twofa=True))

    def answer():
        for _ in range(100):
            prompts = db.open_prompts()
            if prompts:
                db.answer_prompt(prompts[0]["id"], "654321")
                return
            time.sleep(0.1)

    t = threading.Thread(target=answer)
    t.start()
    msg = ig.login(account)
    t.join()
    assert "my.brand" in msg
    cl = FakeClient.instances[-1]
    assert ("login", "my.brand", "secret", "654321") in cl.calls


def test_bad_password_needs_user(account):
    ig = Instagram(client_factory=lambda: FakeClient(bad_password=True))
    with pytest.raises(NeedsUserAction):
        ig.login(account)


def test_real_instagrapi_client_config(account):
    """The real client gets the proxy and Saudi locale without touching the network."""
    from social_publisher import proxy

    proxy.save("http", "gw.dataimpulse.com", 823, "u", "p")
    cl = Instagram()._new_client(account)
    assert cl.proxy == "http://u:p@gw.dataimpulse.com:823"
    assert cl.locale == "ar_SA" and cl.country == "SA" and cl.country_code == 966
    assert cl.timezone_offset == 3 * 3600


def test_real_video_analysis(tmp_path):
    """instagrapi's video analysis (duration + thumbnail) works with the bundled ffmpeg."""
    import imageio_ffmpeg
    import subprocess
    from instagrapi.mixins.video import analyze_video

    out = tmp_path / "v.mp4"
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-f", "lavfi", "-i", "color=c=red:s=360x640:d=2",
                    "-pix_fmt", "yuv420p", str(out)], check=True, capture_output=True)
    cover = media.make_thumbnail(out)
    width, height, duration, thumb = analyze_video(out, thumbnail=cover)
    assert (width, height) == (360, 640) and 1.5 < duration < 2.5
    assert thumb.exists()
    assert media.kind(out) == "video"
