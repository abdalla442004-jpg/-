import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { TODAY, OPENED, addR, addF, moneyHolding, deepFreeze } from './_investFixtures.js';
import {
  investReadiness, buildAdvice, getAdvice, pickDashboardAdvice,
} from '../../src/domain/advice.js';
import { investReadiness as readinessDirect } from '../../src/domain/readiness.js';
import { completeFundAction } from '../../src/domain/investHelpers.js';
import { getDerived, derive } from '../../src/domain/derive.js';
import { INVEST_DEFAULTS, PROVENANCES } from '../../src/core/investDefaults.js';
import { SOURCES, CLAIMS, sourceIdsForClaims, sourcesFor } from '../../src/core/sources.js';
import { DEFAULT_SETTINGS, RISK_QUESTIONS } from '../../src/core/constants.js';
import { findUnverifiedTerms, hasUnnegatedGuarantee } from './_investTerms.js';

const ROUTES = new Set(['dashboard', 'transactions', 'plan', 'investments', 'advice', 'accounts', 'budget', 'zakat',
  'goals', 'debts', 'reports', 'learn', 'settings']);
const READINESS_IDS = ['liquidity', 'emergency', 'interest_debt', 'zakat_purification', 'soon_money', 'risk_profile'];
const ALL_ANSWERED = Object.fromEntries(RISK_QUESTIONS.map((q) => [q.id, 0]));
// Copy checked against the cited claims (portfolio:vanguard-lump-sum-vs-dca) and Mizan's exit rule.
const IDLE_MONEY_RESEARCH = 'وأبحاث Vanguard على بيانات عالمية بتقول إن المستثمر بيستفيد لما ما يأخّرش استثمار الفلوس المتاحة، وده بعد ما السيولة والطوارئ يكملوا.';
const EXIT_PURIFY = 'والربح يتطهّر حسب قاعدة ميزان.';

const statuses = (a) => Object.fromEntries(a.readiness.items.map((x) => [x.id, x.status]));
const ids = (a) => a.items.map((x) => x.id);
const item = (a, id) => a.items.find((x) => x.id === id);
const ritem = (a, id) => a.readiness.items.find((x) => x.id === id);

function stateF(opts) {
  const f = fixture({ today: TODAY });
  const acc = addF(f, opts);
  return { f, acc, state: f.state };
}

/** SPEC §15.3.4 invariants, checked on every fixture of this file. */
function assertInvariants(state, a) {
  // items sorted by (priority, id), unique ids
  const seen = new Set();
  for (let i = 0; i < a.items.length; i += 1) {
    const it = a.items[i];
    assert.ok(!seen.has(it.id), `duplicate id ${it.id}`);
    seen.add(it.id);
    if (i > 0) {
      const p = a.items[i - 1];
      assert.ok(p.priority < it.priority || (p.priority === it.priority && p.id < it.id), `${p.id} before ${it.id}`);
    }
    assert.ok(['danger', 'warning', 'info', 'success'].includes(it.tone), it.tone);
  }
  const sourceIdSet = new Set(SOURCES.map((s) => s.id));
  const claimIdSet = new Set(CLAIMS.map((c) => c.id));
  const allSourceIds = [];
  for (const it of [...a.items, ...a.readiness.items]) {
    assert.ok(PROVENANCES.includes(it.provenance), `${it.id}: ${it.provenance}`);
    for (const id of it.sourceIds) assert.ok(sourceIdSet.has(id), id);
    for (const id of it.claimIds) assert.ok(claimIdSet.has(id), id);
    assert.deepEqual(it.sourceIds, sourceIdsForClaims(it.claimIds), it.id);
    for (const key of it.defaultsUsed) assert.ok(key in INVEST_DEFAULTS, `${it.id}: ${key}`);
    for (const key of it.settingsUsed) assert.ok(key in DEFAULT_SETTINGS, `${it.id}: ${key}`);
    if (it.action) assert.ok(ROUTES.has(it.action.route), `${it.id}: ${it.action.route}`);
    for (const text of [it.title, it.body]) {
      assert.equal(typeof text, 'string');
      assert.ok(text.length > 0, it.id);
      // an item names an outside body only when it cites that body's claim
      assert.deepEqual(findUnverifiedTerms(text, sourcesFor(it.sourceIds)).map(String), [], `${it.id}: ${text}`);
      assert.equal(hasUnnegatedGuarantee(text), false, text);
      assert.doesNotMatch(text, /رأيين|العلماء ليهم/, `${it.id}: no scholars' positions without a verified page`);
    }
  }
  for (const it of a.items) for (const id of it.sourceIds) if (!allSourceIds.includes(id)) allSourceIds.push(id);
  assert.deepEqual(a.sources, sourcesFor(allSourceIds));
  assert.deepEqual(a.readiness.items.map((x) => x.id), READINESS_IDS);
  assert.equal(a.readiness.blockingCount, a.readiness.items.filter((x) => x.blocking).length);
  assert.equal(a.readiness.ready, a.readiness.blockingCount === 0);
  for (const r of a.readiness.items) {
    assert.equal(r.blocking, r.blocker && r.status !== 'ok' && r.status !== 'check', r.id);
  }
  // all-good exactly when nothing is a danger or a warning
  const alarming = a.items.some((x) => x.tone === 'danger' || x.tone === 'warning');
  assert.equal(a.items.some((x) => x.id === 'all-good'), !alarming);
  // memoized per (state, asOf)
  assert.equal(getAdvice(state, a.asOf), a);
}

/** getAdvice on a deep-frozen copy built the same way gives the same result, and nothing writes to the state. */
function assertPure(build) {
  const plain = build();
  const frozen = deepFreeze(build());
  const before = JSON.stringify(frozen);
  assert.deepEqual(buildAdvice(frozen, TODAY, derive(frozen, TODAY)), buildAdvice(plain, TODAY, derive(plain, TODAY)));
  assert.equal(JSON.stringify(frozen), before);
}

// ---------------------------------------------------------------------------
// Readiness
// ---------------------------------------------------------------------------

test('F with a full emergency fund: ready; only the risk profile is open (not blocking)', () => {
  const { state } = stateF();
  const a = getAdvice(state, TODAY);
  assert.equal(a.asOf, TODAY);
  assert.equal(a.currency, 'EGP');
  assert.deepEqual(statuses(a), {
    liquidity: 'ok', emergency: 'ok', interest_debt: 'ok', zakat_purification: 'ok', soon_money: 'ok', risk_profile: 'todo',
  });
  assert.equal(a.readiness.ready, true);
  assert.equal(a.readiness.blockingCount, 0);
  const em = ritem(a, 'emergency');
  assert.equal(em.data.current, 10000000);
  assert.equal(em.data.target, 8400000);
  assert.equal(em.data.targetMonths, 6);
  assert.equal(em.title, 'صندوق الطوارئ');
  assert.deepEqual(em.settingsUsed, ['emergencyMonths']);
  const rp = ritem(a, 'risk_profile');
  assert.equal(rp.blocker, false);
  assert.equal(rp.blocking, false);
  assert.deepEqual(rp.action, { label: 'جاوب الأسئلة', route: 'settings', params: { section: 'investing' } });
  assert.deepEqual(a.readiness.items.map((x) => x.title),
    ['سيولة الشهر', 'صندوق الطوارئ', 'ديون بفايدة', 'الزكاة والتطهير', 'فلوس محتاجها قريب', 'ملفك الاستثماري']);
  // the advice: risk profile, a monthly amount, idle money, and nothing alarming
  assert.deepEqual(ids(a), ['risk-profile', 'contribution', 'idle-money', 'all-good']);
  const c = item(a, 'contribution');
  assert.deepEqual(c.action, { label: 'وزّع المبلغ', route: 'plan', params: { mode: 'manual', amount: 600000 } });
  assert.equal(c.provenance, 'data');
  assert.ok(c.body.includes('6,000'), c.body);
  const idle = item(a, 'idle-money');
  assert.equal(idle.insightId, 'idle-money');
  // the Vanguard finding it cites, worded as checked against the claim; the plan page does the split
  assert.ok(idle.body.includes(` ${IDLE_MONEY_RESEARCH} `), idle.body);
  assert.ok(idle.body.endsWith('وزّعها من صفحة الخطة.'), idle.body);
  assert.deepEqual(idle.claimIds, ['portfolio:vanguard-lump-sum-vs-dca']);
  assert.deepEqual(idle.sourceIds, ['vanguard-cost-averaging']);
  assert.equal(idle.provenance, 'data');
  assert.equal(item(a, 'all-good').tone, 'success');
  assert.ok(item(a, 'all-good').body.includes('12'));
  // the cited sources are those of the items, whatever the registry holds
  assert.deepEqual(a.sources.map((s) => s.id), [...new Set(a.items.flatMap((x) => x.sourceIds))]);
  assert.equal(a.contribution.suggested.amount, 600000);
  assert.equal(a.rebalance.status, 'empty');
  assertInvariants(state, a);
  // investReadiness is the same from advice.js and readiness.js
  assert.deepEqual(investReadiness(state, TODAY), a.readiness);
  assert.deepEqual(readinessDirect(state, TODAY, getDerived(state, TODAY)), a.readiness);
});

test('F with half an emergency fund: partial, blocking; with none: todo', () => {
  const { state } = stateF({ savings: egp(50000) });
  const a = getAdvice(state, TODAY);
  const em = ritem(a, 'emergency');
  assert.equal(em.status, 'partial');
  assert.equal(em.data.gap, 3400000);
  // 'كمّل الصندوق' opens the plan in manual mode with what the fund still lacks
  assert.deepEqual(em.action, { label: 'كمّل الصندوق', route: 'plan', params: { mode: 'manual', amount: 3400000 } });
  assert.equal(em.blocking, true);
  assert.equal(a.readiness.ready, false);
  assert.equal(a.readiness.blockingCount, 1);
  const adv = item(a, 'emergency-first');
  assert.equal(adv.tone, 'warning');
  assert.equal(adv.priority, 20);
  assert.equal(adv.insightId, 'emergency-fund');
  assert.equal(adv.provenance, 'data');
  assert.ok(adv.body.includes('50,000') && adv.body.includes('84,000'), adv.body);
  assert.ok(!ids(a).includes('contribution'), 'not ready: no monthly amount yet');
  assert.ok(!ids(a).includes('idle-money'));
  assertInvariants(state, a);

  const z = getAdvice(stateF({ savings: 0 }).state, TODAY);
  assert.equal(ritem(z, 'emergency').status, 'todo');
  assert.equal(ritem(z, 'emergency').data.gap, 8400000);
  assert.deepEqual(ritem(z, 'emergency').action.params, { mode: 'manual', amount: 8400000 });
  assert.ok(ids(z).includes('emergency-first'));
});

test('F with a fund short only by currency rounding: complete for readiness, advice, insights and the plan', () => {
  // 5 piasters short of 84,000 EGP with riyals in use (one halala is 14.33 piasters): rounding, not money to put aside
  const f = fixture({ today: TODAY, settings: { fxRates: sarRates() } });
  addF(f, { savings: egp(84000) - 5 });
  f.account({ type: 'wallet', name: 'محفظة ريال', currency: 'SAR', openingBalance: sar(100), openingDate: '2026-08-01' });
  const a = getAdvice(f.state, TODAY);
  const em = ritem(a, 'emergency');
  assert.deepEqual([em.status, em.blocking, em.action, em.data.gap], ['ok', false, null, 0]);
  assert.equal(a.readiness.ready, true);
  assert.ok(!ids(a).includes('emergency-first'), ids(a).join(', '));
  assert.ok(ids(a).includes('contribution'), 'ready: the monthly amount is offered');
  const d = getDerived(f.state, TODAY);
  assert.ok(!d.insights.some((x) => x.id === 'emergency-fund'), 'no "still short" insight');
  assert.ok(!d.plan.actions.some((x) => x.step === 'emergency'), 'the allocation plan puts nothing in the fund');
  assertInvariants(f.state, a);

  // the same 5 piasters with pounds only are still missing
  const p = fixture({ today: TODAY });
  addF(p, { savings: egp(84000) - 5 });
  const b = getAdvice(p.state, TODAY);
  assert.equal(ritem(b, 'emergency').status, 'partial');
  assert.deepEqual(ritem(b, 'emergency').action.params, { mode: 'manual', amount: 5 });
  assert.ok(ids(b).includes('emergency-first'));
});

test('an empty state: liquidity and emergency unknown, not ready, asks for expenses', () => {
  const f = fixture({ today: TODAY });
  const a = getAdvice(f.state, TODAY);
  assert.equal(ritem(a, 'liquidity').status, 'unknown');
  assert.equal(ritem(a, 'emergency').status, 'unknown');
  assert.equal(a.readiness.ready, false);
  const e = item(a, 'estimate-expenses');
  assert.ok(e);
  assert.equal(e.provenance, 'mizan_guidance');
  assert.deepEqual(e.action, { label: 'اكتب التقدير', route: 'settings', params: { section: 'income' } });
  assertInvariants(f.state, a);
});

test('a debt of kind other asks to confirm; once marked interest it blocks', () => {
  const { f, state } = stateF();
  const debt = f.debt({ direction: 'i_owe', person: 'البنك', kind: 'other', openingAmount: egp(30000), date: '2026-11-01' });
  const a = getAdvice(state, TODAY);
  const r = ritem(a, 'interest_debt');
  assert.equal(r.status, 'check');
  assert.equal(r.blocking, false);
  assert.deepEqual(r.data.debts.map((x) => [x.debtId, x.kind, x.outstanding]), [[debt.id, 'other', 3000000]]);
  assert.equal(a.readiness.ready, true);
  assert.ok(ids(a).includes('confirm-debt-kind'));
  assert.ok(!ids(a).includes('interest-debt'));
  assertInvariants(state, a);

  debt.kind = 'interest'; // forward-compatible kind (SPEC 15.6)
  const next = { ...state }; // a new state object: fresh derive and advice
  const b = getAdvice(next, TODAY);
  assert.notEqual(b, a);
  assert.equal(ritem(b, 'interest_debt').status, 'todo');
  assert.equal(b.readiness.ready, false);
  const adv = item(b, 'interest-debt');
  assert.equal(adv.tone, 'danger');
  assert.equal(adv.priority, 15);
  assert.equal(adv.provenance, 'mizan_rule');
  assert.ok(adv.body.includes('30,000'), adv.body);
  assert.ok(adv.body.includes('متوقع'), 'returns are expected, never promised');
  assert.ok(!ids(b).includes('confirm-debt-kind'));
  assertInvariants(next, b);
});

test('interest income to purify blocks investing and comes first', () => {
  const { f, acc, state } = stateF();
  f.tx({ type: 'income', amount: egp(1000), accountId: acc.bank.id, categoryId: 'inc_interest', date: '2026-11-15' });
  const a = getAdvice(state, TODAY);
  const r = ritem(a, 'zakat_purification');
  assert.equal(r.status, 'todo');
  assert.equal(r.data.purificationRemaining, 100000);
  assert.equal(r.data.zakatOwed, 0);
  assert.equal(a.readiness.ready, false);
  const adv = item(a, 'purify-first');
  assert.equal(adv.priority, 12);
  assert.equal(adv.insightId, 'purification');
  assert.ok(adv.body.includes('1,000'), adv.body);
  assertInvariants(state, a);
});

test('zakat that is due comes before investing', () => {
  const f = fixture({
    today: TODAY,
    settings: { hawlStartDate: '2025-11-01', metalPrices: { gold24: egp(1000), gold21: 0, gold18: 0, silver: 0 }, metalPricesUpdatedAt: '2026-12-01' },
  });
  addF(f);
  const a = getAdvice(f.state, TODAY);
  const z = getDerived(f.state, TODAY).zakat;
  assert.equal(z.hawl.status, 'due');
  const r = ritem(a, 'zakat_purification');
  assert.equal(r.status, 'todo');
  assert.equal(r.data.zakatOwed, z.remainingCurrent + z.unpaidRecordsTotal);
  assert.ok(r.data.zakatOwed > 0);
  const adv = item(a, 'zakat-first');
  assert.equal(adv.tone, 'danger');
  assert.equal(adv.priority, 13);
  assert.equal(adv.insightId, 'zakat-due');
  assertInvariants(f.state, a);
});

test('a liquidity deficit comes first', () => {
  const f = fixture({ today: TODAY });
  const bank = f.account({ type: 'bank', name: 'البنك', openingBalance: egp(1000), openingDate: '2026-08-01' });
  f.account({ type: 'savings', name: 'توفير', openingBalance: egp(100000), openingDate: '2026-08-01' });
  for (const m of ['09', '10', '11']) {
    f.tx({ type: 'income', amount: egp(14000), accountId: bank.id, categoryId: 'inc_salary', date: `2026-${m}-01` });
    f.tx({ type: 'expense', amount: egp(14000), accountId: bank.id, categoryId: 'exp_food', date: `2026-${m}-10` });
  }
  const a = getAdvice(f.state, TODAY);
  const liq = getDerived(f.state, TODAY).liquidity;
  assert.ok(liq.deficit > 0);
  assert.equal(ritem(a, 'liquidity').status, 'todo');
  assert.deepEqual(ritem(a, 'liquidity').data, { deficit: liq.deficit });
  const adv = item(a, 'liquidity-first');
  assert.equal(adv.tone, 'danger');
  assert.equal(adv.insightId, 'liquidity-deficit');
  assert.equal(a.items[0].id, 'liquidity-first');
  assertInvariants(f.state, a);
});

test('money needed soon in a price-moving class: emergency bucket and a short goal', () => {
  const { f, state } = stateF();
  const gold = moneyHolding(f, 'gold', 5000, { bucket: 'emergency', name: 'ذهب الطوارئ' });
  const goal = f.goal({ name: 'جهاز', targetAmount: egp(50000), targetDate: '2027-06-01' });
  const fund = moneyHolding(f, 'equity_fund', 10000, { goalId: goal.id, name: 'صندوق للجهاز' });
  const a = getAdvice(state, TODAY);
  const r = ritem(a, 'soon_money');
  assert.equal(r.status, 'todo');
  assert.equal(r.blocking, false, 'not a blocker');
  const reasons = Object.fromEntries(r.data.items.map((x) => [x.holdingId, x.reason]));
  assert.deepEqual(reasons, { [gold.id]: 'emergency', [fund.id]: 'short' });
  assert.equal(r.data.items.find((x) => x.holdingId === fund.id).goalId, goal.id);
  const g = item(a, `soon-money:${fund.id}`);
  const e = item(a, `soon-money:${gold.id}`);
  assert.ok(g && e);
  assert.equal(g.priority, 22);
  assert.equal(g.provenance, 'mizan_default');
  assert.deepEqual(g.defaultsUsed, ['soonMoneyMaxRisk']);
  assert.ok(g.body.includes('6'), g.body);
  assert.ok(g.body.includes('شهور'), g.body);
  assert.deepEqual(g.action, { label: 'افتح الاستثمار', route: 'investments', params: { holdingId: fund.id } });
  assertInvariants(state, a);
});

test('the risk profile is set by answering every question or by a custom allocation', () => {
  const answered = fixture({ today: TODAY, settings: { riskAnswers: { ...ALL_ANSWERED } } });
  addF(answered);
  const a = getAdvice(answered.state, TODAY);
  assert.equal(ritem(a, 'risk_profile').status, 'ok');
  assert.ok(!ids(a).includes('risk-profile'));
  assertInvariants(answered.state, a);

  const custom = fixture({ today: TODAY, settings: { customAllocation: { sukuk: 50, gold: 50 } } });
  addF(custom);
  assert.equal(ritem(getAdvice(custom.state, TODAY), 'risk_profile').status, 'ok');

  const partly = fixture({ today: TODAY, settings: { riskAnswers: { [RISK_QUESTIONS[0].id]: 0 } } });
  addF(partly);
  const p = getAdvice(partly.state, TODAY);
  assert.equal(ritem(p, 'risk_profile').status, 'todo');
  assert.equal(ritem(p, 'risk_profile').data.answered, 1);
  assert.ok(item(p, 'risk-profile').body.includes('متوازن'));
});

// ---------------------------------------------------------------------------
// Advice from the plans
// ---------------------------------------------------------------------------

test('R + F: rebalancing advice names the largest drift (gold at 40%)', () => {
  const { f, state } = stateF();
  addR(f);
  const a = getAdvice(state, TODAY);
  const rb = item(a, 'rebalance');
  assert.ok(rb);
  assert.equal(rb.insightId, 'rebalance');
  assert.equal(rb.priority, 32);
  assert.equal(rb.tone, 'warning');
  assert.equal(rb.provenance, 'mizan_default');
  assert.ok(rb.body.includes('ذهب'), rb.body);
  assert.ok(rb.body.includes('40'), rb.body);
  assert.ok(rb.body.includes('11'), 'months until within the band');
  assert.deepEqual(rb.action, { label: 'شوف خطة التوازن', route: 'advice', params: { tab: 'balance' } });
  assert.equal(rb.data.assetClass, 'gold');
  assert.equal(a.rebalance.status, 'needs_sells');
  assert.equal(a.contribution.monthsToBand.months, 11);
  assertInvariants(state, a);
});

test('a non-compliant stock is the first item: exit it', () => {
  const { f, state } = stateF();
  const stock = f.holding({
    ...OPENED, assetClass: 'stock', name: 'سهم بنك تقليدي', shariaStatus: 'noncompliant', unit: 'share',
    openingQuantity: 100, price: egp(100), openingCost: egp(8000),
  });
  const a = getAdvice(state, TODAY);
  const first = a.items[0];
  assert.equal(first.id, `exit-noncompliant:${stock.id}`);
  assert.equal(first.priority, 10);
  assert.equal(first.tone, 'danger');
  assert.equal(first.provenance, 'mizan_rule');
  assert.equal(first.insightId, `noncompliant:${stock.id}`);
  assert.deepEqual(first.action, { label: 'شوف خطة التوازن', route: 'advice', params: { tab: 'balance' } });
  assert.equal(first.data.capital, 800000);
  assert.equal(first.data.toPurify, 200000);
  assert.ok(first.body.includes('8,000') && first.body.includes('2,000'), first.body);
  assert.ok(first.body.endsWith(`، ${EXIT_PURIFY}`), first.body);
  // a stock: SS 21's screening rules (3/4/8: giving up the investment once they stop being met)
  assert.deepEqual(first.claimIds, ['sharia:aaoifi-ss21-screening-thresholds']);
  assert.deepEqual(first.sourceIds, ['aaoifi-ss21']);
  assertInvariants(state, a);

  // outside the long-term bucket the action opens the holding
  const g = stateF();
  const goal = g.f.goal({ name: 'عربية', targetAmount: egp(100000), targetDate: '2029-01-01' });
  const s2 = g.f.holding({
    ...OPENED, assetClass: 'stock', name: 'سهم', shariaStatus: 'noncompliant', unit: 'share', openingQuantity: 10,
    price: egp(100), openingCost: egp(1000), goalId: goal.id,
  });
  const b = getAdvice(g.state, TODAY);
  assert.deepEqual(item(b, `exit-noncompliant:${s2.id}`).action,
    { label: 'افتح الاستثمار', route: 'investments', params: { holdingId: s2.id } });
});

test('concentration, review and unscreened stocks', () => {
  const { f, state } = stateF();
  const stock = f.holding({ ...OPENED, assetClass: 'stock', name: 'سهم أ', unit: 'share', openingQuantity: 20, price: egp(100), openingCost: egp(2000) });
  moneyHolding(f, 'other', 1000, { name: 'حاجة تانية' });
  const a = getAdvice(state, TODAY);
  const c = item(a, `concentration:holding:${stock.id}`);
  assert.ok(c);
  assert.equal(c.tone, 'info', 'a small portfolio gets info, not a warning');
  // one stock: FINRA's report of what "some experts" recommend joins the definition; the limit stays Mizan's default
  assert.deepEqual(c.claimIds, ['portfolio:finra-concentration-risk-definition', 'portfolio:finra-single-stock-10pct']);
  assert.equal(c.provenance, 'mizan_default');
  assert.ok(c.body.includes('ميزان بيفضّل'), c.body);
  assert.equal(c.priority, 34);
  assert.ok(c.body.includes('10%'), c.body);
  const r = item(a, 'review-holdings');
  assert.ok(r);
  assert.ok(r.body.includes('حاجة تانية'));
  assert.deepEqual(r.action, { label: 'افحص السهم', route: 'advice', params: { tab: 'screen' } });
  const s = item(a, 'screen-stocks');
  assert.ok(s);
  assert.equal(s.insightId, 'purification-pct-missing');
  assert.deepEqual(s.action, { label: 'احسب النسبة', route: 'advice', params: { tab: 'screen', holdingId: stock.id } });
  assert.deepEqual(s.defaultsUsed, ['screen']);
  assert.ok(s.body.endsWith('ميزان بيحسب التطهير كنسبة من التوزيعات، ودي طريقة أبسط من طريقة المعيار الشرعي لأيوفي رقم 21.'), s.body);
  assert.deepEqual(s.claimIds, ['sharia:aaoifi-ss21-purification']);
  assertInvariants(state, a);

  const custom = fixture({ today: TODAY, settings: { customAllocation: { gold: 80, sukuk: 20 } } });
  addF(custom);
  const t = item(getAdvice(custom.state, TODAY), 'concentration:target:gold');
  assert.ok(t);
  assert.equal(t.priority, 35);
  assert.ok(t.body.includes('80%'));
});

test('exit citations follow the asset class; deposits and other classes cite nothing', () => {
  const { f, state } = stateF();
  const nc = { ...OPENED, shariaStatus: 'noncompliant' };
  const h = {
    fund: f.holding({ ...nc, assetClass: 'equity_fund', name: 'صندوق', unit: 'unit', openingQuantity: 10, price: egp(100), openingCost: egp(1000) }),
    sukuk: f.holding({ ...nc, assetClass: 'sukuk', name: 'سند', unit: 'unit', openingQuantity: 10, price: egp(100), openingCost: egp(900) }),
    gold: f.holding({ ...nc, assetClass: 'gold', name: 'ذهب مؤجل', unit: 'gram', openingQuantity: 1, price: egp(4000), openingCost: egp(4000) }),
    mm: moneyHolding(f, 'money_market', 1000, { ...nc, name: 'صندوق نقدي تقليدي' }),
    dep: moneyHolding(f, 'islamic_deposit', 1000, { ...nc, name: 'وديعة' }),
    other: moneyHolding(f, 'other', 1000, { ...nc, name: 'حاجة' }),
  };
  const a = getAdvice(state, TODAY);
  const exit = (x) => item(a, `exit-noncompliant:${x.id}`);
  assert.deepEqual(exit(h.fund).claimIds, ['sharia:aaoifi-ss21-screening-thresholds']);
  assert.deepEqual(exit(h.sukuk).claimIds, ['sharia:aaoifi-ss21-bonds-prohibited', 'sharia:iifa-178-sukuk']);
  assert.deepEqual(exit(h.sukuk).sourceIds, ['aaoifi-ss21', 'iifa-178']);
  assert.deepEqual(exit(h.gold).claimIds, ['sharia:iifa-84-gold-possession']);
  assert.deepEqual(exit(h.mm).claimIds, ['sharia:aaoifi-ss21-bonds-prohibited']);
  assert.deepEqual([exit(h.dep).claimIds, exit(h.other).claimIds], [[], []]);
  for (const x of Object.values(h)) {
    const e = exit(x);
    assert.equal(e.provenance, 'mizan_rule');
    assert.ok(e.body.endsWith(`، ${EXIT_PURIFY}`), e.body);
  }
  // with a profit the body says how much of it is profit; with none it does not
  assert.match(exit(h.sukuk).body, /يرجع لخطتك، واللي زيادة عنه \(حوالي \u2066100\u2069 ج\.م\) ربح، والربح يتطهّر/);
  assert.ok(!exit(h.dep).body.includes('زيادة عنه'), exit(h.dep).body);
  assertInvariants(state, a);
});

test('concentration in one business cites the definition only', () => {
  const { f, state } = stateF();
  const biz = moneyHolding(f, 'business', 2000, { name: 'مشروع' });
  moneyHolding(f, 'other', 1000, { name: 'حاجة تانية' });
  const a = getAdvice(state, TODAY);
  const c = item(a, `concentration:holding:${biz.id}`);
  assert.ok(c);
  assert.deepEqual(c.claimIds, ['portfolio:finra-concentration-risk-definition']);
  assertInvariants(state, a);
});

test('ready with no long-term money and little idle cash: start investing', () => {
  const { acc, f, state } = stateF();
  f.tx({ type: 'expense', amount: egp(41500), accountId: acc.bank.id, categoryId: 'exp_food', date: '2026-12-05' });
  const a = getAdvice(state, TODAY);
  assert.equal(a.readiness.ready, true);
  assert.ok(!ids(a).includes('idle-money'));
  const s = item(a, 'start-investing');
  assert.ok(s);
  assert.equal(s.priority, 44);
  assert.deepEqual(s.action, { label: 'شوف سياستك', route: 'advice', params: { tab: 'policy' } });
  assertInvariants(state, a);
});

// ---------------------------------------------------------------------------
// Dashboard pick, memo, purity
// ---------------------------------------------------------------------------

test('pickDashboardAdvice skips successes and what an insight already says', () => {
  const { f, state } = stateF();
  addR(f);
  const a = getAdvice(state, TODAY);
  const insights = getDerived(state, TODAY).insights;
  assert.ok(insights.some((x) => x.id === 'rebalance'));
  assert.equal(pickDashboardAdvice(a, insights).id, 'risk-profile');

  state.settings.riskAnswers = { ...ALL_ANSWERED };
  const next = { ...state };
  const b = getAdvice(next, TODAY);
  assert.ok(ids(b).includes('rebalance'));
  assert.equal(pickDashboardAdvice(b, getDerived(next, TODAY).insights).id, 'contribution');

  assert.equal(pickDashboardAdvice({ items: [{ id: 'all-good', tone: 'success', insightId: null }] }, []), null);
  assert.equal(pickDashboardAdvice(
    { items: [{ id: 'rebalance', tone: 'warning', insightId: 'rebalance' }, { id: 'idle-money', tone: 'info', insightId: 'idle-money' }] },
    [{ id: 'rebalance' }, { id: 'idle-money' }],
  ), null);
  assert.equal(pickDashboardAdvice({ items: [] }, []), null);
  assert.equal(pickDashboardAdvice(null, null), null);
});

test('getAdvice is memoized per state and date; buildAdvice accepts a derive result', () => {
  const { state } = stateF();
  const a = getAdvice(state, TODAY);
  assert.equal(getAdvice(state, TODAY), a);
  assert.notEqual(getAdvice(state, '2026-12-10'), a);
  assert.notEqual(getAdvice({ ...state }, TODAY), a);
  assert.deepEqual(buildAdvice(state, TODAY), a);
  assert.deepEqual(buildAdvice(state, TODAY, derive(state, TODAY)), a);
});

test('purity: advice over a deep-frozen state, nothing is written', () => {
  assertPure(() => {
    const f = fixture({ today: TODAY });
    addF(f, { savings: egp(50000) });
    addR(f);
    f.holding({ ...OPENED, assetClass: 'stock', name: 'سهم بنك', shariaStatus: 'noncompliant', unit: 'share', openingQuantity: 100, price: egp(100), openingCost: egp(8000) });
    f.debt({ direction: 'i_owe', person: 'البنك', kind: 'other', openingAmount: egp(30000), date: '2026-11-01' });
    return f.state;
  });
  assertPure(() => fixture({ today: TODAY }).state);
});

test('digits follow the settings', () => {
  const f = fixture({ today: TODAY, settings: { digits: 'arab' } });
  addF(f, { savings: egp(50000) });
  const a = getAdvice(f.state, TODAY);
  const em = item(a, 'emergency-first');
  assert.ok(em.body.includes('٥٠٬٠٠٠') || em.body.includes('٥٠,٠٠٠'), em.body);
  assert.ok(!/[0-9]/.test(em.body), em.body);
});

test('completeFundAction: the plan in manual mode for the emergency gap, the plain plan when nothing is missing', () => {
  assert.deepEqual(completeFundAction({ gap: 125000 }), { label: 'كمّل الصندوق', route: 'plan', params: { mode: 'manual', amount: 125000 } });
  for (const em of [{ gap: 0 }, { gap: -5 }, { gap: 1.5 }, {}, null, undefined]) {
    assert.deepEqual(completeFundAction(em), { label: 'كمّل الصندوق', route: 'plan' });
  }
});
