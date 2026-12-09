// State container: dispatch/subscribe, undo, debounced serialized persistence and start-up
// maintenance (auto-post recurring rules, monthly snapshot, daily auto-backup).

import { uid as defaultUid } from '../core/ids.js';
import { todayISO, monthKey } from '../core/dates.js';
import { createEmptyState, migrate, makeSnapshot, validateState } from '../core/schema.js';
import { netWorth } from '../domain/ledger.js';
import { pendingRecurring } from '../domain/recurring.js';
import { reduce, ValidationError } from './reducer.js';

const UNDO_LIMIT = 30;
const MAX_POST_ROUNDS = 60;
const BACKUP_BEFORE = { 'state/replace': 'before-replace', 'state/reset': 'before-reset' };

const MSG_CORRUPT = 'بياناتك المحفوظة تالفة وتعذّرت قراءتها، فبدأنا بصفحة فاضية. لو عندك نسخة احتياطية تقدر تستعيدها من الإعدادات.';
const MSG_LOAD = 'تعذّر الوصول لبياناتك المحفوظة، فبدأنا بصفحة فاضية. جرّب تعمل إعادة تحميل للصفحة.';
const MSG_DEGRADED = 'تعذّر فتح مكان حفظ بياناتك الأساسي على الجهاز، فبدأنا بصفحة فاضية ومش هنحفظ أي تعديل عشان منكتبش فوق بياناتك. أعد تحميل الصفحة.';
const MSG_BACKUP = 'تعذّر عمل نسخة احتياطية قبل العملية، فمحفظناش التغيير. تقدر تتراجع عنه أو تحاول تاني.';
const MSG_STALE = 'البيانات اتعدّلت من نافذة تانية مفتوحة للتطبيق. أعد تحميل الصفحة عشان متكتبش فوق التعديلات دي.';
const MSG_MAINTENANCE = 'تعذّر تجهيز بعض البيانات التلقائية (المعاملات المتكررة أو اللقطة الشهرية). التطبيق شغّال بالبيانات المحفوظة كما هي.';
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
export function createStore({
  storage, env, saveDelayMs = 400, loadRetries = 2, loadRetryDelayMs = 150,
} = {}) {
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
  // While set, nothing is ever written to storage (the slot may hold data we could not read).
  // dispatch() does NOT clear it; only an explicit import/reset, startFresh() or a successful reload() does.
  let readOnlyReason = null;
  let stale = false; // another tab saved newer data: writing would silently overwrite it
  let maintenanceWarning = null;
  let guards = []; // pending safety backups that must succeed before a destructive result is persisted
  let knownSavedAt = null; // storage's savedAt as of our last load/save (detects other tabs' saves)
  let offExternal = null;

  // ----- status ------------------------------------------------------------

  function status() {
    const error = (stale ? MSG_STALE : null) || saveError || loadError || null;
    let kind;
    if (!initialized) kind = 'loading';
    else if (error) kind = 'error';
    else if (saving) kind = 'saving';
    else if (savedVersion !== version) kind = 'dirty';
    else kind = 'saved';
    return {
      kind, saving, lastSavedAt, error, readOnly: readOnlyReason !== null, stale, warning: maintenanceWarning,
    };
  }

  function emitStatus() {
    const s = status();
    for (const fn of [...statusListeners]) {
      try { fn(s); } catch { /* listener errors must not break the store */ }
    }
  }

  // ----- persistence -------------------------------------------------------

  const readSavedAt = async () => {
    if (typeof storage.lastSavedAt !== 'function') return undefined;
    try { return await storage.lastSavedAt(); } catch { return undefined; }
  };

  // Every safety backup taken before a destructive action must be stored before its result is.
  async function settleGuards() {
    while (guards.length) {
      const g = guards[0];
      try {
        await g.promise;
      } catch {
        try { g.promise = Promise.resolve(storage.saveBackup(g.state, g.reason)); await g.promise; } catch {
          saveError = MSG_BACKUP;
          return false;
        }
      }
      guards.shift();
    }
    return true;
  }

  function drain() {
    if (draining) return draining;
    draining = (async () => {
      try {
        while (savedVersion !== version && !readOnlyReason && !stale) {
          const v = version;
          const snapshot = state;
          saving = true;
          emitStatus();
          if (!(await settleGuards())) break;
          // compare-and-swap at store level: refuse to overwrite a save made by another tab
          const current = await readSavedAt();
          if (current !== undefined && current !== knownSavedAt) { stale = true; break; }
          try {
            const at = await storage.save(snapshot);
            savedVersion = v;
            const after = await readSavedAt();
            knownSavedAt = after !== undefined ? after : (typeof at === 'string' ? at : knownSavedAt);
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
    if (readOnlyReason || stale) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; drain(); }, saveDelayMs);
    emitStatus();
  }

  async function flush() {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (readOnlyReason || stale) return false;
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

  function startGuard(previous, reason) {
    let promise;
    try { promise = Promise.resolve(storage.saveBackup(previous, reason)); } catch (e) { promise = Promise.reject(e); }
    promise.catch(() => {}); // failures are handled (and retried) by settleGuards
    guards.push({ state: previous, reason, promise });
  }

  function dispatch(action) {
    if (stale) throw new ValidationError(MSG_STALE, 'stale');
    const next = reduce(state, action, snapshotEnv());
    const reason = action && BACKUP_BEFORE[action.type];
    if (reason) {
      startGuard(state, reason);
      // an explicit import or reset is the user taking over the storage slot
      readOnlyReason = null;
      loadError = null;
    }
    commit(next, action);
    return state;
  }

  function undo() {
    if (stale || !undoStack.length) return false;
    state = undoStack.pop();
    // undoing a destructive action back to the state its backup holds needs no backup any more
    guards = guards.filter((g) => g.state !== state);
    version += 1;
    notify({ type: 'state/undo' });
    scheduleSave();
    return true;
  }

  // ----- init / maintenance -----------------------------------------------

  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  /** storage.load() with a few retries for transient (non-corrupt) failures. */
  async function readStored() {
    let lastError;
    for (let attempt = 0; attempt <= loadRetries; attempt += 1) {
      try { return await storage.load(); } catch (e) {
        lastError = e;
        if (e && e.corrupt) break;
        if (attempt < loadRetries) await sleep(loadRetryDelayMs);
      }
    }
    throw lastError;
  }

  /** Keeps a copy of data we could not use, so the user can still recover it. */
  async function preserveCorrupt(rawText, rawObject) {
    try {
      if (typeof rawText === 'string') {
        if (typeof storage.saveRawBackup === 'function') await storage.saveRawBackup(rawText, 'corrupt');
        else await storage.saveBackup(rawText, 'corrupt');
      } else if (rawObject !== null && rawObject !== undefined) {
        await storage.saveBackup(rawObject, 'corrupt');
      }
    } catch { /* best effort */ }
  }

  const holdEmpty = (message) => {
    loadError = message;
    readOnlyReason = message;
    return createEmptyState(snapshotEnv());
  };

  async function loadStored() {
    let raw;
    try {
      raw = await readStored();
    } catch (e) {
      if (e && e.corrupt) {
        await preserveCorrupt(e.rawJson, null);
        return holdEmpty(MSG_CORRUPT);
      }
      return holdEmpty(MSG_LOAD);
    }
    if (storage.degraded) { // IndexedDB could not be opened: what we see here is not the real data
      loadError = MSG_DEGRADED;
      readOnlyReason = MSG_DEGRADED;
      return raw === null || raw === undefined ? createEmptyState(snapshotEnv()) : safeMigrate(raw) || createEmptyState(snapshotEnv());
    }
    if (raw === null || raw === undefined) return createEmptyState(snapshotEnv());
    const migrated = safeMigrate(raw);
    if (!migrated) {
      await preserveCorrupt(null, raw);
      return holdEmpty(MSG_CORRUPT);
    }
    return migrated;
  }

  /** migrate() + structural validation. Ledger-consistency problems of legacy data are tolerated. Null if unusable. */
  function safeMigrate(raw) {
    try {
      const migrated = migrate(raw);
      const result = validateState(migrated);
      return result.errors.some((e) => !e.ledger) ? null : migrated;
    } catch { return null; }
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
    if (readOnlyReason || loadError) return; // never replace good backups with the empty fallback state
    if (typeof storage.listBackups !== 'function' || typeof storage.saveBackup !== 'function') return;
    try {
      const list = await storage.listBackups();
      const newest = list.filter((b) => b.reason === 'auto')
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
      // compare calendar days in the same (local) zone as `today`, not the UTC date of the timestamp
      const newestDay = newest && (newest.day || todayISO(new Date(newest.createdAt)));
      if (!newest || newestDay !== e.today) await storage.saveBackup(current, 'auto', { day: e.today });
    } catch { /* backups are best effort */ }
  }

  async function adoptStored() {
    const raw = await storage.load();
    const loaded = raw === null || raw === undefined ? createEmptyState(snapshotEnv()) : safeMigrate(raw);
    if (!loaded) throw new Error('unusable stored state');
    state = loaded;
    undoStack = [];
    guards = [];
    version += 1;
    savedVersion = version;
    const at = await readSavedAt();
    knownSavedAt = at !== undefined ? at : null;
    lastSavedAt = knownSavedAt || lastSavedAt;
    stale = false;
    saveError = null;
    notify({ type: 'state/external' });
    emitStatus();
  }

  function onExternal(message) {
    if (!initialized || readOnlyReason || stale) return;
    if (message && message.savedAt && message.savedAt === knownSavedAt) return;
    const dirty = savedVersion !== version || timer !== null || saving || draining !== null;
    const markStale = () => { stale = true; if (timer !== null) { clearTimeout(timer); timer = null; } emitStatus(); };
    if (dirty) { markStale(); return; }
    const seen = version;
    adoptStored().then(() => {}, () => { if (version === seen) markStale(); });
  }

  async function init() {
    state = await loadStored();
    undoStack = [];
    try {
      const at = typeof storage.lastSavedAt === 'function' ? await storage.lastSavedAt() : null;
      lastSavedAt = at || null;
      knownSavedAt = at || null;
    } catch { /* ignore */ }

    const e = snapshotEnv();
    if (!readOnlyReason) {
      const before = state;
      try {
        let next = postDueRecurring(state, e);
        next = upsertSnapshot(next, { ...e, now: fns.now() });
        if (next !== before) {
          state = next;
          version += 1;
        }
      } catch {
        maintenanceWarning = MSG_MAINTENANCE; // keep the loaded state: the app must always boot
        state = before;
      }
    }
    initialized = true;
    if (typeof storage.onExternalSave === 'function' && !offExternal) offExternal = storage.onExternalSave(onExternal);
    if (version !== savedVersion) scheduleSave();
    else emitStatus();
    await dailyBackup(state, e);
    notify({ type: 'state/init' });
    return state;
  }

  /** The user chose to continue with an empty state after a failed load: saving is allowed again. */
  function startFresh() {
    if (!readOnlyReason) return false;
    readOnlyReason = null;
    loadError = null;
    version += 1;
    scheduleSave();
    emitStatus();
    return true;
  }

  /** Discards the in-memory state and loads whatever is stored (after a stale warning or a failed load). */
  async function reload() {
    try {
      if (readOnlyReason) {
        const raw = await readStored();
        const loaded = raw === null || raw === undefined ? createEmptyState(snapshotEnv()) : safeMigrate(raw);
        if (!loaded || storage.degraded) return false;
        readOnlyReason = null;
        loadError = null;
        state = loaded;
        version += 1;
        savedVersion = version;
        undoStack = [];
        const at = await readSavedAt();
        knownSavedAt = at !== undefined ? at : null;
        notify({ type: 'state/external' });
        emitStatus();
        return true;
      }
      await adoptStored();
      return true;
    } catch { return false; }
  }

  function dispose() {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (offExternal) { offExternal(); offExternal = null; }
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
    startFresh,
    reload,
    dispose,
    status,
    onStatus(fn) {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    },
    storage,
  };
}
