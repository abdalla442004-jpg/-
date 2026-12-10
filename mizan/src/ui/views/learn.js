// الدليل الشرعي: a calm, organized Sharia guide inside the app (SPEC §11).
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { num, pct, money, date, hijri, digitize } from '../format.js';
import {
  pageHeader, card, badge, button, alertBox, detailsKey, kv,
} from '../components/widgets.js';
import { sourceLinks } from '../components/sourceLinks.js';
import { openMetalPricesForm } from '../forms/investTxForm.js';
import {
  ASSET_CLASSES, PROHIBITED_INSTRUMENTS, SHARIA_DISCLAIMER, EGYPT_IFTA_NOTE, RISK_PROFILES,
  NISAB_GOLD_GRAMS, NISAB_SILVER_GRAMS, ZAKAT_RATE_HIJRI, ZAKAT_RATE_GREGORIAN, ZAKAT_JEWELRY_OPTIONS,
} from '../../core/constants.js';
import { currencyInfo, INDICATIVE_FX } from '../../core/currencies.js';
import { fxStatus, baseCurrency } from '../../core/fx.js';
import { sourcesFor } from '../../core/sources.js';
import { expectedReturnFor } from '../../domain/portfolio.js';
import { nisabInfo } from '../../domain/zakat.js';

// The verified sources (src/core/sources.js) that each section's references line names, linked under it. A line names
// only these (SPEC 15.0); everything else in the section is one of Mizan's Sharia rules and says so.
const REFS = Object.freeze({
  // the asset cards cite all of these: their conditions (ASSET_CLASSES[c].conditionSourceIds), and IIFA 178 behind the
  // sukuk description
  invest: ['aaoifi-ss17', 'aaoifi-ss21', 'iifa-63', 'iifa-84', 'iifa-178', 'ifta-fatwa-3397', 'ifta-fatwa-5075',
    'ifta-fatwa-820', 'ifta-fatwa-4001', 'ifta-fatwa-5018'],
  prohibited: ['aaoifi-ss21', 'iifa-63', 'iifa-84', 'iifa-178', 'ifta-fatwa-5075', 'ifta-fatwa-820', 'ifta-fatwa-4001', 'ifta-fatwa-5018'],
  zakat: ['aaoifi-ss35', 'iifa-28', 'iifa-121', 'ifta-fatwa-8767', 'ifta-fatwa-8087', 'ifta-fatwa-8848'],
  purify: ['aaoifi-ss21'],
  currencies: ['iifa-63', 'iifa-84'],
});

const LIQUIDITY_LABELS = { instant: 'فورية', short: 'خلال أيام', locked: 'مقيّدة بمدة' };
const RISK_LABELS = ['', 'منخفضة جدًا', 'منخفضة', 'متوسطة', 'مرتفعة', 'مرتفعة جدًا'];
const RISK_TONES = ['neutral', 'success', 'success', 'warning', 'danger', 'danger'];

const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const p = (...children) => h('p.learn-p', ...children);
const strong = (t) => h('strong', t);
const ltr = (t) => h('bdi', { dir: 'ltr' }, t);

function checklist(items, { title, tone } = {}) {
  if (!items || !items.length) return null;
  return h('div.learn-checklist', { class: tone ? `is-${tone}` : '' },
    title ? h('div.learn-checklist-title', title) : null,
    h('ul', items.map((t) => h('li', icon('check', { size: 16, cls: 'learn-check-icon' }), h('span', t)))));
}

function bullets(items) {
  return h('ul.learn-bullets', items.map((t) => h('li', t)));
}

function steps(items) {
  return h('ol.learn-steps', items.map((t) => h('li', h('span', t))));
}

function sub(title) { return h('h3.learn-h3', title); }

/** A section's references line; with ids, the verified sources it names are linked under it (sourceLinks). */
function source(text, ids) {
  const line = h('p.learn-source', icon('book', { size: 14 }), h('span', text));
  const links = ids ? sourceLinks(sourcesFor(ids), { compact: true }) : null;
  return links ? h('div.learn-refs', line, links) : line;
}

function linkRow(ctx, links) {
  return h('div.learn-links', links.map((l) => button(l.label, {
    variant: l.variant || 'soft', size: 'sm', icon: l.icon, onClick: () => ctx.navigate(l.route, l.params),
  })));
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function howItWorks(ctx) {
  const s = ctx.state.settings || {};
  const months = Number(s.emergencyMonths) || 6;
  const profile = RISK_PROFILES[s.riskProfile] || RISK_PROFILES.balanced;
  const tiers = [
    { n: 1, title: 'سيولة التشغيل', text: 'فلوس الشهر الجاري لحد المرتب الجاي: مصاريف البيت والفواتير. بتفضل في حساب سهل السحب وما بتتستثمرش.' },
    { n: 2, title: 'التزامات قريبة', text: 'أقساط وإيجارات ودين مستحق ومصاريف معروف ميعادها. بنفصلها عشان ما تتحسبش فلوس فاضية.' },
    { n: 3, title: `صندوق الطوارئ (${num(months, 0)} شهور)`, text: `مصروف ${digitize(String(months))} شهور محطوط في أوعية حلال سائلة (ادخار إسلامي وصندوق نقدي إسلامي) تسحبه في يومين مش أكتر.` },
  ];
  return [
    p('فكرة ميزان بسيطة: سجّل كل جنيه يدخل ويخرج، والتطبيق يقولك كام فلوسك الحرة فعلًا وفين تحطها، من غير ما يلمس فلوسك ولا يطلب بياناتك. كل شيء بيتحسب على جهازك.'),
    sub('طبقات السيولة'),
    h('div.learn-tiers', tiers.map((t) => h('div.learn-tier',
      h('span.learn-tier-n', num(t.n, 0)),
      h('div', h('div.learn-tier-title', t.title), h('p.learn-tier-text', t.text))))),
    sub('الفلوس المركونة'),
    p('اللي يزيد عن الطبقات التلاتة ده هو "الفلوس المركونة": رصيد قاعد في البنك من غير هدف. ميزان بيوزعها بالترتيب ده (الشلال):'),
    steps([
      `أولًا صندوق الطوارئ لحد ما يوصل لـ ${digitize(String(months))} شهور من مصروفك.`,
      'بعده الأهداف حسب أفقها: قصير (سنة أو أقل) في أوعية سائلة، ومتوسط (1 إلى 3 سنين) في شهادات وصكوك وشوية ذهب.',
      `الباقي للمحفظة طويلة الأجل حسب ملفك للمخاطرة${profile ? ` (حاليًا: ${profile.label})` : ''}.`,
    ]),
    s.riskProfile && profile ? alertBox({ tone: 'info', message: `${profile.label}: ${profile.desc} تقدر تغيّر ده من الإعدادات.` }) : null,
    p('كل التوصيات من أصناف حلال بس، والعائد اللي بيتعرض لك دايمًا "متوقع" مش مضمون.'),
    linkRow(ctx, [
      { label: 'وزّع فلوسك', route: 'plan', icon: 'layers' },
      { label: 'الإعدادات', route: 'settings', icon: 'settings', variant: 'ghost' },
    ]),
  ];
}

function assetCard(ctx, key, a) {
  // the return the rest of the app uses: the user's setting, or the class default (fixed for foreign currency)
  const ret = expectedReturnFor(key, ctx.state.settings);
  return h('article.learn-asset', { style: { '--asset-color': a.color } },
    h('header.learn-asset-head',
      h('span.learn-asset-icon.emoji', a.icon),
      h('div.learn-asset-titles', h('h3.learn-asset-title', a.label), a.contract ? h('div.learn-asset-contract', `العقد: ${a.contract}`) : null)),
    h('p.learn-p', a.desc),
    h('div.learn-asset-meta',
      badge(`المخاطرة: ${RISK_LABELS[a.risk] || '—'}`, RISK_TONES[a.risk] || 'neutral'),
      badge(`السيولة: ${LIQUIDITY_LABELS[a.liquidity] || '—'}`, 'info'),
      badge(`عائد متوقع: ${pct(ret, 0)} سنويًا`, 'gold')),
    checklist(a.conditions, { title: 'اتأكد من' }),
    a.examples && a.examples.length ? h('div.learn-examples', h('div.learn-checklist-title', 'أمثلة'), bullets(a.examples)) : null);
}

function halalInvesting(ctx) {
  const entries = Object.entries(ASSET_CLASSES).filter(([, a]) => a.status === 'compliant');
  return [
    p('دي الأصناف اللي بيقترحها ميزان. كل صنف ليه عقد شرعي معروف وشروط لازم تتأكد منها قبل ما تدخل.'),
    alertBox({ tone: 'warning', message: 'العائد المعروض "متوقع" بناءً على أرقام تقريبية تقدر تعدلها في الإعدادات. أرباح المضاربة والمشاركة والصكوك غير مضمونة، وممكن تقل أو تبقى خسارة.' }),
    h('div.learn-assets', entries.map(([k, a]) => assetCard(ctx, k, a))),
    source('المراجع: المعيار الشرعي لأيوفي رقم 17 (صكوك الاستثمار) ورقم 21 (الأوراق المالية)، وقرارات مجمع الفقه الإسلامي الدولي 63 (الأسواق المالية) و84 (الذهب) و178 (الصكوك)، وفتوى دار الإفتاء المصرية 3397 (البيع والشراء في البورصة)، وفتاواها 5075 (الشراء بالهامش) و820 و4001 و5018 (الذهب المصوغ) التي يخالف فيها رأيها اختيار ميزان. وباقي الشروط من قواعد ميزان الشرعية.', REFS.invest),
    linkRow(ctx, [{ label: 'استثماراتي', route: 'investments', icon: 'chart' }]),
  ];
}

function prohibited() {
  return [
    p('دي أدوات ميزان مش هيوصي بيها أبدًا، مع السبب والبديل الحلال لكل واحدة.'),
    h('div.learn-prohibited', PROHIBITED_INSTRUMENTS.map((x) => h('article.learn-prohibit',
      h('h3.learn-prohibit-name', icon('x', { size: 18, cls: 'learn-prohibit-icon' }), h('span', x.name)),
      h('p.learn-p', h('span.learn-label', 'ليه؟ '), x.reason),
      h('p.learn-alt', icon('check', { size: 16, cls: 'learn-check-icon' }), h('span', h('span.learn-label', 'البديل: '), x.alternative))))),
    alertBox({ tone: 'info', message: EGYPT_IFTA_NOTE }),
    source('المراجع: المعيار الشرعي لأيوفي رقم 21 (الأوراق المالية)، وقرارات مجمع الفقه الإسلامي الدولي 63 (الأسواق المالية) و84 (الذهب) و178 (الصكوك)، وفتاوى دار الإفتاء المصرية 5075 و820 و4001 و5018 في المسائل التي يخالف فيها رأيها اختيار ميزان.', REFS.prohibited),
  ];
}

function zakat(ctx) {
  const s = ctx.state.settings || {};
  const z = ctx.d.zakat;
  const nisab = z?.nisab || nisabInfo(s, ctx.today);
  const gregorian = s.zakatCalendar === 'gregorian';
  const jewelry = ZAKAT_JEWELRY_OPTIONS[s.zakatJewelry] || ZAKAT_JEWELRY_OPTIONS.exempt;
  const hawl = z?.hawl;
  // karat 21 states only Dar al-Ifta's figure, as the zakat screen's nisab and method lines do (fromGold24 is a note)
  const nisabNow = nisab.karat === 21 ? digitize(`قيمة ${NISAB_GOLD_GRAMS} جرام ذهب عيار 21`) : nisab.label;
  return [
    p('الزكاة ركن من أركان الإسلام وبتجب في المال لما يبلغ النصاب ويمر عليه سنة هجرية كاملة (الحول).'),
    sub('النصاب'),
    // the gold nisab: 85 g of 21K "or what equals it in the other karats" is Dar al-Ifta's figure (fatwas 8087 and 8848,
    // ZAKAT_NISAB_CLAIMS), linked under the references line (REFS.zakat); reading "unworked" as the price without
    // workmanship is Mizan's; 85 g of pure gold (24K) is offered saying only that scholars differ on the karat (no
    // verified page states it), named for no one; the silver weight is Mizan's rule (no verified claim). The basis in
    // force is nisabInfo's label (SPEC §11, §15.0).
    p(digitize(`نصاب الذهب قيمة ${NISAB_GOLD_GRAMS} جرام ذهب. ودار الإفتاء المصرية بتقدّره بالذهب عيار 21 غير المشغول أو ما يساويه من العيارات التانية (فتوى 8087 و8848)، وميزان بيحسبه افتراضيًا بسعر جرام عيار 21 من غير مصنعية. والعلماء مختلفين في العيار، فتقدر تختار بدله من الإعدادات ${NISAB_GOLD_GRAMS} جرام ذهب خالص (عيار 24). أما نصاب الفضة فميزان بيحسبه ${NISAB_SILVER_GRAMS} جرام فضة. وميزان بيحسب دلوقتي على `), strong(nisabNow), ' حسب اختيارك في الإعدادات.'),
    // Mizan's own pricing of the 21K gram from the 24K price, said in the first person and outside the paragraph that
    // gives Dar al-Ifta's figure (methodology §11.1)
    nisab.fromGold24 ? h('p.small.muted', digitize('سعر عيار 21 مش متسجل، فحسبناه من سعر عيار 24 × 21 ÷ 24.')) : null,
    h('div.learn-facts',
      kv('النصاب الحالي', !nisab.missingPrice ? h('span.amount', money(nisab.value)) : 'لسه مفيش سعر مدخل'),
      kv('نسبة الزكاة', h('span', pct(gregorian ? ZAKAT_RATE_GREGORIAN : ZAKAT_RATE_HIJRI, gregorian ? 3 : 1), gregorian ? ' (سنة ميلادية)' : ' (سنة هجرية)')),
      hawl?.dueDate ? kv('موعد زكاتك القادم', h('span', date(hawl.dueDate), ' · ', hijri(hawl.dueDate))) : null),
    nisab.missingPrice ? alertBox({ tone: 'warning', message: `ادخل ${nisab.priceName}${nisab.karat === 21 ? digitize(' (أو سعر عيار 24 ونحسب منه)') : ''} عشان يظهر لك النصاب والزكاة بدقة.`, action: { label: 'سجّل أسعار الذهب والفضة', onClick: () => openMetalPricesForm(ctx) } }) : null,
    sub('الحول'),
    p(`الأصل في الحول إنه بالسنة الهجرية، والنسبة ${pct(ZAKAT_RATE_HIJRI, 1)}. ومن يحسب بالسنة الميلادية يزيد النسبة لـ ${pct(ZAKAT_RATE_GREGORIAN, 3)} عشان السنة الميلادية أطول بحوالي ${digitize('11')} يومًا. الاختيار بتاعك في الإعدادات (دلوقتي: ${gregorian ? 'ميلادي' : 'هجري'}).`),
    // no verified page names who holds which view on the continuity of the hawl (src/core/sources.js): both views
    // without their holders, and the one Mizan applies said as Mizan's (SPEC §6.2, §15.0)
    p('ولو المال نزل عن النصاب في نص السنة، فالمسألة دي فيها رأيين معروفين عند العلماء: الأول إن العبرة بكمال النصاب في أول الحول وآخره، فلو نزل في نص السنة يفضل الحول شغّال. والتاني إن الحول بينقطع لو المال نزل عن النصاب أثناء السنة، ويبدأ من جديد لما يبلغه تاني. وميزان ماشي على الرأي الأول، ولو بتتبع الرأي التاني عدّل تاريخ بداية الحول بنفسك.'),
    sub('يدخل في الوعاء'),
    checklist([
      'النقد في البنك والبيت والمحافظ الإلكترونية، والعملات الأجنبية.',
      'الذهب والفضة المدخرين أو للتجارة، بسعر السوق يوم الحول.',
      'الأسهم والصناديق: لو للمتاجرة (تبيع قريبًا) فبقيمتها السوقية. ولو للاقتناء طويل الأجل فبما يقابل حصتك من الأصول الزكوية للشركة (النقد والبضاعة والديون المرجوة) حسب قراري مجمع الفقه الإسلامي الدولي 28 (4/3) و121 (13/3) والمعيار الشرعي لأيوفي رقم 35، أو في الريع بس لو الشركة ما عندهاش أصول زكوية. ودار الإفتاء المصرية (فتوى 8767) ترى إن سهم الشركة غير التجارية (خدمية أو إنتاجية أو صناعية) اللي مش مشتريه للتجارة مفيش زكاة في أصله، والزكاة في ربحه بس لو بلغ النصاب وحال عليه الحول، أما سهم الشركة التجارية فبيتزكّى زي عروض التجارة بقيمته السوقية. ولو الشركة أو الصندوق بيخرج الزكاة عنك فالنسبة 0%.',
      'الديون اللي ليك عند الناس لو مرجو السداد.',
      // zakat every hawl is Mizan's rule and a disputed one (fatwa 6851 gives both views in the zakat note): labelled as
      // Mizan's, saying only that scholars differ and naming no one (SPEC §11, §15.0)
      'العقار اللي اشتريته بنية التجارة (تبيعه وتكسب منه) بقيمته السوقية كل حول، حتى لو لسه ما عرضتهوش للبيع. ودي قاعدة ميزان، والعلماء مختلفين في زكاته قبل ما يتباع.',
    ]),
    sub('لا يدخل في الوعاء'),
    checklist([
      'بيتك اللي ساكن فيه وسيارتك للاستعمال الشخصي.',
      'البيت اللي للسكن أو العقار المؤجَّر (ما اشتريتوش بنية التجارة): مفيش زكاة في قيمته، والزكاة في الإيجار اللي وفّرته بس.',
      'دين غير مرجو السداد، لحد ما تقبضه.',
    ], { tone: 'muted' }),
    sub('خصم الديون'),
    p('الديون اللي عليك وتستحق خلال السنة بتتخصم من الوعاء قبل حساب الزكاة (ده اختيار في الإعدادات). الأقساط اللي بعد سنة ما بتتخصمش هذا العام. وكمان بيتخصم الرصيد بالسالب في الحسابات وزكاة الحولات السابقة اللي لسه ما خرجتهاش. أما فلوس التطهير (فوائد ربوية وأرباح غير مشروعة) فهي مش ملكك فمفيهاش زكاة وبتتخصم دايمًا.'),
    sub('الحُلي الشخصي: خلاف معتبر'),
    // who holds each view, and the view Dar al-Ifta chose, as fatwa 8848 states them (sharia:ifta-8848-jewelry-zakat),
    // linked under the references line (REFS.zakat)
    p('الذهب والفضة اللي الست بتتزيّن بيهم فيهم رأيين: جمهور الفقهاء من المالكية، والشافعية في الأظهر، والحنابلة في ظاهر المذهب، شايفين إن مفيش فيهم زكاة. والحنفية، ومعاهم قول للإمام الشافعي ورواية عن الإمام أحمد، شايفين إن فيهم زكاة لو بلغوا النصاب. ودار الإفتاء المصرية اختارت للفتوى إن مفيش زكاة في حُلي الست اللي متاخد للزينة، ولو اتاخد للتجارة أو لمجرد الادخار أو للاستثمار ففيه زكاة لو بلغ النصاب (فتوى 8848). والرأيين ليهم أدلتهم.'),
    // the setting in force; the user may never have changed it, so Mizan's default is said as Mizan's (SPEC §11)
    alertBox({ tone: 'info', title: 'الإعداد الحالي', message: s.zakatJewelry === 'zakatable'
      ? `${jewelry.label}. ده اختيارك من الإعدادات، وميزان بيحسب زكاتك عليه. وافتراض ميزان هو الرأي الأول، وتقدر ترجع له من الإعدادات.`
      : `${jewelry.label}. ده الرأي الأول، وهو اللي ميزان بيمشي عليه افتراضيًا لو ما غيّرتش الإعداد. وتقدر تغيّره من الإعدادات.` }),
    sub('زكاة الفطر'),
    p('زكاة الفطر واجبة على كل مسلم عن نفسه وعمّن تلزمه نفقته، وتُخرج قبل صلاة العيد. وفي وقت تعجيلها وفي إخراجها طعامًا أو نقدًا خلاف معروف بين العلماء، فاسأل عن مقدارها للسنة دي من جهة رسمية أو عالم تثق فيه.'),
    sub('إزاي ميزان بيحسبها'),
    steps([
      'يجمع أرصدة الحسابات والذهب والفضة وقيمة الاستثمارات الزكوية والديون المرجو سدادها.',
      'يخصم الديون المستحقة خلال 12 شهرًا (لو مفعّل).',
      'يقارن الصافي بالنصاب، ولو بلغه يضرب في نسبة الزكاة.',
      'يربط الحول بتاريخ البداية اللي حددته، ويسجل مدفوعاتك ويظهر المتبقي.',
    ]),
    source('المراجع: المعيار الشرعي لأيوفي رقم 35 (زكاة الأسهم)، وقرارا مجمع الفقه الإسلامي الدولي 28 (4/3) و121 (13/3)، وفتاوى دار الإفتاء المصرية 8767 (زكاة الأسهم) و8087 (مقدار النصاب) و8848 (زكاة الحُلي ونصاب الذهب). وباقي الأحكام من قواعد ميزان الشرعية، مع بيان الخلاف في مواضعه.', REFS.zakat),
    linkRow(ctx, [
      { label: 'حاسبة الزكاة', route: 'zakat', icon: 'coins' },
      { label: 'الإعدادات', route: 'settings', icon: 'settings', variant: 'ghost' },
    ]),
  ];
}

function purification(ctx) {
  const pur = ctx.d.purification;
  const remaining = pur && Number.isFinite(pur.remaining) ? pur.remaining : null;
  return [
    p('التطهير معناه إخراج مال دخل عليك من مصدر غير مباح، وده مش صدقة ولا زكاة.'),
    sub('فوائد البنك التقليدي'),
    p('ميزان بيعامل الفائدة الثابتة اللي بتنزل على حسابك في بنك تقليدي كربا: مش دخل ليك، ولازم تتخلص منها (والمسألة فيها خلاف معروف بين العلماء المعاصرين، وده اختيار ميزان). سجّلها في تصنيف «فوائد ربوية (للتخلص منها)»، وتخلّص منها كاملة في مصالح عامة ووجوه خير (علاج فقراء، مياه، طرق، مدارس...) بنية التخلص منها وليس بنية الأجر.'),
    alertBox({ tone: 'warning', message: 'لا تدفع بها ضرائب أو رسومًا عن نفسك، ولا تنتفع بها بأي شكل. والأفضل تنقل رصيدك لبنك إسلامي.' }),
    sub('تطهير أرباح الأسهم والصناديق'),
    p('الشركة المباحة النشاط قد يدخل في إيراداتها جزء قليل غير مباح (فوائد ودائع مثلًا). تخرج من الأرباح الموزعة نسبة التطهير المعلنة (من الصندوق أو من جهة الفحص الشرعي). ودي طريقة أبسط من طريقة المعيار الشرعي لأيوفي رقم 21، اللي بيحسب نصيب السهم من الدخل المحرم للشركة ويضربه في عدد أسهمك في نهاية الفترة المالية، وزّعت الشركة أرباح أو لأ:'),
    h('p.learn-formula', 'الأرباح الموزعة × نسبة التطهير = المبلغ اللي تتخلص منه'),
    p('والمعيار ما اتكلمش عن الأرباح الرأسمالية، وفي الإعدادات خيار لتطهيرها برضه لو حابب تحتاط.'),
    sub('إزاي ميزان بيتابع'),
    bullets([
      'الفوائد الربوية تتجمع من معاملات تصنيف الفوائد.',
      'أرباح الاستثمارات تتحسب بنسبة التطهير المسجلة لكل استثمار.',
      'لما تتخلص من المبلغ تسجّله، فيظهر لك المتبقي عليك.',
    ]),
    remaining !== null ? h('div.learn-facts', kv('المتبقي عليك للتطهير', h('span.amount', money(remaining)))) : null,
    source('المراجع: المعيار الشرعي لأيوفي رقم 21 (الأوراق المالية): الدخل المحرم لا يزيد عن 5% من دخل الشركة، والتخلص منه واجب على مالك السهم في نهاية الفترة المالية، ولا يجوز الانتفاع به بأي شكل ولو في دفع الضرائب. وباقي القسم (ومنه فوائد البنوك) من قواعد ميزان الشرعية.', REFS.purify),
    linkRow(ctx, [{ label: 'التطهير والزكاة', route: 'zakat', icon: 'coins' }]),
  ];
}

function debts(ctx) {
  return [
    sub('توثيق الدين'),
    p('أرشدنا القرآن لكتابة الدين: ', h('span.learn-quran', '﴿يَا أَيُّهَا الَّذِينَ آمَنُوا إِذَا تَدَايَنتُم بِدَيْنٍ إِلَىٰ أَجَلٍ مُّسَمًّى فَاكْتُبُوهُ﴾'), ' (البقرة: 282). اكتب المبلغ والأجل وأسماء الطرفين، وأشهد عليه. وده بيحمي الحقوق ويمنع الخلاف.'),
    sub('القرض الحسن'),
    p('قرض بدون أي زيادة مشروطة: ترد نفس المبلغ بالضبط. أي نفع مشروط للمقرض ربا. ولو زدت من نفسك بدون اشتراط وقت السداد فده إحسان جائز.'),
    sub('المرابحة والتقسيط'),
    p('البائع يشتري السلعة ويبيعها لك بسعر محدد فيه ربح معلوم، ويتقسط الثمن. بعد ما يتفق على الثمن يبقى ثابتًا.'),
    checklist([
      'الثمن المقسّط يتحدد مرة واحدة في العقد ولا يزيد مهما تأخرت.',
      'ممنوع أي غرامة تأخير تذهب للدائن، لأنها ربا. الجائز شرط تبرع يصرفه في الخير لو المدين المماطل غني.',
      'السلعة تكون مملوكة للبائع وقت البيع.',
    ], { title: 'اتأكد من' }),
    source('المراجع: آية الدَّين (البقرة: 282)، والباقي من قواعد ميزان الشرعية. اسأل عالمًا تثق فيه في حالتك.'),
    linkRow(ctx, [{ label: 'الديون', route: 'debts', icon: 'handshake' }]),
  ];
}

function currencies(ctx) {
  const settings = ctx.state.settings || {};
  const base = baseCurrency(settings);
  const baseInfo = currencyInfo(base);
  const fx = ctx.d?.fx || fxStatus(ctx.state, ctx.today);
  const rows = (fx?.rates || []).map((r) => {
    const info = currencyInfo(r.code);
    if (!info || !Number.isFinite(r.rate)) return null;
    const label = `1 ${info.name}`;
    const note = r.estimated ? ' · سعر تقريبي مؤقت، ادخل سعرك' : (r.date ? ` · آخر تحديث ${date(r.date)}` : '');
    return kv(label, h('span', `${num(r.rate, 2)} جنيه`, note));
  }).filter(Boolean);
  const indicative = INDICATIVE_FX.SAR;
  return [
    p('ميزان بيتعامل مع عملتين: ', strong('الجنيه المصري'), ' و', strong('الريال السعودي'), '. كل حساب وكل استثمار ودين وهدف ليه عملته، وكل معاملة بتتسجل بعملة حسابها بالظبط من غير ما تتحول.'),
    sub('الإجماليات والسعر'),
    p(`الأرقام الكلية (صافي الثروة، الزكاة، الميزانية) بتتعرض بعملتك الأساسية${baseInfo ? ` (حاليًا: ${baseInfo.name})` : ''}. ولما في حسابات بعملة تانية بيحولها ميزان بآخر سعر صرف انت دخلته. ولو ما دخلتش سعر، بيستخدم سعرًا تقريبيًا (حوالي ${digitize(String(indicative))} جنيه للريال) كمكان مؤقت بس، وبيعلّمه لك إنه تقريبي.`),
    rows.length ? h('div.learn-facts', rows) : null,
    alertBox({ tone: 'info', message: 'حدّث السعر كل ما يتغير بشكل ملحوظ، وعلى الأقل مرة كل أسبوعين. السعر القديم بيخلّي الإجمالي والزكاة بعيدين عن الحقيقة. وفي التحويل بين عملتين ميزان بيستنتج السعر الفعلي من اللي اتحوّل فعلًا.' }),
    sub('أحكام صرف العملات'),
    checklist([
      'الصرف (بيع عملة بعملة) لازم يكون في المجلس يدًا بيد: التسليم والاستلام في نفس الوقت، وبسعر اليوم.',
      'لا يجوز الصرف المؤجل ولا عقود الصرف الآجلة، ولا أن يتأخر قبض أحد البدلين.',
      'اللي بتسجله في ميزان تحويل بين حساب جنيه وحساب ريال لازم يكون تم فعلًا بسعر يومه، مش وعد بتحويل بعدين.',
    ], { title: 'اتأكد من' }),
    sub('الزكاة على الريال والجنيه'),
    p('الفلوس بأي عملة فيها زكاة لما تبلغ النصاب ويحول عليها الحول. بتتحسب قيمتها يوم وجوب الزكاة (يوم تمام الحول) بسعر صرف اليوم ده، وتخرج زكاتها بالعملة اللي معاك أو بما يعادلها.'),
    sub('الدين والعملة'),
    p('الدين يُسدَّد بعملته: اللي اقترضته بالريال بتردّه ريالًا بنفس المبلغ. ولو اتفق الطرفان على السداد بعملة تانية فيكون بسعر يوم السداد (مش سعر يوم القرض)، وبحيث ما يتفرقاش وبينهما شيء باقٍ.'),
    sub('التطهير'),
    p('المال المحرّم اللي لازم تتخلص منه (زي فايدة بنك تقليدي) ميزان بيتابعه بعملته. تقدر تتخلص منه بنفس العملة أو باللي يساويه بسعر يوم ما تخرجه، بنية التخلص مش بنية الصدقة، ومن غير ما تنتفع منه بأي شكل.'),
    source('المراجع: قواعد ميزان الشرعية؛ وقرار مجمع الفقه الإسلامي الدولي 63 لا يجيز شراء العملات وبيعها بتسليم مؤجل ويشترط شروط الصرف المعروفة، وقرار 84 يشترط التقابض في المجلس في الذهب والفضة.', REFS.currencies),
    linkRow(ctx, [{ label: 'الإعدادات وأسعار الصرف', route: 'settings', icon: 'settings' }]),
  ];
}

function withClaude(ctx) {
  return [
    p('ميزان شغال هنا جوّه Claude، وبياناتك بتتحفظ في حسابك على Claude وتتزامن بين أجهزتك.'),
    sub('اسأل من أي محادثة'),
    p('في أي محادثة مع Claude تقدر تسأل عن فلوسك، زي: ', h('span.learn-quote', '«كام فلوسي المركونة؟»'), ' ويجاوبك من واقع أرقامك.'),
    sub('سجّل بكلامك'),
    p('وتقدر تقول: ', h('span.learn-quote', '«سجّل في ميزان: دفعت 200 جنيه بنزين»'), ' فيحطها Claude في الطابور.'),
    steps([
      'Claude بيسجّل طلبك في طابور مؤقت.',
      'أول ما تفتح ميزان تاني، المعاملات اللي في الطابور بتتضاف تلقائيًا.',
      'بيظهر لك إشعار بالمعاملات اللي اتضافت، وتقدر تعدّل أو تحذف أي واحدة.',
    ]),
    sub('جوّه التطبيق'),
    bullets([
      'اسأل ميزان: شاشة محادثة تسأل فيها عن مصروفك وفلوسك وأهدافك.',
      'اكتبها بكلامك: اكتب أو قول المعاملة بجملة عادية وميزان يفهمها ويجهّزها لك تراجعها قبل الحفظ.',
    ]),
    linkRow(ctx, [{ label: 'اسأل ميزان', route: 'assistant', icon: 'sparkles' }]),
    sub('الخصوصية'),
    alertBox({ tone: 'info', message: 'بياناتك في مساحتك الخاصة في التطبيق ده، ومش بتتشارك مع حد. ميزان ما بيطلبش بيانات بنكية ولا بيدخل على حساباتك، والإدخال كله منك.' }),
  ];
}

function disclaimer() {
  return [
    alertBox({ tone: 'warning', title: 'اقرأ ده كويس', message: SHARIA_DISCLAIMER }),
    alertBox({ tone: 'info', message: EGYPT_IFTA_NOTE }),
  ];
}

const SECTIONS = [
  { id: 'how', title: 'كيف يشتغل ميزان', icon: 'scale', build: howItWorks },
  { id: 'invest', title: 'الاستثمار الحلال', icon: 'chart', build: halalInvesting },
  { id: 'prohibited', title: 'الممنوع وبدائله', icon: 'shield', build: prohibited },
  { id: 'zakat', title: 'الزكاة', icon: 'coins', build: zakat },
  { id: 'purify', title: 'التطهير', icon: 'sparkles', build: purification },
  { id: 'debts', title: 'الديون', icon: 'handshake', build: debts },
  { id: 'currencies', title: 'الجنيه والريال', icon: 'coins', build: currencies },
  { id: 'claude', title: 'ميزان مع Claude', icon: 'sparkles', build: withClaude, when: (ctx) => Boolean(ctx.claude?.host) },
  { id: 'notice', title: 'تنبيه مهم', icon: 'alert', build: disclaimer },
];

/**
 * One guide section: a disclosure built like details() (same classes, open-state key and focus key) whose summary holds
 * the section's level-2 heading, so the outline reads h1 (page) > h2 (section) > h3 (its subheadings and cards). A
 * summary may hold a heading element; details() wraps its summary content in a span, which may not.
 */
function guideSection(sec, open, body) {
  const key = detailsKey(sec.title);
  return h('details.details.learn-section', { id: `learn-${sec.id}`, open, dataset: { detailsKey: key } },
    h('summary', { dataset: { focusKey: `details:${key}` } },
      h('h2.learn-section-title', icon(sec.icon, { size: 20, cls: 'learn-sum-icon' }), h('span', sec.title)),
      icon('chevronDown', { size: 18, cls: 'details-chev' })),
    h('div.details-body', h('div.learn-body', body)));
}

function render(ctx) {
  const els = {};
  const jump = (id) => {
    const el = els[id];
    if (!el) return;
    el.open = true;
    // An explicit behavior from script wins over the reduced-motion CSS rule, so ask for it here (as settings does).
    el.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
    const s = el.querySelector('summary');
    if (s) s.focus({ preventScroll: true });
  };

  const SHOWN = SECTIONS.filter((sec) => !sec.when || sec.when(ctx));
  const toc = h('nav.learn-toc', { ariaLabel: 'فهرس الدليل' },
    h('div.learn-toc-title', 'المحتويات'),
    h('ol', SHOWN.map((sec) => h('li', h('button.learn-toc-link', { type: 'button', onClick: () => jump(sec.id) },
      icon(sec.icon, { size: 18 }), h('span', sec.title))))));

  const sections = SHOWN.map((sec, i) => {
    const el = guideSection(sec, i === 0, sec.build(ctx));
    els[sec.id] = el;
    return el;
  });

  return h('div.page.learn-page',
    pageHeader({ title: 'الدليل الشرعي', subtitle: 'شرح مبسط للأحكام اللي ميزان بيمشي عليها' }),
    // ranks no view (no verified page does): see SHARIA_DISCLAIMER
    p('هنا تلاقي ليه ميزان بيوصي بأصناف معينة ويمنع غيرها، وإزاي بيحسب الزكاة والتطهير. الشرح مختصر، وكل قسم بيذكر المعايير والقرارات والفتاوى اللي اتراجع نصها، مع بيان الخلاف في مواضعه.'),
    h('div.learn-layout', toc, h('div.learn-sections', sections)));
}

export const view = {
  id: 'learn',
  title: 'الدليل الشرعي',
  icon: 'book',
  render,
};
