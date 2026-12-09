// Purification (تطهير): riba interest received and the impermissible share of investment profits.
// That money is not the user's income: it is given away to public-benefit causes without
// intending reward (SPEC §6.3, §11). Pure functions; amounts in minor units.
import { percentOf } from '../core/money.js';
import { END_OF_TIME, holdingPositions } from './ledger.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const NOTE = {
  interest: 'فوائد ربوية: ليست دخلًا لك، فتخلّص منها كاملة في المصالح العامة ووجوه الخير بنية التخلص منها لا بنية الصدقة.',
  income: 'تطهير نسبة الإيرادات غير المشروعة من العوائد الموزعة.',
  incomeAndGains: 'تطهير نسبة الإيرادات غير المشروعة من العوائد الموزعة والأرباح الرأسمالية المحققة.',
  noncompliant: 'استثمار غير متوافق مع الشريعة: يجب الخروج منه في أقرب فرصة والتخلص من عوائده المحرّمة كاملة، والأحوط التخلص من أرباحه الرأسمالية أيضًا والاكتفاء برأس المال.',
  needsPct: 'سجّلت أرباحًا من هذا الاستثمار ولم تحدد نسبة التطهير: اعرف نسبة الإيرادات غير المشروعة من جهة الفحص الشرعي أو تقرير الصندوق وأدخلها ليُحسب المبلغ المطلوب التخلص منه.',
};

/** Riba interest: income transactions (dated <= asOf) in categories flagged `dispose`, 100% each. */
function interestItems(state, asOf) {
  const cats = (state.categories || []).filter((c) => c.dispose);
  const ids = new Set(cats.map((c) => c.id));
  const sums = new Map();
  for (const tx of state.transactions || []) {
    if (tx.type !== 'income' || tx.date > asOf || !ids.has(tx.categoryId)) continue;
    sums.set(tx.categoryId, (sums.get(tx.categoryId) || 0) + (Number(tx.amount) || 0));
  }
  const items = [];
  for (const c of cats) {
    const base = sums.get(c.id) || 0;
    if (base > 0) {
      items.push({ kind: 'interest', categoryId: c.id, label: c.name, base, pct: 100, amount: base, note: NOTE.interest });
    }
  }
  return items;
}

/**
 * Investment profits: distributed income x purificationPct (+ realized gains x pct when
 * settings.purifyCapitalGains). Holdings marked 'noncompliant' purify 100% of income and realized
 * gains (conservative ruling: only the capital is kept). Losses never reduce what is owed: the gains
 * are the sum of the profitable sales (Position.realizedGainGross), so a later loss does not cancel
 * what an earlier sale already made due.
 * A holding with profits and no purification percentage (purificationPct null = unknown, unlike a
 * declared 0%) gives an item { pct: null, amount: 0, needsPct: true } asking for the percentage.
 */
function holdingItems(state, asOf) {
  const settings = state.settings || {};
  const positions = holdingPositions(state, asOf);
  const items = [];
  for (const holding of state.holdings || []) {
    const pos = positions[holding.id];
    if (!pos) continue;
    const noncompliant = holding.shariaStatus === 'noncompliant';
    const withGains = noncompliant || !!settings.purifyCapitalGains;
    const income = Math.max(0, pos.income || 0);
    const gains = withGains ? Math.max(0, pos.realizedGainGross ?? pos.realizedGain ?? 0) : 0;
    const base = income + gains;
    if (!noncompliant && holding.purificationPct == null) {
      if (base > 0) {
        items.push({
          kind: 'holding', holdingId: holding.id, label: holding.name, base, pct: null, amount: 0,
          income, gains, needsPct: true, note: NOTE.needsPct,
        });
      }
      continue;
    }
    const setPct = isNum(holding.purificationPct) ? Math.min(100, Math.max(0, holding.purificationPct)) : 0;
    const pct = noncompliant ? 100 : setPct;
    if (!(pct > 0)) continue;
    if (base <= 0) continue;
    let note = NOTE.income;
    if (noncompliant) note = NOTE.noncompliant;
    else if (withGains) note = NOTE.incomeAndGains;
    items.push({
      kind: 'holding', holdingId: holding.id, label: holding.name, base, pct, amount: percentOf(base, pct),
      income, gains, note,
    });
  }
  return items;
}

/** What must be given away, what was given (charity txs flagged purification, dated <= asOf), and the rest. */
export function computePurification(state, asOf = END_OF_TIME) {
  const items = [...interestItems(state, asOf), ...holdingItems(state, asOf)];
  const total = items.reduce((s, it) => s + it.amount, 0);
  let paid = 0;
  for (const tx of state.transactions || []) {
    if (tx.type === 'charity' && tx.purification && tx.date <= asOf) paid += Number(tx.amount) || 0;
  }
  return { items, total, paid, remaining: Math.max(0, total - paid) };
}
