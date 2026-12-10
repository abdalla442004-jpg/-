import { test } from 'node:test';
import assert from 'node:assert/strict';
import { egp } from './_helpers.js';
import { createStore, MSG_UNREAD } from '../../src/state/store.js';
import { ValidationError } from '../../src/state/reducer.js';
import { createMemoryStorage } from '../../src/data/storage.js';
import { createEmptyState, makeAccount, makeCategory, makeRecurring } from '../../src/core/schema.js';
import { makeSeqUid } from '../../src/core/ids.js';
import { undoAction } from '../../src/ui/components/toast.js';

const TODAY = '2026-12-09';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeEnv(today = TODAY) {
  const uid = makeSeqUid('s');
  return { uid, now: () => `${today}T09:00:00.000Z`, today: () => today };
}

/** Storage with controllable latency/failures and call counters, wrapping the real memory storage. */
function spyStorage(initial = null, { today = TODAY } = {}) {
  const inner = createMemoryStorage(initial, { now: () => `${today}T08:00:00.000Z` });
  const spy = {
    saves: [], backups: [], inFlight: 0, maxInFlight: 0, delay: 0, failNext: 0, error: new Error('فشل الحفظ'),
    kind: inner.kind,
    load: () => inner.load(),
    lastSavedAt: () => inner.lastSavedAt(),
    listBackups: () => inner.listBackups(),
    saveBackup: async (state, reason) => { spy.backups.push({ state, reason }); return inner.saveBackup(state, reason); },
    async save(state) {
      spy.inFlight += 1;
      spy.maxInFlight = Math.max(spy.maxInFlight, spy.inFlight);
      try {
        if (spy.delay) await sleep(spy.delay);
        if (spy.failNext > 0) { spy.failNext -= 1; throw spy.error; }
        spy.saves.push(state);
        return await inner.save(state);
      } finally { spy.inFlight -= 1; }
    },
    inner,
  };
  return spy;
}

function seeded(extra = (s) => s) {
  const env = { uid: makeSeqUid('seed'), now: `${TODAY}T00:00:00.000Z`, today: TODAY };
  const s = createEmptyState(env);
  s.accounts.push(makeAccount({ id: 'acc_cash', name: 'كاش', type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' }, env));
  return extra(s, env);
}

async function started(storage, opts = {}) {
  const store = createStore({ storage, env: makeEnv(opts.today), saveDelayMs: 10, ...opts.store });
  await store.init();
  return store;
}

const addExpense = (store, amount = 100, extra = {}) => store.dispatch({
  type: 'tx/add', tx: { type: 'expense', amount, accountId: 'acc_cash', categoryId: 'exp_food', date: TODAY, ...extra },
});

// ---------------------------------------------------------------------------

test('init on empty storage: empty state, snapshot, status saved after flush', async () => {
  const storage = spyStorage();
  const store = createStore({ storage, env: makeEnv(), saveDelayMs: 10 });
  assert.equal(store.status().kind, 'loading');
  const state = await store.init();
  assert.equal(state, store.getState());
  assert.equal(state.accounts.length, 0);
  assert.equal(state.schemaVersion >= 1, true);
  assert.equal(store.canUndo(), false);
  assert.equal(state.snapshots.length, 1);
  assert.equal(state.snapshots[0].month, '2026-12');
  assert.equal(store.status().error, null);
  assert.equal(await store.flush(), true);
  assert.equal(storage.saves.length, 1);
  assert.equal(store.status().kind, 'saved');
  assert.equal(store.status().lastSavedAt !== null, true);
  assert.equal(store.storage, storage);
});

test('init loads and migrates stored data', async () => {
  const stored = seeded();
  delete stored.zakatRecords; // older/partial shape
  const store = await started(spyStorage(stored));
  assert.equal(store.getState().accounts.length, 1);
  assert.deepEqual(store.getState().zakatRecords, []);
});

test('init with corrupt storage: backup (when raw is known), empty state, Arabic error', async () => {
  // storage.load() reports corruption with err.corrupt
  const bad1 = spyStorage();
  bad1.load = async () => { const e = new Error('x'); e.corrupt = true; throw e; };
  const s1 = await started(bad1);
  assert.equal(s1.getState().accounts.length, 0);
  assert.match(s1.status().error, /[؀-ۿ]/);
  assert.equal(s1.status().kind, 'error');
  // nothing is written over the unreadable record until the user acts
  await sleep(40);
  assert.equal(bad1.saves.length, 0);
});

test('corrupt storage keeps raw data in a backup and does not overwrite until the user acts', async () => {
  const storage = spyStorage();
  const raw = { schemaVersion: 999, weird: true }; // newer than the app: migrate() throws
  storage.load = async () => raw;
  const store = await started(storage);
  assert.equal(storage.backups.length >= 1, true);
  assert.equal(storage.backups[0].reason, 'corrupt');
  assert.deepEqual(storage.backups[0].state, raw);
  assert.equal(store.getState().accounts.length, 0);
  assert.match(store.status().error, /[؀-ۿ]/);
  await sleep(40);
  assert.equal(storage.saves.length, 0);
  // F1: a user action does NOT release the hold; only an explicit start-fresh does
  store.dispatch({ type: 'account/add', account: { name: 'جديد' } });
  assert.equal(await store.flush(), false);
  await sleep(40);
  assert.equal(storage.saves.length, 0);
  assert.equal(store.status().readOnly, true);
  assert.equal(store.startFresh(), true);
  await store.flush();
  assert.equal(storage.saves.length, 1);
  assert.equal(store.status().error, null); // cleared by the first good save
  assert.equal(store.status().readOnly, false);
});

test('non-JSON junk through real memory storage is reported as corrupt', async () => {
  const storage = createMemoryStorage({ ok: 1 }, { now: () => `${TODAY}T08:00:00.000Z` });
  storage.load = async () => { const e = new Error('تالف'); e.corrupt = true; throw e; };
  const store = await started(storage);
  assert.equal(store.status().kind, 'error');
  assert.equal(store.getState().transactions.length, 0);
});

// ---------------------------------------------------------------------------

test('dispatch updates state, notifies subscribers with (state, action), supports unsubscribe', async () => {
  const store = await started(spyStorage(seeded()));
  const seen = [];
  const off = store.subscribe((s, a) => seen.push([s.transactions.length, a.type]));
  const s = addExpense(store, egp(10));
  assert.equal(s, store.getState());
  assert.deepEqual(seen, [[1, 'tx/add']]);
  off();
  addExpense(store, egp(5));
  assert.equal(seen.length, 1);
  // a throwing subscriber does not break dispatch
  store.subscribe(() => { throw new Error('boom'); });
  assert.doesNotThrow(() => addExpense(store, 1));
  await store.flush();
});

test('invalid dispatch throws ValidationError and leaves state, undo and save queue untouched', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  const before = store.getState();
  const saves = storage.saves.length;
  assert.throws(() => addExpense(store, 0), ValidationError);
  assert.throws(() => store.dispatch({ type: 'nope' }), (e) => !(e instanceof ValidationError));
  assert.equal(store.getState(), before);
  assert.equal(store.canUndo(), false);
  await store.flush();
  assert.equal(storage.saves.length, saves);
});

test('undo restores previous states, saves, and the stack is capped at 30', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  assert.equal(store.undo(), false);
  const init = store.getState();
  for (let i = 0; i < 35; i += 1) addExpense(store, i + 1);
  assert.equal(store.getState().transactions.length, 35);
  let n = 0;
  const events = [];
  store.subscribe((s, a) => events.push(a.type));
  while (store.canUndo()) { assert.equal(store.undo(), true); n += 1; }
  assert.equal(n, 30);
  assert.equal(store.getState().transactions.length, 5);
  assert.equal(store.undo(), false);
  assert.notEqual(store.getState(), init);
  assert.equal(events.length, 30);
  await store.flush();
  assert.equal(storage.saves.at(-1).transactions.length, 5);
});

test('D3: an applied budget suggestion for more categories than the undo stack keeps comes back with one undo', async () => {
  // 19 default expense categories + 16 more = 35 (one budget/set each would need 35 undo steps; the stack keeps 30)
  const storage = spyStorage(seeded((s, env) => {
    for (let i = 1; i <= 16; i += 1) s.categories.push(makeCategory({ id: `exp_extra${i}`, name: `تصنيف ${i}`, kind: 'expense' }, env));
    s.budgets.default = Object.fromEntries(s.categories.filter((c) => c.kind === 'expense').map((c) => [c.id, 777]));
    return s;
  }));
  const store = await started(storage);
  await store.flush();
  const before = store.getState().budgets;
  const ids = Object.keys(before.default);
  assert.ok(ids.length > 30, `${ids.length} categories`);
  addExpense(store); // an earlier change, which the suggestion's undo must leave alone
  const kept = store.getState();
  const amounts = Object.fromEntries(ids.map((id, i) => [id, (i + 1) * 5000]));
  store.dispatch({ type: 'budget/setMany', month: 'default', amounts });
  assert.deepEqual(store.getState().budgets.default, amounts);
  // the toast's «تراجع» (one step: the one change the suggestion made)
  undoAction(store, 1).onClick();
  assert.equal(store.getState(), kept, 'every suggested budget is taken back, and nothing before them');
  assert.deepEqual(store.getState().budgets, before);
  await store.flush();
  assert.deepEqual(storage.saves.at(-1).budgets, before);
});

test('start-up auto-posts come back with one undo; the monthly snapshot alone is not undoable', async () => {
  const stored = seeded((s, env) => {
    s.recurring.push(makeRecurring({ name: 'إيجار', startDate: '2026-12-01', autoPost: true, template: { type: 'expense', amount: 100, accountId: 'acc_cash', categoryId: 'exp_housing' } }, env));
    return s;
  });
  const store = await started(spyStorage(stored));
  assert.equal(store.getState().transactions.length, 1);
  const { autoPost } = store.status();
  assert.deepEqual(autoPost.posted.map((p) => [p.name, p.date]), [['إيجار', '2026-12-01']]);
  assert.deepEqual(autoPost.held, []);
  assert.equal(autoPost.message, 'اتسجّلت معاملة متكررة واحدة جه معادها (إيجار).');
  assert.equal(store.canUndo(), true);
  assert.equal(store.undo(), true);
  assert.equal(store.getState().transactions.length, 0);
  assert.equal(store.getState().recurring[0].nextDate, '2026-12-01');
  assert.equal(store.canUndo(), false);
  // nothing to post: only the snapshot changes, and that is not an undo step
  const plain = await started(spyStorage(seeded()));
  assert.equal(plain.canUndo(), false);
  assert.equal(plain.status().autoPost, null);
});

// ---------------------------------------------------------------------------

test('saves are debounced: many dispatches inside the delay produce one save', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage, { store: { saveDelayMs: 60 } });
  await store.flush();
  const base = storage.saves.length;
  addExpense(store, 1); addExpense(store, 2); addExpense(store, 3);
  assert.equal(store.status().kind, 'dirty');
  await sleep(20);
  assert.equal(storage.saves.length, base);
  await sleep(90);
  assert.equal(storage.saves.length, base + 1);
  assert.equal(storage.saves.at(-1).transactions.length, 3);
  assert.equal(store.status().kind, 'saved');
});

test('flush saves immediately and resolves when everything is persisted', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage, { store: { saveDelayMs: 5000 } });
  addExpense(store, 7);
  assert.equal(await store.flush(), true);
  assert.equal(storage.saves.at(-1).transactions.length, 1);
  assert.equal(await store.flush(), true); // nothing pending: still resolves
  assert.deepEqual(await storage.inner.load().then((s) => s.transactions.length), 1);
});

test('saves are serialized (never two in flight) and re-save when the state changed meanwhile', async () => {
  const storage = spyStorage(seeded());
  storage.delay = 40;
  const store = await started(storage, { store: { saveDelayMs: 1 } });
  await store.flush();
  storage.saves.length = 0;
  addExpense(store, 1);
  await sleep(15); // first save is now in flight
  assert.equal(store.status().saving, true);
  addExpense(store, 2);
  addExpense(store, 3);
  await sleep(15);
  await store.flush();
  assert.equal(storage.maxInFlight, 1);
  assert.equal(storage.saves.length, 2);
  assert.equal(storage.saves[0].transactions.length, 1);
  assert.equal(storage.saves[1].transactions.length, 3);
  assert.equal(store.status().saving, false);
  assert.equal(store.status().kind, 'saved');
});

test('save failure keeps state in memory, sets an Arabic error and retries on next dispatch / flush', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  const statuses = [];
  store.onStatus((s) => statuses.push(s.kind));
  storage.failNext = 1;
  addExpense(store, 5);
  assert.equal(await store.flush(), false);
  assert.equal(store.status().kind, 'error');
  assert.equal(store.status().error, 'فشل الحفظ');
  assert.equal(store.getState().transactions.length, 1); // kept in memory
  // retry on the next dispatch (debounced)
  addExpense(store, 6);
  await sleep(60);
  await store.flush();
  assert.equal(store.status().error, null);
  assert.equal(storage.saves.at(-1).transactions.length, 2);
  assert.ok(statuses.includes('error') && statuses.at(-1) === 'saved');

  // retry on flush alone
  storage.failNext = 1;
  addExpense(store, 7);
  assert.equal(await store.flush(), false);
  assert.equal(await store.flush(), true);
  assert.equal(storage.saves.at(-1).transactions.length, 3);
});

test('save error without message gets a generic Arabic message', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  storage.error = {};
  storage.failNext = 1;
  addExpense(store, 5);
  await store.flush();
  assert.match(store.status().error, /[؀-ۿ]/);
});

test('onStatus notifies on changes and unsubscribes', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  const kinds = [];
  const off = store.onStatus((s) => kinds.push([s.kind, s.saving]));
  addExpense(store, 1);
  await store.flush();
  assert.ok(kinds.some(([k]) => k === 'dirty'));
  assert.ok(kinds.some(([k, saving]) => k === 'saving' && saving));
  assert.deepEqual(kinds.at(-1), ['saved', false]);
  off();
  const n = kinds.length;
  addExpense(store, 2);
  await store.flush();
  assert.equal(kinds.length, n);
});

// ---------------------------------------------------------------------------

test('state/replace and state/reset save a backup of the current state first (fire and forget)', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  const before = store.getState();
  store.dispatch({ type: 'state/reset' });
  assert.equal(storage.backups.at(-1).reason, 'before-reset');
  assert.equal(storage.backups.at(-1).state, before);
  assert.equal(store.getState().accounts.length, 0);

  const replacement = seeded();
  replacement.accounts[0].name = 'مستورد';
  const mid = store.getState();
  store.dispatch({ type: 'state/replace', state: replacement });
  assert.equal(storage.backups.at(-1).reason, 'before-replace');
  assert.equal(storage.backups.at(-1).state, mid);
  assert.equal(store.getState().accounts[0].name, 'مستورد');

  // an invalid replace changes nothing and takes no backup
  const n = storage.backups.length;
  assert.throws(() => store.dispatch({ type: 'state/replace', state: 'junk' }), ValidationError);
  assert.equal(storage.backups.length, n);

  // a failing backup does not break the dispatch
  storage.saveBackup = async () => { throw new Error('no space'); };
  assert.doesNotThrow(() => store.dispatch({ type: 'state/reset' }));
  // undo brings the pre-reset state back
  assert.equal(store.undo(), true);
  assert.equal(store.getState().accounts[0].name, 'مستورد');
  await store.flush();
});

// ---------------------------------------------------------------------------

test('init auto-posts the pending occurrences of active autoPost rules that are at most 31 days behind', async () => {
  const stored = seeded((s, env) => {
    const tpl = { type: 'expense', amount: egp(100), accountId: 'acc_cash', categoryId: 'exp_housing' };
    s.recurring.push(makeRecurring({ id: 'r_auto', name: 'إيجار', startDate: '2026-11-15', frequency: 'monthly', autoPost: true, template: tpl }, env));
    s.recurring.push(makeRecurring({ id: 'r_manual', name: 'يدوي', startDate: '2026-11-15', autoPost: false, template: tpl }, env));
    s.recurring.push(makeRecurring({ id: 'r_off', name: 'متوقف', startDate: '2026-11-15', autoPost: true, active: false, template: tpl }, env));
    s.recurring.push(makeRecurring({ id: 'r_end', name: 'منتهي', startDate: '2026-11-10', endDate: '2026-11-20', frequency: 'weekly', autoPost: true, template: tpl }, env));
    s.recurring.push(makeRecurring({ id: 'r_future', name: 'قادم', startDate: '2026-12-10', autoPost: true, template: tpl }, env));
    s.recurring.push(makeRecurring({ id: 'r_week', name: 'أسبوعي', startDate: '2026-11-18', frequency: 'weekly', autoPost: true, template: tpl }, env));
    return s;
  });
  const storage = spyStorage(stored);
  const store = await started(storage);
  const st = store.getState();
  const by = (id) => st.transactions.filter((t) => t.recurringId === id).map((t) => t.date);
  assert.deepEqual(by('r_auto'), ['2026-11-15']);
  assert.deepEqual(by('r_manual'), []);
  assert.deepEqual(by('r_off'), []);
  assert.deepEqual(by('r_end'), ['2026-11-10', '2026-11-17']);
  assert.deepEqual(by('r_future'), []);
  assert.deepEqual(by('r_week'), ['2026-11-18', '2026-11-25', '2026-12-02', '2026-12-09']);
  const rule = (id) => st.recurring.find((r) => r.id === id);
  assert.equal(rule('r_auto').nextDate, '2026-12-15');
  assert.equal(rule('r_week').nextDate, '2026-12-16');
  assert.equal(rule('r_manual').nextDate, '2026-11-15'); // untouched
  assert.equal(store.status().autoPost.posted.length, 7);
  assert.match(store.status().autoPost.message, /^اتسجّلت 7 معاملات متكررة جه معادها \(/);
  // more than 3 postings: the state from before them is kept as a backup first
  await store.flush();
  assert.equal(storage.backups.filter((b) => b.reason === 'before-autopost').length, 1);
  assert.equal(storage.backups.find((b) => b.reason === 'before-autopost').state.transactions.length, 0);
  // a second start-up posts nothing new
  const again = await started(spyStorage(await (async () => store.storage.inner.load())()));
  assert.equal(again.getState().transactions.length, st.transactions.length);
  assert.equal(again.status().autoPost, null);
});

test('a rule further behind than 31 days is never auto-posted: it is held for the user (no catch-up at start-up)', async () => {
  const stored = seeded((s, env) => {
    s.recurring.push(makeRecurring({ id: 'r_rent', name: 'إيجار', startDate: '2020-01-01', frequency: 'monthly', autoPost: true, template: { type: 'expense', amount: egp(6500), accountId: 'acc_cash', categoryId: 'exp_housing' } }, env));
    s.recurring.push(makeRecurring({ id: 'r_long', name: 'أسبوعي', startDate: '2024-01-01', frequency: 'weekly', autoPost: true, template: { type: 'expense', amount: 1, accountId: 'acc_cash', categoryId: 'exp_food' } }, env));
    s.recurring.push(makeRecurring({ id: 'r_bad', name: 'حساب محذوف', startDate: '2026-11-20', autoPost: true, template: { type: 'expense', amount: 1, accountId: 'acc_gone', categoryId: 'exp_food' } }, env));
    return s;
  });
  const storage = spyStorage(stored);
  const store = await started(storage);
  const st = store.getState();
  assert.equal(st.transactions.length, 0);
  assert.equal(st.recurring.find((r) => r.id === 'r_rent').nextDate, '2020-01-01'); // still pending, for the user
  assert.equal(st.recurring.find((r) => r.id === 'r_bad').nextDate, '2026-11-20'); // invalid rule: skipped
  const { held, posted } = store.status().autoPost;
  assert.deepEqual(posted, []);
  assert.deepEqual(held.map((h) => [h.ruleId, h.count, h.from, h.to]), [
    ['r_rent', 84, '2020-01-01', '2026-12-01'],
    ['r_long', 154, '2024-01-01', '2026-12-07'],
  ]);
  assert.match(store.status().autoPost.message, /^فيه 84 مرة فاتت من «إيجار» من يناير 2020 ومتسجّلتش تلقائي/);
  // it says where the held rule is handled: the recurring transactions card in Settings
  assert.match(store.status().autoPost.message, /راجعها من «المعاملات المتكررة» في الإعدادات وقرّر تسجّلها ولا تبدأ من الجاية\./);
  assert.doesNotMatch(store.status().autoPost.message, /راجعها من المعاملات /);
  assert.equal(store.canUndo(), false);
  await store.flush();
  assert.equal(storage.backups.some((b) => b.reason === 'before-autopost'), false);
});

test('init upserts the current month snapshot from the net worth and replaces it on the next start', async () => {
  const stored = seeded((s) => {
    s.snapshots.push({ month: '2026-12', date: '2026-12-01', netWorth: 1, cash: 1, investments: 0, receivables: 0, liabilities: 0 });
    s.snapshots.push({ month: '2026-11', date: '2026-11-30', netWorth: 5, cash: 5, investments: 0, receivables: 0, liabilities: 0 });
    return s;
  });
  const storage = spyStorage(stored);
  const store = await started(storage);
  const snaps = store.getState().snapshots;
  assert.equal(snaps.length, 2);
  assert.deepEqual(snaps.map((s) => s.month), ['2026-11', '2026-12']);
  assert.equal(snaps[1].netWorth, egp(1000));
  assert.equal(snaps[1].cash, egp(1000));
  assert.equal(snaps[1].date, TODAY);
  assert.equal(snaps[0].netWorth, 5); // old month untouched

  await store.flush();
  const saves = storage.saves.length;
  // identical snapshot on restart: nothing to save
  const storage2 = spyStorage(await storage.inner.load());
  const store2 = await started(storage2);
  assert.equal(store2.status().kind, 'saved');
  await sleep(40);
  assert.equal(storage2.saves.length, 0);
  assert.ok(saves >= 1);

  // snapshot includes receivables/liabilities/investments
  const withDebt = seeded((s, env) => {
    s.debts.push({ id: 'd1', direction: 'owed_to_me', person: 'أحمد', kind: 'qard', openingAmount: egp(200), date: '2026-01-01', dueDate: null, installments: [], collectible: true, notes: '', closed: false, createdAt: env.now });
    s.debts.push({ id: 'd2', direction: 'i_owe', person: 'علي', kind: 'qard', openingAmount: egp(50), date: '2026-01-01', dueDate: null, installments: [], collectible: false, notes: '', closed: false, createdAt: env.now });
    return s;
  });
  const s3 = await started(spyStorage(withDebt));
  const snap = s3.getState().snapshots[0];
  assert.equal(snap.receivables, egp(200));
  assert.equal(snap.liabilities, egp(50));
  assert.equal(snap.netWorth, egp(1000 + 200 - 50));
});

test('daily auto-backup: once per day, only when the newest auto backup is not from today', async () => {
  const storage = spyStorage(seeded());
  await started(storage);
  assert.deepEqual(storage.backups.filter((b) => b.reason === 'auto').length, 1);
  // same day again: no new backup
  await started(storage);
  assert.equal(storage.backups.filter((b) => b.reason === 'auto').length, 1);
  // a manual / other backup does not count
  const s2 = spyStorage(seeded());
  await s2.inner.saveBackup({ x: 1 }, 'before-reset');
  await started(s2);
  assert.equal(s2.backups.filter((b) => b.reason === 'auto').length, 1);
  // next day: another auto backup
  const store = createStore({ storage, env: makeEnv('2026-12-10'), saveDelayMs: 10 });
  await store.init();
  assert.equal(storage.backups.filter((b) => b.reason === 'auto').length, 2);
  const list = await storage.listBackups();
  assert.ok(list.filter((b) => b.reason === 'auto').length >= 1);
  // backup failure never breaks init
  const broken = spyStorage(seeded());
  broken.saveBackup = async () => { throw new Error('quota'); };
  await assert.doesNotReject(() => started(broken));
});

test('default env works (uid, real clock) with a plain memory storage', async () => {
  const storage = createMemoryStorage();
  const store = createStore({ storage, saveDelayMs: 5 });
  await store.init();
  store.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash' } });
  const acc = store.getState().accounts[0];
  assert.match(acc.id, /^acc_/);
  await store.flush();
  const reloaded = await storage.load();
  assert.equal(reloaded.accounts.length, 1);
  assert.match(reloaded.meta.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  const s2 = createStore({ storage });
  await s2.init();
  assert.equal(s2.getState().accounts[0].name, 'كاش');
  await s2.flush();
});

// ---------------------------------------------------------------------------
// Review fixes F1, F2, F5, F6, F10, F11
// ---------------------------------------------------------------------------

import { openStorage } from '../../src/data/storage.js';
import { createFakeLocalStorage } from './_fakeidb.js';

const arabicText = /[؀-ۿ]/;

test('F1: a transient load failure is retried and a later success loads the real data', async () => {
  const storage = spyStorage(seeded());
  let calls = 0;
  const real = storage.load;
  storage.load = async () => { calls += 1; if (calls === 1) throw new Error('IDB hiccup'); return real(); };
  const store = await started(storage, { store: { loadRetryDelayMs: 1 } });
  assert.equal(calls, 2);
  assert.equal(store.getState().accounts[0].id, 'acc_cash');
  assert.equal(store.status().error, null);
  assert.equal(store.status().readOnly, false);
});

/** The refusal of an import or reset over stored data that was never read. */
const unreadRefusal = (e) => e instanceof ValidationError && e.message === MSG_UNREAD && /[؀-ۿ]/.test(e.message);

test('F1: a persistent load failure never lets a user action overwrite the stored data', async () => {
  const storage = spyStorage(seeded());
  const realLoad = storage.load;
  storage.load = async () => { throw new Error('IDB down'); };
  const store = await started(storage, { store: { loadRetryDelayMs: 1 } });
  assert.equal(store.status().readOnly, true);
  assert.match(store.status().error, arabicText);
  store.dispatch({ type: 'account/add', account: { name: 'أول' } });
  store.dispatch({ type: 'account/add', account: { name: 'جديد' } });
  assert.equal(await store.flush(), false);
  await sleep(40);
  assert.equal(storage.saves.length, 0, 'the real record was never replaced');
  assert.equal(store.undo(), true);
  await sleep(40);
  assert.equal(storage.saves.length, 0, 'undo does not release the hold either');
  // no automatic backup of the empty fallback state
  assert.equal(storage.backups.filter((b) => b.reason === 'auto').length, 0);
  // D1: not even an explicit import or reset takes over a slot that was never read (see the D1 test below)
  assert.throws(() => store.dispatch({ type: 'state/replace', state: seeded() }), unreadRefusal);
  assert.equal(await store.flush(), false);
  assert.equal(storage.saves.length, 0);
  // once the stored data can be read, reload() brings it back, and an explicit restore takes over the slot as usual
  storage.load = realLoad;
  assert.equal(await store.reload(), true);
  assert.equal(store.status().readOnly, false);
  store.dispatch({ type: 'state/replace', state: seeded() });
  await store.flush();
  assert.equal(storage.saves.length, 1);
  assert.equal(store.status().readOnly, false);
  assert.equal(store.status().error, null);
});

test('D1: after a failed load an import, demo or reset is refused: nothing written, no backup of the empty page', async () => {
  const storage = spyStorage(seeded());
  const realLoad = storage.load;
  // the stored data cannot be read now, but its savedAt can (as when only the data docs of the Claude db fail)
  storage.load = async () => { throw Object.assign(new Error('unavailable'), { transient: true }); };
  const store = await started(storage, { store: { loadRetryDelayMs: 1 } });
  const st = store.status();
  assert.equal(st.readOnly, true);
  assert.equal(st.loadFailed, true);
  const empty = store.getState();
  assert.equal(empty.accounts.length, 0, 'the fallback page is empty');
  const demoLike = seeded((s) => { s.accounts[0].name = 'بيانات تجريبية'; return s; });
  assert.throws(() => store.dispatch({ type: 'state/replace', state: demoLike }), unreadRefusal);
  assert.throws(() => store.dispatch({ type: 'state/reset' }), unreadRefusal);
  assert.equal(store.getState(), empty, 'the state did not change');
  assert.equal(store.canUndo(), false, 'nothing to undo back to an empty page');
  assert.equal(await store.flush(), false);
  await sleep(40);
  assert.equal(storage.saves.length, 0, 'the stored data was not replaced');
  assert.deepEqual(storage.backups, [], 'no safety backup of the empty page');
  assert.equal(store.status().readOnly, true);
  assert.equal(store.status().loadFailed, true);
  assert.equal((await storage.inner.load()).accounts[0].name, 'كاش', 'the real data is still stored');
  // a retry that still cannot read keeps the hold
  assert.equal(await store.reload(), false);
  assert.equal(store.status().loadFailed, true);
  assert.throws(() => store.dispatch({ type: 'state/reset' }), unreadRefusal);
  // a retry that reads the data releases it; the next import is backed up with the data that was read
  storage.load = realLoad;
  assert.equal(await store.reload(), true);
  assert.equal(store.status().loadFailed, false);
  assert.equal(store.status().readOnly, false);
  assert.equal(store.getState().accounts[0].name, 'كاش');
  store.dispatch({ type: 'state/replace', state: demoLike });
  assert.equal(await store.flush(), true);
  assert.equal(storage.backups.length, 1);
  assert.equal(storage.backups[0].reason, 'before-replace');
  assert.equal(storage.backups[0].state.accounts[0].name, 'كاش', 'the backup holds the user\'s data, not an empty page');
  assert.equal(storage.saves.at(-1).accounts[0].name, 'بيانات تجريبية');

  // startFresh() (the explicit API) still lets a caller start over
  const other = spyStorage(seeded());
  other.load = async () => { throw new Error('IDB down'); };
  const fresh = await started(other, { store: { loadRetryDelayMs: 1 } });
  assert.equal(fresh.startFresh(), true);
  assert.equal(fresh.status().loadFailed, false);
  assert.doesNotThrow(() => fresh.dispatch({ type: 'state/reset' }));

  // corrupt data was read and kept first (a 'corrupt' backup), so an import may take its place: the recovery the
  // corrupt-data message points to
  const bad = spyStorage(seeded());
  bad.load = async () => { throw Object.assign(new Error('x'), { corrupt: true, rawJson: '{"schemaVersion":1,"acc' }); };
  const recovering = await started(bad);
  assert.equal(recovering.status().readOnly, true);
  assert.equal(recovering.status().loadFailed, false);
  assert.equal(bad.backups[0].reason, 'corrupt');
  recovering.dispatch({ type: 'state/replace', state: seeded() });
  assert.equal(await recovering.flush(), true);
  assert.equal(recovering.status().readOnly, false);
});

test('F2: corrupt stored text is preserved verbatim in a backup before anything else happens', async () => {
  const ls = createFakeLocalStorage();
  const truncated = '{"savedAt":"x","json":"{\\"schemaVersion\\":1,\\"acc';
  ls.setItem('mizan:state', truncated);
  const storage = await openStorage({ idb: null, ls, now: () => `${TODAY}T08:00:00.000Z` });
  const store = await started(storage);
  const backups = await storage.listBackups();
  const corrupt = backups.filter((b) => b.reason === 'corrupt');
  assert.equal(corrupt.length, 1);
  assert.equal(await storage.loadRawBackup(corrupt[0].id), truncated);
  assert.equal(store.status().readOnly, true);
  store.dispatch({ type: 'account/add', account: { name: 'جديد' } });
  await store.flush();
  assert.equal(ls.getItem('mizan:state'), truncated, 'the damaged record is untouched');
  assert.equal(backups.filter((b) => b.reason === 'auto').length, 0);
});

test('F2: corrupt JSON inside a valid envelope is preserved too', async () => {
  const ls = createFakeLocalStorage();
  const rec = JSON.stringify({ savedAt: 'x', json: '{"schemaVersion":1,"acc' });
  ls.setItem('mizan:state', rec);
  const storage = await openStorage({ idb: null, ls });
  await started(storage);
  const corrupt = (await storage.listBackups()).filter((b) => b.reason === 'corrupt');
  assert.equal(corrupt.length, 1);
  assert.equal(await storage.loadRawBackup(corrupt[0].id), '{"schemaVersion":1,"acc');
});

test('F10: JSON-valid but malformed stored data never prevents boot and is kept as a backup', async () => {
  for (const patch of [{ transactions: [null] }, { debts: [null] }, { snapshots: [null] }, { accounts: [{ id: 'a' }] }]) {
    const bad = { ...seeded(), ...patch };
    const storage = spyStorage(bad);
    const store = await started(storage);
    assert.equal(store.status().readOnly, true, JSON.stringify(Object.keys(patch)));
    assert.equal(store.getState().transactions.length, 0);
    assert.equal(storage.backups.filter((b) => b.reason === 'corrupt').length, 1);
    await sleep(30);
    assert.equal(storage.saves.length, 0);
  }
});

test('F10: legacy data that is only ledger-inconsistent still loads (and can be repaired)', async () => {
  const stored = seeded((s, env) => {
    s.holdings.push({ id: 'h1', name: 'ذهب', assetClass: 'gold', openingQuantity: 0, openingCost: 0, openingDate: '2026-01-01' });
    s.transactions.push(
      { id: 't1', type: 'sell', date: '2026-02-01', amount: 100, accountId: 'acc_cash', holdingId: 'h1', quantity: 5, createdAt: env.now },
    );
    return s;
  });
  const store = await started(spyStorage(stored));
  assert.equal(store.status().readOnly, false);
  assert.equal(store.getState().transactions.length, 1);
});

test('F5: a failed safety backup keeps the destructive result out of storage and reports the error', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  storage.saveBackup = async () => { throw new Error('no space'); };
  store.dispatch({ type: 'state/reset' });
  assert.equal(store.getState().accounts.length, 0);
  assert.equal(await store.flush(), false);
  assert.equal(storage.saves.length, 0, 'the reset was not persisted without a backup');
  assert.equal(store.status().kind, 'error');
  assert.match(store.status().error, /نسخة احتياطية/);
  // undo returns to the state the stored copy already has
  assert.equal(store.undo(), true);
  assert.equal(store.getState().accounts[0].id, 'acc_cash');
  await store.flush();
  assert.equal(store.status().error, null);
});

test('F5: when the backup succeeds on retry the destructive result is persisted', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  const realBackup = storage.saveBackup;
  storage.saveBackup = async () => { throw new Error('transient'); };
  store.dispatch({ type: 'state/reset' });
  assert.equal(await store.flush(), false);
  storage.saveBackup = realBackup;
  assert.equal(await store.flush(), true);
  assert.equal(storage.saves.at(-1).accounts.length, 0);
  assert.equal(storage.backups.at(-1).reason, 'before-reset');
});

test('F5: the destructive result is saved only after the backup has been written', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  const order = [];
  const realBackup = storage.saveBackup;
  storage.saveBackup = async (st, reason) => { await sleep(30); order.push('backup'); return realBackup(st, reason); };
  const realSave = storage.save;
  storage.save = async (st) => { order.push('save'); return realSave(st); };
  store.dispatch({ type: 'state/reset' });
  await store.flush();
  assert.deepEqual(order, ['backup', 'save']);
});

function sharedStorages() {
  let clock = 0;
  const inner = createMemoryStorage(seeded(), { now: () => new Date(Date.UTC(2026, 11, 9, 8, 0, clock++)).toISOString() });
  const listeners = new Set();
  const wrap = () => ({
    kind: 'memory',
    load: () => inner.load(),
    lastSavedAt: () => inner.lastSavedAt(),
    save: (st) => inner.save(st),
    saveBackup: (st, r, o) => inner.saveBackup(st, r, o),
    listBackups: () => inner.listBackups(),
    onExternalSave: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  });
  return { inner, wrap, emit: (msg) => listeners.forEach((fn) => fn(msg)) };
}

test('F6: a second tab cannot silently overwrite what the first tab saved (compare-and-swap)', async () => {
  const sh = sharedStorages();
  const a = await started(sh.wrap());
  const b = await started(sh.wrap());
  a.dispatch({ type: 'account/add', account: { name: 'من التاب أ' } });
  assert.equal(await a.flush(), true);
  b.dispatch({ type: 'account/add', account: { name: 'من التاب ب' } });
  assert.equal(await b.flush(), false);
  assert.equal(b.status().stale, true);
  assert.match(b.status().error, arabicText);
  const stored = await sh.inner.load();
  assert.deepEqual(stored.accounts.map((x) => x.name).sort(), ['كاش', 'من التاب أ'].sort(), 'tab B did not erase tab A');
  assert.throws(() => addExpense(b, 1), ValidationError, 'a stale tab refuses further edits');
  // reloading adopts the stored state and lets the tab work again
  assert.equal(await b.reload(), true);
  assert.equal(b.status().stale, false);
  assert.equal(b.getState().accounts.length, 2);
  addExpense(b, 5);
  assert.equal(await b.flush(), true);
});

test('F6: an external save is adopted silently when there are no local unsaved changes', async () => {
  const sh = sharedStorages();
  const a = await started(sh.wrap());
  await a.flush();
  const b = await started(sh.wrap());
  await b.flush();
  const seen = [];
  b.subscribe((st, action) => seen.push(action.type));
  a.dispatch({ type: 'account/add', account: { name: 'من التاب أ' } });
  await a.flush();
  sh.emit({ type: 'saved', savedAt: await sh.inner.lastSavedAt() });
  await sleep(20);
  assert.equal(b.getState().accounts.length, 2);
  assert.ok(seen.includes('state/external'));
  assert.equal(b.status().stale, false);
  assert.equal(b.canUndo(), false);
});

test('F6: an external save while this tab has unsaved changes marks it stale instead of merging', async () => {
  const sh = sharedStorages();
  const a = await started(sh.wrap());
  const b = await started(sh.wrap());
  b.dispatch({ type: 'account/add', account: { name: 'محلي' } });
  a.dispatch({ type: 'account/add', account: { name: 'من التاب أ' } });
  await a.flush();
  sh.emit({ type: 'saved', savedAt: await sh.inner.lastSavedAt() });
  assert.equal(b.status().stale, true);
  await sleep(40);
  assert.deepEqual((await sh.inner.load()).accounts.map((x) => x.name).sort(), ['كاش', 'من التاب أ'].sort());
});

test('F11: the daily auto-backup compares days in one zone, so a timestamp from the previous UTC day does not repeat it', async () => {
  const storage = createMemoryStorage(seeded(), { now: () => '2026-12-08T22:30:00.000Z' }); // 00:30 on 2026-12-09 in Egypt
  for (let i = 0; i < 5; i += 1) await started(storage);
  const autos = (await storage.listBackups()).filter((b) => b.reason === 'auto');
  assert.equal(autos.length, 1);
  assert.equal(autos[0].day, TODAY);
});

test('F11: the daily auto-backup is skipped while the state is the empty fallback of a failed load', async () => {
  const storage = spyStorage(seeded());
  storage.load = async () => { const e = new Error('x'); e.corrupt = true; throw e; };
  await started(storage);
  assert.equal(storage.backups.filter((b) => b.reason === 'auto').length, 0);
});

// ---------------------------------------------------------------------------
// Repair on load, snapshot currency, save safety (final review)
// ---------------------------------------------------------------------------

test('out-of-range stored values are repaired on load (not an empty read-only app); the original is kept first', async () => {
  const stored = seeded((s, env) => {
    s.holdings.push({ id: 'h1', name: 'صندوق', assetClass: 'equity_fund', openingQuantity: 1, openingCost: 100, openingDate: '2026-01-01',
      price: 2e13, priceDate: '2026-12-01', prices: [{ date: '2026-11-01', price: 5000 }, { date: '2026-12-01', price: 1e20 }] });
    s.budgets = { default: { exp_food: 9e15, exp_transport: egp(300) } };
    s.recurring.push(makeRecurring({ id: 'r1', name: 'كل 9000 سنة', startDate: '2026-12-20', frequency: 'yearly', template: { type: 'expense', amount: 1, accountId: 'acc_cash', categoryId: 'exp_food' } }, env));
    s.recurring[0].interval = 9000;
    s.recurring[0].nextDate = '11026-12-20';
    return s;
  });
  const storage = spyStorage(stored);
  const store = await started(storage);
  const st = store.getState();
  assert.equal(store.status().readOnly, false);
  assert.equal(st.accounts.length, 1);
  assert.deepEqual(st.holdings[0].prices, [{ date: '2026-11-01', price: 5000 }]);
  assert.equal(st.holdings[0].price, 5000);
  assert.equal(st.holdings[0].priceDate, '2026-11-01');
  assert.deepEqual(st.budgets.default, { exp_transport: egp(300) });
  assert.equal(st.recurring[0].interval, 120);
  assert.equal(st.recurring[0].active, false);
  assert.equal(st.recurring[0].nextDate, '2026-12-20');
  assert.match(store.status().warning, /^لقينا قيم مش منطقية في بياناتك/);
  assert.equal(await store.flush(), true);
  // the data as it was stored is a backup, written before the repaired state replaced it
  const original = storage.backups.find((b) => b.reason === 'corrupt');
  assert.equal(original.state.holdings[0].price, 2e13);
  assert.equal(storage.saves.length >= 1, true);
  assert.equal((await storage.inner.load()).holdings[0].price, 5000);
  // the next start finds nothing to repair
  const again = await started(spyStorage(await storage.inner.load()));
  assert.equal(again.status().warning, null);
});

test('the monthly snapshot is in the base currency (SAR base -> SAR snapshot)', async () => {
  const stored = seeded((s) => {
    s.settings.currency = 'SAR';
    s.settings.fxRates = [{ date: '2026-12-01', currency: 'SAR', rate: 14 }];
    s.accounts[0].currency = 'SAR';
    return s;
  });
  const store = await started(spyStorage(stored));
  const [snap] = store.getState().snapshots;
  assert.equal(snap.currency, 'SAR');
  assert.equal(snap.netWorth, egp(1000)); // 1,000 riyals, not converted and not labelled EGP
});

test('save safety: the savedAt a save resolves with is kept (a newer save by another device is not taken as ours)', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  // another device saves right after our next save: re-reading lastSavedAt would return ITS savedAt
  const realSave = storage.save;
  let other = null;
  storage.save = async (state) => {
    const at = await realSave(state);
    other = '2026-12-09T09:59:59.000Z';
    return at;
  };
  storage.lastSavedAt = async () => other || storage.inner.lastSavedAt();
  addExpense(store);
  assert.equal(await store.flush(), true);
  addExpense(store, 200);
  assert.equal(await store.flush(), false); // compare-and-swap catches the other device's save
  assert.equal(store.status().stale, true);
});

test('save safety: a conflict from save() marks the store stale once (reload UI), not an error on every save', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  storage.failNext = 1;
  storage.error = Object.assign(new Error('اتحفظت تعديلات من جهاز تاني'), { conflict: true, arabic: true });
  addExpense(store);
  assert.equal(await store.flush(), false);
  assert.equal(store.status().stale, true);
  assert.equal(store.status().kind, 'error');
  const saves = storage.saves.length;
  assert.throws(() => addExpense(store, 300), ValidationError); // no more writes over the other device's data
  await sleep(30);
  assert.equal(storage.saves.length, saves);
});

test('save safety: when the last savedAt cannot be read nothing is written; the save is retried later', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  const realLast = storage.lastSavedAt;
  let failing = true;
  storage.lastSavedAt = async () => {
    if (failing) throw Object.assign(new Error('تعذّر التأكد من آخر نسخة محفوظة'), { transient: true, arabic: true });
    return realLast();
  };
  const saves = storage.saves.length;
  addExpense(store);
  assert.equal(await store.flush(), false);
  assert.equal(storage.saves.length, saves); // never a save without the compare-and-swap
  assert.equal(store.status().kind, 'dirty');
  failing = false;
  await sleep(1200); // the retry (1 s backoff)
  assert.equal(storage.saves.length, saves + 1);
  assert.equal(store.status().kind, 'saved');
  store.dispose();
});

test('save safety: a revoked permission makes the store read-only with an Arabic notice; retry keeps the changes', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  await store.flush();
  storage.failNext = 1;
  storage.error = Object.assign(new Error('صلاحية حفظ بياناتك اتسحبت'), { readOnly: true, arabic: true });
  addExpense(store);
  assert.equal(await store.flush(), false);
  const st = store.status();
  assert.equal(st.readOnly, true);
  assert.equal(st.error, 'صلاحية حفظ بياناتك اتسحبت');
  assert.equal(store.getState().transactions.length, 1); // the change stays on screen
  addExpense(store, 300); // still usable; nothing is written while read-only
  await sleep(30);
  const saves = storage.saves.length;
  assert.equal(await store.flush(), false);
  assert.equal(storage.saves.length, saves);
  // permission back: retrying saves the in-memory changes instead of reloading over them
  assert.equal(await store.reload(), true);
  assert.equal(store.status().readOnly, false);
  assert.equal((await storage.inner.load()).transactions.length, 2);
});

test('save safety: flush() is true only when the current state is stored', async () => {
  const storage = spyStorage(seeded());
  const store = await started(storage);
  assert.equal(await store.flush(), true);
  storage.failNext = 1;
  addExpense(store);
  assert.equal(await store.flush(), false);
  assert.equal(await store.flush(), true); // the retry succeeds
});
