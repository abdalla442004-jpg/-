// Onboarding wizard (first run): six calm steps, draft kept in ctx.viewState so re-renders never lose input.
// Finish order: settings/setBaseCurrency, fx/setRate, settings/update, account/add (each), meta/update { onboarded }.
import { h } from '../dom.js';
import { button, alertBox, badge, iconNode, progressBar } from '../components/widgets.js';
import { icon } from '../icons.js';
import {
  field, amountInput, quantityInput, dateInput, select, toggle, segmented, chips,
} from '../components/form.js';
import { donutChart } from '../components/charts.js';
import { money, date, hijri, num, pct, digitize, currencySymbol, currencyName } from '../format.js';
import { parseAmount, parseQuantity } from '../../core/money.js';
import {
  ACCOUNT_TYPES, ASSET_CLASSES, RISK_PROFILES, RISK_QUESTIONS, INDICATIVE_METAL_PRICES, APP_NAME, DEFAULT_SETTINGS,
  NISAB_GOLD_GRAMS, NISAB_GOLD_KARATS, NISAB_GOLD_KARAT_OPTIONS, NISAB_SILVER_GRAMS, ZAKAT_RATE_HIJRI,
} from '../../core/constants.js';
import { sourcesFor } from '../../core/sources.js';
import { sourceLinks } from '../components/sourceLinks.js';
import { INDICATIVE_FX, CURRENCIES } from '../../core/currencies.js';
import { convert } from '../../core/fx.js';
import { addZakatYear, isValidISO } from '../../core/dates.js';
import { scoreRisk } from '../../domain/risk.js';
import { buildDemoState } from '../../data/demo.js';

const STEPS = [
  { id: 'welcome', title: 'أهلًا بيك' },
  { id: 'income', title: 'دخلك ومصاريفك' },
  { id: 'accounts', title: 'حساباتك' },
  { id: 'risk', title: 'ملفك الاستثماري' },
  { id: 'zakat', title: 'الزكاة' },
  { id: 'ready', title: 'جاهز' },
];
const LAST = STEPS.length - 1;

const PRESETS = [
  { key: 'p_cash', type: 'cash', name: 'كاش' },
  { key: 'p_bank', type: 'bank', name: 'حساب بنك' },
  { key: 'p_wallet', type: 'wallet', name: 'محفظة موبايل' },
  { key: 'p_savings', type: 'savings', name: 'حساب توفير إسلامي' },
];
const OTHER_CODE = { EGP: 'SAR', SAR: 'EGP' };
const SAR_ACCOUNT_NAME = 'حساب الراجحي (ريال)';

// ---------------------------------------------------------------------------
// Draft
// ---------------------------------------------------------------------------

function defaults() {
  return {
    init: true,
    step: 0,
    qi: 0,
    errors: {},
    base: 'EGP',
    hasOther: false,
    rate: String(INDICATIVE_FX.SAR),
    income: '',
    expenses: '',
    paydayMode: 'day',
    payday: '',
    accounts: PRESETS.map((p) => ({ ...p, on: false, balance: '', currency: null, emergency: false, custom: false })),
    answers: {},
    profile: null,
    hawl: 'later',
    hawlDate: '',
    nisab: 'gold',
    karat: DEFAULT_SETTINGS.nisabGoldKarat,
    price: '',
    applied: {},
    error: '',
    busy: false,
  };
}

function draftOf(ctx) {
  const D = ctx.viewState;
  if (!D.init) Object.assign(D, defaults());
  return D;
}

let uidN = 0;
const newKey = () => `c_${Date.now().toString(36)}_${uidN++}`;

const usedCurrencies = (D) => (D.hasOther || D.base !== 'EGP' ? [D.base, OTHER_CODE[D.base]] : [D.base]);
const needsRate = (D) => D.base !== 'EGP' || D.hasOther;
const rateValue = (D) => parseQuantity(D.rate);
const amountOf = (raw) => (String(raw || '').trim() ? parseAmount(raw, { allowZero: true }) : null);
const accountCur = (D, a) => (usedCurrencies(D).includes(a.currency) ? a.currency : D.base);
const chosenAccounts = (D) => D.accounts.filter((a) => a.on);
/** The karat of the gold nisab in the draft (21 or 24; else the default). */
const karatOf = (D) => (NISAB_GOLD_KARATS.includes(D.karat) ? D.karat : DEFAULT_SETTINGS.nisabGoldKarat);

/**
 * The day the opening balances are dated on. When the user picked a past hawl start, the balances they typed stand for
 * their wealth since then (the hawl starts when the wealth reaches the nisab), so zakat, reports and history read them
 * from that day instead of an empty ledger; otherwise today.
 */
const openingDateOf = (ctx, D) => (D.hawl === 'date' && isValidISO(D.hawlDate) && D.hawlDate < ctx.today ? D.hawlDate : ctx.today);

function chosenProfile(D) {
  if (D.profile) return D.profile;
  const r = scoreRisk(D.answers);
  return r.profile;
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

/** amountInput whose raw text lives in the draft (survives re-renders even when the text is invalid). */
function draftAmount(D, key, name, opts = {}) {
  const ctrl = amountInput({ name, allowZero: true, ...opts });
  ctrl.input.value = D[key] || '';
  ctrl.input.dataset.focusKey = name;
  ctrl.refresh();
  ctrl.input.addEventListener('input', () => { D[key] = ctrl.input.value; });
  return ctrl;
}

function draftNumber(D, key, name, opts = {}) {
  const ctrl = quantityInput({ name, ...opts });
  ctrl.input.value = D[key] || '';
  ctrl.input.dataset.focusKey = name;
  ctrl.refresh();
  ctrl.input.addEventListener('input', () => { D[key] = ctrl.input.value; });
  return ctrl;
}

function stepHead(title, sub, iconName) {
  return h('div.onboarding-head',
    h('span.onboarding-head-icon', icon(iconName, { size: 22 })),
    h('div',
      h('h1.onboarding-title', { tabIndex: -1 }, title),
      sub ? h('p.onboarding-sub', sub) : null));
}

const optionButton = (label, active, onClick, extra) => h('button.onboarding-option', {
  type: 'button', role: 'radio', class: active ? 'is-active' : '', onClick, attrs: { 'aria-checked': String(active) },
}, h('span.onboarding-option-dot'), h('span.onboarding-option-label', label), extra || null);

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

function welcomeStep(ctx, D, api) {
  const inClaude = ctx.claude && ctx.claude.storage === 'claude';
  const lines = [
    ['edit', 'سجّل كل جنيه', 'دخلك ومصاريفك وتحويلاتك في ثواني، من الموبايل أو الكمبيوتر.'],
    ['shield', 'خلّي عندك سيولة تكفيك', 'ميزان بيحسب كاش الشهر وصندوق الطوارئ ويقولك لو ناقصك حاجة.'],
    ['sparkles', 'وزّع الفلوس المركونة على استثمارات حلال', 'اللي زايد عن احتياجك يتوزع على بدائل إسلامية، والعائد دايمًا متوقع مش مضمون.'],
  ];
  const storageText = inClaude
    ? 'بياناتك محفوظة في حسابك على Claude ومتزامنة على كل أجهزتك.'
    : 'بياناتك بتفضل على جهازك ومبتتبعتش لأي مكان.';
  return h('div.onboarding-step',
    h('div.onboarding-hero',
      h('span.onboarding-mark', icon('scale', { size: 34 })),
      h('h1.onboarding-hero-title', { tabIndex: -1 }, `أهلًا بيك في ${APP_NAME}`),
      h('p.onboarding-sub', 'مساعدك الشخصي لفلوسك: بسيط، هادي، وماشي على أحكام الشريعة.')),
    h('ul.onboarding-points', lines.map(([ic, t, d]) => h('li.onboarding-point',
      h('span.onboarding-point-icon', icon(ic, { size: 20 })),
      h('div', h('strong', t), h('p', d))))),
    h('div.onboarding-note', icon('lock', { size: 18 }), h('span', storageText)),
    ctx.claude && ctx.claude.host
      ? h('div.onboarding-note', icon('sparkles', { size: 18 }), h('span', 'وانت جوه Claude تقدر تطلب منه يسجّل معاملاتك من أي محادثة وهتلاقيها هنا.'))
      : null,
    h('div.onboarding-cta',
      button('ابدأ', { variant: 'primary', size: 'lg', block: true, onClick: () => api.go(1) }),
      button('جرّب ببيانات تجريبية', { variant: 'secondary', size: 'lg', block: true, icon: 'layers', onClick: api.loadDemo })));
}

function incomeStep(ctx, D, api) {
  const err = D.errors;
  const other = OTHER_CODE[D.base];
  const income = draftAmount(D, 'income', 'income', { currency: D.base, placeholder: '0' });
  const expenses = draftAmount(D, 'expenses', 'expenses', { currency: D.base, placeholder: '0' });
  const baseSeg = segmented({
    name: 'baseCurrency', value: D.base,
    options: ['EGP', 'SAR'].map((c) => ({ value: c, label: `${CURRENCIES[c].name} (${CURRENCIES[c].symbol})` })),
    onChange: (v) => { D.base = v; api.rerender(); },
  });
  const paydaySeg = segmented({
    name: 'paydayMode', value: D.paydayMode,
    options: [{ value: 'day', label: 'يوم ثابت في الشهر' }, { value: 'none', label: 'مفيش يوم ثابت' }],
    onChange: (v) => { D.paydayMode = v; api.rerender(); },
  });
  const payday = D.paydayMode === 'day' ? draftNumber(D, 'payday', 'payday', { unit: 'من الشهر', placeholder: '1 - 31' }) : null;
  const otherToggle = toggle({
    name: 'hasOther', checked: D.hasOther, label: `عندك فلوس ${other === 'SAR' ? 'بالريال السعودي' : 'بالجنيه المصري'} كمان؟`,
    onChange: (v) => { D.hasOther = v; api.rerender(); },
  });
  const rate = needsRate(D) ? draftNumber(D, 'rate', 'rate', { unit: currencySymbol('EGP'), placeholder: String(INDICATIVE_FX.SAR) }) : null;

  return h('div.onboarding-step',
    stepHead('دخلك ومصاريفك', 'تقدير تقريبي يكفي. ميزان بيستخدمه لحد ما يبقى عندك 3 شهور من المعاملات المسجّلة، وبعدها بيحسب من أرقامك الحقيقية.', 'wallet'),
    h('div.onboarding-fields',
      field({ label: 'العملة الأساسية', hint: 'كل الإجماليات والتقارير بتظهر بيها.', control: baseSeg, name: 'baseCurrency' }),
      field({ label: `دخلك الشهري التقريبي (${currencyName(D.base)})`, control: income, name: 'income', error: err.income }),
      field({ label: `مصاريفك الشهرية التقريبية (${currencyName(D.base)})`, control: expenses, name: 'expenses', error: err.expenses }),
      field({ label: 'يوم نزول الراتب', control: paydaySeg, name: 'paydayMode' }),
      payday ? field({ control: payday, name: 'payday', error: err.payday, hint: 'لو الدخل بينزل في أيام مختلفة اختار "مفيش يوم ثابت".' }) : null,
      h('div.onboarding-sep'),
      field({ control: otherToggle, name: 'hasOther', hint: other === 'SAR' ? 'هنخلّيك تضيف حسابات بالريال وتتابعها جنب حساباتك بالجنيه.' : 'هنخلّيك تضيف حسابات بالجنيه وتتابعها جنب حساباتك بالريال.' }),
      rate ? field({
        label: h('span.onboarding-rate-label', '1 ريال = … جنيه', ' ', badge('تقريبي', 'warning')),
        control: rate, name: 'rate', error: err.rate,
        hint: 'سعر اليوم (تقريبي). عدّله لسعر البنك اللي بتتعامل معاه، وتقدر تغيّره بعدين من الإعدادات.',
      }) : null));
}

function accountRow(D, a, api, onChange) {
  const cur = accountCur(D, a);
  const meta = ACCOUNT_TYPES[a.type] || ACCOUNT_TYPES.other;
  const err = D.errors[`acc_${a.key}`] || {};
  const nameInput = h('input.input', {
    name: `acc-name-${a.key}`, type: 'text', value: a.name, placeholder: 'اسم الحساب', maxLength: 60, autocomplete: 'off',
    dataset: { focusKey: `acc-name-${a.key}` }, onInput: (e) => { a.name = e.target.value; },
  });
  const multi = usedCurrencies(D).length > 1;
  const bal = amountInput({
    name: `acc-balance-${a.key}`, allowZero: true, currency: cur, currencies: multi ? usedCurrencies(D) : undefined,
    onCurrencyChange: (c) => { a.currency = c; onChange(); },
  });
  bal.input.value = a.balance || '';
  bal.input.dataset.focusKey = `acc-balance-${a.key}`;
  bal.refresh();
  bal.input.addEventListener('input', () => { a.balance = bal.input.value; onChange(); });
  a.currency = cur;
  const emergency = toggle({
    name: `acc-emergency-${a.key}`, checked: a.emergency, label: 'ده صندوق الطوارئ',
    onChange: (v) => { D.accounts.forEach((x) => { x.emergency = false; }); a.emergency = v; api.rerender(); },
  });
  const typeSel = a.custom ? select({
    name: `acc-type-${a.key}`, value: a.type,
    options: Object.entries(ACCOUNT_TYPES).map(([value, t]) => ({ value, label: t.label })),
    onChange: (v) => { a.type = v; },
  }) : null;
  return h('div.onboarding-account.is-on', { dataset: { account: a.key } },
    h('div.onboarding-account-head',
      h('span.onboarding-account-icon', iconNode(meta.icon)),
      h('div.onboarding-account-name', field({ control: nameInput, name: `acc-name-${a.key}`, error: err.name })),
      h('button.icon-btn.icon-btn-ghost', {
        type: 'button', ariaLabel: `إزالة ${a.name || 'الحساب'}`, title: 'إزالة',
        onClick: () => { if (a.custom) D.accounts = D.accounts.filter((x) => x !== a); else a.on = false; api.rerender(); },
      }, icon('x', { size: 18 }))),
    typeSel ? field({ label: 'نوع الحساب', control: typeSel, name: `acc-type-${a.key}` }) : null,
    field({ label: `الرصيد الحالي (${currencyName(cur)})`, control: bal, name: `acc-balance-${a.key}`, error: err.balance }),
    emergency);
}

function accountsStep(ctx, D, api) {
  const offPresets = D.accounts.filter((a) => !a.on && !a.custom);
  const rows = chosenAccounts(D);
  const sarSuggest = usedCurrencies(D).includes('SAR') && !D.accounts.some((a) => a.name === SAR_ACCOUNT_NAME);
  const settings = { currency: D.base, fxRates: rateValue(D) ? [{ date: ctx.today, currency: 'SAR', rate: rateValue(D) }] : [] };
  const totalEl = h('strong.amount');
  const paintTotal = () => {
    const total = rows.reduce((s, a) => s + convert(amountOf(a.balance) || 0, accountCur(D, a), D.base, settings, ctx.today), 0);
    totalEl.textContent = `≈ ${money(total, { currency: D.base })}`;
  };
  paintTotal();
  return h('div.onboarding-step',
    stepHead('حساباتك', 'ضيف الأماكن اللي فلوسك فيها دلوقتي بالرصيد التقريبي. تقدر تضيف الباقي بعدين، وتقدر تعدّي الخطوة دي خالص.', 'bank'),
    rows.length ? h('div.onboarding-accounts', rows.map((a) => accountRow(D, a, api, paintTotal))) : h('p.onboarding-empty', 'لسه مضفتش حساب. اختار من اللي تحت أو اضغط "تخطّي" وكمّل.'),
    h('div.onboarding-presets',
      h('p.onboarding-presets-label', 'إضافة سريعة'),
      h('div.onboarding-chips',
        offPresets.map((a) => h('button.onboarding-chip', { type: 'button', onClick: () => {
          a.on = true;
          if (a.type === 'savings' && !D.accounts.some((x) => x.emergency)) a.emergency = true;
          api.rerender();
        } }, icon('plus', { size: 16 }), iconNode((ACCOUNT_TYPES[a.type] || {}).icon), a.name)),
        sarSuggest ? h('button.onboarding-chip', { type: 'button', onClick: () => {
          D.accounts.push({ key: newKey(), type: 'bank', name: SAR_ACCOUNT_NAME, on: true, balance: '', currency: 'SAR', emergency: false, custom: true });
          api.rerender();
        } }, icon('plus', { size: 16 }), iconNode('🏦'), SAR_ACCOUNT_NAME) : null,
        h('button.onboarding-chip.is-dashed', { type: 'button', onClick: () => {
          D.accounts.push({ key: newKey(), type: 'other', name: '', on: true, balance: '', currency: null, emergency: false, custom: true });
          api.rerender();
        } }, icon('plus', { size: 16 }), 'حساب تاني'))),
    rows.length ? h('div.onboarding-total', h('span', 'إجمالي حساباتك'), totalEl) : null);
}

function riskStep(ctx, D, api) {
  const total = RISK_QUESTIONS.length;
  const result = scoreRisk(D.answers);
  if (D.qi >= total && !result.complete) D.qi = result.answered >= total ? total : Math.max(0, RISK_QUESTIONS.findIndex((q) => D.answers[q.id] === undefined));
  if (D.qi < total) {
    const q = RISK_QUESTIONS[D.qi];
    return h('div.onboarding-step',
      stepHead('ملفك الاستثماري', 'كام سؤال بسيط عشان نقترح عليك توزيع مناسب لشخصيتك. مفيش إجابة صح وغلط.', 'trendingUp'),
      h('div.onboarding-qprogress', h('span', `سؤال ${num(D.qi + 1, 0)} من ${num(total, 0)}`), progressBar({ value: D.qi + 1, max: total, tone: 'primary' })),
      h('div.onboarding-question',
        h('h2.onboarding-qtext', q.text),
        h('div.onboarding-options', { role: 'radiogroup', attrs: { 'aria-label': q.text } },
          q.options.map((o, i) => optionButton(o.label, D.answers[q.id] === i, () => {
            D.answers[q.id] = i; D.profile = null;
            D.qi = D.qi + 1; api.rerender();
          })))));
  }
  const p = chosenProfile(D);
  const prof = RISK_PROFILES[p];
  const data = Object.entries(prof.allocation).map(([k, v]) => ({ label: ASSET_CLASSES[k].short, value: v, color: ASSET_CLASSES[k].color }));
  return h('div.onboarding-step',
    stepHead('ملفك الاستثماري', 'ده الملف اللي طلع من إجاباتك. تقدر تختار ملف تاني لو حاسس إنه مش مناسبك.', 'trendingUp'),
    h('div.onboarding-profile',
      h('div.onboarding-profile-top', badge('ملفك', 'primary'), h('strong.onboarding-profile-name', prof.label)),
      h('p.onboarding-profile-desc', `${prof.desc} العائد المتوقع بيتغير وغير مضمون.`),
      donutChart({ data, size: 180, thickness: 24, centerLabel: 'توزيع مقترح', centerValue: prof.label, title: `توزيع ملف ${prof.label}`, formatValue: (v) => `${num(v, 0)}%`, legendValues: 'pct' })),
    h('div.onboarding-switch',
      h('p.onboarding-presets-label', 'أو اختار ملف تاني'),
      chips({
        name: 'profile', value: p,
        options: Object.entries(RISK_PROFILES).map(([value, r]) => ({ value, label: r.label })),
        onChange: (v) => { D.profile = v; api.rerender(); },
      })),
    h('button.onboarding-link', { type: 'button', onClick: () => { D.qi = 0; api.rerender(); } }, 'عدّل إجاباتك'));
}

function zakatStep(ctx, D, api) {
  const err = D.errors;
  const hawlChips = chips({
    name: 'hawl', value: D.hawl,
    options: [{ value: 'today', label: 'النهارده' }, { value: 'date', label: 'تاريخ معين' }, { value: 'later', label: 'بعدين' }],
    onChange: (v) => { D.hawl = v; api.rerender(); },
  });
  // Picking a day only repaints the two hints under it (no re-render under the open date picker).
  const endHint = h('p.onboarding-hint');
  const balancesHint = h('p.onboarding-hint.is-note');
  const paintHints = () => {
    const start = D.hawl === 'today' ? ctx.today
      : D.hawl === 'date' && isValidISO(D.hawlDate) && D.hawlDate <= ctx.today ? D.hawlDate : '';
    endHint.replaceChildren(...(start
      ? [icon('calendar', { size: 16 }), h('span', `الحول بيخلص تقريبًا في ${hijri(addZakatYear(start, 'hijri'))}`)] : []));
    endHint.hidden = !start;
    const backdated = chosenAccounts(D).length > 0 && openingDateOf(ctx, D) !== ctx.today;
    balancesHint.replaceChildren(...(backdated
      ? [icon('info', { size: 16 }), h('span', 'هنسجّل أرصدة حساباتك من يوم بداية الحول، ولو كانت مختلفة وقتها تقدر تعدّلها بعدين من صفحة الحسابات.')] : []));
    balancesHint.hidden = !backdated;
  };
  const dateCtrl = D.hawl === 'date' ? dateInput({ name: 'hawlDate', value: D.hawlDate, max: ctx.today, onChange: (v) => { D.hawlDate = v; paintHints(); } }) : null;
  paintHints();
  const goldGrams = digitize(String(NISAB_GOLD_GRAMS));
  const silverGrams = digitize(String(NISAB_SILVER_GRAMS));
  const basis = segmented({
    name: 'nisab', value: D.nisab,
    options: [{ value: 'gold', label: `الذهب (${goldGrams} جرام)` }, { value: 'silver', label: `الفضة (${silverGrams} جرام)` }],
    onChange: (v) => { D.nisab = v; D.price = ''; api.rerender(); },
  });
  const gold = D.nisab === 'gold';
  const karat = karatOf(D);
  // the karat of the gold nisab (settings.nisabGoldKarat), gold only: the note of the karat chosen, and with 21 (Dar
  // al-Ifta's figure, which its note names) the sources of fatwas 8087 and 8848 beside it; 24 names no one (§15.0)
  const karatCtl = gold ? segmented({
    name: 'karat', value: karat,
    options: NISAB_GOLD_KARATS.map((k) => ({ value: k, label: digitize(NISAB_GOLD_KARAT_OPTIONS[k].label) })),
    onChange: (v) => { D.karat = Number(v); D.price = ''; api.rerender(); },
  }) : null;
  const karatField = gold ? field({ label: 'عيار نصاب الذهب', control: karatCtl, name: 'karat', hint: digitize(NISAB_GOLD_KARAT_OPTIONS[karat].note) }) : null;
  const karatSources = gold ? sourceLinks(sourcesFor(NISAB_GOLD_KARAT_OPTIONS[karat].sourceIds), { compact: true }) : null;
  if (karatSources) karatField.insertBefore(karatSources, karatField.querySelector('.field-error'));
  const ind = gold ? INDICATIVE_METAL_PRICES[`gold${karat}`] : INDICATIVE_METAL_PRICES.silver;
  const price = draftAmount(D, 'price', 'price', { currency: 'EGP', placeholder: String(ind / 100) });
  return h('div.onboarding-step',
    stepHead('الزكاة', `الزكاة ${pct(ZAKAT_RATE_HIJRI, 1)} على المال اللي بلغ النصاب ومرّ عليه سنة هجرية كاملة (حول). هنساعدك تتابع الموعد والمبلغ.`, 'moon'),
    h('div.onboarding-fields',
      field({ label: 'بداية الحول', hint: 'الحول بيبدأ من يوم ما فلوسك بلغت النصاب. لو مش فاكر تاريخ معين اختار "بعدين".', control: hawlChips, name: 'hawl' }),
      dateCtrl ? field({ control: dateCtrl, name: 'hawlDate', error: err.hawlDate }) : null,
      endHint,
      balancesHint,
      h('div.onboarding-sep'),
      field({
        label: 'النصاب يتحسب بإيه؟', control: basis, name: 'nisab',
        // One neutral hint for both choices: the difference between the bases is only said to exist, and neither is
        // ranked (no verified page does it); the gold karat has its own field below.
        hint: `ميزان بيحسب النصاب بالذهب (${goldGrams} جرام) أو بالفضة (${silverGrams} جرام)، والمسألة فيها خلاف معروف بين العلماء. نصاب الذهب أعلى فالزكاة بتجب على ناس أقل، ونصاب الفضة أقل فبتجب على ناس أكتر. اختار اللي بتتبعه، وتقدر تغيّره من الإعدادات.`,
      }),
      karatField,
      field({
        label: gold ? `سعر جرام الذهب عيار ${digitize(String(karat))} (اختياري)` : 'سعر جرام الفضة (اختياري)', control: price, name: 'price', error: err.price,
        hint: `بالجنيه المصري، من غير مصنعية. السعر التقريبي حاليًا ${money(ind, { currency: 'EGP' })}. لو سبته فاضي تقدر تضيفه بعدين من صفحة الزكاة.`,
      })));
}

function readyStep(ctx, D, api) {
  const rows = [];
  const incomeV = amountOf(D.income);
  const expV = amountOf(D.expenses);
  const profile = chosenProfile(D);
  const accs = chosenAccounts(D);
  const item = (ic, label, value, done) => h('li.onboarding-summary-item', { class: done ? '' : 'is-todo' },
    h('span.onboarding-summary-icon', icon(done ? 'check' : 'clock', { size: 16 })),
    h('div', h('span.onboarding-summary-label', label), h('strong.onboarding-summary-value', value)));
  rows.push(item('wallet', 'العملة الأساسية', `${currencyName(D.base)}${D.hasOther || D.base !== 'EGP' ? ` + ${currencyName(OTHER_CODE[D.base])} (1 ريال = ${num(rateValue(D) || 0, 2)} جنيه)` : ''}`, true));
  rows.push(item('wallet', 'الدخل الشهري', incomeV ? money(incomeV, { currency: D.base }) : 'لسه: تقدر تضبطه من الإعدادات', !!incomeV));
  rows.push(item('wallet', 'المصاريف الشهرية', expV ? money(expV, { currency: D.base }) : 'لسه: هتتحسب من معاملاتك', !!expV));
  const openingDate = openingDateOf(ctx, D);
  const accsText = accs.map((a) => `${a.name || 'حساب'} (${money(amountOf(a.balance) || 0, { currency: accountCur(D, a) })})`).join('، ')
    + (openingDate !== ctx.today ? ` · الأرصدة من ${date(openingDate)}` : '');
  rows.push(item('bank', 'الحسابات', accs.length ? accsText : 'لسه: ضيف حساباتك من صفحة الحسابات', accs.length > 0));
  rows.push(item('trendingUp', 'ملفك الاستثماري', profile ? RISK_PROFILES[profile].label : 'متوازن (الافتراضي)', !!profile));
  rows.push(item('moon', 'الزكاة', `${D.nisab === 'gold' ? digitize(`نصاب الذهب عيار ${karatOf(D)}`) : 'نصاب الفضة'}${D.hawl === 'later' ? ' · بداية الحول لسه' : ` · الحول من ${date(D.hawl === 'today' ? ctx.today : D.hawlDate)}`}`, true));
  return h('div.onboarding-step',
    h('div.onboarding-hero.is-compact',
      h('span.onboarding-mark.is-success', icon('check', { size: 34 })),
      h('h1.onboarding-hero-title', { tabIndex: -1 }, 'جاهز تبدأ'),
      h('p.onboarding-sub', 'ده اللي هنضبطه. كل حاجة تقدر تعدّلها بعدين من الإعدادات.')),
    h('ul.onboarding-summary', rows),
    D.error ? alertBox({ tone: 'danger', title: 'مقدرناش نكمّل', message: D.error }) : null,
    h('div.onboarding-cta',
      button('شوف لوحة التحكم', { variant: 'primary', size: 'lg', block: true, disabled: D.busy, onClick: () => api.finish('dashboard') }),
      button('وزّع فلوسك', { variant: 'secondary', size: 'lg', block: true, icon: 'pie', disabled: D.busy, onClick: () => api.finish('plan') })));
}

const RENDER = { welcome: welcomeStep, income: incomeStep, accounts: accountsStep, risk: riskStep, zakat: zakatStep, ready: readyStep };

// ---------------------------------------------------------------------------
// Validation, skip, finish
// ---------------------------------------------------------------------------

const MSG_NUM = 'اكتب رقمًا صحيحًا';

function validate(ctx, D, id) {
  const e = {};
  const badAmount = (raw) => String(raw || '').trim() && parseAmount(raw, { allowZero: true }) === null;
  if (id === 'income') {
    if (badAmount(D.income)) e.income = MSG_NUM;
    if (badAmount(D.expenses)) e.expenses = MSG_NUM;
    if (D.paydayMode === 'day' && String(D.payday || '').trim()) {
      const n = parseQuantity(D.payday);
      if (n === null || !Number.isInteger(n) || n < 1 || n > 31) e.payday = 'يوم الراتب لازم يكون بين 1 و31';
    }
    if (needsRate(D)) {
      const r = rateValue(D);
      if (r === null || r >= 1000000) e.rate = 'اكتب سعر صحيح للريال بالجنيه، مثلًا 14.33';
    }
  } else if (id === 'accounts') {
    for (const a of chosenAccounts(D)) {
      const ae = {};
      if (!String(a.name || '').trim()) ae.name = 'اكتب اسم الحساب';
      if (badAmount(a.balance)) ae.balance = MSG_NUM;
      if (Object.keys(ae).length) e[`acc_${a.key}`] = ae;
    }
  } else if (id === 'zakat') {
    if (D.hawl === 'date') {
      if (!D.hawlDate) e.hawlDate = 'اختار تاريخ بداية الحول';
      else if (D.hawlDate > ctx.today) e.hawlDate = 'بداية الحول مينفعش تكون في المستقبل';
    }
    if (badAmount(D.price)) e.price = MSG_NUM;
  }
  D.errors = e;
  return Object.keys(e).length === 0;
}

function resetStep(D, id) {
  const d = defaults();
  const keys = {
    income: ['base', 'hasOther', 'rate', 'income', 'expenses', 'paydayMode', 'payday'],
    accounts: ['accounts'],
    risk: ['answers', 'profile', 'qi'],
    zakat: ['hawl', 'hawlDate', 'nisab', 'karat', 'price'],
  }[id] || [];
  keys.forEach((k) => { D[k] = d[k]; });
  D.errors = {};
}

function buildActions(ctx, D) {
  const list = [];
  if (D.base !== 'EGP') list.push({ key: 'base', action: { type: 'settings/setBaseCurrency', currency: D.base } });
  if (needsRate(D)) list.push({ key: 'fx', action: { type: 'fx/setRate', currency: 'SAR', rate: rateValue(D), date: ctx.today } });
  const patch = {};
  const inc = amountOf(D.income);
  const exp = amountOf(D.expenses);
  if (inc) patch.estimatedMonthlyIncome = inc;
  if (exp) patch.estimatedMonthlyExpenses = exp;
  patch.payday = D.paydayMode === 'day' && String(D.payday || '').trim() ? parseQuantity(D.payday) : 0;
  const rr = scoreRisk(D.answers);
  const profile = chosenProfile(D);
  if (profile) patch.riskProfile = profile;
  if (rr.complete) patch.riskAnswers = { ...D.answers };
  patch.nisabBasis = D.nisab;
  if (D.nisab === 'gold') patch.nisabGoldKarat = karatOf(D);
  patch.hawlStartDate = D.hawl === 'today' ? ctx.today : D.hawl === 'date' && D.hawlDate ? D.hawlDate : null;
  const price = amountOf(D.price);
  // the price typed is the one the nisab is valued from: the chosen karat's gold price, or silver
  if (price) patch.metalPrices = { [D.nisab === 'gold' ? NISAB_GOLD_KARAT_OPTIONS[karatOf(D)].metal : 'silver']: price };
  list.push({ key: 'settings', action: { type: 'settings/update', patch } });
  const openingDate = openingDateOf(ctx, D);
  chosenAccounts(D).forEach((a) => {
    list.push({
      key: `acc:${a.key}`,
      action: {
        type: 'account/add',
        account: {
          name: String(a.name).trim(), type: a.type, currency: accountCur(D, a), openingBalance: amountOf(a.balance) || 0,
          openingDate, isEmergencyFund: !!a.emergency,
        },
      },
    });
  });
  list.push({ key: 'meta', action: { type: 'meta/update', patch: { onboarded: true } } });
  return list;
}

function finishFlow(ctx, D, dest, api) {
  if (D.busy) return;
  for (const s of ['income', 'accounts', 'zakat']) {
    if (!validate(ctx, D, s)) { api.go(STEPS.findIndex((x) => x.id === s)); return; }
  }
  D.busy = true;
  D.error = '';
  for (const step of buildActions(ctx, D)) {
    if (D.applied[step.key]) continue;
    const r = ctx.dispatch(step.action);
    if (!r.ok) {
      D.busy = false;
      D.error = r.error || 'حصل خطأ غير متوقع، جرّب تاني';
      api.rerender();
      return;
    }
    D.applied[step.key] = true;
  }
  Object.keys(ctx.viewState).forEach((k) => { delete ctx.viewState[k]; });
  ctx.toast('جاهز! أهلًا بيك في ميزان', { type: 'success' });
  ctx.navigate(dest);
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export const view = {
  id: 'onboarding',
  title: 'أهلًا بيك في ميزان',
  icon: 'sparkles',
  render(ctx) {
    const D = draftOf(ctx);
    const id = STEPS[D.step].id;
    const api = {
      rerender: () => ctx.rerender(),
      go: (n) => {
        D.step = Math.max(0, Math.min(LAST, n));
        D.error = '';
        ctx.rerender();
        if (typeof window !== 'undefined') {
          window.scrollTo(0, 0);
          setTimeout(() => { const t = document.querySelector('.onboarding .onboarding-title, .onboarding .onboarding-hero-title'); if (t) t.focus({ preventScroll: true }); }, 80);
        }
      },
      loadDemo: () => {
        const r = ctx.dispatch({ type: 'state/replace', state: buildDemoState({ today: ctx.today }) });
        if (!r.ok) { ctx.toast(r.error || 'حصل خطأ غير متوقع، جرّب تاني', { type: 'danger' }); return; }
        Object.keys(ctx.viewState).forEach((k) => { delete ctx.viewState[k]; });
        ctx.navigate('dashboard');
      },
      finish: (dest) => finishFlow(ctx, D, dest, api),
    };

    const next = () => {
      if (id === 'risk' && D.qi < RISK_QUESTIONS.length) {
        if (D.answers[RISK_QUESTIONS[D.qi].id] === undefined) { ctx.toast('اختار إجابة الأول', { type: 'warning' }); return; }
        D.qi += 1; ctx.rerender(); return;
      }
      if (!validate(ctx, D, id)) { ctx.rerender(); return; }
      api.go(D.step + 1);
    };
    const back = () => {
      if (id === 'risk' && D.qi > 0) { D.qi -= 1; ctx.rerender(); return; }
      api.go(D.step - 1);
    };
    const skip = () => {
      if (id === 'welcome') { api.go(LAST); return; }
      resetStep(D, id);
      api.go(D.step + 1);
    };

    const body = RENDER[id](ctx, D, api);
    const nextLabel = id === 'risk' && D.qi < RISK_QUESTIONS.length ? 'السؤال اللي بعده' : 'التالي';

    const top = h('header.onboarding-top',
      h('div.onboarding-brand', h('span.onboarding-brand-mark', icon('scale', { size: 18 })), h('span', APP_NAME)),
      id !== 'ready' ? button('تخطّي', { variant: 'ghost', size: 'sm', onClick: skip }) : null);
    const progress = h('div.onboarding-progress', { role: 'progressbar', attrs: { 'aria-valuemin': '1', 'aria-valuemax': String(STEPS.length), 'aria-valuenow': String(D.step + 1), 'aria-label': 'تقدم الإعداد' } },
      h('div.onboarding-bars', STEPS.map((s, i) => h('span.onboarding-bar', { class: i < D.step ? 'is-done' : i === D.step ? 'is-current' : '' }))),
      h('p.onboarding-progress-text', digitize(`الخطوة ${D.step + 1} من ${STEPS.length}`), ' · ', STEPS[D.step].title));
    const footer = id === 'welcome' || id === 'ready'
      ? (id === 'ready' ? h('footer.onboarding-footer', button('رجوع', { variant: 'ghost', icon: 'chevronRight', onClick: back })) : null)
      : h('footer.onboarding-footer',
        button('رجوع', { variant: 'ghost', size: 'lg', icon: 'chevronRight', onClick: back }),
        button(nextLabel, { variant: 'primary', size: 'lg', icon: 'chevronLeft', cls: 'onboarding-next', onClick: next }));

    return h('div.onboarding',
      top,
      id !== 'welcome' ? progress : null,
      h('div.onboarding-card', body),
      footer);
  },
};
