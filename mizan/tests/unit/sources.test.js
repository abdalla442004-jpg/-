import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  SOURCE_KINDS, SOURCES, CLAIMS, sourceById, sourcesFor, claimById, sourceIdsForClaims, validateRegistry,
} from '../../src/core/sources.js';
import {
  ADVICE_CLAIMS, EXIT_CLAIMS_BY_CLASS, SINGLE_STOCK_CLAIMS, SCREEN_CONTEXT_CLAIMS, SCREEN_CONTEXT_NOTE, SCREEN_THRESHOLD_CLAIMS,
  adviceCitations, claimsForAdvice, screenCitations,
} from '../../src/core/adviceSources.js';
import {
  ASSET_CLASSES, PROHIBITED_INSTRUMENTS, SHARIA_DISCLAIMER, ZAKAT_JEWELRY_OPTIONS, ZAKAT_JEWELRY_CLAIMS,
  ZAKAT_NISAB_CLAIMS,
} from '../../src/core/constants.js';
import { ZAKAT_TRADE_GOODS_CLAIMS } from '../../src/domain/zakat.js';
import { findUnverifiedTerms, hasUnnegatedGuarantee } from './_investTerms.js';

const src = (over = {}) => ({
  id: 'demo-source', name: 'مصدر تجريبي', publisher: 'Demo Publisher', title: 'Demo title', number: null, year: 2024,
  url: 'https://example.org/page', kind: 'research', lang: 'en', checkedAt: '2026-12-09', ...over,
});
const claim = (over = {}) => ({
  id: 'demo:claim', sourceId: 'demo-source', summary: 'ملخص', quote: 'verbatim text', locator: null,
  checkedAt: '2026-12-09', ...over,
});

test('the shipped registry is valid, frozen and every source is backed by a quoted claim', () => {
  assert.deepEqual(validateRegistry(), []);
  assert.ok(Object.isFrozen(SOURCES));
  assert.ok(Object.isFrozen(CLAIMS));
  for (const s of SOURCES) {
    assert.ok(Object.isFrozen(s), `source ${s.id} is frozen`);
    assert.ok(s.url.startsWith('https://'), `source ${s.id} has an https url`);
    assert.ok(SOURCE_KINDS[s.kind], `source ${s.id} has a known kind`);
    assert.ok(CLAIMS.some((c) => c.sourceId === s.id), `source ${s.id} has a claim`);
  }
  for (const c of CLAIMS) {
    assert.ok(Object.isFrozen(c), `claim ${c.id} is frozen`);
    assert.ok(c.quote.trim().length > 0, `claim ${c.id} has a quote`);
    assert.equal(findUnverifiedTerms(c.summary, SOURCES).length, 0, `claim ${c.id} summary names only verified bodies`);
    assert.equal(hasUnnegatedGuarantee(c.summary), false, `claim ${c.id} summary promises no guarantee`);
  }
});

test('a source with no claim is exactly one error', () => {
  assert.deepEqual(validateRegistry([src()], []), ['source demo-source: has no claim']);
  assert.deepEqual(validateRegistry([src()], [claim()]), []);
});

test('bad url, duplicate id, bad id format, unknown kind, bad year, bad date and unknown sourceId are reported', () => {
  assert.equal(validateRegistry([src({ url: 'http://example.org' })], [claim()]).length, 1);
  assert.ok(validateRegistry([src({ url: 'http://example.org' })], [claim()])[0].includes('https://'));
  const dup = validateRegistry([src(), src()], [claim()]);
  assert.ok(dup.some((e) => e.includes('duplicate id')));
  assert.ok(validateRegistry([src({ id: 'Bad Id' })], [claim({ sourceId: 'Bad Id' })]).some((e) => e.includes('bad id format')));
  assert.ok(validateRegistry([src({ kind: 'blog' })], [claim()]).some((e) => e.includes('unknown kind')));
  assert.ok(validateRegistry([src({ year: 1800 })], [claim()]).some((e) => e.includes('year')));
  assert.deepEqual(validateRegistry([src({ year: null })], [claim()]), []);
  assert.ok(validateRegistry([src({ checkedAt: '2026-13-01' })], [claim()]).some((e) => e.includes('checkedAt')));
  assert.ok(validateRegistry([src()], [claim(), claim({ id: 'demo:other', sourceId: 'nope' })]).some((e) => e.includes('unknown sourceId')));
  assert.ok(validateRegistry([src()], [claim({ quote: '  ' })]).some((e) => e.includes('empty quote')));
  assert.ok(validateRegistry([src({ name: '' })], [claim()]).some((e) => e.includes('empty name')));
});

test('lookups drop unknown ids and keep order without duplicates', () => {
  assert.deepEqual(sourcesFor(['nope']), []);
  assert.deepEqual(sourceIdsForClaims(['nope']), []);
  assert.equal(sourceById('nope'), null);
  assert.equal(claimById('nope'), null);
  if (CLAIMS.length) {
    const c = CLAIMS[0];
    assert.equal(claimById(c.id), c);
    assert.deepEqual(sourceIdsForClaims([c.id, c.id, 'nope']), [c.sourceId]);
    assert.deepEqual(sourcesFor([c.sourceId, c.sourceId]).map((s) => s.id), [c.sourceId]);
  }
});

test('the term guard: verified publishers are allowed, others are flagged; guarantees only when negated or quoted', () => {
  assert.equal(findUnverifiedTerms('حسب FINRA').length, 1);
  assert.equal(findUnverifiedTerms('حسب FINRA', [src({ publisher: 'FINRA' })]).length, 0);
  assert.equal(findUnverifiedTerms('صحيح وصحة').length, 0);
  assert.equal(hasUnnegatedGuarantee('العائد مضمون'), true);
  assert.equal(hasUnnegatedGuarantee('العائد مش مضمون'), false);
  assert.equal(hasUnnegatedGuarantee('احذر من «عائد عالي مضمون»'), false);
});

// --- Content of the verified registry (verification pass of 2026-12-09) ---

const ADVICE_RULES = ['exit-noncompliant', 'purify-first', 'zakat-first', 'liquidity-first', 'interest-debt',
  'estimate-expenses', 'emergency-first', 'soon-money', 'risk-profile', 'rebalance', 'concentration',
  'review-holdings', 'contribution', 'idle-money', 'start-investing', 'confirm-debt-kind', 'screen-stocks', 'all-good'];
// Claims the verification pass dropped (page unreadable or claim unsupported): never in the registry.
const DROPPED = ['local:egx33-shariah-index', 'local:sah-ndmc-minimum-maximum-unread', 'sharia:aaoifi-ss57-gold-spot',
  'sharia:aaoifi-ss57-allocated-gold-funds', 'sharia:aaoifi-ss40-mudarabah-losses-expected-return'];

test('registry fields: languages, numbers as strings, quotes with the " … " gap marker only', () => {
  for (const s of SOURCES) {
    assert.ok(s.lang === 'ar' || s.lang === 'en', s.id);
    assert.ok(s.number === null || (typeof s.number === 'string' && s.number.trim() !== ''), s.id);
    assert.ok(s.year === null || Number.isInteger(s.year), s.id);
  }
  for (const c of CLAIMS) {
    assert.match(c.id, /^(portfolio|local|sharia):/, c.id);
    assert.equal(c.quote, c.quote.trim(), c.id);
    assert.ok(!c.quote.replace(/ … /g, '').includes('…'), `${c.id}: a gap is marked " … "`);
    assert.ok(!c.quote.includes('...'), c.id);
    assert.ok(c.locator === null || (typeof c.locator === 'string' && c.locator.trim() !== ''), c.id);
  }
  for (const id of DROPPED) assert.equal(claimById(id), null, id);
  assert.ok(!SOURCES.some((s) => /EGX|SS-57|SS-40/i.test(`${s.url} ${s.title}`)), 'no source for a dropped claim');
});

test('binding corrections from the verification pass are kept', () => {
  assert.equal(sourceById('iifa-121').number, '121 (13/3)');
  assert.match(claimById('sharia:iifa-121-zakah-income-shares').summary, /120/);
  assert.equal(sourceById('iifa-28').number, '28 (4/3)');
  assert.match(claimById('sharia:msci-islamic-screening-ratios').summary, /مش فتوى/);
  for (const id of ['local:sah-launch-gov-savings-sukuk', 'local:sah-ijara-structure-2025']) {
    assert.doesNotMatch(claimById(id).summary, /%/, `${id}: no rate`);
  }
  assert.match(claimById('portfolio:finra-single-stock-10pct').summary, /بعض الخبراء/);
  assert.match(claimById('sharia:aaoifi-ss21-screening-thresholds').quote, /does not exceed 30%/);
});

test('second-pass corrections: footnotes quoted, scopes kept, no claim beyond the page', () => {
  const q = (id) => claimById(id).quote;
  const s = (id) => claimById(id).summary;
  // IIFA footnotes: 28's [3] names 120 (13/3); 63's [2] points to 77 and 87, which were not reviewed
  assert.ok(q('sharia:iifa-28-zakah-shares').includes('120 (13/3)'));
  assert.ok(q('sharia:iifa-63-default-prohibition-and-trading-bans').includes('77 (8/8)'));
  assert.ok(q('sharia:iifa-63-default-prohibition-and-trading-bans').includes('شروط الصرف المعروفة'));
  assert.match(s('sharia:iifa-63-default-prohibition-and-trading-bans'), /ما راجعهمش/);
  // SS21 3/4/7 (funds and managed wealth) and SS17 5/2/2 (no purchase undertaking at nominal value) are quoted
  assert.ok(q('sharia:aaoifi-ss21-screening-thresholds').includes('management of wealth, like funds'));
  assert.ok(q('sharia:aaoifi-ss17-sukuk-vs-bonds').includes('5/2/2'));
  // Dar al-Ifta 5075 rules on the contract in its question; Mizan compares, it does not call it a breach
  assert.doesNotMatch(s('sharia:ifta-5075-margin'), /مخالف/);
  assert.match(s('sharia:ifta-5075-margin'), /اللي ورد في السؤال/);
  assert.doesNotMatch(s('sharia:iifa-178-sukuk'), /في السوق/);
  assert.doesNotMatch(q('local:dar-alifta-gold-fatwa-820'), /لعلة النقدية/);
  // FINRA and Vanguard: the full list of approaches, the scope of the research, Mizan's additions marked
  assert.ok(q('portfolio:finra-rebalancing-annual-and-methods').includes('redirecting money to the lagging asset classes'));
  assert.match(s('portfolio:finra-check-registration'), /ميزان بيضيف/);
  assert.ok(s('portfolio:vanguard-threshold-vs-calendar').includes('60/40'));
  assert.doesNotMatch(s('portfolio:vanguard-threshold-vs-calendar'), /مؤسسية/);
  assert.doesNotMatch(s('portfolio:finra-dca-regular-investing'), /التفوق على السوق/);
  assert.ok(q('portfolio:vanguard-lump-sum-vs-dca').includes('not delaying when funds are available'));
  assert.ok(q('portfolio:finra-fees-compound').includes('ask questions and shop around'));
  // Sah: a dated announcement, no rate
  assert.match(s('local:sah-launch-gov-savings-sukuk'), /2024/);
  // published ids stay; start-investing cites context only (its advice item is mizan_guidance)
  assert.deepEqual(claimsForAdvice('start-investing'),
    ['portfolio:finra-dca-regular-investing', 'portfolio:finra-vanguard-written-plan']);
});

test('ADVICE_CLAIMS maps known advice rules to verified claims, frozen', () => {
  assert.ok(Object.isFrozen(ADVICE_CLAIMS));
  for (const [rule, ids] of Object.entries(ADVICE_CLAIMS)) {
    assert.ok(ADVICE_RULES.includes(rule), `unknown rule ${rule}`);
    assert.ok(Object.isFrozen(ids) && ids.length > 0, rule);
    for (const id of ids) assert.ok(claimById(id), `${rule}: ${id}`);
  }
  for (const rule of ['zakat-first', 'liquidity-first', 'estimate-expenses']) assert.deepEqual(claimsForAdvice(rule), []);
  const c = adviceCitations('concentration:holding:h1');
  assert.deepEqual(c.claimIds, [...ADVICE_CLAIMS.concentration]);
  assert.deepEqual(c.sourceIds, sourceIdsForClaims(c.claimIds));
  // exit-noncompliant cites by the holding's asset class: nothing without one
  assert.deepEqual(adviceCitations('exit-noncompliant:h9'), { claimIds: [], sourceIds: [] });
  assert.deepEqual(adviceCitations('exit-noncompliant:h9', { assetClass: 'stock' }).sourceIds, ['aaoifi-ss21']);
  assert.deepEqual(adviceCitations('nope'), { claimIds: [], sourceIds: [] });
});

test('SS 17: the quote carries clauses 5/2/13 to 5/2/16 (which sukuk may be traded), with their clause numbers and page', () => {
  const c = claimById('sharia:aaoifi-ss17-sukuk-vs-bonds');
  for (const n of ['5/2/13', '5/2/14', '5/2/15', '5/2/16']) assert.ok(c.quote.includes(` … ${n} `) || c.quote.includes(` ${n} `), n);
  assert.ok(c.quote.includes(' … 5/2/13 It is permissible to trade in or redeem Istisna’a certificates'), 'joined with " … "');
  assert.ok(c.quote.includes('trading in Istisna’a certificates is subject to rules of disposal of debts.'));
  assert.ok(c.quote.includes('5/2/14 It is not permissible to trade in Salam certificates.'));
  assert.ok(c.quote.includes('5/2/15 It is not permissible to trade in Murabahah certificates after delivery of the Murabahah '
    + 'commodity to the buyer. However, trading of Murabahah certificates is permissible after purchasing the Murabahah '
    + 'commodity and before selling it to the buyer.'));
  assert.ok(c.quote.endsWith('5/2/16 It is permissible to trade in Mudarabah, Musharakah and investment agency certificates '
    + 'after closing of subscription, allotment of the certificates and commencement of activity with respect to the assets '
    + 'and usufructs.'));
  assert.ok(c.quote.includes('5/2/2'), 'the earlier clauses stay');
  assert.match(c.locator, /5\/2\/13 to 5\/2\/16 \(p\. 481\)$/);
  // the sukuk condition that states these rules cites this claim
  const i = ASSET_CLASSES.sukuk.conditions.findIndex((x) => x.includes('رقم 17'));
  assert.ok(i >= 0);
  assert.deepEqual(ASSET_CLASSES.sukuk.conditionClaimIds[i], ['sharia:aaoifi-ss17-sukuk-vs-bonds']);
  assert.deepEqual(ASSET_CLASSES.sukuk.conditionSourceIds[i], ['aaoifi-ss17']);
});

test('exit-noncompliant cites by asset class: SS 21 screening, SS 21 bonds (and IIFA 178), IIFA 84; nothing otherwise', () => {
  assert.ok(Object.isFrozen(EXIT_CLAIMS_BY_CLASS));
  assert.equal(Object.prototype.hasOwnProperty.call(ADVICE_CLAIMS, 'exit-noncompliant'), false);
  for (const [cls, ids] of Object.entries(EXIT_CLAIMS_BY_CLASS)) {
    assert.ok(Object.prototype.hasOwnProperty.call(ASSET_CLASSES, cls), `unknown class ${cls}`);
    assert.ok(Object.isFrozen(ids) && ids.length > 0, cls);
    for (const id of ids) assert.ok(claimById(id), `${cls}: ${id}`);
  }
  const exit = (assetClass) => adviceCitations('exit-noncompliant:h1', { assetClass });
  for (const cls of ['stock', 'equity_fund']) {
    assert.deepEqual(exit(cls), { claimIds: ['sharia:aaoifi-ss21-screening-thresholds'], sourceIds: ['aaoifi-ss21'] }, cls);
  }
  assert.deepEqual(exit('sukuk'), {
    claimIds: ['sharia:aaoifi-ss21-bonds-prohibited', 'sharia:iifa-178-sukuk'], sourceIds: ['aaoifi-ss21', 'iifa-178'],
  });
  assert.deepEqual(exit('money_market'), { claimIds: ['sharia:aaoifi-ss21-bonds-prohibited'], sourceIds: ['aaoifi-ss21'] });
  for (const cls of ['gold', 'silver']) {
    assert.deepEqual(exit(cls), { claimIds: ['sharia:iifa-84-gold-possession'], sourceIds: ['iifa-84'] }, cls);
  }
  // no verified page states a position on bank deposits or certificates (SPEC 15.0), and no single claim covers the rest
  for (const cls of ['islamic_savings', 'islamic_deposit', 'foreign_currency', 'real_estate', 'business', 'other', 'nope',
    'toString', undefined]) {
    assert.deepEqual(exit(cls), { claimIds: [], sourceIds: [] }, String(cls));
  }
  assert.deepEqual(claimsForAdvice('exit-noncompliant:h1', 'stock'), [], 'the context is an object');
  // a copy each time: callers cannot change the map
  const a = claimsForAdvice('exit-noncompliant:h1', { assetClass: 'sukuk' });
  a.push('x');
  assert.equal(EXIT_CLAIMS_BY_CLASS.sukuk.length, 2);
});

test('concentration: an item about one stock adds the single-stock claim; holdings of other kinds and classes do not', () => {
  const def = [...ADVICE_CLAIMS.concentration];
  assert.deepEqual(def, ['portfolio:finra-concentration-risk-definition']);
  assert.deepEqual([...SINGLE_STOCK_CLAIMS], ['portfolio:finra-single-stock-10pct']);
  assert.ok(Object.isFrozen(SINGLE_STOCK_CLAIMS));
  const stock = adviceCitations('concentration:holding:h1', { assetClass: 'stock' });
  assert.deepEqual(stock.claimIds, [...def, 'portfolio:finra-single-stock-10pct']);
  assert.deepEqual(stock.sourceIds, ['finra-concentration-risk', 'finra-company-stock']);
  for (const [id, assetClass] of [['concentration:holding:h1', 'business'], ['concentration:holding:h1', undefined],
    ['concentration:class:stock', 'stock'], ['concentration:class:gold', 'gold'], ['concentration:target:stock', 'stock']]) {
    assert.deepEqual(claimsForAdvice(id, { assetClass }), def, `${id} ${assetClass}`);
  }
  // the claim is FINRA reporting what "some experts" recommend, not a FINRA limit
  assert.match(claimById('portfolio:finra-single-stock-10pct').quote, /Some experts recommend/);
});

test('screen results: IIFA 63 and fatwa 3397 are context only, never behind the ratios, and the note says they set none', () => {
  const r = screenCitations({ denominatorKind: 'marketCap', thresholds: { debtPct: 30, depositsPct: 30, impermissiblePct: 5 } });
  assert.deepEqual(r.claimIds, ['sharia:aaoifi-ss21-screening-thresholds']);
  assert.deepEqual(r.sourceIds, ['aaoifi-ss21']);
  assert.deepEqual(r.contextClaimIds, ['sharia:iifa-63-default-prohibition-and-trading-bans', 'sharia:ifta-3397-bourse-shares']);
  assert.deepEqual(r.contextSourceIds, ['iifa-63', 'ifta-fatwa-3397']);
  assert.equal(r.contextNote, SCREEN_CONTEXT_NOTE);
  const other = screenCitations({ denominatorKind: 'totalAssets', thresholds: { debtPct: 33, depositsPct: 33, impermissiblePct: 5 } });
  assert.deepEqual([other.claimIds, other.sourceIds], [[], []]);
  assert.deepEqual(other.contextSourceIds, ['iifa-63', 'ifta-fatwa-3397']);
  assert.deepEqual(screenCitations(null).contextClaimIds, [...SCREEN_CONTEXT_CLAIMS]);
  assert.ok(Object.isFrozen(SCREEN_CONTEXT_CLAIMS));
  for (const id of SCREEN_CONTEXT_CLAIMS) {
    assert.ok(claimById(id), id);
    assert.ok(!SCREEN_THRESHOLD_CLAIMS.some((b) => b.claimId === id), `${id} never backs the ratios`);
  }
  // the note: both bodies, what each says, and that neither sets ratios (IIFA 63's footnote points to 77 and 87)
  assert.match(SCREEN_CONTEXT_NOTE, /قرار مجمع الفقه الإسلامي الدولي 63 بيقول إن الأصل حرمة المساهمة/);
  assert.match(SCREEN_CONTEXT_NOTE, /فتوى دار الإفتاء المصرية 3397 بتجيز/);
  assert.match(SCREEN_CONTEXT_NOTE, /ما بيحددش نسب للفحص/);
  assert.match(SCREEN_CONTEXT_NOTE, /77 و87 اللي ميزان ما راجعهمش/);
  assert.deepEqual(findUnverifiedTerms(SCREEN_CONTEXT_NOTE, sourcesFor(r.contextSourceIds)).map(String), []);
  assert.equal(hasUnnegatedGuarantee(SCREEN_CONTEXT_NOTE), false);
});

test('constants: each condition and prohibited instrument names a body only when it cites it, through verified claims', () => {
  const checkLinks = (where, text, claimIds, sourceIds) => {
    assert.ok(Object.isFrozen(claimIds) && Object.isFrozen(sourceIds), where);
    for (const id of claimIds) assert.ok(claimById(id), `${where}: ${id}`);
    assert.deepEqual(sourceIds, sourceIdsForClaims(claimIds), where);
    assert.deepEqual(findUnverifiedTerms(text, sourcesFor(sourceIds)).map(String), [], `${where}: ${text}`);
    if (claimIds.length) assert.ok(findUnverifiedTerms(text, []).length > 0, `${where} cites only where it names a body`);
  };
  for (const [key, cls] of Object.entries(ASSET_CLASSES)) {
    assert.equal(cls.conditionClaimIds.length, cls.conditions.length, key);
    assert.equal(cls.conditionSourceIds.length, cls.conditions.length, key);
    assert.ok(Object.isFrozen(cls.conditionClaimIds) && Object.isFrozen(cls.conditionSourceIds), key);
    cls.conditions.forEach((text, i) => checkLinks(`${key}[${i}]`, text, cls.conditionClaimIds[i], cls.conditionSourceIds[i]));
    for (const text of [cls.label, cls.short, cls.desc, ...cls.examples]) {
      assert.deepEqual(findUnverifiedTerms(text, []).map(String), [], `${key}: ${text}`);
    }
  }
  for (const x of PROHIBITED_INSTRUMENTS) checkLinks(x.name, `${x.name} ${x.reason} ${x.alternative}`, x.claimIds, x.sourceIds);
  // gold and currencies with deferred delivery: IIFA 84 and 63, and the three Dar al-Ifta fatwas it mentions, in order
  const deferred = PROHIBITED_INSTRUMENTS.find((x) => x.name.startsWith('شراء الذهب أو العملات'));
  assert.deepEqual(deferred.sourceIds, ['iifa-84', 'iifa-63', 'ifta-fatwa-820', 'ifta-fatwa-4001', 'ifta-fatwa-5018']);
  // the disclaimer names only standards, resolutions and fatwas the registry holds; the gold nisab's fatwas (8087 and
  // 8848) are the ones whose claims back the default karat (ZAKAT_NISAB_CLAIMS)
  for (const n of ['17', '21', '35']) assert.ok(sourceById(`aaoifi-ss${n}`), `SS ${n}`);
  for (const n of ['28', '63', '84', '121', '178']) assert.ok(sourceById(`iifa-${n}`), `IIFA ${n}`);
  for (const n of ['8087', '8848']) assert.ok(sourceById(`ifta-fatwa-${n}`), `fatwa ${n}`);
  assert.deepEqual(sourceIdsForClaims(ZAKAT_NISAB_CLAIMS), ['ifta-fatwa-8087', 'ifta-fatwa-8848']);
  assert.ok(SHARIA_DISCLAIMER.includes('(17 و21 و35)') && SHARIA_DISCLAIMER.includes('(28 و63 و84 و121 و178)'));
  assert.ok(SHARIA_DISCLAIMER.includes('ويأخذ افتراضيًا في نصاب الذهب برقم دار الإفتاء المصرية (فتوى 8087 و8848)'));
  // every number in it is one of those
  assert.deepEqual([...SHARIA_DISCLAIMER.matchAll(/\d+/g)].map((m) => m[0]),
    ['17', '21', '35', '28', '63', '84', '121', '178', '8087', '8848']);
});

test('Dar al-Ifta fatwas 8848 (jewelry) and 6851 (a trader who waits for a rise): who holds each view, as quoted', () => {
  const jewelry = sourceById('ifta-fatwa-8848');
  const trade = sourceById('ifta-fatwa-6851');
  for (const [s, number, year, page] of [[jewelry, '8848', 2025, '22484'], [trade, '6851', 2021, '17585']]) {
    assert.equal(s.publisher, 'دار الإفتاء المصرية');
    assert.equal(s.kind, 'sharia');
    assert.equal(s.lang, 'ar');
    assert.equal(s.number, number);
    assert.equal(s.year, year);
    assert.equal(s.checkedAt, '2026-12-10');
    assert.ok(s.url.startsWith(`https://www.dar-alifta.org/ar/`) && s.url.includes(`/${page}/`), s.url);
    assert.ok(s.name.startsWith('دار الإفتاء المصرية: '), s.name);
  }
  const j = claimById('sharia:ifta-8848-jewelry-zakat');
  assert.equal(j.sourceId, 'ifta-fatwa-8848');
  for (const part of [
    'وممن ذهب إلى وجوب الزكاة فيه: الحنفية، وقول للإمام الشافعي، ورواية عن الإمام أحمد',
    'ليس من ذهب ولا فضة حلي ولا غيره يبلغ ما يجب فيه الزكاة إلا وجب فيه الزكاة',
    'بينما ذهب جمهور الفقهاء من المالكية، والشافعية في الأظهر، والحنابلة في ظاهر المذهب، إلى عدم وجوب الزكاة فيه',
    'المختار للفتوى هو: عدم وجوب الزكاة في حلي المرأة المتخذ بقصد الزينة',
    'فإذا اتخذ الحلي من أجل التجارة أو محض الادخار أو الاستثمار وجبت فيه الزكاة إذا بلغ النصاب الشرعي',
  ]) assert.ok(j.quote.includes(part), part);
  const t = claimById('sharia:ifta-6851-trade-goods-mutarabbis');
  assert.equal(t.sourceId, 'ifta-fatwa-6851');
  for (const part of [
    'ربما أشتري الأسهم وأنتظر فترة طويلة حتى يرتفع سعر الأسهم ثم أبيعها',
    'شراء السلعة ثم حبسها عن البيع انتظارًا لارتفاع السوق',
    'فيرى الجمهور من الحنفية والشافعية والحنابلة',
    'فعليه الزكاة لكل سنة بقيمتها، وإن لم تُبَع بالفعل، وهذا قول بعض المالكية أيضًا',
    'بينما يرى المالكية أَنَّ التاجر الـمُتربِّص لا زكاة عليه في عروضه إلَّا بعد البيع، فإذا باعها زَكَّاها لسنة واحدة',
    'الذي نختاره للفتوى هو قول المالكية',
  ]) assert.ok(t.quote.includes(part), part);
  // copied from the page text itself: the page writes the shadda before the vowel mark, and so does the quote
  assert.doesNotMatch(t.quote, /[ً-ِ]ّ/);
  // the fatwa answers a question on shares and chooses a view other than Mizan's rule: the summary says both
  assert.match(t.summary, /أسهم/);
  assert.match(t.summary, /ده مختلف عن قاعدة ميزان/);
  // the texts that state these views cite them; the trade real-estate note also cites fatwa 8767, whose yearly rule
  // for shares bought to be sold when their price rises is the one Mizan applies
  assert.deepEqual([...ZAKAT_JEWELRY_CLAIMS], ['sharia:ifta-8848-jewelry-zakat']);
  assert.deepEqual([...ZAKAT_TRADE_GOODS_CLAIMS], ['sharia:ifta-6851-trade-goods-mutarabbis', 'sharia:ifta-8767-zakah-shares']);
  for (const o of Object.values(ZAKAT_JEWELRY_OPTIONS)) assert.deepEqual(o.sourceIds, ['ifta-fatwa-8848']);
});

test('who holds a view: only the registry, and texts that cite fatwa 8848 or 6851, name a school or the majority', () => {
  // "الحنفية" holds "حنفي", "المالكية" holds "مالكي", and "الشافعي" is in "الشافعية"; "الأحناف" and "الشوافع" are the
  // common Egyptian names of the Hanafis and Shafi'is
  const SCHOOL_NAMES = /حنفي|حنيفة|أحناف|مالكي|الشافعي|شوافع|الحنابلة|حنبلي|الإمام أحمد|جمهور|مذهب/;
  const root = fileURLToPath(new URL('../../src/', import.meta.url));
  const hits = [];
  for (const f of readdirSync(root, { recursive: true }).filter((x) => /\.(js|css|html)$/.test(x))) {
    const file = f.split(path.sep).join('/');
    readFileSync(path.join(root, f), 'utf8').split('\n').forEach((line, i) => {
      if (SCHOOL_NAMES.test(line)) hits.push({ file, line, where: `src/${file}:${i + 1}` });
    });
  }
  const notes = Object.values(ZAKAT_JEWELRY_OPTIONS).map((o) => o.note);
  for (const { file, line, where } of hits) {
    if (file === 'core/sources.js') continue; // the registry: quotes and summaries of the verified pages
    if (file === 'core/constants.js') assert.ok(notes.some((n) => line.includes(n)), `${where}: only the jewelry notes (fatwa 8848)`);
    else if (file === 'domain/zakat.js') assert.ok(line.includes('في فتواها 6851'), `${where}: only the trade real-estate note`);
    else if (file === 'ui/views/learn.js') assert.ok(line.includes('(فتوى 8848)'), `${where}: only the jewelry paragraph`);
    else assert.fail(`${where} names a school or the majority without citing a claim: ${line.trim().slice(0, 140)}`);
  }
  for (const file of ['core/constants.js', 'domain/zakat.js', 'ui/views/learn.js']) assert.ok(hits.some((x) => x.file === file), file);
});
