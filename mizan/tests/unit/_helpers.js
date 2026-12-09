// Shared test fixture builder. Not a test file (no .test.js suffix).
import {
  createEmptyState, makeAccount, makeTransaction, makeHolding, makeDebt, makeGoal, makeRecurring,
} from '../../src/core/schema.js';
import { makeSeqUid } from '../../src/core/ids.js';

/**
 * const f = fixture({ today: '2026-12-09', settings: { estimatedMonthlyExpenses: 1000000 } });
 * const cash = f.account({ type: 'cash', openingBalance: 500000 });
 * f.tx({ type: 'expense', amount: 10000, accountId: cash.id, categoryId: 'exp_food', date: '2026-12-01' });
 * f.state -> the full state object
 */
export function fixture({ today = '2026-12-09', settings = {} } = {}) {
  const uid = makeSeqUid();
  let tick = 0;
  let state = null;
  const env = () => {
    tick += 1;
    const e = { uid, now: `${today}T09:00:${String(tick % 60).padStart(2, '0')}.${String(tick).padStart(3, '0').slice(-3)}Z`, today };
    // like the reducer: a new account/holding/debt/goal without a currency is in the base currency
    if (state) e.currency = state.settings.currency;
    return e;
  };
  state = createEmptyState(env());
  Object.assign(state.settings, settings);
  const push = (coll, item) => { state[coll].push(item); return item; };
  return {
    state,
    today,
    uid,
    env,
    account: (d) => push('accounts', makeAccount(d, env())),
    tx: (d) => push('transactions', makeTransaction(d, env())),
    holding: (d) => push('holdings', makeHolding(d, env())),
    debt: (d) => push('debts', makeDebt(d, env())),
    goal: (d) => push('goals', makeGoal(d, env())),
    recurring: (d) => push('recurring', makeRecurring(d, env())),
  };
}

/** Pounds -> minor units, for readable tests: egp(1250.5) === 125050 */
export const egp = (pounds) => Math.round(pounds * 100);

/** Riyals -> minor units (halalas), for readable tests: sar(10.25) === 1025 */
export const sar = (riyals) => Math.round(riyals * 100);

/**
 * A fresh settings.fxRates list for SAR (EGP per riyal): 14 from 2026-10-01, 14.2 from 2026-11-01, 14.33 from
 * 2026-12-07. A new array on every call (fx.js caches lookups per array), so a test may change it freely.
 */
export function sarRates() {
  return [
    { date: '2026-10-01', currency: 'SAR', rate: 14 },
    { date: '2026-11-01', currency: 'SAR', rate: 14.2 },
    { date: '2026-12-07', currency: 'SAR', rate: 14.33 },
  ];
}
