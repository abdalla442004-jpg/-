"""MCP server: lets Claude (Desktop, Code, or claude.ai through a connector) drive the tool."""

from __future__ import annotations

from typing import Any

from mcp.server.mcpserver import MCPServer

from . import service

INSTRUCTIONS = """\
Social Publisher posts to the user's own TikTok, Instagram, YouTube, Facebook and Snapchat
accounts from their Windows PC, through one Saudi proxy.

How the user wants you to work:
- Write the captions yourself, in Arabic with a Saudi tone unless told otherwise, adapted per
  platform (short hook + hashtags for TikTok/Reels, title + description for YouTube, etc.), and
  publish right away. Do not ask for approval of the caption first.
- Times without a timezone are Saudi time (Asia/Riyadh). Call get_status for the current time.
- Media: a full file path, a URL, or a file name in the media folder. Use list_media to see the
  newest files when the user says "the last video" or similar.
- Use `captions` to give each platform its own text: {"tiktok": "...", "instagram": "..."}.
- If a result has needs_your_action, show the message to the user, get the code from them,
  then call submit_verification_code and check_login (or list_posts / retry_post).
- If a browser platform fails because a site changed, read get_flow, fix the selectors and
  save with set_flow, then retry_post. The error includes a screenshot path.
- After publishing, report each platform's status and link.
"""

mcp = MCPServer(name="social-publisher", title="Social Publisher", instructions=INSTRUCTIONS, version="1.0.0")


@mcp.tool()
def get_status() -> dict:
    """Current Saudi time, worker state, proxy, accounts, upcoming posts and anything waiting for the user."""
    return service.status()


@mcp.tool()
def set_proxy(scheme: str, host: str, port: int, username: str = "", password: str = "") -> dict:
    """Save the one proxy used for everything (scheme: http or socks5) and test it."""
    return service.set_proxy(scheme, host, port, username, password)


@mcp.tool()
def test_proxy() -> dict:
    """Check the public IP and country seen through the proxy (is_saudi should be true)."""
    return service.test_proxy()


@mcp.tool()
def add_account(platform: str, username: str, password: str, label: str = "") -> dict:
    """Add or update an account. platform: instagram, tiktok, youtube, facebook, snapchat.
    For YouTube the username is the Google email; for Facebook the email or phone."""
    return service.add_account(platform, username, password, label or None)


@mcp.tool()
def list_accounts() -> list[dict]:
    """All saved accounts with their ids and status."""
    return service.list_accounts()


@mcp.tool()
def remove_account(account_id: int) -> dict:
    """Delete a saved account."""
    return service.remove_account(account_id)


@mcp.tool()
def login_account(account_id: int) -> dict:
    """Log an account in and save its session. May return needs_your_action (a code to send)."""
    return service.login_account(account_id)


@mcp.tool()
def check_login(login_job_id: int) -> dict:
    """Follow a login started with login_account (after sending a code)."""
    return service.check_login(login_job_id)


@mcp.tool()
def submit_verification_code(prompt_id: int, code: str) -> dict:
    """Answer a needs_your_action prompt: a verification code, or e.g. 'done' after finishing in the window."""
    return service.submit_verification_code(prompt_id, code)


@mcp.tool()
def pending_actions() -> list[dict]:
    """Prompts waiting for the user (verification codes, finishing a login in the opened window)."""
    return service.pending_actions()


@mcp.tool()
def publish(
    targets: list[str],
    media: list[str],
    caption: str = "",
    captions: dict[str, str] | None = None,
    title: str = "",
    post_type: str = "auto",
    schedule_at: str = "",
) -> dict:
    """Publish now or schedule.

    targets: platform names ("instagram", "tiktok"...), account ids ("3"), "instagram:username", or "all".
    media: file paths, URLs, or names in the media folder. Several images make a carousel.
    caption: default text. captions: per-platform (or per account id) text overriding caption.
    title: YouTube title (defaults to the caption's first line).
    post_type: auto | reel | video | photo | carousel | story.
    schedule_at: empty = now; "2026-12-08 21:00" (Saudi time); "+2h"; or ISO with timezone.
    """
    return service.publish(targets, media, caption, captions, title, post_type, schedule_at or None)


@mcp.tool()
def list_posts(status: str = "", limit: int = 20) -> list[dict]:
    """Recent and scheduled posts. status: pending | running | done | failed | needs_action | cancelled."""
    return service.list_posts(status or None, limit)


@mcp.tool()
def cancel_post(post_id: int) -> dict:
    """Cancel a scheduled post."""
    return service.cancel_post(post_id)


@mcp.tool()
def retry_post(post_id: int, schedule_at: str = "") -> dict:
    """Try a failed post again, now or at schedule_at."""
    return service.retry_post(post_id, schedule_at or None)


@mcp.tool()
def reschedule_post(post_id: int, schedule_at: str) -> dict:
    """Change when a pending post goes out."""
    return service.reschedule_post(post_id, schedule_at)


@mcp.tool()
def list_media(limit: int = 30) -> dict:
    """Newest images and videos in the media folder."""
    return service.list_media(limit)


@mcp.tool()
def get_flow(platform: str) -> dict:
    """The browser steps used for a platform (tiktok, youtube, facebook, snapchat)."""
    return service.get_flow(platform)


@mcp.tool()
def set_flow(platform: str, flow: dict[str, Any]) -> dict:
    """Save fixed browser steps for a platform (the full object from get_flow, edited)."""
    return service.set_flow(platform, flow)


@mcp.tool()
def reset_flow(platform: str) -> dict:
    """Go back to the built-in browser steps for a platform."""
    return service.reset_flow(platform)


def run_stdio() -> None:
    mcp.run()


def run_http(host: str, port: int, token: str) -> None:
    """For claude.ai: serve at http://host:port/<token>/mcp (put it behind a tunnel for HTTPS)."""
    from mcp.server.transport_security import TransportSecuritySettings

    mcp.run(
        "streamable-http",
        host=host,
        port=port,
        streamable_http_path=f"/{token}/mcp",
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
    )
