import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb } from './_fakedb.js';
import { fixture, egp } from './_helpers.js';
import {
  openDbStorage, splitTransactionsByMonth, chunkMonth, assembleState, splitText, mapDbError, DB_MESSAGES,
} from '../../src/data/dbstorage.js';
import { buildDemoState } from '../../src/data/demo.js';
import { createStore } from '../../src/state/store.js';
import { makeSeqUid } from '../../src/core/ids.js';

const UID = 'user1';
const P = `data/users/${UID}`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const FAST = { retryDelayMs: 5, debounceMs: 20 };

function clockFrom(start = Date.parse('2026-12-09T10:00:00.000Z')) {
  let t = start;
  return () => { t += 1000; return new Date(t).toISOString(); };
}

const open = (fake, extra = {}) => openDbStorage({ db: fake.db, uid: UID, deviceId: 'devA', now: clockFrom(), ...FAST, ...extra });

function smallState() {
  const f = fixture();
  const cash = f.account({ id: 'acc_cash', name: 'كاش', type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' });
  for (const [i, date] of ['2026-11-03', '2026-11-20', '2026-12-01', '2026-12-05'].entries()) {
    f.tx({ id: `tx_${i}`, type: 'expense', amount: egp(10 + i), accountId: cash.id, categoryId: 'exp_food', date });
  }
  return f.state;
}

const writtenPaths = (fake) => fake.writes.map((w) => `${w.op} ${w.path.replace(`${P}/`, '')}`);

// ---------------------------------------------------------------------------
// fake db sanity (the adapter tests rely on it being faithful)
// ---------------------------------------------------------------------------

test('fakedb: path parity, segment grammar, sizes, update semantics', async () => {
  const { db } = createFakeDb();
  assert.throws(() => db.doc('data/users/u'), TypeError);
  assert.throws(() => db.collection('data/users'), TypeError);
  assert.throws(() => db.doc('data/users/bad id/profile'), TypeError);
  db.doc('data/users/u/profile'); // even: a doc
  db.collection('data/users/u/lists/tx'); // odd: a collection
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

test('fakedb: queries order by id, filter, limit; overlapping writes to one doc reject', async () => {
  const { db } = createFakeDb();
  const col = db.collection('c/x/items');
  await col.doc('b').set({ n: 2, kind: 'meta' });
  await col.doc('a').set({ n: 3, kind: 'chunk' });
  await col.doc('c').set({ n: 1, kind: 'meta' });
  assert.deepEqual((await col.get()).docs.map((d) => d.id), ['a', 'b', 'c']);
  assert.deepEqual((await col.where('kind', '==', 'meta').orderBy('n', 'desc').get()).docs.map((d) => d.id), ['b', 'c']);
  assert.equal((await col.limit(1).get()).size, 1);
  assert.throws(() => col.limit(0), TypeError);
  const ref = db.doc('c/x/items/b');
  const results = await Promise.allSettled([ref.set({ n: 9 }), ref.set({ n: 10 })]);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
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
  ];
  const out = splitTransactionsByMonth(txs);
  assert.deepEqual(out.map((m) => m.month), ['2026-11', '2026-12']);
  assert.deepEqual(out[1].items.map((t) => t.id), ['d', 'c', 'a']);
});

test('chunkMonth keeps small months whole and splits big ones in order, ids YYYY-MM, _2, _3', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, date: '2026-12-01', note: 'x'.repeat(100) }));
  const whole = chunkMonth('2026-12', items);
  assert.deepEqual(whole.map((c) => c.id), ['2026-12']);
  const parts = chunkMonth('2026-12', items, { maxBytes: 1000 });
  assert.ok(parts.length > 2);
  assert.deepEqual(parts.map((c) => c.id).slice(0, 3), ['2026-12', '2026-12_2', '2026-12_3']);
  assert.deepEqual(parts.flatMap((c) => c.items).map((t) => t.id), items.map((t) => t.id));
  for (const c of parts) assert.ok(JSON.stringify({ month: c.month, items: c.items }).length <= 1000);
  assert.deepEqual(chunkMonth('2026-12', []), []);
});

test('splitText respects serialized bytes (Arabic, quotes) and never cuts surrogate pairs', () => {
  const text = `{"a":"${'عربي'.repeat(500)}😀"}`.repeat(3);
  const pieces = splitText(text, 400);
  assert.equal(pieces.join(''), text);
  for (const p of pieces) assert.ok(new TextEncoder().encode(JSON.stringify(p)).length <= 400 + 2);
  assert.deepEqual(splitText(''), ['']);
});

test('assembleState merges month docs numerically (_10 after _2) and fills missing entity docs', () => {
  const profile = { schemaVersion: 3, meta: { m: 1 }, settings: { s: 1 }, budgets: { default: {} } };
  const state = assembleState({
    profile,
    entities: { accounts: [{ id: 'a' }] },
    txDocs: [{ id: '2026-12_10', items: [{ id: '3' }] }, { id: '2026-12', items: [{ id: '1' }] }, { id: '2026-12_2', items: [{ id: '2' }] }, { id: '2026-11', items: [{ id: '0' }] }],
  });
  assert.deepEqual(state.transactions.map((t) => t.id), ['0', '1', '2', '3']);
  assert.deepEqual(state.goals, []);
  assert.equal(state.schemaVersion, 3);
});

test('mapDbError maps codes to Arabic messages with flags', () => {
  assert.equal(mapDbError({ code: 'quota_exceeded' }).message, DB_MESSAGES.quota);
  assert.equal(mapDbError({ code: 'quota_exceeded' }).quota, true);
  assert.equal(mapDbError({ code: 'revoked' }).readOnly, true);
  assert.equal(mapDbError({ code: 'not_granted' }).message, DB_MESSAGES.readOnly);
  assert.equal(mapDbError({ code: 'unavailable' }).transient, true);
  assert.equal(mapDbError({ code: 'invalid_argument' }).tooLarge, true);
  assert.match(mapDbError({ code: 'wat' }).message, /[؀-ۿ]/);
});

// ---------------------------------------------------------------------------
// load / save
// ---------------------------------------------------------------------------

test('adapter shape and first run: load() is null, lastSavedAt() is null, nothing is written', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  assert.equal(s.kind, 'claude');
  assert.equal(s.degraded, false);
  assert.equal(s.fallbackReason, null);
  for (const fn of ['load', 'lastSavedAt', 'save', 'saveBackup', 'saveRawBackup', 'listBackups', 'loadBackup', 'loadRawBackup', 'deleteBackup', 'clear', 'requestPersistence', 'onExternalSave']) {
    assert.equal(typeof s[fn], 'function', fn);
  }
  assert.equal(await s.load(), null);
  assert.equal(await s.lastSavedAt(), null);
  assert.equal(await s.requestPersistence(), true);
  assert.equal(fake.writes.length, 0);
});

test('round trip of buildDemoState() is deep equal and lastSavedAt matches the save', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const demo = buildDemoState();
  const at = await s.save(demo);
  assert.equal(typeof at, 'string');
  assert.equal(await s.lastSavedAt(), at);
  const other = await open(fake, { deviceId: 'devB' });
  const loaded = await other.load();
  const expected = { ...demo, transactions: splitTransactionsByMonth(demo.transactions).flatMap((m) => m.items) };
  assert.deepEqual(loaded, expected);
  assert.deepEqual(Object.keys(loaded).sort(), Object.keys(demo).sort());
  // profile layout
  const profile = fake.dump(`${P}/profile`)[`${P}/profile`];
  assert.equal(profile.app, 'mizan');
  assert.equal(profile.format, 1);
  assert.equal(profile.writer, 'devA');
  assert.equal(profile.docs.accounts, at);
  assert.ok(Object.keys(profile.docs).some((k) => k.startsWith('tx:')));
  assert.ok(fake.exists(`${P}/lists/tx/${demo.transactions[0].date.slice(0, 7)}`));
});

test('profile is written last, entity docs before it, saves are sequential', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  await s.save(smallState());
  const last = fake.writes[fake.writes.length - 1];
  assert.equal(last.path, `${P}/profile`);
  assert.equal(fake.writes.filter((w) => w.path === `${P}/profile`).length, 1);
});

test('diff save writes only changed docs; unchanged state writes nothing', async () => {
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
  assert.deepEqual(writtenPaths(fake), ['set lists/tx/2026-12', 'set profile']);

  fake.clearWrites();
  await s.save({ ...next, meta: { ...next.meta, updatedAt: '2026-12-11T00:00:00.000Z' } }); // profile-only change
  assert.deepEqual(writtenPaths(fake), ['set profile']);

  fake.clearWrites();
  await s.save({ ...next, goals: [{ id: 'g1', name: 'هدف' }] });
  assert.deepEqual(writtenPaths(fake), ['set goals', 'set profile']);
});

test('a save after load only writes what changed relative to what was loaded', async () => {
  const fake = createFakeDb();
  const a = await open(fake);
  const state = smallState();
  await a.save(state);
  const b = await open(fake, { deviceId: 'devB' });
  const loaded = await b.load();
  fake.clearWrites();
  await b.save(loaded);
  assert.equal(fake.writes.length, 0);
  await b.save({ ...loaded, transactions: loaded.transactions.slice(0, 2) });
  assert.deepEqual(writtenPaths(fake), ['delete lists/tx/2026-12', 'set profile']);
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
  const ids = Object.keys(fake.dump(`${P}/lists/tx/`)).map((p) => p.split('/').pop());
  assert.ok(ids.length >= 2, `expected a split, got ${ids}`);
  assert.deepEqual(ids.slice().sort(), ['2026-12', ...ids.filter((x) => x !== '2026-12')].sort());
  assert.ok(ids.includes('2026-12_2'));
  const loaded = await (await open(fake, { deviceId: 'devB' })).load();
  const expected = splitTransactionsByMonth(f.state.transactions)[0].items;
  assert.equal(loaded.transactions.length, 2600);
  assert.deepEqual(loaded.transactions, expected);
  for (const w of fake.writes) assert.ok(w.bytes <= 200000 + 300, `${w.path} ${w.bytes}`);
});

test('shrinking a chunked month deletes the surplus docs', async () => {
  const fake = createFakeDb();
  const s = await open(fake, { chunkBytes: 1500 });
  const f = fixture();
  const acc = f.account({ id: 'acc_a', type: 'cash' });
  for (let i = 0; i < 40; i += 1) f.tx({ id: `t${i}`, type: 'expense', amount: 100, accountId: acc.id, categoryId: 'exp_food', date: '2026-12-02', note: 'ملاحظة طويلة نوعا ما '.repeat(2) });
  await s.save(f.state);
  const before = Object.keys(fake.dump(`${P}/lists/tx/`)).length;
  assert.ok(before >= 3);
  await s.save({ ...f.state, transactions: f.state.transactions.slice(0, 2) });
  assert.deepEqual(Object.keys(fake.dump(`${P}/lists/tx/`)), [`${P}/lists/tx/2026-12`]);
  const profile = fake.dump(`${P}/profile`)[`${P}/profile`];
  assert.deepEqual(Object.keys(profile.docs).filter((k) => k.startsWith('tx:')), ['tx:2026-12']);
});

test('deleting all transactions of a month deletes its docs (and emptied entity docs)', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = smallState();
  await s.save(state);
  assert.ok(fake.exists(`${P}/lists/tx/2026-11`));
  fake.clearWrites();
  await s.save({ ...state, transactions: state.transactions.filter((t) => !t.date.startsWith('2026-11')), accounts: [] });
  assert.equal(fake.exists(`${P}/lists/tx/2026-11`), false);
  assert.equal(fake.exists(`${P}/accounts`), false);
  assert.ok(fake.exists(`${P}/lists/tx/2026-12`));
  assert.deepEqual(writtenPaths(fake).sort(), ['delete accounts', 'delete lists/tx/2026-11', 'set profile']);
  const profile = fake.dump(`${P}/profile`)[`${P}/profile`];
  assert.equal(profile.docs['tx:2026-11'], undefined);
  assert.equal(profile.docs.accounts, undefined);
  const loaded = await (await open(fake, { deviceId: 'devB' })).load();
  assert.deepEqual(loaded.accounts, []);
  assert.equal(loaded.transactions.length, 2);
});

test('a save without a baseline (never loaded) deletes docs the profile knows but the state lacks', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  const fresh = await open(fake, { deviceId: 'devB' }); // no load()
  const empty = { ...smallState(), accounts: [], transactions: [] };
  await fresh.save(empty);
  assert.equal(fake.exists(`${P}/lists/tx/2026-12`), false);
  assert.equal(fake.exists(`${P}/accounts`), false);
});

// ---------------------------------------------------------------------------
// consistency, corruption, cache, errors
// ---------------------------------------------------------------------------

test('load retries when a doc is newer than the profile records (another device mid-save), then converges', async () => {
  const fake = createFakeDb();
  const a = await open(fake);
  const state = smallState();
  await a.save(state);
  const profilePath = `${P}/profile`;
  const oldProfile = fake.dump(profilePath)[profilePath];
  // another device wrote accounts but has not written the profile yet
  const accounts = fake.dump(`${P}/accounts`)[`${P}/accounts`];
  fake.remoteSet(`${P}/accounts`, { ...accounts, items: [{ ...accounts.items[0], name: 'جديد' }], savedAt: '2099-01-01T00:00:00.000Z' });
  const b = await open(fake, { deviceId: 'devB', retryDelayMs: 40 });
  const started = Date.now();
  const pending = b.load();
  await sleep(60);
  fake.remoteSet(profilePath, { ...oldProfile, savedAt: '2099-01-01T00:00:00.000Z', docs: { ...oldProfile.docs, accounts: '2099-01-01T00:00:00.000Z' } });
  const loaded = await pending;
  assert.ok(Date.now() - started >= 40, 'waited for the other device');
  assert.equal(loaded.accounts[0].name, 'جديد');
});

test('load gives up retrying after 5 tries and uses what it read', async () => {
  const fake = createFakeDb();
  const a = await open(fake);
  await a.save(smallState());
  const accounts = fake.dump(`${P}/accounts`)[`${P}/accounts`];
  fake.remoteSet(`${P}/accounts`, { ...accounts, savedAt: '2099-01-01T00:00:00.000Z' }); // never reflected in the profile
  const before = fake.stats.gets;
  const loaded = await (await open(fake, { deviceId: 'devB', retryDelayMs: 2 })).load();
  assert.equal(loaded.accounts.length, 1);
  assert.equal(fake.stats.gets - before, 5 * 9, 'five passes of profile + 8 entity gets');
});

test('corrupt doc shape throws { corrupt: true, rawJson }', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  fake.remoteSet(`${P}/accounts`, { items: 'nope', savedAt: 'x' });
  const err = await (await open(fake, { deviceId: 'devB' })).load().catch((e) => e);
  assert.equal(err.corrupt, true);
  assert.equal(JSON.parse(err.rawJson).items, 'nope');
  assert.match(err.message, /[؀-ۿ]/);

  fake.remoteSet(`${P}/profile`, { app: 'other' });
  const err2 = await (await open(fake, { deviceId: 'devB' })).load().catch((e) => e);
  assert.equal(err2.corrupt, true);
  assert.equal(JSON.parse(err2.rawJson).app, 'other');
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

test('fromCache with missing docs the profile lists is transient, never an empty list', async () => {
  const fake = createFakeDb();
  await (await open(fake)).save(smallState());
  fake.remoteDelete(`${P}/lists/tx/2026-12`);
  fake.setFromCache(true);
  const err = await (await open(fake, { deviceId: 'devB', retryDelayMs: 1 })).load().catch((e) => e);
  assert.equal(err.transient, true);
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

test('quota_exceeded maps to the Arabic quota error; revoked to the read-only error; nothing half-recorded', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = smallState();
  fake.failNext('set', 'quota_exceeded', { match: 'lists/tx/2026-12' });
  const err = await s.save(state).catch((e) => e);
  assert.equal(err.message, DB_MESSAGES.quota);
  assert.equal(err.quota, true);
  assert.equal(fake.exists(`${P}/profile`), false, 'profile is not written after a failed doc');
  // retry only writes what is still missing, then the profile
  fake.clearWrites();
  await s.save(state);
  assert.equal(fake.writes.some((w) => w.path.endsWith('/accounts')), false);
  assert.ok(fake.exists(`${P}/profile`));

  fake.failNext('set', 'revoked', { match: 'profile' });
  const err2 = await s.save({ ...state, meta: { ...state.meta, updatedAt: 'later' } }).catch((e) => e);
  assert.equal(err2.message, DB_MESSAGES.readOnly);
  assert.equal(err2.readOnly, true);
});

test('a failed profile write restores the echo baseline (the next save still works)', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = smallState();
  fake.failNext('set', 'unavailable', { match: 'profile' });
  await assert.rejects(s.save(state), (e) => e.transient === true);
  const at = await s.save(state);
  assert.equal(await s.lastSavedAt(), at);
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
// external saves
// ---------------------------------------------------------------------------

test('external save from another device fires onExternalSave once (debounced); own saves do not', async () => {
  const fake = createFakeDb();
  const other = fake.connect();
  const a = await open(fake, { deviceId: 'devA' });
  const b = await openDbStorage({ db: other.db, uid: UID, deviceId: 'devB', now: clockFrom(Date.parse('2027-01-01T00:00:00Z')), ...FAST });
  const state = smallState();
  await a.save(state);
  await a.load();
  const events = [];
  const off = a.onExternalSave((m) => events.push(m));
  await sleep(60);
  assert.deepEqual(events, [], 'the initial delivery is the baseline');

  await a.save({ ...state, meta: { ...state.meta, updatedAt: 'own' } });
  await sleep(80);
  assert.deepEqual(events, [], 'own save is not external');

  await b.load();
  const at = await b.save({ ...state, meta: { ...state.meta, updatedAt: 'theirs' } });
  await b.save({ ...state, meta: { ...state.meta, updatedAt: 'theirs2' } }); // quick second save: debounced into one event
  await sleep(100);
  assert.equal(events.length, 1);
  assert.equal(events[0].savedAt, await a.lastSavedAt());
  assert.ok(events[0].savedAt > at);
  assert.equal(fake.stats.snapshots, 1, 'exactly one listener');

  off();
  assert.equal(fake.stats.snapshots, 0);
  await b.save({ ...state, meta: { ...state.meta, updatedAt: 'after-off' } });
  await sleep(60);
  assert.equal(events.length, 1);
});

test('registering onExternalSave before any load treats the first delivery as baseline', async () => {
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
  const state = { ...demo, copies: [demo, demo, demo] }; // ~370 KB: needs several chunks
  const id = await s.saveBackup(state, 'auto', { day: '2026-12-09' });
  const docs = Object.keys(fake.dump(`${P}/lists/backups/`));
  assert.ok(docs.length > 2, 'the demo backup needs several chunks');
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
  await s.deleteBackup(id);
  assert.deepEqual(await s.listBackups(), []);
  assert.deepEqual(Object.keys(fake.dump(`${P}/lists/backups/`)), []);
  await s.deleteBackup(id); // idempotent
});

test('backup quotas per reason: auto 2, before-replace 2, other 3; oldest go with their chunks', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const state = smallState();
  const ids = [];
  for (let i = 0; i < 4; i += 1) ids.push(await s.saveBackup({ ...state, n: i }, 'auto'));
  const keep = await s.saveBackup(state, 'before-replace');
  let list = await s.listBackups();
  assert.deepEqual(list.filter((b) => b.reason === 'auto').map((b) => b.id), [ids[3], ids[2]]);
  assert.ok(list.some((b) => b.id === keep));
  assert.equal(fake.exists(`${P}/lists/backups/${ids[0]}`), false);
  assert.equal(fake.exists(`${P}/lists/backups/${ids[0]}.0`), false);
  for (let i = 0; i < 5; i += 1) await s.saveBackup(state, `custom-${i % 2}`);
  list = await s.listBackups();
  assert.equal(list.filter((b) => b.reason.startsWith('custom')).length, 3);
  assert.equal(list.filter((b) => b.reason === 'auto').length, 2, 'other reasons do not evict autos');
  for (const reason of ['before-reset', 'corrupt']) {
    for (let i = 0; i < 3; i += 1) await s.saveBackup(state, reason);
    assert.equal((await s.listBackups()).filter((b) => b.reason === reason).length, 2);
  }
  assert.ok((await s.listBackups()).every((b, i, arr) => i === 0 || arr[i - 1].createdAt >= b.createdAt), 'newest first');
});

test('raw backups keep text verbatim, even when it is not JSON, across several chunks', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  const raw = `{"broken": "${'نص تالف "مقتبس" \\ \n'.repeat(30000)}`; // ~1 MB of escapes and Arabic, invalid JSON
  const id = await s.saveRawBackup(raw, 'corrupt');
  assert.ok(Object.keys(fake.dump(`${P}/lists/backups/`)).length > 3);
  assert.equal(await s.loadRawBackup(id), raw);
  assert.equal(await s.loadBackup(id), null, 'not valid JSON');
  assert.equal((await s.listBackups())[0].size, raw.length);
});

test('backup write failure maps to an Arabic error and leaves no listed half-backup', async () => {
  const fake = createFakeDb();
  const s = await open(fake);
  fake.failNext('set', 'quota_exceeded', { match: '/lists/backups/b' });
  const err = await s.saveBackup(smallState(), 'auto').catch((e) => e);
  assert.equal(err.quota, true);
  assert.deepEqual(await s.listBackups(), []);
});

// ---------------------------------------------------------------------------
// clear
// ---------------------------------------------------------------------------

test('clear() removes everything of this uid and nothing of another uid', async () => {
  const fake = createFakeDb();
  const mine = await open(fake);
  const theirs = await openDbStorage({ db: fake.db, uid: 'user2', deviceId: 'devC', now: clockFrom(), ...FAST });
  const state = smallState();
  await mine.save(state);
  await mine.saveBackup(state, 'auto');
  await theirs.save(state);
  await theirs.saveBackup(state, 'auto');
  await mine.clear();
  assert.deepEqual(Object.keys(fake.dump(`${P}/`)), []);
  assert.ok(Object.keys(fake.dump('data/users/user2/')).length > 5);
  assert.equal(await mine.load(), null);
  assert.deepEqual(await mine.listBackups(), []);
  assert.deepEqual((await theirs.load()).transactions.length, 4);
  // a save after clear writes everything again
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
  const storageB = await openDbStorage({ db: other.db, uid: UID, deviceId: 'devB', now: clockFrom(Date.parse('2027-02-01T00:00:00Z')), ...FAST });
  const env = (seed) => ({ uid: makeSeqUid(seed), now: () => '2026-12-09T09:00:00.000Z', today: () => '2026-12-09' });

  const storeA = createStore({ storage: storageA, env: env('a'), saveDelayMs: 10 });
  await storeA.init();
  assert.equal(storeA.status().readOnly, false);
  storeA.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', openingBalance: egp(500), openingDate: '2026-01-01' } });
  const accId = storeA.getState().accounts[0].id;
  storeA.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: egp(25), accountId: accId, categoryId: 'exp_food', date: '2026-12-09', note: 'غدا' } });
  assert.equal(await storeA.flush(), true);
  assert.equal(storeA.status().kind, 'saved');
  assert.equal(storeA.status().error, null);
  assert.ok(storeA.status().lastSavedAt);

  const storeB = createStore({ storage: storageB, env: env('b'), saveDelayMs: 10 });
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

  // A's own save afterwards still works (no stale flag) and writes only the changed month + profile
  fake.clearWrites();
  storeA.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: egp(5), accountId: accId, categoryId: 'exp_food', date: '2026-12-09', note: 'قهوة' } });
  assert.equal(await storeA.flush(), true);
  assert.deepEqual(writtenPaths(fake).filter((p) => !p.includes('snapshots') && !p.includes('meta')), ['set lists/tx/2026-12', 'set profile']);
  storeA.dispose();
  storeB.dispose();
});

test('createStore: a failed db load (offline) goes read-only and never writes', async () => {
  const fake = createFakeDb();
  const seed = await open(fake);
  await seed.save(smallState());
  fake.clearWrites();
  const storage = await open(fake, { deviceId: 'devB' });
  fake.setOffline(true);
  const store = createStore({ storage, env: { uid: makeSeqUid('x'), now: () => '2026-12-09T09:00:00.000Z', today: () => '2026-12-09' }, saveDelayMs: 5, loadRetryDelayMs: 1 });
  await store.init();
  assert.equal(store.status().readOnly, true);
  fake.setOffline(false);
  await sleep(30);
  assert.equal(fake.writes.length, 0);
  store.dispose();
});
