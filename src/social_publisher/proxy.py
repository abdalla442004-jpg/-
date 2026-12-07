"""One proxy for the whole tool: type, host, port, username, password."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from urllib.parse import quote

from . import db

SETTING_KEY = "proxy"
SCHEMES = ("http", "socks5")


@dataclass
class ProxyConfig:
    scheme: str
    host: str
    port: int
    username: str = ""
    password: str = ""
    enabled: bool = True

    def url(self) -> str:
        auth = ""
        if self.username:
            auth = quote(self.username, safe="")
            if self.password:
                auth += ":" + quote(self.password, safe="")
            auth += "@"
        return f"{self.scheme}://{auth}{self.host}:{self.port}"

    def playwright(self) -> dict:
        d = {"server": f"{self.scheme}://{self.host}:{self.port}"}
        if self.username:
            d["username"] = self.username
            d["password"] = self.password
        return d

    def masked(self) -> dict:
        d = asdict(self)
        if d["password"]:
            d["password"] = "********"
        return d


def save(scheme: str, host: str, port: int, username: str = "", password: str = "") -> ProxyConfig:
    scheme = scheme.lower().strip()
    if scheme in ("https", "http(s)"):
        scheme = "http"
    if scheme in ("socks", "socks5h"):
        scheme = "socks5"
    if scheme not in SCHEMES:
        raise ValueError(f"نوع البروكسي لازم يكون واحد من: {', '.join(SCHEMES)}")
    host = host.strip()
    if not host:
        raise ValueError("عنوان البروكسي فاضي")
    port = int(port)
    if not 0 < port < 65536:
        raise ValueError("رقم البورت غلط")
    cfg = ProxyConfig(scheme, host, port, username.strip(), password)
    db.set_setting(SETTING_KEY, asdict(cfg), secret=True)
    return cfg


def load() -> ProxyConfig | None:
    raw = db.get_setting(SETTING_KEY)
    if not raw:
        return None
    cfg = ProxyConfig(**raw)
    return cfg if cfg.enabled else None


def set_enabled(enabled: bool) -> None:
    raw = db.get_setting(SETTING_KEY)
    if raw:
        raw["enabled"] = enabled
        db.set_setting(SETTING_KEY, raw, secret=True)


def clear() -> None:
    db.delete_setting(SETTING_KEY)


def test(timeout: float = 20.0) -> dict:
    """Return the public IP and country seen through the proxy."""
    import httpx

    cfg = load()
    proxy_url = cfg.url() if cfg else None
    errors = []
    for url in ("https://ipinfo.io/json", "http://ip-api.com/json"):
        try:
            with httpx.Client(proxy=proxy_url, timeout=timeout) as client:
                data = client.get(url).json()
            country = data.get("country") or data.get("countryCode")
            return {
                "ok": True,
                "via_proxy": bool(cfg),
                "ip": data.get("ip") or data.get("query"),
                "country": country,
                "city": data.get("city"),
                "is_saudi": country == "SA",
            }
        except Exception as e:  # noqa: BLE001
            errors.append(f"{url}: {e}")
    return {"ok": False, "via_proxy": bool(cfg), "error": " | ".join(errors)}
