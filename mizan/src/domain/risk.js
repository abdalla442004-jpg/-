// Risk profile from the questionnaire. Pure functions.
import { RISK_QUESTIONS, RISK_THRESHOLDS } from '../core/constants.js';

function optionIndex(value, question) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n < question.options.length ? n : null;
}

/** answers: { [questionId]: optionIndex }. profile is null until every question is answered. */
export function scoreRisk(answers) {
  const a = answers || {};
  let score = 0;
  let answered = 0;
  let maxScore = 0;
  for (const q of RISK_QUESTIONS) {
    maxScore += Math.max(...q.options.map((o) => o.score));
    const idx = optionIndex(a[q.id], q);
    if (idx === null) continue;
    answered += 1;
    score += q.options[idx].score;
  }
  const complete = answered === RISK_QUESTIONS.length;
  let profile = null;
  if (complete) {
    profile = score <= RISK_THRESHOLDS.conservative ? 'conservative'
      : score <= RISK_THRESHOLDS.balanced ? 'balanced' : 'growth';
  }
  return { score, maxScore, answered, complete, profile };
}
