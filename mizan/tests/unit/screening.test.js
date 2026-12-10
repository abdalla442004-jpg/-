import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenStock, purificationCalc } from '../../src/domain/screening.js';
import { INVEST_DEFAULTS, PROVENANCES } from '../../src/core/investDefaults.js';
import { SOURCES, CLAIMS, sourceIdsForClaims, sourcesFor } from '../../src/core/sources.js';
import { screenCitations } from '../../src/core/adviceSources.js';
import { findUnverifiedTerms, hasUnnegatedGuarantee } from './_investTerms.js';

const near = (actual, expected, msg = '') => {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${msg} expected ${expected}, got ${actual}`);
};
const check = (r, id) => r.checks.find((c) => c.id === id);

const BASE = {
  business: 'permissible', interestDebt: 900, interestDeposits: 450, denominator: 3000, impermissibleIncome: 37,
  totalRevenue: 3000,
};

/** The screen result's own text (labels, error messages) names no outside body and promises nothing. */
function assertCleanText(r) {
  const texts = [...r.checks.map((c) => c.label), ...r.errors.map((e) => e.message)];
  for (const t of texts) {
    assert.deepEqual(findUnverifiedTerms(t, SOURCES).map(String), [], t);
    assert.equal(hasUnnegatedGuarantee(t), false, t);
  }
}

/** Provenance and citation invariants (verified ids only, whatever the registry holds). */
function assertProvenance(r) {
  assert.ok(PROVENANCES.includes(r.provenance));
  const sourceIds = new Set(SOURCES.map((s) => s.id));
  const claimIds = new Set(CLAIMS.map((c) => c.id));
  for (const id of r.sourceIds) assert.ok(sourceIds.has(id), id);
  for (const id of r.claimIds) assert.ok(claimIds.has(id), id);
}

test('1. at the boundary the debt ratio passes; every ratio is computed; purification rounds up to 1.24', () => {
  const r = screenStock(BASE);
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.thresholds, { debtPct: 30, depositsPct: 30, impermissiblePct: 5 });
  assert.equal(r.denominatorKind, 'marketCap');
  assert.deepEqual(r.checks.map((c) => c.id), ['business', 'debt', 'deposits', 'income']);
  assert.deepEqual(check(r, 'business'), { id: 'business', label: 'نشاط الشركة', valuePct: null, limitPct: null, pass: true });
  near(check(r, 'debt').valuePct, 30);
  assert.equal(check(r, 'debt').limitPct, 30);
  assert.equal(check(r, 'debt').pass, true, 'not exceeding the limit passes');
  near(check(r, 'deposits').valuePct, 15);
  near(check(r, 'income').valuePct, 37 * 100 / 3000);
  assert.equal(check(r, 'income').limitPct, 5);
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.failed, []);
  assert.equal(r.purificationPct, 1.24);
  assert.equal(r.provenance, 'mizan_default');
  assert.deepEqual(r.defaultsUsed, ['screen']);
  assert.deepEqual(r.sourceIds, sourceIdsForClaims(r.claimIds));
  assert.equal(check(r, 'debt').label, 'الديون اللي بفايدة');
  assert.equal(check(r, 'deposits').label, 'الودائع والاستثمارات اللي بفايدة');
  assert.equal(check(r, 'income').label, 'الإيراد من نشاط غير مباح');
  assertCleanText(r);
  assertProvenance(r);
});

test('2. deposits above the limit fail, with no purification percentage', () => {
  const r = screenStock({ ...BASE, interestDeposits: 1000 });
  near(check(r, 'deposits').valuePct, 100000 / 3000);
  assert.equal(check(r, 'deposits').pass, false);
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.failed, ['deposits']);
  assert.equal(r.purificationPct, null);
  assert.equal(r.ok, true, 'a failing company is not an input error');
});

test('3. debt just above 30% fails', () => {
  const r = screenStock({ ...BASE, interestDebt: 901 });
  near(check(r, 'debt').valuePct, 90100 / 3000);
  assert.ok(check(r, 'debt').valuePct > 30);
  assert.deepEqual(r.failed, ['debt']);
  assert.equal(r.verdict, 'fail');
});

test('4. unknown business and a zero denominator: incomplete, but the purification percentage is returned', () => {
  const r = screenStock({ business: 'unknown', interestDebt: 100, denominator: 0, impermissibleIncome: 10, totalRevenue: 1000 });
  assert.equal(r.ok, true);
  assert.equal(check(r, 'business').pass, null);
  assert.equal(check(r, 'debt').valuePct, null);
  assert.equal(check(r, 'debt').pass, null);
  assert.equal(check(r, 'deposits').valuePct, null);
  assert.equal(check(r, 'deposits').pass, null);
  near(check(r, 'income').valuePct, 1);
  assert.equal(check(r, 'income').pass, true);
  assert.equal(r.verdict, 'incomplete');
  assert.deepEqual(r.failed, []);
  assert.equal(r.purificationPct, 1);
});

test('5. an impermissible business fails whatever the ratios; a negative figure is an input error', () => {
  const r = screenStock({ business: 'impermissible', interestDebt: -1 });
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].field, 'interestDebt');
  assert.equal(r.errors[0].message, 'رقم غير صحيح');
  assert.equal(check(r, 'debt').valuePct, null, 'an invalid figure counts as not given');
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.failed, ['business']);
  assert.equal(r.purificationPct, null);
  assertCleanText(r);
});

test('6. threshold overrides: a valid one is used, an invalid one is reported and the default kept', () => {
  const custom = screenStock({ ...BASE, interestDebt: 990, thresholds: { debtPct: 33 } });
  assert.equal(custom.ok, true);
  assert.equal(custom.thresholds.debtPct, 33);
  near(check(custom, 'debt').valuePct, 33);
  assert.equal(check(custom, 'debt').pass, true);
  assert.equal(custom.verdict, 'pass');

  const zero = screenStock({ ...BASE, interestDebt: 990, thresholds: { debtPct: 0 } });
  assert.equal(zero.ok, false);
  assert.deepEqual(zero.errors.map((e) => e.field), ['thresholds.debtPct']);
  assert.equal(zero.thresholds.debtPct, 30);
  assert.equal(check(zero, 'debt').limitPct, 30);
  assert.equal(check(zero, 'debt').pass, false);
  assertCleanText(zero);

  for (const bad of [101, -5, Number.NaN, '20']) {
    const r = screenStock({ ...BASE, thresholds: { depositsPct: bad } });
    assert.deepEqual(r.errors.map((e) => e.field), ['thresholds.depositsPct'], String(bad));
    assert.equal(r.thresholds.depositsPct, INVEST_DEFAULTS.screen.depositsPct);
  }
  assert.equal(screenStock({ ...BASE, thresholds: { impermissiblePct: 100 } }).thresholds.impermissiblePct, 100);
});

test('7. units do not matter: (9, 30) gives the same result as (900, 3000)', () => {
  const big = screenStock({ business: 'permissible', interestDebt: 900, denominator: 3000 });
  const small = screenStock({ business: 'permissible', interestDebt: 9, denominator: 30 });
  assert.deepEqual(small, big);
  near(check(small, 'debt').valuePct, 30);
  assert.equal(check(small, 'debt').pass, true);
});

test('8. purificationCalc: dividends, optional capital gains, losses and invalid inputs', () => {
  const div = purificationCalc({ dividends: 123456, pct: 2.5 });
  assert.equal(div.ok, true);
  assert.equal(div.amount, 3086);
  assert.equal(div.base, 123456);
  assert.equal(div.fromDividends, 3086);
  assert.equal(div.fromGains, 0);
  assert.equal(div.includeGains, false);
  assert.equal(div.provenance, 'mizan_rule');
  assertProvenance(div);

  const gains = purificationCalc({ dividends: 123456, pct: 2.5, capitalGain: 1000000, includeGains: true });
  assert.equal(gains.amount, 28086);
  assert.equal(gains.base, 1123456);
  assert.equal(gains.fromDividends, 3086);
  assert.equal(gains.fromGains, 25000);
  assert.equal(gains.includeGains, true);

  assert.equal(purificationCalc({ dividends: 123456, pct: 2.5, capitalGain: -50000, includeGains: true }).amount, 3086);
  assert.equal(purificationCalc({ dividends: 123456, pct: 2.5, capitalGain: 1000000, includeGains: false }).amount, 3086);

  for (const bad of [{ dividends: 123456, pct: 101 }, { dividends: 1.5, pct: 2.5 }, { dividends: -1, pct: 2 },
    { dividends: 100, pct: Number.NaN }, { pct: 2 }, { dividends: 100, pct: 2, capitalGain: 0.5 }]) {
    const r = purificationCalc(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.amount, 0);
    assert.equal(r.base, 0);
    assert.equal(r.fromDividends, 0);
    assert.equal(r.fromGains, 0);
  }
  assert.equal(purificationCalc({ dividends: 0, pct: 0 }).ok, true);
  assert.equal(purificationCalc({ dividends: 10000, pct: 100 }).amount, 10000);
});

test('input validation: invalid figures, business values and denominator kinds are reported, missing ones are not', () => {
  const r = screenStock({
    business: 'maybe', interestDebt: 'abc', interestDeposits: Number.POSITIVE_INFINITY, denominator: '',
    denominatorKind: 'bookValue', impermissibleIncome: null, totalRevenue: undefined,
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map((e) => e.field).sort(), ['business', 'denominatorKind', 'interestDebt', 'interestDeposits']);
  assert.equal(check(r, 'business').pass, null);
  assert.equal(r.denominatorKind, 'marketCap');
  assert.equal(r.verdict, 'incomplete');
  assert.equal(r.purificationPct, null);
  assertCleanText(r);

  const assets = screenStock({ ...BASE, denominatorKind: 'totalAssets' });
  assert.equal(assets.denominatorKind, 'totalAssets');
  assert.equal(assets.ok, true);

  const empty = screenStock({});
  assert.equal(empty.ok, true);
  assert.equal(empty.verdict, 'incomplete');
  assert.deepEqual(empty.failed, []);
  assert.equal(screenStock(undefined).verdict, 'incomplete');
});

test('the inputs are not mutated', () => {
  const input = Object.freeze({ ...BASE, thresholds: Object.freeze({ debtPct: 33 }) });
  assert.doesNotThrow(() => screenStock(input));
  const calc = Object.freeze({ dividends: 100, pct: 5 });
  assert.doesNotThrow(() => purificationCalc(calc));
});

test('the result carries its context citations: verified sources, never in claimIds, the note to show with them', () => {
  const custom = screenStock({ ...BASE, thresholds: { debtPct: 33 } });
  const invalid = screenStock({ ...BASE, interestDebt: -1 });
  for (const r of [screenStock(BASE), custom, invalid, screenStock(null)]) {
    const cited = screenCitations(r);
    assert.deepEqual(r.contextClaimIds, cited.contextClaimIds);
    assert.deepEqual(r.contextSourceIds, cited.contextSourceIds);
    assert.equal(r.contextNote, cited.contextNote);
    assert.ok(r.contextClaimIds.length > 0, 'the context sources are in the registry');
    assert.deepEqual(r.contextSourceIds, sourceIdsForClaims(r.contextClaimIds));
    assert.ok(r.contextNote.length > 0);
    for (const id of r.contextClaimIds) {
      assert.ok(CLAIMS.some((c) => c.id === id), id);
      assert.equal(r.claimIds.includes(id), false, 'context sets no ratios');
    }
    assert.deepEqual(findUnverifiedTerms(r.contextNote, sourcesFor(r.contextSourceIds)).map(String), []);
  }
  // other thresholds lose the ratio claim, never the context
  assert.deepEqual(custom.claimIds, []);
  assert.deepEqual(custom.contextSourceIds, screenStock(BASE).contextSourceIds);
});
