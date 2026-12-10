// Fake Claude artifact runtime for e2e tests. A BROWSER script (not a Node module): the harness injects it with
// page.addInitScript before the app loads, after setting window.__FAKE_CLAUDE_OPTIONS__ (see harness.cjs openApp).
//
// Defines window.claude = { use(name) } that resolves in-memory fakes of the capabilities the app uses:
//   db         doc/collection/get/set/update/delete/where/orderBy/limit/add/onSnapshot with real-shaped snapshots
//              ({ id, exists, data(), metadata: { fromCache, hasPendingWrites } }, query snapshots with docs/size/empty/forEach)
//   user       id(), isOwner(), can(x)
//   sample     function (prompt, opts) -> Promise<string>, plus sample.json(prompt, opts) and sample.stream(prompt, opts);
//              scripted: the next queued answer is used (queueAnswer), an empty queue rejects { code: 'sample_failed' }
//   dictation  start/stop/listen resolve the next queued transcript (queueTranscript)
//   downloads  save({ filename, data }) records the file in __fakeClaude.downloads
//
// Options (window.__FAKE_CLAUDE_OPTIONS__): { uid = 'fake-user-1', seed = { path: body }, persist = true,
//   features = { db, user, sample, dictation, downloads } (false = use() rejects { code: 'not_granted' }) }.
// persist keeps the db in window.name (and sessionStorage) so a page reload still sees it (the seed only applies on the first load).
//
// Test control surface: window.__fakeClaude = { uid, data (live { path: body }), dump(prefix), get(path), set(path, body),
//   remoteSet(path, body) / remoteDelete(path) (as if another device wrote: listeners are notified),
//   queueInbox(action, { note, id, createdAt }) (adds a pending inbox doc for the app to apply), queueAnswer(a), queueTranscript(t),
//   sampleCalls, downloads, writes, failNext(method, code, times = 1), setOffline(bool), setFeature(name, bool), clear() }.
// A queued sample answer may be a string, an object/array (for .json), { error: { code } } or a function(prompt, opts).
(() => {
  const opts = window.__FAKE_CLAUDE_OPTIONS__ || {};
  const uid = opts.uid || 'fake-user-1';
  const features = { db: true, user: true, sample: true, dictation: true, downloads: true, ...(opts.features || {}) };
  const persist = opts.persist !== false;
  const STORE_KEY = '__fakeClaude.data';
  // window.name survives page.reload() of the same tab reliably (sessionStorage of file:// pages does not always).
  const NAME_PREFIX = '__fakeClaude:';
  const SEGMENT = /^[A-Za-z0-9_\-.~:@+]+$/;
  const MAX_BYTES = 256 * 1024;

  const clone = (v) => JSON.parse(JSON.stringify(v));
  const err = (code, message) => ({ code, message: message || code });
  const later = (fn) => new Promise((resolve, reject) => { setTimeout(() => { try { resolve(fn()); } catch (e) { reject(e); } }, 0); });

  // ----- data -----------------------------------------------------------
  let data = {};
  let loaded = false;
  if (persist) {
    try {
      if (typeof window.name === 'string' && window.name.startsWith(NAME_PREFIX)) { data = JSON.parse(window.name.slice(NAME_PREFIX.length)); loaded = true; }
    } catch { /* ignore */ }
    if (!loaded) {
      try {
        const raw = sessionStorage.getItem(STORE_KEY);
        if (raw) { data = JSON.parse(raw); loaded = true; }
      } catch { /* sessionStorage may be unavailable */ }
    }
  }
  if (!loaded) for (const [path, body] of Object.entries(opts.seed || {})) data[path] = clone(body);
  const save = () => {
    if (!persist) return;
    const text = JSON.stringify(data);
    try { window.name = NAME_PREFIX + text; } catch { /* ignore */ }
    try { sessionStorage.setItem(STORE_KEY, text); } catch { /* ignore */ }
  };
  save();

  const state = { offline: false, fail: [], writes: [], listeners: new Set(), sampleQueue: [], sampleCalls: [], transcripts: [], downloads: [] };

  function segments(path, kind) {
    if (typeof path !== 'string' || !path) throw new TypeError(`db.${kind}: path must be a non-empty string`);
    const parts = path.split('/');
    for (const p of parts) if (!p || p === '.' || p === '..' || !SEGMENT.test(p)) throw new TypeError(`db.${kind}: bad path segment "${p}"`);
    if ((parts.length % 2 === 0) !== (kind === 'doc')) throw new TypeError(`db.${kind}: wrong number of segments in "${path}"`);
    return parts;
  }

  function checkBody(body) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw err('invalid_argument', 'body must be an object');
    const text = JSON.stringify(body);
    if (text.length > MAX_BYTES) throw err('invalid_argument', 'body too large');
    return JSON.parse(text);
  }

  function gate(method, path) {
    if (state.offline) throw err('unavailable', 'offline');
    const i = state.fail.findIndex((f) => f.method === method && (!f.match || String(path).includes(f.match)));
    if (i >= 0) {
      const f = state.fail[i];
      f.times -= 1;
      if (f.times <= 0) state.fail.splice(i, 1);
      throw err(f.code);
    }
  }

  const docSnap = (path) => {
    const body = data[path];
    const id = path.split('/').pop();
    return Object.freeze({ id, exists: body !== undefined, data: () => (body === undefined ? undefined : clone(body)), metadata: Object.freeze({ fromCache: false, hasPendingWrites: false }) });
  };

  function directDocs(collectionPath) {
    const prefix = `${collectionPath}/`;
    return Object.keys(data).filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'));
  }

  const OPS = {
    '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b,
    '>': (a, b) => a > b, '>=': (a, b) => a >= b, in: (a, b) => Array.isArray(b) && b.includes(a),
    'array-contains': (a, b) => Array.isArray(a) && a.includes(b),
  };

  function runQuery(q) {
    let paths = directDocs(q.path);
    for (const [f, op, v] of q.filters) paths = paths.filter((p) => (OPS[op] || OPS['=='])(data[p][f], v));
    if (q.orders.length) {
      paths.sort((a, b) => {
        for (const [f, dir] of q.orders) {
          const x = data[a][f]; const y = data[b][f];
          if (x === y) continue;
          return (x < y ? -1 : 1) * (dir === 'desc' ? -1 : 1);
        }
        return 0;
      });
    } else paths.sort((a, b) => (a < b ? -1 : 1));
    if (q.max) paths = paths.slice(0, q.max);
    const docs = paths.map(docSnap);
    return Object.freeze({
      docs, size: docs.length, empty: docs.length === 0, metadata: Object.freeze({ fromCache: false, hasPendingWrites: false }),
      forEach: (fn) => docs.forEach(fn), docChanges: () => [],
    });
  }

  function notify() {
    for (const l of [...state.listeners]) {
      setTimeout(() => {
        if (!state.listeners.has(l)) return;
        try { l.deliver(); } catch { /* listener errors never break writes */ }
      }, 0);
    }
  }

  function applyWrite(op, path, body) {
    state.writes.push({ op, path });
    if (op === 'delete') delete data[path]; else data[path] = body;
    save();
    notify();
  }

  function docRef(path) {
    segments(path, 'doc');
    return {
      id: path.split('/').pop(),
      path,
      get: () => later(() => { gate('get', path); return docSnap(path); }),
      set: (body) => later(() => { gate('set', path); applyWrite('set', path, checkBody(body)); }),
      update: (patch) => later(() => {
        gate('update', path);
        if (data[path] === undefined) throw err('not_found', `no document at ${path}`);
        applyWrite('update', path, checkBody({ ...data[path], ...patch }));
      }),
      delete: () => later(() => { gate('delete', path); if (data[path] !== undefined) applyWrite('delete', path); }),
      onSnapshot: (next, onError) => addListener(() => docSnap(path), next, onError, path),
    };
  }

  function addListener(make, next, onError, path) {
    const l = { deliver: () => { try { gate('snapshot', path); } catch (e) { if (onError) onError(e); return; } next(make()); } };
    state.listeners.add(l);
    setTimeout(() => { if (state.listeners.has(l)) l.deliver(); }, 0);
    return () => { state.listeners.delete(l); };
  }

  function query(path, filters = [], orders = [], max = 0) {
    const q = { path, filters, orders, max };
    return {
      where: (f, op, v) => query(path, [...filters, [f, op, v]], orders, max),
      orderBy: (f, dir = 'asc') => query(path, filters, [...orders, [f, dir]], max),
      limit: (n) => query(path, filters, orders, n),
      get: () => later(() => { gate('query', path); return runQuery(q); }),
      onSnapshot: (next, onError) => addListener(() => runQuery(q), next, onError, path),
    };
  }

  let autoId = 0;
  function collectionRef(path) {
    segments(path, 'collection');
    const base = query(path);
    return {
      ...base,
      id: path.split('/').pop(),
      path,
      doc: (id) => docRef(`${path}/${id || `auto${Date.now().toString(36)}${(autoId += 1)}`}`),
      add: (body) => { const ref = docRef(`${path}/auto${Date.now().toString(36)}${(autoId += 1)}`); return ref.set(body).then(() => ref); },
    };
  }

  const db = { doc: docRef, collection: collectionRef };

  // ----- other capabilities --------------------------------------------------
  const user = { id: async () => uid, isOwner: async () => true, can: async () => true };

  function nextAnswer(prompt, o) {
    state.sampleCalls.push({ prompt, opts: o || {} });
    if (!state.sampleQueue.length) throw err('sample_failed', 'no scripted answer queued');
    let a = state.sampleQueue.shift();
    if (typeof a === 'function') a = a(prompt, o);
    if (a && typeof a === 'object' && a.error) throw err(a.error.code || 'sample_failed', a.error.message);
    return a;
  }
  const sample = (prompt, o) => later(() => { const a = nextAnswer(prompt, o); return typeof a === 'string' ? a : JSON.stringify(a); });
  sample.json = (prompt, o) => later(() => { const a = nextAnswer(prompt, o); return typeof a === 'string' ? JSON.parse(a) : a; });
  sample.stream = (prompt, o) => {
    const a = nextAnswer(prompt, o);
    const text = typeof a === 'string' ? a : JSON.stringify(a);
    const chunks = text.match(/[\s\S]{1,24}/g) || [];
    return { async *[Symbol.asyncIterator]() { for (const c of chunks) { await later(() => 0); yield c; } } };
  };

  const takeTranscript = () => later(() => {
    if (!state.transcripts.length) throw err('no_speech');
    return state.transcripts.shift();
  });
  const dictation = { available: true, start: takeTranscript, listen: takeTranscript, stop: async () => {} };

  const downloads = {
    save: ({ filename, data: payload } = {}) => later(() => {
      if (state.failDownload) { const code = state.failDownload; state.failDownload = null; throw err(code); }
      if (!filename) throw err('invalid_filename');
      state.downloads.push({ filename, data: payload, at: Date.now() });
    }),
  };

  const capabilities = { db, user, sample, dictation, downloads };
  window.claude = {
    use(name) {
      if (!Object.prototype.hasOwnProperty.call(capabilities, name)) return Promise.reject(err('unavailable', `unknown capability ${name}`));
      if (!features[name]) return Promise.reject(err('not_granted'));
      return Promise.resolve(capabilities[name]);
    },
  };

  // ----- test control surface ------------------------------------------------
  let inboxN = 0;
  window.__fakeClaude = {
    uid,
    get data() { return data; },
    dump: (prefix = '') => clone(Object.fromEntries(Object.entries(data).filter(([p]) => p.startsWith(prefix)))),
    get: (path) => (data[path] === undefined ? null : clone(data[path])),
    set: (path, body) => { data[path] = clone(body); save(); },
    remoteSet: (path, body) => { segments(path, 'doc'); data[path] = clone(body); save(); notify(); },
    remoteDelete: (path) => { delete data[path]; save(); notify(); },
    queueInbox: (action, { note = '', id, createdAt } = {}) => {
      inboxN += 1;
      const docId = id || `inbox${Date.now().toString(36)}${inboxN}`;
      const body = { id: docId, createdAt: createdAt || new Date(Date.now() + inboxN).toISOString(), source: 'claude', note, status: 'pending', action };
      window.__fakeClaude.remoteSet(`data/users/${uid}/lists/inbox/${docId}`, body);
      return docId;
    },
    queueAnswer: (a) => { state.sampleQueue.push(a); },
    queueTranscript: (t) => { state.transcripts.push(t); },
    get sampleCalls() { return state.sampleCalls; },
    get downloads() { return state.downloads; },
    get writes() { return state.writes; },
    failNext: (method, code = 'unavailable', times = 1, match) => { state.fail.push({ method, code, times, match }); },
    failNextDownload: (code = 'download_failed') => { state.failDownload = code; },
    setOffline: (v) => { state.offline = !!v; },
    setFeature: (name, on) => { if (Object.prototype.hasOwnProperty.call(features, name)) features[name] = !!on; },
    clear: () => { data = {}; save(); notify(); },
  };
})();
