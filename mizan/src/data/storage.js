// Persistence layer: IndexedDB first, then localStorage, then memory.
//
// Every backend implements the same small async interface (see makeStorage). The state is stored
// as ONE JSON string plus a savedAt timestamp, written in a single IndexedDB transaction or a
// single localStorage.setItem, so a save can never leave a half-written state.
// All browser APIs are guarded: the module imports cleanly in Node.

export const MAX_BACKUPS = 10;

const MSG_QUOTA = 'مساحة التخزين في المتصفح ممتلئة. نزّل نسخة احتياطية ثم امسح بيانات المتصفح غير المهمة، أو افتح مساحة وحاول مرة ثانية.';
const MSG_WRITE = 'تعذّر حفظ البيانات على هذا الجهاز.';
const MSG_CORRUPT = 'البيانات المحفوظة تالفة وتعذّرت قراءتها. استعد من نسخة احتياطية.';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function safeGlobal(key) {
  try { return globalThis[key]; } catch { return undefined; }
}

function isQuotaError(e) {
  if (!e) return false;
  return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || e.code === 22 || e.code === 1014;
}

/** Quota errors become a friendly Arabic Error; everything else gets a generic Arabic message. */
function mapError(e) {
  const err = new Error(isQuotaError(e) ? MSG_QUOTA : MSG_WRITE);
  err.cause = e;
  err.quota = isQuotaError(e);
  return err;
}

let idCounter = 0;
function newBackupId(createdAt) {
  idCounter = (idCounter + 1) % 1296;
  return `b${Date.parse(createdAt).toString(36)}${idCounter.toString(36).padStart(2, '0')}`;
}

function newestFirst(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

const metaOf = (r) => ({ id: r.id, createdAt: r.createdAt, reason: r.reason, size: r.size });

// ---------------------------------------------------------------------------
// Backends. Interface (all async):
//   readState() -> { savedAt, json } | null        writeState({ savedAt, json })
//   listBackups() -> [{ id, createdAt, reason, size }]
//   writeBackup(meta, json)    readBackup(id) -> json | null    removeBackup(id)
//   wipe()                     close()
// ---------------------------------------------------------------------------

function memoryBackend(initial) {
  let stateRec = initial || null;
  const backups = new Map(); // id -> { meta, json }
  return {
    async readState() { return stateRec; },
    async writeState(rec) { stateRec = rec; },
    async listBackups() { return [...backups.values()].map((b) => b.meta); },
    async writeBackup(meta, json) { backups.set(meta.id, { meta, json }); },
    async readBackup(id) { return backups.has(id) ? backups.get(id).json : null; },
    async removeBackup(id) { backups.delete(id); },
    async wipe() { stateRec = null; backups.clear(); },
    close() {},
  };
}

function localStorageBackend(ls, name) {
  const STATE = `${name}:state`;
  const INDEX = `${name}:backups`;
  const PREFIX = `${name}:backup:`;
  const readIndex = () => {
    try {
      const v = JSON.parse(ls.getItem(INDEX) || '[]');
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  };
  const writeIndex = (list) => ls.setItem(INDEX, JSON.stringify(list));
  return {
    async readState() {
      const raw = ls.getItem(STATE);
      if (raw === null || raw === undefined) return null;
      try {
        const rec = JSON.parse(raw);
        return rec && typeof rec.json === 'string' ? rec : null;
      } catch { return null; }
    },
    async writeState(rec) { ls.setItem(STATE, JSON.stringify(rec)); },
    async listBackups() { return readIndex(); },
    async writeBackup(meta, json) {
      ls.setItem(PREFIX + meta.id, json);
      try {
        writeIndex([...readIndex().filter((m) => m.id !== meta.id), meta]);
      } catch (e) {
        try { ls.removeItem(PREFIX + meta.id); } catch { /* ignore */ }
        throw e;
      }
    },
    async readBackup(id) { return ls.getItem(PREFIX + id); },
    async removeBackup(id) {
      writeIndex(readIndex().filter((m) => m.id !== id));
      ls.removeItem(PREFIX + id);
    },
    async wipe() {
      for (const m of readIndex()) ls.removeItem(PREFIX + m.id);
      ls.removeItem(INDEX);
      ls.removeItem(STATE);
    },
    close() {},
  };
}

// --- IndexedDB (kept deliberately small; cannot run in Node) ---------------

/** Runs work(...stores) inside one transaction; resolves with the returned request's result on commit. */
export function idbRun(db, storeNames, mode, work) {
  return new Promise((resolve, reject) => {
    let tx;
    let req;
    try {
      tx = db.transaction(storeNames, mode);
      req = work(...storeNames.map((s) => tx.objectStore(s)));
    } catch (e) {
      try { tx?.abort(); } catch { /* ignore */ }
      reject(e);
      return;
    }
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error || new Error('idb transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('idb transaction aborted'));
  });
}

function createStorageStores(db) {
  if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
  if (!db.objectStoreNames.contains('backups')) db.createObjectStore('backups', { keyPath: 'id' });
}

/**
 * Opens the database (version 1) or rejects: missing, throwing, blocked, error or timeout.
 * `upgrade(db)` creates the object stores on first open (default: 'kv' and 'backups').
 */
export function openIdb(idb, name, timeoutMs, upgrade = createStorageStores) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    const timer = setTimeout(() => finish(new Error('IndexedDB open timed out')), timeoutMs);
    function finish(err, db) {
      if (settled) {
        if (db) { try { db.close(); } catch { /* ignore */ } } // opened after we gave up
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve(db);
    }
    try {
      req = idb.open(name, 1);
    } catch (e) {
      finish(e);
      return;
    }
    req.onupgradeneeded = () => upgrade(req.result);
    req.onsuccess = () => finish(null, req.result);
    req.onerror = () => finish(req.error || new Error('IndexedDB open failed'));
    req.onblocked = () => finish(new Error('IndexedDB open blocked'));
  });
}

function indexedDbBackend(db) {
  db.onversionchange = () => { try { db.close(); } catch { /* ignore */ } };
  return {
    readState: async () => (await idbRun(db, ['kv'], 'readonly', (kv) => kv.get('state'))) || null,
    writeState: (rec) => idbRun(db, ['kv'], 'readwrite', (kv) => kv.put(rec, 'state')),
    listBackups: async () => (await idbRun(db, ['backups'], 'readonly', (b) => b.getAll())).map(metaOf),
    writeBackup: (meta, json) => idbRun(db, ['backups'], 'readwrite', (b) => b.put({ ...meta, json })),
    readBackup: async (id) => (await idbRun(db, ['backups'], 'readonly', (b) => b.get(id)))?.json ?? null,
    removeBackup: (id) => idbRun(db, ['backups'], 'readwrite', (b) => b.delete(id)),
    wipe: () => idbRun(db, ['kv', 'backups'], 'readwrite', (kv, b) => { b.clear(); return kv.clear(); }),
    close() { try { db.close(); } catch { /* ignore */ } },
  };
}

// ---------------------------------------------------------------------------
// Shared storage logic on top of a backend
// ---------------------------------------------------------------------------

function makeChannel(name) {
  try {
    const BC = safeGlobal('BroadcastChannel');
    if (typeof BC !== 'function') return null;
    const ch = new BC(name);
    if (typeof ch.unref === 'function') ch.unref(); // Node: never keep the process alive
    return ch;
  } catch { return null; }
}

function makeStorage(kind, backend, { channel = null, now = () => new Date().toISOString() } = {}) {
  // Remove the oldest backups until `op` succeeds (only when it fails for lack of space).
  async function withQuotaRelief(op, keep) {
    for (;;) {
      try { return await op(); } catch (e) {
        if (!isQuotaError(e)) throw e;
        const list = (await backend.listBackups()).sort(newestFirst);
        if (list.length <= keep) throw e;
        await backend.removeBackup(list[list.length - 1].id);
      }
    }
  }

  async function prune() {
    const list = (await backend.listBackups()).sort(newestFirst);
    for (const old of list.slice(MAX_BACKUPS)) await backend.removeBackup(old.id);
  }

  const api = {
    kind,

    /** Parsed state object, or null when nothing is saved yet. Throws an Arabic Error if corrupt. */
    async load() {
      const rec = await backend.readState();
      if (!rec) return null;
      try { return JSON.parse(rec.json); } catch {
        const err = new Error(MSG_CORRUPT);
        err.corrupt = true;
        throw err;
      }
    },

    /** ISO time of the last successful save, or null. */
    async lastSavedAt() {
      const rec = await backend.readState();
      return rec ? rec.savedAt : null;
    },

    /** Saves atomically. Resolves with the savedAt timestamp; rejects with an Arabic Error. */
    async save(state) {
      const rec = { savedAt: now(), json: JSON.stringify(state) };
      try {
        await withQuotaRelief(() => backend.writeState(rec), 1);
      } catch (e) { throw mapError(e); }
      try { channel?.postMessage({ type: 'saved', savedAt: rec.savedAt }); } catch { /* ignore */ }
      return rec.savedAt;
    },

    /** Stores a snapshot copy; keeps only the newest MAX_BACKUPS. Resolves with the backup id. */
    async saveBackup(state, reason = '') {
      const createdAt = now();
      const json = JSON.stringify(state);
      const meta = { id: newBackupId(createdAt), createdAt, reason: String(reason || ''), size: json.length };
      try {
        await withQuotaRelief(() => backend.writeBackup(meta, json), 0);
        await prune();
      } catch (e) { throw mapError(e); }
      return meta.id;
    },

    /** [{ id, createdAt, reason, size }] newest first. */
    async listBackups() {
      return (await backend.listBackups()).map(metaOf).sort(newestFirst);
    },

    async loadBackup(id) {
      const json = await backend.readBackup(id);
      if (json === null || json === undefined) return null;
      try { return JSON.parse(json); } catch { return null; }
    },

    async deleteBackup(id) { await backend.removeBackup(id); },

    /** Removes the state and every backup. */
    async clear() { await backend.wipe(); },

    /** Asks the browser not to evict our data. Resolves with whether storage is persistent. */
    async requestPersistence() {
      try {
        const storage = safeGlobal('navigator')?.storage;
        if (!storage || typeof storage.persist !== 'function') return false;
        if (typeof storage.persisted === 'function' && await storage.persisted()) return true;
        return !!(await storage.persist());
      } catch { return false; }
    },

    /** Listens for saves made by other tabs. Returns an unsubscribe function. */
    onExternalSave(fn) {
      if (!channel) return () => {};
      const handler = (ev) => { if (ev?.data?.type === 'saved') fn(ev.data); };
      channel.addEventListener('message', handler);
      return () => channel.removeEventListener('message', handler);
    },

    /** Releases the database connection and the broadcast channel. */
    close() {
      backend.close();
      try { channel?.close(); } catch { /* ignore */ }
    },
  };
  return api;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** In-memory storage for tests and as the last-resort fallback. `initial` is a state object or null. */
export function createMemoryStorage(initial = null, { now } = {}) {
  const rec = initial ? { savedAt: (now || (() => new Date().toISOString()))(), json: JSON.stringify(initial) } : null;
  return makeStorage('memory', memoryBackend(rec), { now });
}

function probeLocalStorage(ls) {
  if (!ls || typeof ls.getItem !== 'function' || typeof ls.setItem !== 'function') return false;
  try {
    const key = 'mizan-probe';
    ls.setItem(key, '1');
    ls.removeItem(key);
    return true;
  } catch { return false; }
}

/**
 * Opens the best available storage. Never rejects: IndexedDB -> localStorage -> memory.
 * `now` is injectable for tests.
 */
export async function openStorage({
  name = 'mizan',
  idb = safeGlobal('indexedDB'),
  ls = safeGlobal('localStorage'),
  timeoutMs = 3000,
  now,
} = {}) {
  const opts = { channel: makeChannel(name), now };
  if (idb && typeof idb.open === 'function') {
    try {
      const db = await openIdb(idb, name, timeoutMs);
      return makeStorage('indexeddb', indexedDbBackend(db), opts);
    } catch { /* fall through to localStorage */ }
  }
  if (probeLocalStorage(ls)) return makeStorage('localstorage', localStorageBackend(ls, name), opts);
  return makeStorage('memory', memoryBackend(null), opts);
}
