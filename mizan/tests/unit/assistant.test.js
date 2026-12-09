import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSISTANT_RULES, buildAssistantContext, buildAssistantInput, assistantTools, askAssistant, fitResult, MAX_CONTEXT_CHARS, MAX_TURNS,
} from '../../src/claude/assistant.js';
import { buildDemoState } from '../../src/data/demo.js';
import { getDerived } from '../../src/domain/derive.js';
import { fixture } from './_helpers.js';

const TODAY = '2026-12-09';
const setup = (onDraft) => {
  const s = buildDemoState({ today: TODAY });
  const d = getDerived(s, TODAY);
  const tools = Object.fromEntries(assistantTools({ getState: () => s, getDerived: () => d, today: TODAY, onDraft }).map((t) => [t.name, t]));
  return { s, d, tools };
};
const size = (v) => JSON.stringify(v).length;

test('rules: English instructions with the fixed requirements', () => {
  assert.match(ASSISTANT_RULES, /Egyptian Arabic/);
  assert.match(ASSISTANT_RULES, /MINOR units/);
  assert.match(ASSISTANT_RULES, /currency/i);
  assert.match(ASSISTANT_RULES, /riba/);
  assert.match(ASSISTANT_RULES, /Dar al-Ifta/);
  assert.match(ASSISTANT_RULES, /never saves|never save/i);
});

test('context: within 12,000 chars on the demo, valid JSON body, no functions', () => {
  const { s, d } = setup();
  const c = buildAssistantContext(s, d, TODAY);
  assert.ok(c.length <= MAX_CONTEXT_CHARS, String(c.length));
  const body = JSON.parse(c.slice(c.indexOf('{')));
  assert.equal(body.baseCurrency, 'EGP');
  assert.ok(body.accounts.length);
});

test('context: a huge state is shrunk to the limit', () => {
  const f = fixture({ today: TODAY });
  for (let i = 0; i < 120; i += 1) f.account({ name: `حساب رقم ${i} بإسم طويل جدًا لزيادة الحجم`, type: 'bank', openingBalance: 1000 + i });
  for (let i = 0; i < 80; i += 1) f.goal({ name: `هدف ${i}`, targetAmount: 100000, targetDate: '2027-12-01' });
  const c = buildAssistantContext(f.state, null, TODAY);
  assert.ok(c.length <= MAX_CONTEXT_CHARS, String(c.length));
  assert.ok(buildAssistantContext(f.state, null, TODAY, 3000).length <= 3000);
});

test('input: instructions first, last 20 turns kept, always ends on a user turn', () => {
  const { s, d } = setup();
  const turns = [];
  for (let i = 0; i < 30; i += 1) { turns.push({ role: 'user', content: `q${i}` }, { role: 'assistant', content: `a${i}` }); }
  turns.push({ role: 'user', content: 'last' });
  const input = buildAssistantInput(turns, s, d, TODAY);
  assert.equal(input[0].role, 'user');
  assert.ok(input[0].content.startsWith(ASSISTANT_RULES));
  assert.ok(input.length <= MAX_TURNS + 1);
  assert.equal(input[input.length - 1].content, 'last');
  assert.ok(input.slice(1).every((t) => t.content.trim()));
  assert.throws(() => buildAssistantInput([], s, d, TODAY));
  assert.throws(() => buildAssistantInput([{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }], s, d, TODAY));
  // junk turns are ignored
  assert.equal(buildAssistantInput([{ role: 'system', content: 'z' }, null, { role: 'user', content: 'hi' }, { role: 'user', content: '  ' }], s, d, TODAY).length, 2);
});

test('askAssistant: cache false, default tier, tools, streams text, returns text', async () => {
  const { s, d } = setup();
  let seen; const streamed = [];
  const sample = async (input, opts) => { seen = { input, opts }; opts.onText({ text: 'اهلا', delta: 'اهلا' }); return { text: 'اهلا بيك', truncated: false }; };
  const r = await askAssistant({ sample, turns: [{ role: 'user', content: 'كام فلوسي؟' }], state: s, d, today: TODAY, onText: (u) => streamed.push(u.text) });
  assert.equal(r.text, 'اهلا بيك');
  assert.equal(seen.opts.cache, false);
  assert.equal(seen.opts.modelTier, 'default');
  assert.deepEqual(streamed, ['اهلا']);
  assert.deepEqual(seen.opts.tools.map((t) => t.name).sort(), ['draftTransaction', 'getCategoryBreakdown', 'getHolding', 'getLiquidityPlan', 'getMonthSummary', 'getTransactions', 'getZakatDetails']);
  for (const t of seen.opts.tools) { assert.ok(t.description.length <= 1024 && /^[A-Za-z0-9_-]{1,128}$/.test(t.name)); assert.ok(size(t.inputSchema) <= 4096); }
});

test('askAssistant: string results, no tools when the host has none, errors propagate', async () => {
  const { s, d } = setup();
  let opts;
  const sample = async (_i, o) => { opts = o; return 'نص'; };
  sample.limits = async () => ({ maxPromptBytes: 1 });
  assert.equal((await askAssistant({ sample, turns: [{ role: 'user', content: 'x' }], state: s, d, today: TODAY })).text, 'نص');
  assert.equal(opts.tools, undefined);
  const failing = async () => { throw { code: 'rate_limited', message: 'x' }; };
  await assert.rejects(askAssistant({ sample: failing, turns: [{ role: 'user', content: 'x' }], state: s, d, today: TODAY }), (e) => e.code === 'rate_limited');
  await assert.rejects(askAssistant({ sample: null, turns: [{ role: 'user', content: 'x' }], state: s, d, today: TODAY }), (e) => e.code === 'sampling_disabled');
});

test('tools: every result is small plain JSON (<= 32 KB)', () => {
  const { s, tools } = setup();
  const calls = {
    getTransactions: { from: '2026-01-01', to: TODAY, limit: 500 },
    getMonthSummary: { month: '2026-11' }, getCategoryBreakdown: { from: '2026-06-01', to: TODAY },
    getHolding: { id: s.holdings[0].id }, getZakatDetails: {}, getLiquidityPlan: {},
  };
  for (const [name, input] of Object.entries(calls)) {
    const r = tools[name].execute(input, {});
    assert.ok(size(r) <= 32 * 1024, name);
    assert.deepEqual(JSON.parse(JSON.stringify(r)), r, `${name} is plain JSON`);
  }
});

test('getTransactions: coercion, limit cap, filters, newest first', () => {
  const { s, tools } = setup();
  const r = tools.getTransactions.execute({ from: '2026-06-01', to: TODAY, limit: '500' });
  assert.equal(r.shown, 50);
  assert.ok(r.count > 50);
  assert.ok(r.transactions.every((t, i) => i === 0 || r.transactions[i - 1].date >= t.date));
  assert.equal(tools.getTransactions.execute({ limit: 'abc' }).shown <= 20, true);
  assert.equal(tools.getTransactions.execute({ limit: -3 }).shown <= 20, true);
  const food = tools.getTransactions.execute({ from: '2026-06-01', to: TODAY, type: 'expense', categoryId: 'exp_food', limit: 5 });
  assert.ok(food.transactions.length > 0 && food.transactions.every((t) => t.type === 'expense' && t.category === 'أكل وبقالة'));
  assert.ok(food.transactions.every((t) => t.currency && Number.isInteger(t.amount) && Number.isInteger(t.amountBase)));
  assert.equal(tools.getTransactions.execute({ accountId: 'nope' }).count, 0);
  assert.ok(s.transactions.length > 100);
});

test('tools reject bad input with short English errors', () => {
  const { tools } = setup();
  const bad = [
    ['getTransactions', { from: '2026-13-01' }], ['getTransactions', { from: 'yesterday' }], ['getTransactions', { from: TODAY, to: '2026-01-01' }],
    ['getTransactions', { type: 'gift' }], ['getTransactions', { accountId: {} }],
    ['getMonthSummary', { month: '2026-13' }], ['getMonthSummary', { month: 'Dec' }],
    ['getCategoryBreakdown', { to: 'x' }], ['getHolding', {}], ['getHolding', { id: 'nope' }],
    ['draftTransaction', {}], ['draftTransaction', { type: 'expense', amount: -5 }], ['draftTransaction', { type: 'gift', amount: 5 }],
    ['draftTransaction', null], ['draftTransaction', []],
  ];
  for (const [name, input] of bad) {
    assert.throws(() => tools[name].execute(input, {}), (e) => e instanceof Error && !/[؀-ۿ]/.test(e.message) && e.message.length < 80, `${name} ${JSON.stringify(input)}`);
  }
  assert.doesNotThrow(() => tools.getMonthSummary.execute(undefined, {}));
  assert.doesNotThrow(() => tools.getZakatDetails.execute({ junk: 1 }, {}));
});

test('getMonthSummary matches the ledger', () => {
  const { d, tools } = setup();
  const r = tools.getMonthSummary.execute({});
  assert.equal(r.income, d.month.income);
  assert.equal(r.expenses, d.month.expenses);
  assert.equal(r.currency, 'EGP');
  assert.ok(r.byCategory.length && r.byCategory[0].name);
});

test('draftTransaction never writes: only calls onDraft with a normalized draft', () => {
  const drafts = [];
  const { s, tools } = setup((x) => drafts.push(x));
  const before = JSON.stringify(s);
  const acc = s.accounts[0];
  const r = tools.draftTransaction.execute({ type: 'expense', amount: '150', accountId: acc.id, categoryId: 'exp_food', note: 'غدا', extra: 'ignored' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.saved, false);
  assert.equal(JSON.stringify(s), before, 'state untouched');
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].payload.amount, 15000);
  assert.equal(drafts[0].payload.extra, undefined);
  assert.throws(() => tools.draftTransaction.execute({ type: 'expense', amount: 5, accountId: acc.id, date: '2027-06-01' }, {}));
  assert.equal(drafts.length, 1, 'a rejected draft is not shown');
});

test('getHolding / getZakatDetails / getLiquidityPlan content', () => {
  const { s, d, tools } = setup();
  const h = tools.getHolding.execute({ id: s.holdings[0].id }, {});
  assert.equal(h.id, s.holdings[0].id);
  assert.ok(h.currency && 'value' in h && 'shariaStatus' in h);
  const z = tools.getZakatDetails.execute({}, {});
  assert.equal(z.due, d.zakat.due);
  assert.ok(z.items.length && z.hawl.end === d.zakat.hawl.dueDate);
  const l = tools.getLiquidityPlan.execute({}, {});
  assert.equal(l.idle.amount, d.liquidity.idle.amount);
  assert.ok(l.plan.actions.length <= 8);
});

test('fitResult trims oversized lists', () => {
  const big = { rows: Array.from({ length: 4000 }, (_, i) => ({ i, text: 'x'.repeat(20) })) };
  const r = fitResult(big);
  assert.equal(r.truncated, true);
  assert.ok(size(r) <= 32 * 1024);
  assert.equal(fitResult({ a: 1 }).a, 1);
});
