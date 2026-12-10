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

// ---------------------------------------------------------------------------
// Review fixes F2, F4, F11, F14, F16
// ---------------------------------------------------------------------------

import { BACKUP_QUOTAS } from '../../src/data/storage.js';
import { confirmLinkDataFile, cancelPendingLink } from '../../src/data/filelink.js';
import { serializeBackup, parseBackup, MAX_BACKUP_BYTES } from '../../src/data/backup.js';
import { createEmptyState } from '../../src/core/schema.js';

test('F2: saveRawBackup keeps text verbatim (not re-stringified) and loadRawBackup returns it', async () => {
  for (const st of [createMemoryStorage(null, { now }), await openStorage({ idb: null, ls: createFakeLocalStorage(), now })]) {
    const text = '{"schemaVersion":1,"acc';
    const id = await st.saveRawBackup(text, 'corrupt');
    assert.equal(await st.loadRawBackup(id), text);
    assert.equal(await st.loadBackup(id), null, 'not valid JSON: loadBackup cannot parse it');
    assert.equal((await st.listBackups())[0].reason, 'corrupt');
    st.close();
  }
});

test('F2/F3: corrupt errors from IndexedDB and localStorage carry the raw text', async () => {
  const idb = createFakeIdb();
  const st = await openStorage({ idb, ls: null, now });
  const stores = idb.databases.get('mizan');
  stores.get('kv').data.set('state', { savedAt: 'x', json: '{"bad' });
  await assert.rejects(() => st.load(), (e) => e.corrupt === true && e.rawJson === '{"bad');
  st.close();
});

test('F4: a transient IndexedDB failure is retried, then falls back flagged as degraded', async () => {
  for (const opts of [{ neverOpen: true }, { blocked: true }, { error: true }]) {
    const idb = createFakeIdb(opts);
    const st = await openStorage({ idb, ls: createFakeLocalStorage(), timeoutMs: 20, attempts: 3, now });
    assert.equal(st.kind, 'localstorage');
    assert.equal(st.degraded, true, JSON.stringify(opts));
    assert.equal(typeof st.fallbackReason, 'string');
    assert.ok(st.fallbackReason.length > 0);
    assert.equal(idb.openCalls.length, 3, 'retried');
    st.close();
  }
});

test('F4: a slow IndexedDB open that succeeds on a later attempt is used (no fallback)', async () => {
  const real = createFakeIdb();
  let calls = 0;
  const idb = { open: (...a) => { calls += 1; return calls === 1 ? createFakeIdb({ neverOpen: true }).open(...a) : real.open(...a); } };
  const st = await openStorage({ idb, ls: createFakeLocalStorage(), timeoutMs: 20, now });
  assert.equal(st.kind, 'indexeddb');
  assert.equal(st.degraded, false);
  st.close();
});

test('F4: a definitive failure (no indexedDB, SecurityError) falls back silently without retrying', async () => {
  const noIdb = await openStorage({ idb: undefined, ls: createFakeLocalStorage(), now });
  assert.equal(noIdb.degraded, false);
  let calls = 0;
  const secure = { open() { calls += 1; throw Object.assign(new Error('denied'), { name: 'SecurityError' }); } };
  const st = await openStorage({ idb: secure, ls: createFakeLocalStorage(), attempts: 3, now });
  assert.equal(st.kind, 'localstorage');
  assert.equal(st.degraded, false);
  assert.equal(calls, 1);
  st.close();
});

test('F11: pruning is reason-aware: automatic backups never evict safety copies', async () => {
  const st = createMemoryStorage(null, { now });
  const safety = await st.saveBackup(sample(1), 'before-replace');
  const reset = await st.saveBackup(sample(2), 'before-reset');
  const corrupt = await st.saveRawBackup('junk', 'corrupt');
  for (let i = 0; i < 30; i += 1) await st.saveBackup(sample(100 + i), 'auto');
  const list = await st.listBackups();
  assert.equal(list.filter((b) => b.reason === 'auto').length, BACKUP_QUOTAS.auto);
  for (const id of [safety, reset, corrupt]) assert.ok(list.some((b) => b.id === id), 'safety copy survived');
  // each safety reason keeps its own newest N
  for (let i = 0; i < 9; i += 1) await st.saveBackup(sample(i), 'before-replace');
  const after = await st.listBackups();
  assert.equal(after.filter((b) => b.reason === 'before-replace').length, BACKUP_QUOTAS['before-replace']);
  assert.equal(after.filter((b) => b.reason === 'auto').length, BACKUP_QUOTAS.auto);
  assert.equal(after.filter((b) => b.reason === 'before-reset').length, 1);
});

test('F11: under quota pressure automatic backups are sacrificed before safety copies', async () => {
  const ls = createFakeLocalStorage({ quotaChars: 2600 });
  const st = await openStorage({ idb: null, ls, now });
  const big = { pad: 'x'.repeat(300) };
  const safety = await st.saveBackup(big, 'before-replace');
  await st.saveBackup(big, 'auto');
  await st.saveBackup(big, 'auto');
  await st.saveBackup(big, 'auto');
  await st.saveBackup(big, 'auto');
  await st.saveBackup(big, 'auto');
  const list = await st.listBackups();
  assert.ok(list.some((b) => b.id === safety), 'the safety copy is still there');
  st.close();
});

test('F11: the backup day, when given, is stored in the meta', async () => {
  const st = createMemoryStorage(null, { now });
  await st.saveBackup(sample(1), 'auto', { day: '2026-12-09' });
  assert.equal((await st.listBackups())[0].day, '2026-12-09');
  await st.saveBackup(sample(2), 'auto');
  assert.equal((await st.listBackups()).filter((b) => b.day === undefined).length, 1);
});

test('F16: a versionchange closes the connection but the next operation reopens it', async () => {
  const idb = createFakeIdb();
  const st = await openStorage({ idb, ls: null, now });
  await st.save(sample(1));
  const dbs = idb.openCalls.length;
  // simulate another tab upgrading the database: the browser fires versionchange on the open handle
  const handle = idb.lastDb;
  assert.ok(handle && typeof handle.onversionchange === 'function');
  handle.onversionchange();
  assert.equal(handle.closed, true);
  await st.save(sample(2));
  assert.deepEqual(await st.load(), sample(2));
  assert.equal(idb.openCalls.length, dbs + 1, 'reopened on demand');
  st.close();
});

test('F16: if the database cannot be reopened the save fails with a dedicated reload-needed error', async () => {
  const idb = createFakeIdb();
  const st = await openStorage({ idb, ls: null, now });
  await st.save(sample(1));
  idb.lastDb.onversionchange();
  idb.opts.error = true; // the new version cannot be opened by this old code
  await assert.rejects(() => st.save(sample(2)), (e) => e.reloadNeeded === true && /أعد تحميل/.test(e.message));
  st.close();
});

test('F16: an operation on a connection that was closed under us reopens once and retries', async () => {
  const idb = createFakeIdb();
  const st = await openStorage({ idb, ls: null, now });
  await st.save(sample(1));
  idb.lastDb.failNextWith = 'InvalidStateError';
  await st.save(sample(2));
  assert.deepEqual(await st.load(), sample(2));
  st.close();
});

function fileHandle({ content = '', lastModified = 1765000000000, writes = [], failFirstWrite = false, log = [] } = {}) {
  let fail = failFirstWrite;
  return {
    name: 'mizan-data.json',
    queryPermission: async () => 'granted',
    createWritable: async () => {
      let aborted = false;
      const w = { chunks: [] };
      log.push('open');
      return {
        write: async (t) => { await new Promise((r) => setTimeout(r, 5)); if (fail) { fail = false; throw new Error('disk'); } w.chunks.push(t); },
        close: async () => { log.push('close'); writes.push(w.chunks.join('')); },
        abort: async () => { aborted = true; log.push('abort'); void aborted; },
      };
    },
    getFile: async () => ({ size: content.length, lastModified, text: async () => content }),
  };
}

async function withFakeFs(handle, fn) {
  const g = globalThis;
  const saved = { idb: g.indexedDB, save: g.showSaveFilePicker, open: g.showOpenFilePicker };
  g.indexedDB = createFakeIdb();
  g.showSaveFilePicker = async () => handle;
  g.showOpenFilePicker = async () => [handle];
  try { await unlinkDataFile(); await fn(); } finally {
    await unlinkDataFile();
    for (const [k, v] of [['indexedDB', saved.idb], ['showSaveFilePicker', saved.save], ['showOpenFilePicker', saved.open]]) {
      if (v === undefined) delete g[k]; else g[k] = v;
    }
  }
}

test('F14: linking an existing data file does not link it (and so never overwrites it) until the user decides', async () => {
  const stateText = serializeBackup(createEmptyState({ now: '2026-12-01T00:00:00.000Z' }), '2026-12-01T00:00:00.000Z');
  const writes = [];
  await withFakeFs(fileHandle({ content: stateText, writes }), async () => {
    const r = await linkDataFile();
    assert.equal(r.ok, false);
    assert.equal(r.needsDecision, true);
    assert.ok(r.existing && Array.isArray(r.existing.accounts), 'the existing state is returned for the UI');
    assert.equal(r.mtime, new Date(1765000000000).toISOString());
    assert.equal((await linkedFileInfo()).linked, false);
    assert.equal((await writeLinkedFile('{"a":1}')).ok, false, 'nothing is written');
    assert.deepEqual(writes, []);
    // the user chooses to overwrite
    assert.deepEqual(await confirmLinkDataFile(), { ok: true, name: 'mizan-data.json' });
    assert.equal((await writeLinkedFile('{"a":1}')).ok, true);
    assert.deepEqual(writes, ['{"a":1}']);
  });
});

test('F14: cancelling a pending link, unreadable and encrypted existing files', async () => {
  await withFakeFs(fileHandle({ content: 'not a backup' }), async () => {
    const r = await linkDataFile();
    assert.equal(r.needsDecision, true);
    assert.equal(r.existing, null);
    cancelPendingLink();
    assert.equal((await confirmLinkDataFile()).ok, false);
  });
  await withFakeFs(fileHandle({ content: JSON.stringify({ app: 'mizan', format: 1, encrypted: true }) }), async () => {
    const r = await linkDataFile();
    assert.equal(r.needsDecision, true);
    assert.equal(r.encrypted, true);
  });
  await withFakeFs(fileHandle({ content: '' }), async () => {
    assert.deepEqual(await linkDataFile(), { ok: true, name: 'mizan-data.json' });
  });
});

test('a picked data file over MAX_BACKUP_BYTES is refused before it is read: not linked, never overwritten', async () => {
  const notMizan = parseBackup('{}').error;
  let reads = 0;
  const writes = [];
  const huge = fileHandle({ writes });
  huge.getFile = async () => ({ size: MAX_BACKUP_BYTES + 1, lastModified: 1765000000000, text: async () => { reads += 1; return '{}'; } });
  await withFakeFs(huge, async () => {
    const r = await linkDataFile();
    assert.deepEqual(r, { ok: false, error: notMizan });
    assert.equal(reads, 0, 'file.text() is never called');
    assert.equal((await linkedFileInfo()).linked, false);
    assert.equal((await confirmLinkDataFile()).ok, false, 'nothing is pending: it cannot be linked and overwritten');
    assert.equal((await writeLinkedFile('{"a":1}')).ok, false);
    assert.deepEqual(writes, []);
    await assert.rejects(openDataFile(), (e) => e.tooLarge === true && e.message === notMizan);
    assert.equal(reads, 0);
  });
  // at the limit the file is read as before
  const atLimit = fileHandle();
  atLimit.getFile = async () => ({ size: MAX_BACKUP_BYTES, lastModified: 1765000000000, text: async () => { reads += 1; return 'not a backup'; } });
  await withFakeFs(atLimit, async () => {
    const r = await linkDataFile();
    assert.equal(r.needsDecision, true);
    assert.equal(r.existing, null);
    cancelPendingLink();
    assert.equal(await openDataFile(), 'not a backup');
    assert.equal(reads, 2);
  });
});

test('F14: writes are serialized (no overlapping writables, last call wins) and failed writes abort', async () => {
  const log = [];
  const writes = [];
  await withFakeFs(fileHandle({ writes, log, failFirstWrite: true }), async () => {
    await linkDataFile();
    const results = await Promise.all([writeLinkedFile('{"n":1}'), writeLinkedFile('{"n":2}'), writeLinkedFile('{"n":3}')]);
    assert.deepEqual(results.map((r) => r.ok), [false, true, true]);
    assert.deepEqual(writes, ['{"n":2}', '{"n":3}'], 'in call order, last wins');
    assert.deepEqual(log, ['open', 'abort', 'open', 'close', 'open', 'close'], 'one writable at a time, aborted on failure');
    const bad = await writeLinkedFile('not json');
    assert.equal(bad.ok, false);
    assert.equal(writes.length, 2, 'invalid text is never written');
  });
});
