"""The local database: one SQLite file on the owner's computer."""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager

from . import paths, util

_local = threading.local()
_write_lock = threading.RLock()

# Each script takes the database one version further, so the owner's numbers
# move on with an update. One that was published is never changed again.
VERSIONS = ("""
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

-- Orders hold no name, email, phone or address of any customer.
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  status TEXT NOT NULL,
  total REAL NOT NULL,
  currency TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT '',
  coupon TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  day TEXT NOT NULL,
  updated_at TEXT,
  items_known INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX orders_by_day ON orders (day, status);
CREATE INDEX orders_by_number ON orders (number);
CREATE INDEX orders_without_items ON orders (items_known, day);

CREATE TABLE order_items (
  order_id TEXT NOT NULL,
  line INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  name TEXT NOT NULL,
  qty REAL NOT NULL,
  price REAL NOT NULL,
  PRIMARY KEY (order_id, line)
) WITHOUT ROWID;

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price REAL,
  status TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);

-- What one account costs, and how many customers share it, from a given day.
CREATE TABLE product_costs (
  id INTEGER PRIMARY KEY,
  product_id TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL,
  customers REAL NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (product_id, valid_from)
);

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL,
  start_month TEXT NOT NULL,
  end_month TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE fx (
  day TEXT NOT NULL,
  currency TEXT NOT NULL,
  per_sar REAL NOT NULL,
  PRIMARY KEY (currency, day)
) WITHOUT ROWID;

CREATE TABLE ad_accounts (
  platform TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '',
  login_id TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (platform, id)
) WITHOUT ROWID;

CREATE TABLE campaigns (
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'unknown',
  delivery TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  budget REAL,
  budget_kind TEXT NOT NULL DEFAULT '',
  budget_ref TEXT NOT NULL DEFAULT '',
  budget_shared INTEGER NOT NULL DEFAULT 0,
  smart INTEGER NOT NULL DEFAULT 0,
  created_at TEXT,
  updated_at TEXT,
  PRIMARY KEY (platform, account_id, id)
) WITHOUT ROWID;

CREATE TABLE ad_groups (
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'unknown',
  delivery TEXT NOT NULL DEFAULT '',
  budget REAL,
  budget_kind TEXT NOT NULL DEFAULT '',
  updated_at TEXT,
  PRIMARY KEY (platform, account_id, id)
) WITHOUT ROWID;

CREATE TABLE ad_daily (
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  day TEXT NOT NULL,
  currency TEXT NOT NULL,
  spend REAL NOT NULL DEFAULT 0,
  impressions REAL NOT NULL DEFAULT 0,
  clicks REAL NOT NULL DEFAULT 0,
  purchases REAL NOT NULL DEFAULT 0,
  value REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'api',
  PRIMARY KEY (platform, account_id, campaign_id, day)
) WITHOUT ROWID;
CREATE INDEX ad_daily_by_day ON ad_daily (day);

CREATE TABLE visits (
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  medium TEXT NOT NULL,
  campaign TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  sessions REAL NOT NULL DEFAULT 0,
  users REAL NOT NULL DEFAULT 0,
  carts REAL NOT NULL DEFAULT 0,
  checkouts REAL NOT NULL DEFAULT 0,
  purchases REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, source, medium, campaign, campaign_id)
) WITHOUT ROWID;

CREATE TABLE visit_pages (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  sessions REAL NOT NULL DEFAULT 0,
  purchases REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, label)
) WITHOUT ROWID;

-- Which visit each order came from, as Analytics recorded it.
CREATE TABLE order_sources (
  transaction_id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  medium TEXT NOT NULL,
  campaign TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  revenue REAL NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX order_sources_by_day ON order_sources (day);

CREATE TABLE merchant_products (
  id TEXT PRIMARY KEY,
  offer_id TEXT NOT NULL,
  title TEXT NOT NULL,
  price REAL,
  currency TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  issues TEXT NOT NULL DEFAULT '[]'
) WITHOUT ROWID;

CREATE TABLE merchant_daily (
  day TEXT NOT NULL,
  offer_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  clicks REAL NOT NULL DEFAULT 0,
  impressions REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, offer_id)
) WITHOUT ROWID;

CREATE TABLE merchant_issues (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT ''
);

CREATE TABLE changes (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  level TEXT NOT NULL,
  target_id TEXT NOT NULL,
  name TEXT NOT NULL,
  action TEXT NOT NULL,
  old_value TEXT NOT NULL,
  new_value TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL,
  message TEXT NOT NULL DEFAULT ''
);

CREATE TABLE sync_log (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  message TEXT NOT NULL DEFAULT ''
);
CREATE INDEX sync_log_by_source ON sync_log (source, id);
""", """
-- Whether the sign-in in use opens an ad account: 'open', 'closed' when it
-- belongs to another sign-in, or empty when it is only known from a file.
ALTER TABLE ad_accounts ADD COLUMN access TEXT NOT NULL DEFAULT '';
UPDATE ad_accounts SET access='open' WHERE status<>'';

-- What Google's search showed of the store: a row for each whole day (kind
-- 'all'), and for each of its queries and pages.
CREATE TABLE searches (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  clicks REAL NOT NULL DEFAULT 0,
  impressions REAL NOT NULL DEFAULT 0,
  position REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, day, label)
) WITHOUT ROWID;
""", """
-- Which sign-in opens an ad account, now that Google Ads can have several.
ALTER TABLE ad_accounts ADD COLUMN sign_in TEXT NOT NULL DEFAULT '';
UPDATE ad_accounts SET sign_in=platform WHERE access<>'';
UPDATE settings SET key='gads_goals:google' WHERE key='gads_goals';
""", """
-- Every single ad, and what it did day by day. TikTok only, for now.
CREATE TABLE ads (
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  id TEXT NOT NULL,
  campaign_id TEXT NOT NULL DEFAULT '',
  group_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'unknown',
  delivery TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (platform, account_id, id)
) WITHOUT ROWID;

CREATE TABLE ad_results (
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  ad_id TEXT NOT NULL,
  day TEXT NOT NULL,
  currency TEXT NOT NULL,
  spend REAL NOT NULL DEFAULT 0,
  impressions REAL NOT NULL DEFAULT 0,
  clicks REAL NOT NULL DEFAULT 0,
  purchases REAL NOT NULL DEFAULT 0,
  value REAL NOT NULL DEFAULT 0,
  plays REAL NOT NULL DEFAULT 0,
  stayed REAL NOT NULL DEFAULT 0,
  seconds REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (platform, account_id, ad_id, day)
) WITHOUT ROWID;
CREATE INDEX ad_results_by_day ON ad_results (day);

-- Merchant Center left the dashboard. None of it counted in the profit.
DROP TABLE merchant_products;
DROP TABLE merchant_daily;
DROP TABLE merchant_issues;
DELETE FROM settings WHERE key IN ('merchant_account', 'merchant_history', 'problem:merchant');
DELETE FROM sync_log WHERE source='merchant';
""")


def connect() -> sqlite3.Connection:
    """One connection for each thread and database file."""
    path = str(paths.database_file())
    held = getattr(_local, "held", None)
    if held and held[0] == path:
        return held[1]
    if held:
        held[1].close()
    connection = sqlite3.connect(path, timeout=30, isolation_level=None)
    try:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
        connection.execute("PRAGMA busy_timeout=30000")
        _prepare(connection)
    except BaseException:
        connection.close()  # Windows lets nobody move or delete a file that is still open
        raise
    _local.held = (path, connection)
    return connection


def close() -> None:
    held = getattr(_local, "held", None)
    if held:
        held[1].close()
        _local.held = None


def _prepare(connection: sqlite3.Connection) -> None:
    if connection.execute("PRAGMA user_version").fetchone()[0] >= len(VERSIONS):
        return
    with _write_lock:
        connection.execute("BEGIN IMMEDIATE")
        try:
            for script in VERSIONS[connection.execute("PRAGMA user_version").fetchone()[0]:]:
                for statement in _statements(script):
                    connection.execute(statement)
            connection.execute(f"PRAGMA user_version={len(VERSIONS)}")
            connection.execute("COMMIT")
        except BaseException:
            connection.execute("ROLLBACK")
            raise


def _statements(script: str):
    lines = [line for line in script.splitlines() if not line.strip().startswith("--")]
    for statement in "\n".join(lines).split(";"):
        if statement.strip():
            yield statement


@contextmanager
def writing():
    """A write that either happens completely or not at all."""
    connection = connect()
    with _write_lock:
        if connection.in_transaction:
            yield connection
            return
        connection.execute("BEGIN IMMEDIATE")
        try:
            yield connection
        except BaseException:
            connection.execute("ROLLBACK")
            raise
        connection.execute("COMMIT")


def rows(sql: str, *args) -> list[dict]:
    return [dict(row) for row in connect().execute(sql, args)]


def row(sql: str, *args) -> dict | None:
    found = connect().execute(sql, args).fetchone()
    return dict(found) if found else None


def value(sql: str, *args, default=None):
    found = connect().execute(sql, args).fetchone()
    return default if found is None or found[0] is None else found[0]


def setting(key: str, default=None):
    found = connect().execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    if found is None:
        return default
    try:
        return json.loads(found[0])
    except ValueError:
        return default


def set_setting(key: str, content) -> None:
    with writing() as connection:
        if content is None:
            connection.execute("DELETE FROM settings WHERE key=?", (key,))
        else:
            connection.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) "
                "ON CONFLICT (key) DO UPDATE SET value=excluded.value",
                (key, json.dumps(content, ensure_ascii=False)),
            )


def upsert(connection: sqlite3.Connection, table: str, keys: tuple, items: list[dict]) -> None:
    """Inserts rows, replacing the columns given for the ones already there."""
    if not items:
        return
    columns = list(items[0])
    rest = [column for column in columns if column not in keys]
    update = ", ".join(f"{column}=excluded.{column}" for column in rest)
    connection.executemany(
        f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)}) "
        f"ON CONFLICT ({', '.join(keys)}) DO " + (f"UPDATE SET {update}" if rest else "NOTHING"),
        [[item[column] for column in columns] for item in items],
    )


def days_since_read(key: str, whose: str) -> int | None:
    """How long ago an account was read completely, or None when it never was. The
    next reading goes back that far too, so weeks without a sign-in leave no gap."""
    last = setting(key)
    if not isinstance(last, dict) or last["id"] != whose:
        return None
    passed = (util.today() - util.to_date(last["until"])).days
    return passed if passed >= 0 else None  # the computer's clock was ahead then


def was_read(key: str, whose: str, until) -> None:
    set_setting(key, {"id": whose, "until": util.to_date(until).isoformat()})


def save_problem(source: str, message: str, code: str, detail: str) -> None:
    """What stopped a service, until its next good refresh."""
    set_setting(f"problem:{source}", {"message": message, "code": code, "detail": detail, "at": util.now_iso()})


def log_sync(source: str, started_at: str, ok: bool, message: str) -> None:
    with writing() as connection:
        connection.execute(
            "INSERT INTO sync_log (source, started_at, finished_at, ok, message) VALUES (?, ?, ?, ?, ?)",
            (source, started_at, util.now_iso(), int(ok), message[:500]),
        )
        connection.execute(
            "DELETE FROM sync_log WHERE source=? AND id NOT IN "
            "(SELECT id FROM sync_log WHERE source=? ORDER BY id DESC LIMIT 60)",
            (source, source),
        )
