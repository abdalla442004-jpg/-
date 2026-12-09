import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreRisk } from '../../src/domain/risk.js';
import { RISK_QUESTIONS, RISK_THRESHOLDS } from '../../src/core/constants.js';

const allWith = (idx) => Object.fromEntries(RISK_QUESTIONS.map((q) => [q.id, idx]));

test('empty / null answers: no profile', () => {
  for (const a of [{}, null, undefined]) {
    const r = scoreRisk(a);
    assert.equal(r.answered, 0);
    assert.equal(r.score, 0);
    assert.equal(r.complete, false);
    assert.equal(r.profile, null);
    assert.equal(r.maxScore, RISK_QUESTIONS.length * 4);
  }
});

test('partial answers keep profile null but report score', () => {
  const r = scoreRisk({ [RISK_QUESTIONS[0].id]: 0, [RISK_QUESTIONS[1].id]: 3 });
  assert.equal(r.answered, 2);
  assert.equal(r.score, 4 + 4);
  assert.equal(r.complete, false);
  assert.equal(r.profile, null);
});

test('invalid option indexes are not counted', () => {
  const a = allWith(0);
  a[RISK_QUESTIONS[0].id] = 9;
  a[RISK_QUESTIONS[1].id] = -1;
  a[RISK_QUESTIONS[2].id] = null;
  a[RISK_QUESTIONS[3].id] = 1.5;
  a.unknown = 2;
  const r = scoreRisk(a);
  assert.equal(r.answered, 1);
  assert.equal(r.complete, false);
  assert.equal(r.profile, null);
});

test('extremes map to conservative and growth', () => {
  const low = scoreRisk(Object.fromEntries(RISK_QUESTIONS.map((q) => [q.id, q.options.findIndex((o) => o.score === 1)])));
  assert.equal(low.score, RISK_QUESTIONS.length);
  assert.equal(low.profile, 'conservative');
  const high = scoreRisk(Object.fromEntries(RISK_QUESTIONS.map((q) => [q.id, q.options.findIndex((o) => o.score === 4)])));
  assert.equal(high.score, high.maxScore);
  assert.equal(high.profile, 'growth');
  assert.equal(high.complete, true);
});

test('threshold boundaries use RISK_THRESHOLDS', () => {
  // Build answers reaching an exact total by adjusting option scores per question.
  const answersFor = (target) => {
    const answers = {};
    let remaining = target;
    RISK_QUESTIONS.forEach((q, i) => {
      const left = RISK_QUESTIONS.length - i - 1;
      const want = Math.min(4, Math.max(1, remaining - left));
      answers[q.id] = q.options.findIndex((o) => o.score === want);
      remaining -= want;
    });
    return answers;
  };
  const c = scoreRisk(answersFor(RISK_THRESHOLDS.conservative));
  assert.equal(c.score, RISK_THRESHOLDS.conservative);
  assert.equal(c.profile, 'conservative');
  const b1 = scoreRisk(answersFor(RISK_THRESHOLDS.conservative + 1));
  assert.equal(b1.profile, 'balanced');
  const b2 = scoreRisk(answersFor(RISK_THRESHOLDS.balanced));
  assert.equal(b2.score, RISK_THRESHOLDS.balanced);
  assert.equal(b2.profile, 'balanced');
  const g = scoreRisk(answersFor(RISK_THRESHOLDS.balanced + 1));
  assert.equal(g.profile, 'growth');
});

test('numeric strings are accepted as indexes', () => {
  const a = Object.fromEntries(RISK_QUESTIONS.map((q) => [q.id, '3']));
  const r = scoreRisk(a);
  assert.equal(r.complete, true);
  assert.equal(r.answered, RISK_QUESTIONS.length);
});
