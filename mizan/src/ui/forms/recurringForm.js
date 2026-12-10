// Recurring transaction form (add / edit a rule). The amount is in the template account's currency.
import { h } from '../dom.js';
import {
  field, input, select, chips, segmented, toggle, amountInput, dateInput, textarea, formActions, readForm, setErrors,
} from '../components/form.js';
import { openModal, confirmDialog } from '../components/modal.js';
import { button } from '../components/widgets.js';
import { timesText } from '../components/startupNotices.js';
import { currencyName, digitize, date as fmtDate } from '../format.js';
import { TX_TYPES, RECURRING_FREQUENCIES } from '../../core/constants.js';
import { addDays } from '../../core/dates.js';
import { isCurrencyCode } from '../../core/currencies.js';
import { dueOccurrences } from '../../domain/recurring.js';
import { AUTO_POST_WINDOW_DAYS } from '../../state/store.js';
import { openAccountForm } from './accountForm.js';

const RULE_TYPES = ['expense', 'income', 'transfer', 'charity', 'zakat', 'repay_out'];
const TYPE_LABELS = {
  expense: 'مصروف', income: 'دخل', transfer: 'تحويل', charity: 'صدقة', zakat: 'زكاة', repay_out: 'سداد دين',
};
const FREQUENCY_NOUN = { weekly: ['أسبوع', 'أسبوعين', 'أسابيع'], monthly: ['شهر', 'شهرين', 'شهور'], yearly: ['سنة', 'سنتين', 'سنين'] };
const MAX_COUNTED = 5000; // the store's own limit when it counts the occurrences of a rule that fell behind

/** Currency of an account (defaults to the base currency while the multi-currency data is landing). */
function accountCurrency(settings, account) {
  const base = settings.currency || 'EGP';
  return account && isCurrencyCode(account.currency) ? account.currency : base;
}

/**
 * What saving would leave behind for start-up auto-posting, or null when there is nothing to say: the rule posts on
 * its own, is active, and its next date is before today (a new rule: its start date; an edited one: the start date
 * when it changed, else its current next date, and only when the save turns auto-posting or the rule back on or
 * moves its start). -> { dates (occurrences up to today), held (the oldest is more than AUTO_POST_WINDOW_DAYS old:
 * the store posts none of them and asks at the next start instead) }
 */
function pastOccurrences(data, rule, today) {
  if (!data.autoPost || data.active === false) return null;
  const moved = !rule || data.startDate !== rule.startDate;
  if (rule && !moved && rule.autoPost && rule.active !== false) return null; // nothing new: it was already set so
  const nextDate = moved ? data.startDate : rule.nextDate;
  if (!nextDate || nextDate >= today) return null;
  let dates = [];
  try { dates = dueOccurrences({ ...data, nextDate }, today, MAX_COUNTED); } catch { dates = []; }
  if (!dates.length) return null;
  return { dates, held: dates[0] < addDays(today, -AUTO_POST_WINDOW_DAYS) };
}

/** The question before saving a rule whose start is in the past with auto-posting on (what the next start will do). */
function pastStartMessage({ dates, held }) {
  const one = dates.length === 1;
  const span = one
    ? `فيه مرة واحدة جه ميعادها، يوم ${fmtDate(dates[0], 'long')}.`
    : `فيه ${timesText(dates.length)} جه ميعادها من ${fmtDate(dates[0], 'long')} لحد النهارده.`;
  const where = 'من «المعاملات المتكررة» في الإعدادات';
  if (held) {
    return `${span} ${one ? 'فات عليها' : 'أقدمها فات عليه'} أكتر من ${digitize(String(AUTO_POST_WINDOW_DAYS))} يوم، فميزان مش هيسجّل ${one ? 'حاجة' : 'حاجة منها'} لوحده: أول ما تفتحه تاني هيسألك ${one ? 'تسجّلها' : 'تسجّلها كلها'} ولا تبدأ من الجاية. وتقدر تقرّر دلوقتي ${where}.`;
  }
  return `${span} أول ما تفتح ميزان تاني هيسجّل${one ? 'ها لوحده بتاريخها' : 'ها كلها لوحده بتواريخها'}، إلا لو سجّلتها أو تخطّيتها بنفسك قبلها ${where}.`;
}

/** No account yet (like the quick-add form): explain and offer to create one, then reopen this form. */
function openNoAccount(ctx, opts, title) {
  const handle = openModal({
    title, size: 'sm',
    body: h('div.stack',
      h('p', 'محتاج حساب الأول عشان تسجّل عليه الفلوس: كاش، حساب بنك، أو محفظة.'),
      button('إضافة حساب', {
        variant: 'primary', size: 'lg', icon: 'plus', block: true,
        onClick: () => { handle.close(); openAccountForm(ctx, { onSaved: () => openRecurringForm(ctx, opts) }); },
      })),
  });
  return handle;
}

/**
 * openRecurringForm(ctx, { rule, prefill })
 * rule: edit an existing rule. prefill: initial values for a new rule, flat ({ name, type, amount, accountId, ... })
 * or as a rule ({ name, template: {...}, frequency, startDate, ... }).
 * Reads the store's current state, so it also works right after an account was added from it.
 */
export function openRecurringForm(ctx, { rule, prefill } = {}) {
  const state = ctx.store && typeof ctx.store.getState === 'function' ? ctx.store.getState() : ctx.state;
  const { today } = ctx;
  const editing = !!rule;
  const title = editing ? 'تعديل معاملة متكررة' : 'معاملة متكررة جديدة';
  const src = rule ? { ...rule, ...rule.template } : { ...(prefill || {}), ...((prefill && prefill.template) || {}) };
  const accounts = state.accounts.filter((a) => !a.archived || a.id === src.accountId || a.id === src.toAccountId);
  if (!accounts.length) return openNoAccount(ctx, { rule, prefill }, title);
  const accountById = new Map(state.accounts.map((a) => [a.id, a]));
  const openDebts = state.debts.filter((d) => d.direction === 'i_owe' && (!d.closed || d.id === src.debtId));
  const currencyOf = (a) => accountCurrency(state.settings, a);
  const accountOptions = accounts.map((a) => ({ value: a.id, label: `${a.name} (${currencyName(currencyOf(a))})` }));

  const type0 = RULE_TYPES.includes(src.type) ? src.type : 'expense';
  const firstAccount = src.accountId || (accounts[0] && accounts[0].id) || '';

  const nameInput = input({ name: 'name', value: src.name || '', placeholder: 'مثلًا: إيجار الشقة، اشتراك النت', maxLength: 60 });
  const typeControl = chips({
    name: 'type', value: type0, options: RULE_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t], icon: TX_TYPES[t] ? TX_TYPES[t].icon : undefined })),
    onChange: () => syncType(),
  });
  const amount = amountInput({ name: 'amount', value: src.amount || undefined, currency: currencyOf(accountById.get(firstAccount)) });
  const accountSel = select({ name: 'accountId', value: firstAccount, options: accountOptions, onChange: () => syncCurrency() });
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
    amount.setCurrency(currencyOf(from), { silent: true });
    const to = accountById.get(toAccountSel.value);
    const cross = typeControl.value === 'transfer' && from && to && currencyOf(from) !== currencyOf(to);
    if (to) toAmount.setCurrency(currencyOf(to), { silent: true });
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

  let asking = false; // the past-start question is open: another submit waits for its answer

  function commit(data) {
    let res;
    if (editing) {
      const patch = { ...data };
      if (data.startDate !== rule.startDate) patch.nextDate = data.startDate;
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
  }

  const form = h('form.form.recform', {
    noValidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      if (asking) return;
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
      // A start in the past with auto-posting on: say what the next start will do with the dates already gone
      // (record them all on its own, or, past the store's window, nothing until the user decides) before saving.
      const past = pastOccurrences(data, rule, today);
      if (!past) { commit(data); return; }
      asking = true;
      (ctx.confirm || confirmDialog)({
        title: 'تاريخ البداية قبل النهارده', message: pastStartMessage(past), confirmLabel: 'احفظ كده', cancelLabel: 'أرجع أعدّل',
      }).then((ok) => { asking = false; if (ok) commit(data); }, () => { asking = false; });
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

  const modal = openModal({ title, body: form, size: 'md' });
  syncType();
  syncFreq();
  endDate.input.min = addDays(startDate.value || today, 1);
  startDate.input.addEventListener('change', () => { endDate.input.min = addDays(startDate.value || today, 1); });
  return modal;
}
