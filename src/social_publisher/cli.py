"""Command line: setup wizard, worker, MCP server, and install helpers."""

from __future__ import annotations

import argparse
import getpass
import json
import os
import secrets
import shutil
import subprocess
import sys
from pathlib import Path

from . import __version__, db, paths, platforms, service


def _utf8_console() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass


def _print(obj) -> None:
    if isinstance(obj, (dict, list)):
        print(json.dumps(obj, ensure_ascii=False, indent=2))
    else:
        print(obj)


# ---------------------------------------------------------------- install helpers
def _python_for_background() -> str:
    exe = sys.executable
    if sys.platform == "win32":
        pythonw = Path(exe).with_name("pythonw.exe")
        if pythonw.exists():
            return str(pythonw)
    return exe


def claude_desktop_configs() -> list[Path]:
    found: list[Path] = []
    if sys.platform == "win32":
        appdata = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
        found.append(appdata / "Claude" / "claude_desktop_config.json")
        local = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
        packages = local / "Packages"
        if packages.exists():  # Microsoft Store install
            for pkg in packages.glob("Claude_*"):
                found.append(pkg / "LocalCache" / "Roaming" / "Claude" / "claude_desktop_config.json")
    elif sys.platform == "darwin":
        found.append(Path.home() / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json")
    else:
        found.append(Path.home() / ".config" / "Claude" / "claude_desktop_config.json")
    return found


def install_claude() -> list[str]:
    """Register the MCP server with Claude Desktop (and Claude Code if installed)."""
    entry = {"command": sys.executable, "args": ["-m", "social_publisher", "mcp"]}
    done = []
    targets = claude_desktop_configs()
    existing = [p for p in targets if p.parent.exists()] or targets[:1]
    for cfg in existing:
        cfg.parent.mkdir(parents=True, exist_ok=True)
        data = {}
        if cfg.exists():
            try:
                data = json.loads(cfg.read_text("utf-8") or "{}")
            except json.JSONDecodeError:
                shutil.copy(cfg, cfg.with_suffix(".json.bak"))
                data = {}
        data.setdefault("mcpServers", {})["social-publisher"] = entry
        cfg.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
        done.append(f"Claude Desktop: {cfg}")
    claude_cli = shutil.which("claude")
    if claude_cli:
        subprocess.run([claude_cli, "mcp", "remove", "--scope", "user", "social-publisher"],
                       capture_output=True, check=False)
        r = subprocess.run(
            [claude_cli, "mcp", "add", "--scope", "user", "social-publisher", "--",
             sys.executable, "-m", "social_publisher", "mcp"],
            capture_output=True, text=True, check=False,
        )
        done.append("Claude Code: " + ("تم" if r.returncode == 0 else f"فشل ({r.stderr.strip()[:200]})"))
    return done


def startup_file() -> Path:
    appdata = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
    return appdata / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / "SocialPublisher.vbs"


def install_startup() -> str:
    if sys.platform != "win32":
        return "التشغيل التلقائي متاح على ويندوز بس. على الأنظمة التانية شغّل: social-publisher worker"
    vbs = startup_file()
    vbs.parent.mkdir(parents=True, exist_ok=True)
    py = _python_for_background()
    vbs.write_text(
        'Set sh = CreateObject("WScript.Shell")\r\n'
        f'sh.Run """{py}"" -m social_publisher worker", 0, False\r\n',
        encoding="utf-16",
    )
    return str(vbs)


def uninstall_startup() -> bool:
    vbs = startup_file()
    if vbs.exists():
        vbs.unlink()
        return True
    return False


# ---------------------------------------------------------------- wizard
def _ask(label: str, default: str = "") -> str:
    suffix = f" [{default}]" if default else ""
    val = input(f"{label}{suffix}: ").strip()
    return val or default


def setup_wizard() -> None:
    db.init()
    print("=" * 50)
    print("  إعداد أداة النشر - Social Publisher")
    print("=" * 50)
    print(f"فولدر الميديا (حط فيه الصور والفيديوهات): {paths.media_dir()}\n")

    from . import proxy

    current = proxy.load()
    if current:
        print(f"البروكسي الحالي: {current.scheme}://{current.host}:{current.port}")
    if not current or _ask("تغيّر البروكسي؟ (y/n)", "n").lower().startswith("y"):
        print("\n--- البروكسي ---")
        scheme = _ask("النوع (http / socks5)", "http")
        host = _ask("العنوان (Host)", "gw.dataimpulse.com")
        port = int(_ask("البورت (Port)", "823"))
        user = _ask("اليوزر")
        pwd = getpass.getpass("الباسورد (مش هيظهر وانت بتكتب): ")
        res = service.set_proxy(scheme, host, port, user, pwd)
        t = res["test"]
        if t.get("ok"):
            flag = "✅ سعودي" if t.get("is_saudi") else f"⚠️ الدولة {t.get('country')} مش السعودية"
            print(f"البروكسي شغال: IP {t.get('ip')} - {flag}")
        else:
            print(f"❌ البروكسي مش شغال: {t.get('error')}")

    while True:
        print("\n--- الحسابات ---")
        for a in service.list_accounts():
            print(f"  [{a['account_id']}] {a['platform']}: {a['username']} ({a['status']})")
        if not _ask("تضيف حساب؟ (y/n)", "y" if not service.list_accounts() else "n").lower().startswith("y"):
            break
        print("المنصات: " + ", ".join(platforms.PLATFORMS))
        plat = _ask("المنصة")
        user = _ask("اليوزر (يوتيوب: إيميل جوجل، فيسبوك: الإيميل أو الرقم)")
        pwd = getpass.getpass("الباسورد (مش هيظهر وانت بتكتب): ")
        try:
            acc = service.add_account(plat, user, pwd)["account"]
        except ValueError as e:
            print(f"❌ {e}")
            continue
        print(f"✅ اتضاف حساب رقم {acc['id']}")
        if _ask("تسجّل الدخول دلوقتي؟ (y/n)", "y").lower().startswith("y"):
            _interactive_login(acc["id"])

    print("\n--- الربط بـ Claude والتشغيل التلقائي ---")
    for line in install_claude():
        print("✅ " + line)
    print("✅ تشغيل تلقائي مع الويندوز: " + install_startup())
    from . import worker

    print("✅ العامل شغال" if worker.ensure_running() else "⚠️ العامل مااشتغلش، شغّل: social-publisher worker")
    print("\nخلاص! اقفل Claude Desktop وافتحه تاني، وبعدين قوله مثلاً: انشر آخر فيديو على تيك توك وإنستا.")


def _interactive_login(account_id: int) -> None:
    """Login from the terminal: answer codes right here."""
    import time

    from . import worker

    worker.ensure_running()
    job = db.create_job("login", account_id)
    print("بسجّل الدخول... (ممكن ياخد دقيقة)")
    asked: set[int] = set()
    while True:
        j = db.get_job(job["id"])
        if j["status"] not in ("pending", "running"):
            break
        for p in db.open_prompts():
            if p["account_id"] == account_id and p["id"] not in asked:
                asked.add(p["id"])
                print("\n" + p["message"])
                ans = input("الرد: ").strip() or "done"
                db.answer_prompt(p["id"], ans)
        time.sleep(1.5)
    if j["status"] == "done":
        print("✅ " + (j["caption"] or "تم"))
    else:
        print(f"❌ {j['error']}")


def _http_token() -> str:
    db.init()
    token = db.get_setting("http_token")
    if not token:
        token = secrets.token_urlsafe(24)
        db.set_setting("http_token", token, secret=True)
    return token


# ---------------------------------------------------------------- main
def main(argv: list[str] | None = None) -> None:
    _utf8_console()
    p = argparse.ArgumentParser(prog="social-publisher", description="أداة النشر على مواقع التواصل")
    p.add_argument("--version", action="version", version=__version__)
    sp = p.add_subparsers(dest="cmd")

    sp.add_parser("setup", help="معالج الإعداد (بروكسي + حسابات + ربط Claude)")
    sp.add_parser("mcp", help="سيرفر MCP لـ Claude Desktop / Claude Code")
    h = sp.add_parser("mcp-http", help="سيرفر MCP عبر HTTP لـ claude.ai")
    h.add_argument("--host", default="127.0.0.1")
    h.add_argument("--port", type=int, default=8765)
    h.add_argument("--token", default="")
    w = sp.add_parser("worker", help="العامل اللي بينفّذ المنشورات")
    w.add_argument("--once", action="store_true")
    sp.add_parser("status", help="الحالة")
    sp.add_parser("http-token", help="الرمز السري لرابط claude.ai")
    pr = sp.add_parser("proxy", help="ضبط البروكسي")
    pr.add_argument("scheme")
    pr.add_argument("host")
    pr.add_argument("port", type=int)
    pr.add_argument("username", nargs="?", default="")
    pr.add_argument("password", nargs="?", default="")
    sp.add_parser("test-proxy", help="اختبار البروكسي")
    a = sp.add_parser("add-account", help="إضافة حساب")
    a.add_argument("platform")
    a.add_argument("username")
    lg = sp.add_parser("login", help="تسجيل دخول حساب")
    lg.add_argument("account_id", type=int)
    pub = sp.add_parser("publish", help="نشر من سطر الأوامر")
    pub.add_argument("--to", required=True, help="instagram,tiktok أو أرقام حسابات أو all")
    pub.add_argument("--media", required=True, nargs="+")
    pub.add_argument("--caption", default="")
    pub.add_argument("--title", default="")
    pub.add_argument("--type", default="auto")
    pub.add_argument("--at", default="", help="مثال: 2026-12-08 21:00 (بتوقيت السعودية)")
    sp.add_parser("posts", help="المنشورات")
    sp.add_parser("install-claude", help="ربط الأداة بـ Claude")
    sp.add_parser("install-startup", help="تشغيل العامل مع الويندوز")
    sp.add_parser("uninstall-startup", help="إلغاء التشغيل مع الويندوز")

    args = p.parse_args(argv)
    cmd = args.cmd

    if cmd == "mcp":
        db.init()
        from .mcp_server import run_stdio

        run_stdio()
    elif cmd == "http-token":
        print(_http_token())
    elif cmd == "mcp-http":
        token = args.token or _http_token()
        print(f"MCP URL: http://{args.host}:{args.port}/{token}/mcp")
        print("اعمل له Tunnel (مثلاً cloudflared) وحط رابط https في claude.ai > Settings > Connectors")
        from .mcp_server import run_http

        run_http(args.host, args.port, token)
    elif cmd == "worker":
        from . import worker

        worker.run(once=args.once)
    elif cmd == "setup":
        setup_wizard()
    elif cmd == "status":
        _print(service.status())
    elif cmd == "proxy":
        _print(service.set_proxy(args.scheme, args.host, args.port, args.username, args.password))
    elif cmd == "test-proxy":
        _print(service.test_proxy())
    elif cmd == "add-account":
        pwd = getpass.getpass("الباسورد: ")
        _print(service.add_account(args.platform, args.username, pwd))
    elif cmd == "login":
        db.init()
        _interactive_login(args.account_id)
    elif cmd == "publish":
        _print(service.publish(args.to, args.media, args.caption, None, args.title, args.type, args.at or None))
    elif cmd == "posts":
        _print(service.list_posts())
    elif cmd == "install-claude":
        for line in install_claude():
            print(line)
    elif cmd == "install-startup":
        print(install_startup())
    elif cmd == "uninstall-startup":
        print("تم" if uninstall_startup() else "مكانش متفعّل")
    else:
        p.print_help()


if __name__ == "__main__":
    main()
