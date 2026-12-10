// Storage adapter on top of the Claude artifact `db` capability (SPEC 14.2, layout format 2).
//
// Layout (all paths under P = 'data/users/<uid>'):
//   profile             { app: 'mizan', format: 2, schemaVersion, meta, settings, extra?, savedAt, writer, session, parent,
//                         docs }   docs: part -> id of the doc that holds the part's current version
//   lists/data/<id>     { part, items, savedAt, writer } (+ month for transaction parts)
//   lists/backups/<id>  { kind: 'meta', createdAt, reason, size, day?, chunks } + chunks <id>.0, <id>.1, ... { kind: 'chunk',
//                       part, text }. While a backup is written or deleted, <id> holds { kind: 'pending', ... } instead.
// Parts: each entity list ('accounts', 'accounts_2', ...), 'budgets' (items { key, amounts }) and the transactions of each
// month ('tx:2026-12', 'tx:2026-12_2', ...), each at most DOC_MAX_BYTES. Unknown top-level state keys go to profile.extra.
//
// Saving is copy-on-write. Changed parts are written under NEW ids (a doc that a profile points to is never overwritten).
// Then the adapter checks that the stored profile is still the one it planned from, and writes the profile. That single
// write switches every reader to the new version: readers never see a mix of two saves, and a save that stops half-way
// leaves the previous state intact. The profile is read back after a short delay; if another device's profile replaced
// ours, the save reports a conflict instead of success. Versions that no profile points to are deleted later, after a
// grace period (garbage collection), so readers and concurrent writers that still use them are not disturbed.
//
// Never writes during load(), from a snapshot callback, or with unchanged content. One write at a time (each awaited).
// Every db call is time-boxed. Data stored in format 1 (the layout before this one) is still read; the next save
// rewrites it in format 2.

export const PROFILE_FORMAT = 2;
export const DOC_MAX_BYTES = 200000; // size threshold of one part
export const BODY_LIMIT_BYTES = 256 * 1024; // the platform limit per document body
export const LOAD_TIMEOUT_MS = 15000;
export const OP_TIMEOUT_MS = 15000; // any other single db call
export const ENTITY_DOCS = ['accounts', 'categories', 'holdings', 'recurring', 'goals', 'debts', 'zakatRecords', 'snapshots'];
export const BACKUP_QUOTAS = { auto: 2, 'before-replace': 2, 'before-reset': 2, corrupt: 2, 'before-claude': 2 };
export const BACKUP_QUOTA_OTHER = 3;
export const GC_GRACE_MS = 10 * 60 * 1000; // an unreferenced doc that a running save may still commit
export const OWN_GC_GRACE_MS = 60 * 1000; // an unreferenced doc that no running save can commit any more
export const MAX_SAVE_MS = 5 * 60 * 1000; // a save whose new docs are older than this does not commit
const GC_BATCH = 8; // deletions per garbage collection pass
const GC_MIN_DELAY_MS = 5000;
const PENDING_BACKUP_GRACE_MS = 24 * 3600 * 1000; // another device's unfinished backup is removed after a day
const PART_OVERHEAD = 512; // bytes kept free in a part for its fields besides `items` (writer ids are cut to 64 chars)
const MAX_RELIEF_ROUNDS = 12;
const KNOWN_KEYS = new Set(['schemaVersion', 'meta', 'settings', 'budgets', 'transactions', ...ENTITY_DOCS]);

const MSG = {
  quota: 'مساحة بيانات ميزان في Claude اتملت. امسح نسخ احتياطية قديمة أو نزّل نسخة من بياناتك وحاول مرة ثانية.',
  readOnly: 'مقدرناش نحفظ في حسابك في Claude لأن صلاحية الحفظ اتسحبت. أي حاجة هتسجّلها دلوقتي مش هتتحفظ لما تقفل الصفحة. افتح ميزان تاني من Claude ووافق على الصلاحية.',
  session: 'جلستك في Claude انتهت، فمش هنقدر نحفظ دلوقتي. أي حاجة هتسجّلها دلوقتي مش هتتحفظ لما تقفل الصفحة. افتح ميزان تاني من Claude.',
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
/** Errors after which the write certainly did not happen. */
const refused = (e) => !!(e && (e.quota || e.readOnly || e.tooLarge || e.invalid || e.notSent));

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
const validSegment = (s) => typeof s === 'string' && s.length > 0 && s.length <= 500 && SEGMENT_RE.test(s) && s !== '.' && s !== '..';

const MONTH_RE = /^\d{4}-\d{2}/;
const LEGACY_TX_ID = /^(\d{4}-\d{2}|unknown)(_\d+)?$/; // a month doc id of format 1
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
const extraOf = (state) => Object.fromEntries(Object.keys(state).filter((k) => !KNOWN_KEYS.has(k)).map((k) => [k, state[k]]));

/**
 * Builds the state object (top-level keys as SPEC section 4, plus profile.extra) from the profile and the items of
 * every part (a Map or an object: part id -> items). Parts of one list are joined in order (_2 before _10).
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
  const state = {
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
  if (isObj(profile.extra)) for (const [k, v] of Object.entries(profile.extra)) if (!KNOWN_KEYS.has(k)) state[k] = v;
  return state;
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

const coreOf = (schemaVersion, meta, settings, extra) => JSON.stringify([schemaVersion, meta, settings, extra || {}]);
const sortedObject = (map) => Object.fromEntries([...map].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
const plain = (body) => JSON.parse(JSON.stringify(body));
/** A snapshot the server confirmed (anything else may come from a local cache). */
const confirmed = (snap) => !!(snap && snap.metadata && snap.metadata.fromCache === false);
const dataOf = (snap) => (snap && snap.exists ? snap.data() : null);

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
 * Resolves at once (nothing is read here). Rejects with an Arabic `{ setup: true }` error when db is missing or uid is not
 * a single path segment. Tuning options exist for tests: clock (ms, for ages), chunkBytes, loadTimeoutMs, opTimeoutMs,
 * retryDelayMs, loadTries, debounceMs, gcGraceMs, ownGcGraceMs, maxSaveMs, settleMs.
 */
export async function openDbStorage({
  db, uid, deviceId = 'dev', now = () => new Date().toISOString(), clock = () => Date.now(),
  chunkBytes = DOC_MAX_BYTES, loadTimeoutMs = LOAD_TIMEOUT_MS, opTimeoutMs = OP_TIMEOUT_MS,
  retryDelayMs = 400, loadTries = 5, debounceMs = 300,
  gcGraceMs = GC_GRACE_MS, ownGcGraceMs = OWN_GC_GRACE_MS, maxSaveMs = MAX_SAVE_MS, settleMs,
} = {}) {
  if (!db || typeof db.doc !== 'function' || typeof db.collection !== 'function') throw arabicError(MSG.setup, { setup: true });
  const userId = typeof uid === 'number' && Number.isFinite(uid) ? String(uid) : uid;
  if (!validSegment(userId)) throw arabicError(MSG.setup, { setup: true, invalidUid: true });

  const P = `data/users/${userId}`;
  const writer = String(deviceId).slice(0, 64);
  const session = newSession();
  const profileRef = db.doc(`${P}/profile`);
  const dataCol = db.collection(`${P}/lists/data`);
  const backupCol = db.collection(`${P}/lists/backups`);
  const dataRef = (id) => db.doc(`${P}/lists/data/${id}`);
  const backupRef = (id) => db.doc(`${P}/lists/backups/${id}`);

  // base: the stored profile as of our last load or commit -> { key, savedAt, docs: Map(part -> id),
  // json: Map(part -> items JSON), core }. null = no baseline yet.
  let base = null;
  let pendingCommit = null; // { key, base } of a profile write whose outcome is unknown (resolved by the next save)
  let lastWritten = null; // savedAt of our last profile write attempt
  let seq = 0;
  const garbage = new Map(); // doc id -> { since, grace }: unreferenced versions, deleted once their grace is over
  const drafts = new Map(); // doc id -> { part, json, baseKey, writtenAt }: written by a save that did not commit
  let saveChain = Promise.resolve(); // saves, clear() and garbage collection, one at a time
  let backupChain = Promise.resolve(); // backup writes and deletions, one at a time
  let backupGcDone = false;
  let gcTimer = null;
  let gcTimerAt = Infinity;

  const emptyBase = () => ({ key: 'none', savedAt: null, docs: new Map(), json: new Map(), core: null });
  const physicalId = (part, token) => `${part.replace(/:/g, '-')}.${token}`;

  function enqueue(task) {
    const p = saveChain.then(() => task());
    saveChain = p.then(noop, noop);
    return p;
  }

  function withBackupLock(task) {
    const p = backupChain.then(() => task());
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
      && (data.extra === undefined || isObj(data.extra))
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

  /**
   * One pass: the profile, then the data docs.
   * -> { empty: true } | { profile, parts, missing, cache, listed } | { legacy: true, key, profile, parts } (format 1)
   */
  async function readOnce() {
    const pSnap = await read(() => profileRef.get());
    if (!pSnap.exists) {
      if (confirmed(pSnap)) return { empty: true };
      throw transientError(MSG.cache); // never report "nothing stored" unless the server said so
    }
    const raw = pSnap.data();
    if (isObj(raw) && raw.app === 'mizan' && raw.format === 1) return readLegacy(pSnap);
    const profile = checkProfile(raw);
    const qSnap = await read(() => dataCol.get());
    let cache = !confirmed(pSnap) || !confirmed(qSnap);
    const found = new Map();
    for (const d of qSnap.docs || []) if (d.exists) found.set(d.id, d);
    const listed = [...found.values()].map((d) => {
      const body = d.data();
      return { id: d.id, savedAt: isObj(body) ? body.savedAt : undefined };
    });
    // a doc the listing lacks may still exist (listing limits): ask for it directly
    const lacking = Object.values(profile.docs).filter((id) => !found.has(id));
    const direct = await inBatches(lacking, 8, (id) => read(() => dataRef(id).get()));
    direct.forEach((s, i) => {
      if (!confirmed(s)) cache = true;
      if (s.exists) found.set(lacking[i], s);
    });
    const parts = new Map();
    const missing = [];
    for (const [part, id] of Object.entries(profile.docs)) { // only docs the profile points to are read and checked
      const snap = found.get(id);
      if (snap) parts.set(part, checkPart(part, snap.data()));
      else missing.push(part);
    }
    return { profile, parts, missing, cache, listed };
  }

  /**
   * Format 1, the layout before copy-on-write (profile with budgets and docs: id -> savedAt; entity docs P/<name>; months in
   * P/lists/tx/<YYYY-MM[_n]>), read the way that adapter read it: only the docs its profile lists. This keeps data stored
   * with it from being stranded; the next save writes every part in format 2. The old docs stay until clear().
   */
  async function readLegacy(pSnap) {
    const data = pSnap.data();
    const ok = Number.isFinite(data.schemaVersion) && isObj(data.meta) && isObj(data.settings) && isObj(data.budgets)
      && typeof data.savedAt === 'string' && (data.docs === undefined || isObj(data.docs));
    if (!ok) throw corruptError(data);
    const listedIds = Object.keys(data.docs || {});
    const names = ENTITY_DOCS.filter((name) => listedIds.includes(name));
    const months = listedIds.filter((id) => id.startsWith('tx:'));
    if (months.some((id) => !LEGACY_TX_ID.test(id.slice(3)))) throw corruptError(data);
    const snaps = await inBatches(names, 8, (name) => read(() => db.doc(`${P}/${name}`).get()));
    const txSnap = await read(() => db.collection(`${P}/lists/tx`).get());
    let cache = !confirmed(pSnap) || !confirmed(txSnap) || snaps.some((s) => !confirmed(s));
    const parts = new Map([['budgets', checkPart('budgets', { items: budgetItems(data.budgets) })]]);
    let missing = false;
    snaps.forEach((s, i) => {
      if (s.exists) parts.set(names[i], checkPart(names[i], s.data()));
      else missing = true;
    });
    const tx = new Map((txSnap.docs || []).filter((d) => d.exists).map((d) => [d.id, d]));
    for (const id of months) {
      const d = tx.get(id.slice(3));
      if (d) parts.set(id, checkPart(id, d.data()));
      else missing = true;
    }
    if (missing && cache) throw transientError(MSG.cache); // do not invent empty lists from a stale cache
    const profile = { schemaVersion: data.schemaVersion, meta: clone(data.meta), settings: clone(data.settings), savedAt: data.savedAt };
    return { legacy: true, key: profileKey(data), profile, parts };
  }

  /** Records which listed docs no profile points to; they are deleted once their grace period is over. */
  function observe(listed, profileSavedAt, docs) {
    const inUse = new Set(docs.values());
    const present = new Set(listed.map((d) => d.id));
    for (const id of [...garbage.keys()]) if (!present.has(id) || inUse.has(id)) garbage.delete(id);
    for (const id of [...drafts.keys()]) if (!present.has(id) || inUse.has(id)) drafts.delete(id);
    const since = clock();
    let soonest = Infinity;
    for (const { id, savedAt } of listed) {
      if (inUse.has(id) || drafts.has(id) || garbage.has(id)) continue;
      // A version that a save can still commit was planned on the stored profile, so its savedAt is newer than it.
      const old = typeof savedAt === 'string' && savedAt <= profileSavedAt;
      const grace = old ? ownGcGraceMs : gcGraceMs;
      garbage.set(id, { since, grace });
      soonest = Math.min(soonest, grace);
    }
    if (soonest < Infinity) scheduleGc(soonest);
  }

  function adoptLoaded(pass) {
    pendingCommit = null;
    if (!pass) { base = emptyBase(); return; }
    const { profile } = pass;
    const docs = new Map(Object.entries(profile.docs));
    const json = new Map([...pass.parts].map(([part, items]) => [part, JSON.stringify(items)]));
    base = {
      key: profileKey(profile), savedAt: profile.savedAt, docs, json,
      core: coreOf(profile.schemaVersion, profile.meta, profile.settings, profile.extra),
    };
    observe(pass.listed, profile.savedAt, docs);
  }

  async function loadInner(isCancelled) {
    for (let attempt = 1; ; attempt += 1) {
      const pass = await readOnce();
      if (isCancelled()) return undefined;
      if (pass.empty) { adoptLoaded(null); return null; }
      if (pass.legacy) { // nothing of format 1 can be reused: the next save writes every part and a format-2 profile
        pendingCommit = null;
        base = { ...emptyBase(), key: pass.key, savedAt: pass.profile.savedAt };
        return assembleState(pass);
      }
      if (!pass.missing.length) {
        adoptLoaded(pass);
        return assembleState({ profile: pass.profile, parts: pass.parts });
      }
      // the profile points to docs we cannot see: a stale cache, or a profile read just before a newer commit
      if (attempt >= loadTries) {
        if (pass.cache) throw transientError(MSG.cache);
        throw corruptError({ profile: pass.profile, missing: pass.missing, parts: Object.fromEntries(pass.parts) });
      }
      await sleep(retryDelayMs);
      if (isCancelled()) return undefined;
    }
  }

  // ----- garbage collection ----------------------------------------------------

  /** Ids that our baseline (or a commit that may have landed) points to: never collected. */
  function protectedIds() {
    const keep = new Set(base ? base.docs.values() : []);
    if (pendingCommit) for (const id of pendingCommit.base.docs.values()) keep.add(id);
    return keep;
  }

  /** -> [[id, msUntilDue]] of every collectable doc (due when <= 0). */
  function collectable() {
    const t = clock();
    const keep = protectedIds();
    const out = [];
    for (const [id, g] of garbage) if (!keep.has(id)) out.push([id, g.since + g.grace - t]);
    for (const [id, d] of drafts) if (!keep.has(id)) out.push([id, d.writtenAt + maxSaveMs - t]);
    return out;
  }

  /** Deletes due versions that the stored profile does not point to (at most GC_BATCH per pass). -> number deleted. */
  async function runGc() {
    const due = collectable().filter(([, wait]) => wait <= 0).map(([id]) => id);
    if (!due.length) return 0;
    let snap;
    try { snap = await read(() => profileRef.get()); } catch { return 0; }
    if (!confirmed(snap)) return 0;
    const data = dataOf(snap);
    if (snap.exists && !(isObj(data) && isObj(data.docs))) return 0; // cannot tell which docs are in use
    const stored = new Set(data ? Object.values(data.docs) : []);
    const keep = protectedIds();
    let deleted = 0;
    for (const id of due) {
      if (deleted >= GC_BATCH) break;
      if (stored.has(id)) { garbage.delete(id); drafts.delete(id); continue; }
      if (keep.has(id)) continue;
      try { await call(() => dataRef(id).delete()); } catch { break; }
      garbage.delete(id);
      drafts.delete(id);
      deleted += 1;
    }
    return deleted;
  }

  function scheduleGc(delayMs) {
    const wait = Math.max(GC_MIN_DELAY_MS, Math.ceil(delayMs) + 50);
    const at = Date.now() + wait;
    if (gcTimer !== null && gcTimerAt <= at) return;
    if (gcTimer !== null) clearTimeout(gcTimer);
    gcTimerAt = at;
    gcTimer = setTimeout(() => {
      gcTimer = null;
      gcTimerAt = Infinity;
      enqueue(runGc).then(() => {
        const waits = collectable().map(([, w]) => w);
        if (waits.length) scheduleGc(Math.min(...waits));
      }, noop);
    }, wait);
    if (typeof gcTimer.unref === 'function') gcTimer.unref(); // never keeps a process alive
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

  /** Nothing is written unless every doc of the save fits the platform limit. */
  function checkSizes(fresh, profile) {
    for (const f of fresh) {
      if (byteLength(JSON.stringify(f.body)) > BODY_LIMIT_BYTES - 256) throw arabicError(MSG.itemTooBig, { tooLarge: true });
    }
    if (byteLength(JSON.stringify(profile)) > BODY_LIMIT_BYTES - 256) throw arabicError(MSG.tooBig, { tooLarge: true });
  }

  /** The baseline when save() runs before any load(): whatever is stored now (every part gets written). */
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

  /** Strictly after the baseline's savedAt (and our previous writes), even with a frozen or skewed clock. */
  function nextSavedAt(b) {
    let at = String(now());
    const floor = [b.savedAt, lastWritten].filter((s) => typeof s === 'string').sort().pop();
    if (floor !== undefined && at <= floor) {
      const t = Date.parse(floor);
      at = Number.isNaN(t) ? `${floor}~` : new Date(t + 1).toISOString();
    }
    return at;
  }

  /** A draft of this part with the same content, planned on the same baseline and young enough to commit. */
  function reusableDraft(part, json, baseKey) {
    const t = clock();
    for (const [id, d] of drafts) {
      if (d.part === part && d.json === json && d.baseKey === baseKey && t - d.writtenAt < maxSaveMs / 2) return id;
    }
    return null;
  }

  /** Server-confirmed key of the stored profile (throws when only a cached copy answers). */
  async function storedKey() {
    const snap = await read(() => profileRef.get());
    if (!confirmed(snap)) throw transientError(MSG.unverified);
    return profileKey(dataOf(snap));
  }

  /** Stored profile is our commit, or a commit built on it. */
  const isOursOrAfter = (data, ourKey) => profileKey(data) === ourKey || (isObj(data) && data.parent === ourKey);

  /** After a failed profile write: did it land anyway? -> 'ours' | 'other' | 'unknown' */
  async function commitOutcome(ourKey) {
    for (let i = 0; i < 3; i += 1) {
      if (i) await sleep(retryDelayMs * i);
      try {
        const snap = await read(() => profileRef.get());
        if (confirmed(snap)) return isOursOrAfter(dataOf(snap), ourKey) ? 'ours' : 'other';
      } catch { /* try again */ }
    }
    return 'unknown';
  }

  /** A commit is final: what it replaced (and every leftover draft) becomes garbage. */
  function adoptCommitted(next, prev) {
    const inUse = new Set(next.docs.values());
    const since = clock();
    for (const id of prev.docs.values()) if (!inUse.has(id)) garbage.set(id, { since, grace: ownGcGraceMs });
    for (const id of drafts.keys()) if (!inUse.has(id)) garbage.set(id, { since, grace: ownGcGraceMs });
    drafts.clear();
    for (const id of inUse) garbage.delete(id);
    base = next;
    pendingCommit = null;
    if (garbage.size) scheduleGc(ownGcGraceMs);
  }

  /** Before planning: find out whether an earlier profile write whose outcome was unknown did land. */
  async function resolvePendingCommit() {
    const key = await storedKey();
    const p = pendingCommit;
    if (key === p.key) adoptCommitted(p.base, base || emptyBase());
    pendingCommit = null; // otherwise it did not land: its drafts stay reusable on the old baseline
  }

  const settleFor = (commitMs) => (Number.isFinite(settleMs) ? settleMs : Math.min(2000, Math.max(20, 2 * commitMs)));

  /** Quota relief: due garbage first, then the oldest backup (an auto one first). */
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
    if (pendingCommit) await resolvePendingCommit();
    if (!base) await baselineFromRemote();
    const b = base; // a concurrent load() may replace `base`: this save stays relative to what it planned from
    const plan = planParts(state);
    const extra = extraOf(state);
    const core = coreOf(state.schemaVersion, state.meta, state.settings, extra);
    const changed = [...plan].filter(([part, d]) => b.json.get(part) !== d.json);
    const removed = [...b.docs.keys()].filter((part) => !plan.has(part));
    if (!changed.length && !removed.length && b.core === core) return b.savedAt;

    const savedAt = nextSavedAt(b);
    seq += 1;
    const token = `${session}-${seq.toString(36)}`;
    const docs = new Map(b.docs);
    for (const part of removed) docs.delete(part);
    const fresh = [];
    for (const [part, d] of changed) {
      const reuse = reusableDraft(part, d.json, b.key);
      if (reuse) { docs.set(part, reuse); continue; }
      const id = physicalId(part, token);
      docs.set(part, id);
      fresh.push({ part, id, json: d.json, body: partBody(part, d, savedAt) });
    }
    const profile = {
      app: 'mizan', format: PROFILE_FORMAT, schemaVersion: state.schemaVersion, meta: state.meta, settings: state.settings,
      ...(Object.keys(extra).length ? { extra } : {}),
      savedAt, writer, session, parent: b.key.startsWith('raw:') ? null : b.key, docs: sortedObject(docs),
    };
    checkSizes(fresh, profile);
    const ourKey = profileKey(profile);
    const next = { key: ourKey, savedAt, docs, json: new Map([...plan].map(([part, d]) => [part, d.json])), core };

    // 1. the new versions, under new ids: invisible to readers until a profile points to them
    for (const f of fresh) {
      try {
        await withQuotaRelief(() => call(() => dataRef(f.id).set(plain(f.body))), relieveForData);
      } catch (e) {
        if (!refused(e)) { garbage.set(f.id, { since: clock(), grace: ownGcGraceMs }); scheduleGc(ownGcGraceMs); } // it may have landed
        throw e;
      }
      drafts.set(f.id, { part: f.part, json: f.json, baseKey: b.key, writtenAt: clock() });
    }
    const draftIds = [...docs.values()].filter((id) => drafts.has(id));
    const tooOld = () => draftIds.some((id) => !drafts.has(id) || clock() - drafts.get(id).writtenAt >= maxSaveMs);
    if (tooOld()) throw arabicError(MSG.slow, { transient: true, notSent: true });

    // 2. compare-and-swap: the stored profile must still be the one this save planned from
    if ((await storedKey()) !== b.key) throw conflictError();

    // 3. the commit
    lastWritten = savedAt;
    const commitStart = clock();
    try {
      await withQuotaRelief(() => {
        if (tooOld()) throw arabicError(MSG.slow, { transient: true, notSent: true }); // its drafts may be collected
        return call(() => profileRef.set(plain(profile)));
      }, relieveForData);
    } catch (e) {
      if (refused(e)) throw e;
      const outcome = await commitOutcome(ourKey);
      if (outcome !== 'ours') {
        pendingCommit = { key: ourKey, base: next }; // it may still land: checked before the next save
        throw e;
      }
    }

    // 4. settle, then read back: a device that passed its check before our profile landed may have replaced it
    await sleep(settleFor(clock() - commitStart));
    let after = null;
    try { after = await read(() => profileRef.get()); } catch { after = null; } // acknowledged: assume it stands
    if (after && confirmed(after) && !isOursOrAfter(dataOf(after), ourKey)) {
      const since = clock();
      for (const id of draftIds) { drafts.delete(id); garbage.set(id, { since, grace: ownGcGraceMs }); }
      scheduleGc(ownGcGraceMs);
      throw conflictError();
    }
    adoptCommitted(next, b);
    return savedAt;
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

  /** Removes a backup. A listed one first becomes a 'deleting' marker, so it leaves the list at once. */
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

  async function relieveForBackup() {
    if ((await runGc()) > 0) return true;
    return evictOldestBackup(0);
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
      const write = (docId, body) => withQuotaRelief(() => call(() => backupRef(docId).set(body)), relieveForBackup);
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
      const body = dataOf(s);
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
  let watchRef; // key of the first delivery while nothing was loaded (that delivery is the baseline)

  function cancelWatchFire() {
    watchPending = null;
    if (watchTimer !== null) { clearTimeout(watchTimer); watchTimer = null; }
  }

  function fireWatchers() {
    watchTimer = null;
    const pending = watchPending;
    watchPending = null;
    if (!pending || (base && base.key === pending.key)) return; // loaded meanwhile
    for (const fn of [...watchers]) {
      try { fn({ savedAt: pending.savedAt }); } catch { /* a listener's error must not stop the others */ }
    }
  }

  function onProfileSnapshot(snap) {
    const meta = snap && snap.metadata;
    if (meta && (meta.hasPendingWrites === true || meta.fromCache === true)) return; // not confirmed by the server
    const data = dataOf(snap);
    const key = profileKey(data);
    const savedAt = isObj(data) && typeof data.savedAt === 'string' ? data.savedAt : null;
    if (!base && watchRef === undefined) { watchRef = key; return; } // first sight: the baseline
    if (isObj(data) && data.session === session) { cancelWatchFire(); return; } // our own write, however late
    if (key === (base ? base.key : watchRef)) { cancelWatchFire(); return; }
    if (base && savedAt !== null && typeof base.savedAt === 'string' && savedAt < base.savedAt) return; // an older version
    watchPending = { key, savedAt };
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
    /** This device's id as written to the docs (the chat inbox uses it in its claims). */
    deviceId: writer,

    /** State object, or null when the server says nothing is stored. Throws transient / corrupt errors; never writes. */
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

    /** Deletes everything of this uid: the profile first, then data docs, backups (and docs of the format-1 layout). */
    clear() {
      return enqueue(async () => {
        const before = base;
        base = emptyBase(); // our own deletion is not an external save
        pendingCommit = null;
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

    /** Deletes unreferenced versions whose grace period is over. -> number deleted (also runs on its own timer). */
    collectGarbage() { return enqueue(runGc); },

    /** Resolves when no save, garbage collection or backup work is queued (tests, orderly shutdown). */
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
