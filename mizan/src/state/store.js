// State container: dispatch/subscribe, undo, debounced serialized persistence and start-up
// maintenance (auto-post recurring rules, monthly snapshot, daily auto-backup).

import { uid as defaultUid } from '../core/ids.js';
import { todayISO, monthKey, addDays, formatMonthKey } from '../core/dates.js';
import { formatNumber } from '../core/money.js';
import { createEmptyState, loadableState, makeSnapshot } from '../core/schema.js';
import { netWorth } from '../domain/ledger.js';
import { pendingRecurring, dueOccurrences } from '../domain/recurring.js';
import { reduce, ValidationError } from './reducer.js';

const UNDO_LIMIT = 30;
const MAX_POST_ROUNDS = 60;
const BACKUP_BEFORE = { 'state/replace': 'before-replace', 'state/reset': 'before-reset' };
/** Start-up auto-posting only records occurrences from the last 31 days; a rule further behind waits for the user. */
export const AUTO_POST_WINDOW_DAYS = 31;
/** More postings than this at one start-up are preceded by a safety backup (reason 'before-autopost'). */
const AUTO_POST_BACKUP_OVER = 3;
const HELD_COUNT_LIMIT = 5000;
const SAVE_RETRY_MIN_MS = 1000;
const SAVE_RETRY_MAX_MS = 30000;

const MSG_CORRUPT = 'بياناتك المحفوظة تالفة وتعذّرت قراءتها، فبدأنا بصفحة فاضية. لو عندك نسخة احتياطية تقدر تستعيدها من الإعدادات.';
const MSG_LOAD = 'تعذّر الوصول لبياناتك المحفوظة، فبدأنا بصفحة فاضية. جرّب تعمل إعادة تحميل للصفحة.';
const MSG_DEGRADED = 'تعذّر فتح مكان حفظ بياناتك الأساسي على الجهاز، فبدأنا بصفحة فاضية ومش هنحفظ أي تعديل عشان منكتبش فوق بياناتك. أعد تحميل الصفحة.';
const MSG_BACKUP = 'تعذّر عمل نسخة احتياطية قبل العملية، فمحفظناش التغيير. تقدر تتراجع عنه أو تحاول تاني.';
const MSG_STALE = 'البيانات اتعدّلت من نافذة تانية مفتوحة للتطبيق. أعد تحميل الصفحة عشان متكتبش فوق التعديلات دي.';
const MSG_MAINTENANCE = 'تعذّر تجهيز بعض البيانات التلقائية (المعاملات المتكررة أو اللقطة الشهرية). التطبيق شغّال بالبيانات المحفوظة كما هي.';
const MSG_SAVE = 'تعذّر حفظ البيانات. تعديلاتك لسه موجودة قدامك وهنحاول نحفظها تاني.';
const MSG_REPAIRED = 'لقينا قيم مش منطقية في بياناتك (زي سعر أو ميزانية أكبر من الحد) وشلناها. باقي بياناتك زي ما هي، ونسخة من البيانات الأصلية محفوظة في النسخ الاحتياطية.';
const MSG_UNVERIFIED = 'تعذّر التأكد من آخر نسخة محفوظة، فمحفظناش دلوقتي عشان منكتبش فوق تعديلات تانية. هنحاول تاني.';
const MSG_REVOKED = 'صلاحية حفظ بياناتك اتسحبت أو انتهت، فالتطبيق بيشتغل للقراءة بس. تعديلاتك لسه قدامك لحد ما الصلاحية ترجع.';
/** An import, restore, demo or reset refused because the stored data was never read (a failed load). */
export const MSG_UNREAD = 'بياناتك المحفوظة لسه متقرتش، فمش هنكتب فوقها. دوس «إعادة المحاولة» اللي فوق الصفحة الأول.';

/** Arabic count: 1 -> one, 2 -> two (stands alone), 3-10 -> "n few", 11+ -> "n many". */
function countPhrase(n, [one, two, few, many], digits) {
  if (n === 1) return one;
  if (n === 2) return two;
  return `${formatNumber(n, { digits, decimals: 0 })} ${n <= 10 ? few : many}`;
}

/** Arabic notice for what start-up auto-posting did ({ posted, held }), or null when it did nothing. */
function autoPostMessage(posted, held, digits) {
  const parts = [];
  if (posted.length) {
    const names = [...new Set(posted.map((p) => p.name))].slice(0, 2).join(' و');
    parts.push(`اتسجّلت ${countPhrase(posted.length, ['معاملة متكررة واحدة', 'معاملتين متكررتين', 'معاملات متكررة', 'معاملة متكررة'], digits)} جه معادها (${names}).`);
  }
  for (const h of held.slice(0, 2)) {
    const times = countPhrase(h.count, ['مرة واحدة', 'مرتين', 'مرات', 'مرة'], digits);
    parts.push(`فيه ${times} فاتت من «${h.name}» من ${formatMonthKey(monthKey(h.from), { digits })} ومتسجّلتش تلقائي. راجعها من «المعاملات المتكررة» في الإعدادات وقرّر تسجّلها ولا تبدأ من الجاية.`);
  }
  return parts.length ? parts.join(' ') : null;
}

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
  // dispatch() does NOT clear it; only an explicit import/reset (refused after a failed load, see loadFailed),
  // startFresh() or a successful reload() does.
  let readOnlyReason = null;
  // The load failed (not corrupt data): the slot holds data that was never read and of which no copy was kept, so not
  // even an import or reset may take it over (their safety backup would hold the empty fallback page). Only a
  // successful reload() or startFresh() clears it.
  let loadFailed = false;
  let stale = false; // another tab saved newer data: writing would silently overwrite it
  let maintenanceWarning = null;
  let guards = []; // pending safety backups that must succeed before a destructive result is persisted
  let knownSavedAt = null; // storage's savedAt as of our last load/save (detects other tabs' saves)
  let offExternal = null;
  let readOnlyFromSave = false; // read-only because saving was refused (permission revoked, session ended)
  let retryTimer = null; // a save waiting to be tried again (storage could not confirm its last save)
  let retries = 0;
  let notice = null; // what start-up did that the user should hear about (repaired data)
  let autoPost = null; // { posted: [{ ruleId, name, date }], held: [{ ruleId, name, count, from, to }], message }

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
      kind, saving, lastSavedAt, error, readOnly: readOnlyReason !== null, loadFailed, stale,
      warning: maintenanceWarning || notice, autoPost,
    };
  }

  function emitStatus() {
    const s = status();
    for (const fn of [...statusListeners]) {
      try { fn(s); } catch { /* listener errors must not break the store */ }
    }
  }

  // ----- persistence -------------------------------------------------------

  // undefined: the storage keeps no savedAt (no compare-and-swap possible); FAILED: it could not be read now
  const FAILED = Symbol('failed');
  let readError = null;
  const readSavedAt = async () => {
    if (typeof storage.lastSavedAt !== 'function') return undefined;
    try { return await storage.lastSavedAt(); } catch (e) { readError = e; return FAILED; }
  };

  const revoked = (e) => !!(e && (e.readOnly || e.sessionExpired));

  /** Saving was refused for good (permission revoked, session ended): stop writing, keep the state in memory. */
  function goReadOnly(e) {
    readOnlyReason = (e && e.arabic && e.message) || MSG_REVOKED;
    readOnlyFromSave = true;
    saveError = readOnlyReason;
    if (timer !== null) { clearTimeout(timer); timer = null; }
  }

  /** Tries the save again later (backoff), e.g. when storage could not confirm its last save. */
  function scheduleRetry() {
    if (retryTimer !== null) return;
    const delay = Math.min(SAVE_RETRY_MAX_MS, SAVE_RETRY_MIN_MS * 2 ** retries);
    retries += 1;
    retryTimer = setTimeout(() => { retryTimer = null; drain(); }, delay);
  }

  function clearRetry() {
    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
  }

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
          // compare-and-swap at store level: refuse to overwrite a save made by another tab or device. When the
          // last savedAt cannot be read now, nothing is written (never a save without the check): retry later.
          const current = await readSavedAt();
          if (current === FAILED) {
            if (revoked(readError)) { goReadOnly(readError); break; }
            if (retries > 0) saveError = (readError && readError.arabic && readError.message) || MSG_UNVERIFIED;
            scheduleRetry();
            break;
          }
          if (current !== undefined && current !== knownSavedAt) { stale = true; break; }
          try {
            const at = await storage.save(snapshot);
            savedVersion = v;
            // the savedAt this save produced (re-reading could return another device's newer save as ours)
            if (typeof at === 'string') knownSavedAt = at;
            else {
              const after = await readSavedAt();
              if (after !== FAILED && after !== undefined) knownSavedAt = after;
            }
            lastSavedAt = typeof at === 'string' ? at : fns.now();
            saveError = null;
            loadError = null;
            retries = 0;
          } catch (e) {
            if (e && e.conflict) { stale = true; break; } // another device saved in between: reload, once
            if (revoked(e)) { goReadOnly(e); break; }
            saveError = (e && e.message) || MSG_SAVE;
            if (e && e.transient) scheduleRetry();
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

  /** Saves now; true only when the current state is stored (callers such as the inbox rely on it). */
  async function flush() {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    clearRetry();
    if (readOnlyReason || stale) return false;
    if (draining) await draining;
    if (savedVersion !== version && !readOnlyReason && !stale) await drain();
    return savedVersion === version && !stale && !readOnlyReason;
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
    const reason = action && BACKUP_BEFORE[action.type];
    // never over data that was not read: the safety backup taken first would hold the empty page, not the user's data
    if (reason && loadFailed) throw new ValidationError(MSG_UNREAD, 'readOnly');
    const next = reduce(state, action, snapshotEnv());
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
      loadFailed = true;
      return holdEmpty(MSG_LOAD);
    }
    if (storage.degraded) { // IndexedDB could not be opened: what we see here is not the real data
      loadError = MSG_DEGRADED;
      readOnlyReason = MSG_DEGRADED;
      return raw === null || raw === undefined ? createEmptyState(snapshotEnv()) : safeMigrate(raw)?.state || createEmptyState(snapshotEnv());
    }
    if (raw === null || raw === undefined) return createEmptyState(snapshotEnv());
    const loaded = safeMigrate(raw);
    if (!loaded) {
      await preserveCorrupt(null, raw);
      return holdEmpty(MSG_CORRUPT);
    }
    if (loaded.fixes.length) {
      // keep the data as it was stored (backup first, see settleGuards), then save the repaired state over it
      startGuard(raw, 'corrupt');
      notice = MSG_REPAIRED;
      version += 1;
    }
    return loaded.state;
  }

  /**
   * migrate() + validation + repair (schema loadableState): out-of-range values are repaired, ledger-consistency
   * problems of legacy data are tolerated. { state, fixes } or null when unusable.
   */
  function safeMigrate(raw) {
    try {
      const loaded = loadableState(raw);
      return loaded.state ? { state: loaded.state, fixes: loaded.fixes } : null;
    } catch { return null; }
  }

  /**
   * Posts the pending occurrences of active autoPost rules up to today, but only for rules that are at most
   * AUTO_POST_WINDOW_DAYS behind: a rule with an older pending occurrence (started in the past, or the app was
   * not opened for a long time) is not posted at all and is reported in `held`, so missed months are never
   * recorded without the user deciding. Returns { state, posted: [{ ruleId, name, date }], held }.
   */
  function postDueRecurring(current, e) {
    const cutoff = addDays(e.today, -AUTO_POST_WINDOW_DAYS);
    const held = [];
    const blocked = new Set();
    for (const rule of current.recurring || []) {
      if (!rule || !rule.autoPost || rule.active === false) continue;
      let due = [];
      try { due = dueOccurrences(rule, e.today, HELD_COUNT_LIMIT); } catch { blocked.add(rule.id); continue; }
      if (due.length && due[0] < cutoff) {
        blocked.add(rule.id);
        held.push({ ruleId: rule.id, name: rule.name, count: due.length, from: due[0], to: due[due.length - 1] });
      }
    }
    let s = current;
    const posted = [];
    for (let round = 0; round < MAX_POST_ROUNDS; round += 1) {
      const pending = pendingRecurring(s, e.today).filter((p) => p.rule.autoPost && !blocked.has(p.rule.id));
      if (!pending.length) break;
      for (const { rule, date } of pending) { // oldest first, so each rule's nextDate advances in order
        if (blocked.has(rule.id)) continue;
        try {
          s = reduce(s, { type: 'recurring/post', id: rule.id, date }, { ...e, now: fns.now() });
          posted.push({ ruleId: rule.id, name: rule.name, date });
        } catch {
          blocked.add(rule.id); // invalid rule (deleted/archived account...): leave it for the user
        }
      }
    }
    return { state: s, posted, held };
  }

  function upsertSnapshot(current, e) {
    const month = monthKey(e.today);
    const nw = netWorth(current, e.today);
    const snap = makeSnapshot({
      month, date: e.today, currency: nw.currency, netWorth: nw.total, cash: nw.cash, investments: nw.investments,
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
    const result = raw === null || raw === undefined ? { state: createEmptyState(snapshotEnv()), fixes: [] } : safeMigrate(raw);
    if (!result) throw new Error('unusable stored state');
    const loaded = result.state;
    if (result.fixes.length) notice = MSG_REPAIRED;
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
    autoPost = null;
    if (!readOnlyReason) {
      const before = state;
      try {
        const auto = postDueRecurring(state, e);
        const next = upsertSnapshot(auto.state, { ...e, now: fns.now() });
        if (next !== before) {
          state = next;
          version += 1;
        }
        if (auto.posted.length || auto.held.length) {
          const digits = state.settings && state.settings.digits === 'arab' ? 'arab' : 'latn';
          autoPost = { posted: auto.posted, held: auto.held, message: autoPostMessage(auto.posted, auto.held, digits) };
        }
        if (auto.posted.length) {
          undoStack = [before]; // the start-up postings come back with one undo
          if (auto.posted.length > AUTO_POST_BACKUP_OVER) startGuard(before, 'before-autopost');
        }
      } catch {
        maintenanceWarning = MSG_MAINTENANCE; // keep the loaded state: the app must always boot
        state = before;
        autoPost = null;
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
    loadFailed = false;
    version += 1;
    scheduleSave();
    emitStatus();
    return true;
  }

  /**
   * Discards the in-memory state and loads whatever is stored (after a stale warning or a failed load). When saving
   * was refused (permission revoked), the in-memory changes are kept and the save is simply tried again.
   */
  async function reload() {
    try {
      if (readOnlyReason && readOnlyFromSave) {
        readOnlyReason = null;
        readOnlyFromSave = false;
        saveError = null;
        emitStatus();
        return await flush();
      }
      if (readOnlyReason) {
        const raw = await readStored();
        const result = raw === null || raw === undefined ? { state: createEmptyState(snapshotEnv()), fixes: [] } : safeMigrate(raw);
        if (!result || storage.degraded) return false;
        const loaded = result.state;
        if (result.fixes.length) notice = MSG_REPAIRED;
        readOnlyReason = null;
        loadError = null;
        loadFailed = false;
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
    clearRetry();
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
