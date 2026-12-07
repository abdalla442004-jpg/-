from social_publisher.platforms.base import NeedsUserAction, Platform, PublishError, PublishResult, ask_user


class FakePlatform(Platform):
    def __init__(self, name="tiktok", mode="ok"):
        self.name = name
        self.display_name = name
        self.post_types = ("video", "photo", "carousel", "reel", "story")
        self.mode = mode
        self.published = []
        self.calls = 0

    def login(self, account, interactive=True):
        if self.mode == "code":
            code = ask_user(account["id"], "send code", timeout=10, poll=0.1)
            return f"logged in with {code}"
        return "logged in"

    def publish(self, account, post):
        self.calls += 1
        if self.mode == "flaky":
            raise PublishError("network glitch", retryable=True)
        if self.mode == "fatal":
            raise PublishError("unsupported", retryable=False)
        if self.mode == "needs":
            raise NeedsUserAction("please log in")
        self.published.append((account["username"], post))
        return PublishResult(url=f"https://example.test/{self.name}/{account['username']}/{self.calls}")
