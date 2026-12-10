// Purification (تطهير): riba interest received and the impermissible share of investment profits.
// That money is not the user's income: it is given away to public-benefit causes without
// intending reward (SPEC §6.3, §11). Pure functions; amounts in minor units.
//
// Currencies (SPEC §13.4): what must be given away is owed in the currency it was earned in (riba interest in the
// currency of the account that received it, holding purification in the holding currency), so the amounts due and
// disposed of are tracked per currency (`byCurrency`, native minor units). A disposal (charity flagged purification)
// settles its own currency first; any excess is converted at the disposal's date into the base currency's
// outstanding due, then the other currencies'. total, paid and remaining (= remainingBase) are in the base currency
// at the rate of asOf: an amount still owed is a stock.
import { CURRENCY_CODES } from '../core/currencies.js';
import { baseCurrency, convert, itemCurrency, toBase } from '../core/fx.js';
import { percentOf } from '../core/money.js';
import { END_OF_TIME, accountCurrencies, holdingPositions, sortTransactions } from './ledger.js';
import { memoized } from './memo.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const NOTE = {
  interest: 'فوائد ربوية: ليست دخلًا لك، فتخلّص منها كاملة في المصالح العامة ووجوه الخير بنية التخلص منها لا بنية الصدقة.',
  income: 'تطهير نسبة الإيرادات غير المشروعة من العوائد الموزعة.',
  incomeAndGains: 'تطهير نسبة الإيرادات غير المشروعة من العوائد الموزعة والأرباح الرأسمالية المحققة.',
  noncompliant: 'استثمار غير متوافق حسب قواعد ميزان: اخرج منه في أقرب فرصة، وتخلّص من عوائده المحرّمة كاملة، والأحوط أن تتخلص من أرباحه الرأسمالية أيضًا وتكتفي برأس المال.',
  needsPct: 'سجّلت أرباحًا من هذا الاستثمار ولم تحدد نسبة التطهير: اعرف نسبة الإيرادات غير المشروعة من جهة الفحص الشرعي أو تقرير الصندوق وأدخلها ليُحسب المبلغ المطلوب التخلص منه.',
};

/** The base currency first, then the other currencies of `codes` in catalog order. */
function orderedCodes(baseCode, codes) {
  return [baseCode, ...CURRENCY_CODES.filter((c) => c !== baseCode)].filter((c) => codes.has(c));
}

/**
 * Riba interest: income transactions (dated <= asOf) in categories flagged `dispose`, 100% each, one item per
 * category and currency (the currency of the account that received it).
 */
function interestItems(state, asOf) {
  const settings = state.settings || {};
  const baseCode = baseCurrency(settings);
  const currencies = accountCurrencies(state);
  const cats = (state.categories || []).filter((c) => c.dispose);
  const ids = new Set(cats.map((c) => c.id));
  const sums = new Map(); // categoryId -> Map(currency -> minor)
  for (const tx of state.transactions || []) {
    if (tx.type !== 'income' || tx.date > asOf || !ids.has(tx.categoryId)) continue;
    const currency = currencies.get(tx.accountId) || baseCode;
    if (!sums.has(tx.categoryId)) sums.set(tx.categoryId, new Map());
    const byCurrency = sums.get(tx.categoryId);
    byCurrency.set(currency, (byCurrency.get(currency) || 0) + (Number(tx.amount) || 0));
  }
  const items = [];
  for (const c of cats) {
    const byCurrency = sums.get(c.id);
    if (!byCurrency) continue;
    for (const currency of orderedCodes(baseCode, byCurrency)) {
      const base = byCurrency.get(currency);
      if (!(base > 0)) continue;
      // Stock rule: an amount still to give away is valued in the base currency at the rate of asOf.
      items.push({
        kind: 'interest', categoryId: c.id, label: c.name, base, pct: 100, amount: base,
        currency, amountBase: toBase(base, currency, settings, asOf), note: NOTE.interest,
      });
    }
  }
  return items;
}

/**
 * Investment profits: distributed income x purificationPct (+ realized gains x pct when
 * settings.purifyCapitalGains). Holdings marked 'noncompliant' purify 100% of income and realized
 * gains (conservative ruling: only the capital is kept). Losses never reduce what is owed: the gains
 * are the sum of the profitable sales (Position.realizedGainGross), so a later loss does not cancel
 * what an earlier sale already made due. Amounts are in the holding currency.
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
    const currency = pos.currency || itemCurrency(holding, settings);
    const noncompliant = holding.shariaStatus === 'noncompliant';
    const withGains = noncompliant || !!settings.purifyCapitalGains;
    const income = Math.max(0, pos.income || 0);
    const gains = withGains ? Math.max(0, pos.realizedGainGross ?? pos.realizedGain ?? 0) : 0;
    const base = income + gains;
    if (!noncompliant && holding.purificationPct == null) {
      if (base > 0) {
        items.push({
          kind: 'holding', holdingId: holding.id, label: holding.name, base, pct: null, amount: 0,
          currency, amountBase: 0, income, gains, needsPct: true, note: NOTE.needsPct,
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
    const amount = percentOf(base, pct);
    // Stock rule: an amount still to give away is valued in the base currency at the rate of asOf.
    items.push({
      kind: 'holding', holdingId: holding.id, label: holding.name, base, pct, amount,
      currency, amountBase: toBase(amount, currency, settings, asOf), income, gains, note,
    });
  }
  return items;
}

/**
 * How much of each currency's due the purification disposals settled: Map currency -> minor.
 * Disposals are the charity transactions flagged purification dated <= asOf, oldest first. Each settles its own
 * currency first; any excess is converted at its own date (flow rule) into the base currency's outstanding due,
 * then the other currencies' (catalog order); giving what is left of a currency, converted, settles it completely
 * (no rounding remainder stays owed). What is left once everything is settled stays with its own currency as an
 * over-disposal.
 */
function settleDisposals(state, asOf, due) {
  const settings = state.settings || {};
  const baseCode = baseCurrency(settings);
  const currencies = accountCurrencies(state);
  const order = [baseCode, ...CURRENCY_CODES.filter((c) => c !== baseCode)];
  const open = new Map(due);
  const disposed = new Map();
  const credit = (code, amount) => {
    if (amount > 0) disposed.set(code, (disposed.get(code) || 0) + amount);
  };
  const txs = (state.transactions || []).filter((tx) => tx.type === 'charity' && tx.purification && tx.date <= asOf);
  for (const tx of sortTransactions(txs)) {
    const own = currencies.get(tx.accountId) || baseCode;
    let rest = Number(tx.amount) || 0;
    if (!(rest > 0)) continue;
    const first = Math.min(rest, open.get(own) || 0);
    credit(own, first);
    open.set(own, (open.get(own) || 0) - first);
    rest -= first;
    for (const code of order) {
      if (!(rest > 0)) break;
      const left = open.get(code) || 0;
      if (code === own || !(left > 0)) continue;
      // Flow rule: the excess converts at the rate of the disposal's own date.
      const restThere = convert(rest, own, code, settings, tx.date);
      // A shortfall of at most one minor unit of the owed currency, or one that a single more minor unit of the
      // disposal's currency would cover, is a conversion remainder: the whole remainder counts as given away.
      const covers = restThere >= left || left - restThere <= 1 || convert(rest + 1, own, code, settings, tx.date) >= left;
      if (!covers) {
        credit(code, restThere);
        open.set(code, left - restThere);
        rest = 0;
      } else if (restThere <= left) {
        credit(code, left);
        open.set(code, 0);
        rest = 0;
      } else {
        // the share of the disposal that settles this currency, back in its own currency (never more than is left)
        const used = Math.min(rest, convert(left, code, own, settings, tx.date));
        credit(code, left);
        open.set(code, 0);
        rest -= used;
      }
    }
    credit(own, rest);
  }
  return disposed;
}

/**
 * What must be given away, what was given (charity txs flagged purification, dated <= asOf), and the rest.
 * Returns { items, total, paid, remaining, currency, byCurrency, remainingBase }:
 * - items carry their `currency` (native amounts) and `amountBase` (at the rate of asOf);
 * - byCurrency = { [code]: { due, disposed, remaining, remainingBase } } in native minor units (remainingBase in
 *   the base currency), the base currency first, then every currency with a due or a disposal;
 * - total, paid, remaining = remainingBase: base currency at the rate of asOf. paid is the settled share of the dues
 *   plus any over-disposal, valued like total, so remaining = max(0, total - paid).
 */
export function computePurification(state, asOf = END_OF_TIME) {
  // one result per (state, asOf) within a derive pass (memo.js): read it, never change it
  return memoized(state, `computePurification|${asOf}`, () => purificationAt(state, asOf));
}

function purificationAt(state, asOf) {
  const settings = state.settings || {};
  const baseCode = baseCurrency(settings);
  const items = [...interestItems(state, asOf), ...holdingItems(state, asOf)];
  const due = new Map();
  for (const it of items) if (it.amount > 0) due.set(it.currency, (due.get(it.currency) || 0) + it.amount);
  const disposed = settleDisposals(state, asOf, due);
  const byCurrency = {};
  let total = 0;
  let remainingBase = 0;
  let overpaid = 0;
  for (const code of orderedCodes(baseCode, new Set([baseCode, ...due.keys(), ...disposed.keys()]))) {
    const owed = due.get(code) || 0;
    const given = disposed.get(code) || 0;
    const remaining = Math.max(0, owed - given);
    // Stock rule: an amount still owed is valued in the base currency at the rate of asOf.
    const rowRemainingBase = toBase(remaining, code, settings, asOf);
    byCurrency[code] = { due: owed, disposed: given, remaining, remainingBase: rowRemainingBase };
    total += toBase(owed, code, settings, asOf);
    remainingBase += rowRemainingBase;
    overpaid += toBase(Math.max(0, given - owed), code, settings, asOf);
  }
  const paid = total - remainingBase + overpaid;
  return { items, total, paid, remaining: remainingBase, currency: baseCode, byCurrency, remainingBase };
}
