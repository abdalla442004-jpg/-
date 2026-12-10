// Investment transaction forms: buy / sell / profit, price update and metal prices.
// Also exports the small helpers shared by the holding and zakat forms (formModal, applyError, ...).
// Forms are built once and own their DOM until closed; fresh data is always read from ctx.store.getState().
import { h, domId } from '../dom.js';
import {
  field, input, amountInput, quantityInput, dateInput, select, segmented, readForm, setErrors, currencySelect,
} from '../components/form.js';
import { openModal, confirmDialog } from '../components/modal.js';
import { alertBox, button } from '../components/widgets.js';
import { undoAction } from '../components/toast.js';
import { money, pct, qty as fmtQty, currencyName, date as fmtDate, relative, minorToInput, digitize } from '../format.js';
import { UNITS, PRICE_SOURCES, NISAB_GOLD_GRAMS, NISAB_SILVER_GRAMS } from '../../core/constants.js';
import { isCurrencyCode, CURRENCIES } from '../../core/currencies.js';
import { baseCurrency, convertPrice } from '../../core/fx.js';
import { roundMinor, percentOf } from '../../core/money.js';
import { diffDays, isValidISO } from '../../core/dates.js';
import { getDerived } from '../../domain/derive.js';
import { holdingPositions } from '../../domain/ledger.js';
import { nisabInfo, nisabGoldKarat } from '../../domain/zakat.js';
import { openAccountForm } from './accountForm.js';

const STALE_METAL_DAYS = 7;

// ---------------------------------------------------------------------------
// Shared helpers (also imported by holdingForm.js and zakatForms.js)
// ---------------------------------------------------------------------------

/** Unit 'money' (units of the holding's own currency); older data calls it 'egp'. */
export function isMoneyUnit(unit) { return unit === 'money' || unit === 'egp'; }

/** Currency code of a holding / account / debt (old data without one = the base currency). */
export function currencyOf(state, item) {
  return isCurrencyCode(item && item.currency) ? item.currency : baseCurrency(state.settings);
}

/** Short Arabic unit label of a holding ('جرام', 'جنيه', ...). */
export function unitLabel(unit, currency) {
  if (isMoneyUnit(unit)) return currency && CURRENCIES[currency] ? CURRENCIES[currency].short : 'جنيه';
  const u = UNITS[unit];
  return u ? u.label : '';
}

/** Fresh derived data (memoized per state) for a form that outlives the render that opened it. */
export function freshD(ctx) { return getDerived(ctx.store.getState(), ctx.today); }

/** Open a modal whose primary action sits in a sticky footer and submits `form`. */
export function formModal({ title, form, submitLabel = 'حفظ', size = 'md', extra, onClose, cancelLabel = 'إلغاء', noSubmit = false }) {
  const formId = domId('frm');
  form.id = formId;
  const modal = openModal({
    title, size, onClose, body: form,
    footer: () => [
      noSubmit ? null : h('button.btn.btn-primary.btn-lg', { type: 'submit', attrs: { form: formId } }, submitLabel),
      h('button.btn.btn-secondary.btn-lg', { type: 'button', onClick: () => modal.close() }, noSubmit ? 'إغلاق' : cancelLabel),
      extra || null,
    ],
  });
  return modal;
}

/** Show a dispatch error next to its field when the form has it, else as a toast. */
export function applyError(ctx, form, res, fieldMap = {}) {
  const name = fieldMap[res.field] || res.field;
  if (name && form.querySelector(`.field[data-field="${name}"]`)) setErrors(form, { [name]: res.error });
  else { setErrors(form, {}); ctx.toast(res.error, { type: 'danger' }); }
}

/** Replace the options of a select() wrapper, keeping `value` when it is still offered. */
export function setSelectOptions(wrap, options, value) {
  const sel = wrap.input;
  while (sel.firstChild) sel.removeChild(sel.firstChild);
  for (const o of options) sel.appendChild(h('option', { value: String(o.value) }, o.label));
  const keep = options.some((o) => String(o.value) === String(value));
  sel.value = keep ? String(value) : (options[0] ? String(options[0].value) : '');
}

/** Change the text of a field's label (keeps the required star). */
export function setLabel(fieldEl, text) {
  const label = fieldEl.querySelector('.field-label');
  if (label && label.firstChild) label.firstChild.textContent = text;
}

/** Accounts of one currency as select options (with their balances). */
export function accountOptions(ctx, currency, includeId) {
  const s = ctx.store.getState();
  const bal = freshD(ctx).balances || {};
  return s.accounts
    .filter((a) => (!a.archived || a.id === includeId) && currencyOf(s, a) === currency)
    .map((a) => ({ value: a.id, label: `${a.name} — ${money(bal[a.id] || 0, { currency })}` }));
}

const pctLabel = (n) => pct(n, Math.abs(n) >= 10 ? 0 : 1);

// ---------------------------------------------------------------------------
// Buy / sell / profit
// ---------------------------------------------------------------------------

const KIND_LABELS = { buy: 'شراء', sell: 'بيع', profit: 'تسجيل أرباح' };
const KIND_TITLES = { buy: 'شراء استثمار', sell: 'بيع أو استرداد', profit: 'تسجيل أرباح' };

// Decimals a quantity of each unit is usually traded in: a sale prefilled with an amount suggests that many.
const UNIT_DECIMALS = { share: 0, property: 0, gram: 3, usd: 2, eur: 2, sar: 2, unit: 4 };

/**
 * The quantity worth `amount` at the position's price (a sale the advice screen prefills with an amount), rounded to
 * what the unit trades in (more decimals when the position already has them) and the whole position at most; null
 * without a price or when it rounds to nothing (the user types it then).
 */
function quantityForAmount(pos, amount, unit) {
  if (!pos || !(pos.price > 0) || !(pos.quantity > 0) || !(amount > 0)) return null;
  const q = amount / pos.price;
  if (q >= pos.quantity * (1 - 1e-6)) return pos.quantity;
  const held = (String(pos.quantity).split('.')[1] || '').length;
  const dec = Math.min(6, Math.max(UNIT_DECIMALS[unit] ?? 4, held));
  const rounded = Math.round(q * 10 ** dec) / 10 ** dec;
  return rounded > 0 ? Math.min(rounded, pos.quantity) : null;
}

/**
 * openInvestTxForm(ctx, { holdingId, type: 'buy'|'sell'|'profit', tx, prefill: { amount, quantity, accountId, date },
 * onSaved }). A sale prefilled with an amount only gets the quantity that amount buys at the current price.
 */
export function openInvestTxForm(ctx, { holdingId, type = 'buy', tx, prefill = {}, onSaved } = {}) {
  const state0 = ctx.store.getState();
  const holding = state0.holdings.find((x) => x.id === (tx ? tx.holdingId : holdingId));
  if (!holding) { ctx.toast('الاستثمار ده مش موجود', { type: 'danger' }); return null; }
  const editing = !!tx;
  const cur = currencyOf(state0, holding);
  const moneyUnit = isMoneyUnit(holding.unit);
  const uLabel = unitLabel(holding.unit, cur);
  let kind = editing ? tx.type : (KIND_LABELS[type] ? type : 'buy');
  let sellAll = false;

  const typeSeg = editing ? null : segmented({
    name: 'type', value: kind, options: Object.keys(KIND_LABELS).map((k) => ({ value: k, label: KIND_LABELS[k] })),
    onChange: (v) => { kind = v; sellAll = false; paintKind(); refresh(); },
  });
  const amountCtl = amountInput({ name: 'amount', currency: cur, value: tx ? tx.amount : prefill.amount, autofocus: true });
  const qtyCtl = quantityInput({ name: 'quantity', unit: uLabel, value: moneyUnit ? undefined : (tx ? tx.quantity : prefill.quantity) });
  const allBtn = button('الكل', {
    variant: 'soft', size: 'sm', cls: 'inv-all-btn',
    onClick: () => {
      const pos = positionAt(dateCtl.value);
      if (!pos) return;
      sellAll = true;
      if (moneyUnit) amountCtl.setValue(roundMinor(pos.quantity * (pos.price || 100)));
      else qtyCtl.setValue(pos.quantity);
      refresh();
    },
  });
  const accountSel = select({ name: 'accountId', options: [] });
  const dateCtl = dateInput({ name: 'date', value: tx ? tx.date : (isValidISO(prefill.date) ? prefill.date : ctx.today) });
  const noteCtl = input({ name: 'note', value: tx ? tx.note || '' : '', placeholder: 'ملاحظة (اختياري)', maxLength: 200 });

  const info = h('div.inv-info', { attrs: { 'aria-live': 'polite' } });
  const noAccounts = h('div.inv-no-accounts');
  const fAmount = field({ label: 'المبلغ', control: amountCtl, name: 'amount', required: true });
  const qtyRow = h('div.inv-qty-row', qtyCtl, allBtn);
  qtyRow.focusEl = qtyCtl.focusEl;
  const fQty = field({ label: 'الكمية', control: qtyRow, name: 'quantity', required: true });
  const fAccount = field({ label: 'الحساب', control: accountSel, name: 'accountId', required: true });
  const fDate = field({ label: 'التاريخ', control: dateCtl, name: 'date', required: true });
  const fNote = field({ label: 'ملاحظة', control: noteCtl, name: 'note' });

  // novalidate as an attribute (h() writes a noValidate prop as a no-validate attribute): else the browser's own checks
  // (max, min, step) block the submit silently, before save() can show its Arabic message
  const form = h('form.form.inv-form', { attrs: { novalidate: true }, onSubmit: (e) => { e.preventDefault(); save(); } },
    h('div.inv-holding-head', h('strong', holding.name), h('span.muted.small', ` · ${currencyName(cur)}`)),
    typeSeg ? field({ label: 'نوع العملية', control: typeSeg, name: 'type' }) : null,
    fAmount, fQty, info, noAccounts, fAccount, fDate, fNote);

  function positionAt(date) {
    const s = ctx.store.getState();
    const others = { ...s, transactions: s.transactions.filter((t) => !tx || t.id !== tx.id) };
    return holdingPositions(others, isValidISO(date) ? date : ctx.today)[holding.id] || null;
  }

  function refreshAccounts(selectId) {
    const opts = accountOptions(ctx, cur, tx && tx.accountId);
    const want = selectId || accountSel.value || (tx && tx.accountId) || prefill.accountId;
    setSelectOptions(accountSel, opts, want);
    fAccount.hidden = !opts.length;
    noAccounts.hidden = opts.length > 0;
    if (!noAccounts.hidden && !noAccounts.firstChild) buildNoAccounts();
  }

  function buildNoAccounts() {
    noAccounts.appendChild(alertBox({
      tone: 'warning', title: `مفيش حساب بعملة ${currencyName(cur)}`,
      message: 'الشراء والبيع والأرباح بتتسجل على حساب بنفس عملة الاستثمار. اعمل حساب جديد بالعملة دي، أو حوّل فلوس من حساب تاني الأول.',
    }));
    noAccounts.appendChild(h('div.inv-no-accounts-actions',
      button('إنشاء حساب جديد', {
        variant: 'primary', size: 'sm', icon: 'plus',
        onClick: () => openAccountForm(ctx, {
          prefill: { currency: cur },
          onSaved: (acc) => { refreshAccounts(acc && acc.id); refresh(); },
        }),
      }),
      button('تحويل فلوس لحساب بنفس العملة', {
        variant: 'secondary', size: 'sm', icon: 'transfer',
        onClick: () => { const fab = document.querySelector('.fab'); if (fab) fab.click(); },
      })));
  }

  function derivedQty(v) {
    if (!moneyUnit) return v.quantity;
    if (v.amount === null) return null;
    if (kind === 'sell') {
      const pos = positionAt(v.date);
      if (!pos) return null;
      if (sellAll) return pos.quantity;
      const price = pos.price || 100;
      return Math.min(pos.quantity, v.amount / price);
    }
    return v.amount / 100;
  }

  function paintKind() {
    setLabel(fAmount, kind === 'buy' ? 'المبلغ المدفوع' : kind === 'sell' ? 'المبلغ اللي استلمته' : 'مبلغ الأرباح');
    fQty.hidden = kind === 'profit' || moneyUnit;
    allBtn.hidden = kind !== 'sell';
    form.dataset.kind = kind;
    refresh();
  }

  function refresh() {
    const v = readForm(form);
    info.replaceChildren();
    if (kind === 'buy') {
      if (!moneyUnit && v.amount && v.quantity) {
        const unitPrice = v.amount / v.quantity;
        info.appendChild(h('p.inv-info-line', 'سعر الوحدة المحسوب: ', h('strong', money(Math.round(unitPrice), { currency: cur })),
          ` لكل ${uLabel}`));
      }
      if (moneyUnit && v.amount) info.appendChild(h('p.inv-info-line', `الكمية = المبلغ بـ${CURRENCIES[cur].short} (${fmtQty(v.amount / 100)})`));
    } else if (kind === 'sell') {
      const pos = positionAt(v.date);
      if (pos) {
        // the holding sheet's two figures: the total cost, and the average cost per unit (as there, not for a holding
        // counted in money, and only while something is held)
        const total = `التكلفة الإجمالية ${money(Math.round(pos.costBasis), { currency: cur })}`;
        const perUnit = !moneyUnit && pos.quantity > 0 ? `، ومتوسط التكلفة للوحدة ${money(Math.round(pos.avgCost), { currency: cur })}` : '';
        info.appendChild(h('p.inv-info-line.muted', `اللي عندك دلوقتي: ${fmtQty(pos.quantity, uLabel)} (${total}${perUnit})`));
      }
      const q = derivedQty(v);
      if (pos && v.amount && q && q > 0 && q <= pos.quantity + 1e-6) {
        const costPortion = q >= pos.quantity - 1e-9 ? pos.costBasis : roundMinor((pos.costBasis * q) / pos.quantity);
        const gain = v.amount - costPortion;
        const gainPct = costPortion > 0 ? (gain * 100) / costPortion : 0;
        info.appendChild(h('p.inv-info-line', {
          class: gain > 0 ? 'inv-gain' : gain < 0 ? 'inv-loss' : '',
        }, gain >= 0 ? 'ربح محقق: ' : 'خسارة محققة: ',
        h('strong', money(Math.abs(gain), { currency: cur })), costPortion > 0 ? ` (${pctLabel(Math.abs(gainPct))})` : ''));
      }
    } else if (kind === 'profit') {
      const bad = holding.shariaStatus === 'noncompliant';
      const p = bad ? 100 : Number(holding.purificationPct) || 0;
      if (p > 0) {
        const part = v.amount ? percentOf(v.amount, p) : 0;
        info.appendChild(alertBox({
          tone: bad ? 'danger' : 'warning',
          title: bad ? 'استثمار غير متوافق: الأرباح كلها بتتطهر' : `نسبة التطهير ${pctLabel(p)}`,
          message: v.amount
            ? `لازم تتخلص من ${money(part, { currency: cur })} من الأرباح دي في وجوه الخير بنية التطهير مش الصدقة. هتلاقيها في شاشة الزكاة والتطهير.`
            : 'هنحسب لك الجزء اللي لازم يتطهر أول ما تكتب المبلغ.',
        }));
      }
    }
  }

  function save() {
    const v = readForm(form);
    const errs = {};
    if (!v.amount) errs.amount = kind === 'profit' ? 'اكتب مبلغ الأرباح' : 'اكتب المبلغ';
    if (!isValidISO(v.date)) errs.date = 'اختار التاريخ';
    if (!accountSel.value) errs.accountId = `اختار حساب بعملة ${currencyName(cur)}`;
    let quantity;
    if (kind !== 'profit') {
      quantity = derivedQty(v);
      if (!(quantity > 0)) errs.quantity = 'اكتب الكمية';
      if (kind === 'sell' && quantity > 0) {
        const pos = positionAt(v.date);
        if (!pos || quantity > pos.quantity + 1e-6) {
          errs.quantity = `الكمية أكبر من اللي عندك${pos ? ` (${fmtQty(pos.quantity, uLabel)})` : ''}`;
        }
      }
    }
    if (Object.keys(errs).length) { setErrors(form, errs); return; }
    const payload = { type: kind, date: v.date, amount: v.amount, accountId: accountSel.value, holdingId: holding.id, note: (v.note || '').trim() };
    if (kind !== 'profit') payload.quantity = quantity;
    const before = new Set(ctx.store.getState().transactions.map((t) => t.id));
    const res = editing
      ? ctx.dispatch({ type: 'tx/update', id: tx.id, patch: payload })
      : ctx.dispatch({ type: 'tx/add', tx: payload });
    if (!res.ok) { applyError(ctx, form, res); return; }
    const saved = editing
      ? res.state.transactions.find((t) => t.id === tx.id)
      : res.state.transactions.find((t) => !before.has(t.id));
    modal.close(saved);
    ctx.toast(editing ? 'اتحفظت التعديلات' : kind === 'buy' ? 'اتسجل الشراء' : kind === 'sell' ? 'اتسجل البيع' : 'اتسجلت الأرباح', { type: 'success' });
    if (onSaved) onSaved(saved);
  }

  async function remove() {
    const ok = await confirmDialog({ title: 'حذف العملية', message: 'هتتحذف العملية دي من السجل وهيتعدل رصيد الحساب والاستثمار. متأكد؟', confirmLabel: 'احذف', danger: true });
    if (!ok) return;
    const res = ctx.dispatch({ type: 'tx/delete', id: tx.id });
    if (!res.ok) { applyError(ctx, form, res); return; }
    const undo = undoAction(ctx.store); // right after the dispatch: it undoes only while nothing else changed since
    modal.close();
    ctx.toast('اتحذفت العملية', { action: undo });
    if (onSaved) onSaved(null);
  }

  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  const modal = formModal({
    title: editing ? `تعديل: ${KIND_TITLES[kind] || 'عملية'}` : KIND_TITLES[kind], form, size: 'md',
    extra: editing ? h('button.btn.btn-danger-soft.btn-lg', { type: 'button', onClick: remove }, 'حذف') : null,
  });
  if (!editing && kind === 'sell' && !moneyUnit && !(prefill.quantity > 0)) {
    const q = quantityForAmount(positionAt(dateCtl.value), prefill.amount, holding.unit);
    if (q) qtyCtl.setValue(q);
  }
  refreshAccounts();
  paintKind();
  return modal;
}

// ---------------------------------------------------------------------------
// Price of one holding
// ---------------------------------------------------------------------------

/** openPriceForm(ctx, holding): new price per unit; for money-unit holdings the current total value instead. */
export function openPriceForm(ctx, holdingArg) {
  const state0 = ctx.store.getState();
  const holding = state0.holdings.find((x) => x.id === (holdingArg && holdingArg.id));
  if (!holding) { ctx.toast('الاستثمار ده مش موجود', { type: 'danger' }); return null; }
  const cur = currencyOf(state0, holding);
  const moneyUnit = isMoneyUnit(holding.unit);
  const metal = PRICE_SOURCES[holding.priceSource] && PRICE_SOURCES[holding.priceSource].metal;
  const pos = freshD(ctx).positions[holding.id];
  const quantity = pos ? pos.quantity : 0;
  const uLabel = unitLabel(holding.unit, cur);

  if (metal) {
    const body = h('div.stack',
      alertBox({
        tone: 'info', title: 'سعر الاستثمار ده بيتحسب من سعر جرام الذهب أو الفضة',
        message: 'عشان تغيّر قيمته حدّث سعر الجرام، وكل استثمارات الذهب والفضة هتتحدث مرة واحدة.',
      }),
      h('div', button('تحديث أسعار الذهب والفضة', { variant: 'primary', onClick: () => { modal.close(); openMetalPricesForm(ctx); } })));
    const modal = openModal({ title: `تحديث السعر: ${holding.name}`, body, size: 'sm' });
    return modal;
  }

  const lastPrice = holding.price > 0 ? holding.price : null;
  const amountCtl = amountInput({
    name: 'price', currency: cur, autofocus: true,
    value: moneyUnit && pos ? pos.value : (lastPrice ? Math.round(lastPrice) : undefined),
  });
  const dateCtl = dateInput({ name: 'date', value: ctx.today });
  const hint = moneyUnit
    ? `القيمة الحالية بعد الأرباح المضافة. المسجل عندك ${fmtQty(quantity, uLabel)}.`
    : lastPrice ? `آخر سعر مسجل ${money(Math.round(lastPrice), { currency: cur })}${holding.priceDate ? ` بتاريخ ${fmtDate(holding.priceDate)}` : ''}.` : 'لسه مفيش سعر مسجل: القيمة الحالية بتتحسب بالتكلفة.';
  const info = h('p.inv-info-line.muted', { attrs: { 'aria-live': 'polite' } });
  const form = h('form.form.inv-form', { attrs: { novalidate: true }, onSubmit: (e) => { e.preventDefault(); save(); } },
    field({
      label: moneyUnit ? 'القيمة الحالية الإجمالية' : `السعر الجديد للـ${uLabel}`, control: amountCtl, name: 'price', required: true, hint,
    }),
    info,
    field({ label: 'تاريخ السعر', control: dateCtl, name: 'date', required: true }));

  const refresh = () => {
    const v = amountCtl.getValue();
    info.textContent = '';
    if (moneyUnit && v && quantity > 0) info.textContent = `سعر الوحدة الجديد ${money(v / quantity, { currency: cur, decimals: 4 })} للـ${uLabel}`;
    else if (!moneyUnit && v && quantity > 0) info.textContent = `قيمة ${fmtQty(quantity, uLabel)} بالسعر ده: ${money(roundMinor(v * quantity), { currency: cur })}`;
  };
  form.addEventListener('input', refresh);

  function save() {
    const v = readForm(form);
    const errs = {};
    if (!v.price) errs.price = moneyUnit ? 'اكتب القيمة الحالية' : 'اكتب السعر';
    if (!isValidISO(v.date)) errs.date = 'اختار التاريخ';
    if (moneyUnit && v.price && !(quantity > 0)) errs.price = 'مفيش رصيد مسجل في الاستثمار ده عشان نحدّث قيمته';
    if (Object.keys(errs).length) { setErrors(form, errs); return; }
    const price = moneyUnit ? v.price / quantity : v.price;
    const res = ctx.dispatch({ type: 'holding/setPrice', id: holding.id, price, date: v.date });
    if (!res.ok) { applyError(ctx, form, res); return; }
    modal.close();
    ctx.toast('اتحدّث السعر', { type: 'success' });
  }
  const modal = formModal({ title: `تحديث السعر: ${holding.name}`, form, size: 'sm', submitLabel: 'حفظ السعر' });
  refresh();
  return modal;
}

// ---------------------------------------------------------------------------
// Metal prices (gold 24/21/18 and silver, per gram)
// ---------------------------------------------------------------------------

const METALS = [
  { key: 'gold24', label: 'الذهب عيار 24' },
  { key: 'gold21', label: 'الذهب عيار 21' },
  { key: 'gold18', label: 'الذهب عيار 18' },
  { key: 'silver', label: 'الفضة (نقية)' },
];

/**
 * The metal prices a zakat valued on `day` uses: the one the nisab is valued from (`basis`: nisabInfo's priceKey with
 * `prices`, the saved prices with those typed over them: with karat 21 and no 21K price, the 24K one) and those of the
 * investments held then.
 */
function metalsInUse(state, day, prices) {
  const basis = nisabInfo({ ...state.settings, metalPrices: prices }).priceKey;
  const inUse = new Set([basis]);
  const positions = holdingPositions(state, day);
  for (const holding of state.holdings || []) {
    const metal = PRICE_SOURCES[holding.priceSource]?.metal;
    if (metal && positions[holding.id]?.quantity > 0) inUse.add(metal);
  }
  return { basis, inUse };
}

/**
 * openMetalPricesForm(ctx, { date }): prices per gram typed by the user (the app is offline). `date` (ISO, not after
 * today; default today) is the day the prices are for: the zakat screen passes the day the hawl completed, whose
 * price the zakat is valued at (SPEC §6.2). The day in the form is saved as metalPricesUpdatedAt with the prices
 * typed; a currency switch alone converts the saved prices and keeps their date (settings/update). For a past day the
 * saved prices are not of (given, or picked in the form) the fields are empty, the saved prices as placeholders: a
 * saved price is never recorded as that day's unless it is typed again. As every price carries that one date, the
 * prices the nisab or a held investment is valued at must then all be typed (one left empty would be dated that day).
 */
export function openMetalPricesForm(ctx, { date } = {}) {
  const settings = ctx.store.getState().settings;
  const prices = settings.metalPrices || {};
  const savedCur = isCurrencyCode(settings.metalPricesCurrency) ? settings.metalPricesCurrency : 'EGP';
  const savedValue = (k) => (prices[k] > 0 ? Math.round(prices[k]) : undefined);
  const day = isValidISO(date) && date < ctx.today ? date : ctx.today;
  const updated = String(settings.metalPricesUpdatedAt || '').slice(0, 10);
  // a past day the saved prices are not of (the day the hawl completed): prefilled, today's prices would read as that
  // day's and one click would record them so, hiding the stale-price warning
  const hasSaved = METALS.some((m) => savedValue(m.key));
  const isBlankDay = (d) => hasSaved && isValidISO(d) && d < ctx.today && d !== updated;
  let blank = isBlankDay(day);
  const ctls = {};
  // An empty field keeps its saved price and only a price typed is sent: after a currency switch (settings/update
  // converts every saved price left empty at today's rate, so an old number is never stored as the new currency) and
  // on a blank day. The placeholder shows what an empty field stays or becomes. Back on the saved currency and a day
  // that is not blank, the fields not typed show the saved prices again.
  const typed = new Set();
  const placeholderFor = (k, c) => {
    const est = c === savedCur ? (blank ? prices[k] : null) : convertPrice(prices[k], savedCur, c, settings, ctx.today);
    return est > 0 ? minorToInput(Math.round(est)) : '0';
  };
  function paintPrices() {
    const c = curSel.value;
    for (const m of METALS) {
      if (typed.has(m.key)) continue;
      ctls[m.key].setValue(c === savedCur && !blank ? savedValue(m.key) : null);
      ctls[m.key].input.placeholder = placeholderFor(m.key, c);
    }
    refresh();
  }
  const curSel = currencySelect({
    name: 'currency', value: savedCur,
    onChange: (c) => {
      typed.clear();
      for (const m of METALS) ctls[m.key].setCurrency(c);
      paintPrices();
    },
  });
  for (const m of METALS) {
    ctls[m.key] = amountInput({ name: m.key, currency: savedCur, value: blank ? undefined : savedValue(m.key), autofocus: m.key === 'gold24' });
    if (blank) ctls[m.key].input.placeholder = placeholderFor(m.key, savedCur);
    ctls[m.key].input.addEventListener('input', () => typed.add(m.key));
  }
  const fillBtn = button('', { variant: 'soft', size: 'sm', cls: 'inv-fill-btn', onClick: () => {
    const g24 = ctls.gold24.getValue();
    if (!g24) return;
    ctls.gold21.setValue(roundMinor((g24 * 21) / 24));
    ctls.gold18.setValue(roundMinor((g24 * 18) / 24));
    typed.add('gold21'); typed.add('gold18');
    refresh();
  } });
  fillBtn.replaceChildren(h('span.btn-label', digitize('احسب عيار 21 و18 من عيار 24')));
  const fillBox = h('div.inv-fill-box', { hidden: true },
    h('p.field-hint', digitize('سعر عيار 21 = سعر 24 × 21 ÷ 24، وعيار 18 = سعر 24 × 18 ÷ 24. تقدر تعدّلهم بعدها لو سعر السوق مختلف.')), fillBtn);

  // the gold price the nisab is valued from (settings.nisabGoldKarat, as nisabInfo reads it) says so, and that it is the
  // gram price without workmanship (fatwa 8087 values the nisab in unworked gold); with karat 21 the 24K price serves
  // when the 21K one is empty. On the silver basis (its own hint is on the silver field) the gold hints say they apply
  // to the gold nisab.
  const karat = nisabGoldKarat(settings);
  const gold = nisabInfo(settings).basis === 'gold';
  const nisabHint = (key) => {
    if (key === `gold${karat}`) return digitize(`${gold ? '' : 'لو اخترت نصاب الذهب، '}النصاب (${NISAB_GOLD_GRAMS} جرام عيار ${karat}) بيتحسب من السعر ده. اكتب سعر الجرام من غير مصنعية.`);
    if (key === 'gold24' && karat === 21) return digitize(`لو سعر عيار 21 فاضي، ${gold ? 'النصاب' : 'نصاب الذهب'} بيتحسب من السعر ده × 21 ÷ 24.`);
    return undefined;
  };
  const age = isValidISO(updated) ? diffDays(updated, ctx.today) : null;
  const status = alertBox({
    tone: age === null ? 'warning' : age > STALE_METAL_DAYS ? 'warning' : 'info',
    title: age === null ? 'لسه ما حطيتش أسعار' : age > STALE_METAL_DAYS ? 'الأسعار قديمة' : 'الأسعار محدّثة',
    message: age === null
      ? 'ميزان شغال بدون إنترنت، فالأسعار بتتكتب من عندك. ابحث عن سعر الجرام النهاردة من تاجر أو موقع أسعار الذهب واكتبه هنا.'
      : `آخر تحديث ${fmtDate(updated)} (${relative(updated, ctx.today)}). ميزان شغال بدون إنترنت، فالأسعار بتتكتب من عندك.`,
  });
  // a past day (the day the hawl completed, or one picked): the prices typed are recorded as that day's
  const dayNote = h('div.inv-day-note', { hidden: true });
  function paintDayNote(d) {
    const past = isValidISO(d) && d < ctx.today;
    dayNote.hidden = !past;
    dayNote.replaceChildren(...(past ? [alertBox({
      tone: 'info', title: `أسعار يوم ${fmtDate(d)}`,
      message: [
        'اكتب سعر الجرام في اليوم ده. ولو السعر اللي معاك من يوم تاني، غيّر «تاريخ السعر» عشان يتسجل بتاريخه الصح.',
        blank ? ' الأرقام الباهتة هي الأسعار المحفوظة ومش من اليوم ده: اكتب سعر اليوم ده لكل عيار بيتحسب بيه النصاب أو استثمار عندك.' : '',
      ].join(''),
    })] : []));
  }
  const currencyNote = h('p.field-hint.inv-cur-note', { hidden: true });
  const dateCtl = dateInput({
    name: 'metalPricesUpdatedAt', value: day, max: ctx.today,
    onChange: (d) => {
      const b = isBlankDay(d);
      if (b !== blank) { blank = b; paintPrices(); }
      paintDayNote(d);
    },
  });
  paintDayNote(day);

  const form = h('form.form.inv-form', { attrs: { novalidate: true }, onSubmit: (e) => { e.preventDefault(); save(); } },
    status,
    field({
      label: 'تاريخ السعر', control: dateCtl, name: 'metalPricesUpdatedAt',
      hint: 'اليوم اللي الأسعار دي بتاعته. ميزان بيحسب الزكاة بسعر يوم تمام الحول، فلو بتسجّل سعر اليوم ده اختار تاريخه.',
    }),
    dayNote,
    field({ label: 'عملة الأسعار', control: curSel, name: 'currency', hint: 'سعر الجرام بالعملة دي. الاستثمارات بعملة تانية بتتحول بسعر الصرف.' }),
    currencyNote,
    field({ label: digitize('عيار 24 (للجرام)'), control: ctls.gold24, name: 'gold24', hint: nisabHint('gold24') }),
    fillBox,
    field({ label: digitize('عيار 21 (للجرام)'), control: ctls.gold21, name: 'gold21', hint: nisabHint('gold21') }),
    field({ label: digitize('عيار 18 (للجرام)'), control: ctls.gold18, name: 'gold18' }),
    field({ label: 'الفضة (للجرام)', control: ctls.silver, name: 'silver', hint: digitize(`لو بتحسب النصاب بالفضة (${NISAB_SILVER_GRAMS} جرام) اكتب سعر الجرام النقي.`) }));

  function refresh() {
    const g24 = ctls.gold24.getValue();
    const g21 = ctls.gold21.getValue();
    const g18 = ctls.gold18.getValue();
    const e21 = g24 ? roundMinor((g24 * 21) / 24) : null;
    const e18 = g24 ? roundMinor((g24 * 18) / 24) : null;
    fillBox.hidden = !(g24 && (g21 !== e21 || g18 !== e18));
    const changed = curSel.value !== savedCur;
    currencyNote.hidden = !changed;
    currencyNote.textContent = changed ? 'غيّرت العملة: اكتب الأسعار اللي تعرفها بالعملة الجديدة، واللي تسيبه فاضي هنحوّله من سعره القديم بسعر الصرف.' : '';
  }
  form.addEventListener('input', refresh);

  function save() {
    const v = readForm(form);
    const errs = {};
    // a price typed but unreadable ("abc", three decimals, 0) is refused, not skipped as if the field were empty
    for (const m of METALS) {
      if (ctls[m.key].input.value.trim() && ctls[m.key].getValue() === null) errs[m.key] = 'اكتب رقمًا صحيحًا';
    }
    const pricesDay = v.metalPricesUpdatedAt || ctx.today; // left empty: today
    if (!isValidISO(pricesDay)) errs.metalPricesUpdatedAt = 'اختار التاريخ';
    else if (pricesDay > ctx.today) errs.metalPricesUpdatedAt = 'تاريخ الأسعار مينفعش يكون بعد النهارده';
    if (Object.keys(errs).length) { setErrors(form, errs); return; }
    const changedCur = v.currency !== savedCur;
    const patchPrices = {};
    for (const m of METALS) {
      // left empty: settings/update keeps the saved price (converted, after a currency switch)
      if ((changedCur || blank) && !typed.has(m.key)) continue;
      if (v[m.key]) patchPrices[m.key] = v[m.key];
    }
    const converts = changedCur && METALS.some((m) => prices[m.key] > 0);
    if (!Object.values(patchPrices).some((x) => x > 0) && !converts) {
      setErrors(form, { gold24: 'اكتب سعر واحد على الأقل' });
      return;
    }
    if (blank && Object.keys(patchPrices).length) {
      // a saved price left empty keeps its number but would be dated that day (one date for every price): refused for
      // the prices the nisab or a held investment is valued at, whose zakat would use another day's price unwarned
      const { basis, inUse } = metalsInUse(ctx.store.getState(), pricesDay, { ...prices, ...patchPrices });
      for (const m of METALS) {
        if (inUse.has(m.key) && savedValue(m.key) && !(patchPrices[m.key] > 0)) {
          errs[m.key] = m.key === basis
            ? 'اكتب سعر اليوم ده هنا كمان: النصاب بيتحسب منه، والسعر المحفوظ مش من اليوم ده.'
            : 'اكتب سعر اليوم ده هنا كمان: استثمار عندك بيتحسب بيه، والسعر المحفوظ مش من اليوم ده.';
        }
      }
      if (Object.keys(errs).length) { setErrors(form, errs); return; }
    }
    const patch = {};
    if (Object.keys(patchPrices).length) {
      patch.metalPrices = patchPrices;
      // the day of the prices typed (settings/update stamps today without it); never sent alone: it would be stored
      // as the date of prices that were not re-entered
      if (pricesDay !== ctx.today) patch.metalPricesUpdatedAt = pricesDay;
    }
    if (changedCur) patch.metalPricesCurrency = v.currency;
    const res = ctx.dispatch({ type: 'settings/update', patch });
    if (!res.ok) { applyError(ctx, form, res, { metalPricesCurrency: 'currency' }); return; }
    modal.close();
    ctx.toast(patch.metalPrices ? 'اتحدّثت أسعار الذهب والفضة' : `الأسعار بقت بـ${currencyName(v.currency)}، اتحوّلت بسعر الصرف`, { type: 'success' });
  }
  const modal = formModal({ title: 'أسعار الذهب والفضة', form, size: 'md', submitLabel: 'حفظ الأسعار' });
  refresh();
  return modal;
}
