"""SQLite storage: settings, accounts, jobs (publish / login) and user prompts."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

from . import crypto, paths

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    platform      TEXT NOT NULL,
    username      TEXT NOT NULL,
    password_enc  TEXT NOT NULL,
    label         TEXT,
    status        TEXT NOT NULL DEFAULT 'new',
    last_login_at TEXT,
    last_error    TEXT,
    created_at    TEXT NOT NULL,
    UNIQUE(platform, username)
);
CREATE TABLE IF NOT EXISTS jobs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    kind         TEXT NOT NULL,              -- publish | login
    account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    batch        TEXT,                       -- groups jobs created by one request
    media        TEXT NOT NULL DEFAULT '[]', -- JSON list of local paths / urls
    caption      TEXT NOT NULL DEFAULT '',
    title        TEXT NOT NULL DEFAULT '',
    post_type    TEXT NOT NULL DEFAULT 'auto',
    scheduled_at TEXT NOT NULL,              -- UTC ISO
    status       TEXT NOT NULL DEFAULT 'pending', -- pending|running|done|failed|needs_action|cancelled
    attempts     INTEGER NOT NULL DEFAULT 0,
    result_url   TEXT,
    error        TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs(status, scheduled_at);
CREATE TABLE IF NOT EXISTS prompts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER,
    message    TEXT NOT NULL,
    answer     TEXT,
    status     TEXT NOT NULL DEFAULT 'open',  -- open|answered|closed
    created_at TEXT NOT NULL
);
"""

MAX_ATTEMPTS = 3


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(paths.db_path(), timeout=30, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=30000")
    try:
        yield conn
    finally:
        conn.close()


def init() -> None:
    with connect() as c:
        c.executescript(SCHEMA)


# ---------------------------------------------------------------- settings
def set_setting(key: str, value: Any, secret: bool = False) -> None:
    raw = json.dumps(value, ensure_ascii=False)
    if secret:
        raw = "enc:" + crypto.encrypt(raw)
    with connect() as c:
        c.execute(
            "INSERT INTO settings(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, raw),
        )


def get_setting(key: str, default: Any = None) -> Any:
    with connect() as c:
        row = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    if not row:
        return default
    raw = row["value"]
    if raw.startswith("enc:"):
        raw = crypto.decrypt(raw[4:])
    return json.loads(raw)


def delete_setting(key: str) -> None:
    with connect() as c:
        c.execute("DELETE FROM settings WHERE key=?", (key,))


# ---------------------------------------------------------------- accounts
def _account_public(row: sqlite3.Row) -> dict:
    d = dict(row)
    d.pop("password_enc", None)
    return d


def add_account(platform: str, username: str, password: str, label: str | None = None) -> dict:
    with connect() as c:
        existing = c.execute(
            "SELECT id FROM accounts WHERE platform=? AND username=?", (platform, username)
        ).fetchone()
        if existing:
            c.execute(
                "UPDATE accounts SET password_enc=?, label=COALESCE(?, label), status='new', last_error=NULL "
                "WHERE id=?",
                (crypto.encrypt(password), label, existing["id"]),
            )
            acc_id = existing["id"]
        else:
            cur = c.execute(
                "INSERT INTO accounts(platform, username, password_enc, label, created_at) VALUES(?,?,?,?,?)",
                (platform, username, crypto.encrypt(password), label, iso(now_utc())),
            )
            acc_id = cur.lastrowid
    return get_account(acc_id)


def get_account(account_id: int) -> dict | None:
    with connect() as c:
        row = c.execute("SELECT * FROM accounts WHERE id=?", (account_id,)).fetchone()
    return _account_public(row) if row else None


def get_account_password(account_id: int) -> str:
    with connect() as c:
        row = c.execute("SELECT password_enc FROM accounts WHERE id=?", (account_id,)).fetchone()
    if not row:
        raise KeyError(account_id)
    return crypto.decrypt(row["password_enc"])


def list_accounts(platform: str | None = None) -> list[dict]:
    with connect() as c:
        if platform:
            rows = c.execute("SELECT * FROM accounts WHERE platform=? ORDER BY id", (platform,)).fetchall()
        else:
            rows = c.execute("SELECT * FROM accounts ORDER BY platform, id").fetchall()
    return [_account_public(r) for r in rows]


def update_account(account_id: int, **fields: Any) -> None:
    if not fields:
        return
    cols = ", ".join(f"{k}=?" for k in fields)
    with connect() as c:
        c.execute(f"UPDATE accounts SET {cols} WHERE id=?", (*fields.values(), account_id))


def remove_account(account_id: int) -> bool:
    with connect() as c:
        cur = c.execute("DELETE FROM accounts WHERE id=?", (account_id,))
    return cur.rowcount > 0


# ---------------------------------------------------------------- jobs
def _job(row: sqlite3.Row) -> dict:
    d = dict(row)
    d["media"] = json.loads(d["media"])
    return d


def create_job(
    kind: str,
    account_id: int,
    scheduled_at: datetime | None = None,
    media: list[str] | None = None,
    caption: str = "",
    title: str = "",
    post_type: str = "auto",
    batch: str | None = None,
) -> dict:
    ts = iso(now_utc())
    with connect() as c:
        cur = c.execute(
            "INSERT INTO jobs(kind, account_id, batch, media, caption, title, post_type, scheduled_at, "
            "created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                kind,
                account_id,
                batch,
                json.dumps(media or [], ensure_ascii=False),
                caption,
                title,
                post_type,
                iso(scheduled_at or now_utc()),
                ts,
                ts,
            ),
        )
        job_id = cur.lastrowid
    return get_job(job_id)


def get_job(job_id: int) -> dict | None:
    with connect() as c:
        row = c.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    return _job(row) if row else None


def list_jobs(status: str | None = None, limit: int = 50, kind: str | None = "publish") -> list[dict]:
    q = "SELECT * FROM jobs WHERE 1=1"
    args: list[Any] = []
    if status:
        q += " AND status=?"
        args.append(status)
    if kind:
        q += " AND kind=?"
        args.append(kind)
    q += " ORDER BY scheduled_at DESC, id DESC LIMIT ?"
    args.append(limit)
    with connect() as c:
        rows = c.execute(q, args).fetchall()
    return [_job(r) for r in rows]


def update_job(job_id: int, **fields: Any) -> None:
    fields["updated_at"] = iso(now_utc())
    cols = ", ".join(f"{k}=?" for k in fields)
    with connect() as c:
        c.execute(f"UPDATE jobs SET {cols} WHERE id=?", (*fields.values(), job_id))


def claim_due_jobs(limit: int = 10) -> list[dict]:
    """Atomically mark due jobs as running and return them."""
    now = iso(now_utc())
    with connect() as c:
        c.execute("BEGIN IMMEDIATE")
        rows = c.execute(
            "SELECT * FROM jobs WHERE status='pending' AND scheduled_at<=? ORDER BY scheduled_at, id LIMIT ?",
            (now, limit),
        ).fetchall()
        ids = [r["id"] for r in rows]
        for job_id in ids:
            c.execute(
                "UPDATE jobs SET status='running', attempts=attempts+1, updated_at=? WHERE id=?",
                (now, job_id),
            )
        c.execute("COMMIT")
    return [get_job(i) for i in ids]


def reset_stale_running() -> int:
    """Jobs left 'running' by a crashed worker go back to pending."""
    with connect() as c:
        cur = c.execute(
            "UPDATE jobs SET status='pending', updated_at=? WHERE status='running'", (iso(now_utc()),)
        )
    return cur.rowcount


# ---------------------------------------------------------------- prompts
def create_prompt(message: str, account_id: int | None = None) -> int:
    with connect() as c:
        cur = c.execute(
            "INSERT INTO prompts(account_id, message, created_at) VALUES(?,?,?)",
            (account_id, message, iso(now_utc())),
        )
        return cur.lastrowid


def answer_prompt(prompt_id: int, answer: str) -> bool:
    with connect() as c:
        cur = c.execute(
            "UPDATE prompts SET answer=?, status='answered' WHERE id=? AND status='open'", (answer, prompt_id)
        )
    return cur.rowcount > 0


def get_prompt(prompt_id: int) -> dict | None:
    with connect() as c:
        row = c.execute("SELECT * FROM prompts WHERE id=?", (prompt_id,)).fetchone()
    return dict(row) if row else None


def close_prompt(prompt_id: int) -> None:
    with connect() as c:
        c.execute("UPDATE prompts SET status='closed' WHERE id=?", (prompt_id,))


def open_prompts() -> list[dict]:
    with connect() as c:
        rows = c.execute("SELECT * FROM prompts WHERE status='open' ORDER BY id").fetchall()
    return [dict(r) for r in rows]
