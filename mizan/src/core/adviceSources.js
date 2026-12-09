// Advice rule → verified claim ids (SPEC 15.1, 15.3.4). Filled only from verified claims in sources.js.
// Keys are the advice rule ids without their ':<id>' suffix: 'concentration:holding:h1' → 'concentration',
// 'exit-noncompliant:h1' → 'exit-noncompliant', 'soon-money:h1' → 'soon-money'.
// A listed claim supports the item's principle; the item's provenance still says where its numbers come from.
import { sourceIdsForClaims } from './sources.js';

export const ADVICE_CLAIMS = Object.freeze({});

/** Verified claim ids that back an advice item (by its id), or []. */
export function claimsForAdvice(adviceId) {
  const key = String(adviceId ?? '').split(':')[0];
  return Object.prototype.hasOwnProperty.call(ADVICE_CLAIMS, key) ? [...ADVICE_CLAIMS[key]] : [];
}

/** { claimIds, sourceIds } for an advice item id. */
export function adviceCitations(adviceId) {
  const claimIds = claimsForAdvice(adviceId);
  return { claimIds, sourceIds: sourceIdsForClaims(claimIds) };
}
