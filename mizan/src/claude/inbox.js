// Chat inbox processor (SPEC 14.3): applies the requests Claude queues in data/users/<uid>/lists/inbox through the
// store (full validation) and records the outcome on each request doc.
//
// The db has no transactions, so every step is ordered to stay safe when it is interrupted or races another device:
//   pending    nobody has applied the request.
//   claimed    one processor took it ({ claimedBy, claimedAt, claimToken }); its change may or may not be saved yet.
//              A claim older than INBOX_CLAIM_TTL_MS may be taken over; the new owner first looks for the change.
//   applied | rejected   final, written only after the state that holds the change was saved.
// One batch: read each request from the server (never a cached copy) -> claim it -> read it again to confirm the
// claim and that the request did not change -> dispatch the confirmed requests synchronously in createdAt order (they
// sit together on the undo stack) -> store.flush() -> only when that save worked, write the final statuses (retried
// with backoff until they land). Transactions a request creates or updates carry the tag `claude:<docId>:<hash>`, so a
// later session or another device recognizes the change in the saved state and only writes the status.

import { ValidationError } from '../state/reducer.js';

/** Reducer actions Claude may queue. `fx/setRate` (SPEC 13) is refused by the reducer until it exists there. */
export const INBOX_ACTIONS = [
  'tx/add', 'tx/update', 'tx/delete',
  'account/add', 'account/update',
  'holding/add', 'holding/update', 'holding/setPrice',
  'goal/add', 'goal/update',
  'debt/add', 'debt/update',
  'recurring/add', 'recurring/update',
  'budget/set',
  'settings/update',
  'fx/setRate',
];

/** The only settings keys an inbox `settings/update` may touch. */
export const INBOX_SETTINGS_KEYS = ['metalPrices', 'metalPricesUpdatedAt'];

/** Size caps for one request: its JSON, every text value and every list inside it. */
export const INBOX_LIMITS = Object.freeze({ maxRequestBytes: 16 * 1024, maxTextLength: 500, maxListLength: 120 });

/** A claim older than this may be taken over (its owner probably closed the page). */
export const INBOX_CLAIM_TTL_MS = 2 * 60 * 1000;

const MARKER_PREFIX = 'claude:';
const MAX_MARKERS_PER_TX = 5;
const BATCH_MAX = 20; // below the store's 30-state undo stack, so a whole batch can be undone
const MAX_PASSES = 10;
const PRUNE_AFTER_MS = 30 * 24 * 3600 * 1000;
const PRUNE_MAX_PER_RUN = 20;
const PRUNE_EVERY_MS = 10 * 60 * 1000;
const SCAN_EVERY_MS = 60 * 1000;
const RETRY_DELAY_MS = 3000;
const MAX_RETRY_DELAY_MS = 5 * 60 * 1000;
const SAME_ENTITY_SLACK_MS = 60 * 1000;
const MAX_CLAIM_SETTLE_MS = 2000;
const NOTE_MAX = 200;

const MSG_BAD_ITEM = 'الطلب مش مكتمل: مفيش عملية صالحة جواه';
const MSG_NOT_ALLOWED = 'نوع العملية دي مش مسموح بيه من Claude';
const MSG_BAD_PAYLOAD = 'بيانات الطلب مش صالحة';
const MSG_SETTINGS_KEYS = 'الإعدادات المسموح بيها من Claude هي أسعار المعادن وتاريخ تحديثها بس';
const MSG_TOO_BIG = 'الطلب كبير أوي (أكتر من 16 كيلوبايت). قسّمه على كذا طلب أصغر.';
const MSG_TEXT_TOO_LONG = 'في نص جوه الطلب أطول من 500 حرف. اختصره وابعت الطلب تاني.';
const MSG_LIST_TOO_LONG = 'في قائمة جوه الطلب فيها أكتر من 120 عنصر. قسّمها على كذا طلب.';
const MSG_GENERIC = 'الطلب مقدرش يتنفذ';

// Add actions: the state collection that receives the new entity and the payload key that describes it.
const ADD_TARGET = {
  'tx/add': ['transactions', 'tx'],
  'account/add': ['accounts', 'account'],
  'holding/add': ['holdings', 'holding'],
  'goal/add': ['goals', 'goal'],
  'debt/add': ['debts', 'debt'],
  'recurring/add': ['recurring', 'rule'],
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (state, key) => (state && Array.isArray(state[key]) ? state[key] : []);
const encoder = new TextEncoder();
const randomId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const isValidationError = (e) => e instanceof ValidationError || (!!e && e.name === 'ValidationError');

function toMs(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isNaN(t) ? NaN : t; }
  if (v && typeof v.toMillis === 'function') return v.toMillis();
  return NaN;
}

const docsOf = (snap) => {
  if (!snap) return [];
  if (Array.isArray(snap.docs)) return snap.docs;
  const out = [];
  if (typeof snap.forEach === 'function') snap.forEach((d) => out.push(d));
  return out;
};
const dataOf = (d) => {
  const data = d && typeof d.data === 'function' ? d.data() : null;
  return isObj(data) ? data : null;
};

// ---------------------------------------------------------------------------
// Request identity: a stable hash of what was asked, independent of key order and of the status fields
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

function compareRequests(a, b) {
  const ta = toMs(a.data.createdAt);
  const tb = toMs(b.data.createdAt);
  const ka = Number.isFinite(ta) ? ta : Infinity; // undated requests go last, so the order stays consistent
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
  if (Array.isArray(value)) {
    if (value.length > INBOX_LIMITS.maxListLength) return MSG_LIST_TOO_LONG;
    for (const v of value) { const e = limitError(v, depth + 1); if (e) return e; }
    return null;
  }
  for (const [k, v] of Object.entries(value)) {
    if (k.length > INBOX_LIMITS.maxTextLength) return MSG_TEXT_TOO_LONG;
    const e = limitError(v, depth + 1);
    if (e) return e;
  }
  return null;
}

/** Returns { action } (a reducer action) or { error } (Arabic) for a request doc. */
function buildRequest(data) {
  const raw = data.action;
  if (!isObj(raw) || typeof raw.type !== 'string') return { error: MSG_BAD_ITEM };
  if (!INBOX_ACTIONS.includes(raw.type)) return { error: MSG_NOT_ALLOWED };
  let json;
  try { json = JSON.stringify(raw); } catch { return { error: MSG_BAD_PAYLOAD }; }
  if (encoder.encode(json).length > INBOX_LIMITS.maxRequestBytes) return { error: MSG_TOO_BIG };
  const tooLong = limitError(raw);
  if (tooLong) return { error: tooLong };
  const copy = JSON.parse(json); // the state never shares (possibly frozen) objects with the db snapshot
  const payload = copy.payload === undefined ? {} : copy.payload;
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
  if (action.type === 'tx/update' && isObj(action.patch)) {
    const target = listOf(state, 'transactions').find((t) => t && t.id === action.id);
    const current = target && Array.isArray(target.tags) ? target.tags : [];
    const userTags = action.patch.tags !== undefined ? action.patch.tags : current;
    return { ...action, patch: { ...action.patch, tags: mergeTags(userTags, current, marker) } };
  }
  return action;
}

function newEntityId(type, before, after) {
  const target = ADD_TARGET[type];
  if (!target) return null;
  const known = new Set(listOf(before, target[0]).map((e) => e && e.id));
  const created = listOf(after, target[0]).find((e) => e && !known.has(e.id));
  return created ? created.id : null;
}

/** Same entity as the add payload describes? Compares the plain fields the payload gives (one nested level). */
function sameFields(raw, entity, nested = false) {
  if (!isObj(raw) || !isObj(entity)) return 0;
  let compared = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'id' || k === 'createdAt' || v === null || v === undefined || Array.isArray(v)) continue;
    if (isObj(v)) {
      if (nested) continue;
      const inner = sameFields(v, entity[k], true);
      if (inner < 0) return -1;
      compared += inner;
      continue;
    }
    if (entity[k] === undefined || entity[k] === null || typeof entity[k] === 'object') continue;
    if (String(v).trim() !== String(entity[k]).trim()) return -1;
    compared += 1;
  }
  return compared;
}

// ---------------------------------------------------------------------------
// The processor
// ---------------------------------------------------------------------------

/**
 * createInboxProcessor({ db, uid, store, onApplied?, deviceId?, now?, retryDelayMs?, maxRetryDelayMs?, claimTtlMs? })
 *   -> { start(), stop(), processNow() -> Promise<{ applied, rejected }>, handled() -> ids }
 * onApplied({ applied, rejected, recovered, dispatched, before, after, undoable, undo }) is called once per saved batch:
 *   applied    requests dispatched by this batch (one undo entry each, contiguous: `dispatched` = applied.length);
 *   rejected   requests refused (Arabic `error`);
 *   recovered  requests whose change was already in the state (an earlier session, another device, or an earlier
 *              batch whose save failed): no undo entry belongs to them;
 *   before / after   the store state before and after this batch's dispatches;
 *   undoable / undo()  true / undoes the batch only while the store state is still `after` (nothing happened since).
 */
export function createInboxProcessor({
  db, uid, store, onApplied, deviceId,
  now = () => new Date().toISOString(),
  retryDelayMs = RETRY_DELAY_MS, maxRetryDelayMs = MAX_RETRY_DELAY_MS, claimTtlMs = INBOX_CLAIM_TTL_MS,
} = {}) {
  const collectionPath = `data/users/${uid}/lists/inbox`;
  const me = `${deviceId ? `${String(deviceId)}:` : ''}${randomId()}`; // unique per processor (two tabs never share it)
  const finished = new Map(); // id -> fingerprint of the request whose final status this processor wrote
  const jobs = new Map(); // id -> job: claimed by this processor, final status not written yet
  const writeChains = new Map(); // id -> promise (one write at a time per doc)
  let pendingDocs = new Map(); // id -> { data, fp } from the latest server-confirmed snapshot of pending requests
  let takeovers = new Map(); // id -> { data, fp }: claims this processor may take over
  let started = false;
  let generation = 0;
  let unsubscribe = null;
  let needSubscribe = false;
  let offStatus = null;
  let offState = null;
  let running = null;
  let rerun = false;
  let runSeq = 0;
  let wakeTimer = null;
  let wakeAt = Infinity;
  let failures = 0;
  let lastPrune = null;
  let scanDueAt = null;

  const nowIso = () => { const n = now(); return n instanceof Date ? n.toISOString() : String(n); };
  const nowMs = () => toMs(nowIso());
  const docRef = (id) => db.doc(`${collectionPath}/${id}`);
  const statusOf = () => { try { return store.status() || null; } catch { return null; } };
  const writable = (s) => !!s && s.kind !== 'loading' && !s.readOnly && !s.stale;

  // ----- timers ------------------------------------------------------------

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

  const holdsClaims = () => [...jobs.values()].some((j) => !j.persisted);

  function backoff() {
    failures += 1;
    let delay = Math.min(maxRetryDelayMs, retryDelayMs * 2 ** Math.min(failures - 1, 20));
    if (holdsClaims()) delay = Math.min(delay, claimTtlMs / 3); // come back in time to keep our claims alive
    scheduleWake(delay);
  }

  // ----- db helpers ----------------------------------------------------------

  function writeStatus(id, patch) {
    const prev = writeChains.get(id) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => docRef(id).update(patch));
    writeChains.set(id, next);
    const clear = () => { if (writeChains.get(id) === next) writeChains.delete(id); };
    next.then(clear, clear);
    return next;
  }

  /** The server's version of a request doc: { exists, data }, or null when it cannot be read reliably right now. */
  async function readDoc(id) {
    let snap;
    try { snap = await docRef(id).get(); } catch { return null; }
    if (!snap || (snap.metadata && snap.metadata.fromCache)) return null;
    if (!snap.exists) return { exists: false, data: null };
    return { exists: true, data: dataOf(snap) || {} };
  }

  /**
   * May this processor work on the candidate now? -> { kind, data, fp, takeover, until }
   * ok: pending, or claimed by this processor, or a claim we may take over | changed: our job's request was edited |
   * gone: deleted or final | lost: our job is claimed by someone else | busy: another processor's live claim |
   * error: no reliable answer right now.
   */
  async function inspect(c) {
    const read = await readDoc(c.id);
    if (!read) return { kind: 'error' };
    if (!read.exists) return { kind: 'gone' };
    const { data } = read;
    const fp = fingerprint(data);
    if (data.status !== 'pending' && data.status !== 'claimed') return { kind: 'gone' };
    const ours = data.status === 'pending' || data.claimedBy === me;
    if (c.job) {
      if (!ours) return { kind: 'lost' };
      return fp === c.job.fp ? { kind: 'ok', data, fp } : { kind: 'changed', data, fp };
    }
    if (data.status === 'pending') return { kind: 'ok', data, fp, takeover: null };
    const expires = toMs(data.claimedAt) + claimTtlMs;
    if (ours || !Number.isFinite(expires) || expires <= nowMs()) {
      return { kind: 'ok', data, fp, takeover: { at: toMs(data.claimedAt) } };
    }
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
    if (!read.exists) return { result: 'gone' };
    const d = read.data;
    if (d.status !== 'pending' && d.status !== 'claimed') return { result: 'gone' };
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
      if (!active() || !read || !read.exists) return;
      const d = read.data;
      if (d.status !== 'claimed' || d.claimedBy !== me || d.claimToken !== job.token) return;
      try {
        await writeStatus(job.id, { claimedAt: nowIso() });
        job.claimedAtMs = Date.now();
      } catch { /* retried on the next pass */ }
    }));
  }

  function finalPatch(outcome, fp) {
    return {
      status: outcome.status,
      error: outcome.error || null,
      appliedAt: nowIso(),
      resultId: outcome.resultId || null,
      appliedBy: me,
      appliedHash: fp,
    };
  }

  // ----- store helpers -------------------------------------------------------

  /** store.flush(); true only when the state is saved and the store is clean (not stale, no error). */
  async function persist() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let ok = true;
      if (typeof store.flush === 'function') {
        try { ok = (await store.flush()) !== false; } catch { ok = false; }
      }
      const s = statusOf();
      if (!writable(s) || s.error) return false;
      if (ok) return true;
      // no error: the user changed something while we saved; that change is saved by the next flush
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
    if (action.type === 'tx/delete') {
      // gone, and this request was started before (by this processor or by the owner of a claim we took over)
      const gone = !listOf(state, 'transactions').some((t) => t && t.id === action.id);
      return gone && (job.everDispatched || job.takeover) ? { resultId: null } : null;
    }
    const target = ADD_TARGET[action.type];
    if (!target) return null; // updates, prices, budgets, settings: applying them again gives the same result
    const items = listOf(state, target[0]);
    if (job.resultId && items.some((e) => e && e.id === job.resultId)) return { resultId: job.resultId };
    if (job.takeover) {
      // the previous owner may have saved the entity before it vanished: same fields, created after its claim
      const since = Number.isFinite(job.takeover.at) ? job.takeover.at - SAME_ENTITY_SLACK_MS : -Infinity;
      const raw = action[target[1]];
      const match = items.find((e) => e && toMs(e.createdAt) >= since && sameFields(raw, e) > 0);
      if (match) return { resultId: match.id };
    }
    return null;
  }

  function errorText(e) {
    return isValidationError(e) && typeof e.message === 'string' && e.message.trim() ? e.message : MSG_GENERIC;
  }

  /** Dispatches the batch synchronously (no await: the user's own actions cannot land in between). */
  function applyBatch(batch, runId) {
    const out = { before: null, after: null, dispatched: 0 };
    const s = statusOf();
    if (!writable(s) || s.error) return out; // changed while claiming: the claims stay, the next pass retries
    out.before = store.getState();
    for (const job of batch) {
      if (job.dispatched) continue; // still in memory from an earlier pass, waiting for a save
      const state = store.getState();
      const found = findApplied(job, state);
      if (found) { job.outcome = { status: 'applied', resultId: found.resultId, recovered: true }; continue; }
      const action = withMarker(job.action, job.marker, state);
      try {
        const next = store.dispatch(action);
        job.resultId = newEntityId(action.type, state, next || store.getState());
        job.dispatched = true;
        job.everDispatched = true;
        job.dispatchedIn = runId;
        job.outcome = { status: 'applied', resultId: job.resultId, recovered: false };
        out.dispatched += 1;
      } catch (e) {
        if (isValidationError(e) && e.field === 'stale') break;
        job.outcome = { status: 'rejected', error: errorText(e), resultId: null };
      }
    }
    out.after = store.getState();
    return out;
  }

  const entryOf = (id, data, type, resultId) => ({
    id,
    note: typeof data.note === 'string' ? data.note.slice(0, NOTE_MAX) : '',
    action: type,
    resultId: resultId || null,
  });

  // ----- one pass ------------------------------------------------------------

  /** Writes the final status of every job whose change is saved. false when one of them failed. */
  async function writeFinals(active) {
    const due = [...jobs.values()].filter((j) => j.persisted && j.outcome);
    if (!due.length || !active()) return true;
    const results = await Promise.all(due.map((job) => writeStatus(job.id, finalPatch(job.outcome, job.fp)).then(() => true, () => false)));
    let ok = true;
    due.forEach((job, i) => {
      if (!results[i]) { ok = false; return; }
      if (jobs.get(job.id) === job) jobs.delete(job.id);
      finished.set(job.id, job.fp);
    });
    return ok;
  }

  async function scanClaims(active) {
    const t = nowMs();
    if (scanDueAt !== null && t < scanDueAt) return;
    scanDueAt = t + SCAN_EVERY_MS;
    let snap;
    try { snap = await db.collection(collectionPath).where('status', '==', 'claimed').get(); } catch { return; }
    if (!active() || !snap || (snap.metadata && snap.metadata.fromCache)) return;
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
    const add = (id, entry) => {
      if (jobs.has(id) || out.has(id) || finished.get(id) === entry.fp) return;
      out.set(id, { id, data: entry.data, fp: entry.fp, job: null });
    };
    for (const [id, entry] of pendingDocs) add(id, entry);
    for (const [id, entry] of takeovers) add(id, entry);
    for (const job of jobs.values()) if (!job.persisted) out.set(job.id, { id: job.id, data: job.data, fp: job.fp, job });
    return [...out.values()].sort(compareRequests);
  }

  function dropJob(job) {
    if (job && jobs.get(job.id) === job) jobs.delete(job.id);
  }

  function forget(id) {
    pendingDocs.delete(id);
    takeovers.delete(id);
  }

  /** The request was edited after we took it: drop our job and look at the new version as a new request. */
  function requeue(c, data) {
    dropJob(c.job);
    const entry = { data, fp: fingerprint(data) };
    if (data.status === 'pending') pendingDocs.set(c.id, entry);
    else takeovers.set(c.id, entry);
  }

  /** The job of a request we may own (registered before the claim is written, so a failed claim is retried). */
  function takeJob(c, r, action) {
    if (c.job) return c.job;
    const job = {
      id: c.id, data: r.data, fp: r.fp, token: randomId(), action, marker: inboxMarker(c.id, r.data),
      takeover: r.takeover || null, dispatched: false, everDispatched: false, dispatchedIn: 0,
      resultId: null, outcome: null, persisted: false, claimedAtMs: 0,
    };
    jobs.set(job.id, job);
    takeovers.delete(job.id);
    return job;
  }

  async function writeRejections(list) {
    const results = await Promise.all(list.map((x) => writeStatus(x.id, finalPatch({ status: 'rejected', error: x.error }, x.fp))
      .then(() => true, () => false)));
    const written = [];
    list.forEach((x, i) => {
      if (!results[i]) return;
      dropJob(x.job);
      finished.set(x.id, x.fp);
      forget(x.id);
      written.push({ ...entryOf(x.id, x.data, isObj(x.data.action) ? x.data.action.type : undefined, null), error: x.error });
    });
    return { written, ok: written.length === list.length };
  }

  function notify(payload) {
    if (!payload.applied.length && !payload.rejected.length && !payload.recovered.length) return;
    try { onApplied?.(payload); } catch { /* UI errors must not stop the inbox */ }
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
    if (!active()) return 'stopped';

    const s = statusOf();
    if (!writable(s)) return failed ? 'blocked' : 'waiting';
    if (s.error && !(await persist())) return 'blocked'; // a failed save is retried first, never piled upon
    if (!active()) return 'stopped';

    await scanClaims(active);
    if (!active()) return 'stopped';
    const all = candidates();
    if (!all.length) return failed ? 'blocked' : 'idle';
    const list = all.slice(0, BATCH_MAX);
    let more = all.length > list.length;

    // 1. the server's version of each request, in order; stop at the first one we cannot own now
    const inspected = await Promise.all(list.map(inspect));
    if (!active()) return 'stopped';
    const ready = [];
    const refused = [];
    for (let i = 0; i < list.length; i += 1) {
      const c = list[i];
      const r = inspected[i];
      if (r.kind === 'gone') { dropJob(c.job); forget(c.id); continue; }
      if (r.kind === 'lost') { dropJob(c.job); forget(c.id); continue; } // another processor owns it now
      if (r.kind === 'changed') { requeue(c, r.data); more = true; break; }
      if (r.kind === 'busy') { scheduleWake(r.until - nowMs() + 50); more = false; break; }
      if (r.kind === 'error') { failed = true; break; }
      const built = buildRequest(r.data);
      if (built.error) refused.push({ id: c.id, data: r.data, fp: r.fp, error: built.error, job: c.job });
      else ready.push({ c, r, action: built.action });
    }

    // 2. claim and confirm; requests after one we could not claim wait for the next pass (order)
    const [rejection, claims] = await Promise.all([
      writeRejections(refused),
      Promise.all(ready.map(async (x) => {
        const job = takeJob(x.c, x.r, x.action);
        return { x, job, res: await claim(job) };
      })),
    ]);
    if (!rejection.ok) failed = true;
    if (!active()) return 'stopped';
    const batch = [];
    let open = true;
    for (const { x, job, res } of claims) {
      if (res.result === 'ok') { if (open) batch.push(job); else more = true; continue; }
      if (res.result === 'gone' || res.result === 'lost') { dropJob(job); forget(x.c.id); continue; }
      if (res.result === 'changed') requeue({ id: job.id, job }, res.data);
      else failed = true; // the job stays: the claim is written again on the next pass
      open = false;
      more = true;
    }

    // 3. apply, save, then report and write the outcomes
    runSeq += 1;
    const runId = runSeq;
    const applied = [];
    const recovered = [];
    const rejected = [...rejection.written];
    let applyResult = { before: null, after: null, dispatched: 0 };
    if (batch.length) {
      applyResult = applyBatch(batch, runId);
      const saved = await persist();
      if (!active()) return 'stopped';
      if (!saved) {
        for (const job of batch) if (!job.dispatched) job.outcome = null; // judged again on the state that gets saved
        failed = true;
      } else {
        for (const job of batch) {
          if (!job.outcome) continue;
          job.persisted = true;
          const entry = entryOf(job.id, job.data, job.action.type, job.outcome.resultId);
          if (job.outcome.status === 'rejected') rejected.push({ ...entry, error: job.outcome.error });
          else if (!job.outcome.recovered && job.dispatchedIn === runId) applied.push(entry);
          else recovered.push(entry);
        }
      }
    }
    total.applied += applied.length + recovered.length;
    total.rejected += rejected.length;
    const { before, after } = applyResult;
    const count = applied.length;
    const undoable = () => count > 0 && store.getState() === after && typeof store.undo === 'function';
    notify({
      applied, rejected, recovered, dispatched: count, before, after,
      get undoable() { return undoable(); }, // false as soon as anything else changed the state
      undo: () => {
        if (!undoable()) return false;
        for (let i = 0; i < count; i += 1) store.undo();
        return true;
      },
    });
    if (!(await writeFinals(active))) failed = true;
    if (!active()) return 'stopped';
    if (failed) return 'blocked';
    return more ? 'more' : 'progress';
  }

  async function prune(active) {
    const cutoff = nowMs() - PRUNE_AFTER_MS;
    if (!Number.isFinite(cutoff)) return 0;
    let deleted = 0;
    for (const status of ['applied', 'rejected']) {
      if (deleted >= PRUNE_MAX_PER_RUN || !active()) break;
      let snap;
      try { snap = await db.collection(collectionPath).where('status', '==', status).get(); } catch { continue; }
      for (const d of docsOf(snap)) {
        if (deleted >= PRUNE_MAX_PER_RUN || !active()) break;
        const data = dataOf(d);
        const at = toMs(data?.appliedAt ?? data?.createdAt);
        if (!Number.isFinite(at) || at >= cutoff) continue;
        try { await docRef(d.id).delete(); deleted += 1; } catch { /* retried next run */ }
      }
    }
    return deleted;
  }

  async function maybePrune(active) {
    const t = nowMs();
    if (lastPrune !== null && t - lastPrune < PRUNE_EVERY_MS) return;
    lastPrune = t;
    await prune(active).catch(() => {});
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
          if (!rerun && active()) await maybePrune(active);
        } while (rerun && active() && passes < MAX_PASSES);
        // the backoff timer of a blocked run picks up whatever arrived meanwhile
        if (!blocked && rerun && active()) scheduleWake(retryDelayMs);
        return total;
      } finally {
        running = null;
      }
    })();
    running = run;
    return run;
  }

  // ----- events ----------------------------------------------------------------

  function onSnapshot(snap) {
    if (!started) return;
    if (snap && snap.metadata && snap.metadata.fromCache) return; // a cached list may show requests already taken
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
    if (unsubscribe) { try { unsubscribe(); } catch { /* ignore */ } }
    unsubscribe = null;
    const onError = () => { // the listener is gone: subscribe again later
      if (!started) return;
      needSubscribe = true;
      backoff();
    };
    try {
      const off = db.collection(collectionPath).where('status', '==', 'pending').onSnapshot(onSnapshot, onError);
      unsubscribe = typeof off === 'function' ? off : () => {};
    } catch { onError(); }
  }

  const hasWork = () => jobs.size > 0 || takeovers.size > 0
    || [...pendingDocs].some(([id, e]) => finished.get(id) !== e.fp);

  function onStoreStatus(s) {
    if (started && writable(s) && !s.error && hasWork()) processNow().catch(() => {});
  }

  // A replaced state may no longer hold a change that is not saved yet: look for it again before confirming it.
  // (An undo is the user's choice: the request still counts as applied, like an undo after the toast.)
  function onStoreChange(_state, action) {
    const t = action && action.type;
    if (t !== 'state/external' && t !== 'state/replace' && t !== 'state/reset' && t !== 'state/init') return;
    for (const job of jobs.values()) {
      if (job.dispatched && !job.persisted) { job.dispatched = false; job.outcome = null; }
    }
  }

  function start() {
    if (started) return;
    started = true;
    subscribe();
    if (typeof store.onStatus === 'function') offStatus = store.onStatus(onStoreStatus);
    if (typeof store.subscribe === 'function') offState = store.subscribe(onStoreChange);
  }

  function stop() {
    if (!started) return;
    started = false;
    generation += 1; // a run in progress stops at its next step
    if (unsubscribe) { try { unsubscribe(); } catch { /* ignore */ } unsubscribe = null; }
    needSubscribe = false;
    if (offStatus) { try { offStatus(); } catch { /* ignore */ } offStatus = null; }
    if (offState) { try { offState(); } catch { /* ignore */ } offState = null; }
    if (wakeTimer !== null) { clearTimeout(wakeTimer); wakeTimer = null; wakeAt = Infinity; }
  }

  return {
    start,
    stop,
    processNow,
    handled: () => [...new Set([...finished.keys(), ...jobs.keys()])],
  };
}
