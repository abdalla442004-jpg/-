// Placeholder: replaced by the claude-features agent (keep these export names).
// buildClaudeSummary(state, d, today) is pure: the compact snapshot Claude reads from data/users/<uid>/summary.

export function buildClaudeSummary(state, d, today) {
  return { v: 1, generatedOn: today };
}

/** True when `next` differs from the JSON string that was written last (prevJson may be null/undefined). */
export function summaryChanged(prevJson, next) {
  return typeof prevJson !== 'string' || prevJson !== JSON.stringify(next);
}
