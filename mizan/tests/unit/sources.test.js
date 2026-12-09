import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOURCE_KINDS, SOURCES, CLAIMS, sourceById, sourcesFor, claimById, sourceIdsForClaims, validateRegistry,
} from '../../src/core/sources.js';
import { ADVICE_CLAIMS, adviceCitations, claimsForAdvice } from '../../src/core/adviceSources.js';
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
  assert.deepEqual(adviceCitations('exit-noncompliant:h9').sourceIds, ['aaoifi-ss21']);
  assert.deepEqual(adviceCitations('nope'), { claimIds: [], sourceIds: [] });
});
