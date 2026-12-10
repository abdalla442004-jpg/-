// Advice rule → verified claim ids (SPEC 15.1, 15.3.4). Filled only from verified claims in sources.js.
// Keys are the advice rule ids without their ':<id>' suffix: 'concentration:holding:h1' → 'concentration',
// 'exit-noncompliant:h1' → 'exit-noncompliant', 'soon-money:h1' → 'soon-money'.
// A listed claim supports the item's principle; the item's provenance still says where its numbers come from.
// Two rules also depend on what the item is about (pass { assetClass }): exit-noncompliant cites by the holding's asset
// class (EXIT_CLAIMS_BY_CLASS), and a concentration item about one stock adds SINGLE_STOCK_CLAIMS.
import { claimById, sourceIdsForClaims } from './sources.js';

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// Rules with no entry (zakat-first, liquidity-first, estimate-expenses) have no verified claim for their principle.
// Mizan's numbers (rebalance band, concentration limits, soonMoneyMaxRisk, review months) are never from these sources.
export const ADVICE_CLAIMS = Object.freeze({
  // exit-noncompliant has no entry here: its claims depend on the holding's asset class (EXIT_CLAIMS_BY_CLASS).
  // SS21 3/4/6: eliminating prohibited income is obligatory and it may not be used (the text is about shares).
  'purify-first': Object.freeze(['sharia:aaoifi-ss21-purification']),
  // FINRA: paying off high-interest debt is one of the best steps; Mizan adds the riba reason itself.
  'interest-debt': Object.freeze(['portfolio:finra-high-cost-debt-first']),
  'emergency-first': Object.freeze(['portfolio:finra-emergency-fund-months', 'portfolio:finra-emergency-fund-liquid']),
  'soon-money': Object.freeze(['portfolio:finra-horizon-more-risk', 'portfolio:finra-emergency-fund-liquid']),
  'risk-profile': Object.freeze(['portfolio:finra-risk-tolerance-definition', 'portfolio:finra-allocation-horizon']),
  // FINRA: a yearly review and three common approaches (the first two add money to the lagging classes); no drift band.
  rebalance: Object.freeze(['portfolio:finra-rebalancing-annual-and-methods']),
  // The definition fits holdings and classes; an item about one stock adds SINGLE_STOCK_CLAIMS (claimsForAdvice).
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

/**
 * exit-noncompliant by the holding's asset class: the claim behind giving up that kind of holding. "The profit is
 * purified" stays Mizan's rule (the item is mizan_rule). A class with no entry cites nothing: Islamic savings and
 * deposits, because no verified page states a position on bank deposits or certificates (SPEC 15.0), and the classes
 * whose Sharia conditions no single claim covers (foreign currency, real estate, business, other). No asset class
 * stands for margin trading, short sales or derivatives, so their claims (SS21 3/5, 3/6, 3/12 to 3/14 and IIFA 63) have
 * no holding to attach to.
 */
export const EXIT_CLAIMS_BY_CLASS = Object.freeze({
  // SS21 3/4/8: if the screening rules stop being met, giving up the investment is obligatory; 3/4/7: the rules apply to
  // direct holdings and to managed wealth such as funds.
  stock: Object.freeze(['sharia:aaoifi-ss21-screening-thresholds']),
  equity_fund: Object.freeze(['sharia:aaoifi-ss21-screening-thresholds']),
  // SS21 sections 4 to 6: bonds of every kind (prize and government bonds included) may not be issued or traded, and
  // investment sukuk are their substitute; IIFA 178: interest-bearing securitization bonds may not be issued or traded,
  // while a sukuk is a share in real ownership. A sukuk that is not compliant is given up like a bond.
  sukuk: Object.freeze(['sharia:aaoifi-ss21-bonds-prohibited', 'sharia:iifa-178-sukuk']),
  // A money-market fund that is not compliant holds bills and bonds (SS21 sections 4 to 6).
  money_market: Object.freeze(['sharia:aaoifi-ss21-bonds-prohibited']),
  // IIFA 84: gold and silver are bought with the exchange completed in the session (gold certificates were postponed).
  gold: Object.freeze(['sharia:iifa-84-gold-possession']),
  silver: Object.freeze(['sharia:iifa-84-gold-possession']),
});

// A concentration item about one stock: FINRA reports that "some experts" recommend no more than 10% in a single stock
// and that no single percentage suits all investors. Mizan's limit stays a Mizan default (never a FINRA rule).
export const SINGLE_STOCK_CLAIMS = Object.freeze(['portfolio:finra-single-stock-10pct']);

/**
 * Verified claim ids that back an advice item (by its id), or []. context.assetClass: the asset class the item is
 * about (the holding's class for exit-noncompliant and for a concentration item about one holding).
 */
export function claimsForAdvice(adviceId, context) {
  const parts = String(adviceId ?? '').split(':');
  const key = parts[0];
  const assetClass = context && typeof context === 'object' ? context.assetClass : undefined;
  if (key === 'exit-noncompliant') {
    return typeof assetClass === 'string' && own(EXIT_CLAIMS_BY_CLASS, assetClass) ? [...EXIT_CLAIMS_BY_CLASS[assetClass]] : [];
  }
  const ids = own(ADVICE_CLAIMS, key) ? [...ADVICE_CLAIMS[key]] : [];
  if (key === 'concentration' && parts[1] === 'holding' && assetClass === 'stock') ids.push(...SINGLE_STOCK_CLAIMS);
  return ids;
}

/** { claimIds, sourceIds } for an advice item id (and its context, see claimsForAdvice). */
export function adviceCitations(adviceId, context) {
  const claimIds = claimsForAdvice(adviceId, context);
  return { claimIds, sourceIds: sourceIdsForClaims(claimIds) };
}

/**
 * Verified claims whose quote states the stock screen's ratios. A claim backs a screening result only when the
 * result used exactly these thresholds and this denominator, and only while it is in CLAIMS.
 */
export const SCREEN_THRESHOLD_CLAIMS = Object.freeze([
  Object.freeze({ claimId: 'sharia:aaoifi-ss21-screening-thresholds', denominatorKind: 'marketCap', debtPct: 30, depositsPct: 30, impermissiblePct: 5 }),
]);

/**
 * Context sources for every screen result. IIFA 63 starts from the prohibition and its text sets no ratios (its
 * footnote points to resolutions 77 and 87, which Mizan has not reviewed); Dar al-Ifta fatwa 3397 allows dealing in the
 * shares of companies whose business is permissible and sets no ratios. They never back the screen's ratios, so they
 * are kept apart from claimIds, and wherever they are shown SCREEN_CONTEXT_NOTE goes with them.
 */
export const SCREEN_CONTEXT_CLAIMS = Object.freeze([
  'sharia:iifa-63-default-prohibition-and-trading-bans',
  'sharia:ifta-3397-bourse-shares',
]);

export const SCREEN_CONTEXT_NOTE = 'للسياق: قرار مجمع الفقه الإسلامي الدولي 63 بيقول إن الأصل حرمة المساهمة في شركات بتتعامل '
  + 'أحيانًا بالمحرمات زي الربا حتى لو نشاطها الأساسي مشروع، وفتوى دار الإفتاء المصرية 3397 بتجيز شراء وبيع أسهم الشركات '
  + 'اللي بتتعامل في الحلال لو القصد المشاركة في نشاطها. ونص القرار والفتوى ما بيحددش نسب للفحص (وحاشية القرار بتحيل '
  + 'للقرارين 77 و87 اللي ميزان ما راجعهمش).';

/**
 * Citations for a screenStock result: { claimIds, sourceIds } back its ratios (empty unless it used exactly a listed
 * claim's ratios); { contextClaimIds, contextSourceIds } are the context sources cited for every result, which set no
 * ratios, and contextNote says so (both empty, and the note '', if a context claim left the registry).
 */
export function screenCitations(result) {
  const r = result || {};
  const t = r.thresholds || {};
  const claimIds = SCREEN_THRESHOLD_CLAIMS.filter((b) => b.denominatorKind === r.denominatorKind && b.debtPct === t.debtPct
    && b.depositsPct === t.depositsPct && b.impermissiblePct === t.impermissiblePct && claimById(b.claimId)).map((b) => b.claimId);
  const contextClaimIds = SCREEN_CONTEXT_CLAIMS.every((id) => claimById(id)) ? [...SCREEN_CONTEXT_CLAIMS] : [];
  return {
    claimIds,
    sourceIds: sourceIdsForClaims(claimIds),
    contextClaimIds,
    contextSourceIds: sourceIdsForClaims(contextClaimIds),
    contextNote: contextClaimIds.length ? SCREEN_CONTEXT_NOTE : '',
  };
}
