// Zakat forms: pay zakat for a hawl, set the hawl start / calendar / nisab basis, and save the exchange rate of the
// zakat valuation date.
//
// Currencies (SPEC §13.4): zakat is owed per currency (computeZakat: currentByCurrency, records[].byCurrency). The pay
// form shows what each currency still owes, picks an account in a currency that is owed (the base currency first) and
// prefills that currency's own remainder exactly, so no rounding remainder is left. A payment in another currency is
// converted by the domain at the rate of the later of its date and the hawl's valuation date; the form previews the
// payment with computeZakat itself, so what it says always matches what the screen will show.
import { h, domId } from '../dom.js';
import { icon } from '../icons.js';
import {
  field, amountInput, dateInput, select, segmented, input, readForm, setErrors,
} from '../components/form.js';
import { alertBox, amountText, badge, button } from '../components/widgets.js';
import { money, num, pct, date as fmtDate, hijri, digitize } from '../format.js';
import { ZAKAT_RATE_HIJRI, ZAKAT_RATE_GREGORIAN, NISAB_GOLD_GRAMS, NISAB_SILVER_GRAMS } from '../../core/constants.js';
import { CURRENCIES, CURRENCY_CODES, FX_PIVOT, isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency, convert, rateFor } from '../../core/fx.js';
import { normalizeDigits } from '../../core/money.js';
import { addZakatYear, isValidISO } from '../../core/dates.js';
import { activeGoalIds, resolveAccountBucket, accountBalances } from '../../domain/ledger.js';
import { computeZakat, suggestHawlStart, nisabInfo } from '../../domain/zakat.js';
import { formModal, applyError, freshD, currencyOf, setSelectOptions } from './investTxForm.js';

const sens = (text) => h('span.sensitive', text);
/** "زكاة الجنيه", "زكاة الريال". */
export const zakatOf = (code) => `زكاة ال${(CURRENCIES[code] || CURRENCIES.EGP).short}`;
/** The base currency first, then the other catalog currencies (the order the domain settles an excess payment in). */
const settleOrder = (base) => [base, ...CURRENCY_CODES.filter((c) => c !== base)];
const later = (a, b) => (a > b ? a : b);
/** A rate in the app's number style, up to 4 decimals ("14.33"), like the settings screen shows it. */
const fmtRate = (r) => num(r, 4);
const listAnd = (parts) => parts.join(' و');

// ---------------------------------------------------------------------------
// Zakat per currency (shared with the zakat screen)
// ---------------------------------------------------------------------------

/**
 * What a hawl owes per currency: [{ code, due, paid, remaining, remainingBase }] in native minor units
 * (remainingBase: the remainder in the base currency at today's rate), base currency first, only currencies with a
 * due, a payment or a remainder. `byCurrency` is computeZakat's currentByCurrency or records[].byCurrency; when it is
 * missing or empty (data from before zakat was tracked per currency) the hawl is in one currency: `fallback`
 * ({ code, due, paid, remaining, remainingBase }).
 */
export function zakatCurrencyRows(byCurrency, base, fallback) {
  const given = byCurrency && typeof byCurrency === 'object' && !Array.isArray(byCurrency) && Object.keys(byCurrency).length > 0;
  const src = given ? byCurrency : (fallback && isCurrencyCode(fallback.code) ? { [fallback.code]: fallback } : {});
  const rows = [];
  for (const code of settleOrder(base)) {
    const v = src[code];
    if (!v) continue;
    const due = Math.max(0, Number(v.due) || 0);
    const paid = Math.max(0, Number(v.paid) || 0);
    const remaining = Math.max(0, Number(v.remaining) || 0);
    if (!(due > 0 || paid > 0 || remaining > 0)) continue;
    const remainingBase = Number.isFinite(v.remainingBase) ? Math.max(0, v.remainingBase) : remaining;
    rows.push({ code, due, paid, remaining, remainingBase });
  }
  return rows;
}

/** True when the per-currency rows say more than the base total does: several currencies, or one that is not the base. */
export const showsCurrencies = (rows, base) => rows.length > 1 || (rows.length === 1 && rows[0].code !== base);

/** The per-currency list: "زكاة الريال · متبقي 577 ر.س" and, under it, what was due and what was paid. */
export function zakatCurrencyList(rows, { label = zakatOf } = {}) {
  return h('div.zk-percur.zk-curs', rows.map((r) => {
    let end;
    if (r.remaining > 0) end = h('span.zk-cur-left', h('span.zk-cur-left-label', 'متبقي'), amountText(r.remaining, { currency: r.code, tone: 'neutral' }));
    else end = badge(r.due > 0 ? 'اتسددت' : 'دفعت زيادة', 'success');
    const sub = r.due > 0
      ? h('div.zk-cur-sub', 'المستحق ', sens(money(r.due, { currency: r.code })), ' · اتدفع ', sens(money(r.paid, { currency: r.code })))
      : h('div.zk-cur-sub', 'اتدفع ', sens(money(r.paid, { currency: r.code })));
    return h('div.zk-cur', { dataset: { currency: r.code } },
      h('div.zk-cur-head', h('span.zk-cur-name', label(r.code)), end),
      sub);
  }));
}

/**
 * The account to pay `code` from: among `accounts` in that currency, an operating account first (not the emergency
 * fund or money set aside for a goal), then the largest balance; ties keep the list order. null when none is in `code`.
 */
export function payingAccount(state, accounts, balances, code) {
  const goals = activeGoalIds(state);
  const pool = accounts.filter((a) => currencyOf(state, a) === code);
  if (!pool.length) return null;
  const operating = (a) => (resolveAccountBucket(a, goals) === 'operating' ? 1 : 0);
  return [...pool].sort((a, b) => (operating(b) - operating(a)) || ((balances[b.id] || 0) - (balances[a.id] || 0)))[0];
}

/**
 * Prefill for giving away purification money owed in `code` (computePurification byCurrency): { purification: true,
 * accountId, amount } with an account in that currency and its exact remainder. With no account in that currency: an
 * account in the base currency (else the first one), and the remainder converted at today's rate (the form's date),
 * rounded up so the domain's conversion back still covers it, plus what that account's own currency still owes,
 * since a disposal settles its own currency first.
 */
export function purifyPrefill(ctx, pur, code) {
  const state = ctx.store.getState();
  const base = baseCurrency(state.settings);
  const accounts = state.accounts.filter((a) => !a.archived);
  const balances = freshD(ctx).balances || {};
  const by = pur && pur.byCurrency && typeof pur.byCurrency === 'object' && !Array.isArray(pur.byCurrency) ? pur.byCurrency : null;
  const left = (c) => (by && by[c] ? Math.max(0, Number(by[c].remaining) || 0) : 0);
  const owed = by ? left(code) : Math.max(0, Number(pur && (pur.remainingBase ?? pur.remaining)) || 0);
  const own = payingAccount(state, accounts, balances, code);
  if (own) return { purification: true, accountId: own.id, amount: owed };
  const acc = payingAccount(state, accounts, balances, base) || accounts[0] || null;
  if (!acc) return { purification: true, amount: owed };
  const accCode = currencyOf(state, acc);
  let amount = convert(owed, code, accCode, state.settings, ctx.today);
  for (let i = 0; i < 10 && convert(amount, accCode, code, state.settings, ctx.today) < owed; i += 1) amount += 1;
  return { purification: true, accountId: acc.id, amount: amount + left(accCode) };
}

/**
 * The hawl a payment is for, from the derived zakat data: { key, isRecord, currency, due, paid, remaining,
 * remainingBase, rows, valuationDate } (due, paid and remaining in `currency`: the record's currency, else the base
 * currency; rows per currency, see zakatCurrencyRows), or null without a key.
 */
function hawlTarget(z, hawlKey, base) {
  if (!hawlKey) return null;
  const rec = (z.records || []).find((r) => r.record.hawlEnd === hawlKey);
  if (rec) {
    const currency = isCurrencyCode(rec.currency) ? rec.currency : (isCurrencyCode(rec.record.currency) ? rec.record.currency : base);
    const remainingBase = Number.isFinite(rec.remainingBase) ? rec.remainingBase : rec.remaining;
    const v = rec.record.valuationDate;
    return {
      key: hawlKey, isRecord: true, currency, due: rec.record.due, paid: rec.paid, remaining: rec.remaining, remainingBase,
      rows: zakatCurrencyRows(rec.byCurrency, base, { code: currency, due: rec.record.due, paid: rec.paid, remaining: rec.remaining, remainingBase }),
      valuationDate: isValidISO(v) && v <= hawlKey ? v : hawlKey,
    };
  }
  if (hawlKey === z.currentHawlKey) {
    return {
      key: hawlKey, isRecord: false, currency: base, due: z.due, paid: z.paidCurrent, remaining: z.remainingCurrent, remainingBase: z.remainingCurrent,
      rows: zakatCurrencyRows(z.currentByCurrency, base, { code: base, due: z.due, paid: z.paidCurrent, remaining: z.remainingCurrent }),
      valuationDate: isValidISO(z.valuationDate) ? z.valuationDate : hawlKey,
    };
  }
  return { key: hawlKey, isRecord: false, currency: base, due: 0, paid: 0, remaining: 0, remainingBase: 0, rows: [], valuationDate: hawlKey };
}

/**
 * The amount in `code` that settles everything `target` still owes when paid on `date`: its own currency's remainder
 * plus every other remainder converted at the rate the domain credits it at (the later of the payment date and the
 * valuation date), so the domain's "paying exactly what is left settles it" rule applies to each currency.
 */
function settleAllIn(target, code, settings, date) {
  const when = later(date, target.valuationDate);
  return target.rows.reduce((sum, r) => {
    if (!(r.remaining > 0)) return sum;
    return sum + (r.code === code ? r.remaining : convert(r.remaining, r.code, code, settings, when));
  }, 0);
}

/** The account a payment starts from: one in a currency still owed (base currency first), else a base one, else the first. */
function defaultPayingAccount(state, accounts, balances, target, base) {
  for (const r of target.rows) {
    if (!(r.remaining > 0)) continue;
    const acc = payingAccount(state, accounts, balances, r.code);
    if (acc) return acc;
  }
  return payingAccount(state, accounts, balances, base) || accounts[0] || null;
}

// ---------------------------------------------------------------------------
// Pay zakat
// ---------------------------------------------------------------------------

/**
 * openZakatPayForm(ctx, { hawlKey, amount }): pays zakat for a hawl (default: the current one) from any account.
 * Without `amount` the form prefills from what each currency still owes (see the header); `amount`, when given, is
 * in the base currency and is converted into the paying account's currency at the payment date.
 */
export function openZakatPayForm(ctx, { hawlKey, amount } = {}) {
  const state0 = ctx.store.getState();
  const base = baseCurrency(state0.settings);
  const d0 = freshD(ctx);
  const z = d0.zakat;
  const key = hawlKey || z.currentHawlKey || null;
  const target = hawlTarget(z, key, base);

  if (!target) {
    const body = h('div.stack',
      alertBox({
        tone: 'warning', title: 'حدد بداية الحول الأول',
        message: 'عشان نسجل الزكاة على حول معين لازم نعرف الحول بيبدأ إمتى. بعد ما تحدده ارجع ادفع.',
      }),
      h('div', button('حدد بداية الحول', { variant: 'primary', onClick: () => { modal.close(); openHawlForm(ctx); } })));
    const modal = formModal({ title: 'دفع الزكاة', form: h('form', body), noSubmit: true, size: 'sm' });
    return modal;
  }

  const accounts = state0.accounts.filter((a) => !a.archived);
  const bal = d0.balances || {};
  const accOptions = accounts.map((a) => {
    const c = currencyOf(state0, a);
    return { value: a.id, label: `${a.name} — ${money(bal[a.id] || 0, { currency: c })}` };
  });
  const startAcc = defaultPayingAccount(state0, accounts, bal, target, base);
  const accountSel = select({ name: 'accountId', options: accOptions, value: startAcc ? startAcc.id : '', onChange: () => fill() });
  const dateCtl = dateInput({ name: 'date', value: ctx.today, onChange: () => fill() });
  const amountCtl = amountInput({ name: 'amount', currency: base, autofocus: true });
  const noteCtl = input({ name: 'note', placeholder: 'ملاحظة (اختياري)', maxLength: 200 });
  const summary = h('div.zk-pay-summary');
  const info = h('p.zk-pay-info', { attrs: { 'aria-live': 'polite' } });
  const allHost = h('div.zk-pay-all');
  // How the amount is filled: 'given' (the caller's base amount), 'own' (the account currency's own remainder first),
  // 'all' (everything owed, from this account) or 'manual' (typed by the user: never overwritten).
  let mode = Number.isFinite(amount) && amount > 0 ? 'given' : 'own';

  const accCur = () => {
    const acc = accounts.find((a) => a.id === accountSel.value);
    return acc ? currencyOf(ctx.store.getState(), acc) : base;
  };
  const payDate = () => (isValidISO(dateCtl.value) ? dateCtl.value : ctx.today);

  // A payment above the account's balance is allowed (as in the transaction form), but the form says the account will
  // go below zero, in the account's currency, under the amount (announced politely, read with the amount field).
  const amountField = field({ label: 'المبلغ', control: amountCtl, name: 'amount', required: true });
  const overdraw = h('div.transactions-overdraft.zk-overdraw', { id: domId('overdraw'), attrs: { 'aria-live': 'polite' } });
  amountField.insertBefore(overdraw, amountField.querySelector('.field-error'));
  amountCtl.input.setAttribute('aria-describedby', [amountCtl.input.getAttribute('aria-describedby'), overdraw.id].filter(Boolean).join(' '));
  let balMemo = null;

  // novalidate as an attribute (h() writes a noValidate prop as a no-validate attribute): else the browser's own checks
  // (max, min, step) block the submit silently, before save() can show its Arabic message
  const form = h('form.form.zk-form', { attrs: { novalidate: true }, onSubmit: (e) => { e.preventDefault(); save(); } },
    summary,
    field({ label: 'تدفع من حساب', control: accountSel, name: 'accountId', required: true }),
    amountField,
    allHost,
    info,
    field({ label: 'تاريخ الدفع', control: dateCtl, name: 'date', required: true }),
    field({ label: 'ملاحظة', control: noteCtl, name: 'note' }));

  const paintSummary = () => {
    const dueLabel = target.isRecord || z.hawl.status === 'due' ? 'الزكاة المستحقة' : 'الزكاة المقدّرة (تقديري)';
    // the date on its own line under the label; each calendar's date is kept whole if the line has to wrap
    const head = h('div.zk-pay-hawl', h('span.zk-pay-hawl-label', 'الحول المنتهي في'),
      h('strong.zk-pay-hawl-date', h('span', fmtDate(target.key)), ' · ', h('span', hijri(target.key))));
    if (showsCurrencies(target.rows, target.currency)) {
      summary.replaceChildren(head,
        h('div.zk-pay-row', h('span', dueLabel), h('strong', amountText(target.due, { currency: target.currency, tone: 'neutral' }))),
        zakatCurrencyList(target.rows),
        target.rows.length > 1 ? h('div.zk-pay-row.zk-pay-remaining', h('span', 'المتبقي كله بسعر النهارده'), h('strong', amountText(target.remainingBase, { currency: base, tone: 'neutral' }))) : null);
      return;
    }
    const one = target.rows[0] || { code: target.currency, due: target.due, paid: target.paid, remaining: target.remaining };
    summary.replaceChildren(head,
      h('div.zk-pay-row', h('span', dueLabel), h('strong', amountText(one.due, { currency: one.code, tone: 'neutral' }))),
      h('div.zk-pay-row', h('span', 'اللي اتدفع'), h('strong', amountText(one.paid, { currency: one.code, tone: 'neutral' }))),
      h('div.zk-pay-row.zk-pay-remaining', h('span', 'المتبقي'), h('strong', amountText(one.remaining, { currency: one.code, tone: 'neutral' }))));
  };

  /** The amount the current mode puts in the field, in the account currency c (null: leave the field alone). */
  function prefillFor(c) {
    const settings = ctx.store.getState().settings;
    if (mode === 'given') return convert(amount, base, c, settings, payDate());
    if (mode === 'all') return settleAllIn(target, c, settings, payDate());
    if (mode === 'own') {
      const own = target.rows.find((r) => r.code === c);
      return own && own.remaining > 0 ? own.remaining : settleAllIn(target, c, settings, payDate());
    }
    return null;
  }

  /** Account, date or mode changed: follow the account currency and refill the amount unless the user typed one. */
  function fill() {
    const c = accCur();
    amountCtl.setCurrency(c, { silent: true });
    const v = prefillFor(c);
    if (v !== null) amountCtl.setValue(v > 0 ? v : null);
    refresh();
  }

  /** The payment as the domain would book it: the hawl's per-currency rows once it is saved. */
  function preview(v, c) {
    const state = ctx.store.getState();
    const date = payDate();
    const tx = { id: 'zakat-preview', type: 'zakat', date, amount: v, accountId: accountSel.value, hawlKey: target.key, createdAt: '9999-12-31T23:59:59.999Z' };
    const after = hawlTarget(computeZakat({ ...state, transactions: [...state.transactions, tx] }, later(date, ctx.today)), target.key, base);
    const converted = target.rows.filter((r) => r.code !== c && r.remaining > 0 && (after.rows.find((x) => x.code === r.code) || { remaining: 0 }).remaining < r.remaining);
    return { left: after.rows.filter((r) => r.remaining > 0), converted, when: later(date, target.valuationDate) };
  }

  function paintAll(c, v) {
    const owing = target.rows.filter((r) => r.remaining > 0);
    const all = owing.length > 1 && owing.some((r) => r.code === c) ? settleAllIn(target, c, ctx.store.getState().settings, payDate()) : 0;
    allHost.replaceChildren(all > 0 && v !== all
      ? button(`ادفع الكل من الحساب ده (${money(all, { currency: c })})`, { variant: 'soft', size: 'sm', onClick: () => { mode = 'all'; fill(); } })
      : '');
  }

  /** The account's balance before this payment, on the payment date (today when it is earlier), memoized per state. */
  function balanceOf(accountId) {
    const st = ctx.store.getState();
    const asOf = later(payDate(), ctx.today);
    if (!balMemo || balMemo.state !== st || balMemo.asOf !== asOf) balMemo = { state: st, asOf, balances: accountBalances(st, asOf) };
    return balMemo.balances[accountId] || 0;
  }

  function paintOverdraw(v) {
    const acc = accounts.find((a) => a.id === accountSel.value);
    const bal = acc && v ? balanceOf(acc.id) : null;
    if (bal === null || v <= bal) { overdraw.replaceChildren(); return; }
    const c = currencyOf(ctx.store.getState(), acc);
    const now = money(bal, { currency: c });
    const after = money(bal - v, { currency: c });
    overdraw.replaceChildren(icon('alert', { size: 16 }), h('span', bal > 0
      ? `رصيد «${acc.name}» ${now}، والمبلغ أكبر منه فالحساب هيبقى بالسالب (${after}).`
      : `رصيد «${acc.name}» ${now}، فالحساب هيبقى بالسالب (${after}).`));
  }

  function refresh() {
    const c = accCur();
    const v = amountCtl.getValue();
    paintAll(c, v);
    paintOverdraw(v);
    info.textContent = '';
    if (!v || !accountSel.value) return;
    const { left, converted, when } = preview(v, c);
    const parts = [];
    if (converted.length) {
      const own = target.rows.some((r) => r.code === c && r.remaining > 0);
      const toward = `عن ${listAnd(converted.map((r) => zakatOf(r.code)))} بسعر صرف ${fmtDate(when)}`;
      parts.push(own ? `الزيادة عن ${zakatOf(c)} بتتحسب ${toward}` : `المبلغ بيتحسب ${toward}`);
    }
    parts.push(left.length
      ? `هيفضل عليك ${listAnd(left.map((r) => money(r.remaining, { currency: r.code })))} بعد الدفعة دي`
      : 'الدفعة دي بتغطي المتبقي كله');
    info.textContent = parts.join('. ');
  }

  amountCtl.addEventListener('change', () => { mode = 'manual'; refresh(); });

  function save() {
    const v = readForm(form);
    const errs = {};
    if (!v.accountId) errs.accountId = 'اختار الحساب';
    if (!v.amount) errs.amount = 'اكتب المبلغ';
    if (!isValidISO(v.date)) errs.date = 'اختار التاريخ';
    if (Object.keys(errs).length) { setErrors(form, errs); return; }
    const res = ctx.dispatch({
      type: 'tx/add',
      tx: { type: 'zakat', date: v.date, amount: v.amount, accountId: v.accountId, hawlKey: target.key, note: String(v.note || '').trim() },
    });
    if (!res.ok) { applyError(ctx, form, res); return; }
    modal.close();
    ctx.toast('اتسجلت دفعة الزكاة، تقبل الله منك', { type: 'success' });
  }

  const modal = formModal({ title: 'دفع الزكاة', form, size: 'md', submitLabel: 'سجّل الدفع' });
  paintSummary();
  if (accounts.length) fill();
  else {
    setSelectOptions(accountSel, [], '');
    form.prepend(alertBox({ tone: 'warning', title: 'مفيش حسابات', message: 'اعمل حساب الأول عشان تسجل منه دفعة الزكاة.' }));
  }
  return modal;
}

// ---------------------------------------------------------------------------
// Exchange rate of the valuation date
// ---------------------------------------------------------------------------

/**
 * The currencies whose exchange rate on the valuation date the zakat estimate `z` (computeZakat) lacks: those of its
 * fx_stale warnings, and, with an fx_estimated warning, every currency it involves (the base currency, the items' and
 * the metal prices' currency) that has no saved rate. Catalog order; EGP never (every rate is quoted in pounds).
 */
export function zakatRatesToConfirm(state, z, warnings = z.warnings) {
  const settings = state.settings || {};
  const date = isValidISO(z.valuationDate) ? z.valuationDate : z.asOf;
  const codes = new Set();
  for (const w of warnings || []) {
    if (w.code === 'fx_stale' && isCurrencyCode(w.currency)) codes.add(w.currency);
    if (w.code === 'fx_estimated') {
      const involved = new Set([baseCurrency(settings)]);
      for (const it of z.items || []) if (isCurrencyCode(it.currency)) involved.add(it.currency);
      if (z.nisab && z.nisab.pricePerGram > 0 && isCurrencyCode(z.nisab.priceCurrency)) involved.add(z.nisab.priceCurrency);
      for (const code of involved) if (rateFor(settings, code, date).estimated) codes.add(code);
    }
  }
  return CURRENCY_CODES.filter((c) => c !== FX_PIVOT && codes.has(c));
}

function parseRate(raw) {
  const n = Number(normalizeDigits(raw));
  return String(raw || '').trim() !== '' && Number.isFinite(n) && n > 0 && n < 1000000 ? n : null;
}

/**
 * openZakatRateForm(ctx, { date, codes, skippable, onDone }): asks for the rate (pounds per unit) of each currency of
 * `codes` on `date` (the zakat valuation date) and saves it with fx/setRate. The field starts empty (the rate in use
 * is only a placeholder), so an old rate is never saved as that day's rate by accident. skippable adds "go on with the
 * saved rate". onDone('saved' | 'skipped' | 'cancelled') runs once, when the form closes.
 */
export function openZakatRateForm(ctx, { date, codes = [], skippable = false, onDone } = {}) {
  const settings = ctx.store.getState().settings;
  const list = codes.filter((c) => isCurrencyCode(c) && c !== FX_PIVOT);
  let result = 'cancelled';
  const rows = list.map((code) => {
    const info = CURRENCIES[code];
    const r = rateFor(settings, code, date);
    const ctl = input({ name: `rate_${code}`, inputMode: 'decimal', dir: 'ltr', autocomplete: 'off', placeholder: r.rate > 0 ? fmtRate(r.rate) : '' });
    const hint = r.estimated
      ? `مفيش سعر محفوظ للـ${info.short}، فبنستخدم سعر تقريبي (${fmtRate(r.rate)} جنيه).`
      : `السعر المستخدم دلوقتي ${fmtRate(r.rate)} جنيه، محفوظ بتاريخ ${fmtDate(r.date)}.`;
    return { code, ctl, f: field({ label: `سعر ال${info.short} بالجنيه يوم ${fmtDate(date)}`, name: `rate_${code}`, control: ctl, hint, required: true }) };
  });
  const finish = (how) => { result = how; modal.close(); };
  const form = h('form.form.zk-form', { attrs: { novalidate: true }, onSubmit: (e) => { e.preventDefault(); save(); } },
    alertBox({
      tone: 'info', title: 'الزكاة بتتقيّم بسعر يومها',
      message: `الفلوس اللي بعملة تانية بتتحسب بسعر الصرف في يوم تمام الحول (${fmtDate(date)}). اكتب السعر في اليوم ده عشان النصاب والزكاة يتحسبوا صح.`,
    }),
    rows.map((r) => r.f),
    skippable
      ? h('div.zk-rate-skip', h('span.small.muted', 'مش عارف سعر اليوم ده؟ '), h('button.zk-link', { type: 'button', onClick: () => finish('skipped') }, 'كمّل بالسعر المحفوظ'))
      : null);

  function save() {
    const errs = {};
    const values = rows.map((r) => ({ code: r.code, rate: parseRate(r.ctl.value) }));
    for (const v of values) if (v.rate === null) errs[`rate_${v.code}`] = 'اكتب سعرًا صحيحًا أكبر من صفر';
    if (Object.keys(errs).length) { setErrors(form, errs); return; }
    for (const v of values) {
      const res = ctx.dispatch({ type: 'fx/setRate', currency: v.code, rate: v.rate, date });
      if (!res.ok) { applyError(ctx, form, { ...res, field: `rate_${v.code}` }); return; }
    }
    ctx.toast('اتحفظ سعر الصرف', { type: 'success', duration: 1800 });
    finish('saved');
  }

  const modal = formModal({
    title: 'سعر الصرف يوم التقييم', form, size: 'sm', submitLabel: 'احفظ السعر',
    onClose: () => { if (typeof onDone === 'function') onDone(result); },
  });
  return modal;
}

// ---------------------------------------------------------------------------
// Hawl start, calendar and nisab basis
// ---------------------------------------------------------------------------

/** openHawlForm(ctx): start of the hawl (with a suggestion), the calendar and the nisab basis. */
export function openHawlForm(ctx) {
  const state0 = ctx.store.getState();
  const settings = state0.settings;
  const suggestion = suggestHawlStart(state0, ctx.today);
  const dateCtl = dateInput({ name: 'hawlStartDate', value: settings.hawlStartDate || suggestion || '', onChange: () => refresh() });
  const calendarCtl = segmented({
    name: 'zakatCalendar', value: settings.zakatCalendar === 'gregorian' ? 'gregorian' : 'hijri',
    options: [{ value: 'hijri', label: `هجري (${pct(ZAKAT_RATE_HIJRI, 1)})` }, { value: 'gregorian', label: `ميلادي (${pct(ZAKAT_RATE_GREGORIAN, 3)})` }],
    onChange: () => refresh(),
  });
  const basisCtl = segmented({
    name: 'nisabBasis', value: settings.nisabBasis === 'silver' ? 'silver' : 'gold',
    options: [
      { value: 'gold', label: digitize(`الذهب (${NISAB_GOLD_GRAMS} جرام)`) },
      { value: 'silver', label: digitize(`الفضة (${NISAB_SILVER_GRAMS} جرام)`) },
    ],
    onChange: () => refresh(),
  });
  const suggestBox = h('div.zk-suggest');
  const dueLine = h('div.zk-due-line', { attrs: { 'aria-live': 'polite' } });
  const basisNote = h('p.field-hint');
  const calNote = h('p.field-hint');

  if (suggestion) {
    suggestBox.append(
      h('p.zk-suggest-text', 'اقتراح ميزان: ', h('strong', `${fmtDate(suggestion)} (${hijri(suggestion)})`),
        ' — أول مرة صافي أموالك الزكوية وصل فيها للنصاب.'),
      h('p.field-hint', 'التواريخ القديمة بتتقيّم بأسعار المعادن النهارده.'),
      button('استخدم الاقتراح', { variant: 'soft', size: 'sm', onClick: () => { dateCtl.value = suggestion; refresh(); } }));
  } else {
    suggestBox.append(h('p.field-hint', 'مفيش اقتراح دلوقتي: يا إما سعر المعدن مش مسجل، يا إما صافي أموالك الزكوية لسه أقل من النصاب. اكتب التاريخ اللي وصلت فيه للنصاب لو بتعرفه.'));
  }

  const form = h('form.form.zk-form', { attrs: { novalidate: true }, onSubmit: (e) => { e.preventDefault(); save(); } },
    suggestBox,
    field({
      label: 'بداية الحول', control: dateCtl, name: 'hawlStartDate', required: true,
      hint: 'التاريخ اللي بلغت فيه أموالك النصاب واستمرت فوقه. الحول بيتم بعدها بسنة.',
    }),
    dueLine,
    field({ label: 'تقويم الحول', control: calendarCtl, name: 'zakatCalendar' }), calNote,
    field({ label: 'النصاب بالـ', control: basisCtl, name: 'nisabBasis' }), basisNote);

  function refresh() {
    const v = dateCtl.value;
    const cal = calendarCtl.value;
    if (isValidISO(v)) {
      const due = addZakatYear(v, cal);
      dueLine.replaceChildren(h('span', 'ميعاد الزكاة: '), h('strong', `${fmtDate(due)} · ${hijri(due)}`));
    } else dueLine.replaceChildren();
    // Mizan's rule (SPEC: 2.5% a Hijri year, 2.577% a Gregorian one), said as Mizan's: no verified page backs a ruling here
    calNote.textContent = cal === 'hijri'
      ? `ميزان بيحسب افتراضيًا بالحول الهجري (سنة قمرية، ${pct(ZAKAT_RATE_HIJRI, 1)}).`
      : `لو بتحسب بالسنة الميلادية، ميزان بيحسب الزكاة ${pct(ZAKAT_RATE_GREGORIAN, 3)} عشان السنة الميلادية أطول بحوالي ${digitize('11')} يوم.`;
    const probe = nisabInfo({ ...settings, nisabBasis: basisCtl.value });
    // the basis as nisabInfo names it (gold: the karat in settings) and what the choice does, nothing more: no
    // verified page says which basis is better (as in settings and onboarding)
    const worth = probe.missingPrice ? `، و${probe.basis === 'silver' ? 'سعر الفضة' : 'سعر الذهب'} لسه مش مسجل.` : `: ${money(probe.value)} دلوقتي.`;
    basisNote.textContent = basisCtl.value === 'silver'
      ? `النصاب ${probe.label}${worth} نصاب الفضة أقل في القيمة، فالزكاة بتجب على ناس أكتر.`
      : `النصاب ${probe.label}${worth} وعيار نصاب الذهب بتغيّره من الإعدادات.`;
  }

  function save() {
    const v = readForm(form);
    if (!isValidISO(v.hawlStartDate)) { setErrors(form, { hawlStartDate: 'اختار تاريخ بداية الحول' }); return; }
    const res = ctx.dispatch({
      type: 'settings/update',
      patch: { hawlStartDate: v.hawlStartDate, zakatCalendar: v.zakatCalendar, nisabBasis: v.nisabBasis },
    });
    if (!res.ok) { applyError(ctx, form, res); return; }
    modal.close();
    ctx.toast('اتحفظ الحول', { type: 'success' });
  }

  const modal = formModal({ title: 'بداية الحول والنصاب', form, size: 'md', submitLabel: 'حفظ' });
  refresh();
  return modal;
}

