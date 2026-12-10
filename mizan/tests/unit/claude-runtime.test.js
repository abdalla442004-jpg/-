import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isClaudeHost, requestCapability, useCapability, claudeErrorMessage, saveDownload, CLAUDE_ERROR_CODES,
} from '../../src/claude/runtime.js';

const winWith = (use) => ({ claude: { use } });
const codeError = (code) => Object.assign(new Error(code), { code });
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test('isClaudeHost: only true when claude.use is a function; safe in Node', () => {
  assert.equal(isClaudeHost(winWith(() => {})), true);
  assert.equal(isClaudeHost({}), false);
  assert.equal(isClaudeHost({ claude: {} }), false);
  assert.equal(isClaudeHost({ claude: { use: 'x' } }), false);
  assert.equal(isClaudeHost(null), false);
  assert.equal(isClaudeHost(), false); // Node globalThis has no claude
});

test('isClaudeHost never touches other members', () => {
  const claude = new Proxy({ use() {} }, {
    get(target, key) { if (key !== 'use') throw new Error(`touched ${String(key)}`); return target[key]; },
  });
  assert.equal(isClaudeHost({ claude }), true);
});

test('useCapability resolves the namespace and memoizes successes per name per window', async () => {
  const calls = [];
  const win = winWith(async (name) => { calls.push(name); return { name }; });
  const a = await useCapability('db', { win });
  const b = await useCapability('db', { win });
  const c = await useCapability('user', { win });
  assert.equal(a, b);
  assert.deepEqual(c, { name: 'user' });
  assert.deepEqual(calls, ['db', 'user']);
  // another window has its own memo
  const win2 = winWith(async () => ({ other: true }));
  assert.deepEqual(await useCapability('db', { win: win2 }), { other: true });
});

test('useCapability: null when absent, on rejection, sync throw and timeout', async () => {
  assert.equal(await useCapability('db', { win: {} }), null);
  assert.equal(await useCapability('db'), null);
  assert.equal(await useCapability('db', { win: winWith(async () => { throw new Error('no'); }) }), null);
  assert.equal(await useCapability('db', { win: winWith(() => { throw new Error('sync'); }) }), null);
  const started = Date.now();
  const never = winWith(() => new Promise(() => {}));
  assert.equal(await useCapability('db', { win: never, timeoutMs: 30 }), null);
  assert.ok(Date.now() - started < 1000);
});

test('failures are not memoized: the next call asks again (late answer, granted permission, transient error)', async () => {
  // the host answers after the first call timed out
  let slowCalls = 0;
  const slow = winWith((name) => { slowCalls += 1; return new Promise((resolve) => { setTimeout(() => resolve({ name }), 40); }); });
  assert.equal(await useCapability('db', { win: slow, timeoutMs: 10 }), null);
  assert.deepEqual(await useCapability('db', { win: slow, timeoutMs: 1000 }), { name: 'db' });
  assert.equal(slowCalls, 2);

  // refused, then granted
  let granted = false;
  const perm = winWith(async () => { if (!granted) throw codeError('not_granted'); return { ok: true }; });
  assert.equal(await useCapability('downloads', { win: perm }), null);
  granted = true;
  assert.deepEqual(await useCapability('downloads', { win: perm }), { ok: true });

  // an empty answer is not cached either
  let answer = null;
  const empty = winWith(async () => answer);
  assert.equal(await useCapability('user', { win: empty }), null);
  answer = { id: 'u1' };
  assert.deepEqual(await useCapability('user', { win: empty }), { id: 'u1' });
});

test('requestCapability tells why a capability is missing', async () => {
  assert.deepEqual(await requestCapability('db', { win: {} }), { ok: false, reason: 'absent', code: null });
  assert.deepEqual(await requestCapability('db', { win: winWith(async () => null) }), { ok: false, reason: 'absent', code: null });
  assert.deepEqual(await requestCapability('db', { win: winWith(async () => { throw codeError('revoked'); }) }),
    { ok: false, reason: 'rejected', code: 'revoked' });
  assert.deepEqual(await requestCapability('db', { win: winWith(() => { throw new Error('sync'); }) }),
    { ok: false, reason: 'rejected', code: null });
  assert.deepEqual(await requestCapability('db', { win: winWith(() => new Promise(() => {})), timeoutMs: 10 }),
    { ok: false, reason: 'timeout', code: 'timeout' });
  const value = { get() {} };
  assert.deepEqual(await requestCapability('db', { win: winWith(async () => value) }), { ok: true, value });
});

test('concurrent requests for the same capability share one call', async () => {
  let calls = 0;
  const win = winWith(async (name) => { calls += 1; await sleep(5); return { name }; });
  const [a, b, c] = await Promise.all([useCapability('db', { win }), useCapability('db', { win }), requestCapability('db', { win })]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  assert.equal(c.value, a);
});

test('null, undefined and odd arguments never throw', async () => {
  assert.equal(await useCapability('db', null), null);
  assert.deepEqual(await requestCapability('db', null), { ok: false, reason: 'absent', code: null });
  assert.equal(await useCapability(undefined, { win: winWith(async () => null) }), null);
  assert.equal(await useCapability('db', { win: 'not a window' }), null);
  for (const args of [[null], [undefined], [{ filename: 'a', data: 'b' }, null], ['x', 5]]) {
    const r = await saveDownload(...args);
    assert.equal(r.ok, false);
    assert.match(r.error, /[؀-ۿ]/);
  }
  assert.equal(claudeErrorMessage(null), claudeErrorMessage('???'));
});

test('claudeErrorMessage covers the SPEC codes and falls back to a generic sentence', () => {
  const required = ['not_granted', 'rate_limited', 'quota_exceeded', 'resource_exhausted', 'revoked', 'unavailable',
    'session_expired', 'refused', 'invalid_json', 'sampling_disabled', 'invalid_argument'];
  const generic = claudeErrorMessage('???');
  for (const code of required) {
    const m = claudeErrorMessage(code);
    assert.match(m, /[؀-ۿ]/, code);
    assert.notEqual(m, generic, code);
  }
  for (const code of CLAUDE_ERROR_CODES) assert.match(claudeErrorMessage(code), /[؀-ۿ]/);
  assert.match(generic, /[؀-ۿ]/);
  assert.equal(claudeErrorMessage(undefined), generic);
  assert.equal(claudeErrorMessage({ code: 'revoked' }), claudeErrorMessage('revoked'));
  assert.equal(claudeErrorMessage('toString'), generic); // inherited names are not codes
  assert.ok(CLAUDE_ERROR_CODES.includes('download_not_granted'));
});

test('saveDownload uses the downloads capability and never throws', async () => {
  const saved = [];
  const ok = winWith(async (name) => (name === 'downloads' ? { save: async (x) => { saved.push(x); } } : null));
  assert.deepEqual(await saveDownload({ filename: 'a.csv', data: 'x' }, { win: ok }), { ok: true });
  assert.deepEqual(saved, [{ filename: 'a.csv', data: 'x' }]);

  const none = await saveDownload({ filename: 'a', data: 'b' }, { win: {} });
  assert.deepEqual(none, { ok: false, error: claudeErrorMessage('downloads_unavailable') });
  const noSave = await saveDownload({ filename: 'a', data: 'b' }, { win: winWith(async () => ({})) });
  assert.deepEqual(noSave, { ok: false, error: claudeErrorMessage('downloads_unavailable') });
  // the page is already inside Claude when it says this: no advice to open it from Claude
  assert.equal(claudeErrorMessage('downloads_unavailable'), 'التنزيل مش متاح في Claude دلوقتي. جرّب تاني بعد شوية.');
  assert.doesNotMatch(claudeErrorMessage('downloads_unavailable'), /تفتح|افتح/);
});

test('saveDownload explains a refused permission about the file, and maps other failures', async () => {
  const notGranted = claudeErrorMessage('download_not_granted');
  assert.notEqual(notGranted, claudeErrorMessage('not_granted')); // that one talks about stored data
  const refusingSave = winWith(async () => ({ save: async () => { throw codeError('not_granted'); } }));
  assert.deepEqual(await saveDownload({ filename: 'a', data: 'b' }, { win: refusingSave }), { ok: false, error: notGranted });
  const refusingCapability = winWith(async () => { throw codeError('permission_denied'); });
  assert.deepEqual(await saveDownload({ filename: 'a', data: 'b' }, { win: refusingCapability }), { ok: false, error: notGranted });

  const badName = winWith(async () => ({ save: async () => { throw codeError('invalid_filename'); } }));
  assert.deepEqual(await saveDownload({ filename: '', data: 'b' }, { win: badName }), { ok: false, error: claudeErrorMessage('invalid_filename') });
  const odd = winWith(async () => ({ save: async () => { throw new Error('boom'); } }));
  assert.deepEqual(await saveDownload({ filename: 'a', data: 'b' }, { win: odd }), { ok: false, error: claudeErrorMessage('download_failed') });
  const slowHost = winWith(() => new Promise(() => {}));
  assert.deepEqual(await saveDownload({ filename: 'a', data: 'b' }, { win: slowHost, timeoutMs: 10 }), { ok: false, error: claudeErrorMessage('timeout') });
});

test('saveDownload gives up on a save that never settles', async () => {
  const hung = winWith(async () => ({ save: () => new Promise(() => {}) }));
  const started = Date.now();
  const r = await saveDownload({ filename: 'a', data: 'b' }, { win: hung, saveTimeoutMs: 20 });
  assert.deepEqual(r, { ok: false, error: claudeErrorMessage('timeout') });
  assert.ok(Date.now() - started < 1000);
  // a save that settles in time is not affected by the limit
  const quick = winWith(async () => ({ save: async () => { await sleep(5); } }));
  assert.deepEqual(await saveDownload({ filename: 'a', data: 'b' }, { win: quick, saveTimeoutMs: 1000 }), { ok: true });
});
