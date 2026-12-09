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
              drift: [{ assetClass, label, currentPct, targetPct, diffPct, diffAmount }], maxAbsDriftPct, needsRebalance },  // needsRebalance when maxAbsDriftPct > 5 and value > 0
  maturities: [{ holding, maturityDate, daysLeft, value }],            // maturity within 60 days or overdue, sorted
  noncompliant: [items with shariaStatus 'noncompliant'], review: [...'review'],
}
```
totalReturn = unrealized + realized + income; totalReturnPct = totalReturn / invested × 100 (invested = position.invested;
0 if none). XIRR events = position.events + terminal value at asOf (if value > 0).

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
nisabInfo(settings) → { basis, grams, pricePerGram, value, missingPrice }   // gold: 85 × gold24; silver: 595 × silver
zakatRate(settings) → pct                                                   // hijri 2.5, gregorian 2.577
hawlInfo(state, asOf) → { startDate, dueDate, daysLeft, status: 'not_set'|'running'|'due', calendar, dueDateHijri }
   // dueDate = addZakatYear(startDate, calendar); status 'due' when asOf >= dueDate
computeZakat(state, asOf) → {
  asOf, nisab: nisabInfo, rate,
  items: [{ kind: 'account'|'holding'|'receivable'|'deduction', id, label, value, pct, zakatable, note }],
  totals: { cash, investments, receivables, gross, deductions, net },
  aboveNisab, due,                      // due = aboveNisab ? percentOf(net, rate) : 0
  hawl: hawlInfo,
  currentHawlKey,                       // hawl.dueDate or null
  paidCurrent,                          // zakatPaidFor(state, currentHawlKey, asOf) (tagged + attributed untagged payments)
  remainingCurrent,                     // max(0, due − paidCurrent) (estimate until the hawl is closed)
  records: [{ record, paid, remaining }],   // saved records, newest first
  unpaidRecordsTotal,
  warnings: [{ code: 'missing_price'|'stale_price'|'hawl_not_set'|'below_nisab', message }],   // stale: metalPricesUpdatedAt older than 7 days
}
buildZakatRecord(state, asOf, env) → ZakatRecord   // snapshot for closing the current hawl (uses balances as of min(asOf, dueDate))
zakatPaidFor(state, hawlKey, asOf = END_OF_TIME) → minor   // payments dated <= asOf attributed to that hawl (rules above)
suggestHawlStart(state, asOf) → ISO|null           // earliest snapshot date (<= asOf; undated: start of its month) whose zakatable
                                                   // net (the computeZakat base) >= nisab, else asOf if today's net >= nisab, else null
```
`below_nisab` wording: hawl due → no zakat for this hawl; hawl not set → the hawl starts on the day the wealth reaches the
nisab; running hawl → states the applied Hanafi view (nisab at the start and end of the hawl) and the majority view (the
hawl lapses whenever the wealth falls below the nisab and restarts when it reaches it again). A record built below the
nisab notes that the hawl lapses and a new one starts only when the wealth reaches the nisab again.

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
```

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
  emergency: { accounts: [{account, balance}], holdings: [{holding, value}], current, target, gap, targetMonths,
               coverageMonths, status: 'none'|'building'|'complete' },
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
  outstanding). A recurring item's label is `name (frequency label)`.
- `operating`/`emergency`/`idle` resolve buckets with `activeGoalIds(state)`: money linked to an archived goal is counted
  in its own bucket again.
- idle.amount = max(0, available − target − obligations.total); deficit = max(0, target + obligations.total − available).
  If `needsEstimate`, idle.amount = 0 (never call everything idle before we know the user's spending).
- idle.byAccount: take the idle amount from operating accounts with the largest balances first (bank and wallet
  before cash on ties), never more than an account's balance.
- emergency: accounts with bucket 'emergency' + holdings with bucket 'emergency'. target = avg × emergencyMonths.
  status: none (current 0), building, complete (gap 0 and target > 0).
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
netWorthSeries(state, asOf, months = 12) → [{ month, label, netWorth, cash, investments }]  // snapshots + current month computed live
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
target (current month, after day 20 or previous month); budget overruns; zakat due/overdue/approaching (≤30 days)
and hawl not set; missing/stale metal prices; maturities ≤ 14 days; rebalance needed; noncompliant holdings
(danger: exiting is required, give away the impermissible returns and keep the capital); purification remaining > 0;
a holding with profits and no purification percentage (`purification-pct-missing`, info, action route investments with
`{ holdingId }`); debts overdue/due ≤ 7 days; recurring pending;
backup reminder (lastBackupAt older than backupReminderDays, or never with ≥ 20 transactions); Ramadan
(Hijri month 9) zakat al-fitr reminder (for yourself and everyone you support, before the Eid prayer); no transactions
in the last 3 days (gentle nudge); positive "all good" when nothing else.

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
| `settings/update` | `{ patch }` | shallow merge; `expectedReturns`, `metalPrices` merged one level; validate ranges (pcts 0–100, emergencyMonths 0–24, payday 0–31, digits latn/arab, theme, nisabBasis, zakatCalendar, zakatJewelry); setting any metal price sets `metalPricesUpdatedAt = env.today` |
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
| `holding/setPrice` | `{ id, price, date }` | price > 0; sets price/priceDate; upserts prices[] by date (max 120 kept) |
| `budget/set` | `{ month: 'default'|'YYYY-MM', categoryId, amount: minor|null }` | null deletes |
| `budget/copy` | `{ from, to }` | copies a month's overrides |
| `recurring/add` / `recurring/update` / `recurring/delete` | | template validated like a tx |
| `recurring/post` | `{ id, date, amount? }` | adds tx from template (recurringId), sets nextDate = nextOccurrence(date) |
| `recurring/skip` | `{ id }` | advances nextDate |
| `goal/add` / `goal/update` / `goal/delete` | | delete clears goalId on accounts/holdings |
| `debt/add` | `{ debt, cash?: { accountId, amount, date } }` | with `cash`, also adds a lend (owed_to_me) or borrow (i_owe) tx atomically |
| `debt/update` / `debt/delete` | | delete refused if referenced by txs |
| `zakat/closeHawl` | `{ record }` | push makeZakatRecord(record); set settings.hawlStartDate = record.hawlEnd |
| `zakat/deleteRecord` | `{ id }` | |
| `snapshot/upsert` | `{ snapshot }` | by month |
| `state/replace` | `{ state }` | migrate + validateState; throw ValidationError listing the first errors |
| `state/reset` | `{}` | createEmptyState |

Entity input is validated, never silently coerced: a field that is present must be valid (account `openingBalance` integer,
`type`/enums known, dates ISO, pcts 0–100, holding quantities/costs/prices finite and >= 0, goal `targetAmount` integer,
debt `kind`/dates, zakat record figures integers >= 0 and rate 0–100, no duplicate `hawlEnd`); absent fields take defaults.
Amounts above 1e13 minor units (quantities above 1e12) are refused so sums never lose precision. `settings/update` accepts
only keys of `DEFAULT_SETTINGS`, with type checks (booleans, currency string, customAllocation 0–100 summing to 100, ...).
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
createStore({ storage, env? }) → {
  init(): Promise<state>,       // load → migrate → (empty state if none); then maintenance: post due recurring rules with autoPost
                                //   (up to today), upsert this month's snapshot, daily auto-backup via storage.saveBackup
  getState(), dispatch(action) → state (throws ValidationError), subscribe(fn(state, action)) → unsubscribe,
  undo() → boolean, canUndo(), flush(): Promise, status(): { kind, saving, lastSavedAt, error },
  onStatus(fn) → unsubscribe, storage,
}
```
env defaults: `{ uid, now: () => new Date().toISOString(), today: () => todayISO() }` (functions, called per action).
Saves are debounced (400 ms) and serialized; on failure keep the state in memory, set `error` (Arabic) and retry on the
next dispatch. Undo stack: 30 states.
Data safety (the store never writes over data it could not read or that changed under it):
- A failed initial load (retried `loadRetries` times for non-corrupt errors), corrupt/invalid stored data, or a degraded storage
  (`storage.degraded`) makes the store read-only (`status().readOnly`): edits stay in memory but nothing is written. `dispatch`
  does not release it; only `state/replace` / `state/reset` (explicit import or reset), `startFresh()` or a successful `reload()`.
  Corrupt text is preserved first (`storage.saveRawBackup(text, 'corrupt')`, or `saveBackup(raw, 'corrupt')` for parsed data).
  Stored data must pass `validateState` (ledger-consistency errors tolerated); otherwise it is treated as corrupt, and the
  start-up maintenance is wrapped so the app always boots (`status().warning` on failure). No auto backup while read-only.
- Destructive actions (`state/replace`, `state/reset`) take a safety backup first; the new state is NOT persisted until that
  backup succeeded (retried on the next save; failure sets `status().error`, and `undo()` returns to the backed-up state).
- Multi-tab: before each save the store compares `storage.lastSavedAt()` with the value it last loaded/saved; a mismatch (or an
  `onExternalSave` event while there are unsaved local changes) sets `status().stale` and refuses `dispatch`/saves until
  `reload()`. An external save with no local changes is adopted silently (`{ type: 'state/external' }` to subscribers).
- Extra API: `startFresh() → boolean`, `reload() → Promise<boolean>`, `dispose()`. `status()` also has `readOnly`, `stale`, `warning`.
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
  state }`), `parseBackup(text) → { ok, state, warnings } | { ok: false, error }` (accepts wrapper, raw state, or an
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
- Profit-sharing returns are always called "متوقع" (expected), never guaranteed.
- Zakat: nisab = 85 g of 24K gold (default) or 595 g silver; rate 2.5% per Hijri year (2.577% when the user chooses the
  Gregorian year); all cash and cash-like holdings are zakatable, except riba interest and impermissible profit waiting
  to be given away (not owned: deducted from the base, always); trade/investment gold & silver at market value;
  personal jewelry per the user's madhhab setting (default: exempt, majority view); stocks/funds by `zakatablePct`
  (default 100% as a precaution; for long-term holdings the user may lower it to the company's zakatable-asset ratio,
  IIFA resolutions 28 (3/4) and 120 (3/13); 0% when the company or fund pays the zakat itself); a business share by its
  zakatable assets only (cash, stock at market value, collectible receivables, minus its near debts; no zakat on
  equipment and premises); real estate bought with the intent to trade (resell for profit) at market value (100%) even
  before it is offered for sale, personal-use/rental real estate 0% (rent saved is already cash); collectible
  receivables included; debts due within the year, negative balances (overdraft, card) and unpaid zakat of earlier hawls
  deducted (setting); zakat is due only if net ≥ nisab on the hawl date; a hawl that ends below the nisab lapses and a
  new one starts when the wealth reaches the nisab again.
- Riba interest received is not income: it is tracked separately (`dispose` category) and must be given away to
  public-benefit causes without intending reward; purification of stock income by `purificationPct`.
- Debts: documented (Al-Baqarah 2:282); qard hasan has no increase; murabaha/installment purchases are fine at a fixed
  sale price with no late-payment interest.
- Always show `SHARIA_DISCLAIMER` where rulings are explained, and the Egypt Dar al-Ifta note in the learn guide.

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
As built: two extra accounts (an old conventional bank account that receives riba interest, and a cash "حصّالة العمرة"
linked to the umra goal); the gold holding is linked to the car goal; net worth is ~303,000 EGP, below the gold nisab
(85 g × 24K ≈ 561,000) but above the silver nisab (595 g × ~78 ≈ 46,400), so the demo uses `nisabBasis: 'silver'`.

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
  rate); nisab = 85 g × gold24 (or 595 g × silver) converted from `metalPricesCurrency` to base; records store `currency`;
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
  units with a floor of 10 units, `roundingStep` to whole units with a floor of 1 unit). `settings/update` rejects `currency`
  and `fxRates` (use the dedicated actions).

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
  `user = useCapability('user')`, `uid = await user?.id()`. With `db` and `uid`: `openDbStorage(...)` (§14.2). Otherwise fall back
  to `openStorage()` (local) and show a persistent banner: "البيانات محفوظة على الجهاز ده بس — سجّل دخولك في Claude عشان تتحفظ في حسابك".
  Device id: `localStorage['mizan-device']` best-effort, else a fresh `uid('dev')` per load.
- Claude mode differences: no service worker; downloads go through the `downloads` capability (`downloads.save({ filename, data })`,
  only on an explicit click; handle rejection with a toast); the router writes plain `#route` hashes (the artifact URL only
  carries a plain `#name`); route params live in memory (`#/route?k=v` is still accepted when read). The File System Access
  "linked file" feature is hidden.

### 14.2 `src/data/dbstorage.js` — the `db` Storage adapter
`openDbStorage({ db, uid, deviceId, now? }) → Promise<Storage>` with `kind: 'claude'`, implementing the full Storage interface of
§8 (`load, lastSavedAt, save, saveBackup, saveRawBackup, listBackups, loadBackup, loadRawBackup, deleteBackup, clear,
requestPersistence, onExternalSave, degraded:false, fallbackReason:null`) so `createStore` works unchanged.
Layout (all paths under `P = 'data/users/' + uid`; segment parity per the db grammar):
- `P/profile` (doc) → `{ app: 'mizan', format: 1, schemaVersion, meta, settings, budgets, savedAt, writer, docs }` where
  `docs` maps every data doc id to the `savedAt` of its last write (`{ accounts: '…', 'tx:2026-12': '…', … }`).
- `P/accounts`, `P/categories`, `P/holdings`, `P/recurring`, `P/goals`, `P/debts`, `P/zakatRecords`, `P/snapshots` (docs) →
  `{ items: [...], savedAt, writer }` (`fxRates` live in `settings`).
- Transactions: collection `P/lists/tx`, one doc per month of `tx.date`: id `YYYY-MM` → `{ month, items: Tx[] (sorted by date,
  createdAt), savedAt, writer }`. A month whose serialized doc would exceed 200,000 bytes is split into `YYYY-MM`, `YYYY-MM_2`,
  `YYYY-MM_3`… (readers merge every doc whose id starts with the month). Empty months are deleted.
- `writer` is the device id; `savedAt` is the ISO time of the save that wrote the doc.
Rules:
- **load()**: read `P/profile`. Missing with `metadata.fromCache === false` → `null` (first run). Missing but `fromCache` true, or
  any read error → throw a transient error (never report "nothing stored" unless the server said so). Then read the 8 entity docs
  and `P/lists/tx` (one collection `get()`), and assemble the state object (top-level keys exactly as §4). Consistency: if a doc
  is newer than `profile.docs` records (another device is mid-save), wait ~400 ms and re-read (up to 5 tries), then use what was
  read. A doc whose body is not the expected shape throws `{ corrupt: true, rawJson }` with the raw text.
- **save(state)**: serialize each doc; compare with the JSON last loaded/written for that doc and write only the changed ones
  (`set`), one at a time, awaiting each; delete docs that no longer have data; write `P/profile` LAST (with the new `docs` map and
  `savedAt`). Resolve with `savedAt`. Any rejection maps to an Arabic Error (`quota_exceeded` → "مساحة بيانات ميزان في Claude
  اتملت…", `revoked`/`not_granted` → read-only message, `invalid_argument` on size → split or a clear message). Never write
  during `load()`, from a snapshot callback, or with unchanged content.
- **lastSavedAt()**: one `get()` of `P/profile` → `savedAt` (null if missing). Cheap: the store calls it before every save.
- **onExternalSave(fn)**: ONE `onSnapshot` on `P/profile`; a delivery with `hasPendingWrites === false` and a `savedAt` different
  from the last one this adapter loaded or wrote calls `fn({ savedAt })` (debounced 300 ms). Returns unsubscribe. The store
  already adopts external saves when it has no local changes and marks itself stale otherwise (§7.2).
- **Backups** live in the db too (local browser storage is unreliable inside Claude): collection `P/lists/backups`; meta doc `<id>`
  `{ createdAt, reason, size, day?, chunks }` + chunk docs `<id>.0`, `<id>.1`… each holding ≤ 200,000 chars of the backup JSON
  string (`{ part, text }`). Quotas per reason: `auto` 2, `before-replace` 2, `before-reset` 2, `corrupt` 2, any other 3 (oldest
  deleted with their chunks). `saveRawBackup` stores the raw text the same way. `listBackups()` reads only meta docs
  (`where('kind', '==', 'meta')`).
- **clear()** deletes the profile, entity docs, tx docs and backups of this uid only. `requestPersistence()` → true.
- 10 s loading rule: `openDbStorage` resolves at once; `load()` rejects after 15 s without a server answer (transient), so the
  store goes read-only with a retry banner instead of hanging. Never reload the page to recover.
- Tests use `tests/unit/_fakedb.js`: an in-memory implementation of the db surface used (`doc/collection/get/set/update/delete/
  where/orderBy/limit/onSnapshot`, frozen snapshots with `exists`, `data()`, `metadata { fromCache, hasPendingWrites }`, path
  parity checks, 256 KiB body limit, error injection, a `fromCache` mode). Cover: first run, round trip of the demo state,
  diff saves (only changed docs written), month chunking and merge, deletes, external save detection (and echo suppression),
  mid-save consistency retry, corrupt doc, quota error mapping, backups with chunks and quotas, clear().

### 14.3 Claude in chat: summary + inbox (`src/claude/summary.js`, `src/claude/inbox.js`)
- **Summary doc** `P/summary`: the page writes a compact, human-readable snapshot of what it computed, so Claude in any chat answers
  with the app's own numbers: `{ updatedAt, today, baseCurrency, fx, netWorth, accounts: [{ id, name, type, currency, balance,
  balanceBase }], month: { key, income, expenses, net, savingsRatePct, topCategories: [{ id, name, amount }] }, budgets: [...],
  liquidity: { available, target, idle, deficit, emergency: { current, target, coverageMonths } }, zakat: { status, due,
  remaining, hawlEnd, nisab }, purification: { remaining }, goals: [{ id, name, current, target, pct, targetDate }], debts: [...],
  upcoming: [...next 30 days], insights: [{ severity, title }] (top 5), categories: [{ id, name, kind }], holdings: [{ id, name,
  assetClass, currency, value }] }` (amounts in minor units, each with its currency). `buildClaudeSummary(state, d, today)` is pure
  (tested); the app writes it debounced (5 s) only when its JSON changed, never more than once a minute.
- **Inbox** collection `P/lists/inbox`: Claude (from a chat) adds one doc per request: `{ id, createdAt, source: 'claude', note,
  status: 'pending', action: { type, payload } }` where `action` is a reducer action (§7.1) from this whitelist: `tx/add`,
  `tx/update`, `tx/delete`, `account/add`, `account/update`, `holding/add`, `holding/update`, `holding/setPrice`, `goal/add`,
  `goal/update`, `debt/add`, `debt/update`, `recurring/add`, `recurring/update`, `budget/set`, `settings/update` (only
  `metalPrices`, `metalPricesUpdatedAt`) and the currency actions of §13 (`fx/setRate`) — use the reducer's real action names.
  `createInboxProcessor({ db, uid, store, toast })`: subscribes to `P/lists/inbox` where `status == 'pending'`; when the store is
  writable and initialized it dispatches each pending action in `createdAt` order through `store.dispatch` (full validation),
  then updates that doc to `status: 'applied'|'rejected'`, `error` (Arabic, from ValidationError), `appliedAt`, `resultId` (id
  of the created entity when any). Never applies an action twice (marks the doc first in memory by id; skips ids already handled
  this session). Applied/rejected docs older than 30 days are deleted (at most 20 per run). The app shows one toast
  "سجّلت N عمليات من Claude" with an undo action for the batch and lists them in Settings → "ميزان مع Claude".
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
  `getCategoryBreakdown({ from, to })`, `getHolding({ id })`, `getZakatDetails()`, `getLiquidityPlan()`,
  `draftTransaction({...})` (returns a draft that the UI shows as a confirm card; it never writes). `cache: false`,
  `modelTier: 'default'`, Stop button, "Thinking…" until text streams, errors mapped with `claudeErrorMessage`. The page keeps
  the last 20 turns (drops the oldest, never the instructions turn).
