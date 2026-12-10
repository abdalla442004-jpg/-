// Upgrade from the published build (2026-12-09, data schema 1) to the current one, on the Claude db.
// The old adapter is a frozen copy (tests/fixtures/published-v1/dbstorage.js); state-v1.json was produced by that
// build's own demo data and reducer (several accounts, 356 transactions, holdings incl. one in unit 'egp', debts,
// goals, two zakat years and a payment, a month budget, changed settings).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFakeDb } from './_fakedb.js';
import { openDbStorage as openOldDbStorage } from '../fixtures/published-v1/dbstorage.js';
import { openDbStorage, PROFILE_FORMAT } from '../../src/data/dbstorage.js';
import { createStore } from '../../src/state/store.js';
import { migrate, validateState } from '../../src/core/schema.js';
import { SCHEMA_VERSION } from '../../src/core/constants.js';
import { makeSeqUid } from '../../src/core/ids.js';

const V1 = JSON.parse(readFileSync(new URL('../fixtures/published-v1/state-v1.json', import.meta.url), 'utf8'));
const UID = 'user1';
const P = `data/users/${UID}`;
const PROFILE = `${P}/profile`;
const DATA = `${P}/lists/data/`;
const TODAY = '2026-12-09';
const FAST = { retryDelayMs: 5, debounceMs: 20, settleMs: 0 };
const COLLECTIONS = ['accounts', 'categories', 'holdings', 'recurring', 'goals', 'debts', 'zakatRecords'];

function clockFrom(iso) {
  let t = Date.parse(iso);
  return () => { t += 1000; return new Date(t).toISOString(); };
}

const openOld = (fake, deviceId = 'oldTab', start = '2026-12-09T07:00:00.000Z') => openOldDbStorage({
  db: fake.db, uid: UID, deviceId, now: clockFrom(start), ...FAST,
});
const openNew = (fake, deviceId = 'newApp', start = '2026-12-09T08:00:00.000Z') => openDbStorage({
  db: fake.db, uid: UID, deviceId, now: clockFrom(start), ...FAST,
});
const storeOn = (storage, seed = 'up', saveDelayMs = 5) => createStore({
  storage, env: { uid: makeSeqUid(seed), now: () => '2026-12-09T09:00:00.000Z', today: () => TODAY }, saveDelayMs,
});

const plain = (v) => JSON.parse(JSON.stringify(v));
const byId = (list) => Object.fromEntries((list || []).map((x) => [x.id, x]));
/** The state with its lists keyed by id (the adapter groups transactions by month; order is not data). */
const keyed = (s) => {
  const out = plain(s);
  for (const k of [...COLLECTIONS, 'transactions']) out[k] = byId(out[k]);
  out.snapshots = Object.fromEntries((out.snapshots || []).map((x) => [x.month, x]));
  return out;
};
const profileOf = (fake) => fake.dump(PROFILE)[PROFILE];

/** The data as the published build left it: one save and its daily backup. */
async function publishedData() {
  const fake = createFakeDb();
  const old = await openOld(fake);
  assert.equal(await old.load(), null);
  await old.save(V1);
  await old.saveBackup(V1, 'auto', { day: TODAY });
  return { fake, old };
}

test('the fixture is what the published build stores: schema 1, no currency fields, valid', () => {
  assert.equal(V1.schemaVersion, 1);
  assert.ok(V1.accounts.length >= 5 && V1.transactions.length >= 200 && V1.holdings.length >= 4);
  assert.ok(V1.debts.length && V1.goals.length && V1.zakatRecords.length === 2 && V1.recurring.length);
  assert.ok(V1.accounts.every((a) => a.currency === undefined));
  assert.ok(V1.holdings.some((h) => h.unit === 'egp'));
  assert.equal(V1.settings.digits, 'arab');
});

test('upgrade: the current adapter loads the published data exactly; the old backup lists and loads', async () => {
  const { fake } = await publishedData();
  fake.clearWrites();
  const cur = await openNew(fake);
  const loaded = await cur.load();
  assert.deepEqual(keyed(loaded), keyed(V1), 'nothing added, changed or lost by the adapter');
  const backups = await cur.listBackups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].reason, 'auto');
  assert.equal(backups[0].day, TODAY);
  assert.deepEqual(keyed(await cur.loadBackup(backups[0].id)), keyed(V1));
  assert.equal(fake.writes.length, 0, 'reading the old data writes nothing');
});

test('upgrade through the store: migrated to the current schema, every amount and account in EGP, nothing lost', async () => {
  const { fake } = await publishedData();
  const store = storeOn(await openNew(fake));
  await store.init();
  const st = store.status();
  assert.equal(st.readOnly, false, 'the upgraded app can save');
  assert.equal(st.stale, false);
  assert.equal(st.warning || null, null, 'no repair or maintenance notice for valid old data');
  const s = store.getState();
  assert.equal(s.schemaVersion, SCHEMA_VERSION);
  assert.equal(s.settings.currency, 'EGP');
  for (const k of ['digits', 'theme', 'hideAmounts', 'emergencyMonths', 'zakatJewelry', 'hawlStartDate', 'nisabBasis']) {
    assert.deepEqual(s.settings[k], V1.settings[k], `setting ${k} kept`);
  }
  // the published data has no gold nisab karat: it opens with the default, 85 g of 21K gold (no schema bump)
  assert.equal('nisabGoldKarat' in V1.settings, false);
  assert.equal(s.settings.nisabGoldKarat, 21);
  for (const a of s.accounts) assert.equal(a.currency, 'EGP', a.name);
  for (const h of s.holdings) assert.equal(h.currency, 'EGP', h.name);
  for (const k of ['debts', 'goals', 'zakatRecords']) for (const x of s[k]) assert.equal(x.currency, 'EGP', `${k} ${x.id}`);
  assert.equal(s.holdings.find((h) => h.name === 'وديعة ادخار إسلامية').unit, 'money', "unit 'egp' becomes 'money'");

  // the same as the current migrate() of the stored data (the start-up may only refresh this month's snapshot)
  const expected = keyed(migrate(plain(V1)));
  const got = keyed(s);
  for (const k of [...COLLECTIONS, 'transactions', 'budgets', 'settings']) assert.deepEqual(got[k], expected[k], k);
  assert.deepEqual(Object.keys(got.snapshots).filter((m) => m < '2026-12'), Object.keys(expected.snapshots).filter((m) => m < '2026-12'));
  for (const m of Object.keys(expected.snapshots).filter((x) => x < '2026-12')) assert.deepEqual(got.snapshots[m], expected.snapshots[m], m);
  // amounts in minor units, untouched
  for (const t of V1.transactions) {
    const now = got.transactions[t.id];
    assert.ok(now, `transaction ${t.id} kept`);
    for (const f of ['type', 'amount', 'date', 'accountId', 'toAccountId', 'categoryId', 'holdingId', 'debtId', 'note']) {
      assert.deepEqual(now[f], t[f], `${t.id}.${f}`);
    }
  }
  assert.equal(validateState(s).errors.filter((e) => !e.ledger).length, 0);
  store.dispose();
});

test('upgrade: the first save writes a valid current profile; a second load round-trips exactly', async () => {
  const { fake } = await publishedData();
  const oldProfile = profileOf(fake);
  const store = storeOn(await openNew(fake));
  await store.init();
  store.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 4500, accountId: V1.accounts[0].id, categoryId: 'exp_food', date: TODAY, note: 'أول معاملة بعد التحديث' } });
  assert.equal(await store.flush(), true);
  const profile = profileOf(fake);
  assert.equal(profile.app, 'mizan');
  assert.equal(profile.format, PROFILE_FORMAT);
  assert.equal(profile.schemaVersion, SCHEMA_VERSION);
  assert.equal(profile.writer, 'newApp');
  assert.equal(profile.parent, `${oldProfile.savedAt}|${oldProfile.session}`, 'the new save names the old one as its parent');
  assert.equal(profile.settings.currency, 'EGP');
  for (const id of Object.values(profile.docs)) assert.ok(fake.exists(`${DATA}${id}`), `referenced doc ${id} exists`);

  const again = await (await openNew(fake, 'secondDevice', '2026-12-09T10:00:00.000Z')).load();
  assert.deepEqual(keyed(again), keyed(store.getState()));
  assert.equal(validateState(again).errors.filter((e) => !e.ledger).length, 0);
  store.dispose();

  // and the store of a second device starts from it without any notice or change
  const other = storeOn(await openNew(fake, 'thirdDevice', '2026-12-09T11:00:00.000Z'), 'other');
  await other.init();
  assert.equal(other.status().readOnly, false);
  assert.deepEqual(keyed(other.getState()).transactions, keyed(again).transactions);
  other.dispose();
});

test('an old tab left open after the upgrade can never overwrite it (conflict), and its data stays intact', async () => {
  const { fake, old } = await publishedData(); // `old` is the tab of the published build, still open
  const store = storeOn(await openNew(fake));
  await store.init();
  store.dispatch({ type: 'settings/update', patch: { theme: 'light' } });
  assert.equal(await store.flush(), true);
  const upgraded = profileOf(fake);
  assert.equal(upgraded.schemaVersion, SCHEMA_VERSION);

  // the old tab saves a change of its own on top of what it loaded
  const edited = plain(V1);
  edited.transactions = edited.transactions.slice(1);
  await assert.rejects(old.save(edited), (e) => e.conflict === true);
  assert.deepEqual(profileOf(fake), upgraded, 'the upgraded profile is untouched');
  const reread = await (await openNew(fake, 'check', '2026-12-09T12:00:00.000Z')).load();
  assert.equal(reread.settings.theme, 'light');
  assert.equal(reread.transactions.length, store.getState().transactions.length);
  store.dispose();
});

test('the other way round: when the old tab saves first, the upgraded app gets a conflict and overwrites nothing', async () => {
  const { fake, old } = await publishedData();
  const storage = await openNew(fake);
  const store = storeOn(storage, 'up', 60000); // loaded, not saved yet (its start-up refresh waits for the save delay)
  await store.init(); // the published data is its baseline
  const edited = plain(V1);
  edited.settings.theme = 'auto';
  await old.save(edited); // the old tab, still on its own baseline, saves first: allowed
  const oldSave = profileOf(fake);
  assert.equal(oldSave.schemaVersion, 1);

  // straight through the adapter: a conflict
  const mine = plain(store.getState());
  mine.settings.theme = 'light';
  await assert.rejects(storage.save(mine), (e) => e.conflict === true);
  assert.deepEqual(profileOf(fake), oldSave);

  // through the store: nothing is saved, the store is stale (it asks for a reload) and refuses further changes
  assert.equal(await store.flush(), false);
  assert.equal(store.status().stale, true);
  assert.throws(() => store.dispatch({ type: 'settings/update', patch: { theme: 'light' } }), (e) => e.field === 'stale');
  assert.deepEqual(profileOf(fake), oldSave, 'the old tab\'s save is kept');
  store.dispose();

  // after a reload, the upgraded app picks up the old tab's data (schema 1) and migrates it again
  const fresh = storeOn(await openNew(fake, 'reloaded', '2026-12-09T12:00:00.000Z'), 'fresh');
  await fresh.init();
  assert.equal(fresh.getState().settings.theme, 'auto');
  assert.equal(fresh.getState().schemaVersion, SCHEMA_VERSION);
  assert.ok(fresh.getState().accounts.every((a) => a.currency === 'EGP'));
  fresh.dispose();
});
