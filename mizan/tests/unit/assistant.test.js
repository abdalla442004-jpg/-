import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSISTANT_RULES, buildAssistantContext, buildAssistantInput, assistantTools, askAssistant, fitResult, MAX_CONTEXT_CHARS, MAX_TURNS,
} from '../../src/claude/assistant.js';
import { buildDemoState } from '../../src/data/demo.js';
import { getDerived } from '../../src/domain/derive.js';
import { fixture } from './_helpers.js';
import { SCREEN_NOTE } from '../../src/claude/assistant.js';
import { SCREEN_THRESHOLD_CLAIMS } from '../../src/core/adviceSources.js';
import { getAdvice } from '../../src/domain/advice.js';
import { rebalancePlan } from '../../src/domain/rebalance.js';
import { SOURCES, CLAIMS, claimById, sourceIdsForClaims } from '../../src/core/sources.js';
import { INVEST_DEFAULTS, PROVENANCES } from '../../src/core/investDefaults.js';
import { egp, sar, sarRates } from './_helpers.js';
import { buildZakatRecord } from '../../src/domain/zakat.js';
import { addF, addR, moneyHolding } from './_investFixtures.js';
import { findUnverifiedTerms, hasUnnegatedGuarantee } from './_investTerms.js';
import { ASSET_CLASSES, ZAKAT_JEWELRY_OPTIONS, ZAKAT_JEWELRY_CLAIMS, NISAB_GOLD_KARAT_OPTIONS } from '../../src/core/constants.js';

const TODAY = '2026-12-09';
const setup = (onDraft) => {
  const s = buildDemoState({ today: TODAY });
  const d = getDerived(s, TODAY);
  const tools = Object.fromEntries(assistantTools({ getState: () => s, getDerived: () => d, today: TODAY, onDraft }).map((t) => [t.name, t]));
  return { s, d, tools };
};
const size = (v) => JSON.stringify(v).length;

test('rules: English instructions with the fixed requirements', () => {
  assert.match(ASSISTANT_RULES, /Egyptian Arabic/);
  assert.match(ASSISTANT_RULES, /MINOR units/);
  assert.match(ASSISTANT_RULES, /currency/i);
  assert.match(ASSISTANT_RULES, /riba/);
  assert.match(ASSISTANT_RULES, /never saves|never save/i);
});

test('rules: Sharia guidance follows Mizan\'s rules, names a body only when its source is listed, and sends hard cases to a trusted scholar', () => {
  const start = ASSISTANT_RULES.indexOf('\nSHARIA\n');
  const end = ASSISTANT_RULES.indexOf('\nINVESTING\n', start);
  assert.ok(start > 0 && end > start, 'SHARIA comes before INVESTING');
  const sharia = ASSISTANT_RULES.slice(start, end);
  // Mizan's rules are not all the cautious choices (jewelry exempt, the gold nisab, debts deducted): the rules never say
  // they are, so Claude does not tell the user so either
  assert.match(sharia, /follows Mizan's Sharia rules and the user's choices in settings \(never call them the cautious view: some defaults are not\)/);
  assert.doesNotMatch(sharia, /which take the cautious view|الأحوط/);
  assert.match(sharia, /name one only when it is in the "sources" list of a tool result or of the data/);
  assert.match(sharia, /Never recommend riba/);
  assert.match(sharia, /gold must be exchanged hand to hand/, 'kept');
  assert.match(sharia, /تطهير/, 'kept');
  assert.match(sharia, /general guidance/);
  assert.match(sharia, /suggest asking a scholar the user trusts \(عالم تثق فيه\)/);
  // no fatwa body is offered as the place to ask, and no body's view on bank interest is stated anywhere
  assert.doesNotMatch(ASSISTANT_RULES, /Dar al-Ifta|دار الإفتاء|qualified scholar/);
  assert.match(ASSISTANT_RULES, /Where verified sources differ, give both views briefly and fairly, say which one Mizan follows and why/);
  assert.match(ASSISTANT_RULES, /say only that scholars differ, give Mizan's rule and suggest a trusted scholar/);
  assert.match(ASSISTANT_RULES, /never state any body's position on bank interest or bank certificates/);
  assert.match(ASSISTANT_RULES, /Never present an index methodology, a regulator's warning or a provider's research as a fatwa/);
});

test('context: within 12,000 chars on the demo, valid JSON body, no functions', () => {
  const { s, d } = setup();
  const c = buildAssistantContext(s, d, TODAY);
  assert.ok(c.length <= MAX_CONTEXT_CHARS, String(c.length));
  const body = JSON.parse(c.slice(c.indexOf('{')));
  assert.equal(body.baseCurrency, 'EGP');
  assert.ok(body.accounts.length);
});

test('context: a huge state is shrunk to the limit', () => {
  const f = fixture({ today: TODAY });
  for (let i = 0; i < 120; i += 1) f.account({ name: `حساب رقم ${i} بإسم طويل جدًا لزيادة الحجم`, type: 'bank', openingBalance: 1000 + i });
  for (let i = 0; i < 80; i += 1) f.goal({ name: `هدف ${i}`, targetAmount: 100000, targetDate: '2027-12-01' });
  const c = buildAssistantContext(f.state, null, TODAY);
  assert.ok(c.length <= MAX_CONTEXT_CHARS, String(c.length));
  assert.ok(buildAssistantContext(f.state, null, TODAY, 3000).length <= 3000);
});

test('input: instructions first, last 20 turns kept, always ends on a user turn', () => {
  const { s, d } = setup();
  const turns = [];
  for (let i = 0; i < 30; i += 1) { turns.push({ role: 'user', content: `q${i}` }, { role: 'assistant', content: `a${i}` }); }
  turns.push({ role: 'user', content: 'last' });
  const input = buildAssistantInput(turns, s, d, TODAY);
  assert.equal(input[0].role, 'user');
  assert.ok(input[0].content.startsWith(ASSISTANT_RULES));
  assert.ok(input.length <= MAX_TURNS + 1);
  assert.equal(input[input.length - 1].content, 'last');
  assert.ok(input.slice(1).every((t) => t.content.trim()));
  assert.throws(() => buildAssistantInput([], s, d, TODAY));
  assert.throws(() => buildAssistantInput([{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }], s, d, TODAY));
  // junk turns are ignored
  assert.equal(buildAssistantInput([{ role: 'system', content: 'z' }, null, { role: 'user', content: 'hi' }, { role: 'user', content: '  ' }], s, d, TODAY).length, 2);
});

test('askAssistant: cache false, default tier, tools, streams text, returns text', async () => {
  const { s, d } = setup();
  let seen; const streamed = [];
  const sample = async (input, opts) => { seen = { input, opts }; opts.onText({ text: 'اهلا', delta: 'اهلا' }); return { text: 'اهلا بيك', truncated: false }; };
  const r = await askAssistant({ sample, turns: [{ role: 'user', content: 'كام فلوسي؟' }], state: s, d, today: TODAY, onText: (u) => streamed.push(u.text) });
  assert.equal(r.text, 'اهلا بيك');
  assert.equal(seen.opts.cache, false);
  assert.equal(seen.opts.modelTier, 'default');
  assert.deepEqual(streamed, ['اهلا']);
  assert.deepEqual(seen.opts.tools.map((t) => t.name).sort(), ['draftTransaction', 'getCategoryBreakdown', 'getHolding', 'getInvestmentAdvice', 'getLiquidityPlan', 'getMonthSummary', 'getRebalancePlan', 'getTransactions', 'getZakatDetails', 'screenStock']);
  for (const t of seen.opts.tools) { assert.ok(t.description.length <= 1024 && /^[A-Za-z0-9_-]{1,128}$/.test(t.name)); assert.ok(size(t.inputSchema) <= 4096); }
});

test('askAssistant: string results, no tools when the host has none, errors propagate', async () => {
  const { s, d } = setup();
  let opts;
  const sample = async (_i, o) => { opts = o; return 'نص'; };
  sample.limits = async () => ({ maxPromptBytes: 1 });
  assert.equal((await askAssistant({ sample, turns: [{ role: 'user', content: 'x' }], state: s, d, today: TODAY })).text, 'نص');
  assert.equal(opts.tools, undefined);
  const failing = async () => { throw { code: 'rate_limited', message: 'x' }; };
  await assert.rejects(askAssistant({ sample: failing, turns: [{ role: 'user', content: 'x' }], state: s, d, today: TODAY }), (e) => e.code === 'rate_limited');
  await assert.rejects(askAssistant({ sample: null, turns: [{ role: 'user', content: 'x' }], state: s, d, today: TODAY }), (e) => e.code === 'sampling_disabled');
});

test('tools: every result is small plain JSON (<= 32 KB)', () => {
  const { s, tools } = setup();
  const calls = {
    getTransactions: { from: '2026-01-01', to: TODAY, limit: 500 },
    getMonthSummary: { month: '2026-11' }, getCategoryBreakdown: { from: '2026-06-01', to: TODAY },
    getHolding: { id: s.holdings[0].id }, getZakatDetails: {}, getLiquidityPlan: {},
  };
  for (const [name, input] of Object.entries(calls)) {
    const r = tools[name].execute(input, {});
    assert.ok(size(r) <= 32 * 1024, name);
    assert.deepEqual(JSON.parse(JSON.stringify(r)), r, `${name} is plain JSON`);
  }
});

test('getTransactions: coercion, limit cap, filters, newest first', () => {
  const { s, tools } = setup();
  const r = tools.getTransactions.execute({ from: '2026-06-01', to: TODAY, limit: '500' });
  assert.equal(r.shown, 50);
  assert.ok(r.count > 50);
  assert.ok(r.transactions.every((t, i) => i === 0 || r.transactions[i - 1].date >= t.date));
  assert.equal(tools.getTransactions.execute({ limit: 'abc' }).shown <= 20, true);
  assert.equal(tools.getTransactions.execute({ limit: -3 }).shown <= 20, true);
  const food = tools.getTransactions.execute({ from: '2026-06-01', to: TODAY, type: 'expense', categoryId: 'exp_food', limit: 5 });
  assert.ok(food.transactions.length > 0 && food.transactions.every((t) => t.type === 'expense' && t.category === 'أكل وبقالة'));
  assert.ok(food.transactions.every((t) => t.currency && Number.isInteger(t.amount) && Number.isInteger(t.amountBase)));
  assert.equal(tools.getTransactions.execute({ accountId: 'nope' }).count, 0);
  assert.ok(s.transactions.length > 100);
});

test('tools reject bad input with short English errors', () => {
  const { tools } = setup();
  const bad = [
    ['getTransactions', { from: '2026-13-01' }], ['getTransactions', { from: 'yesterday' }], ['getTransactions', { from: TODAY, to: '2026-01-01' }],
    ['getTransactions', { type: 'gift' }], ['getTransactions', { accountId: {} }],
    ['getMonthSummary', { month: '2026-13' }], ['getMonthSummary', { month: 'Dec' }],
    ['getCategoryBreakdown', { to: 'x' }], ['getHolding', {}], ['getHolding', { id: 'nope' }],
    ['draftTransaction', {}], ['draftTransaction', { type: 'expense', amount: -5 }], ['draftTransaction', { type: 'gift', amount: 5 }],
    ['draftTransaction', null], ['draftTransaction', []],
  ];
  for (const [name, input] of bad) {
    assert.throws(() => tools[name].execute(input, {}), (e) => e instanceof Error && !/[؀-ۿ]/.test(e.message) && e.message.length < 80, `${name} ${JSON.stringify(input)}`);
  }
  assert.doesNotThrow(() => tools.getMonthSummary.execute(undefined, {}));
  assert.doesNotThrow(() => tools.getZakatDetails.execute({ junk: 1 }, {}));
});

test('getMonthSummary matches the ledger', () => {
  const { d, tools } = setup();
  const r = tools.getMonthSummary.execute({});
  assert.equal(r.income, d.month.income);
  assert.equal(r.expenses, d.month.expenses);
  assert.equal(r.currency, 'EGP');
  assert.ok(r.byCategory.length && r.byCategory[0].name);
});

test('draftTransaction never writes: only calls onDraft with a normalized draft', () => {
  const drafts = [];
  const { s, tools } = setup((x) => drafts.push(x));
  const before = JSON.stringify(s);
  const acc = s.accounts[0];
  const r = tools.draftTransaction.execute({ type: 'expense', amount: '150', accountId: acc.id, categoryId: 'exp_food', note: 'غدا', extra: 'ignored' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.saved, false);
  assert.equal(JSON.stringify(s), before, 'state untouched');
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].payload.amount, 15000);
  assert.equal(drafts[0].payload.extra, undefined);
  assert.throws(() => tools.draftTransaction.execute({ type: 'expense', amount: 5, accountId: acc.id, date: '2027-06-01' }, {}));
  assert.equal(drafts.length, 1, 'a rejected draft is not shown');
});

test('getHolding / getZakatDetails / getLiquidityPlan content', () => {
  const { s, d, tools } = setup();
  const h = tools.getHolding.execute({ id: s.holdings[0].id }, {});
  assert.equal(h.id, s.holdings[0].id);
  assert.ok(h.currency && 'value' in h && 'shariaStatus' in h);
  const z = tools.getZakatDetails.execute({}, {});
  assert.equal(z.due, d.zakat.due);
  assert.ok(z.items.length && z.hawl.end === d.zakat.hawl.dueDate);
  const l = tools.getLiquidityPlan.execute({}, {});
  assert.equal(l.idle.amount, d.liquidity.idle.amount);
  assert.ok(l.plan.actions.length <= 8);
});

test('getZakatDetails: what is owed per currency, the items in their own currency, and a closed hawl still owed', () => {
  const f = fixture({
    today: '2026-12-25',
    settings: {
      metalPrices: { gold24: egp(6000), gold21: egp(5250), gold18: egp(4500), silver: egp(75) },
      metalPricesUpdatedAt: '2026-12-05', hawlStartDate: '2026-01-01', fxRates: sarRates(),
    },
  });
  f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(400000), openingDate: '2025-06-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(20000), openingDate: '2025-06-01' });
  f.tx({ type: 'zakat', amount: sar(200), accountId: rajhi.id, hawlKey: '2026-12-21', date: f.today });
  // a fresh copy per call: getDerived caches per state object and the state changes in place below
  const details = () => Object.fromEntries(assistantTools({ getState: () => structuredClone(f.state), today: f.today })
    .map((t) => [t.name, t])).getZakatDetails.execute({}, {});
  let z = details();
  assert.equal(z.currency, 'EGP');
  assert.deepEqual(z.dueByCurrency, { EGP: egp(10000), SAR: sar(500) });
  assert.deepEqual(z.currentByCurrency.SAR, { due: sar(500), paid: sar(200), remaining: sar(300), remainingBase: egp(300 * 14.33) });
  assert.equal(z.remaining, egp(10000) + egp(300 * 14.33));
  const item = z.items.find((i) => i.label === 'الراجحي');
  assert.deepEqual([item.currency, item.value, item.valueBase, item.zakatable], ['SAR', sar(20000), egp(286600), egp(286600)],
    'the riyal balance in riyals, its base value next to it');
  assert.equal(z.items.find((i) => i.label === 'بنك مصر').currency, 'EGP');

  f.state.zakatRecords.push(buildZakatRecord(f.state, f.today, f.env()));
  z = details();
  assert.equal(z.remaining, 0, 'the current hawl is tracked by its saved record now');
  assert.deepEqual(z.currentByCurrency, {});
  assert.equal(z.unpaidRecordsTotal, egp(10000) + egp(300 * 14.33));
  assert.deepEqual(z.unpaidRecords.map((r) => [r.hawlEnd, r.byCurrency.SAR.remaining, r.byCurrency.EGP.remaining]), [['2026-12-21', sar(300), egp(10000)]]);
  const { description } = setup().tools.getZakatDetails;
  assert.match(description, /currentByCurrency/);
  assert.match(description, /unpaidRecords/);
});

test('getZakatDetails: the jewelry views with the source their notes cite, and whole warnings (SPEC 15.0)', () => {
  // a running hawl with the wealth below the nisab: the warning gives both views and ends with the one Mizan applies
  const f = fixture({
    today: TODAY,
    settings: {
      metalPrices: { gold24: egp(6000), gold21: egp(5250), gold18: egp(4500), silver: egp(75) },
      metalPricesUpdatedAt: '2026-12-05', hawlStartDate: '2026-01-01', zakatJewelry: 'zakatable',
    },
  });
  f.account({ type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' });
  const d = getDerived(f.state, TODAY);
  const tools = Object.fromEntries(assistantTools({ getState: () => f.state, getDerived: () => d, today: TODAY }).map((t) => [t.name, t]));
  const z = tools.getZakatDetails.execute({}, {});
  const below = d.zakat.warnings.find((w) => w.code === 'below_nisab');
  assert.equal(d.zakat.hawl.status, 'running');
  assert.ok(below.message.length <= 450 && below.message.includes('وميزان يأخذ بالرأي الأول'), below.message);
  assert.ok(z.warnings.includes(below.message), 'the running-hawl message reaches the assistant whole');
  // the user's setting and both views, each note as the settings show it, with the fatwa they cite listed in sources
  assert.equal(z.jewelry.setting, 'zakatable');
  assert.deepEqual(z.jewelry.views, Object.entries(ZAKAT_JEWELRY_OPTIONS)
    .map(([key, o]) => ({ key, label: o.label, note: o.note, sourceIds: [...o.sourceIds] })));
  // the nisab (85 g of 21K gold by default) with the sources behind the 21K figure, listed before the jewelry fatwa,
  // and both gold figures the user can choose, with their notes as the settings show them
  const karat21 = [...NISAB_GOLD_KARAT_OPTIONS[21].sourceIds];
  assert.deepEqual(karat21, ['ifta-fatwa-8087', 'ifta-fatwa-8848']);
  const goldKarats = [21, 24].map((karat) => ({
    karat, label: NISAB_GOLD_KARAT_OPTIONS[karat].label, note: NISAB_GOLD_KARAT_OPTIONS[karat].note,
    sourceIds: [...NISAB_GOLD_KARAT_OPTIONS[karat].sourceIds],
  }));
  assert.deepEqual(goldKarats.map((k) => k.sourceIds), [karat21, []], 'only the 21K figure cites a source');
  assert.deepEqual(z.nisab, { value: 85 * egp(5250), basis: 'gold', karat: 21, grams: 85, fromGold24: false, sourceIds: karat21, goldKarats });
  assert.deepEqual(z.sources.map((s) => s.id), [...new Set([...karat21, ...sourceIdsForClaims(ZAKAT_JEWELRY_CLAIMS)])]);
  for (const s of z.sources) assert.deepEqual(Object.keys(s), ['id', 'name', 'publisher', 'title', 'url']);
  const listed = new Set(z.sources.map((s) => s.id));
  for (const v of z.jewelry.views) for (const id of v.sourceIds) assert.ok(listed.has(id), `${v.key}: ${id} is listed`);
  for (const id of z.nisab.sourceIds) assert.ok(listed.has(id), `nisab: ${id} is listed`);
  assert.match(tools.getZakatDetails.description, /the gold karat \(21 or 24/);
  assert.match(tools.getZakatDetails.description, /goldKarats \(both choices; name a holder only as a note does/);
  // 85 g of 24K gold cites no source (nisab.sourceIds is empty), yet the 21K figure's fatwas stay listed with its note,
  // so the assistant can still cite Dar al-Ifta's figure beside the user's choice
  const s24 = { ...f.state, settings: { ...f.state.settings, nisabGoldKarat: 24 } };
  const d24 = getDerived(s24, TODAY);
  const z24 = assistantTools({ getState: () => s24, getDerived: () => d24, today: TODAY }).find((t) => t.name === 'getZakatDetails').execute({}, {});
  assert.deepEqual([z24.nisab.karat, z24.nisab.value, z24.nisab.sourceIds], [24, 85 * egp(6000), []]);
  assert.deepEqual(z24.nisab.goldKarats, goldKarats);
  assert.deepEqual(z24.sources.map((s) => s.id), z.sources.map((s) => s.id));
  // the default setting when none is saved
  const demo = setup().tools.getZakatDetails.execute({}, {});
  assert.ok(['exempt', 'zakatable'].includes(demo.jewelry.setting));
  assert.ok(tools.getZakatDetails.description.length <= 1024 && /jewelry/.test(tools.getZakatDetails.description));
});

test('rules: who holds a zakat view is named only as a tool result lists it; the hawl rule Mizan applies is stated', () => {
  assert.match(ASSISTANT_RULES, /name a school of law or the majority only for jewelry zakat, exactly as the jewelry notes in getZakatDetails state them, and give the url of the source listed with them/);
  assert.match(ASSISTANT_RULES, /on other disputed zakat questions give the views without saying who holds them/);
  assert.match(ASSISTANT_RULES, /say that Mizan applies the view that the nisab counts at the start and the end of the hawl, so a fall below it in between does not break the hawl \(whoever follows the other view changes the hawl start date\)/);
  assert.doesNotMatch(ASSISTANT_RULES, /as Mizan's settings name them|say which one Mizan applies/);
});

test('fitResult trims oversized lists', () => {
  const big = { rows: Array.from({ length: 4000 }, (_, i) => ({ i, text: 'x'.repeat(20) })) };
  const r = fitResult(big);
  assert.equal(r.truncated, true);
  assert.ok(size(r) <= 32 * 1024);
  assert.equal(fitResult({ a: 1 }).a, 1);
});

// ----- investing tools (SPEC 15.5) -----

const DIRECTION_MARK = /[\u2066-\u2069\u200e\u200f\u202a-\u202e]/;
const englishError = (e) => e instanceof Error && !/[؀-ۿ]/.test(e.message) && e.message.length < 80;
const round1 = (n) => Math.round(n * 10) / 10;
// SPEC 15.3.2 screen test 1: debt 30 % (the boundary passes), deposits 15 %, income 1.2333… %
const SCREEN_CASE = { business: 'permissible', interestDebt: 900, interestDeposits: 450, denominator: 3000, impermissibleIncome: 37, totalRevenue: 3000 };

/** A screenStock result cites a source only through a claim in CLAIMS, and its note names only the listed sources. */
function assertScreenCitations(r) {
  const claimIds = new Set(CLAIMS.map((c) => c.id));
  const sourceIds = new Set(SOURCES.map((s) => s.id));
  for (const id of r.claimIds) assert.ok(claimIds.has(id), id);
  assert.deepEqual(r.sourceIds, sourceIdsForClaims(r.claimIds));
  assert.deepEqual(r.sources.map((s) => s.id), r.sourceIds);
  for (const s of r.sources) {
    assert.ok(sourceIds.has(s.id), s.id);
    assert.deepEqual(Object.keys(s), ['id', 'name', 'publisher', 'title', 'url']);
    assert.ok(r.note.includes(s.url) && r.note.includes(s.publisher), `the note names ${s.id} with its link`);
  }
  if (!r.sources.length) assert.equal(r.note, SCREEN_NOTE);
  assert.match(r.note, /Mizan default/);
  assert.match(r.note, /not a fatwa/);
  assert.deepEqual(findUnverifiedTerms(r.note, r.sources).map(String), [], 'the note names no unlisted body');
}

test('rules: the INVESTING block (SPEC 15.5)', () => {
  const start = ASSISTANT_RULES.indexOf('\nINVESTING\n');
  const end = ASSISTANT_RULES.indexOf('\nSAFETY', start);
  assert.ok(start > 0 && end > start, 'INVESTING comes before SAFETY');
  const block = ASSISTANT_RULES.slice(start, end);
  for (const re of [/getInvestmentAdvice/, /getRebalancePlan/, /screenStock/, /"sources"/, /url/, /Mizan calculation or default/,
    /حساب أو افتراض من ميزان/, /Never attribute a number or a ruling/, /specific stock, fund, bank or product/,
    /scholars differ/, /both views/, /expected/, /never guaranteed/]) {
    assert.match(block, re);
  }
  assert.deepEqual(findUnverifiedTerms(block, []).map(String), [], 'the block itself names no outside body');
  assert.equal(hasUnnegatedGuarantee(block), false);
});

test('investing tools: small plain JSON (<= 32 KB) in base minor units; descriptions name no outside body', () => {
  const { tools } = setup();
  const calls = [
    ['getInvestmentAdvice', {}], ['getInvestmentAdvice', undefined], ['getRebalancePlan', {}],
    ['getRebalancePlan', { newMoney: 2000000, allowSells: true }], ['screenStock', SCREEN_CASE], ['screenStock', {}],
  ];
  for (const [name, input] of calls) {
    const r = tools[name].execute(input, {});
    assert.ok(size(r) <= 32 * 1024, name);
    assert.deepEqual(JSON.parse(JSON.stringify(r)), r, `${name} is plain JSON`);
    assert.equal(r.truncated, undefined, `${name} is not cut on the demo`);
    assert.equal(DIRECTION_MARK.test(JSON.stringify(r)), false, `${name}: no direction marks`);
  }
  for (const name of ['getInvestmentAdvice', 'getRebalancePlan']) assert.equal(tools[name].execute({}, {}).currency, 'EGP');
  for (const name of ['getInvestmentAdvice', 'getRebalancePlan', 'screenStock']) {
    const t = tools[name];
    assert.ok(t.description.length <= 1024 && size(t.inputSchema) <= 4096, name);
    assert.deepEqual(findUnverifiedTerms(t.description + JSON.stringify(t.inputSchema), []).map(String), [], name);
  }
});

test('getInvestmentAdvice: readiness, advice and concentration from getAdvice; verified sources only', () => {
  const { s, tools } = setup();
  const a = getAdvice(s, TODAY);
  const r = tools.getInvestmentAdvice.execute({}, {});
  assert.deepEqual(Object.keys(r), ['currency', 'ready', 'readiness', 'advice', 'concentration', 'sources', 'note']);
  assert.equal(r.currency, a.currency);
  assert.equal(r.ready, a.readiness.ready);
  assert.deepEqual(r.readiness.map((x) => [x.id, x.status]), a.readiness.items.map((x) => [x.id, x.status]));
  assert.ok(r.readiness.every((x) => typeof x.title === 'string' && x.title.length > 0));
  assert.deepEqual(r.advice.map((x) => x.id), a.items.map((x) => x.id));
  const claimIds = new Set(CLAIMS.map((c) => c.id));
  const listed = new Set(r.sources.map((x) => x.id));
  for (const row of r.advice) {
    const it = a.items.find((x) => x.id === row.id);
    assert.ok(Object.keys(row).every((k) => ['id', 'tone', 'title', 'body', 'provenance', 'sourceIds'].includes(k)), row.id);
    assert.equal(row.tone, it.tone);
    assert.ok(PROVENANCES.includes(row.provenance), row.provenance);
    assert.ok(row.title.length > 0 && row.body.length > 0, row.id);
    for (const id of it.claimIds) assert.ok(claimIds.has(id), id);
    assert.deepEqual(it.sourceIds, sourceIdsForClaims(it.claimIds), it.id);
    assert.deepEqual(row.sourceIds || [], it.sourceIds, row.id);
    for (const id of row.sourceIds || []) assert.ok(listed.has(id), `${row.id}: ${id} is listed`);
    for (const text of [row.title, row.body]) {
      assert.deepEqual(findUnverifiedTerms(text, SOURCES).map(String), [], text);
      assert.equal(hasUnnegatedGuarantee(text), false, text);
    }
  }
  const sourceIds = new Set(SOURCES.map((x) => x.id));
  assert.deepEqual(r.sources, a.sources.map((x) => ({ id: x.id, name: x.name, publisher: x.publisher, title: x.title, url: x.url })));
  for (const src of r.sources) assert.ok(sourceIds.has(src.id) && typeof src.url === 'string' && src.url.length > 0, src.id);
  assert.equal(r.concentration.total, a.concentration.total);
  assert.ok(Number.isInteger(r.concentration.total));
  assert.deepEqual(r.concentration.items.map((x) => [x.kind, x.id]), a.concentration.items.map((x) => [x.kind, x.id]));
  assert.ok(r.concentration.items.every((x) => Number.isInteger(x.value) && x.pct === round1(x.pct)));
  assert.deepEqual(findUnverifiedTerms(r.note, []).map(String), [], 'the note names no outside body');
  assert.equal(hasUnnegatedGuarantee(r.note), false);
  assert.deepEqual(findUnverifiedTerms(JSON.stringify(r), SOURCES).map(String), []);
});

test('getRebalancePlan: the compact rebalancePlan with 1 dp drift rows (fixture R)', () => {
  const f = fixture({ today: TODAY });
  addF(f);
  addR(f);
  const tools = Object.fromEntries(assistantTools({ getState: () => f.state, today: TODAY }).map((t) => [t.name, t]));
  const inputs = [{}, { newMoney: egp(20000) }, { newMoney: egp(20000), allowSells: true }, { newMoney: String(egp(20000)), allowSells: 'true' }];
  for (const input of inputs) {
    const newMoney = Number(input.newMoney || 0);
    const allowSells = input.allowSells === true || input.allowSells === 'true';
    const p = rebalancePlan(f.state, TODAY, { newMoney, allowSells });
    const r = tools.getRebalancePlan.execute(input, {});
    const label = JSON.stringify(input);
    assert.equal(r.status, p.status, label);
    assert.equal(r.currency, 'EGP');
    assert.deepEqual([r.newMoney, r.allowSells, r.bandPct], [newMoney, allowSells, p.bandPct], label);
    assert.deepEqual(r.target, Object.fromEntries(Object.entries(p.target).map(([k, v]) => [k, round1(v)])));
    assert.deepEqual(r.buys.map((b) => [b.assetClass, b.amount]), p.buys.map((b) => [b.assetClass, b.amount]), label);
    assert.deepEqual(r.sells.map((x) => [x.assetClass, x.amount]), p.sells.map((x) => [x.assetClass, x.amount]), label);
    assert.deepEqual(r.exits.map((x) => [x.holdingId, x.value]), p.exits.map((x) => [x.holdingId, x.value]), label);
    assert.deepEqual(r.cash, p.cash);
    assert.equal(r.leftover, p.leftover);
    assert.equal(r.before.maxAbsDriftPct, round1(p.before.maxAbsDriftPct));
    assert.equal(r.after.maxAbsDriftPct, round1(p.after.maxAbsDriftPct));
    assert.equal(r.after.withinBand, p.after.withinBand);
    assert.equal(r.before.drift.length, p.before.drift.length);
    for (const row of [...r.before.drift, ...r.after.drift]) {
      assert.ok(Number.isInteger(row.value), row.assetClass);
      for (const k of ['currentPct', 'targetPct', 'diffPct']) assert.equal(row[k], round1(row[k]), `${row.assetClass}.${k}`);
    }
    for (const x of [...r.buys, ...r.sells]) assert.ok(Number.isInteger(x.amount) && x.amount > 0);
    assert.ok(r.notes.every((n) => typeof n.code === 'string' && typeof n.message === 'string'));
    assert.ok(size(r) <= 32 * 1024);
  }
  const plan = tools.getRebalancePlan.execute({ newMoney: egp(20000), allowSells: true }, {});
  assert.equal(plan.status, 'plan');
  assert.equal(plan.after.withinBand, true);
  assert.ok(plan.sells.length > 0 && plan.buys.length > 0);
  assert.equal(tools.getRebalancePlan.execute({}, {}).status, 'needs_sells', 'no sale without consent');
});

test('investing tools: very long lists are cut by whole items; citations and the plan stay consistent', () => {
  const f = fixture({ today: TODAY });
  addF(f);
  addR(f);
  for (let i = 0; i < 150; i += 1) {
    moneyHolding(f, 'stock', 1000 + i, { name: `سهم شركة باسم طويل جدًا رقم ${i} `.repeat(4), shariaStatus: 'noncompliant' });
  }
  const tools = Object.fromEntries(assistantTools({ getState: () => f.state, today: TODAY }).map((t) => [t.name, t]));
  const a = getAdvice(f.state, TODAY);
  const r = tools.getInvestmentAdvice.execute({}, {});
  assert.ok(size(r) <= 32 * 1024, String(size(r)));
  assert.equal(r.truncated, undefined);
  assert.equal(r.adviceTotal, a.items.length);
  assert.ok(r.advice.length === r.adviceShown && r.adviceShown < r.adviceTotal);
  assert.deepEqual(r.advice.map((x) => x.id), a.items.slice(0, r.adviceShown).map((x) => x.id));
  const cited = new Set(r.advice.flatMap((x) => x.sourceIds || []));
  assert.deepEqual(r.sources.map((x) => x.id).sort(), [...cited].sort(), 'exactly the sources the shown items cite');
  const input = { newMoney: egp(20000), allowSells: true };
  const p = rebalancePlan(f.state, TODAY, input);
  const plan = tools.getRebalancePlan.execute(input, {});
  assert.ok(size(plan) <= 32 * 1024, String(size(plan)));
  assert.equal(plan.truncated, undefined);
  assert.equal(plan.status, p.status);
  assert.equal(plan.exitsTotal, 150);
  assert.ok(plan.exits.length === plan.exitsShown && plan.exitsShown < 150);
  assert.deepEqual(plan.exits.map((x) => x.holdingId), p.exits.slice(0, plan.exitsShown).map((x) => x.holdingId));
  assert.deepEqual(plan.buys.map((b) => [b.assetClass, b.amount]), p.buys.map((b) => [b.assetClass, b.amount]), 'buys are never cut');
  assert.deepEqual(plan.sells.map((x) => [x.assetClass, x.amount]), p.sells.map((x) => [x.assetClass, x.amount]));
});

test('screenStock: SPEC case 1 with Mizan default ratios; a source is named only when a claim backs those ratios', () => {
  const { tools } = setup();
  const r = tools.screenStock.execute(SCREEN_CASE, {});
  assert.equal(r.ok, true);
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.failed, []);
  assert.equal(r.purificationPct, 1.24);
  assert.deepEqual(r.checks.map((c) => [c.id, c.pass]), [['business', true], ['debt', true], ['deposits', true], ['income', true]]);
  assert.equal(r.checks[1].valuePct, 30);
  assert.deepEqual(r.thresholds, INVEST_DEFAULTS.screen);
  assert.equal(r.denominatorKind, 'marketCap');
  assert.equal(r.provenance, 'mizan_default');
  const backing = SCREEN_THRESHOLD_CLAIMS.filter((b) => b.denominatorKind === 'marketCap' && claimById(b.claimId)
    && ['debtPct', 'depositsPct', 'impermissiblePct'].every((k) => b[k] === r.thresholds[k])).map((b) => b.claimId);
  assert.deepEqual(r.claimIds, backing);
  assertScreenCitations(r);
  // the cited standard measures impermissible income against total income (not revenue alone)
  assert.ok(r.sources.length > 0, 'market capitalization and the default ratios cite the standard');
  assert.match(r.note, new RegExp(`impermissible income ${r.thresholds.impermissiblePct}% of total income\\)`));
  assert.doesNotMatch(r.note, /of revenue/);
  // total assets are not the denominator of the cited ratios: the generic note
  const t = tools.screenStock.execute({ ...SCREEN_CASE, denominatorKind: 'totalAssets' }, {});
  assert.deepEqual([t.claimIds, t.sourceIds, t.sources, t.note], [[], [], [], SCREEN_NOTE]);
  assertScreenCitations(t);
  // the thresholds are Mizan defaults: an override in the input is ignored
  const o = tools.screenStock.execute({ ...SCREEN_CASE, interestDebt: 990, thresholds: { debtPct: 33 } }, {});
  assert.deepEqual([o.verdict, o.failed, o.thresholds.debtPct], ['fail', ['debt'], INVEST_DEFAULTS.screen.debtPct]);
  // numeric strings are accepted; a fail has no purification ratio; nothing given is incomplete
  const d = tools.screenStock.execute({ ...SCREEN_CASE, interestDeposits: '1000', denominator: '3000' }, {});
  assert.deepEqual([d.verdict, d.failed, d.purificationPct], ['fail', ['deposits'], null]);
  const none = tools.screenStock.execute({}, {});
  assert.equal(none.verdict, 'incomplete');
  assertScreenCitations(none);
});

test('investing tools validate their input with short English errors', () => {
  const { tools } = setup();
  const bad = [
    ['getRebalancePlan', { newMoney: -1 }], ['getRebalancePlan', { newMoney: 1.5 }], ['getRebalancePlan', { newMoney: 'abc' }],
    ['getRebalancePlan', { newMoney: 1e20 }], ['getRebalancePlan', { newMoney: {} }], ['getRebalancePlan', { allowSells: 'yes' }],
    ['getRebalancePlan', { allowSells: 1 }], ['getRebalancePlan', []], ['getRebalancePlan', 'x'],
    ['screenStock', []], ['screenStock', 'x'], ['screenStock', 5], ['screenStock', { interestDebt: -1 }],
    ['screenStock', { interestDebt: 'abc' }], ['screenStock', { denominator: {} }], ['screenStock', { totalRevenue: Infinity }],
    ['screenStock', { impermissibleIncome: NaN }], ['screenStock', { interestDeposits: true }], ['screenStock', { business: 'halal' }],
    ['screenStock', { business: 1 }], ['screenStock', { denominatorKind: 'bookValue' }],
  ];
  for (const [name, input] of bad) {
    assert.throws(() => tools[name].execute(input, {}), englishError, `${name} ${JSON.stringify(input)}`);
  }
  assert.equal(tools.getRebalancePlan.execute({ newMoney: '2000000' }, {}).newMoney, 2000000);
  assert.equal(tools.getRebalancePlan.execute(null, {}).newMoney, 0);
  assert.equal(tools.getRebalancePlan.execute({ allowSells: false }, {}).allowSells, false);
  assert.doesNotThrow(() => tools.getInvestmentAdvice.execute({ junk: 1 }, {}));
  assert.doesNotThrow(() => tools.screenStock.execute(undefined, {}));
  assert.equal(tools.screenStock.execute({ interestDebt: '12.5', denominator: '100' }, {}).checks[1].valuePct, 12.5);
});

// ----- Sharia wording: the exchange rule and the sources behind the conditions a tool sends -----

test('rules: exchange is hand to hand at the day\'s price (Mizan\'s rule): nothing forward, deferred or on installments', () => {
  const start = ASSISTANT_RULES.indexOf('\nSHARIA\n');
  const end = ASSISTANT_RULES.indexOf('\nINVESTING\n', start);
  const rule = ASSISTANT_RULES.slice(start, end).split('\n').find((line) => line.startsWith('- Exchange'));
  assert.ok(rule, 'the SHARIA block has an exchange rule');
  assert.match(rule, /Mizan's rule/);
  assert.match(rule, /exchanging one currency for another \(pounds, riyals, dollars\), or buying or selling gold or silver for money, is done only hand to hand at the day's price/);
  assert.match(rule, /Never suggest a forward, deferred, installment or leveraged exchange, or fixing a rate now for delivery later/);
  assert.match(rule, /Call draftTransaction for a transfer between a riyal and a pound account only for an exchange that already happened/);
  assert.match(rule, /give this as the rule Mizan follows, and handle differing views as the INVESTING section says/);
  assert.deepEqual(findUnverifiedTerms(rule, []).map(String), [], 'the rule names no outside body');
});

/**
 * Conditions sent by a tool name an outside body only together with that body's verified source (SPEC 15.0):
 * conditionSourceIds lines up with the conditions, every id in it is in `sources`, and `sources` holds verified rows.
 */
function assertConditionSources(conditions, conditionSourceIds, sources, label) {
  const verified = new Set(SOURCES.map((x) => x.id));
  for (const src of sources) {
    assert.ok(verified.has(src.id), `${label}: ${src.id} is verified`);
    assert.deepEqual(Object.keys(src), ['id', 'name', 'publisher', 'title', 'url']);
    assert.match(src.url, /^https:\/\//);
  }
  const listed = new Set(sources.map((x) => x.id));
  if (conditionSourceIds !== undefined) {
    assert.equal(conditionSourceIds.length, conditions.length, `${label}: the citations line up with the conditions`);
    for (const id of conditionSourceIds.flat()) assert.ok(listed.has(id), `${label}: ${id} is listed`);
    assert.ok(conditionSourceIds.some((ids) => ids.length), `${label}: no empty citation list is sent`);
  }
  conditions.forEach((text, i) => {
    const cited = sources.filter((x) => ((conditionSourceIds || [])[i] || []).includes(x.id));
    assert.deepEqual(findUnverifiedTerms(text, cited).map(String), [], `${label} condition ${i + 1} names only the bodies it cites`);
  });
}

test('getHolding: a condition that names a body comes with its verified source (gold: the academy and the fatwas)', () => {
  const { s, tools } = setup();
  const cls = ASSET_CLASSES.gold;
  const r = tools.getHolding.execute({ id: s.holdings.find((x) => x.assetClass === 'gold').id }, {});
  assert.deepEqual(r.conditions, cls.conditions.slice(0, 3));
  assert.ok(findUnverifiedTerms(r.conditions.join(' '), []).length > 0, 'the gold conditions do name bodies');
  assert.deepEqual(r.conditionSourceIds, cls.conditionSourceIds.slice(0, 3).map((ids) => [...ids]));
  assert.deepEqual(r.sources.map((x) => x.id), [...new Set(cls.conditionSourceIds.slice(0, 3).flat())]);
  assert.deepEqual(r.sources.map((x) => x.id), ['iifa-84', 'ifta-fatwa-820', 'ifta-fatwa-4001', 'ifta-fatwa-5018']);
  assertConditionSources(r.conditions, r.conditionSourceIds, r.sources, 'gold');
  // shown conditions that cite nothing: an empty sources list and no citation list
  const mm = tools.getHolding.execute({ id: s.holdings.find((x) => x.assetClass === 'money_market').id }, {});
  assert.deepEqual(mm.sources, []);
  assert.equal(mm.conditionSourceIds, undefined);
});

test('getHolding: in every asset class the shown conditions name only bodies whose sources are listed', () => {
  const f = fixture({ today: TODAY });
  for (const assetClass of Object.keys(ASSET_CLASSES)) f.holding({ name: `h-${assetClass}`, assetClass });
  const d = getDerived(f.state, TODAY);
  const tools = Object.fromEntries(assistantTools({ getState: () => f.state, getDerived: () => d, today: TODAY }).map((t) => [t.name, t]));
  for (const hold of f.state.holdings) {
    const r = tools.getHolding.execute({ id: hold.id }, {});
    assert.deepEqual(r.conditions, ASSET_CLASSES[hold.assetClass].conditions.slice(0, 3), hold.assetClass);
    assertConditionSources(r.conditions, r.conditionSourceIds, r.sources, hold.assetClass);
  }
  const sukuk = tools.getHolding.execute({ id: f.state.holdings.find((x) => x.assetClass === 'sukuk').id }, {});
  assert.deepEqual(sukuk.sources.map((x) => x.id), ['aaoifi-ss17'], 'sukuk condition 3 names Shari\'ah Standard 17');
});

test('getLiquidityPlan: each step\'s conditions come with the sources they cite, listed once in the result', () => {
  const f = fixture({ today: TODAY, settings: { estimatedMonthlyExpenses: egp(10000), estimatedMonthlyIncome: egp(20000) } });
  f.account({ type: 'bank', name: 'بنك', openingBalance: egp(2000000), openingDate: '2026-01-01' });
  const d = getDerived(f.state, TODAY);
  const tools = Object.fromEntries(assistantTools({ getState: () => f.state, getDerived: () => d, today: TODAY }).map((t) => [t.name, t]));
  const r = tools.getLiquidityPlan.execute({}, {});
  assert.ok(size(r) <= 32 * 1024);
  const gold = r.plan.actions.find((a) => a.assetClass === 'gold');
  assert.ok(gold, 'the long-term steps buy gold');
  assert.deepEqual(gold.conditions, ASSET_CLASSES.gold.conditions.slice(0, 2));
  assert.deepEqual(gold.conditionSourceIds, ASSET_CLASSES.gold.conditionSourceIds.slice(0, 2).map((ids) => [...ids]));
  assert.deepEqual(r.sources.map((x) => x.id), [...new Set(r.plan.actions.flatMap((a) => (a.conditionSourceIds || []).flat()))]);
  assert.ok(r.sources.length > 0);
  for (const a of r.plan.actions) assertConditionSources(a.conditions, a.conditionSourceIds, r.sources, `${a.step}:${a.assetClass}`);
  // the demo plan (emergency steps only) cites nothing
  const demo = setup().tools.getLiquidityPlan.execute({}, {});
  assert.deepEqual(demo.sources, []);
});

test('getLiquidityPlan: a step\'s own citations are used when they line up; changed conditions cite nothing', () => {
  const { s, d } = setup();
  const plan = {
    mode: 'idle',
    actions: [
      { step: 'long', assetClass: 'gold', label: 'ذهب', amount: 100000, conditions: ['أ', 'ب', 'ج'], conditionSourceIds: [['iifa-84', 'nope'], [], ['aaoifi-ss17']] },
      { step: 'long', assetClass: 'gold', label: 'ذهب', amount: 100000, conditions: ['شرط مختلف'] },
      { step: 'long', assetClass: 'gold', label: 'ذهب', amount: 100000, conditions: ASSET_CLASSES.gold.conditions, conditionSourceIds: [['iifa-84']] },
    ],
  };
  const tools = Object.fromEntries(assistantTools({ getState: () => s, getDerived: () => ({ liquidity: d.liquidity, plan }), today: TODAY }).map((t) => [t.name, t]));
  const r = tools.getLiquidityPlan.execute({}, {});
  assert.deepEqual(r.plan.actions[0].conditionSourceIds, [['iifa-84'], []], 'its own list, cut to the conditions shown; unknown ids dropped');
  assert.equal(r.plan.actions[1].conditionSourceIds, undefined, 'conditions that are not the class\'s get no citation');
  assert.deepEqual(r.plan.actions[2].conditionSourceIds, ASSET_CLASSES.gold.conditionSourceIds.slice(0, 2).map((ids) => [...ids]),
    'a list that does not line up falls back to the class\'s');
  assert.deepEqual(r.sources.map((x) => x.id), ['iifa-84', 'ifta-fatwa-820', 'ifta-fatwa-4001', 'ifta-fatwa-5018']);
});
