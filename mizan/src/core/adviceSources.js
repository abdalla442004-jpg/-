// Advice rule → verified claim ids (SPEC 15.1, 15.3.4). Filled only from verified claims in sources.js.
// Keys are the advice rule ids without their ':<id>' suffix: 'concentration:holding:h1' → 'concentration',
// 'exit-noncompliant:h1' → 'exit-noncompliant', 'soon-money:h1' → 'soon-money'.
// A listed claim supports the item's principle; the item's provenance still says where its numbers come from.
import { claimById, sourceIdsForClaims } from './sources.js';

// Rules with no entry (zakat-first, liquidity-first, estimate-expenses) have no verified claim for their principle.
// Mizan's numbers (rebalance band, concentration limits, soonMoneyMaxRisk, review months) are never from these sources.
export const ADVICE_CLAIMS = Object.freeze({
  // SS21 3/4/8: if the screening rules stop being met, giving up the investment is obligatory; 3/4/7: the rules apply to
  // direct holdings and to managed wealth such as funds. "The profit is purified" is Mizan's rule (the item is mizan_rule).
  'exit-noncompliant': Object.freeze(['sharia:aaoifi-ss21-screening-thresholds']),
  // SS21 3/4/6: eliminating prohibited income is obligatory and it may not be used (the text is about shares).
  'purify-first': Object.freeze(['sharia:aaoifi-ss21-purification']),
  // FINRA: paying off high-interest debt is one of the best steps; Mizan adds the riba reason itself.
  'interest-debt': Object.freeze(['portfolio:finra-high-cost-debt-first']),
  'emergency-first': Object.freeze(['portfolio:finra-emergency-fund-months', 'portfolio:finra-emergency-fund-liquid']),
  'soon-money': Object.freeze(['portfolio:finra-horizon-more-risk', 'portfolio:finra-emergency-fund-liquid']),
  'risk-profile': Object.freeze(['portfolio:finra-risk-tolerance-definition', 'portfolio:finra-allocation-horizon']),
  // FINRA: a yearly review and three common approaches (the first two add money to the lagging classes); no drift band.
  rebalance: Object.freeze(['portfolio:finra-rebalancing-annual-and-methods']),
  // The definition fits holdings and classes; finra-single-stock-10pct fits single-stock items only.
  concentration: Object.freeze(['portfolio:finra-concentration-risk-definition']),
  'review-holdings': Object.freeze(['sharia:aaoifi-ss21-screening-thresholds']),
  // FINRA: equal amounts at regular intervals take some emotion out of investing; the lower-return drawback does not
  // apply when the money is invested as it is earned.
  contribution: Object.freeze(['portfolio:finra-dca-regular-investing']),
  // Vanguard: a lump sum beat cost averaging about two-thirds of the time, and investors benefit by not delaying when
  // funds are available for investment (global and regional indexes; no Egypt or Saudi analysis).
  'idle-money': Object.freeze(['portfolio:vanguard-lump-sum-vs-dca']),
  // Context only: "start small every month" is Mizan's guidance (the item is mizan_guidance). FINRA: investing equal
  // amounts at regular intervals; Vanguard: discipline is keeping to a plan of goals, allocation and costs. The second
  // id is a published id kept stable; its only source is Vanguard.
  'start-investing': Object.freeze(['portfolio:finra-dca-regular-investing', 'portfolio:finra-vanguard-written-plan']),
  'confirm-debt-kind': Object.freeze(['portfolio:finra-high-cost-debt-first']),
  // SS21 3/4/6/4: the per-share method for the amount to purify.
  'screen-stocks': Object.freeze(['sharia:aaoifi-ss21-purification']),
  // FINRA: consider a yearly review of your investments.
  'all-good': Object.freeze(['portfolio:finra-rebalancing-annual-and-methods']),
});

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

/**
 * Verified claims whose quote states the stock screen's ratios. A claim backs a screening result only when the
 * result used exactly these thresholds and this denominator, and only while it is in CLAIMS.
 */
export const SCREEN_THRESHOLD_CLAIMS = Object.freeze([
  Object.freeze({ claimId: 'sharia:aaoifi-ss21-screening-thresholds', denominatorKind: 'marketCap', debtPct: 30, depositsPct: 30, impermissiblePct: 5 }),
]);

/** { claimIds, sourceIds } for a screenStock result (empty unless it used exactly a listed claim's ratios). */
export function screenCitations(result) {
  const r = result || {};
  const t = r.thresholds || {};
  const claimIds = SCREEN_THRESHOLD_CLAIMS.filter((b) => b.denominatorKind === r.denominatorKind && b.debtPct === t.debtPct
    && b.depositsPct === t.depositsPct && b.impermissiblePct === t.impermissiblePct && claimById(b.claimId)).map((b) => b.claimId);
  return { claimIds, sourceIds: sourceIdsForClaims(claimIds) };
}
