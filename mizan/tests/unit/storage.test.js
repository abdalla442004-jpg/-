import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStorage, createMemoryStorage, MAX_BACKUPS } from '../../src/data/storage.js';
import {
  fileLinkSupported, linkDataFile, unlinkDataFile, linkedFileInfo, ensurePermission, writeLinkedFile, openDataFile,
} from '../../src/data/filelink.js';
import { createFakeIdb, createFakeLocalStorage } from './_fakeidb.js';

const sample = (n = 1) => ({ schemaVersion: 1, marker: n, text: 'ميزان' });
let clock = 0;
const now = () => new Date(Date.UTC(2026, 11, 9, 10, 0, clock++)).toISOString();

async function contract(st, expectedKind) {
  assert.equal(st.kind, expectedKind);
  assert.equal(await st.load(), null, 'empty at first');
  assert.equal(await st.lastSavedAt(), null);
  const savedAt = await st.save(sample(1));
  assert.match(savedAt, /^2026-12-09T/);
  assert.deepEqual(await st.load(), sample(1));
  assert.equal(await st.lastSavedAt(), savedAt);
  await st.save(sample(2));
  assert.deepEqual(await st.load(), sample(2), 'second save replaces the first');

  const id = await st.saveBackup(sample(3), 'قبل الاستعادة');
  const list = await st.listBackups();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, id);
  assert.equal(list[0].reason, 'قبل الاستعادة');
  assert.ok(list[0].size > 10);
  assert.match(list[0].createdAt, /^2026-12-09T/);
  assert.deepEqual(await st.loadBackup(id), sample(3));
  assert.equal(await st.loadBackup('nope'), null);
  await st.deleteBackup(id);
  assert.deepEqual(await st.listBackups(), []);

  // only the newest MAX_BACKUPS are kept, listed newest first
  const ids = [];
  for (let i = 0; i < MAX_BACKUPS + 4; i += 1) ids.push(await st.saveBackup(sample(100 + i), `r${i}`));
  const kept = await st.listBackups();
  assert.equal(kept.length, MAX_BACKUPS);
  assert.deepEqual(kept.map((b) => b.id), ids.slice(4).reverse());
  assert.equal(await st.loadBackup(ids[0]), null, 'oldest were pruned');
  assert.deepEqual(await st.loadBackup(ids[ids.length - 1]), sample(100 + MAX_BACKUPS + 3));

  await st.clear();
  assert.equal(await st.load(), null);
  assert.deepEqual(await st.listBackups(), []);
  st.close();
}

test('memory storage honours the full contract and seeds from initial state', async () => {
  await contract(createMemoryStorage(null, { now }), 'memory');
  const seeded = createMemoryStorage(sample(7), { now });
  assert.deepEqual(await seeded.load(), sample(7));
  assert.equal(await seeded.requestPersistence(), false);
  assert.equal(typeof seeded.onExternalSave(() => {}), 'function');
});

test('localStorage backend honours the full contract and uses the documented keys', async () => {
  const ls = createFakeLocalStorage();
  const st = await openStorage({ idb: null, ls, now });
  assert.equal(st.kind, 'localstorage');
  await st.save(sample(1));
  const id = await st.saveBackup(sample(2), 'x');
  assert.ok(ls.map.has('mizan:state'));
  assert.ok(ls.map.has('mizan:backups'));
  assert.ok(ls.map.has(`mizan:backup:${id}`));
  const rec = JSON.parse(ls.getItem('mizan:state'));
  assert.equal(typeof rec.json, 'string', 'state stored as a JSON string');
  assert.match(rec.savedAt, /^2026/);
  st.close();
  ls.clear();
  await contract(await openStorage({ idb: undefined, ls, now }), 'localstorage');
  assert.equal(ls.length, 0, 'clear removes every key');
});

test('localStorage state survives a reopen; corrupt data throws an Arabic error', async () => {
  const ls = createFakeLocalStorage();
  const a = await openStorage({ idb: null, ls, now });
  await a.save(sample(5));
  a.close();
  const b = await openStorage({ idb: null, ls, now });
  assert.deepEqual(await b.load(), sample(5));
  ls.setItem('mizan:state', JSON.stringify({ savedAt: 'x', json: '{broken' }));
  await assert.rejects(() => b.load(), (e) => e.corrupt === true && /[؀-ۿ]/.test(e.message));
  // F3: a malformed record is corrupt data (with the raw text attached), never "no data"
  ls.setItem('mizan:state', 'not json at all');
  await assert.rejects(() => b.load(), (e) => e.corrupt === true && e.rawJson === 'not json at all');
  ls.setItem('mizan:state', JSON.stringify({ savedAt: 'x' }));
  await assert.rejects(() => b.load(), (e) => e.corrupt === true && typeof e.rawJson === 'string');
  ls.removeItem('mizan:state');
  assert.equal(await b.load(), null, 'an absent key is the only first-run case');
  b.close();
});

test('custom storage name changes the localStorage keys', async () => {
  const ls = createFakeLocalStorage();
  const st = await openStorage({ name: 'other', idb: null, ls, now });
  await st.save(sample());
  assert.ok(ls.map.has('other:state'));
  assert.ok(!ls.map.has('mizan:state'));
  st.close();
});

test('quota errors become Arabic errors and never corrupt the existing state', async () => {
  const small = JSON.stringify({ savedAt: '2026-12-09T10:00:00.000Z', json: JSON.stringify(sample(1)) }).length;
  const ls = createFakeLocalStorage({ quotaChars: 'mizan:state'.length + small + 40 });
  const st = await openStorage({ idb: null, ls, now });
  await st.save(sample(1));
  const huge = { schemaVersion: 1, blob: 'x'.repeat(5000) };
  await assert.rejects(() => st.save(huge), (e) => e.quota === true && /ممتلئة/.test(e.message));
  assert.deepEqual(await st.load(), sample(1), 'previous state is intact');
  await assert.rejects(() => st.saveBackup(huge, 'big'), (e) => /ممتلئة/.test(e.message));
  st.close();
});

test('when space runs out, oldest backups are dropped to make room for the state', async () => {
  const ls = createFakeLocalStorage({ quotaChars: 3000 });
  const st = await openStorage({ idb: null, ls, now });
  await st.save({ schemaVersion: 1, v: 'a'.repeat(100) });
  for (let i = 0; i < 4; i += 1) await st.saveBackup({ v: 'b'.repeat(300) }, `b${i}`);
  const before = (await st.listBackups()).length;
  await st.save({ schemaVersion: 1, v: 'c'.repeat(2200) }); // does not fit unless old backups go
  assert.equal((await st.load()).v.length, 2200);
  assert.ok((await st.listBackups()).length < before);
  st.close();
});

test('IndexedDB path (fake): contract, db name/version, stores, atomic state record', async () => {
  const idb = createFakeIdb();
  const st = await openStorage({ name: 'mizan', idb, ls: createFakeLocalStorage(), now });
  assert.deepEqual(idb.openCalls[0], ['mizan', 1]);
  const stores = idb.databases.get('mizan');
  assert.deepEqual([...stores.keys()].sort(), ['backups', 'kv']);
  await contract(st, 'indexeddb');
  const st2 = await openStorage({ idb, ls: createFakeLocalStorage(), now });
  await st2.save(sample(9));
  const rec = stores.get('kv').data.get('state');
  assert.equal(typeof rec.json, 'string');
  assert.ok(rec.savedAt);
  const again = await openStorage({ idb, ls: createFakeLocalStorage(), now });
  assert.deepEqual(await again.load(), sample(9), 'reopening finds the saved state');
  st2.close();
  again.close();
});

test('IndexedDB write failure maps to an Arabic error', async () => {
  const idb = createFakeIdb({ failWrites: true });
  const st = await openStorage({ idb, ls: null, now });
  assert.equal(st.kind, 'indexeddb');
  await assert.rejects(() => st.save(sample()), (e) => e.quota === true && /ممتلئة/.test(e.message));
  st.close();
});

test('falls back to localStorage when IndexedDB is missing, throws, errors, is blocked or times out', async () => {
  for (const idb of [undefined, null, {}, createFakeIdb({ throwOnOpen: true }), createFakeIdb({ error: true }), createFakeIdb({ blocked: true })]) {
    const st = await openStorage({ idb, ls: createFakeLocalStorage(), timeoutMs: 200, now });
    assert.equal(st.kind, 'localstorage');
    st.close();
  }
  const t0 = Date.now();
  const st = await openStorage({ idb: createFakeIdb({ neverOpen: true }), ls: createFakeLocalStorage(), timeoutMs: 30, now });
  assert.equal(st.kind, 'localstorage');
  assert.ok(Date.now() - t0 < 1000, 'gave up after the timeout');
  st.close();
});

test('falls back to memory when localStorage is missing, broken or full', async () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() {} };
  const full = createFakeLocalStorage({ quotaChars: 5 });
  for (const ls of [undefined, null, {}, broken, full]) {
    const st = await openStorage({ idb: null, ls, now });
    assert.equal(st.kind, 'memory');
    await st.save(sample(4));
    assert.deepEqual(await st.load(), sample(4));
    st.close();
  }
});

test('openStorage with no arguments never rejects in Node', async () => {
  const st = await openStorage({ timeoutMs: 50 });
  assert.equal(st.kind, 'memory');
  assert.equal(await st.requestPersistence(), false);
  st.close();
});

test('requestPersistence uses navigator.storage.persist when available', async () => {
  const st = createMemoryStorage();
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const set = (value) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  try {
    let asked = 0;
    set({ storage: { persist: async () => { asked += 1; return true; } } });
    assert.equal(await st.requestPersistence(), true);
    assert.equal(asked, 1);
    set({ storage: { persisted: async () => true, persist: async () => { asked += 1; return false; } } });
    assert.equal(await st.requestPersistence(), true, 'already persistent');
    assert.equal(asked, 1);
    set({ storage: { persist: async () => { throw new Error('no'); } } });
    assert.equal(await st.requestPersistence(), false);
    set({});
    assert.equal(await st.requestPersistence(), false);
  } finally {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc); else delete globalThis.navigator;
  }
});

test('saves are broadcast on BroadcastChannel("mizan") and observed through onExternalSave', async () => {
  const listener = new BroadcastChannel('mizan');
  const got = [];
  listener.onmessage = (ev) => got.push(ev.data);
  const st = await openStorage({ idb: null, ls: createFakeLocalStorage(), now });
  const seen = [];
  const off = st.onExternalSave((m) => seen.push(m));
  const savedAt = await st.save(sample());
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(got, [{ type: 'saved', savedAt }]);
  assert.deepEqual(seen, [], 'a tab does not hear its own channel messages');
  off();
  listener.close();
  st.close();
});

// ---- filelink -------------------------------------------------------------

test('filelink reports unsupported in Node and degrades gracefully', async () => {
  assert.equal(fileLinkSupported(), false);
  const r = await linkDataFile();
  assert.equal(r.ok, false);
  assert.match(r.error, /[؀-ۿ]/);
  assert.deepEqual(await linkedFileInfo(), { linked: false, name: '', permission: 'unsupported' });
  assert.equal(await ensurePermission(), false);
  assert.equal((await writeLinkedFile('x')).ok, false);
  assert.equal(await openDataFile(), null);
  await unlinkDataFile();
});

test('filelink link / write / permission / unlink flow with fake File System Access API', async () => {
  const g = globalThis;
  const saved = { idb: g.indexedDB, save: g.showSaveFilePicker, open: g.showOpenFilePicker };
  const written = [];
  let permission = 'granted';
  const handle = {
    name: 'mizan-data.json',
    queryPermission: async () => permission,
    requestPermission: async () => { permission = 'granted'; return permission; },
    createWritable: async () => ({ write: async (t) => written.push(t), close: async () => {} }),
    getFile: async () => ({ text: async () => '{"hello":1}' }),
  };
  g.indexedDB = createFakeIdb();
  g.showSaveFilePicker = async () => handle;
  g.showOpenFilePicker = async () => [handle];
  try {
    assert.equal(fileLinkSupported(), true);
    assert.deepEqual(await linkedFileInfo(), { linked: false, name: '', permission: 'none' });
    assert.deepEqual(await linkDataFile(), { ok: true, name: 'mizan-data.json' });
    assert.deepEqual(await linkedFileInfo(), { linked: true, name: 'mizan-data.json', permission: 'granted' });
    assert.deepEqual(await writeLinkedFile('{"a":1}'), { ok: true });
    assert.deepEqual(written, ['{"a":1}']);

    permission = 'prompt';
    const needs = await writeLinkedFile('{"b":2}');
    assert.equal(needs.ok, false);
    assert.equal(needs.needsPermission, true);
    assert.equal((await linkedFileInfo()).permission, 'prompt');
    assert.equal(await ensurePermission(), true);
    assert.equal((await writeLinkedFile('{"b":2}')).ok, true);

    assert.equal(await openDataFile(), '{"hello":1}');

    await unlinkDataFile();
    assert.equal((await linkedFileInfo()).linked, false);
    assert.equal((await writeLinkedFile('x')).ok, false);

    g.showSaveFilePicker = async () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }); };
    const cancelled = await linkDataFile();
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.cancelled, true);
    g.showOpenFilePicker = async () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }); };
    assert.equal(await openDataFile(), null);
  } finally {
    for (const [k, v] of [['indexedDB', saved.idb], ['showSaveFilePicker', saved.save], ['showOpenFilePicker', saved.open]]) {
      if (v === undefined) delete g[k]; else g[k] = v;
    }
  }
});
