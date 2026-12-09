// Recurring transaction form (add / edit a rule). The amount is in the template account's currency.
import { h } from '../dom.js';
import {
  field, input, select, chips, segmented, toggle, amountInput, dateInput, textarea, formActions, readForm, setErrors,
} from '../components/form.js';
import { openModal } from '../components/modal.js';
import { currencyName } from '../format.js';
import { TX_TYPES, RECURRING_FREQUENCIES } from '../../core/constants.js';
import { addDays } from '../../core/dates.js';
import { isCurrencyCode } from '../../core/currencies.js';

const RULE_TYPES = ['expense', 'income', 'transfer', 'charity', 'zakat', 'repay_out'];
const TYPE_LABELS = {
  expense: 'مصروف', income: 'دخل', transfer: 'تحويل', charity: 'صدقة', zakat: 'زكاة', repay_out: 'سداد دين',
};
const FREQUENCY_NOUN = { weekly: ['أسبوع', 'أسبوعين', 'أسابيع'], monthly: ['شهر', 'شهرين', 'شهور'], yearly: ['سنة', 'سنتين', 'سنين'] };

/** Currency of an account (defaults to the base currency while the multi-currency data is landing). */
function accountCurrency(ctx, account) {
  const base = ctx.state.settings.currency || 'EGP';
  return account && isCurrencyCode(account.currency) ? account.currency : base;
}

/**
 * openRecurringForm(ctx, { rule, prefill })
 * rule: edit an existing rule. prefill: initial values for a new rule, flat ({ name, type, amount, accountId, ... })
 * or as a rule ({ name, template: {...}, frequency, startDate, ... }).
 */
export function openRecurringForm(ctx, { rule, prefill } = {}) {
  const { state, today } = ctx;
  const editing = !!rule;
  const src = rule ? { ...rule, ...rule.template } : { ...(prefill || {}), ...((prefill && prefill.template) || {}) };
  const accounts = state.accounts.filter((a) => !a.archived || a.id === src.accountId || a.id === src.toAccountId);
  const accountById = new Map(state.accounts.map((a) => [a.id, a]));
  const openDebts = state.debts.filter((d) => d.direction === 'i_owe' && (!d.closed || d.id === src.debtId));
  const accountOptions = accounts.map((a) => ({ value: a.id, label: `${a.name} (${currencyName(accountCurrency(ctx, a))})` }));

  const type0 = RULE_TYPES.includes(src.type) ? src.type : 'expense';
  const firstAccount = src.accountId || (accounts[0] && accounts[0].id) || '';

  const nameInput = input({ name: 'name', value: src.name || '', placeholder: 'مثلًا: إيجار الشقة، اشتراك النت', maxLength: 60 });
  const typeControl = chips({
    name: 'type', value: type0, options: RULE_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t], icon: TX_TYPES[t] ? TX_TYPES[t].icon : undefined })),
    onChange: () => syncType(),
  });
  const amount = amountInput({ name: 'amount', value: src.amount || undefined, currency: accountCurrency(ctx, accountById.get(firstAccount)) });
  const accountSel = select({ name: 'accountId', value: firstAccount, options: accountOptions, placeholder: accounts.length ? undefined : 'مفيش حسابات', onChange: () => syncCurrency() });
  const toAccountSel = select({ name: 'toAccountId', value: src.toAccountId || '', options: accountOptions, placeholder: 'اختار الحساب المستلم', onChange: () => syncCurrency() });
  const toAmount = amountInput({ name: 'toAmount', value: src.toAmount || undefined, currency: 'EGP' });
  const categorySel = select({ name: 'categoryId', value: src.categoryId || '', options: [], placeholder: 'بدون تصنيف (أخرى)' });
  const debtSel = select({
    name: 'debtId', value: src.debtId || '', placeholder: 'اختار الدين',
    options: openDebts.map((d) => ({ value: d.id, label: d.person || 'دين' })),
  });
  const note = textarea({ name: 'note', value: src.note || '', rows: 2, placeholder: 'ملاحظة اختيارية' });

  const freq = segmented({
    name: 'frequency', value: RECURRING_FREQUENCIES[src.frequency] ? src.frequency : 'monthly',
    options: Object.entries(RECURRING_FREQUENCIES).map(([value, f]) => ({ value, label: f.label })), onChange: () => syncFreq(),
  });
  const interval = input({ name: 'interval', type: 'text', inputMode: 'numeric', value: String(src.interval || 1), dir: 'ltr', class: 'recform-interval', ariaLabel: 'كل كام' });
  const intervalText = h('span.recform-interval-text', '');
  const startDate = dateInput({ name: 'startDate', value: src.startDate || today });
  const endDate = dateInput({ name: 'endDate', value: src.endDate || '' });
  const autoPost = toggle({ name: 'autoPost', checked: !!src.autoPost, label: 'سجّلها تلقائيًا في ميعادها' });
  const active = toggle({ name: 'active', checked: src.active !== false, label: 'شغّالة' });

  const fCategory = field({ label: 'التصنيف', name: 'categoryId', control: categorySel });
  const fDebt = field({ label: 'الدين المسدَّد', name: 'debtId', control: debtSel, hint: 'بيظهر هنا الديون اللي عليك وماتقفلتش.' });
  const fTo = field({ label: 'إلى حساب', name: 'toAccountId', control: toAccountSel });
  const fToAmount = field({
    label: 'المبلغ المستلم (اختياري)', name: 'toAmount', control: toAmount,
    hint: 'الحسابين بعملتين مختلفتين. سيب الخانة فاضية وهنحسب المبلغ المستلم بسعر صرف يوم التسجيل، وتقدر تعدّل المعاملة بعدها.',
  });
  const fAccount = field({ label: 'الحساب', name: 'accountId', control: accountSel, required: true });
  const fAmount = field({ label: 'المبلغ', name: 'amount', control: amount, required: true });

  function categoryOptions(kind) {
    return state.categories.filter((c) => c.kind === kind && (!c.archived || c.id === src.categoryId))
      .map((c) => ({ value: c.id, label: `${c.icon} ${c.name}` }));
  }
  let lastKind = null;
  function fillCategories(kind) {
    if (kind === lastKind) return;
    lastKind = kind;
    const current = categorySel.value;
    categorySel.input.querySelectorAll('option:not([value=""])').forEach((o) => o.remove());
    for (const o of categoryOptions(kind)) categorySel.input.appendChild(h('option', { value: o.value }, o.label));
    categorySel.value = categoryOptions(kind).some((o) => o.value === current) ? current : '';
  }

  function syncCurrency() {
    const from = accountById.get(accountSel.value);
    amount.setCurrency(accountCurrency(ctx, from), { silent: true });
    const to = accountById.get(toAccountSel.value);
    const cross = typeControl.value === 'transfer' && from && to && accountCurrency(ctx, from) !== accountCurrency(ctx, to);
    if (to) toAmount.setCurrency(accountCurrency(ctx, to), { silent: true });
    fToAmount.hidden = !cross;
  }

  function syncType() {
    const t = typeControl.value;
    fCategory.hidden = !(t === 'expense' || t === 'income');
    if (!fCategory.hidden) fillCategories(t);
    fDebt.hidden = t !== 'repay_out';
    fTo.hidden = t !== 'transfer';
    const label = fAccount.querySelector('.field-label');
    if (label) label.firstChild.textContent = t === 'income' ? 'يدخل في حساب' : t === 'transfer' ? 'من حساب' : 'يتخصم من حساب';
    syncCurrency();
  }

  function syncFreq() {
    const n = Math.max(1, parseInt(interval.value, 10) || 1);
    const forms = FREQUENCY_NOUN[freq.value];
    intervalText.textContent = n === 1 ? forms[0] : n === 2 ? forms[1] : forms[2];
  }
  interval.addEventListener('input', syncFreq);

  const form = h('form.form.recform', {
    noValidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      const v = readForm(form);
      const errors = {};
      if (!v.accountId) errors.accountId = 'اختار الحساب';
      if (v.amount === null || v.amount === undefined) errors.amount = 'اكتب المبلغ';
      if (v.type === 'transfer' && !v.toAccountId) errors.toAccountId = 'اختار الحساب المستلم';
      if (v.type === 'transfer' && v.toAccountId && v.toAccountId === v.accountId) errors.toAccountId = 'اختار حساب مختلف عن حساب التحويل';
      const n = Number(String(v.interval).replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).trim());
      if (!Number.isInteger(n) || n < 1) errors.interval = 'اكتب رقم صحيح لا يقل عن 1';
      if (!v.startDate) errors.startDate = 'اختار تاريخ البداية';
      if (v.endDate && v.startDate && v.endDate < v.startDate) errors.endDate = 'تاريخ النهاية قبل تاريخ البداية';
      if (Object.keys(errors).length) { setErrors(form, errors); return; }

      const t = v.type;
      const template = {
        type: t, amount: v.amount, accountId: v.accountId, note: v.note || '',
        toAccountId: t === 'transfer' ? v.toAccountId : null,
        categoryId: t === 'expense' || t === 'income' ? (v.categoryId || null) : null,
        debtId: t === 'repay_out' ? (v.debtId || null) : null,
      };
      if (t === 'transfer' && !fToAmount.hidden && v.toAmount) template.toAmount = v.toAmount;
      const data = {
        name: v.name.trim(), template, frequency: v.frequency, interval: n,
        startDate: v.startDate, endDate: v.endDate || null, autoPost: v.autoPost, active: v.active,
      };
      let res;
      if (editing) {
        const patch = { ...data };
        if (v.startDate !== rule.startDate) patch.nextDate = v.startDate;
        res = ctx.dispatch({ type: 'recurring/update', id: rule.id, patch });
      } else {
        res = ctx.dispatch({ type: 'recurring/add', rule: data });
      }
      if (!res.ok) {
        const key = res.field === 'template' ? 'amount' : res.field;
        if (!setErrors(form, { [key || 'amount']: res.error })) ctx.toast(res.error, { type: 'danger' });
        return;
      }
      modal.close(true);
      ctx.toast(editing ? 'اتحفظ التعديل' : 'اتضافت المعاملة المتكررة', { type: 'success' });
    },
  },
  field({ label: 'الاسم', name: 'name', control: nameInput, hint: 'لو سبته فاضي هنسميها باسم نوع المعاملة.' }),
  field({ label: 'النوع', name: 'type', control: typeControl }),
  fAccount, fTo, fAmount, fToAmount, fCategory, fDebt,
  field({ label: 'ملاحظة', name: 'note', control: note }),
  field({
    label: 'بتتكرر كل', name: 'interval',
    control: h('div.recform-every', interval, intervalText),
  }),
  field({ label: 'نوع التكرار', name: 'frequency', control: freq }),
  h('div.form-row', field({ label: 'تبدأ من', name: 'startDate', control: startDate }), field({ label: 'تنتهي في (اختياري)', name: 'endDate', control: endDate })),
  field({
    name: 'autoPost', control: autoPost,
    hint: 'لو شغّلتها، ميزان بيسجّل المعاملة لوحده في ميعادها أول ما تفتح التطبيق. لو قفلتها بتظهرلك للتأكيد بإيدك.',
  }),
  field({ name: 'active', control: active, hint: 'القاعدة المتوقفة مش بتتسجّل ولا بتظهر في المستحقات.' }),
  formActions({ submitLabel: editing ? 'حفظ التعديل' : 'إضافة', onCancel: () => modal.close() }));

  const modal = openModal({ title: editing ? 'تعديل معاملة متكررة' : 'معاملة متكررة جديدة', body: form, size: 'md' });
  syncType();
  syncFreq();
  endDate.input.min = addDays(startDate.value || today, 1);
  startDate.input.addEventListener('change', () => { endDate.input.min = addDays(startDate.value || today, 1); });
  return modal;
}
