"""Instagram with username + password (no browser), via instagrapi."""

from __future__ import annotations

import logging
from pathlib import Path

from .. import db, media, paths, proxy
from .base import NeedsUserAction, Platform, Post, PublishError, PublishResult, ask_user

log = logging.getLogger(__name__)


def _session_file(account: dict) -> Path:
    safe = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in account["username"])
    return paths.sessions_dir() / f"instagram_{account['id']}_{safe}.json"


class Instagram(Platform):
    name = "instagram"
    display_name = "إنستجرام"
    post_types = ("photo", "carousel", "reel", "video", "story")

    def __init__(self, client_factory=None):
        self._client_factory = client_factory
        self._clients: dict[int, object] = {}

    # ------------------------------------------------------------ client
    def _new_client(self, account: dict):
        if self._client_factory:
            return self._client_factory()
        from instagrapi import Client

        cl = Client()
        cl.delay_range = [2, 5]  # human-like pauses between private API calls
        cl.request_timeout = 30
        cfg = proxy.load()
        if cfg:
            cl.set_proxy(cfg.url())
        # Look like a phone in Saudi Arabia
        cl.set_locale("ar_SA")
        cl.set_country("SA")
        cl.set_country_code(966)
        cl.set_timezone_offset(3 * 3600)

        def challenge_code_handler(username, choice):
            where = {0: "رسالة SMS", 1: "الإيميل"}.get(getattr(choice, "value", choice), "الإيميل أو SMS")
            return ask_user(
                account["id"],
                f"إنستجرام بعت كود تأكيد لحساب @{username} على {where}. ابعت الكود.",
            )

        cl.challenge_code_handler = challenge_code_handler
        return cl

    def _client(self, account: dict, force_login: bool = False):
        from instagrapi.exceptions import LoginRequired

        cl = self._clients.get(account["id"])
        if cl is not None and not force_login:
            return cl
        cl = self._new_client(account)
        sess = _session_file(account)
        password = db.get_account_password(account["id"])
        if sess.exists() and not force_login:
            try:
                cl.load_settings(sess)
                cl.login(account["username"], password)
                cl.get_timeline_feed()  # confirm the saved session still works
                self._clients[account["id"]] = cl
                return cl
            except LoginRequired:
                log.info("instagram session expired for %s, logging in again", account["username"])
                old = cl.get_settings()
                cl = self._new_client(account)
                cl.set_uuids(old.get("uuids", {}))  # keep the same "device"
            except Exception as e:  # noqa: BLE001
                log.warning("saved session failed for %s: %s", account["username"], e)
                cl = self._new_client(account)
        self._fresh_login(cl, account, password)
        cl.dump_settings(sess)
        self._clients[account["id"]] = cl
        return cl

    def _fresh_login(self, cl, account: dict, password: str) -> None:
        from instagrapi import exceptions as ex

        try:
            cl.login(account["username"], password)
        except ex.TwoFactorRequired:
            code = ask_user(
                account["id"],
                f"حساب إنستجرام @{account['username']} عليه التحقق بخطوتين. ابعت الكود (من تطبيق المصادقة أو SMS).",
            )
            cl.login(account["username"], password, verification_code=code)
        except ex.BadPassword as e:
            raise NeedsUserAction(f"الباسورد غلط لحساب @{account['username']}: {e}") from e
        except (ex.ChallengeSelfieCaptcha, ex.RecaptchaChallengeForm, ex.CaptchaChallengeRequired) as e:
            raise NeedsUserAction(
                f"إنستجرام طالب تأكيد (كابتشا/سيلفي) لحساب @{account['username']}. "
                "افتح التطبيق على موبايلك وأكّد إن ده انت، وبعدين جرّب تاني."
            ) from e
        except ex.ChallengeRequired as e:
            raise NeedsUserAction(
                f"إنستجرام طالب تأكيد لحساب @{account['username']}. افتح التطبيق على موبايلك واضغط "
                "'ده كان أنا'، وبعدين جرّب تاني."
            ) from e

    # ------------------------------------------------------------ api
    def login(self, account: dict, interactive: bool = True) -> str:
        cl = self._client(account, force_login=True)
        try:
            info = cl.account_info()
            return f"تم تسجيل الدخول: @{info.username}"
        except Exception:  # noqa: BLE001
            return f"تم تسجيل الدخول: @{account['username']}"

    def normalize_type(self, post_type: str, files: list[Path]) -> str:
        t = post_type.lower()
        if t in ("auto", ""):
            t = media.infer_post_type(files)
        if t in ("short", "shorts", "clip", "spotlight"):
            t = "reel"
        if t == "image":
            t = "photo"
        if t == "album":
            t = "carousel"
        if t not in self.post_types:
            raise PublishError(f"إنستجرام مش بيدعم نوع '{post_type}'", retryable=False)
        return t

    def publish(self, account: dict, post: Post) -> PublishResult:
        from instagrapi.exceptions import LoginRequired

        t = self.normalize_type(post.post_type, post.files)
        try:
            return self._do_publish(self._client(account), t, post)
        except LoginRequired:
            return self._do_publish(self._client(account, force_login=True), t, post)

    def _do_publish(self, cl, t: str, post: Post) -> PublishResult:
        files = post.files
        if not files:
            raise PublishError("مفيش ملف للنشر", retryable=False)
        first = files[0]
        k = media.kind(first)
        if t == "story":
            results = []
            for f in files:
                if media.kind(f) == "video":
                    story = cl.video_upload_to_story(f, caption=post.caption, thumbnail=media.make_thumbnail(f))
                else:
                    story = cl.photo_upload_to_story(f, caption=post.caption)
                results.append(str(story.pk))
            user = cl.username or ""
            return PublishResult(url=f"https://www.instagram.com/stories/{user}/", media_id=",".join(results))
        if t == "carousel":
            if len(files) < 2:
                t = "reel" if k == "video" else "photo"
            else:
                m = cl.album_upload(files[:20], caption=post.caption)
                return PublishResult(url=f"https://www.instagram.com/p/{m.code}/", media_id=str(m.pk))
        if t == "photo":
            if k != "image":
                raise PublishError("نوع 'photo' محتاج صورة", retryable=False)
            m = cl.photo_upload(first, caption=post.caption)
            return PublishResult(url=f"https://www.instagram.com/p/{m.code}/", media_id=str(m.pk))
        if k != "video":
            raise PublishError(f"نوع '{t}' محتاج فيديو", retryable=False)
        if t == "video":
            m = cl.video_upload(first, caption=post.caption, thumbnail=media.make_thumbnail(first))
            return PublishResult(url=f"https://www.instagram.com/p/{m.code}/", media_id=str(m.pk))
        m = cl.clip_upload(first, caption=post.caption, thumbnail=media.make_thumbnail(first))
        return PublishResult(url=f"https://www.instagram.com/reel/{m.code}/", media_id=str(m.pk))
