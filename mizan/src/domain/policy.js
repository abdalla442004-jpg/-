// Investment policy statement (SPEC §15.3.5): ten short sections built from the user's data, settings and Mizan's
// defaults, plus the same as plain text. Every section says where it comes from (`provenance`), and a section names an
// outside body only when it cites that body's verified claim (`claimIds`, `sourceIds`): the zakat section names AAOIFI
// SS 21 to say Mizan's purification is the simpler method. Nothing credits a Mizan default or the written plan to an
// outside body. The disclaimer is not part of the text: the UI and the summary append ADVICE_DISCLAIMER.
// Pure functions with an explicit asOf; no Date.
import { ASSET_CLASSES, HORIZONS, PROHIBITED_INSTRUMENTS, RISK_PROFILES } from '../core/constants.js';
import { formatDate } from '../core/dates.js';
import { itemCurrency } from '../core/fx.js';
import { INVEST_DEFAULTS } from '../core/investDefaults.js';
import { sourceIdsForClaims } from '../core/sources.js';
import { getDerived } from './derive.js';
import { scoreRisk } from './risk.js';
import { contributionPlan, usesCustomAllocation } from './rebalance.js';
import { investText, riskProfileKey, settingNumber } from './investHelpers.js';

const CLASS_ORDER = Object.keys(ASSET_CLASSES);
const classRank = (cls) => {
  const i = CLASS_ORDER.indexOf(cls);
  return i < 0 ? CLASS_ORDER.length : i;
};
const own = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
/** The horizon's short name: the HORIZONS label before its parenthesis ("قصير", "متوسط", "طويل"). */
const horizonName = (h) => String(own(HORIZONS, h) ? HORIZONS[h].label : HORIZONS.long.label).split(' (')[0];

function section(id, title, lines, provenance, { defaultsUsed = [], settingsUsed = [], claimIds = [] } = {}) {
  return { id, title, lines, provenance, defaultsUsed, settingsUsed, sourceIds: sourceIdsForClaims(claimIds), claimIds: [...claimIds] };
}

function goalsSection(d, settings, t) {
  const lines = (d.goals || []).map((g) => {
    const target = t.money(g.goal.targetAmount, itemCurrency(g.goal, settings));
    const done = g.status === 'done' ? ' (اتحقق)' : '';
    if (!g.goal.targetDate) return `${g.goal.name}: ${target} من غير ميعاد (أفق ${horizonName(g.horizon)})${done}`;
    return `${g.goal.name}: ${target} قبل ${formatDate(g.goal.targetDate, { digits: t.digits })} (أفق ${horizonName(g.horizon)})${done}`;
  });
  if (!lines.length) lines.push('مفيش أهداف مسجّلة: الاستثمار هنا للمدى الطويل');
  return section('goals', 'أهدافك', lines, 'data');
}

function riskSection(settings, t) {
  const profile = RISK_PROFILES[riskProfileKey(settings)];
  const score = scoreRisk(settings.riskAnswers);
  const lines = [`${profile.label}: ${profile.desc}`];
  if (usesCustomAllocation(settings)) {
    lines.push('التوزيع المستهدف مخصص منك في الإعدادات، فالملف ده للعلم بس');
    return section('risk', 'ملف المخاطرة', lines, 'data', { settingsUsed: ['customAllocation', 'riskProfile'] });
  }
  if (score.complete) {
    lines.push(`من إجاباتك على أسئلة المخاطرة (${t.num(score.score)} من ${t.num(score.maxScore)})`);
    return section('risk', 'ملف المخاطرة', lines, 'data', { settingsUsed: ['riskAnswers', 'riskProfile'] });
  }
  lines.push('ده الملف الافتراضي لحد ما تجاوب على أسئلة المخاطرة');
  return section('risk', 'ملف المخاطرة', lines, 'mizan_default', { settingsUsed: ['riskProfile', 'riskAnswers'] });
}

function allocationSection(d, settings, t) {
  const target = d.portfolio?.longTerm?.target || {};
  const lines = Object.entries(target)
    .sort(([a, x], [b, y]) => y - x || classRank(a) - classRank(b))
    .map(([cls, pct]) => `${ASSET_CLASSES[cls]?.short ?? ASSET_CLASSES.other.short}: ${t.pct(pct)}`);
  const custom = usesCustomAllocation(settings);
  return section('allocation', 'التوزيع المستهدف', lines, custom ? 'data' : 'mizan_default',
    { settingsUsed: [custom ? 'customAllocation' : 'riskProfile'] });
}

function liquiditySection(d, settings, t) {
  const liq = d.liquidity;
  const months = t.months(settingNumber(settings, 'emergencyMonths'));
  const lines = [];
  if (liq.needsEstimate) {
    lines.push('سيولة الشهر: مصاريفك لحد القبض الجاي والتزاماتك القريبة (المبلغ هيتحدد لما نعرف مصاريفك)');
    lines.push(`صندوق طوارئ ${months} مصاريف (المبلغ هيتحدد لما نعرف مصاريفك)`);
  } else {
    lines.push(`سيولة الشهر: حوالي ${t.money(liq.operating.target)} لمصاريفك لحد القبض الجاي والتزاماتك القريبة`);
    lines.push(`صندوق طوارئ ${months} مصاريف (حوالي ${t.money(liq.emergency.target)}) في وعاء سهل السحب`);
  }
  lines.push(`الفلوس اللي محتاجها خلال ${t.months(HORIZONS.short.maxMonths)} بتفضل في أماكن قليلة المخاطرة`);
  return section('liquidity', 'السيولة والطوارئ', lines, 'mizan_default',
    { defaultsUsed: ['soonMoneyMaxRisk'], settingsUsed: ['emergencyMonths', 'operatingBufferPct'] });
}

function instrumentsSection() {
  const yes = Object.values(ASSET_CLASSES).filter((c) => c.status === 'compliant').map((c) => c.label);
  const no = PROHIBITED_INSTRUMENTS.map((p) => p.name);
  return section('instruments', 'بنستثمر في / مش بنستثمر في', [
    `بنستثمر في: ${yes.join('، ')}`,
    `مش بنستثمر في: ${no.join('، ')}`,
  ], 'mizan_rule');
}

function rebalancingSection(settings, t) {
  const band = INVEST_DEFAULTS.rebalanceBandPct;
  return section('rebalancing', 'إعادة التوازن', [
    `بنعيد التوازن لما فئة تبعد عن المستهدف بأكتر من ${t.points(band)} (±${t.num(band, 1)})`,
    'الفلوس الجديدة تروح الأول للفئات الناقصة',
    'البيع بس لو وافقت، ولحد المستهدف بس',
    `أقل مبلغ لأي عملية ${t.money(settingNumber(settings, 'minActionAmount'))}`,
  ], 'mizan_default', { defaultsUsed: ['rebalanceBandPct'], settingsUsed: ['minActionAmount'] });
}

function contributionsSection(state, asOf, d, settings, t) {
  const ct = contributionPlan(state, asOf, { liquidity: d.liquidity, portfolio: d.portfolio });
  const s = ct.suggested;
  const order = 'المبلغ بيتوزع بالترتيب: صندوق الطوارئ، بعدين أهدافك، وبعدين المحفظة الطويلة';
  if (s.source === 'savings') {
    const lines = s.amount > 0
      ? [`حوالي ${t.money(s.amount)} في الشهر (متوسط اللي فضل معاك آخر ${t.months(s.months)})`, order]
      : [`متوسط اللي فضل معاك آخر ${t.months(s.months)} مش بيكفي مبلغ شهري دلوقتي`];
    return section('contributions', 'الاستثمار الشهري', lines, 'data',
      { defaultsUsed: ['savingsLookbackMonths'], settingsUsed: ['roundingStep'] });
  }
  if (s.source === 'target' && s.amount > 0) {
    return section('contributions', 'الاستثمار الشهري', [
      `حوالي ${t.money(s.amount)} في الشهر (${t.pct(settingNumber(settings, 'savingsTargetPct'))} من دخلك المتوقع)`,
      order,
    ], 'mizan_default', { settingsUsed: ['estimatedMonthlyIncome', 'savingsTargetPct', 'roundingStep'] });
  }
  return section('contributions', 'الاستثمار الشهري', ['سجّل دخلك ومصاريفك علشان نقترح مبلغ'], 'mizan_guidance',
    { defaultsUsed: ['savingsLookbackMonths'] });
}

function limitsSection(t) {
  return section('limits', 'حدود التركيز', [
    `شركة واحدة: لحد ${t.pct(INVEST_DEFAULTS.singleHoldingMaxPct)} من استثماراتك`,
    `فئة واحدة سعرها بيتحرك: لحد ${t.pct(INVEST_DEFAULTS.volatileClassMaxPct)}، أو المستهدف بتاعها + ${t.points(INVEST_DEFAULTS.rebalanceBandPct)} لو أعلى`,
    'دي افتراضات من ميزان تقدر تمشي بيها أو تعدّل خطتك',
  ], 'mizan_default', {
    defaultsUsed: ['singleHoldingMaxPct', 'singleHoldingClasses', 'volatileRiskMin', 'volatileClassMaxPct', 'rebalanceBandPct'],
  });
}

function zakatSection(d, settings, t) {
  const hawl = d.zakat?.hawl || {};
  const lines = [];
  if (hawl.status === 'due' && hawl.dueDate) lines.push(`الزكاة مستحقة من ${formatDate(hawl.dueDate, { digits: t.digits })}`);
  else if (hawl.dueDate) lines.push(`موعد الزكاة الجاي: ${formatDate(hawl.dueDate, { digits: t.digits })}`);
  else lines.push('الحول مش محدد');
  lines.push(settings.purifyCapitalGains === true
    ? 'بنطهّر التوزيعات والأرباح الرأسمالية بنسبة التطهير (تطهير الأرباح الرأسمالية اختيارك)'
    : 'بنطهّر التوزيعات بنسبة التطهير، والأرباح الرأسمالية لأ (وتقدر تغيّر اختيارك من الإعدادات)');
  // SS 21 3/4/6/4 (claim sharia:aaoifi-ss21-purification): the per-share method, distributed or not
  lines.push(`التطهير بنسبة من التوزيعات طريقة أبسط من طريقة المعيار الشرعي لأيوفي رقم ${t.num(21)}، اللي بيحسب نصيب السهم `
    + 'من الدخل المحرم للشركة ويضربه في عدد أسهمك في نهاية الفترة المالية، وزّعت الشركة أرباح أو لأ');
  const sc = INVEST_DEFAULTS.screen;
  lines.push(`فحص الأسهم: الديون اللي بفايدة لحد ${t.pct(sc.debtPct)}، والودائع اللي بفايدة لحد ${t.pct(sc.depositsPct)}، والإيراد من نشاط غير مباح لحد ${t.pct(sc.impermissiblePct)} (نسب شائعة الاستخدام، افتراض من ميزان)`);
  return section('zakat', 'الزكاة والتطهير', lines, 'mizan_rule', {
    defaultsUsed: ['screen'], settingsUsed: ['hawlStartDate', 'purifyCapitalGains'], claimIds: ['sharia:aaoifi-ss21-purification'],
  });
}

function reviewSection(t) {
  return section('review', 'المراجعة', [
    `كل ${t.months(INVEST_DEFAULTS.reviewEveryMonths)} (مع موعد الزكاة لو محدد) وكل ما تضيف فلوس جديدة`,
  ], 'mizan_default', { defaultsUsed: ['reviewEveryMonths'] });
}

/**
 * Investment policy (SPEC §15.3.5) → { asOf, currency, sections, text }. Sections, in order: goals, risk,
 * allocation, liquidity, instruments, rebalancing, contributions, limits, zakat, review; each { id, title, lines,
 * provenance, defaultsUsed, settingsUsed, sourceIds, claimIds }. `text`: a title line, then for each section a
 * blank line, its title and its lines prefixed "- ". `d`: derive() for (state, asOf).
 */
export function buildInvestmentPolicy(state, asOf, d = getDerived(state, asOf)) {
  const settings = state?.settings || {};
  const t = investText(settings);
  const sections = [
    goalsSection(d, settings, t),
    riskSection(settings, t),
    allocationSection(d, settings, t),
    liquiditySection(d, settings, t),
    instrumentsSection(),
    rebalancingSection(settings, t),
    contributionsSection(state, asOf, d, settings, t),
    limitsSection(t),
    zakatSection(d, settings, t),
    reviewSection(t),
  ];
  const out = [`سياسة الاستثمار — ميزان (${formatDate(asOf, { digits: t.digits })})`];
  for (const s of sections) {
    out.push('', s.title, ...s.lines.map((line) => `- ${line}`));
  }
  return { asOf, currency: t.base, sections, text: out.join('\n') };
}
