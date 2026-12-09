// Zakat forms: pay zakat for a hawl, and set the hawl start / calendar / nisab basis.
import { h } from '../dom.js';
import {
  field, amountInput, dateInput, select, segmented, input, readForm, setErrors,
} from '../components/form.js';
import { alertBox, button } from '../components/widgets.js';
import { money, date as fmtDate, hijri } from '../format.js';
import { ZAKAT_RATE_HIJRI, ZAKAT_RATE_GREGORIAN } from '../../core/constants.js';
import { baseCurrency, convert } from '../../core/fx.js';
import { addZakatYear, isValidISO } from '../../core/dates.js';
import { suggestHawlStart, nisabInfo } from '../../domain/zakat.js';
import { formModal, applyError, freshD, currencyOf, setSelectOptions } from './investTxForm.js';

const calendarName = (c) => (c === 'gregorian' ? 'ميلادي' : 'هجري');

/** The hawl a payment is for: { key, due, paid, remaining, isRecord } from the derived zakat data (or null). */
function hawlTarget(z, hawlKey) {
  if (!hawlKey) return null;
  const rec = (z.records || []).find((r) => r.record.hawlEnd === hawlKey);
  if (rec) return { key: hawlKey, due: rec.record.due, paid: rec.paid, remaining: rec.remaining, isRecord: true };
  if (hawlKey === z.currentHawlKey) {
    return { key: hawlKey, due: z.due, paid: z.paidCurrent, remaining: z.remainingCurrent, isRecord: false };
  }
  return { key: hawlKey, due: 0, paid: 0, remaining: 0, isRecord: false };
}

/** openZakatPayForm(ctx, { hawlKey, amount }): pays zakat from any account; amount is in the base currency. */
export function openZakatPayForm(ctx, { hawlKey, amount } = {}) {
  const state0 = ctx.store.getState();
  const base = baseCurrency(state0.settings);
  const z = freshD(ctx).zakat;
  const key = hawlKey || z.currentHawlKey || null;
  const target = hawlTarget(z, key);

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
  const bal = freshD(ctx).balances || {};
  const accOptions = accounts.map((a) => {
    const c = currencyOf(state0, a);
    return { value: a.id, label: `${a.name} — ${money(bal[a.id] || 0, { currency: c })}` };
  });
  const accountSel = select({ name: 'accountId', options: accOptions, value: accOptions[0] ? accOptions[0].value : '', onChange: () => onAccount() });
  const dateCtl = dateInput({ name: 'date', value: ctx.today, onChange: () => refresh() });
  const wanted = Number.isFinite(amount) && amount > 0 ? amount : target.remaining;
  const amountCtl = amountInput({ name: 'amount', currency: base, autofocus: true });
  const noteCtl = input({ name: 'note', placeholder: 'ملاحظة (اختياري)', maxLength: 200 });
  const summary = h('div.zk-pay-summary');
  const info = h('p.zk-pay-info', { attrs: { 'aria-live': 'polite' } });
  let touched = false;

  const accCur = () => {
    const acc = accounts.find((a) => a.id === accountSel.value);
    return acc ? currencyOf(ctx.store.getState(), acc) : base;
  };

  const form = h('form.form.zk-form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    summary,
    field({ label: 'تدفع من حساب', control: accountSel, name: 'accountId', required: true }),
    field({ label: 'المبلغ', control: amountCtl, name: 'amount', required: true }),
    info,
    field({ label: 'تاريخ الدفع', control: dateCtl, name: 'date', required: true }),
    field({ label: 'ملاحظة', control: noteCtl, name: 'note' }));

  const paintSummary = () => {
    summary.replaceChildren(
      h('div.zk-pay-row', h('span', 'الحول المنتهي في'), h('strong', `${fmtDate(target.key)} · ${hijri(target.key)}`)),
      h('div.zk-pay-row', h('span', target.isRecord || z.hawl.status === 'due' ? 'الزكاة المستحقة' : 'الزكاة المقدّرة (تقديري)'), h('strong', money(target.due))),
      h('div.zk-pay-row', h('span', 'اللي اتدفع'), h('strong', money(target.paid))),
      h('div.zk-pay-row.zk-pay-remaining', h('span', 'المتبقي'), h('strong', money(target.remaining))));
  };

  function onAccount() {
    const c = accCur();
    amountCtl.setCurrency(c, { silent: true });
    if (!touched && wanted > 0) amountCtl.setValue(convert(wanted, base, c, ctx.store.getState().settings, dateCtl.value || ctx.today));
    refresh();
  }

  function refresh() {
    const c = accCur();
    const v = amountCtl.getValue();
    info.textContent = '';
    if (!v) return;
    const settings = ctx.store.getState().settings;
    const inBase = convert(v, c, base, settings, isValidISO(dateCtl.value) ? dateCtl.value : ctx.today);
    const left = Math.max(0, target.remaining - inBase);
    const parts = [];
    if (c !== base) parts.push(`${money(v, { currency: c })} ≈ ${money(inBase)} من المستحق`);
    parts.push(left > 0 ? `هيفضل ${money(left)} بعد الدفعة دي` : 'الدفعة دي بتغطي المتبقي كله');
    info.textContent = parts.join(' · ');
  }

  amountCtl.addEventListener('change', () => { touched = true; refresh(); });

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
  if (accounts.length) {
    onAccount();
    if (wanted > 0 && !amountCtl.getValue()) amountCtl.setValue(wanted);
  } else {
    setSelectOptions(accountSel, [], '');
    form.prepend(alertBox({ tone: 'warning', title: 'مفيش حسابات', message: 'اعمل حساب الأول عشان تسجل منه دفعة الزكاة.' }));
  }
  return modal;
}

/** openHawlForm(ctx): start of the hawl (with a suggestion), the calendar and the nisab basis. */
export function openHawlForm(ctx) {
  const state0 = ctx.store.getState();
  const settings = state0.settings;
  const suggestion = suggestHawlStart(state0, ctx.today);
  const dateCtl = dateInput({ name: 'hawlStartDate', value: settings.hawlStartDate || suggestion || '', onChange: () => refresh() });
  const calendarCtl = segmented({
    name: 'zakatCalendar', value: settings.zakatCalendar === 'gregorian' ? 'gregorian' : 'hijri',
    options: [{ value: 'hijri', label: 'هجري (2.5%)' }, { value: 'gregorian', label: 'ميلادي (2.577%)' }],
    onChange: () => refresh(),
  });
  const basisCtl = segmented({
    name: 'nisabBasis', value: settings.nisabBasis === 'silver' ? 'silver' : 'gold',
    options: [{ value: 'gold', label: 'الذهب (85 جرام)' }, { value: 'silver', label: 'الفضة (595 جرام)' }],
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

  const form = h('form.form.zk-form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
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
    calNote.textContent = cal === 'hijri'
      ? `الحول الهجري (سنة قمرية، ${ZAKAT_RATE_HIJRI}%) هو الأصل الشرعي.`
      : `لو بتحسب بالسنة الميلادية الزكاة ${ZAKAT_RATE_GREGORIAN}% عشان السنة الميلادية أطول بحوالي 11 يوم.`;
    const probe = nisabInfo({ ...settings, nisabBasis: basisCtl.value });
    basisNote.textContent = basisCtl.value === 'silver'
      ? `نصاب الفضة أقل في القيمة، فالزكاة بتجب على ناس أكتر وده الأحوط للفقراء${probe.missingPrice ? '. سعر الفضة لسه مش مسجل.' : `. قيمته دلوقتي ${money(probe.value)}.`}`
      : `نصاب الذهب 85 جرام عيار 24${probe.missingPrice ? '. سعر الذهب لسه مش مسجل.' : `، قيمته دلوقتي ${money(probe.value)}.`}`;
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
