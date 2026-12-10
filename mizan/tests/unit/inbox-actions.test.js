// Inbox requests end to end through the real reducer and store (findings 39 and 47 of the final review):
// fx/setRate and settings/update with metalPricesUpdatedAt apply and are saved; requests carrying values a stored
// state would not load with (above MAX_MINOR, a broken price history, a huge recurring interval) are rejected one
// by one, nothing of them reaches the state, and the saved data still loads cleanly on the next start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInboxProcessor } from '../../src/claude/inbox.js';
import { createStore } from '../../src/state/store.js';
import { createMemoryStorage } from '../../src/data/storage.js';
import {
  createEmptyState, makeAccount, makeHolding, validateState, MAX_MINOR, MAX_INTERVAL,
} from '../../src/core/schema.js';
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

function seedState() {
  const at = new Date(T0).toISOString();
  const env = { uid: makeSeqUid('seed'), now: at, today: TODAY };
  const s = createEmptyState(env);
  s.accounts.push(makeAccount({ id: 'acc_cash', name: 'كاش', type: 'cash', openingBalance: 100000, openingDate: '2026-01-01' }, env));
  s.holdings.push(makeHolding({
    id: 'hld_gold', name: 'ذهب', assetClass: 'gold', unit: 'gram', price: 600000, priceDate: '2026-12-01',
    prices: [{ date: '2026-12-01', price: 600000 }], openingQuantity: 10, openingCost: 5000000, openingDate: '2026-01-01',
  }, env));
  return s;
}

const clockNow = () => new Date(T0).toISOString();

async function openStore(t, storage, tag) {
  const env = { uid: makeSeqUid(`${tag}_`), now: clockNow, today: () => TODAY };
  const store = createStore({ storage, env, saveDelayMs: 5 });
  await store.init();
  await store.flush();
  t.after(() => store.dispose());
  return store;
}

function startProcessor(t, db, store) {
  const proc = createInboxProcessor({ db, uid: UID, store, retryDelayMs: 10 });
  proc.start();
  t.after(() => proc.stop());
  return proc;
}

const pendingDoc = (sec, action, note = '') => ({
  createdAt: `${TODAY}T09:00:${String(sec).padStart(2, '0')}Z`, source: 'claude', note, status: 'pending', action,
});
const docOf = (fake, id) => fake.dump(INBOX)[`${INBOX}/${id}`];
const settled = (fake, ids) => () => ids.every((id) => ['applied', 'rejected'].includes(docOf(fake, id)?.status));

test('inbox fx/setRate: the rate is saved for its date and the request is marked applied', async (t) => {
  const fake = createFakeDb();
  fake.seed(`${INBOX}/r1`, pendingDoc(0, { type: 'fx/setRate', payload: { currency: 'SAR', rate: 14.25, date: '2026-12-08' } }, 'سعر الريال'));
  fake.seed(`${INBOX}/r2`, pendingDoc(1, { type: 'fx/setRate', payload: { currency: 'SAR', rate: -3, date: '2026-12-08' } }));
  const storage = createMemoryStorage(seedState(), { now: clockNow });
  const store = await openStore(t, storage, 'fx');
  startProcessor(t, fake.db, store);
  await waitFor(settled(fake, ['r1', 'r2']), 'both requests settled');

  assert.equal(docOf(fake, 'r1').status, 'applied');
  assert.deepEqual(store.getState().settings.fxRates, [{ date: '2026-12-08', currency: 'SAR', rate: 14.25 }]);
  const saved = await storage.load();
  assert.deepEqual(saved.settings.fxRates, [{ date: '2026-12-08', currency: 'SAR', rate: 14.25 }]);
  assert.equal(docOf(fake, 'r2').status, 'rejected');
  assert.match(docOf(fake, 'r2').error, ARABIC);
});

test('inbox settings/update: metal prices keep the day they were read (never a future day)', async (t) => {
  const fake = createFakeDb();
  const prices = { gold24: 640000, gold21: 560000, gold18: 480000, silver: 7500 };
  fake.seed(`${INBOX}/r1`, pendingDoc(0, { type: 'settings/update', payload: { patch: { metalPrices: prices, metalPricesUpdatedAt: '2026-10-21' } } }));
  fake.seed(`${INBOX}/r2`, pendingDoc(1, { type: 'settings/update', payload: { patch: { metalPrices: prices, metalPricesUpdatedAt: '2026-12-31' } } }));
  const storage = createMemoryStorage(seedState(), { now: clockNow });
  const store = await openStore(t, storage, 'metal');
  startProcessor(t, fake.db, store);
  await waitFor(settled(fake, ['r1', 'r2']), 'both requests settled');

  assert.equal(docOf(fake, 'r1').status, 'applied');
  const s = store.getState().settings;
  assert.equal(s.metalPricesUpdatedAt, '2026-10-21', 'the price of the day the hawl completed, not today');
  assert.equal(s.metalPrices.gold24, 640000);
  assert.equal(docOf(fake, 'r2').status, 'rejected');
  assert.match(docOf(fake, 'r2').error, /بعد النهارده/);
  assert.equal((await storage.load()).settings.metalPricesUpdatedAt, '2026-10-21');
});

test('inbox: requests with out-of-range values are rejected and the saved data still loads (no read-only start)', async (t) => {
  const fake = createFakeDb();
  const cases = {
    r1: { type: 'holding/setPrice', payload: { id: 'hld_gold', price: MAX_MINOR + 1, date: TODAY } },
    r2: { type: 'holding/setPrice', payload: { id: 'hld_gold', price: 2e13, date: TODAY } },
    r3: { type: 'budget/set', payload: { month: 'default', categoryId: 'exp_food', amount: 9e15 } },
    r4: { type: 'holding/add', payload: { holding: { name: 'سبيكة', assetClass: 'gold', unit: 'gram', prices: [{ date: '2026-12-01', price: 1e20 }] } } },
    r5: { type: 'holding/update', payload: { id: 'hld_gold', patch: { prices: [{ date: 'yesterday', price: 5 }] } } },
    r6: {
      type: 'recurring/add',
      payload: { rule: { name: 'نت', frequency: 'weekly', interval: MAX_INTERVAL + 1, startDate: TODAY, template: { type: 'expense', amount: 1000, accountId: 'acc_cash', categoryId: 'exp_food' } } },
    },
  };
  Object.entries(cases).forEach(([id, action], i) => fake.seed(`${INBOX}/${id}`, pendingDoc(i, action)));
  // one valid request in the same batch still applies
  fake.seed(`${INBOX}/ok`, pendingDoc(30, { type: 'holding/setPrice', payload: { id: 'hld_gold', price: 650000, date: TODAY } }));
  const storage = createMemoryStorage(seedState(), { now: clockNow });
  const store = await openStore(t, storage, 'fuzz');
  const before = store.getState();
  startProcessor(t, fake.db, store);
  const ids = [...Object.keys(cases), 'ok'];
  await waitFor(settled(fake, ids), 'every request settled');

  for (const id of Object.keys(cases)) {
    assert.equal(docOf(fake, id).status, 'rejected', id);
    assert.match(docOf(fake, id).error, ARABIC, id);
  }
  assert.equal(docOf(fake, 'ok').status, 'applied');
  const after = store.getState();
  assert.equal(after.holdings.length, before.holdings.length);
  assert.deepEqual(after.budgets, before.budgets);
  assert.equal(after.recurring.length, 0);
  assert.deepEqual(after.holdings[0].prices.map((p) => p.price), [600000, 650000]);

  // the next start (another device) loads the saved data as is: valid, not read-only, nothing repaired
  await store.flush();
  const saved = await storage.load();
  assert.equal(validateState(saved).ok, true, JSON.stringify(validateState(saved).errors));
  const next = createStore({ storage, env: { uid: makeSeqUid('n_'), now: clockNow, today: () => TODAY }, saveDelayMs: 5 });
  await next.init();
  t.after(() => next.dispose());
  assert.equal(next.status().readOnly, false);
  assert.equal(next.status().warning, null);
  assert.equal(next.getState().accounts.length, 1);
  assert.equal(next.getState().holdings[0].price, 650000);
});
