// FROZEN COPY of src/data/dbstorage.js as published in the build of 2026-12-09 (data schema 1). Do not edit:
// tests/unit/dbstorage-upgrade.test.js uses it as the code of a user's existing app (and of an old tab left open).
// state-v1.json next to it was produced by that build's own demo data and reducer.
//
// Storage adapter on top of the Claude artifact `db` capability (SPEC 14.2, layout format 2).
//
// Layout (all paths under P = 'data/users/<uid>'):
//   profile               { app: 'mizan', format: 2, schemaVersion, meta, settings, savedAt, writer, session, docs }
//   lists/data/<doc id>   { part, items, savedAt, writer } (+ month for transaction parts)
//   lists/backups/<id>    { kind: 'meta', createdAt, reason, size, day?, chunks }, or { kind: 'pending', ... } while it is
//                         written or deleted; chunks <id>.0, <id>.1, ... -> { kind: 'chunk', part, text }
// The state is cut into parts of at most DOC_MAX_BYTES: each of the 8 entity lists ('accounts', 'accounts_2', ...),
// 'budgets' (items { key, amounts }) and the transactions of each month ('tx:2026-12', 'tx:2026-12_2', ...).
// `profile.docs` maps every part to the id of the doc holding its current version.
//
// Saving is copy-on-write. Each changed part is written under a NEW doc id (a doc that a profile points to is never
// overwritten). Then the adapter checks that the stored profile is still the one it started from, and writes the
// profile. That single write switches readers to the new version: readers never see a mix of two saves, and a save
// that stops part-way leaves the previous state intact. The profile is then read back; if another device's profile
// replaced ours, the save reports a conflict. Versions that no profile points to are deleted later, after a grace
// period (garbage collection), so a reader or a concurrent writer that still uses them is not disturbed.
//
// Invariants: never write during load(), from a snapshot callback, or with unchanged content; one write at a time
// (each awaited); every db call is time-boxed.

export const PROFILE_FORMAT = 2;
export const DOC_MAX_BYTES = 200000; // part size threshold
export const BODY_LIMIT_BYTES = 256 * 1024; // the platform limit per document body
export const LOAD_TIMEOUT_MS = 15000;
export const OP_TIMEOUT_MS = 15000; // every other db call
export const ENTITY_DOCS = ['accounts', 'categories', 'holdings', 'recurring', 'goals', 'debts', 'zakatRecords', 'snapshots'];
export const BACKUP_QUOTAS = { auto: 2, 'before-replace': 2, 'before-reset': 2, corrupt: 2 };
export const BACKUP_QUOTA_OTHER = 3;
export const GC_GRACE_MS = 10 * 60 * 1000; // unreferenced docs seen at load are deleted this long after
export const OWN_GC_GRACE_MS = 60 * 1000; // versions replaced by our own commit are deleted this long after
export const MAX_SAVE_MS = 5 * 60 * 1000; // a save whose new docs are older than this does not commit
const GC_BATCH = 8; // deletions per garbage collection pass
const PENDING_BACKUP_GRACE_MS = 24 * 3600 * 1000; // another device's unfinished backup is removed after a day
const PART_OVERHEAD = 512; // bytes reserved for a part's fields besides `items` (writer ids are cut to 64 chars)
const MAX_RELIEF_ROUNDS = 12;

const MSG = {
  quota: 'مساحة بيانات ميزان في Claude اتملت. امسح نسخ احتياطية قديمة أو نزّل نسخة من بياناتك وحاول مرة ثانية.',
  readOnly: 'صلاحية حفظ بياناتك في حسابك في Claude اتسحبت أو مش متاحة دلوقتي، فالتطبيق بيشتغل للقراءة بس. افتحه تاني من Claude وامنح الصلاحية.',
  session: 'جلستك في Claude انتهت، فمش هنقدر نحفظ دلوقتي. افتح ميزان تاني من Claude.',
  unavailable: 'تعذّر الاتصال بحسابك في Claude دلوقتي. اتأكد من الإنترنت وهنحاول تاني.',
  rate: 'طلبات الحفظ كتير في وقت قصير. استنى شوية وهنحاول تاني.',
  tooBig: 'حجم جزء من بياناتك أكبر من الحد المسموح في Claude فتعذّر حفظه. نزّل نسخة احتياطية وامسح البيانات القديمة اللي مش محتاجها.',
  itemTooBig: 'فيه عنصر واحد في بياناتك أكبر من الحد المسموح في Claude (غالبًا ملاحظة طويلة جدًا أو سجل أسعار كبير)، فمحفظناش التعديلات. اختصره أو امسحه وهنحفظ تاني.',
  save: 'تعذّر حفظ البيانات في حسابك في Claude.',
  read: 'تعذّر قراءة بياناتك من حسابك في Claude.',
  timeout: 'فتح بياناتك من Claude أخد وقت أطول من اللازم. جرّب مرة ثانية.',
  slow: 'Claude مردّش في الوقت المناسب، فالعملية متمّتش. هنحاول تاني.',
  cache: 'لسه مجاش رد من خادم Claude، فمش هنفترض إن مفيش بيانات محفوظة. جرّب مرة ثانية.',
  unverified: 'تعذّر التأكد من آخر نسخة محفوظة في حسابك على Claude، فمحفظناش دلوقتي. هنحاول تاني.',
  conflict: 'اتحفظت تعديلات من جهاز أو نافذة تانية في نفس الوقت، فمحفظناش تعديلك عشان منكتبش فوقها. أعد تحميل الصفحة.',
  corrupt: 'البيانات المحفوظة في حسابك تالفة وتعذّرت قراءتها. استعد من نسخة احتياطية.',
  setup: 'تعذّر فتح مخزن بياناتك في Claude (بيانات الحساب ناقصة أو غير صالحة)، فهنحفظ على الجهاز ده بس.',
};
export const DB_MESSAGES = MSG;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

const SIZE_HINT = /size|large|big|bytes|kib|limit|exceed/i;

/** Maps a db error `{ code, message }` (or anything thrown) to an Arabic Error with flags. `fallback` is the generic message. */
export function mapDbError(e, fallback = MSG.save) {
  if (e instanceof Error && e.arabic) return e;
  const code = e && typeof e === 'object' ? e.code : undefined;
  const text = e && typeof e === 'object' && typeof e.message === 'string' ? e.message : '';
  let message = fallback;
  const flags = {};
  switch (code) {
    case 'quota_exceeded': message = MSG.quota; flags.quota = true; break;
    case 'revoked': case 'not_granted': case 'permission_denied': case 'unauthenticated':
      message = MSG.readOnly; flags.readOnly = true; break;
    case 'session_expired': message = MSG.session; flags.readOnly = true; flags.sessionExpired = true; break;
    case 'resource_exhausted': case 'rate_limited': message = MSG.rate; flags.transient = true; break;
    case 'unavailable': case 'deadline_exceeded': message = MSG.unavailable; flags.transient = true; break;
    case 'invalid_argument':
      if (SIZE_HINT.test(text)) { message = MSG.tooBig; flags.tooLarge = true; } else flags.invalid = true;
      break;
    default: flags.transient = true;
  }
  const err = new Error(message);
  Object.assign(err, flags, { arabic: true, code, cause: e });
  return err;
}

const arabicError = (message, flags) => Object.assign(new Error(message), { arabic: true }, flags);
const transientError = (message, cause) => arabicError(message, { transient: true, cause });
const conflictError = () => arabicError(MSG.conflict, { conflict: true });

function corruptError(raw) {
  let rawJson = null;
  try { rawJson = typeof raw === 'string' ? raw : JSON.stringify(raw); } catch { /* keep null */ }
  return arabicError(MSG.corrupt, { corrupt: true, rawJson });
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();
export const byteLength = (s) => encoder.encode(s).length;
const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const noop = () => {};
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const SEGMENT_RE = /^[A-Za-z0-9_\-.~:@+]+$/;
/** True for a string usable as one db path segment. */
const validSegment = (s) => typeof s === 'string' && s.length > 0 && s.length <= 512 && SEGMENT_RE.test(s) && s !== '.' && s !== '..';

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
 * Cuts a list into parts whose serialized body stays within `maxBytes` (`overhead` is kept for the other fields).
 * -> [{ id: base | base_2 | ..., items, json }] where json === JSON.stringify(items). An empty list yields none.
 * A single item is never split: it gets a part of its own.
 */
export function chunkItems(base, items, { maxBytes = DOC_MAX_BYTES, overhead = PART_OVERHEAD } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const chunks = [];
  let current = { items: [], texts: [] };
  let size = overhead;
  for (const item of list) {
    const s = JSON.stringify(item);
    const text = s === undefined ? 'null' : s;
    const bytes = byteLength(text) + 1;
    if (current.items.length && size + bytes > maxBytes) {
      chunks.push(current);
      current = { items: [], texts: [] };
      size = overhead;
    }
    current.items.push(item);
    current.texts.push(text);
    size += bytes;
  }
  chunks.push(current);
  return chunks.map((c, i) => ({ id: i === 0 ? base : `${base}_${i + 1}`, items: c.items, json: `[${c.texts.join(',')}]` }));
}

/** One month cut into parts: ids 'YYYY-MM', 'YYYY-MM_2', ... -> [{ id, month, items }]. */
export function chunkMonth(month, items, { maxBytes = DOC_MAX_BYTES } = {}) {
  return chunkItems(month, items, { maxBytes }).map(({ id, items: list }) => ({ id, month, items: list }));
}

/** 'accounts_3' -> { base: 'accounts', n: 3 }; 'tx:2026-12' -> { base: 'tx:2026-12', n: 1 }. */
function splitPartId(id) {
  const m = /_(\d+)$/.exec(id);
  return m ? { base: id.slice(0, m.index), n: Number(m[1]) } : { base: id, n: 1 };
}

function validPart(part) {
  if (typeof part !== 'string') return false;
  const { base, n } = splitPartId(part);
  if (!Number.isInteger(n) || n < 1) return false;
  return ENTITY_DOCS.includes(base) || base === 'budgets' || /^tx:(\d{4}-\d{2}|unknown)$/.test(base);
}

const budgetItems = (budgets) => (isObj(budgets) ? Object.keys(budgets).map((key) => ({ key, amounts: budgets[key] })) : []);

/**
 * Builds the state object (top-level keys exactly as SPEC section 4) from the profile and the items of every part
 * (a Map or object: part id -> items). Parts of one list are joined in order (_2 before _10).
 */
export function assembleState({ profile, parts }) {
  const groups = new Map(); // base -> [{ n, items }]
  for (const [id, items] of parts instanceof Map ? parts : Object.entries(parts || {})) {
    const { base, n } = splitPartId(id);
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push({ n, items });
  }
  const list = (base) => (groups.get(base) || []).sort((a, b) => a.n - b.n).flatMap((g) => g.items);
  const months = [...groups.keys()].filter((b) => b.startsWith('tx:')).sort();
  const budgets = {};
  for (const item of list('budgets')) budgets[item.key] = item.amounts;
  return {
    schemaVersion: profile.schemaVersion,
    meta: profile.meta,
    settings: profile.settings,
    accounts: list('accounts'),
    categories: list('categories'),
    transactions: months.flatMap((b) => list(b)),
    holdings: list('holdings'),
    budgets,
    recurring: list('recurring'),
    goals: list('goals'),
    debts: list('debts'),
    zakatRecords: list('zakatRecords'),
    snapshots: list('snapshots'),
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

/** Identity of a stored profile: savedAt + the session that wrote it ('none' when missing). */
function profileKey(data) {
  if (data === null || data === undefined) return 'none';
  if (isObj(data) && typeof data.savedAt === 'string') return `${data.savedAt}|${typeof data.session === 'string' ? data.session : ''}`;
  try { return `raw:${JSON.stringify(data)}`; } catch { return 'raw:?'; }
}

const coreOf = (x) => JSON.stringify([x.schemaVersion, x.meta, x.settings]);
const sortedObject = (map) => Object.fromEntries([...map].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
const plain = (body) => JSON.parse(JSON.stringify(body));
/** A snapshot the server confirmed (anything else may come from a local cache). */
const confirmed = (snap) => !!(snap && snap.metadata && snap.metadata.fromCache === false);

function newSession() {
  const bytes = new Uint8Array(5);
  try { globalThis.crypto.getRandomValues(bytes); } catch {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('');
}

function newBackupId(createdAt, deviceId) {
  const time = Date.parse(createdAt);
  const rand = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `b${(Number.isNaN(time) ? Date.now() : time).toString(36)}${rand}${String(deviceId || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 4)}`;
}

function newestFirst(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function timeLimit(promise, ms, makeError) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(makeError()), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

async function inBatches(list, size, fn) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(...await Promise.all(list.slice(i, i + size).map(fn)));
  return out;
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

/**
 * openDbStorage({ db, uid, deviceId, now, ...tuning }) -> Promise<Storage> (kind 'claude', SPEC 8 interface).
 * Resolves at once (nothing is read here); rejects with an Arabic `{ setup: true }` error for a missing db or a uid that
 * is not a single path segment. Tuning options exist for tests: clock (ms, for ages), chunkBytes, loadTimeoutMs,
 * opTimeoutMs, retryDelayMs, loadTries, debounceMs, gcGraceMs, ownGcGraceMs, maxSaveMs, settleMs.
 */
export async function openDbStorage({
  db, uid, deviceId = 'dev', now = () => new Date().toISOString(), clock = () => Date.now(),
  chunkBytes = DOC_MAX_BYTES, loadTimeoutMs = LOAD_TIMEOUT_MS, opTimeoutMs = OP_TIMEOUT_MS,
  retryDelayMs = 400, loadTries = 5, debounceMs = 300,
  gcGraceMs = GC_GRACE_MS, ownGcGraceMs = OWN_GC_GRACE_MS, maxSaveMs = MAX_SAVE_MS, settleMs,
} = {}) {
  if (!db || typeof db.doc !== 'function' || typeof db.collection !== 'function') throw arabicError(MSG.setup, { setup: true });
  const userId = typeof uid === 'number' ? String(uid) : uid;
  if (!validSegment(userId)) throw arabicError(MSG.setup, { setup: true, invalidUid: true });

  const P = `data/users/${userId}`;
  const writer = String(deviceId).slice(0, 64);
  const session = newSession();
  const profileRef = db.doc(`${P}/profile`);
  const dataCol = db.collection(`${P}/lists/data`);
  const backupCol = db.collection(`${P}/lists/backups`);
  const dataRef = (id) => db.doc(`${P}/lists/data/${id}`);
  const backupRef = (id) => db.doc(`${P}/lists/backups/${id}`);

  // The stored profile as of our last load or commit: { key, savedAt, docs: Map(part -> doc id),
  // json: Map(part -> items json), core }. null = no baseline yet.
  let base = null;
  let maybeCommitted = null; // a commit whose outcome is unknown (its acknowledgement and read-back both failed)
  let lastWritten = null; // savedAt of our last profile write attempt
  let seq = 0;
  const garbage = new Map(); // doc id -> { since, grace }: unreferenced versions waiting for deletion
  const drafts = new Map(); // doc id -> { part, json, writtenAt }: written by a save that did not commit (reusable)
  let saveChain = Promise.resolve(); // saves, clear() and garbage collection, one at a time
  let backupChain = Promise.resolve(); // backup writes and deletions, one at a time
  let backupGcDone = false;

  const emptyBase = () => ({ key: 'none', savedAt: null, docs: new Map(), json: new Map(), core: null });
  const physicalId = (part, token) => `${part.replace(/:/g, '-')}.${token}`;

  function enqueue(task) {
    const p = saveChain.then(task, task);
    saveChain = p.then(noop, noop);
    return p;
  }

  function withBackupLock(task) {
    const p = backupChain.then(task, task);
    backupChain = p.then(noop, noop);
    return p;
  }

  /** One db call with a time limit; rejections become Arabic errors. */
  async function call(fn, fallback = MSG.save) {
    try {
      return await timeLimit(Promise.resolve().then(fn), opTimeoutMs, () => transientError(MSG.slow));
    } catch (e) { throw mapDbError(e, fallback); }
  }
  const read = (fn) => call(fn, MSG.read);

  // ----- reading -------------------------------------------------------------

  function checkProfile(data) {
    const ok = isObj(data) && data.app === 'mizan' && data.format === PROFILE_FORMAT && Number.isFinite(data.schemaVersion)
      && isObj(data.meta) && isObj(data.settings) && typeof data.savedAt === 'string' && isObj(data.docs)
      && Object.entries(data.docs).every(([part, id]) => validPart(part) && validSegment(id));
    if (!ok) throw corruptError(data);
    return clone(data);
  }

  function checkPart(part, body) {
    const ok = isObj(body) && Array.isArray(body.items) && body.items.every(isObj)
      && (body.part === undefined || body.part === part)
      && (splitPartId(part).base !== 'budgets' || body.items.every((x) => typeof x.key === 'string'));
    if (!ok) throw corruptError(body);
    return clone(body.items);
  }

  /** One pass: the profile, then every data doc. -> { empty: true } | { profile, parts, missing, cache, listed } */
  async function readOnce() {
    const pSnap = await read(() => profileRef.get());
    if (!pSnap.exists) {
      if (confirmed(pSnap)) return { empty: true };
      throw transientError(MSG.cache); // never report "nothing stored" unless the server said so
    }
    const profile = checkProfile(pSnap.data());
    const qSnap = await read(() => dataCol.get());
    let cache = !confirmed(pSnap) || !confirmed(qSnap);
    const found = new Map();
    for (const d of qSnap.docs || []) if (d.exists) found.set(d.id, d);
    const listed = [...found.keys()];
    // a doc the listing lacks may still exist (listing limits): ask for it directly
    const lacking = Object.values(profile.docs).filter((id) => !found.has(id));
    const direct = await inBatches(lacking, 8, (id) => read(() => dataRef(id).get()));
    direct.forEach((s, i) => {
      if (!confirmed(s)) cache = true;
      if (s.exists) found.set(lacking[i], s);
    });
    const parts = new Map();
    const missing = [];
    for (const [part, id] of Object.entries(profile.docs)) { // only what the profile lists is read or checked
      const snap = found.get(id);
      if (snap) parts.set(part, checkPart(part, snap.data()));
      else missing.push(part);
    }
    return { profile, parts, missing, cache, listed };
  }

  /** Remembers which listed docs no profile points to (deleted after gcGraceMs, if still unreferenced then). */
  function observe(listed, docs) {
    const inUse = new Set(docs.values());
    const present = new Set(listed);
    const t = clock();
    for (const id of [...garbage.keys()]) if (!present.has(id) || inUse.has(id)) garbage.delete(id);
    for (const id of [...drafts.keys()]) if (!present.has(id) || inUse.has(id)) drafts.delete(id);
    for (const id of listed) {
      if (!inUse.has(id) && !drafts.has(id) && !garbage.has(id)) garbage.set(id, { since: t, grace: gcGraceMs });
    }
  }

  function adoptLoaded(pass) {
    maybeCommitted = null;
    if (!pass) { base = emptyBase(); return; }
    const docs = new Map(Object.entries(pass.profile.docs));
    const json = new Map([...pass.parts].map(([part, items]) => [part, JSON.stringify(items)]));
    base = { key: profileKey(pass.profile), savedAt: pass.profile.savedAt, docs, json, core: coreOf(pass.profile) };
    observe(pass.listed, docs);
  }

  async function loadInner(isCancelled) {
    for (let attempt = 1; ; attempt += 1) {
      const pass = await readOnce();
      if (isCancelled()) return undefined;
      if (pass.empty) { adoptLoaded(null); return null; }
      if (!pass.missing.length) {
        adoptLoaded(pass);
        return assembleState({ profile: pass.profile, parts: pass.parts });
      }
      // the profile points to docs we cannot see: a profile read before a newer commit, or a stale cache
      if (attempt >= loadTries) {
        if (pass.cache) throw transientError(MSG.cache);
        throw corruptError({ profile: pass.profile, missing: pass.missing, parts: Object.fromEntries(pass.parts) });
      }
      await sleep(retryDelayMs);
      if (isCancelled()) return undefined;
    }
  }

  // ----- writing -------------------------------------------------------------

  /** Every part the state needs: Map(part -> { items, json, month? }). Empty lists need no doc. */
  function planParts(state) {
    const plan = new Map();
    const add = (name, items, month) => {
      for (const c of chunkItems(name, items, { maxBytes: chunkBytes })) plan.set(c.id, { items: c.items, json: c.json, month });
    };
    for (const name of ENTITY_DOCS) add(name, state[name]);
    add('budgets', budgetItems(state.budgets));
    for (const { month, items } of splitTransactionsByMonth(state.transactions)) add(`tx:${month}`, items, month);
    return plan;
  }

  const partBody = (part, d, savedAt) => (d.month !== undefined
    ? { part, month: d.month, items: d.items, savedAt, writer }
    : { part, items: d.items, savedAt, writer });

  /** No save is written unless every doc fits the platform limit (checked before the first write). */
  function checkSizes(fresh, profile) {
    for (const f of fresh) {
      if (byteLength(JSON.stringify(f.body)) > BODY_LIMIT_BYTES - 256) throw arabicError(MSG.itemTooBig, { tooLarge: true });
    }
    if (byteLength(JSON.stringify(profile)) > BODY_LIMIT_BYTES - 256) throw arabicError(MSG.tooBig, { tooLarge: true });
  }

  /** The baseline when save() runs before any load(): whatever is stored now (everything gets rewritten). */
  async function baselineFromRemote() {
    const snap = await read(() => profileRef.get());
    if (!snap.exists) {
      if (!confirmed(snap)) throw transientError(MSG.cache);
      base = emptyBase();
      return;
    }
    const data = snap.data();
    const docs = new Map(isObj(data) && data.format === PROFILE_FORMAT && isObj(data.docs)
      ? Object.entries(data.docs).filter(([part, id]) => validPart(part) && validSegment(id)) : []);
    base = { key: profileKey(data), savedAt: isObj(data) && typeof data.savedAt === 'string' ? data.savedAt : null, docs, json: new Map(), core: null };
  }

  function nextSavedAt() {
    let at = String(now());
    const floors = [base && base.savedAt, lastWritten, maybeCommitted && maybeCommitted.savedAt].filter((s) => typeof s === 'string');
    const floor = floors.sort().pop();
    if (floor !== undefined && at <= floor) {
      const t = Date.parse(floor);
      at = Number.isNaN(t) ? `${floor}~` : new Date(t + 1).toISOString();
    }
    return at;
  }

  /** A draft of this part with the same content, young enough to be committed. */
  function reusableDraft(part, json) {
    const t = clock();
    for (const [id, d] of drafts) if (d.part === part && d.json === json && t - d.writtenAt < maxSaveMs / 2) return id;
    return null;
  }

  /** Server-confirmed key of the stored profile (throws when only a cached copy answers). */
  async function storedKey() {
    const snap = await read(() => profileRef.get());
    if (!confirmed(snap)) throw transientError(MSG.unverified);
    return profileKey(snap.exists ? snap.data() : null);
  }

  /** After a failed profile write: did it land anyway? -> 'ours' | 'other' | 'unknown' */
  async function commitOutcome(ourKey) {
    for (let i = 0; i < 3; i += 1) {
      if (i) await sleep(retryDelayMs * i);
      try {
        const snap = await read(() => profileRef.get());
        if (confirmed(snap)) return profileKey(snap.exists ? snap.data() : null) === ourKey ? 'ours' : 'other';
      } catch { /* try again */ }
    }
    return 'unknown';
  }

  const settleFor = (commitMs) => (Number.isFinite(settleMs) ? settleMs : Math.min(2000, Math.max(20, 2 * commitMs)));

  /** Quota relief for data writes: due garbage first, then the oldest backup (an auto one first), keeping one. */
  async function relieveForData() {
    if ((await runGc()) > 0) return true;
    return withBackupLock(() => evictOldestBackup(1));
  }

  async function withQuotaRelief(op, relieve) {
    for (let round = 0; ; round += 1) {
      try { return await op(); } catch (e) {
        if (!(e && (e.quota === true || e.code === 'quota_exceeded')) || round >= MAX_RELIEF_ROUNDS) throw e;
        let freed = false;
        try { freed = await relieve(); } catch { freed = false; }
        if (!freed) throw e;
      }
    }
  }

  async function saveInner(state) {
    if (!base) await baselineFromRemote();
    const b = base; // a concurrent load() may replace `base`; this save stays relative to what it planned from
    const plan = planParts(state);
    const core = coreOf(state);
    const changed = [...plan].filter(([part, d]) => b.json.get(part) !== d.json);
    const removed = [...b.docs.keys()].filter((part) => !plan.has(part));
    if (!changed.length && !removed.length && b.core === core) return b.savedAt;

    const savedAt = nextSavedAt();
    seq += 1;
    const token = `${session}-${seq.toString(36)}`;
    const docs = new Map(b.docs);
    for (const part of removed) docs.delete(part);
    const fresh = [];
    for (const [part, d] of changed) {
      const reuse = reusableDraft(part, d.json);
      if (reuse) { docs.set(part, reuse); continue; }
      const id = physicalId(part, token);
      docs.set(part, id);
      fresh.push({ part, id, json: d.json, body: partBody(part, d, savedAt) });
    }
    const profile = {
      app: 'mizan', format: PROFILE_FORMAT, schemaVersion: state.schemaVersion, meta: state.meta, settings: state.settings,
      savedAt, writer, session, docs: sortedObject(docs),
    };
    checkSizes(fresh, profile);
    const ourKey = profileKey(profile);

    // 1. the new versions, under new ids (invisible to readers until the profile points to them)
    for (const f of fresh) {
      await withQuotaRelief(() => call(() => dataRef(f.id).set(plain(f.body))), relieveForData);
      drafts.set(f.id, { part: f.part, json: f.json, writtenAt: clock() });
    }
    const t = clock();
    const newIds = [...docs.values()].filter((id) => drafts.has(id));
    if (newIds.some((id) => t - drafts.get(id).writtenAt > maxSaveMs)) throw transientError(MSG.slow);

    // 2. compare-and-swap: the stored profile must still be the one this save started from
    const key = await storedKey();
    if (key !== b.key && !(maybeCommitted && key === maybeCommitted.key)) throw conflictError();

    // 3. the commit
    lastWritten = savedAt;
    const commitStart = clock();
    try {
      await withQuotaRelief(() => call(() => profileRef.set(plain(profile))), relieveForData);
    } catch (e) {
      const outcome = await commitOutcome(ourKey);
      if (outcome === 'unknown') maybeCommitted = { key: ourKey, savedAt, docs };
      if (outcome !== 'ours') throw e;
    }

    // 4. settle, then read back: a writer that passed its check before our profile landed may have replaced it
    await sleep(settleFor(clock() - commitStart));
    let after = null;
    try { after = await read(() => profileRef.get()); } catch { after = null; } // acknowledged: assume it stands
    if (after && confirmed(after) && profileKey(after.exists ? after.data() : null) !== ourKey) {
      const since = clock();
      for (const id of newIds) { drafts.delete(id); garbage.set(id, { since, grace: ownGcGraceMs }); }
      throw conflictError();
    }

    // 5. committed: what it replaced (and unused drafts) become garbage
    const inUse = new Set(docs.values());
    const since = clock();
    const replaced = [...b.docs.values(), ...(maybeCommitted ? maybeCommitted.docs.values() : []), ...drafts.keys()];
    for (const id of replaced) if (!inUse.has(id)) garbage.set(id, { since, grace: ownGcGraceMs });
    drafts.clear();
    for (const id of inUse) garbage.delete(id);
    maybeCommitted = null;
    base = { key: ourKey, savedAt, docs, json: new Map([...plan].map(([part, d]) => [part, d.json])), core };
    saveChain = saveChain.then(() => runGc()).then(noop, noop);
    return savedAt;
  }

  /** Deletes unreferenced versions whose grace period is over (at most GC_BATCH per pass). -> number deleted. */
  async function runGc() {
    const t = clock();
    const due = [];
    for (const [id, g] of garbage) if (t - g.since >= g.grace) due.push(id);
    for (const [id, d] of drafts) if (t - d.writtenAt >= maxSaveMs) due.push(id);
    if (!due.length) return 0;
    let snap;
    try { snap = await read(() => profileRef.get()); } catch { return 0; }
    if (!confirmed(snap)) return 0;
    const data = snap.exists ? snap.data() : null;
    if (snap.exists && !(isObj(data) && isObj(data.docs))) return 0; // cannot tell what is in use
    const inUse = new Set(data ? Object.values(data.docs) : []);
    if (base) for (const id of base.docs.values()) inUse.add(id);
    let deleted = 0;
    for (const id of due) {
      if (deleted >= GC_BATCH) break;
      if (inUse.has(id)) { garbage.delete(id); drafts.delete(id); continue; }
      try { await call(() => dataRef(id).delete()); } catch { break; }
      garbage.delete(id);
      drafts.delete(id);
      deleted += 1;
    }
    return deleted;
  }

  // ----- backups ---------------------------------------------------------------

  async function listMetas() {
    const snap = await read(() => backupCol.where('kind', '==', 'meta').get());
    return (snap.docs || []).filter((d) => d.exists).map((d) => {
      const m = d.data() || {};
      const meta = { id: d.id, createdAt: String(m.createdAt || ''), reason: String(m.reason || ''), size: Number(m.size) || 0 };
      if (m.day) meta.day = String(m.day);
      meta.chunks = Number.isInteger(m.chunks) && m.chunks >= 0 ? m.chunks : 0;
      return meta;
    });
  }

  /** Removes a backup: a listed one is first turned into a 'deleting' marker, so it disappears from the list at once. */
  async function removeBackupDocs(id, chunks, { listed = true, createdAt = '' } = {}) {
    if (listed) await call(() => backupRef(id).set({ kind: 'pending', deleting: true, createdAt: String(createdAt), chunks }));
    for (let i = 0; i < chunks; i += 1) await call(() => backupRef(`${id}.${i}`).delete());
    await call(() => backupRef(id).delete());
  }

  /** Caller holds the backup lock. Deletes the oldest auto backup (else the oldest one) unless `keep` or fewer remain. */
  async function evictOldestBackup(keep) {
    const list = (await listMetas()).sort(newestFirst);
    if (list.length <= keep) return false;
    const autos = list.filter((m) => m.reason === 'auto');
    const victim = autos.length ? autos[autos.length - 1] : list[list.length - 1];
    await removeBackupDocs(victim.id, victim.chunks, { createdAt: victim.createdAt });
    return true;
  }

  async function pruneBackups(reason) {
    const group = Object.prototype.hasOwnProperty.call(BACKUP_QUOTAS, reason) ? reason : null;
    const limit = group ? BACKUP_QUOTAS[group] : BACKUP_QUOTA_OTHER;
    const list = (await listMetas())
      .filter((m) => (group ? m.reason === group : !Object.prototype.hasOwnProperty.call(BACKUP_QUOTAS, m.reason)))
      .sort(newestFirst);
    for (const old of list.slice(limit)) await removeBackupDocs(old.id, old.chunks, { createdAt: old.createdAt });
  }

  /** Removes unfinished backups: 'deleting' markers at once, another device's unfinished writes after a day. */
  async function collectPendingBackups() {
    const snap = await read(() => backupCol.where('kind', '==', 'pending').get());
    const nowMs = Date.parse(String(now()));
    for (const d of snap.docs || []) {
      const m = (d.exists && d.data()) || {};
      const age = nowMs - Date.parse(m.createdAt);
      if (m.deleting !== true && !(age >= PENDING_BACKUP_GRACE_MS)) continue;
      const chunks = Number.isInteger(m.chunks) && m.chunks >= 0 ? Math.min(m.chunks, 10000) : 0;
      await removeBackupDocs(d.id, chunks, { listed: false });
    }
  }

  function storeBackup(text, reason, day) {
    return withBackupLock(async () => {
      const createdAt = String(now());
      const id = newBackupId(createdAt, writer);
      const pieces = splitText(text);
      const meta = { kind: 'meta', createdAt, reason: String(reason || ''), size: text.length, chunks: pieces.length };
      if (day) meta.day = String(day);
      const write = (docId, body) => withQuotaRelief(() => call(() => backupRef(docId).set(body)), () => evictOldestBackup(0));
      try {
        await write(id, { kind: 'pending', createdAt, chunks: pieces.length, writer }); // findable if we stop half-way
        for (let i = 0; i < pieces.length; i += 1) await write(`${id}.${i}`, { kind: 'chunk', part: i, text: pieces[i] });
        await write(id, meta); // listed from now on
      } catch (e) {
        await removeBackupDocs(id, pieces.length, { listed: false }).catch(noop);
        throw mapDbError(e, MSG.save);
      }
      // the backup is stored: pruning and cleanup are best effort and never fail it
      await pruneBackups(meta.reason).catch(noop);
      if (!backupGcDone) {
        backupGcDone = true;
        await collectPendingBackups().catch(noop);
      }
      return id;
    });
  }

  async function readBackupText(id) {
    if (!validSegment(String(id))) return null;
    const metaSnap = await read(() => backupRef(id).get());
    if (!metaSnap.exists) return null;
    const meta = metaSnap.data();
    if (!isObj(meta) || meta.kind !== 'meta' || !Number.isInteger(meta.chunks) || meta.chunks < 1) return null;
    const indexes = Array.from({ length: meta.chunks }, (_, i) => i);
    const parts = await inBatches(indexes, 8, (i) => read(() => backupRef(`${id}.${i}`).get()));
    let text = '';
    for (const s of parts) {
      const body = s.exists ? s.data() : null;
      if (!isObj(body) || typeof body.text !== 'string') return null;
      text += body.text;
    }
    return text;
  }

  // ----- external saves --------------------------------------------------------

  const watchers = new Set();
  let stopSnapshot = null;
  let watchTimer = null;
  let watchPending = null; // { key, savedAt } of a foreign save waiting for the debounce
  let watchRef; // key of the first delivery when nothing was loaded yet (that delivery is the baseline)

  function cancelWatchFire() {
    watchPending = null;
    if (watchTimer !== null) { clearTimeout(watchTimer); watchTimer = null; }
  }

  function fireWatchers() {
    watchTimer = null;
    const pending = watchPending;
    watchPending = null;
    if (!pending || (base && base.key === pending.key)) return; // already loaded meanwhile
    for (const fn of [...watchers]) {
      try { fn({ savedAt: pending.savedAt }); } catch { /* a listener's error must not stop the others */ }
    }
  }

  function onProfileSnapshot(snap) {
    const meta = snap && snap.metadata;
    if (meta && (meta.hasPendingWrites === true || meta.fromCache === true)) return; // not confirmed by the server
    const data = snap && snap.exists ? snap.data() : null;
    const key = profileKey(data);
    if (!base && watchRef === undefined) { watchRef = key; return; } // first sight: the baseline
    if (isObj(data) && data.session === session) { cancelWatchFire(); return; } // our own write, however late
    if (key === (base ? base.key : watchRef)) { cancelWatchFire(); return; }
    watchPending = { key, savedAt: isObj(data) && typeof data.savedAt === 'string' ? data.savedAt : null };
    if (watchTimer !== null) clearTimeout(watchTimer);
    watchTimer = setTimeout(fireWatchers, debounceMs);
    if (typeof watchTimer.unref === 'function') watchTimer.unref();
  }

  function stopWatching() {
    cancelWatchFire();
    if (stopSnapshot) { try { stopSnapshot(); } catch { /* ignore */ } }
    stopSnapshot = null;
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

    /** One profile get. null only when the server confirms that no profile exists. */
    async lastSavedAt() {
      const snap = await read(() => profileRef.get());
      if (!snap.exists) {
        if (confirmed(snap)) return null;
        throw transientError(MSG.cache);
      }
      const data = snap.data();
      return isObj(data) && typeof data.savedAt === 'string' ? data.savedAt : null;
    },

    /** Writes the changed parts under new ids, then commits the profile. Resolves with savedAt. */
    save(state) {
      return enqueue(async () => {
        try { return await saveInner(state); } catch (e) { throw mapDbError(e, MSG.save); }
      });
    },

    async saveBackup(state, reason = '', opts = {}) { return storeBackup(JSON.stringify(state), reason, opts && opts.day); },
    async saveRawBackup(text, reason = '') { return storeBackup(String(text), reason); },

    async listBackups() {
      return (await listMetas()).map(({ chunks, ...m }) => m).sort(newestFirst);
    },

    async loadBackup(id) {
      const text = await readBackupText(id);
      if (text === null) return null;
      try { return JSON.parse(text); } catch { return null; }
    },

    async loadRawBackup(id) { return readBackupText(id); },

    deleteBackup(id) {
      if (!validSegment(String(id))) return Promise.resolve();
      return withBackupLock(async () => {
        try {
          const snap = await read(() => backupRef(id).get());
          if (!snap.exists) return;
          const m = snap.data() || {};
          const chunks = Number.isInteger(m.chunks) && m.chunks >= 0 ? m.chunks : 0;
          await removeBackupDocs(id, chunks, { listed: m.kind === 'meta', createdAt: m.createdAt });
        } catch (e) { throw mapDbError(e, MSG.save); }
      });
    },

    /** Deletes everything of this uid: profile (first), data docs, backups (and docs of the format-1 layout). */
    clear() {
      return enqueue(async () => {
        const before = base;
        base = emptyBase(); // our own deletion is not an external save
        try { await call(() => profileRef.delete()); } catch (e) { base = before; throw e; }
        await withBackupLock(async () => {
          for (const path of [`${P}/lists/data`, `${P}/lists/backups`, `${P}/lists/tx`]) {
            const snap = await read(() => db.collection(path).get());
            for (const d of snap.docs || []) await call(() => db.doc(`${path}/${d.id}`).delete());
          }
          for (const name of ENTITY_DOCS) await call(() => db.doc(`${P}/${name}`).delete());
        });
        garbage.clear();
        drafts.clear();
        maybeCommitted = null;
      });
    },

    async requestPersistence() { return true; },

    /** ONE snapshot listener on the profile, shared by every subscriber. Returns unsubscribe. */
    onExternalSave(fn) {
      if (typeof fn !== 'function') return noop;
      watchers.add(fn);
      if (!stopSnapshot) {
        watchRef = undefined;
        let unsubscribe = null;
        try {
          unsubscribe = profileRef.onSnapshot(onProfileSnapshot, () => { /* the next save compares the profile anyway */ });
        } catch { unsubscribe = null; }
        stopSnapshot = typeof unsubscribe === 'function' ? unsubscribe : noop;
      }
      return () => {
        if (watchers.delete(fn) && !watchers.size) stopWatching();
      };
    },

    /** Resolves when no save, garbage collection or backup work is queued (for tests and orderly shutdown). */
    async whenIdle() {
      for (;;) {
        const s = saveChain;
        const k = backupChain;
        await Promise.all([s, k]);
        if (s === saveChain && k === backupChain) return;
      }
    },
  };
}
