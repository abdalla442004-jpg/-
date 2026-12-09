// Persistence layer: IndexedDB first, then localStorage, then memory.
//
// Every backend implements the same small async interface (see makeStorage). The state is stored
// as ONE JSON string plus a savedAt timestamp, written in a single IndexedDB transaction or a
// single localStorage.setItem, so a save can never leave a half-written state.
// All browser APIs are guarded: the module imports cleanly in Node.

export const MAX_BACKUPS = 10; // newest backups kept for reasons without their own quota
// Per-reason quotas, so frequent automatic backups can never evict a safety copy taken before a
// destructive action (or a preserved corrupt record).
export const BACKUP_QUOTAS = { auto: 7, 'before-replace': 5, 'before-reset': 5, corrupt: 5 };

const MSG_QUOTA = 'مساحة التخزين في المتصفح ممتلئة. نزّل نسخة احتياطية ثم امسح بيانات المتصفح غير المهمة، أو افتح مساحة وحاول مرة ثانية.';
const MSG_WRITE = 'تعذّر حفظ البيانات على هذا الجهاز.';
const MSG_CORRUPT = 'البيانات المحفوظة تالفة وتعذّرت قراءتها. استعد من نسخة احتياطية.';
const MSG_RELOAD = 'اتغيّر إصدار التطبيق أو اتمسحت بيانات المتصفح والتطبيق مفتوح. أعد تحميل الصفحة قبل ما تكمّل.';
const MSG_DEGRADED = 'تعذّر فتح قاعدة البيانات الأساسية على الجهاز، فالتطبيق بيشتغل على تخزين مؤقت. بياناتك المحفوظة ممكن تكون موجودة لكنها مش ظاهرة، فمش هنحفظ تعديلات جديدة لحد ما تعيد تحميل الصفحة.';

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
  if (e && e.reloadNeeded) return e;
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

function corruptError(rawJson) {
  const err = new Error(MSG_CORRUPT);
  err.corrupt = true;
  err.rawJson = typeof rawJson === 'string' ? rawJson : null; // lets the caller preserve the damaged text
  return err;
}

const metaOf = (r) => (r.day ? { id: r.id, createdAt: r.createdAt, reason: r.reason, size: r.size, day: r.day }
  : { id: r.id, createdAt: r.createdAt, reason: r.reason, size: r.size });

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
      if (raw === null || raw === undefined) return null; // the only "no data" case
      let rec = null;
      try { rec = JSON.parse(raw); } catch { /* malformed outer record */ }
      if (rec && typeof rec.json === 'string') return rec;
      throw corruptError(raw); // present but unreadable: never mistaken for a first run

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

// Errors after which retrying is pointless and no IndexedDB data can exist (blocked by policy / private mode).
const DEFINITIVE_ERRORS = ['SecurityError', 'InvalidStateError', 'NotSupportedError'];
function markDefinitive(e) {
  if (e && typeof e === 'object' && DEFINITIVE_ERRORS.includes(e.name)) e.definitive = true;
  return e;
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
      finish(markDefinitive(e));
      return;
    }
    req.onupgradeneeded = () => upgrade(req.result);
    req.onsuccess = () => finish(null, req.result);
    req.onerror = () => finish(markDefinitive(req.error || new Error('IndexedDB open failed')));
    req.onblocked = () => finish(new Error('IndexedDB open blocked'));
  });
}

function indexedDbBackend(initialDb, { idb, name, timeoutMs } = {}) {
  let db = initialDb;
  let reopening = null;
  const drop = () => { try { db?.close(); } catch { /* ignore */ } db = null; };
  const watch = (d) => { d.onversionchange = () => { if (db === d) drop(); else { try { d.close(); } catch { /* ignore */ } } }; };
  watch(db);

  // After a versionchange (or a connection that was closed under us) the handle is reopened on demand.
  async function ensure() {
    if (db) return db;
    if (!reopening) {
      reopening = (async () => {
        try {
          if (!idb) throw new Error('no indexedDB');
          const d = await openIdb(idb, name, timeoutMs);
          watch(d);
          db = d;
          return d;
        } catch (e) {
          const err = new Error(MSG_RELOAD);
          err.reloadNeeded = true;
          err.cause = e;
          throw err;
        } finally { reopening = null; }
      })();
    }
    return reopening;
  }

  async function run(op) {
    const d = await ensure();
    try { return await op(d); } catch (e) {
      if (e && e.name === 'InvalidStateError') { // the connection was closed: reopen once and retry
        if (db === d) drop();
        return op(await ensure());
      }
      throw e;
    }
  }

  return {
    readState: async () => (await run((d) => idbRun(d, ['kv'], 'readonly', (kv) => kv.get('state')))) || null,
    writeState: (rec) => run((d) => idbRun(d, ['kv'], 'readwrite', (kv) => kv.put(rec, 'state'))),
    listBackups: async () => (await run((d) => idbRun(d, ['backups'], 'readonly', (b) => b.getAll()))).map(metaOf),
    writeBackup: (meta, json) => run((d) => idbRun(d, ['backups'], 'readwrite', (b) => b.put({ ...meta, json }))),
    readBackup: async (id) => (await run((d) => idbRun(d, ['backups'], 'readonly', (b) => b.get(id))))?.json ?? null,
    removeBackup: (id) => run((d) => idbRun(d, ['backups'], 'readwrite', (b) => b.delete(id))),
    wipe: () => run((d) => idbRun(d, ['kv', 'backups'], 'readwrite', (kv, b) => { b.clear(); return kv.clear(); })),
    close() { drop(); },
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

function makeStorage(kind, backend, {
  channel = null, now = () => new Date().toISOString(), degraded = false, fallbackReason = null,
} = {}) {
  // Remove the oldest backups until `op` succeeds (only when it fails for lack of space).
  // Automatic backups go first; safety copies are the last thing to be sacrificed.
  async function withQuotaRelief(op, keep) {
    for (;;) {
      try { return await op(); } catch (e) {
        if (!isQuotaError(e)) throw e;
        const list = (await backend.listBackups()).sort(newestFirst);
        if (list.length <= keep) throw e;
        const oldest = (arr) => arr[arr.length - 1];
        const victim = oldest(list.filter((b) => b.reason === 'auto')) || oldest(list);
        await backend.removeBackup(victim.id);
      }
    }
  }

  // Quotas are per reason (see BACKUP_QUOTAS); every other reason shares MAX_BACKUPS.
  async function prune() {
    const list = (await backend.listBackups()).sort(newestFirst);
    const seen = new Map();
    for (const b of list) {
      const group = Object.prototype.hasOwnProperty.call(BACKUP_QUOTAS, b.reason) ? b.reason : '*';
      const limit = group === '*' ? MAX_BACKUPS : BACKUP_QUOTAS[group];
      const n = (seen.get(group) || 0) + 1;
      seen.set(group, n);
      if (n > limit) await backend.removeBackup(b.id);
    }
  }

  async function storeBackup(json, reason, day) {
    const createdAt = now();
    const meta = { id: newBackupId(createdAt), createdAt, reason: String(reason || ''), size: json.length };
    if (day) meta.day = String(day);
    try {
      await withQuotaRelief(() => backend.writeBackup(meta, json), 0);
      await prune();
    } catch (e) { throw mapError(e); }
    return meta.id;
  }

  const api = {
    kind,
    /** True when IndexedDB could not be opened (transiently) and a fallback backend is in use. */
    degraded,
    fallbackReason,

    /** Parsed state object, or null when nothing is saved yet. Throws an Arabic Error if corrupt. */
    async load() {
      const rec = await backend.readState();
      if (!rec) return null;
      try { return JSON.parse(rec.json); } catch { throw corruptError(rec.json); }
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

    /**
     * Stores a snapshot copy (pruned per reason, see BACKUP_QUOTAS). Resolves with the backup id.
     * `opts.day` is the caller's local calendar day, kept so daily backups compare dates in one zone.
     */
    async saveBackup(state, reason = '', opts = {}) {
      return storeBackup(JSON.stringify(state), reason, opts && opts.day);
    },

    /** Like saveBackup but for text kept verbatim (e.g. a corrupt record that cannot be parsed). */
    async saveRawBackup(text, reason = '') {
      return storeBackup(String(text), reason);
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

    /** The stored text of a backup as is (also for raw backups that are not valid JSON). */
    async loadRawBackup(id) {
      const json = await backend.readBackup(id);
      return json === undefined ? null : json;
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
 * A transient IndexedDB failure (timeout, blocked, error) is retried `attempts` times; if it still
 * fails the fallback backend is used but marked `degraded` (with `fallbackReason`), because the
 * user's real data probably lives in IndexedDB and must not be diverged from or overwritten.
 * A definitive failure (no indexedDB, SecurityError...) falls back silently: no data can exist there.
 * `now` is injectable for tests.
 */
export async function openStorage({
  name = 'mizan',
  idb = safeGlobal('indexedDB'),
  ls = safeGlobal('localStorage'),
  timeoutMs = 10000,
  attempts = 3,
  now,
} = {}) {
  const opts = { channel: makeChannel(name), now };
  let degradedReason = null;
  if (idb && typeof idb.open === 'function') {
    for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
      try {
        const db = await openIdb(idb, name, timeoutMs);
        return makeStorage('indexeddb', indexedDbBackend(db, { idb, name, timeoutMs }), opts);
      } catch (e) {
        if (e && e.definitive) break; // retrying cannot help and no IndexedDB data can exist
        degradedReason = (e && e.message) || 'IndexedDB open failed';
      }
    }
    if (degradedReason) {
      opts.degraded = true;
      opts.fallbackReason = degradedReason;
    }
  }
  if (probeLocalStorage(ls)) return makeStorage('localstorage', localStorageBackend(ls, name), opts);
  return makeStorage('memory', memoryBackend(null), opts);
}

export const STORAGE_MESSAGES = { degraded: MSG_DEGRADED };
