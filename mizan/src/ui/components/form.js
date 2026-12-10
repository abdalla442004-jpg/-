// Form controls. Custom controls carry data-control + a `.value` accessor so readForm can read them.
import { h, domId, isNode } from '../dom.js';
import { icon, ICON_NAMES } from '../icons.js';
import { parseAmount, parseQuantity, normalizeDigits } from '../../core/money.js';
import { formatDate, formatHijri, isValidISO } from '../../core/dates.js';
import { money, qty as fmtQty, minorToInput, getFormatOptions, currencySymbol, currencyName } from '../format.js';
import { CURRENCIES, CURRENCY_CODES, isCurrencyCode } from '../../core/currencies.js';

const ARABIC_TO_LATIN = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٫': '.', '٬': ',',
};

function latinizeLive(inputEl) {
  const v = inputEl.value;
  if (!/[٠-٩۰-۹٫٬]/.test(v)) return;
  const pos = inputEl.selectionStart;
  inputEl.value = v.replace(/[٠-٩۰-۹٫٬]/g, (c) => ARABIC_TO_LATIN[c]);
  try { inputEl.setSelectionRange(pos, pos); } catch { /* not supported for this type */ }
}

function emit(el, type = 'change') { el.dispatchEvent(new Event(type, { bubbles: true })); }

/** The user is changing the value: the error the form showed for it is stale (the live preview says what is wrong now). */
function clearFieldError(el) {
  const f = el.closest && el.closest('.field.has-error');
  if (!f) return;
  f.classList.remove('has-error');
  const err = f.querySelector('.field-error');
  if (err) { err.textContent = ''; err.hidden = true; }
  f.querySelectorAll('[aria-invalid="true"]').forEach((c) => c.removeAttribute('aria-invalid'));
}

/** Adds ids to an element's aria-describedby, keeping the ones already there (unit, preview, ...). */
function addDescribedBy(el, ...ids) {
  const list = String(el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
  for (const id of ids) if (id && !list.includes(id)) list.push(id);
  if (list.length) el.setAttribute('aria-describedby', list.join(' '));
}

const LABELABLE = /^(INPUT|SELECT|TEXTAREA|BUTTON|METER|OUTPUT|PROGRESS)$/;

/**
 * field({ label, hint, error, control, name, required }) -> labelled wrapper.
 * A single control (input, select, amount, date, toggle) gets <label for>. A group of options (segmented, chips) or a
 * container is named with aria-labelledby on the group itself (never a label pointing at its first button).
 */
export function field({ label, hint, error, control, name, required = false, cls = '' } = {}) {
  const ctl = isNode(control) ? control : null;
  const focusEl = ctl && isNode(ctl.focusEl) ? ctl.focusEl : null;
  const role = ctl && ctl.getAttribute ? ctl.getAttribute('role') : null;
  const isGroup = !!ctl && (role === 'radiogroup' || role === 'group' || !LABELABLE.test((focusEl || ctl).tagName || ''));
  const target = isGroup ? ctl : (focusEl || ctl);
  const errId = domId('err');
  const hintId = domId('hint');
  const errorEl = h('p.field-error', { id: errId, role: 'alert', hidden: !error }, error || '');
  const req = required ? h('span.field-required', { attrs: { 'aria-hidden': 'true' } }, '*') : null;
  let labelEl = null;
  if (label) {
    if (isGroup) {
      const labelId = domId('lbl');
      labelEl = h('div.field-label', { id: labelId }, label, req);
      if (ctl.nodeType === 1 && !ctl.getAttribute('role')) ctl.setAttribute('role', 'group');
      ctl.setAttribute('aria-labelledby', labelId);
    } else if (target) {
      if (!target.id) target.id = domId('f');
      labelEl = h('label.field-label', { htmlFor: target.id }, label, req);
    } else labelEl = h('div.field-label', null, label, req);
  }
  const wrap = h('div.field', { class: [cls, error ? 'has-error' : ''], dataset: { field: name || (ctl && ctl.dataset && ctl.dataset.name) || (target && target.name) || '' } },
    labelEl,
    control,
    hint ? h('p.field-hint', { id: hintId }, hint) : null,
    errorEl);
  if (target && target.nodeType === 1) {
    addDescribedBy(target, hint ? hintId : '', errId);
    if (error) target.setAttribute('aria-invalid', 'true');
    if (required && (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName) || target.getAttribute('role') === 'radiogroup')) target.setAttribute('aria-required', 'true');
  }
  return wrap;
}

/** input({ name, type, value, placeholder, ... }) */
export function input(props = {}) {
  const { cls, class: klass, type = 'text', ...rest } = props;
  return h('input.input', { type, class: [cls, klass], ...rest });
}

export function textarea(props = {}) {
  const { cls, class: klass, rows = 3, value = '', ...rest } = props;
  const el = h('textarea.input.textarea', { rows, class: [cls, klass], ...rest });
  el.value = value;
  return el;
}

export const MSG_AMOUNT_DECIMALS = 'اكتب لحد خانتين عشريتين';
const MSG_BAD_NUMBER = 'اكتب رقمًا صحيحًا';

/**
 * Why a typed amount cannot be taken as it is (Arabic message), or null. An amount has two decimals at most: parseAmount
 * would round a third one (10.555 -> 10.56) and the form would save another amount than the one typed, so the input
 * refuses it instead. Latin or Arabic digits, '.' or '٫'; trailing zeros are fine (10.500), and so are three more
 * digits before the "k" (thousands) suffix ("1.255k" = 1255).
 */
export function amountInputError(text) {
  const s = normalizeDigits(text).toLowerCase();
  const k = s.endsWith('k');
  const body = k ? s.slice(0, -1) : s;
  const dot = body.indexOf('.');
  if (dot < 0) return null;
  const frac = body.slice(dot + 1).replace(/0+$/, '');
  return /^\d*$/.test(frac) && frac.length > (k ? 5 : 2) ? MSG_AMOUNT_DECIMALS : null;
}

// The unit (and, for amounts, the currency's full name) and the live preview describe the input: a screen reader hears
// them with the field, without the preview being announced on every keystroke.
// check(raw) -> message: a reason to refuse the text before parsing it (getValue() is then null). sensitive: the preview
// is an amount of money, blurred with the others when amounts are hidden.
function numericControl({ kind, name, value, placeholder, autofocus, onChange, parse, check, sensitive, unit, unitLabel, format, toText, allowZero, allowNegative, big }) {
  const unitId = unit ? domId('unit') : null;
  const previewId = domId('preview');
  const inputEl = h('input.input', {
    type: 'text', name: undefined, inputMode: 'decimal', autocomplete: 'off', placeholder: placeholder || (kind === 'amount' ? '0' : ''),
    dir: 'ltr', class: big ? 'input-amount' : 'input-number', autofocus: !!autofocus,
    attrs: { enterkeyhint: 'done', autocapitalize: 'off', spellcheck: 'false', 'aria-describedby': [unitId, previewId].filter(Boolean).join(' ') },
  });
  const preview = h('div.numeric-preview', { id: previewId });
  const unitEl = unit ? h('span.numeric-unit', { id: unitLabel ? undefined : unitId, attrs: unitLabel ? { 'aria-hidden': 'true' } : undefined }, unit) : null;
  const unitSpoken = unit && unitLabel ? h('span.sr-only.numeric-unit-name', { id: unitId }, unitLabel) : null;
  const wrap = h('div.numeric-control', { class: `${kind}-input`, dataset: { control: kind, name: name || '' } },
    h('div.numeric-box', null, inputEl, unitEl, unitSpoken), preview);
  const parseOpts = { allowZero, allowNegative };

  const reason = (raw) => (check ? check(raw) : null);
  const refresh = () => {
    const raw = inputEl.value.trim();
    if (!raw) { preview.textContent = ''; preview.className = 'numeric-preview'; return; }
    const bad = reason(raw);
    const v = bad ? null : parse(raw, parseOpts);
    if (v === null) { preview.textContent = bad || MSG_BAD_NUMBER; preview.className = 'numeric-preview is-invalid'; }
    else { preview.textContent = format(v); preview.className = sensitive ? 'numeric-preview is-valid sensitive' : 'numeric-preview is-valid'; }
  };
  inputEl.addEventListener('input', () => {
    latinizeLive(inputEl);
    clearFieldError(wrap);
    refresh();
    if (onChange) onChange(wrap.getValue());
    emit(wrap, 'change');
  });
  wrap.getValue = () => {
    const raw = inputEl.value.trim();
    return raw && !reason(raw) ? parse(raw, parseOpts) : null;
  };
  /** The specific reason the typed text is refused ('' when there is none): setErrors shows it instead of a generic one. */
  wrap.inputError = () => {
    const raw = inputEl.value.trim();
    return (raw && reason(raw)) || '';
  };
  wrap.setValue = (v) => {
    inputEl.value = v === null || v === undefined ? '' : toText(v);
    refresh();
  };
  wrap.input = inputEl;
  wrap.focusEl = inputEl;
  wrap.focus = () => inputEl.focus();
  wrap.refresh = refresh;
  Object.defineProperty(wrap, 'value', { get: () => wrap.getValue(), set: (v) => wrap.setValue(v) });
  if (value !== undefined && value !== null && value !== '') wrap.setValue(value);
  return wrap;
}

/**
 * amountInput({ name, value (minor), placeholder, autofocus, onChange, allowZero, allowNegative,
 *               currency, currencies, onCurrencyChange })
 * currency: code shown as the unit and used by the live preview (default = base currency).
 * currencies: array of codes; when it has 2+ entries a compact currency switch replaces the unit label.
 * Extra members: getCurrency(), setCurrency(code), .currency (get/set); a switch change fires a bubbling 'change' event.
 */
export function amountInput({
  name, value, placeholder, autofocus, onChange, allowZero = false, allowNegative = false,
  currency, currencies, onCurrencyChange,
} = {}) {
  let cur = isCurrencyCode(currency) ? currency : getFormatOptions().currency;
  const choices = Array.isArray(currencies) ? currencies.filter(isCurrencyCode) : [];
  if (choices.length && !choices.includes(cur)) cur = choices[0];
  const wrap = numericControl({
    kind: 'amount', name, value, placeholder, autofocus, onChange, big: true, unit: currencySymbol(cur), unitLabel: currencyName(cur), allowZero, allowNegative,
    parse: (raw, o) => parseAmount(raw, o), check: amountInputError, sensitive: true,
    format: (v) => money(v, { decimals: 'auto', currency: cur }),
    toText: (v) => minorToInput(v),
  });
  const unitEl = wrap.querySelector('.numeric-unit');
  const unitName = wrap.querySelector('.numeric-unit-name');
  const buttons = new Map();
  const paint = () => {
    if (unitEl) unitEl.textContent = currencySymbol(cur);
    if (unitName) unitName.textContent = currencyName(cur);
    for (const [code, b] of buttons) {
      b.setAttribute('aria-checked', String(code === cur));
      b.classList.toggle('is-active', code === cur);
      b.tabIndex = code === cur ? 0 : -1;
    }
  };
  wrap.getCurrency = () => cur;
  wrap.setCurrency = (code, { silent = false } = {}) => {
    if (!isCurrencyCode(code) || code === cur) return;
    cur = code;
    paint();
    wrap.refresh();
    if (!silent) {
      if (onCurrencyChange) onCurrencyChange(cur);
      emit(wrap, 'change');
    }
  };
  Object.defineProperty(wrap, 'currency', { get: () => cur, set: (c) => wrap.setCurrency(c) });
  if (unitEl && choices.length > 1) {
    const group = h('div.currency-switch', { role: 'radiogroup', attrs: { 'aria-label': 'العملة' } },
      choices.map((code) => {
        const b = h('button.currency-switch-item', {
          type: 'button', role: 'radio', ariaLabel: currencyName(code), title: currencyName(code),
          onClick: () => wrap.setCurrency(code),
        }, currencySymbol(code));
        buttons.set(code, b);
        return b;
      }));
    unitEl.replaceWith(group);
  }
  paint();
  wrap.refresh();
  return wrap;
}

/** currencySelect({ name, value, disabled, onChange }) -> select wrapper with every supported currency (Arabic names). */
export function currencySelect({ name, value, disabled, onChange } = {}) {
  const v = isCurrencyCode(value) ? value : getFormatOptions().currency;
  return select({
    name, value: v, disabled, onChange,
    options: CURRENCY_CODES.map((code) => ({ value: code, label: `${CURRENCIES[code].name} (${CURRENCIES[code].symbol})` })),
  });
}

/** quantityInput({ name, value (number), unit: 'جرام', placeholder, autofocus, onChange }) */
export function quantityInput({ name, value, unit, placeholder, autofocus, onChange, allowZero = false } = {}) {
  return numericControl({
    kind: 'quantity', name, value, placeholder, autofocus, onChange, unit, allowZero,
    parse: (raw, o) => parseQuantity(raw, { allowZero: o.allowZero }),
    format: (v) => fmtQty(v, unit || ''),
    toText: (v) => String(v),
  });
}

/**
 * dateInput({ name, value (ISO), min, max, onChange }) -> wrapper with the chosen date in words under the native input:
 * "الخميس، 10 ديسمبر 2026، 1 رجب 1448 هـ" (the native field shows the browser's numeric format, often month first).
 * The parts are joined with an Arabic comma: with Arabic digits a middle dot next to the year reads like a zero.
 */
export function dateInput({ name, value = '', min, max, onChange, required } = {}) {
  const captionId = domId('date');
  const inputEl = h('input.input.input-date', { type: 'date', name, value, min, max, required, dir: 'ltr', attrs: { 'aria-describedby': captionId } });
  const gregEl = h('span.date-caption-greg');
  const hijriPart = h('span.date-caption-hijri');
  const hijriEl = h('div.date-caption.date-hijri', { id: captionId }, gregEl, hijriPart);
  const wrap = h('div.date-control', { dataset: { name: name || '' } },
    h('div.date-box', null, inputEl, h('span.date-icon', null, icon('calendar', { size: 18 }))), hijriEl);
  const refresh = () => {
    const v = inputEl.value;
    const ok = isValidISO(v);
    const digits = getFormatOptions().digits;
    gregEl.textContent = ok ? formatDate(v, { style: 'long', weekday: true, digits }) : 'اختار التاريخ';
    hijriPart.textContent = ok ? `، ${formatHijri(v, { digits })}` : '';
    hijriEl.classList.toggle('is-empty', !ok);
  };
  inputEl.addEventListener('input', () => { refresh(); if (onChange) onChange(inputEl.value); });
  inputEl.addEventListener('change', () => { refresh(); if (onChange) onChange(inputEl.value); });
  wrap.input = inputEl;
  wrap.focusEl = inputEl;
  Object.defineProperty(wrap, 'value', { get: () => inputEl.value, set: (v) => { inputEl.value = v || ''; refresh(); } });
  refresh();
  return wrap;
}

/** select({ name, value, options: [{ value, label, group? }], placeholder, onChange }) */
export function select({ name, value = '', options = [], placeholder, onChange, disabled } = {}) {
  const sel = h('select.select', { name, disabled });
  if (placeholder) sel.appendChild(h('option', { value: '' }, placeholder));
  const groups = new Map();
  for (const o of options) {
    const opt = h('option', { value: String(o.value) }, o.label);
    if (o.group) {
      if (!groups.has(o.group)) { const g = h('optgroup', { label: o.group }); groups.set(o.group, g); sel.appendChild(g); }
      groups.get(o.group).appendChild(opt);
    } else sel.appendChild(opt);
  }
  sel.value = value === null || value === undefined ? '' : String(value);
  if (onChange) sel.addEventListener('change', () => onChange(sel.value));
  const wrap = h('div.select-wrap', sel, h('span.select-chevron', icon('chevronDown', { size: 18 })));
  wrap.input = sel;
  wrap.focusEl = sel;
  Object.defineProperty(wrap, 'value', { get: () => sel.value, set: (v) => { sel.value = v; } });
  return wrap;
}

/** toggle({ name, checked, label, onChange }) -> switch */
export function toggle({ name, checked = false, label, onChange, disabled } = {}) {
  const cb = h('input.toggle-input', { type: 'checkbox', name, checked: !!checked, disabled, role: 'switch' });
  const wrap = h('label.toggle', null, cb, h('span.toggle-track', null, h('span.toggle-thumb')), label ? h('span.toggle-label', null, label) : null);
  if (onChange) cb.addEventListener('change', () => onChange(cb.checked));
  wrap.input = cb;
  wrap.focusEl = cb;
  Object.defineProperty(wrap, 'checked', { get: () => cb.checked, set: (v) => { cb.checked = !!v; } });
  return wrap;
}

function isRtl(el) { return getComputedStyle(el).direction === 'rtl'; }

function choiceGroup({ kind, name, value, options, onChange, multiple = false, cls, label }) {
  let current = multiple ? new Set(Array.isArray(value) ? value.map(String) : []) : (value === undefined || value === null ? '' : String(value));
  const items = [];
  const root = h('div', {
    class: [kind, cls], role: multiple ? 'group' : 'radiogroup', dataset: { control: kind, name: name || '' },
    attrs: { 'aria-label': typeof label === 'string' && label ? label : null },
  });

  const isOn = (v) => (multiple ? current.has(v) : current === v);
  const paint = () => {
    const anyOn = items.some((it) => isOn(it.v));
    items.forEach((it, i) => {
      const on = isOn(it.v);
      it.el.classList.toggle('is-active', on);
      it.el.setAttribute('aria-checked', String(on));
      if (!multiple) it.el.tabIndex = on || (!anyOn && i === 0) ? 0 : -1;
    });
  };
  const fire = () => { if (onChange) onChange(root.value); emit(root, 'change'); };
  const choose = (v) => {
    if (multiple) { if (current.has(v)) current.delete(v); else current.add(v); } else if (current === v) return; else current = v;
    paint(); fire();
  };

  options.forEach((o, i) => {
    const v = String(o.value);
    const okIcon = typeof o.icon === 'string' || typeof o.icon === 'number';
    const ic = okIcon && o.icon !== '' ? (ICON_NAMES.includes(String(o.icon)) ? icon(String(o.icon), { size: 16 }) : h('span.opt-emoji', { attrs: { 'aria-hidden': 'true' } }, String(o.icon))) : null;
    const dot = typeof o.color === 'string' && o.color ? h('span.chip-dot', { style: { background: o.color } }) : null;
    const el = h('button', {
      type: 'button', role: multiple ? 'checkbox' : 'radio', class: `${kind}-item`, dataset: { value: v },
      onClick: () => choose(v),
      onKeydown: (e) => {
        if (multiple) return;
        const rtl = isRtl(root);
        let dir = 0;
        if (e.key === 'ArrowRight') dir = rtl ? -1 : 1;
        else if (e.key === 'ArrowLeft') dir = rtl ? 1 : -1;
        else if (e.key === 'ArrowDown') dir = 1;
        else if (e.key === 'ArrowUp') dir = -1;
        else if (e.key === 'Home') dir = -i;
        else if (e.key === 'End') dir = items.length - 1 - i;
        else return;
        e.preventDefault();
        const next = items[(i + dir + items.length) % items.length];
        next.el.focus();
        choose(next.v);
      },
    }, dot, ic, h('span.item-label', null, o.label));
    items.push({ v, el });
    root.appendChild(el);
  });
  paint();

  Object.defineProperty(root, 'value', {
    get: () => (multiple ? Array.from(current) : current),
    set: (v) => { current = multiple ? new Set((v || []).map(String)) : (v === null || v === undefined ? '' : String(v)); paint(); },
    enumerable: true,
  });
  // The option that takes focus: the chosen one (radio groups have a single tab stop), else the first.
  Object.defineProperty(root, 'focusEl', { get: () => { const on = items.find((it) => isOn(it.v)); return (on || items[0] || { el: null }).el; } });
  return root;
}

/** segmented({ name, value, options: [{ value, label, icon? }], onChange, label }) -> radio group (read with .value). label names it when no field() label does. */
export function segmented({ name, value, options = [], onChange, cls, label } = {}) {
  const val = value === undefined && options.length ? options[0].value : value;
  return choiceGroup({ kind: 'segmented', name, value: val, options, onChange, cls, label });
}

/** chips({ name, value, options: [{ value, label, icon?, color? }], onChange, multiple, label }) */
export function chips({ name, value, options = [], onChange, multiple = false, cls, label } = {}) {
  return choiceGroup({ kind: 'chips', name, value, options, onChange, multiple, cls, label });
}

/** readForm(formEl) -> { name: value } */
export function readForm(root) {
  const out = {};
  root.querySelectorAll('[data-control]').forEach((el) => {
    const name = el.dataset.name;
    if (!name) return;
    const kind = el.dataset.control;
    if (kind === 'amount' || kind === 'quantity') out[name] = el.getValue();
    else out[name] = el.value;
  });
  root.querySelectorAll('input[name], select[name], textarea[name]').forEach((el) => {
    if (el.closest('[data-control]') && el.closest('[data-control]').dataset.name === el.name) return;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; else if (!(el.name in out)) out[el.name] = ''; }
    else if (el.type === 'number') out[el.name] = el.value === '' ? null : Number(el.value);
    else out[el.name] = el.value;
  });
  return out;
}

/**
 * setErrors(formEl, { name: message }) -> shows messages, clears the rest, focuses the first invalid control.
 * A control that knows why its text was refused (an amount with three decimals) gives its own message instead.
 */
export function setErrors(root, errors = {}) {
  let firstFocus = null;
  root.querySelectorAll('.field').forEach((f) => {
    const key = f.dataset.field;
    const own = f.querySelector('[data-control]');
    const ownMsg = own && typeof own.inputError === 'function' ? own.inputError() : '';
    const msg = key && errors[key] ? (ownMsg || errors[key]) : '';
    const errEl = f.querySelector('.field-error');
    const ctl = f.querySelector('input, select, textarea') || f.querySelector('[data-control] [aria-checked="true"]') || f.querySelector('[data-control] button');
    if (errEl) { errEl.textContent = msg || ''; errEl.hidden = !msg; }
    f.classList.toggle('has-error', !!msg);
    f.querySelectorAll('input, select, textarea, :scope > [role="radiogroup"], :scope > [role="group"]').forEach((c) => { if (msg) c.setAttribute('aria-invalid', 'true'); else c.removeAttribute('aria-invalid'); });
    if (msg && !firstFocus && ctl) firstFocus = ctl;
  });
  if (firstFocus) firstFocus.focus({ preventScroll: false });
  return firstFocus !== null;
}

/** formActions({ submitLabel, cancelLabel, onCancel, extra, submitDisabled }) -> action row (submit is type=submit) */
export function formActions({ submitLabel = 'حفظ', cancelLabel = 'إلغاء', onCancel, extra, submitDisabled } = {}) {
  return h('div.form-actions',
    h('button.btn.btn-primary.btn-lg', { type: 'submit', disabled: submitDisabled }, submitLabel),
    onCancel ? h('button.btn.btn-secondary.btn-lg', { type: 'button', onClick: onCancel }, cancelLabel) : null,
    extra || null);
}
