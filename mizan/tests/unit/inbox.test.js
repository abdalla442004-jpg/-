import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createInboxProcessor, inboxMarker, INBOX_ACTIONS, INBOX_SETTINGS_KEYS, INBOX_LIMITS, INBOX_CLAIM_TTL_MS,
  INBOX_DAILY_LIMITS, INBOX_DESTRUCTIVE, INBOX_BACKUP_REASON,
} from '../../src/claude/inbox.js';
import { createStore } from '../../src/state/store.js';
import { createMemoryStorage } from '../../src/data/storage.js';
import { createEmptyState, makeAccount } from '../../src/core/schema.js';
import { makeSeqUid } from '../../src/core/ids.js';
import { createFakeDb } from './_fakedb.js';

const TODAY = '2026-12-09';
const T0 = Date.parse(`${TODAY}T10:00:00.000Z`);
const UID = 'u1';
const INBOX = `data/users/${UID}/lists/inbox`;
const ARABIC = /[؀-ۿ]/;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function waitFor(pred, what, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(3);
  }
}

/** One clock for the store and the processors of a "device"; advance() lets claims expire without waiting. */
function makeClock(start = T0) {
  const clock = { t: start, now: () => new Date(clock.t).toISOString(), advance(ms) { clock.t += ms; } };
  return clock;
}

function seedState() {
  const at = new Date(T0).toISOString();
  const env = { uid: makeSeqUid('seed'), now: () => at, today: () => TODAY };
  const s = createEmptyState({ uid: makeSeqUid('seed0'), now: at, today: TODAY });
  s.accounts.push(makeAccount({ id: 'acc_cash', name: 'كاش', type: 'cash', openingBalance: 100000, openingDate: '2026-01-01' }, env));
  return s;
}

const memStorage = (clock = makeClock()) => createMemoryStorage(seedState(), { now: clock.now });

/** Saves fail while `ctl.failing` is true (quota, network...). Turn it on after the store's first save (init). */
function failingSaves(storage, ctl) {
  const realSave = storage.save.bind(storage);
  storage.save = async (state) => {
    if (ctl.failing) throw new Error('المساحة المتاحة خلصت');
    return realSave(state);
  };
  return storage;
}

let storeSeq = 0;
async function openStore(t, storage, clock = makeClock()) {
  storeSeq += 1;
  const env = { uid: makeSeqUid(`s${storeSeq}_`), now: clock.now, today: () => TODAY };
  const store = createStore({ storage, env, saveDelayMs: 5 });
  await store.init();
  await store.flush(); // start from a saved state (init may schedule a first save)
  t.after(() => store.dispose());
  return store;
}

function startProcessor(t, db, store, opts = {}) {
  const batches = [];
  const proc = createInboxProcessor({ db, uid: UID, store, onApplied: (b) => batches.push(b), retryDelayMs: 10, ...opts });
  proc.start();
  t.after(() => proc.stop());
  return { proc, batches };
}

const pendingDoc = (createdAt, action, note = '') => ({ createdAt, source: 'claude', note, status: 'pending', action });
const expense = (amount, extra = {}) => ({ type: 'expense', amount, accountId: 'acc_cash', categoryId: 'exp_food', date: TODAY, ...extra });
const addTx = (amount, extra) => ({ type: 'tx/add', payload: { tx: expense(amount, extra) } });
const at = (sec) => `${TODAY}T09:00:${String(sec).padStart(2, '0')}Z`;
const docOf = (fake, id) => fake.dump(INBOX)[`${INBOX}/${id}`];
const amounts = (store) => store.getState().transactions.map((x) => x.amount).sort((a, b) => a - b);
const hashOf = (id, data) => inboxMarker(id, data).slice(`claude:${id}:`.length);

// ---------------------------------------------------------------------------
// The happy path
// ---------------------------------------------------------------------------

test('applies a request, saves it, and only then marks it applied (resultId, marker tag, undoable batch)', async (t) => {
  const fake = createFakeDb();
  const req = pendingDoc(at(0), addTx(2500), 'قهوة');
  fake.seed(`${INBOX}/r1`, req);
  const storage = memStorage();
  const store = await openStore(t, storage);
  const seen = [];
  const { proc, batches } = startProcessor(t, fake.db, store, {
    onApplied: (b) => { batches.push(b); seen.push({ status: docOf(fake, 'r1').status, saved: storage.load() }); },
  });
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'applied');

  const [tx] = store.getState().transactions;
  assert.equal(tx.amount, 2500);
  assert.ok(tx.tags.includes(inboxMarker('r1', req)), 'the tx carries the request marker');
  const doc = docOf(fake, 'r1');
  assert.equal(doc.resultId, tx.id);
  assert.equal(doc.error, null);
  assert.equal(doc.appliedHash, hashOf('r1', req));
  assert.ok(doc.appliedBy && doc.appliedAt);
  // when the batch is reported the state is already saved and the doc is not final yet
  assert.equal(seen[0].status, 'claimed');
  assert.equal((await seen[0].saved).transactions.length, 1);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].applied, [{ id: 'r1', note: 'قهوة', action: 'tx/add', resultId: tx.id }]);
  assert.deepEqual(batches[0].recovered, []);
  assert.equal(batches[0].dispatched, 1);
  assert.equal(batches[0].undoable, true);
  assert.deepEqual(proc.handled(), ['r1']);
  await proc.processNow(); // joins the run in progress, if any
  assert.deepEqual(await proc.processNow(), { applied: 0, rejected: 0 });
  assert.equal(store.getState().transactions.length, 1);
});

test('exports the whitelist, the settings keys and the limits', () => {
  assert.ok(INBOX_ACTIONS.includes('tx/add') && INBOX_ACTIONS.includes('fx/setRate'));
  for (const type of ['state/replace', 'state/reset', 'account/delete', 'category/delete']) assert.ok(!INBOX_ACTIONS.includes(type), type);
  assert.deepEqual(INBOX_SETTINGS_KEYS, ['metalPrices', 'metalPricesUpdatedAt']);
  assert.deepEqual({ ...INBOX_LIMITS }, { maxRequestBytes: 16384, maxTextLength: 500, maxListLength: 120 });
  assert.equal(INBOX_CLAIM_TTL_MS, 120000);
  assert.match(inboxMarker('r1', pendingDoc(at(0), addTx(1))), /^claude:r1:[0-9a-z]+$/);
});

// ---------------------------------------------------------------------------
// Critical: applied means saved; never applied twice across sessions
// ---------------------------------------------------------------------------

test('never marks a request applied while the save fails; confirms it once the save works', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, pendingDoc(at(0), addTx(7500), 'بنزين'));
  const ctl = { failing: false };
  const storage = failingSaves(memStorage(), ctl);
  const store = await openStore(t, storage);
  ctl.failing = true;
  const { batches } = startProcessor(t, fake.db, store);
  await waitFor(() => store.getState().transactions.length === 1, 'dispatch');
  await sleep(60); // several retries, all failing
  assert.equal(docOf(fake, 'r1').status, 'claimed');
  assert.equal(batches.length, 0, 'nothing is reported while unsaved');
  assert.ok(store.status().error);

  ctl.failing = false;
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'applied after the save');
  assert.deepEqual((await storage.load()).transactions.map((x) => x.amount), [7500]);
  assert.deepEqual(amounts(store), [7500]);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].recovered.map((e) => e.id), ['r1']); // dispatched by an earlier batch: no undo offered
  assert.equal(batches[0].dispatched, 0);
});

test('the next session confirms a saved request whose status was never written, without applying it again', async (t) => {
  const clock = makeClock();
  const fake = createFakeDb();
  const req = pendingDoc(at(0), addTx(12000), 'كهربا');
  fake.seed(`${INBOX}/r1`, req);
  const storage = memStorage(clock);

  // session 1: saved, then the page closes before the status write
  const store1 = await openStore(t, storage, clock);
  let saved1 = false;
  const p1 = createInboxProcessor({ db: fake.db, uid: UID, store: store1, now: clock.now, onApplied: () => { saved1 = true; p1.stop(); } });
  p1.start();
  t.after(() => p1.stop());
  await waitFor(() => saved1, 'session 1 saved');
  await sleep(20);
  assert.equal(docOf(fake, 'r1').status, 'claimed');
  store1.dispose();

  // session 2 (another page), after the old claim expired
  clock.advance(INBOX_CLAIM_TTL_MS + 1000);
  const store2 = await openStore(t, storage, clock);
  assert.deepEqual(amounts(store2), [12000]);
  const { batches } = startProcessor(t, fake.connect().db, store2, { now: clock.now });
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'applied by session 2');
  assert.deepEqual(amounts(store2), [12000], 'not applied twice');
  assert.equal(docOf(fake, 'r1').resultId, store2.getState().transactions[0].id);
  assert.deepEqual(batches[0].applied, []);
  assert.deepEqual(batches[0].recovered.map((e) => e.id), ['r1']);
});

test('the next session applies a claimed request whose change was never saved, exactly once', async (t) => {
  const clock = makeClock();
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, pendingDoc(at(0), addTx(5000)));
  const ctl = { failing: false };
  const storage = failingSaves(memStorage(clock), ctl);
  const store1 = await openStore(t, storage, clock);
  ctl.failing = true;
  const s1 = startProcessor(t, fake.db, store1, { now: clock.now });
  await waitFor(() => store1.getState().transactions.length === 1, 'session 1 dispatch');
  await sleep(20);
  s1.proc.stop();
  store1.dispose(); // closed with the change unsaved
  assert.equal(docOf(fake, 'r1').status, 'claimed');

  ctl.failing = false;
  clock.advance(INBOX_CLAIM_TTL_MS + 1000);
  const store2 = await openStore(t, storage, clock);
  assert.deepEqual(amounts(store2), []);
  const { batches } = startProcessor(t, fake.connect().db, store2, { now: clock.now });
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'applied by session 2');
  assert.deepEqual(amounts(store2), [5000]);
  assert.deepEqual((await storage.load()).transactions.map((x) => x.amount), [5000]);
  assert.equal(batches[0].applied.length, 1);
});

test('a taken-over add without a marker is recognized by its fields (no duplicate account)', async (t) => {
  const clock = makeClock();
  const fake = createFakeDb();
  const req = pendingDoc(at(0), { type: 'account/add', payload: { account: { name: 'بنك مصر', type: 'bank', openingBalance: 250000, openingDate: '2026-01-01' } } });
  fake.seed(`${INBOX}/a1`, req);
  const storage = memStorage(clock);
  const store1 = await openStore(t, storage, clock);
  let saved1 = false;
  const p1 = createInboxProcessor({ db: fake.db, uid: UID, store: store1, now: clock.now, onApplied: () => { saved1 = true; p1.stop(); } });
  p1.start();
  t.after(() => p1.stop());
  await waitFor(() => saved1, 'session 1 saved');
  store1.dispose();

  clock.advance(INBOX_CLAIM_TTL_MS + 1000);
  const store2 = await openStore(t, storage, clock);
  startProcessor(t, fake.connect().db, store2, { now: clock.now });
  await waitFor(() => docOf(fake, 'a1').status === 'applied', 'applied by session 2');
  const banks = store2.getState().accounts.filter((a) => a.name === 'بنك مصر');
  assert.equal(banks.length, 1);
  assert.equal(docOf(fake, 'a1').resultId, banks[0].id);
});

// ---------------------------------------------------------------------------
// Major: claims between devices
// ---------------------------------------------------------------------------

test("another device's live claim is left alone until it expires, then taken over", async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, {
    ...pendingDoc(at(0), addTx(3000)), status: 'claimed', claimedBy: 'phone:x', claimToken: 'tok', claimedAt: new Date().toISOString(),
  });
  const store = await openStore(t, memStorage());
  const { batches } = startProcessor(t, fake.db, store, { claimTtlMs: 150 });
  await sleep(60);
  assert.equal(store.getState().transactions.length, 0);
  assert.equal(docOf(fake, 'r1').claimedBy, 'phone:x');
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'takeover after expiry');
  assert.deepEqual(amounts(store), [3000]);
  assert.equal(batches[0].applied.length, 1);
});

test('two devices racing for the same requests apply each of them exactly once', async (t) => {
  const fake = createFakeDb();
  fake.latency = 4;
  const phone = fake.connect();
  const claude = fake.connect();
  const laptopStore = await openStore(t, memStorage());
  const phoneStore = await openStore(t, memStorage());
  startProcessor(t, fake.db, laptopStore, { deviceId: 'laptop' });
  startProcessor(t, phone.db, phoneStore, { deviceId: 'phone' });
  await sleep(40);
  const delays = [0, 2, 4, 6, 9, 14];
  for (const [i, delay] of delays.entries()) {
    phone.setDeliveryDelay(delay);
    await claude.db.doc(`${INBOX}/r${i}`).set(pendingDoc(at(i), addTx(1000 + i)));
    await waitFor(() => docOf(fake, `r${i}`).status === 'applied', `r${i} applied`);
    await sleep(40); // a second (wrong) apply would land meanwhile
  }
  assert.deepEqual([...amounts(laptopStore), ...amounts(phoneStore)].sort((a, b) => a - b), delays.map((_, i) => 1000 + i));
});

test('claims of changes waiting for a save stay alive, so another device does not take them over', async (t) => {
  const fake = createFakeDb();
  const phone = fake.connect();
  fake.seed(`${INBOX}/r1`, pendingDoc(at(0), addTx(1500)));
  const ctl = { failing: false };
  const laptopStore = await openStore(t, failingSaves(memStorage(), ctl));
  ctl.failing = true;
  startProcessor(t, fake.db, laptopStore, { claimTtlMs: 400 });
  await waitFor(() => laptopStore.getState().transactions.length === 1, 'laptop dispatch');
  const phoneStore = await openStore(t, memStorage());
  startProcessor(t, phone.db, phoneStore, { claimTtlMs: 400 });
  await sleep(1000); // two and a half claim lifetimes
  assert.equal(phoneStore.getState().transactions.length, 0, 'the phone did not take over');
  assert.equal(docOf(fake, 'r1').status, 'claimed');
  ctl.failing = false;
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'applied by the laptop');
  assert.deepEqual(amounts(laptopStore), [1500]);
  assert.deepEqual(amounts(phoneStore), []);
});

// ---------------------------------------------------------------------------
// Major: cached data, size limits, batches and undo
// ---------------------------------------------------------------------------

test('cached snapshots and cached reads never lead to an apply', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, pendingDoc(at(0), addTx(4000)));
  fake.captureCache();
  fake.setFromCache(true);
  const store = await openStore(t, memStorage());
  const { proc } = startProcessor(t, fake.db, store);
  await sleep(40);
  await proc.processNow();
  assert.equal(store.getState().transactions.length, 0);
  assert.equal(docOf(fake, 'r1').status, 'pending');

  fake.setFromCache(false); // the server answers again
  fake.remoteSet(`${INBOX}/r2`, pendingDoc(at(1), addTx(4100)));
  await waitFor(() => docOf(fake, 'r1').status === 'applied' && docOf(fake, 'r2').status === 'applied', 'both applied');
  assert.deepEqual(amounts(store), [4000, 4100]);
});

test('oversized requests are rejected with a clear Arabic reason and never dispatched', async (t) => {
  const fake = createFakeDb();
  const prices = Array.from({ length: INBOX_LIMITS.maxListLength + 1 }, (_, i) => ({ date: TODAY, price: i + 1 }));
  fake.seed(`${INBOX}/long`, pendingDoc(at(1), addTx(100, { note: 'ن'.repeat(INBOX_LIMITS.maxTextLength + 1) })));
  fake.seed(`${INBOX}/list`, pendingDoc(at(2), { type: 'holding/add', payload: { holding: { name: 'ذهب', assetClass: 'gold', price: 1, prices } } }));
  const junk = Array.from({ length: 100 }, () => 'x'.repeat(200));
  fake.seed(`${INBOX}/huge`, pendingDoc(at(3), { type: 'budget/set', payload: { month: 'default', categoryId: 'exp_food', amount: 1, junk } }));
  const store = await openStore(t, memStorage());
  let dispatched = 0;
  const spy = { ...store, dispatch: (a) => { dispatched += 1; return store.dispatch(a); } };
  startProcessor(t, fake.db, spy);
  await waitFor(() => ['long', 'list', 'huge'].every((id) => docOf(fake, id).status === 'rejected'), 'rejections');
  assert.equal(dispatched, 0);
  assert.match(docOf(fake, 'long').error, /500/);
  assert.match(docOf(fake, 'list').error, /120/);
  assert.match(docOf(fake, 'huge').error, /16/);
  for (const id of ['long', 'list', 'huge']) assert.match(docOf(fake, id).error, ARABIC);
});

test('a batch is dispatched in one piece: undo() removes exactly it, and refuses once the user acted', async (t) => {
  const fake = createFakeDb();
  fake.latency = 3;
  fake.seed(`${INBOX}/r1`, pendingDoc(at(1), addTx(1111)));
  fake.seed(`${INBOX}/r2`, pendingDoc(at(2), addTx(2222)));
  const store = await openStore(t, memStorage());
  let typed = false; // the user adds an expense while the requests are being claimed
  fake.hook(({ op, path }) => {
    if (!typed && op === 'update' && path.includes('/inbox/')) {
      typed = true;
      store.dispatch({ type: 'tx/add', tx: expense(9999, { note: 'user' }) });
    }
  });
  const { batches } = startProcessor(t, fake.db, store);
  await waitFor(() => batches.length === 1, 'first batch');
  assert.equal(batches[0].dispatched, 2);
  assert.deepEqual(amounts(store), [1111, 2222, 9999]);
  assert.equal(batches[0].undoable, true);
  assert.equal(batches[0].undo(), true);
  assert.deepEqual(amounts(store), [9999]);

  fake.remoteSet(`${INBOX}/r3`, pendingDoc(at(3), addTx(3333)));
  await waitFor(() => batches.length === 2, 'second batch');
  store.dispatch({ type: 'tx/add', tx: expense(4444) }); // a user action before the toast's undo
  assert.equal(batches[1].undoable, false);
  assert.equal(batches[1].undo(), false);
  assert.deepEqual(amounts(store), [3333, 4444, 9999]);
});

test('processes in createdAt order; requests without a valid date go last', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/z`, pendingDoc(at(3), addTx(300)));
  fake.seed(`${INBOX}/a0`, { ...pendingDoc(null, addTx(900)), createdAt: null });
  fake.seed(`${INBOX}/x`, pendingDoc(at(1), addTx(100)));
  fake.seed(`${INBOX}/m`, pendingDoc('not a date', addTx(800)));
  fake.seed(`${INBOX}/y`, pendingDoc(at(2), addTx(200)));
  const store = await openStore(t, memStorage());
  const order = [];
  const spy = { ...store, dispatch: (a) => { order.push(a.tx.amount); return store.dispatch(a); } };
  startProcessor(t, fake.db, spy);
  await waitFor(() => order.length === 5, 'all dispatched');
  assert.deepEqual(order, [100, 200, 300, 900, 800]); // undated ones by id: a0 then m
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

test('refuses actions outside the whitelist and settings other than metal prices; reducer errors come back in Arabic', async (t) => {
  const fake = createFakeDb();
  const items = {
    a: { type: 'state/reset', payload: {} },
    b: { type: 'settings/update', payload: { patch: { theme: 'dark' } } },
    c: { type: 'settings/update', payload: { patch: { metalPrices: { gold24: 1 }, zakatJewelry: true } } },
    d: { type: 'tx/add' },
    e: null,
    f: { type: 'category/delete', payload: { id: 'x' } },
    g: { type: 'tx/add', payload: { tx: expense(-5) } },
    h: { type: 'settings/update', payload: { patch: { metalPrices: { gold24: 1 } }, state: {} } },
  };
  Object.entries(items).forEach(([id, action], i) => fake.seed(`${INBOX}/${id}`, pendingDoc(at(i), action)));
  const store = await openStore(t, memStorage());
  const tried = [];
  const spy = { ...store, dispatch: (a) => { tried.push(a.type); return store.dispatch(a); } };
  const { batches } = startProcessor(t, fake.db, spy);
  await waitFor(() => Object.keys(items).every((id) => docOf(fake, id).status === 'rejected'), 'all rejected');
  assert.deepEqual(tried, ['tx/add', 'tx/add']); // only d and g reach the reducer
  for (const id of Object.keys(items)) {
    assert.match(docOf(fake, id).error, ARABIC, id);
    assert.equal(docOf(fake, id).resultId, null);
  }
  assert.equal(store.getState().transactions.length, 0);
  assert.equal(batches.reduce((n, b) => n + b.rejected.length, 0), 8);
});

test('settings/update with metal prices only is applied', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/m`, pendingDoc(at(0), { type: 'settings/update', payload: { patch: { metalPrices: { gold24: 400000 } } } }));
  const store = await openStore(t, memStorage());
  startProcessor(t, fake.db, store);
  await waitFor(() => docOf(fake, 'm').status === 'applied', 'applied');
  assert.equal(store.getState().settings.metalPrices.gold24, 400000);
});

test('tx/update keeps user tags, drops forged markers and adds its own; tx/delete removes the tx', async (t) => {
  const fake = createFakeDb();
  const store = await openStore(t, memStorage());
  store.dispatch({ type: 'tx/add', tx: expense(100, { tags: ['work'] }) });
  store.dispatch({ type: 'tx/add', tx: expense(200) });
  const [first, second] = store.getState().transactions;
  const upd = pendingDoc(at(1), { type: 'tx/update', payload: { id: first.id, patch: { amount: 900, tags: ['claude:x:forged', 'trip'] } } });
  fake.seed(`${INBOX}/u1`, upd);
  fake.seed(`${INBOX}/d1`, pendingDoc(at(2), { type: 'tx/delete', payload: { id: second.id } }));
  startProcessor(t, fake.db, store);
  await waitFor(() => docOf(fake, 'u1').status === 'applied' && docOf(fake, 'd1').status === 'applied', 'applied');
  const txs = store.getState().transactions;
  assert.equal(txs.length, 1);
  assert.equal(txs[0].amount, 900);
  assert.deepEqual(txs[0].tags, ['trip', inboxMarker('u1', upd)]);
});

// ---------------------------------------------------------------------------
// Robustness
// ---------------------------------------------------------------------------

test('an unsaved change the user undoes stays undone; a replaced state is checked again before confirming', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, pendingDoc(at(0), addTx(1200)));
  const ctl = { failing: false };
  const storage = failingSaves(memStorage(), ctl);
  const store = await openStore(t, storage);
  ctl.failing = true;
  startProcessor(t, fake.db, store);
  await waitFor(() => store.getState().transactions.length === 1, 'dispatch');
  store.undo(); // the user's choice: Claude's expense goes away before it was ever saved
  await sleep(40);
  ctl.failing = false;
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'confirmed');
  assert.deepEqual(amounts(store), []);
  assert.deepEqual((await storage.load()).transactions, []);

  // a second request: unsaved when the state is replaced by the stored one (reload) -> applied again, once
  fake.remoteSet(`${INBOX}/r2`, pendingDoc(at(1), addTx(1300)));
  ctl.failing = true;
  await waitFor(() => amounts(store).includes(1300), 'second dispatch');
  assert.equal(await store.reload(), true);
  assert.deepEqual(amounts(store), []);
  ctl.failing = false;
  await waitFor(() => docOf(fake, 'r2').status === 'applied', 'second confirmed');
  assert.deepEqual(amounts(store), [1300]);
  assert.deepEqual((await storage.load()).transactions.map((x) => x.amount), [1300]);
});

test('the state never shares frozen objects with the db snapshot', async (t) => {
  const fake = createFakeDb();
  const prices = [{ date: '2026-12-01', price: 390000 }];
  fake.seed(`${INBOX}/h1`, pendingDoc(at(0), { type: 'holding/add', payload: { holding: { name: 'ذهب', assetClass: 'gold', price: 400000, prices } } }));
  const store = await openStore(t, memStorage());
  startProcessor(t, fake.db, store);
  await waitFor(() => docOf(fake, 'h1').status === 'applied', 'applied');
  const frozen = [];
  const walk = (v, path) => {
    if (!v || typeof v !== 'object') return;
    if (Object.isFrozen(v)) frozen.push(path);
    for (const k of Object.keys(v)) walk(v[k], `${path}.${k}`);
  };
  walk(store.getState(), 'state');
  assert.deepEqual(frozen, []);
});

test('a failed status write is retried with backoff until it lands, without applying again', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, pendingDoc(at(0), addTx(800)));
  const store = await openStore(t, memStorage());
  const batches = [];
  const proc = createInboxProcessor({
    db: fake.db, uid: UID, store, retryDelayMs: 5,
    onApplied: (b) => { batches.push(b); fake.failNext('update', 'unavailable', { match: '/inbox/r1', times: 4 }); },
  });
  proc.start();
  t.after(() => proc.stop());
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'final status written');
  assert.deepEqual(amounts(store), [800]);
  assert.equal(batches.length, 1);
  await proc.processNow();
  assert.deepEqual(amounts(store), [800]);
});

test('a request edited while it is being claimed is applied in its new version only', async (t) => {
  const fake = createFakeDb();
  const original = pendingDoc(at(0), addTx(500), 'غدا');
  const edited = pendingDoc(at(0), addTx(50000), 'تصحيح: 500 جنيه');
  fake.seed(`${INBOX}/r1`, original);
  let edits = 0;
  fake.hook(({ op, path }) => {
    if (op === 'update' && path.endsWith('/inbox/r1') && edits === 0) { edits += 1; fake.remoteSet(path, edited); }
  });
  const store = await openStore(t, memStorage());
  startProcessor(t, fake.db, store);
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'applied');
  await sleep(20);
  assert.deepEqual(amounts(store), [50000]);
  assert.equal(docOf(fake, 'r1').appliedHash, hashOf('r1', edited));
});

test('a refused request corrected while it is being judged is applied in its corrected version', async (t) => {
  const fake = createFakeDb();
  const refused = pendingDoc(at(0), addTx(500, { note: 'ن'.repeat(INBOX_LIMITS.maxTextLength + 1) }));
  const corrected = pendingDoc(at(0), addTx(500, { note: 'غدا' }));
  fake.seed(`${INBOX}/r1`, refused);
  let edits = 0; // Claude fixes the request in place right after the processor read it
  fake.hook(({ op, path }) => {
    if (op === 'update' && path.endsWith('/inbox/r1') && edits === 0) { edits += 1; fake.remoteSet(path, corrected); }
  });
  const store = await openStore(t, memStorage());
  const { batches } = startProcessor(t, fake.db, store);
  await waitFor(() => ['applied', 'rejected'].includes(docOf(fake, 'r1').status), 'final status');
  await sleep(20);
  assert.equal(docOf(fake, 'r1').status, 'applied');
  assert.equal(docOf(fake, 'r1').appliedHash, hashOf('r1', corrected));
  assert.deepEqual(amounts(store), [500]);
  assert.equal(batches.reduce((n, b) => n + b.rejected.length, 0), 0);
});

test('a doc id reused for a new request is applied again; a repeated delivery of the same request is not', async (t) => {
  const fake = createFakeDb();
  const first = pendingDoc(at(0), addTx(100));
  fake.seed(`${INBOX}/r1`, first);
  const store = await openStore(t, memStorage());
  const { proc } = startProcessor(t, fake.db, store);
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'first applied');
  fake.remoteSet(`${INBOX}/r1`, first); // the same request shows up as pending again (late echo)
  await sleep(40);
  await proc.processNow();
  assert.deepEqual(amounts(store), [100]);

  const second = pendingDoc(at(5), addTx(200));
  fake.remoteSet(`${INBOX}/r1`, second); // Claude reuses the id for a new request
  await waitFor(() => docOf(fake, 'r1').status === 'applied' && docOf(fake, 'r1').appliedHash === hashOf('r1', second), 'second applied');
  assert.deepEqual(amounts(store), [100, 200]);
});

test('stop() during a run: nothing is dispatched or written afterwards', async (t) => {
  const fake = createFakeDb();
  for (let i = 0; i < 4; i += 1) fake.seed(`${INBOX}/r${i}`, pendingDoc(at(i), addTx(100 + i)));
  const store = await openStore(t, memStorage());
  let proc = null;
  let stopped = false;
  fake.hook(({ op }) => { if (op === 'update' && !stopped && proc) { stopped = true; proc.stop(); } });
  proc = startProcessor(t, fake.db, store).proc;
  await waitFor(() => stopped, 'stop');
  await sleep(30); // writes already sent may land
  const writes = fake.writes.length;
  await sleep(80);
  assert.equal(fake.writes.length, writes);
  assert.equal(store.getState().transactions.length, 0);
  for (let i = 0; i < 4; i += 1) assert.ok(['pending', 'claimed'].includes(docOf(fake, `r${i}`).status));
});

test('a request that arrives while the processor prunes is not left waiting', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, pendingDoc(at(1), addTx(100)));
  const store = await openStore(t, memStorage());
  let injected = false;
  fake.hook(async ({ op, path }) => {
    // after r1 is applied the next inbox query is the prune: Claude queues r2 right then
    if (!injected && op === 'query' && path === INBOX && store.getState().transactions.length === 1) {
      injected = true;
      await sleep(5);
      fake.remoteSet(`${INBOX}/r2`, pendingDoc(at(2), addTx(200)));
      await sleep(5);
    }
  });
  startProcessor(t, fake.db, store);
  await waitFor(() => docOf(fake, 'r2')?.status === 'applied', 'r2 applied without another event', 1500);
  assert.deepEqual(amounts(store), [100, 200]);
});

test('a listener that fails is subscribed again', async (t) => {
  const fake = createFakeDb();
  fake.failNext('snapshot', 'unavailable');
  fake.seed(`${INBOX}/r1`, pendingDoc(at(0), addTx(600)));
  const store = await openStore(t, memStorage());
  startProcessor(t, fake.db, store);
  await waitFor(() => docOf(fake, 'r1').status === 'applied', 'applied after resubscribing');
  assert.deepEqual(amounts(store), [600]);
});

test('waits while the store is read-only, stale or loading, and processes afterwards', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, pendingDoc(at(0), addTx(700)));
  const store = await openStore(t, memStorage());
  let st = { kind: 'saved', readOnly: true, stale: false, error: null };
  const wrapped = { ...store, status: () => st };
  const { proc } = startProcessor(t, fake.db, wrapped);
  await sleep(30);
  for (const s of [{ kind: 'error', readOnly: false, stale: true, error: 'x' }, { kind: 'loading', readOnly: false, stale: false, error: null }]) {
    st = s;
    assert.deepEqual(await proc.processNow(), { applied: 0, rejected: 0 });
  }
  assert.equal(store.getState().transactions.length, 0);
  assert.equal(docOf(fake, 'r1').status, 'pending');
  assert.deepEqual(proc.handled(), []);
  st = { kind: 'saved', readOnly: false, stale: false, error: null };
  assert.deepEqual(await proc.processNow(), { applied: 1, rejected: 0 });
  assert.deepEqual(amounts(store), [700]);
});

test('prunes applied/rejected docs older than 30 days, at most 20 per run', async (t) => {
  const clock = makeClock();
  const fake = createFakeDb();
  const old = '2026-10-01T00:00:00.000Z';
  for (let i = 0; i < 25; i += 1) fake.seed(`${INBOX}/old${i}`, { createdAt: old, status: i % 2 ? 'applied' : 'rejected', appliedAt: old });
  fake.seed(`${INBOX}/new1`, { createdAt: '2026-12-01T00:00:00.000Z', status: 'applied', appliedAt: '2026-12-01T00:00:00.000Z' });
  fake.seed(`${INBOX}/keep`, pendingDoc('2026-10-01T00:00:00Z', { type: 'state/reset' })); // old but pending: rejected, kept
  const store = await openStore(t, memStorage(clock), clock);
  startProcessor(t, fake.db, store, { now: clock.now });
  await waitFor(() => fake.writes.filter((w) => w.op === 'delete').length === 20, '20 deletes');
  await sleep(30);
  const deleted = fake.writes.filter((w) => w.op === 'delete').map((w) => w.path.split('/').pop());
  assert.equal(deleted.length, 20);
  assert.ok(deleted.every((id) => id.startsWith('old')));
  assert.ok(fake.exists(`${INBOX}/new1`));
  assert.equal(docOf(fake, 'keep').status, 'rejected');
});

test('stop() unsubscribes; start() twice subscribes once', async (t) => {
  const fake = createFakeDb();
  const store = await openStore(t, memStorage());
  const { proc } = startProcessor(t, fake.db, store);
  proc.start();
  await sleep(10);
  assert.equal(fake.stats.snapshots, 1);
  fake.remoteSet(`${INBOX}/p1`, pendingDoc(at(0), addTx(100)));
  await waitFor(() => docOf(fake, 'p1').status === 'applied', 'p1 applied');
  proc.stop();
  assert.equal(fake.stats.snapshots, 0);
  fake.remoteSet(`${INBOX}/p2`, pendingDoc(at(1), addTx(200)));
  await sleep(40);
  assert.deepEqual(amounts(store), [100]);
  assert.equal(docOf(fake, 'p2').status, 'pending');
});

// ---------------------------------------------------------------------------
// Safety limits: deletions and requests per day, and the backup before the day's first change
// ---------------------------------------------------------------------------

/** Adds `n` expenses of 100, 200, ... as the user and saves; returns their ids. */
async function userExpenses(store, n) {
  for (let i = 1; i <= n; i += 1) store.dispatch({ type: 'tx/add', tx: expense(i * 100) });
  await store.flush();
  return store.getState().transactions.map((x) => x.id);
}

const appliedDoc = (iso, type) => ({ createdAt: iso, status: 'applied', appliedAt: iso, error: null, action: { type, payload: {} } });
const delTx = (id) => ({ type: 'tx/delete', payload: { id } });

test('limits: Claude deletes at most 5 transactions a day (every device counts); the rest is rejected in Arabic', async (t) => {
  assert.equal(INBOX_DAILY_LIMITS.deletes, 5);
  const clock = makeClock();
  const fake = createFakeDb();
  const store = await openStore(t, memStorage(clock), clock);
  const ids = await userExpenses(store, 8);
  // two deletions applied earlier today (another device), one yesterday (does not count)
  fake.seed(`${INBOX}/old1`, appliedDoc(clock.now(), 'tx/delete'));
  fake.seed(`${INBOX}/old2`, appliedDoc(clock.now(), 'tx/delete'));
  fake.seed(`${INBOX}/yday`, appliedDoc(new Date(T0 - 24 * 3600 * 1000).toISOString(), 'tx/delete'));
  for (let i = 0; i < 6; i += 1) fake.seed(`${INBOX}/d${i}`, pendingDoc(at(i), delTx(ids[i])));
  const { batches } = startProcessor(t, fake.db, store, { now: clock.now });
  await waitFor(() => [0, 1, 2, 3, 4, 5].every((i) => ['applied', 'rejected'].includes(docOf(fake, `d${i}`).status)), 'final');
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => docOf(fake, `d${i}`).status),
    ['applied', 'applied', 'applied', 'rejected', 'rejected', 'rejected']);
  assert.equal(store.getState().transactions.length, 5);
  const err = docOf(fake, 'd3').error;
  assert.match(err, ARABIC);
  assert.match(err, /5/);
  assert.equal(batches[0].dispatched, 3);
  assert.equal(batches[0].rejected.length, 3);
  assert.equal(batches[0].rejected[0].error, err);
});

test('limits: at most 100 requests a day; additions over the limit are rejected, their changes never applied', async (t) => {
  assert.equal(INBOX_DAILY_LIMITS.requests, 100);
  const clock = makeClock();
  const fake = createFakeDb();
  const store = await openStore(t, memStorage(clock), clock);
  for (let i = 0; i < 99; i += 1) fake.seed(`${INBOX}/done${String(i).padStart(3, '0')}`, appliedDoc(clock.now(), 'tx/add'));
  fake.seed(`${INBOX}/a1`, pendingDoc(at(1), addTx(111)));
  fake.seed(`${INBOX}/a2`, pendingDoc(at(2), addTx(222)));
  startProcessor(t, fake.db, store, { now: clock.now });
  await waitFor(() => docOf(fake, 'a2').status === 'rejected', 'a2 rejected');
  assert.equal(docOf(fake, 'a1').status, 'applied');
  assert.deepEqual(amounts(store), [111]);
  assert.match(docOf(fake, 'a2').error, /100/);
  assert.match(docOf(fake, 'a2').error, ARABIC);
});

test('limits: while a save fails nothing is final; afterwards the limit still holds (judged again, counted once)', async (t) => {
  const clock = makeClock();
  const fake = createFakeDb();
  const ctl = { failing: false };
  const storage = failingSaves(memStorage(clock), ctl);
  const store = await openStore(t, storage, clock);
  const ids = await userExpenses(store, 6);
  for (let i = 0; i < 4; i += 1) fake.seed(`${INBOX}/prev${i}`, appliedDoc(clock.now(), 'tx/delete'));
  fake.seed(`${INBOX}/d0`, pendingDoc(at(0), delTx(ids[0])));
  fake.seed(`${INBOX}/d1`, pendingDoc(at(1), delTx(ids[1])));
  ctl.failing = true;
  const { proc, batches } = startProcessor(t, fake.db, store, { now: clock.now });
  await waitFor(() => docOf(fake, 'd1').status === 'claimed', 'claimed');
  await proc.processNow();
  assert.equal(docOf(fake, 'd0').status, 'claimed', 'not final while the save fails');
  assert.equal(docOf(fake, 'd1').status, 'claimed');
  assert.equal(batches.length, 0);
  ctl.failing = false;
  await waitFor(() => docOf(fake, 'd0').status === 'applied' && docOf(fake, 'd1').status === 'rejected', 'final');
  assert.equal(store.getState().transactions.length, 5);
  assert.ok(store.getState().transactions.some((x) => x.id === ids[1]));
  assert.match(docOf(fake, 'd1').error, /5/);
});

test('backup: the day\'s first change or deletion is preceded by a before-claude backup (once a day, any device)', async (t) => {
  assert.ok(INBOX_DESTRUCTIVE.includes('tx/delete') && INBOX_DESTRUCTIVE.includes('tx/update'));
  assert.ok(!INBOX_DESTRUCTIVE.some((type) => type.endsWith('/add')));
  const clock = makeClock();
  const fake = createFakeDb();
  const storage = memStorage(clock);
  const store = await openStore(t, storage, clock);
  const [id1, id2] = await userExpenses(store, 2);
  const ofClaude = async () => (await storage.listBackups()).filter((b) => b.reason === INBOX_BACKUP_REASON);

  // an addition takes no backup
  fake.seed(`${INBOX}/a1`, pendingDoc(at(0), addTx(5000)));
  const first = startProcessor(t, fake.db, store, { now: clock.now });
  await waitFor(() => docOf(fake, 'a1').status === 'applied', 'a1');
  assert.equal((await ofClaude()).length, 0);

  // the first change of the day: a backup of the state just before it
  fake.remoteSet(`${INBOX}/u1`, pendingDoc(at(1), { type: 'tx/update', payload: { id: id1, patch: { amount: 7 } } }));
  await waitFor(() => docOf(fake, 'u1').status === 'applied', 'u1');
  const backups = await ofClaude();
  assert.equal(backups.length, 1);
  const copy = await storage.loadBackup(backups[0].id);
  assert.equal(copy.transactions.find((x) => x.id === id1).amount, 100, 'the backup holds the amount before the change');
  assert.equal(copy.transactions.length, 3);

  // a deletion later the same day: no second backup
  fake.remoteSet(`${INBOX}/x1`, pendingDoc(at(2), delTx(id2)));
  await waitFor(() => docOf(fake, 'x1').status === 'applied', 'x1');
  assert.equal((await ofClaude()).length, 1);

  // the page is opened again (a new processor): today's backup is found, none is added
  first.proc.stop();
  fake.remoteSet(`${INBOX}/u2`, pendingDoc(at(3), { type: 'tx/update', payload: { id: id1, patch: { amount: 8 } } }));
  startProcessor(t, fake.db, store, { now: clock.now });
  await waitFor(() => docOf(fake, 'u2').status === 'applied', 'u2');
  assert.equal((await ofClaude()).length, 1);

  // the next day: a new one
  clock.advance(24 * 3600 * 1000);
  fake.remoteSet(`${INBOX}/x2`, pendingDoc(at(4), delTx(id1)));
  await waitFor(() => docOf(fake, 'x2').status === 'applied', 'x2');
  assert.equal((await ofClaude()).length, 2);
});

test('backup: when it fails, changes and deletions are rejected (Arabic) while additions still apply', async (t) => {
  const clock = makeClock();
  const fake = createFakeDb();
  const store = await openStore(t, memStorage(clock), clock);
  const [id1] = await userExpenses(store, 1);
  fake.seed(`${INBOX}/a1`, pendingDoc(at(0), addTx(5000)));
  fake.seed(`${INBOX}/x1`, pendingDoc(at(1), delTx(id1)));
  let tries = 0;
  startProcessor(t, fake.db, store, {
    now: clock.now,
    listBackups: async () => [],
    saveBackup: async () => { tries += 1; throw new Error('المساحة المتاحة خلصت'); },
  });
  await waitFor(() => docOf(fake, 'x1').status === 'rejected', 'x1 rejected');
  assert.equal(docOf(fake, 'a1').status, 'applied');
  assert.match(docOf(fake, 'x1').error, /نسخة احتياطية/);
  assert.ok(tries >= 1);
  assert.deepEqual(amounts(store), [100, 5000]);
});
