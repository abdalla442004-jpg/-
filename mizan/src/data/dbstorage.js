// Storage adapter on top of the Claude artifact `db` capability (SPEC 14.2).
//
// The state is spread over small documents under `data/users/<uid>`:
//   profile                      -> { app, format, schemaVersion, meta, settings, budgets, savedAt, writer, docs }
//   accounts, categories, ...    -> { items, savedAt, writer }              (8 entity docs)
//   lists/tx/<YYYY-MM[_n]>       -> { month, items, savedAt, writer }       (transactions, one doc per month, chunked)
//   lists/backups/<id>           -> { kind: 'meta', ... } and <id>.<n> -> { kind: 'chunk', part, text }
// `profile.docs` maps every data doc id to the savedAt of its last write. The profile is written LAST, so a reader can
// tell a half-finished save of another device (a doc newer than the map) from a consistent state.
//
// Invariants: never write during load(), never from a snapshot callback, never write unchanged content, one write
// at a time (each awaited).

export const PROFILE_FORMAT = 1;
export const DOC_MAX_BYTES = 200000; // chunk threshold (the platform limit is 256 KiB per body)
export const LOAD_TIMEOUT_MS = 15000;
export const ENTITY_DOCS = ['accounts', 'categories', 'holdings', 'recurring', 'goals', 'debts', 'zakatRecords', 'snapshots'];
export const BACKUP_QUOTAS = { auto: 2, 'before-replace': 2, 'before-reset': 2, corrupt: 2 };
export const BACKUP_QUOTA_OTHER = 3;

const MSG = {
  quota: 'مساحة بيانات ميزان في Claude اتملت. امسح نسخ احتياطية قديمة أو نزّل نسخة من بياناتك وحاول مرة ثانية.',
  readOnly: 'صلاحية حفظ بياناتك في حسابك في Claude اتسحبت أو مش متاحة دلوقتي، فالتطبيق بيشتغل للقراءة بس. افتحه تاني من Claude وامنح الصلاحية.',
  unavailable: 'تعذّر الاتصال بحسابك في Claude دلوقتي. اتأكد من الإنترنت وهنحاول تاني.',
  rate: 'طلبات الحفظ كتير في وقت قصير. استنى شوية وهنحاول تاني.',
  tooBig: 'حجم جزء من بياناتك أكبر من الحد المسموح في Claude فتعذّر حفظه. نزّل نسخة احتياطية وامسح البيانات القديمة اللي مش محتاجها.',
  save: 'تعذّر حفظ البيانات في حسابك في Claude.',
  read: 'تعذّر قراءة بياناتك من حسابك في Claude.',
  timeout: 'فتح بياناتك من Claude أخد وقت أطول من اللازم. جرّب مرة ثانية.',
  cache: 'لسه مجاش رد من خادم Claude، فمش هنفترض إن مفيش بيانات محفوظة. جرّب مرة ثانية.',
  corrupt: 'البيانات المحفوظة في حسابك تالفة وتعذّرت قراءتها. استعد من نسخة احتياطية.',
};
export const DB_MESSAGES = MSG;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Maps a db error `{ code, message }` (or anything thrown) to an Arabic Error. `fallback` is the generic message. */
export function mapDbError(e, fallback = MSG.save) {
  if (e instanceof Error && e.arabic) return e;
  const code = e && typeof e === 'object' ? e.code : undefined;
  let message = fallback;
  const flags = {};
  if (code === 'quota_exceeded') { message = MSG.quota; flags.quota = true; }
  else if (code === 'revoked' || code === 'not_granted') { message = MSG.readOnly; flags.readOnly = true; }
  else if (code === 'resource_exhausted') { message = MSG.rate; flags.transient = true; }
  else if (code === 'unavailable') { message = MSG.unavailable; flags.transient = true; }
  else if (code === 'invalid_argument') { message = MSG.tooBig; flags.tooLarge = true; }
  else flags.transient = true;
  const err = new Error(message);
  Object.assign(err, flags, { arabic: true, code, cause: e });
  return err;
}

function transientError(message, cause) {
  return Object.assign(new Error(message), { arabic: true, transient: true, cause });
}

function corruptError(raw) {
  let rawJson = null;
  try { rawJson = typeof raw === 'string' ? raw : JSON.stringify(raw); } catch { /* keep null */ }
  return Object.assign(new Error(MSG.corrupt), { arabic: true, corrupt: true, rawJson });
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();
export const byteLength = (s) => encoder.encode(s).length;
const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const MONTH_RE = /^\d{4}-\d{2}/;
const monthOfTx = (tx) => (tx && typeof tx.date === 'string' && MONTH_RE.test(tx.date) ? tx.date.slice(0, 7) : 'unknown');

function txOrder(a, b) {
  if (a.date !== b.date) return String(a.date) < String(b.date) ? -1 : 1;
  const ca = String(a.createdAt || '');
  const cb = String(b.createdAt || '');
  return ca === cb ? 0 : ca < cb ? -1 : 1;
}

/** Groups transactions by month of `date`; items sorted by (date, createdAt) (stable). -> [{ month, items }] by month. */
export function splitTransactionsByMonth(transactions) {
  const byMonth = new Map();
  for (const tx of transactions || []) {
    const m = monthOfTx(tx);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(tx);
  }
  return [...byMonth.keys()].sort().map((month) => ({ month, items: byMonth.get(month).slice().sort(txOrder) }));
}

/**
 * Splits one month into docs whose serialized body stays within `maxBytes`.
 * -> [{ id: 'YYYY-MM' | 'YYYY-MM_2' | ..., month, items }]. A month that fits yields a single doc; an empty month none.
 */
export function chunkMonth(month, items, { maxBytes = DOC_MAX_BYTES, writer = '' } = {}) {
  if (!items.length) return [];
  const overhead = byteLength(JSON.stringify({ month, items: [], savedAt: '0000-00-00T00:00:00.000Z', writer: String(writer) })) + 64;
  const out = [];
  let current = [];
  let size = overhead;
  for (const item of items) {
    const bytes = byteLength(JSON.stringify(item)) + 1;
    if (current.length && size + bytes > maxBytes) {
      out.push(current);
      current = [];
      size = overhead;
    }
    current.push(item);
    size += bytes;
  }
  out.push(current);
  return out.map((chunk, i) => ({ id: i === 0 ? month : `${month}_${i + 1}`, month, items: chunk }));
}

/** Position of a tx doc id inside its month: 'YYYY-MM' -> 1, 'YYYY-MM_3' -> 3. */
function partOf(id) {
  const m = /_(\d+)$/.exec(id);
  return m ? Number(m[1]) : 1;
}
const txMonthOfDocId = (id) => id.replace(/_\d+$/, '');

/** Assembles the state object (top-level keys exactly as SPEC section 4). */
export function assembleState({ profile, entities = {}, txDocs = [] }) {
  const docs = txDocs.slice().sort((a, b) => {
    const ma = txMonthOfDocId(a.id);
    const mb = txMonthOfDocId(b.id);
    if (ma !== mb) return ma < mb ? -1 : 1;
    return partOf(a.id) - partOf(b.id);
  });
  const transactions = [];
  for (const d of docs) for (const item of d.items) transactions.push(item);
  return {
    schemaVersion: profile.schemaVersion,
    meta: profile.meta,
    settings: profile.settings,
    accounts: entities.accounts || [],
    categories: entities.categories || [],
    transactions,
    holdings: entities.holdings || [],
    budgets: profile.budgets,
    recurring: entities.recurring || [],
    goals: entities.goals || [],
    debts: entities.debts || [],
    zakatRecords: entities.zakatRecords || [],
    snapshots: entities.snapshots || [],
  };
}

/** UTF-8 bytes a UTF-16 unit adds inside a JSON string literal. */
function jsonCost(c) {
  if (c === 34 || c === 92) return 2;
  if (c < 0x20) return c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 2 : 6;
  if (c < 0x80) return 1;
  if (c < 0x800) return 2;
  return 3;
}

/**
 * Splits text into pieces whose JSON-string form stays within `maxBytes` (the platform limit is on serialized bytes,
 * and Arabic text takes 2 bytes per letter, quotes double). Never cuts a surrogate pair. Empty text -> [''].
 */
export function splitText(text, maxBytes = DOC_MAX_BYTES - 200) {
  const pieces = [];
  let start = 0;
  let size = 0;
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < text.length
      && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff;
    const cost = pair ? 4 : jsonCost(c);
    if (size + cost > maxBytes && i > start) {
      pieces.push(text.slice(start, i));
      start = i;
      size = 0;
    }
    size += cost;
    i += pair ? 2 : 1;
  }
  pieces.push(text.slice(start));
  return pieces;
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function newBackupId(createdAt, deviceId) {
  const time = Date.parse(createdAt);
  const rand = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `b${(Number.isNaN(time) ? Date.now() : time).toString(36)}${rand}${String(deviceId || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 4)}`;
}

function newestFirst(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * openDbStorage({ db, uid, deviceId, now, chunkBytes, loadTimeoutMs, retryDelayMs, loadTries, debounceMs }) -> Promise<Storage>
 * Resolves at once (nothing is read here). The tuning options exist for tests.
 */
export async function openDbStorage({
  db, uid, deviceId = 'dev', now = () => new Date().toISOString(),
  chunkBytes = DOC_MAX_BYTES, loadTimeoutMs = LOAD_TIMEOUT_MS, retryDelayMs = 400, loadTries = 5, debounceMs = 300,
} = {}) {
  if (!db || typeof db.doc !== 'function') throw new TypeError('openDbStorage: db is required');
  if (!uid) throw new TypeError('openDbStorage: uid is required');
  const P = `data/users/${uid}`;
  const profileRef = db.doc(`${P}/profile`);
  const txCollection = db.collection(`${P}/lists/tx`);
  const backupCollection = db.collection(`${P}/lists/backups`);
  const writer = String(deviceId);

  // What this adapter last loaded or wrote. `known === null` means "no baseline yet" (nothing loaded or saved).
  let known = null; // { docs: Map(id -> savedAt), json: Map(id -> content json), profileSig }
  let knownSavedAt; // undefined = never seen; null = nothing stored; string = profile.savedAt we loaded/wrote
  let saveChain = Promise.resolve();

  const entityRef = (name) => db.doc(`${P}/${name}`);
  const pathOfDoc = (id) => (id.startsWith('tx:') ? `${P}/lists/tx/${id.slice(3)}` : `${P}/${id}`);

  // ----- reading -------------------------------------------------------------

  const readCall = async (fn) => {
    try { return await fn(); } catch (e) { throw mapDbError(e, MSG.read); }
  };

  function checkProfile(data) {
    const ok = isObj(data) && data.app === 'mizan' && data.format === PROFILE_FORMAT && Number.isFinite(data.schemaVersion)
      && isObj(data.meta) && isObj(data.settings) && isObj(data.budgets) && typeof data.savedAt === 'string'
      && (data.docs === undefined || isObj(data.docs));
    if (!ok) throw corruptError(data);
    return { ...clone(data), docs: data.docs ? clone(data.docs) : {} };
  }

  function checkItems(data) {
    if (!isObj(data) || !Array.isArray(data.items) || data.items.some((x) => !isObj(x))) throw corruptError(data);
    return clone(data);
  }

  /** One pass: profile, entity docs, tx collection. -> { empty: true } | { profile, docs: Map(id -> { body, savedAt }), sawCache } */
  async function readOnce() {
    const pSnap = await readCall(() => profileRef.get());
    if (!pSnap.exists) {
      if (pSnap.metadata && pSnap.metadata.fromCache) throw transientError(MSG.cache);
      return { empty: true };
    }
    const profile = checkProfile(pSnap.data());
    const [entitySnaps, txSnap] = await Promise.all([
      Promise.all(ENTITY_DOCS.map((n) => readCall(() => entityRef(n).get()))),
      readCall(() => txCollection.get()),
    ]);
    let sawCache = !!(pSnap.metadata && pSnap.metadata.fromCache) || !!(txSnap.metadata && txSnap.metadata.fromCache);
    const docs = new Map();
    entitySnaps.forEach((s, i) => {
      if (s.metadata && s.metadata.fromCache) sawCache = true;
      if (s.exists) docs.set(ENTITY_DOCS[i], checkItems(s.data()));
    });
    for (const s of txSnap.docs) {
      if (s.exists) docs.set(`tx:${s.id}`, checkItems(s.data()));
    }
    return { profile, docs, sawCache };
  }

  /** Doc ids on which the profile map and what was read disagree (either direction). */
  function inconsistencies({ profile, docs }) {
    const bad = [];
    const ids = new Set([...Object.keys(profile.docs), ...docs.keys()]);
    for (const id of ids) {
      const want = profile.docs[id];
      const got = docs.get(id);
      if (want === undefined || got === undefined || got.savedAt !== want) bad.push(id);
    }
    return bad;
  }

  async function loadInner(isCancelled) {
    let pass;
    for (let attempt = 1; attempt <= loadTries; attempt += 1) {
      pass = await readOnce();
      if (pass.empty) break;
      if (!inconsistencies(pass).length) break;
      if (attempt < loadTries) await sleep(retryDelayMs);
      if (isCancelled()) return undefined;
    }
    if (isCancelled()) return undefined;
    if (pass.empty) {
      known = { docs: new Map(), json: new Map(), profileSig: null };
      knownSavedAt = null;
      return null;
    }
    const { profile, docs } = pass;
    const bad = inconsistencies(pass);
    // docs the profile lists but that read as missing, while the answer may come from a cache: do not invent an empty list
    if (pass.sawCache && bad.some((id) => profile.docs[id] !== undefined && !docs.has(id))) throw transientError(MSG.cache);
    // use what was read, but only docs the profile knows (anything else is an unfinished write or an orphan)
    const used = new Map([...docs].filter(([id]) => profile.docs[id] !== undefined));
    const entities = {};
    for (const name of ENTITY_DOCS) entities[name] = used.has(name) ? used.get(name).items : [];
    const txDocs = [...used].filter(([id]) => id.startsWith('tx:')).map(([id, body]) => ({ id: id.slice(3), items: body.items }));
    const state = assembleState({ profile, entities, txDocs });
    const json = new Map();
    const map = new Map();
    for (const [id, body] of used) { json.set(id, JSON.stringify(body.items)); map.set(id, profile.docs[id]); }
    known = { docs: map, json, profileSig: profileSig(profile, map) };
    knownSavedAt = profile.savedAt;
    return state;
  }

  function profileSig(p, docsMap) {
    return JSON.stringify([p.schemaVersion, p.meta, p.settings, p.budgets, [...docsMap].sort((a, b) => (a[0] < b[0] ? -1 : 1))]);
  }

  // ----- writing -------------------------------------------------------------

  /** Everything the state needs as docs: Map(id -> { items, json, month? }). Empty lists need no doc. */
  function planDocs(state) {
    const plan = new Map();
    for (const name of ENTITY_DOCS) {
      const items = Array.isArray(state[name]) ? state[name] : [];
      if (items.length) plan.set(name, { items, json: JSON.stringify(items) });
    }
    for (const { month, items } of splitTransactionsByMonth(state.transactions)) {
      for (const chunk of chunkMonth(month, items, { maxBytes: chunkBytes, writer })) {
        plan.set(`tx:${chunk.id}`, { items: chunk.items, json: JSON.stringify(chunk.items), month: chunk.month });
      }
    }
    return plan;
  }

  async function baselineFromRemote() {
    const snap = await readCall(() => profileRef.get());
    if (!snap.exists) {
      if (snap.metadata && snap.metadata.fromCache) throw transientError(MSG.cache);
      return { docs: new Map(), json: new Map(), profileSig: null, savedAt: null };
    }
    const data = snap.data();
    const docs = new Map(isObj(data) && isObj(data.docs) ? Object.entries(data.docs) : []);
    return { docs, json: new Map(), profileSig: null, savedAt: isObj(data) ? data.savedAt || null : null };
  }

  function nextSavedAt() {
    let at = String(now());
    const prev = knownSavedAt;
    if (typeof prev === 'string' && at <= prev) {
      const t = Date.parse(prev);
      at = Number.isNaN(t) ? `${prev}~` : new Date(t + 1).toISOString();
    }
    return at;
  }

  async function saveInner(state) {
    if (!known) {
      const base = await baselineFromRemote();
      known = base;
      if (knownSavedAt === undefined) knownSavedAt = base.savedAt;
    }
    const plan = planDocs(state);
    const savedAt = nextSavedAt();
    const changed = [...plan].filter(([id, d]) => known.json.get(id) !== d.json);
    const removed = [...known.docs.keys()].filter((id) => !plan.has(id));

    const sigNow = (docsMap) => profileSig({ schemaVersion: state.schemaVersion, meta: state.meta, settings: state.settings, budgets: state.budgets }, docsMap);
    if (!changed.length && !removed.length && known.profileSig === sigNow(known.docs)) return knownSavedAt || savedAt;

    for (const [id, d] of changed) {
      const body = id.startsWith('tx:')
        ? { month: d.month, items: d.items, savedAt, writer }
        : { items: d.items, savedAt, writer };
      await pathSet(pathOfDoc(id), body);
      known.docs.set(id, savedAt);
      known.json.set(id, d.json);
    }
    for (const id of removed) {
      await pathDelete(pathOfDoc(id));
      known.docs.delete(id);
      known.json.delete(id);
    }
    const docsObj = Object.fromEntries([...known.docs].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    const profile = {
      app: 'mizan', format: PROFILE_FORMAT, schemaVersion: state.schemaVersion,
      meta: state.meta, settings: state.settings, budgets: state.budgets, savedAt, writer, docs: docsObj,
    };
    const before = knownSavedAt;
    knownSavedAt = savedAt; // set first: our own confirmed snapshot may arrive before the write promise resolves
    try { await pathSet(`${P}/profile`, profile); } catch (e) { knownSavedAt = before; throw e; }
    known.profileSig = sigNow(known.docs);
    return savedAt;
  }

  const pathSet = (path, body) => db.doc(path).set(JSON.parse(JSON.stringify(body)));
  const pathDelete = (path) => db.doc(path).delete();

  // ----- backups ---------------------------------------------------------------

  const backupMetaPath = (id) => `${P}/lists/backups/${id}`;

  async function listMetas() {
    const snap = await backupCollection.where('kind', '==', 'meta').get();
    return snap.docs.filter((d) => d.exists).map((d) => {
      const m = d.data();
      const meta = { id: d.id, createdAt: String(m.createdAt || ''), reason: String(m.reason || ''), size: Number(m.size) || 0 };
      if (m.day) meta.day = String(m.day);
      meta.chunks = Number.isInteger(m.chunks) ? m.chunks : 0;
      return meta;
    });
  }

  async function removeBackupDocs(id, chunks) {
    await db.doc(backupMetaPath(id)).delete(); // meta first: a listed backup is always complete
    for (let i = 0; i < chunks; i += 1) await db.doc(`${backupMetaPath(id)}.${i}`).delete();
  }

  async function pruneBackups(reason) {
    const group = Object.prototype.hasOwnProperty.call(BACKUP_QUOTAS, reason) ? reason : null;
    const limit = group ? BACKUP_QUOTAS[group] : BACKUP_QUOTA_OTHER;
    const list = (await listMetas())
      .filter((m) => (group ? m.reason === group : !Object.prototype.hasOwnProperty.call(BACKUP_QUOTAS, m.reason)))
      .sort(newestFirst);
    for (const old of list.slice(limit)) await removeBackupDocs(old.id, old.chunks);
  }

  async function storeBackup(text, reason, day) {
    const createdAt = String(now());
    const id = newBackupId(createdAt, writer);
    const pieces = splitText(text);
    const meta = { kind: 'meta', createdAt, reason: String(reason || ''), size: text.length, chunks: pieces.length };
    if (day) meta.day = String(day);
    try {
      for (let i = 0; i < pieces.length; i += 1) await pathSet(`${backupMetaPath(id)}.${i}`, { kind: 'chunk', part: i, text: pieces[i] });
      await pathSet(backupMetaPath(id), meta); // meta last
      await pruneBackups(meta.reason);
    } catch (e) { throw mapDbError(e, MSG.save); }
    return id;
  }

  async function readBackupText(id) {
    const metaSnap = await readCall(() => db.doc(backupMetaPath(id)).get());
    if (!metaSnap.exists) return null;
    const chunks = metaSnap.data().chunks;
    if (!Number.isInteger(chunks) || chunks < 1) return null;
    const parts = await Promise.all(Array.from({ length: chunks }, (_, i) => readCall(() => db.doc(`${backupMetaPath(id)}.${i}`).get())));
    let text = '';
    for (const s of parts) {
      if (!s.exists || typeof s.data().text !== 'string') return null;
      text += s.data().text;
    }
    return text;
  }

  // ----- external saves --------------------------------------------------------

  function watchProfile(fn) {
    let timer = null;
    let latest = null;
    let disposed = false;
    const fire = () => {
      timer = null;
      if (disposed || latest === null || latest === knownSavedAt) return;
      fn({ savedAt: latest });
    };
    const unsubscribe = profileRef.onSnapshot((snap) => {
      if (disposed || !snap.metadata || snap.metadata.hasPendingWrites) return;
      const data = snap.exists ? snap.data() : null;
      const savedAt = data && typeof data.savedAt === 'string' ? data.savedAt : null;
      if (knownSavedAt === undefined) { knownSavedAt = savedAt; return; } // first sight: this is the baseline
      if (savedAt === null || savedAt === knownSavedAt) return; // own echo, or nothing stored
      latest = savedAt;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(fire, debounceMs);
      if (typeof timer.unref === 'function') timer.unref();
    }, () => { /* listener errors are not actionable: the next save compares lastSavedAt anyway */ });
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      try { unsubscribe(); } catch { /* ignore */ }
    };
  }

  // ----- the Storage interface -------------------------------------------------

  return {
    kind: 'claude',
    degraded: false,
    fallbackReason: null,

    /** State object, or null when the server says nothing is stored. Throws transient / corrupt errors (never writes). */
    async load() {
      let cancelled = false;
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { cancelled = true; reject(transientError(MSG.timeout)); }, loadTimeoutMs);
      });
      try {
        return await Promise.race([loadInner(() => cancelled), timeout]);
      } finally { clearTimeout(timer); }
    },

    /** One profile get. null when no profile exists. */
    async lastSavedAt() {
      const snap = await readCall(() => profileRef.get());
      if (!snap.exists) {
        if (snap.metadata && snap.metadata.fromCache) throw transientError(MSG.cache);
        return null;
      }
      const at = snap.data().savedAt;
      return typeof at === 'string' ? at : null;
    },

    /** Writes only changed docs, profile last. Resolves with savedAt. */
    save(state) {
      const run = async () => {
        try { return await saveInner(state); } catch (e) { throw mapDbError(e, MSG.save); }
      };
      const p = saveChain.then(run, run);
      saveChain = p.then(() => undefined, () => undefined);
      return p;
    },

    async saveBackup(state, reason = '', opts = {}) { return storeBackup(JSON.stringify(state), reason, opts && opts.day); },
    async saveRawBackup(text, reason = '') { return storeBackup(String(text), reason); },

    async listBackups() {
      try {
        return (await listMetas()).map(({ chunks, ...m }) => m).sort(newestFirst);
      } catch (e) { throw mapDbError(e, MSG.read); }
    },

    async loadBackup(id) {
      const text = await readBackupText(id);
      if (text === null) return null;
      try { return JSON.parse(text); } catch { return null; }
    },

    async loadRawBackup(id) { return readBackupText(id); },

    async deleteBackup(id) {
      try {
        const snap = await db.doc(backupMetaPath(id)).get();
        if (!snap.exists) return;
        await removeBackupDocs(id, snap.data().chunks || 0);
      } catch (e) { throw mapDbError(e, MSG.save); }
    },

    /** Deletes everything of this uid: profile, entity docs, tx docs, backups. The profile goes first. */
    async clear() {
      try {
        await profileRef.delete();
        for (const name of ENTITY_DOCS) await entityRef(name).delete();
        for (const col of [txCollection, backupCollection]) {
          const snap = await col.get();
          for (const d of snap.docs) await col.doc(d.id).delete();
        }
        known = { docs: new Map(), json: new Map(), profileSig: null };
        knownSavedAt = null;
      } catch (e) { throw mapDbError(e, MSG.save); }
    },

    async requestPersistence() { return true; },

    onExternalSave(fn) { return watchProfile(fn); },
  };
}
