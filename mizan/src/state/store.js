// State container: dispatch/subscribe, undo, debounced serialized persistence and start-up
// maintenance (auto-post recurring rules, monthly snapshot, daily auto-backup).

import { uid as defaultUid } from '../core/ids.js';
import { todayISO, monthKey } from '../core/dates.js';
import { createEmptyState, migrate, makeSnapshot } from '../core/schema.js';
import { netWorth } from '../domain/ledger.js';
import { pendingRecurring } from '../domain/recurring.js';
import { reduce } from './reducer.js';

const UNDO_LIMIT = 30;
const MAX_POST_ROUNDS = 60;
const BACKUP_BEFORE = { 'state/replace': 'before-replace', 'state/reset': 'before-reset' };

const MSG_CORRUPT = 'بياناتك المحفوظة تالفة وتعذّرت قراءتها، فبدأنا بصفحة فاضية. لو عندك نسخة احتياطية تقدر تستعيدها من الإعدادات.';
const MSG_LOAD = 'تعذّر الوصول لبياناتك المحفوظة، فبدأنا بصفحة فاضية. جرّب تعمل إعادة تحميل للصفحة.';
const MSG_SAVE = 'تعذّر حفظ البيانات. تعديلاتك لسه موجودة قدامك وهنحاول نحفظها تاني.';

function resolveEnv(env = {}) {
  return {
    uid: env.uid || defaultUid,
    now: env.now || (() => new Date().toISOString()),
    today: env.today || (() => todayISO()),
  };
}

/**
 * createStore({ storage, env?, saveDelayMs = 400 })
 * env members are functions: { uid(prefix), now() -> ISO timestamp, today() -> ISO date }.
 */
export function createStore({ storage, env, saveDelayMs = 400 } = {}) {
  const fns = resolveEnv(env);
  const snapshotEnv = () => ({ uid: fns.uid, now: fns.now(), today: fns.today() });

  let state = createEmptyState(snapshotEnv());
  let undoStack = [];
  const subscribers = new Set();
  const statusListeners = new Set();

  let initialized = false;
  let version = 0; // bumped on every state change
  let savedVersion = 0; // last version known to be persisted
  let timer = null;
  let draining = null;
  let saving = false;
  let lastSavedAt = null;
  let saveError = null;
  let loadError = null;
  let holdSave = false; // after a failed load, never overwrite storage before the user acts

  // ----- status ------------------------------------------------------------

  function status() {
    const error = saveError || loadError || null;
    let kind;
    if (!initialized) kind = 'loading';
    else if (error) kind = 'error';
    else if (saving) kind = 'saving';
    else if (savedVersion !== version) kind = 'dirty';
    else kind = 'saved';
    return { kind, saving, lastSavedAt, error };
  }

  function emitStatus() {
    const s = status();
    for (const fn of [...statusListeners]) {
      try { fn(s); } catch { /* listener errors must not break the store */ }
    }
  }

  // ----- persistence -------------------------------------------------------

  function drain() {
    if (draining) return draining;
    draining = (async () => {
      try {
        while (savedVersion !== version) {
          const v = version;
          const snapshot = state;
          saving = true;
          emitStatus();
          try {
            const at = await storage.save(snapshot);
            savedVersion = v;
            lastSavedAt = typeof at === 'string' ? at : fns.now();
            saveError = null;
            loadError = null;
          } catch (e) {
            saveError = (e && e.message) || MSG_SAVE;
            break;
          }
        }
      } finally {
        saving = false;
        draining = null;
        emitStatus();
      }
    })();
    return draining;
  }

  function scheduleSave() {
    if (holdSave) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; drain(); }, saveDelayMs);
    emitStatus();
  }

  async function flush() {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (holdSave) return false;
    if (draining) await draining;
    if (savedVersion !== version) await drain();
    return savedVersion === version;
  }

  // ----- state changes -----------------------------------------------------

  function notify(action) {
    for (const fn of [...subscribers]) {
      try { fn(state, action); } catch { /* subscriber errors must not break dispatch */ }
    }
  }

  function commit(next, action, { undoable = true } = {}) {
    if (undoable) {
      undoStack.push(state);
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    }
    state = next;
    version += 1;
    notify(action);
    scheduleSave();
  }

  function dispatch(action) {
    const next = reduce(state, action, snapshotEnv());
    const reason = action && BACKUP_BEFORE[action.type];
    if (reason) {
      try { Promise.resolve(storage.saveBackup(state, reason)).catch(() => {}); } catch { /* ignore */ }
    }
    holdSave = false;
    commit(next, action);
    return state;
  }

  function undo() {
    if (!undoStack.length) return false;
    state = undoStack.pop();
    version += 1;
    holdSave = false;
    notify({ type: 'state/undo' });
    scheduleSave();
    return true;
  }

  // ----- init / maintenance -----------------------------------------------

  async function loadStored() {
    let raw = null;
    try {
      raw = await storage.load();
      if (raw === null || raw === undefined) return createEmptyState(snapshotEnv());
      return migrate(raw);
    } catch (e) {
      loadError = e && e.corrupt ? MSG_CORRUPT : (raw ? MSG_CORRUPT : MSG_LOAD);
      if (raw) {
        try { await storage.saveBackup(raw, 'corrupt'); } catch { /* best effort */ }
      }
      holdSave = true;
      return createEmptyState(snapshotEnv());
    }
  }

  /** Posts every pending occurrence of active autoPost rules up to today. */
  function postDueRecurring(current, e) {
    let s = current;
    const blocked = new Set();
    for (let round = 0; round < MAX_POST_ROUNDS; round += 1) {
      const pending = pendingRecurring(s, e.today).filter((p) => p.rule.autoPost && !blocked.has(p.rule.id));
      if (!pending.length) break;
      for (const { rule, date } of pending) { // oldest first, so each rule's nextDate advances in order
        if (blocked.has(rule.id)) continue;
        try {
          s = reduce(s, { type: 'recurring/post', id: rule.id, date }, { ...e, now: fns.now() });
        } catch {
          blocked.add(rule.id); // invalid rule (deleted/archived account...): leave it for the user
        }
      }
    }
    return s;
  }

  function upsertSnapshot(current, e) {
    const month = monthKey(e.today);
    const nw = netWorth(current, e.today);
    const snap = makeSnapshot({
      month, date: e.today, netWorth: nw.total, cash: nw.cash, investments: nw.investments,
      receivables: nw.receivables, liabilities: nw.liabilities,
    });
    const existing = current.snapshots.find((s) => s.month === month);
    if (existing && JSON.stringify(existing) === JSON.stringify(snap)) return current;
    return reduce(current, { type: 'snapshot/upsert', snapshot: snap }, e);
  }

  async function dailyBackup(current, e) {
    if (typeof storage.listBackups !== 'function' || typeof storage.saveBackup !== 'function') return;
    try {
      const list = await storage.listBackups();
      const newest = list.filter((b) => b.reason === 'auto')
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
      if (!newest || String(newest.createdAt).slice(0, 10) !== e.today) await storage.saveBackup(current, 'auto');
    } catch { /* backups are best effort */ }
  }

  async function init() {
    state = await loadStored();
    undoStack = [];
    try {
      const at = typeof storage.lastSavedAt === 'function' ? await storage.lastSavedAt() : null;
      lastSavedAt = at || null;
    } catch { /* ignore */ }

    const e = snapshotEnv();
    const before = state;
    let next = postDueRecurring(state, e);
    next = upsertSnapshot(next, { ...e, now: fns.now() });
    if (next !== before) {
      state = next;
      version += 1;
    }
    initialized = true;
    if (version !== savedVersion) scheduleSave();
    else emitStatus();
    await dailyBackup(state, e);
    notify({ type: 'state/init' });
    return state;
  }

  return {
    init,
    getState: () => state,
    dispatch,
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    undo,
    canUndo: () => undoStack.length > 0,
    flush,
    status,
    onStatus(fn) {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    },
    storage,
  };
}
