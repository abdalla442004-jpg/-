import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClaudeSummary, summaryChanged } from '../../src/claude/summary.js';
import { buildDemoState } from '../../src/data/demo.js';
import { getDerived } from '../../src/domain/derive.js';
import { fixture } from './_helpers.js';

const TODAY = '2026-12-09';
const demo = () => { const s = buildDemoState({ today: TODAY }); return { s, d: getDerived(s, TODAY) }; };

function noFunctions(v, path = '$') {
  if (typeof v === 'function') assert.fail(`function at ${path}`);
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) noFunctions(x, `${path}.${k}`);
}

test('summary: shape of SPEC 14.3 on the demo, plain JSON, compact', () => {
  const { s, d } = demo();
  const sm = buildClaudeSummary(s, d, TODAY);
  for (const k of ['today', 'baseCurrency', 'fx', 'netWorth', 'accounts', 'month', 'budgets', 'liquidity', 'zakat', 'purification', 'goals', 'debts', 'upcoming', 'insights', 'categories', 'holdings']) {
    assert.ok(k in sm, k);
  }
  assert.equal(sm.today, TODAY);
  assert.equal(sm.baseCurrency, 'EGP');
  noFunctions(sm);
  const json = JSON.stringify(sm);
  assert.deepEqual(JSON.parse(json), sm, 'survives a JSON round trip unchanged');
  assert.ok(json.length < 100 * 1024, `size ${json.length}`);
});

test('summary: deterministic (same state, same JSON) and independent of a passed-in d', () => {
  const { s, d } = demo();
  const a = JSON.stringify(buildClaudeSummary(s, d, TODAY));
  const b = JSON.stringify(buildClaudeSummary(s, getDerived(structuredClone(s), TODAY), TODAY));
  assert.equal(a, b);
  assert.equal(JSON.stringify(buildClaudeSummary(s, null, TODAY)), a, 'd = null computes it itself');
});

test('summary: amounts are integers, every account has id, currency, balance and balanceBase', () => {
  const { s, d } = demo();
  const sm = buildClaudeSummary(s, d, TODAY);
  assert.equal(sm.accounts.length, s.accounts.filter((a) => !a.archived).length);
  for (const a of sm.accounts) {
    assert.ok(a.id && a.name && a.type);
    assert.match(a.currency, /^(EGP|SAR)$/);
    assert.ok(Number.isInteger(a.balance) && Number.isInteger(a.balanceBase));
  }
  for (const g of sm.goals) { assert.ok(g.id); assert.ok(Number.isInteger(g.target)); assert.match(g.currency, /^(EGP|SAR)$/); }
  for (const h of sm.holdings) { assert.ok(h.id); assert.match(h.currency, /^(EGP|SAR)$/); assert.ok(Number.isInteger(h.value)); }
  for (const c of sm.categories) assert.ok(c.id && c.kind);
  assert.ok(sm.insights.length <= 5);
  assert.ok(sm.netWorth.total > 0 && Number.isInteger(sm.netWorth.total));
});

test('summary: numbers match the domain', () => {
  const { s, d } = demo();
  const sm = buildClaudeSummary(s, d, TODAY);
  assert.equal(sm.netWorth.total, d.netWorth.total);
  assert.equal(sm.month.income, d.month.income);
  assert.equal(sm.month.expenses, d.month.expenses);
  assert.equal(sm.liquidity.idle, d.liquidity.idle.amount);
  assert.equal(sm.liquidity.emergency.target, d.liquidity.emergency.target);
  assert.equal(sm.zakat.due, d.zakat.due);
  assert.equal(sm.zakat.hawlEnd, d.zakat.hawl.dueDate);
  assert.equal(sm.purification.remaining, d.purification.remainingBase ?? d.purification.remaining);
  const top = sm.month.topCategories;
  assert.ok(top.length <= 5 && top.every((c, i) => i === 0 || top[i - 1].amount >= c.amount));
  assert.ok(sm.upcoming.every((u) => u.date >= TODAY || u.pending));
  assert.ok(sm.upcoming.every((u, i) => i === 0 || sm.upcoming[i - 1].date <= u.date));
});

test('summary: a second currency shows up with its own balance and a base equivalent', () => {
  const f = fixture({ today: TODAY });
  f.account({ name: 'بنك', type: 'bank', openingBalance: 100000 });
  const sar = f.account({ name: 'الراجحي', type: 'bank', openingBalance: 10000 });
  sar.currency = 'SAR';
  const sm = buildClaudeSummary(f.state, null, TODAY);
  const row = sm.accounts.find((a) => a.name === 'الراجحي');
  assert.equal(row.currency, 'SAR');
  assert.equal(row.balance, 10000);
  assert.equal(row.balanceBase, 143300, 'SAR 100 at the indicative 14.33 = EGP 1,433.00');
  assert.ok(sm.fx.rates.some((r) => r.currency === 'SAR' && r.missing), 'a missing rate is flagged');
});

test('summary: empty state and archived items', () => {
  const f = fixture({ today: TODAY });
  const sm = buildClaudeSummary(f.state, null, TODAY);
  assert.deepEqual(sm.accounts, []);
  assert.deepEqual(sm.goals, []);
  noFunctions(sm);
  const a = f.account({ name: 'مؤرشف', type: 'cash', openingBalance: 5 });
  a.archived = true;
  assert.equal(buildClaudeSummary(f.state, null, TODAY).accounts.length, 0);
});

test('summary: never throws on a broken derived object', () => {
  const { s } = demo();
  const sm = buildClaudeSummary(s, { get netWorth() { throw new Error('x'); } }, TODAY);
  assert.equal(sm.netWorth.total, 0);
  assert.equal(sm.today, TODAY);
});

test('summaryChanged: null, same and different', () => {
  const { s, d } = demo();
  const sm = buildClaudeSummary(s, d, TODAY);
  assert.equal(summaryChanged(null, sm), true);
  assert.equal(summaryChanged(undefined, sm), true);
  assert.equal(summaryChanged(JSON.stringify(sm), sm), false);
  assert.equal(summaryChanged(JSON.stringify(sm), { ...sm, today: '2026-12-10' }), true);
  assert.equal(summaryChanged(42, sm), true);
});
