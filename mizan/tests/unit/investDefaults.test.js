import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp } from './_helpers.js';
import { INVEST_DEFAULTS, PROVENANCES } from '../../src/core/investDefaults.js';
import { ASSET_CLASSES } from '../../src/core/constants.js';
import * as portfolioModule from '../../src/domain/portfolio.js';

const TODAY = '2026-12-09';

/**
 * Balanced profile (deposit 20, money market 5, sukuk 20, gold 20, equity 35) with 100,000 EGP of long-term
 * money where gold holds `goldPounds` and the equity fund the rest of its 55,000 EGP share: gold 25,000 makes the
 * largest drift exactly 5 points (gold +5, equity -5).
 */
function longTermWithGold(goldPounds) {
  const f = fixture({ today: TODAY });
  const base = { openingDate: '2026-01-01', priceDate: '2026-12-01' };
  const money = (assetClass, pounds) => f.holding({
    ...base, assetClass, unit: 'money', openingQuantity: pounds, openingCost: egp(pounds), price: 100,
  });
  money('islamic_deposit', 20000);
  money('money_market', 5000);
  money('sukuk', 20000);
  money('gold', goldPounds);
  money('equity_fund', 55000 - goldPounds);
  return portfolioModule.computePortfolio(f.state, TODAY).longTerm;
}

test('the defaults are frozen and hold the SPEC values', () => {
  assert.ok(Object.isFrozen(INVEST_DEFAULTS));
  assert.ok(Object.isFrozen(INVEST_DEFAULTS.screen));
  assert.ok(Object.isFrozen(INVEST_DEFAULTS.soonMoneyMaxRisk));
  assert.ok(Object.isFrozen(INVEST_DEFAULTS.singleHoldingClasses));
  assert.equal(INVEST_DEFAULTS.rebalanceBandPct, 5);
  assert.equal(INVEST_DEFAULTS.singleHoldingMaxPct, 10);
  assert.deepEqual([...INVEST_DEFAULTS.singleHoldingClasses], ['stock', 'business']);
  assert.equal(INVEST_DEFAULTS.volatileRiskMin, 3);
  assert.equal(INVEST_DEFAULTS.volatileClassMaxPct, 50);
  assert.equal(INVEST_DEFAULTS.concentrationMinTotalMultiple, 20);
  assert.deepEqual({ ...INVEST_DEFAULTS.soonMoneyMaxRisk }, { emergency: 2, short: 2, medium: 3 });
  assert.equal(INVEST_DEFAULTS.savingsLookbackMonths, 3);
  assert.equal(INVEST_DEFAULTS.monthsToBandCap, 120);
  assert.equal(INVEST_DEFAULTS.reviewEveryMonths, 12);
  assert.deepEqual({ ...INVEST_DEFAULTS.screen }, { debtPct: 30, depositsPct: 30, impermissiblePct: 5 });
  for (const cls of INVEST_DEFAULTS.singleHoldingClasses) assert.ok(ASSET_CLASSES[cls], `${cls} is an asset class`);
});

test('provenances are the five SPEC kinds, frozen', () => {
  assert.ok(Object.isFrozen(PROVENANCES));
  assert.deepEqual([...PROVENANCES], ['source', 'data', 'mizan_default', 'mizan_rule', 'mizan_guidance']);
});

test('the rebalance band equals the portfolio threshold: a drift of exactly 5 points is inside, 5.01 is outside', () => {
  // portfolio.js keeps REBALANCE_THRESHOLD_PCT private today; when it is exported, it must equal the band.
  if (portfolioModule.REBALANCE_THRESHOLD_PCT !== undefined) {
    assert.equal(INVEST_DEFAULTS.rebalanceBandPct, portfolioModule.REBALANCE_THRESHOLD_PCT);
  }
  assert.equal(INVEST_DEFAULTS.rebalanceBandPct, 5);

  const atBand = longTermWithGold(25000);
  assert.equal(atBand.value, egp(100000));
  assert.equal(atBand.maxAbsDriftPct, 5);
  assert.equal(atBand.needsRebalance, false, 'exactly at the band: no rebalancing');

  const above = longTermWithGold(25010);
  assert.ok(above.maxAbsDriftPct > 5 && above.maxAbsDriftPct < 5.02, `drift ${above.maxAbsDriftPct}`);
  assert.equal(above.needsRebalance, true, '5.01 points: rebalancing needed');
});
