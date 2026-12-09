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
//   writes               ONE write at a time per document PER CLIENT: an overlapping write to the same path from the
//                        same client rejects (the adapter must await each). Two clients (devices) may write the same
//                        doc at the same moment: both succeed, the last one wins (as on the real backend).
//   listeners            a write notifies every listener: the writer's own listeners first get a pending snapshot
//                        (hasPendingWrites true), then every listener gets a confirmed one. A delivery carries the
//                        content as of the write (later deliveries never rewrite history).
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
//   fake.setFromCache(bool)  every read reports metadata.fromCache true (a missing doc then proves nothing). Reads are
//                            served from the captured cache (see captureCache) when there is one, else from current data.
//   fake.captureCache()      remembers the current data as "this device's local cache" (served while fromCache is on).
//   fake.setMetadata(mode)   'full' (default) | 'partial' (metadata without fromCache) | 'none' (no metadata at all).
//   fake.setDeliveryDelay(ms) confirmed listener deliveries of THIS client arrive ms later (late echoes).
//   fake.failNext(method, code, { times = 1, match, applied = false }?)
//                            the next `times` calls of method ('get'|'query'|'set'|'update'|'delete'|'add'|'snapshot')
//                            reject { code, message }; `match` restricts to paths containing that string. With
//                            `applied: true` a write is applied first and only its acknowledgement fails (lost ack).
//   fake.stall({ method, match }?) -> release()
//                            matching operations (all when no method) wait until release() is called (a server that
//                            stops answering). Nothing else is scheduled while they wait.
//   fake.hook(fn)            fn({ op, path, client }) is awaited before each operation applies (use to interleave other devices).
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
  const control = {
    offline: false, fromCache: !!options.fromCache, latency: options.latency || 0, metadata: 'full', cache: null,
  };
  const failures = []; // { method, code, times, match, applied }
  const stalls = new Set(); // { method, match, promise, release }
  const hooks = new Set();

  // ----- snapshots ------------------------------------------------------------

  function metadataOf(pending) {
    if (control.metadata === 'none') return undefined;
    if (control.metadata === 'partial') return Object.freeze({ hasPendingWrites: pending });
    return Object.freeze({ fromCache: control.fromCache, hasPendingWrites: pending });
  }

  /** What a read sees: the captured cache while in fromCache mode (when captured), else the current data. */
  const readSource = () => (control.fromCache && control.cache ? control.cache : docs);

  function docSnapshot(path, body, { pending = false } = {}) {
    const exists = body !== undefined;
    const data = exists ? deepFreeze(clone(body)) : undefined;
    const snap = { id: idOf(path), exists, data: () => data };
    const metadata = metadataOf(pending);
    if (metadata !== undefined) snap.metadata = metadata;
    return Object.freeze(snap);
  }

  function runQuery(spec, source) {
    let list = [...source.keys()].filter((p) => parentOf(p) === spec.path).map((p) => ({ path: p, body: source.get(p) }));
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

  function querySnapshot(list, prev, { pending = false } = {}) {
    const snaps = list.map((d) => docSnapshot(d.path, d.body));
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
    const snapshot = {
      docs: Object.freeze(snaps),
      size: snaps.length,
      empty: snaps.length === 0,
      docChanges: () => changes,
    };
    const metadata = metadataOf(pending);
    if (metadata !== undefined) snapshot.metadata = metadata;
    return { snapshot: Object.freeze(snapshot), state: now };
  }

  /** Called after a write applied. The writer's listeners see it as pending first, then every listener confirmed. */
  function notify(origin, path) {
    for (const c of clients) {
      for (const l of [...c.listeners]) {
        if (!l.affects(path)) continue;
        const view = l.capture(); // the content as of this write
        if (c === origin) l.deliver(true, view);
        setTimeout(() => l.deliver(false, view), c.deliveryDelay);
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
    return { error: err(f.code, `injected ${f.code} on ${method}`), applied: !!f.applied };
  }

  async function waitStalls(method, path) {
    for (const s of [...stalls]) {
      if ((!s.method || s.method === method) && (!s.match || path.includes(s.match))) await s.promise;
    }
  }

  /** -> null | { error, applied } (a failure to report after applying the write). */
  async function gate(client, method, path) {
    await tick(control.latency);
    await waitStalls(method, path);
    for (const h of [...hooks]) await h({ op: method, path, client });
    if (control.offline) throw err('unavailable', 'offline');
    const failure = takeFailure(method, path);
    if (failure && !failure.applied) throw failure.error;
    return failure;
  }

  function makeClient() {
    const client = {
      listeners: new Set(),
      writes: [],
      busy: new Set(), // paths with a write of THIS client in flight
      deliveryDelay: 0,
      stats: { gets: 0, queries: 0, sets: 0, updates: 0, deletes: 0, adds: 0, snapshots: 0, snapshotDeliveries: 0 },
    };

    async function write(op, path, body) {
      const plain = body === undefined ? undefined : validateBody(body);
      if (client.busy.has(path)) throw err('invalid_argument', `overlapping write to ${path} (await each write)`);
      client.busy.add(path);
      try {
        const late = await gate(client, op, path);
        if (op === 'update' && !docs.has(path)) throw err('not_found', `no document at ${path}`);
        if (op === 'delete') docs.delete(path);
        else docs.set(path, op === 'update' ? { ...docs.get(path), ...plain } : plain);
        client.stats[`${op}s`] += 1;
        client.writes.push({ op, path, bytes: plain === undefined ? 0 : new TextEncoder().encode(JSON.stringify(plain)).length });
        notify(client, path);
        await tick(0);
        if (late) throw late.error; // the write landed, its acknowledgement did not
      } finally { client.busy.delete(path); }
    }

    function listen(path, isQuery, spec, next, error) {
      client.stats.snapshots += 1;
      let prev = new Map();
      let lastSig = null;
      let active = true;
      const listener = {
        affects: (changed) => (isQuery ? parentOf(changed) === spec.path : changed === path),
        capture: () => (isQuery ? runQuery(spec, readSource()) : readSource().get(path)),
        deliver(pending, view) {
          if (!active || control.offline) return;
          client.stats.snapshotDeliveries += 1;
          if (isQuery) {
            const { snapshot, state } = querySnapshot(view, prev, { pending });
            prev = state;
            next(snapshot);
          } else {
            const sig = `${view === undefined ? 'none' : JSON.stringify(view)}|${pending}`;
            if (!pending && sig === lastSig) return; // nothing new to confirm
            lastSig = sig;
            next(docSnapshot(path, view, { pending }));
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
        listener.deliver(false, listener.capture());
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
          return docSnapshot(path, readSource().get(path));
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
          return querySnapshot(runQuery(spec, readSource()), new Map()).snapshot;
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
          segmentsOf(`${path}/${docId}`, 'doc');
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
      captureCache() { control.cache = new Map([...docs].map(([p, b]) => [p, clone(b)])); },
      setMetadata(mode) {
        if (!['full', 'partial', 'none'].includes(mode)) throw new TypeError(`setMetadata: unknown mode ${mode}`);
        control.metadata = mode;
      },
      setDeliveryDelay(ms) { client.deliveryDelay = Math.max(0, Number(ms) || 0); },
      failNext(method, code, { times = 1, match, applied = false } = {}) { failures.push({ method, code, times, match, applied }); },
      stall({ method, match } = {}) {
        let release;
        const promise = new Promise((resolve) => { release = resolve; });
        const entry = { method, match, promise };
        stalls.add(entry);
        return () => { stalls.delete(entry); release(); };
      },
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
