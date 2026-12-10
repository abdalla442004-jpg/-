import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb } from './_fakedb.js';
import { fixture, egp } from './_helpers.js';
import {
  openDbStorage, splitTransactionsByMonth, chunkItems, chunkMonth, assembleState, splitText, mapDbError, byteLength,
  DB_MESSAGES, PROFILE_FORMAT, GC_GRACE_MS, OWN_GC_GRACE_MS,
} from '../../src/data/dbstorage.js';
import { buildDemoState } from '../../src/data/demo.js';
import { createStore, MSG_UNREAD } from '../../src/state/store.js';
import { validateState, makeDebt, makeTransaction, makeGoal } from '../../src/core/schema.js';
import { makeSeqUid } from '../../src/core/ids.js';

const UID = 'user1';
const P = `data/users/${UID}`;
const PROFILE = `${P}/profile`;
const DATA = `${P}/lists/data/`;
const BACKUPS = `${P}/lists/backups/`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const FAST = { retryDelayMs: 5, debounceMs: 20, settleMs: 0 };
const SPEC_KEYS = ['schemaVersion', 'meta', 'settings', 'accounts', 'categories', 'transactions', 'holdings', 'budgets',
  'recurring', 'goals', 'debts', 'zakatRecords', 'snapshots'];

function clockFrom(start = Date.parse('2026-12-09T10:00:00.000Z')) {
  let t = start;
  return () => { t += 1000; return new Date(t).toISOString(); };
}

const open = (fake, extra = {}) => openDbStorage({ db: fake.db, uid: UID, deviceId: 'devA', now: clockFrom(), ...FAST, ...extra });
const openOn = (client, deviceId, start, extra = {}) => openDbStorage({
  db: client.db, uid: UID, deviceId, now: clockFrom(Date.parse(start)), ...FAST, ...extra,
});

function smallState() {
  const f = fixture();
  const cash = f.account({ id: 'acc_cash', name: 'كاش', type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' });
  for (const [i, date] of ['2026-11-03', '2026-11-20', '2026-12-01', '2026-12-05'].entries()) {
    f.tx({ id: `tx_${i}`, type: 'expense', amount: egp(10 + i), accountId: cash.id, categoryId: 'exp_food', date });
  }
  return f.state;
}

/** What a load returns for a saved state: plain JSON, transactions grouped by month and sorted. */
const normalize = (state) => JSON.parse(JSON.stringify({ ...state, transactions: splitTransactionsByMonth(state.transactions).flatMap((m) => m.items) }));
const profileOf = (fake) => fake.dump(PROFILE)[PROFILE];
const dataIds = (fake) => Object.keys(fake.dump(DATA)).map((p) => p.slice(DATA.length));
const partOfId = (id) => id.split('.')[0];
const nonLedgerErrors = (state) => validateState(state).errors.filter((e) => !e.ledger);

/** 'set data:tx-2026-12' for a data doc (the part its id starts with), 'set profile' for the profile. */
const writtenPaths = (fake) => fake.writes.map((w) => {
  const rel = w.path.slice(P.length + 1);
  return rel.startsWith('lists/data/') ? `${w.op} data:${partOfId(rel.slice('lists/data/'.length))}` : `${w.op} ${rel}`;
});

const ENV_AT = { uid: makeSeqUid('z'), now: '2026-12-09T09:30:00.000Z', today: '2026-12-09' };
const withDebt = (s) => ({
  ...s,
  debts: [...s.debts, makeDebt({ id: 'debt_1', direction: 'owed_to_me', person: 'أحمد', openingAmount: 0, date: '2026-12-07' }, ENV_AT)],
  transactions: [...s.transactions, makeTransaction({ id: 'tx_lend', type: 'lend', amount: egp(200), accountId: 'acc_cash', debtId: 'debt_1', date: '2026-12-07' }, ENV_AT)],
});
const withGoal = (s) => ({
  ...s,
  goals: [...s.goals, makeGoal({ id: 'goal_1', name: 'عمرة', targetAmount: egp(30000), targetDate: '2027-06-01' }, ENV_AT)],
  transactions: s.transactions.filter((t) => !t.date.startsWith('2026-11')),
});

const storeEnv = (seed) => ({ uid: makeSeqUid(seed), now: () => '2026-12-09T09:00:00.000Z', today: () => '2026-12-09' });

/** Stored data written by real stores: later stores' init (snapshot, daily backup) then has nothing to change. */
async function seedViaStore(fake) {
  const first = createStore({ storage: await open(fake, { deviceId: 'seed1' }), env: storeEnv('s'), saveDelayMs: 5 });
  await first.init();
  first.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', openingBalance: egp(500), openingDate: '2026-01-01' } });
  assert.equal(await first.flush(), true);
  first.dispose();
  const second = createStore({ storage: await open(fake, { deviceId: 'seed2' }), env: storeEnv('t'), saveDelayMs: 5 });
  await second.init(); // refreshes this month's snapshot
  assert.equal(await second.flush(), true);
  second.dispose();
}

// ---------------------------------------------------------------------------
// fake db sanity (the adapter tests rely on it being faithful)
// ---------------------------------------------------------------------------

test('fakedb: path parity, segment grammar, sizes, update semantics', async () => {
  const { db } = createFakeDb();
  assert.throws(() => db.doc('data/users/u'), TypeError);
  assert.throws(() => db.collection('data/users'), TypeError);
  assert.throws(() => db.doc('data/users/bad id/profile'), TypeError);
  db.doc('data/users/u/profile');
  db.collection('data/users/u/lists/tx');
  const ref = db.doc('data/users/u/profile');
  await assert.rejects(ref.update({ a: 1 }), { code: 'not_found' });
  await ref.set({ a: 1 });
  await ref.update({ b: 2 });
  const snap = await ref.get();
  assert.equal(snap.exists, true);
  assert.deepEqual(snap.data(), { a: 1, b: 2 });
  assert.ok(Object.isFrozen(snap.data()));
  await ref.delete();
  await ref.delete(); // idempotent
  assert.equal((await ref.get()).exists, false);
  await assert.rejects(ref.set({ big: 'x'.repeat(262144) }), { code: 'invalid_argument' });
  let deep = {};
  for (let i = 0; i < 40; i += 1) deep = { d: deep };
  await assert.rejects(ref.set(deep), { code: 'invalid_argument' });
});

test('fakedb: queries order by id, filter, limit; overlapping writes to one doc from one client reject', async () => {
  const { db } = createFakeDb();
  const col = db.collection('c/x/items');
  await col.doc('b').set({ n: 2, kind: 'meta' });
  await col.doc('a').set({ n: 3, kind: 'chunk' });
  await col.doc('c').set({ n: 1, kind: 'meta' });
  assert.deepEqual((await col.get()).docs.map((d) => d.id), ['a', 'b', 'c']);
  assert.deepEqual((await col.where('kind', '==', 'meta').orderBy('n', 'desc').get()).docs.map((d) => d.id), ['b', 'c']);
  assert.equal((await col.limit(1).get()).size, 1);
  assert.throws(() => col.limit(0), TypeError);
  assert.throws(() => col.doc('bad id'), TypeError);
  const ref = db.doc('c/x/items/b');
  const results = await Promise.allSettled([ref.set({ n: 9 }), ref.set({ n: 10 })]);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
});

test('fakedb (F-17): two clients may write one doc at once; lost acks, stalls, metadata modes, cache, late deliveries', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  const path = 'c/x/items/a';
  await Promise.all([fake.db.doc(path).set({ n: 1 }), other.db.doc(path).set({ n: 2 })]);
  assert.equal(fake.dump(path)[path].n, 2, 'both succeed, the last one wins');

  fake.failNext('set', 'unavailable', { applied: true });
  await assert.rejects(fake.db.doc('c/x/items/b').set({ n: 3 }), { code: 'unavailable' });
  assert.equal(fake.exists('c/x/items/b'), true, 'the write landed, its acknowledgement did not');

  const release = fake.stall({ method: 'get' });
  let done = false;
  const pending = fake.db.doc(path).get().then((s) => { done = true; return s; });
  await sleep(20);
  assert.equal(done, false);
  release();
  assert.equal((await pending).data().n, 2);

  fake.setMetadata('none');
  assert.equal((await fake.db.doc(path).get()).metadata, undefined);
  fake.setMetadata('partial');
  assert.deepEqual(Object.keys((await fake.db.doc(path).get()).metadata), ['hasPendingWrites']);
  fake.setMetadata('full');

  fake.captureCache();
  await other.db.doc(path).set({ n: 9 });
  fake.setFromCache(true);
  const cached = await fake.db.doc(path).get();
  assert.equal(cached.data().n, 2);
  assert.equal(cached.metadata.fromCache, true);
  fake.setFromCache(false);
  assert.equal((await fake.db.doc(path).get()).data().n, 9);

  fake.setDeliveryDelay(60);
  const seen = [];
  const off = fake.db.doc(path).onSnapshot((s) => seen.push(s.data().n));
  await sleep(10);
  await other.db.doc(path).set({ n: 10 });
  await sleep(20);
  assert.equal(seen.includes(10), false, 'not delivered yet');
  await sleep(70);
  assert.equal(seen.includes(10), true);
  off();
});

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

test('splitTransactionsByMonth groups by month and sorts by (date, createdAt)', () => {
  const txs = [
    { id: 'a', date: '2026-12-02', createdAt: '2' },
    { id: 'b', date: '2026-11-30', createdAt: '1' },
    { id: 'c', date: '2026-12-02', createdAt: '1' },
    { id: 'd', date: '2026-12-01', createdAt: '9' },
    { id: 'e', date: null },
  ];
  const out = splitTransactionsByMonth(txs);
  assert.deepEqual(out.map((m) => m.month), ['2026-11', '2026-12', 'unknown']);
  assert.deepEqual(out[1].items.map((t) => t.id), ['d', 'c', 'a']);
});

test('chunkItems / chunkMonth: ids base, base_2, ...; order kept; size bound; a single big item gets its own part', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, date: '2026-12-01', note: 'x'.repeat(100) }));
  assert.deepEqual(chunkMonth('2026-12', items).map((c) => c.id), ['2026-12']);
  const parts = chunkMonth('2026-12', items, { maxBytes: 1000 });
  assert.ok(parts.length > 2);
  assert.deepEqual(parts.map((c) => c.id).slice(0, 3), ['2026-12', '2026-12_2', '2026-12_3']);
  assert.deepEqual(parts.flatMap((c) => c.items).map((t) => t.id), items.map((t) => t.id));
  for (const c of parts) assert.ok(JSON.stringify({ month: c.month, items: c.items }).length <= 1000);
  assert.deepEqual(chunkMonth('2026-12', []), []);
  const mixed = chunkItems('holdings', [{ id: 'a' }, { id: 'big', note: 'y'.repeat(5000) }, { id: 'b' }], { maxBytes: 1000 });
  assert.deepEqual(mixed.map((c) => c.id), ['holdings', 'holdings_2', 'holdings_3']);
  assert.deepEqual(mixed.map((c) => c.items.map((x) => x.id)), [['a'], ['big'], ['b']]);
  for (const c of mixed) assert.equal(c.json, JSON.stringify(c.items));
  const arabic = Array.from({ length: 40 }, (_, i) => ({ id: `a${i}`, note: 'ملاحظة'.repeat(20) }));
  for (const c of chunkItems('notes', arabic, { maxBytes: 2000 })) assert.ok(byteLength(c.json) + 512 <= 2000, 'UTF-8 bytes count');
});

test('splitText respects serialized bytes (Arabic, quotes) and never cuts surrogate pairs', () => {
  const text = `{"a":"${'عربي'.repeat(500)}😀"}`.repeat(3);
  const pieces = splitText(text, 400);
  assert.equal(pieces.join(''), text);
  for (const p of pieces) assert.ok(new TextEncoder().encode(JSON.stringify(p)).length <= 400 + 2);
  assert.deepEqual(splitText(''), ['']);
});

test('assembleState joins parts in order (_10 after _2), sorts months, rebuilds budgets, restores extra keys', () => {
  const profile = { schemaVersion: 3, meta: { m: 1 }, settings: { s: 1 }, extra: { fxHistory: [1], accounts: 'ignored' } };
  const parts = new Map([
    ['tx:2026-12_10', [{ id: '3' }]], ['tx:2026-12', [{ id: '1' }]], ['tx:2026-12_2', [{ id: '2' }]], ['tx:2026-11', [{ id: '0' }]],
    ['accounts_2', [{ id: 'b' }]], ['accounts', [{ id: 'a' }]],
    ['budgets', [{ key: 'default', amounts: { exp_food: 5 } }, { key: '2026-12', amounts: {} }]],
  ]);
  const state = assembleState({ profile, parts });
  assert.deepEqual(state.transactions.map((t) => t.id), ['0', '1', '2', '3']);
  assert.deepEqual(state.accounts.map((a) => a.id), ['a', 'b']);
  assert.deepEqual(state.budgets, { default: { exp_food: 5 }, '2026-12': {} });
  assert.deepEqual(state.goals, []);
  assert.deepEqual(state.fxHistory, [1]);
  assert.equal(state.schemaVersion, 3);
  assert.deepEqual(Object.keys(state).filter((k) => k !== 'fxHistory').sort(), SPEC_KEYS.slice().sort());
  assert.deepEqual(assembleState({ profile, parts: { accounts: [{ id: 'x' }] } }).accounts, [{ id: 'x' }]);
});

test('mapDbError (F-18): Arabic message and flags per code; only size errors count as too large', () => {
  const m = (code, message) => mapDbError({ code, message });
  assert.equal(m('quota_exceeded').message, DB_MESSAGES.quota);
  assert.equal(m('quota_exceeded').quota, true);
  for (const code of ['revoked', 'not_granted', 'permission_denied']) {
    assert.equal(m(code).readOnly, true, code);
    assert.equal(m(code).message, DB_MESSAGES.readOnly, code);
  }
  const expired = m('session_expired');
  assert.equal(expired.readOnly, true);
  assert.equal(expired.sessionExpired, true);
  assert.equal(expired.message, DB_MESSAGES.session);
  // the app keeps accepting entries in memory, so the message says plainly that they will not be kept, never "read-only"
  for (const text of [DB_MESSAGES.readOnly, DB_MESSAGES.session]) {
    assert.match(text, /مش هتتحفظ لما تقفل الصفحة/);
    assert.doesNotMatch(text, /للقراءة بس/);
  }
  for (const code of ['rate_limited', 'resource_exhausted']) {
    assert.equal(m(code).transient, true, code);
    assert.equal(m(code).message, DB_MESSAGES.rate, code);
  }
  for (const code of ['unavailable', 'deadline_exceeded']) assert.equal(m(code).transient, true, code);
  const big = m('invalid_argument', 'body larger than 256 KiB');
  assert.equal(big.tooLarge, true);
  assert.equal(big.message, DB_MESSAGES.tooBig);
  const overlap = m('invalid_argument', 'overlapping write to x (await each write)');
  assert.notEqual(overlap.tooLarge, true);
  assert.equal(overlap.invalid, true);
  assert.equal(overlap.message, DB_MESSAGES.save);
  assert.equal(mapDbError({ code: 'invalid_argument', message: 'bad path' }, DB_MESSAGES.read).message, DB_MESSAGES.read);
  const unknown = m('wat');
  assert.equal(unknown.transient, true);
  assert.match(unknown.message, /[؀-ۿ]/);
  assert.equal(mapDbError(new TypeError('boom')).transient, true);
  const already = mapDbError({ code: 'quota_exceeded' });
  assert.equal(mapDbError(already), already);
});

// ---------------------------------------------------------------------------
// opening, load, save
// ---------------------------------------------------------------------------

test('openDbStorage (F-16): a missing db or a uid that is not one path segment rejects with an Arabic setup error', async () => {
  const fake = createFakeDb();
  await assert.rejects(openDbStorage({ db: null, uid: UID }), (e) => e.setup === true && /[؀-ۿ]/.test(e.message));
  await assert.rejects(openDbStorage({ db: {}, uid: UID }), (e) => e.setup === true);
  for (const uid of ['', 'a/b/c', '..', '.', 'bad id', null, undefined, {}, 'x'.repeat(600), NaN]) {
    await assert.rejects(openDbStorage({ db: fake.db, uid }), (e) => e.setup === true && e.invalidUid === true, String(uid));
  }
  const s = await openDbStorage({ db: fake.db, uid: 42, now: clockFrom(), ...FAST });
  await s.save(smallState());
  assert.ok(fake.exists('data/users/42/profile'));
  assert.deepEqual(Object.keys(fake.dump()).filter((p) => !p.startsWith('data/users/42/')), []);
});

test('adapter shape and first run: load() is null, lastSavedAt() is null, nothing is written', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  assert.equal(s.kind, 'claude');
  assert.equal(s.degraded, false);
  assert.equal(s.fallbackReason, null);
  assert.equal(s.deviceId, 'devA', 'the device id the docs carry (the chat inbox claims with it)');
  for (const fn of ['load', 'lastSavedAt', 'save', 'saveBackup', 'saveRawBackup', 'listBackups', 'loadBackup', 'loadRawBackup', 'deleteBackup', 'clear', 'requestPersistence', 'onExternalSave']) {
    assert.equal(typeof s[fn], 'function', fn);
  }
  assert.equal(await s.load(), null);
  assert.equal(await s.lastSavedAt(), null);
  assert.equal(await s.requestPersistence(), true);
  assert.equal(fake.writes.length, 0);
  assert.equal(fake.stats.queries, 0);
});

test('round trip of buildDemoState(): deep equal; format 2 with versioned data docs; budgets out of the profile', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const demo = buildDemoState();
  const at = await s.save(demo);
  assert.equal(typeof at, 'string');
  assert.equal(await s.lastSavedAt(), at);
  const loaded = await (await open(fake, { deviceId: 'devB' })).load();
  assert.deepEqual(loaded, normalize(demo));
  assert.deepEqual(Object.keys(loaded).sort(), Object.keys(demo).sort());
  const profile = profileOf(fake);
  assert.equal(profile.app, 'mizan');
  assert.equal(profile.format, PROFILE_FORMAT);
  assert.equal(PROFILE_FORMAT, 2);
  assert.equal(profile.writer, 'devA');
  assert.equal(profile.savedAt, at);
  assert.equal(typeof profile.session, 'string');
  assert.equal(profile.parent, 'none');
  assert.equal('budgets' in profile, false);
  assert.ok(profile.docs.budgets);
  assert.ok(Object.keys(profile.docs).some((k) => k.startsWith('tx:')));
  const stored = fake.dump(DATA);
  assert.deepEqual(dataIds(fake).sort(), Object.values(profile.docs).sort());
  for (const [part, id] of Object.entries(profile.docs)) {
    const body = stored[`${DATA}${id}`];
    assert.equal(body.part, part);
    assert.equal(body.savedAt, at);
    assert.equal(body.writer, 'devA');
    if (part.startsWith('tx:')) assert.equal(body.month, part.slice(3, 10));
  }
  for (const w of fake.writes) assert.ok(w.bytes <= 200000, `${w.path} ${w.bytes}`);
});

test('top-level keys the adapter does not know survive a round trip (profile.extra)', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = { ...smallState(), fxHistory: [{ date: '2026-12-01', rate: 13.1 }] };
  await s.save(state);
  assert.deepEqual(profileOf(fake).extra, { fxHistory: state.fxHistory });
  assert.deepEqual(await (await open(fake, { deviceId: 'devB' })).load(), normalize(state));
});

test('the profile is written last and once per save; no data doc is ever overwritten', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = smallState();
  await s.save(state);
  assert.equal(fake.writes[fake.writes.length - 1].path, PROFILE);
  assert.equal(fake.writes.filter((w) => w.path === PROFILE).length, 1);
  for (let i = 0; i < 3; i += 1) {
    await s.save({ ...state, transactions: state.transactions.map((t) => (t.id === 'tx_3' ? { ...t, note: `n${i}` } : t)) });
    assert.equal(fake.writes[fake.writes.length - 1].path, PROFILE);
  }
  const dataWrites = fake.writes.filter((w) => w.path.startsWith(DATA)).map((w) => w.path);
  assert.equal(new Set(dataWrites).size, dataWrites.length, 'every data write goes to a new doc');
  assert.equal(fake.writes.filter((w) => w.path === PROFILE).length, 4);
});

test('diff saves: only changed parts get a new version; an unchanged state writes nothing', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = smallState();
  await s.save(state);
  fake.clearWrites();

  const same = await s.save(state);
  assert.equal(fake.writes.length, 0);
  assert.equal(same, await s.lastSavedAt());

  const next = { ...state, meta: { ...state.meta, updatedAt: '2026-12-10T00:00:00.000Z' }, transactions: state.transactions.map((t) => (t.id === 'tx_3' ? { ...t, note: 'edited' } : t)) };
  await s.save(next);
  assert.deepEqual(writtenPaths(fake), ['set data:tx-2026-12', 'set profile']);

  fake.clearWrites();
  await s.save({ ...next, meta: { ...next.meta, updatedAt: '2026-12-11T00:00:00.000Z' } });
  assert.deepEqual(writtenPaths(fake), ['set profile']);

  fake.clearWrites();
  const withGoals = { ...next, meta: { ...next.meta, updatedAt: '2026-12-11T00:00:00.000Z' }, goals: [{ id: 'g1', name: 'هدف' }] };
  await s.save(withGoals);
  assert.deepEqual(writtenPaths(fake), ['set data:goals', 'set profile']);

  fake.clearWrites();
  await s.save({ ...withGoals, budgets: { ...withGoals.budgets, '2026-12': { exp_food: egp(500) } } });
  assert.deepEqual(writtenPaths(fake), ['set data:budgets', 'set profile']);
});

test('a save after load only writes what changed relative to what was loaded', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  const b = await open(fake, { deviceId: 'devB' });
  const loaded = await b.load();
  fake.clearWrites();
  await b.save(loaded);
  assert.equal(fake.writes.length, 0);
  await b.save({ ...loaded, transactions: loaded.transactions.slice(0, 2) }); // drops December
  assert.deepEqual(writtenPaths(fake), ['set profile']);
  assert.equal(profileOf(fake).docs['tx:2026-12'], undefined);
  assert.equal(profileOf(fake).writer, 'devB');
  assert.equal((await (await open(fake, { deviceId: 'devC' })).load()).transactions.length, 2);
});

test('a month above the threshold splits into _2, _3 and merges back in order (real 200,000 byte limit)', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const f = fixture();
  const acc = f.account({ id: 'acc_a', type: 'cash' });
  for (let i = 0; i < 2600; i += 1) {
    f.tx({ id: `t${String(i).padStart(5, '0')}`, type: 'expense', amount: 100 + i, accountId: acc.id, categoryId: 'exp_food', date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`, note: `ملاحظة رقم ${i} عن مصروف تفصيلي` });
  }
  await s.save(f.state);
  const txParts = Object.keys(profileOf(fake).docs).filter((k) => k.startsWith('tx:'));
  assert.ok(txParts.includes('tx:2026-12') && txParts.includes('tx:2026-12_2'), txParts.join());
  const loaded = await (await open(fake, { deviceId: 'devB' })).load();
  assert.equal(loaded.transactions.length, 2600);
  assert.deepEqual(loaded.transactions, normalize(f.state).transactions);
  for (const w of fake.writes) assert.ok(w.bytes <= 200000, `${w.path} ${w.bytes}`);
});

test('F-7: entity lists are cut into parts too; one item above the platform limit fails before any write', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const prices = (n) => Array.from({ length: n }, (_, i) => ({ date: `2026-${String((i % 12) + 1).padStart(2, '0')}-01`, price: 100000 + i }));
  const state = { ...smallState(), holdings: ['h1', 'h2', 'h3'].map((id) => ({ id, name: 'ذهب', prices: prices(4000) })) };
  await s.save(state);
  const holdingParts = Object.keys(profileOf(fake).docs).filter((k) => k.startsWith('holdings'));
  assert.deepEqual(holdingParts.sort(), ['holdings', 'holdings_2', 'holdings_3']);
  for (const w of fake.writes) assert.ok(w.bytes <= 200000, `${w.path} ${w.bytes}`);
  assert.deepEqual(await (await open(fake, { deviceId: 'devB' })).load(), normalize(state));
  // a later edit is still stored (the old single-doc layout could never save it again)
  const edited = { ...state, holdings: state.holdings.map((h) => (h.id === 'h2' ? { ...h, name: 'ذهب عيار 21' } : h)) };
  await s.save(edited);
  assert.equal((await (await open(fake, { deviceId: 'devC' })).load()).holdings[1].name, 'ذهب عيار 21');

  fake.clearWrites();
  const huge = { ...edited, holdings: [...edited.holdings, { id: 'h4', name: 'سجل ضخم', prices: prices(8000) }] };
  const err = await s.save(huge).catch((e) => e);
  assert.equal(err.tooLarge, true);
  assert.equal(err.message, DB_MESSAGES.itemTooBig);
  assert.equal(fake.writes.length, 0, 'nothing written');
  assert.deepEqual(await (await open(fake, { deviceId: 'devD' })).load(), normalize(edited));
});

test('emptied months and lists drop their parts; shrinking a chunked month drops the surplus parts', async () => {
  const fake = createFakeDb();
  const s = await open(fake, { chunkBytes: 1500 });
  const f = fixture();
  const acc = f.account({ id: 'acc_a', type: 'cash' });
  for (let i = 0; i < 40; i += 1) f.tx({ id: `t${i}`, type: 'expense', amount: 100, accountId: acc.id, categoryId: 'exp_food', date: '2026-12-02', note: 'ملاحظة طويلة نوعا ما '.repeat(2) });
  f.tx({ id: 'nov', type: 'expense', amount: 100, accountId: acc.id, categoryId: 'exp_food', date: '2026-11-02' });
  await s.save(f.state);
  assert.ok(Object.keys(profileOf(fake).docs).filter((k) => k.startsWith('tx:2026-12')).length >= 3);
  const shrunk = { ...f.state, transactions: f.state.transactions.filter((t) => t.id === 't0' || t.id === 't1'), goals: [] };
  await s.save(shrunk);
  assert.deepEqual(Object.keys(profileOf(fake).docs).filter((k) => k.startsWith('tx:')), ['tx:2026-12']);
  await s.save({ ...shrunk, accounts: [] });
  assert.equal(profileOf(fake).docs.accounts, undefined);
  const loaded = await (await open(fake, { deviceId: 'devB' })).load();
  assert.deepEqual(loaded.accounts, []);
  assert.deepEqual(loaded.transactions.map((t) => t.id).sort(), ['t0', 't1']);
});

test('a save without a baseline (never loaded) stores exactly the given state', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  const fresh = await open(fake, { deviceId: 'devB' }); // no load()
  const empty = { ...smallState(), accounts: [], transactions: [] };
  await fresh.save(empty);
  assert.deepEqual(await (await open(fake, { deviceId: 'devC' })).load(), normalize(empty));
});

test('savedAt is strictly increasing even with a frozen clock', async () => {
  const fake = createFakeDb();
  const s = await openDbStorage({ db: fake.db, uid: UID, deviceId: 'devA', now: () => '2026-12-09T10:00:00.000Z', ...FAST });
  const state = smallState();
  const a = await s.save(state);
  const b = await s.save({ ...state, meta: { ...state.meta, updatedAt: 'x' } });
  assert.ok(b > a);
});

// ---------------------------------------------------------------------------
// partial saves and concurrent writers
// ---------------------------------------------------------------------------

test('F-2: a save that stops half-way leaves the previous state exactly; the retry finishes it', async () => {
  const fake = createFakeDb();
  const a = await open(fake, { chunkBytes: 1500 });
  const f = fixture();
  const acc = f.account({ id: 'acc_a', type: 'cash' });
  for (let i = 0; i < 30; i += 1) {
    f.tx({ id: `t${String(i).padStart(2, '0')}`, type: 'expense', amount: 100 + i, accountId: acc.id, categoryId: 'exp_food', date: `2026-12-${String(2 + (i % 20)).padStart(2, '0')}`, note: 'ملاحظة طويلة نوعا ما '.repeat(2) });
  }
  const before = f.state;
  await a.save(before);
  assert.ok(Object.keys(profileOf(fake).docs).filter((k) => k.startsWith('tx:2026-12')).length >= 3);
  // a new first transaction shifts items across every chunk of the month
  const after = { ...before, transactions: [{ ...before.transactions[0], id: 't_new', date: '2026-12-01', amount: 999 }, ...before.transactions] };

  fake.failNext('set', 'unavailable', { match: 'lists/data/tx-2026-12_2.' });
  await assert.rejects(a.save(after), (e) => e.transient === true);
  assert.deepEqual(await (await open(fake, { deviceId: 'devB' })).load(), normalize(before));

  fake.failNext('set', 'unavailable', { match: 'profile' }); // every new version written, the commit fails
  await assert.rejects(a.save(after), (e) => e.transient === true);
  assert.deepEqual(await (await open(fake, { deviceId: 'devC' })).load(), normalize(before));

  fake.clearWrites();
  await a.save(after);
  assert.deepEqual(writtenPaths(fake), ['set profile'], 'the retry reuses the versions already written');
  assert.deepEqual(await (await open(fake, { deviceId: 'devD' })).load(), normalize(after));
});

test('F-1: two devices saving on one baseline: exactly one wins, the other gets a conflict, nothing is mixed', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  await (await open(fake, { deviceId: 'seed' })).save(smallState());
  const a = await open(fake, { deviceId: 'devA', settleMs: 25 });
  const b = await openOn(other, 'devB', '2026-12-09T11:00:00Z', { settleMs: 25 });
  const loaded = await a.load();
  await b.load();
  const sA = withDebt(loaded);
  const sB = withGoal(loaded);
  assert.deepEqual(nonLedgerErrors(sA), []);
  assert.deepEqual(nonLedgerErrors(sB), []);

  // both pass their check before either profile lands; B's profile lands last
  let bChecked = false;
  const unhook = fake.hook(async ({ op, path, client }) => {
    if (path !== PROFILE) return;
    if (client.db === other.db && op === 'get') bChecked = true;
    if (client.db === fake.db && op === 'set') while (!bChecked) await sleep(1);
    if (client.db === other.db && op === 'set') while (profileOf(fake).writer !== 'devA') await sleep(1);
  });
  const [ra, rb] = await Promise.allSettled([a.save(sA), b.save(sB)]);
  unhook();
  assert.equal(ra.status, 'rejected');
  assert.equal(ra.reason.conflict, true);
  assert.equal(ra.reason.message, DB_MESSAGES.conflict);
  assert.equal(rb.status, 'fulfilled');
  let stored = await (await open(fake, { deviceId: 'devC' })).load();
  assert.deepEqual(stored, normalize(sB));
  assert.deepEqual(nonLedgerErrors(stored), []);

  // one after the other: the save planned on the old baseline is refused by the check
  const c = await open(fake, { deviceId: 'devC' });
  const d = await open(fake, { deviceId: 'devD' });
  const base = await c.load();
  await d.load();
  await c.save(withDebt(base));
  await assert.rejects(d.save({ ...base, accounts: [] }), (e) => e.conflict === true);
  stored = await (await open(fake, { deviceId: 'devE' })).load();
  assert.deepEqual(stored, normalize(withDebt(base)));
  assert.deepEqual(nonLedgerErrors(stored), []);
});

test('F-1 through createStore: concurrent saves from two devices never mix; the loser is told', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  await seedViaStore(fake);
  const storeA = createStore({ storage: await open(fake, { deviceId: 'devA', settleMs: 25 }), env: storeEnv('a'), saveDelayMs: 5 });
  const storeB = createStore({ storage: await openOn(other, 'devB', '2026-12-09T12:00:00Z', { settleMs: 25 }), env: storeEnv('b'), saveDelayMs: 5 });
  await storeA.init();
  await storeB.init();
  assert.equal(storeA.status().kind, 'saved');
  assert.equal(storeB.status().kind, 'saved');
  const accId = storeA.getState().accounts[0].id;
  storeA.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: egp(25), accountId: accId, categoryId: 'exp_food', date: '2026-12-09', note: 'A' } });
  storeB.dispatch({ type: 'goal/add', goal: { name: 'عمرة', targetAmount: egp(30000) } });
  const results = await Promise.all([storeA.flush(), storeB.flush()]);
  await sleep(100);
  assert.deepEqual(results.slice().sort(), [false, true]);
  const winner = results[0] ? storeA : storeB;
  const loser = results[0] ? storeB : storeA;
  assert.ok(loser.status().error);
  const stored = await (await open(fake, { deviceId: 'devC' })).load();
  assert.deepEqual(stored, normalize(winner.getState()));
  assert.deepEqual(nonLedgerErrors(stored), []);
  storeA.dispose();
  storeB.dispose();
});

// F-4 and F-5: the adapter's own compare-and-swap does not depend on its caller. A store may re-read lastSavedAt after
// another device's save (and take that savedAt for its own) or skip its check; either way the adapter refuses a save
// planned from before the other device's save. Through a real store, the other device's save is never lost and a save
// the store reports as done is stored (a store that adopts the other save first may then save on top of it).
const withGoalNamed = (s, id, name) => ({
  ...s, goals: [...s.goals, makeGoal({ id, name, targetAmount: egp(1000), targetDate: '2027-06-01' }, ENV_AT)],
});

test('F-4: when the store adopts another device\'s savedAt, the adapter still refuses to overwrite that save', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  await seedViaStore(fake);
  // the adapter alone: a caller reads lastSavedAt after the other device saved, then saves its older plan
  const storageA = await open(fake, { deviceId: 'devA' });
  const planned = await storageA.load();
  const storageB = await openOn(other, 'devB', '2026-12-09T12:00:00Z');
  const fromB = withGoal(await storageB.load());
  await storageB.save(fromB);
  assert.equal(await storageA.lastSavedAt(), profileOf(fake).savedAt, 'the caller now sees the other device\'s savedAt');
  await assert.rejects(storageA.save(withGoalNamed(planned, 'goal_a', 'سفر')), (e) => e.conflict === true && e.message === DB_MESSAGES.conflict);
  assert.deepEqual(await (await open(fake, { deviceId: 'devC' })).load(), normalize(fromB), 'the other device\'s save is intact');

  // through a store: another device saves right after ours, before the store re-reads lastSavedAt
  const raw = await open(fake, { deviceId: 'devD' });
  const storageE = await openOn(fake.connect(), 'devE', '2026-12-09T13:00:00Z');
  let afterSave = null;
  const wrapped = {
    ...raw,
    async save(state) {
      const at = await raw.save(state);
      if (afterSave) { const run = afterSave; afterSave = null; await run(); }
      return at;
    },
  };
  const store = createStore({ storage: wrapped, env: storeEnv('a'), saveDelayMs: 5 });
  await store.init();
  const accId = store.getState().accounts[0].id;
  let fromE;
  afterSave = async () => {
    fromE = withGoalNamed(await storageE.load(), 'goal_e', 'عربية');
    await storageE.save(fromE);
  };
  store.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: egp(5), accountId: accId, categoryId: 'exp_food', date: '2026-12-09', note: 'A1' } });
  assert.equal(await store.flush(), true);
  await sleep(60);
  store.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: egp(6), accountId: accId, categoryId: 'exp_food', date: '2026-12-09', note: 'A2' } });
  const done = await store.flush();
  const stored = await (await open(fake, { deviceId: 'devC' })).load();
  assert.ok(stored.goals.some((g) => g.id === 'goal_e'), 'the other device\'s save is never lost');
  if (done) {
    assert.ok(stored.transactions.some((t) => t.note === 'A2'), 'a save the store reported as done is stored');
  } else {
    assert.equal(store.status().error === DB_MESSAGES.conflict || store.status().stale, true);
    assert.deepEqual(stored, normalize(fromE));
  }
  store.dispose();
});

test('F-5: when the store cannot read lastSavedAt (its check is skipped), the adapter still refuses a stale save', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  await seedViaStore(fake);
  // the adapter alone: a save planned before the other device's save, with no lastSavedAt check at all
  const storageA = await open(fake, { deviceId: 'devA' });
  const planned = await storageA.load();
  const storageB = await openOn(other, 'devB', '2026-12-09T12:00:00Z');
  const fromB = withGoal(await storageB.load());
  await storageB.save(fromB);
  await assert.rejects(storageA.save({ ...planned, budgets: { ...planned.budgets, '2026-12': { exp_food: egp(900) } } }),
    (e) => e.conflict === true);
  assert.deepEqual(await (await open(fake, { deviceId: 'devC' })).load(), normalize(fromB));

  // through a store whose lastSavedAt always fails: it never overwrites the other device's save
  const raw = await open(fake, { deviceId: 'devD' });
  const storageD = { ...raw, async lastSavedAt() { throw new Error('read failed'); } };
  const store = createStore({ storage: storageD, env: storeEnv('a'), saveDelayMs: 5 });
  await store.init();
  const storageE = await openOn(fake.connect(), 'devE', '2026-12-09T13:00:00Z');
  const fromE = withGoalNamed(await storageE.load(), 'goal_e', 'عربية');
  await storageE.save(fromE);
  store.dispatch({ type: 'budget/set', month: '2026-12', categoryId: 'exp_food', amount: egp(950) });
  assert.equal(await store.flush(), false, 'not reported as saved');
  assert.deepEqual(await (await open(fake, { deviceId: 'devC' })).load(), normalize(fromE), 'the other device\'s save is intact');
  store.dispose();
});

test('F-15: a profile write whose acknowledgement is lost still counts; the next save works', async () => {
  const fake = createFakeDb();
  const a = await open(fake);
  const state = smallState();
  await a.save(state);
  fake.failNext('set', 'unavailable', { match: 'profile', applied: true });
  const next = { ...state, meta: { ...state.meta, updatedAt: 'x' } };
  const at = await a.save(next);
  assert.equal(await a.lastSavedAt(), at);
  fake.clearWrites();
  await a.save({ ...next, goals: [{ id: 'g1', name: 'هدف' }] });
  assert.deepEqual(writtenPaths(fake), ['set data:goals', 'set profile']);
});

test('F-15: a commit whose outcome cannot be read back is settled before the next save', async () => {
  const fake = createFakeDb();
  const a = await open(fake);
  const state = smallState();
  await a.save(state);
  const events = [];
  const off = a.onExternalSave((m) => events.push(m));
  await sleep(30);
  let armed = false;
  let failedReads = 0;
  const unhook = fake.hook(({ op, path }) => {
    if (path !== PROFILE) return;
    if (op === 'set') armed = true;
    else if (op === 'get' && armed && failedReads < 3) { failedReads += 1; throw { code: 'unavailable', message: 'offline' }; }
  });
  fake.failNext('set', 'unavailable', { match: 'profile', applied: true });
  const next = { ...state, goals: [{ id: 'g1', name: 'هدف' }] };
  await assert.rejects(a.save(next), (e) => e.transient === true);
  unhook();
  await sleep(60);
  assert.deepEqual(events, [], 'the echo of our own write is not an external save (F-14)');
  off();
  fake.clearWrites();
  const at = await a.save(next); // the earlier commit did land: nothing left to write
  assert.equal(fake.writes.length, 0);
  assert.equal(await a.lastSavedAt(), at);
  await a.save({ ...next, goals: [] });
  assert.deepEqual(writtenPaths(fake), ['set profile']);
  assert.deepEqual((await (await open(fake, { deviceId: 'devB' })).load()).goals, []);
});

test('F-9: data read from a stale local cache never overwrites newer data', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  await (await open(fake)).save(smallState());
  fake.captureCache(); // this device's cache: the data as of now
  const b = await openOn(other, 'devB', '2027-01-01T00:00:00Z');
  const fromB = withGoal(await b.load());
  await b.save(fromB);
  fake.setFromCache(true);
  const a = await open(fake);
  const stale = await a.load();
  assert.deepEqual(stale.goals, [], 'the cached copy is stale');
  const edited = { ...stale, accounts: stale.accounts.map((x) => ({ ...x, name: 'معدل' })) };
  await assert.rejects(a.save(edited), (e) => e.transient === true && e.message === DB_MESSAGES.unverified);
  fake.setFromCache(false);
  await assert.rejects(a.save(edited), (e) => e.conflict === true);
  assert.deepEqual(await (await open(fake, { deviceId: 'devC' })).load(), normalize(fromB));
});

// ---------------------------------------------------------------------------
// reading: cache, consistency, corruption, efficiency
// ---------------------------------------------------------------------------

test('F-8: without metadata.fromCache a missing profile is never "nothing stored", and a save is never verified', async () => {
  for (const mode of ['none', 'partial']) {
    const fake = createFakeDb();
    fake.setMetadata(mode);
    const s = await open(fake);
    await assert.rejects(s.load(), (e) => e.transient === true && e.corrupt !== true, mode);
    await assert.rejects(s.lastSavedAt(), (e) => e.transient === true, mode);
    await assert.rejects(s.save(smallState()), (e) => e.transient === true, mode);
    assert.equal(fake.writes.length, 0, mode);
    fake.setMetadata('full');
    assert.equal(await s.load(), null, mode);
    await s.save(smallState());
    const before = profileOf(fake);
    fake.setMetadata(mode);
    await assert.rejects(s.save({ ...smallState(), goals: [{ id: 'g', name: 'x' }] }), (e) => e.transient === true, mode);
    assert.deepEqual(profileOf(fake), before, mode);
  }
});

test('fromCache with a missing profile is a transient error, not null; a real miss is null', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  fake.setFromCache(true);
  const err = await s.load().catch((e) => e);
  assert.ok(err instanceof Error);
  assert.equal(err.transient, true);
  assert.notEqual(err.corrupt, true);
  await assert.rejects(s.lastSavedAt(), (e) => e.transient === true);
  fake.setFromCache(false);
  assert.equal(await s.load(), null);
});

test('a profile that points to a doc not visible yet: load retries and converges', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  const profile = profileOf(fake);
  const accPath = `${DATA}${profile.docs.accounts}`;
  const body = fake.dump(accPath)[accPath];
  fake.remoteSet(PROFILE, { ...profile, savedAt: '2099-01-01T00:00:00.000Z', docs: { ...profile.docs, accounts: 'accounts.later-1' } });
  const b = await open(fake, { deviceId: 'devB', retryDelayMs: 30 });
  const started = Date.now();
  const pending = b.load();
  await sleep(45);
  fake.remoteSet(`${DATA}accounts.later-1`, { ...body, items: [{ ...body.items[0], name: 'جديد' }] });
  const loaded = await pending;
  assert.ok(Date.now() - started >= 30, 'waited for the doc');
  assert.equal(loaded.accounts[0].name, 'جديد');
});

test('a doc the profile points to that never appears: corrupt when the server says so, transient from a cache', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  const profile = profileOf(fake);
  fake.remoteDelete(`${DATA}${profile.docs['tx:2026-12']}`);
  const gets = fake.stats.gets;
  const err = await (await open(fake, { deviceId: 'devB', retryDelayMs: 1 })).load().catch((e) => e);
  assert.equal(err.corrupt, true);
  assert.deepEqual(JSON.parse(err.rawJson).missing, ['tx:2026-12']);
  assert.equal(fake.stats.gets - gets, 5 * 2, 'five passes: the profile and one direct get');
  fake.setFromCache(true);
  const cached = await (await open(fake, { deviceId: 'devC', retryDelayMs: 1 })).load().catch((e) => e);
  assert.equal(cached.transient, true);
  assert.notEqual(cached.corrupt, true);
});

test('corrupt data: a bad profile, an unknown format or a bad referenced doc throws { corrupt, rawJson }', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  const profile = profileOf(fake);
  const accPath = `${DATA}${profile.docs.accounts}`;
  const accounts = fake.dump(accPath)[accPath];
  fake.remoteSet(accPath, { items: 'nope', savedAt: 'x' });
  const err = await (await open(fake, { deviceId: 'devB' })).load().catch((e) => e);
  assert.equal(err.corrupt, true);
  assert.equal(JSON.parse(err.rawJson).items, 'nope');
  assert.match(err.message, /[؀-ۿ]/);
  fake.remoteSet(accPath, accounts);
  for (const bad of [{ app: 'other' }, { ...profile, format: 3 }, { ...profile, docs: { ...profile.docs, 'bad part': 'x' } }]) {
    fake.remoteSet(PROFILE, bad);
    const e = await (await open(fake, { deviceId: 'devB' })).load().catch((x) => x);
    assert.equal(e.corrupt, true);
    assert.deepEqual(JSON.parse(e.rawJson), bad);
  }
});

/** The format-1 layout (before copy-on-write) of `state`; December is split in two docs. -> its profile's savedAt */
function seedFormat1(fake, state) {
  const at = '2026-12-01T08:00:00.000Z';
  const doc = (items, month) => ({ ...(month ? { month } : {}), items, savedAt: at, writer: 'old' });
  const [nov, dec] = splitTransactionsByMonth(state.transactions).map((m) => m.items);
  fake.seed(`${P}/accounts`, doc(state.accounts));
  fake.seed(`${P}/categories`, doc(state.categories));
  fake.seed(`${P}/goals`, doc([{ id: 'goal_unlisted' }])); // not listed in profile.docs: an unfinished write, ignored
  fake.seed(`${P}/lists/tx/2026-11`, doc(nov, '2026-11'));
  fake.seed(`${P}/lists/tx/2026-12`, doc(dec.slice(0, 1), '2026-12'));
  fake.seed(`${P}/lists/tx/2026-12_2`, doc(dec.slice(1), '2026-12'));
  fake.seed(`${P}/lists/tx/2026-10`, doc([{ id: 'tx_unlisted', date: '2026-10-01' }], '2026-10'));
  const docs = Object.fromEntries(['accounts', 'categories', 'tx:2026-11', 'tx:2026-12', 'tx:2026-12_2'].map((id) => [id, at]));
  fake.seed(PROFILE, {
    app: 'mizan', format: 1, schemaVersion: state.schemaVersion, meta: state.meta, settings: state.settings,
    budgets: state.budgets, savedAt: at, writer: 'old', docs,
  });
  return at;
}

test('format-1 data loads as it did; the next save moves it to format 2 and leaves the old docs alone', async () => {
  const fake = createFakeDb();
  const state = normalize({ ...smallState(), budgets: { default: { exp_food: egp(500) } } });
  const at = seedFormat1(fake, state);
  const a = await open(fake);
  fake.clearWrites();
  assert.deepEqual(await a.load(), state);
  assert.equal(await a.lastSavedAt(), at);
  assert.equal(fake.writes.length, 0, 'reading format 1 writes nothing');

  const next = { ...state, accounts: state.accounts.map((x) => ({ ...x, name: 'خزنة' })) };
  const savedAt = await a.save(next);
  const profile = profileOf(fake);
  assert.equal(profile.format, PROFILE_FORMAT);
  assert.equal(profile.savedAt, savedAt);
  assert.equal(profile.parent, `${at}|`, 'committed against the format-1 profile it replaced');
  assert.equal(profile.budgets, undefined);
  assert.deepEqual(Object.keys(profile.docs).sort(), ['accounts', 'budgets', 'categories', 'tx:2026-11', 'tx:2026-12']);
  for (const path of ['accounts', 'goals', 'lists/tx/2026-12_2']) assert.equal(fake.exists(`${P}/${path}`), true, path);
  assert.deepEqual(await (await open(fake, { deviceId: 'devB' })).load(), next);
  assert.equal(await a.save(next), savedAt, 'nothing left to write');
});

test('format-1 data: bad shapes are corrupt; a listed doc missing from a cached answer is transient', async () => {
  const fake = createFakeDb();
  const state = normalize(smallState());
  seedFormat1(fake, state);
  const profile = profileOf(fake);
  const loadError = async () => (await open(fake, { deviceId: 'devB' })).load().catch((e) => e);
  for (const bad of [{ ...profile, budgets: undefined }, { ...profile, docs: { ...profile.docs, 'tx:2026-1': 'x' } }]) {
    fake.remoteSet(PROFILE, bad);
    const e = await loadError();
    assert.equal(e.corrupt, true);
    assert.deepEqual(JSON.parse(e.rawJson), JSON.parse(JSON.stringify(bad)));
  }
  fake.remoteSet(PROFILE, profile);
  fake.remoteSet(`${P}/lists/tx/2026-11`, { month: '2026-11', items: 'nope' });
  assert.equal((await loadError()).corrupt, true);
  fake.remoteDelete(`${P}/lists/tx/2026-11`);
  fake.setFromCache(true);
  const e = await loadError();
  assert.equal(e.transient, true);
  assert.equal(e.message, DB_MESSAGES.cache);
  fake.setFromCache(false);
  const loaded = await (await open(fake, { deviceId: 'devB' })).load();
  assert.deepEqual(loaded.transactions.map((t) => t.id), state.transactions.filter((t) => t.date >= '2026-12').map((t) => t.id),
    'a listed doc the server says is gone reads as empty, as format 1 did');
});

test('F-6/F-11: orphaned and malformed unreferenced docs neither slow nor break a load (1 get + 1 query)', async () => {
  const fake = createFakeDb();
  const state = smallState();
  await (await open(fake)).save(state);
  for (let i = 0; i < 30; i += 1) {
    fake.seed(`${DATA}accounts.orphan${i}-1`, { part: 'accounts', items: [{ id: `old${i}` }], savedAt: '2026-01-01T00:00:00.000Z', writer: 'x' });
  }
  fake.seed(`${DATA}junk`, { items: 'nope' });
  fake.seed(`${DATA}junk2`, { whatever: [1, 2, 3] });
  const gets = fake.stats.gets;
  const queries = fake.stats.queries;
  const loaded = await (await open(fake, { deviceId: 'devB' })).load();
  assert.deepEqual(loaded, normalize(state));
  assert.equal(fake.stats.gets - gets, 1);
  assert.equal(fake.stats.queries - queries, 1);
});

test('garbage collection: replaced and orphaned versions go after their grace period, at most 8 per pass', async () => {
  const fake = createFakeDb();
  let t = 1e9;
  const clock = () => t;
  const a = await open(fake, { clock });
  const state = smallState();
  await a.save(state);
  const firstAccounts = profileOf(fake).docs.accounts;
  await a.save({ ...state, accounts: state.accounts.map((x) => ({ ...x, name: 'كاش 2' })) });
  assert.ok(fake.exists(`${DATA}${firstAccounts}`), 'kept during the grace period');
  assert.equal(await a.collectGarbage(), 0);
  t += OWN_GC_GRACE_MS;
  assert.equal(await a.collectGarbage(), 1);
  assert.equal(fake.exists(`${DATA}${firstAccounts}`), false);
  assert.deepEqual(dataIds(fake).sort(), Object.values(profileOf(fake).docs).sort());

  // orphans seen at load: old versions after the short grace; a possible draft of a running save (newer than the
  // stored profile) only after the long one
  for (let i = 0; i < 10; i += 1) fake.seed(`${DATA}accounts.old${i}-1`, { part: 'accounts', items: [], savedAt: '2026-01-01T00:00:00.000Z', writer: 'x' });
  fake.seed(`${DATA}accounts.draft-1`, { part: 'accounts', items: [], savedAt: '2099-01-01T00:00:00.000Z', writer: 'x' });
  const b = await open(fake, { deviceId: 'devB', clock });
  const before = await b.load();
  t += OWN_GC_GRACE_MS;
  assert.equal(await b.collectGarbage(), 8);
  assert.equal(await b.collectGarbage(), 2);
  assert.ok(fake.exists(`${DATA}accounts.draft-1`));
  t += GC_GRACE_MS;
  assert.equal(await b.collectGarbage(), 1);
  assert.deepEqual(dataIds(fake).sort(), Object.values(profileOf(fake).docs).sort());
  assert.deepEqual(await (await open(fake, { deviceId: 'devC' })).load(), before);
});

test('garbage collection never deletes a doc that the stored profile points to', async () => {
  const fake = createFakeDb();
  let t = 1e9;
  const clock = () => t;
  const a = await open(fake, { clock });
  const state = smallState();
  await a.save(state);
  const oldProfile = profileOf(fake);
  await a.save({ ...state, accounts: [] }); // the accounts version becomes garbage
  fake.remoteSet(PROFILE, oldProfile); // e.g. a late write of an older profile points to it again
  t += GC_GRACE_MS;
  await a.collectGarbage();
  assert.ok(fake.exists(`${DATA}${oldProfile.docs.accounts}`));
  assert.deepEqual(await (await open(fake, { deviceId: 'devB' })).load(), normalize(state));
});

test('read errors become transient Arabic errors; load times out without a server answer', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  fake.setOffline(true);
  const err = await s.load().catch((e) => e);
  assert.equal(err.transient, true);
  assert.match(err.message, /[؀-ۿ]/);
  fake.setOffline(false);
  fake.latency = 200;
  const slow = await open(fake, { loadTimeoutMs: 30 });
  const t = await slow.load().catch((e) => e);
  assert.equal(t.transient, true);
  assert.equal(t.message, DB_MESSAGES.timeout);
  fake.latency = 0;
});

test('F-12: a server that stops answering: every call rejects (transient) in time and store.init() still resolves', async () => {
  const fake = createFakeDb();
  await (await open(fake, { deviceId: 'seed' })).save(smallState());
  const s = await open(fake, { opTimeoutMs: 30, loadTimeoutMs: 60 });
  const release = fake.stall();
  const started = Date.now();
  const results = await Promise.allSettled([
    s.load(), s.lastSavedAt(), s.save(smallState()), s.saveBackup({ a: 1 }, 'auto'), s.listBackups(), s.loadBackup('b1'),
  ]);
  for (const r of results) {
    assert.equal(r.status, 'rejected');
    assert.equal(r.reason.transient, true, r.reason.message);
    assert.match(r.reason.message, /[؀-ۿ]/);
  }
  assert.ok(Date.now() - started < 2000);
  const store = createStore({ storage: s, env: storeEnv('x'), saveDelayMs: 5, loadRetries: 1, loadRetryDelayMs: 1 });
  await store.init();
  assert.equal(store.status().readOnly, true);
  store.dispose();
  release();
  await s.whenIdle();
});

test('D1: when the data docs cannot be read (the profile can), a demo, import or reset never replaces the stored data', async () => {
  const fake = createFakeDb();
  await seedViaStore(fake);
  const before = fake.dump(P);
  let failing = true;
  const unhook = fake.hook(({ op, path }) => {
    if (failing && op === 'query' && path.includes('/lists/data')) throw { code: 'unavailable', message: 'offline' };
  });
  fake.clearWrites();
  const store = createStore({ storage: await open(fake, { deviceId: 'devB' }), env: storeEnv('b'), saveDelayMs: 5, loadRetries: 1, loadRetryDelayMs: 1 });
  await store.init();
  assert.equal(store.status().readOnly, true);
  assert.equal(store.status().loadFailed, true);
  assert.equal(store.getState().accounts.length, 0);
  const refused = (e) => e.name === 'ValidationError' && e.message === MSG_UNREAD;
  assert.throws(() => store.dispatch({ type: 'state/replace', state: buildDemoState({ today: '2026-12-09' }) }), refused);
  assert.throws(() => store.dispatch({ type: 'state/reset' }), refused);
  assert.equal(await store.flush(), false);
  await sleep(30);
  assert.deepEqual(writtenPaths(fake), [], 'no data doc, profile or backup was written');
  assert.deepEqual(fake.dump(P), before, 'the stored data is intact');
  // the data docs can be read again: the retry brings the data back, and an import is backed up with that data first
  failing = false;
  assert.equal(await store.reload(), true);
  assert.equal(store.status().loadFailed, false);
  assert.equal(store.getState().accounts[0].name, 'كاش');
  store.dispatch({ type: 'state/replace', state: buildDemoState({ today: '2026-12-09' }) });
  assert.equal(await store.flush(), true);
  const storage = store.storage;
  const [backup] = (await storage.listBackups()).filter((b) => b.reason === 'before-replace');
  assert.ok(backup, 'a before-replace backup was taken');
  assert.equal((await storage.loadBackup(backup.id)).accounts[0].name, 'كاش', 'it holds the data that was read');
  unhook();
  store.dispose();
  await storage.whenIdle();
});

test('quota_exceeded maps to the Arabic quota error; revoked to the read-only error; nothing is half-recorded', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = smallState();
  fake.failNext('set', 'quota_exceeded', { match: 'lists/data/tx-2026-12' });
  const err = await s.save(state).catch((e) => e);
  assert.equal(err.message, DB_MESSAGES.quota);
  assert.equal(err.quota, true);
  assert.equal(fake.exists(PROFILE), false, 'no profile after a failed doc');
  fake.clearWrites();
  await s.save(state);
  assert.deepEqual(writtenPaths(fake), ['set data:tx-2026-12', 'set profile'], 'the retry writes only what is missing');

  fake.failNext('set', 'revoked', { match: 'profile' });
  const err2 = await s.save({ ...state, meta: { ...state.meta, updatedAt: 'later' } }).catch((e) => e);
  assert.equal(err2.message, DB_MESSAGES.readOnly);
  assert.equal(err2.readOnly, true);
});

// ---------------------------------------------------------------------------
// external saves
// ---------------------------------------------------------------------------

test('an external save from another device fires onExternalSave once (debounced); own saves do not', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  const a = await open(fake);
  const b = await openOn(other, 'devB', '2027-01-01T00:00:00Z');
  const state = smallState();
  await a.save(state);
  await a.load();
  const events = [];
  const off = a.onExternalSave((m) => events.push(m));
  await sleep(60);
  assert.deepEqual(events, [], 'the initial delivery is the baseline');

  await a.save({ ...state, meta: { ...state.meta, updatedAt: 'own' } });
  await sleep(80);
  assert.deepEqual(events, [], 'an own save is not external');

  await b.load();
  const at = await b.save({ ...state, meta: { ...state.meta, updatedAt: 'theirs' } });
  await b.save({ ...state, meta: { ...state.meta, updatedAt: 'theirs2' } }); // a quick second save: one event
  await sleep(100);
  assert.equal(events.length, 1);
  assert.equal(events[0].savedAt, await a.lastSavedAt());
  assert.ok(events[0].savedAt > at);
  assert.equal(fake.stats.snapshots, 1, 'exactly one listener');

  await b.clear(); // a deletion is an external change too
  await sleep(80);
  assert.equal(events.length, 2);
  assert.equal(events[1].savedAt, null);

  off();
  assert.equal(fake.stats.snapshots, 0);
  await b.save(state);
  await sleep(60);
  assert.equal(events.length, 2);
});

test('F-14: late echoes of own saves and of older versions never raise an external save', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  fake.setDeliveryDelay(80); // this device's listener hears every confirmed change late
  const a = await open(fake);
  const b = await openOn(other, 'devB', '2027-01-01T00:00:00Z');
  const state = smallState();
  await a.save(state);
  await a.load();
  const events = [];
  const off = a.onExternalSave((m) => events.push(m));
  await sleep(120);
  await a.save({ ...state, meta: { ...state.meta, updatedAt: 'one' } });
  await a.save({ ...state, meta: { ...state.meta, updatedAt: 'two' } });
  await sleep(150);
  assert.deepEqual(events, [], 'own echoes arrive after the next own save');

  await b.load();
  await b.save({ ...state, meta: { ...state.meta, updatedAt: 'b1' } });
  await sleep(40); // longer than the debounce: b1's echo would fire before b2's echo arrives
  await b.save({ ...state, meta: { ...state.meta, updatedAt: 'b2' } });
  await a.load(); // the newest version, before its echoes arrive
  await sleep(200);
  assert.deepEqual(events, [], 'echoes of versions already loaded (or older) are not external');
  off();
});

test('one shared profile listener serves every subscriber', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  const a = await open(fake);
  const state = smallState();
  await a.save(state);
  await a.load();
  const e1 = [];
  const e2 = [];
  const off1 = a.onExternalSave((m) => e1.push(m));
  const off2 = a.onExternalSave((m) => e2.push(m));
  assert.equal(fake.stats.snapshots, 1);
  await sleep(40);
  const b = await openOn(other, 'devB', '2027-01-01T00:00:00Z');
  await b.load();
  await b.save({ ...state, goals: [{ id: 'g', name: 'x' }] });
  await sleep(80);
  assert.equal(e1.length, 1);
  assert.equal(e2.length, 1);
  off1();
  assert.equal(fake.stats.snapshots, 1);
  off2();
  assert.equal(fake.stats.snapshots, 0);
});

test('registering onExternalSave before any load treats the first delivery as the baseline', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  const s = await open(fake, { deviceId: 'devB' });
  const events = [];
  const off = s.onExternalSave((m) => events.push(m));
  await sleep(60);
  assert.deepEqual(events, []);
  off();
});

test('the adapter never writes from load or from snapshot callbacks', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  for (let i = 0; i < 3; i += 1) fake.seed(`${DATA}accounts.orphan${i}-1`, { part: 'accounts', items: [], savedAt: '2026-01-01T00:00:00.000Z' });
  const s = await open(fake, { deviceId: 'devB' });
  fake.clearWrites();
  await s.load();
  await s.lastSavedAt();
  const off = s.onExternalSave(() => {});
  await sleep(60);
  off();
  assert.equal(fake.writes.length, 0);
});

// ---------------------------------------------------------------------------
// backups
// ---------------------------------------------------------------------------

test('backups: save/list/load/delete with chunking, meta-only listing, day kept', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const demo = buildDemoState();
  const state = { ...demo, copies: [demo, demo, demo] };
  const id = await s.saveBackup(state, 'auto', { day: '2026-12-09' });
  assert.ok(Object.keys(fake.dump(BACKUPS)).length > 2, 'several chunks');
  for (const w of fake.writes) assert.ok(w.bytes <= 200000 + 300, `${w.path} ${w.bytes}`);
  const list = await s.listBackups();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, id);
  assert.equal(list[0].reason, 'auto');
  assert.equal(list[0].day, '2026-12-09');
  assert.equal(list[0].size, JSON.stringify(state).length);
  assert.equal('chunks' in list[0], false);
  assert.deepEqual(await s.loadBackup(id), state);
  assert.equal(await s.loadRawBackup(id), JSON.stringify(state));
  assert.equal(await s.loadBackup('nope'), null);
  assert.equal(await s.loadRawBackup('nope'), null);
  assert.equal(await s.loadBackup('bad/id'), null);
  await s.deleteBackup(id);
  assert.deepEqual(await s.listBackups(), []);
  assert.deepEqual(Object.keys(fake.dump(BACKUPS)), []);
  await s.deleteBackup(id); // idempotent
});

test('backup quotas per reason: auto 2, before-replace 2, other 3; the oldest go with their chunks', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = smallState();
  const ids = [];
  for (let i = 0; i < 4; i += 1) ids.push(await s.saveBackup({ ...state, n: i }, 'auto'));
  const keep = await s.saveBackup(state, 'before-replace');
  let list = await s.listBackups();
  assert.deepEqual(list.filter((b) => b.reason === 'auto').map((b) => b.id), [ids[3], ids[2]]);
  assert.ok(list.some((b) => b.id === keep));
  assert.equal(fake.exists(`${BACKUPS}${ids[0]}`), false);
  assert.equal(fake.exists(`${BACKUPS}${ids[0]}.0`), false);
  for (let i = 0; i < 5; i += 1) await s.saveBackup(state, `custom-${i % 2}`);
  list = await s.listBackups();
  assert.equal(list.filter((b) => b.reason.startsWith('custom')).length, 3);
  assert.equal(list.filter((b) => b.reason === 'auto').length, 2, 'other reasons do not evict autos');
  for (const reason of ['before-reset', 'corrupt', 'before-claude']) {
    for (let i = 0; i < 3; i += 1) await s.saveBackup(state, reason);
    assert.equal((await s.listBackups()).filter((b) => b.reason === reason).length, 2);
  }
  assert.equal((await s.listBackups()).filter((b) => b.reason.startsWith('custom')).length, 3, 'before-claude has its own quota');
  assert.ok((await s.listBackups()).every((b, i, arr) => i === 0 || arr[i - 1].createdAt >= b.createdAt), 'newest first');
});

test('raw backups keep text verbatim, even when it is not JSON, across several chunks', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const raw = `{"broken": "${'نص تالف "مقتبس" \\ \n'.repeat(30000)}`;
  const id = await s.saveRawBackup(raw, 'corrupt');
  assert.ok(Object.keys(fake.dump(BACKUPS)).length > 3);
  assert.equal(await s.loadRawBackup(id), raw);
  assert.equal(await s.loadBackup(id), null, 'not valid JSON');
  assert.equal((await s.listBackups())[0].size, raw.length);
});

test('F-13: a failed backup leaves nothing behind; leftovers of a failed cleanup are collected later', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const big = { blob: 'x'.repeat(450000) }; // three chunks
  const unhook = fake.hook(({ op, path }) => { if (op === 'set' && /\.1$/.test(path)) throw { code: 'unavailable', message: 'x' }; });
  const err = await s.saveBackup(big, 'auto').catch((e) => e);
  unhook();
  assert.equal(err.transient, true);
  assert.deepEqual(await s.listBackups(), []);
  assert.deepEqual(Object.keys(fake.dump(BACKUPS)), [], 'chunks and marker removed');

  // the connection drops while the backup is written: the cleanup fails too
  const unhook2 = fake.hook(({ op, path }) => {
    if (op === 'set' && /\.1$/.test(path)) { fake.setOffline(true); throw { code: 'unavailable', message: 'x' }; }
  });
  await assert.rejects(s.saveBackup(big, 'auto'));
  unhook2();
  fake.setOffline(false);
  assert.equal(Object.keys(fake.dump(BACKUPS)).length, 2, 'the unlisted marker and the first chunk');
  assert.deepEqual(await s.listBackups(), []);
  fake.seed(`${BACKUPS}bdel1`, { kind: 'pending', deleting: true, createdAt: '2026-12-10T00:00:00.000Z', chunks: 1 });
  fake.seed(`${BACKUPS}bdel1.0`, { kind: 'chunk', part: 0, text: 'x' });
  // a day later, the first backup of a session removes unfinished ones; a stopped deletion goes at once
  const later = await open(fake, { now: clockFrom(Date.parse('2026-12-11T00:00:00Z')) });
  const id = await later.saveBackup({ ok: true }, 'auto');
  assert.deepEqual(Object.keys(fake.dump(BACKUPS)).map((p) => p.slice(BACKUPS.length)).sort(), [id, `${id}.0`].sort());
});

test('F-13: pruning that fails never fails the backup it follows', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const ids = [await s.saveBackup({ n: 1 }, 'auto'), await s.saveBackup({ n: 2 }, 'auto')];
  fake.failNext('set', 'unavailable', { match: ids[0] }); // the deleting marker of the oldest auto backup
  const third = await s.saveBackup({ n: 3 }, 'auto');
  assert.equal(typeof third, 'string');
  assert.equal((await s.listBackups()).length, 3, 'the prune did not happen');
  await s.saveBackup({ n: 4 }, 'auto');
  assert.equal((await s.listBackups()).length, 2);
});

test('F-13: quota relief evicts the oldest auto backup for a backup or a save, never the last backup for a save', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const a1 = await s.saveBackup({ n: 1 }, 'auto');
  const a2 = await s.saveBackup({ n: 2 }, 'auto');
  fake.failNext('set', 'quota_exceeded', { match: 'lists/backups/' });
  const r = await s.saveBackup({ n: 3 }, 'before-replace');
  assert.deepEqual((await s.listBackups()).map((b) => b.id).sort(), [a2, r].sort());
  assert.equal(fake.exists(`${BACKUPS}${a1}`), false);
  fake.failNext('set', 'quota_exceeded', { match: 'lists/data/' });
  await s.save(smallState());
  assert.deepEqual((await s.listBackups()).map((b) => b.id), [r], 'the auto backup made room');
  fake.failNext('set', 'quota_exceeded', { match: 'lists/data/' });
  const err = await s.save({ ...smallState(), goals: [{ id: 'g', name: 'x' }] }).catch((e) => e);
  assert.equal(err.quota, true, 'the last backup is kept: the quota error surfaces');
  assert.deepEqual((await s.listBackups()).map((b) => b.id), [r]);
});

test('F-13 through createStore: on a full db the import safety backup and the import still save', async () => {
  const fake = createFakeDb();
  const storage = await open(fake);
  const store = createStore({ storage, env: storeEnv('q'), saveDelayMs: 5 });
  await store.init(); // first run: the daily auto backup is taken
  store.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', openingBalance: egp(500), openingDate: '2026-01-01' } });
  assert.equal(await store.flush(), true);
  await storage.saveBackup(store.getState(), 'auto', { day: '2026-12-08' });
  fake.failNext('set', 'quota_exceeded', { match: 'lists/backups/' });
  const demo = buildDemoState();
  store.dispatch({ type: 'state/replace', state: demo });
  assert.equal(await store.flush(), true);
  const list = await storage.listBackups();
  assert.equal(list.filter((b) => b.reason === 'before-replace').length, 1);
  assert.equal(list.filter((b) => b.reason === 'auto').length, 1, 'one auto backup made room');
  const loaded = await (await open(fake, { deviceId: 'devB' })).load();
  assert.equal(loaded.transactions.length, demo.transactions.length);
  store.dispose();
});

// ---------------------------------------------------------------------------
// clear
// ---------------------------------------------------------------------------

test('clear() removes everything the adapter stores for this uid (format-1 leftovers too), nothing else', async () => {
  const fake = createFakeDb();
  const mine = await open(fake);
  const theirs = await openDbStorage({ db: fake.db, uid: 'user2', deviceId: 'devC', now: clockFrom(), ...FAST });
  const state = smallState();
  await mine.save(state);
  await mine.saveBackup(state, 'auto');
  await theirs.save(state);
  await theirs.saveBackup(state, 'auto');
  fake.seed(`${P}/accounts`, { items: [], savedAt: 'x' });
  fake.seed(`${P}/lists/tx/2026-12`, { month: '2026-12', items: [] });
  fake.seed(`${P}/summary`, { updatedAt: 'x' }); // the summary and the inbox are not the adapter's
  fake.seed(`${P}/lists/inbox/r1`, { status: 'pending' });
  await mine.clear();
  assert.deepEqual(Object.keys(fake.dump(`${P}/`)).sort(), [`${P}/lists/inbox/r1`, `${P}/summary`]);
  assert.ok(Object.keys(fake.dump('data/users/user2/')).length > 5);
  assert.equal(await mine.load(), null);
  assert.deepEqual(await mine.listBackups(), []);
  assert.equal((await theirs.load()).transactions.length, 4);
  await mine.save(state);
  assert.equal((await mine.load()).transactions.length, 4);
});

// ---------------------------------------------------------------------------
// integration with createStore
// ---------------------------------------------------------------------------

test('createStore on the fake db: init, dispatch, flush, second store loads it, first store notices the external save', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  const storageA = await open(fake, { deviceId: 'devA' });
  const storageB = await openOn(other, 'devB', '2027-02-01T00:00:00Z');

  const storeA = createStore({ storage: storageA, env: storeEnv('a'), saveDelayMs: 10 });
  await storeA.init();
  assert.equal(storeA.status().readOnly, false);
  storeA.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', openingBalance: egp(500), openingDate: '2026-01-01' } });
  const accId = storeA.getState().accounts[0].id;
  storeA.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: egp(25), accountId: accId, categoryId: 'exp_food', date: '2026-12-09', note: 'غدا' } });
  assert.equal(await storeA.flush(), true);
  assert.equal(storeA.status().kind, 'saved');
  assert.equal(storeA.status().error, null);
  assert.ok(storeA.status().lastSavedAt);

  const storeB = createStore({ storage: storageB, env: storeEnv('b'), saveDelayMs: 10 });
  await storeB.init();
  assert.equal(storeB.getState().transactions.length, 1);
  assert.equal(storeB.getState().transactions[0].note, 'غدا');
  assert.equal(storeB.getState().accounts[0].id, accId);

  const seen = [];
  storeA.subscribe((_s, action) => seen.push(action.type));
  storeB.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: egp(40), accountId: accId, categoryId: 'exp_food', date: '2026-12-09', note: 'عشا' } });
  assert.equal(await storeB.flush(), true);
  await sleep(150);
  assert.ok(seen.includes('state/external'), `A should have adopted the external save, saw ${seen}`);
  assert.equal(storeA.getState().transactions.length, 2);
  assert.equal(storeA.status().stale, false);

  // A's own save afterwards works and writes only the changed month and the profile
  fake.clearWrites();
  storeA.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: egp(5), accountId: accId, categoryId: 'exp_food', date: '2026-12-09', note: 'قهوة' } });
  assert.equal(await storeA.flush(), true);
  assert.deepEqual(writtenPaths(fake).filter((p) => !p.includes('snapshots')), ['set data:tx-2026-12', 'set profile']);
  storeA.dispose();
  storeB.dispose();
});

test('createStore: a failed db load (offline) goes read-only and never writes', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  fake.clearWrites();
  const storage = await open(fake, { deviceId: 'devB' });
  fake.setOffline(true);
  const store = createStore({ storage, env: storeEnv('x'), saveDelayMs: 5, loadRetryDelayMs: 1 });
  await store.init();
  assert.equal(store.status().readOnly, true);
  fake.setOffline(false);
  await sleep(30);
  assert.equal(fake.writes.length, 0);
  store.dispose();
});
