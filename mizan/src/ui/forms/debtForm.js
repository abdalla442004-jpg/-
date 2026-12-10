// Debt forms: create / edit a debt (with an optional installment plan and cash movement), and repay / collect.
import { h } from '../dom.js';
import { money, currencySymbol, date as fmtDate, digitize } from '../format.js';
import { button, iconButton, alertBox } from '../components/widgets.js';
import {
  field, input, textarea, amountInput, currencySelect, dateInput, segmented, select, toggle, readForm, setErrors, formActions,
} from '../components/form.js';
import { openModal } from '../components/modal.js';
import { undoAction } from '../components/toast.js';
import { accountBalances } from '../../domain/ledger.js';
import { buildInstallments } from '../../domain/debts.js';
import { normalizeDigits } from '../../core/money.js';
import { isValidISO } from '../../core/dates.js';
import { uid } from '../../core/ids.js';
import { ACCOUNT_TYPES } from '../../core/constants.js';
import { isCurrencyCode } from '../../core/currencies.js';

const baseOf = (ctx) => ctx.state.settings?.currency || 'EGP';
const currencyOf = (ctx, x) => (isCurrencyCode(x?.currency) ? x.currency : baseOf(ctx));

const KIND_INFO = {
  qard: 'قرض حسن: سلفة من غير أي زيادة. اللي بيرجّع بيرجّع نفس المبلغ بالظبط، وده الأصل في الديون بين الناس.',
  murabaha: 'مرابحة أو شراء بالتقسيط: السعر بيتحدد ثابت من الأول، ومفيش أي غرامة أو زيادة لو القسط اتأخر.',
  other: 'التزام تاني. المهم ما يكونش فيه فايدة مشروطة على التأخير أو على الأجل.',
};

const FREQUENCIES = [{ value: 'monthly', label: 'شهري' }, { value: 'weekly', label: 'أسبوعي' }];

/** The debt itself, whether given a debt or a computeDebts item. */
const debtOf = (x) => x?.debt || x;

function accountOptions(ctx, currency) {
  const bal = accountBalances(ctx.state, ctx.today);
  return (ctx.state.accounts || [])
    .filter((a) => !a.archived && currencyOf(ctx, a) === currency)
    .map((a) => ({ value: a.id, label: `${ACCOUNT_TYPES[a.type]?.icon || ''} ${a.name} (${money(bal[a.id] || 0, { currency })})`.trim() }));
}

const noAccountMessage = (currency) => `مفيش عندك حساب بعملة ${currency === 'SAR' ? 'الريال السعودي' : 'الجنيه المصري'}. ضيف حساب بنفس العملة من شاشة الحسابات الأول، أو حوّل فلوسك لحساب بنفس عملة الدين.`;

/** Clears a field's error message as soon as the user edits it. */
function clearErrorsOnInput(form) {
  const clear = (e) => {
    const f = e.target.closest && e.target.closest('.field.has-error');
    if (!f) return;
    f.classList.remove('has-error');
    const err = f.querySelector('.field-error');
    if (err) { err.textContent = ''; err.hidden = true; }
    f.querySelectorAll('[aria-invalid]').forEach((c) => c.removeAttribute('aria-invalid'));
  };
  form.addEventListener('input', clear);
  form.addEventListener('change', clear);
}

// ---------------------------------------------------------------------------
// openDebtForm
// ---------------------------------------------------------------------------

export function openDebtForm(ctx, { debt, direction } = {}) {
  const editing = !!debt;
  const item = editing ? (ctx.d.debts?.items || []).find((it) => it.debt.id === debt.id) : null;
  const hasTx = editing && (ctx.state.transactions || []).some((t) => t.debtId === debt.id);
  const startDir = debt?.direction || direction || 'owed_to_me';
  const startCur = currencyOf(ctx, debt);

  const dirEl = segmented({
    name: 'direction', value: startDir,
    options: [{ value: 'owed_to_me', label: 'ليا عند الناس' }, { value: 'i_owe', label: 'عليا للناس' }],
    onChange: () => paint(),
  });
  if (hasTx) dirEl.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  const personEl = input({ name: 'person', value: debt?.person || '', placeholder: 'اسم الشخص أو الجهة', autofocus: true, maxLength: 60 });
  const kindEl = segmented({
    name: 'kind', value: debt?.kind || 'qard',
    options: [{ value: 'qard', label: 'قرض حسن' }, { value: 'murabaha', label: 'مرابحة / تقسيط' }, { value: 'other', label: 'أخرى' }],
    onChange: () => paint(),
  });
  const kindInfo = h('p.small.muted.debt-kind-info');
  const currencyEl = currencySelect({ name: 'currency', value: startCur, disabled: hasTx, onChange: (c) => { amountEl.setCurrency(c, { silent: true }); instRows.forEach((r) => r.amount.setCurrency(c, { silent: true })); paint(); } });
  const amountEl = amountInput({ name: 'openingAmount', value: debt?.openingAmount || undefined, currency: startCur, allowZero: editing && hasTx });
  const dateEl = dateInput({ name: 'date', value: debt?.date || ctx.today });
  const dueEl = dateInput({ name: 'dueDate', value: debt?.dueDate || '' });
  const collectibleEl = toggle({ name: 'collectible', checked: debt ? debt.collectible !== false : true, label: 'متوقع أحصّلها (بتدخل في حساب الزكاة)' });
  const collectibleField = field({ label: 'إمكانية التحصيل', name: 'collectible', control: collectibleEl, hint: 'الدين المرجو السداد بيدخل في وعاء الزكاة. لو الشخص متعثر ومش متوقع يسدد، اقفل الخيار ده.' });
  const notesEl = textarea({ name: 'notes', value: debt?.notes || '', rows: 2, placeholder: 'شهود، اتفاق، أي تفصيلة (اختياري)' });

  // Installments
  const instToggle = toggle({ name: 'useInstallments', checked: !!(debt?.installments || []).length, label: 'قسّط المبلغ على أقساط', onChange: () => paint() });
  const countEl = input({ name: 'instCount', type: 'text', inputMode: 'numeric', placeholder: 'عدد الأقساط', value: '' });
  const firstEl = dateInput({ name: 'instFirst', value: '' });
  const freqEl = segmented({ name: 'instFreq', value: 'monthly', options: FREQUENCIES });
  const instRowsBox = h('div.debt-inst-rows');
  const instSummary = h('p.small.debt-inst-summary', { attrs: { 'aria-live': 'polite' } });
  const instRows = [];
  const instBox = h('div.debt-inst', { hidden: true },
    h('div.form-row', field({ label: 'عدد الأقساط', name: 'instCount', control: countEl }), field({ label: 'أول قسط', name: 'instFirst', control: firstEl })),
    field({ label: 'التكرار', name: 'instFreq', control: freqEl }),
    button('اعمل الأقساط', { variant: 'soft', icon: 'calendar', onClick: () => generate() }),
    instRowsBox, instSummary);

  function addInstRow(d = '', a) {
    const cur = amountEl.getCurrency();
    const row = { date: dateInput({ name: `inst-date-${instRows.length}`, value: d, onChange: () => sumUp() }), amount: amountInput({ name: `inst-amount-${instRows.length}`, value: a, currency: cur, onChange: () => sumUp() }) };
    row.el = h('div.debt-inst-row',
      h('div.debt-inst-n', String(instRows.length + 1)),
      row.date, row.amount,
      iconButton('trash', { label: 'شيل القسط ده', variant: 'danger', onClick: () => { instRows.splice(instRows.indexOf(row), 1); row.el.remove(); renumber(); sumUp(); } }));
    instRows.push(row);
    instRowsBox.append(row.el);
  }
  function renumber() { instRows.forEach((r, i) => { r.el.querySelector('.debt-inst-n').textContent = String(i + 1); }); }
  function sumUp() {
    const total = instRows.reduce((s, r) => s + (r.amount.getValue() || 0), 0);
    const principal = amountEl.getValue() || 0;
    const cur = amountEl.getCurrency();
    instSummary.className = 'small debt-inst-summary';
    if (!instRows.length) { instSummary.textContent = ''; return; }
    if (total > principal && principal > 0) { instSummary.classList.add('is-bad'); instSummary.textContent = `مجموع الأقساط ${money(total, { currency: cur })} أكبر من المبلغ ${money(principal, { currency: cur })}.`; }
    else if (total < principal) { instSummary.classList.add('is-warn'); instSummary.textContent = `مجموع الأقساط ${money(total, { currency: cur })}. الباقي ${money(principal - total, { currency: cur })} هيفضل من غير ميعاد.`; }
    else { instSummary.classList.add('is-ok'); instSummary.textContent = `مجموع الأقساط ${money(total, { currency: cur })} يساوي المبلغ.`; }
  }
  function generate() {
    const total = amountEl.getValue();
    const count = parseInt(normalizeDigits(countEl.value), 10);
    const first = firstEl.value;
    const errs = {};
    if (!total) errs.openingAmount = 'اكتب المبلغ الأول عشان نقسّمه';
    if (!(count >= 1)) errs.instCount = 'اكتب عدد الأقساط (رقم من 1 فوق)';
    if (!isValidISO(first)) errs.instFirst = 'اختار تاريخ أول قسط';
    if (Object.keys(errs).length) { setErrors(form, errs); return; }
    setErrors(form, {});
    const list = buildInstallments({ total, count, firstDueDate: first, frequency: freqEl.value }, uid);
    instRows.splice(0).forEach((r) => r.el.remove());
    list.forEach((i) => addInstRow(i.dueDate, i.amount));
    sumUp();
  }
  if (debt?.installments?.length) debt.installments.forEach((i) => addInstRow(i.dueDate, i.amount));

  // Cash movement (create only)
  const cashToggle = toggle({ name: 'cash', checked: false, label: 'سجّل حركة فلوس (سلّفت أو استلفت فعلًا)', onChange: () => paint() });
  const accountSlot = h('div.debt-cash-slot');
  let accountEl = null;

  function paint() {
    const dir = dirEl.value;
    const kind = kindEl.value;
    kindInfo.textContent = KIND_INFO[kind];
    collectibleField.hidden = dir !== 'owed_to_me';
    instBox.hidden = !instToggle.input.checked;
    if (!editing) {
      accountSlot.replaceChildren();
      accountEl = null;
      if (cashToggle.input.checked) {
        const cur = currencyEl.value;
        const opts = accountOptions(ctx, cur);
        if (!opts.length) accountSlot.append(alertBox({ tone: 'warning', message: noAccountMessage(cur) }));
        else {
          accountEl = select({ name: 'accountId', value: opts[0].value, options: opts });
          accountSlot.append(
            field({ label: dir === 'owed_to_me' ? 'السلفة خرجت من حساب' : 'الفلوس دخلت حساب', name: 'accountId', control: accountEl,
              hint: dir === 'owed_to_me' ? 'هتتسجل حركة "سلفة" ويتخصم المبلغ من الحساب.' : 'هتتسجل حركة "استلاف" ويتضاف المبلغ للحساب.' }));
        }
      }
    }
  }

  const form = h('form.form.debt-form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
    field({ label: 'النوع', name: 'direction', control: dirEl, hint: hasTx ? 'مينفعش تتغير لأن الدين عليه معاملات.' : undefined }),
    field({ label: 'اسم الشخص', name: 'person', control: personEl, required: true }),
    field({ label: 'نوع الدين', name: 'kind', control: kindEl }),
    kindInfo,
    h('div.form-row',
      field({ label: 'العملة', name: 'currency', control: currencyEl, hint: hasTx ? 'مقفولة لأن الدين عليه معاملات.' : undefined }),
      field({ label: editing && hasTx ? 'المبلغ الافتتاحي' : 'المبلغ', name: 'openingAmount', control: amountEl, required: !(editing && hasTx),
        hint: editing && hasTx ? 'المبلغ المسجّل من غير حركة فلوس. الحركات بتتضاف عليه.' : undefined })),
    h('div.form-row',
      field({ label: 'تاريخ الدين', name: 'date', control: dateEl }),
      field({ label: 'ميعاد السداد', name: 'dueDate', control: dueEl, hint: 'اختياري لو عملت أقساط.' })),
    h('div.debt-inst-wrap', instToggle, instBox),
    collectibleField,
    editing ? null : h('div.debt-cash', cashToggle, accountSlot),
    field({ label: 'ملاحظات', name: 'notes', control: notesEl }),
    // Documenting debts is one of Mizan's own rules (sharia-methodology §13): Mizan encourages it and quotes the verse,
    // and gives it no ruling of its own (no "سنّة" or "واجب": no verified page states the scholars' positions).
    h('p.small.muted.debt-doc-note', `ميزان بيشجعك توثّق الدين بالكتابة، زي ما جه في القرآن: ﴿إِذَا تَدَايَنتُم بِدَيْنٍ إِلَىٰ أَجَلٍ مُّسَمًّى فَاكْتُبُوهُ﴾ (البقرة: ${digitize('282')}).`),
    formActions({ submitLabel: editing ? 'حفظ التعديل' : 'إضافة الدين', onCancel: () => modal.close() }));

  function submit() {
    const v = readForm(form);
    const errs = {};
    if (!String(v.person || '').trim()) errs.person = 'اكتب اسم الشخص';
    if (!v.openingAmount && !(editing && hasTx)) errs.openingAmount = 'اكتب مبلغ الدين (رقم أكبر من صفر)';
    if (Object.keys(errs).length) { setErrors(form, errs); return; }

    let installments = [];
    if (instToggle.input.checked) {
      const principal = (v.openingAmount || 0) + (item ? Math.max(0, item.principal - (debt.openingAmount || 0)) : 0);
      let total = 0;
      for (let i = 0; i < instRows.length; i += 1) {
        const r = instRows[i];
        if (!isValidISO(r.date.value) || !r.amount.getValue()) { setErrors(form, { instCount: `القسط رقم ${i + 1} ناقص تاريخ أو مبلغ. عدّله أو شيله.` }); return; }
        total += r.amount.getValue();
        installments.push({ id: debt?.installments?.[i]?.id, dueDate: r.date.value, amount: r.amount.getValue() });
      }
      if (!instRows.length) { setErrors(form, { instCount: 'دوس "اعمل الأقساط" الأول، أو اقفل خيار التقسيط.' }); return; }
      if (total > principal) { setErrors(form, { instCount: 'مجموع الأقساط أكبر من مبلغ الدين. عدّل الأقساط.' }); return; }
      installments = installments.map((x) => (x.id ? x : { dueDate: x.dueDate, amount: x.amount }));
    }

    const cur = amountEl.getCurrency();
    const data = {
      direction: v.direction, person: String(v.person).trim(), kind: v.kind,
      currency: cur,
      date: v.date || ctx.today, dueDate: v.dueDate || null,
      installments, collectible: v.direction === 'owed_to_me' ? !!v.collectible : false,
      notes: v.notes || '',
    };
    let res;
    if (editing) {
      res = ctx.dispatch({ type: 'debt/update', id: debt.id, patch: { ...data, openingAmount: v.openingAmount || 0 } });
    } else if (cashToggle.input.checked) {
      if (!accountEl) { setErrors(form, { accountId: noAccountMessage(cur) }); return; }
      res = ctx.dispatch({ type: 'debt/add', debt: { ...data, openingAmount: 0 }, cash: { accountId: v.accountId, amount: v.openingAmount, date: data.date } });
    } else {
      res = ctx.dispatch({ type: 'debt/add', debt: { ...data, openingAmount: v.openingAmount } });
    }
    if (!res.ok) {
      const map = { openingAmount: 'openingAmount', amount: 'openingAmount', accountId: 'accountId', person: 'person', date: 'date', dueDate: 'dueDate', kind: 'kind', direction: 'direction', currency: 'currency' };
      setErrors(form, { [map[res.field] || 'person']: res.error });
      return;
    }
    modal.close();
    ctx.toast(editing ? 'اتحفظ التعديل' : 'اتضاف الدين', { type: 'success' });
  }

  paint();
  sumUp();
  clearErrorsOnInput(form);
  const modal = openModal({ title: editing ? 'تعديل الدين' : 'دين جديد', body: form, size: 'md' });
  return modal;
}

// ---------------------------------------------------------------------------
// openRepayForm
// ---------------------------------------------------------------------------

export function openRepayForm(ctx, debtArg) {
  const debt = debtOf(debtArg);
  const item = (ctx.d.debts?.items || []).find((it) => it.debt.id === debt.id) || null;
  const outstanding = Math.max(0, item?.outstanding ?? 0);
  const collecting = debt.direction === 'owed_to_me';
  const cur = currencyOf(ctx, debt);
  const suggested = item?.nextDue?.amount || outstanding;
  const opts = accountOptions(ctx, cur);

  const title = collecting ? `تحصيل من ${debt.person}` : `سداد لـ ${debt.person}`;
  if (!opts.length) {
    const m = openModal({
      title, size: 'sm',
      body: h('div.stack', alertBox({ tone: 'warning', title: 'محتاج حساب بنفس العملة', message: noAccountMessage(cur) }),
        button('تمام', { variant: 'secondary', block: true, onClick: () => m.close() })),
    });
    return m;
  }

  const amountEl = amountInput({ name: 'amount', value: suggested || undefined, currency: cur, autofocus: true });
  const accountEl = select({ name: 'accountId', value: opts[0].value, options: opts });
  const dateEl = dateInput({ name: 'date', value: ctx.today });
  const noteEl = input({ name: 'note', value: '', placeholder: 'ملاحظة (اختياري)' });
  const form = h('form.form.repay-form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
    h('div.repay-summary',
      h('div', h('span.muted.small', 'المتبقي'), ' ', h('strong.amount', money(outstanding, { currency: cur }))),
      item?.nextDue ? h('div.small.muted', `القسط الجاي ${money(item.nextDue.amount, { currency: cur })} بتاريخ ${fmtDate(item.nextDue.date, 'long')}`) : null),
    field({
      label: collecting ? 'المبلغ المحصَّل' : 'المبلغ المسدَّد', name: 'amount', control: amountEl, required: true,
      hint: `بـ${currencySymbol(cur)}. ${collecting ? 'لو حصّلت جزء بس، اكتب الجزء ده.' : 'تقدر تسدد جزء من القسط.'}`,
    }),
    button('المتبقي كله', { variant: 'ghost', size: 'sm', onClick: () => amountEl.setValue(outstanding) }),
    field({ label: collecting ? 'دخلت حساب' : 'اتخصمت من حساب', name: 'accountId', control: accountEl }),
    field({ label: 'التاريخ', name: 'date', control: dateEl }),
    field({ label: 'ملاحظة', name: 'note', control: noteEl }),
    formActions({ submitLabel: collecting ? 'سجّل التحصيل' : 'سجّل السداد', onCancel: () => modal.close() }));

  function submit() {
    const v = readForm(form);
    if (!v.amount) { setErrors(form, { amount: 'اكتب المبلغ (رقم أكبر من صفر)' }); return; }
    if (v.amount > outstanding) { setErrors(form, { amount: `المبلغ أكبر من المتبقي على الدين (${money(outstanding, { currency: cur })}).` }); return; }
    const res = ctx.dispatch({
      type: 'tx/add',
      tx: { type: collecting ? 'repay_in' : 'repay_out', amount: v.amount, date: v.date || ctx.today, accountId: v.accountId, debtId: debt.id, note: v.note || debt.person },
    });
    if (!res.ok) {
      setErrors(form, { [['amount', 'accountId', 'date'].includes(res.field) ? res.field : 'amount']: res.error });
      return;
    }
    const undo = undoAction(ctx.store); // right after the dispatch: it undoes only while nothing else changed since
    modal.close();
    ctx.toast(collecting ? 'اتسجّل التحصيل' : 'اتسجّل السداد', { type: 'success', action: undo });
  }

  clearErrorsOnInput(form);
  const modal = openModal({ title, body: form, size: 'sm' });
  return modal;
}
