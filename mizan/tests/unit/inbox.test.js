import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInboxProcessor, INBOX_ACTIONS } from '../../src/claude/inbox.js';
import { createStore } from '../../src/state/store.js';
import { createMemoryStorage } from '../../src/data/storage.js';
import { createEmptyState, makeAccount } from '../../src/core/schema.js';
import { makeSeqUid } from '../../src/core/ids.js';

const TODAY = '2026-12-09';
const NOW = `${TODAY}T10:00:00.000Z`;
const UID = 'u1';
const PATH = `data/users/${UID}/lists/inbox`;
const flush = () => new Promise((r) => setTimeout(r, 0));

// ---- minimal in-memory db: collection where/get/onSnapshot, doc update/delete ----
function makeDb(initial = []) {
  const docs = new Map(initial.map((d) => [d.id, structuredClone(d)]));
  const listeners = new Set();
  const db = {
    updates: [], failUpdates: 0, deletes: [],
    docs,
    collection(path) {
      assert.equal(path, PATH);
      const filter = [];
      const query = {
        where(f, op, v) { assert.equal(op, '=='); filter.push([f, v]); return query; },
        run() {
          return [...docs.values()].filter((d) => filter.every(([f, v]) => d[f] === v))
            .map((d) => snapDoc(d));
        },
        async get() { return Object.freeze({ docs: query.run(), empty: false }); },
        onSnapshot(cb) {
          const l = { cb, run: query.run };
          listeners.add(l);
          cb(Object.freeze({ docs: l.run(), metadata: { fromCache: false, hasPendingWrites: false } }));
          return () => listeners.delete(l);
        },
      };
      return query;
    },
    doc(path) {
      const id = path.slice(PATH.length + 1);
      return {
        async update(patch) {
          if (db.failUpdates > 0) { db.failUpdates -= 1; throw new Error('boom'); }
          db.updates.push({ id, patch });
          docs.set(id, { ...docs.get(id), ...structuredClone(patch) });
          db.emit();
        },
        async delete() { db.deletes.push(id); docs.delete(id); },
      };
    },
    emit() { for (const l of listeners) l.cb(Object.freeze({ docs: l.run(), metadata: { fromCache: false, hasPendingWrites: false } })); },
    add(d) { docs.set(d.id, structuredClone(d)); db.emit(); },
  };
  return db;
}
const snapDoc = (d) => Object.freeze({ id: d.id, exists: true, data: () => structuredClone(d), metadata: { fromCache: false, hasPendingWrites: false } });

const pending = (id, createdAt, action, note = '') => ({ id, createdAt, source: 'claude', note, status: 'pending', action });
const addTx = (amount = 5000) => ({ type: 'tx/add', payload: { tx: { type: 'expense', amount, accountId: 'acc_cash', categoryId: 'exp_food', date: TODAY } } });

async function makeStore({ readOnly = false } = {}) {
  const env = { uid: makeSeqUid('s'), now: () => NOW, today: () => TODAY };
  const seed = createEmptyState({ uid: makeSeqUid('seed'), now: NOW, today: TODAY });
  seed.accounts.push(makeAccount({ id: 'acc_cash', name: 'كاش', type: 'cash', openingBalance: 100000, openingDate: '2026-01-01' }, env));
  const storage = createMemoryStorage(seed, { now: () => NOW });
  if (readOnly) storage.degraded = true;
  const store = createStore({ storage, env, saveDelayMs: 10 });
  await store.init();
  return store;
}

function setup(store, items, opts = {}) {
  const db = makeDb(items);
  const batches = [];
  const proc = createInboxProcessor({ db, uid: UID, store, onApplied: (b) => batches.push(b), now: () => NOW, retryDelayMs: 20, ...opts });
  return { db, proc, batches };
}

test('applies a valid tx/add, marks it applied with resultId', async () => {
  const store = await makeStore();
  const { db, proc, batches } = setup(store, [pending('p1', '2026-12-09T09:00:00Z', addTx(), 'قهوة')]);
  proc.start();
  const r = await proc.processNow();
  assert.deepEqual(r, { applied: 1, rejected: 0 });
  assert.equal(store.getState().transactions.length, 1);
  const txId = store.getState().transactions[0].id;
  const upd = db.updates.find((u) => u.id === 'p1');
  assert.equal(upd.patch.status, 'applied');
  assert.equal(upd.patch.resultId, txId);
  assert.equal(upd.patch.error, null);
  assert.equal(upd.patch.appliedAt, NOW);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].applied, [{ id: 'p1', note: 'قهوة', action: 'tx/add', resultId: txId }]);
  assert.equal(batches[0].dispatched, 1);
  proc.stop();
});

test('rejects an invalid payload with the Arabic validation error', async () => {
  const store = await makeStore();
  const bad = { type: 'tx/add', payload: { tx: { type: 'expense', amount: -5, accountId: 'acc_cash', date: TODAY } } };
  const { db, proc, batches } = setup(store, [pending('p1', '2026-12-09T09:00:00Z', bad)]);
  proc.start();
  const r = await proc.processNow();
  assert.deepEqual(r, { applied: 0, rejected: 1 });
  assert.equal(store.getState().transactions.length, 0);
  const patch = db.updates[0].patch;
  assert.equal(patch.status, 'rejected');
  assert.ok(/[؀-ۿ]/.test(patch.error));
  assert.equal(patch.resultId, null);
  assert.equal(batches[0].rejected[0].id, 'p1');
  proc.stop();
});

test('rejects non-whitelisted types and settings/update with other keys without dispatching', async () => {
  const store = await makeStore();
  let dispatched = 0;
  const spy = { ...store, dispatch: (a) => { dispatched += 1; return store.dispatch(a); }, status: store.status, getState: store.getState };
  const items = [
    pending('a', '2026-12-09T09:00:01Z', { type: 'state/reset', payload: {} }),
    pending('b', '2026-12-09T09:00:02Z', { type: 'settings/update', payload: { patch: { theme: 'dark' } } }),
    pending('c', '2026-12-09T09:00:03Z', { type: 'settings/update', payload: { patch: { metalPrices: { gold24: 1 }, zakatJewelry: true } } }),
    pending('d', '2026-12-09T09:00:04Z', { type: 'tx/add' }),
    pending('e', '2026-12-09T09:00:05Z', null),
    pending('f', '2026-12-09T09:00:06Z', { type: 'category/delete', payload: { id: 'x' } }),
  ];
  const { db, proc } = setup(spy, items);
  proc.start();
  const r = await proc.processNow();
  assert.deepEqual(r, { applied: 0, rejected: 6 });
  assert.equal(dispatched, 1); // only 'd' (tx/add without payload) reaches dispatch and is rejected by the reducer
  assert.ok(db.updates.every((u) => u.patch.status === 'rejected' && /[؀-ۿ]/.test(u.patch.error)));
  assert.ok(!INBOX_ACTIONS.includes('state/replace'));
  proc.stop();
});

test('settings/update with metal prices only is applied', async () => {
  const store = await makeStore();
  const patch = { metalPrices: { gold24: 400000 } };
  const { db, proc } = setup(store, [pending('m', '2026-12-09T09:00:00Z', { type: 'settings/update', payload: { patch } })]);
  proc.start();
  assert.deepEqual(await proc.processNow(), { applied: 1, rejected: 0 });
  assert.equal(store.getState().settings.metalPrices.gold24, 400000);
  assert.equal(db.updates[0].patch.status, 'applied');
  proc.stop();
});

test('processes in createdAt order', async () => {
  const store = await makeStore();
  const items = [
    pending('z', '2026-12-09T09:00:03Z', addTx(300)),
    pending('x', '2026-12-09T09:00:01Z', addTx(100)),
    pending('y', '2026-12-09T09:00:02Z', addTx(200)),
  ];
  const { db, proc } = setup(store, items);
  proc.start();
  await proc.processNow();
  assert.deepEqual(db.updates.map((u) => u.id), ['x', 'y', 'z']);
  assert.deepEqual(store.getState().transactions.map((t) => t.amount).sort(), [100, 200, 300]);
  proc.stop();
});

test('waits while the store is read-only or stale and processes afterwards', async () => {
  const store = await makeStore();
  const fake = { ...store };
  let st = { kind: 'saved', readOnly: true, stale: false };
  fake.status = () => st;
  fake.dispatch = (a) => store.dispatch(a);
  const { db, proc } = setup(fake, [pending('p1', '2026-12-09T09:00:00Z', addTx())]);
  proc.start();
  assert.deepEqual(await proc.processNow(), { applied: 0, rejected: 0 });
  assert.equal(store.getState().transactions.length, 0);
  st = { kind: 'error', readOnly: false, stale: true };
  assert.deepEqual(await proc.processNow(), { applied: 0, rejected: 0 });
  st = { kind: 'loading', readOnly: false, stale: false };
  assert.deepEqual(await proc.processNow(), { applied: 0, rejected: 0 });
  assert.equal(db.updates.length, 0);
  assert.deepEqual(proc.handled(), []);
  st = { kind: 'saved', readOnly: false, stale: false };
  assert.deepEqual(await proc.processNow(), { applied: 1, rejected: 0 });
  assert.equal(store.getState().transactions.length, 1);
  proc.stop();
});

test('never double-applies when the snapshot is delivered twice or processNow overlaps', async () => {
  const store = await makeStore();
  const db = makeDb([pending('p1', '2026-12-09T09:00:00Z', addTx())]);
  // keep the doc "pending" in snapshots even after the update, as in a delayed delivery
  const realDoc = db.doc.bind(db);
  db.doc = (p) => { const d = realDoc(p); return { ...d, update: async (patch) => { await flush(); db.updates.push({ id: 'p1', patch }); } }; };
  const proc = createInboxProcessor({ db, uid: UID, store, now: () => NOW });
  proc.start();
  db.emit(); db.emit();
  await Promise.all([proc.processNow(), proc.processNow(), proc.processNow()]);
  await flush(); await proc.processNow();
  assert.equal(store.getState().transactions.length, 1);
  assert.equal(db.updates.length, 1);
  assert.deepEqual(proc.handled(), ['p1']);
  proc.stop();
});

test('a failed status write is retried once and the action is never re-applied', async () => {
  const store = await makeStore();
  const { db, proc } = setup(store, [pending('p1', '2026-12-09T09:00:00Z', addTx())], { retryDelayMs: 60000 });
  db.failUpdates = 1;
  proc.start();
  for (let i = 0; i < 5; i += 1) await flush(); // the snapshot-triggered run fails its write
  assert.equal(db.updates.length, 0);
  assert.equal(store.getState().transactions.length, 1);
  assert.deepEqual(proc.handled(), ['p1']);
  await proc.processNow(); // retries the write
  assert.equal(db.updates.length, 1);
  assert.equal(db.updates[0].patch.status, 'applied');
  await proc.processNow();
  assert.equal(store.getState().transactions.length, 1);
  assert.equal(db.updates.length, 1);
  proc.stop();
});

test('the retry also fires on its own timer while started; a second failure gives up', async () => {
  const store = await makeStore();
  const { db, proc } = setup(store, [pending('p1', '2026-12-09T09:00:00Z', addTx())]);
  db.failUpdates = 1;
  proc.start();
  await proc.processNow();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(db.updates.length, 1);

  const store2 = await makeStore();
  const s2 = setup(store2, [pending('q1', '2026-12-09T09:00:00Z', addTx())]);
  s2.db.failUpdates = 2;
  s2.proc.start();
  await s2.proc.processNow();
  await s2.proc.processNow();
  await s2.proc.processNow();
  assert.equal(s2.db.updates.length, 0);
  assert.equal(store2.getState().transactions.length, 1);
  proc.stop(); s2.proc.stop();
});

test('prunes applied/rejected docs older than 30 days, at most 20 per run', async () => {
  const store = await makeStore();
  const old = '2026-10-01T00:00:00.000Z';
  const recent = '2026-12-01T00:00:00.000Z';
  const items = [];
  for (let i = 0; i < 25; i += 1) items.push({ id: `old${i}`, createdAt: old, status: i % 2 ? 'applied' : 'rejected', appliedAt: old });
  items.push({ id: 'new1', createdAt: recent, status: 'applied', appliedAt: recent });
  items.push(pending('keep', '2026-10-01T00:00:00Z', { type: 'state/reset' })); // old but pending: untouched by pruning
  const { db, proc } = setup(store, items);
  proc.start();
  await proc.processNow();
  const prunedOld = db.deletes.filter((id) => id.startsWith('old'));
  assert.equal(db.deletes.length, 20);
  assert.equal(prunedOld.length, 20);
  assert.ok(!db.deletes.includes('new1'));
  assert.ok(!db.deletes.includes('keep'));
  proc.stop();
});

test('stop() unsubscribes; start() subscribes once', async () => {
  const store = await makeStore();
  const { db, proc } = setup(store, []);
  proc.start(); proc.start();
  db.add(pending('p1', '2026-12-09T09:00:00Z', addTx()));
  await flush(); await flush();
  assert.equal(store.getState().transactions.length, 1);
  proc.stop();
  db.add(pending('p2', '2026-12-09T09:00:01Z', addTx()));
  await flush(); await flush();
  assert.equal(store.getState().transactions.length, 1);
});
