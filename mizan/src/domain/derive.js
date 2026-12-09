// Derived data (SPEC §6.13): one object per (state, asOf) with lazy, cached getters, so a view
// only pays for what it reads and shared computations (liquidity, zakat...) run once.
import { monthKey } from '../core/dates.js';
import { fxStatus } from '../core/fx.js';
import {
  accountBalances, averageMonthlyExpenses, debtBalances, holdingPositions, monthlySummary, netWorth,
} from './ledger.js';
import { computeLiquidity } from './liquidity.js';
import { buildAllocationPlan } from './allocation.js';
import { computePortfolio } from './portfolio.js';
import { computeZakat } from './zakat.js';
import { computePurification } from './purification.js';
import { computeDebts } from './debts.js';
import { computeGoals } from './goals.js';
import { computeBudget } from './budget.js';
import { pendingRecurring, upcomingRecurring } from './recurring.js';
import { computeInsights } from './insights.js';
import { cashflowSeries } from './reports.js';

/** Defines `name` as a getter that computes once, then replaces itself with the plain value. */
function lazy(obj, name, compute) {
  Object.defineProperty(obj, name, {
    configurable: true,
    enumerable: true,
    get() {
      const value = compute();
      Object.defineProperty(obj, name, { value, writable: false, configurable: true, enumerable: true });
      return value;
    },
  });
}

export function derive(state, asOf) {
  const d = { asOf };
  lazy(d, 'balances', () => accountBalances(state, asOf));
  lazy(d, 'positions', () => holdingPositions(state, asOf));
  lazy(d, 'debtBalances', () => debtBalances(state, asOf));
  lazy(d, 'netWorth', () => netWorth(state, asOf));
  lazy(d, 'month', () => monthlySummary(state, monthKey(asOf)));
  lazy(d, 'avgExpenses', () => averageMonthlyExpenses(state, asOf));
  lazy(d, 'liquidity', () => computeLiquidity(state, asOf));
  lazy(d, 'plan', () => buildAllocationPlan(state, asOf, { liquidity: d.liquidity }));
  lazy(d, 'portfolio', () => computePortfolio(state, asOf));
  lazy(d, 'zakat', () => computeZakat(state, asOf));
  lazy(d, 'purification', () => computePurification(state, asOf));
  lazy(d, 'debts', () => computeDebts(state, asOf));
  lazy(d, 'goals', () => computeGoals(state, asOf));
  lazy(d, 'budget', () => computeBudget(state, monthKey(asOf), asOf));
  lazy(d, 'recurringPending', () => pendingRecurring(state, asOf));
  lazy(d, 'upcomingRecurring', () => upcomingRecurring(state, asOf));
  lazy(d, 'insights', () => computeInsights(state, asOf, d));
  lazy(d, 'fx', () => fxStatus(state, asOf));
  lazy(d, 'cashflow', () => cashflowSeries(state, asOf, 12));
  return d;
}

const cache = new WeakMap();

/** Memoized derive(): one object per (state identity, asOf). A new state object means a fresh cache. */
export function getDerived(state, asOf) {
  let byDate = cache.get(state);
  if (!byDate) {
    byDate = new Map();
    cache.set(state, byDate);
  }
  let d = byDate.get(asOf);
  if (!d) {
    d = derive(state, asOf);
    byDate.set(asOf, d);
  }
  return d;
}
