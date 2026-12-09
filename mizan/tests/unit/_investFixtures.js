// Shared fixtures for the SPEC §15 tests (rebalance, advice, policy). Not a test file (no .test.js suffix).
import { egp } from './_helpers.js';

export const TODAY = '2026-12-09';

/** Every SPEC §15 holding is opened on 2026-01-01 and priced on 2026-12-01. */
export const OPENED = Object.freeze({ openingDate: '2026-01-01', priceDate: '2026-12-01' });

/** A holding whose quantity is money (unit 'money', 1 pound = 100 minor units at price 100). */
export function moneyHolding(f, assetClass, pounds, extra = {}) {
  return f.holding({
    ...OPENED, assetClass, unit: 'money', openingQuantity: pounds, price: 100, openingCost: egp(pounds), ...extra,
  });
}

/**
 * Fixture R (SPEC §15.3.3), balanced profile: gold 10 g at 4,000 EGP (cost 30,000), equity fund 300 units at
 * 100 EGP, sukuk 200 units at 100 EGP and a locked Islamic deposit of 10,000 EGP: 4,000,000 / 3,000,000 /
 * 2,000,000 / 1,000,000 minor units. splitGold: the gold as two holdings, 2.5 g first then 7.5 g (fixture S).
 * Returns the holdings by name.
 */
export function addR(f, { splitGold = false, gold = {} } = {}) {
  const out = {};
  if (splitGold) {
    out.goldSmall = f.holding({
      ...OPENED, assetClass: 'gold', name: 'ذهب صغير', unit: 'gram', openingQuantity: 2.5, price: egp(4000),
      openingCost: egp(7500), ...gold,
    });
    out.goldLarge = f.holding({
      ...OPENED, assetClass: 'gold', name: 'ذهب كبير', unit: 'gram', openingQuantity: 7.5, price: egp(4000),
      openingCost: egp(22500), ...gold,
    });
  } else {
    out.gold = f.holding({
      ...OPENED, assetClass: 'gold', name: 'ذهب', unit: 'gram', openingQuantity: 10, price: egp(4000),
      openingCost: egp(30000), ...gold,
    });
  }
  out.equity = f.holding({
    ...OPENED, assetClass: 'equity_fund', name: 'صندوق أسهم', unit: 'unit', openingQuantity: 300, price: egp(100),
    openingCost: egp(30000),
  });
  out.sukuk = f.holding({
    ...OPENED, assetClass: 'sukuk', name: 'صكوك', unit: 'unit', openingQuantity: 200, price: egp(100),
    openingCost: egp(20000),
  });
  out.deposit = moneyHolding(f, 'islamic_deposit', 10000, { name: 'شهادة إسلامية', liquidity: 'locked' });
  return out;
}

/**
 * Fixture F (SPEC §15.3.3): bank 20,000 EGP and savings (emergency) `savings` (default 100,000 EGP), both opened
 * 2026-08-01; salary 20,000 EGP on the 1st of 2026-09..12; expenses 14,000 / 15,000 / 13,000 EGP on the 10th of
 * 2026-09..11. Returns the accounts.
 */
export function addF(f, { savings = egp(100000) } = {}) {
  const bank = f.account({ type: 'bank', name: 'البنك', openingBalance: egp(20000), openingDate: '2026-08-01' });
  const saving = f.account({ type: 'savings', name: 'حساب التوفير', openingBalance: savings, openingDate: '2026-08-01' });
  for (const m of ['09', '10', '11', '12']) {
    f.tx({ type: 'income', amount: egp(20000), accountId: bank.id, categoryId: 'inc_salary', date: `2026-${m}-01` });
  }
  for (const [pounds, m] of [[14000, '09'], [15000, '10'], [13000, '11']]) {
    f.tx({ type: 'expense', amount: egp(pounds), accountId: bank.id, categoryId: 'exp_food', date: `2026-${m}-10` });
  }
  return { bank, savings: saving };
}

/** Freeze an object graph in place (purity tests: any write throws in strict mode). */
export function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}
