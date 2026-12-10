// The summary doc Claude reads from data/users/<uid>/summary (SPEC 14.3).
// buildClaudeSummary(state, d, today) is pure and deterministic: no clock, no ids generated, no functions, so the same
// state always gives the same JSON (the integration only writes when summaryChanged says so).
// All amounts are integer minor units (piasters / halalas) and every section names its currency.
// Reads the SPEC 13 shapes defensively (x.currency ?? base, balanceBase ?? converted, ...).
import { monthKey, addDays, isValidISO } from '../core/dates.js';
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

// ----- zakat per currency (SPEC 13) -------------------------------------------------------------------
// Zakat is owed in the currency of the wealth it is due on (a riyal balance owes riyals), so the base-currency totals
// alone cannot answer "how much do I still owe in riyals". Shared by the summary's zakat section and the assistant's
// getZakatDetails tool so both read the same figures.
export const ZAKAT_RECORDS_MAX = 3;

/** { [code]: minor } for catalog currencies with a positive amount, in the domain's order (base currency first). */
function amountsByCurrency(by) {
  const out = {};
  for (const [code, v] of Object.entries(by && typeof by === 'object' ? by : {})) {
    if (isCurrencyCode(code) && int(v) > 0) out[code] = int(v);
  }
  return out;
}

/** { [code]: { due, paid, remaining, remainingBase } }: native minor units, remainingBase in the base currency. */
function figuresByCurrency(by) {
  const out = {};
  for (const [code, r] of Object.entries(by && typeof by === 'object' ? by : {})) {
    if (!isCurrencyCode(code) || !r || typeof r !== 'object') continue;
    out[code] = { due: int(r.due), paid: int(r.paid), remaining: int(r.remaining), remainingBase: int(r.remainingBase) };
  }
  return out;
}

/**
 * The per-currency part of a computeZakat result `z`: dueByCurrency (the current hawl's due split by the currency it
 * is owed in), currentByCurrency (what the current hawl's payments settled and what is left, per currency; empty once
 * a record of the current hawl is saved, because that record then tracks it), unpaidRecordsTotal (base currency) and
 * unpaidRecords: saved hawls with zakat still owed, newest first, at most `max`, each { hawlEnd, currency, due, paid,
 * remaining, remainingBase, byCurrency } (due, paid and remaining in the record's own currency).
 */
export function zakatByCurrency(z, max = ZAKAT_RECORDS_MAX) {
  const zz = z && typeof z === 'object' ? z : {};
  const seen = new Set();
  const unpaidRecords = [];
  for (const r of Array.isArray(zz.records) ? zz.records : []) {
    if (!r || typeof r !== 'object') continue;
    const rec = (r.record && typeof r.record === 'object') ? r.record : {};
    const key = isValidISO(rec.hawlEnd) ? rec.hawlEnd : null;
    if (key && seen.has(key)) continue; // two records of one hawl share its payments: listed once, as the domain counts it
    if (key) seen.add(key);
    if (!(int(r.remainingBase) > 0 || int(r.remaining) > 0) || unpaidRecords.length >= max) continue;
    unpaidRecords.push({
      hawlEnd: key, currency: isCurrencyCode(r.currency) ? r.currency : null,
      due: int(rec.due), paid: int(r.paid), remaining: int(r.remaining), remainingBase: int(r.remainingBase),
      byCurrency: figuresByCurrency(r.byCurrency),
    });
  }
  return {
    dueByCurrency: amountsByCurrency(zz.dueByCurrency),
    currentByCurrency: figuresByCurrency(zz.currentByCurrency),
    unpaidRecordsTotal: int(zz.unpaidRecordsTotal),
    unpaidRecords,
  };
}

/** True when `next` differs from the JSON string that was written last (prevJson may be null/undefined). */
export function summaryChanged(prevJson, next) {
  return typeof prevJson !== 'string' || prevJson !== JSON.stringify(next);
}

// ----- investing (SPEC 15.5) -------------------------------------------------------------------------
// An optional, additive section (SUMMARY_VERSION is unchanged) built from getAdvice(state, today), at most
// INVESTING_MAX_CHARS of JSON. Every number in it is a Mizan calculation from the user's data or a Mizan default
// (`basis`). `sources` lists only verified sources (src/core/sources.js) cited by the advice rows shown, in advice
// order; a row that cites one lists it in `sourceIds` (the source backs the row's principle, not Mizan's numbers).
export const INVESTING_MAX_CHARS = 4096;
const SOURCE_FIELDS = ['id', 'name', 'publisher', 'title', 'url'];

/** Text without bidi marks, at most `max` characters (an ellipsis marks a cut). */
function cutText(s, max) {
  const c = clean(s);
  return c.length > max ? `${c.slice(0, Math.max(0, max - 1)).trimEnd()}…` : c;
}

function investingSection(state, today) {
  const a = getAdvice(state, today);
  const rb = a.rebalance;
  const risk = (a.readiness.items.find((x) => x.id === 'risk_profile') || {}).data || {};
  const key = Object.prototype.hasOwnProperty.call(RISK_PROFILES, risk.profile) ? risk.profile : null;
  let source = 'default';
  if (risk.custom) source = 'custom';
  else if (risk.total > 0 && risk.answered === risk.total) source = 'quiz';
  const target = {};
  for (const cls of Object.keys(rb.target || {})) target[cls] = round1(rb.target[cls]);
  const known = new Map((a.sources || []).map((s) => [s.id, s]));

  // Trimmed step by step (below) until the JSON fits: shorter bodies, shorter lists, fewer source fields, fewer rows.
  const fit = { shown: 5, bodyMax: 200, list: 20, fields: SOURCE_FIELDS };
  const render = () => {
    const advice = a.items.slice(0, fit.shown).map((x) => {
      const row = { id: x.id, tone: x.tone, title: cutText(x.title, 100), body: cutText(x.body, fit.bodyMax) };
      const cited = (x.sourceIds || []).filter((id) => known.has(id));
      if (cited.length) row.sourceIds = cited;
      return row;
    });
    const ids = [];
    for (const row of advice) for (const id of row.sourceIds || []) if (!ids.includes(id)) ids.push(id);
    return {
      currency: a.currency,
      profile: { key, label: key ? RISK_PROFILES[key].label : null, source },
      target,
      longTerm: {
        value: int(rb.universe.value), maxAbsDriftPct: round1(rb.before.maxAbsDriftPct), bandPct: rb.bandPct,
        withinBand: rb.before.outsideBand.length === 0,
      },
      readiness: { ready: !!a.readiness.ready, items: a.readiness.items.map((x) => ({ id: x.id, status: x.status })) },
      rebalance: {
        status: rb.status,
        buys: rb.buys.slice(0, fit.list).map((b) => ({ assetClass: b.assetClass, amount: int(b.amount) })),
        exits: rb.exits.slice(0, fit.list).map((x) => ({ id: x.holdingId, name: cutText(x.name, 60), value: int(x.value) })),
      },
      contribution: { amount: int(a.contribution.amount), source: a.contribution.suggested.source },
      concentration: a.concentration.items.slice(0, fit.list).map((x) => ({
        kind: x.kind, id: x.id, label: cutText(x.label, 60), pct: round1(x.pct), limitPct: x.limitPct,
      })),
      advice,
      sources: ids.map((id) => Object.fromEntries(fit.fields.map((f) => [f, known.get(id)[f] ?? null]))),
      basis: 'mizan_calculations_and_defaults',
    };
  };
  const steps = [
    () => { fit.bodyMax = 140; },
    () => { fit.list = 3; },
    () => { fit.fields = ['id', 'name', 'publisher', 'url']; },
    () => { fit.shown = 3; },
    () => { fit.bodyMax = 80; fit.fields = ['id', 'publisher', 'url']; },
    () => { fit.shown = 1; fit.list = 1; },
    () => { fit.shown = 0; fit.list = 0; },
  ];
  let out = render();
  for (const step of steps) {
    if (JSON.stringify(out).length <= INVESTING_MAX_CHARS) break;
    step();
    out = render();
  }
  return out;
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
    nisabGoldKarat: (z.nisab && z.nisab.karat) || null, // 21 | 24 on the gold basis (85 g of that karat), null on silver
    ...safe(() => zakatByCurrency(z), {}),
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

  // ----- investing (SPEC 15.5): optional; left out when the advice cannot be built ---------------
  const investing = safe(() => investingSection(st, today), null);

  return {
    v: SUMMARY_VERSION, app: 'mizan', updatedAt: (st.meta && st.meta.updatedAt) || null, today, baseCurrency: base,
    note: 'Amounts are integer minor units (100 = 1 pound or riyal). Each section names its currency; *Base fields are in baseCurrency.',
    fx, netWorth, accounts, month, budgets, liquidity, zakat, purification, goals, debts,
    upcoming: upcoming.slice(0, 20), insights, categories, holdings,
    ...(investing ? { investing } : {}),
  };
}
