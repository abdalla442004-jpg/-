// In-memory fake of the Claude artifact `db` capability (not a test file).
//
// Mimics the real platform surface faithfully enough to test src/data/dbstorage.js:
//   db.doc(path)         EVEN number of segments, db.collection(path) ODD number; wrong parity or a bad
//                        segment (letters, digits and _ - . ~ : @ + only) throws TypeError synchronously.
//   docRef               get / set (replaces, creates) / update (merges, rejects when missing) / delete (idempotent)
//                        / onSnapshot(next, error) -> unsubscribe
//   collection / query   where(field, op, value), orderBy(field, dir), limit(1..1000), get(), onSnapshot,
//                        doc(id?), add(obj). No orderBy -> ordered by doc id ascending.
//   snapshots            frozen: { id, exists (boolean), data() (frozen or undefined), metadata { fromCache, hasPendingWrites } };
//                        QuerySnapshot { docs, size, empty, docChanges(), metadata }.
//   bodies               plain JSON objects, <= 256 KiB serialized, <= 32 levels deep, else reject { code: 'invalid_argument' }.
//   errors               plain objects { code, message }.
//   writes               ONE write at a time per document: an overlapping write to the same path rejects
//                        (the real db does not queue them, so the adapter must await each).
// Everything is asynchronous (setTimeout 0), so tests catch missing awaits.
//
// createFakeDb(options) -> fake
//   fake.db                  the db handle of the first client ("this device").
//   fake.connect()           another client (another device) on the SAME data: its own handle, listeners, write log.
//                            Returns the same shape as fake itself ({ db, writes, stats, ... } scoped to that client).
//   fake.writes              [{ op: 'set'|'update'|'delete'|'add', path, bytes }] of this client's successful writes,
//                            in order. fake.clearWrites() empties it.
//   fake.stats               { gets, queries, sets, updates, deletes, adds, snapshots (live listeners), snapshotDeliveries }.
//   fake.setOffline(bool)    offline: reads and writes reject { code: 'unavailable' }.
//   fake.setFromCache(bool)  every read reports metadata.fromCache true (a missing doc then proves nothing).
//   fake.failNext(method, code, { times = 1, match }?)
//                            the next `times` calls of method ('get'|'query'|'set'|'update'|'delete'|'add'|'snapshot')
//                            reject { code, message }; `match` restricts to paths containing that string.
//   fake.hook(fn)            fn({ op, path }) is awaited before each operation applies (use to interleave other devices).
//   fake.dump(prefix = '')   { path: body } plain copy of every stored doc whose path starts with prefix.
//   fake.exists(path)        boolean.
//   fake.remoteSet(path, body) / fake.remoteDelete(path)
//                            silently change data as if another device did it (not logged, listeners get a confirmed
//                            snapshot). Prefer connect() for realistic behaviour; these are shortcuts.
//   fake.seed(path, body)    store a doc without notifying anyone.
//   fake.latency             ms delay of each operation (default 0 = a macrotask).
//   fake.MAX_BYTES / fake.MAX_DEPTH  the limits.

export const MAX_BYTES = 256 * 1024;
export const MAX_DEPTH = 32;
const SEGMENT = /^[A-Za-z0-9_\-.~:@+]+$/;

const err = (code, message) => ({ code, message: message || code });
const tick = (ms = 0) => new Promise((resolve) => { setTimeout(resolve, ms); });
const clone = (v) => JSON.parse(JSON.stringify(v));

function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

function segmentsOf(path, kind) {
  if (typeof path !== 'string' || !path) throw new TypeError(`db.${kind}: path must be a non-empty string`);
  const parts = path.split('/');
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || !SEGMENT.test(p)) throw new TypeError(`db.${kind}: bad path segment "${p}"`);
  }
  const wantEven = kind === 'doc';
  if ((parts.length % 2 === 0) !== wantEven) {
    throw new TypeError(`db.${kind}: a ${kind} needs an ${wantEven ? 'even' : 'odd'} number of segments, got ${parts.length}`);
  }
  return parts;
}

const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));
const idOf = (path) => path.slice(path.lastIndexOf('/') + 1);

function depthOf(v, d = 1) {
  if (!v || typeof v !== 'object') return d;
  let max = d;
  for (const k of Object.keys(v)) max = Math.max(max, depthOf(v[k], d + 1));
  return max;
}

function validateBody(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw err('invalid_argument', 'body must be a plain object');
  let text;
  try { text = JSON.stringify(body); } catch { throw err('invalid_argument', 'body is not JSON'); }
  if (text === undefined) throw err('invalid_argument', 'body is not JSON');
  if (new TextEncoder().encode(text).length > MAX_BYTES) throw err('invalid_argument', 'body larger than 256 KiB');
  if (depthOf(body) > MAX_DEPTH) throw err('invalid_argument', 'body deeper than 32 levels');
  return JSON.parse(text);
}

const getField = (obj, field) => field.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);

function compare(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function matches(value, op, target) {
  switch (op) {
    case '==': return value === target;
    case '!=': return value !== undefined && value !== target;
    case '<': return value !== undefined && value < target;
    case '<=': return value !== undefined && value <= target;
    case '>': return value !== undefined && value > target;
    case '>=': return value !== undefined && value >= target;
    case 'in': return Array.isArray(target) && target.includes(value);
    case 'not-in': return value !== undefined && Array.isArray(target) && !target.includes(value);
    case 'array-contains': return Array.isArray(value) && value.includes(target);
    default: throw new TypeError(`where: unsupported operator ${op}`);
  }
}

export function createFakeDb(options = {}) {
  const docs = new Map(); // path -> body (plain, never handed out directly)
  const clients = new Set();
  const control = { offline: false, fromCache: !!options.fromCache, latency: options.latency || 0 };
  const failures = []; // { method, code, times, match }
  const busy = new Set(); // paths with a write in flight
  const hooks = new Set();

  // ----- change notification ----------------------------------------------

  function docSnapshot(client, path, { pending = false } = {}) {
    const body = docs.get(path);
    const exists = body !== undefined;
    const data = exists ? deepFreeze(clone(body)) : undefined;
    return Object.freeze({
      id: idOf(path),
      exists,
      data: () => data,
      metadata: Object.freeze({ fromCache: control.fromCache, hasPendingWrites: pending }),
    });
  }

  function runQuery(spec) {
    let list = [...docs.keys()].filter((p) => parentOf(p) === spec.path).map((p) => ({ path: p, body: docs.get(p) }));
    for (const w of spec.wheres) list = list.filter((d) => matches(getField(d.body, w.field), w.op, w.value));
    if (spec.orders.length) {
      for (const o of spec.orders) list = list.filter((d) => getField(d.body, o.field) !== undefined);
      list.sort((a, b) => {
        for (const o of spec.orders) {
          const c = compare(getField(a.body, o.field), getField(b.body, o.field));
          if (c) return o.dir === 'desc' ? -c : c;
        }
        return compare(a.path, b.path);
      });
    } else {
      list.sort((a, b) => compare(idOf(a.path), idOf(b.path)));
    }
    if (spec.max !== null) list = list.slice(0, spec.max);
    return list;
  }

  function querySnapshot(client, spec, prev, { pending = false } = {}) {
    const list = runQuery(spec);
    const snaps = list.map((d) => docSnapshot(client, d.path));
    const now = new Map(list.map((d) => [d.path, JSON.stringify(d.body)]));
    const changes = [];
    snaps.forEach((s, newIndex) => {
      const path = list[newIndex].path;
      if (!prev.has(path)) changes.push({ type: 'added', doc: s, newIndex, oldIndex: -1 });
      else if (prev.get(path) !== now.get(path)) changes.push({ type: 'modified', doc: s, newIndex, oldIndex: newIndex });
    });
    for (const [path] of prev) {
      if (!now.has(path)) changes.push({ type: 'removed', doc: Object.freeze({ id: idOf(path), exists: false, data: () => undefined }), newIndex: -1, oldIndex: 0 });
    }
    const snapshot = Object.freeze({
      docs: Object.freeze(snaps),
      size: snaps.length,
      empty: snaps.length === 0,
      docChanges: () => changes,
      metadata: Object.freeze({ fromCache: control.fromCache, hasPendingWrites: pending }),
    });
    return { snapshot, state: now };
  }

  /** Called after a write applied. The writer's listeners see it as pending first, then confirmed. */
  function notify(origin, path) {
    for (const c of clients) {
      for (const l of [...c.listeners]) {
        if (!l.affects(path)) continue;
        if (c === origin) l.deliver(true);
        setTimeout(() => l.deliver(false), 0);
      }
    }
  }

  // ----- operation plumbing ------------------------------------------------

  function takeFailure(method, path) {
    const i = failures.findIndex((f) => f.method === method && (!f.match || path.includes(f.match)));
    if (i === -1) return null;
    const f = failures[i];
    f.times -= 1;
    if (f.times <= 0) failures.splice(i, 1);
    return err(f.code, `injected ${f.code} on ${method}`);
  }

  async function gate(client, method, path) {
    await tick(control.latency);
    for (const h of [...hooks]) await h({ op: method, path, client });
    if (control.offline) throw err('unavailable', 'offline');
    const failure = takeFailure(method, path);
    if (failure) throw failure;
  }

  function makeClient() {
    const client = {
      listeners: new Set(),
      writes: [],
      stats: { gets: 0, queries: 0, sets: 0, updates: 0, deletes: 0, adds: 0, snapshots: 0, snapshotDeliveries: 0 },
    };

    async function write(op, path, body) {
      const plain = body === undefined ? undefined : validateBody(body);
      if (busy.has(path)) throw err('invalid_argument', `overlapping write to ${path} (await each write)`);
      busy.add(path);
      try {
        await gate(client, op, path);
        if (op === 'update' && !docs.has(path)) throw err('not_found', `no document at ${path}`);
        if (op === 'delete') docs.delete(path);
        else docs.set(path, op === 'update' ? { ...docs.get(path), ...plain } : plain);
        client.stats[`${op}s`] += 1;
        client.writes.push({ op, path, bytes: plain === undefined ? 0 : new TextEncoder().encode(JSON.stringify(plain)).length });
        notify(client, path);
        await tick(0);
      } finally { busy.delete(path); }
    }

    function listen(path, isQuery, spec, next, error) {
      client.stats.snapshots += 1;
      let prev = new Map();
      let lastSig = null;
      let active = true;
      const listener = {
        affects: (changed) => (isQuery ? parentOf(changed) === spec.path : changed === path),
        deliver(pending) {
          if (!active || control.offline) return;
          client.stats.snapshotDeliveries += 1;
          if (isQuery) {
            const { snapshot, state } = querySnapshot(client, spec, prev, { pending });
            prev = state;
            next(snapshot);
          } else {
            const body = docs.get(path);
            const sig = `${body === undefined ? 'none' : JSON.stringify(body)}|${pending}`;
            if (!pending && sig === lastSig) return; // nothing new to confirm
            lastSig = sig;
            next(docSnapshot(client, path, { pending }));
          }
        },
      };
      client.listeners.add(listener);
      (async () => {
        try { await gate(client, 'snapshot', path); } catch (e) {
          active = false;
          client.listeners.delete(listener);
          client.stats.snapshots -= 1;
          if (typeof error === 'function') error(e);
          return;
        }
        listener.deliver(false);
      })();
      return () => {
        if (!active) return;
        active = false;
        if (client.listeners.delete(listener)) client.stats.snapshots -= 1;
      };
    }

    function docRef(path) {
      return {
        id: idOf(path),
        path,
        async get() {
          client.stats.gets += 1;
          await gate(client, 'get', path);
          return docSnapshot(client, path);
        },
        set: (body) => write('set', path, body),
        update: (body) => write('update', path, body),
        delete: () => write('delete', path),
        onSnapshot: (next, error) => listen(path, false, null, next, error),
      };
    }

    function queryRef(spec) {
      const q = {
        where(field, op, value) {
          matches(undefined, op, value); // validates the operator
          return queryRef({ ...spec, wheres: [...spec.wheres, { field, op, value }] });
        },
        orderBy(field, dir = 'asc') {
          if (dir !== 'asc' && dir !== 'desc') throw new TypeError('orderBy direction must be asc or desc');
          return queryRef({ ...spec, orders: [...spec.orders, { field, dir }] });
        },
        limit(n) {
          if (!Number.isInteger(n) || n < 1 || n > 1000) throw new TypeError('limit must be an integer 1..1000');
          return queryRef({ ...spec, max: n });
        },
        async get() {
          client.stats.queries += 1;
          await gate(client, 'query', spec.path);
          return querySnapshot(client, spec, new Map()).snapshot;
        },
        onSnapshot: (next, error) => listen(spec.path, true, spec, next, error),
      };
      return q;
    }

    function collectionRef(path) {
      const base = queryRef({ path, wheres: [], orders: [], max: null });
      return {
        ...base,
        id: idOf(path),
        path,
        doc(id) {
          const docId = id === undefined ? `auto${Math.random().toString(36).slice(2, 12)}` : id;
          return docRef(`${path}/${docId}`);
        },
        async add(body) {
          const ref = this.doc();
          await write('add', ref.path, body);
          return ref;
        },
      };
    }

    client.db = {
      doc(path) { segmentsOf(path, 'doc'); return docRef(path); },
      collection(path) { segmentsOf(path, 'collection'); return collectionRef(path); },
    };
    clients.add(client);
    return client;
  }

  // ----- public surface ----------------------------------------------------

  function surface(client) {
    return {
      db: client.db,
      get writes() { return client.writes; },
      clearWrites() { client.writes.length = 0; },
      stats: client.stats,
      setOffline(v) { control.offline = !!v; },
      setFromCache(v) { control.fromCache = !!v; },
      failNext(method, code, { times = 1, match } = {}) { failures.push({ method, code, times, match }); },
      hook(fn) { hooks.add(fn); return () => hooks.delete(fn); },
      dump(prefix = '') {
        const out = {};
        for (const [p, b] of [...docs.entries()].sort((a, b) => compare(a[0], b[0]))) if (p.startsWith(prefix)) out[p] = clone(b);
        return out;
      },
      exists: (path) => docs.has(path),
      seed(path, body) { docs.set(path, validateBody(body)); },
      remoteSet(path, body) { docs.set(path, validateBody(body)); notify(null, path); },
      remoteDelete(path) { docs.delete(path); notify(null, path); },
      get latency() { return control.latency; },
      set latency(ms) { control.latency = ms; },
      MAX_BYTES,
      MAX_DEPTH,
      connect() { return surface(makeClient()); },
    };
  }

  return surface(makeClient());
}
