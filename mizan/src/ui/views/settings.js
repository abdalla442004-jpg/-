// Settings screen: every card saves immediately with settings/update (toast "اتحفظ").
// Cards: appearance, income and expenses, liquidity, investing, zakat, metal prices, currencies, categories,
// recurring transactions, data (backup, import, linked file, automatic backups, demo, reset), Claude, about.
import { h, domId } from '../dom.js';
import {
  money, num, pct, date, digitize, currencySymbol, currencyName, relative,
} from '../format.js';
import {
  pageHeader, card, button, iconButton, badge, alertBox, listItem, kv, tabs, details, emptyState, amountText,
} from '../components/widgets.js';
import {
  field, input, select, toggle, segmented, chips, quantityInput, amountInput, dateInput, currencySelect, formActions, setErrors,
} from '../components/form.js';
import { openModal } from '../components/modal.js';
import { sourceLinks } from '../components/sourceLinks.js';
import { undoAction } from '../components/toast.js';
import { openCategoryForm } from '../forms/categoryForm.js';
import { openRecurringForm } from '../forms/recurringForm.js';
import { openMetalPricesForm } from '../forms/investTxForm.js';
import {
  APP_VERSION, APP_TAGLINE, SHARIA_DISCLAIMER, ASSET_CLASSES, RISK_PROFILES, RISK_QUESTIONS, ZAKAT_JEWELRY_OPTIONS, ZAKAT_JEWELRY_CLAIMS,
  TX_TYPES, FALLBACK_CATEGORY, DEFAULT_EXPECTED_RETURNS, ZAKAT_RATE_HIJRI, ZAKAT_RATE_GREGORIAN, NISAB_GOLD_GRAMS, NISAB_SILVER_GRAMS,
  NISAB_GOLD_KARATS, NISAB_GOLD_KARAT_OPTIONS,
} from '../../core/constants.js';
import { CURRENCIES, FX_STALE_DAYS, isCurrencyCode } from '../../core/currencies.js';
import { sourcesFor, sourceIdsForClaims } from '../../core/sources.js';
import { rateFor, fxStatus } from '../../core/fx.js';
import { formatMoney, normalizeDigits } from '../../core/money.js';
import { formatDate, todayISO } from '../../core/dates.js';
import { scoreRisk } from '../../domain/risk.js';
import { targetAllocation } from '../../domain/portfolio.js';
import { hawlInfo, nisabGoldKarat, nisabInfo } from '../../domain/zakat.js';
import {
  serializeBackup, parseBackup, encryptBackup, decryptBackup, transactionsToCSV, backupFileName, MIN_PASSWORD_LENGTH,
} from '../../data/backup.js';
import { buildDemoState } from '../../data/demo.js';
import {
  fileLinkSupported, linkDataFile, confirmLinkDataFile, cancelPendingLink, unlinkDataFile, linkedFileInfo, ensurePermission, writeLinkedFile,
} from '../../data/filelink.js';
import { useCapability } from '../../claude/runtime.js';

const MSG_SAVED = 'اتحفظ';
const MSG_BAD_NUMBER = 'اكتب رقمًا صحيحًا';
// Replacing or wiping the data keeps a copy of what was there first (the store's 'before-replace' / 'before-reset'
// backup), so when the undo is refused the message says where that copy is.
const MSG_UNDO_TOO_LATE_REPLACED = 'مقدرناش نتراجع لأن في تعديل تاني حصل بعدها. بياناتك اللي كانت قبلها اتحفظت في نسخة تلقائية، وتقدر تسترجعها من الإعدادات، «النسخ التلقائية».';
// The saved data could not be read (the store's status().loadFailed, SPEC 7.2): the page is an empty stand-in, the store
// refuses an import, restore, demo or reset over the unread data, and there is nothing real to export or to write to a
// linked file. The data card says so and waits for the retry in the banner.
const MSG_DATA_UNREAD = 'الحفظ متوقف لأن بياناتك المحفوظة متقرتش. دوس «إعادة المحاولة» اللي فوق الصفحة الأول.';
const dataUnread = (ctx) => { try { return !!ctx.store.status().loadFailed; } catch { return false; } };
const COMPLIANT = Object.entries(ASSET_CLASSES).filter(([, c]) => c.status === 'compliant');

const baseOf = (s) => (isCurrencyCode(s.currency) ? s.currency : 'EGP');
const nowISO = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/**
 * A count with the Arabic noun form it takes: 1 and 2 stand alone (forms[0], forms[1]), 3-10 take the plural
 * (forms[2]) and 0 or 11+ the singular (forms[3]), e.g. ['معاملة واحدة', 'معاملتين', 'معاملات', 'معاملة'].
 */
function countText(n, [one, two, few, many]) {
  if (n === 1) return one;
  if (n === 2) return two;
  return `${digitize(String(n))} ${n >= 3 && n <= 10 ? few : many}`;
}
const TX_FORMS = ['معاملة واحدة', 'معاملتين', 'معاملات', 'معاملة'];

/** Local clock time of a Date, 24-hour ("09:05"), in the user's digits; '' for an invalid date. */
function clockTime(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '';
  return digitize(d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }));
}

function showFieldError(f, msg) {
  const e = f.querySelector('.field-error');
  if (e) { e.textContent = msg || ''; e.hidden = !msg; }
  f.classList.toggle('has-error', !!msg);
}

/** settings/update; toasts "اتحفظ" or shows the Arabic error under `fieldEl` (or as a toast). */
function save(ctx, patch, fieldEl, { silent = false } = {}) {
  const res = ctx.dispatch({ type: 'settings/update', patch });
  if (res.ok) {
    if (fieldEl) showFieldError(fieldEl, '');
    if (!silent) ctx.toast(MSG_SAVED, { type: 'success', duration: 1800 });
    return true;
  }
  if (fieldEl) showFieldError(fieldEl, res.error); else ctx.toast(res.error, { type: 'danger' });
  return false;
}

/** Commit-on-change wiring for a numeric control: keeps the focus key stable across the re-render. */
function wireInput(control, key, onCommit) {
  control.input.name = key;
  control.input.setAttribute('data-focus-key', `set-${key}`);
  control.input.addEventListener('change', onCommit);
}

function numField(ctx, { key, label, hint, unit, value, allowZero = true, onValue }) {
  const s = ctx.state.settings;
  const control = quantityInput({ name: key, value: value !== undefined ? value : s[key], unit, allowZero });
  const f = field({ label, hint, name: key, control });
  wireInput(control, key, () => {
    const raw = control.input.value.trim();
    const v = raw === '' ? null : control.getValue();
    if (v === null) { showFieldError(f, MSG_BAD_NUMBER); return; }
    if (onValue) { onValue(v, f); return; }
    if (v === s[key]) { showFieldError(f, ''); return; }
    save(ctx, { [key]: v }, f);
  });
  return f;
}

function amountField(ctx, { key, label, hint, minOne = false }) {
  const s = ctx.state.settings;
  const control = amountInput({ name: key, value: s[key] || undefined, allowZero: true, currency: baseOf(s) });
  const f = field({ label, hint, name: key, control });
  wireInput(control, key, () => {
    const raw = control.input.value.trim();
    const v = raw === '' ? 0 : control.getValue();
    if (v === null) { showFieldError(f, MSG_BAD_NUMBER); return; }
    if (minOne && v < 1) { showFieldError(f, 'اكتب مبلغ أكبر من صفر'); return; }
    if (v === s[key]) { showFieldError(f, ''); return; }
    save(ctx, { [key]: v }, f);
  });
  return f;
}

/** Big radio cards with a short explanation each (used where both options need to be understood). */
function optionCards({ name, value, options, onChange, cls }) {
  const root = h('div.settings-options', { role: 'radiogroup', class: cls, dataset: { name } });
  const btns = options.map((o) => {
    const on = o.value === value;
    return h('button.settings-option', {
      type: 'button', role: 'radio', class: on ? 'is-active' : '', dataset: { value: o.value },
      attrs: { 'aria-checked': String(on) }, tabIndex: on ? 0 : -1,
      onClick: () => { if (o.value !== value) onChange(o.value); },
    },
    h('span.settings-option-mark'),
    h('span.settings-option-text', h('span.settings-option-label', o.label), o.note ? h('span.settings-option-note', o.note) : null));
  });
  btns.forEach((b) => root.appendChild(b));
  return root;
}

function paged(ctx, key, items, renderItem, size = 50) {
  const vs = ctx.viewState;
  vs.limits = vs.limits || {};
  const limit = vs.limits[key] || size;
  const nodes = items.slice(0, limit).map(renderItem);
  if (items.length > limit) {
    nodes.push(h('div.settings-more', button('عرض المزيد', { variant: 'ghost', onClick: () => { vs.limits[key] = limit + size; ctx.rerender(); } })));
  }
  return nodes;
}

function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(text));
  } catch { /* fall through */ }
  return Promise.resolve(legacyCopy(text));
}
function legacyCopy(text) {
  try {
    const ta = h('textarea', { value: text, readOnly: true, style: { position: 'fixed', insetBlockStart: '0', opacity: '0' } });
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch { return false; }
}

const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const scrollToEl = (el, instant = false) => el && el.scrollIntoView({ behavior: instant || reduceMotion() ? 'auto' : 'smooth', block: 'start' });

function settingsCard(id, props) {
  const el = card({ ...props, cls: ['settings-card', props.cls] });
  el.id = `settings-${id}`;
  el.dataset.section = id;
  return el;
}

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

/** Preview of the chosen digits: an amount with piasters and today's date (a date, so the year is never grouped).
 *  Two unbreakable halves, so a narrow screen wraps at the bullet instead of leaving the year alone on a line. */
function digitSample(digits, today) {
  const sym = currencySymbol();
  return [
    h('span.settings-sample-part', `${formatMoney(123456789, { digits, currency: false, decimals: 'auto' })} ${sym}`),
    '  •  ',
    h('span.settings-sample-part', formatDate(today, { style: 'long', digits })),
  ];
}

function appearanceCard(ctx) {
  const s = ctx.state.settings;
  const sample = h('div.settings-sample', { dataset: { testid: 'digits-sample' } }, digitSample(s.digits, ctx.today));
  const theme = segmented({
    name: 'theme', value: s.theme,
    options: [{ value: 'auto', label: 'تلقائي' }, { value: 'light', label: 'فاتح', icon: 'sun' }, { value: 'dark', label: 'داكن', icon: 'moon' }],
    onChange: (v) => save(ctx, { theme: v }),
  });
  const digits = segmented({
    name: 'digits', value: s.digits,
    options: [{ value: 'latn', label: '1234 (إنجليزية)' }, { value: 'arab', label: '١٢٣٤ (عربية)' }],
    onChange: (v) => { sample.replaceChildren(...digitSample(v, ctx.today)); save(ctx, { digits: v }); },
  });
  return settingsCard('appearance', {
    title: 'المظهر', subtitle: 'شكل التطبيق والأرقام', icon: 'sun',
    children: h('div.form',
      field({ label: 'السمة', name: 'theme', control: theme, hint: '"تلقائي" بيمشي مع إعدادات جهازك.' }),
      field({ label: 'شكل الأرقام', name: 'digits', control: digits, hint: 'بيتغيّر في التطبيق كله فورًا.' }),
      sample,
      field({
        name: 'hideAmounts', hint: 'بيغبّش كل المبالغ، مفيد لو حد جنبك. نفس زر العين فوق.',
        control: toggle({ name: 'hideAmounts', checked: s.hideAmounts, label: 'إخفاء المبالغ', onChange: (v) => save(ctx, { hideAmounts: v }) }),
      })),
  });
}

// ---------------------------------------------------------------------------
// Income, expenses and liquidity
// ---------------------------------------------------------------------------

function incomeCard(ctx) {
  const s = ctx.state.settings;
  const window = select({
    name: 'avgMonthsWindow', value: String(s.avgMonthsWindow),
    options: [1, 2, 3, 6, 12].map((n) => ({ value: String(n), label: n === 1 ? 'آخر شهر' : n === 2 ? 'آخر شهرين' : `آخر ${digitize(String(n))} شهور` })),
    onChange: (v) => save(ctx, { avgMonthsWindow: Number(v) }),
  });
  return settingsCard('income', {
    title: 'الدخل والمصروفات', subtitle: 'بنستخدمها لحساب السيولة اللي تكفيك', icon: 'wallet',
    children: h('div.form',
      h('div.form-row',
        amountField(ctx, { key: 'estimatedMonthlyIncome', label: 'دخلك الشهري التقريبي', hint: 'لو سبته صفر هنحسب من معاملاتك.' }),
        amountField(ctx, { key: 'estimatedMonthlyExpenses', label: 'مصروفك الشهري التقريبي', hint: 'بنستخدمه لحد ما يتجمّع لك تاريخ كفاية.' })),
      field({ label: 'متوسط المصروفات بنحسبه من', name: 'avgMonthsWindow', control: window, hint: 'كل ما زادت المدة كل ما كان المتوسط أهدى.' }),
      numField(ctx, { key: 'payday', label: 'يوم نزول الراتب', unit: 'يوم', hint: `من ${digitize('1')} لـ ${digitize('31')}. اكتب ${digitize('0')} لو مفيش يوم ثابت.` })),
  });
}

function liquidityCard(ctx) {
  return settingsCard('liquidity', {
    title: 'السيولة', subtitle: 'كام تسيب جنبك قبل ما تستثمر الباقي', icon: 'shield',
    children: h('div.form',
      h('div.form-row',
        numField(ctx, { key: 'operatingBufferPct', label: 'هامش سيولة التشغيل', unit: '%', hint: 'زيادة فوق مصاريف الدورة الحالية للأمان.' }),
        numField(ctx, { key: 'minOperatingPct', label: 'أقل سيولة تشغيل', unit: '%', hint: 'نسبة من مصروف الشهر مبنزلش تحتها أبدًا.' })),
      h('div.form-row',
        numField(ctx, { key: 'emergencyMonths', label: 'صندوق الطوارئ', unit: 'شهر', hint: `عدد شهور المصاريف اللي تحتفظ بيها (${digitize('0')} إلى ${digitize('24')}).` }),
        numField(ctx, { key: 'savingsTargetPct', label: 'هدف الادخار', unit: '%', hint: 'نسبة من دخلك تحب تدخرها كل شهر.' }))),
  });
}

// ---------------------------------------------------------------------------
// Investing
// ---------------------------------------------------------------------------

function openRiskQuiz(ctx) {
  const prev = ctx.state.settings.riskAnswers || {};
  const controls = RISK_QUESTIONS.map((q) => chips({
    name: q.id, value: prev[q.id] !== undefined && prev[q.id] !== null ? String(prev[q.id]) : '', cls: 'settings-quiz-options',
    options: q.options.map((o, i) => ({ value: String(i), label: o.label })),
  }));
  const form = h('form.form.settings-quiz', {
    noValidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      const answers = {};
      const errors = {};
      RISK_QUESTIONS.forEach((q, i) => {
        const v = controls[i].value;
        if (v === '') errors[q.id] = 'اختار إجابة'; else answers[q.id] = Number(v);
      });
      if (Object.keys(errors).length) { setErrors(form, errors); return; }
      const r = scoreRisk(answers);
      if (!r.complete) { ctx.toast('جاوب على كل الأسئلة الأول', { type: 'warning' }); return; }
      if (save(ctx, { riskProfile: r.profile, riskAnswers: answers }, null, { silent: true })) {
        modal.close(true);
        ctx.toast(`مستواك: ${RISK_PROFILES[r.profile].label}. اتحفظ`, { type: 'success' });
      }
    },
  },
  h('p.muted', 'خمس أسئلة سريعة تحدد مستوى المخاطرة اللي يناسبك. مفيش إجابة صح أو غلط.'),
  RISK_QUESTIONS.map((q, i) => field({ label: `${digitize(String(i + 1))}. ${q.text}`, name: q.id, control: controls[i] })),
  formActions({ submitLabel: 'احسب مستواي', onCancel: () => modal.close() }));
  const modal = openModal({ title: 'تقييم مستوى المخاطرة', body: form, size: 'md' });
  return modal;
}

function riskBlock(ctx) {
  const s = ctx.state.settings;
  const sc = s.riskAnswers ? scoreRisk(s.riskAnswers) : null;
  return h('div.settings-block',
    h('h3.settings-h4', 'مستوى المخاطرة'),
    optionCards({
      name: 'riskProfile', value: s.riskProfile,
      options: Object.entries(RISK_PROFILES).map(([value, p]) => ({ value, label: p.label, note: p.desc })),
      onChange: (v) => save(ctx, { riskProfile: v }),
    }),
    h('div.row',
      button(`${sc && sc.complete ? 'أعد التقييم' : 'قيّم مستواي'} (${digitize(String(RISK_QUESTIONS.length))} أسئلة)`, { variant: 'soft', size: 'sm', icon: 'target', onClick: () => openRiskQuiz(ctx) }),
      sc && sc.complete ? h('span.muted.small', `آخر تقييم: ${digitize(String(sc.score))} من ${digitize(String(sc.maxScore))} نقطة`) : null));
}

/**
 * The visible name of an asset class as the <label> of its row's input, so screen readers say "ذهب" and not just
 * "edit text" (the unit stays the input's description; the emoji is decoration and is hidden from them).
 */
function classLabel(c, inputEl) {
  if (!inputEl.id) inputEl.id = domId('set');
  return h('label.settings-alloc-label', { htmlFor: inputEl.id },
    h('span.emoji', { attrs: { 'aria-hidden': 'true' } }, c.icon), ' ', c.short || c.label);
}

function allocationBlock(ctx) {
  const vs = ctx.viewState;
  const s = ctx.state.settings;
  const target = targetAllocation(s);
  const custom = !!s.customAllocation;
  const classes = COMPLIANT;

  if (vs.alloc) {
    const values = vs.alloc;
    const totalEl = h('div.settings-total', { role: 'status' });
    const saveBtn = button('حفظ التوزيع', { variant: 'primary', size: 'sm', type: 'button' });
    const refresh = () => {
      const total = Object.values(values).reduce((a, v) => a + (Number(v) || 0), 0);
      const ok = Math.abs(total - 100) < 0.005;
      totalEl.className = `settings-total ${ok ? 'is-ok' : 'is-bad'}`;
      totalEl.textContent = ok ? `المجموع ${pct(total, 0)} ✓` : `المجموع ${pct(total, 2)} (لازم يبقى 100%)`;
      saveBtn.disabled = !ok;
    };
    const rows = classes.map(([key, c]) => {
      const control = quantityInput({
        name: `alloc_${key}`, value: values[key] === '' || values[key] === undefined ? 0 : Number(values[key]), unit: '%', allowZero: true,
        onChange: (v) => { values[key] = v === null ? 0 : v; refresh(); },
      });
      control.input.name = `alloc_${key}`;
      control.input.setAttribute('data-focus-key', `alloc-${key}`);
      return h('div.settings-alloc-row', classLabel(c, control.input), control);
    });
    saveBtn.addEventListener('click', () => {
      const out = {};
      for (const [k, v] of Object.entries(values)) if (Number(v) > 0) out[k] = Number(v);
      if (save(ctx, { customAllocation: out })) { vs.alloc = null; ctx.rerender(); }
    });
    refresh();
    return h('div.settings-block', h('h3.settings-h4', 'توزيع مخصص'),
      h('p.muted.small', 'وزّع 100% على الأنواع الحلال اللي تحبها. التوزيع ده بيحل محل التوزيع الجاهز لمستواك.'),
      h('div.settings-alloc', { role: 'group', ariaLabel: 'نسبة كل نوع في التوزيع المخصص' }, rows), totalEl,
      h('div.row', saveBtn, button('إلغاء', { variant: 'secondary', size: 'sm', onClick: () => { vs.alloc = null; ctx.rerender(); } })));
  }

  const entries = Object.entries(target).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  return h('div.settings-block',
    h('div.row.row-between', h('h3.settings-h4', 'التوزيع المستهدف للاستثمار طويل الأجل'),
      badge(custom ? 'توزيع مخصص' : `جاهز: ${RISK_PROFILES[s.riskProfile] ? RISK_PROFILES[s.riskProfile].label : ''}`, custom ? 'gold' : 'primary')),
    h('div.settings-alloc-view', entries.map(([k, v]) => h('div.settings-alloc-line',
      h('span', h('span.emoji', ASSET_CLASSES[k] ? ASSET_CLASSES[k].icon : '•'), ' ', ASSET_CLASSES[k] ? (ASSET_CLASSES[k].short || ASSET_CLASSES[k].label) : k),
      h('strong', pct(v, 0))))),
    h('div.row',
      button(custom ? 'عدّل التوزيع المخصص' : 'خصّص التوزيع', {
        variant: 'soft', size: 'sm', icon: 'edit',
        onClick: () => { vs.alloc = Object.fromEntries(classes.map(([k]) => [k, target[k] || 0])); ctx.rerender(); },
      }),
      custom ? button('رجّع التوزيع الجاهز', { variant: 'ghost', size: 'sm', onClick: () => save(ctx, { customAllocation: null }) }) : null));
}

function returnsBlock(ctx) {
  const s = ctx.state.settings;
  // a class with no return of its own (foreign currency) has nothing to set: its expected return is fixed at 0
  const rows = COMPLIANT.filter(([, c]) => !c.fixedReturn).map(([key, c]) => {
    const current = s.expectedReturns && Number.isFinite(s.expectedReturns[key]) ? s.expectedReturns[key] : c.expectedReturn;
    const control = quantityInput({ name: `ret_${key}`, value: current, unit: '% سنويًا', allowZero: true });
    const f = field({ name: `ret_${key}`, control });
    wireInput(control, `ret_${key}`, () => {
      const raw = control.input.value.trim();
      const v = raw === '' ? null : control.getValue();
      if (v === null) { showFieldError(f, MSG_BAD_NUMBER); return; }
      if (v === current) { showFieldError(f, ''); return; }
      save(ctx, { expectedReturns: { [key]: v } }, f);
    });
    return h('div.settings-return-row', classLabel(c, control.input), f);
  });
  return details({
    summary: 'العائد المتوقع لكل نوع استثمار',
    children: h('div.stack-sm',
      h('p.muted.small', 'كل الأرقام دي متوقعة مش مضمونة، بنستخدمها بس لتقدير أرباحك المحتملة. غيّرها لو عندك معلومات أدق.'),
      h('div.settings-returns', { role: 'group', ariaLabel: 'العائد المتوقع سنويًا لكل نوع' }, rows),
      button('رجّع العوائد الافتراضية', {
        variant: 'ghost', size: 'sm', icon: 'refresh',
        onClick: () => save(ctx, { expectedReturns: { ...DEFAULT_EXPECTED_RETURNS } }),
      })),
  });
}

function investingCard(ctx) {
  return settingsCard('investing', {
    title: 'الاستثمار', subtitle: 'بنقترح الحلال بس: عوائد متوقعة مش مضمونة', icon: 'chart',
    children: h('div.form',
      riskBlock(ctx), allocationBlock(ctx), returnsBlock(ctx),
      h('div.form-row',
        numField(ctx, { key: 'inflationPct', label: 'التضخم المتوقع', unit: '% سنويًا', hint: 'بنحسب بيه خسارة الفلوس المركونة.' }),
        amountField(ctx, { key: 'minActionAmount', label: 'أقل مبلغ يستاهل خطوة', hint: 'مفيش اقتراح تحت المبلغ ده.' })),
      amountField(ctx, { key: 'roundingStep', label: 'خطوة التقريب', hint: 'مبالغ خطة التوزيع بتتقرّب لأقل مضاعف للرقم ده.', minOne: true })),
  });
}

// ---------------------------------------------------------------------------
// Zakat and metal prices
// ---------------------------------------------------------------------------

function zakatCard(ctx) {
  const s = ctx.state.settings;
  const hawl = hawlInfo(ctx.state, ctx.today);
  const hawlControl = dateInput({ name: 'hawlStartDate', value: s.hawlStartDate || '' });
  // Mizan's rule (zakat/closeHawl in the reducer): the next hawl starts on the day the previous one completed, never
  // on the day its zakat was paid.
  const hawlField = field({ label: 'بداية الحول', name: 'hawlStartDate', control: hawlControl, hint: 'التاريخ اللي بلغت فيه فلوسك النصاب لأول مرة، أو تاريخ تمام آخر حول زكّيت عنه (مش اليوم اللي دفعت فيه).' });
  hawlControl.input.name = 'hawlStartDate';
  hawlControl.input.setAttribute('data-focus-key', 'set-hawlStartDate');
  hawlControl.input.addEventListener('change', () => {
    const v = hawlControl.value || null;
    if (v === (s.hawlStartDate || null)) return;
    save(ctx, { hawlStartDate: v }, hawlField);
  });
  // Each jewelry note names who holds its view as Dar al-Ifta fatwa 8848 names them (ZAKAT_JEWELRY_CLAIMS), so the
  // field links that fatwa under its hint (SPEC §15.0). The links stay outside the option buttons.
  const jewelryField = field({
    label: 'الحُلي المستعمل (الذهب اللي بتلبسه)', name: 'zakatJewelry', hint: 'اختلاف فقهي معتبر. اختار الرأي اللي بتتبعه أو اللي أفتاك بيه عالم تثق فيه.',
    control: optionCards({
      name: 'zakatJewelry', value: s.zakatJewelry, onChange: (v) => save(ctx, { zakatJewelry: v }),
      options: Object.entries(ZAKAT_JEWELRY_OPTIONS).map(([value, o]) => ({ value, label: o.label, note: o.note })),
    }),
  });
  const jewelrySources = sourceLinks(sourcesFor(sourceIdsForClaims(ZAKAT_JEWELRY_CLAIMS)), { compact: true });
  if (jewelrySources) jewelryField.insertBefore(jewelrySources, jewelryField.querySelector('.field-error'));
  return settingsCard('zakat', {
    title: 'الزكاة', subtitle: 'اختياراتك الفقهية بنحسب على أساسها', icon: 'coins',
    children: h('div.form',
      // No verified page states which basis scholars or fatwa bodies favour (src/core/sources.js), so the notes give
      // only what each choice does and the hint says that scholars differ (SPEC §15.2).
      field({
        label: 'النصاب بيتحسب على', name: 'nisabBasis', hint: 'العلماء مختلفين في الاختيار ده. اختار اللي بتتبعه أو اللي أفتاك بيه عالم تثق فيه.',
        control: optionCards({
          name: 'nisabBasis', value: s.nisabBasis, onChange: (v) => save(ctx, { nisabBasis: v }),
          options: [
            { value: 'gold', label: digitize(`الذهب (${NISAB_GOLD_GRAMS} جرام عيار ${nisabGoldKarat(s)})`), note: 'النصاب أعلى، فالزكاة بتجب على ناس أقل.' },
            { value: 'silver', label: `الفضة (${digitize(String(NISAB_SILVER_GRAMS))} جرام)`, note: 'النصاب أقل، فالزكاة بتجب على ناس أكتر.' },
          ],
        }),
      }),
      karatField(ctx),
      field({
        label: 'تقويم الحول', name: 'zakatCalendar',
        control: optionCards({
          name: 'zakatCalendar', value: s.zakatCalendar, onChange: (v) => save(ctx, { zakatCalendar: v }),
          options: [
            { value: 'hijri', label: `السنة الهجرية — ${pct(ZAKAT_RATE_HIJRI, 1)}`, note: 'الأصل الشرعي: الحول بالشهور القمرية.' },
            { value: 'gregorian', label: `السنة الميلادية — ${pct(ZAKAT_RATE_GREGORIAN, 3)}`, note: `لو حولك بالميلادي بنزوّد النسبة عشان تغطي فرق الأيام (حوالي ${digitize('11')} يوم في السنة).` },
          ],
        }),
      }),
      jewelryField,
      field({
        name: 'zakatDeductDebts', hint: 'بنخصم الأقساط والديون اللي هتسددها خلال سنة من الوعاء الزكوي.',
        control: toggle({ name: 'zakatDeductDebts', checked: s.zakatDeductDebts, label: 'اخصم الديون المستحقة خلال سنة', onChange: (v) => save(ctx, { zakatDeductDebts: v }) }),
      }),
      hawlField,
      hawl.dueDate ? h('p.settings-hawl', icon_calendar(), h('span', `ينتهي الحول في ${date(hawl.dueDate, 'long')} (${hawl.dueDateHijri} هجريًا)${hawl.daysLeft > 0 ? ` — ${relative(hawl.dueDate, ctx.today)}` : ' — الزكاة مستحقة'}`)) : null,
      // AAOIFI SS 21 (claim sharia:aaoifi-ss21-purification) is silent on capital gains and no page states a
      // position on them, so none is named (SPEC §15.0, the sharia-purify tip says the same).
      field({
        name: 'purifyCapitalGains', hint: `المعيار الشرعي لأيوفي رقم ${digitize('21')} ما اتكلمش عن الأرباح الرأسمالية، وتطهيرها اختيارك، ولو محتار اسأل عالم تثق فيه.`,
        control: toggle({ name: 'purifyCapitalGains', checked: s.purifyCapitalGains, label: 'طهّر أرباح البيع (الأرباح الرأسمالية) كمان', onChange: (v) => save(ctx, { purifyCapitalGains: v }) }),
      })),
  });
}

/**
 * The karat of the gold nisab (settings.nisabGoldKarat), shown with the gold basis only (silver does not use it).
 * 21 is Dar al-Ifta's figure: its note names Dar al-Ifta and the field links fatwas 8087 and 8848 under its hint
 * (ZAKAT_NISAB_CLAIMS); 24 (85 g of pure gold) is an option no verified page states: its note says only that scholars
 * differ on the karat and names no one (SPEC §11, §15.0). With karat 21 and no 21K price saved, a hint sends the user
 * to the metal prices (nisabInfo then prices the 21K gram from the 24K one, or the nisab has no price at all).
 */
function karatField(ctx) {
  const s = ctx.state.settings;
  const nisab = nisabInfo(s, ctx.today);
  if (nisab.basis !== 'gold') return null;
  const el = field({
    label: 'عيار نصاب الذهب', name: 'nisabGoldKarat',
    hint: digitize(`النصاب قيمة ${NISAB_GOLD_GRAMS} جرام ذهب من العيار اللي تختاره، بسعر الجرام من غير مصنعية.`),
    control: optionCards({
      name: 'nisabGoldKarat', value: nisab.karat, onChange: (v) => save(ctx, { nisabGoldKarat: v }),
      options: NISAB_GOLD_KARATS.map((k) => ({
        value: k,
        label: digitize(`${NISAB_GOLD_GRAMS} جرام ${NISAB_GOLD_KARAT_OPTIONS[k].label}`),
        note: digitize(NISAB_GOLD_KARAT_OPTIONS[k].note),
      })),
    }),
  });
  const before = el.querySelector('.field-error');
  const sources = sourceLinks(sourcesFor(NISAB_GOLD_KARAT_OPTIONS[21].sourceIds), { compact: true, label: digitize('مصادر عيار 21:') });
  if (sources) el.insertBefore(sources, before);
  if (nisab.karat === 21 && !(s.metalPrices?.gold21 > 0)) {
    el.insertBefore(h('div.settings-karat-missing',
      h('p.field-hint', digitize(nisab.fromGold24
        ? 'سعر جرام الذهب عيار 21 مش متسجل، فبنحسبه دلوقتي من سعر عيار 24 (× 21 ÷ 24). سجّل سعر عيار 21 من غير مصنعية في أسعار المعادن عشان النصاب يبقى بسعر السوق.'
        : 'سعر جرام الذهب عيار 21 مش متسجل، فالنصاب مش متحسب. سجّله من غير مصنعية في أسعار المعادن.')),
      button(digitize('سجّل سعر عيار 21'), { variant: 'soft', size: 'sm', onClick: () => openMetalPricesForm(ctx) })), before);
  }
  return el;
}

function icon_calendar() { return h('span.settings-hawl-icon', { attrs: { 'aria-hidden': 'true' } }, '📅'); }

function metalsCard(ctx) {
  const s = ctx.state.settings;
  const cur = isCurrencyCode(s.metalPricesCurrency) ? s.metalPricesCurrency : 'EGP';
  const prices = s.metalPrices || {};
  const rows = [['gold24', `ذهب عيار ${digitize('24')}`], ['gold21', `ذهب عيار ${digitize('21')}`], ['gold18', `ذهب عيار ${digitize('18')}`], ['silver', 'فضة']];
  const any = rows.some(([k]) => prices[k] > 0);
  return settingsCard('metals', {
    title: 'أسعار المعادن', subtitle: `سعر الجرام بـ${currencyName(cur)}`, icon: 'coins',
    children: [
      any ? h('div.settings-metals', rows.map(([k, label]) => kv(label, prices[k] > 0 ? money(prices[k], { currency: cur }) : 'مش محدد')))
        : h('p.muted', 'لسه مدخلتش أسعار الذهب والفضة. محتاجها عشان نحسب النصاب وقيمة مدخراتك من الذهب.'),
      s.metalPricesUpdatedAt ? h('p.muted.small', `آخر تحديث: ${date(s.metalPricesUpdatedAt, 'long')} (${relative(s.metalPricesUpdatedAt, ctx.today)})`) : null,
      button(`تحديث أسعار الذهب والفضة (${currencyName(cur)})`, { variant: 'soft', icon: 'edit', onClick: () => openMetalPricesForm(ctx) }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Currencies and exchange rates
// ---------------------------------------------------------------------------

/**
 * A rate in the app's number style, as the accounts, dashboard, onboarding and transfer screens show it ("14.5",
 * "١٤٫٥" with Arabic digits), with up to 4 decimals here so the saved value shows exactly.
 */
const fmtRate = (r) => num(r, 4);

function parseRate(raw) {
  const n = Number(normalizeDigits(raw));
  return Number.isFinite(n) && n > 0 && n < 1000000 ? n : null;
}

function fxRow(ctx, row) {
  const info = CURRENCIES[row.code];
  const s = ctx.state.settings;
  const rateInput = input({ name: `fxRate_${row.code}`, inputMode: 'decimal', dir: 'ltr', placeholder: fmtRate(row.rate), autocomplete: 'off', class: 'settings-rate-input', dataset: { focusKey: `fx-rate-${row.code}` } });
  rateInput.setAttribute('data-focus-key', `fx-rate-${row.code}`);
  const dateCtl = dateInput({ name: `fxDate_${row.code}`, value: ctx.today });
  const f = field({ label: `سعر ${info.short} الجديد (بالجنيه)`, name: `fxRate_${row.code}`, control: rateInput, hint: `اكتب كام جنيه في ${info.short} واحد.` });
  const fDate = field({ label: 'بتاريخ', name: `fxDate_${row.code}`, control: dateCtl });
  const submit = () => {
    const v = parseRate(rateInput.value);
    if (v === null) { showFieldError(f, 'اكتب سعرًا صحيحًا أكبر من صفر'); return; }
    if (!dateCtl.value) { showFieldError(fDate, 'اختار التاريخ'); return; }
    const res = ctx.dispatch({ type: 'fx/setRate', currency: row.code, rate: v, date: dateCtl.value });
    if (!res.ok) {
      if (res.field === 'date') showFieldError(fDate, res.error); else showFieldError(f, res.error);
      return;
    }
    showFieldError(f, '');
    ctx.toast('اتحفظ سعر الصرف', { type: 'success', duration: 1800 });
  };
  const history = (s.fxRates || []).filter((e) => e.currency === row.code).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 12);
  return h('div.settings-fx', { dataset: { currency: row.code } },
    h('div.row.row-between',
      h('h3.settings-h4', `${info.name} (${info.symbol})`),
      row.missing || row.estimated ? badge('سعر تقريبي', 'warning') : row.stale ? badge(`قديم: من ${digitize(String(row.ageDays))} يوم`, 'warning') : badge('محدَّث', 'success')),
    h('div.settings-fx-rates',
      h('div.settings-fx-line', { dataset: { testid: `fx-forward-${row.code}` } }, `${num(1, 0)} ${info.short} = ${fmtRate(row.rate)} ${CURRENCIES.EGP.short}`),
      row.rate > 0 ? h('div.settings-fx-line.muted', `${num(1, 0)} ${CURRENCIES.EGP.short} = ${fmtRate(1 / row.rate)} ${info.short}`) : null),
    row.estimated || row.missing
      ? h('p.settings-fx-note', 'لسه محدّدتش سعر. بنستخدم سعر تقريبي لحد ما تحدد سعرك، وكده الأرقام ممكن تفرق شوية.')
      : h('p.muted.small', `آخر سعر محفوظ بتاريخ ${date(row.date, 'long')} (${relative(row.date, ctx.today)})${row.stale ? `. عدّى عليه أكتر من ${digitize(String(FX_STALE_DAYS))} يوم، حدّثه.` : ''}`),
    h('div.form-row', f, fDate),
    button('حفظ السعر', { variant: 'primary', size: 'sm', onClick: submit }),
    history.length ? details({
      summary: `سجل الأسعار (${digitize(String(history.length))})`,
      children: h('div.list', history.map((e) => h('div.settings-fx-hist', { dataset: { date: e.date } },
        h('span', date(e.date, 'short')),
        h('strong', `${fmtRate(e.rate)} ${CURRENCIES.EGP.short}`),
        iconButton('trash', {
          label: `احذف سعر ${date(e.date, 'short')}`, variant: 'danger',
          onClick: () => {
            const res = ctx.dispatch({ type: 'fx/deleteRate', currency: row.code, date: e.date });
            if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
            ctx.toast('اتحذف السعر', { action: undoAction(ctx.store) }); // right after the dispatch it undoes
          },
        })))),
    }) : null);
}

function currenciesCard(ctx) {
  const s = ctx.state.settings;
  const base = baseOf(s);
  let status;
  try { status = ctx.d.fx || fxStatus(ctx.state, ctx.today); } catch { status = fxStatus(ctx.state, ctx.today); }
  let rows = (status.rates || []).filter((r) => r.inUse || r.code === 'SAR');
  if (!rows.some((r) => r.code === 'SAR')) {
    const r = rateFor(s, 'SAR');
    rows = [...rows, { code: 'SAR', rate: r.rate, date: r.date, estimated: r.estimated, ageDays: 0, inUse: false, missing: r.estimated, stale: false }];
  }
  const baseSelect = currencySelect({
    name: 'baseCurrency', value: base,
    onChange: async (code) => {
      if (code === base) return;
      const ok = await ctx.confirm({
        title: 'تغيير العملة الأساسية',
        message: `هنحسب المجاميع والتقارير بـ${currencyName(code)}. الميزانيات والتقديرات (الدخل والمصروف الشهري وأقل مبلغ للتوزيع) هتتحوّل بسعر الصرف الحالي. أرصدتك ومعاملاتك بتفضل بعملتها الأصلية من غير تغيير.`,
        confirmLabel: 'غيّر العملة',
      });
      if (!ok) { baseSelect.value = base; return; }
      const res = ctx.dispatch({ type: 'settings/setBaseCurrency', currency: code });
      if (!res.ok) { baseSelect.value = base; ctx.toast(res.error, { type: 'danger' }); return; }
      ctx.toast(`العملة الأساسية بقت ${currencyName(code)}`, { type: 'success', action: undoAction(ctx.store) });
    },
  });
  return settingsCard('fx', {
    title: 'العملات وأسعار الصرف', subtitle: 'الجنيه والريال: كل مبلغ بعملته، والمجاميع بعملة واحدة', icon: 'coins',
    children: h('div.form',
      field({ label: 'العملة الأساسية (للمجاميع والتقارير)', name: 'baseCurrency', control: baseSelect, hint: 'كل الأرقام الإجمالية بتظهر بالعملة دي. الحسابات نفسها بتفضل بعملتها.' }),
      h('p.muted.small', 'ميزان بيشتغل من غير نت، فسعر الصرف بتكتبه بنفسك. حدّثه كل ما تحوّل فلوس أو كل أسبوعين.'),
      rows.map((r) => fxRow(ctx, r))),
  });
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

function categoriesCard(ctx) {
  const vs = ctx.viewState;
  const kind = vs.setCatKind === 'income' ? 'income' : 'expense';
  const { state } = ctx;
  const counts = new Map();
  for (const t of state.transactions) if (t.categoryId) counts.set(t.categoryId, (counts.get(t.categoryId) || 0) + 1);
  const list = state.categories.filter((c) => c.kind === kind).sort((a, b) => Number(a.archived) - Number(b.archived));
  const nameOf = (id) => (state.categories.find((c) => c.id === id) || {}).name || 'أخرى';

  const askDelete = async (c) => {
    const used = counts.get(c.id) || 0;
    const fb = nameOf(FALLBACK_CATEGORY[c.kind]);
    const ok = await ctx.confirm({
      title: 'حذف التصنيف', danger: true, confirmLabel: 'احذف',
      message: used
        ? `هنحذف «${c.name}». المعاملات اللي عليه (${digitize(String(used))}) هتتنقل لتصنيف «${fb}»، وأي ميزانية مرتبطة بيه هتتشال.`
        : `هنحذف «${c.name}». مفيش معاملات عليه.`,
    });
    if (!ok) return;
    const res = ctx.dispatch({ type: 'category/delete', id: c.id });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    ctx.toast('اتحذف', { action: undoAction(ctx.store) });
  };

  const row = (c) => {
    const used = counts.get(c.id) || 0;
    const badges = [];
    if (c.essential) badges.push(badge('أساسي', 'primary'));
    if (c.dispose) badges.push(badge('للتخلص منه', 'danger'));
    if (c.system) badges.push(badge('من التطبيق', 'neutral'));
    if (c.archived) badges.push(badge('مؤرشف', 'warning'));
    return listItem({
      icon: c.icon, iconBg: `color-mix(in srgb, ${c.color} 18%, transparent)`,
      title: c.name, badges, cls: c.archived ? 'is-archived' : '',
      subtitle: used ? countText(used, TX_FORMS) : 'مفيش معاملات',
      trailing: h('div.settings-actions',
        iconButton('edit', { label: `تعديل ${c.name}`, onClick: () => openCategoryForm(ctx, { category: c }) }),
        iconButton(c.archived ? 'refresh' : 'layers', {
          label: c.archived ? `استرجاع ${c.name}` : `أرشفة ${c.name}`,
          onClick: () => {
            const res = ctx.dispatch({ type: 'category/update', id: c.id, patch: { archived: !c.archived } });
            if (!res.ok) ctx.toast(res.error, { type: 'danger' });
            else ctx.toast(c.archived ? 'اتسترجع التصنيف' : 'اتأرشف: مبقاش بيظهر في الاختيارات', { type: 'success' });
          },
        }),
        c.system ? null : iconButton('trash', { label: `حذف ${c.name}`, variant: 'danger', onClick: () => askDelete(c) })),
    });
  };

  // The list of the selected kind is the tab panel: tabs() gives it role="tabpanel", labels it with the selected tab
  // and points that tab's aria-controls at it.
  const panel = h('div.settings-cat-panel', { dataset: { kind } },
    list.length ? h('div.list.settings-list', paged(ctx, `cat-${kind}`, list, row))
      : emptyState({ icon: 'layers', title: 'مفيش تصنيفات هنا', message: 'ضيف تصنيف جديد وابدأ استخدمه في معاملاتك.', action: { label: 'تصنيف جديد', icon: 'plus', onClick: () => openCategoryForm(ctx, { kind }) } }));
  const tabsEl = tabs({
    items: [{ id: 'expense', label: 'المصروفات' }, { id: 'income', label: 'الدخل' }], active: kind,
    label: 'نوع التصنيفات', panel,
    onChange: (id) => { vs.setCatKind = id; ctx.rerender(); },
  });
  return settingsCard('categories', {
    title: 'التصنيفات', subtitle: 'رتّب معاملاتك بالطريقة اللي تريّحك', icon: 'layers',
    actions: button('تصنيف جديد', { variant: 'soft', size: 'sm', icon: 'plus', onClick: () => openCategoryForm(ctx, { kind }) }),
    children: [tabsEl, panel],
  });
}

// ---------------------------------------------------------------------------
// Recurring transactions
// ---------------------------------------------------------------------------

function frequencyText(rule) {
  const n = Number(rule.interval) || 1;
  const f = rule.frequency;
  if (n === 1) return f === 'weekly' ? 'أسبوعيًا' : f === 'yearly' ? 'سنويًا' : 'شهريًا';
  const unit = f === 'weekly' ? (n === 2 ? 'أسبوعين' : `${digitize(String(n))} أسابيع`)
    : f === 'yearly' ? (n === 2 ? 'سنتين' : `${digitize(String(n))} سنين`)
      : (n === 2 ? 'شهرين' : `${digitize(String(n))} شهور`);
  return `كل ${unit}`;
}

function recurringCard(ctx) {
  const { state, today } = ctx;
  const base = baseOf(state.settings);
  const accounts = new Map(state.accounts.map((a) => [a.id, a]));
  const sorted = [...state.recurring].sort((a, b) => Number(b.active !== false) - Number(a.active !== false) || (a.nextDate < b.nextDate ? -1 : 1));

  const post = (rule) => {
    const when = rule.nextDate <= today ? rule.nextDate : today;
    const res = ctx.dispatch({ type: 'recurring/post', id: rule.id, date: when });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger', duration: 6000 }); return; }
    ctx.toast('اتسجّلت المعاملة', { type: 'success', action: undoAction(ctx.store) });
  };
  const skip = (rule) => {
    const res = ctx.dispatch({ type: 'recurring/skip', id: rule.id });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    ctx.toast('اتخطّينا الميعاد ده', { action: undoAction(ctx.store) });
  };
  const toggleActive = (rule) => {
    const res = ctx.dispatch({ type: 'recurring/update', id: rule.id, patch: { active: rule.active === false } });
    if (!res.ok) ctx.toast(res.error, { type: 'danger' });
    else ctx.toast(rule.active === false ? 'اشتغلت تاني' : 'اتوقفت مؤقتًا', { type: 'success' });
  };
  const remove = async (rule) => {
    const ok = await ctx.confirm({ title: 'حذف المعاملة المتكررة', message: `هنحذف «${rule.name}». المعاملات اللي اتسجلت منها قبل كده هتفضل زي ما هي.`, danger: true, confirmLabel: 'احذف' });
    if (!ok) return;
    const res = ctx.dispatch({ type: 'recurring/delete', id: rule.id });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    ctx.toast('اتحذفت', { action: undoAction(ctx.store) });
  };

  const row = (rule) => {
    const t = rule.template;
    const acc = accounts.get(t.accountId);
    const cur = acc && isCurrencyCode(acc.currency) ? acc.currency : base;
    const active = rule.active !== false;
    const due = active && rule.nextDate <= today;
    const tx = TX_TYPES[t.type] || {};
    return h('div.settings-rule', { class: [active ? '' : 'is-paused', due ? 'is-due' : ''], dataset: { rule: rule.id } },
      h('div.settings-rule-head',
        h('span.list-icon', tx.icon || '🔁'),
        h('div.list-main',
          h('div.list-title', rule.name),
          h('div.list-sub', `${tx.label || ''} • ${frequencyText(rule)}${acc ? ` • ${acc.name}` : ''}`),
          h('div.list-badges.settings-rule-badges',
            due ? badge('مستحقة', 'warning') : null, active ? null : badge('متوقفة', 'neutral'), rule.autoPost ? badge('تسجيل تلقائي', 'info') : null)),
        h('div.list-trailing', h('div.list-amount', amountText(t.amount, { tone: 'neutral', currency: cur })))),
      h('div.settings-rule-next', active
        ? [h('span.muted', 'الميعاد الجاي: '), h('strong', date(rule.nextDate, 'long')), h('span.muted', ` (${relative(rule.nextDate, today)})`)]
        : h('span.muted', 'متوقفة: مش بتتسجّل ولا بتتحسب في المستحقات'),
      rule.endDate ? h('span.muted.small', ` — تنتهي ${date(rule.endDate, 'short')}`) : null),
      h('div.settings-rule-actions',
        active ? button('سجّل الآن', { variant: due ? 'primary' : 'soft', size: 'sm', icon: 'check', onClick: () => post(rule) }) : null,
        active ? button('تخطّي', { variant: 'secondary', size: 'sm', onClick: () => skip(rule) }) : null,
        button(active ? 'إيقاف' : 'تشغيل', { variant: 'secondary', size: 'sm', onClick: () => toggleActive(rule) }),
        iconButton('edit', { label: `تعديل ${rule.name}`, onClick: () => openRecurringForm(ctx, { rule }) }),
        iconButton('trash', { label: `حذف ${rule.name}`, variant: 'danger', onClick: () => remove(rule) })));
  };

  return settingsCard('recurring', {
    title: 'المعاملات المتكررة', subtitle: 'إيجار، اشتراكات، قسط… اكتبها مرة واحدة', icon: 'repeat',
    actions: sorted.length ? button('جديدة', { variant: 'soft', size: 'sm', icon: 'plus', onClick: () => openRecurringForm(ctx) }) : null,
    children: sorted.length ? h('div.settings-rules', paged(ctx, 'recurring', sorted, row))
      : emptyState({
        icon: 'repeat', title: 'مفيش معاملات متكررة', message: 'لو عندك مصروف أو دخل بيتكرر كل شهر، سجّله هنا وميزان يفكّرك بيه أو يسجّله لوحده.',
        action: { label: 'معاملة متكررة جديدة', icon: 'plus', onClick: () => openRecurringForm(ctx) },
      }),
  });
}

// ---------------------------------------------------------------------------
// Data: backup, import, linked file, automatic backups, demo, reset
// ---------------------------------------------------------------------------

const STORAGE_LABELS = {
  indexeddb: 'قاعدة بيانات المتصفح', localstorage: 'تخزين المتصفح المحدود', memory: 'ذاكرة مؤقتة (بتضيع لما تقفل الصفحة)', claude: 'حسابك على Claude',
};
/** Every reason a backup is taken with (store, chat inbox, missed recurring entries): never shown as a raw key. */
const BACKUP_REASONS = {
  auto: 'تلقائية', 'before-replace': 'قبل استبدال البيانات', 'before-reset': 'قبل مسح البيانات', corrupt: 'من بيانات تالفة',
  'before-claude': 'قبل طلبات Claude', 'before-autopost': 'قبل التسجيل التلقائي',
};

function markBackedUp(ctx, at) {
  ctx.dispatch({ type: 'settings/update', patch: { lastBackupAt: at } });
}

async function exportBackup(ctx, password, pwField) {
  const at = nowISO();
  let text = serializeBackup(ctx.store.getState(), at);
  let encrypted = false;
  if (password) {
    try { text = await encryptBackup(text, password); encrypted = true; } catch (e) { showFieldError(pwField, (e && e.message) || 'مقدرناش نشفّر النسخة'); return false; }
  }
  const res = await ctx.claude.saveFile({ filename: backupFileName(ctx.today, { encrypted }), data: text, mime: 'application/json' });
  if (!res.ok) { ctx.toast(res.error || 'مقدرناش نحفظ النسخة', { type: 'danger' }); return false; }
  markBackedUp(ctx, at);
  ctx.toast(encrypted ? 'اتحفظت نسخة مشفّرة. احتفظ بكلمة السر في مكان آمن' : 'اتحفظت النسخة الاحتياطية', { type: 'success' });
  return true;
}

// A CSV holds the transactions only (no accounts, categories, debts, holdings, goals or settings) and the import refuses
// it, so it is not a backup: it never sets lastBackupAt (the backup reminder and «آخر نسخة احتياطية» stay as they were),
// like the CSV exports of the transactions and reports screens.
async function exportCsvAll(ctx) {
  const state = ctx.store.getState();
  if (!state.transactions.length) { ctx.toast('مفيش معاملات نصدّرها لسه', { type: 'info' }); return; }
  const res = await ctx.claude.saveFile({ filename: `mizan-transactions-${ctx.today}.csv`, data: transactionsToCSV(state), mime: 'text/csv' });
  if (!res.ok) { ctx.toast(res.error || 'مقدرناش نصدّر الملف', { type: 'danger' }); return; }
  ctx.toast('اتصدّرت المعاملات. الملف ده للجداول بس ومينفعش يرجّع بياناتك، فخد نسخة احتياطية كمان.', { type: 'success' });
}

function askPassword(ctx, text) {
  return new Promise((resolve) => {
    let done = false;
    const pw = input({ name: 'importPassword', type: 'password', autocomplete: 'off', autofocus: true });
    const f = field({ label: 'كلمة سر النسخة', name: 'importPassword', control: pw });
    const form = h('form.form', {
      noValidate: true,
      onSubmit: async (e) => {
        e.preventDefault();
        if (!pw.value) { showFieldError(f, 'اكتب كلمة السر'); return; }
        const r = await decryptBackup(text, pw.value);
        if (!r.ok) { showFieldError(f, r.error); return; }
        done = true;
        modal.close();
        resolve(r);
      },
    }, h('p.muted', 'النسخة دي مشفّرة. اكتب كلمة السر اللي استخدمتها وقت التصدير.'), f,
    formActions({ submitLabel: 'فك التشفير', onCancel: () => modal.close() }));
    const modal = openModal({ title: 'نسخة مشفّرة', body: form, size: 'sm', onClose: () => { if (!done) resolve(null); } });
  });
}

function spanOf(txs) {
  let a = null; let b = null;
  for (const t of txs) { if (!a || t.date < a) a = t.date; if (!b || t.date > b) b = t.date; }
  return a ? { from: a, to: b } : null;
}

function confirmImport(ctx, parsed, fileName) {
  return new Promise((resolve) => {
    let done = false;
    const st = parsed.state;
    const span = spanOf(st.transactions || []);
    const cur = ctx.store.getState();
    const body = h('div.stack',
      h('p', `ملف «${fileName}» سليم. ده اللي جواه:`),
      h('div.settings-summary',
        kv('الحسابات', digitize(String((st.accounts || []).length))),
        kv('المعاملات', digitize(String((st.transactions || []).length))),
        kv('الاستثمارات', digitize(String((st.holdings || []).length))),
        kv('الأهداف', digitize(String((st.goals || []).length))),
        kv('الديون', digitize(String((st.debts || []).length))),
        span ? kv('فترة المعاملات', `${date(span.from, 'short')} – ${date(span.to, 'short')}`) : null,
        st.meta && st.meta.updatedAt ? kv('آخر تعديل', date(String(st.meta.updatedAt).slice(0, 10), 'long')) : null),
      parsed.warnings && parsed.warnings.length ? alertBox({ tone: 'warning', title: 'ملاحظات', message: parsed.warnings.slice(0, 3).join('، ') }) : null,
      alertBox({
        tone: 'warning', title: 'هيستبدل بياناتك الحالية',
        message: `بياناتك دلوقتي${cur.transactions.length ? ` (${countText(cur.transactions.length, TX_FORMS)})` : ''} هتتحوّل لبيانات الملف. بناخد نسخة احتياطية تلقائية قبل الاستبدال وتقدر تتراجع.`,
      }));
    const footer = [
      button('استبدل بياناتي', { variant: 'danger', onClick: () => { done = true; modal.close(); resolve(true); } }),
      button('إلغاء', { variant: 'secondary', onClick: () => modal.close() }),
    ];
    const modal = openModal({ title: 'استيراد نسخة احتياطية', body, footer, size: 'md', onClose: () => { if (!done) resolve(false); } });
  });
}

// A real backup is small (the demo's is ~175 KB, ~300 bytes per transaction): 20 MB is ~70,000 transactions. A bigger
// file is refused before it is read, so picking a wrong or huge file cannot freeze or crash the tab (reading,
// JSON.parse, migrate and validateState all run on the main thread).
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

async function importFile(ctx, file) {
  if (Number(file.size) > MAX_IMPORT_BYTES) {
    ctx.toast(`الملف كبير قوي (أكتر من ${digitize('20')} ميجا)، وشكله مش نسخة احتياطية من ميزان.`, { type: 'danger', duration: 7000 });
    return;
  }
  let text;
  try { text = await file.text(); } catch { ctx.toast('مقدرناش نقرا الملف', { type: 'danger' }); return; }
  let parsed = parseBackup(text);
  if (!parsed.ok && parsed.encrypted) {
    const dec = await askPassword(ctx, text);
    if (!dec) return;
    parsed = parseBackup(dec.text);
  }
  if (!parsed.ok) { ctx.toast(parsed.error, { type: 'danger', duration: 7000 }); return; }
  if (!(await confirmImport(ctx, parsed, file.name))) return;
  const res = ctx.dispatch({ type: 'state/replace', state: parsed.state });
  if (!res.ok) { ctx.toast(res.error, { type: 'danger', duration: 7000 }); return; }
  ctx.toast('تم الاستيراد', { type: 'success', action: undoAction(ctx.store, 1, { tooLate: MSG_UNDO_TOO_LATE_REPLACED }) });
}

function openResetDialog(ctx) {
  const box = input({ name: 'resetConfirm', autocomplete: 'off', placeholder: 'امسح', autofocus: true });
  const go = button('امسح كل حاجة', { variant: 'danger', disabled: true });
  box.addEventListener('input', () => { go.disabled = box.value.trim() !== 'امسح'; });
  const run = () => {
    if (box.value.trim() !== 'امسح') return;
    const res = ctx.dispatch({ type: 'state/reset' });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    const undo = undoAction(ctx.store, 1, { tooLate: MSG_UNDO_TOO_LATE_REPLACED }); // before anything else can change the data
    modal.close();
    ctx.toast('اتمسحت كل البيانات', { action: undo });
  };
  go.addEventListener('click', run);
  const form = h('form.form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); run(); } },
    alertBox({ tone: 'danger', title: 'تحذير', message: 'هنمسح كل حساباتك ومعاملاتك وإعداداتك من الجهاز ده. بنحتفظ بنسخة احتياطية تلقائية لآخر حالة، لكن خد نسخة بإيدك الأول لو محتاج.' }),
    field({ label: 'اكتب كلمة «امسح» للتأكيد', name: 'resetConfirm', control: box }),
    h('div.form-actions', go, button('إلغاء', { variant: 'secondary', size: 'lg', onClick: () => modal.close() })));
  const modal = openModal({ title: 'مسح كل البيانات', body: form, size: 'sm', cls: 'modal-danger' });
}

function storageBlock(ctx) {
  const store = ctx.store;
  const s = ctx.state.settings;
  const host = ctx.claude.host;
  const kind = host && ctx.claude.storage === 'claude' ? 'claude' : (store.storage && store.storage.kind) || 'memory';
  const persistEl = h('span.muted', '…');
  if (!host) {
    try {
      Promise.resolve(navigator.storage && navigator.storage.persisted ? navigator.storage.persisted() : false).then((v) => {
        persistEl.textContent = v ? 'مفعّل: المتصفح مش هيمسح بياناتك لوحده' : 'مش مضمون: المتصفح ممكن يمسح البيانات لو المساحة قلت';
      }, () => { persistEl.textContent = 'مش معروف'; });
    } catch { persistEl.textContent = 'مش معروف'; }
  }
  const last = s.lastBackupAt;
  const lastDay = last ? String(last).slice(0, 10) : null;
  const stale = !lastDay || (s.backupReminderDays > 0 && Math.abs(daysBetween(lastDay, ctx.today)) > s.backupReminderDays);
  const unread = dataUnread(ctx); // the settings shown are the empty stand-in's: the real last backup is not known yet
  return h('div.settings-block',
    h('h3.settings-h4', 'مكان البيانات'),
    kv('التخزين', STORAGE_LABELS[kind] || kind),
    host ? null : kv('تخزين دائم', persistEl),
    kv('آخر نسخة احتياطية', unread ? 'مش معروف لسه' : lastDay ? `${date(lastDay, 'long')} (${relative(lastDay, ctx.today)})` : 'لسه مفيش'),
    stale && !unread ? alertBox({ tone: 'warning', title: lastDay ? 'عدّى وقت على آخر نسخة' : 'خد نسخة احتياطية', message: 'نسخة احتياطية بتحميك لو الجهاز ضاع أو المتصفح اتمسح. بياخدها ثواني.' }) : null);
}

function daysBetween(a, b) {
  const da = Date.parse(`${a}T00:00:00Z`); const db = Date.parse(`${b}T00:00:00Z`);
  return Math.round((db - da) / 86400000);
}

function exportBlock(ctx) {
  const vs = ctx.viewState;
  const unread = dataUnread(ctx);
  const pw = input({ name: 'backupPassword', type: 'password', autocomplete: 'new-password', value: vs.backupPw || '', placeholder: 'اختياري', dataset: { focusKey: 'backup-password' } });
  pw.setAttribute('data-focus-key', 'backup-password');
  pw.addEventListener('input', () => { vs.backupPw = pw.value; });
  const f = field({
    label: 'كلمة سر للتشفير (اختياري)', name: 'backupPassword', control: pw,
    hint: `لو كتبت كلمة سر هتتشفّر النسخة (${digitize(String(MIN_PASSWORD_LENGTH))} حروف على الأقل). لو نسيتها مفيش أي طريقة لفتح النسخة.`,
  });
  const run = button('تنزيل نسخة احتياطية', { variant: 'primary', icon: 'download', disabled: unread });
  run.addEventListener('click', async () => {
    showFieldError(f, '');
    run.disabled = true;
    try { if (await exportBackup(ctx, pw.value, f)) { vs.backupPw = ''; pw.value = ''; } } finally { run.disabled = false; }
  });
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true, name: 'importFile', dataset: { testid: 'import-file' } });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (file) await importFile(ctx, file);
  });
  return h('div.settings-block',
    h('h3.settings-h4', 'النسخ الاحتياطي والاستيراد'),
    f,
    h('div.row', run,
      button('استيراد نسخة', { variant: 'secondary', icon: 'upload', disabled: unread, onClick: () => fileInput.click() }),
      button('تصدير المعاملات (CSV)', { variant: 'secondary', icon: 'download', disabled: unread, onClick: () => exportCsvAll(ctx) })),
    fileInput);
}

// ----- linked data file (Chrome / Edge on desktop; never inside Claude) --------------------------

function linkBlock(ctx) {
  const vs = ctx.viewState;
  const info = vs.link || { linked: false, name: '', permission: 'none' };
  const refresh = async () => { vs.link = await linkedFileInfo(); ctx.rerender(); };
  if (!vs.link) linkedFileInfo().then((i) => { vs.link = i; ctx.rerender(); }, () => {});
  const writeNow = async () => {
    const state = ctx.store.getState();
    let r = await writeLinkedFile(serializeBackup(state, nowISO()));
    if (!r.ok && r.needsPermission) {
      const p = await ensurePermission();
      if (p && (p === true || p.ok)) r = await writeLinkedFile(serializeBackup(state, nowISO()));
    }
    if (!r.ok) { ctx.toast(r.error || 'مقدرناش نكتب في الملف', { type: 'danger' }); return; }
    markBackedUp(ctx, nowISO());
    ctx.toast('اتحفظت بياناتك في الملف', { type: 'success' });
  };
  const decide = (res) => {
    const modal = openModal({
      title: 'الملف فيه بيانات', size: 'sm', onClose: () => cancelPendingLink(),
      body: h('div.stack',
        h('p', res.error),
        res.mtime ? h('p.muted.small', `آخر تعديل: ${date(res.mtime.slice(0, 10), 'long')}`) : null,
        res.encrypted ? h('p.muted.small', 'الملف مشفّر، فمش هنقدر نقراه هنا.') : null),
      footer: [
        res.existing ? button('حمّل بيانات الملف', {
          variant: 'primary', onClick: async () => {
            const r = ctx.dispatch({ type: 'state/replace', state: res.existing });
            if (!r.ok) { ctx.toast(r.error, { type: 'danger' }); return; }
            await confirmLinkDataFile();
            modal.close(); await refresh(); ctx.toast('اتحمّلت بيانات الملف واتربط', { type: 'success' });
          },
        }) : null,
        button('اكتب بياناتي فوق الملف', {
          variant: res.existing ? 'secondary' : 'primary', onClick: async () => {
            const r = await confirmLinkDataFile();
            if (!r.ok) { ctx.toast(r.error, { type: 'danger' }); return; }
            modal.close(); await writeNow(); await refresh();
          },
        }),
        button('إلغاء', { variant: 'ghost', onClick: () => modal.close() }),
      ].filter(Boolean),
    });
  };
  const link = async () => {
    const r = await linkDataFile();
    if (r.ok) { await refresh(); await writeNow(); return; }
    if (r.needsDecision) { decide(r); return; }
    if (!r.cancelled) ctx.toast(r.error || 'تعذّر ربط الملف', { type: 'danger' });
  };
  const unlink = async () => {
    const ok = await ctx.confirm({ title: 'فك ربط الملف', message: 'هنوقف الكتابة في الملف. الملف نفسه مش هيتمسح.', confirmLabel: 'فك الربط' });
    if (!ok) return;
    await unlinkDataFile();
    await refresh();
    ctx.toast('اتفك الربط', { type: 'success' });
  };
  const unread = dataUnread(ctx); // writing now would put the empty stand-in page in the file
  return h('div.settings-block', { dataset: { testid: 'link-block' } },
    h('h3.settings-h4', 'ملف بيانات على جهازك'),
    h('p.muted.small', 'اربط ملف (مثلًا في فولدر OneDrive أو Google Drive) وميزان يحدّثه كل ما تعدّل. مفيد كنسخة إضافية على جهازك.'),
    info.linked
      ? [kv('الملف المربوط', info.name || 'ملف'), kv('الصلاحية', info.permission === 'granted' ? 'مسموح بالكتابة' : 'محتاجة موافقتك عند الحفظ'),
        h('div.row', button('احفظ دلوقتي', { variant: 'soft', size: 'sm', icon: 'check', disabled: unread, onClick: writeNow }), button('فك الربط', { variant: 'ghost', size: 'sm', onClick: unlink }))]
      : button('اربط ملف', { variant: 'soft', size: 'sm', icon: 'upload', disabled: unread, onClick: link }));
}

/**
 * Keeps the linked data file up to date after every change (debounced). Idempotent per store; the settings screen
 * installs it on first render and main.js may call it at boot so it works without visiting settings.
 */
const syncing = new WeakSet();
export function installLinkedFileSync(store, { delayMs = 2000 } = {}) {
  if (!fileLinkSupported() || !store || syncing.has(store)) return () => {};
  syncing.add(store);
  let timer = 0;
  const unsub = store.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const info = await linkedFileInfo();
        if (!info.linked || info.permission !== 'granted') return;
        if (store.status && store.status().readOnly) return;
        await writeLinkedFile(serializeBackup(store.getState(), nowISO()));
      } catch { /* the next change tries again */ }
    }, delayMs);
  });
  return () => { unsub(); clearTimeout(timer); syncing.delete(store); };
}

// ----- automatic backups ------------------------------------------------------------------------

function backupsBlock(ctx) {
  const vs = ctx.viewState;
  const storage = ctx.store.storage;
  const unread = dataUnread(ctx);
  const box = h('div.settings-backups', { dataset: { testid: 'backups' } });
  const time = (iso) => clockTime(new Date(iso));
  const draw = (list) => {
    box.replaceChildren();
    if (!list.length) { box.appendChild(h('p.muted', 'لسه مفيش نسخ تلقائية. ميزان بياخد نسخة كل يوم بتفتح فيه التطبيق.')); return; }
    const limit = vs.backupLimit || 50;
    const items = list.slice(0, limit).map((b) => {
      const day = String(b.createdAt).slice(0, 10);
      return h('div.settings-backup', { dataset: { backupId: b.id } },
        h('div.list-main',
          h('div.list-title', `${date(day, 'long')} ${time(b.createdAt)}`, h('span.list-badges', badge(BACKUP_REASONS[b.reason] || 'نسخة', b.reason === 'auto' ? 'neutral' : 'info'))),
          h('div.list-sub', `${digitize(num((b.size || 0) / 1024, 0))} كيلوبايت`)),
        h('div.settings-actions',
          button('استرجاع', { variant: 'soft', size: 'sm', disabled: unread, onClick: () => restore(b) }),
          iconButton('trash', { label: 'حذف النسخة', variant: 'danger', onClick: () => del(b) })));
    });
    box.appendChild(h('div.list', items));
    if (list.length > limit) box.appendChild(h('div.settings-more', button('عرض المزيد', { variant: 'ghost', onClick: () => { vs.backupLimit = limit + 50; draw(list); } })));
  };
  const load = async () => {
    try {
      const list = (await storage.listBackups()) || [];
      list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      vs.backups = list;
      draw(list);
    } catch { box.replaceChildren(h('p.muted', 'مقدرناش نقرا قائمة النسخ دلوقتي.')); }
  };
  const restore = async (b) => {
    const ok = await ctx.confirm({
      title: 'استرجاع نسخة', danger: true, confirmLabel: 'استرجع',
      message: `هنستبدل بياناتك الحالية بنسخة ${date(String(b.createdAt).slice(0, 10), 'long')}. بناخد نسخة من حالتك دلوقتي قبل الاسترجاع وتقدر تتراجع.`,
    });
    if (!ok) return;
    let st = null;
    try { st = await storage.loadBackup(b.id); } catch { st = null; }
    if (!st) { ctx.toast('النسخة دي مش قابلة للاسترجاع', { type: 'danger' }); return; }
    const res = ctx.dispatch({ type: 'state/replace', state: st });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger', duration: 7000 }); return; }
    ctx.toast('اتسترجعت النسخة', { type: 'success', action: undoAction(ctx.store, 1, { tooLate: MSG_UNDO_TOO_LATE_REPLACED }) });
  };
  const del = async (b) => {
    const ok = await ctx.confirm({ title: 'حذف النسخة', message: 'هنحذف النسخة دي نهائيًا.', danger: true, confirmLabel: 'احذف' });
    if (!ok) return;
    try { await storage.deleteBackup(b.id); } catch { ctx.toast('مقدرناش نحذف النسخة', { type: 'danger' }); return; }
    ctx.toast('اتحذفت النسخة', { type: 'success' });
    load();
  };
  if (!storage || typeof storage.listBackups !== 'function') return null;
  if (vs.backups) draw(vs.backups); else box.appendChild(h('p.muted', '…'));
  load();
  return h('div.settings-block', h('h3.settings-h4', 'النسخ التلقائية'),
    h('p.muted.small', 'ميزان بيحتفظ بنسخ تلقائية من بياناتك على نفس الجهاز، وبياخد نسخة قبل أي استبدال أو مسح.'), box);
}

function dataCard(ctx) {
  const unread = dataUnread(ctx);
  const demoBtn = button('حمّل بيانات تجريبية', {
    variant: 'secondary', icon: 'sparkles', disabled: unread,
    onClick: async () => {
      const has = ctx.state.transactions.length || ctx.state.accounts.length;
      if (has) {
        const ok = await ctx.confirm({ title: 'بيانات تجريبية', danger: true, confirmLabel: 'استبدل ببيانات تجريبية', message: 'هنستبدل بياناتك الحالية ببيانات أسرة تجريبية عشان تجرّب التطبيق. بناخد نسخة احتياطية قبلها وتقدر تتراجع.' });
        if (!ok) return;
      }
      const res = ctx.dispatch({ type: 'state/replace', state: buildDemoState({ today: ctx.today }) });
      if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
      ctx.toast('اتحمّلت البيانات التجريبية', { type: 'success', action: undoAction(ctx.store, 1, { tooLate: MSG_UNDO_TOO_LATE_REPLACED }) });
    },
  });
  return settingsCard('data', {
    title: 'البيانات', subtitle: 'بياناتك ملكك: نسخ احتياطي واستيراد وتصدير', icon: 'lock',
    children: h('div.form',
      unread ? alertBox({ tone: 'warning', message: MSG_DATA_UNREAD, cls: 'settings-unread' }) : null,
      storageBlock(ctx),
      exportBlock(ctx),
      !ctx.claude.host && fileLinkSupported() ? linkBlock(ctx) : null,
      backupsBlock(ctx),
      h('div.settings-block.settings-danger-zone',
        h('h3.settings-h4', 'تجربة ومسح'),
        h('div.row', demoBtn, button('مسح كل البيانات', { variant: 'danger-soft', icon: 'trash', disabled: unread, onClick: () => openResetDialog(ctx) })))),
  });
}

// ---------------------------------------------------------------------------
// Claude and about
// ---------------------------------------------------------------------------

const CLAUDE_EXAMPLES = ['سجّل في ميزان: دفعت 300 ريال إيجار', 'كام فلوسي المركونة؟', 'عليّا زكاة السنة دي؟'];

// ----- the latest Claude requests -----------------------------------------------------------------
// SPEC 14.3: the inbox processor writes each request's outcome on its doc in data/users/<uid>/lists/inbox (status
// 'applied' | 'rejected', an Arabic `error`, `appliedAt`), whichever of the user's devices handled it. This list reads
// those docs live with the same where('status', '==', …) queries the processor uses (no orderBy or limit, so no
// composite index), and shows the newest CLAUDE_REQUESTS_SHOWN. Its listeners close once the list is off screen.

const CLAUDE_REQUESTS_SHOWN = 10;
const CLAUDE_FINAL_STATUSES = ['applied', 'rejected'];
const CLAUDE_ACTION_LABELS = {
  'tx/add': 'تسجيل معاملة', 'tx/update': 'تعديل معاملة', 'tx/delete': 'حذف معاملة',
  'account/add': 'إضافة حساب', 'account/update': 'تعديل حساب',
  'holding/add': 'إضافة استثمار', 'holding/update': 'تعديل استثمار', 'holding/setPrice': 'تحديث سعر استثمار',
  'goal/add': 'إضافة هدف', 'goal/update': 'تعديل هدف', 'debt/add': 'إضافة دين', 'debt/update': 'تعديل دين',
  'recurring/add': 'إضافة معاملة متكررة', 'recurring/update': 'تعديل معاملة متكررة', 'budget/set': 'تحديد ميزانية',
  'settings/update': 'تحديث أسعار الذهب والفضة', 'fx/setRate': 'تحديث سعر الصرف',
};
const CLAUDE_REQUEST_NOTE_MAX = 200; // the processor keeps the same length of a note
const CLAUDE_REQUEST_ERROR_MAX = 500;
const CLAUDE_FEED_SWEEP_MS = 15000;

/** The one live feed of handled requests while the list is on screen: { status, items, parts, boxes, stop() }. */
let claudeFeed = null;

const msOf = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return Date.parse(v);
  try { return v && typeof v.toMillis === 'function' ? v.toMillis() : NaN; } catch { return NaN; }
};
const textOf = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function snapDocs(snap) {
  if (!snap) return [];
  if (Array.isArray(snap.docs)) return snap.docs;
  const out = [];
  if (typeof snap.forEach === 'function') snap.forEach((d) => out.push(d));
  return out;
}

/** A request doc as the list shows it, or null when it is not a handled request. Everything is read defensively. */
function requestOf(doc) {
  let data = null;
  try { data = doc && typeof doc.data === 'function' ? doc.data() : null; } catch { data = null; }
  if (!data || typeof data !== 'object' || !CLAUDE_FINAL_STATUSES.includes(data.status)) return null;
  const created = msOf(data.createdAt);
  const handled = msOf(data.appliedAt);
  return {
    id: String(doc.id || ''),
    status: data.status,
    note: textOf(data.note, CLAUDE_REQUEST_NOTE_MAX),
    action: data.action && typeof data.action === 'object' && typeof data.action.type === 'string' ? data.action.type : '',
    error: data.status === 'rejected' ? textOf(data.error, CLAUDE_REQUEST_ERROR_MAX) : '',
    at: Number.isFinite(handled) ? handled : created,
    created: Number.isFinite(created) ? created : 0,
  };
}

const newestFirst = (a, b) => ((Number.isFinite(b.at) ? b.at : 0) - (Number.isFinite(a.at) ? a.at : 0)) || (b.created - a.created) || (a.id < b.id ? -1 : 1);

function startClaudeFeed() {
  const feed = { status: 'loading', items: [], parts: {}, boxes: new Set(), offs: [], stopped: false, timer: null };
  const close = () => {
    for (const off of feed.offs.splice(0)) { try { off(); } catch { /* already closed */ } }
  };
  feed.stop = () => {
    if (feed.stopped) return;
    feed.stopped = true;
    clearInterval(feed.timer);
    close();
    if (claudeFeed === feed) claudeFeed = null;
  };
  const fail = () => {
    if (feed.stopped || feed.status === 'error') return;
    feed.status = 'error';
    close();
    paintClaudeFeed(feed);
  };
  const onSnap = (status, snap) => {
    if (feed.stopped || feed.status === 'error') return;
    const docs = snapDocs(snap);
    // an empty list from the local cache says nothing yet: wait for the server's answer
    if (!docs.length && snap && snap.metadata && snap.metadata.fromCache && !feed.parts[status]) return;
    feed.parts[status] = docs.map(requestOf).filter(Boolean);
    if (CLAUDE_FINAL_STATUSES.every((s) => feed.parts[s])) {
      feed.status = 'ready';
      feed.items = CLAUDE_FINAL_STATUSES.flatMap((s) => feed.parts[s]).sort(newestFirst).slice(0, CLAUDE_REQUESTS_SHOWN);
    }
    paintClaudeFeed(feed);
  };
  (async () => {
    const [db, user] = await Promise.all([useCapability('db'), useCapability('user')]);
    let uid = null;
    try { uid = user && typeof user.id === 'function' ? await user.id() : null; } catch { uid = null; }
    if (feed.stopped) return;
    if (!db || typeof db.collection !== 'function' || uid === null || uid === undefined || uid === '') { fail(); return; }
    const path = `data/users/${uid}/lists/inbox`;
    for (const status of CLAUDE_FINAL_STATUSES) {
      const off = db.collection(path).where('status', '==', status).onSnapshot((snap) => onSnap(status, snap), fail);
      if (typeof off === 'function') { if (feed.stopped || feed.status === 'error') off(); else feed.offs.push(off); }
    }
  })().catch(fail);
  // the list leaves the screen with the settings view: stop listening once no copy of it is shown
  feed.timer = setInterval(() => paintClaudeFeed(feed, { drawing: false }), CLAUDE_FEED_SWEEP_MS);
  return feed;
}

function paintClaudeFeed(feed, { drawing = true } = {}) {
  for (const box of [...feed.boxes]) if (!box.isConnected) feed.boxes.delete(box);
  if (!feed.boxes.size) { feed.stop(); return; }
  if (drawing) for (const box of feed.boxes) drawClaudeRequests(box, feed);
}

function claudeRequestRow(r) {
  const applied = r.status === 'applied';
  const label = CLAUDE_ACTION_LABELS[r.action] || 'طلب من Claude';
  const when = Number.isFinite(r.at) ? new Date(r.at) : null;
  const whenText = when && !Number.isNaN(when.getTime()) ? `${date(todayISO(when), 'long')} ${clockTime(when)}` : '';
  // each part of the line is isolated, right to left: a Latin word such as "Claude" next to the date's digits would
  // otherwise reorder them (a note keeps the screen's direction, so "Uber 45 جنيه" still reads from the right)
  const sub = [r.note ? label : '', whenText].filter(Boolean).flatMap((t, i) => [i ? ' • ' : null, h('bdi', { dir: 'rtl' }, t)]);
  return h(`div.settings-request.${applied ? 'is-applied' : 'is-rejected'}`, { dataset: { requestId: r.id, status: r.status } },
    h('div.list-main',
      h('div.list-title', h('span', r.note || label), h('span.list-badges', badge(applied ? 'اتنفّذ' : 'اترفض', applied ? 'success' : 'danger'))),
      h('div.list-sub', sub),
      !applied && r.error ? h('p.settings-request-error', r.error) : null));
}

function drawClaudeRequests(box, feed) {
  if (feed.status === 'error') {
    box.replaceChildren(
      h('p.muted', 'مقدرناش نقرا طلبات Claude دلوقتي.'),
      h('div.row', button('جرّب تاني', {
        variant: 'soft', size: 'sm', icon: 'refresh',
        onClick: () => {
          const current = claudeFeed;
          const boxes = [...feed.boxes, ...(current && current !== feed ? current.boxes : [])];
          feed.stop();
          if (current) current.stop();
          const next = startClaudeFeed();
          claudeFeed = next;
          for (const b of boxes) next.boxes.add(b);
          paintClaudeFeed(next);
        },
      })));
    return;
  }
  if (feed.status === 'loading') { box.replaceChildren(h('p.muted', 'بنقرا طلبات Claude…')); return; }
  if (!feed.items.length) {
    box.replaceChildren(h('p.muted', 'مفيش طلبات من Claude لسه. لما تطلب من Claude في أي محادثة يسجّل أو يعدّل حاجة في ميزان، هتلاقي الطلب هنا.'));
    return;
  }
  box.replaceChildren(h('div.list', feed.items.map(claudeRequestRow)));
}

function claudeRequestsBlock() {
  const box = h('div.settings-requests', { dataset: { testid: 'claude-requests' } });
  if (!claudeFeed) claudeFeed = startClaudeFeed();
  claudeFeed.boxes.add(box);
  drawClaudeRequests(box, claudeFeed);
  return h('div.settings-block',
    h('h3.settings-h4', 'آخر طلبات Claude'),
    h('p.muted.small', `هنا آخر ${digitize(String(CLAUDE_REQUESTS_SHOWN))} طلبات بعتها Claude لميزان من محادثاتك، واللي اترفض منها مكتوب تحته السبب.`),
    box);
}

function claudeCard(ctx) {
  const local = ctx.claude.storage !== 'claude';
  return settingsCard('claude', {
    title: 'ميزان مع Claude', subtitle: 'بياناتك قدّام Claude في أي محادثة', icon: 'sparkles',
    children: h('div.form',
      local
        ? alertBox({ tone: 'warning', title: 'بياناتك على الجهاز ده بس', message: 'سجّل دخولك في Claude عشان بياناتك تتحفظ في حسابك وتتزامن على أجهزتك، ومن غيرها خد نسخة احتياطية بشكل منتظم.' })
        : alertBox({ tone: 'success', title: 'بياناتك في أمان', message: 'في حسابك على Claude ومتزامنة على أجهزتك.' }),
      h('div.settings-block',
        h('h3.settings-h4', 'جرّب تقول في أي محادثة مع Claude'),
        h('div.settings-examples', CLAUDE_EXAMPLES.map((t) => h('div.settings-example',
          h('span.settings-example-text', t),
          iconButton('list', {
            label: `انسخ الجملة: ${t}`,
            onClick: async () => { const ok = await copyText(t); ctx.toast(ok ? 'اتنسخت الجملة' : 'مقدرناش ننسخ، انسخها بإيدك', { type: ok ? 'success' : 'warning', duration: 2000 }); },
          }))))),
      local ? null : claudeRequestsBlock(),
      h('div.row',
        button('اسأل ميزان', { variant: 'soft', size: 'sm', icon: 'sparkles', onClick: () => ctx.navigate('assistant') }),
        button('اقرأ الدليل', { variant: 'ghost', size: 'sm', icon: 'book', onClick: () => ctx.navigate('learn') }))),
  });
}

function aboutCard(ctx) {
  return settingsCard('about', {
    title: 'عن ميزان', icon: 'info',
    children: [
      h('div.settings-about-head', h('strong', 'ميزان'), badge(`الإصدار ${digitize(APP_VERSION)}`, 'neutral')),
      h('p', APP_TAGLINE),
      h('p.muted.small', 'تطبيق بيشتغل من غير نت، بياناتك عندك، وكل الاقتراحات متوافقة مع الشريعة.'),
      alertBox({ tone: 'gold', title: 'تنبيه شرعي', message: SHARIA_DISCLAIMER }),
      button('الدليل الشرعي', { variant: 'soft', icon: 'book', onClick: () => ctx.navigate('learn') }),
    ],
  });
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export const view = {
  id: 'settings',
  title: 'الإعدادات',
  icon: 'settings',
  render(ctx) {
    const vs = ctx.viewState;
    const mainEl = typeof document !== 'undefined' ? document.getElementById('main') : null;
    const fresh = !(mainEl && mainEl.dataset.view === 'settings'); // false = a re-render of the screen already shown
    if (!ctx.claude.host) installLinkedFileSync(ctx.store);

    const sections = [
      ['appearance', 'المظهر'], ['income', 'الدخل'], ['liquidity', 'السيولة'], ['investing', 'الاستثمار'], ['zakat', 'الزكاة'],
      ['metals', 'المعادن'], ['fx', 'العملات'], ['categories', 'التصنيفات'], ['recurring', 'المتكررة'], ['data', 'البيانات'],
      ...(ctx.claude.host ? [['claude', 'Claude']] : []), ['about', 'عن ميزان'],
    ];
    const jump = h('nav.settings-jump', { ariaLabel: 'أقسام الإعدادات' }, sections.map(([id, label]) => h('button.settings-jump-item', {
      type: 'button', onClick: () => scrollToEl(document.getElementById(`settings-${id}`)),
    }, label)));

    const page = h('div.page.settings-page',
      pageHeader({ title: 'الإعدادات', subtitle: 'ظبّط ميزان على مزاجك. أي تغيير بيتحفظ فورًا.' }),
      jump,
      appearanceCard(ctx), incomeCard(ctx), liquidityCard(ctx), investingCard(ctx), zakatCard(ctx), metalsCard(ctx),
      currenciesCard(ctx), categoriesCard(ctx), recurringCard(ctx), dataCard(ctx),
      ctx.claude.host ? claudeCard(ctx) : null,
      aboutCard(ctx));

    if (ctx.params && ctx.params.section) {
      const token = `${ctx.params.section}|${typeof location !== 'undefined' ? location.hash : ''}`;
      if (fresh || vs.scrolledTo !== token) {
        vs.scrolledTo = token;
        // a deep link jumps at once: the shell's re-render after an async card update (the linked file's info) calls
        // scrollTo, which would cancel a smooth scroll still under way and leave the page at the top
        setTimeout(() => scrollToEl(document.getElementById(`settings-${ctx.params.section}`), true), 80);
      }
    } else vs.scrolledTo = null;
    return page;
  },
};
