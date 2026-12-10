// Transaction form: quick add / edit for every non-investment type. Investment types (buy / sell / profit) belong to
// investTxForm. A modal module: the DOM is built once and owned until the modal closes.
import { h, domId } from '../dom.js';
import { icon } from '../icons.js';
import { openModal, confirmDialog } from '../components/modal.js';
import { undoAction } from '../components/toast.js';
import {
  field, input, amountInput, dateInput, select, toggle, segmented, chips, setErrors,
} from '../components/form.js';
import { alertBox, button } from '../components/widgets.js';
import { money, num, date as fmtDate } from '../format.js';
import { TX_TYPES } from '../../core/constants.js';
import { addDays, isValidISO } from '../../core/dates.js';
import { CURRENCY_CODES, currencyInfo, isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency, convert, currenciesInUse, impliedRate } from '../../core/fx.js';
import { resolveAccountBucket, activeGoalIds, accountBalances } from '../../domain/ledger.js';
import { computePurification } from '../../domain/purification.js';
import { getDerived } from '../../domain/derive.js';
import { openInvestTxForm } from './investTxForm.js';
import { openCategoryForm } from './categoryForm.js';
import { openAccountForm } from './accountForm.js';
import { openSmartEntry } from './smartEntryForm.js';

const INVEST_TYPES = ['buy', 'sell', 'profit'];
const OTHER_TYPES = ['charity', 'zakat', 'adjust', 'lend', 'borrow', 'repay_in', 'repay_out'];
const OTHER_LABELS = { charity: 'صدقة', adjust: 'تسوية رصيد' };
const DEBT_DIR = { lend: 'owed_to_me', repay_in: 'owed_to_me', borrow: 'i_owe', repay_out: 'i_owe' };
const ACCOUNT_LABEL = {
  income: 'داخل على حساب', borrow: 'داخل على حساب', repay_in: 'داخل على حساب', adjust: 'الحساب',
  transfer: 'من حساب',
};
const VISIBLE_CATEGORIES = 9;
const MSG_GENERIC = 'حصل خطأ، جرّب تاني';
const FIELD_NAMES = ['amount', 'toAmount', 'categoryId', 'accountId', 'toAccountId', 'debtId', 'hawlKey', 'direction', 'date', 'note', 'type'];
const RIBA_HINT = 'الفايدة البنكية مش دخل ليك: هتتسجل لوحدها عشان تخرجها في وجوه الخير (تطهير)';

const otherLabel = (t) => OTHER_LABELS[t] || TX_TYPES[t].label;
/** Money inside a sentence: blurs with "إخفاء المبالغ" (body.hide-amounts .sensitive). */
const sens = (text) => h('span.sensitive', text);

const live = (ctx) => {
  const state = ctx.store && ctx.store.getState ? ctx.store.getState() : ctx.state;
  return { state, d: getDerived(state, ctx.today) };
};

export function openTxForm(ctx, { tx, type, prefill, onSaved } = {}) {
  const wanted = tx ? tx.type : (type || (prefill && prefill.type) || 'expense');
  if (INVEST_TYPES.includes(wanted)) {
    const holdingId = (tx && tx.holdingId) || (prefill && prefill.holdingId);
    return openInvestTxForm(ctx, { holdingId, type: wanted, tx, prefill, onSaved });
  }

  const editing = !!tx;
  let { state, d } = live(ctx);
  const settings = state.settings;
  const base = baseCurrency(settings);
  const multi = currenciesInUse(state).length > 1;
  const init = { ...(prefill || {}), ...(tx || {}) };

  // ----- accounts ----------------------------------------------------------
  const keepIds = new Set([init.accountId, init.toAccountId].filter(Boolean));
  const usable = state.accounts.filter((a) => !a.archived || (editing && keepIds.has(a.id)));
  if (!usable.length) return openNoAccount(ctx, { tx, type, prefill, onSaved });
  const accountById = (id) => state.accounts.find((a) => a.id === id) || null;
  const curOf = (id) => {
    const a = accountById(id);
    return a && isCurrencyCode(a.currency) ? a.currency : base;
  };
  const accountOptions = (exclude) => usable.filter((a) => a.id !== exclude).map((a) => ({
    value: a.id, label: multi ? `${a.name} (${currencyInfo(curOf(a.id)).symbol})` : a.name,
  }));
  const since = addDays(ctx.today, -90);
  const recent = state.transactions.filter((t) => t.date >= since);
  const defaultAccount = () => {
    const counts = new Map();
    for (const t of recent) counts.set(t.accountId, (counts.get(t.accountId) || 0) + 1);
    const ops = usable.filter((a) => !a.archived && resolveAccountBucket(a, activeGoalIds(state)) === 'operating');
    const pool = ops.length ? ops : usable;
    return [...pool].sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0))[0].id;
  };
  // Zakat is usually one large payment: by default it comes from the operating account holding the most money in the
  // base currency (the currency the zakat is reckoned in), not from the most used one (often a small cash wallet).
  const zakatAccount = () => {
    const bal = live(ctx).d.balances || {};
    const open = usable.filter((a) => !a.archived);
    const ops = open.filter((a) => resolveAccountBucket(a, activeGoalIds(state)) === 'operating');
    const inBase = (a) => curOf(a.id) === base;
    const pool = [ops.filter(inBase), open.filter(inBase), ops, open].find((p) => p.length);
    if (!pool) return defaultAccount();
    const worth = (a) => convert(bal[a.id] || 0, curOf(a.id), base, settings, ctx.today);
    return [...pool].sort((a, b) => worth(b) - worth(a))[0].id;
  };

  // ----- state -------------------------------------------------------------
  const wantedType = tx ? tx.type : (type || init.type);
  const startType = wantedType && TX_TYPES[wantedType] && !INVEST_TYPES.includes(wantedType) ? wantedType : 'expense';
  let mainType = OTHER_TYPES.includes(startType) ? 'other' : startType;
  let otherType = OTHER_TYPES.includes(startType) ? startType : 'charity';
  let toTouched = !!(editing && init.toAmount);
  let catKind = null;
  let debtField = null;
  // The account follows the type (zakat: zakatAccount, else defaultAccount) until the user picks one; an edited or
  // prefilled account is kept. The amount the form fills in itself (what is left of the zakat) follows the hawl and
  // the account until the user types one.
  const accountFixed = editing || !!(init.accountId && usable.some((a) => a.id === init.accountId));
  let accountTouched = false;
  let amountAuto = false;
  const effType = () => (mainType === 'other' ? otherType : mainType);

  // ----- controls ----------------------------------------------------------
  const smartBtn = ctx.claude && ctx.claude.sample && !editing
    ? button('✨ اكتبها بكلامك', { variant: 'soft', block: true, onClick: () => { handle.close(); openSmartEntry(ctx, { editor: openTxForm }); } })
    : null;

  const typeC = segmented({
    name: 'type', value: mainType, cls: 'transactions-types', label: 'نوع المعاملة', // no visible label: the group names itself
    options: [
      { value: 'expense', label: 'مصروف' }, { value: 'income', label: 'دخل' },
      { value: 'transfer', label: 'تحويل' }, { value: 'other', label: 'أنواع أخرى' },
    ],
    onChange: (v) => { mainType = v; applyType(); },
  });
  const otherC = select({
    name: 'otherType', value: otherType,
    options: OTHER_TYPES.map((t) => ({ value: t, label: otherLabel(t) })),
    onChange: (v) => { otherType = v; applyType(); },
  });
  const accId = init.accountId && usable.some((a) => a.id === init.accountId) ? init.accountId : defaultAccount();
  const amountC = amountInput({
    name: 'amount', value: init.amount, currency: curOf(accId), autofocus: true,
    onChange: () => { amountAuto = false; autoFillTo(); paintRate(); paintOverdraft(); },
  });
  const toAmountC = amountInput({
    name: 'toAmount', value: init.toAmount, currency: curOf(init.toAccountId),
    onChange: () => { toTouched = true; paintRate(); },
  });
  const accountC = select({
    name: 'accountId', value: accId, options: accountOptions(),
    onChange: () => { accountTouched = true; onAccountsChanged(); },
  });
  const toAccountC = select({
    name: 'toAccountId', value: init.toAccountId || '', placeholder: 'اختار الحساب اللي هتحوّل له', options: accountOptions(),
    onChange: () => { onAccountsChanged(); },
  });
  const dateC = dateInput({ name: 'date', value: init.date || ctx.today, onChange: () => { prefillZakat(); paintOverdraft(); } });
  const noteC = input({ name: 'note', value: init.note || '', placeholder: 'ملاحظة (اختياري)', maxLength: 140, autocomplete: 'off' });
  const dirC = segmented({
    name: 'direction', value: init.direction === 'out' ? 'out' : 'in',
    options: [{ value: 'in', label: 'زيادة في الرصيد', icon: 'arrowDown' }, { value: 'out', label: 'نقص من الرصيد', icon: 'arrowUp' }],
    onChange: () => paintOverdraft(),
  });
  const purifyC = toggle({
    name: 'purification', checked: !!init.purification, label: 'تطهير مال غير مشروع',
    onChange: () => paintPurify(),
  });

  // zakat hawl options (current hawl, then unpaid saved records). Zakat is owed per currency (byCurrency, native
  // minor units); a saved hawl's totals are in the currency it was closed in (r.currency), not necessarily the base.
  const recordCur = (r) => (isCurrencyCode(r.currency) ? r.currency : base);
  const owedParts = (byCurrency, total, totalCur) => {
    const parts = Object.entries(byCurrency || {})
      .filter(([code, v]) => isCurrencyCode(code) && Number(v && v.remaining) > 0)
      .map(([code, v]) => ({ amount: Number(v.remaining), currency: code }));
    return parts.length ? parts : (total > 0 ? [{ amount: total, currency: totalCur }] : []); // data from before byCurrency
  };
  // One currency owed: that amount in it (like the zakat screen); several: their total in the base currency today.
  const leftText = (r) => {
    const parts = owedParts(r.byCurrency, r.remaining, recordCur(r));
    if (parts.length === 1) return money(parts[0].amount, { currency: parts[0].currency });
    return Number.isFinite(r.remainingBase) ? money(r.remainingBase, { currency: base }) : money(r.remaining, { currency: recordCur(r) });
  };
  const hawlOptions = () => {
    const z = d.zakat || {};
    const out = [];
    const seen = new Set();
    const add = (value, label) => { if (value && !seen.has(value)) { seen.add(value); out.push({ value, label }); } };
    if (z.currentHawlKey) add(z.currentHawlKey, `الحول الحالي (ينتهي ${fmtDate(z.currentHawlKey)})`);
    for (const r of z.records || []) {
      if (r.remaining > 0) add(r.record.hawlEnd, `حول انتهى ${fmtDate(r.record.hawlEnd)} (متبقي ${leftText(r)})`);
    }
    if (init.hawlKey) add(init.hawlKey, `حول ينتهي ${fmtDate(init.hawlKey)}`);
    return out;
  };
  const hawls = hawlOptions();
  const hawlC = select({
    name: 'hawlKey', value: init.hawlKey || (hawls[0] && hawls[0].value) || '', placeholder: hawls.length ? undefined : 'من غير ربط بحول', options: hawls,
    onChange: () => { prefillZakat(); paintOverdraft(); },
  });

  // ----- fields / hosts ----------------------------------------------------
  const amountField = field({ label: 'المبلغ', name: 'amount', control: amountC });
  // Non-blocking warning under the amount when the payment is more than the account holds. The live region stays in
  // the page while empty (no display:none), so the warning is announced when it appears.
  const overdraftBox = h('div.transactions-overdraft', { id: domId('overdraft'), attrs: { 'aria-live': 'polite' } });
  amountField.insertBefore(overdraftBox, amountField.querySelector('.field-error'));
  amountC.input.setAttribute('aria-describedby', [amountC.input.getAttribute('aria-describedby'), overdraftBox.id].filter(Boolean).join(' '));
  const toAmountField = field({
    label: 'المبلغ اللي وصل', name: 'toAmount', control: toAmountC,
    hint: 'بالعملة بتاعة الحساب اللي استلم. اتحسب بسعر النهارده ومتاح تعدّله على اللي حصل فعلًا.',
  });
  const rateBox = h('div.transactions-rate', { attrs: { 'aria-live': 'polite' } });
  const otherField = field({ label: 'نوع المعاملة', name: 'otherType', control: otherC });
  const catHost = h('div.transactions-cats');
  const catField = field({ label: 'التصنيف', name: 'categoryId', control: catHost });
  // field() names the host div (by the field label) and describes it (by the field error); the host holds the category
  // radio group and its two tool buttons. Screen readers land on the radio group, so it takes the name and the
  // description over (buildCats): the host stays an unnamed group and "التصنيف" is heard once.
  const catAria = { labelledby: catHost.getAttribute('aria-labelledby'), describedby: catHost.getAttribute('aria-describedby') };
  catHost.removeAttribute('aria-labelledby');
  catHost.removeAttribute('aria-describedby');
  const ribaBox = h('div.transactions-riba', { hidden: true }, alertBox({ tone: 'warning', message: RIBA_HINT }));
  const debtHost = h('div.transactions-debt');
  const hawlField = field({
    label: 'بتدفعها عن أنهي حول؟', name: 'hawlKey', control: hawlC,
    hint: hawls.length ? 'الزكاة بتتربط بالحول عشان نعرف المتبقي منها.' : 'لسه محدّدتش حول للزكاة. تقدر تسجّل الدفعة وتربطها بعدين من شاشة الزكاة.',
  });
  const dirField = field({ label: 'اتجاه التسوية', name: 'direction', control: dirC });
  const purifyHint = h('p.field-hint', { id: domId('hint') });
  purifyC.input.setAttribute('aria-describedby', purifyHint.id); // the switch is heard with what it settles
  const purifyField = h('div.field', { dataset: { field: 'purification' } }, purifyC, purifyHint);
  const accountField = field({ label: 'الحساب', name: 'accountId', control: accountC });
  const toAccountField = field({ label: 'إلى حساب', name: 'toAccountId', control: toAccountC });
  const dateField = field({ label: 'التاريخ', name: 'date', control: dateC });
  const noteField = field({ label: 'ملاحظة', name: 'note', control: noteC });

  // ----- helpers -----------------------------------------------------------
  const crossInfo = () => {
    if (effType() !== 'transfer' || !toAccountC.value) return null;
    const from = curOf(accountC.value);
    const to = curOf(toAccountC.value);
    return from !== to ? { from, to } : null;
  };

  function autoFillTo() {
    const x = crossInfo();
    if (!x || toTouched) return;
    const amt = amountC.getValue();
    toAmountC.setValue(amt ? convert(amt, x.from, x.to, settings, ctx.today) : null);
  }

  function paintRate() {
    rateBox.replaceChildren();
    const x = crossInfo();
    if (!x) return;
    const a = amountC.getValue();
    const b = toAmountC.getValue();
    if (!a || !b) return;
    const rate = impliedRate(a, x.from, b, x.to);
    if (!rate) return;
    const nonEgp = x.from === 'EGP' ? x.to : x.from;
    rateBox.appendChild(h('span.transactions-rate-text', `سعر التحويل: 1 ${currencyInfo(nonEgp).short} = ${num(rate, 2)} جنيه`));
    rateBox.appendChild(button('احفظه كسعر النهارده', { variant: 'ghost', size: 'sm', onClick: () => saveRate(nonEgp, rate) }));
  }

  function saveRate(code, rate) {
    const res = ctx.dispatch({ type: 'fx/setRate', currency: code, rate, date: ctx.today });
    if (res.ok) ctx.toast(`اتحفظ سعر ${currencyInfo(code).short} النهارده`, { type: 'success' });
    else ctx.toast(res.error || MSG_GENERIC, { type: 'danger' });
  }

  function onAccountsChanged() {
    amountC.setCurrency(curOf(accountC.value));
    if (toAccountC.value) toAmountC.setCurrency(curOf(toAccountC.value));
    const x = crossInfo();
    toAmountField.hidden = !x;
    if (x) autoFillTo();
    prefillZakat();
    paintRate();
    paintOverdraft();
    if (effType() === 'charity') paintPurify(); // what is left to give away depends on the account's currency
  }

  // What is left to pay on a hawl, per currency (parts), and the date its wealth was valued on: a saved hawl first,
  // then the open hawl (same lookup order as the zakat payment form). With no hawl set yet (no key), the open
  // estimate, as before.
  function hawlLeft(key) {
    const z = d.zakat || {};
    const rec = key ? (z.records || []).find((r) => r.record.hawlEnd === key) : null;
    if (rec) {
      const v = rec.record.valuationDate;
      return { parts: owedParts(rec.byCurrency, rec.remaining, recordCur(rec)), valuedOn: isValidISO(v) && v <= key ? v : key };
    }
    if (!key || key === z.currentHawlKey) {
      return { parts: owedParts(z.currentByCurrency, z.remainingCurrent || 0, base), valuedOn: isValidISO(z.valuationDate) ? z.valuationDate : ctx.today };
    }
    return { parts: [], valuedOn: ctx.today };
  }

  // A new zakat payment starts at what is left on the chosen hawl in the paying account's currency: its own currency's
  // remainder as is, each other currency's converted at the rate the zakat domain credits a payment's excess at (the
  // later of the payment date and the valuation date), so paying it settles the hawl with no rounding remainder.
  // Recomputed when the hawl, the account or the date changes, until the user types an amount.
  function prefillZakat() {
    if (editing || effType() !== 'zakat') return;
    if (!amountAuto && amountC.getValue() !== null) return;
    const to = curOf(accountC.value);
    const { parts, valuedOn } = hawlLeft(hawlC.value);
    const paidOn = isValidISO(dateC.value) ? dateC.value : ctx.today;
    const when = paidOn > valuedOn ? paidOn : valuedOn;
    const total = parts.reduce((s, p) => s + (p.currency === to ? p.amount : convert(p.amount, p.currency, to, state.settings, when)), 0);
    amountC.setValue(total > 0 ? total : null);
    amountAuto = total > 0;
  }

  // The balance a payment is compared with: on the transaction date or today, whichever is later (a back-dated
  // payment still leaves today's balance lower), without the transaction being edited. In the account currency.
  let balMemo = null;
  function balanceBefore(accountId) {
    const st = live(ctx).state;
    const asOf = isValidISO(dateC.value) && dateC.value > ctx.today ? dateC.value : ctx.today;
    if (!balMemo || balMemo.state !== st || balMemo.asOf !== asOf) {
      const others = editing ? { ...st, transactions: st.transactions.filter((x) => x.id !== tx.id) } : st;
      balMemo = { state: st, asOf, balances: accountBalances(others, asOf) };
    }
    return balMemo.balances[accountId];
  }

  function paintOverdraft() {
    const t = effType();
    const flow = TX_TYPES[t] ? TX_TYPES[t].flow : 'in';
    const paysOut = flow === 'out' || flow === 'move' || (flow === 'signed' && dirC.value === 'out');
    const amt = amountC.getValue();
    const acc = accountById(accountC.value);
    const bal = paysOut && amt && acc ? balanceBefore(acc.id) : undefined;
    if (bal === undefined || amt <= bal) { overdraftBox.replaceChildren(); return; }
    const cur = curOf(acc.id);
    const now = money(bal, { currency: cur });
    const after = money(bal - amt, { currency: cur });
    overdraftBox.replaceChildren(icon('alert', { size: 16 }), h('span', bal > 0
      ? `رصيد «${acc.name}» ${now}، والمبلغ أكبر منه فالحساب هيبقى بالسالب (${after}).`
      : `رصيد «${acc.name}» ${now}، فالحساب هيبقى بالسالب (${after}).`));
  }

  function categoryOptions(kind) {
    const counts = new Map();
    for (const t of recent) if (t.categoryId) counts.set(t.categoryId, (counts.get(t.categoryId) || 0) + 1);
    return live(ctx).state.categories
      .filter((c) => c.kind === kind && (!c.archived || c.id === init.categoryId))
      .map((c, i) => ({ c, i, n: counts.get(c.id) || 0 }))
      .sort((a, b) => b.n - a.n || a.i - b.i)
      .map(({ c }) => ({ value: c.id, label: c.name, icon: c.icon, color: c.color }));
  }

  let catControl = null;
  let showAllCats = false;
  function buildCats(kind, select) {
    catKind = kind;
    const opts = categoryOptions(kind);
    const pick = select !== undefined ? select : (init.categoryId || '');
    catControl = chips({
      name: 'categoryId', value: pick, options: opts, cls: 'transactions-chips',
      onChange: () => { paintCatVisibility(opts.length); paintRiba(); },
    });
    // named by the field label and described by the field error, like the other option groups (see catAria)
    for (const [k, v] of Object.entries(catAria)) if (v) catControl.setAttribute(`aria-${k}`, v);
    const add = h('button.chips-item.transactions-add-cat', {
      type: 'button',
      onClick: () => {
        const known = new Set(live(ctx).state.categories.map((c) => c.id));
        const stop = ctx.store.subscribe((st) => {
          const fresh = st.categories.find((c) => !known.has(c.id) && c.kind === catKind);
          if (fresh) { stop(); buildCats(catKind, fresh.id); }
        });
        openCategoryForm(ctx, { kind: catKind });
      },
    }, icon('plus', { size: 14 }), ' تصنيف');
    const more = opts.length > VISIBLE_CATEGORIES
      ? h('button.btn.btn-ghost.btn-sm.transactions-more-cats', { type: 'button', onClick: () => { showAllCats = !showAllCats; paintCatVisibility(opts.length); } })
      : null;
    catHost.replaceChildren(catControl, h('div.transactions-cat-tools', add, more));
    catHost.dataset.name = 'categoryId';
    catHost.moreBtn = more;
    paintCatVisibility(opts.length);
    paintRiba();
  }
  function paintCatVisibility(total) {
    const items = Array.from(catControl.querySelectorAll('.chips-item'));
    items.forEach((el, i) => { el.hidden = !showAllCats && i >= VISIBLE_CATEGORIES && !el.classList.contains('is-active'); });
    if (catHost.moreBtn) catHost.moreBtn.textContent = showAllCats ? 'عرض أقل' : `كل التصنيفات (${total})`;
  }
  function paintRiba() {
    const cat = live(ctx).state.categories.find((c) => c.id === (catControl && catControl.value));
    ribaBox.hidden = !(effType() === 'income' && cat && cat.dispose);
  }

  // What is left to give away, per currency (computePurification byCurrency, native minor units). When a disposal is
  // being edited, it is what was left before it (like the balance warning), so the hint says what this one settles.
  let purifyMemo = null;
  function purificationLeft() {
    const { state: st, d: dd } = live(ctx);
    if (!editing) return dd.purification || {};
    if (!purifyMemo || purifyMemo.state !== st) {
      purifyMemo = { state: st, p: computePurification({ ...st, transactions: st.transactions.filter((x) => x.id !== tx.id) }, ctx.today) };
    }
    return purifyMemo.p;
  }

  // Purification is owed per currency (SPEC §13.4): a disposal settles what is owed in its account's currency first;
  // only an excess, converted at its date, settles the base currency's due, then the other currencies'. So the hint
  // shows what is left in the paying account's currency, or, with nothing left there, where the money goes instead.
  function paintPurify() {
    if (!purifyC.checked) {
      purifyHint.replaceChildren('سيبها مقفولة لو دي صدقة عادية. شغّلها لو بتتخلص من فايدة بنكية أو دخل غير مشروع.');
      return;
    }
    const p = purificationLeft();
    const by = p.byCurrency && typeof p.byCurrency === 'object' && !Array.isArray(p.byCurrency) ? p.byCurrency : null;
    const left = (code) => {
      const v = by ? (by[code] || {}).remaining : (code === base ? (p.remainingBase ?? p.remaining) : 0); // no byCurrency: one currency, the base
      return Math.max(0, Number(v) || 0);
    };
    const inCur = (code) => `بال${currencyInfo(code).short}`;
    const cur = curOf(accountC.value);
    const next = [base, ...CURRENCY_CODES.filter((c) => c !== base)].find((c) => c !== cur && left(c) > 0);
    if (left(cur) > 0) {
      purifyHint.replaceChildren(`ده بيتخصم من المتبقي عليك تتخلص منه${multi ? ` ${inCur(cur)}` : ''} (`, sens(money(left(cur), { currency: cur })), ').');
    } else if (next) {
      purifyHint.replaceChildren(`مفيش عليك تطهير ${inCur(cur)}، فالمبلغ هيتحوّل بسعر يوم الدفع ويتخصم من المتبقي ${inCur(next)} (`,
        sens(money(left(next), { currency: next })), ').');
    } else {
      purifyHint.replaceChildren('الصدقة دي هتتحسب تطهير لمال غير مشروع، مش صدقة عادية.');
    }
  }

  function buildDebt() {
    const t = effType();
    debtHost.replaceChildren();
    debtField = null;
    if (!DEBT_DIR[t]) return;
    ({ state, d } = live(ctx));
    const repay = t === 'repay_in' || t === 'repay_out';
    const list = state.debts.filter((x) => x.direction === DEBT_DIR[t] && (x.id === init.debtId || (!x.closed && (!repay || ((d.debtBalances[x.id] || {}).outstanding || 0) > 0))));
    if (!list.length) {
      debtField = h('div.field', { dataset: { field: 'debtId' } },
        alertBox({
          tone: 'info',
          message: DEBT_DIR[t] === 'owed_to_me'
            ? (repay ? 'مفيش حد عليه سلفة مفتوحة ليك. سجّل السلفة الأول.' : 'سجّل الدين الأول من شاشة الديون، وبعدها ارجع سجّل الدفعة.')
            : (repay ? 'مفيش دين مفتوح عليك. سجّل الدين الأول من شاشة الديون.' : 'سجّل الدين الأول من شاشة الديون، وبعدها ارجع سجّل الدفعة.'),
          action: { label: 'شاشة الديون', onClick: () => { handle.close(); ctx.navigate('debts'); } },
        }),
        h('p.field-error', { role: 'alert', hidden: true }));
    } else {
      const sel = select({
        name: 'debtId', value: init.debtId && list.some((x) => x.id === init.debtId) ? init.debtId : list[0].id,
        options: list.map((x) => {
          const out = (d.debtBalances[x.id] || {}).outstanding;
          const cur = isCurrencyCode(x.currency) ? x.currency : base;
          return { value: x.id, label: out !== undefined ? `${x.person} (المتبقي ${money(out, { currency: cur })})` : x.person };
        }),
        onChange: () => matchAccountToDebt(list),
      });
      debtField = field({ label: t === 'lend' || t === 'borrow' ? 'الشخص' : 'الدين', name: 'debtId', control: sel });
      debtField.sel = sel;
      matchAccountToDebt(list);
    }
    debtHost.appendChild(debtField);
  }
  function matchAccountToDebt(list) {
    const debt = list.find((x) => x.id === (debtField && debtField.sel && debtField.sel.value));
    if (!debt) return;
    const cur = isCurrencyCode(debt.currency) ? debt.currency : base;
    if (curOf(accountC.value) !== cur) {
      const match = usable.find((a) => curOf(a.id) === cur);
      if (match) { accountC.value = match.id; onAccountsChanged(); }
    }
  }

  function applyType() {
    const t = effType();
    ({ state, d } = live(ctx));
    otherField.hidden = mainType !== 'other';
    const isCat = t === 'income' || t === 'expense';
    catField.hidden = !isCat;
    if (isCat && catKind !== t) buildCats(t, catKind === null ? undefined : '');
    else if (isCat) paintRiba();
    ribaBox.hidden = ribaBox.hidden || !isCat;
    toAccountField.hidden = t !== 'transfer';
    hawlField.hidden = t !== 'zakat';
    dirField.hidden = t !== 'adjust';
    purifyField.hidden = t !== 'charity';
    accountField.querySelector('.field-label').textContent = ACCOUNT_LABEL[t] || 'من حساب';
    if (t !== 'zakat' && amountAuto) { amountC.setValue(null); amountAuto = false; } // the zakat amount was ours
    if (!accountFixed && !accountTouched) {
      const want = t === 'zakat' ? zakatAccount() : defaultAccount();
      if (want && accountC.value !== want) accountC.value = want;
    }
    buildDebt();
    onAccountsChanged(); // also fills in the zakat amount and repaints the balance warning and the purification hint
  }

  // ----- save --------------------------------------------------------------
  function collect() {
    const t = effType();
    const data = {
      type: t, amount: amountC.getValue(), accountId: accountC.value, date: dateC.value, note: noteC.value.trim(),
      categoryId: undefined, toAccountId: undefined, toAmount: undefined, debtId: undefined, hawlKey: undefined, purification: undefined, direction: undefined,
    };
    if (t === 'income' || t === 'expense') data.categoryId = (catControl && catControl.value) || undefined;
    if (t === 'transfer') {
      data.toAccountId = toAccountC.value;
      if (crossInfo()) data.toAmount = toAmountC.getValue();
    }
    if (DEBT_DIR[t]) data.debtId = (debtField && debtField.sel && debtField.sel.value) || undefined;
    if (t === 'zakat') data.hawlKey = hawlC.value || undefined;
    if (t === 'charity') data.purification = purifyC.checked;
    if (t === 'adjust') data.direction = dirC.value;
    return data;
  }

  function save(again) {
    const data = collect();
    if (crossInfo() && data.toAmount === null) { setErrors(form, { toAmount: 'اكتب المبلغ اللي وصل بالعملة التانية' }); return; }
    if (DEBT_DIR[data.type] && !data.debtId) { setErrors(form, { debtId: 'اختار الدين الأول' }); return; }
    const before = new Set(live(ctx).state.transactions.map((x) => x.id));
    const res = editing
      ? ctx.dispatch({ type: 'tx/update', id: tx.id, patch: data })
      : ctx.dispatch({ type: 'tx/add', tx: data });
    if (!res.ok) {
      if (FIELD_NAMES.includes(res.field)) setErrors(form, { [res.field]: res.error });
      else { setErrors(form, {}); ctx.toast(res.error || MSG_GENERIC, { type: 'danger' }); }
      return;
    }
    const saved = editing ? res.state.transactions.find((x) => x.id === tx.id) : res.state.transactions.find((x) => !before.has(x.id));
    setErrors(form, {});
    if (again && !editing) {
      amountC.setValue(null);
      amountAuto = false;
      toAmountC.setValue(null);
      toTouched = false;
      noteC.value = '';
      rateBox.replaceChildren();
      ({ state, d } = live(ctx));
      paintOverdraft();
      if (effType() === 'charity') paintPurify(); // a disposal just saved lowers what is left
      ctx.toast('اتسجّلت. كمّل اللي بعدها', { type: 'success' });
      amountC.focus();
      if (onSaved) onSaved(saved);
      return;
    }
    handle.close();
    ctx.toast(editing ? 'اتحفظت التعديلات' : 'اتسجّلت المعاملة', { type: 'success' });
    if (onSaved) onSaved(saved);
  }

  async function remove() {
    const ok = await confirmDialog({ title: 'حذف المعاملة', message: 'هتتحذف المعاملة دي ورصيد الحساب هيتعدّل. تقدر تتراجع بعدها.', confirmLabel: 'احذف', danger: true });
    if (!ok) return;
    const res = ctx.dispatch({ type: 'tx/delete', id: tx.id });
    if (!res.ok) { ctx.toast(res.error || MSG_GENERIC, { type: 'danger' }); return; }
    const undo = undoAction(ctx.store); // right after the dispatch: it undoes only while nothing else changed since
    handle.close();
    ctx.toast('اتحذف', { action: undo });
  }

  // ----- assemble ----------------------------------------------------------
  const form = h('form.form.transactions-form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); save(false); } },
    smartBtn,
    field({ name: 'type', control: typeC }),
    otherField,
    amountField, toAmountField, rateBox,
    catField, ribaBox,
    debtHost, hawlField, dirField, purifyField,
    accountField, toAccountField,
    h('div.form-row', dateField, noteField),
    h('div.form-actions.transactions-actions',
      h('button.btn.btn-primary.btn-lg', { type: 'submit' }, editing ? 'حفظ التعديلات' : 'حفظ'),
      editing ? null : h('button.btn.btn-secondary.btn-lg', { type: 'button', onClick: () => save(true) }, 'حفظ وإضافة آخر'),
      editing ? h('button.btn.btn-danger-soft.btn-lg', { type: 'button', onClick: remove }, icon('trash', { size: 18 }), ' حذف') : null));

  applyType();
  paintRate();

  const handle = openModal({ title: editing ? 'تعديل معاملة' : 'معاملة جديدة', body: form, size: 'md', cls: 'transactions-modal' });
  return handle;
}

/** No usable account yet: explain and offer to create one, then reopen the form. */
function openNoAccount(ctx, opts) {
  const handle = openModal({
    title: 'معاملة جديدة', size: 'sm',
    body: h('div.stack',
      h('p', 'محتاج حساب الأول عشان تسجّل عليه الفلوس: كاش، حساب بنك، أو محفظة.'),
      button('إضافة حساب', {
        variant: 'primary', size: 'lg', icon: 'plus', block: true,
        onClick: () => { handle.close(); openAccountForm(ctx, { onSaved: () => openTxForm(ctx, opts) }); },
      })),
  });
  return handle;
}
