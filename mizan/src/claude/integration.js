// Claude integration glue (SPEC 14.3): applies the chat inbox through the store and keeps the summary doc fresh.
// startClaudeIntegration({ store, db, uid, getDerivedFor, today, toast }) -> { stop(), summaryStatus(), flush() }
// A no-op (same shape) when db or uid is missing.
import { createInboxProcessor } from './inbox.js';
import { buildClaudeSummary, summaryChanged } from './summary.js';
import { todayISO } from '../core/dates.js';
import { digitize } from '../ui/format.js';

export const SUMMARY_DEBOUNCE_MS = 5000;
export const SUMMARY_MIN_INTERVAL_MS = 60000;

const MSG_SUMMARY_FAILED = 'تعذّر تحديث ملخص ميزان في Claude';

/** "سجّلت 3 عمليات من Claude" with the right Arabic count form. */
export function appliedMessage(n) {
  const c = digitize(String(n));
  if (n === 1) return 'سجّلت عملية من Claude';
  if (n === 2) return 'سجّلت عمليتين من Claude';
  if (n >= 3 && n <= 10) return `سجّلت ${c} عمليات من Claude`;
  return `سجّلت ${c} عملية من Claude`;
}

function rejectedMessage(rejected) {
  const first = rejected[0] && rejected[0].error ? ` (${rejected[0].error})` : '';
  const c = digitize(String(rejected.length));
  if (rejected.length === 1) return `Claude بعت طلب واحد ومقدرناش ننفّذه${first}`;
  return `Claude بعت ${c} طلبات ومقدرناش ننفّذها${first}`;
}

export function startClaudeIntegration({
  store, db, uid, getDerivedFor, today, toast,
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
  const inbox = createInboxProcessor({
    db, uid, store,
    onApplied: ({ applied = [], rejected = [] } = {}) => {
      if (stopped || typeof toast !== 'function') return;
      if (applied.length) {
        toast(appliedMessage(applied.length), {
          type: 'success',
          action: { label: 'تراجع', onClick: () => { for (let i = 0; i < applied.length; i += 1) store.undo(); } },
        });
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
