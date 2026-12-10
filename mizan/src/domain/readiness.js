// Investment readiness (SPEC §15.3.4, moved out of advice.js as the SPEC allows): six checks, in a fixed order,
// of what comes before investing: the month's liquidity, the emergency fund, interest-bearing debt, zakat and
// purification, money needed soon and the risk profile. Each item says where it comes from (`provenance`).
//
// Currencies (SPEC §13): amounts are in the base currency, except purification, which stays in the currency it was
// earned in. Pure functions with an explicit asOf; no Date.
import { ASSET_CLASSES, RISK_PROFILES, RISK_QUESTIONS } from '../core/constants.js';
import { baseCurrency, convert, itemCurrency } from '../core/fx.js';
import { INVEST_DEFAULTS } from '../core/investDefaults.js';
import { getDerived } from './derive.js';
import { scoreRisk } from './risk.js';
import { usesCustomAllocation } from './rebalance.js';
import { completeFundAction, investText, purificationText, quoted, riskProfileKey } from './investHelpers.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const own = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
const classOf = (cls) => (own(ASSET_CLASSES, cls) ? ASSET_CLASSES[cls] : ASSET_CLASSES.other);
const QUESTION_WORDS = ['سؤال', 'سؤالين', 'أسئلة', 'سؤال'];

function readinessItem(id, status, blocker, fields) {
  return {
    id,
    status,
    blocker,
    blocking: blocker && status !== 'ok' && status !== 'check',
    title: fields.title,
    body: fields.body,
    action: fields.action || null,
    provenance: fields.provenance,
    defaultsUsed: fields.defaultsUsed || [],
    settingsUsed: fields.settingsUsed || [],
    sourceIds: [],
    claimIds: [],
    data: fields.data,
  };
}

/** Zakat still owed: the current hawl's remainder once it is due, plus unpaid saved hawls (base currency). */
function zakatOwedOf(z) {
  return (z?.hawl?.status === 'due' ? Number(z.remainingCurrent) || 0 : 0) + (Number(z?.unpaidRecordsTotal) || 0);
}

/** Open i_owe debts with something outstanding whose kind says (interest) or may hide (other) interest. */
function interestDebts(d, settings, asOf) {
  const base = baseCurrency(settings);
  return (d.debts?.iOwe || [])
    .filter((it) => it.outstanding > 0 && (it.debt.kind === 'interest' || it.debt.kind === 'other'))
    .map((it) => {
      const currency = itemCurrency(it.debt, settings);
      return {
        debtId: it.debt.id,
        person: it.debt.person,
        kind: it.debt.kind,
        outstanding: it.outstanding,
        currency,
        // stock rule: what is still owed converts at the rate of asOf
        outstandingBase: isNum(it.outstandingBase) ? it.outstandingBase
          : convert(it.outstanding, currency, base, settings, asOf),
      };
    });
}

/**
 * Held items in a price-moving class whose money is needed soon: the emergency bucket or a short-horizon goal with
 * a class above soonMoneyMaxRisk (2), or a medium-horizon goal above soonMoneyMaxRisk.medium (3); active goals that
 * are not done. Non-compliant holdings are left out: they are advised as exits.
 */
function soonMoneyItems(d) {
  const maxRisk = INVEST_DEFAULTS.soonMoneyMaxRisk;
  const goals = new Map((d.goals || []).map((g) => [g.goal.id, g]));
  const out = [];
  for (const it of d.portfolio?.items || []) {
    if (!(it.position?.quantity > 0) || it.holding.shariaStatus === 'noncompliant') continue;
    const risk = classOf(it.assetClass).risk;
    const row = { holdingId: it.holding.id, name: it.holding.name, assetClass: it.assetClass };
    if (it.bucket === 'emergency') {
      if (risk > maxRisk.emergency) out.push({ ...row, reason: 'emergency' });
      continue;
    }
    if (it.bucket !== 'goal') continue;
    const g = goals.get(it.holding.goalId);
    if (!g || g.status === 'done') continue;
    const goalFields = { goalId: g.goal.id, goalName: g.goal.name, monthsLeft: g.monthsLeft };
    if (g.horizon === 'short' && risk > maxRisk.short) out.push({ ...row, reason: 'short', ...goalFields });
    else if (g.horizon === 'medium' && risk > maxRisk.medium) out.push({ ...row, reason: 'medium', ...goalFields });
  }
  return out;
}

const INCOME_SETTINGS = Object.freeze({ label: 'سجّل مصاريفك', route: 'settings', params: { section: 'income' } });

function liquidityItem(d, t) {
  const liq = d.liquidity;
  const status = liq.needsEstimate ? 'unknown' : liq.deficit > 0 ? 'todo' : 'ok';
  const body = {
    unknown: 'سجّل مصاريفك أو اكتب تقدير ليها علشان نعرف السيولة اللي تكفيك',
    todo: `سيولتك ناقصة حوالي ${t.money(liq.deficit)} عن مصاريفك لحد القبض الجاي والتزاماتك القريبة`,
    ok: 'سيولتك مكفية لحد القبض الجاي والتزاماتك القريبة',
  }[status];
  let action = null;
  if (status === 'unknown') action = { ...INCOME_SETTINGS };
  if (status === 'todo') action = { label: 'افتح الخطة', route: 'plan' };
  return readinessItem('liquidity', status, true, {
    title: 'سيولة الشهر', body, action, provenance: 'data', data: { deficit: liq.deficit },
  });
}

function emergencyItem(d, t) {
  const liq = d.liquidity;
  const em = liq.emergency;
  let status = 'todo';
  if (liq.needsEstimate) status = 'unknown';
  else if (em.status === 'complete') status = 'ok';
  else if (em.status === 'building') status = 'partial';
  const size = `(${t.months(em.targetMonths)} مصاريف)`;
  const body = {
    unknown: 'لما نعرف مصاريفك نحدد حجم صندوق الطوارئ المناسب ليك',
    ok: `مكتمل: فيه ${t.money(em.current)} والمطلوب ${t.money(em.target)} ${size}`,
    partial: `فيه ${t.money(em.current)} من ${t.money(em.target)} ${size}`,
    todo: `لسه مفيش صندوق طوارئ: المطلوب ${t.money(em.target)} ${size}`,
  }[status];
  let action = null;
  if (status === 'unknown') action = { ...INCOME_SETTINGS };
  if (status === 'partial' || status === 'todo') action = completeFundAction(em);
  return readinessItem('emergency', status, true, {
    title: 'صندوق الطوارئ', body, action, provenance: 'data', settingsUsed: ['emergencyMonths'],
    data: { current: em.current, target: em.target, gap: em.gap, targetMonths: em.targetMonths },
  });
}

function interestDebtItem(d, settings, asOf) {
  const debts = interestDebts(d, settings, asOf);
  const interest = debts.filter((x) => x.kind === 'interest');
  const other = debts.filter((x) => x.kind === 'other');
  let status = 'ok';
  if (interest.length) status = 'todo';
  else if (other.length) status = 'check';
  const names = (list) => list.map((x) => quoted(x.person)).join('، ');
  const body = {
    ok: 'مفيش ديون عليك مسجّلة بفايدة',
    todo: `عليك دين بفايدة لـ ${names(interest)}: الفايدة ربا وتكلفتها مؤكدة، أما عائد الاستثمار فمتوقع بس`,
    check: `عليك دين نوعه «أخرى» لـ ${names(other)}: لو عليه فايدة، سداده يسبق الاستثمار`,
  }[status];
  return readinessItem('interest_debt', status, true, {
    title: 'ديون بفايدة',
    body,
    action: status === 'ok' ? null : { label: 'افتح الديون', route: 'debts' },
    provenance: 'mizan_rule',
    data: { debts: status === 'todo' ? interest : other },
  });
}

function zakatPurificationItem(d, t) {
  const zakatOwed = zakatOwedOf(d.zakat);
  const pur = d.purification || {};
  const purificationRemaining = pur.remainingBase ?? pur.remaining ?? 0;
  const pctMissing = (pur.items || []).filter((it) => it.needsPct).map((it) => it.holdingId);
  let status = 'ok';
  if (zakatOwed > 0 || purificationRemaining > 0) status = 'todo';
  else if (pctMissing.length) status = 'check';
  const owed = [];
  if (zakatOwed > 0) owed.push(`زكاة حوالي ${t.money(zakatOwed)}`);
  if (purificationRemaining > 0) owed.push(`تطهير حوالي ${purificationText(pur, t)}`);
  const body = {
    ok: 'مفيش زكاة مستحقة ولا تطهير متأخر عليك',
    todo: `عليك ${owed.join(' و')}: الأحسن تخرّجه الأول قبل ما تستثمر فلوس جديدة`,
    check: 'فيه استثمار ليه أرباح ولسه نسبة تطهيره مش محددة',
  }[status];
  let action = null;
  if (status === 'todo') action = { label: 'افتح الزكاة والتطهير', route: 'zakat' };
  if (status === 'check') action = { label: 'حدد النسبة', route: 'investments', params: { holdingId: pctMissing[0] } };
  return readinessItem('zakat_purification', status, true, {
    title: 'الزكاة والتطهير', body, action, provenance: 'mizan_rule', settingsUsed: ['purifyCapitalGains'],
    data: { zakatOwed, purificationRemaining, pctMissing },
  });
}

function soonMoneyItem(d, t) {
  const list = soonMoneyItems(d);
  const status = list.length ? 'todo' : 'ok';
  const body = status === 'ok'
    ? 'فلوس الطوارئ والأهداف القريبة مش في حاجات سعرها بيتحرك كتير'
    : `${t.count(list.length, ['استثمار', 'استثمارين', 'استثمارات', 'استثمار'])} سعره بيتحرك وفلوسه محتاجها قريب`;
  return readinessItem('soon_money', status, false, {
    title: 'فلوس محتاجها قريب',
    body,
    action: list.length ? { label: 'افتح الاستثمار', route: 'investments', params: { holdingId: list[0].holdingId } } : null,
    provenance: 'mizan_default',
    defaultsUsed: ['soonMoneyMaxRisk'],
    data: { items: list },
  });
}

function riskProfileItem(settings, t) {
  const score = scoreRisk(settings.riskAnswers);
  const custom = usesCustomAllocation(settings);
  const status = score.complete || custom ? 'ok' : 'todo';
  const profile = riskProfileKey(settings);
  const label = quoted(RISK_PROFILES[profile].label);
  let body;
  if (custom) body = 'شغال بتوزيعك المخصص';
  else if (score.complete) body = `شغال بالملف ${label} من إجاباتك`;
  else body = `جاوب على ${t.count(RISK_QUESTIONS.length, QUESTION_WORDS)} علشان التوزيع يناسبك. لحد دلوقتي ميزان شغال بالملف ${label}`;
  return readinessItem('risk_profile', status, false, {
    title: 'ملفك الاستثماري',
    body,
    action: status === 'todo' ? { label: 'جاوب الأسئلة', route: 'settings', params: { section: 'investing' } } : null,
    provenance: 'mizan_guidance',
    settingsUsed: ['riskAnswers', 'riskProfile', 'customAllocation'],
    data: { profile, answered: score.answered, total: RISK_QUESTIONS.length, custom },
  });
}

/**
 * Readiness to invest (SPEC §15.3.4) → { ready, blockingCount, items }. Items, in order: liquidity, emergency,
 * interest_debt, zakat_purification (blockers), soon_money, risk_profile (not blockers). An item blocks when it is
 * a blocker and its status is neither 'ok' nor 'check'; `ready` when none blocks. `d`: derive() for (state, asOf).
 */
export function investReadiness(state, asOf, d = getDerived(state, asOf)) {
  const settings = state?.settings || {};
  const t = investText(settings);
  const items = [
    liquidityItem(d, t),
    emergencyItem(d, t),
    interestDebtItem(d, settings, asOf),
    zakatPurificationItem(d, t),
    soonMoneyItem(d, t),
    riskProfileItem(settings, t),
  ];
  const blockingCount = items.filter((x) => x.blocking).length;
  return { ready: blockingCount === 0, blockingCount, items };
}
