// Chat inbox processor (SPEC 14.3): applies queued actions that Claude wrote to
// data/users/<uid>/lists/inbox through the store (full validation), then marks each doc.

import { ValidationError } from '../state/reducer.js';

/** Reducer actions Claude may queue. (`fx/setRate` of SPEC 13 does not exist in the reducer yet.) */
export const INBOX_ACTIONS = [
  'tx/add', 'tx/update', 'tx/delete',
  'account/add', 'account/update',
  'holding/add', 'holding/update', 'holding/setPrice',
  'goal/add', 'goal/update',
  'debt/add', 'debt/update',
  'recurring/add', 'recurring/update',
  'budget/set',
  'settings/update',
];

/** The only settings keys an inbox `settings/update` may touch. */
export const INBOX_SETTINGS_KEYS = ['metalPrices', 'metalPricesUpdatedAt'];

// Add actions and the state collection that receives the new entity.
const ADD_COLLECTION = {
  'tx/add': 'transactions',
  'account/add': 'accounts',
  'holding/add': 'holdings',
  'goal/add': 'goals',
  'debt/add': 'debts',
  'recurring/add': 'recurring',
};

const PRUNE_AFTER_MS = 30 * 24 * 3600 * 1000;
const PRUNE_MAX_PER_RUN = 20;
const PRUNE_EVERY_MS = 10 * 60 * 1000;
const RETRY_DELAY_MS = 3000;

const MSG_BAD_ITEM = 'الطلب مش مكتمل: مفيش عملية صالحة جواه';
const MSG_NOT_ALLOWED = 'نوع العملية دي مش مسموح بيه من Claude';
const MSG_BAD_PAYLOAD = 'بيانات الطلب مش صالحة';
const MSG_SETTINGS_KEYS = 'الإعدادات المسموح بيها من Claude هي أسعار المعادن وتاريخ تحديثها بس';
const MSG_GENERIC = 'الطلب مقدرش يتنفذ';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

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

/** Returns { action } (a reducer action) or { error } (Arabic) for a raw inbox action. */
function buildAction(raw) {
  if (!isObj(raw) || typeof raw.type !== 'string') return { error: MSG_BAD_ITEM };
  if (!INBOX_ACTIONS.includes(raw.type)) return { error: MSG_NOT_ALLOWED };
  const payload = raw.payload === undefined ? {} : raw.payload;
  if (!isObj(payload)) return { error: MSG_BAD_PAYLOAD };
  if (raw.type === 'settings/update') {
    if (Object.keys(payload).some((k) => k !== 'patch') || !isObj(payload.patch)) return { error: MSG_BAD_PAYLOAD };
    const keys = Object.keys(payload.patch);
    if (!keys.length || keys.some((k) => !INBOX_SETTINGS_KEYS.includes(k))) return { error: MSG_SETTINGS_KEYS };
  }
  return { action: { ...payload, type: raw.type } };
}

function newEntityId(type, before, after) {
  const key = ADD_COLLECTION[type];
  if (!key || !Array.isArray(after?.[key])) return null;
  const known = new Set((before?.[key] || []).map((e) => e.id));
  const created = after[key].find((e) => !known.has(e.id));
  return created ? created.id : null;
}

export function createInboxProcessor({ db, uid, store, onApplied, now = () => new Date().toISOString(), retryDelayMs = RETRY_DELAY_MS } = {}) {
  const collectionPath = `data/users/${uid}/lists/inbox`;
  const handledIds = new Set();
  const writeChains = new Map(); // doc id -> promise (one write at a time per doc)
  const retries = new Map(); // doc id -> patch whose first write failed
  let pending = []; // latest pending docs from the snapshot: [{ id, data }]
  let unsubscribe = null;
  let offStatus = null;
  let retryTimer = null;
  let running = null;
  let rerun = false;
  let lastPrune = null;

  const nowIso = () => { const n = now(); return n instanceof Date ? n.toISOString() : n; };
  const docRef = (id) => db.doc(`${collectionPath}/${id}`);

  function storeReady() {
    try {
      const s = store.status();
      return s.kind !== 'loading' && !s.readOnly && !s.stale;
    } catch { return false; }
  }

  function writeStatus(id, patch) {
    const prev = writeChains.get(id) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => docRef(id).update(patch));
    writeChains.set(id, next);
    const clear = () => { if (writeChains.get(id) === next) writeChains.delete(id); };
    next.then(clear, clear);
    return next;
  }

  async function markDoc(id, patch) {
    try {
      await writeStatus(id, patch);
      retries.delete(id);
    } catch {
      if (!retries.has(id)) retries.set(id, patch);
      scheduleRetry();
    }
  }

  async function flushRetries() {
    for (const [id, patch] of [...retries]) {
      retries.delete(id); // one retry only; the id stays handled either way
      try { await writeStatus(id, patch); } catch { /* give up: never re-apply */ }
    }
  }

  function scheduleRetry() {
    if (!unsubscribe || retryTimer !== null) return;
    retryTimer = setTimeout(() => { retryTimer = null; processNow().catch(() => {}); }, retryDelayMs);
    if (typeof retryTimer?.unref === 'function') retryTimer.unref();
  }

  async function prune() {
    const cutoff = toMs(nowIso()) - PRUNE_AFTER_MS;
    let deleted = 0;
    for (const status of ['applied', 'rejected']) {
      if (deleted >= PRUNE_MAX_PER_RUN) break;
      let snap;
      try { snap = await db.collection(collectionPath).where('status', '==', status).get(); } catch { continue; }
      for (const d of docsOf(snap)) {
        if (deleted >= PRUNE_MAX_PER_RUN) break;
        const data = d.data ? d.data() : null;
        const at = toMs(data?.appliedAt ?? data?.createdAt);
        if (!Number.isFinite(at) || at >= cutoff) continue;
        try { await docRef(d.id).delete(); deleted += 1; } catch { /* retried next run */ }
      }
    }
    return deleted;
  }

  async function applyItem(item, result) {
    const { id, data } = item;
    const note = typeof data.note === 'string' ? data.note : '';
    const type = isObj(data.action) ? data.action.type : undefined;
    const built = buildAction(data.action);
    let error = built.error || null;
    let resultId = null;
    let dispatched = false;

    if (!error) {
      const before = store.getState();
      try {
        const after = store.dispatch(built.action);
        resultId = newEntityId(built.action.type, before, after || store.getState());
        dispatched = true;
      } catch (e) {
        if (e instanceof ValidationError && e.field === 'stale') return 'stale';
        error = e instanceof ValidationError && e.message ? e.message : MSG_GENERIC;
      }
    }

    const entry = { id, note, action: type, resultId };
    if (error) result.rejected.push({ ...entry, error });
    else result.applied.push(entry);
    if (dispatched) result.dispatched += 1;

    await markDoc(id, {
      status: error ? 'rejected' : 'applied',
      error: error || null,
      appliedAt: nowIso(),
      resultId,
    });
    return 'done';
  }

  async function runOnce(result) {
    await flushRetries();
    if (!storeReady()) return;
    const items = pending
      .filter((p) => !handledIds.has(p.id))
      .sort((a, b) => {
        const ta = toMs(a.data.createdAt); const tb = toMs(b.data.createdAt);
        if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    for (const item of items) {
      if (handledIds.has(item.id)) continue;
      if (!storeReady()) return;
      handledIds.add(item.id); // mark before awaiting anything
      const outcome = await applyItem(item, result);
      if (outcome === 'stale') { handledIds.delete(item.id); return; }
    }
  }

  async function loop() {
    const result = { applied: [], rejected: [], dispatched: 0 };
    do {
      rerun = false;
      await runOnce(result);
    } while (rerun);
    if (result.applied.length || result.rejected.length) {
      try { onApplied?.({ applied: result.applied, rejected: result.rejected, dispatched: result.dispatched }); } catch { /* UI errors must not stop the inbox */ }
    }
    const t = toMs(nowIso());
    if (lastPrune === null || t - lastPrune >= PRUNE_EVERY_MS) {
      lastPrune = t;
      await prune().catch(() => {});
    }
    return { applied: result.applied.length, rejected: result.rejected.length };
  }

  function processNow() {
    if (running) { rerun = true; return running; }
    running = loop().finally(() => { running = null; });
    return running;
  }

  function onSnapshot(snap) {
    pending = docsOf(snap).map((d) => ({ id: d.id, data: (d.data ? d.data() : null) || {} }));
    processNow().catch(() => {});
  }

  function start() {
    if (unsubscribe) return;
    const query = db.collection(collectionPath).where('status', '==', 'pending');
    unsubscribe = query.onSnapshot(onSnapshot, () => { /* transient listener errors: ignore, the page keeps working */ }) || (() => {});
    if (typeof store.onStatus === 'function') {
      offStatus = store.onStatus(() => { if (pending.some((p) => !handledIds.has(p.id))) processNow().catch(() => {}); });
    }
  }

  function stop() {
    if (unsubscribe) { try { unsubscribe(); } catch { /* ignore */ } unsubscribe = null; }
    if (offStatus) { try { offStatus(); } catch { /* ignore */ } offStatus = null; }
    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
  }

  return { start, stop, processNow, handled: () => [...handledIds] };
}
