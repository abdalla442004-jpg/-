// Holding form: pick an asset class (cards with its contract and conditions), then the details.
// Built once; owns its DOM until closed. Fresh data comes from ctx.store.getState().
import { h } from '../dom.js';
import { icon } from '../icons.js';
import {
  field, input, textarea, amountInput, quantityInput, dateInput, select, segmented, toggle, readForm, setErrors, currencySelect,
} from '../components/form.js';
import { alertBox, badge, details } from '../components/widgets.js';
import { sourceLinks } from '../components/sourceLinks.js';
import { pct, currencyName, digitize } from '../format.js';
import {
  ASSET_CLASSES, UNITS, LIQUIDITY_LEVELS, SHARIA_STATUS, PROHIBITED_INSTRUMENTS,
} from '../../core/constants.js';
import { isCurrencyCode, CURRENCIES } from '../../core/currencies.js';
import { sourcesFor, sourceIdsForClaims } from '../../core/sources.js';
import { isValidISO } from '../../core/dates.js';
import { ZAKAT_SHARES_CLAIMS } from '../../domain/zakat.js';
import { expectedReturnFor } from '../../domain/portfolio.js';
import {
  formModal, applyError, setSelectOptions, isMoneyUnit, currencyOf, unitLabel, openMetalPricesForm,
} from './investTxForm.js';

const RISK_LABELS = { 1: 'مخاطرة منخفضة جدًا', 2: 'مخاطرة منخفضة', 3: 'مخاطرة متوسطة', 4: 'مخاطرة مرتفعة', 5: 'مخاطرة مرتفعة جدًا' };
const SHARIA_NOTES = {
  compliant: 'الاستثمار ده متوافق مع الشريعة حسب فحصك أنت. لو في أي شك راجع هيئة الرقابة الشرعية للجهة اللي بتستثمر فيها.',
  review: 'محتاج مراجعة شرعية قبل ما تكمل فيه. هنفضل نذكّرك بيه في شاشة الاستثمارات لحد ما تتأكد وتغيّر الحالة.',
  noncompliant: 'غير متوافق حسب قواعد ميزان: اخرج منه في أقرب فرصة، وتخلّص من أرباحه المحققة بنية التطهير (مش الصدقة)، واكتفِ برأس مالك.',
};
const PURIFY_CLASSES = ['stock', 'equity_fund', 'business', 'other'];
const SHORT_RISKY = 2; // emergency money should stay at this risk level or lower

/**
 * What a class card says about its return (also the investments screen's starters): foreign currency has none of its
 * own, it is a hedge against the base currency falling; a compliant class the expected return the app uses for it
 * (the user's setting, else the class default); else nothing (null).
 */
export function classReturnNote(key, c, base, settings) {
  if (key === 'foreign_currency') return `مفيش عائد: ده تحوّط من نزول ال${(CURRENCIES[base] || CURRENCIES.EGP).short}، مش استثمار`;
  return c.status === 'compliant' ? `عائد متوقع ~${pct(expectedReturnFor(key, settings), 0)}` : null;
}

/** Compact links to the verified sources of a condition or a prohibited item (null when it names no outside body). */
const sourcesOf = (ids) => (ids && ids.length ? sourceLinks(sourcesFor(ids), { compact: true }) : null);

/** openHoldingForm(ctx, { holding, prefill: { assetClass, bucket, goalId, name, currency }, onSaved }) */
export function openHoldingForm(ctx, { holding, prefill = {}, onSaved } = {}) {
  const state0 = ctx.store.getState();
  const base = currencyOf(state0, {});
  const editing = !!holding;
  const hasTxs = editing && state0.transactions.some((t) => t.holdingId === holding.id);
  const goals = state0.goals.filter((g) => !g.archived || (holding && holding.goalId === g.id));
  const moneyKey = UNITS.money ? 'money' : 'egp';
  const normUnit = (u) => (u === 'egp' && UNITS.money ? 'money' : u);

  let assetClass = editing ? holding.assetClass : (ASSET_CLASSES[prefill.assetClass] ? prefill.assetClass : null);
  let picked = !!assetClass;
  let cur = editing ? currencyOf(state0, holding) : (isCurrencyCode(prefill.currency) ? prefill.currency : base);
  const src = editing ? holding : {};

  const cls = () => ASSET_CLASSES[assetClass] || ASSET_CLASSES.other;

  // ----- class picker ------------------------------------------------------------------------
  const cardEls = new Map();
  const picker = h('div.hf-picker', { role: 'radiogroup', attrs: { 'aria-label': 'نوع الاستثمار' } });
  for (const [key, c] of Object.entries(ASSET_CLASSES)) {
    const ret = classReturnNote(key, c, base, state0.settings);
    const el = h('button.hf-class', {
      type: 'button', role: 'radio', dataset: { value: key }, style: { '--hf-color': c.color },
      onClick: () => choose(key),
    },
    h('span.hf-class-icon', h('span.emoji', { attrs: { 'aria-hidden': 'true' } }, c.icon)),
    h('span.hf-class-main',
      h('span.hf-class-title', c.label),
      h('span.hf-class-meta',
        h('span', RISK_LABELS[c.risk] || ''), h('span.hf-dot', '·'), h('span', LIQUIDITY_LEVELS[c.liquidity].label),
        ret ? h('span.hf-dot', '·') : null,
        ret ? h('span', ret) : null),
      h('span.hf-class-desc', c.desc)));
    cardEls.set(key, el);
    picker.appendChild(el);
  }
  const paintPicker = () => {
    for (const [key, el] of cardEls) {
      el.classList.toggle('is-active', key === assetClass);
      el.setAttribute('aria-checked', String(key === assetClass));
    }
  };

  const summary = h('div.hf-summary', { hidden: true });
  const conditions = h('div.hf-conditions');

  // ----- controls ----------------------------------------------------------------------------
  const nameCtl = input({ name: 'name', value: editing ? holding.name : (prefill.name || ''), placeholder: 'مثال: صندوق نقدي إسلامي', maxLength: 80 });
  const instCtl = input({ name: 'institution', value: src.institution || '', placeholder: 'البنك أو الشركة (اختياري)', maxLength: 80 });
  const curCtl = currencySelect({ name: 'currency', value: cur, disabled: hasTxs, onChange: (c) => { cur = c; paintCurrency(); } });
  const unitCtl = select({ name: 'unit', options: [], onChange: () => paint() });
  const karatCtl = segmented({
    name: 'karat', value: String(src.karat || 21),
    options: [{ value: '24', label: 'عيار 24' }, { value: '21', label: 'عيار 21' }, { value: '18', label: 'عيار 18' }],
    onChange: () => paint(),
  });
  const pricingCtl = segmented({
    name: 'pricingMode', value: src.priceSource && src.priceSource !== 'manual' ? 'metal' : (editing ? 'manual' : 'metal'),
    options: [{ value: 'metal', label: 'من أسعار المعادن' }, { value: 'manual', label: 'أحدّثه يدويًا' }],
    onChange: () => paint(),
  });
  const hadOpening = editing && (holding.openingQuantity > 0 || holding.openingCost > 0);
  const openingToggle = toggle({ name: 'hasOpening', checked: hadOpening, label: 'عندي الاستثمار ده من قبل ما أستخدم ميزان', onChange: () => paint() });
  const openQtyCtl = quantityInput({ name: 'openingQuantity', unit: 'وحدة', value: hadOpening ? holding.openingQuantity : undefined });
  const openCostCtl = amountInput({ name: 'openingCost', currency: cur, value: hadOpening ? holding.openingCost : undefined, allowZero: true });
  const openDateCtl = dateInput({ name: 'openingDate', value: editing && holding.openingDate ? holding.openingDate : ctx.today });
  const priceCtl = amountInput({ name: 'price', currency: cur, value: editing && holding.price > 0 ? Math.round(holding.price) : undefined });
  const priceDateCtl = dateInput({ name: 'priceDate', value: editing && holding.priceDate ? holding.priceDate : ctx.today });
  const returnCtl = input({
    name: 'expectedReturnPct', type: 'number', step: '0.1', min: '0', max: '100', inputMode: 'decimal',
    value: editing && holding.expectedReturnPct !== null && holding.expectedReturnPct !== undefined ? String(holding.expectedReturnPct) : '',
  });
  const maturityCtl = dateInput({ name: 'maturityDate', value: editing && holding.maturityDate ? holding.maturityDate : '' });
  const liquidityCtl = segmented({
    name: 'liquidity', value: src.liquidity || 'short',
    options: Object.entries(LIQUIDITY_LEVELS).map(([value, l]) => ({ value, label: l.label })),
  });
  const initialBucket = editing ? (holding.goalId ? 'goal' : holding.bucket === 'emergency' ? 'emergency' : 'long')
    : (prefill.goalId ? 'goal' : prefill.bucket === 'emergency' ? 'emergency' : 'long');
  const bucketOptions = [{ value: 'long', label: 'طويل الأجل' }, { value: 'emergency', label: 'طوارئ' }];
  if (goals.length) bucketOptions.push({ value: 'goal', label: 'هدف' });
  const bucketCtl = segmented({ name: 'bucketChoice', value: initialBucket === 'goal' && !goals.length ? 'long' : initialBucket, options: bucketOptions, onChange: () => paint() });
  const goalCtl = select({
    name: 'goalId', value: (editing ? holding.goalId : prefill.goalId) || (goals[0] && goals[0].id) || '',
    options: goals.map((g) => ({ value: g.id, label: g.name })),
  });
  const shariaCtl = segmented({
    name: 'shariaStatus', value: src.shariaStatus || null,
    options: Object.entries(SHARIA_STATUS).map(([value, s]) => ({ value, label: s.label })),
    onChange: () => paint(),
  });
  const UNKNOWN_PURIFY = ['stock', 'equity_fund'];
  const purifyUnknownInit = editing ? holding.purificationPct == null : UNKNOWN_PURIFY.includes(assetClass);
  const purifyCtl = input({
    name: 'purificationPct', type: 'number', step: '0.1', min: '0', max: '100', inputMode: 'decimal',
    value: editing && holding.purificationPct != null ? String(holding.purificationPct) : '0', disabled: purifyUnknownInit,
  });
  const purifyUnknownCtl = toggle({
    name: 'purifyUnknown', checked: purifyUnknownInit, label: 'مش عارف نسبة التطهير',
    onChange: (on) => { purifyCtl.disabled = on; paint(); },
  });
  const zakatPctCtl = input({ name: 'zakatablePct', type: 'number', step: '1', min: '0', max: '100', inputMode: 'decimal', value: editing ? String(holding.zakatablePct) : '100' });
  const estateInit = editing && holding.assetClass === 'real_estate' && holding.zakatablePct > 0 ? 'trade' : 'use';
  const purposeCtl = segmented({
    name: 'realEstatePurpose', value: estateInit,
    options: [{ value: 'use', label: 'سكن أو إيجار' }, { value: 'trade', label: 'بنية التجارة: إعادة البيع والربح' }],
    onChange: (v) => { zakatPctCtl.value = v === 'trade' ? '100' : '0'; paint(); },
  });
  const jewelryCtl = toggle({ name: 'isPersonalJewelry', checked: !!src.isPersonalJewelry, label: 'ده حُلي للاستعمال الشخصي (مش للادخار)', onChange: () => paint() });
  const notesCtl = textarea({ name: 'notes', value: src.notes || '', rows: 2, placeholder: 'ملاحظات (اختياري)' });

  // ----- fields ------------------------------------------------------------------------------
  const note = (t) => h('p.field-hint', t);
  const fName = field({ label: 'اسم الاستثمار', control: nameCtl, name: 'name', required: true });
  const fInst = field({ label: 'الجهة (بنك أو شركة)', control: instCtl, name: 'institution' });
  const fCur = field({ label: 'العملة', control: curCtl, name: 'currency', hint: hasTxs ? 'مقفولة لأن عليه معاملات. لو عايز عملة تانية أنشئ استثمار جديد.' : 'عملة الأسعار والمبالغ والمعاملات اللي هتسجلها على الاستثمار ده.' });
  const fUnit = field({ label: 'وحدة القياس', control: unitCtl, name: 'unit' });
  const fKarat = field({ label: 'عيار الذهب', control: karatCtl, name: 'karat' });
  const fPricing = field({ label: 'طريقة التسعير', control: pricingCtl, name: 'pricingMode' });
  const metalNote = h('div.hf-metal-note');
  const fOpenQty = field({ label: 'الكمية اللي عندك', control: openQtyCtl, name: 'openingQuantity', required: true });
  const fOpenCost = field({ label: 'اللي دفعته فيها (التكلفة)', control: openCostCtl, name: 'openingCost', hint: 'لو معرفتش بالظبط اكتب تقدير. بنحسب بيه العائد.' });
  const fOpenDate = field({ label: 'اشتريتها إمتى (تقريبًا)', control: openDateCtl, name: 'openingDate' });
  const openingBox = h('div.hf-box', fOpenQty, fOpenCost, fOpenDate);
  const fPrice = field({ label: 'سعر الوحدة الحالي', control: priceCtl, name: 'price', hint: 'اختياري. من غيره بنقيّم الاستثمار بتكلفته لحد ما تحدّث السعر.' });
  const fPriceDate = field({ label: 'تاريخ السعر', control: priceDateCtl, name: 'priceDate' });
  const priceBox = h('div.hf-box', fPrice, fPriceDate);
  const fReturn = field({ label: 'العائد السنوي المتوقع % (اختياري)', control: returnCtl, name: 'expectedReturnPct', hint: ' ' });
  const fMaturity = field({ label: 'تاريخ الاستحقاق (لو فيه)', control: maturityCtl, name: 'maturityDate' });
  const fLiquidity = field({ label: 'السيولة', control: liquidityCtl, name: 'liquidity' });
  const bucketHint = h('p.field-hint');
  const fBucket = field({ label: 'الغرض منه', control: bucketCtl, name: 'bucketChoice' });
  const fGoal = field({ label: 'الهدف', control: goalCtl, name: 'goalId' });
  const shariaNote = h('div.hf-sharia-note');
  const fSharia = field({ label: 'الحالة الشرعية', control: shariaCtl, name: 'shariaStatus' });
  const fPurify = field({ label: 'نسبة التطهير %', control: purifyCtl, name: 'purificationPct', hint: 'نسبة الإيراد غير المشروع في الشركة أو الصندوق (بتتعلن في تقارير الفحص الشرعي). بنحسب منها اللي لازم تتخلص منه من الأرباح.' });
  const fPurifyUnknown = field({ label: '', control: purifyUnknownCtl, name: 'purifyUnknown', hint: 'لو معرفتش النسبة، هنفكرك تحددها أول ما يوصلك ربح من الاستثمار ده.' });
  const fPurpose = field({ label: 'الغرض من العقار', control: purposeCtl, name: 'realEstatePurpose' });
  const zakatHint = h('div.field-hint.hf-zakat-hint');
  const fZakat = field({ label: 'نسبة الزكاة %', control: zakatPctCtl, name: 'zakatablePct' });
  const fJewelry = field({ label: '', control: jewelryCtl, name: 'isPersonalJewelry' });
  const fNotes = field({ label: 'ملاحظات', control: notesCtl, name: 'notes' });

  const prohibited = details({
    summary: 'استثمارات مش بنرشحها أبدًا (راجعها قبل ما تكمل)',
    // an item whose reason names a standard, a resolution or a fatwa links its verified sources under it
    children: h('ul.hf-prohibited', PROHIBITED_INSTRUMENTS.map((p) => h('li', h('strong', p.name), h('span', ` — ${p.reason}`),
      p.alternative ? h('span.hf-alt', `البديل: ${p.alternative}`) : null, sourcesOf(p.sourceIds)))),
  });
  const otherWarn = h('div.hf-other', alertBox({
    tone: 'warning', title: 'استثمار آخر: لازم تراجعه شرعيًا',
    message: 'ضبطنا الحالة الشرعية على "يحتاج مراجعة". اتأكد إنه خالي من الربا والغرر والميسر وإن نشاطه مباح، وبعدين غيّر الحالة.',
  }), prohibited);

  const detailsBox = h('div.hf-details',
    h('h3.hf-section', 'البيانات الأساسية'), fName, fInst,
    h('div.form-row', fCur, fUnit),
    fKarat, fPricing, metalNote,
    h('h3.hf-section', 'اللي عندك دلوقتي'),
    openingToggle, openingBox, priceBox,
    h('h3.hf-section', 'العائد والسيولة'),
    h('div.form-row', fReturn, fMaturity), fLiquidity,
    h('h3.hf-section', 'الغرض من الاستثمار'),
    fBucket, bucketHint, fGoal,
    h('h3.hf-section', 'الشرع والزكاة'),
    otherWarn, fSharia, shariaNote, fPurify, fPurifyUnknown, fPurpose, fZakat, zakatHint, fJewelry, h('h3.hf-section', 'تفاصيل إضافية'), fNotes);
  detailsBox.hidden = true;

  const changeBtn = h('button.btn.btn-ghost.btn-sm', { type: 'button', onClick: () => { picked = false; paint(); } }, 'تغيير النوع');
  const chooseTitle = h('h3.hf-section.hf-pick-title', 'اختار نوع الاستثمار');
  // novalidate as an attribute (h() writes a noValidate prop as a no-validate attribute): else the browser's own checks
  // (max, min, step) block the submit silently, before save() can show its Arabic message
  const form = h('form.form.hf-form', { attrs: { novalidate: true }, onSubmit: (e) => { e.preventDefault(); save(); } },
    chooseTitle, picker, summary, conditions, detailsBox);

  // ----- behaviour ---------------------------------------------------------------------------
  function choose(key) {
    const first = !picked || assetClass !== key;
    assetClass = key;
    picked = true;
    if (first) applyClassDefaults();
    paint();
    summary.scrollIntoView && summary.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Units offered: not the legacy ones (old data's 'egp' is 'money' now), unless it is the unit already chosen; and not
   * 'ريال' in a riyal holding, where it is the same as the currency's own unit (the first option).
   */
  function unitOptions(keep) {
    return Object.keys(UNITS)
      .filter((k) => k === keep || (!UNITS[k].legacy && !(k === 'sar' && cur === 'SAR')))
      .map((k) => ({ value: k, label: isMoneyUnit(k) ? currencyName(cur) : UNITS[k].label }));
  }

  function applyClassDefaults() {
    const c = cls();
    const unit = normUnit(editing && holding.assetClass === assetClass ? holding.unit : c.unit);
    setSelectOptions(unitCtl, unitOptions(unit), unit);
    liquidityCtl.value = editing && holding.assetClass === assetClass ? holding.liquidity : c.liquidity;
    const same = editing && holding.assetClass === assetClass;
    // business: no silent 100%, the user has to enter the zakatable share
    zakatPctCtl.value = same ? String(holding.zakatablePct) : assetClass === 'business' ? '' : String(c.zakatablePct);
    if (!same && assetClass === 'real_estate') { purposeCtl.value = 'use'; zakatPctCtl.value = '0'; }
    if (!same) {
      const unknown = UNKNOWN_PURIFY.includes(assetClass);
      purifyUnknownCtl.checked = unknown;
      purifyCtl.disabled = unknown;
    }
    if (!editing || holding.assetClass !== assetClass) {
      shariaCtl.value = c.status;
      expectedPlaceholder();
      if (assetClass === 'gold') pricingCtl.value = 'metal';
    } else if (!shariaCtl.value) shariaCtl.value = c.status;
    expectedPlaceholder();
  }

  function expectedPlaceholder() {
    // the default the domain uses when the field is left empty (a fixed 0 for foreign currency, whatever is saved)
    const def = expectedReturnFor(ASSET_CLASSES[assetClass] ? assetClass : 'other', ctx.store.getState().settings);
    returnCtl.placeholder = `${def}`;
    fReturn.querySelector('.field-hint').textContent = `سيبه فاضي ونستخدم المتوقع الافتراضي (${pct(def, 0)}). العائد دايمًا "متوقع" وغير مضمون.`;
  }

  function paintCurrency() {
    for (const c of [openCostCtl, priceCtl]) c.setCurrency(cur, { silent: true });
    const unit = unitCtl.value;
    setSelectOptions(unitCtl, unitOptions(editing && unit === normUnit(holding.unit) ? unit : null), unit);
    paint();
  }

  const metalOf = () => assetClass === 'gold' || assetClass === 'silver';
  function usesMetal() { return metalOf() && pricingCtl.value === 'metal' && unitCtl.value === 'gram'; }

  function paint() {
    paintPicker();
    const c = cls();
    const showDetails = picked;
    picker.hidden = picked;
    chooseTitle.hidden = picked;
    summary.hidden = !picked;
    conditions.hidden = !picked;
    detailsBox.hidden = !showDetails;
    if (!picked) return;
    // summary + contract and conditions
    summary.replaceChildren(
      h('span.hf-class-icon', { style: { '--hf-color': c.color } }, h('span.emoji', c.icon)),
      h('div.hf-summary-main', h('strong', c.label), h('span.muted.small', `${RISK_LABELS[c.risk]} · ${LIQUIDITY_LEVELS[c.liquidity].label}`)),
      changeBtn);
    conditions.replaceChildren(...[
      c.contract ? h('p.hf-contract', h('strong', 'نوع العقد: '), c.contract) : null,
      // a condition that names a standard, a resolution or a fatwa links its verified sources right under it
      h('ul.hf-checklist', c.conditions.map((t, i) => h('li', icon('check', { size: 16 }),
        h('div.hf-check-text', h('span', t), sourcesOf(c.conditionSourceIds && c.conditionSourceIds[i]))))),
      c.examples && c.examples.length ? h('p.small.muted', `أمثلة: ${c.examples.join(' • ')}`) : null,
    ].filter(Boolean));
    otherWarn.hidden = assetClass !== 'other';
    const unit = unitCtl.value;
    const money_ = isMoneyUnit(unit);
    const label = unitLabel(unit, cur);
    // gold / silver
    fKarat.hidden = assetClass !== 'gold';
    fPricing.hidden = !metalOf() || unit !== 'gram';
    const auto = usesMetal();
    metalNote.hidden = !metalOf();
    metalNote.replaceChildren();
    if (metalOf()) {
      const mp = ctx.store.getState().settings;
      const mcur = isCurrencyCode(mp.metalPricesCurrency) ? mp.metalPricesCurrency : 'EGP';
      const key = assetClass === 'silver' ? 'silver' : `gold${karatCtl.value}`;
      const missing = !(mp.metalPrices && mp.metalPrices[key] > 0);
      metalNote.appendChild(alertBox({
        tone: auto && missing ? 'warning' : 'info',
        title: auto ? (missing ? 'سعر الجرام لسه مش مسجل' : 'السعر بيتحسب تلقائيًا') : 'سعر يدوي',
        message: auto
          ? `بنحسب القيمة من سعر الجرام اللي في أسعار المعادن، وبيتحوّل من ${currencyName(mcur)} لعملة الاستثمار (${currencyName(cur)}) بسعر الصرف.`
          : 'هتحدّث سعر الوحدة بنفسك (مفيد لو القطعة بتتسعّر مختلف عن الجرام، زي الجنيه الذهب).',
        action: auto && missing ? { label: 'سجّل الأسعار', onClick: () => openMetalPricesForm(ctx) } : undefined,
      }));
    }
    // opening position
    const opening = openingToggle.checked;
    openingBox.hidden = !opening;
    setLabelText(fOpenQty, money_ ? `المبلغ اللي عندك (${currencyName(cur)})` : `الكمية اللي عندك (${label})`);
    fOpenQty.hidden = money_;
    setLabelText(fOpenCost, money_ ? `المبلغ اللي عندك (${currencyName(cur)})` : 'اللي دفعته فيها (التكلفة)');
    openQtyCtl.querySelector('.numeric-unit') && (openQtyCtl.querySelector('.numeric-unit').textContent = label);
    // manual price
    priceBox.hidden = auto || money_;
    setLabelText(fPrice, `سعر الـ${label} الحالي`);
    // sharia / purification / zakat
    const status = shariaCtl.value || c.status;
    shariaNote.replaceChildren(alertBox({ tone: SHARIA_STATUS[status].tone === 'success' ? 'success' : SHARIA_STATUS[status].tone, message: SHARIA_NOTES[status] }));
    fPurify.hidden = !(PURIFY_CLASSES.includes(assetClass) || status !== 'compliant');
    const canUnknown = UNKNOWN_PURIFY.includes(assetClass);
    fPurifyUnknown.hidden = fPurify.hidden || !canUnknown;
    purifyCtl.disabled = canUnknown && purifyUnknownCtl.checked;
    fPurpose.hidden = assetClass !== 'real_estate';
    fJewelry.hidden = !metalOf();
    const jewelry = metalOf() && jewelryCtl.checked;
    fZakat.hidden = jewelry;
    setLabelText(fZakat, assetClass === 'business' ? 'نسبة الأموال الزكوية من قيمة حصتك %' : 'نسبة الزكاة %');
    const shares = assetClass === 'stock' || assetClass === 'equity_fund';
    const hint = shares
      // the two views on shares held long term, with their verified sources; profit only applies under each view's own
      // condition (a non-commercial company in fatwa 8767, no zakatable assets in SS 35 and IIFA 121); 100% is
      // Mizan's precaution
      ? `لو شايل الأسهم أو الصندوق للاقتناء طويل الأجل ففي زكاتها رأيين: على نصيبك من الأصول الزكوية للشركة (اسأل الشركة أو الصندوق عن النسبة)، أو في الربح بس لو الشركة مش تجارية أو ما عندهاش أصول زكوية (وساعتها خليها ${pct(0, 0)}). لو مش متأكد سيبها ${pct(100, 0)}، ودي احتياط من ميزان.`
      // real estate bought for trade: zakat every hawl is Mizan's rule, and scholars differ on it (no one named)
      : assetClass === 'real_estate' ? `السكن أو الإيجار: لا زكاة في قيمة العقار، والزكاة في الإيجار اللي وفّرته بس (${pct(0, 0)}). والعقار اللي اشتريته بنية التجارة قاعدة ميزان إنه يتزكّى كل حول بقيمته السوقية (${pct(100, 0)}) حتى لو لسه ما عرضتهوش للبيع، والعلماء مختلفين في المسألة دي. تقدر تعدّل النسبة.`
        : assetClass === 'business' ? `لازم تكتب النسبة: بس الأموال الزكوية في المشروع هي اللي بتتحسب (النقد والديون المرجوة والبضاعة)، من غير المعدات والمباني والأثاث والسيارات. لو المشروع بيخرج الزكاة عنك اكتب ${digitize('0')}.`
          : 'النسبة اللي بتدخل في وعاء الزكاة من قيمة الاستثمار.';
    zakatHint.replaceChildren(...[
      h('span', jewelry
        // the disputed case names no school: Mizan follows the user's own choice
        ? 'الحُلي المستعمل: في زكاته خلاف معروف بين العلماء، وميزان بيتبع اختيارك في إعدادات الزكاة.'
        : hint),
      shares && !jewelry ? sourcesOf(sourceIdsForClaims(ZAKAT_SHARES_CLAIMS)) : null,
    ].filter(Boolean));
    zakatHint.hidden = false;
    // bucket
    const bucket = bucketCtl.value;
    fGoal.hidden = bucket !== 'goal';
    const risky = bucket === 'emergency' && (c.risk > SHORT_RISKY || c.liquidity === 'locked');
    bucketHint.hidden = !risky;
    bucketHint.textContent = risky ? 'تنبيه: صندوق الطوارئ لازم يبقى سائل وقليل المخاطرة. النوع ده ممكن مايناسبش.' : '';
    bucketHint.className = 'field-hint hf-warn';
  }

  function setLabelText(fieldEl, text) {
    const l = fieldEl.querySelector('.field-label');
    if (l && l.firstChild) l.firstChild.textContent = text;
  }

  // ----- save --------------------------------------------------------------------------------
  function save() {
    if (!picked) { setErrors(form, {}); ctx.toast('اختار نوع الاستثمار الأول', { type: 'warning' }); return; }
    const v = readForm(form);
    const c = cls();
    const unit = v.unit;
    const money_ = isMoneyUnit(unit);
    const auto = usesMetal();
    const errs = {};
    if (!String(v.name || '').trim()) errs.name = 'اكتب اسم الاستثمار';
    let openingQuantity = 0;
    let openingCost = 0;
    if (v.hasOpening) {
      if (money_) {
        if (!v.openingCost) errs.openingCost = 'اكتب المبلغ اللي عندك';
        else { openingCost = v.openingCost; openingQuantity = v.openingCost / 100; }
      } else {
        if (!v.openingQuantity) errs.openingQuantity = 'اكتب الكمية اللي عندك';
        else openingQuantity = v.openingQuantity;
        openingCost = v.openingCost || 0;
      }
      if (!isValidISO(v.openingDate)) errs.openingDate = 'اختار تاريخ صحيح';
    }
    for (const k of ['expectedReturnPct', 'purificationPct', 'zakatablePct']) {
      if (v[k] !== null && v[k] !== undefined && (v[k] < 0 || v[k] > 100)) errs[k] = 'النسبة لازم تكون بين 0 و100';
    }
    if (assetClass === 'business' && (v.zakatablePct === null || v.zakatablePct === undefined)) {
      errs.zakatablePct = 'اكتب نسبة الأموال الزكوية من قيمة حصتك (لو المشروع بيخرج الزكاة عنك اكتب 0)';
    }
    if (v.bucketChoice === 'goal' && !v.goalId) errs.goalId = 'اختار الهدف';
    if (Object.keys(errs).length) { setErrors(form, errs); return; }

    let priceSource = 'manual';
    if (auto) priceSource = assetClass === 'silver' ? 'silver' : `gold${v.karat || 21}`;
    const bucketChoice = v.bucketChoice;
    const data = {
      name: String(v.name).trim(),
      assetClass,
      institution: String(v.institution || '').trim(),
      unit,
      karat: assetClass === 'gold' ? Number(v.karat || 21) : null,
      openingQuantity,
      openingCost,
      openingDate: v.hasOpening ? v.openingDate : (editing && holding.openingDate ? holding.openingDate : ctx.today),
      priceSource,
      expectedReturnPct: v.expectedReturnPct === null || v.expectedReturnPct === undefined || v.expectedReturnPct === '' ? null : Number(v.expectedReturnPct),
      maturityDate: isValidISO(v.maturityDate) ? v.maturityDate : null,
      liquidity: v.liquidity,
      bucket: bucketChoice === 'emergency' ? 'emergency' : bucketChoice === 'long' ? 'long' : null,
      goalId: bucketChoice === 'goal' ? v.goalId : null,
      shariaStatus: v.shariaStatus || c.status,
      purificationPct: UNKNOWN_PURIFY.includes(assetClass) && v.purifyUnknown ? null : (Number(v.purificationPct) || 0),
      zakatablePct: v.zakatablePct === null || v.zakatablePct === undefined ? c.zakatablePct : Number(v.zakatablePct),
      isPersonalJewelry: metalOf() ? !!v.isPersonalJewelry : false,
      notes: String(v.notes || '').trim(),
    };
    if (!hasTxs) data.currency = v.currency;
    // price: money units are valued at 1 per unit; metal prices come from the settings; others from the user
    if (money_) {
      if (!(editing && holding.price > 0)) { data.price = 100; data.priceDate = ctx.today; }
    } else if (!auto && v.price) {
      const prices = (editing ? holding.prices || [] : []).filter((p) => p.date !== v.priceDate);
      const pdate = isValidISO(v.priceDate) ? v.priceDate : ctx.today;
      data.price = v.price;
      data.priceDate = pdate;
      data.prices = [...prices.filter((p) => p.date !== pdate), { date: pdate, price: v.price }];
    }
    const res = editing
      ? ctx.dispatch({ type: 'holding/update', id: holding.id, patch: data })
      : ctx.dispatch({ type: 'holding/add', holding: data });
    if (!res.ok) { applyError(ctx, form, res); return; }
    const saved = editing
      ? res.state.holdings.find((x) => x.id === holding.id)
      : res.state.holdings[res.state.holdings.length - 1];
    modal.close(saved);
    ctx.toast(editing ? 'اتحفظت التعديلات' : 'اتضاف الاستثمار', { type: 'success' });
    if (onSaved) onSaved(saved);
  }

  // ----- init --------------------------------------------------------------------------------
  const modal = formModal({
    title: editing ? 'تعديل الاستثمار' : 'استثمار جديد', form, size: 'lg', submitLabel: editing ? 'حفظ التعديلات' : 'إضافة الاستثمار',
  });
  if (picked) {
    const unit = normUnit(editing ? holding.unit : cls().unit);
    setSelectOptions(unitCtl, unitOptions(unit), unit);
    if (!editing) applyClassDefaults();
    if (!editing && assetClass === 'other') shariaCtl.value = 'review';
    expectedPlaceholder();
  } else {
    setSelectOptions(unitCtl, unitOptions(), moneyKey);
  }
  paint();
  return modal;
}

/** Badge for a Sharia status (used by the holdings list). */
export function shariaBadge(status) {
  const st = SHARIA_STATUS[status] || SHARIA_STATUS.review;
  return badge(st.label, st.tone);
}
