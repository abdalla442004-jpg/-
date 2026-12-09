import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isClaudeHost, useCapability, claudeErrorMessage, saveDownload, CLAUDE_ERROR_CODES,
} from '../../src/claude/runtime.js';

const winWith = (use) => ({ claude: { use } });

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
    get(t, k) { if (k !== 'use') throw new Error(`touched ${String(k)}`); return t[k]; },
  });
  assert.equal(isClaudeHost({ claude }), true);
});

test('useCapability resolves the namespace and memoizes per name per window', async () => {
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

test('claudeErrorMessage covers the SPEC codes and falls back to a generic sentence', () => {
  const required = ['not_granted', 'rate_limited', 'quota_exceeded', 'resource_exhausted', 'revoked', 'unavailable',
    'session_expired', 'refused', 'invalid_json', 'sampling_disabled', 'invalid_argument'];
  const generic = claudeErrorMessage('???');
  for (const code of required) {
    const m = claudeErrorMessage(code);
    assert.ok(/[؀-ۿ]/.test(m), code);
    assert.notEqual(m, generic, code);
  }
  for (const code of CLAUDE_ERROR_CODES) assert.ok(/[؀-ۿ]/.test(claudeErrorMessage(code)));
  assert.ok(/[؀-ۿ]/.test(generic));
  assert.equal(claudeErrorMessage(undefined), generic);
  assert.equal(claudeErrorMessage({ code: 'revoked' }), claudeErrorMessage('revoked'));
});

test('saveDownload uses the downloads capability and never throws', async () => {
  const saved = [];
  const ok = winWith(async (name) => (name === 'downloads' ? { save: async (x) => { saved.push(x); } } : null));
  assert.deepEqual(await saveDownload({ filename: 'a.csv', data: 'x' }, { win: ok }), { ok: true });
  assert.deepEqual(saved, [{ filename: 'a.csv', data: 'x' }]);

  const failing = winWith(async () => ({ save: async () => { const e = new Error('x'); e.code = 'not_granted'; throw e; } }));
  const r = await saveDownload({ filename: 'a', data: 'b' }, { win: failing });
  assert.equal(r.ok, false);
  assert.equal(r.error, claudeErrorMessage('not_granted'));

  const none = await saveDownload({ filename: 'a', data: 'b' }, { win: {} });
  assert.equal(none.ok, false);
  assert.ok(none.error);
});
