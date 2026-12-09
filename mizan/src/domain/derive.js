// TEMPORARY STUB written by the orchestrator so that UI work can start before the
// liquidity/allocation/reports/insights modules exist. The "reports-insights-derive"
// task owns this file and REPLACES IT ENTIRELY per docs/SPEC.md section 6.13.
// Getters for not-yet-built modules return empty placeholders with the SPEC shapes.
import { accountBalances, holdingPositions, debtBalances, netWorth, monthlySummary, averageMonthlyExpenses } from './ledger.js';
import { computePortfolio } from './portfolio.js';
import { computeZakat } from './zakat.js';
import { computePurification } from './purification.js';
import { computeDebts } from './debts.js';
import { computeGoals } from './goals.js';
import { computeBudget } from './budget.js';
import { pendingRecurring, upcomingRecurring } from './recurring.js';
import { monthKey } from '../core/dates.js';

function placeholderLiquidity(state, asOf, avgExpenses) {
  return {
    avgExpenses,
    needsEstimate: avgExpenses.source === 'none',
    operating: { accounts: [], available: 0, target: 0, minTarget: 0, daysToPayday: null, cycleFraction: 1 },
    obligations: { items: [], total: 0 },
    emergency: { accounts: [], holdings: [], current: 0, target: 0, gap: 0, targetMonths: state.settings.emergencyMonths, coverageMonths: 0, status: 'none' },
    idle: { amount: 0, byAccount: [], referenceReturnPct: 0, lostMonthlyProfit: 0, lostYearlyProfit: 0, inflationMonthlyLoss: 0 },
    deficit: 0,
    totals: { liquid: 0, earningLiquid: 0, nonEarningLiquid: 0, idleRatioPct: 0 },
    stub: true,
  };
}

export function derive(state, asOf) {
  const d = {};
  const lazy = (name, fn) => {
    Object.defineProperty(d, name, {
      enumerable: true,
      configurable: true,
      get() {
        const value = fn();
        Object.defineProperty(d, name, { value, enumerable: true });
        return value;
      },
    });
  };
  lazy('balances', () => accountBalances(state, asOf));
  lazy('positions', () => holdingPositions(state, asOf));
  lazy('debtBalances', () => debtBalances(state, asOf));
  lazy('netWorth', () => netWorth(state, asOf));
  lazy('month', () => monthlySummary(state, monthKey(asOf)));
  lazy('avgExpenses', () => averageMonthlyExpenses(state, asOf, state.settings.avgMonthsWindow));
  lazy('liquidity', () => placeholderLiquidity(state, asOf, d.avgExpenses));
  lazy('plan', () => ({
    asOf, mode: 'idle', available: 0, actions: [],
    summary: { allocated: 0, leftover: 0, expectedAnnualProfit: 0, expectedMonthlyProfit: 0, blendedReturnPct: 0 },
    warnings: [], liquidity: d.liquidity, stub: true,
  }));
  lazy('portfolio', () => computePortfolio(state, asOf));
  lazy('zakat', () => computeZakat(state, asOf));
  lazy('purification', () => computePurification(state, asOf));
  lazy('debts', () => computeDebts(state, asOf));
  lazy('goals', () => computeGoals(state, asOf));
  lazy('budget', () => computeBudget(state, monthKey(asOf), asOf));
  lazy('recurringPending', () => pendingRecurring(state, asOf));
  lazy('upcomingRecurring', () => upcomingRecurring(state, asOf));
  lazy('insights', () => []);
  lazy('cashflow', () => []);
  return d;
}

const cache = new WeakMap();

export function getDerived(state, asOf) {
  let byDate = cache.get(state);
  if (!byDate) {
    byDate = new Map();
    cache.set(state, byDate);
  }
  if (!byDate.has(asOf)) byDate.set(asOf, derive(state, asOf));
  return byDate.get(asOf);
}
