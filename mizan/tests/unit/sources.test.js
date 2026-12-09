import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOURCE_KINDS, SOURCES, CLAIMS, sourceById, sourcesFor, claimById, sourceIdsForClaims, validateRegistry,
} from '../../src/core/sources.js';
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
