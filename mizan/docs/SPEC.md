# Mizan (ميزان): engineering spec and module contracts

This is the contract every contributor (human or agent) codes against. Read the sections
for the files you own, plus §1–§3. Existing code in `src/core/*` and `src/domain/ledger.js`
is implemented and tested: use it, do not re-implement it, and do not change its exported
signatures (bug fixes are fine; say so in your report).

## 1. Product

A personal money-management system for an Egyptian user, fully offline, Arabic RTL UI,
Sharia-compliant (AAOIFI standards and the International Islamic Fiqh Academy; see §11).

1. **Record every pound in and out** (income, expenses, transfers, investments, zakat,
   charity, loans) quickly, from phone or desktop.
2. **Keep the right liquidity**: operating cash for the current pay cycle + an emergency
   fund of N months of expenses, held in liquid halal vehicles.
3. **Leave no money idle** ("الفلوس المركونة"): everything above the liquidity targets is
   detected and turned into a concrete, Sharia-compliant allocation plan
   (emergency fund → goals by horizon → long-term portfolio by risk profile), with expected
   return and "money you lose per month by leaving it idle".
4. **Track investments and returns** (average cost, realized/unrealized gains, XIRR).
5. **Zakat**: nisab from live gold/silver price, hawl in the Hijri calendar, zakatable
   breakdown, payments; **purification** of impermissible income; debts, goals, budget,
   recurring transactions, reports, insights.

## 2. Technical rules (all code)

- **No dependencies.** Plain ES modules, runs in modern browsers and Node 22 (`node --test`).
- **Bundler constraints** (`scripts/build.mjs`, see its header). Allowed:
  `import { a, b as c } from './x.js'`, `import * as ns from './x.js'`,
  `export function`, `export async function`, `export const`, `export class`, `export { a, b as c }`.
  Forbidden: `export default`, `export let/var`, re-exports, dynamic `import()`, bare package
  imports, import cycles, the identifier `__m`, `export const {a, b} = ...`. Import paths are
  relative and end with `.js`.
- **Money** is always an integer number of minor units (piasters; 1 EGP = 100). Use
  `src/core/money.js` (`roundMinor`, `percentOf`, `allocateProportional`, `parseAmount`, `formatMoney`).
  Never use floats for stored money. Prices per unit may be fractional minor units (fund NAV).
- **Dates** are ISO strings `YYYY-MM-DD` (month keys `YYYY-MM`). Use `src/core/dates.js`.
  Domain functions take an explicit `asOf`/`today` argument; **never call `Date.now()` or
  `new Date()` inside `src/domain/*`**.
- **Percentages** are numbers where `12.5` means 12.5%.
- **Pure domain**: `src/domain/*` functions never mutate the state they receive.
- **Arabic UI text**: all user-facing strings are Arabic. Clear modern standard Arabic for labels;
  friendly light Egyptian colloquial is welcome in hints and insights (the user wrote
  "الفلوس المركونة"). Code identifiers and comments are English.
- Keep files focused (< ~600 lines where practical). Small, readable functions.
- Tests: `node --test "tests/unit/**/*.test.js"` must stay green. Put your tests in
  `tests/unit/<module>.test.js`. Use `tests/unit/_helpers.js` (`fixture()`, `egp()`).

## 3. Layout and ownership

```
mizan/
  dev.html                 dev entry (ES modules, needs `node scripts/serve.mjs`)
  index.html               GENERATED single-file app (node scripts/build.mjs). Users open this.
  manifest.webmanifest, sw.js, icons/
  scripts/build.mjs, scripts/serve.mjs
  src/core/                money, dates, ids, constants, schema            (done)
  src/domain/ledger.js     balances, positions, debts, net worth, summaries (done)
  src/domain/              portfolio, zakat, purification, debts, goals, budget, recurring,
                           risk, liquidity, allocation, reports, insights, derive
  src/state/               reducer.js (actions), store.js (container + persistence + undo)
  src/data/                storage.js (IndexedDB/localStorage/memory), filelink.js,
                           backup.js (JSON/CSV/encryption), demo.js (demo data)
  src/ui/                  dom.js, format.js, icons.js, app.js (shell/router),
                           components/*, forms/*, views/*
  src/styles/app.css       design system (may @import other css files under src/styles)
  src/main.js              boot
  tests/unit/*.test.js     node:test
  tests/e2e/*              Playwright (CommonJS, `require('playwright')`)
  docs/                    SPEC.md (this), sharia-methodology.md
```

## 4. State shape (see `src/core/schema.js` for factories `make*`)

```js
state = {
  schemaVersion, meta: { createdAt, updatedAt, onboarded, appVersion, demo },
  settings,                 // DEFAULT_SETTINGS in constants.js
  accounts: Account[], categories: Category[], transactions: Tx[], holdings: Holding[],
  budgets: { default: {catId: minor}, 'YYYY-MM': {catId: minor} },
  recurring: Rule[], goals: Goal[], debts: Debt[], zakatRecords: ZakatRecord[], snapshots: Snapshot[],
}
```
- **Account** `{ id, name, type: cash|bank|wallet|savings|other, openingBalance, openingDate,
  expectedReturnPct (savings only), isEmergencyFund, goalId, color, notes, archived, createdAt }`.
  Bucket (ledger `resolveAccountBucket`): goalId → 'goal'; isEmergencyFund → 'emergency'; else 'operating'.
  `savings` accounts earn profit; all other types are non-earning.
- **Category** `{ id, name, kind: income|expense, icon (emoji), color, essential, dispose, system, archived }`.
  `dispose: true` (system `inc_interest`) marks riba interest that must be given away.
- **Tx** common `{ id, type, date, amount>0, accountId, note, createdAt, updatedAt }` plus by type:
  income/expense `categoryId`; transfer `toAccountId`; buy/sell `holdingId, quantity`; profit `holdingId`;
  lend/borrow/repay_in/repay_out `debtId`; zakat `hawlKey` (ISO due date of the hawl it pays);
  charity `purification` (bool: disposal of impermissible income, not personal charity);
  adjust `direction: in|out`; optional `goalId`, `recurringId`, `tags`.
  Cash flows: see `TX_TYPES[type].flow` and ledger `txAccountDeltas`.
  Direction rules: lend & repay_in ↔ debt.direction 'owed_to_me'; borrow & repay_out ↔ 'i_owe'.
- **Holding** `{ id, name, assetClass (ASSET_CLASSES key), institution, unit, karat (gold: 24|21|18),
  openingQuantity, openingCost, openingDate (position held before using the app),
  price (minor per unit), priceDate, priceSource: manual|gold24|gold21|gold18|silver, prices: [{date, price}],
  expectedReturnPct (null → settings.expectedReturns[class]), maturityDate, liquidity: instant|short|locked,
  bucket: 'emergency'|'long'|null, goalId, shariaStatus: compliant|review|noncompliant,
  purificationPct (0–100), zakatablePct (0–100), isPersonalJewelry, notes, archived, createdAt }`.
  Value = quantity × resolved price (ledger `holdingPositions`). Unit `egp` holdings (deposits,
  certificates) use quantity = pounds and price = 100 (minor per pound) unless revalued.
  Bucket (ledger `resolveHoldingBucket`): goalId → 'goal'; bucket 'emergency' → 'emergency'; else 'long'.
- **Goal** `{ id, name, icon, targetAmount, targetDate, priority 1|2|3 (1 = highest), notes, archived, createdAt }`.
  A goal's current value = Σ balances of accounts with `goalId` + Σ values of holdings with `goalId`.
- **Debt** `{ id, direction: owed_to_me|i_owe, person, kind: qard|murabaha|other, openingAmount, date,
  dueDate, installments: [{id, dueDate, amount}], collectible, notes, closed, createdAt }`.
  Outstanding (ledger `debtBalances`) = openingAmount + lend/borrow txs − repay txs.
- **Rule** (recurring) `{ id, name, template: { type: income|expense|transfer|charity|zakat|repay_out,
  amount, accountId, toAccountId, categoryId, debtId, note }, frequency: weekly|monthly|yearly, interval,
  startDate, nextDate, endDate, autoPost, active, createdAt }`.
- **ZakatRecord** `{ id, hawlStart, hawlEnd, calculatedAt, nisab, rate, zakatable, deductions, net, due,
  breakdown: ZakatItem[], note }`. Paid = Σ zakat txs whose `hawlKey === hawlEnd`.
- **Snapshot** `{ month, date, netWorth, cash, investments, receivables, liabilities }` (one per month).

## 5. Implemented core API (summary)

- `money.js`: `parseAmount(input, {allowNegative, allowZero}) → minor|null`, `parseQuantity`, `roundMinor`,
  `roundQty`, `toMinor`, `fromMinor`, `percentOf(minor, pct)`, `ratioPct(part, whole)`, `sumMinor`,
  `allocateProportional(total, weights) → int[]`, `floorToStep(minor, step)`, `formatNumber`,
  `formatMoney(minor, {digits, currency, decimals, sign, compact, isolate})`, `normalizeDigits`.
- `dates.js`: `todayISO(now)`, `isValidISO`, `parseISO`, `toISO`, `addDays`, `addMonths(iso, n, anchorDay)`,
  `addYears`, `diffDays(a,b)`, `diffMonths`, `compareISO`, `minISO`, `maxISO`, `monthKey`, `monthStart`, `monthEnd`,
  `addMonthKey`, `monthKeysBetween`, `daysInMonth(y, m)`, `dayOfWeek`, `toHijri(iso) → {year, month, day}`,
  `addHijriYears(iso, n)`, `addZakatYear(iso, 'hijri'|'gregorian')`, `formatDate(iso, {style, weekday, digits})`,
  `formatHijri(iso, {digits, withYear})`, `formatMonthKey`, `relativeDays(iso, today)`, `HIJRI_MONTHS`, `GREGORIAN_MONTHS`.
- `ids.js`: `uid(prefix)`, `makeSeqUid(seed)`.
- `constants.js`: every label/catalog; `ASSET_CLASSES` (with Sharia `contract`, `conditions`, `examples`,
  `risk`, `liquidity`, `expectedReturn`, `zakatablePct`, `asAccount`), `RISK_PROFILES`, `RISK_QUESTIONS`,
  `RISK_THRESHOLDS`, `EMERGENCY_ALLOCATION`, `HORIZONS`, `PROHIBITED_INSTRUMENTS`, `TX_TYPES`,
  `ACCOUNT_TYPES`, `DEBT_*`, `DEFAULT_CATEGORIES`, `DEFAULT_SETTINGS`, zakat constants, disclaimers.
- `schema.js`: `createEmptyState(env)`, `makeAccount|makeCategory|makeTransaction|makeHolding|makeGoal|makeDebt|
  makeRecurring|makeZakatRecord|makeSnapshot(data, env)`, `migrate(raw)`, `validateState(state) → {ok, errors, warnings}`.
  `env = { uid, now (ISO timestamp), today (ISO date) }`.
- `ledger.js`: `END_OF_TIME`, `indexById`, `sortTransactions`, `txAccountDeltas`, `accountBalances(state, asOf)`,
  `accountBalance`, `activeGoalIds(state) → Set` (ids of non-archived goals), `resolveAccountBucket(account, activeGoalIds?)`,
  `resolveHoldingBucket(holding, activeGoalIds?)` (a `goalId` makes the bucket 'goal' only while that goal is active when the
  set is passed; a link to an archived or deleted goal falls back to the account/holding's own bucket; liquidity and
  portfolio pass `activeGoalIds(state)`), `resolveHoldingPrice(holding, settings, asOf)` (asOf before END_OF_TIME: the
  latest quote dated ≤ asOf among `holding.priceDate`/`price` and `holding.prices`, so a back-dated history quote never
  overrides a newer current price), `holdingPositions(state, asOf) → {[id]: Position}` (same-day trades of a holding replay
  buys first, then profits, then sells, matching `validateState`), `debtBalances(state, asOf)`, `netWorth(state, asOf)`,
  `txGroup`, `summarizeRange(state, from, to)`, `monthlySummary(state, key)`, `firstActivityDate`,
  `averageMonthlyExpenses(state, asOf, months) → {amount, monthsUsed, source, months}`, `filterTransactions(state, filters)`.
  Position = `{ holdingId, quantity, costBasis, avgCost, realizedGain, realizedGainGross, income, invested, proceeds, price,
  value, unrealizedGain, firstDate, lastDate, events: [{date, amount}] }` (events: negative = money put in;
  realizedGain = net result of every sale; realizedGainGross = Σ profits of the profitable sales only, losses never net it).
  `averageMonthlyExpenses`: spending paid from goal money (tx.goalId set, or its account linked to a goal) is left out;
  with no usable month and no estimate, the current month is scaled to a full month only once ≥ 7 days of it have been
  tracked (from the first recorded activity), else source 'none'.

## 6. Domain modules to implement (`src/domain/*`)

All functions are pure. Return plain objects. Amounts in minor units. Use the ledger.

### 6.1 `portfolio.js`
```js
targetAllocation(settings) → { [assetClass]: pct }      // customAllocation (if valid, sums>0) else RISK_PROFILES[riskProfile]; normalized to 100
expectedReturnFor(assetClass, settings, holding?) → pct // holding.expectedReturnPct ?? settings.expectedReturns[cls] ?? ASSET_CLASSES[cls].expectedReturn
  // a class with fixedReturn (foreign_currency: no return of its own) skips the settings value: always its class default (0);
  // older copies saved 6 for it and migrate keeps saved values, so the settings screen has no input for it and every
  // screen that shows a class's return (holding form cards and hint, investments starters, learn) reads expectedReturnFor
xirr(cashflows: [{date, amount}], guess = 0.1) → number|null  // annual rate as a fraction (0.153 = 15.3%); Newton + bisection fallback; null if no sign change / no convergence
computePortfolio(state, asOf) → {
  items: [{ holding, position, value, costBasis, unrealizedGain, unrealizedPct, realizedGain, income,
            totalReturn, totalReturnPct, xirrPct (number|null), expectedReturnPct, expectedAnnualIncome,
            bucket, cls (ASSET_CLASSES entry), weightPct, daysToMaturity (number|null) }],   // non-archived OR quantity>0
  totals: { value, costBasis, unrealizedGain, realizedGain, income, totalReturn, totalReturnPct, xirrPct,
            expectedAnnualIncome, weightedExpectedReturnPct },
  byClass: [{ assetClass, label, color, value, pct }],                 // sorted desc
  byBucket: { emergency, goal, long },                                 // values
  longTerm: { value, byClass: {cls: value}, target: {cls: pct},
              drift: [{ assetClass, label, currentPct, targetPct, diffPct, diffAmount, currentValue, inTarget }],
              maxAbsDriftPct, needsRebalance,       // target classes only; needsRebalance when maxAbsDriftPct > 5 and value > 0
              excluded: { noncompliant: [{ holdingId, name, assetClass, valueBase }],
                          nonTarget: [{ assetClass, label, value, pct }] } },
  maturities: [{ holding, maturityDate, daysLeft, value }],            // maturity within 60 days or overdue, sorted
  noncompliant: [items with shariaStatus 'noncompliant'], review: [...'review'],
}
```
totalReturn = unrealized + realized + income; totalReturnPct = totalReturn / invested × 100 (invested = position.invested;
0 if none). XIRR events = position.events + terminal value at asOf (if value > 0). A position worth exactly what it
cost reports xirrPct 0 (the solver noise around 0, |xirrPct| < 1e-6, is reported as an exact 0, never a signed zero).
`longTerm` counts the same holdings as `rebalancePlan` (§15.3.3), so the dashboard insight, the plan screen,
`contributionPlan.monthsToBand` and the advice balance tab agree: long-bucket holdings except non-compliant ones (an exit
is never part of the allocation; they are listed in `excluded.noncompliant`). A compliant class outside the target
(`inTarget: false`, target 0) counts in `value`, `byClass` and every percentage but never drifts: `maxAbsDriftPct` and
`needsRebalance` look at target classes only, and `excluded.nonTarget` lists those classes.

### 6.2 `zakat.js`
Rules (§11): zakatable = all positive account balances (cash is zakatable regardless of account type) + holdings
(value × zakatablePct/100; personal-use jewelry `isPersonalJewelry` counts only when settings.zakatJewelry === 'zakatable')
+ collectible receivables (owed_to_me, not closed, collectible) − deductions:
- always: purification money not given away yet (`computePurification(state, date).remaining`: riba interest and the
  impermissible share of investment profits is not the user's property, so it is never zakatable), one item
  `{ kind: 'deduction', id: 'purification', ... }`;
- if settings.zakatDeductDebts: negative account balances (overdraft, credit card: a debt due now; item kind 'deduction',
  id = account id; with the setting off they stay listed as 'account' items at 0), amounts the user owes that are due
  within 12 months of asOf (installments with dueDate ≤ asOf+365 days minus what is already paid, or the outstanding of
  debts without installments whose dueDate is null or ≤ asOf+365), and the unpaid zakat of saved hawls that ended before
  the valuation date (id = record id).
Only the final net is floored at 0 (`net = max(0, gross − deductions)`).
Zakat payments and hawls: a zakat tx tagged with a hawl (`hawlKey`) pays that hawl. An untagged one (recurring rule, quick
entry) pays, oldest first, the saved hawls with zakat left that had started before it was paid (a record without
`hawlStart`: up to 365 days before its end), split across them, then the open hawl (settings.hawlStartDate, not saved yet)
when paid after it started (an advance); the rest stays with the last hawl it paid; a payment made before any hawl started
pays none. Zakat paid in advance for the hawl being valued is added back to the accounts it left.
```js
nisabGoldKarat(settings) → 21|24                     // settings.nisabGoldKarat when it is 21 or 24, else 21 (the default)
nisabInfo(settings, date?) → { basis, karat, metal, priceKey, fromGold24, grams, pricePerGram, value, missingPrice,
  currency, priceCurrency, pricePerGramBase, label, priceName, claimIds, sourceIds }
  // gold (default): 85 g × the gram price of the karat in settings.nisabGoldKarat: karat 21 (default) → gold21, or, with
  // no 21K price but a 24K one, gold24 × 21 / 24 (fromGold24, priceKey 'gold24'); karat 24 → gold24 (no fallback).
  // silver: 595 × silver (karat null). value = roundMinor(grams × the price converted from metalPricesCurrency into the
  // base currency on `date`), rounded once. label: «قيمة 85 جرام ذهب عيار 21» (+ « (سعر جرامه محسوب من سعر عيار 24 × 21
  // ÷ 24)» when fromGold24), «قيمة 85 جرام ذهب عيار 24 (ذهب خالص)», «قيمة 595 جرام فضة»; priceName the price it needs
  // («سعر جرام الذهب عيار 21»); claimIds/sourceIds: ZAKAT_NISAB_CLAIMS and their sources for karat 21, [] otherwise.
  // A missing price behaves as before (value 0, missingPrice true). Every screen, the hawl form, the dashboard, the plan,
  // insights, the Claude summary and the assistant read the nisab from this one function (through computeZakat).
zakatRate(settings) → pct                                                   // hijri 2.5, gregorian 2.577
hawlInfo(state, asOf) → { startDate, dueDate, daysLeft, status: 'not_set'|'running'|'due', calendar, dueDateHijri }
   // dueDate = addZakatYear(startDate, calendar); status 'due' when asOf >= dueDate
computeZakat(state, asOf) → {
  asOf, valuationDate, wealthDate, nisab: nisabInfo, rate,   // valuationDate = min(asOf, hawl due date); wealthDate: below
  items: [{ kind: 'account'|'holding'|'receivable'|'deduction', id, label, value, pct, zakatable, note,
            claimIds?, sourceIds? }],                        // stocks and equity funds: ZAKAT_SHARES_CLAIMS
  totals: { cash, investments, receivables, gross, deductions, net },
  aboveNisab, due,                      // due = aboveNisab ? percentOf(net, rate) : 0
  hawl: hawlInfo,
  currentHawlKey,                       // hawl.dueDate or null
  paidCurrent,                          // zakatPaidFor(state, currentHawlKey, asOf) (tagged + attributed untagged payments)
  remainingCurrent,                     // max(0, due − paidCurrent) (estimate until the hawl is closed)
  records: [{ record, paid, remaining }],   // saved records, newest first
  unpaidRecordsTotal,
  warnings: [{ code: 'no_data_before_valuation'|'missing_price'|'stale_price'|'fx_estimated'|'fx_stale'|'hawl_not_set'
              |'below_nisab', message, valuationDate? }],   // stale: price date unknown or > 7 days from valuationDate
}
buildZakatRecord(state, asOf, env) → ZakatRecord   // snapshot for closing the current hawl (uses balances as of min(asOf, dueDate))
zakatPaidFor(state, hawlKey, asOf = END_OF_TIME) → minor   // payments dated <= asOf attributed to that hawl (rules above)
suggestHawlStart(state, asOf) → ISO|null           // earliest snapshot date (<= asOf; undated: start of its month) whose zakatable
                                                   // net (the computeZakat base) >= nisab, else asOf if today's net >= nisab, else null
```
`below_nisab` wording: hawl due → no zakat for this hawl; hawl not set → the hawl starts on the day the wealth reaches the
nisab; running hawl → gives the two known views without naming who holds them, because no verified page states who
holds which (§15.0; see the queue in §15.1): first, the nisab counts at the start and the end of the hawl, so a fall
below it in between does not break the hawl; second, the hawl lapses whenever the wealth falls below the nisab and
restarts when it reaches it again. It says that Mizan applies the first, so there is no zakat if the wealth is still
below the nisab on the due date, and that whoever follows the second should change the hawl start date. The learn
screen says the same. A record built below the nisab notes that the hawl lapses and a new one starts only when the
wealth reaches the nisab again.
- **Who holds a view.** A zakat text names a school of law or the majority only when it cites a verified claim whose
  quote names them (§15.0): the personal-jewelry notes (`ZAKAT_JEWELRY_OPTIONS` in constants.js, cited by
  `ZAKAT_JEWELRY_CLAIMS`: Dar al-Ifta fatwa 8848) and the note on real estate bought for trade (`ZAKAT_TRADE_GOODS_CLAIMS`
  in zakat.js: Dar al-Ifta fatwas 6851 and 8767). Their items carry `claimIds` and `sourceIds` like the stock and fund
  items (`ZAKAT_SHARES_CLAIMS`), the zakat screen links those sources under the note, and the settings screen links
  fatwa 8848 under the jewelry choice. Every other zakat text, every warning included, names no school
  (tests/unit/zakat.test.js and tests/unit/sources.test.js check both, including the Egyptian names الأحناف and
  الشوافع). The jewelry item notes end with Mizan's own rule, naming no school: Mizan applies the user's choice to every
  gold or silver holding marked as personal-use jewelry (the fatwa's views speak of a woman's jewelry worn for
  adornment). The exempt note also shows under Mizan's default, which the user may never have changed, so it says that
  the first view is the one Mizan applies by default; the learn screen's «الإعداد الحالي» alert and the zakat screen's
  method line say the same (under 'zakatable' they say it is the user's choice). Zakat every hawl on real estate bought for trade is disputed
  (fatwa 6851), so every other text that gives it (the item note on real estate counted at 0%, the holding form's
  rate hint, the real-estate asset condition, the learn screen and the zakat screen's method card) calls it Mizan's
  rule and says only that scholars differ, naming no one.
- **Valuation and wealth dates.** Balances, rates, the nisab and the deduction window are read on `valuationDate`
  (a hawl closed after its due date still uses the due date). When nothing at all is recorded on or before it
  (`firstRecordedDate(state)` in ledger.js is later: e.g. onboarding with a past hawl start while the opening balances
  are dated today), the balances as first recorded stand for the wealth on that day: `wealthDate` = the first recorded
  date (never after asOf), while rates, nisab and windows stay at `valuationDate`. A `no_data_before_valuation` warning
  and the record note say so, and ask the user to correct the opening balances and dates before closing the hawl.
  Otherwise `wealthDate = valuationDate`. `buildZakatRecord` and `zakatPaidFor` use the same dates, so the saved record
  and the payments match the page.
- **Metal price of the due date.** `stale_price` is raised when `metalPricesUpdatedAt` is unknown or more than 7 days
  away from `valuationDate`. For a hawl that ended on a past day (valuationDate < asOf) the warning carries
  `valuationDate` and asks for the gram price of that day: a price entered today is not the price of the due date.
- **Rounding remainders.** A payment toward zakat owed in another currency is converted at the payment date. It settles
  that currency completely when the shortfall is at most one minor unit of the owed currency, or when one more minor
  unit of the payment currency would cover it, so paying the prefilled amount never leaves 0.01 owed; a larger shortfall
  stays owed. `computePurification` settles disposals by the same rule.
- **Shares.** Stock and equity-fund items carry `claimIds` = `ZAKAT_SHARES_CLAIMS` (AAOIFI SS 35, IIFA 121 (13/3), Dar
  al-Ifta fatwa 8767, IIFA 28 (4/3)) and their `sourceIds`. The note (formal Arabic) gives both views: zakat on the share
  of the company's zakatable assets per share (SS 35 and IIFA 121), else on the income only; fatwa 8767: no zakat on the
  principal of a non-commercial company's shares (service, productive, industrial) not bought for trade, 2.5% of the
  profit (set 0% to follow it), while a commercial company's shares are zakated as trade goods at market value. Every
  copy that offers the profit-only view (0%) keeps its condition. 100% is Mizan's precaution, and 0% applies when the
  company or fund pays the zakat itself (IIFA 28).

### 6.3 `purification.js`
```js
computePurification(state, asOf) → {
  items: [{ kind: 'interest'|'holding', holdingId?, label, base, pct, amount, needsPct? }],
  // interest: Σ income txs in categories with dispose:true (100% to dispose)
  // holding:  profit income × purificationPct/100 (+ realized gains × pct when settings.purifyCapitalGains); gains =
  //           Position.realizedGainGross (a later loss never shrinks what an earlier sale made due); noncompliant: 100%
  //           of income and gains; purificationPct null (unknown, unlike a declared 0) with profits → an item
  //           { pct: null, amount: 0, needsPct: true } asking for the percentage
  total, paid,            // paid = Σ charity txs with purification:true
  remaining,              // max(0, total − paid)
}
```
Disposals settle per currency (§13.4); a disposal of what is left, converted from the other currency, settles it (the
rounding-remainder rule of §6.2). The note for a non-compliant holding says exiting is required (in the soonest
opportunity), its impermissible returns are given away in full, and giving away its capital gains too is the cautious
choice.

### 6.4 `debts.js`
```js
buildInstallments({ total, count, firstDueDate, frequency: 'monthly'|'weekly' }, uid) → [{id, dueDate, amount}]  // exact split within 1 piaster; the extra piasters go to the last installments
computeDebts(state, asOf) → {
  items: [{ debt, principal, repaid, outstanding, progressPct,
            schedule: [{ id, dueDate, amount, paid, remaining, status: 'paid'|'partial'|'overdue'|'due_soon'|'upcoming' }],   // repayments applied in dueDate order; due_soon = within 30 days
            nextDue: { date, amount } | null, overdueAmount, isOverdue }],
  owedToMe: [...], iOwe: [...],                       // open (not closed), sorted by next due
  totals: { receivable, payable, collectibleReceivable, overdueReceivable, overduePayable },
  upcoming: [{ debt, date, amount, overdue }],        // next 30 days + overdue, both directions, sorted
}
```
A debt with no installments uses `dueDate` as a single due point for its outstanding amount. A schedule whose installments
add up to more than the principal is trimmed to the principal (the excess comes off the last installments), so a debt
repaid in full never shows overdue installments.

### 6.5 `goals.js`
```js
horizonFor(monthsLeft) → 'short'|'medium'|'long'          // <=12, <=36, else
computeGoals(state, asOf) → [{ goal, current, remaining, progressPct, monthsLeft (null if no date),
  monthlyRequired (0 when nothing remains; null when there is no target date), horizon,
  status: 'done'|'overdue'|'on_track'|'behind'|'no_date', linkedAccounts, linkedHoldings }]
  // on_track if current >= targetAmount × elapsed/total × 0.9 (elapsed from goal.createdAt date to asOf, total to targetDate)
  // sorted: priority asc, then targetDate asc; archived excluded
```

### 6.6 `budget.js`
```js
getBudgetAmount(state, monthKey, categoryId) → minor|null    // month override ?? default ?? null
computeBudget(state, monthKey, asOf) → { month, items: [{ category, budget, spent, remaining, pct,
  status: 'ok'|'warning'|'over' }],        // only categories with a budget; warning >= 80%
  totals: { budget, spent, remaining, pct }, unbudgetedSpent, daysLeft, dailyAllowance }
suggestBudget(state, asOf) → { [catId]: minor }   // avg of last 3 complete months per expense category, rounded up to 50 EGP; omit zeros;
                                                   // the first tracked month is skipped when tracking started after its 5th day (partial)
rule503020(incomeMinor) → { needs, wants, savings }
```

### 6.7 `recurring.js`
```js
nextOccurrence(dateISO, rule) → ISO          // weekly: +7×interval days; monthly: addMonths with anchor day; yearly: +12×interval months
                                             // anchor = day of rule.nextDate when valid (moving nextDate moves the schedule), except
                                             // a month-end nextDate that was clamped from a later startDate day keeps the startDate day;
                                             // else day of rule.startDate
dueOccurrences(rule, asOf, max = 24) → ISO[] // from rule.nextDate while <= asOf and (no endDate or <= endDate); [] if inactive
pendingRecurring(state, asOf) → [{ rule, date }]           // all due occurrences, oldest first
upcomingRecurring(state, asOf, days = 30) → [{ rule, date, amount }]   // occurrences after asOf within N days
materializeRecurring(rule, date) → tx data object for makeTransaction (with recurringId), not yet validated
firstOccurrenceFrom(rule, asOf) → ISO|null   // first occurrence on or after asOf: where a rule that fell behind continues
                                             // when the missed occurrences are skipped (not recorded)
```
A rule's `interval` is an integer 1–120 (`MAX_INTERVAL`); every function returns null/[] instead of throwing on a broken
rule (unknown frequency, invalid dates), so one bad rule never breaks the home or plan screens.

### 6.8 `risk.js`
```js
scoreRisk(answers: { [questionId]: optionIndex }) → { score, maxScore, answered, complete, profile }   // thresholds RISK_THRESHOLDS
```

### 6.9 `liquidity.js`
```js
computeLiquidity(state, asOf) → {
  avgExpenses: averageMonthlyExpenses(...),        // { amount, monthsUsed, source, months }
  needsEstimate: boolean,                          // source === 'none'
  operating: { accounts: [{ account, balance }], available, target, minTarget, daysToPayday|null, cycleFraction },
  obligations: { items: [{ kind: 'debt'|'zakat'|'recurring', label, amount, dueDate, refId }], total },
  emergency: { accounts: [{account, balance}], holdings: [{holding, value}], current, target, gap, residue,
               residueCurrency, targetMonths, coverageMonths, status: 'none'|'building'|'complete' },
  idle: { amount, byAccount: [{ accountId, amount }], referenceReturnPct, lostMonthlyProfit, lostYearlyProfit, inflationMonthlyLoss },
  deficit,                                          // operating shortfall (target + obligations − available), >= 0
  totals: { liquid, earningLiquid, nonEarningLiquid, idleRatioPct },
}
```
Rules:
- avg = `averageMonthlyExpenses(state, asOf).amount`.
- operating accounts = non-archived accounts with bucket 'operating'; available = Σ positive balances.
- cycleFraction = payday ? daysUntilNextPayday / daysInCycle : 1 (next payday = the next date with that day-of-month
  strictly after asOf, clamped to month length; cycle = previous→next payday). target = max(minTarget,
  roundMinor(avg × cycleFraction × (1 + operatingBufferPct/100))); minTarget = percentOf(avg, minOperatingPct).
- obligations (due within 30 days of asOf, or overdue): i_owe debt installments/due amounts still unpaid (from
  `computeDebts`), zakat `remainingCurrent` when the hawl is due/overdue or due within 30 days, plus unpaid zakat
  records, and recurring outflows due within 30 days: expense and charity rules only when **yearly** (monthly/weekly ones
  are already in the average), repay_out and zakat rules at any frequency (never in the average; a repay_out rule whose
  debt has a dated schedule is already counted, and the occurrences of one debt together never reserve more than its
  outstanding). A recurring item's label is `name (frequency label)`. Every non-archived account with a negative balance
  (credit card, overdraft; any bucket) is owed now: kind 'debt', label "رصيد بالسالب في {name} (سحب على المكشوف أو بطاقة
  ائتمان)", amount = −balance in the account currency, dueDate = asOf, refId = account id. So money is never called idle
  (or handed to the allocation plan) while a card balance is unpaid.
- `operating`/`emergency`/`idle` resolve buckets with `activeGoalIds(state)`: money linked to an archived goal is counted
  in its own bucket again.
- idle.amount = max(0, available − target − obligations.total); deficit = max(0, target + obligations.total − available).
  If `needsEstimate`, idle.amount = 0 (never call everything idle before we know the user's spending).
- idle.byAccount: take the idle amount from operating accounts with the largest balances first (bank and wallet
  before cash on ties), never more than an account's balance.
- emergency: accounts with bucket 'emergency' + holdings with bucket 'emergency'. target = avg × emergencyMonths.
  status: none (current 0), building, complete (gap 0 and target > 0). Rounding allowance: money in another currency
  moves in whole halalas or piasters, so a fund can end a few piasters short only because it was converted. With a
  currency other than the base in use (`currenciesInUse`), a shortfall (target − current) of at least 1 and at most the
  base value at asOf of one minor unit of such a currency (floored, at least 1; the largest over the currencies in use)
  is `residue`, `gap` is 0 and the fund is complete; `residueCurrency` names the currency whose minor unit bounds it
  (the base when one minor unit of the other currency is worth less than one of the base). Otherwise residue 0 and
  residueCurrency null. With one currency in use every amount is exact and nothing is forgiven. Readiness, advice,
  insights, the allocation plan, the plan screen and the dashboard all read this one result.
- referenceReturnPct = expectedReturnFor('money_market', settings). lostMonthlyProfit = idle × ref/12,
  lostYearlyProfit = idle × ref, inflationMonthlyLoss = idle × inflationPct/12 (all rounded).

### 6.10 `allocation.js` (the "وزّع فلوسك" engine)
```js
buildAllocationPlan(state, asOf, { amount = null } = {}) → {
  asOf, mode: 'idle'|'manual', available,
  actions: [{ id, step: 'emergency'|'goal'|'long', assetClass, label, amount, goalId?, goalName?, horizon?,
              target: 'account'|'holding',          // 'account' when ASSET_CLASSES[cls].asAccount (islamic_savings → savings account)
              fromAccounts: [{ accountId, amount }], // only in 'idle' mode (from liquidity.idle.byAccount, consumed in order)
              expectedReturnPct, expectedAnnualProfit, expectedMonthlyProfit,
              vehicles: string[], conditions: string[], reason: string }],
  summary: { allocated, leftover, expectedAnnualProfit, expectedMonthlyProfit, blendedReturnPct },
  warnings: [{ code, message }],    // e.g. 'deficit', 'needs_estimate', 'noncompliant_holdings', 'no_metal_price'
  liquidity,
}
```
Waterfall over `available` (idle amount, or the manual amount):
1. **Emergency** gap → split by EMERGENCY_ALLOCATION.
2. **Goals** (computeGoals order; skip done/no-target): allocate min(remaining, left); split by the goal's horizon
   (`HORIZONS[h].allocation`, or the risk-profile allocation for 'long'). Each action carries goalId/goalName/horizon.
3. **Long-term**: the rest, distributed with cash-flow rebalancing toward `targetAllocation(settings)` using the current
   long-bucket values from `computePortfolio` (fill underweight classes first, then pro-rata by target weight).
Then merge actions with the same (step, goalId, assetClass); round each amount DOWN to `settings.roundingStep`; drop
actions below `settings.minActionAmount` (their amount goes to the largest action of the same step if any, else
leftover); leftover = available − allocated. In 'idle' mode with a liquidity deficit, return no actions and a 'deficit'
warning. Reasons are short Arabic sentences (e.g. "يكمّل صندوق الطوارئ لـ 6 شهور مصاريف").

### 6.11 `reports.js`
```js
cashflowSeries(state, asOf, months = 12) → [{ month, label, income, investIncome, expenses, giving, net, savingsRate }]  // oldest first, includes current month
categoryBreakdown(state, from, to, kind = 'expense') → [{ category, amount, pct, count }]  // desc
netWorthSeries(state, asOf, months = 12) → [{ month, label, netWorth, cash, investments, hasData }]  // snapshots + current month computed live
   // hasData false for a month that ended before anything was recorded (firstRecordedDate): its 0 means "not tracked yet",
   // so the dashboard shows no month-over-month change against it
topExpenses(state, from, to, n = 5) → Tx[]
periodTotals(state, from, to) → summarizeRange(...)
makeMonthSnapshot(state, asOf) → Snapshot           // for the month of asOf
givingSummary(state, from, to) → { zakat, charity, purification, total }
```

### 6.12 `insights.js`
```js
computeInsights(state, asOf, d?) → [{ id, severity: 'danger'|'warning'|'info'|'success', icon (emoji), title, message,
  action?: { label, route, params? }, priority }]   // sorted: danger, warning, info, success; then priority
```
`d` is an optional `derive()` object to reuse computations. Rules (Arabic copy, short and actionable):
idle money (> minActionAmount) with monthly lost profit; liquidity deficit; emergency fund coverage; savings rate vs
target (current month, after day 20 or previous month); budget overruns; zakat: when the hawl is due one danger item
(`zakat-due`, this hawl's remainder plus unpaid records), otherwise unpaid records of closed hawls are their own danger
item ("عليك زكاة متبقية", never folded into the next hawl) and `zakat-soon` (≤30 days, above the nisab) shows this hawl's
estimate only; hawl not set; missing/stale metal prices (for a hawl that ended on a past day: "محتاج سعر الذهب يوم
الحول", the price of the due date); maturities ≤ 14 days; rebalance needed (target classes only, the worst one named;
§6.1); `non-target` (info) when compliant classes outside the target exceed the rebalance band, action settings
`{ section: 'investing' }`; noncompliant holdings ("غير متوافق حسب قواعد ميزان", danger: exit in the soonest
opportunity, give away the impermissible returns and keep the capital); purification remaining > 0;
a holding with profits and no purification percentage (`purification-pct-missing`, info, action route investments with
`{ holdingId }`); debts overdue/due ≤ 7 days; recurring pending;
backup reminder (lastBackupAt older than backupReminderDays, or never with ≥ 20 transactions; lastBackupAt is set only by
a JSON backup export or a linked-file write, never by a CSV export, which cannot restore anything); Ramadan
(Hijri month 9) zakat al-fitr reminder (for yourself and everyone you support, before the Eid prayer); no transactions
in the last 3 days (gentle nudge); positive "all good" when nothing else.
Settings actions carry the section to open: `{ section: 'metals' }` (metal prices), `'data'` (backup), `'fx'`,
`'investing'`. Amounts are rounded to whole units, except an amount under one unit, which keeps its minor units (so
money still owed never reads as 0). Counts read as Arabic: 1 "يوم واحد", 2 the dual alone ("يومين", never "2 يومين"),
3–10 plural, 11+ singular; a whole number of months covered by the emergency fund is counted the same way
("بيغطي شهرين من 6"), a fraction stays "1.5 شهر".

### 6.13 `derive.js`
```js
derive(state, asOf) → object with LAZY cached getters:
  balances, positions, debtBalances, netWorth, month (monthlySummary of asOf's month), avgExpenses, liquidity, plan,
  portfolio, zakat, purification, debts, goals, budget (current month), recurringPending, upcomingRecurring,
  insights, cashflow (12 months)
getDerived(state, asOf) → memoized derive() per (state object identity, asOf) via WeakMap
```

## 7. State layer (`src/state/*`)

### 7.1 `reducer.js`
```js
class ValidationError extends Error { constructor(message /* Arabic */, field) }
reduce(state, action, env) → newState   // env = { uid, now, today }; never mutates `state`; sets meta.updatedAt = env.now
```
Actions (`{ type, ...payload }`):
| type | payload | rules |
|---|---|---|
| `settings/update` | `{ patch }` | shallow merge; `expectedReturns`, `metalPrices` merged one level; validate ranges (pcts 0–100, emergencyMonths 0–24, payday 0–31, digits latn/arab, theme, nisabBasis, nisabGoldKarat 21/24 (numbers only), zakatCalendar, zakatJewelry); setting any metal price sets `metalPricesUpdatedAt` to the date sent with the prices (the day they were read; never after `env.today`, refused otherwise), else `env.today` |
| `meta/update` | `{ patch }` | onboarded, demo |
| `account/add` | `{ account }` | name required |
| `account/update` | `{ id, patch }` | id immutable |
| `account/delete` | `{ id }` | refuse if referenced by any tx (suggest archive) |
| `category/add` / `category/update` | `{ category }` / `{ id, patch }` | name required; kind immutable once used |
| `category/delete` | `{ id }` | refuse system; reassign its txs to FALLBACK_CATEGORY[kind]; drop from budgets |
| `tx/add` | `{ tx }` | see validation below; returns state with the tx (id from env.uid) |
| `tx/update` | `{ id, patch }` | re-validate merged tx (type may change; irrelevant fields dropped via makeTransaction) |
| `tx/delete` | `{ id }` | |
| `holding/add` / `holding/update` / `holding/delete` | | delete refused if referenced by txs (suggest archive) |
| `holding/setPrice` | `{ id, price, date }` | 0 < price ≤ MAX_MINOR; sets price/priceDate; upserts prices[] by date (newest `MAX_PRICE_HISTORY` = 120 kept) |
| `budget/set` | `{ month: 'default'|'YYYY-MM', categoryId, amount: minor|null }` | null deletes |
| `budget/setMany` | `{ month, amounts: { categoryId: minor|null } }` | each entry as `budget/set`; one invalid entry (or no entries) refuses them all; one change, so one undo step takes them all back (the applied budget suggestion) |
| `budget/copy` | `{ from, to }` | copies a month's overrides |
| `recurring/add` / `recurring/update` / `recurring/delete` | | template validated like a tx; `interval` an integer 1–120 (`MAX_INTERVAL`) |
| `recurring/post` | `{ id, date, amount? }` | adds tx from template (recurringId), sets nextDate = nextOccurrence(date) |
| `recurring/skip` | `{ id }` | advances nextDate |
| `goal/add` / `goal/update` / `goal/delete` | | delete clears goalId on accounts/holdings |
| `debt/add` | `{ debt, cash?: { accountId, amount, date } }` | with `cash`, also adds a lend (owed_to_me) or borrow (i_owe) tx atomically |
| `debt/update` / `debt/delete` | | delete refused if referenced by txs |
| `zakat/closeHawl` | `{ record }` | push makeZakatRecord(record); set settings.hawlStartDate = record.hawlEnd |
| `zakat/deleteRecord` | `{ id }` | |
| `snapshot/upsert` | `{ snapshot }` | by month |
| `state/replace` | `{ state }` | `loadableState` (migrate + validateState, repairing out-of-range values); throw ValidationError listing the first errors |
| `state/reset` | `{}` | createEmptyState |

Entity input is validated, never silently coerced: a field that is present must be valid (account `openingBalance` integer,
`type`/enums known, dates ISO, pcts 0–100, holding quantities/costs/prices finite and >= 0, goal `targetAmount` integer,
debt `kind`/dates, zakat record figures integers >= 0 and rate 0–100, no duplicate `hawlEnd`); absent fields take defaults.
Amounts above 1e13 minor units (`MAX_MINOR`; quantities above 1e12) are refused so sums never lose precision, budgets
included. `settings/update` accepts only keys of `DEFAULT_SETTINGS`, with type checks (booleans, currency string,
customAllocation 0–100 summing to 100, ...).
Caps (so that no db item nears the 255 KB item limit of §14.2, and a state the reducer accepted always loads): names,
person, institution, icon and color ≤ 120 characters (`MAX_NAME_LENGTH`), notes ≤ 2,000 (`MAX_NOTE_LENGTH`), at most 20
tags of ≤ 120; a holding's `price` and every `prices[]` point valid (ISO date, 0 < price ≤ MAX_MINOR), the history
capped at `MAX_PRICE_HISTORY` points (newest kept); a recurring `interval` 1–120. Stored or imported data with values out
of these ranges is repaired on load (`repairState`: the bad value is dropped or clamped, money already recorded is never
touched) instead of making the whole file unusable (§7.2, §8 `parseBackup`).
Ledger consistency: after `tx/add` (sell, repay), `tx/update`, `tx/delete`, `holding/update` and `debt/update` the whole ledger is
re-checked (`ledgerViolations` in schema.js): no holding may be sold beyond what is held (replayed chronologically, buys before
sells within a day) and no debt may be repaid beyond what is owed. Only NEW violations are refused, so already inconsistent
data can be repaired step by step.

Tx validation (Arabic messages): amount positive integer; valid date; account exists and not archived; income/expense
category exists with matching kind (missing → fallback category); transfer to a different existing account; buy/sell/
profit holding exists; buy/sell quantity > 0; sell quantity ≤ position quantity (+1e-6) as of the sale date; debt types:
debt exists and direction matches; repayments ≤ outstanding (+ the tx itself when updating); adjust direction in|out.

### 7.2 `store.js`
```js
createStore({ storage, env?, saveDelayMs? }) → {
  init(): Promise<state>,       // load → loadableState → (empty state if none); then maintenance: post due recurring rules with
                                //   autoPost (rules) below, upsert this month's snapshot (in the base currency), daily auto-backup
  getState(), dispatch(action) → state (throws ValidationError), subscribe(fn(state, action)) → unsubscribe,
  undo() → boolean, canUndo(), flush(): Promise<boolean>, status(): { kind, saving, lastSavedAt, error, readOnly, loadFailed,
  stale, warning, autoPost }, onStatus(fn) → unsubscribe, storage,
}
```
env defaults: `{ uid, now: () => new Date().toISOString(), today: () => todayISO() }` (functions, called per action).
Saves are debounced (400 ms) and serialized; on failure keep the state in memory, set `error` (Arabic) and retry on the
next dispatch (a transient failure also retries by itself, backoff 1 s × 2ⁿ up to 30 s). Undo stack: 30 states.
- **Repair on load.** Stored data goes through `loadableState` (schema.js): values out of the reducer's ranges (§7.1) are
  repaired. The data as stored is kept first as a 'corrupt' backup, the repaired state is saved over it, and
  `status().warning` tells the user (MSG_REPAIRED).
- **Auto-post.** At start-up, autoPost rules are posted up to today only when their oldest pending occurrence is at most
  31 days old (`AUTO_POST_WINDOW_DAYS`). A rule further behind (a past start date, or the app not opened for a long time)
  posts nothing and is reported as held, so missed months are never recorded without the user deciding.
  `status().autoPost` = `{ posted: [{ ruleId, name, date }], held: [{ ruleId, name, count, from, to }], message }` (Arabic
  notice) or null; one `undo()` takes all start-up postings back; more than 3 postings are preceded by a
  'before-autopost' backup. The UI shows the message once with an undo action, and for held rules offers to post them
  (`recurring/post`) or to start from the next date (`recurring/update` with `nextDate = firstOccurrenceFrom(rule, today)`).
- **Compare-and-swap.** After a save the store keeps the `savedAt` that `storage.save()` resolved with (re-reading could
  return another device's newer save as its own). When `lastSavedAt()` cannot be read, nothing is written (never a save
  without the check) and the save is retried later. A `conflict` error from `save()` marks the store stale once (reload
  UI), not a generic error on every save. A revoked permission or an ended session (`readOnly` / `sessionExpired` errors)
  makes the store read-only with that Arabic message; `reload()` then just retries the save, keeping the in-memory
  changes. `flush()` resolves true only when the current state is stored (the inbox writes its final statuses only then).
Data safety (the store never writes over data it could not read or that changed under it):
- A failed initial load (retried `loadRetries` times for non-corrupt errors), corrupt/invalid stored data, or a degraded storage
  (`storage.degraded`) makes the store read-only (`status().readOnly`): edits stay in memory but nothing is written. `dispatch`
  does not release it; only `state/replace` / `state/reset` (explicit import or reset), `startFresh()` or a successful `reload()`.
  After a failed load (not corrupt data: `status().loadFailed`) nothing was read and no copy of the stored data exists, so
  `state/replace` / `state/reset` are refused too (ValidationError `MSG_UNREAD` "بياناتك المحفوظة لسه متقرتش، فمش هنكتب
  فوقها…"): their safety backup would hold the empty fallback page. Only a successful `reload()` or `startFresh()` ends it;
  meanwhile the settings data card disables the exports, import, restore, the linked file, demo and reset, with the notice
  "الحفظ متوقف لأن بياناتك المحفوظة متقرتش. دوس «إعادة المحاولة» اللي فوق الصفحة الأول." (the banner has the retry), and
  its last backup reads "مش معروف لسه" with no reminder.
  Corrupt text is preserved first (`storage.saveRawBackup(text, 'corrupt')`, or `saveBackup(raw, 'corrupt')` for parsed data).
  Stored data must pass `validateState` (ledger-consistency errors tolerated); otherwise it is treated as corrupt, and the
  start-up maintenance is wrapped so the app always boots (`status().warning` on failure). No auto backup while read-only.
- Destructive actions (`state/replace`, `state/reset`) take a safety backup first; the new state is NOT persisted until that
  backup succeeded (retried on the next save; failure sets `status().error`, and `undo()` returns to the backed-up state).
- Multi-tab: before each save the store compares `storage.lastSavedAt()` with the value it last loaded/saved; a mismatch (or an
  `onExternalSave` event while there are unsaved local changes) sets `status().stale` and refuses `dispatch`/saves until
  `reload()`. An external save with no local changes is adopted silently (`{ type: 'state/external' }` to subscribers).
- Extra API: `startFresh() → boolean`, `reload() → Promise<boolean>`, `dispose()`. `status()` also has `readOnly`, `loadFailed`,
  `stale`, `warning`.
- The daily auto backup compares calendar days in the zone of `today` (the backup meta keeps `day`).

## 8. Data layer (`src/data/*`)

- `storage.js`: `openStorage({ name = 'mizan' }) → Promise<Storage>` tries IndexedDB (3 attempts, 10 s timeout each), then
  localStorage, then memory. A transient IndexedDB failure falls back with `storage.degraded = true` and `fallbackReason`
  (the real data probably lives in IndexedDB; the store goes read-only); a definitive one (no indexedDB, SecurityError) does not.
  `Storage = { kind: 'indexeddb'|'localstorage'|'memory', degraded, fallbackReason, load(), lastSavedAt(), save(state),
  saveBackup(state, reason, { day }?), saveRawBackup(text, reason), listBackups() → [{ id, createdAt, reason, size, day? }],
  loadBackup(id), loadRawBackup(id), deleteBackup(id), clear(), requestPersistence() → Promise<boolean>,
  onExternalSave(fn) }`. `load()` returns null only when nothing is stored; an unreadable record (also a malformed
  localStorage envelope) throws `{ corrupt: true, rawJson }`. Backups are pruned per reason: newest 7 `auto`, 5 each of
  `before-replace`, `before-reset`, `corrupt`, and `MAX_BACKUPS` (10) for any other reason. After a versionchange the
  IndexedDB handle is reopened on demand; if that fails, writes reject with `{ reloadNeeded: true }`. `createMemoryStorage(initial)` for tests.
  Must work on `file://` in Chromium/Edge. Broadcast saves on a `BroadcastChannel('mizan')` when available.
- `filelink.js` (optional File System Access API, Chrome/Edge desktop): `fileLinkSupported()`, `linkDataFile()` (a picked file
  that already has content is not linked: resolves `{ ok: false, needsDecision, existing: state|null, mtime }`; then
  `confirmLinkDataFile()` links/overwrites it or `cancelPendingLink()`; writes are serialized and aborted on failure),
  `unlinkDataFile()`, `linkedFileInfo() → { linked, name, permission }`, `ensurePermission()`, `writeLinkedFile(text)`,
  `openDataFile() → text`. Handle stored in IndexedDB. Everything degrades gracefully when unsupported.
- `backup.js`: `serializeBackup(state, now) → string` (wrapper `{ app: 'mizan', format: 1, exportedAt, schemaVersion,
  state }`), `parseBackup(text) → { ok, state, warnings } | { ok: false, error }` (uses `loadableState`: out-of-range values
  are repaired as on load (§7.2) and each repair is listed in `warnings`, in Arabic; accepts wrapper, raw state, or an
  encrypted wrapper → `{ ok: false, encrypted: true }`), `encryptBackup(text, password)` / `decryptBackup(text, password)`
  (WebCrypto PBKDF2-SHA256 600000 iterations + AES-GCM, password >= 8 chars, NFKC + Arabic digit normalization and an
  authenticated header for `pwNorm: 1` files; older files still decrypt; max 2,000,000 iterations on decrypt; works in Node 22 via globalThis.crypto), `transactionsToCSV(state, txs?) → string`
  (UTF-8 BOM, Arabic headers: التاريخ، النوع، المبلغ، الحساب، إلى حساب، التصنيف، الاستثمار، الكمية، ملاحظة),
  `backupFileName(today)`, `downloadText(filename, text, mime)` (browser only).
- `demo.js`: `buildDemoState({ today = '2026-12-09' } = {}) → state` deterministic realistic Egyptian household with
  6 months of history (see §12), passing `validateState`, `meta.demo = true`, `meta.onboarded = true`.

## 9. UI (`src/ui/*`)

### 9.1 Kit (implemented first; views use it, never raw innerHTML with data)
- `dom.js`: `h(tag, props?, ...children)` (tag may be `'div.card.big'`; props: `class`, `style` (object|string),
  `dataset`, `attrs`, any `onX` handler (e.g. `onClick`), boolean/props like `value`, `checked`, `disabled`;
  children: string|number|Node|null|false|array), `svg(tag, attrs, ...children)`, `clear(el)`, `qs`, `qsa`, `debounce`.
- `format.js` (reads digits from `setFormatOptions({ digits })`, called by the app each render): `money(minor, opts)`,
  `moneySigned(minor)`, `moneyCompact(minor)`, `num(n, decimals)`, `pct(n, decimals = 1)`, `date(iso, style)`,
  `dateShort(iso)`, `hijri(iso)`, `monthLabel(key)`, `relative(iso, today)`, `qty(n, unit)`.
- `icons.js`: `icon(name, { size = 20, cls })` → inline SVG. Names: home, list, wallet, bank, chart, pie, target,
  handshake, settings, plus, minus, arrowUp, arrowDown, transfer, edit, trash, check, x, info, alert, download, upload,
  book, moon, sun, coins, calendar, search, filter, chevronLeft, chevronRight, chevronDown, more, refresh, shield,
  sparkles, piggy, eye, eyeOff, repeat, lock, menu, scale, gift, clock, trendingUp, layers.
- `components/modal.js`: `openModal({ title, body: Node|(close)=>Node, footer?, size: 'sm'|'md'|'lg', onClose })
  → { close, el }` (bottom sheet on mobile, dialog on desktop, Esc/backdrop closes, focus trap, returns focus);
  `confirmDialog({ title, message, confirmLabel = 'تأكيد', cancelLabel = 'إلغاء', danger }) → Promise<boolean>`.
- `components/toast.js`: `toast(message, { type: 'info'|'success'|'warning'|'danger', duration, action: { label, onClick } })`.
- `components/form.js`: `field({ label, hint, error, control, name })`, `input(props)`, `amountInput({ name, value, placeholder,
  autofocus })` (accepts Arabic digits; `.getValue() → minor|null`; shows formatted preview), `quantityInput`, `select({ name,
  value, options: [{ value, label, group? }], placeholder })`, `dateInput({ name, value })` (shows Hijri below), `textarea`,
  `toggle({ name, checked, label })`, `segmented({ name, value, options: [{ value, label, icon? }], onChange })`,
  `chips({ name, value, options: [{ value, label, icon?, color? }], onChange })`, `readForm(formEl)`,
  `setErrors(formEl, { name: message })`, `formActions({ submitLabel, onCancel, extra })`.
- `components/widgets.js`: `card({ title, subtitle, icon, actions, children, cls, tone })`, `statCard({ label, value, sub,
  icon, tone })`, `badge(text, tone)`, `emptyState({ icon, title, message, action })`, `button(label, { variant, icon,
  onClick, size, type, disabled, block })`, `iconButton(name, { label, onClick, variant })`, `sectionTitle(text, action?)`,
  `listItem({ icon, iconBg, title, subtitle, trailing, trailingSub, onClick, badges })`, `amountText(minor, { tone:
  'auto'|'in'|'out'|'neutral', signed, big })`, `kv(label, value)`, `tabs({ items: [{ id, label, count? }], active, onChange })`,
  `alertBox({ tone, title, message, action })`, `progressBar({ value, max, tone })`, `ring({ value, max, size, tone, label })`,
  `pageHeader({ title, subtitle, actions })`, `details({ summary, children })`.
- `components/charts.js` (SVG, RTL-aware, accessible `<title>`): `donutChart({ data: [{ label, value, color }], size,
  thickness, centerLabel, centerValue })`, `barChart({ labels, series: [{ key, label, color, values }], height, stacked,
  formatValue })`, `lineChart({ labels, values, height, color, formatValue, area })`, `legend(items)`, `sparkline(...)`.

### 9.2 App shell (`app.js`) and boot (`main.js`)
- Hash router `#/route?k=v`. Routes: dashboard, transactions, plan, investments, accounts, budget, zakat, goals,
  debts, reports, learn, settings, onboarding (full-screen, no nav).
- Mobile (< 960px): top bar (title, hide-amounts eye, more) + bottom nav: الرئيسية · المعاملات · [＋ FAB] ·
  وزّع فلوسك · المزيد (sheet with the other routes). Desktop: right sidebar (RTL) with all routes, FAB bottom-left.
- Views are registered in `app.js`: `import { view as dashboard } from './views/dashboard.js'` …
- View contract: `export const view = { id, title, icon, render(ctx) → Node }`.
- `ctx = { state, d (getDerived(state, today)), today, params, store, dispatch(action) → { ok, error?, field? },
  navigate(route, params?), rerender(), viewState (per-route plain object kept across re-renders), toast,
  openModal, confirm }`. `dispatch` catches ValidationError (returns `{ ok: false, error }`), shows nothing itself.
- The app re-renders the current view on every store change (keeps scroll), applies theme
  (`document.documentElement.dataset.theme`), digits (format options), `body.hide-amounts` (blurs `.amount`).
  Modals are NOT re-rendered; forms own their DOM until closed.
- Forms are modules under `ui/forms/` called as `openX(ctx, options)`:
  `txForm.js` → `openTxForm(ctx, { tx?, type?, prefill?, onSaved? })` (quick add: big amount, category chips,
  account, date, note, "حفظ وإضافة آخر"); `accountForm.js` → `openAccountForm`, `openReconcileForm(ctx, account)`;
  `holdingForm.js` → `openHoldingForm(ctx, { holding?, prefill?, onSaved? })`; `investTxForm.js` →
  `openInvestTxForm(ctx, { holdingId, type: 'buy'|'sell'|'profit', tx?, prefill? })`, `openPriceForm(ctx, holding)`,
  `openMetalPricesForm(ctx)`; `zakatForms.js` → `openZakatPayForm(ctx, { hawlKey, amount })`, `openHawlForm(ctx)`;
  `debtForm.js` → `openDebtForm(ctx, { debt?, direction? })`, `openRepayForm(ctx, debt)`; `goalForm.js` →
  `openGoalForm(ctx, { goal? })`, `openLinkToGoalForm(ctx, goal)`; `recurringForm.js` → `openRecurringForm`;
  `categoryForm.js` → `openCategoryForm`.
- `main.js`: apply theme early → `openStorage()` → `createStore` → `init()` → `startApp({ store, root })`; go to onboarding
  if `!meta.onboarded`; register `sw.js` only on http(s); global error handler shows a friendly panel with
  "تنزيل نسخة احتياطية"; expose `window.__mizan = { store, loadDemo, reset }` for tests.

### 9.3 Design language
Calm, trustworthy, modern. Primary deep teal `#0f766e`, accent gold `#d4a017`, success green, warning amber, danger
red; light background `#f6f7f5`, white cards, soft shadows, 14–16px radius; full dark theme. System Arabic fonts
(`"Segoe UI", "Noto Sans Arabic", "Noto Kufi Arabic", Tahoma, "Geeza Pro", system-ui, sans-serif`), tabular numbers for
amounts. Logical CSS properties only (RTL). Touch targets ≥ 44px. Visible focus. Respect `prefers-reduced-motion`.
Amounts: income/in green, out neutral/red only when meaningful. Every list has an empty state that tells the user the
next step. Never show raw ids or English to the user.

## 10. Testing
- Unit: `npm test`. Each domain module ships with tests covering normal and edge cases (zero data, archived items,
  boundaries, rounding, Hijri dates).
- E2E: `tests/e2e/harness.cjs` (server + Playwright helpers), `tests/e2e/smoke.cjs` (visits every route with demo data,
  fails on console errors), `tests/e2e/run.cjs` (full journeys on the built `index.html` via file://).

## 11. Sharia rules the code must follow
- Never recommend or model fixed guaranteed interest (conventional certificates/deposits, T-bills, bonds, conventional
  money-market funds), margin, short selling, derivatives, deferred gold/currency exchange, prize-linked products, or
  companies with impermissible core business. Recommended vehicles are the `ASSET_CLASSES` keys with status 'compliant'.
  Where Dar al-Ifta differs (fatwa 5075 on the margin-financing contract described in its question; fatwas 820, 4001 and
  5018 on wrought gold sold on deferred payment or online), Mizan keeps these rules and the copy states both views.
- Profit-sharing returns are always called "متوقع" (expected), never guaranteed.
- Zakat: nisab = the value of 85 g of gold of the karat in `settings.nisabGoldKarat` (basis gold, the default) or of 595
  g of silver (`nisabBasis: 'silver'`). The default karat, 21, is Dar al-Ifta's figure (`ZAKAT_NISAB_CLAIMS`): fatwa
  8087 says that what is applied in our time is that the nisab is what equals 85 g of unworked 21K gold, and fatwa 8848
  puts it at 85 g of 21K gold or what equals it in the other karats. Mizan reads "unworked" (غير المشغول) as the gram
  price without workmanship (من غير مصنعية), and, with no 21K price but a 24K one, prices the 21K gram as 24K × 21 / 24
  (its own arithmetic, said as such: the zakat screen's nisab line, its method card's nisab line and the learn screen's
  nisab paragraph state only Dar al-Ifta's figure, whatever price it is valued from, and a first-person note (on the
  nisab card and under the learn paragraph) gives the arithmetic). Karat 24 (85 g of pure gold) is offered as an option
  no verified page states: the copy says only that scholars differ on the karat and names no one. The silver weight has
  no verified claim and is Mizan's rule. Saved data without the key gets 21 (migrate fills the default; `SCHEMA_VERSION`
  stays 2); any other value is refused by `settings/update`, reset to 21 by `repairState` and read as 21 by `nisabInfo`.
  Rate 2.5% per Hijri year (2.577% when the user chooses the Gregorian year); all cash and cash-like holdings are
  zakatable, except riba interest and impermissible profit waiting to be given away (not owned: deducted from the base,
  always); trade/investment gold & silver at market value; personal jewelry per the user's setting (default: exempt; the
  two views and who holds each as Dar al-Ifta fatwa 8848 names them: the majority of jurists (the Malikis, the Shafi'is
  in their most evident view, the Hanbalis in the apparent position of the school) exempt it, the Hanafis, with a saying
  of al-Shafi'i and a narration from Ahmad, levy zakat on it at the nisab; the fatwa chooses no zakat on a woman's
  jewelry worn for adornment, and zakat at the nisab when it is held for trade, purely for saving or for investment; the
  learn screen gives that choice, and the option notes rank neither view; the jewelry item notes add Mizan's own rule,
  naming no school, that the choice applies to every gold or silver holding marked as personal-use jewelry);
  stocks/funds by `zakatablePct` (default 100% as a precaution; for long-term holdings the user may lower it to the
  company's zakatable-asset ratio, IIFA resolutions 28 (4/3) and 121 (13/3) (a footnote on the Academy's page for 28
  points to a resolution 120 (13/3) on the same subject; the page Mizan verified is numbered 121) and AAOIFI SS 35
  4/2/4; Dar al-Ifta fatwa 8767 levies zakat on the profit only for a non-commercial company's shares not bought for
  trade and at market value for a commercial company's shares, and the learn screen states both views; 0% when the
  company or fund pays the zakat itself); a business share by its zakatable assets only (cash, stock at market value,
  collectible receivables, minus its near debts; no zakat on equipment and premises); real estate bought with the intent
  to trade (resell for profit) at market value (100%) even before it is offered for sale, every hawl (the majority view
  in Dar al-Ifta fatwa 6851 (2021): the Hanafis, Shafi'is and Hanbalis levy it yearly on a trader who holds goods
  waiting for the price to rise, the Malikis only after the sale and for one year, and the fatwa, answering a question
  on shares bought and held for a rise, chooses the Maliki view; the same body's fatwa 8767 (2025) zakats a share bought
  to be sold when its price rises as trade goods at market value at the end of the hawl. The zakat item note states both
  views, 6851's choice and what it answered, 8767's rule, and the rule Mizan keeps with its reason (the majority view,
  which agrees with 8767), cites both fatwas and tells the user to ask a scholar), personal-use/rental real estate 0%
  (rent saved is already cash); collectible receivables included; debts due within the year, negative balances
  (overdraft, card) and unpaid zakat of earlier hawls deducted (setting); zakat is due only if net ≥ nisab on the hawl
  date; a hawl that ends below the nisab lapses and a new one starts when the wealth reaches the nisab again.
- Riba interest received is not income: it is tracked separately (`dispose` category) and must be given away to
  public-benefit causes without intending reward; purification of stock income by `purificationPct` (dividends × ratio),
  a simpler method than AAOIFI SS 21 3/4/6/4 (the company's prohibited income per share × the shares held at the end of
  the financial period, distributed or not), labelled as such in the UI; SS 21 says nothing on capital gains, so
  `purifyCapitalGains` stays optional, and the copy states no scholars' positions on it.
- Debts: documented (Al-Baqarah 2:282); qard hasan has no increase; murabaha/installment purchases are fine at a fixed
  sale price with no late-payment interest.
- Always show `SHARIA_DISCLAIMER` where rulings are explained, and `EGYPT_IFTA_NOTE` in the learn guide. The note calls
  bank interest and certificates a known difference of opinion among contemporary scholars without attributing or
  describing any position (no page verified), and says that Dar al-Ifta differs from Mizan's choice on the
  margin-financing contract in fatwa 5075's question and on wrought gold.
- The 2.5% rate is backed for shares by Dar al-Ifta fatwa 8767 and IIFA 28 ("ربع العشر"). The gold nisab of 85 g of 21K
  is backed by Dar al-Ifta fatwas 8087 and 8848 (above), and the copy names Dar al-Ifta only beside that figure, with
  its links (`SHARIA_DISCLAIMER` names it as Mizan's default, with the two fatwa numbers and without links, as it names
  the AAOIFI standards and IIFA resolutions Mizan rests on); 85 g of 24K is named for no one (the copy says only that
  scholars differ on the karat), and the 595 g silver nisab has no verified claim and is a Mizan rule.

## 12. Demo data (for demo.js and tests)
Today 2026-12-09. Payday 1. Accounts: كاش (3,500), حساب جاري بنك مصر (opening ~35,000), فودافون كاش (1,200),
حساب توفير إسلامي بنك فيصل (25,000, emergency). Monthly salary 28,000 (inc_salary, 1st), freelance 3–6k some months,
expenses ~17–19k/month across realistic categories (rent 6,000; food; utilities; transport; phone; family; dining…),
monthly sadaqa 300–500. Holdings: gold 15 g 21K (priceSource gold21, opening cost at a lower price), Islamic money-market
fund (bucket emergency, ~20,000), Islamic certificate 50,000 (unit egp, maturity 2027, monthly profit txs), small Sharia
equity fund. Debts: أخويا محمد owes 5,000 (qard, collectible, partial repayment); murabaha fridge 12,000 over 12 monthly
installments (some paid). Goals: عمرة (80,000, 2027-10), عربية (400,000, 2029-06). Recurring: salary, rent, internet.
Budgets default for main categories. Metal prices = INDICATIVE_METAL_PRICES; hawlStartDate ~ 10 months ago; a few
months of snapshots. The demo should naturally produce: some idle money in the bank account, a partially funded
emergency fund, zakat approaching, a goal behind schedule.
As built (checked by running `buildDemoState({ today: '2026-12-09' })`, the numbers below are what the demo produces now):
7 accounts, 5 holdings, 2 debts, 2 goals, 5 recurring rules, 6 monthly snapshots and 446 transactions. Besides the
accounts above there are two extra ones: an old conventional bank account that receives riba interest, and a cash
"حصّالة العمرة" linked to the umra goal; the gold holding is linked to the car goal. The Saudi side (SPEC §13.7) adds
a SAR bank account, a SAR money-market fund and the monthly SAR salary and remittance.
- Net worth is 549,433 EGP: cash 326,975, investments 225,457, receivables 3,000, liabilities 6,000; in native
  currency 402,184 EGP plus 10,275.58 SAR (6,557.00 cash and 3,718.58 in the fund, about 147,249 EGP at 14.33).
- The zakatable net is 549,355 EGP (after 78.08 of purification still to give away). It is above the default gold
  nisab (85 g × 5,775 EGP per 21K gram = 490,875) but just under 85 g of 24K (85 × 6,600 = 561,000), and well above
  the silver nisab (595 g × 78 = 46,410); the demo uses `nisabBasis: 'silver'`, so its zakat is the same whichever
  gold karat is set. The hawl started 2026-01-17 and is due on 2027-01-06 (Hijri year, status running), so the
  estimate is 13,733.87 EGP (2.5%) and the `zakat-soon` insight shows.
- Liquidity: 262,168 EGP in operating accounts against a target of 46,063, so 201,293 EGP is idle (`idle-money`
  insight); the emergency fund holds 78,998 of 323,921 EGP (about 1.5 of 6 months, status building).
- Goals: umra is behind schedule, the car goal is on track.
- Insights, in order: `zakat-soon`, `idle-money`, `emergency-fund` (warnings), `purification`, `rebalance` (info),
  `savings-rate` (success).
- Metal prices are `INDICATIVE_METAL_PRICES` (24K 6,600 EGP, 21K 5,775, 18K 4,950, silver 78 per gram).

## 13. Multi-currency: Egyptian pound + Saudi riyal

> **Who implements this section.** The dedicated multi-currency change (the agents whose task names this section as
> their contract) implements its core, domain, state and demo parts. Everyone else: do not implement those parts. UI and
> Claude-feature code that may run before they land reads these shapes defensively: `x.currency ?? settings.currency ?? 'EGP'`,
> `amountBase ?? amount`, `balanceBase ?? balance`, `valueBase ?? value`, and a missing `byCurrency` means one currency.

The user holds money in Egypt (EGP, 100 قرش) and in Saudi Arabia (SAR, 100 هللة) and must be able to track every
piaster and every halala. Every money amount keeps the currency it really is in; anything that adds amounts of different
currencies converts them to the **base currency** (`settings.currency`, the reporting currency, default `'EGP'`).

### 13.1 Catalog, rates and conversion (`src/core/currencies.js`, `src/core/fx.js`: both exist, with tests in `tests/unit/fx.test.js`)
```js
CURRENCIES = {
  EGP: { code: 'EGP', symbol: 'ج.م', name: 'جنيه مصري', short: 'جنيه', minorName: 'قرش', decimals: 2 },
  SAR: { code: 'SAR', symbol: 'ر.س', name: 'ريال سعودي', short: 'ريال', minorName: 'هللة', decimals: 2 },
}
CURRENCY_CODES = ['EGP', 'SAR']
FX_PIVOT = 'EGP'                                   // every rate is "EGP per 1 unit of the currency"
INDICATIVE_FX = { SAR: 14.33, asOf: '2026-12-07' } // NBE ~14.28 buy / 14.38 sell, 7 Dec 2026: placeholder only
```
- The catalog lives in `src/core/currencies.js` (also `FX_STALE_DAYS = 14`, `FX_MAX_ENTRIES = 500`, `isCurrencyCode(code)`,
  `currencyInfo(code)`), so UI code can import it at any time; `constants.js` imports from it and does not repeat it.
- `CURRENCY` (old export in constants.js) stays for compatibility; `money.js` `CURRENCY_SYMBOL` stays 'ج.م'.
- Settings: `currency` = base currency (`'EGP'|'SAR'`); new `fxRates: []` = list of `{ date, currency, rate }` (rate = EGP per
  1 unit, a positive number rounded to 6 decimals; at most one entry per (currency, date); sorted by date; at most 500 entries,
  oldest pruned but never the last entry of a currency); new `metalPricesCurrency: 'EGP'` (currency of `metalPrices`).
- `fx.js` (pure, no Date; lookups cached per `fxRates` array, so treat it as immutable). Also `baseCurrency(settings)` and
  `convertInfo(...) → { amount, rate, estimated, ok }`:
  - `rateFor(settings, code, date?) → { rate, date, estimated }`: EGP → `{ rate: 1, date: null, estimated: false }`. Otherwise the
    latest entry of that currency with `entry.date <= date` (no `date` → the latest entry); if every entry is after `date`, the
    earliest one; if there is no entry at all, `INDICATIVE_FX[code]` with `estimated: true`; unknown code with no indicative
    rate → `{ rate: 0, estimated: true }` (callers treat 0 as "cannot convert" and report it).
  - `convert(minor, from, to, settings, date?) → integer minor`: same currency → minor unchanged; else
    `roundMinor(minor × rateFor(from).rate / rateFor(to).rate)` (scale by `10^decimals` if the two decimals ever differ).
  - `toBase(minor, from, settings, date?)` = `convert(minor, from, settings.currency, settings, date)`.
  - `sumInBase(items, settings, date?)` for `[{ amount, currency, date? }]` (an item's own date wins over `date`).
  - `currenciesInUse(state) → string[]` (base first, then every currency of non-archived accounts, holdings, open debts, goals).
  - `fxStatus(state, today) → { base, inUse, rates: [{ code, rate, date, estimated, ageDays, inUse, missing, stale }] }`, one row
    per non-EGP currency (missing: in use with no saved rate; stale: in use and the saved rate is older than 14 days).
  - `impliedRate(amount, fromCode, toAmount, toCode)` → EGP-per-unit rate of the non-EGP side of a cross-currency transfer, or
    null (for the UI).
  - `normalizeRate(rate)`, `upsertRate(list, entry)`, `removeRate(list, currency, date)`: pure helpers for the reducer.
- **Which date converts what.** Stocks (balances, holding values, debts outstanding, net worth, liquidity, goals, zakat,
  portfolio, allocation, snapshots) convert at the rate of `asOf`. Flows (income, expenses, giving, profit, budgets, averages,
  reports, cash-flow series, category breakdowns) convert each transaction at the rate of its own `date`. Record the rule in
  comments where you use it.

### 13.2 Entities (`src/core/schema.js`, migration)
- **Account** `currency` (required, in `CURRENCY_CODES`, default `settings.currency`); `openingBalance` and the balance are in it.
  It cannot change once any transaction (as `accountId` or `toAccountId`) or recurring template uses the account.
- **Holding** `currency` (default `settings.currency`); `price`, `prices[]`, `openingCost` and every position figure are in it.
  A metal price source converts `settings.metalPrices[metal]` from `metalPricesCurrency` into the holding currency at `asOf`.
  Unit `'money'` (replaces `'egp'`; label from the holding currency) means quantity = units of the holding's own currency and
  price 100 by default. Locked once a transaction uses the holding.
- **Debt** `currency` (default base); `openingAmount` and installments in it. Locked once a transaction uses the debt.
- **Goal** `currency` (default base); `targetAmount` in it; current value = linked accounts and holdings converted at `asOf`.
  May change at any time (the form converts the target for the user).
- **Tx**: `amount` is in the currency of `accountId`. A **transfer** between accounts of different currencies requires
  `toAmount` (integer minor > 0, in the currency of `toAccountId`); between same-currency accounts `toAmount` is not stored.
  `buy`/`sell`/`profit` need an account in the holding's currency; `lend`/`borrow`/`repay_in`/`repay_out` need an account in the
  debt's currency (Arabic error: "الحساب بعملة مختلفة عن عملة …، حوّل الفلوس لحساب بنفس العملة الأول"). income, expense,
  zakat, charity and adjust may use any account.
- **Rule** (recurring): template amounts are in the template account's currency; a cross-currency transfer template may omit
  `toAmount` (posting then fills it with `convert(...)` at the posting date and the user can edit the posted transaction).
- **ZakatRecord** and **Snapshot** get `currency` (the base currency when they were made); all their amounts are in it.
- **Budgets** and the money settings (`estimatedMonthlyIncome`, `estimatedMonthlyExpenses`, `minActionAmount`, `roundingStep`)
  are in the base currency.
- `migrate`: bump `schemaVersion`; add `currency: settings.currency || 'EGP'` to accounts, holdings, debts, goals, zakat records
  and snapshots; `settings.fxRates = []`, `settings.metalPricesCurrency = 'EGP'`; holding unit `'egp'` → `'money'`.
- `validateState`: currency codes valid; currency mismatches on transactions are ledger-consistency errors (tolerated on load,
  like the existing ones), never a reason to lock the app.

### 13.3 Ledger (`src/domain/ledger.js`)
- `txAccountDeltas`: transfer = `-amount` on `accountId`, `+(toAmount ?? amount)` on `toAccountId`.
- `accountBalances`, `debtBalances`, `holdingPositions` keep native currencies; positions add `currency` and `valueBase`
  (at `asOf`).
- `netWorth(state, asOf)` → base currency `{ cash, investments, receivables, liabilities, total, currency, byCurrency:
  { [code]: { cash, investments, receivables, liabilities, total } } }` (byCurrency in native minor units).
- `summarizeRange`, `monthlySummary`, `averageMonthlyExpenses`, `filterTransactions` (amount filters compare the base value; new
  `currency` filter = the account currency) work in the base currency, flows converted at each transaction's date. `r.currency`
  is set on the results.

### 13.4 Domain modules
- `portfolio`: per-holding rows keep native figures and add base figures at `asOf`; totals, allocation by class, target-vs-
  actual and rebalancing in base. Portfolio XIRR uses each event converted at its own date and the base value at `asOf` (the
  currency effect is part of the return; say so in a comment).
- `zakat`: every zakatable item converted to base at the hawl date (AAOIFI: valued on the day zakat falls due at that day's
  rate); nisab = 85 g × the karat's gram price (gold21 by default, gold24 × 21 / 24 when only the 24K price is saved,
  gold24 for karat 24; §6.2) or 595 g × silver, converted from `metalPricesCurrency` to base; records store `currency`;
  zakat paid toward a hawl = zakat transactions attributed to it (§6.2: tagged with its `hawlKey`, or untagged and allocated
  oldest hawl first), each converted into the record currency at its own date.
  Breakdown items show native amount + currency + base value.
- `purification`: amounts to dispose are owed in the currency they were earned in (riba interest in the account currency,
  holding purification in the holding currency): track `due` and `disposed` **per currency**. A disposal (charity with
  `purification: true`) settles its own currency first; any excess is converted at the disposal date into the base currency's
  outstanding due, then other currencies. Report `byCurrency` and `remainingBase` (at `asOf`).
- `liquidity`: everything in base at `asOf`; `operating.accounts` and `emergency.accounts` items get `currency` and
  `balanceBase`; `idle.byAccount` items are `{ accountId, currency, amount (native), amountBase }`; obligation items get
  `currency` and `amountBase`, totals in base.
- `allocation`: plan in base; `fromAccounts` items `{ accountId, currency, amount (native), amountBase }`; `summary.currency`.
- `debts`, `goals`, `budget`, `recurring`, `reports`, `insights`, `derive`: totals in base (flows at their dates, stocks at
  `asOf`); per-item rows keep native amounts with `currency`. `netWorthSeries` converts a snapshot made in another currency at
  the snapshot date. `insights` adds: a currency in use with no saved rate (warning "حدد سعر الريال بالجنيه عشان الحسابات تبقى
  مظبوطة", action route settings with `{ section: 'fx' }`), a stale rate (info, older than 14 days), and idle money held in a
  currency other than the base (part of the idle-money insight copy). `derive` adds a lazy `fx` getter (`fxStatus`).

### 13.5 State (`src/state/reducer.js`)
- Enforce 13.2: currency codes, locked currencies, transfer `toAmount` rules (strip it when currencies match), holding/debt
  account-currency rules.
- New actions: `fx/setRate { currency, rate, date }` (upsert; currency ≠ 'EGP' and in `CURRENCY_CODES`; 0 < rate < 1,000,000;
  valid ISO date) and `fx/deleteRate { currency, date }`; `settings/setBaseCurrency { currency }` converts the budgets and the
  base-denominated settings at the current rate (budgets and estimates rounded to whole units, `minActionAmount` to tens of
  units with a floor of 10 units, `roundingStep` to whole units with a floor of 1 unit). Switching back is lossless:
  `meta.baseSwitch` keeps the values from before the last switch and what they became, so switching back restores every
  value the user did not change since (no drift from rounding twice); values changed in between are converted again.
  `settings/update` rejects `currency` and `fxRates` (use the dedicated actions).

### 13.6 Formatting and UI kit
- `formatMoney(minor, { currency })`: `currency` may be `false` (number only), `true` (= 'EGP', old behaviour) or a code
  (symbol from `CURRENCIES`).
- `ui/format.js`: `setFormatOptions({ digits, currency })` sets the default (base) currency; `money(minor, { currency })`,
  `moneySigned`, `moneyCompact` accept a `currency` override; new `currencySymbol(code)`, `currencyName(code)`.
- Kit: `amountText(minor, { currency })`, `amountInput({ currency, currencies?, onCurrencyChange? })` (shows the symbol; with
  `currencies` it shows a small currency switch), `currencySelect({ name, value, disabled })`.
- `transactionsToCSV` adds the columns "العملة" (after المبلغ) and "المبلغ المستلم" (transfer `toAmount`).

### 13.7 Demo (`src/data/demo.js`)
Keep the Egyptian household and add a Saudi side: a SAR account "الراجحي (ريال)" (bank, currency SAR) receiving a monthly
SAR salary, a few SAR expenses (rent in Riyadh, food, transport), a monthly remittance (transfer SAR → the Egyptian bank
account with `toAmount` at a slightly worse rate than the reference), a small SAR Islamic money-market fund holding, FX rate
entries once a month for the six months (drifting around 14.0–14.4), `fxRates` latest = 14.33 on 2026-12-07. Base currency EGP.
Totals must stay plausible and the demo must still produce the situations listed in §12.

**As built (13.1 to 13.7).** Everything above exists and is covered by tests (`tests/unit/fx.test.js`,
`reducer.test.js`, `zakat.test.js`, `purification.test.js`, `ledger.test.js`, `demo.test.js` and the others that name a
currency). Where the code goes past or differs from the text above:
- **Zakat is owed per currency.** `computeZakat` converts every item to the base currency only to judge the nisab and
  to total the wealth. What is owed is split by the currency of the wealth (`dueByCurrency`, `currentByCurrency`; a
  saved record keeps `dueByCurrency`), and a payment settles its own currency first, any excess converting at the later
  of its date and the hawl's valuation date (zakat paid early is added back to the wealth at its value on that date, so
  it is credited at the same value). Changing the base currency therefore never changes how many pounds or riyals are
  owed. Valuation uses the rate of `min(asOf, hawl due date)`. The nisab is valued the same way, with a warning
  (`fx_estimated`, `fx_stale`) when a used rate is missing or old.
- **Purification** is tracked per currency (`byCurrency`: due, disposed, remaining, remainingBase); a disposal settles
  its own currency first and any excess converts at the disposal's date.
- **Rates.** `INDICATIVE_FX` (SAR 14.33, 2026-12-07) is the fallback when no rate is saved; the result is marked
  `estimated` and the UI says so. `FX_STALE_DAYS` is 14. The only way to change a rate is Settings → «العملات وأسعار
  الصرف» (one row per currency in use, plus SAR: new rate and date, the last 12 saved rates with delete and undo, and
  the base-currency switch with its confirmation); the inbox accepts `fx/setRate`.
- **Insights** `fx-missing:<code>` (warning) and `fx-stale:<code>` (info) exist; the idle-money text mentions money held
  in another currency; `derive.fx` is `fxStatus`.
- **UI.** Accounts, holdings, debts and goals have a currency control (locked once used, except goals, whose target converts); a transfer between two
  currencies asks for the amount received and shows the implied rate; `amountInput` shows the symbol and a currency
  switch; the accounts screen has a per-currency summary; the CSV export has the «العملة» and «المبلغ المستلم» columns.
- **Demo** (13.7): the SAR account «الراجحي (ريال)» opens with 2,500 SAR, receives a 4,200 SAR salary on the 1st and
  pays 1,200 SAR rent; 1,000 SAR is remitted every month to the Egyptian bank account at 0.5% below the reference rate
  of that date; 300 SAR a month goes into a SAR Islamic money-market fund; one reference rate per month (14.04 to 14.38),
  the latest 14.33 on 2026-12-07. See the end of §12 for the totals.
- The metal price is entered in `metalPricesCurrency` (EGP by default); the app never fetches a price or a rate.

## 14. Running inside Claude (artifact mode)

The same single-file `index.html` is published as a private Claude artifact. Inside Claude the page keeps the user's data
in the artifact database (`db` capability) under the viewer's private subtree, so it follows the user to every device,
and Claude itself (in any chat) can read the numbers and queue entries. Outside Claude (file://, http) nothing changes.

### 14.1 Mode detection and boot (`src/claude/runtime.js`, `src/main.js`)
- `isClaudeHost()` → `typeof window.claude?.use === 'function'` (never read any other `window.claude` member).
- `useCapability(name, { timeoutMs = 20000 })` → `Promise<namespace|null>`: `await window.claude.use(name)` raced with a timer;
  `null` on timeout, rejection or absence. Memoized per name.
- `claudeErrorMessage(code)` → Arabic copy for db/sample/dictation/downloads error codes (`not_granted`, `rate_limited`,
  `quota_exceeded`, `resource_exhausted`, `revoked`, `unavailable`, `session_expired`, `refused`, `invalid_json`, …).
- Boot in Claude mode: render the shell's loading screen at once ("بنفتح بياناتك من حسابك في Claude…"); `db = useCapability('db')`,
  `user = useCapability('user')`, `uid = await user?.id()`. With `db` and `uid`: `openDbStorage(...)` (§14.2). Claude mode never
  falls back to local storage by itself. When opening the account storage fails (the capability times out, is absent, the
  user is signed out, the setup is invalid, or `openDbStorage` rejects with an error code), `main.js` shows a choice screen
  (`askStorageChoice`) with the title "مقدرناش نفتح بياناتك من حسابك في Claude", the reason in Arabic (`storageFailureText`:
  timeout, absent, signed_out, setup, or `claudeErrorMessage(code)`), a note that local data stays in this browser only, and
  two actions: "جرّب تاني" (shows the loading screen and opens the storage again, in a loop) and "كمّل على الجهاز ده بس".
  Only the second one calls `openStorage()` (local); the app then shows the persistent banner "البيانات محفوظة على الجهاز
  ده بس — سجّل دخولك في Claude عشان تتحفظ في حسابك".
  Device id: `localStorage['mizan-device']` best-effort, else a fresh `uid('dev')` per load.
- Claude mode differences: no service worker; downloads go through the `downloads` capability (`downloads.save({ filename, data })`,
  only on an explicit click; handle rejection with a toast); the router writes plain `#route` hashes (the artifact URL only
  carries a plain `#name`); route params live in memory (`#/route?k=v` is still accepted when read). The File System Access
  "linked file" feature is hidden.

### 14.2 `src/data/dbstorage.js` — the `db` Storage adapter (layout format 2)
`openDbStorage({ db, uid, deviceId, now?, ...tuning }) → Promise<Storage>` with `kind: 'claude'` and `deviceId`, implementing
the full Storage interface of §8 (`load, lastSavedAt, save, saveBackup, saveRawBackup, listBackups, loadBackup,
loadRawBackup, deleteBackup, clear, requestPersistence, onExternalSave, degraded: false, fallbackReason: null`) so
`createStore` works unchanged. It resolves at once (nothing is read). A missing `db`, or a `uid` that is not one path
segment, rejects with an Arabic `{ setup: true }` error (the app then stores on the device).
Layout (all paths under `P = 'data/users/' + uid`; segment parity per the db grammar):
- `P/profile` (doc) → `{ app: 'mizan', format: 2, schemaVersion, meta, settings, extra?, savedAt, writer, session, parent,
  docs }`. `docs` maps each **part** to the id of the doc that holds its current version; `parent` is the profile the save
  was planned from; `extra` keeps unknown top-level state keys. `fxRates` live in `settings`.
- Parts: each entity list (`accounts`, `categories`, `holdings`, `recurring`, `goals`, `debts`, `zakatRecords`, `snapshots`),
  `budgets` (items `{ key, amounts }`) and the transactions of each month (`tx:YYYY-MM`). A part larger than
  `DOC_MAX_BYTES` (200,000 bytes) is split (`accounts_2`, `tx:2026-12_2`, …).
- `P/lists/data/<id>` → `{ part, items, savedAt, writer }` (+ `month` for transaction parts). Every version gets a new id
  `<part, ':' written as '-'>.<session>-<seq>`.
- `writer` is the device id (at most 64 characters), `session` a random id per page load, `savedAt` the ISO time of the save.
- Backups live in the db too (local browser storage is unreliable inside Claude): collection `P/lists/backups`; meta doc
  `<id>` `{ kind: 'meta', createdAt, reason, size, day?, chunks }` and chunk docs `<id>.0`, `<id>.1`… `{ kind: 'chunk', part,
  text }`, each holding at most 200,000 characters of the backup JSON. While a backup is written or deleted, `<id>` holds a
  `{ kind: 'pending', … }` marker instead, so `listBackups()` (meta docs only, `where('kind', '==', 'meta')`) never lists
  half a backup; another device's unfinished backup is removed after a day. Quotas per reason: `auto`, `before-replace`,
  `before-reset`, `corrupt` and `before-claude` 2 each, any other reason 3 (oldest deleted with their chunks).
  `saveRawBackup` stores raw text the same way.
Rules:
- **save(state)** is copy-on-write, one write at a time (each awaited): (1) every changed part is written under a new id (a
  doc that a profile points to is never overwritten); (2) compare-and-swap: the stored profile is read, and the save is
  refused with a `conflict` error unless it is still the one the save planned from; (3) `P/profile` is written with the
  new `docs` map. That single write switches every reader to the new version: readers never see a mix of two saves, and a
  save interrupted half-way leaves the previous state intact. The profile is read back after a short delay; if another
  device's profile replaced ours, the save reports a conflict instead of success. A save whose new docs are older than 5
  minutes (`MAX_SAVE_MS`) does not commit. Resolves with `savedAt`. Unchanged content is never written, and nothing is
  written during `load()` or from a snapshot callback.
- **Garbage collection.** Versions that no profile points to are deleted later, a few at a time, after a grace period (10
  minutes; 1 minute for versions no running save can commit any more), so readers and concurrent writers that still use
  them are not disturbed.
- **load()**: read `P/profile`. Missing with `metadata.fromCache === false` → `null` (first run). Missing but from a cache, or
  any read error → a transient error (never "nothing stored" unless the server said so). Then read the parts the profile
  points to and assemble the state (top-level keys exactly as §4). A profile that points to docs not visible yet (a stale
  cache, or a profile read just before a newer commit) is re-read after ~400 ms, up to 5 times; then a transient error
  (cache) or `{ corrupt: true, rawJson }`. A part whose body is not the expected shape is corrupt. Data stored in format 1
  (one doc per entity under `P/`, transactions in `P/lists/tx/YYYY-MM`) is still read, and the next save rewrites it in
  format 2.
- **Time limits.** `load()` rejects after 15 s without a server answer (transient), so the store goes read-only with a retry
  banner instead of hanging; every other db call is time-boxed at 15 s (`OP_TIMEOUT_MS`). Never reload the page to recover.
- **Errors** map to Arabic Errors with flags (`mapDbError`): `quota_exceeded` → `quota` (the adapter first frees space:
  unreferenced versions, then the oldest backup), `revoked`/`not_granted`/`permission_denied`/`unauthenticated` →
  `readOnly`, `session_expired` → `readOnly` + `sessionExpired`, `resource_exhausted`/`rate_limited`/`unavailable` →
  `transient`, `invalid_argument` about size → `tooLarge`. One item larger than the 256 KiB body limit
  (`BODY_LIMIT_BYTES`) cannot be split and is refused (`itemTooBig` message); the reducer caps of §7.1 keep items far below.
- **lastSavedAt()**: one `get()` of `P/profile` → `savedAt` (null only when the server confirms there is no profile).
- **onExternalSave(fn)**: ONE `onSnapshot` on `P/profile`. Deliveries with `hasPendingWrites` or `fromCache` are ignored, and
  so are this session's own writes (however late), the profile already loaded and versions older than it; another
  device's save calls `fn({ savedAt })` (debounced 300 ms). Returns unsubscribe. The store adopts external saves when it
  has no local changes and marks itself stale otherwise (§7.2).
- **clear()** deletes the profile, the data docs and the backups of this uid only. `requestPersistence()` → true.
- Tests use `tests/unit/_fakedb.js`: an in-memory implementation of the db surface used (`doc/collection/get/set/update/delete/
  where/orderBy/limit/onSnapshot`, frozen snapshots with `exists`, `data()`, `metadata { fromCache, hasPendingWrites }`, path
  parity checks, the 256 KiB body limit, error injection, a `fromCache` mode).

### 14.3 Claude in chat: summary + inbox (`src/claude/summary.js`, `src/claude/inbox.js`)
- **Summary doc** `P/summary`: the page writes a compact, human-readable snapshot of what it computed, so Claude in any chat answers
  with the app's own numbers: `{ updatedAt, today, baseCurrency, fx, netWorth, accounts: [{ id, name, type, currency, balance,
  balanceBase }], month: { key, income, expenses, net, savingsRatePct, topCategories: [{ id, name, amount }] }, budgets: [...],
  liquidity: { available, target, idle, deficit, emergency: { current, target, coverageMonths } }, zakat: { status, due,
  remaining, hawlEnd, nisab, nisabBasis, nisabGoldKarat (21|24 on gold, null on silver), dueByCurrency, currentByCurrency,
  unpaidRecordsTotal, unpaidRecords }, purification:
  { remaining }, goals: [{ id, name, current, target, pct, targetDate }], debts: [...], upcoming: [...next 30 days],
  insights: [{ severity, title }] (top 5), categories: [{ id, name, kind }], holdings: [{ id, name, assetClass, currency,
  value }] }` (amounts in minor units, each with its currency; `unpaidRecords` = saved hawls with zakat still owed).
  `buildClaudeSummary(state, d, today)` is pure (tested); the app writes it debounced (5 s) only when its JSON changed,
  never more than once a minute.
- **Inbox** collection `P/lists/inbox`: Claude (from a chat) adds one doc per request: `{ createdAt, source: 'claude', note,
  status: 'pending', action: { type, payload } }` where `action` is a reducer action (§7.1) from this whitelist
  (`INBOX_ACTIONS`): `tx/add`, `tx/update`, `tx/delete`, `account/add`, `account/update`, `holding/add`, `holding/update`,
  `holding/setPrice`, `goal/add`, `goal/update`, `debt/add`, `debt/update`, `recurring/add`, `recurring/update`,
  `budget/set`, `settings/update` (only `metalPrices` and `metalPricesUpdatedAt`) and `fx/setRate` (§13.5); the payload is
  dispatched as `{ ...payload, type }`. Size limits per request (`INBOX_LIMITS`): JSON ≤ 16 KiB, every text ≤ 500
  characters, every list ≤ 120 items; a larger request is rejected with an Arabic reason.
- `createInboxProcessor({ db, uid, store, onApplied?, deviceId?, now?, retryDelayMs?, maxRetryDelayMs?, claimTtlMs?,
  saveBackup?, listBackups? }) → { start(), stop(), processNow() → Promise<{ applied, rejected }>, handled() }`. The db has
  no transactions, so every step is ordered to stay safe when it is interrupted or races another device. Statuses:
  `pending` → `claimed` `{ claimedBy, claimedAt, claimToken }` → `applied` | `rejected` (final, written once). A batch (at
  most 20 requests, below the store's 30-state undo stack): read each request from the server (never a cached copy) →
  claim it → read it back (claim and content still ours) → dispatch the batch synchronously in `createdAt` order through
  `store.dispatch` (full validation; contiguous on the undo stack) → `store.flush()` → only when that save worked, write
  the final statuses (`status`, `error` (Arabic, from ValidationError), `appliedAt`, `resultId` of a created entity),
  retried with backoff until they land. A claim older than 2 minutes (`INBOX_CLAIM_TTL_MS`) may be taken over.
  Transactions a request creates or updates carry the visible tag `claude:<docId>:<hash>` (a hash of `createdAt` and the
  action), so a later session or another device finds the change in the saved state and only writes the status: a request
  is never applied twice.
- Safety limits per local calendar day (counted from the applied requests of every device and from this processor's own
  work): at most 5 deletions and 100 changes in all (`INBOX_DAILY_LIMITS`); a request over a limit is rejected with an Arabic
  reason. Before the day's first request that changes or deletes recorded data (`INBOX_DESTRUCTIVE`), the state is copied
  to a 'before-claude' backup; when that backup fails, the request is not applied. Applied/rejected docs older than 30 days
  are deleted (at most 20 per run).
- `onApplied({ applied, rejected, recovered, dispatched, before, after, undoable, undo() })` is called once per saved batch
  (there is no toast option): `integration.js` shows one toast per batch, worded by the kinds of the applied actions
  (`appliedMessage`; an action ending in `/add` is an addition, `/delete` a deletion, anything else a change):
  additions only "سجّلت N عمليات من Claude"; deletions only "Claude مسح N معاملات"; changes only "Claude عدّل N حاجات";
  a mix "نفّذت N طلب من Claude (ضاف a، عدّل b، مسح c)". A deletion is never reported as "recorded". Requests that were
  rejected get their own warning toast (`rejectedMessage`). The toast has an undo action for the batch only when the batch
  is undoable. `undo()` works only while the store state is still `after`: once anything else changed the data (the user,
  a later batch) it returns false, nothing is undone, and the page shows a warning toast instead, `MSG_UNDO_TOO_LATE`
  ("مقدرناش نتراجع لأن في تعديل حصل بعد طلبات Claude. امسح اللي مش عايزه من المعاملات.") for an addition-only batch, or
  `MSG_UNDO_TOO_LATE_CHANGED` for a batch that changed or deleted data (it points the user to the 'before-claude'
  backup in Settings). The requests are listed in Settings → "ميزان مع Claude".
  `recovered` requests were already in the state (an earlier session, another device, or a batch whose save failed) and
  have no undo entry.
- `docs/claude-guide.md` explains to Claude (and the user) how to find the artifact, get the uid (`db_whoami`), read `P/summary`
  first, read raw docs for detail, and queue inbox actions with exact payload shapes, minor units, ISO dates and real ids.
  A copy is written by Claude after publishing to the shared doc `guide/claude`.

### 14.4 Claude features in the page (`src/claude/smartEntry.js`, `src/claude/assistant.js`)
Hidden when `sample` resolves null or a call rejects `not_granted`/`sampling_disabled`; never called in a loop or a timer.
- **Smart entry** ("اكتبها بكلامك"): in the quick-add sheet, a text box + mic (`dictation`, when available). On "حلّل",
  `sample.json(prompt, { modelTier: 'quick' })` with today's date, base currency, accounts `{id, name, type, currency}`,
  categories `{id, name, kind}`, holdings, open debts, goals and the user's text; the answer is a JSON array of drafts
  `{ type, amount (major units, string or number), currency, accountId, toAccountId?, toAmount?, categoryId?, holdingId?,
  debtId?, date, note }`. `parseEntryDrafts(json, state, today)` (pure, tested) validates and normalizes each draft into a tx
  payload (`parseAmount`, ids must exist, currency must match the account, defaults: today, the most used account, uncategorized
  → null with a flag) and returns `{ drafts: [{ payload, warnings }], dropped }`. The UI shows editable confirm cards; nothing is
  saved without the user's confirmation (each card opens `openTxForm` prefilled, or "حفظ الكل").
- **Ask Mizan** ("اسأل ميزان", route `assistant`): a chat. First user turn = fixed instructions (Egyptian Arabic, short, use the
  numbers given, amounts with their currency, Sharia-compliant guidance only, never recommend riba/haram instruments, add the
  disclaimer for fiqh questions and refer complex cases to a scholar or Dar al-Ifta) + `buildAssistantContext(state, d, today)`
  (compact text built from the summary data, ≤ 12,000 chars). Tools (`assistantTools(ctx)`, small JSON results ≤ 32 KB):
  `getTransactions({ from, to, type?, categoryId?, accountId?, limit ≤ 50 })`, `getMonthSummary({ month })`,
  `getCategoryBreakdown({ from, to })`, `getHolding({ id })`, `getZakatDetails()` (its warnings whole, up to 450
  characters each; `nisab: { value, basis, karat, grams, fromGold24, sourceIds, goldKarats: [{ karat, label, note,
  sourceIds }] }` with the karat of the gold nisab in force and, for 21K, the sources of `ZAKAT_NISAB_CLAIMS`, and both
  gold choices with the notes of `NISAB_GOLD_KARAT_OPTIONS` (the 21K note names Dar al-Ifta, the 24K note no one);
  `jewelry: { setting, views: [{ key, label, note, sourceIds }] }` with the notes of `ZAKAT_JEWELRY_OPTIONS`, and
  `sources`: the 21K figure's sources (whatever the setting) then those of `ZAKAT_JEWELRY_CLAIMS`), `getLiquidityPlan()`,
  `draftTransaction({...})` (returns a draft that the UI shows as a confirm card; it never writes). `cache: false`,
  `modelTier: 'default'`, Stop button, "Thinking…" until text streams, errors mapped with `claudeErrorMessage`. The page keeps
  the last 20 turns (drops the oldest, never the instructions turn).

## 15. Portfolio management and sourced investment advice

> **Who implements this section.** Three agents, one file set each (15.7): the **domain** agent (opus) writes the core,
> domain and Claude code and their tests; the **content** agent writes the Arabic guidance; the **UI** agent (sonnet)
> writes the screen, its components, the shared-file edits and the e2e journey. Do not implement another agent's part.
>
> **Sources status (read first).** The user asked for advice "وفقًا لمصدر موثوق" (based on a trusted source). The
> design run could not open any source page, so the registry first shipped empty. A **verification pass on 2026-12-09**
> opened the pages and copied each quote verbatim, and a pass on 2026-12-10 added Dar al-Ifta fatwas 8848 (personal
> jewelry) and 6851 (a trader who holds goods waiting for the price to rise), which name who holds each view, then
> fatwa 8087 and a second claim on 8848 for the gold nisab of 85 g of 21K gold: `SOURCES` now holds **37 sources** and
> `CLAIMS` **48 claims** (FINRA, Vanguard, Egypt's الهيئة العامة للرقابة المالية, Saudi Arabia's هيئة السوق المالية and
> وزارة المالية, AAOIFI Shari'ah Standards 17, 21 and 35, IIFA resolutions 28, 63, 84, 121 and 178, nine Dar al-Ifta
> fatwas, and the MSCI Islamic index methodology). Five claims failed and stay out (15.1
> queue). Guide tips (15.2) and advice items (`ADVICE_CLAIMS` in
> `src/core/adviceSources.js`) now cite claims; an item is `provenance: 'source'` only when the quotes support all of it.
> Mizan's own thresholds (rebalance band, concentration limits, horizons, review months, model portfolios) stay Mizan
> defaults, because no opened source gives them. Some advice still has no source, and `SOURCES_PENDING_NOTE` says so.

### 15.0 Principles (all §15 code and copy)
- **Provenance on every item.** Each advice item, guide tip, policy section and calculation result carries
  `provenance` ∈ `'source'|'data'|'mizan_default'|'mizan_rule'|'mizan_guidance'`, `sourceIds: string[]` and `claimIds: string[]`
  (verified ids only, from `CLAIMS` in 15.1; `[]` when no verified claim backs the item), and, where relevant,
  `defaultsUsed` (keys of `INVEST_DEFAULTS`) and
  `settingsUsed` (keys of `settings`). Meaning, and the UI chip text (`PROVENANCE_LABELS`, 15.2):
  - `source`: backed by verified claims whose quotes support all of it, shown with the source name and a link (advice
    items get their claims from `ADVICE_CLAIMS` in `src/core/adviceSources.js`, which maps every advice rule except
    `exit-noncompliant`; that rule cites per asset class from `EXIT_CLAIMS_BY_CLASS`, see 15.3.4).
  - `data`: a number calculated from the user's records. Chip "محسوبة من بياناتك".
  - `mizan_default`: a threshold or limit Mizan picked (`INVEST_DEFAULTS`, `HORIZONS`, model portfolios, or a setting's
    default value). Chip "افتراض من ميزان".
  - `mizan_rule`: one of the Sharia rules Mizan follows (§11). Chip "من قواعد ميزان الشرعية", linking to the learn screen.
  - `mizan_guidance`: general good practice with no number. Chip "نصيحة عامة من ميزان".
- **Only verified sources are named.** A source appears only if it is in `SOURCES` (15.1). New §15 code and copy must
  never name an outside body as the authority for a number, a ruling or a fact unless `SOURCES` holds a source from that
  publisher. "Outside body" means a standards body, fiqh academy, fatwa authority, regulator, central bank, ministry,
  exchange, index provider or firm. The tests check this with one shared helper. The domain agent creates it first
  (15.7, step 1), and every §15 test imports it:
  ```js
  // tests/unit/_investTerms.js: a helper, not a test (its name does not end in .test.js; "_" as in _helpers.js)
  export const UNVERIFIED_TERMS = Object.freeze([
    /AAOIFI/i, /أيوف[يى]/, /هيئة المحاسبة والمراجعة/, /IIFA/, /\bOIC\b/, /مجمع الفقه/, /Dar al-Ifta/i, /دار الإفتاء/,
    /الأزهر/, /مجمع البحوث/, /كبار العلماء/, /\bSEC\b/, /investor\.gov/i, /FINRA/i, /Vanguard/i, /Bogleheads/i,
    /\bFRA\b/, /الرقابة المالية/, /\bCMA\b/, /هيئة السوق المالية/, /\bSAMA\b/, /\bCBE\b/, /البنك المركزي/, /وزارة المالية/,
    /EGX/i, /البورصة المصرية/, /Tadawul/i, /MSCI/, /S&P/, /Dow Jones/i, /FTSE/, /\bSah\b/i, /«صح»/,
    /صكوك\s*«?صح(?![\u0621-\u064A])/,
  ]);
  export const findUnverifiedTerms = (text) => UNVERIFIED_TERMS.filter((re) => re.test(String(text ?? '')));
  // "مضمون" (guaranteed) is allowed only right after "مش " or "غير ", or inside «…» (a quoted phrase to beware of).
  export const hasUnnegatedGuarantee = (text) =>
    /(?<!(?:مش|غير) )مضمون/.test(String(text ?? '').replace(/«[^»]*»/g, ''));
  ```
  - Bare "صح" is deliberately not listed, because it is part of common words (صحيح, صحة). Write "الجهة الرقابية في
    بلدك", not "الرقابة المالية". A test may skip an entry only when it matches the `publisher` or `name` of a source in
    `SOURCES`. Names the user typed (holdings, goals) are data and are not checked.
  - `constants.js` used to hold unverified citations in `ASSET_CLASSES[c].desc`, `examples` and `conditions` and in
    `PROHIBITED_INSTRUMENTS[i].reason` and `alternative`. Those fields, `SHARIA_DISCLAIMER` and `EGYPT_IFTA_NOTE` were
    rewritten in the second round: a body, standard, resolution or fatwa number is named there only where a verified claim
    backs it, and each such condition or instrument links its claims (`conditionClaimIds` and `conditionSourceIds`,
    aligned with `conditions`, and `claimIds` and `sourceIds` on each prohibited instrument; see "Constants citations"
    in 15.2). A test checks that a field names only bodies it cites and cites only where it names a body. Even so, §15
    advice, policy, guide and summary text keeps to `ASSET_CLASSES[c].label` and `short`,
    `PROHIBITED_INSTRUMENTS[i].name`, and `RISK_PROFILES[p].label` and `desc`, and never copies the longer fields.

  Rules from the checks (the 2026-12-09 pass verified some of them; its caveats stay binding):
  - Stock screen: AAOIFI SS 21 (claim `sharia:aaoifi-ss21-screening-thresholds`) exempts a company whose interest-based
    debt "does not exceed" 30% of its market capitalization, whose interest-bearing deposits do not exceed 30%, and whose
    prohibited income does not exceed 5% of its total income. Copy may attribute these numbers to SS 21 only when it
    cites that claim: a value equal to the limit passes, and the denominator is market capitalization. Where the
    thresholds are explained, also say that IIFA Resolution 63's text starts from the same prohibition and sets no
    tolerance (the stricter view; its footnote [2] points to resolutions 77 (8/8) and 87 (9/4), which were not
    reviewed), that Dar al-Ifta fatwa 3397 sets no ratios, and that MSCI uses other denominators. The screen tool's
    values stay Mizan defaults (`INVEST_DEFAULTS.screen`, provenance `mizan_default`), editable in the tool. The English
    text was verified; the Arabic original was not reachable.
  - The 10% single-company limit is a Mizan default. FINRA only reports that "some experts recommend" no more than 10%
    in a single stock and says no single percentage suits all investors (`portfolio:finra-single-stock-10pct`). Never
    call 10% a FINRA rule.
  - The emergency fund uses `settings.emergencyMonths` (default 6). FINRA calls three to six months of savings "a good
    goal" (`portfolio:finra-emergency-fund-months`). Mention that range only in copy that cites the claim, next to
    Mizan's setting and how to change it. Never reproduce FINRA's interest-bearing account wording: give the principle
    only (liquid, no investment risk).
  - Never state a position of Dar al-Ifta (or any body) on bank certificates or bank interest: no such page was verified.
    Do not describe the scholars' positions either; say only that there is a known difference of opinion.
  - Sah (Saudi savings sukuk): say only what the Ministry of Finance pages say (`local:sah-launch-gov-savings-sukuk`,
    `local:sah-ijara-structure-2025`): a Sharia-compliant savings product for individuals, issued monthly in riyals by an
    announced calendar, available through the digital channels of several financial institutions, and in the ijara
    form from the March 2025 round. Describe these as dated announcements (the 2024 launch; the ijara form from the
    March 2025 round, announced in February 2025), and tell the user to check that issues continue. Never give a rate,
    term, minimum, maximum or eligibility rule. Say instead that the return can change from one issue to the next.
  - Never say that sovereign sukuk are available to Egyptian retail investors (no page verified).
  - EGX33 is not mentioned (its check failed). An index methodology (MSCI) may be cited only as an index methodology,
    never as a fatwa. A regulator's warning stays a warning, and a provider's view (Vanguard) stays a provider's view.
  - The rebalance band is a Mizan default. No opened source gives a band for individual investors: FINRA gives no band
    and suggests a yearly review, and Vanguard's threshold research is about target-date funds that are monitored daily,
    and its result is for a 60/40 portfolio. Never attribute the band to either.
  - No opened page requires a *written* investment plan. The policy card is Mizan's aid. Cite
    `portfolio:finra-vanguard-written-plan` only for goals, allocation, costs and discipline. The id is historical: its
    only source is Vanguard, and start-investing cites it as context only.
  - FINRA's interest examples (a credit-card rate, interest-bearing accounts) are never shown.
  - Dar al-Ifta fatwas that differ from §11 are reported neutrally next to the rule Mizan keeps: fatwa 5075 (the
    margin-financing contract described in its question), 820, 4001 and 5018 (wrought gold on deferred payment or
    bought online), and 6851 (2021; a trader who holds goods waiting for the price to rise owes zakat only after the
    sale, for one year: the Maliki view, which the fatwa chooses; reported in the zakat note on real estate bought for
    trade). Copy names the view Mizan applies and why, and tells the user to ask a scholar they trust. Fatwa 6851
    answers a question on shares bought and held for a rise, while the same body's later fatwa 8767 (2025) zakats a
    share bought to be sold when its price rises as trade goods at market value at the end of the hawl. The trade
    real-estate note states both fatwas (`ZAKAT_TRADE_GOODS_CLAIMS` cites both) and gives the agreement with 8767 as the
    reason for the yearly rule Mizan keeps; Mizan's note on shares cites 8767 and not 6851.
  - The gold nisab: 85 g of 21K gold is Dar al-Ifta's figure (`ZAKAT_NISAB_CLAIMS`, fatwas 8087 and 8848), and the copy
    names Dar al-Ifta only beside it, with its links: the 21K option and its links in settings and onboarding, the zakat
    screen's nisab line and method line, the learn screen's nisab paragraph (its references line names 8087 and 8848),
    and the 21K note in the assistant's `getZakatDetails` result (`nisab.goldKarats`, whose sources it lists whatever
    the setting); `SHARIA_DISCLAIMER` names the figure as Mizan's default («ويأخذ افتراضيًا»), with its two fatwa
    numbers and without links, as it names the AAOIFI standards and IIFA resolutions. Reading "unworked" as the price
    without workmanship and pricing the 21K gram from the 24K one are Mizan's: the nisab line, the method line and the
    learn screen's nisab paragraph state only the figure, whatever price it is valued from, and a first-person note (the
    nisab card's, and one under the learn paragraph) says the 21K gram was priced from the 24K one. 85 g of 24K (pure)
    gold is offered as an option no verified page states: the copy says only that scholars differ on the karat and names
    no one.
  - Schools of law and the majority (الحنفية، المالكية، الشافعية، الحنابلة، جمهور الفقهاء) are named only in a text that
    cites a verified claim whose quote names them, and only as the quote does: today the personal-jewelry notes and the
    learn screen's jewelry paragraph (fatwa 8848) and the trade real-estate note (fatwa 6851, which also cites 8767).
    The assistant names one only for jewelry zakat, as the jewelry notes in its `getZakatDetails` result state them,
    with the url of the source listed there. Where no verified page names who holds a view (the continuity of the
    hawl, zakat al-fitr), the copy gives the views without their holders, or says only that scholars differ, and labels
    Mizan's choice as Mizan's.
  - IIFA 63 forbids currency trades with deferred delivery and allows spot trades under the known sarf conditions;
    currency rules cite 63, because IIFA 84 covers gold and silver.
  - Purification: SS 21 3/4/6/4 computes the prohibited income per share times the shares held at the end of the
    financial period, distributed or not. Mizan's calculator (dividends times a ratio) is a simpler method and is
    labelled as such. SS 21 says nothing on capital gains, so `purifyCapitalGains` stays optional. Copy states no
    scholars' positions on capital gains (none verified).
  - Zakat on shares: AAOIFI SS 35 4/2/4 and IIFA 121 (zakatable assets per share) differ from Dar al-Ifta fatwa 8767
    (profit only, for a non-commercial company's shares not bought for trade; a commercial company's shares at market
    value). State both, each with its condition (a footnote on the Academy's page for 28 names a resolution
    120 (13/3) on the same subject; the verified page is numbered 121). `ZAKAT_SHARES_CLAIMS` (zakat.js) carries the four
    claims; IIFA 28 (4/3) backs the 0% for a company or fund that pays the zakat itself.
- **Sharia (§11 applies in full).** Never recommend a non-compliant class (only compliant classes, as in
  `targetAllocation`). Returns are always "متوقع" (expected) and never "مضمون" (guaranteed). Advice is never a fatwa, and
  where verified sources differ, both views are stated fairly; where no verified page states the views, copy says only
  that scholars differ. Never recommend a specific company, fund, bank or product. Explain the method and let the user
  apply it.
- **Money and purity.** Domain amounts are integer minor units in the **base currency**: read `valueBase ?? value` and
  convert stocks at `asOf` (§13). Exception: purification amounts stay in the currency they were earned in (§13.4).
  Percentages are plain numbers. Domain code is pure, takes an explicit `asOf` and never calls `Date`. Amounts in Arabic
  text come from `formatMoney` and `formatNumber` with `settings.digits`. Tests compare with `includes(...)` because
  `formatMoney` wraps numbers in bidi isolate marks.
- **Extend, do not duplicate.** Reuse these as they are: `targetAllocation`, `computePortfolio` (drift, `needsRebalance`,
  `noncompliant`, `review`), `distributeLongTerm`, `buildAllocationPlan` (manual mode), `computeLiquidity`,
  `computeGoals`, `cashflowSeries`, `scoreRisk`, `computePurification`, `computeZakat`, `computeDebts`, the risk
  questionnaire and `customAllocation` editor in settings, the plan screen's execution flow, and `RISK_PROFILES`,
  `HORIZONS`, `EMERGENCY_ALLOCATION`, `PROHIBITED_INSTRUMENTS` and `settings.purifyCapitalGains`. Do not create a second
  risk quiz, a second allocation editor or a second idle-money planner.

### 15.1 Sources registry: `src/core/sources.js` (domain agent creates; filled only by a verification pass)
```js
export const SOURCE_KINDS = { sharia: { label: 'جهة شرعية' }, regulator: { label: 'جهة رقابية' },
  research: { label: 'أبحاث ودراسات' }, provider: { label: 'مقدّم خدمة' } };
export const SOURCES = Object.freeze([...]);   // 37 sources, from the verification passes of 2026-12-09 and 2026-12-10
export const CLAIMS = Object.freeze([...]);    // 48 claims (15.2 lists them by tip and rule)
// Source: { id, name (Arabic), publisher, title, number: string|null, year: number|null, url (https://…),
//           kind (SOURCE_KINDS key), lang: 'ar'|'en', checkedAt (ISO date) }
// Claim:  { id, sourceId, summary (Arabic, what Mizan takes from it), quote (verbatim from the opened page),
//           locator (section/page/paragraph or null), checkedAt (ISO date) }
export function sourceById(id) → Source|null
export function sourcesFor(ids) → Source[]          // unique, in the order given, unknown ids dropped
export function claimById(id) → Claim|null
export function sourceIdsForClaims(claimIds) → string[]   // unique sourceIds of the known claims, in order
export function validateRegistry(sources = SOURCES, claims = CLAIMS) → string[]   // error messages, [] when valid
```
- **Admission rule.** A source enters `SOURCES` only together with at least one claim whose `quote` was copied from the
  page as opened on `checkedAt`. Never from memory, never from a search snippet, never a guessed URL, number or year.
  Ids match `/^[a-z0-9]+(?:[:-][a-z0-9]+)*$/` and stay stable once published. Claim ids keep the ids used in the
  verification queue below (for example `portfolio:sec-diversify`).
- `validateRegistry` reports: duplicate ids; bad id format; unknown `kind`; `url` not starting with `https://`; empty
  `name`, `publisher`, `title` or `quote`; `year` not an integer from 1900 to 2100 (null allowed); invalid `checkedAt`;
  a claim whose `sourceId` is unknown; a source with no claim.
- **Tests** (`tests/unit/sources.test.js`): `validateRegistry()` is `[]` for the shipped registry. A hand-made registry
  with one source and no claim returns exactly one error. A bad URL (`http://…`) and a duplicate id are each reported.
  `sourcesFor(['nope'])` is `[]` and `sourceIdsForClaims(['nope'])` is `[]`. `SOURCES` and `CLAIMS` are frozen.
- **Verification queue.** This list lives here and in the design scratchpad only, never in code. The pass of
  2026-12-09 verified 44 claims (15.2 lists them). Every claim id of the earlier queue was replaced by a verified claim
  with its own id, except the rows below, which still failed. Re-run a check when its page can be read. A second check
  the same day re-read every claim against its page: it lengthened eleven quotes (footnotes, and the clauses a summary
  relied on), dropped one fragment no summary needed, narrowed several summaries and tips, and changed no id; the
  rows on IIFA 77 and 87, on credit cards and on scholars' positions come from it. The pass of 2026-12-10 looked for
  pages that name who holds which view in the zakat texts: it verified 2 claims (Dar al-Ifta fatwas 8848 and 6851)
  and added the last row. A recheck the same day copied four fragments of the 6851 quote again from the page text,
  which writes the shadda before the vowel mark (the earlier copy had them in the other order), and changed no id. A
  later pass the same day verified 2 claims on the gold nisab, their quotes sliced from the page text:
  `sharia:ifta-8087-gold-nisab-21` (fatwa 8087, added as a source: the nisab in practice is what equals 85 g of
  unworked 21K gold) and `sharia:ifta-8848-gold-nisab-21-or-equivalent` (fatwa 8848: 85 g of 21K or what equals it in
  the other karats).

| claim (failed or not reached) | would back | why it failed |
|---|---|---|
| `local:egx33-shariah-index` (dropped) | `egypt-options` (as an index, never a fatwa) | www.egx.com.eg: empty reply on every URL form |
| `local:sah-ndmc-minimum-maximum-unread` (dropped) | `saudi-options` (minimum, maximum, term, eligibility) | sukuk.ndmc.gov.sa refused (403); the Ministry of Finance releases do not give them |
| `sharia:aaoifi-ss57-gold-spot`, `sharia:aaoifi-ss57-allocated-gold-funds` (dropped) | `sharia-prohibited` (gold), gold funds and gold certificates | aaoifi.com: both SS 57 PDFs return 404 |
| `sharia:aaoifi-ss40-mudarabah-losses-expected-return` (dropped) | `build-expected` | PDF 404; the CIS page is members-only |
| `sharia:dar-alifta-bank-certificates`, `sharia:dar-alifta-suez-certificates-2874` (not reached) | `sharia-certificates` | no fatwa page on bank certificates was opened |
| SEC and investor.gov pages: asset allocation, rebalancing, fees, an investment plan (not reached) | `build-profile`, `manage-band`, `start-investing` | 403 on www.investor.gov and www.sec.gov |
| Vanguard "Rational rebalancing" (not reached) | `manage-band` | the PDF moved (404 page) |
| Egypt's sovereign sukuk law 138 of 2021, CBE pages, SAMA consumer pages, an S&P Islamic index methodology (not reached) | `egypt-options`, `saudi-options`, `sharia-stocks` | no readable page; request rejected; empty reply; 403 |
| AAOIFI SS 13 (mudarabah) and the Arabic originals of SS 17, 21, 35 (not reached) | `build-expected`, `sharia-stocks` | 404; members-only |
| IIFA resolutions 77 (8/8) and 87 (9/4) (not reached) | `sharia-stocks` (whether the academy later tolerated small ratios) | resolution 63's footnote [2] points to them; the academy site search found no page for either |
| IIFA resolution on credit cards (not reached) | `PROHIBITED_INSTRUMENTS` credit-card reason | resolution 63 deferred the question and its footnote [3] points to 96 (10/4); no page opened, so no number is cited |
| Scholars' positions on purifying capital gains, and on bank certificates (not reached) | `sharia-purify`, `sharia-certificates`, the purification hints | no verified page states them; the copy names no position |
| Who holds which view on the continuity of the hawl when the wealth falls below the nisab during it (not reached, 2026-12-10) | the running-hawl `below_nisab` message (§6.2) and the learn screen's hawl paragraph | no Dar al-Ifta fatwa page found that names the holders (fatwas 2140, 8087 and 8115 on the conditions and nisab of zakat, and 4084 and 7503 on paying it early, were opened; none says who holds which view on this question); www.islamweb.net and www.aliftaa.jo were refused (403); the AAOIFI SS 35 PDF answered 404 at the time (a re-check on 2026-12-10 found it, and SS 17, served again; SS 35 has not been searched for this question since); the IIFA site search found no resolution on it. The copy gives both views without naming who holds them and says which one Mizan applies |

  When a claim is verified, the content agent adds the source and the claim, sets the tip's `claimIds` (its
  `sourceIds` always equal `sourceIdsForClaims(claimIds)`), and switches its `provenance` to `'source'` only if the
  quotes support the whole tip. A claim's caveats stay binding after verification (15.0).
- **Re-verifying.** Compare each quote fragment (split at " … ") with the page text after NFC, collapsed whitespace
  and plain quote marks and dashes. aaoifi.com PDFs have answered 404 to a plain client: treat such a page
  as unreachable and say so; never change the User-Agent or otherwise get around a refusal. The Vanguard PDFs are two-column: read the non-layout `pdftotext` output, because some quoted sentences
  are contiguous only there. Build Arabic quotes from the page text itself, never by retyping, because the order of
  diacritics must match. A summary or tip that leans on a footnote or a later clause gets that text into the quote
  too.

### 15.2 Guidance content: `src/core/investGuide.js` (content agent)
```js
export const PROVENANCE_LABELS = { source: 'المصدر', data: 'محسوبة من بياناتك', mizan_default: 'افتراض من ميزان',
  mizan_rule: 'من قواعد ميزان الشرعية', mizan_guidance: 'نصيحة عامة من ميزان' };
export const SOURCES_PENDING_NOTE = '…';  // shown with the sources: some advice is sourced, the rest is labelled
export const ADVICE_DISCLAIMER = '…';     // appended to the policy text, the summary and the advice screen
export const INVEST_GUIDE = [ { id, title, icon, intro, tips: [Tip] } ];   // frozen, deeply
// Tip: { id, title, body, provenance, claimIds, sourceIds (= sourceIdsForClaims(claimIds)), defaultsUsed?: string[],
//        settingsUsed?: string[], action?: { label, route, params? } }
export function renderGuideText(text, settings) → string   // fills {placeholders}; all numbers per settings.digits
export function findTip(id) → { section, tip } | null
```
- **Mizan's numbers are placeholders.** `renderGuideText` fills them from `INVEST_DEFAULTS`, `HORIZONS` and
  `settings`, so the copy and the code can never disagree: `{emergencyMonths}`, `{savingsTargetPct}` and
  `{inflationPct}` (settings), `{minActionAmount}` (settings, as money in the base currency), `{shortHorizonMonths}`
  and `{mediumHorizonMonths}` (`HORIZONS.short.maxMonths` = 12, `HORIZONS.medium.maxMonths` = 36),
  `{rebalanceBandPct}`, `{singleHoldingMaxPct}`, `{volatileClassMaxPct}`, `{screenDebtPct}`, `{screenDepositsPct}`,
  `{screenIncomePct}` and `{reviewEveryMonths}`. An unknown placeholder is left as is, and a test catches it. A tip
  that uses a settings or defaults placeholder lists its key in `settingsUsed` or `defaultsUsed`.
- **A source's numbers.** A digit written in the copy is a source's number. It may appear only in a tip that cites the
  claim whose quote contains it: `build-costs` (1, 20, 100,000, 4 and 28,000, `portfolio:finra-fees-compound`),
  `manage-band` (60 and 40, `portfolio:vanguard-threshold-vs-calendar`), `manage-concentration` (10), `sharia-stocks`
  (30 and 5) and `saudi-options` (2024 and 2025). `renderGuideText` writes these in Arabic-Indic digits too when
  `settings.digits` is `'arab'`. Where a source's number differs from Mizan's default, the tip gives both and says how
  to change Mizan's (`before-emergency`: FINRA's three to six months next to `{emergencyMonths}` and the liquidity
  settings).
- **Provenance and citations.** Any tip may cite verified claims (`claimIds`); the UI shows their sources as links
  under the tip. `provenance` is `'source'` only when the cited quotes support the whole tip: today
  `build-diversify`, `build-costs`, `build-licensed`, `protect-guaranteed` and `protect-understand`. Every other
  citing tip keeps the provenance of its Mizan part (a default, a rule or guidance) and uses the claims as references.
  A tip names an outside body only when it cites a source of that body, and it names the body as what it is (a
  regulator's warning, a provider's research, an index methodology), never as a fatwa. Where Sharia sources differ, the
  tip states each view fairly, says which one Mizan applies and why (§11), and tells the user to ask a scholar they
  trust. A view is stated only from a verified page: where none was verified (bank certificates, purifying capital
  gains) the tip says only that scholars differ, gives Mizan's rule and its reason, and names no position. A fatwa is
  scoped to the case in its question. A government programme is described only from its verified pages, as dated
  announcements, with no rate, and the user is told to check that it still runs.
- **Sections and tips** (ids are fixed because advice actions and tests refer to them). The copy lives in
  `investGuide.js`; each gist says what the tip conveys, and the last column lists the verified claims it cites.

| section (`id`: title) | tip id | gist | provenance, placeholders | claims |
|---|---|---|---|---|
| `before`: قبل ما تستثمر | `before-liquidity` | keep enough for expenses until next payday plus near obligations; Mizan computes it | mizan_default | – |
|  | `before-emergency` | emergency fund of `{emergencyMonths}` months in liquid low-risk places before long-term investing; FINRA's three to six months next to Mizan's setting and where to change it | mizan_default, settingsUsed emergencyMonths | `portfolio:finra-emergency-fund-months`, `portfolio:finra-emergency-fund-liquid` |
|  | `before-interest-debt` | an interest-bearing debt is riba and its cost is certain, while returns are only expected: Mizan puts paying it first; FINRA: paying high-interest debt is one of the best steps (no strict order claimed) | mizan_rule | `portfolio:finra-high-cost-debt-first` |
|  | `before-soon-money` | money needed within `{shortHorizonMonths}` months stays out of assets whose price moves, and within `{mediumHorizonMonths}` months out of stocks and businesses; the horizons are Mizan's, FINRA gives no numbers | mizan_default, defaultsUsed soonMoneyMaxRisk | `portfolio:finra-horizon-more-risk` |
|  | `before-zakat-purify` | pay zakat that is due and set purification aside before investing new money; SS 21: the prohibited part may not be used in any way | mizan_rule | `sharia:aaoifi-ss21-purification` |
|  | `before-risk-profile` | answer the risk questions so the target fits age, horizon and tolerance (action: settings, section investing) | mizan_guidance | `portfolio:finra-risk-tolerance-definition`, `portfolio:finra-allocation-horizon` |
| `build`: ابني محفظتك | `build-diversify` | spread money across several classes and several holdings, never all in one company (FINRA definitions of diversification and concentration risk) | source | `portfolio:finra-diversification-definition`, `portfolio:finra-concentration-risk-definition` |
|  | `build-profile` | the target comes from the profile or a custom allocation; model portfolios are Mizan's defaults, not a recommendation from any body | mizan_default | `portfolio:finra-allocation-horizon` |
|  | `build-costs` | FINRA: ask and compare what an investment costs to buy, hold and sell (commissions, yearly fund expenses); small fee differences compound (FINRA's dollar example); Vanguard: costs compound and are within your control | source | `portfolio:finra-fees-compound`, `portfolio:vanguard-cost-compounds` |
|  | `build-licensed` | deal only with licensed providers; in Egypt check the licence and the negative list of الهيئة العامة للرقابة المالية, in Saudi Arabia the list of هيئة السوق المالية; beware of imposters | source | `local:fra-verify-licence-negative-list`, `local:fra-negative-list-licensed-registry-2025`, `local:cma-deal-only-authorised`, `local:cma-unlicensed-social-media`, `portfolio:finra-check-registration` |
|  | `build-expected` | every return shown is expected, never guaranteed; in profit-and-loss contracts and sukuk you share the loss, and the manager guarantees only for misconduct; SS 17: the prospectus may not promise a fixed profit | mizan_rule | `sharia:iifa-178-sukuk`, `sharia:aaoifi-ss17-sukuk-vs-bonds` |
| `manage`: إدارة المحفظة | `manage-band` | Mizan suggests rebalancing beyond `{rebalanceBandPct}` points (a Mizan default); Vanguard's threshold research (daily-monitored funds, result for a 60/40 portfolio) and FINRA's yearly review as context | mizan_default, defaultsUsed rebalanceBandPct | `portfolio:vanguard-threshold-vs-calendar`, `portfolio:finra-rebalancing-annual-and-methods` |
|  | `manage-new-money` | rebalance with new money first; sell only if you agree, and only back to the target; FINRA lists new money to lagging classes as a method | mizan_default | `portfolio:finra-rebalancing-annual-and-methods` |
|  | `manage-monthly` | invest a fixed amount every month (`{savingsTargetPct}`% of income when there is no history); FINRA: equal amounts at regular intervals take some emotion out, and the lower-return drawback does not apply to money invested as it is earned; Vanguard: a lump sum beat cost averaging about two-thirds of the time on global data (no Egypt or Saudi analysis) and investors gain by not delaying; not a promise | mizan_guidance, settingsUsed savingsTargetPct | `portfolio:finra-dca-regular-investing`, `portfolio:vanguard-lump-sum-vs-dca` |
|  | `manage-concentration` | Mizan warns above `{singleHoldingMaxPct}`% in one company and `{volatileClassMaxPct}`% in one volatile class (defaults, not rules); FINRA quotes "some experts" at 10% and says no single figure suits everyone | mizan_default, defaultsUsed singleHoldingMaxPct, defaultsUsed volatileClassMaxPct | `portfolio:finra-concentration-risk-definition`, `portfolio:finra-single-stock-10pct` |
|  | `manage-review` | review once every `{reviewEveryMonths}` months (good moment: the zakat date) and whenever you add money; no impulsive decisions in volatile markets | mizan_default, defaultsUsed reviewEveryMonths | `portfolio:finra-rebalancing-annual-and-methods`, `portfolio:finra-stay-the-course-volatility` |
| `sharia`: الضوابط الشرعية | `sharia-no-riba` | no interest-bearing deposits, certificates, bonds, bills or loans; SS 21 and IIFA 178 forbid issuing and trading interest-bearing bonds; the alternative is investment sukuk | mizan_rule | `sharia:aaoifi-ss21-bonds-prohibited`, `sharia:iifa-178-sukuk` |
|  | `sharia-prohibited` | no margin, short selling, options or futures; IIFA 84: possession in the session for gold; IIFA 63: no deferred-delivery currency trades; Mizan keeps gold and currency hand to hand; Dar al-Ifta's different view on the margin contract in fatwa 5075's question and on wrought gold, the view Mizan keeps and why (link: learn) | mizan_rule | `sharia:aaoifi-ss21-margin-short-sale-derivatives`, `sharia:iifa-63-default-prohibition-and-trading-bans`, `sharia:iifa-84-gold-possession`, `sharia:ifta-5075-margin`, `local:dar-alifta-gold-fatwa-820`, `sharia:ifta-4001-gold-installments`, `sharia:ifta-5018-gold-online` |
|  | `sharia-stocks` | screen on main activity and ratios; SS 21's 30/30/5 ("does not exceed", market-cap denominator); the tool starts at `{screenDebtPct}`/`{screenDepositsPct}`/`{screenIncomePct}`% and can be changed; IIFA 63 stricter (its text sets no ratios; its footnote points to two resolutions not reviewed), fatwa 3397 sets no ratios, MSCI is an index methodology | mizan_default, defaultsUsed screen | `sharia:aaoifi-ss21-screening-thresholds`, `sharia:iifa-63-default-prohibition-and-trading-bans`, `sharia:ifta-3397-bourse-shares`, `sharia:msci-islamic-screening-ratios` |
|  | `sharia-purify` | purify the impermissible share of dividends; SS 21's per-share method differs from Mizan's simpler one; SS 21 is silent on capital gains, so Mizan leaves them to a setting (no position named: none verified) | mizan_rule, settingsUsed purifyCapitalGains | `sharia:aaoifi-ss21-purification` |
|  | `sharia-certificates` | fixed-return bank certificates and deposits: a known difference of opinion among contemporary scholars; Mizan does not recommend them because it never recommends a return fixed in advance, and offers expected-return alternatives; ask a scholar you trust (no body and no position named: no page verified) | mizan_rule | – |
|  | `sharia-not-fatwa` | Mizan organizes and calculates; it is not a fatwa; personal cases go to a trusted scholar | mizan_rule | – |
| `protect`: احمِ نفسك | `protect-guaranteed` | be very careful with «عائد عالي مضمون» offers (FINRA red flags; the fraud pattern described by الهيئة العامة للرقابة المالية) | source | `portfolio:finra-fraud-red-flags`, `local:fra-fraud-pattern-small-profits` |
|  | `protect-understand` | do not put money in something you cannot explain simply: what it is, its risks, how it makes money; walk away from pressure | source | `portfolio:finra-fraud-red-flags` |
|  | `protect-records` | keep contracts and receipts and record every movement in Mizan | mizan_guidance | – |
| `egypt`: لو فلوسك بالجنيه | `egypt-options` | for liquidity: Islamic savings accounts and Sharia-compliant money-market funds; long term: compliant equity funds, sukuk funds, gold hand to hand; ask for the Sharia board and check the licence (no index, product or law named) | mizan_guidance | `local:fra-verify-licence-negative-list` |
|  | `egypt-inflation` | money left idle loses value with inflation; Mizan estimates it from your inflation setting | mizan_default, settingsUsed inflationPct | – |
| `saudi`: لو فلوسك بالريال | `saudi-options` | ask banks and providers for Sharia-compliant products and check the licence; Sah described only from the Ministry of Finance pages, as dated announcements (the 2024 launch, the February 2025 ijara change), with no rate; the return can change per issue, and the user checks that issues continue | mizan_guidance | `local:cma-deal-only-authorised`, `local:sah-launch-gov-savings-sukuk`, `local:sah-ijara-structure-2025` |
|  | `saudi-currency` | if you will spend the money in pounds later, the exchange rate is a risk too; Mizan shows both currencies (§13) | mizan_guidance | – |

- **Verified registry** (pass of 2026-12-09; quotes copied from the opened pages, `checkedAt` 2026-12-09; the three
  fatwas of the 2026-12-10 passes (8848, 6851, 8087) have `checkedAt` 2026-12-10). Claims that no tip or rule cites yet
  are there for the zakat, settings and learn screens: zakat on shares (`sharia:aaoifi-ss35-zakah-shares-funds`,
  `sharia:iifa-28-zakah-shares`, `sharia:iifa-121-zakah-income-shares`, `sharia:ifta-8767-zakah-shares`), personal
  jewelry (`sharia:ifta-8848-jewelry-zakat`: the jewelry option notes and items, the settings choice and the learn
  screen), real estate bought for trade (`sharia:ifta-6851-trade-goods-mutarabbis`: its zakat item note; §6.2, §11) and
  the gold nisab (`sharia:ifta-8087-gold-nisab-21`, `sharia:ifta-8848-gold-nisab-21-or-equivalent`, together
  `ZAKAT_NISAB_CLAIMS`: the karat 21 option, the zakat screen's nisab line and method card, the learn screen and the
  assistant's zakat details; §11).

| source id | publisher | no., year | claims | tips | advice rules |
|---|---|---|---|---|---|
| `finra-asset-allocation` | FINRA | – | `portfolio:finra-allocation-horizon`, `portfolio:finra-diversification-definition`, `portfolio:finra-rebalancing-annual-and-methods` | `before-risk-profile`, `build-profile`, `build-diversify`, `manage-band`, `manage-new-money`, `manage-review` | `risk-profile`, `rebalance`, `all-good` |
| `finra-risk-tolerance` | FINRA | 2024 | `portfolio:finra-risk-tolerance-definition`, `portfolio:finra-horizon-more-risk` | `before-risk-profile`, `before-soon-money` | `risk-profile`, `soon-money` |
| `finra-concentration-risk` | FINRA | 2022 | `portfolio:finra-concentration-risk-definition` | `build-diversify`, `manage-concentration` | `concentration` |
| `finra-company-stock` | FINRA | 2023 | `portfolio:finra-single-stock-10pct` | `manage-concentration` | `concentration` (an item about one stock only, `SINGLE_STOCK_CLAIMS`) |
| `finra-financial-hardship` | FINRA | 2024 | `portfolio:finra-emergency-fund-months`, `portfolio:finra-emergency-fund-liquid` | `before-emergency` | `emergency-first`, `soon-money` |
| `finra-financial-foundations` | FINRA | – | `portfolio:finra-high-cost-debt-first` | `before-interest-debt` | `interest-debt`, `confirm-debt-kind` |
| `finra-fees` | FINRA | – | `portfolio:finra-fees-compound` | `build-costs` | – |
| `finra-dollar-cost-averaging` | FINRA | 2026 | `portfolio:finra-dca-regular-investing` | `manage-monthly` | `contribution`, `start-investing` |
| `finra-turbulent-markets` | FINRA | 2024 | `portfolio:finra-stay-the-course-volatility` | `manage-review` | – |
| `finra-red-flags` | FINRA | – | `portfolio:finra-fraud-red-flags`, `portfolio:finra-check-registration` | `protect-guaranteed`, `protect-understand`, `build-licensed` | – |
| `vanguard-rebalancing-edge` | Vanguard | 2024 | `portfolio:vanguard-threshold-vs-calendar` | `manage-band` | – |
| `vanguard-principles` | Vanguard | – | `portfolio:vanguard-cost-compounds`, `portfolio:finra-vanguard-written-plan` (published id kept; Vanguard is its only source) | `build-costs` | `start-investing` |
| `vanguard-cost-averaging` | Vanguard | 2023 | `portfolio:vanguard-lump-sum-vs-dca` | `manage-monthly` | `idle-money` |
| `mof-sah-launch` | وزارة المالية السعودية | 2024 | `local:sah-launch-gov-savings-sukuk` | `saudi-options` | – |
| `mof-sah-ijara` | وزارة المالية السعودية | 2025 | `local:sah-ijara-structure-2025` | `saudi-options` | – |
| `cma-authorised-persons` | هيئة السوق المالية | 2011 | `local:cma-deal-only-authorised` | `build-licensed`, `saudi-options` | – |
| `cma-unauthorised-persons` | هيئة السوق المالية | 2015 | `local:cma-unlicensed-social-media` | `build-licensed` | – |
| `fra-warning-2026` | الهيئة العامة للرقابة المالية | 2026 | `local:fra-verify-licence-negative-list`, `local:fra-fraud-pattern-small-profits` | `build-licensed`, `egypt-options`, `protect-guaranteed` | – |
| `fra-warning-2025` | الهيئة العامة للرقابة المالية | 2025 | `local:fra-negative-list-licensed-registry-2025` | `build-licensed` | – |
| `ifta-fatwa-820` | دار الإفتاء المصرية | 820, 2007 | `local:dar-alifta-gold-fatwa-820` | `sharia-prohibited` | – |
| `ifta-fatwa-3397` | دار الإفتاء المصرية | 3397, 2008 | `sharia:ifta-3397-bourse-shares` | `sharia-stocks` | screen results (context only, no ratios) |
| `ifta-fatwa-4001` | دار الإفتاء المصرية | 4001, 2017 | `sharia:ifta-4001-gold-installments` | `sharia-prohibited` | – |
| `ifta-fatwa-5018` | دار الإفتاء المصرية | 5018, 2020 | `sharia:ifta-5018-gold-online` | `sharia-prohibited` | – |
| `ifta-fatwa-5075` | دار الإفتاء المصرية | 5075, 2019 | `sharia:ifta-5075-margin` | `sharia-prohibited` | – |
| `ifta-fatwa-8767` | دار الإفتاء المصرية | 8767, 2025 | `sharia:ifta-8767-zakah-shares` | – | – |
| `ifta-fatwa-8848` | دار الإفتاء المصرية | 8848, 2025 | `sharia:ifta-8848-jewelry-zakat`, `sharia:ifta-8848-gold-nisab-21-or-equivalent` | – | – |
| `ifta-fatwa-6851` | دار الإفتاء المصرية | 6851, 2021 | `sharia:ifta-6851-trade-goods-mutarabbis` | – | – |
| `ifta-fatwa-8087` | دار الإفتاء المصرية | 8087, 2023 | `sharia:ifta-8087-gold-nisab-21` | – | – |
| `aaoifi-ss21` | AAOIFI | 21, 2004 | `sharia:aaoifi-ss21-screening-thresholds`, `sharia:aaoifi-ss21-purification`, `sharia:aaoifi-ss21-margin-short-sale-derivatives`, `sharia:aaoifi-ss21-bonds-prohibited` | `sharia-stocks`, `before-zakat-purify`, `sharia-purify`, `sharia-prohibited`, `sharia-no-riba` | `exit-noncompliant` (stocks and equity funds: screening thresholds; sukuk and money-market: bonds prohibited), `review-holdings`, `purify-first`, `screen-stocks`, and the policy `zakat` section (purification) |
| `aaoifi-ss17` | AAOIFI | 17, 2003 | `sharia:aaoifi-ss17-sukuk-vs-bonds` | `build-expected` | – |
| `aaoifi-ss35` | AAOIFI | 35, 2008 | `sharia:aaoifi-ss35-zakah-shares-funds` | – | – |
| `iifa-63` | مجمع الفقه الإسلامي الدولي | 63 (7/1), 1992 | `sharia:iifa-63-default-prohibition-and-trading-bans` | `sharia-prohibited`, `sharia-stocks` | screen results (context only, no ratios) |
| `iifa-28` | مجمع الفقه الإسلامي الدولي | 28 (4/3), 1988 | `sharia:iifa-28-zakah-shares` | – | – |
| `iifa-121` | مجمع الفقه الإسلامي الدولي | 121 (13/3), 2001 | `sharia:iifa-121-zakah-income-shares` | – | – |
| `iifa-84` | مجمع الفقه الإسلامي الدولي | 84 (9/1), 1995 | `sharia:iifa-84-gold-possession` | `sharia-prohibited` | `exit-noncompliant` (gold, silver) |
| `iifa-178` | مجمع الفقه الإسلامي الدولي | 178 (19/4), 2009 | `sharia:iifa-178-sukuk` | `build-expected`, `sharia-no-riba` | `exit-noncompliant` (sukuk) |
| `msci-islamic-indexes` | MSCI | 2025 | `sharia:msci-islamic-screening-ratios` | `sharia-stocks` | – |

- **Constants citations** (`src/core/constants.js`, imports `sourceIdsForClaims` from `sources.js`; no cycle, because
  `sources.js` imports only `dates.js`). Each `ASSET_CLASSES[c]` has `conditionClaimIds` and `conditionSourceIds`, arrays
  aligned with `conditions` (one list per condition, frozen, `[]` when a condition names no body), and each
  `PROHIBITED_INSTRUMENTS[i]` has `claimIds` and `sourceIds`. Conditions are counted from 1 and instruments from 0 (their
  index in the array). The links are:
  - `aaoifi-ss17` (`sharia:aaoifi-ss17-sukuk-vs-bonds`, quote extended with clauses 5/2/13 to 5/2/16): sukuk condition 3.
  - `aaoifi-ss21`: stock conditions 5 and 6; prohibited [4] and [6].
  - `iifa-63`: stock conditions 5 and 6; prohibited [4], [6] and [7].
  - `iifa-84`: gold conditions 1 and 3; prohibited [7].
  - `ifta-fatwa-3397`: stock condition 5.
  - `ifta-fatwa-5075`: stock condition 6; prohibited [4].
  - `ifta-fatwa-820`, `ifta-fatwa-4001` and `ifta-fatwa-5018`: gold condition 1; prohibited [7].
  The learn screen, the holding form and the plan screen may render them with `sourceLinks`. A test (`sources.test.js`)
  checks alignment, freezing, that every claim is verified, that a field names only bodies it cites and cites only where
  it names a body, and that every standard, resolution or fatwa number in `SHARIA_DISCLAIMER` exists in the registry.
- **Tone.** Short Egyptian Arabic that is friendly and humble ("الأحسن…", "فكّر…", "ميزان بيقترح…"); never "يجب شرعًا".
  Returns: "متوقع". Each tip is two to four sentences. No emojis in the guide copy.
- `SOURCES_PENDING_NOTE`: "مش كل النصايح ليها مصدر لسه. اللي عليها «المصدر» مربوطة بنص منقول حرفيًا من صفحة الجهة نفسها، وتقدر تفتح
  الرابط وتتأكد بنفسك. والباقي يا إما محسوب من بياناتك، يا إما افتراض أو قاعدة من ميزان، ومكتوب جنبه ده. وده كله
  مش فتوى ولا استشارة مالية مرخّصة."
- `ADVICE_DISCLAIMER`: "ميزان أداة تنظيم وحساب، مش جهة فتوى ولا مستشار مالي مرخّص. العوائد متوقعة ومش مضمونة، والقرار في الآخر قرارك.
  في حالتك الخاصة اسأل عالم تثق فيه."
- **Tests** (`tests/unit/investGuide.test.js`):
  - Section ids are exactly `before, build, manage, sharia, protect, egypt, saudi`, in that order, with the tip ids of
    the table, each once. The guide, its sections, tips, claim lists and actions are frozen.
  - Every `provenance` is valid. `claimIds` are all in `CLAIMS`, `sourceIds` equal `sourceIdsForClaims(claimIds)`,
    and `provenance === 'source'` ⇒ `sourceIds.length > 0`.
  - Section titles and intros have no digit. Each number in a tip's title or body (placeholders removed) appears in
    the quote of a claim the tip cites, so a tip with no claim has no digit. `renderGuideText` of every text leaves no
    `{…}` with `DEFAULT_SETTINGS` and no Latin digit with `digits: 'arab'`;
    `renderGuideText('{rebalanceBandPct}', DEFAULT_SETTINGS) === '5'` and with `{ ...DEFAULT_SETTINGS, digits: 'arab' }`
    it gives `'٥'`.
  - Section titles, intros, `SOURCES_PENDING_NOTE` and `ADVICE_DISCLAIMER` name no outside body
    (`findUnverifiedTerms(text, [])` is `[]`). A tip's title and body (raw and rendered) name only bodies it cites
    (`findUnverifiedTerms(text, sourcesFor(tip.sourceIds))` is `[]`). `hasUnnegatedGuarantee(text)` is `false`
    everywhere, so `protect-guaranteed` quotes the phrase to beware of inside «…».
  - A tip that cites Dar al-Ifta together with another Sharia publisher says which view Mizan follows ("ميزان ماشي على")
    and "اسأل عالم تثق فيه"; "MSCI" appears only with "مش فتوى"; a tip that names «صح» has no "%" and says the return
    can change from one issue to the next. `sharia-certificates` names no position ("عقد تمويل", "ربا", "الأحوط"),
    `sharia-purify` says SS 21 is silent on capital gains and has no "رأيين", `sharia-prohibited` scopes fatwa 5075 to
    its question, and `saudi-options` dates the Sah announcements and says to check that issues continue.
  - Two to four sentences per tip; every `action.route` is a route id of the app (`dashboard, transactions, plan,
    investments, advice, accounts, budget, zakat, goals, debts, reports, learn, settings`), settings actions use a
    settings section and advice actions an advice tab.
- **Tests** (`tests/unit/sources.test.js`, added by the verification pass): registry fields (languages, numbers as
  strings, quotes whose only gap marker is " … "), the dropped claims stay out, the binding corrections (IIFA
  "121 (13/3)", whose summary names 120 (13/3) as the number in IIFA 28's footnote, "28 (4/3)", MSCI not a fatwa, no
  Sah rate), the second-check corrections (IIFA 28's footnote naming 120 (13/3) and IIFA 63's footnote and currency
  clause in the quotes, SS 21 3/4/7 and SS 17 5/2/2 quoted, fatwa 5075 scoped to its question, Mizan's additions
  marked, the 60/40 scope of the Vanguard band research, no Sah rate), and `ADVICE_CLAIMS` (known rule ids, verified
  claim ids, frozen arrays, `adviceCitations`, `start-investing` citing context only), `EXIT_CLAIMS_BY_CLASS` (exits per
  asset class: stock and equity fund, sukuk, gold, money market, and a class that cites nothing), the single-stock
  concentration citation and the screen context (`screenCitations`).

### 15.3 Domain
Five modules: `src/core/investDefaults.js`, `src/domain/screening.js`, `src/domain/rebalance.js`,
`src/domain/advice.js` and `src/domain/policy.js`. If `advice.js` grows past ~600 lines, move `investReadiness` to
`src/domain/readiness.js`. Imports (no cycles):
- `screening.js` imports `investDefaults.js`, `money.js` and `adviceSources.js` (`screenCitations`).
- `rebalance.js` imports `investDefaults.js` and existing domain modules.
- `advice.js` imports `constants.js`, `investDefaults.js`, `sources.js`, `adviceSources.js`, `derive.js`, `rebalance.js`,
  `readiness.js` and `investHelpers.js`.
- `policy.js` imports `constants.js`, `dates.js`, `fx.js`, `investDefaults.js`, `sources.js`, `derive.js`, `risk.js`,
  `rebalance.js` and `investHelpers.js`.
- `core/constants.js` imports `sources.js` (for `sourceIdsForClaims`); `core/adviceSources.js` imports `sources.js`.
- `investGuide.js` imports `investDefaults.js`, `sources.js`, `constants.js` (`HORIZONS`) and `money.js`.
- Only the UI and `src/claude/*` import `advice.js` and `policy.js`. `derive.js` must not import any §15 module, and
  there is no `derive` getter for advice.
Settings numbers are read like `allocation.js` reads them: a finite number ≥ 0, or else `DEFAULT_SETTINGS[key]`.
`step = max(1, floor(roundingStep))`, `min = minActionAmount`.

#### 15.3.1 `src/core/investDefaults.js`
```js
export const INVEST_DEFAULTS = Object.freeze({
  rebalanceBandPct: 5,              // ± percentage points; MUST equal REBALANCE_THRESHOLD_PCT in portfolio.js (test)
  singleHoldingMaxPct: 10,          // one holding of the classes below, as % of all held investments
  singleHoldingClasses: Object.freeze(['stock', 'business']),
  volatileRiskMin: 3,               // ASSET_CLASSES[c].risk >= 3 counts as volatile
  volatileClassMaxPct: 50,          // one volatile class as % of all held investments (limit = max(50, target + band))
  concentrationMinTotalMultiple: 20,// held investments < 20 × minActionAmount → concentration items are 'info' only
  soonMoneyMaxRisk: Object.freeze({ emergency: 2, short: 2, medium: 3 }), // highest class risk for money needed soon
  savingsLookbackMonths: 3,
  monthsToBandCap: 120,
  reviewEveryMonths: 12,
  screen: Object.freeze({ debtPct: 30, depositsPct: 30, impermissiblePct: 5 }), // commonly cited ratios; Mizan defaults
});
export const PROVENANCES = Object.freeze(['source', 'data', 'mizan_default', 'mizan_rule', 'mizan_guidance']);
```
Test: `INVEST_DEFAULTS.rebalanceBandPct === 5`, and a portfolio whose largest drift is exactly 5 points has
`needsRebalance === false`, while 5.01 points gives `true` (this ties the two constants together).

#### 15.3.2 `src/domain/screening.js`
```js
screenStock(input) → {
  ok, errors: [{ field, message }],
  thresholds: { debtPct, depositsPct, impermissiblePct }, denominatorKind: 'marketCap'|'totalAssets',
  checks: [ { id: 'business', label: 'نشاط الشركة', valuePct: null, limitPct: null, pass },
            { id: 'debt', label: 'الديون اللي بفايدة', valuePct, limitPct, pass },
            { id: 'deposits', label: 'الودائع والاستثمارات اللي بفايدة', valuePct, limitPct, pass },
            { id: 'income', label: 'الإيراد من نشاط غير مباح', valuePct, limitPct, pass } ],   // pass: true|false|null
  verdict: 'pass'|'fail'|'incomplete', failed: string[], purificationPct: number|null,
  provenance: 'mizan_default', defaultsUsed: ['screen'], sourceIds: [], claimIds: [],
  // when the ratios used are exactly SS 21's (30/30/5, market capitalization): claimIds / sourceIds name that claim
}
// input: { business: 'permissible'|'impermissible'|'unknown', interestDebt, interestDeposits, denominator,
//          denominatorKind = 'marketCap', impermissibleIncome, totalRevenue, thresholds?: { debtPct?, depositsPct?, impermissiblePct? } }
purificationCalc({ dividends, pct, capitalGain = 0, includeGains = false }) →
  { ok, errors, base, amount, fromDividends, fromGains, includeGains, provenance: 'mizan_rule' }
```
- **Citations and context** (`screenCitations(result)` in `src/core/adviceSources.js`). `claimIds` and `sourceIds` back
  the ratios and are filled only when the result used exactly the thresholds and denominator of a claim in
  `SCREEN_THRESHOLD_CLAIMS` (SS 21: 30, 30, 5 over market capitalization). `screenCitations` also returns the context
  keys `contextClaimIds`, `contextSourceIds` and `contextNote`: IIFA 63 and Dar al-Ifta fatwa 3397
  (`SCREEN_CONTEXT_CLAIMS`) are cited for every result as context only. They set no ratios (IIFA 63's footnote points to
  resolutions 77 and 87, which Mizan has not reviewed), so they never join `claimIds`, and `SCREEN_CONTEXT_NOTE` is shown
  wherever they are. They are empty, and the note is `''`, if a context claim leaves the registry. The screen tab reads
  the context keys from the result when it has them and otherwise calls `screenCitations(result)`.
- **Figures** are the company's own numbers in any one unit (pounds, millions…). They are plain finite numbers ≥ 0,
  decimals allowed, and **not** minor units. A missing value (`undefined`, `null` or `''`) means not given. Anything else
  that is not a finite number ≥ 0 adds the error `{ field, message: 'رقم غير صحيح' }` and is treated as missing.
  `business`: `'impermissible'` → pass `false`, `'permissible'` → `true`, `'unknown'` or missing → `null`, and any other
  value → error and `null`. Each threshold override must be a finite number with 0 < x ≤ 100. An invalid one adds the
  error `thresholds.<key>` and the default is used. `ok = errors.length === 0`.
- `valuePct = a × 100 / b` when both are given and `b > 0`, else `null` (debt and deposits over `denominator`, income
  over `totalRevenue`). **Not exceeding passes:** `pass = valuePct <= limitPct + 1e-9`, and `null` when `valuePct` is
  null. `verdict`: `'fail'` if any check is `false`, else `'incomplete'` if any is `null`, else `'pass'`.
  `failed` = ids of the false checks, in check order.
- `purificationPct` = the income ratio rounded **up** to 2 decimals (`Math.ceil(x × 100 − 1e-9) / 100`). It is `null`
  when the verdict is `'fail'` or the income ratio is unknown, and it is also returned for `'incomplete'`.
- `purificationCalc`: `dividends` is an integer of minor units ≥ 0 in the holding's own currency. `pct` is a number from 0
  to 100. `capitalGain` is an integer (a negative value counts as 0). `includeGains` is a boolean (the UI's default is
  `settings.purifyCapitalGains`). Invalid dividends or pct → `ok: false` with all amounts 0.
  `base = dividends + (includeGains ? max(0, capitalGain) : 0)`, `amount = percentOf(base, pct)`,
  `fromDividends = percentOf(dividends, pct)`, `fromGains = amount − fromDividends`.
- **Tests** (`tests/unit/screening.test.js`):
  1. `{ business: 'permissible', interestDebt: 900, interestDeposits: 450, denominator: 3000, impermissibleIncome: 37,
     totalRevenue: 3000 }` gives debt 30 (passes: the boundary), deposits 15, income 1.2333…, verdict `'pass'` and
     `purificationPct` 1.24.
  2. The same with `interestDeposits: 1000` → deposits 33.33…, verdict `'fail'`, `failed` `['deposits']`,
     `purificationPct` null.
  3. `interestDebt: 901` → 30.033…, `failed` `['debt']`.
  4. `{ business: 'unknown', interestDebt: 100, denominator: 0, impermissibleIncome: 10, totalRevenue: 1000 }` → debt and
     deposits null, income 1, verdict `'incomplete'`, `purificationPct` 1.
  5. `{ business: 'impermissible', interestDebt: -1 }` → `ok` false, `errors[0].field` `'interestDebt'`, verdict
     `'fail'`, `failed` `['business']`.
  6. `thresholds: { debtPct: 33 }` with debt 990 / 3000 → pass. `thresholds: { debtPct: 0 }` → error
     `'thresholds.debtPct'` and 30 is used.
  7. Units do not matter: (9, 30) gives the same result as (900, 3000).
  8. `purificationCalc({ dividends: 123456, pct: 2.5 })` → amount 3086. Adding `capitalGain: 1000000, includeGains: true`
     → amount 28086, fromDividends 3086, fromGains 25000. `capitalGain: -50000` with `includeGains` → 3086. A gain with
     `includeGains: false` → 3086. `pct: 101` → ok false. `dividends: 1.5` → ok false.

#### 15.3.3 `src/domain/rebalance.js`
```js
usesCustomAllocation(settings) → boolean   // targetAllocation(settings) differs from targetAllocation({ riskProfile })
rebalancePlan(state, asOf, { newMoney = 0, allowSells = false, bandPct, portfolio } = {}) → {
  asOf, currency, bandPct, allowSells, step, min,
  target,                                   // portfolio.longTerm.target (compliant only, sums to 100)
  universe: { value, byClass },             // held long-bucket items that are not exits, base values
  before: { drift: [Row], maxAbsDriftPct, outsideBand: string[] },
  nonTarget: [{ assetClass, label, value, pct }],
  exits: [{ holdingId, name, assetClass, value, capital, toPurify, locked }],
  cash: { newMoney, fromExits, fromSells, total },
  sells: [{ assetClass, label, amount, holdings: [{ holdingId, name, amount, all }], reason }],
  buys: [{ assetClass, label, amount, expectedReturnPct, reason }],
  skipped: [{ assetClass, amount, reason: 'below_min'|'locked' }],     // sells that could not be planned
  leftover,
  after: { drift: [Row], maxAbsDriftPct, withinBand },
  status: 'empty'|'balanced'|'plan'|'partial'|'needs_sells'|'needs_cash',
  notes: [{ code, message, assetClass?, amount? }],
  provenance: 'mizan_default', defaultsUsed: ['rebalanceBandPct'], settingsUsed: [...], sourceIds: [], claimIds: [],
}
// Row = { assetClass, label, value, currentPct, targetPct, diffPct, inTarget }
```
Algorithm (all values in base minor units; `P = portfolio ?? computePortfolio(state, asOf)`; `w_c = target[c]`):
1. `bandPct`: the option when it is a finite number with 0 < x ≤ 50, else `INVEST_DEFAULTS.rebalanceBandPct`.
   `newMoney` = `max(0, floor(newMoney))`, with a non-number counting as 0. `currency = baseCurrency(settings)`.
   `settingsUsed` = `['roundingStep', 'minActionAmount']` plus `'customAllocation'` or `'riskProfile'`.
2. Long items = `P.items` with `bucket === 'long'` and `position.quantity > 0`. **Exits** = the ones with
   `holding.shariaStatus === 'noncompliant'`, each sold in full: `value` = base value, `capital` =
   `roundMinor(value × min(1, costBasis / value))` (native ratio, so currencies do not matter; 0 when value is 0),
   `toPurify = value − capital` (Mizan purifies the whole gain of a non-compliant holding; `purification.js` tracks it
   after the sale), `locked = holding.liquidity === 'locked'`. `fromExits` = the sum of `capital` over unlocked exits.
   Locked exits add the note `exit_locked`. Exits are listed whatever `allowSells` is: leaving a non-compliant holding is
   a Sharia rule, not a rebalancing sale.
3. `V_c` = base value per class of the other long items, review-status ones included. `universe.value = ΣV`.
   `nonTarget` = compliant classes in `V` with no target weight, with `pct` = share of `ΣV`. They are counted in every
   total and **never bought or sold**, and they add the note `non_target_class`. Items with `shariaStatus === 'review'`
   add the note `review_holdings`.
4. `before.drift` is computed over `V` against `target`, with denominator `ΣV`. `maxAbsDriftPct` and `outsideBand` look
   at **target classes only**: a class is outside when `|diffPct| > bandPct + 1e-9`.
5. **Sells** (only when `allowSells`). `G = ΣV + newMoney + fromExits`. Take the target classes in `target` order. A class
   needs selling when `V_c × 100 / G − w_c > bandPct + 1e-9`. Then:
   - `want = floorToStep(floor(V_c − w_c × G / 100), step)`, which sells down **to the target**, not to the band edge.
   - `sellable` = base value of the class's items whose `holding.liquidity !== 'locked'`.
   - `s = floorToStep(min(want, sellable), step)`.
   - If `s < min`: push `skipped { assetClass, amount: want, reason: sellable < want ? 'locked' : 'below_min' }`. When
     `sellable < want`, also add the note `locked_overweight`.
   - Else: if `s < want`, add the note `locked_overweight`. Split `s` over the sellable items, largest base value first
     (ties: state order). Each item gives `min(left, value)`, and `all: amount === value`.
   - `reason` (Arabic): "يرجّع {label} للمستهدف ({target}%)".
6. **Buys.** `cash.total = newMoney + fromExits + fromSells`, and `V'` = `V` minus the sells. Then:
   - `parts = distributeLongTerm(cash.total, V', target)`. This puts money into underweight classes first and only ever
     into compliant target classes.
   - Floor each part to `step` and drop zeros.
   - Sort by amount (descending), then by `ASSET_CLASSES` order.
   - While some buy is below `min`, fold the smallest one into the largest (the same rule as `allocation.js`
     `consolidateGroup`). If a lone small buy remains, drop it and add the note `below_min` with `amount = cash.total`.
   - `reason`: "{label} ناقص عن المستهدف" when the class was underweight in `V'`, else "حسب نسبة المستهدف".
     `expectedReturnPct = expectedReturnFor(cls, settings)`.
7. `leftover = cash.total − Σbuys`. `after.drift` is computed over `V' + buys` against `target` with denominator
   `Σ(V' + buys) + leftover`, so uninvested cash counts as part of the portfolio. `after.withinBand` = denominator > 0 and
   every target class has `|diffPct| ≤ bandPct + 1e-9`.
8. **Status:**
   - `'empty'` when `ΣV`, `cash.total` and the exits' value are all 0.
   - With no trades (no buys, sells or exits):
     - `'balanced'` when `outsideBand` is empty.
     - `'needs_sells'` when `!allowSells` and selling would plan something (step 5 run as if `allowSells` gives a sell
       ≥ `min`).
     - `'needs_cash'` otherwise (only new money can help: locked, non-target or below the minimum).
   - With trades: `'plan'` when `after.withinBand`, else `'partial'`.
9. Note messages (Arabic, short):
   - `exit_locked`: "استثمار غير متوافق مقفول لحد ميعاد: اخرج منه أول ما يتاح".
   - `non_target_class`: "{labels} برا توزيعك المستهدف: ميزان مش بيشتري منها ولا بيبيع، ولو عايزها جزء من خطتك
     ضيفها في توزيع مخصص".
   - `review_holdings`: "فيه استثمارات تصنيفها «محتاج مراجعة»: افحصها".
   - `locked_overweight`: "جزء من {label} مقفول ومش هينفع يتباع دلوقتي".
   - `below_min`: "المبلغ أقل من أقل مبلغ للعملية ({min})".
- **Edge cases.**
  - Empty target cannot happen (`targetAllocation` falls back to balanced).
  - A custom allocation that includes a non-compliant class never produces a buy of it.
  - `newMoney` may be passed with no holdings at all.
  - Archived holdings that are still held count.
  - Goal- and emergency-bucket holdings are ignored here (they are the allocation plan's job).
- **Tests** (`tests/unit/rebalance.test.js`). Fixture **R**: `fixture({ today: '2026-12-09' })` (balanced: deposit 20,
  money market 5, sukuk 20, gold 20, equity fund 35), default `roundingStep` 1000 and `minActionAmount` 50000, all
  holdings opened 2026-01-01 with price date 2026-12-01:
  - gold, 10 g at `egp(4000)`, cost `egp(30000)`;
  - equity fund, 300 units at `egp(100)`;
  - sukuk, 200 units at `egp(100)`;
  - Islamic deposit, unit money, `egp(10000)` (locked).

  Values are 4,000,000 / 3,000,000 / 2,000,000 / 1,000,000, and `before.maxAbsDriftPct` is 20 with `outsideBand`
  `['islamic_deposit', 'gold']`.
  - A, `{ newMoney: egp(20000) }`: buys deposit 777000, equity 666000, money market 333000, sukuk 222000 (in that
    order), leftover 2000, no sells, after gold 33.33…%, status `'partial'`.
  - A2, `{ newMoney: egp(20000), allowSells: true }`: sells gold 1600000; buys deposit 1400000, equity 1200000, money
    market 600000, sukuk 400000; leftover 0; on target; status `'plan'`.
  - B, `{ allowSells: true }`: sells gold 2000000 (one holding, `all` false); buys deposit 1000000, money market 500000,
    equity 500000; leftover 0; after exactly on target (max drift 0); status `'plan'`.
  - C, `{}`: no trades, status `'needs_sells'`.
  - E, `{ newMoney: egp(300) }`: no buys, leftover 30000, a `below_min` note, status `'needs_sells'`.
  - G, `{ newMoney: egp(60000), allowSells: true }`: no sells (gold is 25% of the new total, exactly at the band), buys
    equity 2294000, deposit 1941000, sukuk 1058000, money market 705000, leftover 2000, after max drift 5, `withinBand`
    true, status `'plan'`.
  - D, R plus a stock `{ shariaStatus: 'noncompliant', 100 shares at egp(100), cost egp(8000) }`: exit value 1000000,
    capital 800000, toPurify 200000; with `{}`, buys deposit 399000, equity 236000, money market 163000, leftover 2000,
    status `'partial'`; with `{ allowSells: true }`, sells gold 1840000 and buys deposit 1160000, equity 780000, money
    market 540000, sukuk 160000, leftover 0, on target, status `'plan'`.
  - L, deposit `egp(60000)` + equity fund `egp(40000)`, `{ allowSells: true }`: `skipped` is
    `[{ assetClass: 'islamic_deposit', amount: 4000000, reason: 'locked' }]`, plus the note `locked_overweight`, status
    `'needs_cash'`.
  - N, on-target classes 20000/5000/20000/20000 EGP, equity fund 27000 and a stock 8000: `outsideBand` is
    `['equity_fund']`, `nonTarget` is stock 8%, and with or without `allowSells` the status is `'needs_cash'` with the
    note `non_target_class`.
  - S, R with the gold split into two holdings (7.5 g and 2.5 g), `{ allowSells: true }`: the whole 2000000 is sold from
    the larger holding.
  - Empty fixture: status `'empty'`. With `{ newMoney: egp(10000) }`: buys equity 350000, deposit 200000, sukuk 200000,
    gold 200000, money market 50000, status `'plan'`.
  - Purity: the state is not mutated (deep-freeze it). `bandPct: 25` on R → status `'balanced'`.
```js
contributionPlan(state, asOf, { amount, liquidity, portfolio } = {}) → {
  asOf, currency,
  suggested: { amount, source: 'savings'|'target'|'none', months, avgNet },
  amount,                                   // options.amount ?? suggested.amount
  plan,                                     // buildAllocationPlan(state, asOf, { amount, liquidity }) or null when amount <= 0
  byStep: { emergency, goal, long },        // sums of plan.actions per step
  longTermSplit: [{ assetClass, label, amount }],
  goals: { totalMonthlyRequired, items: [{ goalId, name, monthlyRequired, horizon, status }] },  // active goals with monthlyRequired > 0
  monthsToBand: { months: number|null, monthly, reason: 'within'|'simulated'|'empty'|'no_long_money'|'over_cap' },
  provenance: 'data'|'mizan_default', settingsUsed: [...], defaultsUsed: ['savingsLookbackMonths', 'monthsToBandCap'],
}
```
- **Suggested monthly amount.** Use `cashflowSeries(state, asOf, savingsLookbackMonths + 1)` without its last (current,
  partial) month, keeping the months with `income > 0`. If any are left: `avgNet = roundMinor(mean(net))`,
  `amount = floorToStep(max(0, avgNet), step)`, source `'savings'`, provenance `'data'`. Else if
  `estimatedMonthlyIncome > 0`: `amount = floorToStep(percentOf(estimatedMonthlyIncome, savingsTargetPct), step)`, source
  `'target'`, provenance `'mizan_default'`. Else amount 0 and source `'none'`.
- **monthsToBand.** Let `monthly = byStep.long` and start from `P.longTerm.byClass`.
  - `'empty'` when `P.longTerm.value === 0`.
  - `0` / `'within'` when every target class is already within the band.
  - `null` / `'no_long_money'` when `monthly === 0`.
  - Otherwise simulate: each month, add `distributeLongTerm(monthly, V, target)` (raw parts, no rounding, prices fixed)
    and return the first month that is within the band (`'simulated'`), or `null` / `'over_cap'` after 120 months.
- **Tests.** Fixture **F**:
  - bank `egp(20000)` and savings (emergency) `egp(100000)`, both opened 2026-08-01;
  - salary `egp(20000)` on the 1st of 2026-09, -10, -11 and -12;
  - expenses `egp(14000)`, `egp(15000)`, `egp(13000)` on the 10th of 2026-09, -10, -11.

  Cases:
  - F gives `suggested` `{ amount: 600000, source: 'savings', months: 3, avgNet: 600000 }` and `byStep.long` 600000, with
    the split equity 240000, deposit 120000, sukuk 120000, gold 120000 (money market's 30000 is folded into equity).
    `monthsToBand.reason` is `'empty'`.
  - F + R's four holdings: `byStep.long` 598000 (deposit 299000, equity 171000, money market 128000), monthsToBand 11.
  - F + R with `{ amount: egp(2000) }` → `byStep.long` 198000, monthsToBand 31.
  - F + R with `{ amount: egp(300) }` → `byStep.long` 0, reason `'no_long_money'`.
  - With no history and `estimatedMonthlyIncome: egp(15000)`: amount 300000, source `'target'`.
  - An empty fixture: amount 0, source `'none'`, plan null.
```js
concentrationChecks(state, asOf, { portfolio, bandPct } = {}) → {
  currency, total, limits: { holdingPct, classPct },
  items: [{ kind: 'holding'|'class', id, label, value, pct, limitPct, severity: 'warn'|'info' }],
  targetWarnings: [{ assetClass, label, targetPct }],   // only when usesCustomAllocation(settings)
  ok, provenance: 'mizan_default', defaultsUsed: [...], sourceIds: [], claimIds: [],
}
```
- `total` = base value of every held item (`quantity > 0`), in any bucket and of any Sharia status. Severity is `'info'`
  when `total < concentrationMinTotalMultiple × minActionAmount`, else `'warn'`.
- **Holding items** come from held items in `singleHoldingClasses` that are not noncompliant (exits are advised
  separately). One is listed when `pct > singleHoldingMaxPct + 1e-9`.
- **Class items** cover classes with `risk >= volatileRiskMin`, with `limit = max(volatileClassMaxPct, (target[c] || 0) +
  band)`, listed when `pct > limit + 1e-9`. A class whose only held item is already a holding item is skipped.
- `targetWarnings` lists target classes with `risk >= volatileRiskMin` and `targetPct > volatileClassMaxPct` when a custom
  allocation is in use. `ok = items.length === 0`. Items are sorted by pct, descending.
- **Tests:**
  - Stock A 15000 + stock B 5000 + gold 60000 + equity fund 20000 EGP: items, in order, are class gold 60% (limit 50,
    `'warn'`) and holding «A» 15% (limit 10).
  - Growth profile (equity fund 55%), equity fund 58000 + sukuk 42000: no items.
  - The same with 61000 / 39000: class equity fund 61% with limit 60.
  - One stock of 5000 EGP only: one holding item at 100%, severity `'info'`, and no class item.
  - `customAllocation: { gold: 80, sukuk: 20 }`: `targetWarnings` is `[gold 80]`.

#### 15.3.4 `src/domain/advice.js`
```js
investReadiness(state, asOf, d) → { ready, blockingCount, items: [ReadinessItem] }
// ReadinessItem: { id, status: 'ok'|'todo'|'partial'|'check'|'unknown', blocker, blocking, title, body, action,
//                  provenance, defaultsUsed, settingsUsed, data }
buildAdvice(state, asOf, d = getDerived(state, asOf)) → {
  asOf, currency, items: [AdviceItem], readiness, rebalance, contribution, concentration,
  sources: Source[],                         // sourcesFor(all item sourceIds): the verified sources the items cite
}
// AdviceItem: { id, priority, tone: 'danger'|'warning'|'info'|'success', title, body, action: { label, route, params? }|null,
//               sourceIds, claimIds, provenance, defaultsUsed, settingsUsed, insightId: string|null, data }
getAdvice(state, asOf) → buildAdvice(...)    // memoized: WeakMap(state) → Map(asOf) → result
pickDashboardAdvice(advice, insights) → AdviceItem | null
// the first item (in order) whose tone is not 'success' and whose insightId is null or not among insights[].id
```
- **Readiness items**, in this order (`blocking = blocker && status not in ['ok', 'check']`;
  `ready = no item is blocking`):

| id | blocker | status rule (`d` = derived) | data |
|---|---|---|---|
| `liquidity` | yes | `unknown` if `liquidity.needsEstimate`; `todo` if `liquidity.deficit > 0`; else `ok` | `{ deficit }` |
| `emergency` | yes | `unknown` if needsEstimate; `ok` if status `complete`; `partial` if `building`; `todo` if `none` | `{ current, target, gap, targetMonths }` |
| `interest_debt` | yes | `todo` if an open `i_owe` debt with `outstanding > 0` has `kind === 'interest'` (forward-compatible, 15.6); `check` if such a debt has kind `other`; else `ok` | `{ debts: [{ debtId, person, kind, outstanding }] }` |
| `zakat_purification` | yes | `todo` if `zakatOwed > 0` (`(hawl.status === 'due' ? remainingCurrent : 0) + unpaidRecordsTotal`) or `purification.remaining > 0`; `check` if any purification item needs a pct; else `ok` | `{ zakatOwed, purificationRemaining }` |
| `soon_money` | no | `todo` if a held item with risk above `soonMoneyMaxRisk[bucket]` sits in the emergency bucket, a short-horizon goal or (risk > 3) a medium-horizon goal (active, not done); else `ok` | `{ items: [{ holdingId, name, assetClass, reason: 'emergency'|'short'|'medium', goalId?, goalName?, monthsLeft? }] }` |
| `risk_profile` | no | `ok` if `scoreRisk(settings.riskAnswers).complete` or `usesCustomAllocation(settings)`; else `todo` | `{ profile, answered }` |

  Titles: "سيولة الشهر", "صندوق الطوارئ", "ديون بفايدة", "الزكاة والتطهير", "فلوس محتاجها قريب", "ملفك الاستثماري".
  Bodies are short and use the data, for example "فيه {current} من {target} ({targetMonths} شهور مصاريف)".
- **Advice rules** (an item is added when its condition holds). `rb = rebalancePlan(state, asOf, { portfolio:
  d.portfolio })`, `ct = contributionPlan(state, asOf, { liquidity: d.liquidity, portfolio: d.portfolio })` and
  `cc = concentrationChecks(state, asOf, { portfolio: d.portfolio })`. Copy is a draft; the domain agent may polish it
  without changing meaning, numbers or rules.

| id | prio | tone | condition | title / body (draft) | action | provenance | insightId |
|---|---|---|---|---|---|---|---|
| `exit-noncompliant:<holdingId>` | 10 | danger | each item of `d.portfolio.noncompliant` | «{name}» مش متوافق / "اخرج منه في أقرب فرصة: رأس مالك (حوالي {capital}) يرجع لخطتك، واللي زيادة عنه (حوالي {toPurify}) ربح، والربح يتطهّر حسب قاعدة ميزان." (the profit clause is dropped when `toPurify` is 0) | long bucket: advice `{ tab: 'balance' }`; else investments `{ holdingId }` | mizan_rule | `noncompliant:<id>` |
| `purify-first` | 12 | warning | `purification.remaining > 0` | طهّر الأول / "عليك تطهير حوالي {remaining} لسه ماتخرجش. خرّجه قبل ما تستثمر فلوس جديدة." | zakat | mizan_rule | `purification` |
| `zakat-first` | 13 | danger | `zakatOwed > 0` | الزكاة المستحقة الأول / "عليك زكاة حوالي {zakatOwed}. أخرجها الأول وبعدين استثمر اللي يفضل." | zakat | mizan_rule | `zakat-due` |
| `liquidity-first` | 14 | danger | `deficit > 0` | غطّي مصاريفك الأول / "سيولتك ناقصة حوالي {deficit} عن مصاريفك لحد القبض الجاي والتزاماتك القريبة." | plan | data | `liquidity-deficit` |
| `interest-debt` | 15 | danger | readiness `interest_debt` is `todo` | خلّص الدين اللي بفايدة / riba + certain cost vs expected return | debts | mizan_rule | null |
| `estimate-expenses` | 19 | info | `needsEstimate` | عرّفنا مصاريفك / "علشان نحدد صندوق الطوارئ والسيولة اللي تكفيك…" | settings `{ section: 'income' }` | mizan_guidance | null |
| `emergency-first` | 20 | warning | emergency `partial`/`todo` | كمّل صندوق الطوارئ / "فيه {current} من {target} ({targetMonths} شهور مصاريف). كمّله الأول في وعاء سائل." | plan | data (settingsUsed emergencyMonths) | `emergency-fund` |
| `soon-money:<holdingId>` | 22 | warning | each `soon_money` item | «{name}» فلوس محتاجها قريب / emergency or goal variant ("فاضله حوالي {ceil(monthsLeft)} شهور") | investments `{ holdingId }` | mizan_default (soonMoneyMaxRisk) | null |
| `risk-profile` | 30 | info | readiness `risk_profile` is `todo` | حدد ملفك الاستثماري / "جاوب على {RISK_QUESTIONS.length} أسئلة… لحد ما تجاوب ميزان شغال بالملف «{label}»." | settings `{ section: 'investing' }` | mizan_guidance | null |
| `rebalance` | 32 | warning | `rb.before.outsideBand.length > 0` | وازن محفظتك / largest drift: "{label} بقى {current}% والمستهدف {target}% (الفرق {abs} نقطة والحد {band}). وجّه فلوسك الجديدة لـ {under labels}." + when `ct.monthsToBand.months` > 0: "لو استثمرت {monthly} كل شهر هتوصل للتوازن في حوالي {months} شهور." | advice `{ tab: 'balance' }` | mizan_default | `rebalance` |
| `concentration:holding:<id>`, `concentration:class:<cls>` | 34 | warning (info if severity info) | each `cc.items` | «{label}» واخد حتة كبيرة / "{pct}% من استثماراتك، وميزان بيفضّل ماتعدّيش {limit}%…" | advice `{ tab: 'balance' }` | mizan_default | null |
| `concentration:target:<cls>` | 35 | info | each `cc.targetWarnings` | "توزيعك المخصص حاطط {pct}% في {label}: ده اختيارك، بس سعرها بيتحرك." | settings `{ section: 'investing' }` | mizan_default | null |
| `review-holdings` | 36 | info | `d.portfolio.review.length > 0` | استثمارات محتاجة مراجعة / names | advice `{ tab: 'screen' }` | mizan_rule | null |
| `contribution` | 40 | info | `ready` and `ct.suggested.amount >= min` | استثمر مبلغ ثابت كل شهر / savings or target variant | plan `{ mode: 'manual', amount }` | data or mizan_default | null |
| `idle-money` | 42 | info | `ready` and `liquidity.idle.amount >= min` | عندك فلوس مركونة / "{idle} زيادة عن احتياجك وعن صندوق الطوارئ. وأبحاث Vanguard على بيانات عالمية بتقول إن المستثمر بيستفيد لما ما يأخّرش استثمار الفلوس المتاحة، وده بعد ما السيولة والطوارئ يكملوا. وزّعها من صفحة الخطة." (cites the Vanguard claim) | plan | data | `idle-money` |
| `start-investing` | 44 | info | `ready`, `longTerm.value === 0`, `idle < min`, `ct.suggested.amount > 0` | ابدأ استثمارك | advice `{ tab: 'policy' }` | mizan_guidance | null |
| `confirm-debt-kind` | 45 | info | readiness `interest_debt` is `check` | الدين ده بفايدة؟ / "لو عليه فايدة الأولوية إنك تسدّه؛ لو من غير فايدة غيّر نوعه." | debts | mizan_rule | null |
| `screen-stocks` | 46 | info | held stock items (not noncompliant) with `purificationPct === null` | احسب نسبة التطهير لأسهمك / "{names}: لسه نسبة التطهير مش محددة. أداة الفحص بتحسبها من القوائم المالية للشركة. ميزان بيحسب التطهير كنسبة من التوزيعات، ودي طريقة أبسط من طريقة المعيار الشرعي لأيوفي رقم 21." (cites `sharia:aaoifi-ss21-purification`) | advice `{ tab: 'screen', holdingId }` (the first such holding) | mizan_rule | `purification-pct-missing` |
| `all-good` | 90 | success | no item has tone danger or warning | ماشي تمام / "راجعها مرة كل {reviewEveryMonths} شهر مع الزكاة، وكل ما تضيف فلوس." | null | mizan_default | null |

  Items are sorted by priority, then by id. `claimIds` come from `ADVICE_CLAIMS` in `src/core/adviceSources.js` (an item
  is `provenance: 'source'` only when the quotes support all of it) and `sourceIds` from those claims. Rules with no
  verified claim for their principle (`zakat-first`, `liquidity-first`, `estimate-expenses`) have no entry and cite
  nothing. Two rules depend on what the item is about, so the call is `adviceCitations(id, { assetClass })` (also
  `claimsForAdvice(id, { assetClass })`); `advice.js` passes the holding's class (or the class key for a class item):
  - `exit-noncompliant` has no entry in `ADVICE_CLAIMS`. It cites per asset class from `EXIT_CLAIMS_BY_CLASS`: `stock` and
    `equity_fund` → SS 21 screening thresholds; `sukuk` → SS 21 bonds prohibited and IIFA 178; `money_market` → SS 21
    bonds prohibited; `gold` and `silver` → IIFA 84. Any other class (Islamic savings and deposits, foreign currency, real
    estate, business, other) cites nothing and the item stays `mizan_rule`: no verified page states a position on bank
    deposits or certificates, and no asset class stands for margin trading, short sales or derivatives. "The profit is
    purified" is Mizan's rule, not the source's.
  - `concentration:holding:<id>` for a stock adds `SINGLE_STOCK_CLAIMS` (`portfolio:finra-single-stock-10pct`) to the
    definition claim. Business holdings, class items and target items cite only the definition. The 10% limit stays a
    Mizan default. `data` holds the
  numbers used. `insightId` names the insight in `d.insights` that says the same thing, so the dashboard can skip
  duplicates.
- **Tests** (`tests/unit/advice.test.js`). Fixture F (15.3.3), varying the savings opening balance:
  - `egp(100000)` → `ready` true. Statuses: liquidity ok, emergency ok (current 10000000, target 8400000), interest_debt
    ok, zakat_purification ok, soon_money ok, risk_profile todo (not blocking).
  - `egp(50000)` → emergency `partial` with gap 3400000, `ready` false, `blockingCount` 1.
  - `0` → emergency `todo`, gap 8400000.
  - An empty fixture → liquidity and emergency `unknown`, `ready` false, and the advice has `estimate-expenses`.
  - F + an `i_owe` debt of kind `other`, 30000 EGP → interest_debt `check`, `ready` still true, and the advice has
    `confirm-debt-kind`. Setting `debt.kind = 'interest'` on the object → `todo`, `ready` false, advice `interest-debt`.
  - F + income 1000 EGP in category `inc_interest` → zakat_purification `todo` with purificationRemaining 100000, and
    advice `purify-first`.
  - F + a gold holding with `bucket: 'emergency'` and an equity-fund holding linked to a goal dated 2027-06-01 →
    soon_money `todo` with reasons `emergency` and `short`, advice `soon-money:<id>` for both, and the body mentions 6
    months.
  - `riskAnswers` with every question answered → risk_profile ok. `customAllocation` set → ok.
  - Fixture R + F → `rebalance` with insightId `rebalance`, whose body includes "ذهب" (`ASSET_CLASSES.gold.short`) and
    "40".
  - A stock with `shariaStatus: 'noncompliant'` → `exit-noncompliant:<id>`, priority 10, first in the list, and its body
    ends with "والربح يتطهّر حسب قاعدة ميزان.".
  - Exit citations by class: a stock fund cites SS 21 screening; a sukuk SS 21 bonds and IIFA 178; gold IIFA 84; a
    money-market fund SS 21 bonds; an Islamic deposit and an `other` holding cite nothing.
  - Concentration: an item about one stock cites FINRA's single-stock claim next to the definition; a business holding
    cites only the definition.
  - `idle-money` has the exact wording of the table and cites the Vanguard claim. `screen-stocks` has the "أبسط" sentence
    and cites SS 21 purification.
  - `pickDashboardAdvice(getAdvice(s, asOf), getDerived(s, asOf).insights)` for fixture R + F:
    - with `riskAnswers: null`, it returns `risk-profile`, because no insight covers it;
    - with every question answered, it returns `contribution`, never `rebalance`, because the `rebalance` insight is
      already on the dashboard;
    - for a list whose only items are `all-good`, or whose items all have a matching insight, it returns `null`.
  - Invariants on every fixture:
    - items are sorted by (priority, id) with unique ids;
    - every provenance is in `PROVENANCES`;
    - `sourceIds` ⊆ `SOURCES` ids;
    - every `action.route` is a known route;
    - for every readiness and advice title and body, `findUnverifiedTerms` is `[]` and `hasUnnegatedGuarantee` is
      `false` (15.0);
    - the term check is strict per item: `findUnverifiedTerms(text, sourcesFor(item.sourceIds))` is `[]`, so an item
      names only the bodies it cites, and no body (FINRA, Vanguard) is named for a Mizan default;
    - no title or body says "رأيين" or "العلماء ليهم" (no scholars' positions are stated without a verified page);
    - `getAdvice` returns the same object for the same `(state, asOf)` and a new one for a new state;
    - the state is not mutated.

#### 15.3.5 `src/domain/policy.js`
```js
buildInvestmentPolicy(state, asOf, d = getDerived(state, asOf)) → {
  asOf, currency, sections: [{ id, title, lines: string[], provenance, defaultsUsed, settingsUsed }], text,
}
```
Sections, in order (lines are short Arabic sentences built from the data, formatted per `settings.digits`):
- `goals` أهدافك: each active goal "{name}: {target} قبل {date} (أفق {horizon})". With none: "مفيش أهداف مسجّلة: الاستثمار
  هنا للمدى الطويل".
- `risk` ملف المخاطرة: profile label and description, plus where it came from (questionnaire {score}/{max}, default or
  custom allocation).
- `allocation` التوزيع المستهدف: one line per target class, in descending pct (ties in `ASSET_CLASSES` order),
  "{short}: {pct}%" (pct with 1 decimal).
- `liquidity` السيولة والطوارئ: operating buffer, emergency fund "{emergencyMonths} شهور مصاريف (حوالي {target})", and
  money needed within `HORIZONS.short.maxMonths` months kept in low-risk places.
- `instruments` بنستثمر في / مش بنستثمر في: the compliant class labels, and `PROHIBITED_INSTRUMENTS` names (names only).
- `rebalancing` إعادة التوازن: band ±{band} points, new money first, sales only with consent and only back to the
  target, smallest action {minActionAmount}.
- `contributions` الاستثمار الشهري: the suggested amount and its source (or "سجّل دخلك ومصاريفك علشان نقترح مبلغ").
- `limits` حدود التركيز: {singleHoldingMaxPct}% for one company, {volatileClassMaxPct}% for one volatile class (Mizan
  defaults).
- `zakat` الزكاة والتطهير: next hawl date or "الحول مش محدد"; the capital-gains purification choice (`purifyCapitalGains`),
  one of these two lines, verbatim: on "بنطهّر التوزيعات والأرباح الرأسمالية بنسبة التطهير (تطهير الأرباح الرأسمالية
  اختيارك)", off "بنطهّر التوزيعات بنسبة التطهير، والأرباح الرأسمالية لأ (وتقدر تغيّر اختيارك من الإعدادات)"; the "أبسط"
  line "التطهير بنسبة من التوزيعات طريقة أبسط من طريقة المعيار الشرعي لأيوفي رقم 21، اللي بيحسب نصيب السهم من الدخل
  المحرم للشركة ويضربه في عدد أسهمك في نهاية الفترة المالية، وزّعت الشركة أرباح أو لأ" (SS 21 3/4/6, cited with the
  section's `claimIds: ['sharia:aaoifi-ss21-purification']`, so its `sourceIds` is `['aaoifi-ss21']`); and the screen
  thresholds "نسب شائعة الاستخدام، افتراض من ميزان" (labelled Mizan's, never credited to SS 21).
- `review` المراجعة: "كل {reviewEveryMonths} شهر (مع موعد الزكاة لو محدد) وكل ما تضيف فلوس جديدة".

`text` = "سياسة الاستثمار — ميزان ({asOf})", then for each section a blank line, its title, and its lines prefixed "- ".
The disclaimer is not included; the UI and summary append `ADVICE_DISCLAIMER`.
**Tests** (`tests/unit/policy.test.js`):
- the section ids are in order;
- for the balanced default, the allocation lines are, in order, "صندوق أسهم: 35%", then the 20% classes and "صندوق نقدي:
  5%" (check with `includes`);
- the `rebalancing` text includes "5";
- `digits: 'arab'` turns digits into Arabic-Indic;
- a fixture with one goal lists it;
- each section's lines name only the bodies the section cites: for every section and line,
  `findUnverifiedTerms(line, sourcesFor(section.sourceIds))` is `[]` (no section is exempt, and FINRA and Vanguard are
  never named);
- `hasUnnegatedGuarantee` is `false` for every line, the `instruments` section included: the first
  `PROHIBITED_INSTRUMENTS` name has «مضمون» inside «…», which the helper ignores;
- no line says "رأيين";
- the `zakat` section has the on/off lines verbatim and the "أبسط" line, and cites `sharia:aaoifi-ss21-purification`;
- the function is pure.

### 15.4 UI (UI agent)
- **Route** `advice` (plain ASCII and not a reserved claude.ai hash). View `{ id: 'advice', title: 'نصايح الاستثمار',
  icon: 'scale', render }` in `src/ui/views/advice.js`.
  - `app.js`: import it and insert it in `BASE_VIEWS` right after `investments`. The nav label is the title.
  - Not in `BOTTOM_IDS` (it shows under "more" on mobile).
  - `tests/e2e/harness.cjs`: add `'advice'` to `ROUTES` after `'investments'`. `CLAUDE_ROUTES` follows, because it is
    derived from `ROUTES`.
- **Files.**
  - `src/ui/views/advice.js`: header, sources notice, tabs, and the tips and learn tabs.
  - `src/ui/advice/balance.js`: the balance tab.
  - `src/ui/advice/screen.js`: the screen tab.
  - `src/ui/advice/policy.js`: the policy tab.
  - `src/ui/components/sourceLinks.js`: `provenanceChip(provenance)` and `sourceLinks(sources)`.
  - `src/styles/views/advice.css`, with `@import "./views/advice.css";` added to `app.css` after `investments.css`.

  Each tab module exports `render<Name>Tab(ctx)` and keeps its inputs in `ctx.viewState`. Every file stays under 600
  lines.
- **Header.** `pageHeader({ title: 'نصايح الاستثمار', subtitle: 'إزاي تبني محفظتك وتديرها بالحلال خطوة بخطوة. العوائد
  كلها متوقعة مش مضمونة.' })`. Under it, a sources notice: one sentence ("جنب كل نصيحة مكتوب هي جاية منين، وده كله
  مش فتوى ولا استشارة مالية مرخّصة.") and a toggle "اعرف مصدر كل نصيحة" that opens `SOURCES_PENDING_NOTE` (some advice
  still has no source) and every verified source grouped by `SOURCE_KINDS`, under "المصادر (34)" (`sourceLinks`).
- **Tabs** with `tabs({ items, active: vs.tab, onChange })`:
  - `tips` نصايح (default);
  - `balance` وازن;
  - `screen` افحص;
  - `policy` خطتك;
  - `learn` اتعلم.

  `ctx.params.tab` and `ctx.params.holdingId` (it preselects the screen tab's holding) are applied once per navigation,
  with the token pattern of `settings.js` (`${tab}|${holdingId}|${location.hash}`). Unknown tabs fall back to `tips`. Data comes from `getAdvice(ctx.state, ctx.today)`.
- **Tips tab:**
  - A readiness card titled "قبل ما تستثمر". Its subtitle is "جاهز تستثمر للمدى الطويل" or "فاضل {n} خطوة/خطوات قبل ما
    تستثمر". It has one row per readiness item (check, alert or info icon by status, title, body, action button).
  - Then "نصايح ليك دلوقتي": one row per advice item, with a tone stripe, title, body, `provenanceChip`, `sourceLinks`
    (when any) and the action button (`ctx.navigate(route, params)`).
- **Balance tab:**
  - When `longTerm.value === 0` and there are no exits: `emptyState({ icon: 'layers', title: 'لسه مفيش استثمارات طويلة
    الأجل', message: 'لما تسجّل استثماراتك هنقارنها بالتوزيع المستهدف ونقولك توازنها إزاي.', action: 'سجّل استثمار' →
    openHoldingForm(ctx, { prefill: { bucket: 'long' } }) })`.
  - Otherwise a card "توزيعك والمستهدف" with one row per drift row: label, current% vs target%, a `progressBar`, a badge
    when outside the band, and the note "الحد المسموح ±{band} نقاط (افتراض من ميزان)".
  - Then the inputs: `amountInput` named `newMoney` ("فلوس جديدة هتستثمرها (اختياري)") and a checkbox `allowSells` ("أوافق
    على البيع لو لازم، ولحد المستهدف بس").
  - The status headline:
    - `balanced`: "محفظتك في الحدود";
    - `plan`: "الخطة دي ترجّع محفظتك للتوزيع المستهدف";
    - `partial`: "الخطة دي بتقرّبك، ولسه محتاج فلوس أكتر أو توافق على البيع";
    - `needs_sells`: "ضيف فلوس جديدة أو وافق على البيع علشان نقترح خطة";
    - `needs_cash`: "محتاج فلوس جديدة علشان ترجع للتوازن".
  - Then these blocks:
    - "خروج واجب" (exits: value, "رأس المال" and "يتطهّر");
    - "بيع" (one row per holding);
    - "شراء";
    - "يفضل معاك" (leftover);
    - "بعد التنفيذ" (after drift);
    - the notes.
  - A sell row's button "سجّل البيع" opens `openInvestTxForm(ctx, { holdingId, type: 'sell', prefill: { amount } })`.
  - A buy row's button "نفّذ" calls `executePlanAction(ctx, { step: 'long', assetClass, amount, fromAccounts: [] })`.
    This is plan.js's existing `executeAction`, exported under that name. The amount is only prefilled when the chosen
    holding is in the base currency.
  - Below: a card "التركيز" listing `concentration.items`, or "مفيش تركيز زيادة عن حدود ميزان".
- **Screen tab:**
  - A card "افحص سهم". Intro: "حط أرقام الشركة من آخر قوايم مالية بأي وحدة (المهم نفس الوحدة). النسب دي شائعة
    الاستخدام، والمنهجيات بتختلف في النسب وفي المقام. دي افتراضات ميزان، مش فتوى."
  - Fields:
    - segmented `business` "نشاط الشركة الأساسي", with options حلال / محرم / مش متأكد and default `unknown`. No option
      label contains another, because the harness picks segments by text.
    - segmented `denominatorKind`, with options القيمة السوقية / إجمالي الأصول.
    - `interestDebt`, `denominator`, `interestDeposits`, `impermissibleIncome` and `totalRevenue`, parsed with
      `parseQuantity(…, { allowZero: true })`. An empty field is `undefined`, and unparsable text is passed as is, so
      `screenStock` reports it.
    - an "advanced" `details` holding the three thresholds `debtPct`, `depositsPct` and `impermissiblePct`.
  - The result updates live on every input (there is no submit button):
    - verdict "متوافق حسب النسب دي" / "مش متوافق حسب النسب دي" / "ناقص بيانات";
    - one row per check with value% and limit% (1 decimal) and a pass/fail badge;
    - "نسبة التطهير: {pct}%" (2 decimals, so 1.24 shows as "1.24").
  - Apply to a holding: a select of held stock holdings, preselected from `ctx.params.holdingId` when that holding is
    listed. "طبّق على الاستثمار" dispatches `{ type: 'holding/update', id, patch: { purificationPct } }`, for a pass, or
    for an incomplete verdict that has a pct. On `fail`, a `confirmDialog` asks before patching `{ shariaStatus:
    'noncompliant' }`. With no stock holdings: "مفيش أسهم مسجّلة".
  - A card "احسب التطهير": `amountInput` `dividends`, `pct`, `amountInput` `capitalGain`, and a checkbox `includeGains`
    (default `settings.purifyCapitalGains`, with the hint "تطهير الأرباح الرأسمالية اختيارك، ولو محتار اسأل عالم تثق
    فيه"). Result: amount,
    from dividends and from gains.
- **Policy tab:**
  - A card "استثمارك الشهري" from `contribution`:
    - the suggested amount and its source line: "متوسط اللي فضل معاك آخر {months} شهور", "{savingsTargetPct}% من دخلك
      المتوقع" or "سجّل دخلك ومصاريفك علشان نقترح مبلغ";
    - the split;
    - "لو استثمرت المبلغ ده كل شهر هتوصل للتوازن في حوالي {months} شهور (لو الأسعار ثابتة)";
    - a button "وزّعه دلوقتي" → `ctx.navigate('plan', { mode: 'manual', amount })`.
  - A card "سياسة الاستثمار بتاعتك" with the subtitle "ملخص مكتوب لقواعدك، ارجعله قبل أي قرار". It shows one block per
    section (title, lines, `provenanceChip`).
  - Buttons:
    - "انسخ" (`navigator.clipboard.writeText(text + '\n\n' + ADVICE_DISCLAIMER)`, toast "اتنسخت");
    - "حفظ كملف" (`ctx.claude.saveFile({ filename: 'mizan-policy-<asOf>.txt', data, mime: 'text/plain' })`, the same path
      as the other exports).
- **Learn tab:**
  - Each `INVEST_GUIDE` section is a `details` (summary = title). Each tip shows its title, `renderGuideText(body,
    settings)`, `provenanceChip`, `sourceLinks(sourcesFor(tip.sourceIds))` and its action button.
  - The footer has links to `learn` ("الاستثمار الحلال", "الممنوع وبدائله") and `ADVICE_DISCLAIMER`.
- **`sourceLinks`** renders `h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, name)` plus the publisher
  and year, and nothing when the list is empty. `provenanceChip` renders a `badge` with `PROVENANCE_LABELS[p]`, and for
  `mizan_rule` it renders a button that navigates to `learn`.
- **Shared-file edits** (minimal, done last, after re-reading the file):
  - `investments.js`: the drift card's action becomes `ctx.navigate('advice', { tab: 'balance' })`. Add a teaser card
    "نصايح وإدارة المحفظة" after the drift card, with the readiness subtitle and a button "افتح النصايح".
  - `dashboard.js`: one compact card "نصيحة استثمار" showing `pickDashboardAdvice(getAdvice(ctx.state, ctx.today),
    d.insights)`: its title, body and action button, plus a "كل النصايح" button that goes to `advice`. The card is
    hidden when the result is `null`. The dedupe rule lives in the domain function, not in the view.
  - `plan.js`:
    - export `executePlanAction` (the existing `executeAction`, renamed or aliased);
    - on render, apply `ctx.params.mode === 'manual'` and `ctx.params.amount` once per navigation into `vs.mode` /
      `vs.manualAmount`. The amount is `Number(ctx.params.amount)` (minor units; a string in normal mode) and is used
      only when it is a positive safe integer.
- **Claude mode:**
  - The route is written as `#advice`. Tab and holding params stay in the router's memory.
  - Never build hashes by hand, never use `href="#…"` inside the app (use buttons with `ctx.navigate`), and never use
    the reserved hashes. Settings links go through `ctx.navigate('settings', …)` (the router writes `#preferences`).
  - The only `<a href>` elements are the source links, which are absolute `https://` URLs with `target="_blank"`. Source
    links are rendered with `sourceLinks()` on the advice screen and in the learn guide.
  - Copying uses the clipboard when available, else it shows the text in a modal to copy by hand.
  - Saving uses `ctx.claude.saveFile`.
- **E2E** `tests/e2e/journeys/advice.cjs` (`name: 'advice'`). Steps:
  1. `finishOnboarding`. Dispatch `account/add` for a bank account (`openingBalance: 5000000`) and a savings account
     (`10000000`), `settings/update { patch: { estimatedMonthlyExpenses: 1000000 } }`, and R's four holdings with
     `holding/add` (the same fields as the unit fixture, in minor units).
  2. `goto('advice')`. Expect the text "جنب كل نصيحة مكتوب هي جاية منين", "اعرف مصدر كل نصيحة", "قبل ما تستثمر" and
     "وازن محفظتك". Assert that `main a[href]` finds source links, each with an absolute `https://` URL,
     `target="_blank"` and `rel` containing `noopener`.
  3. The tabs carry `cls: 'advice-tabs'`, and the journey clicks them by position (`.advice-tabs .tab:nth-child(n)`,
     1 to 5), never by text. Open tab 2 and expect "ذهب" and "40".
     - `fill('newMoney', '20000')` and expect "الخطة دي بتقرّبك" (unit case A: `partial`).
     - `fill('allowSells', true)` and expect "الخطة دي ترجّع محفظتك" and "سجّل البيع" (unit case A2: `plan` with a
       gold sale).
     - Do not assert on "بيع" or "شراء" alone: the checkbox label already contains "البيع".
  4. Open tab 3. `fill('business', 'حلال')`, then fill `interestDebt` 900, `denominator` 3000, `interestDeposits` 450,
     `impermissibleIncome` 37 and `totalRevenue` 3000. Expect "متوافق حسب النسب دي" and "1.24". Then
     `fill('dividends', '1234.56')` and `fill('pct', '2.5')`, and expect "30.86".
  5. Open tab 4. Expect "التوزيع المستهدف" and "إعادة التوازن". Stub the clipboard first (`Object.defineProperty(navigator,
     'clipboard', { value: { writeText: async () => {} }, configurable: true })`), then click "انسخ" and
     `expectToast('اتنسخت')`.
  6. Open tab 5. Expect the section titles and "افتراض من ميزان".
  7. `goto('investments')`, click "افتح النصايح", and expect "قبل ما تستثمر" (the advice view opened). Then
     `goto('dashboard')` and expect "نصيحة استثمار" and "حدد ملفك الاستثماري". `finishOnboarding` leaves `riskAnswers`
     null, and nothing before `risk-profile` applies to this fixture, so that is what `pickDashboardAdvice` returns.
  8. Repeat the main checks in fake-Claude mode (`openApp({ claude: true })`). The hash is `#advice` and never one of
     `settings, sidebar, customize, upgrade, downloads, comment-*`.
  9. Take the screenshots `advice-tips.png`, `advice-balance.png` and `advice-screen.png`.

  `errors` must stay empty.

### 15.5 Claude (domain agent, after the §14 agent's edits to these files have landed)
- **`src/claude/summary.js`**: add an optional `investing` section (no change to `SUMMARY_VERSION`: the change is
  additive), built from `getAdvice(state, today)` and kept under ~4 KB:
  `investing: { currency, profile: { key, label, source: 'quiz'|'default'|'custom' }, target: { [cls]: pct (1 dp) },
  longTerm: { value, maxAbsDriftPct (1 dp), bandPct, withinBand }, readiness: { ready, items: [{ id, status }] },
  rebalance: { status, buys: [{ assetClass, amount }], exits: [{ id, name, value }] }, contribution: { amount, source },
  concentration: [{ kind, id, label, pct (1 dp), limitPct }], advice: [{ id, tone, title, body (≤ 200 chars) }] (top 5),
  sources: [{ id, name, url }] (verified only: the sources cited by the advice rows shown), basis:
  'mizan_calculations_and_defaults' }`.
  Test it in `tests/unit/claude-summary.test.js` (shape, size, and only verified sources).
- **`src/claude/assistant.js`** has these tools (results ≤ 32 KB via `fitResult`, amounts in base minor units):
  - `getInvestmentAdvice()` → `{ currency, ready, readiness: [{ id, status, title }], advice: [{ id, tone, title, body,
    provenance }], concentration, sources }`.
  - `getRebalancePlan({ newMoney?: integer minor ≥ 0, allowSells?: boolean })` → the compact `rebalancePlan` (status,
    target, before and after drift rows with 1 dp, exits, sells, buys, leftover and notes).
  - `screenStock({ business, interestDebt, interestDeposits, denominator, denominatorKind, impermissibleIncome,
    totalRevenue })` → the `screenStock` result plus `note: 'commonly cited ratios used as Mizan defaults; screening
    methods differ; not a fatwa'`.

  Tests (in `tests/unit/assistant.test.js`): each tool's output shape and size, and that `screenStock` validates its
  input.
- **`ASSISTANT_RULES`**: add an INVESTING block in English:
  - "Base investment advice on getInvestmentAdvice, getRebalancePlan and screenStock."
  - "Name a source only when it appears in a tool result's sources list, with its link; otherwise say the number is a
    Mizan calculation or default (حساب أو افتراض من ميزان)."
  - "Never attribute a number or ruling to AAOIFI, the Fiqh Academy, Dar al-Ifta, a regulator, an exchange or a firm
    unless that source is listed."
  - "Never recommend a specific stock, fund, bank or product."
  - "Where scholars differ, give both views briefly."
  - Returns are expected, never guaranteed.
- **`docs/claude-guide.md`**: document the `investing` summary section and the three tools.

### 15.6 State
**No state change in this release.** Screen results are applied through the existing `holding/update` (`patch: {
purificationPct, shariaStatus }`). Inputs (`newMoney`, `allowSells`, screen and calculator fields, `tab`) live in
`ctx.viewState`. The memo is in `getAdvice`, not in `derive.js` or the store. These are deferred proposals, not part of
this release, for after §13 merges:
- `DEBT_KINDS.interest = { label: 'قرض بفايدة (بنك / بطاقة ائتمان)' }`. It needs edits in `constants.js`, `debtForm.js`
  (option and hint) and `debts.js` (`KIND_LABEL`). There is no migration, because `pick()` and `reqEnum` accept the new
  key. `investReadiness` already treats `kind === 'interest'` as `todo`.
- `settings.rebalanceBandPct`: a number with 1 ≤ x ≤ 20, default 5, added to `DEFAULT_SETTINGS` and the settings patch
  validation. It is read with the `settingNumber` pattern and passed as `bandPct`. `portfolio.js` would then use it too.

### 15.7 Ownership and sequencing
| agent | creates | edits (only these) |
|---|---|---|
| domain (opus) | `src/core/investDefaults.js`, `src/core/sources.js`, `src/domain/screening.js`, `src/domain/rebalance.js`, `src/domain/advice.js` (+ `readiness.js` if split), `src/domain/policy.js`, `tests/unit/{sources,investDefaults,screening,rebalance,advice,policy}.test.js`, `tests/unit/_investTerms.js` (15.0) | `src/claude/summary.js`, `src/claude/assistant.js`, their tests, `docs/claude-guide.md` |
| content | `src/core/investGuide.js`, `tests/unit/investGuide.test.js` | `src/core/sources.js` (only after a verification pass, entries only) |
| UI (sonnet) | `src/ui/views/advice.js`, `src/ui/advice/{balance,screen,policy}.js`, `src/ui/components/sourceLinks.js`, `src/styles/views/advice.css`, `tests/e2e/journeys/advice.cjs` | `src/ui/app.js`, `src/ui/views/investments.js`, `src/ui/views/dashboard.js`, `src/ui/views/plan.js`, `src/styles/app.css`, `tests/e2e/harness.cjs` (ROUTES) |
- **Order.**
  1. The domain agent first creates `investDefaults.js`, `sources.js` and `tests/unit/_investTerms.js`, so that the
     content agent can import `INVEST_DEFAULTS`, `SOURCES`, `CLAIMS`, `findUnverifiedTerms` and `hasUnnegatedGuarantee`.
  2. The domain modules and the content run in parallel.
  3. The UI starts on the files it creates once the domain exports exist (the signatures above are the contract) and
     `investGuide.js` exports its names.
  4. Shared-file edits and the Claude edits come last.
- **Conflicts with §13 (multi-currency, in progress) and §14 (Claude mode).**
  - §15 never edits these files: `portfolio.js`, `allocation.js`, `liquidity.js`, `insights.js`, `goals.js`, `debts.js`,
    `zakat.js`, `purification.js`, `reports.js`, `ledger.js`, `derive.js`, `reducer.js`, `schema.js`, `constants.js`,
    `currencies.js`, `fx.js`, `money.js`, `demo.js` and `learn.js`. They are owned by §13, §14 or another agent.
  - It reads §13 shapes defensively (`valueBase ?? value`, `baseCurrency(settings)` from `fx.js`).
  - The tests use only base-currency (EGP) fixtures, so they hold before and after §13. Add one SAR holding case to
    `rebalance.test.js` only once `valueBase` exists.
  - `summary.js` and `assistant.js` (owned by §14) are edited only after the §14 agent has finished. Insert new code, and
    do not reformat existing code.
  - The UI agent makes the six shared-file edits as small inserts, re-reads each file right before editing it, and leaves
    the §13 currency code untouched.
- **Done when:**
  - `npm test`, `npm run check-build` and `node tests/e2e/run.cjs --only advice` pass, plus the existing journeys. If one
    of them counts nav items or "more" entries, update that count for the new route.
  - No §15 file is longer than ~600 lines.
  - `findUnverifiedTerms`, run over the text of every file §15 creates, finds nothing. The exceptions are
    `tests/unit/_investTerms.js` itself and any `sources.js` entries that a verification pass added.
  - `SOURCES` and `CLAIMS` are empty unless a verification pass with quotes has been done.
- **Out of scope (done).** The first review round found older text that named bodies not verified in this run. The
  second round fixed it: the `constants.js` fields (15.0 and "Constants citations" in 15.2), `SHARIA_DISCLAIMER`,
  `EGYPT_IFTA_NOTE`, the source lines of the learn screen and `ASSISTANT_RULES`. §1, §11, §13 and §14 of this SPEC may
  still name IIFA resolution numbers (for example in §11) that were not verified in this run; the registry claims are the
  authority for any number shown in the app.
