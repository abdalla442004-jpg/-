import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClaudeSummary, summaryChanged } from '../../src/claude/summary.js';
import { buildDemoState } from '../../src/data/demo.js';
import { getDerived } from '../../src/domain/derive.js';
import { fixture } from './_helpers.js';
import { INVESTING_MAX_CHARS } from '../../src/claude/summary.js';
import { getAdvice } from '../../src/domain/advice.js';
import { SOURCES, sourceById } from '../../src/core/sources.js';
import { RISK_PROFILES } from '../../src/core/constants.js';
import { addF, addR, moneyHolding } from './_investFixtures.js';
import { findUnverifiedTerms, hasUnnegatedGuarantee } from './_investTerms.js';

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

// ----- investing (SPEC 15.5) -----

const INVESTING_KEYS = ['currency', 'profile', 'target', 'longTerm', 'readiness', 'rebalance', 'contribution', 'concentration',
  'advice', 'sources', 'basis'];
const SOURCE_KEYS = ['id', 'name', 'publisher', 'title', 'url'];
const DIRECTION_MARK = /[\u2066-\u2069\u200e\u200f\u202a-\u202e]/;
const plain = (s) => String(s ?? '').replace(new RegExp(DIRECTION_MARK.source, 'g'), '').trim();
const oneDp = (n) => typeof n === 'number' && Number.isFinite(n) && Math.round(n * 10) / 10 === n;

/** A shown text is the domain text, or its start cut with "…". */
function assertCut(shown, full, label) {
  if (shown === full) return;
  assert.ok(shown.endsWith('…'), `${label} cut without "…"`);
  assert.ok(full.startsWith(shown.slice(0, -1)), `${label} is not a prefix of the domain text`);
}

/** SPEC 15.5 invariants of summary.investing, checked against getAdvice(state, TODAY). */
function assertInvesting(inv, state) {
  const a = getAdvice(state, TODAY);
  assert.deepEqual(Object.keys(inv), INVESTING_KEYS);
  const json = JSON.stringify(inv);
  assert.ok(INVESTING_MAX_CHARS <= 4096);
  assert.ok(json.length <= INVESTING_MAX_CHARS, `investing is ${json.length} chars`);
  assert.deepEqual(JSON.parse(json), inv, 'plain JSON');
  assert.equal(DIRECTION_MARK.test(json), false, 'no direction marks');
  assert.equal(inv.currency, a.currency);
  assert.equal(inv.basis, 'mizan_calculations_and_defaults');
  // profile and target
  assert.ok(inv.profile.key === null || Object.hasOwn(RISK_PROFILES, inv.profile.key), String(inv.profile.key));
  assert.ok(['quiz', 'default', 'custom'].includes(inv.profile.source), inv.profile.source);
  assert.equal(inv.profile.label, inv.profile.key === null ? null : RISK_PROFILES[inv.profile.key].label);
  assert.deepEqual(Object.keys(inv.target), Object.keys(a.rebalance.target));
  for (const [cls, pct] of Object.entries(inv.target)) {
    assert.ok(oneDp(pct) && Math.abs(pct - a.rebalance.target[cls]) <= 0.05, cls);
  }
  // long-term portfolio and readiness
  assert.equal(inv.longTerm.value, a.rebalance.universe.value);
  assert.ok(Number.isInteger(inv.longTerm.value));
  assert.ok(oneDp(inv.longTerm.maxAbsDriftPct) && Math.abs(inv.longTerm.maxAbsDriftPct - a.rebalance.before.maxAbsDriftPct) <= 0.05);
  assert.equal(inv.longTerm.bandPct, a.rebalance.bandPct);
  assert.equal(inv.longTerm.withinBand, a.rebalance.before.outsideBand.length === 0);
  assert.equal(inv.readiness.ready, a.readiness.ready);
  assert.deepEqual(inv.readiness.items, a.readiness.items.map((x) => ({ id: x.id, status: x.status })));
  // rebalance, contribution and concentration: the domain rows in order, possibly cut short
  assert.equal(inv.rebalance.status, a.rebalance.status);
  assert.deepEqual(Object.keys(inv.rebalance), ['status', 'buys', 'exits']);
  assert.ok(inv.rebalance.buys.length <= a.rebalance.buys.length && inv.rebalance.exits.length <= a.rebalance.exits.length);
  inv.rebalance.buys.forEach((b, i) => {
    assert.deepEqual(b, { assetClass: a.rebalance.buys[i].assetClass, amount: a.rebalance.buys[i].amount });
    assert.ok(Number.isInteger(b.amount));
  });
  inv.rebalance.exits.forEach((x, i) => {
    const ex = a.rebalance.exits[i];
    assert.deepEqual(Object.keys(x), ['id', 'name', 'value']);
    assert.equal(x.id, ex.holdingId);
    assert.equal(x.value, ex.value);
    assertCut(x.name, plain(ex.name), `exit ${x.id}`);
  });
  assert.equal(inv.contribution.amount, a.contribution.amount);
  assert.ok(Number.isInteger(inv.contribution.amount));
  assert.equal(inv.contribution.source, a.contribution.suggested.source);
  assert.ok(inv.concentration.length <= a.concentration.items.length);
  inv.concentration.forEach((c, i) => {
    const x = a.concentration.items[i];
    assert.deepEqual(Object.keys(c), ['kind', 'id', 'label', 'pct', 'limitPct']);
    assert.deepEqual([c.kind, c.id, c.limitPct], [x.kind, x.id, x.limitPct]);
    assert.ok(oneDp(c.pct));
  });
  // advice: the top items of getAdvice in their order, body <= 200 chars
  assert.ok(inv.advice.length <= 5);
  assert.deepEqual(inv.advice.map((x) => x.id), a.items.slice(0, inv.advice.length).map((x) => x.id));
  const cited = [];
  for (const row of inv.advice) {
    const it = a.items.find((x) => x.id === row.id);
    assert.ok(Object.keys(row).every((k) => ['id', 'tone', 'title', 'body', 'sourceIds'].includes(k)), row.id);
    assert.equal(row.tone, it.tone);
    assert.ok(row.title.length > 0 && row.body.length > 0 && row.body.length <= 200, row.id);
    assertCut(row.title, plain(it.title), `${row.id} title`);
    assertCut(row.body, plain(it.body), `${row.id} body`);
    for (const text of [row.title, row.body]) {
      assert.deepEqual(findUnverifiedTerms(text, SOURCES).map(String), [], text);
      assert.equal(hasUnnegatedGuarantee(text), false, text);
    }
    if ('sourceIds' in row) {
      assert.ok(row.sourceIds.length > 0, row.id);
      for (const id of row.sourceIds) {
        assert.ok(it.sourceIds.includes(id), `${row.id} cites ${id}`);
        if (!cited.includes(id)) cited.push(id);
      }
    }
  }
  // sources: verified (in SOURCES), exactly those the shown advice cites, fields copied from SOURCES
  assert.deepEqual(inv.sources.map((s) => s.id), cited);
  for (const s of inv.sources) {
    const full = sourceById(s.id);
    assert.ok(full && SOURCES.includes(full), s.id);
    for (const [k, v] of Object.entries(s)) {
      assert.ok(SOURCE_KEYS.includes(k), k);
      assert.equal(v, full[k], `${s.id}.${k}`);
    }
  }
  assert.deepEqual(findUnverifiedTerms(json, SOURCES).map(String), []);
}

test('summary: investing section (SPEC 15.5) on the demo: shape, numbers from getAdvice, under 4 KB', () => {
  const { s, d } = demo();
  const sm = buildClaudeSummary(s, d, TODAY);
  assert.ok(sm.investing, 'present');
  assertInvesting(sm.investing, s);
  const a = getAdvice(s, TODAY);
  assert.equal(sm.investing.advice.length, Math.min(5, a.items.length));
  assert.equal(sm.investing.readiness.items.length, 6);
  for (const src of sm.investing.sources) assert.deepEqual(Object.keys(src), SOURCE_KEYS);
  assert.equal(buildClaudeSummary(s, null, TODAY).investing.basis, 'mizan_calculations_and_defaults');
});

test('summary: investing on an empty state', () => {
  const f = fixture({ today: TODAY });
  const inv = buildClaudeSummary(f.state, null, TODAY).investing;
  assertInvesting(inv, f.state);
  assert.equal(inv.rebalance.status, 'empty');
  assert.equal(inv.longTerm.value, 0);
  assert.deepEqual(inv.rebalance.exits, []);
  assert.deepEqual(inv.concentration, []);
});

test('summary: investing cuts long text and long lists to stay under 4 KB', () => {
  // three holdings to review with long names: the advice that lists them is cut to 200 chars with "…"
  const f = fixture({ today: TODAY });
  addF(f);
  for (let i = 0; i < 3; i += 1) {
    moneyHolding(f, 'equity_fund', 20000, { name: `صندوق باسم طويل جدًا رقم ${i} `.repeat(6), shariaStatus: 'review' });
  }
  const inv = buildClaudeSummary(f.state, null, TODAY).investing;
  assertInvesting(inv, f.state);
  assert.ok(inv.advice.some((x) => x.body.length <= 200 && x.body.endsWith('…')), 'a long body is cut');

  // forty holdings to exit with long names: lists (and, if needed, advice and sources) are cut; the section still fits
  const g = fixture({ today: TODAY });
  addF(g);
  addR(g);
  for (let i = 0; i < 40; i += 1) {
    moneyHolding(g, 'stock', 1000 + i, { name: `سهم شركة باسم طويل جدًا رقم ${i} `.repeat(5), shariaStatus: 'noncompliant' });
  }
  const big = buildClaudeSummary(g.state, null, TODAY).investing;
  assertInvesting(big, g.state);
  assert.equal(getAdvice(g.state, TODAY).rebalance.exits.length, 40);
  assert.ok(big.rebalance.exits.length < 40);
  assert.ok(big.rebalance.exits.every((x) => x.name.length <= 60));
});
