// Account form (add / edit) and the reconcile form ("تسوية الرصيد"). Modal modules: they build their DOM once.
import { h } from '../dom.js';
import { openModal } from '../components/modal.js';
import { undoAction } from '../components/toast.js';
import {
  field, input, textarea, amountInput, currencySelect, select, dateInput, toggle, chips, setErrors,
} from '../components/form.js';
import { alertBox } from '../components/widgets.js';
import { CHART_COLORS } from '../components/charts.js';
import { money } from '../format.js';
import { ACCOUNT_TYPES } from '../../core/constants.js';
import { isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency } from '../../core/fx.js';
import { getDerived } from '../../domain/derive.js';

const MSG_GENERIC = 'حصل خطأ، جرّب تاني';
const FIELDS = ['name', 'type', 'currency', 'openingBalance', 'openingDate', 'expectedReturnPct', 'goalId', 'color', 'notes'];

const live = (ctx) => {
  const state = ctx.store && ctx.store.getState ? ctx.store.getState() : ctx.state;
  return { state, d: getDerived(state, ctx.today) };
};

const accountLocked = (state, id) => !!id && (
  state.transactions.some((t) => t.accountId === id || t.toAccountId === id)
  || (state.recurring || []).some((r) => r.template && (r.template.accountId === id || r.template.toAccountId === id)));

/** A small radio group of colour swatches (kit chart colours) plus "تلقائي". */
function colorPicker(value) {
  let current = value || '';
  const root = h('div.accounts-colors', { role: 'radiogroup', attrs: { 'aria-label': 'لون الحساب' }, dataset: { control: 'colors', name: 'color' } });
  const items = [];
  const paint = () => items.forEach(({ v, el }) => {
    el.classList.toggle('is-active', v === current);
    el.setAttribute('aria-checked', String(v === current));
  });
  const opts = [{ v: '', label: 'تلقائي' }, ...CHART_COLORS.map((c, i) => ({ v: c, label: `لون ${i + 1}` }))];
  for (const o of opts) {
    const el = h('button.accounts-color', {
      type: 'button', role: 'radio', ariaLabel: o.label, title: o.label,
      style: o.v ? { background: o.v } : undefined, class: o.v ? '' : 'is-auto',
      onClick: () => { current = o.v; paint(); },
    }, o.v ? null : h('span.accounts-color-auto', 'تلقائي'));
    items.push({ v: o.v, el });
    root.appendChild(el);
  }
  paint();
  Object.defineProperty(root, 'value', { get: () => current, set: (v) => { current = v || ''; paint(); } });
  return root;
}

export function openAccountForm(ctx, { account, prefill, onSaved } = {}) {
  const { state } = live(ctx);
  const base = baseCurrency(state.settings);
  const editing = !!account;
  const init = { ...(prefill || {}), ...(account || {}) };
  const locked = editing && accountLocked(state, account.id);
  const startCur = isCurrencyCode(init.currency) ? init.currency : base;
  const goals = (state.goals || []).filter((g) => !g.archived || g.id === init.goalId);

  const nameC = input({ name: 'name', value: init.name || '', placeholder: 'مثلًا: البنك الأهلي، فودافون كاش', maxLength: 60, autocomplete: 'off' });
  const typeC = chips({
    name: 'type', value: init.type || 'cash',
    options: Object.entries(ACCOUNT_TYPES).map(([value, t]) => ({ value, label: t.label, icon: t.icon })),
    onChange: () => { sync(); },
  });
  const curC = currencySelect({ name: 'currency', value: startCur, disabled: locked, onChange: (c) => balC.setCurrency(c) });
  const balC = amountInput({ name: 'openingBalance', value: init.openingBalance || undefined, currency: startCur, allowZero: true, allowNegative: true, placeholder: '0' });
  const dateC = dateInput({ name: 'openingDate', value: init.openingDate || ctx.today });
  const emergC = toggle({ name: 'isEmergencyFund', checked: init.isEmergencyFund === true, label: 'ده حساب صندوق الطوارئ' });
  const goalC = select({
    name: 'goalId', value: init.goalId || '', placeholder: 'مش مخصص لهدف',
    options: goals.map((g) => ({ value: g.id, label: g.name })),
  });
  const retC = input({ name: 'expectedReturnPct', type: 'number', value: init.expectedReturnPct ?? '', placeholder: 'مثلًا 8', min: 0, max: 100, step: 'any', inputMode: 'decimal' });
  const colorC = colorPicker(init.color);
  const notesC = textarea({ name: 'notes', value: init.notes || '', rows: 2, placeholder: 'أي ملاحظة تفتكرها عن الحساب' });

  const retField = field({
    label: 'العائد المتوقع سنويًا (%)', name: 'expectedReturnPct', control: retC,
    hint: 'نسبة متوقعة مش مضمونة: عائد الحساب الإسلامي بيتحدد من الربح الفعلي للبنك.',
  });
  const emergField = field({ name: 'isEmergencyFund', control: emergC, hint: 'فلوس الطوارئ بتتحسب لوحدها ومتتحسبش من فلوس الصرف اليومي.' });
  const goalField = field({ label: 'مخصص لهدف', name: 'goalId', control: goalC, hint: 'لو اخترت هدف، رصيد الحساب بيتحسب ضمن تقدّمه.' });
  const curField = field({
    label: 'العملة', name: 'currency', control: curC,
    hint: locked ? 'العملة مقفولة لأن الحساب عليه معاملات. لو عايز عملة تانية اعمل حساب جديد.' : 'مش هتقدر تغيّر العملة بعد ما تسجّل معاملات على الحساب.',
  });
  const balField = field({
    label: editing ? 'الرصيد الافتتاحي' : 'الرصيد الحالي', name: 'openingBalance', control: balC,
    hint: editing ? 'الرصيد اللي كان في الحساب في تاريخ الافتتاح، قبل أي معاملات مسجّلة. لتصحيح الرصيد الحالي استخدم «تسوية الرصيد».' : 'اكتب الرصيد اللي في الحساب دلوقتي. سيبه فاضي لو صفر.',
  });

  function sync() {
    const t = typeC.value;
    retField.hidden = t !== 'savings';
    goalField.hidden = goals.length === 0;
  }

  const err = h('div', { attrs: { 'aria-live': 'polite' } });
  const form = h('form.form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    field({ label: 'اسم الحساب', name: 'name', control: nameC, required: true }),
    field({ label: 'نوع الحساب', name: 'type', control: typeC }),
    h('div.form-row', curField, balField),
    field({ label: 'تاريخ الرصيد الافتتاحي', name: 'openingDate', control: dateC }),
    retField, emergField, goalField,
    field({ label: 'لون', name: 'color', control: colorC }),
    field({ label: 'ملاحظات', name: 'notes', control: notesC }),
    err,
    h('div.form-actions',
      h('button.btn.btn-primary.btn-lg', { type: 'submit' }, editing ? 'حفظ التعديلات' : 'إضافة الحساب'),
      h('button.btn.btn-secondary.btn-lg', { type: 'button', onClick: () => handle.close() }, 'إلغاء')));
  sync();

  function save() {
    const ret = retC.value === '' ? null : Number(retC.value);
    const data = {
      name: nameC.value.trim(),
      type: typeC.value,
      currency: curC.value,
      openingBalance: balC.getValue() ?? 0,
      openingDate: dateC.value || ctx.today,
      isEmergencyFund: emergC.checked,
      goalId: goalC.value || null,
      expectedReturnPct: typeC.value === 'savings' ? ret : null,
      color: colorC.value || null,
      notes: notesC.value.trim(),
    };
    if (locked) delete data.currency;
    const before = new Set(live(ctx).state.accounts.map((a) => a.id));
    const res = editing
      ? ctx.dispatch({ type: 'account/update', id: account.id, patch: data })
      : ctx.dispatch({ type: 'account/add', account: data });
    if (!res.ok) {
      const map = FIELDS.includes(res.field) ? { [res.field]: res.error } : null;
      if (map) setErrors(form, map);
      else { setErrors(form, {}); ctx.toast(res.error || MSG_GENERIC, { type: 'danger' }); }
      return;
    }
    const saved = editing
      ? res.state.accounts.find((a) => a.id === account.id)
      : res.state.accounts.find((a) => !before.has(a.id));
    handle.close();
    ctx.toast(editing ? 'اتحفظت التعديلات' : 'اتضاف الحساب', { type: 'success' });
    if (onSaved) onSaved(saved);
  }

  const handle = openModal({ title: editing ? 'تعديل الحساب' : 'حساب جديد', body: form, size: 'md' });
  return handle;
}

export function openReconcileForm(ctx, account) {
  const { d } = live(ctx);
  const cur = account.currency && isCurrencyCode(account.currency) ? account.currency : baseCurrency(ctx.state.settings);
  const current = d.balances[account.id] || 0;
  const realC = amountInput({ name: 'real', currency: cur, allowZero: true, allowNegative: true, autofocus: true, placeholder: '0', onChange: () => paint() });
  const diffBox = h('div.accounts-diff', { attrs: { 'aria-live': 'polite' } });

  const paint = () => {
    const real = realC.getValue();
    diffBox.replaceChildren();
    if (real === null) { diffBox.appendChild(h('p.field-hint', 'اكتب الرصيد الفعلي عشان نحسب الفرق.')); return; }
    const diff = real - current;
    if (diff === 0) {
      diffBox.appendChild(alertBox({ tone: 'success', message: 'الرصيد مظبوط، مفيش فرق.' }));
    } else {
      const more = diff > 0;
      diffBox.appendChild(alertBox({
        tone: more ? 'info' : 'warning',
        title: more ? `هتتسجل زيادة ${money(diff, { currency: cur })}` : `هيتسجل نقص ${money(-diff, { currency: cur })}`,
        message: 'هتتضاف معاملة «تسوية رصيد» بتاريخ النهارده عشان الرصيد يبقى زي الواقع.',
      }));
    }
  };

  const form = h('form.form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); save(); } },
    h('div.accounts-recon-current',
      h('span.muted', 'الرصيد المسجّل في ميزان'),
      h('strong.accounts-recon-num', h('span.amount', money(current, { currency: cur })))),
    field({ label: 'الرصيد الفعلي دلوقتي', name: 'real', control: realC, hint: 'بص على رصيد الحساب الحقيقي (التطبيق البنكي أو الفلوس اللي في إيدك) واكتبه هنا.' }),
    diffBox,
    h('div.form-actions',
      h('button.btn.btn-primary.btn-lg', { type: 'submit' }, 'تسوية الرصيد'),
      h('button.btn.btn-secondary.btn-lg', { type: 'button', onClick: () => handle.close() }, 'إلغاء')));
  paint();

  function save() {
    const real = realC.getValue();
    if (real === null) { setErrors(form, { real: 'اكتب الرصيد الفعلي' }); return; }
    const diff = real - current;
    if (diff === 0) { handle.close(); ctx.toast('الرصيد مظبوط، مفيش حاجة اتسجلت', { type: 'info' }); return; }
    const res = ctx.dispatch({
      type: 'tx/add',
      tx: { type: 'adjust', date: ctx.today, amount: Math.abs(diff), accountId: account.id, direction: diff > 0 ? 'in' : 'out', note: 'تسوية رصيد' },
    });
    if (!res.ok) { setErrors(form, { real: res.error }); return; }
    // Right after the dispatch: it undoes only while nothing else changed the data since (a Claude request applied
    // while the toast is open is never taken back in place of this adjustment).
    const undo = undoAction(ctx.store);
    handle.close();
    ctx.toast(`اتسوّى الرصيد: ${diff > 0 ? 'زيادة' : 'نقص'} ${money(Math.abs(diff), { currency: cur })}`, { type: 'success', action: undo });
  }

  const handle = openModal({ title: `تسوية رصيد «${account.name}»`, body: form, size: 'sm' });
  return handle;
}
