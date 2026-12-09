// Goal forms: create / edit a goal, and link accounts and holdings to a goal.
import { h } from '../dom.js';
import { money, currencySymbol } from '../format.js';
import { button } from '../components/widgets.js';
import {
  field, input, textarea, amountInput, currencySelect, dateInput, segmented, chips, readForm, setErrors, formActions,
} from '../components/form.js';
import { openModal } from '../components/modal.js';
import { accountBalances, holdingPositions } from '../../domain/ledger.js';
import { ASSET_CLASSES, ACCOUNT_TYPES } from '../../core/constants.js';
import { convert } from '../../core/fx.js';
import { isCurrencyCode } from '../../core/currencies.js';

export const GOAL_ICONS = ['🕋', '🚗', '🛂', '🏠', '🎓', '💍', '👶', '🏖️', '💻', '📱', '🛡️', '🎯'];

const PRIORITIES = [
  { value: '1', label: 'عالية' },
  { value: '2', label: 'متوسطة' },
  { value: '3', label: 'منخفضة' },
];

const baseOf = (ctx) => ctx.state.settings?.currency || 'EGP';
const currencyOf = (ctx, x) => (isCurrencyCode(x?.currency) ? x.currency : baseOf(ctx));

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

/** openGoalForm(ctx, { goal }) - goal omitted = create. */
export function openGoalForm(ctx, { goal } = {}) {
  const editing = !!goal;
  const base = baseOf(ctx);
  const startCurrency = currencyOf(ctx, goal);
  const iconPick = chips({
    name: 'icon', value: goal?.icon || GOAL_ICONS[0],
    options: GOAL_ICONS.map((e) => ({ value: e, label: e })), cls: 'goal-icon-chips',
  });
  const nameEl = input({ name: 'name', value: goal?.name || '', placeholder: 'مثلًا: عمرة، عربية، جواز سفر', autofocus: true, maxLength: 60 });
  const currencyEl = currencySelect({
    name: 'currency', value: startCurrency,
    onChange: (code) => onCurrency(code),
  });
  const amountEl = amountInput({ name: 'targetAmount', value: goal?.targetAmount || undefined, currency: startCurrency });
  const dateEl = dateInput({ name: 'targetDate', value: goal?.targetDate || '', min: ctx.today });
  const priorityEl = segmented({ name: 'priority', value: String(goal?.priority || 2), options: PRIORITIES });
  const notesEl = textarea({ name: 'notes', value: goal?.notes || '', rows: 2, placeholder: 'أي ملاحظة تفيدك (اختياري)' });
  const convertSlot = h('div.goal-convert', { hidden: true });
  let lastCurrency = startCurrency;

  function onCurrency(code) {
    const from = lastCurrency;
    lastCurrency = code;
    amountEl.setCurrency(code, { silent: true });
    const amt = amountEl.getValue();
    convertSlot.replaceChildren();
    convertSlot.hidden = true;
    if (amt && from !== code) {
      const converted = convert(amt, from, code, ctx.state.settings, ctx.today);
      convertSlot.hidden = false;
      convertSlot.append(
        h('span.small.muted', `غيّرت العملة. المبلغ ده بسعر النهارده يساوي ${money(converted, { currency: code })}.`),
        button('حوّل المبلغ', { variant: 'soft', size: 'sm', onClick: () => { amountEl.setValue(converted); convertSlot.hidden = true; } }),
        button('سيب المبلغ زي ما هو', { variant: 'ghost', size: 'sm', onClick: () => { convertSlot.hidden = true; } }));
    }
  }

  const form = h('form.form.goal-form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
    field({ label: 'اسم الهدف', name: 'name', control: nameEl, required: true }),
    field({ label: 'أيقونة', name: 'icon', control: iconPick }),
    h('div.form-row',
      field({ label: 'العملة', name: 'currency', control: currencyEl }),
      field({ label: 'المبلغ المطلوب', name: 'targetAmount', control: amountEl, required: true })),
    convertSlot,
    field({ label: 'تاريخ الهدف', name: 'targetDate', control: dateEl, hint: 'اختياري. لو كتبته، ميزان يحسب لك تحوّش كام كل شهر.' }),
    field({ label: 'الأولوية', name: 'priority', control: priorityEl }),
    field({ label: 'ملاحظات', name: 'notes', control: notesEl }),
    formActions({ submitLabel: editing ? 'حفظ التعديل' : 'إضافة الهدف', onCancel: () => modal.close() }));

  function submit() {
    const v = readForm(form);
    const errs = {};
    if (!String(v.name || '').trim()) errs.name = 'اسم الهدف مطلوب';
    if (!v.targetAmount) errs.targetAmount = 'اكتب مبلغ الهدف (رقم أكبر من صفر)';
    if (Object.keys(errs).length) { setErrors(form, errs); return; }
    const data = {
      name: String(v.name).trim(),
      icon: v.icon || GOAL_ICONS[0],
      targetAmount: v.targetAmount,
      targetDate: v.targetDate || null,
      priority: Number(v.priority) || 2,
      notes: v.notes || '',
      currency: amountEl.getCurrency() || base,
    };
    const res = editing ? ctx.dispatch({ type: 'goal/update', id: goal.id, patch: data }) : ctx.dispatch({ type: 'goal/add', goal: data });
    if (!res.ok) {
      setErrors(form, res.field ? { [res.field]: res.error } : { name: res.error });
      return;
    }
    modal.close();
    ctx.toast(editing ? 'اتحفظ التعديل' : 'اتضاف الهدف', { type: 'success' });
  }

  clearErrorsOnInput(form);
  const modal = openModal({ title: editing ? 'تعديل الهدف' : 'هدف جديد', body: form, size: 'md' });
  return modal;
}

/** openLinkToGoalForm(ctx, goal) - checklist of accounts and holdings; checked ones get goalId = goal.id. */
export function openLinkToGoalForm(ctx, goalArg) {
  const goal = goalArg?.goal || goalArg;
  const gCur = currencyOf(ctx, goal);
  const balances = accountBalances(ctx.state, ctx.today);
  const positions = holdingPositions(ctx.state, ctx.today);
  const goalsById = new Map((ctx.state.goals || []).map((g) => [g.id, g]));
  const checks = [];

  const row = (kind, item, amount, currency, emoji) => {
    const checked = item.goalId === goal.id;
    const other = item.goalId && item.goalId !== goal.id ? goalsById.get(item.goalId) : null;
    const cb = h('input', { type: 'checkbox', checked, name: `${kind}-${item.id}`, id: `link-${kind}-${item.id}` });
    checks.push({ kind, id: item.id, cb, was: checked });
    return h('label.goal-link-row', { htmlFor: cb.id },
      cb,
      h('span.emoji', emoji || '💰'),
      h('span.goal-link-main', h('span.goal-link-name', item.name),
        other ? h('span.small.muted', `مربوط حاليًا بهدف "${other.name}"`) : null),
      h('span.goal-link-amount.amount', money(amount, { currency })));
  };

  const accounts = (ctx.state.accounts || []).filter((a) => !a.archived || a.goalId === goal.id);
  const holdings = (ctx.state.holdings || []).filter((x) => !x.archived || x.goalId === goal.id);
  const group = (title, rows) => (rows.length ? h('div.goal-link-group', h('h3.goal-link-title', title), h('div.goal-link-list', rows)) : null);

  const body = h('form.form.goal-link-form', {
    noValidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      const changed = checks.filter((c) => c.cb.checked !== c.was);
      if (!changed.length) { modal.close(); return; }
      for (const c of changed) {
        const res = ctx.dispatch({
          type: c.kind === 'account' ? 'account/update' : 'holding/update', id: c.id,
          patch: { goalId: c.cb.checked ? goal.id : null },
        });
        if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
      }
      modal.close();
      ctx.toast('اتحدّث الربط', { type: 'success' });
    },
  },
  h('p.muted.small', `اختار الحسابات والاستثمارات اللي فلوسها مخصصة لهدف "${goal.name}". رصيدها بيتحسب في تقدم الهدف${gCur !== baseOf(ctx) ? ` (بعملة الهدف: ${currencySymbol(gCur)})` : ''}.`),
  group('الحسابات', accounts.map((a) => row('account', a, balances[a.id] || 0, currencyOf(ctx, a), ACCOUNT_TYPES[a.type]?.icon))),
  group('الاستثمارات', holdings.map((x) => row('holding', x, positions[x.id]?.value || 0, currencyOf(ctx, x), ASSET_CLASSES[x.assetClass]?.icon))),
  !accounts.length && !holdings.length
    ? h('p.muted', 'لسه مفيش حسابات ولا استثمارات. ضيف حساب (مثلًا حصّالة أو حساب توفير) من شاشة الحسابات وارجع اربطه.')
    : null,
  formActions({ submitLabel: 'حفظ الربط', onCancel: () => modal.close() }));

  const modal = openModal({ title: `ربط بهدف: ${goal.name}`, body, size: 'md' });
  return modal;
}
