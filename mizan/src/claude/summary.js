// The summary doc Claude reads from data/users/<uid>/summary (SPEC 14.3).
// buildClaudeSummary(state, d, today) is pure and deterministic: no clock, no ids generated, no functions, so the same
// state always gives the same JSON (the integration only writes when summaryChanged says so).
// All amounts are integer minor units (piasters / halalas) and every section names its currency.
// Reads the SPEC 13 shapes defensively (x.currency ?? base, balanceBase ?? converted, ...).
import { monthKey, addDays } from '../core/dates.js';
import { isCurrencyCode } from '../core/currencies.js';
import { baseCurrency, fxStatus, toBase } from '../core/fx.js';
import { getDerived } from '../domain/derive.js';
import { RISK_PROFILES } from '../core/constants.js';
import { getAdvice } from '../domain/advice.js';

export const SUMMARY_VERSION = 1;

const BIDI = /[⁦-⁩‎‏‪-‮]/g;
const clean = (s) => String(s ?? '').replace(BIDI, '').trim();
const int = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n)) : 0);
const round1 = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n) * 10) / 10 : 0);
const safe = (fn, fallback) => { try { const v = fn(); return v === undefined ? fallback : v; } catch { return fallback; } };

/** True when `next` differs from the JSON string that was written last (prevJson may be null/undefined). */
export function summaryChanged(prevJson, next) {
  return typeof prevJson !== 'string' || prevJson !== JSON.stringify(next);
}

export function buildClaudeSummary(state, d, today) {
  const st = state || {};
  const settings = st.settings || {};
  const base = baseCurrency(settings);
  const derived = d || safe(() => getDerived(st, today), {});
  const cur = (x) => (x && isCurrencyCode(x.currency) ? x.currency : base);
  const toB = (minor, currency) => safe(() => toBase(int(minor), currency, settings, today), int(minor));
  const catName = new Map((st.categories || []).map((c) => [c.id, c.name]));
  const accCur = new Map((st.accounts || []).map((a) => [a.id, cur(a)]));

  // ----- net worth -------------------------------------------------------------------------------
  const nw = safe(() => derived.netWorth, null) || {};
  const netWorth = {
    currency: base,
    total: int(nw.total), cash: int(nw.cash), investments: int(nw.investments),
    receivables: int(nw.receivables), liabilities: int(nw.liabilities),
  };
  if (nw.byCurrency && typeof nw.byCurrency === 'object') {
    netWorth.byCurrency = {};
    for (const code of Object.keys(nw.byCurrency).sort()) {
      const b = nw.byCurrency[code] || {};
      netWorth.byCurrency[code] = { total: int(b.total), cash: int(b.cash), investments: int(b.investments), receivables: int(b.receivables), liabilities: int(b.liabilities) };
    }
  }

  // ----- fx --------------------------------------------------------------------------------------
  const fxs = safe(() => derived.fx, null) || safe(() => fxStatus(st, today), { base, rates: [] });
  const fx = {
    base,
    rates: (fxs.rates || []).filter((r) => r.inUse || !r.estimated).map((r) => ({
      currency: r.code, egpPerUnit: r.rate, date: r.date || null, estimated: !!r.estimated, stale: !!r.stale, missing: !!r.missing,
    })),
  };

  // ----- accounts --------------------------------------------------------------------------------
  const balances = safe(() => derived.balances, {}) || {};
  const accounts = (st.accounts || []).filter((a) => !a.archived).map((a) => {
    const c = cur(a);
    const balance = int(balances[a.id]);
    return { id: a.id, name: a.name, type: a.type, currency: c, balance, balanceBase: toB(balance, c) };
  });

  // ----- month -----------------------------------------------------------------------------------
  const m = safe(() => derived.month, null) || {};
  const byCat = m.byCategory || {};
  const month = {
    key: m.month || monthKey(today), currency: base,
    income: int(m.income), expenses: int(m.expenses), giving: int(m.giving), net: int(m.net),
    savingsRatePct: round1(m.savingsRate),
    topCategories: Object.keys(byCat).map((id) => ({ id, name: catName.get(id) || 'غير مصنّف', amount: int(byCat[id]) }))
      .sort((a, b) => b.amount - a.amount || (a.id < b.id ? -1 : 1)).slice(0, 5),
  };

  // ----- budgets ---------------------------------------------------------------------------------
  const bud = safe(() => derived.budget, null) || {};
  const budgets = {
    currency: base,
    total: { budget: int(bud.totals && bud.totals.budget), spent: int(bud.totals && bud.totals.spent), remaining: int(bud.totals && bud.totals.remaining) },
    items: (bud.items || []).filter((i) => int(i.budget) > 0).slice(0, 15).map((i) => ({
      id: i.category && i.category.id, name: i.category && i.category.name,
      budget: int(i.budget), spent: int(i.spent), remaining: int(i.remaining), status: i.status || null,
    })),
  };

  // ----- liquidity -------------------------------------------------------------------------------
  const lq = safe(() => derived.liquidity, null) || {};
  const em = lq.emergency || {};
  const liquidity = {
    currency: base,
    available: int(lq.operating && lq.operating.available), target: int(lq.operating && lq.operating.target),
    idle: int(lq.idle && lq.idle.amount), deficit: int(lq.deficit),
    lostMonthlyProfitIfIdle: int(lq.idle && lq.idle.lostMonthlyProfit),
    emergency: { current: int(em.current), target: int(em.target), coverageMonths: round1(em.coverageMonths), targetMonths: em.targetMonths ?? null },
  };

  // ----- zakat and purification --------------------------------------------------------------------
  const z = safe(() => derived.zakat, null) || {};
  const zakat = {
    currency: base,
    status: (z.hawl && z.hawl.status) || null, aboveNisab: !!z.aboveNisab,
    due: int(z.due), remaining: int(z.remainingCurrent), paid: int(z.paidCurrent),
    hawlEnd: (z.hawl && z.hawl.dueDate) || null, hawlEndHijri: (z.hawl && z.hawl.dueDateHijri) || null,
    nisab: int(z.nisab && z.nisab.value), nisabBasis: (z.nisab && z.nisab.basis) || null,
  };
  const pu = safe(() => derived.purification, null) || {};
  const purification = { currency: base, remaining: int(pu.remainingBase ?? pu.remaining) };

  // ----- goals -----------------------------------------------------------------------------------
  const goals = (safe(() => derived.goals, []) || []).map((g) => ({
    id: g.goal.id, name: g.goal.name, currency: cur(g.goal),
    current: int(g.current), target: int(g.goal.targetAmount), pct: round1(g.progressPct),
    targetDate: g.goal.targetDate || null, status: g.status || null,
  }));

  // ----- debts -----------------------------------------------------------------------------------
  const dbt = safe(() => derived.debts, null) || {};
  const debts = (dbt.items || []).filter((x) => !x.debt.closed).map((x) => {
    const c = cur(x.debt);
    return {
      id: x.debt.id, direction: x.debt.direction, person: x.debt.person, kind: x.debt.kind, currency: c,
      outstanding: int(x.outstanding), outstandingBase: toB(x.outstanding, c),
      nextDue: x.nextDue ? { date: x.nextDue.date, amount: int(x.nextDue.amount) } : null, overdue: !!x.isOverdue,
    };
  });

  // ----- upcoming (next 30 days) -----------------------------------------------------------------
  const horizon = addDays(today, 30);
  const upcoming = [];
  const pushRule = (e, pending) => {
    const t = (e.rule && e.rule.template) || {};
    upcoming.push({
      date: e.date, kind: 'recurring', title: e.rule.name, type: t.type, pending,
      amount: int(e.amount ?? t.amount), currency: accCur.get(t.accountId) || base,
    });
  };
  for (const e of safe(() => derived.recurringPending, []) || []) pushRule(e, true);
  for (const e of safe(() => derived.upcomingRecurring, []) || []) pushRule(e, false);
  for (const x of dbt.items || []) {
    if (x.debt.closed || !x.nextDue || !x.nextDue.date || x.nextDue.date > horizon) continue;
    upcoming.push({
      date: x.nextDue.date, kind: 'debt', title: x.debt.person, type: x.debt.direction === 'i_owe' ? 'repay_out' : 'repay_in',
      pending: false, amount: int(x.nextDue.amount), currency: cur(x.debt),
    });
  }
  if (zakat.hawlEnd && zakat.hawlEnd <= horizon && zakat.remaining > 0) {
    upcoming.push({ date: zakat.hawlEnd, kind: 'zakat', title: 'زكاة', type: 'zakat', pending: false, amount: zakat.remaining, currency: base });
  }
  upcoming.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.title < b.title ? -1 : 1)));

  // ----- insights, categories, holdings ---------------------------------------------------------
  const insights = (safe(() => derived.insights, []) || []).slice(0, 5).map((i) => ({
    id: i.id, severity: i.severity, title: clean(i.title), message: clean(i.message).slice(0, 200),
  }));
  const categories = (st.categories || []).filter((c) => !c.archived).map((c) => ({ id: c.id, name: c.name, kind: c.kind }));
  const positions = safe(() => derived.positions, {}) || {};
  const holdings = (st.holdings || []).filter((x) => !x.archived).slice(0, 40).map((x) => {
    const p = positions[x.id] || {};
    const c = cur(x);
    const value = int(p.value);
    return { id: x.id, name: x.name, assetClass: x.assetClass, currency: c, value, valueBase: p.valueBase !== undefined ? int(p.valueBase) : toB(value, c) };
  });

  return {
    v: SUMMARY_VERSION, app: 'mizan', updatedAt: (st.meta && st.meta.updatedAt) || null, today, baseCurrency: base,
    note: 'Amounts are integer minor units (100 = 1 pound or riyal). Each section names its currency; *Base fields are in baseCurrency.',
    fx, netWorth, accounts, month, budgets, liquidity, zakat, purification, goals, debts,
    upcoming: upcoming.slice(0, 20), insights, categories, holdings,
  };
}
