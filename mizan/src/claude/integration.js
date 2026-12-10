// Claude integration glue (SPEC 14.3): applies the chat inbox through the store and keeps the summary doc fresh.
// startClaudeIntegration({ store, db, uid, getDerivedFor, today, toast, deviceId? }) -> { stop(), summaryStatus(), flush() }
// A no-op (same shape) when db or uid is missing. deviceId defaults to store.storage.deviceId (the db adapter's).
// Each applied batch gets one toast; its undo reverts exactly that batch, and only while nothing changed after it.
import { createInboxProcessor } from './inbox.js';
import { buildClaudeSummary, summaryChanged } from './summary.js';
import { todayISO } from '../core/dates.js';
import { digitize } from '../ui/format.js';

export const SUMMARY_DEBOUNCE_MS = 5000;
export const SUMMARY_MIN_INTERVAL_MS = 60000;

const MSG_SUMMARY_FAILED = 'تعذّر تحديث ملخص ميزان في Claude';
export const MSG_UNDO_TOO_LATE = 'مقدرناش نتراجع لأن في تعديل حصل بعد طلبات Claude. امسح اللي مش عايزه من المعاملات.';
export const MSG_UNDO_TOO_LATE_CHANGED = 'مقدرناش نتراجع لأن في تعديل حصل بعد طلبات Claude. لو محتاج ترجّع اللي اتمسح أو اتعدّل، استعيد النسخة الاحتياطية اللي اتعملت قبل طلبات Claude من الإعدادات.';

/** Arabic count: 1 -> one, 2 -> two (stands alone), 3-10 -> "n few", 11+ -> "n many". */
function counted(n, [one, two, few, many]) {
  if (n === 1) return one;
  if (n === 2) return two;
  return `${digitize(String(n))} ${n <= 10 ? few : many}`;
}

/** add | update | delete, from a reducer action type ('tx/delete', 'holding/setPrice', ...). */
function kindOf(type) {
  const t = typeof type === 'string' ? type : '';
  if (t.endsWith('/delete')) return 'delete';
  if (t.endsWith('/add')) return 'add';
  return 'update';
}

/**
 * The toast text for one applied batch: `entries` are the processor's entries ({ action: type }); a number means that
 * many additions. Additions only: "سجّلت 3 عمليات من Claude"; deletions only: "Claude مسح 5 معاملات"; changes only:
 * "Claude عدّل حاجتين"; a mix: "نفّذت 20 طلب من Claude (ضاف 3، عدّل 2، مسح 15)". A deletion is never "recorded".
 */
export function appliedMessage(entries) {
  const list = typeof entries === 'number'
    ? Array.from({ length: Math.max(0, entries) }, () => ({ action: 'tx/add' }))
    : (Array.isArray(entries) ? entries : []);
  const n = { add: 0, update: 0, delete: 0 };
  for (const e of list) n[kindOf(e && e.action)] += 1;
  const total = list.length;
  if (n.add === total) return `سجّلت ${counted(total, ['عملية', 'عمليتين', 'عمليات', 'عملية'])} من Claude`;
  if (n.delete === total) return `Claude مسح ${counted(total, ['معاملة', 'معاملتين', 'معاملات', 'معاملة'])}`;
  if (n.update === total) return `Claude عدّل ${counted(total, ['حاجة واحدة', 'حاجتين', 'حاجات', 'حاجة'])}`;
  const parts = [];
  if (n.add) parts.push(`ضاف ${digitize(String(n.add))}`);
  if (n.update) parts.push(`عدّل ${digitize(String(n.update))}`);
  if (n.delete) parts.push(`مسح ${digitize(String(n.delete))}`);
  return `نفّذت ${counted(total, ['طلب', 'طلبين', 'طلبات', 'طلب'])} من Claude (${parts.join('، ')})`;
}

export function rejectedMessage(rejected) {
  const first = rejected[0] && rejected[0].error ? ` (${rejected[0].error})` : '';
  if (rejected.length === 1) return `Claude بعت طلب واحد ومقدرناش ننفّذه${first}`;
  return `Claude بعت ${counted(rejected.length, ['طلب', 'طلبين', 'طلبات', 'طلب'])} ومقدرناش ننفّذها${first}`;
}

export function startClaudeIntegration({
  store, db, uid, getDerivedFor, today, toast, deviceId,
  debounceMs = SUMMARY_DEBOUNCE_MS, minIntervalMs = SUMMARY_MIN_INTERVAL_MS, now = () => Date.now(),
} = {}) {
  if (!db || !uid || !store) {
    return { stop() {}, summaryStatus: () => ({ state: 'off', writes: 0, lastWriteAt: null, lastError: null }), flush: async () => false };
  }
  const todayOf = typeof today === 'function' ? today : () => (typeof today === 'string' && today ? today : todayISO());
  const summaryPath = `data/users/${uid}/summary`;

  let stopped = false;
  let timer = null;
  let writing = null;
  let dirty = false;
  let prevJson; // undefined = the stored doc has not been read yet
  let lastAttemptAt = null;
  const status = { state: 'idle', writes: 0, lastWriteAt: null, lastError: null };

  const writable = () => {
    try {
      const s = store.status();
      return s.kind !== 'loading' && !s.readOnly && !s.stale;
    } catch { return false; }
  };

  // ----- inbox ------------------------------------------------------------
  const storageDevice = store.storage && typeof store.storage.deviceId === 'string' ? store.storage.deviceId : undefined;
  const inbox = createInboxProcessor({
    db, uid, store, deviceId: deviceId || storageDevice,
    onApplied: (batch = {}) => {
      if (stopped || typeof toast !== 'function') return;
      const { applied = [], rejected = [] } = batch;
      if (applied.length) {
        // batch.undo() reverts exactly this batch, and refuses once anything else (the user, a later batch) changed
        // the data: never store.undo() per request, which would undo the user's own later entries
        const changed = applied.some((e) => kindOf(e && e.action) !== 'add');
        const opts = { type: 'success' };
        if (batch.undoable && typeof batch.undo === 'function') {
          opts.action = {
            label: 'تراجع',
            onClick: () => { if (!batch.undo()) toast(changed ? MSG_UNDO_TOO_LATE_CHANGED : MSG_UNDO_TOO_LATE, { type: 'warning' }); },
          };
        }
        toast(appliedMessage(applied), opts);
      }
      if (rejected.length) toast(rejectedMessage(rejected), { type: 'warning' });
    },
  });
  inbox.start();

  // ----- summary ----------------------------------------------------------
  function arm(delay) {
    if (stopped) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; run().catch(() => {}); }, Math.max(0, delay));
    if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
    if (status.state !== 'writing') status.state = 'pending';
  }

  /** Schedules a write: debounce after the change, but never closer than minIntervalMs to the previous attempt. */
  function schedule() {
    if (stopped) return;
    let delay = debounceMs;
    if (lastAttemptAt !== null) delay = Math.max(delay, minIntervalMs - (now() - lastAttemptAt));
    arm(delay);
  }

  async function readPrevious() {
    if (prevJson !== undefined) return;
    try {
      const snap = await db.doc(summaryPath).get();
      prevJson = snap && snap.exists ? JSON.stringify(snap.data()) : null;
    } catch { prevJson = null; }
  }

  async function writeOnce() {
    if (stopped) return false;
    if (!writable()) { status.state = 'skipped'; return false; }
    await readPrevious();
    if (stopped) return false;
    let next;
    try {
      const state = store.getState();
      const day = todayOf();
      next = buildClaudeSummary(state, getDerivedFor ? getDerivedFor(state, day) : null, day);
    } catch (e) {
      status.lastError = { message: MSG_SUMMARY_FAILED, at: now(), detail: String((e && e.message) || e) };
      status.state = 'error';
      return false;
    }
    if (!summaryChanged(prevJson, next)) { status.state = 'idle'; return false; }
    lastAttemptAt = now();
    status.state = 'writing';
    try {
      await db.doc(summaryPath).set(next);
      prevJson = JSON.stringify(next);
      status.writes += 1;
      status.lastWriteAt = now();
      status.lastError = null;
      status.state = 'idle';
      return true;
    } catch (e) {
      status.lastError = { message: MSG_SUMMARY_FAILED, at: now(), code: e && e.code ? String(e.code) : undefined };
      status.state = 'error';
      return false;
    }
  }

  /** One write at a time; a change that arrives meanwhile triggers one more pass afterwards. */
  function run() {
    if (writing) { dirty = true; return writing; }
    writing = (async () => {
      let wrote = false;
      try {
        wrote = await writeOnce();
      } finally {
        writing = null;
        if (dirty && !stopped) { dirty = false; schedule(); }
      }
      return wrote;
    })();
    return writing;
  }

  const offState = store.subscribe(() => { if (!stopped) schedule(); });
  const offStatus = typeof store.onStatus === 'function'
    ? store.onStatus(() => { if (!stopped && status.state === 'skipped' && writable()) schedule(); })
    : null;
  schedule(); // the first pass compares with the stored doc and only writes when something changed

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) { clearTimeout(timer); timer = null; }
      try { offState(); } catch { /* ignore */ }
      try { if (offStatus) offStatus(); } catch { /* ignore */ }
      inbox.stop();
    },
    summaryStatus: () => ({ ...status }),
    /** Writes the summary now (still only when it changed); resolves true when a write happened. */
    async flush() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      return run();
    },
  };
}
