import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startClaudeIntegration, appliedMessage, rejectedMessage, MSG_UNDO_TOO_LATE, MSG_UNDO_TOO_LATE_CHANGED } from '../../src/claude/integration.js';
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

test('inbox items are applied, toasted with an undo that reverts the batch, and rejected ones are reported', async () => {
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

test('appliedMessage names what happened: deletions are never "recorded"; a mix lists each kind', () => {
  const of = (types) => types.map((action) => ({ action }));
  const rep = (type, n) => Array.from({ length: n }, () => type);
  assert.equal(appliedMessage(of(['tx/add', 'account/add'])), 'سجّلت عمليتين من Claude');
  assert.equal(appliedMessage(of(['tx/delete'])), 'Claude مسح معاملة');
  assert.equal(appliedMessage(of(rep('tx/delete', 2))), 'Claude مسح معاملتين');
  assert.equal(appliedMessage(of(rep('tx/delete', 5))), 'Claude مسح 5 معاملات');
  assert.equal(appliedMessage(of(rep('tx/delete', 20))), 'Claude مسح 20 معاملة');
  assert.equal(appliedMessage(of(['tx/update'])), 'Claude عدّل حاجة واحدة');
  assert.equal(appliedMessage(of(['holding/setPrice', 'budget/set', 'goal/update'])), 'Claude عدّل 3 حاجات');
  assert.equal(appliedMessage(of([...rep('tx/add', 3), ...rep('tx/update', 2), ...rep('tx/delete', 15)])),
    'نفّذت 20 طلب من Claude (ضاف 3، عدّل 2، مسح 15)');
  assert.equal(appliedMessage(of(['tx/add', 'tx/delete'])), 'نفّذت طلبين من Claude (ضاف 1، مسح 1)');
  for (const n of [1, 2, 3, 15]) assert.doesNotMatch(appliedMessage(of(rep('tx/delete', n))), /سجّل/);
});

test('rejectedMessage uses the right count forms and quotes the first reason', () => {
  assert.equal(rejectedMessage([{ error: 'سبب' }]), 'Claude بعت طلب واحد ومقدرناش ننفّذه (سبب)');
  assert.equal(rejectedMessage([{ error: 'سبب' }, {}]), 'Claude بعت طلبين ومقدرناش ننفّذها (سبب)');
  assert.equal(rejectedMessage(Array.from({ length: 4 }, () => ({}))), 'Claude بعت 4 طلبات ومقدرناش ننفّذها');
  assert.equal(rejectedMessage(Array.from({ length: 15 }, () => ({}))), 'Claude بعت 15 طلب ومقدرناش ننفّذها');
});

const req = (id, sec, type = 'tx/add') => ({ id, createdAt: `2026-12-09T10:00:0${sec}.000Z`, status: 'pending', note: '', action: { type, payload: {} } });

test('the undo never touches the user\'s own later entry: once anything changed after the batch it warns instead', async () => {
  const { fake, store, toasts, integ } = setup();
  fake.seed(`${INBOX}/a1`, req('a1', 0));
  fake.seed(`${INBOX}/a2`, req('a2', 1));
  await wait(100);
  assert.equal(store.dispatched.length, 2);
  store.dispatch({ type: 'user/own' }); // the user records something before tapping the toast's undo
  const ok = toasts.find((t) => t.o && t.o.action);
  ok.o.action.onClick();
  assert.equal(store.undone, 0, 'nothing was undone');
  const warn = toasts.at(-1);
  assert.equal(warn.o.type, 'warning');
  assert.equal(warn.m, MSG_UNDO_TOO_LATE);
  integ.stop();
});

test('a batch with changes or deletions warns with the backup hint; a batch already superseded gets no undo button', async () => {
  const { fake, store, toasts, integ } = setup();
  fake.seed(`${INBOX}/u1`, req('u1', 0, 'tx/update'));
  await wait(100);
  store.dispatch({ type: 'user/own' });
  toasts.find((t) => t.o && t.o.action).o.action.onClick();
  assert.equal(toasts.at(-1).m, MSG_UNDO_TOO_LATE_CHANGED);
  integ.stop();

  // the user acts while the batch is being saved: the toast comes without an undo
  const s2 = setup();
  s2.store.flush = async () => { s2.store.dispatch({ type: 'user/own' }); return true; };
  s2.fake.seed(`${INBOX}/a1`, req('a1', 0));
  await wait(100);
  const toast = s2.toasts.find((t) => /سجّلت/.test(t.m));
  assert.ok(toast, 'applied toast');
  assert.equal(toast.o.action, undefined);
  s2.integ.stop();
});

test('rejections alone get one warning and no success toast; the device id goes into the claims', async () => {
  const s1 = setup(undefined, { deviceId: 'devX' });
  s1.fake.seed(`${INBOX}/b1`, req('b1', 0, 'account/delete'));
  s1.fake.seed(`${INBOX}/a1`, req('a1', 1));
  await wait(100);
  assert.equal(s1.toasts.filter((t) => t.o.type === 'warning').length, 1);
  assert.match(s1.fake.dump(`${INBOX}/a1`)[`${INBOX}/a1`].appliedBy, /^devX:/);
  s1.integ.stop();

  // without the option, the db adapter's device id (store.storage.deviceId) is used
  const fake = createFakeDb();
  const store = fakeStore();
  store.storage = { deviceId: 'devS' };
  const toasts = [];
  const integ = startClaudeIntegration({ store, db: fake.db, uid: UID, getDerivedFor: derived, today: () => TODAY, toast: (m, o) => toasts.push({ m, o }), ...opts });
  fake.seed(`${INBOX}/b2`, req('b2', 0, 'account/delete'));
  await wait(100);
  assert.deepEqual(toasts.map((t) => t.o.type), ['warning']);
  assert.match(fake.dump(`${INBOX}/b2`)[`${INBOX}/b2`].appliedBy, /^devS:/);
  integ.stop();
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
