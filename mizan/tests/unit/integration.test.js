import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startClaudeIntegration, appliedMessage } from '../../src/claude/integration.js';
import { createFakeDb } from './_fakedb.js';
import { buildClaudeSummary } from '../../src/claude/summary.js';
import { saveFile } from '../../src/ui/files.js';

const UID = 'u1';
const TODAY = '2026-12-09';
const INBOX = `data/users/${UID}/lists/inbox`;
const SUMMARY = `data/users/${UID}/summary`;
const wait = (ms = 20) => new Promise((r) => { setTimeout(r, ms); });

/** A minimal fake store: state object, dispatch log, subscribers, status listeners and an undo counter. */
function fakeStore({ readOnly = false, stale = false } = {}) {
  const subs = new Set();
  const statusSubs = new Set();
  const store = {
    state: { n: 0 }, dispatched: [], undone: 0, flags: { readOnly, stale, kind: 'saved' },
    getState() { return store.state; },
    dispatch(action) {
      if (action.type === 'bad') { const e = new Error('رفض'); e.name = 'ValidationError'; throw e; }
      store.dispatched.push(action);
      store.state = { n: store.state.n + 1 };
      for (const f of [...subs]) f(store.state, action);
      return store.state;
    },
    subscribe(f) { subs.add(f); return () => subs.delete(f); },
    onStatus(f) { statusSubs.add(f); return () => statusSubs.delete(f); },
    status() { return { ...store.flags }; },
    setFlags(p) { Object.assign(store.flags, p); for (const f of [...statusSubs]) f(store.status()); },
    undo() { store.undone += 1; return true; },
  };
  return store;
}

const opts = { debounceMs: 15, minIntervalMs: 250 };
const derived = () => ({});
// A test double for the summary module is not possible with ES imports, so the real summary is written;
// it carries `today`, so a changing `today` makes it change.

function setup(storeOpts, extra = {}) {
  const fake = createFakeDb();
  const store = fakeStore(storeOpts);
  const toasts = [];
  let day = TODAY;
  const integ = startClaudeIntegration({
    store, db: fake.db, uid: UID, getDerivedFor: derived, today: () => day,
    toast: (m, o) => toasts.push({ m, o }), ...opts, ...extra,
  });
  return { fake, store, toasts, integ, setDay: (d) => { day = d; } };
}

test('no db or no uid: a no-op with the same shape', async () => {
  const a = startClaudeIntegration({ store: fakeStore(), db: null, uid: 'x' });
  assert.equal(typeof a.stop, 'function');
  assert.equal(a.summaryStatus().state, 'off');
  a.stop();
  const b = startClaudeIntegration({ store: fakeStore(), db: createFakeDb().db, uid: '' });
  assert.equal(b.summaryStatus().writes, 0);
});

test('summary is written once at start, then only when it changed, never twice within the interval', async () => {
  const { fake, store, integ, setDay } = setup();
  await wait(60);
  assert.equal(fake.dump(SUMMARY)[SUMMARY].today, TODAY);
  assert.equal(integ.summaryStatus().writes, 1);
  // a state change with an identical summary does not write
  store.dispatch({ type: 'tx/add' });
  await wait(120);
  assert.equal(integ.summaryStatus().writes, 1);
  // the summary changes: written, but only after the minimum interval since the last attempt
  setDay('2026-12-10');
  const t0 = Date.now();
  store.dispatch({ type: 'tx/add' });
  await wait(25);
  assert.equal(integ.summaryStatus().writes, 1, 'still inside the minimum interval');
  await wait(400);
  assert.equal(integ.summaryStatus().writes, 2);
  assert.ok(Date.now() - t0 >= 25);
  assert.equal(fake.dump(SUMMARY)[SUMMARY].today, '2026-12-10');
  integ.stop();
});

test('an unchanged stored summary is not rewritten after a reload', async () => {
  const fake = createFakeDb();
  const store = fakeStore();
  fake.seed(SUMMARY, buildClaudeSummary(store.getState(), derived(store.getState(), TODAY), TODAY));
  const integ = startClaudeIntegration({ store, db: fake.db, uid: UID, getDerivedFor: derived, today: () => TODAY, ...opts });
  await wait(60);
  assert.equal(integ.summaryStatus().writes, 0);
  assert.equal(fake.writes.length, 0);
  integ.stop();
});

test('bursts of changes are debounced into one write', async () => {
  const { fake, store, integ, setDay } = setup();
  await wait(60);
  fake.clearWrites();
  setDay('2026-12-11');
  for (let i = 0; i < 6; i += 1) { store.dispatch({ type: 'tx/add' }); await wait(3); }
  await wait(500);
  assert.equal(fake.writes.filter((w) => w.path === SUMMARY).length, 1);
  integ.stop();
});

test('skipped while the store is read-only or stale, written once it is writable again', async () => {
  const { fake, store, integ } = setup({ readOnly: true });
  await wait(60);
  assert.equal(integ.summaryStatus().writes, 0);
  assert.equal(integ.summaryStatus().state, 'skipped');
  assert.equal(fake.exists(SUMMARY), false);
  store.setFlags({ readOnly: false });
  await wait(80);
  assert.equal(integ.summaryStatus().writes, 1);
  assert.equal(fake.exists(SUMMARY), true);
  integ.stop();
  const s2 = setup({ stale: true });
  await wait(60);
  assert.equal(s2.integ.summaryStatus().writes, 0);
  s2.integ.stop();
});

test('write errors are swallowed and remembered', async () => {
  const fake = createFakeDb();
  fake.failNext('set', 'unavailable', { times: 1 });
  const store = fakeStore();
  const integ = startClaudeIntegration({ store, db: fake.db, uid: UID, getDerivedFor: derived, today: () => TODAY, ...opts });
  await wait(60);
  const st = integ.summaryStatus();
  assert.equal(st.state, 'error');
  assert.equal(st.writes, 0);
  assert.match(st.lastError.message, /ملخص/);
  assert.equal(st.lastError.code, 'unavailable');
  assert.equal(await integ.flush(), true, 'flush retries and succeeds');
  assert.equal(integ.summaryStatus().lastError, null);
  integ.stop();
});

test('inbox items are applied, toasted with an undo that undoes once per action, and rejected ones are reported', async () => {
  const { fake, store, toasts, integ } = setup();
  fake.seed(`${INBOX}/a1`, { id: 'a1', createdAt: '2026-12-09T10:00:00.000Z', status: 'pending', note: '', action: { type: 'tx/add', payload: {} } });
  fake.seed(`${INBOX}/a2`, { id: 'a2', createdAt: '2026-12-09T10:00:01.000Z', status: 'pending', note: '', action: { type: 'tx/add', payload: {} } });
  fake.remoteSet(`${INBOX}/a3`, { id: 'a3', createdAt: '2026-12-09T10:00:02.000Z', status: 'pending', note: '', action: { type: 'account/delete', payload: {} } });
  await wait(100);
  assert.equal(store.dispatched.length, 2);
  assert.equal(fake.dump(`${INBOX}/a1`)[`${INBOX}/a1`].status, 'applied');
  assert.equal(fake.dump(`${INBOX}/a3`)[`${INBOX}/a3`].status, 'rejected');
  const ok = toasts.find((t) => t.o && t.o.action);
  assert.ok(ok, 'applied toast has an undo action');
  assert.match(ok.m, /سجّلت/);
  ok.o.action.onClick();
  assert.equal(store.undone, 2);
  assert.ok(toasts.some((t) => t.o && t.o.type === 'warning' && /ننفّذ/.test(t.m)));
  integ.stop();
});

test('stop() stops the inbox and the summary', async () => {
  const { fake, store, integ } = setup();
  await wait(60);
  integ.stop();
  integ.stop();
  fake.clearWrites();
  fake.remoteSet(`${INBOX}/b1`, { id: 'b1', createdAt: '2026-12-09T10:00:00.000Z', status: 'pending', note: '', action: { type: 'tx/add', payload: {} } });
  store.dispatch({ type: 'tx/add' });
  await wait(120);
  assert.equal(store.dispatched.length, 1, 'only the manual dispatch');
  assert.equal(fake.writes.length, 0);
});

test('appliedMessage uses the right Arabic count forms', () => {
  assert.equal(appliedMessage(1), 'سجّلت عملية من Claude');
  assert.equal(appliedMessage(2), 'سجّلت عمليتين من Claude');
  assert.equal(appliedMessage(3), 'سجّلت 3 عمليات من Claude');
  assert.equal(appliedMessage(11), 'سجّلت 11 عملية من Claude');
});

test('saveFile in Claude mode goes through downloads.save and maps errors', async () => {
  const saved = [];
  const downloads = { save: async (f) => { saved.push(f); } };
  assert.deepEqual(await saveFile({ filename: 'a.json', data: '{}' }, { claude: true, downloads }), { ok: true });
  assert.deepEqual(saved, [{ filename: 'a.json', data: '{}' }]);
  const failing = { save: async () => { throw { code: 'quota_exceeded' }; } };
  const bad = await saveFile({ filename: 'a.json', data: '{}' }, { claude: true, downloads: failing });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /مساحة/);
  const none = await saveFile({ filename: 'a.json', data: '{}' }, { claude: true, downloads: null });
  assert.equal(none.ok, false);
  assert.match(none.error, /التنزيل/);
});

test('saveFile validates its input and fails softly outside a browser', async () => {
  assert.equal((await saveFile({})).ok, false);
  assert.equal((await saveFile({ filename: 'a.csv' })).ok, false);
  const res = await saveFile({ filename: 'a.csv', data: 'x', mime: 'text/csv' }, { claude: false });
  assert.equal(res.ok, false); // Node has no document: an Arabic error instead of a throw
  assert.match(res.error, /[\u0600-\u06FF]/);
});
