// Investment defaults (SPEC §15.3.1): every threshold and limit the §15 advice uses. These are Mizan's own
// defaults, not rulings or rules of any outside body; the UI labels them "افتراض من ميزان" (provenance
// 'mizan_default'). The guide copy reads them through placeholders, so copy and code can never disagree.

export const INVEST_DEFAULTS = Object.freeze({
  rebalanceBandPct: 5, // ± percentage points; MUST equal REBALANCE_THRESHOLD_PCT in portfolio.js (tested)
  singleHoldingMaxPct: 10, // one holding of the classes below, as % of all held investments
  singleHoldingClasses: Object.freeze(['stock', 'business']),
  volatileRiskMin: 3, // ASSET_CLASSES[c].risk >= 3 counts as volatile
  volatileClassMaxPct: 50, // one volatile class as % of all held investments (limit = max(50, target + band))
  concentrationMinTotalMultiple: 20, // held investments < 20 × minActionAmount → concentration items are 'info' only
  soonMoneyMaxRisk: Object.freeze({ emergency: 2, short: 2, medium: 3 }), // highest class risk for money needed soon
  savingsLookbackMonths: 3,
  monthsToBandCap: 120,
  reviewEveryMonths: 12,
  screen: Object.freeze({ debtPct: 30, depositsPct: 30, impermissiblePct: 5 }), // commonly cited ratios; Mizan defaults
});

/** Where an advice item, tip, policy section or calculation result comes from (SPEC §15.0). */
export const PROVENANCES = Object.freeze(['source', 'data', 'mizan_default', 'mizan_rule', 'mizan_guidance']);
