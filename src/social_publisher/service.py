"""Everything the tool can do, as plain functions (used by the MCP server and the CLI)."""

from __future__ import annotations

import json
import time
import uuid
from typing import Any

from . import db, media, paths, platforms, proxy, timeutil, worker

ACTIVE = ("pending", "running")


def _fmt_job(j: dict) -> dict:
    acc = db.get_account(j["account_id"]) or {}
    return {
        "post_id": j["id"],
        "platform": acc.get("platform"),
        "account": acc.get("username"),
        "account_id": j["account_id"],
        "type": j["post_type"],
        "status": j["status"],
        "scheduled_riyadh": timeutil.to_riyadh(j["scheduled_at"]),
        "attempts": j["attempts"],
        "url": j["result_url"],
        "error": j["error"],
        "caption": j["caption"][:200] if j["kind"] == "publish" else None,
        "media": j["media"],
    }


# ---------------------------------------------------------------- status
def status() -> dict:
    db.init()
    cfg = proxy.load()
    upcoming = [j for j in db.list_jobs(status="pending", limit=20)]
    upcoming.sort(key=lambda j: j["scheduled_at"])
    return {
        "now_riyadh": timeutil.now_riyadh(),
        "worker_running": worker.is_running(),
        "proxy": cfg.masked() if cfg else None,
        "accounts": list_accounts(),
        "upcoming_posts": [_fmt_job(j) for j in upcoming[:10]],
        "needs_your_action": pending_actions(),
        "media_folder": str(paths.media_dir()),
        "data_folder": str(paths.data_dir()),
    }


# ---------------------------------------------------------------- proxy
def set_proxy(scheme: str, host: str, port: int, username: str = "", password: str = "") -> dict:
    db.init()
    cfg = proxy.save(scheme, host, port, username, password)
    return {"saved": cfg.masked(), "test": proxy.test()}


def test_proxy() -> dict:
    db.init()
    return proxy.test()


def remove_proxy() -> dict:
    db.init()
    proxy.clear()
    return {"removed": True}


# ---------------------------------------------------------------- accounts
def add_account(platform: str, username: str, password: str, label: str | None = None) -> dict:
    db.init()
    platform = platforms.canonical(platform)
    username = username.strip().lstrip("@") if platform != "youtube" else username.strip()
    if not username or not password:
        raise ValueError("اليوزر والباسورد مطلوبين")
    acc = db.add_account(platform, username, password, label)
    return {"account": acc, "next": "سجّل الدخول بـ login_account علشان تتأكد إن الحساب شغال"}


def list_accounts() -> list[dict]:
    db.init()
    return [
        {"account_id": a["id"], "platform": a["platform"], "username": a["username"], "label": a["label"],
         "status": a["status"], "last_error": a["last_error"]}
        for a in db.list_accounts()
    ]


def remove_account(account_id: int) -> dict:
    db.init()
    return {"removed": db.remove_account(account_id)}


def _wait(job_ids: list[int], wait_seconds: float, account_ids: set[int]) -> tuple[list[dict], list[dict]]:
    deadline = time.monotonic() + wait_seconds
    while True:
        jobs = [db.get_job(i) for i in job_ids]
        prompts = [p for p in db.open_prompts() if p["account_id"] in account_ids]
        if prompts or all(j["status"] not in ACTIVE for j in jobs) or time.monotonic() >= deadline:
            return jobs, prompts
        time.sleep(1.5)


def login_account(account_id: int, wait_seconds: float = 240) -> dict:
    db.init()
    acc = db.get_account(account_id)
    if not acc:
        raise ValueError(f"مفيش حساب رقم {account_id}")
    job = db.create_job("login", account_id)
    started = worker.ensure_running()
    jobs, prompts = _wait([job["id"]], wait_seconds, {account_id})
    j = jobs[0]
    out: dict[str, Any] = {"account": acc["username"], "platform": acc["platform"], "status": j["status"],
                           "worker_running": started}
    if j["status"] == "done":
        out["message"] = j["caption"]
    elif j["error"]:
        out["error"] = j["error"]
    if prompts:
        out["needs_your_action"] = [{"prompt_id": p["id"], "message": p["message"]} for p in prompts]
        out["next"] = "ابعت الكود/الرد بـ submit_verification_code وبعدين check_login"
    out["login_job_id"] = job["id"]
    return out


def check_login(login_job_id: int, wait_seconds: float = 120) -> dict:
    j = db.get_job(login_job_id)
    if not j:
        raise ValueError("مفيش عملية تسجيل دخول بالرقم ده")
    jobs, prompts = _wait([login_job_id], wait_seconds, {j["account_id"]})
    j = jobs[0]
    return {
        "status": j["status"],
        "message": j["caption"] if j["status"] == "done" else None,
        "error": j["error"],
        "needs_your_action": [{"prompt_id": p["id"], "message": p["message"]} for p in prompts],
    }


def pending_actions() -> list[dict]:
    out = []
    for p in db.open_prompts():
        acc = db.get_account(p["account_id"]) if p["account_id"] else None
        out.append({"prompt_id": p["id"], "message": p["message"],
                    "account": acc["username"] if acc else None, "platform": acc["platform"] if acc else None})
    return out


def submit_verification_code(prompt_id: int, code: str) -> dict:
    ok = db.answer_prompt(prompt_id, code)
    return {"accepted": ok, "note": None if ok else "الطلب ده اتقفل أو انتهى وقته"}


# ---------------------------------------------------------------- publishing
def resolve_targets(targets: list[str] | str) -> list[dict]:
    if isinstance(targets, str):
        targets = [t for t in targets.replace("،", ",").split(",") if t.strip()]
    accounts = db.list_accounts()
    chosen: dict[int, dict] = {}
    for raw in targets:
        t = str(raw).strip()
        if not t:
            continue
        if t.lower() in ("all", "الكل", "كله"):
            chosen.update({a["id"]: a for a in accounts})
            continue
        if t.isdigit():
            acc = db.get_account(int(t))
            if not acc:
                raise ValueError(f"مفيش حساب رقم {t}")
            chosen[acc["id"]] = acc
            continue
        user = None
        if ":" in t:
            t, user = t.split(":", 1)
            user = user.strip().lstrip("@").lower()
        name = platforms.canonical(t)
        matches = [a for a in accounts if a["platform"] == name and (user is None or a["username"].lower() == user)]
        if not matches:
            raise ValueError(f"مفيش حساب مضاف على {name}" + (f" باسم {user}" if user else ""))
        chosen.update({a["id"]: a for a in matches})
    if not chosen:
        raise ValueError("اختار حساب أو منصة واحدة على الأقل")
    return list(chosen.values())


def publish(
    targets: list[str] | str,
    media_items: list[str],
    caption: str = "",
    captions: dict[str, str] | None = None,
    title: str = "",
    post_type: str = "auto",
    schedule_at: str | None = None,
    wait_seconds: float = 300,
) -> dict:
    db.init()
    if not media_items:
        raise ValueError("لازم ملف واحد على الأقل (صورة أو فيديو)")
    resolved = [str(media.resolve(m)) for m in media_items]  # fail fast on missing files
    when = timeutil.parse_schedule(schedule_at)
    accounts = resolve_targets(targets)
    captions = {str(k).lower(): v for k, v in (captions or {}).items()}
    batch = uuid.uuid4().hex[:10]
    job_ids = []
    for acc in accounts:
        text = (captions.get(str(acc["id"])) or captions.get(f"{acc['platform']}:{acc['username']}".lower())
                or captions.get(acc["platform"]) or caption)
        job = db.create_job("publish", acc["id"], scheduled_at=when, media=resolved, caption=text,
                            title=title, post_type=post_type, batch=batch)
        job_ids.append(job["id"])
    running = worker.ensure_running()
    out: dict[str, Any] = {"batch": batch, "worker_running": running}
    if when is not None:
        out["scheduled_riyadh"] = timeutil.to_riyadh(db.iso(when))
        out["posts"] = [_fmt_job(db.get_job(i)) for i in job_ids]
        if not running:
            out["warning"] = "العامل مش شغال، المنشورات هتتنشر أول ما يشتغل"
        return out
    jobs, prompts = _wait(job_ids, wait_seconds, {a["id"] for a in accounts})
    out["posts"] = [_fmt_job(j) for j in jobs]
    if prompts:
        out["needs_your_action"] = [{"prompt_id": p["id"], "message": p["message"]} for p in prompts]
    if any(j["status"] in ACTIVE for j in jobs):
        out["note"] = "في منشورات لسه شغالة، تابعها بـ list_posts"
    return out


def list_posts(status: str | None = None, limit: int = 20) -> list[dict]:
    db.init()
    return [_fmt_job(j) for j in db.list_jobs(status=status or None, limit=limit)]


def cancel_post(post_id: int) -> dict:
    j = db.get_job(post_id)
    if not j:
        raise ValueError("مفيش منشور بالرقم ده")
    if j["status"] not in ("pending", "needs_action", "failed"):
        return {"cancelled": False, "status": j["status"]}
    db.update_job(post_id, status="cancelled")
    return {"cancelled": True}


def retry_post(post_id: int, schedule_at: str | None = None) -> dict:
    j = db.get_job(post_id)
    if not j:
        raise ValueError("مفيش منشور بالرقم ده")
    if j["status"] == "running":
        return {"retried": False, "status": "running"}
    when = timeutil.parse_schedule(schedule_at) or db.now_utc()
    db.update_job(post_id, status="pending", attempts=0, error=None, scheduled_at=db.iso(when))
    worker.ensure_running()
    return {"retried": True, "post": _fmt_job(db.get_job(post_id))}


def reschedule_post(post_id: int, schedule_at: str) -> dict:
    j = db.get_job(post_id)
    if not j or j["status"] != "pending":
        raise ValueError("ينفع تغيّر ميعاد منشور لسه ماتنشرش بس")
    when = timeutil.parse_schedule(schedule_at) or db.now_utc()
    db.update_job(post_id, scheduled_at=db.iso(when))
    return {"post": _fmt_job(db.get_job(post_id))}


def list_media(limit: int = 30) -> dict:
    return {"folder": str(paths.media_dir()), "files": media.list_media(limit)}


# ---------------------------------------------------------------- flows (browser steps)
def get_flow(platform: str) -> dict:
    from .platforms.browser import load_flows

    name = platforms.canonical(platform)
    if name == "instagram":
        raise ValueError("إنستجرام مش بيستخدم المتصفح، مفيش خطوات")
    return load_flows()[name]


def set_flow(platform: str, flow: dict | str) -> dict:
    from .platforms.browser import save_user_flow

    name = platforms.canonical(platform)
    if isinstance(flow, str):
        flow = json.loads(flow)
    if not isinstance(flow, dict):
        raise ValueError("الخطوات لازم تكون JSON object")
    save_user_flow(name, flow)
    return {"saved": True, "platform": name}


def reset_flow(platform: str) -> dict:
    from .platforms.browser import reset_user_flow

    reset_user_flow(platforms.canonical(platform))
    return {"reset": True}
