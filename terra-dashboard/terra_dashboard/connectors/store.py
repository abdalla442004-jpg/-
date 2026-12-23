"""The store: products and orders, read with the owner's own API key.

The key is read-only, and nothing about a customer is ever saved: no name,
email, phone, address or note. The reader accepts the field names APIs commonly
use, and when a reply still cannot be understood it reports the names of its
fields, never their contents.
"""

from __future__ import annotations

import math
import re
import time
from datetime import timedelta

from .. import db, net, util, vault
from ..net import ApiError

SITE = "terra-stores.com"
DEFAULT_BASE = f"https://{SITE}/api/v1"
PAGE = 100
GAP = 0.55  # seconds between calls: under the store's 120 a minute
RECENT_DAYS, DAILY_DAYS, WEEKLY_DAYS = 3, 35, 100
AUTH_STYLES = ("both", "bearer", "header")
_last_call = 0.0


def connected() -> bool:
    return bool((vault.get("store") or {}).get("key"))


def _headers(key: str, style: str) -> dict:
    headers = {}
    if style in ("both", "bearer"):
        headers["Authorization"] = f"Bearer {key}"
    if style in ("both", "header"):
        headers["X-API-Key"] = key
    return headers


def _get(path: str, credentials: dict, **params):
    global _last_call
    pause = GAP - (time.monotonic() - _last_call)
    if pause > 0:
        time.sleep(pause)
    _last_call = time.monotonic()
    status, content = net.request(
        "GET", credentials.get("base", DEFAULT_BASE) + path,
        headers=_headers(credentials["key"], credentials.get("style", "both")), params=params,
    )
    if status == 200:
        return content
    error = content.get("error") if isinstance(content, dict) else None
    error = error if isinstance(error, dict) else {}
    code, words = error.get("code", ""), str(error.get("message") or "")
    if status == 401:
        message = "المتجر رفض المفتاح. اتأكد إنك نسخته كامل، أو اعمل مفتاح جديد من لوحة المتجر."
        code = code or "invalid_api_key"
    elif status == 403:
        message = "المفتاح ناقصه صلاحية. لازم يكون معاه قراءة الطلبات والمنتجات والتقارير."
    elif status == 429:
        message = "المتجر طلب نهدّى شوية. هنكمّل في التحديث الجاي."
    else:
        message = f"المتجر رد بخطأ ({status}). {words}".strip()
    raise ApiError(message, status=status, code=code, detail=f"{path}: {words or content}")


# ------------------------------------------------------------ reading replies


def first(source: dict, *names):
    for name in names:
        value = source.get(name)
        if value not in (None, ""):
            return value
    return None


def list_of(payload, depth: int = 0) -> list[dict] | None:
    """The list of records inside whatever envelope the reply uses."""
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict) and depth < 3:
        for name in ("data", "items", "results", "orders", "products", "rows", "records"):
            if name in payload:
                found = list_of(payload[name], depth + 1)
                if found is not None:
                    return found
    return None


def total_of(payload) -> int | None:
    """How many records exist in all, when the reply says so."""
    if not isinstance(payload, dict):
        return None
    for name in ("total", "totalCount", "total_count", "totalItems", "count"):
        found = payload.get(name)
        if isinstance(found, (int, float)) and not isinstance(found, bool):
            return int(found)
    for name in ("meta", "pagination", "page", "paging", "data"):
        if isinstance(payload.get(name), dict):
            found = total_of(payload[name])
            if found is not None:
                return found
    return None


def _text(value) -> str:
    if isinstance(value, dict):
        value = first(value, "name", "title", "label", "method", "type", "code", "ar", "en", "id")
    return "" if value is None else str(value).strip()


def _money(value) -> tuple[float | None, str]:
    if isinstance(value, dict):
        return util.num(first(value, "amount", "value", "total")), _text(first(value, "currency", "currencyCode"))
    return util.num(value), ""


def read_order(raw: dict) -> dict | None:
    """An order without anything that identifies the customer."""
    created = first(raw, "createdAt", "created_at", "createdOn", "date", "placedAt")
    day = util.riyadh_day(created)
    order_id = first(raw, "id", "orderId", "order_id", "_id", "uuid")
    total, currency = _money(first(raw, "total", "totalAmount", "grandTotal", "total_amount", "amount", "totalPrice"))
    if order_id is None or day is None or total is None:
        return None
    items = None
    for name in ("items", "orderItems", "lineItems", "line_items", "order_items", "products"):
        if isinstance(raw.get(name), list):
            items = [read_item(item) for item in raw[name] if isinstance(item, dict)]
            break
    return {
        "id": str(order_id),
        "number": _text(first(raw, "number", "orderNumber", "order_number", "reference", "displayId", "code")) or str(order_id),
        "status": _text(first(raw, "status", "orderStatus", "order_status", "state")).lower(),
        "total": total,
        "currency": (_text(raw.get("currency")) or currency or "SAR").upper(),
        "payment_method": _text(first(raw, "paymentMethod", "payment_method", "paymentProvider", "gateway")).lower(),
        "coupon": _text(first(raw, "coupon", "couponCode", "coupon_code", "discountCode")),
        "created_at": util.iso_utc(created),
        "day": day,
        "updated_at": util.iso_utc(first(raw, "updatedAt", "updated_at")),
        "items": items,
    }


def read_item(raw: dict) -> dict:
    product = raw.get("product") if isinstance(raw.get("product"), dict) else {}
    qty = util.num(first(raw, "qty", "quantity", "count", "units"), 1) or 1
    price, _ = _money(first(raw, "price", "unitPrice", "unit_price", "salePrice", "finalPrice"))
    if price is None:
        whole, _ = _money(first(raw, "total", "lineTotal", "line_total", "subtotal", "amount"))
        price = (whole or 0) / qty
    explicit = first(raw, "productId", "product_id", "productID") or product.get("id")
    return {
        "product_id": _text(explicit),
        "fallback_id": _text(raw.get("id")),
        "name": _text(first(raw, "name", "title", "productName", "product_name") or first(product, "name", "title")),
        "qty": qty,
        "price": price,
    }


def read_product(raw: dict, position: int) -> dict | None:
    product_id, name = first(raw, "id", "productId", "product_id", "_id"), _text(first(raw, "name", "title"))
    if product_id is None or not name:
        return None
    price, _ = _money(first(raw, "salePrice", "sale_price", "price", "finalPrice", "amount"))
    image = first(raw, "image", "imageUrl", "image_url", "thumbnail", "cover")
    if image is None and isinstance(raw.get("images"), list) and raw["images"]:
        image = raw["images"][0]
    if isinstance(image, dict):
        image = first(image, "url", "src", "path")
    image = str(image or "")
    return {
        "id": str(product_id),
        "name": name,
        "price": price,
        "status": _text(raw.get("status")).lower() or ("active" if raw.get("active", True) else "inactive"),
        "category": _text(first(raw, "category", "categoryName", "categories") if not isinstance(raw.get("categories"), list)
                          else (raw["categories"][0] if raw["categories"] else "")),
        "image": image if image.startswith("https://") else "",
        "position": position,
        "updated_at": util.now_iso(),
    }


def shape(value, depth: int = 0):
    """Field names and kinds only: what a problem report may contain."""
    if isinstance(value, dict):
        return {str(key)[:40]: shape(item, depth + 1) for key, item in list(value.items())[:60]} if depth < 5 else "object"
    if isinstance(value, list):
        return [shape(value[0], depth + 1)] if value and depth < 5 else []
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, (int, float)):
        return "number"
    text = str(value)
    if re.fullmatch(r"\d{4}-\d\d-\d\d[T ].*", text):
        return "date-text"
    return "number-text" if re.fullmatch(r"-?\d+([.,]\d+)?", text) else "text"


# ------------------------------------------------------------ connecting


def connect(key: str, base: str = "") -> dict:
    """Checks a key, finds how the store expects it, and saves it."""
    key, base = key.strip().strip('"').strip(), base or DEFAULT_BASE
    if len(key) < 12 or re.search(r"\s", key):
        raise ApiError("المفتاح شكله ناقص. انسخه كامل من لوحة المتجر والصقه هنا.", code="invalid_api_key")
    last: ApiError | None = None
    for style in AUTH_STYLES:
        credentials = {"key": key, "base": base, "style": style}
        try:
            sample = _get("/orders", credentials, page=1, limit=5)
        except ApiError as error:
            last = error
            if error.status == 401:
                continue
            raise
        orders = list_of(sample)
        if orders is None or (orders and read_order(orders[0]) is None):
            db.set_setting("store_shape", {"orders": shape(sample)})
            raise ApiError(
                "المفتاح شغّال، بس شكل رد المتجر مختلف عن المتوقع. ابعت تقرير المشكلة من الإعدادات.", code="shape"
            )
        _get("/products", credentials, page=1, limit=5)  # refused when the key may not read products
        vault.put("store", credentials)
        return {"orders": total_of(sample)}
    raise last or ApiError("المتجر رفض المفتاح.", status=401)


def disconnect() -> None:
    vault.drop("store")


# ------------------------------------------------------------ syncing


def _pages(path: str, credentials: dict, start: int = 1):
    page, seen = start, set()
    while True:
        payload = _get(path, credentials, page=page, limit=PAGE)
        records = list_of(payload)
        if records is None:
            db.set_setting("store_shape", {path: shape(payload)})
            raise ApiError("شكل رد المتجر اتغير. ابعت تقرير المشكلة من الإعدادات.", code="shape")
        keys = {str(first(item, "id", "orderId", "productId", "_id")) for item in records}
        if not records or keys <= seen:
            return
        seen |= keys
        yield records, total_of(payload)
        page += 1


def _oldest_first(records: list[dict]) -> bool:
    names = ("createdAt", "created_at", "createdOn", "date", "placedAt")
    times = [util.parse_ts(first(item, *names)) for item in (records[0], records[-1])]
    return None not in times and times[0] < times[1]


def _order_pages(credentials: dict, skip: int = 0):
    """Pages of orders from the newest, whichever way the store sorts them."""
    if not db.setting("store_oldest_first"):
        for records, total in _pages("/orders", credentials, 1 + skip):
            if _oldest_first(records):
                db.set_setting("store_oldest_first", True)
                break
            yield records, total
        else:
            return
    payload = _get("/orders", credentials, page=1, limit=PAGE)
    size, total = len(list_of(payload) or []), total_of(payload)
    if not size:
        return
    if total is None:
        yield from reversed(list(_pages("/orders", credentials)))
        return
    for page in range(math.ceil(total / size) - skip, 0, -1):
        yield list_of(_get("/orders", credentials, page=page, limit=PAGE)) or [], total


def _product_ids() -> tuple[set[str], dict[str, str]]:
    ids, names = set(), {}
    for item in db.rows("SELECT id, name FROM products"):
        ids.add(item["id"])
        names[util.clean_name(item["name"])] = item["id"]
    return ids, names


def _save_orders(orders: list[dict]) -> None:
    ids, names = _product_ids()
    heads, lines, known = [], [], []
    for order in orders:
        items = order.pop("items")
        heads.append({**order, "items_known": int(items is not None)})
        if items is None:
            continue
        known.append((order["id"],))
        for line, item in enumerate(items):
            fallback = item.pop("fallback_id")
            # A bare `id` may be the line's own number, so it is only trusted
            # when it is a product that exists; then the name decides.
            product_id = item["product_id"] or names.get(util.clean_name(item["name"])) or (
                fallback if fallback in ids else f"name:{util.clean_name(item['name'])}"
            )
            lines.append({**item, "product_id": product_id, "order_id": order["id"], "line": line})
    with db.writing() as connection:
        existing = {
            row["id"] for order in heads if not order["items_known"]
            for row in connection.execute("SELECT id FROM orders WHERE id=? AND items_known=1", (order["id"],))
        }
        for head in heads:
            head["items_known"] = 1 if head["id"] in existing else head["items_known"]
        db.upsert(connection, "orders", ("id",), heads)
        connection.executemany("DELETE FROM order_items WHERE order_id=?", known)
        db.upsert(connection, "order_items", ("order_id", "line"), lines)


def sync_products(credentials: dict) -> int:
    found = []
    for records, _ in _pages("/products", credentials):
        for record in records:
            product = read_product(record, len(found))
            if product:
                found.append(product)
    if found:
        with db.writing() as connection:
            db.upsert(connection, "products", ("id",), found)
            connection.execute(
                f"UPDATE products SET status='removed' WHERE id NOT IN ({', '.join('?' for _ in found)})",
                [item["id"] for item in found],
            )
    return len(found)


def sync(progress=lambda text, share=None: None) -> str:
    credentials = vault.get("store")
    if not credentials:
        raise ApiError("المتجر مش مربوط.", code="not_connected")
    progress("بنقرا المنتجات")
    products = sync_products(credentials)
    now = util.today()
    recheck = _recheck_days(now)
    cutoff = now - timedelta(days=recheck)
    if db.setting("store_read_until"):
        # After a long time off, nothing between then and now may be skipped.
        cutoff = min(cutoff, util.to_date(db.setting("store_read_until")) - timedelta(days=1))
    fresh, total = _recent_orders(credentials, cutoff.isoformat(), progress)
    db.set_setting("store_read_until", now.isoformat())
    _older_orders(credentials, total, progress)
    _missing_items(credentials, progress)
    _compare(credentials)
    if recheck >= DAILY_DAYS:
        db.set_setting("store_recheck", now.isoformat())
    if recheck >= WEEKLY_DAYS:
        db.set_setting("store_deep_recheck", now.isoformat())
    return f"{util.products(products)}، وراجعنا {util.orders(fresh)}"


def _recheck_days(now) -> int:
    """How far back to look again, so later payments and refunds are seen."""
    deep, daily = db.setting("store_deep_recheck"), db.setting("store_recheck")
    if not deep or (now - util.to_date(deep)).days >= 7:
        return WEEKLY_DAYS
    return DAILY_DAYS if daily != now.isoformat() else RECENT_DAYS


def _recent_orders(credentials: dict, cutoff: str, progress) -> tuple[int, int | None]:
    count, total, unread = 0, None, 0
    done = db.setting("store_history_done")
    for records, total in _order_pages(credentials):
        orders = [read_order(record) for record in records]
        unread += sum(order is None for order in orders)
        orders = [order for order in orders if order]
        if unread > 20 and not count:
            db.set_setting("store_shape", {"orders": shape(records[:1])})
            raise ApiError("مقدرناش نقرا الطلبات. ابعت تقرير المشكلة من الإعدادات.", code="shape")
        _save_orders(orders)
        count += len(orders)
        if not done:
            db.set_setting("store_history_from", db.value("SELECT min(day) FROM orders"))
        progress(f"راجعنا {util.orders(count)}")
        if orders and max(order["day"] for order in orders) < cutoff:
            break
    else:
        db.set_setting("store_history_from", None)
        db.set_setting("store_history_done", True)
    return count, total


def _older_orders(credentials: dict, total: int | None, progress) -> None:
    """The first time, reads every older order, and continues where it stopped."""
    if db.setting("store_history_done"):
        return
    loaded = db.value("SELECT count(*) FROM orders", default=0)
    for records, said in _order_pages(credentials, max(0, loaded // PAGE - 1)):
        orders = [order for order in map(read_order, records) if order]
        _save_orders(orders)
        loaded = db.value("SELECT count(*) FROM orders", default=0)
        total = said or total
        db.set_setting("store_history_from", db.value("SELECT min(day) FROM orders"))
        share = min(loaded / total, 1) if total else None
        progress(f"حمّلنا {loaded:,}" + (f" من {total:,} طلب" if total else " طلب"), share)
    db.set_setting("store_history_from", None)
    db.set_setting("store_history_done", True)


def _missing_items(credentials: dict, progress, limit: int = 400) -> None:
    """Only needed if the list of orders comes without the products inside."""
    waiting = db.rows(
        "SELECT id FROM orders WHERE items_known=0 AND status IN ('completed', 'paid') ORDER BY day DESC LIMIT ?", limit
    )
    for index, item in enumerate(waiting):
        payload = _get(f"/orders/{item['id']}", credentials)
        record = payload.get("data", payload) if isinstance(payload, dict) else {}
        order = read_order(record) if isinstance(record, dict) else None
        if order is None or order["items"] is None:
            db.set_setting("store_shape", {"order": shape(payload)})
            return
        _save_orders([order])
        if index % 10 == 0:
            progress(f"بنجيب تفاصيل الطلبات: {index + 1} من {len(waiting)}", (index + 1) / len(waiting))


def _compare(credentials: dict) -> None:
    """Checks our totals against the store's own report for the last full 30 days."""
    end = util.today() - timedelta(days=1)
    start = end - timedelta(days=29)
    if (db.setting("store_history_from") or "") > start.isoformat():
        return
    try:
        payload = _get("/reports/sales", credentials, **{"from": start.isoformat(), "to": end.isoformat()})
    except ApiError:
        return
    record = payload.get("data", payload) if isinstance(payload, dict) else {}
    totals = record.get("totals", record) if isinstance(record, dict) else {}
    theirs = util.num(first(totals, "totalSales", "total_sales", "sales", "revenue")) if isinstance(totals, dict) else None
    if theirs is None:
        db.set_setting("store_check", None)
        return
    ours = db.row(
        "SELECT coalesce(sum(total), 0) AS sales, count(*) AS orders FROM orders "
        "WHERE day BETWEEN ? AND ? AND status IN ('completed', 'paid')", start.isoformat(), end.isoformat(),
    )
    db.set_setting("store_check", {
        "from": start.isoformat(), "to": end.isoformat(), "theirs": theirs, "ours": round(ours["sales"], 2),
        "at": util.now_iso(),
    })
