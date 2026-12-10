// Chat inbox processor (SPEC 14.3): applies the requests Claude queues in data/users/<uid>/lists/inbox through the
// store (full validation) and records the outcome on each request doc.
//
// The db has no transactions, so every step is ordered to stay safe when it is interrupted or races another device:
//   pending -> claimed { claimedBy, claimedAt, claimToken } -> applied | rejected (final: written once the change is saved)
// A batch: read each request from the server (never a cached copy) -> claim it -> read it back (claim and content still
// ours) -> dispatch the batch synchronously in createdAt order (contiguous on the undo stack) -> store.flush() -> only
// when that save worked, write the final statuses (retried with backoff until they land). A claim older than
// INBOX_CLAIM_TTL_MS may be taken over. Transactions a request creates or updates carry the tag `claude:<docId>:<hash>`,
// so a later session or another device finds the change in the saved state and only writes the status.
//
// Safety limits (per local calendar day, counted from the applied request docs of every device and from this
// processor's own work): at most INBOX_DAILY_LIMITS.deletes deletions and INBOX_DAILY_LIMITS.requests changes in all;
// requests over a limit are rejected with an Arabic reason. Before the day's first request that changes or deletes
// recorded data (INBOX_DESTRUCTIVE), the state is copied to a backup with reason 'before-claude'.

import { ValidationError } from '../state/reducer.js';
import { todayISO } from '../core/dates.js';

/** Reducer actions Claude may queue. `fx/setRate` (SPEC 13) is refused by the reducer until it exists there. */
export const INBOX_ACTIONS = [
  'tx/add', 'tx/update', 'tx/delete', 'account/add', 'account/update', 'holding/add', 'holding/update',
  'holding/setPrice', 'goal/add', 'goal/update', 'debt/add', 'debt/update', 'recurring/add', 'recurring/update',
  'budget/set', 'settings/update', 'fx/setRate',
];

/** The only settings keys an inbox `settings/update` may touch. */
export const INBOX_SETTINGS_KEYS = ['metalPrices', 'metalPricesUpdatedAt'];

/** Size caps for one request: its JSON, every text value and every list inside it. */
export const INBOX_LIMITS = Object.freeze({ maxRequestBytes: 16 * 1024, maxTextLength: 500, maxListLength: 120 });

/** A claim older than this may be taken over (its owner probably closed the page). */
export const INBOX_CLAIM_TTL_MS = 2 * 60 * 1000;

/** Per local calendar day: deletions, and changes of any kind (requests whose change was already saved don't count). */
export const INBOX_DAILY_LIMITS = Object.freeze({ deletes: 5, requests: 100 });

/** Requests that change or delete what the user recorded: the day's first one is preceded by a backup. */
export const INBOX_DESTRUCTIVE = Object.freeze([
  'tx/delete', 'tx/update', 'account/update', 'holding/update', 'goal/update', 'debt/update', 'recurring/update',
]);

/** The reason of that backup (storage.saveBackup). */
export const INBOX_BACKUP_REASON = 'before-claude';

const MARKER_PREFIX = 'claude:';
const MAX_MARKERS_PER_TX = 5;
const BATCH_MAX = 20; // below the store's 30-state undo stack, so a whole batch can be undone
const MAX_PASSES = 10;
const PRUNE_AFTER_MS = 30 * 24 * 3600 * 1000;
const PRUNE_MAX_PER_RUN = 20;
const PRUNE_EVERY_MS = 10 * 60 * 1000;
const SCAN_EVERY_MS = 60 * 1000;
const SAME_ENTITY_SLACK_MS = 60 * 1000;
const MAX_CLAIM_SETTLE_MS = 2000;
const NOTE_MAX = 200;
const REPLACING_ACTIONS = ['state/external', 'state/replace', 'state/reset', 'state/init'];

const MSG_BAD_ITEM = 'الطلب مش مكتمل: مفيش عملية صالحة جواه';
const MSG_NOT_ALLOWED = 'نوع العملية دي مش مسموح بيه من Claude';
const MSG_BAD_PAYLOAD = 'بيانات الطلب مش صالحة';
const MSG_SETTINGS_KEYS = 'الإعدادات المسموح بيها من Claude هي أسعار المعادن وتاريخ تحديثها بس';
const MSG_TOO_BIG = 'الطلب كبير أوي (أكتر من 16 كيلوبايت). قسّمه على كذا طلب أصغر.';
const MSG_TEXT_TOO_LONG = 'في نص جوه الطلب أطول من 500 حرف. اختصره وابعت الطلب تاني.';
const MSG_LIST_TOO_LONG = 'في قائمة جوه الطلب فيها أكتر من 120 عنصر. قسّمها على كذا طلب.';
const MSG_GENERIC = 'الطلب مقدرش يتنفذ';
const MSG_DELETE_LIMIT = 'Claude ميقدرش يمسح أكتر من 5 معاملات في اليوم. امسح الباقي بنفسك من صفحة المعاملات.';
const MSG_DAILY_LIMIT = 'Claude ميقدرش ينفّذ أكتر من 100 طلب في اليوم. ابعت الباقي بكرة أو سجّله بنفسك.';
const MSG_BACKUP_FAILED = 'مقدرناش نعمل نسخة احتياطية قبل التعديل ده، فمنفّذناش الطلب. ابعته تاني بعد شوية.';
const TALLY_EVERY_MS = 60 * 1000;

// Add actions: the state collection that receives the new entity and the payload key that describes it.
const ADD_TARGET = {
  'tx/add': ['transactions', 'tx'], 'account/add': ['accounts', 'account'], 'holding/add': ['holdings', 'holding'],
  'goal/add': ['goals', 'goal'], 'debt/add': ['debts', 'debt'], 'recurring/add': ['recurring', 'rule'],
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (state, key) => (state && Array.isArray(state[key]) ? state[key] : []);
const encoder = new TextEncoder();
const randomId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const isValidationError = (e) => e instanceof ValidationError || (!!e && e.name === 'ValidationError');
const fromCache = (snap) => !!(snap && snap.metadata && snap.metadata.fromCache);

function toMs(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isNaN(t) ? NaN : t; }
  return v && typeof v.toMillis === 'function' ? v.toMillis() : NaN;
}

function docsOf(snap) {
  if (!snap) return [];
  if (Array.isArray(snap.docs)) return snap.docs;
  const out = [];
  if (typeof snap.forEach === 'function') snap.forEach((d) => out.push(d));
  return out;
}

function dataOf(d) {
  const data = d && typeof d.data === 'function' ? d.data() : null;
  return isObj(data) ? data : null;
}

// ---------------------------------------------------------------------------
// Request identity: a stable hash of what was asked (createdAt + action), independent of key order
// ---------------------------------------------------------------------------

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  const json = JSON.stringify(v);
  return json === undefined ? 'null' : json;
}

function hash53(text) { // cyrb53
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const fingerprint = (data) => hash53(canonical({ createdAt: data?.createdAt ?? null, action: data?.action ?? null }));

/** The tag a transaction gets when the request doc `id` with this content created or updated it. */
export function inboxMarker(id, data) {
  return `${MARKER_PREFIX}${id}:${fingerprint(data)}`;
}

/** Oldest first; requests without a valid createdAt go last (by id), so the order stays consistent. */
function compareRequests(a, b) {
  const ta = toMs(a.data.createdAt);
  const tb = toMs(b.data.createdAt);
  const ka = Number.isFinite(ta) ? ta : Infinity;
  const kb = Number.isFinite(tb) ? tb : Infinity;
  if (ka !== kb) return ka < kb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Validation of a raw request (independent of the state)
// ---------------------------------------------------------------------------

function limitError(value, depth = 0) {
  if (typeof value === 'string') return value.length > INBOX_LIMITS.maxTextLength ? MSG_TEXT_TOO_LONG : null;
  if (value === null || typeof value !== 'object') return null;
  if (depth > 32) return MSG_BAD_PAYLOAD;
  if (Array.isArray(value) && value.length > INBOX_LIMITS.maxListLength) return MSG_LIST_TOO_LONG;
  for (const [k, v] of Object.entries(value)) {
    if (k.length > INBOX_LIMITS.maxTextLength) return MSG_TEXT_TOO_LONG;
    const e = limitError(v, depth + 1);
    if (e) return e;
  }
  return null;
}

/** Returns { action } (a reducer action, copied) or { error } (Arabic) for a request doc. */
function buildRequest(data) {
  const raw = data.action;
  if (!isObj(raw) || typeof raw.type !== 'string') return { error: MSG_BAD_ITEM };
  if (!INBOX_ACTIONS.includes(raw.type)) return { error: MSG_NOT_ALLOWED };
  let json;
  try { json = JSON.stringify(raw); } catch { return { error: MSG_BAD_PAYLOAD }; }
  if (encoder.encode(json).length > INBOX_LIMITS.maxRequestBytes) return { error: MSG_TOO_BIG };
  const tooLong = limitError(raw);
  if (tooLong) return { error: tooLong };
  const { payload = {} } = JSON.parse(json); // a copy: the state never shares (frozen) objects with the db snapshot
  if (!isObj(payload)) return { error: MSG_BAD_PAYLOAD };
  if (raw.type === 'settings/update') {
    if (Object.keys(payload).some((k) => k !== 'patch') || !isObj(payload.patch)) return { error: MSG_BAD_PAYLOAD };
    const keys = Object.keys(payload.patch);
    if (!keys.length || keys.some((k) => !INBOX_SETTINGS_KEYS.includes(k))) return { error: MSG_SETTINGS_KEYS };
  }
  return { action: { ...payload, type: raw.type } };
}

// ---------------------------------------------------------------------------
// Markers and "was this request already applied?"
// ---------------------------------------------------------------------------

const isMarker = (t) => typeof t === 'string' && t.startsWith(MARKER_PREFIX);

/** User tags (never a forged marker) + the markers already on the tx + this request's marker (the newest few). */
function mergeTags(userTags, existingTags, marker) {
  const plain = (Array.isArray(userTags) ? userTags : []).filter((t) => typeof t === 'string' && !isMarker(t));
  const markers = (Array.isArray(existingTags) ? existingTags : []).filter((t) => isMarker(t) && t !== marker);
  return [...plain, ...markers.slice(-(MAX_MARKERS_PER_TX - 1)), marker];
}

function withMarker(action, marker, state) {
  if (action.type === 'tx/add' && isObj(action.tx)) {
    return { ...action, tx: { ...action.tx, tags: mergeTags(action.tx.tags, [], marker) } };
  }
  if (action.type !== 'tx/update' || !isObj(action.patch)) return action;
  const target = listOf(state, 'transactions').find((t) => t && t.id === action.id);
  const current = target && Array.isArray(target.tags) ? target.tags : [];
  const userTags = action.patch.tags !== undefined ? action.patch.tags : current;
  return { ...action, patch: { ...action.patch, tags: mergeTags(userTags, current, marker) } };
}

function newEntityId(type, before, after) {
  const target = ADD_TARGET[type];
  if (!target) return null;
  const known = new Set(listOf(before, target[0]).map((e) => e && e.id));
  const created = listOf(after, target[0]).find((e) => e && !known.has(e.id));
  return created ? created.id : null;
}

/** How many plain fields of an add payload the entity shares (one nested level); -1 when one of them differs. */
function sameFields(raw, entity, nested = false) {
  if (!isObj(raw) || !isObj(entity)) return 0;
  let compared = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'id' || k === 'createdAt' || v === null || v === undefined || Array.isArray(v)) continue;
    if (isObj(v)) {
      const inner = nested ? 0 : sameFields(v, entity[k], true);
      if (inner < 0) return -1;
      compared += inner;
    } else if (entity[k] !== undefined && entity[k] !== null && typeof entity[k] !== 'object') {
      if (String(v).trim() !== String(entity[k]).trim()) return -1;
      compared += 1;
    }
  }
  return compared;
}

// ---------------------------------------------------------------------------
// The processor
// ---------------------------------------------------------------------------

/**
 * createInboxProcessor({ db, uid, store, onApplied?, deviceId?, now?, retryDelayMs?, maxRetryDelayMs?, claimTtlMs?,
 *   saveBackup?, listBackups? }) -> { start(), stop(), processNow() -> Promise<{ applied, rejected }>, handled() -> ids }
 * saveBackup(state, reason, { day }) / listBackups(): default to store.storage's (the 'before-claude' backup).
 * onApplied({ applied, rejected, recovered, dispatched, before, after, undoable, undo() }) once per saved batch:
 *   applied    requests this batch dispatched (contiguous undo entries; `dispatched` = applied.length);
 *   rejected   requests refused (Arabic `error`);
 *   recovered  requests whose change was already in the state (an earlier session, another device, or an earlier
 *              batch whose save failed): no undo entry belongs to them;
 *   undoable / undo()  live: true / undoes the batch only while the store state is still `after`.
 */
export function createInboxProcessor({
  db, uid, store, onApplied, deviceId, now = () => new Date().toISOString(),
  retryDelayMs = 3000, maxRetryDelayMs = 5 * 60 * 1000, claimTtlMs = INBOX_CLAIM_TTL_MS, saveBackup, listBackups,
} = {}) {
  const collectionPath = `data/users/${uid}/lists/inbox`;
  const me = `${deviceId ? `${String(deviceId)}:` : ''}${randomId()}`; // unique per processor (two tabs never share it)
  const finished = new Map(); // id -> fingerprint of the request whose final status this processor wrote
  const jobs = new Map(); // id -> job: a request this processor owns until its final status is written
  const writeChains = new Map(); // id -> promise (one write at a time per doc)
  let pendingDocs = new Map(); // id -> { data, fp }: the latest server-confirmed snapshot of pending requests
  let takeovers = new Map(); // id -> { data, fp }: claims this processor may take over
  let started = false;
  let generation = 0; // bumped by stop(): a run in progress ends at its next step
  let unsubscribe = null;
  let needSubscribe = false;
  let offStore = [];
  let running = null;
  let rerun = false;
  let runSeq = 0;
  let wakeTimer = null;
  let wakeAt = Infinity;
  let failures = 0;
  let lastPrune = null;
  let scanDueAt = null;
  let tally = { day: null, requests: new Set(), deletes: new Set(), checkedAt: -Infinity }; // today's applied requests
  let backupDay = null; // the local day of the last 'before-claude' backup this processor took or found

  const nowIso = () => { const n = now(); return n instanceof Date ? n.toISOString() : String(n); };
  const nowMs = () => toMs(nowIso());
  const docRef = (id) => db.doc(`${collectionPath}/${id}`);
  const statusOf = () => { try { return store.status() || null; } catch { return null; } };
  const writable = (s) => !!s && s.kind !== 'loading' && !s.readOnly && !s.stale;
  const dropJob = (job) => { if (job && jobs.get(job.id) === job) jobs.delete(job.id); };
  const forget = (id) => { pendingDocs.delete(id); takeovers.delete(id); };

  // ----- timers --------------------------------------------------------------

  function scheduleWake(delayMs) {
    if (!started) return;
    const delay = Math.max(0, Number.isFinite(delayMs) ? delayMs : retryDelayMs);
    const at = Date.now() + delay;
    if (wakeTimer !== null && wakeAt <= at) return;
    if (wakeTimer !== null) clearTimeout(wakeTimer);
    wakeAt = at;
    wakeTimer = setTimeout(() => { wakeTimer = null; wakeAt = Infinity; processNow().catch(() => {}); }, delay);
    if (typeof wakeTimer?.unref === 'function') wakeTimer.unref();
  }

  function backoff() {
    failures += 1;
    let delay = Math.min(maxRetryDelayMs, retryDelayMs * 2 ** Math.min(failures - 1, 20));
    if ([...jobs.values()].some((j) => !j.persisted)) delay = Math.min(delay, claimTtlMs / 3); // keep our claims alive
    scheduleWake(delay);
  }

  // ----- request docs ----------------------------------------------------------

  function writeStatus(id, patch) {
    const next = (writeChains.get(id) || Promise.resolve()).catch(() => {}).then(() => docRef(id).update(patch));
    writeChains.set(id, next);
    const clear = () => { if (writeChains.get(id) === next) writeChains.delete(id); };
    next.then(clear, clear);
    return next;
  }

  /** The server's version of a request doc: { exists, data }, or null when it cannot be read reliably right now. */
  async function readDoc(id) {
    let snap;
    try { snap = await docRef(id).get(); } catch { return null; }
    if (!snap || fromCache(snap)) return null;
    return snap.exists ? { exists: true, data: dataOf(snap) || {} } : { exists: false, data: null };
  }

  /**
   * May this processor work on the candidate now? -> { kind, data, fp, takeover, until }
   * ok: pending, claimed by us, or a claim we may take over | changed: our job's request was edited | gone: deleted
   * or final | lost: our job is claimed by someone else | busy: another processor's live claim | error: no answer.
   */
  async function inspect(c) {
    const read = await readDoc(c.id);
    if (!read) return { kind: 'error' };
    const { data } = read;
    if (!read.exists || (data.status !== 'pending' && data.status !== 'claimed')) return { kind: 'gone' };
    const fp = fingerprint(data);
    const ours = data.status === 'pending' || data.claimedBy === me;
    if (c.job) {
      if (!ours) return { kind: 'lost' };
      return { kind: fp === c.job.fp ? 'ok' : 'changed', data, fp };
    }
    if (data.status === 'pending') return { kind: 'ok', data, fp, takeover: null };
    const expires = toMs(data.claimedAt) + claimTtlMs;
    if (ours || !Number.isFinite(expires) || expires <= nowMs()) return { kind: 'ok', data, fp, takeover: { at: toMs(data.claimedAt) } };
    return { kind: 'busy', until: expires };
  }

  /**
   * Writes our claim, then reads it back. -> { result: ok|gone|lost|changed|error, data }
   * Without transactions two processors can claim at the same moment: we wait about two more round trips before
   * reading back, so a competing claim sent before ours was visible has landed and both read the same last writer.
   */
  async function claim(job) {
    const sentAt = Date.now();
    try {
      await writeStatus(job.id, { status: 'claimed', claimedBy: me, claimToken: job.token, claimedAt: nowIso() });
    } catch { return { result: 'error' }; }
    await pause(Math.min(MAX_CLAIM_SETTLE_MS, 2 * (Date.now() - sentAt)));
    const read = await readDoc(job.id);
    if (!read) return { result: 'error' };
    const d = read.data;
    if (!read.exists || (d.status !== 'pending' && d.status !== 'claimed')) return { result: 'gone' };
    if (d.status !== 'claimed' || d.claimedBy !== me || d.claimToken !== job.token) return { result: 'lost' };
    if (fingerprint(d) !== job.fp) return { result: 'changed', data: d }; // edited while we claimed it
    job.claimedAtMs = Date.now();
    return { result: 'ok' };
  }

  /** Keeps the claims of changes that wait for a save alive, so no other device takes them over meanwhile. */
  async function refreshClaims(active) {
    if (!writable(statusOf())) return; // a stale or read-only store can never save them: let the claims expire
    const due = [...jobs.values()].filter((j) => !j.persisted && Date.now() - j.claimedAtMs >= claimTtlMs / 3);
    await Promise.all(due.map(async (job) => {
      const read = await readDoc(job.id);
      const d = read && read.exists ? read.data : null;
      if (!active() || !d || d.status !== 'claimed' || d.claimedBy !== me || d.claimToken !== job.token) return;
      try {
        await writeStatus(job.id, { claimedAt: nowIso() });
        job.claimedAtMs = Date.now();
      } catch { /* retried on the next pass */ }
    }));
  }

  /** Writes the final status of every job whose outcome is saved (or needs no save). false when one failed. */
  async function writeFinals(active) {
    const due = [...jobs.values()].filter((j) => j.persisted && j.outcome);
    if (!due.length || !active()) return true;
    const done = await Promise.all(due.map((job) => writeStatus(job.id, {
      status: job.outcome.status, error: job.outcome.error || null, appliedAt: nowIso(),
      resultId: job.outcome.resultId || null, appliedBy: me, appliedHash: job.fp,
    }).then(() => true, () => false)));
    due.forEach((job, i) => { if (done[i]) { dropJob(job); finished.set(job.id, job.fp); } });
    return done.every(Boolean);
  }

  // ----- daily limits and the backup before the day's first change ----------------

  const dayOf = (ms) => (Number.isFinite(ms) ? todayISO(new Date(ms)) : null);
  const isDestructive = (job) => !!job.action && INBOX_DESTRUCTIVE.includes(job.action.type);

  /** Today's applied requests from the request docs (every device), read at most once a minute. */
  async function refreshTally(active) {
    const t = nowMs();
    const day = dayOf(t);
    if (tally.day !== day) tally = { day, requests: new Set(), deletes: new Set(), checkedAt: -Infinity };
    if (!day || t - tally.checkedAt < TALLY_EVERY_MS) return;
    tally.checkedAt = t;
    let snap;
    try { snap = await db.collection(collectionPath).where('status', '==', 'applied').get(); } catch { return; }
    if (!active() || !snap || fromCache(snap) || tally.day !== day) return; // this processor's own counts still hold
    for (const d of docsOf(snap)) {
      const data = dataOf(d);
      if (!data || dayOf(toMs(data.appliedAt)) !== day) continue;
      tally.requests.add(d.id);
      if (isObj(data.action) && data.action.type === 'tx/delete') tally.deletes.add(d.id);
    }
  }

  /** Why this new change may not be applied today (Arabic), or null. */
  function overLimit(job) {
    if (tally.requests.has(job.id)) return null; // counted already: dispatched before a save that failed
    if (tally.requests.size >= INBOX_DAILY_LIMITS.requests) return MSG_DAILY_LIMIT;
    if (job.action.type === 'tx/delete' && tally.deletes.size >= INBOX_DAILY_LIMITS.deletes) return MSG_DELETE_LIMIT;
    return null;
  }

  function countApplied(job) {
    tally.requests.add(job.id);
    if (job.action.type === 'tx/delete') tally.deletes.add(job.id);
  }

  /**
   * Before the day's first request that changes or deletes recorded data, a copy of the state goes to the backups
   * (reason 'before-claude', once a day for every device: an existing one of today is enough). false when it failed.
   */
  async function backupFirst(batch, active) {
    const state = store.getState();
    if (!batch.some((j) => !j.dispatched && isDestructive(j) && !findApplied(j, state))) return true;
    const day = dayOf(nowMs());
    if (day && backupDay === day) return true;
    const storage = store.storage || null;
    const save = typeof saveBackup === 'function' ? saveBackup
      : storage && typeof storage.saveBackup === 'function' ? storage.saveBackup.bind(storage) : null;
    if (!save) return true; // a store without storage keeps no backups
    const list = typeof listBackups === 'function' ? listBackups
      : storage && typeof storage.listBackups === 'function' ? storage.listBackups.bind(storage) : null;
    try {
      const metas = list ? await list() : [];
      const ofToday = (b) => b && b.reason === INBOX_BACKUP_REASON && (b.day || dayOf(toMs(b.createdAt))) === day;
      if (day && Array.isArray(metas) && metas.some(ofToday)) { backupDay = day; return true; }
    } catch { /* take one */ }
    if (!active()) return false;
    try {
      await save(store.getState(), INBOX_BACKUP_REASON, day ? { day } : {});
      backupDay = day;
      return true;
    } catch { return false; }
  }

  // ----- store -----------------------------------------------------------------

  /** store.flush(); true only when the state is saved and the store is clean (not stale, no error). */
  async function persist() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let ok = true;
      if (typeof store.flush === 'function') {
        try { ok = (await store.flush()) !== false; } catch { ok = false; }
      }
      const s = statusOf();
      if (!writable(s) || s.error) return false;
      if (ok) return true; // otherwise the user changed something during the save: flush again
    }
    return false;
  }

  /** Is the change of this request already in the state? -> { resultId } or null. */
  function findApplied(job, state) {
    const { action } = job;
    if (action.type === 'tx/add' || action.type === 'tx/update') {
      const tx = listOf(state, 'transactions').find((t) => t && Array.isArray(t.tags) && t.tags.includes(job.marker));
      return tx ? { resultId: action.type === 'tx/add' ? tx.id : null } : null;
    }
    if (action.type === 'tx/delete') { // gone, and started before (by us or by the owner of a claim we took over)
      const gone = !listOf(state, 'transactions').some((t) => t && t.id === action.id);
      return gone && (job.dispatchedIn > 0 || job.takeover) ? { resultId: null } : null;
    }
    const target = ADD_TARGET[action.type];
    if (!target) return null; // updates, prices, budgets, settings: applying them again gives the same result
    const items = listOf(state, target[0]);
    if (job.resultId && items.some((e) => e && e.id === job.resultId)) return { resultId: job.resultId };
    if (!job.takeover) return null;
    // the previous owner may have saved the entity before it vanished: same fields, created after its claim
    const since = Number.isFinite(job.takeover.at) ? job.takeover.at - SAME_ENTITY_SLACK_MS : -Infinity;
    const match = items.find((e) => e && toMs(e.createdAt) >= since && sameFields(action[target[1]], e) > 0);
    return match ? { resultId: match.id } : null;
  }

  const errorText = (e) => (isValidationError(e) && typeof e.message === 'string' && e.message.trim() ? e.message : MSG_GENERIC);

  /**
   * Dispatches the batch synchronously (no await: the user's own actions cannot land in between). Requests over a
   * daily limit, and changes of recorded data when the backup before them failed, are rejected instead.
   */
  function applyBatch(batch, runId, backupFailed = false) {
    const s = statusOf();
    if (!writable(s) || s.error) return { before: null, after: null }; // changed while claiming: retried next pass
    const before = store.getState();
    for (const job of batch) {
      if (job.dispatched) continue; // still in memory from an earlier pass, waiting for a save
      const state = store.getState();
      const found = findApplied(job, state);
      if (found) { job.outcome = { status: 'applied', resultId: found.resultId, recovered: true }; continue; }
      const refusal = (backupFailed && isDestructive(job) ? MSG_BACKUP_FAILED : null) || overLimit(job);
      if (refusal) { job.outcome = { status: 'rejected', error: refusal, resultId: null }; continue; }
      const action = withMarker(job.action, job.marker, state);
      try {
        const next = store.dispatch(action);
        job.resultId = newEntityId(action.type, state, next || store.getState());
        job.dispatched = true;
        job.dispatchedIn = runId;
        job.outcome = { status: 'applied', resultId: job.resultId, recovered: false };
        countApplied(job);
      } catch (e) {
        if (isValidationError(e) && e.field === 'stale') break;
        job.outcome = { status: 'rejected', error: errorText(e), resultId: null };
      }
    }
    return { before, after: store.getState() };
  }

  const entryOf = (id, data, resultId) => ({
    id,
    note: typeof data.note === 'string' ? data.note.slice(0, NOTE_MAX) : '',
    action: isObj(data.action) && typeof data.action.type === 'string' ? data.action.type : null,
    resultId: resultId || null,
  });

  // ----- one pass ----------------------------------------------------------------

  async function scanClaims(active) {
    const t = nowMs();
    if (scanDueAt !== null && t < scanDueAt) return;
    scanDueAt = t + SCAN_EVERY_MS;
    let snap;
    try { snap = await db.collection(collectionPath).where('status', '==', 'claimed').get(); } catch { return; }
    if (!active() || !snap || fromCache(snap)) return;
    const next = new Map();
    let earliest = Infinity;
    for (const d of docsOf(snap)) {
      const data = dataOf(d);
      if (!data || jobs.has(d.id)) continue;
      const expires = toMs(data.claimedAt) + claimTtlMs;
      if (data.claimedBy === me || !Number.isFinite(expires) || expires <= t) next.set(d.id, { data, fp: fingerprint(data) });
      else earliest = Math.min(earliest, expires);
    }
    takeovers = next;
    if (earliest !== Infinity) { // someone else is working on a request: look again when its claim expires
      scanDueAt = Math.min(scanDueAt, earliest);
      scheduleWake(earliest - t + 50);
    }
  }

  /** Every request this processor could work on, oldest first. */
  function candidates() {
    const out = new Map();
    for (const [id, entry] of [...pendingDocs, ...takeovers]) {
      if (!jobs.has(id) && !out.has(id) && finished.get(id) !== entry.fp) out.set(id, { id, data: entry.data, fp: entry.fp, job: null });
    }
    for (const job of jobs.values()) if (!job.persisted) out.set(job.id, { id: job.id, data: job.data, fp: job.fp, job });
    return [...out.values()].sort(compareRequests);
  }

  /** The request was edited after we took it: drop our job and look at the new version as a new request. */
  function requeue(c, data) {
    dropJob(c.job);
    (data.status === 'pending' ? pendingDocs : takeovers).set(c.id, { data, fp: fingerprint(data) });
  }

  /** The job of a request we may own (registered before the claim is written, so a failed claim is retried). */
  function takeJob(c, r, action) {
    if (c.job) return c.job;
    const job = {
      id: c.id, data: r.data, fp: r.fp, token: randomId(), action, marker: inboxMarker(c.id, r.data),
      takeover: r.takeover || null, dispatched: false, dispatchedIn: 0, resultId: null, outcome: null,
      persisted: false, claimedAtMs: 0,
    };
    jobs.set(job.id, job);
    takeovers.delete(job.id);
    return job;
  }

  /**
   * One batch. -> 'stopped' | 'waiting' (store not writable: its status event wakes us) | 'blocked' (something failed:
   * retry with backoff) | 'more' (more requests are ready: run again now) | 'idle' | 'progress'
   */
  async function runOnce(total, active) {
    let failed = !(await writeFinals(active));
    if (!active()) return 'stopped';
    if (needSubscribe) subscribe();
    await refreshClaims(active);
    const s = statusOf();
    if (!active()) return 'stopped';
    if (!writable(s)) return failed ? 'blocked' : 'waiting';
    if (s.error && !(await persist())) return 'blocked'; // a failed save is retried first, never piled upon
    if (active()) await scanClaims(active);
    if (!active()) return 'stopped';
    const all = candidates();
    if (!all.length) return failed ? 'blocked' : 'idle';
    const list = all.slice(0, BATCH_MAX);
    let more = all.length > list.length;
    const rejected = [];

    // 1. the server's version of each request, in order; stop at the first one we cannot own now
    const inspected = await Promise.all(list.map(inspect));
    if (!active()) return 'stopped';
    const ready = [];
    for (const [i, c] of list.entries()) {
      const r = inspected[i];
      if (r.kind === 'gone' || r.kind === 'lost') { dropJob(c.job); forget(c.id); continue; }
      if (r.kind === 'changed') { requeue(c, r.data); more = true; break; }
      if (r.kind === 'busy') { scheduleWake(r.until - nowMs() + 50); more = false; break; }
      if (r.kind === 'error') { failed = true; break; }
      const built = buildRequest(r.data);
      ready.push({ c, r, action: built.action || null, error: built.error || null });
    }

    // 2. claim and confirm; requests after one we could not claim wait for the next pass (order). A refused request
    //    is claimed too, so a correction Claude writes meanwhile is judged instead of being stamped 'rejected'.
    const claims = await Promise.all(ready.map(async (x) => {
      const job = takeJob(x.c, x.r, x.action);
      return { job, error: x.error, res: await claim(job) };
    }));
    if (!active()) return 'stopped';
    const batch = [];
    let open = true;
    for (const { job, error, res } of claims) {
      if (res.result === 'ok' && error) { // refused as it stands: only its final status remains to be written
        job.outcome = { status: 'rejected', error, resultId: null };
        job.persisted = true;
        rejected.push({ ...entryOf(job.id, job.data, null), error });
        continue;
      }
      if (res.result === 'ok') { if (open) batch.push(job); else more = true; continue; }
      if (res.result === 'gone' || res.result === 'lost') { dropJob(job); forget(job.id); continue; }
      if (res.result === 'changed') { requeue({ id: job.id, job }, res.data); more = true; }
      else failed = true; // the job stays: its claim is written again on the next pass
      if (!error) { open = false; more = true; } // a refused request changes nothing: it never holds back later ones
    }

    // 3. apply, save, report, then write the outcomes
    runSeq += 1;
    const applied = [];
    const recovered = [];
    let before = null;
    let after = null;
    if (batch.length) {
      await refreshTally(active);
      const backedUp = await backupFirst(batch, active);
      if (!active()) return 'stopped';
      ({ before, after } = applyBatch(batch, runSeq, !backedUp));
      const saved = await persist();
      if (!active()) return 'stopped';
      if (!saved) {
        for (const job of batch) if (!job.dispatched) job.outcome = null; // judged again on the state that gets saved
        failed = true;
      } else {
        for (const job of batch.filter((j) => j.outcome)) {
          job.persisted = true;
          const entry = entryOf(job.id, job.data, job.outcome.resultId);
          if (job.outcome.status === 'rejected') rejected.push({ ...entry, error: job.outcome.error });
          else (job.outcome.recovered || job.dispatchedIn !== runSeq ? recovered : applied).push(entry);
        }
      }
    }
    total.applied += applied.length + recovered.length;
    total.rejected += rejected.length;
    const count = applied.length;
    const undoable = () => count > 0 && store.getState() === after && typeof store.undo === 'function';
    if (applied.length || rejected.length || recovered.length) {
      try {
        onApplied?.({
          applied, rejected, recovered, dispatched: count, before, after,
          get undoable() { return undoable(); }, // false as soon as anything else changed the state
          undo: () => {
            if (!undoable()) return false;
            for (let i = 0; i < count; i += 1) store.undo();
            return true;
          },
        });
      } catch { /* UI errors must not stop the inbox */ }
    }
    if (!(await writeFinals(active))) failed = true;
    if (!active()) return 'stopped';
    if (failed) return 'blocked';
    return more ? 'more' : 'progress';
  }

  /** Deletes applied/rejected docs older than 30 days: at most 20 per run, at most every 10 minutes. */
  async function maybePrune(active) {
    const t = nowMs();
    if (!Number.isFinite(t) || (lastPrune !== null && t - lastPrune < PRUNE_EVERY_MS)) return;
    lastPrune = t;
    let deleted = 0;
    for (const status of ['applied', 'rejected']) {
      if (deleted >= PRUNE_MAX_PER_RUN || !active()) return;
      let snap = null;
      try { snap = await db.collection(collectionPath).where('status', '==', status).get(); } catch { /* next run */ }
      for (const d of docsOf(snap)) {
        if (deleted >= PRUNE_MAX_PER_RUN || !active()) return;
        const data = dataOf(d);
        const when = toMs(data?.appliedAt ?? data?.createdAt);
        if (!Number.isFinite(when) || when >= t - PRUNE_AFTER_MS) continue;
        try { await docRef(d.id).delete(); deleted += 1; } catch { /* retried next run */ }
      }
    }
  }

  function processNow() {
    if (running) { rerun = true; return running; }
    const gen = generation;
    const active = () => started && gen === generation;
    const run = (async () => {
      const total = { applied: 0, rejected: 0 };
      try {
        let passes = 0;
        let blocked = false;
        do {
          rerun = false;
          if (!active()) break;
          const outcome = await runOnce(total, active);
          passes += 1;
          if (outcome === 'blocked') { blocked = true; backoff(); break; }
          if (outcome === 'more') rerun = true;
          if (outcome === 'idle' || outcome === 'progress' || outcome === 'more') failures = 0;
          // prune only when idle; a request that arrives meanwhile sets `rerun` and gets its own pass
          if (!rerun && active()) await maybePrune(active).catch(() => {});
        } while (rerun && active() && passes < MAX_PASSES);
        // a blocked run's backoff timer picks up whatever arrived meanwhile
        if (!blocked && rerun && active()) scheduleWake(retryDelayMs);
        return total;
      } finally {
        running = null;
      }
    })();
    running = run;
    return run;
  }

  // ----- events --------------------------------------------------------------------

  function onSnapshot(snap) {
    if (!started || fromCache(snap)) return; // a cached list may show requests that were already taken
    const next = new Map();
    for (const d of docsOf(snap)) {
      const data = dataOf(d);
      if (data) next.set(d.id, { data, fp: fingerprint(data) });
    }
    pendingDocs = next;
    processNow().catch(() => {});
  }

  function subscribe() {
    needSubscribe = false;
    try { unsubscribe?.(); } catch { /* ignore */ }
    unsubscribe = null;
    const onError = () => { if (started) { needSubscribe = true; backoff(); } }; // the listener is gone: subscribe again
    try {
      const off = db.collection(collectionPath).where('status', '==', 'pending').onSnapshot(onSnapshot, onError);
      unsubscribe = typeof off === 'function' ? off : null;
    } catch { onError(); }
  }

  const hasWork = () => jobs.size > 0 || takeovers.size > 0 || [...pendingDocs].some(([id, e]) => finished.get(id) !== e.fp);

  function onStoreStatus(s) {
    if (started && writable(s) && !s.error && hasWork()) processNow().catch(() => {});
  }

  // A replaced state may no longer hold a change that is not saved yet: look for it again before confirming it.
  // (An undo is the user's choice: the request still counts as applied, as with an undo after the toast.)
  function onStoreChange(_state, action) {
    if (!REPLACING_ACTIONS.includes(action && action.type)) return;
    for (const job of jobs.values()) if (job.dispatched && !job.persisted) { job.dispatched = false; job.outcome = null; }
  }

  function start() {
    if (started) return;
    started = true;
    subscribe();
    if (typeof store.onStatus === 'function') offStore.push(store.onStatus(onStoreStatus));
    if (typeof store.subscribe === 'function') offStore.push(store.subscribe(onStoreChange));
  }

  function stop() {
    if (!started) return;
    started = false;
    generation += 1; // a run in progress stops at its next step
    needSubscribe = false;
    for (const off of [unsubscribe, ...offStore]) { try { if (typeof off === 'function') off(); } catch { /* ignore */ } }
    unsubscribe = null;
    offStore = [];
    if (wakeTimer !== null) { clearTimeout(wakeTimer); wakeTimer = null; wakeAt = Infinity; }
  }

  return { start, stop, processNow, handled: () => [...new Set([...finished.keys(), ...jobs.keys()])] };
}
