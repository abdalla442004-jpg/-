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
  `accountBalance`, `resolveAccountBucket`, `resolveHoldingBucket`, `resolveHoldingPrice(holding, settings, asOf)`,
  `holdingPositions(state, asOf) → {[id]: Position}`, `debtBalances(state, asOf)`, `netWorth(state, asOf)`,
  `txGroup`, `summarizeRange(state, from, to)`, `monthlySummary(state, key)`, `firstActivityDate`,
  `averageMonthlyExpenses(state, asOf, months) → {amount, monthsUsed, source, months}`, `filterTransactions(state, filters)`.
  Position = `{ holdingId, quantity, costBasis, avgCost, realizedGain, income, invested, proceeds, price, value,
  unrealizedGain, firstDate, lastDate, events: [{date, amount}] }` (events: negative = money put in).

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
Rules (§11): zakatable = all account balances (cash is zakatable regardless of account type) + holdings
(value × zakatablePct/100; personal-use jewelry `isPersonalJewelry` counts only when settings.zakatJewelry === 'zakatable')
+ collectible receivables (owed_to_me, not closed, collectible) − deductions (if settings.zakatDeductDebts: amounts the user owes
that are due within 12 months of asOf: installments with dueDate ≤ asOf+365 days minus what is already paid, or the
outstanding of debts without installments whose dueDate is null or ≤ asOf+365). Negative values never reduce below 0.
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
  paidCurrent,                          // Σ zakat txs with hawlKey === currentHawlKey
  remainingCurrent,                     // max(0, due − paidCurrent) (estimate until the hawl is closed)
  records: [{ record, paid, remaining }],   // saved records, newest first
  unpaidRecordsTotal,
  warnings: [{ code: 'missing_price'|'stale_price'|'hawl_not_set'|'below_nisab', message }],   // stale: metalPricesUpdatedAt older than 7 days
}
buildZakatRecord(state, asOf, env) → ZakatRecord   // snapshot for closing the current hawl (uses balances as of min(asOf, dueDate))
zakatPaidFor(state, hawlKey) → minor
suggestHawlStart(state, asOf) → ISO|null           // earliest snapshot month whose netWorth >= nisab value, else asOf if current net >= nisab, else null
```

### 6.3 `purification.js`
```js
computePurification(state, asOf) → {
  items: [{ kind: 'interest'|'holding', holdingId?, label, base, pct, amount }],
  // interest: Σ income txs in categories with dispose:true (100% to dispose)
  // holding:  profit income × purificationPct/100 (+ realized gains × pct when settings.purifyCapitalGains)
  total, paid,            // paid = Σ charity txs with purification:true
  remaining,              // max(0, total − paid)
}
```

### 6.4 `debts.js`
```js
buildInstallments({ total, count, firstDueDate, frequency: 'monthly'|'weekly' }, uid) → [{id, dueDate, amount}]  // exact split, last absorbs remainder via allocateProportional
computeDebts(state, asOf) → {
  items: [{ debt, principal, repaid, outstanding, progressPct,
            schedule: [{ id, dueDate, amount, paid, remaining, status: 'paid'|'partial'|'overdue'|'due_soon'|'upcoming' }],   // repayments applied in dueDate order; due_soon = within 30 days
            nextDue: { date, amount } | null, overdueAmount, isOverdue }],
  owedToMe: [...], iOwe: [...],                       // open (not closed), sorted by next due
  totals: { receivable, payable, collectibleReceivable, overdueReceivable, overduePayable },
  upcoming: [{ debt, date, amount, overdue }],        // next 30 days + overdue, both directions, sorted
}
```
A debt with no installments uses `dueDate` as a single due point for its outstanding amount.

### 6.5 `goals.js`
```js
horizonFor(monthsLeft) → 'short'|'medium'|'long'          // <=12, <=36, else
computeGoals(state, asOf) → [{ goal, current, remaining, progressPct, monthsLeft (null if no date),
  monthlyRequired, horizon, status: 'done'|'overdue'|'on_track'|'behind'|'no_date', linkedAccounts, linkedHoldings }]
  // on_track if current >= targetAmount × elapsed/total × 0.9 (elapsed from goal.createdAt date to asOf, total to targetDate)
  // sorted: priority asc, then targetDate asc; archived excluded
```

### 6.6 `budget.js`
```js
getBudgetAmount(state, monthKey, categoryId) → minor|null    // month override ?? default ?? null
computeBudget(state, monthKey, asOf) → { month, items: [{ category, budget, spent, remaining, pct,
  status: 'ok'|'warning'|'over' }],        // only categories with a budget; warning >= 80%
  totals: { budget, spent, remaining, pct }, unbudgetedSpent, daysLeft, dailyAllowance }
suggestBudget(state, asOf) → { [catId]: minor }   // avg of last 3 complete months per expense category, rounded up to 50 EGP; omit zeros
rule503020(incomeMinor) → { needs, wants, savings }
```

### 6.7 `recurring.js`
```js
nextOccurrence(dateISO, rule) → ISO          // weekly: +7×interval days; monthly: addMonths with anchor = day of rule.startDate; yearly: +12×interval months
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
  records, and **yearly** recurring expenses due within 30 days (monthly ones are already in the average).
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
(danger, advise exit and purification); purification remaining > 0; debts overdue/due ≤ 7 days; recurring pending;
backup reminder (lastBackupAt older than backupReminderDays, or never with ≥ 20 transactions); Ramadan
(Hijri month 9) zakat al-fitr reminder; no transactions in the last 3 days (gentle nudge); positive "all good" when
nothing else.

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
next dispatch. Undo stack: 30 states. Destructive actions (`state/replace`, `state/reset`) save a backup first.

## 8. Data layer (`src/data/*`)

- `storage.js`: `openStorage({ name = 'mizan' }) → Promise<Storage>` tries IndexedDB, then localStorage, then memory.
  `Storage = { kind: 'indexeddb'|'localstorage'|'memory', load(), save(state), saveBackup(state, reason),
  listBackups() → [{ id, createdAt, reason, size }], loadBackup(id), deleteBackup(id), clear(),
  requestPersistence() → Promise<boolean> }`; keep the newest 10 backups. `createMemoryStorage(initial)` for tests.
  Must work on `file://` in Chromium/Edge. Broadcast saves on a `BroadcastChannel('mizan')` when available.
- `filelink.js` (optional File System Access API, Chrome/Edge desktop): `fileLinkSupported()`, `linkDataFile()`,
  `unlinkDataFile()`, `linkedFileInfo() → { linked, name, permission }`, `ensurePermission()`, `writeLinkedFile(text)`,
  `openDataFile() → text`. Handle stored in IndexedDB. Everything degrades gracefully when unsupported.
- `backup.js`: `serializeBackup(state, now) → string` (wrapper `{ app: 'mizan', format: 1, exportedAt, schemaVersion,
  state }`), `parseBackup(text) → { ok, state, warnings } | { ok: false, error }` (accepts wrapper, raw state, or an
  encrypted wrapper → `{ ok: false, encrypted: true }`), `encryptBackup(text, password)` / `decryptBackup(text, password)`
  (WebCrypto PBKDF2 + AES-GCM; works in Node 22 via globalThis.crypto), `transactionsToCSV(state, txs?) → string`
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
  Gregorian year); all cash and cash-like holdings are zakatable; trade/investment gold & silver at market value;
  personal jewelry per the user's madhhab setting (default: exempt, majority view); stocks/funds by `zakatablePct`
  (default 100% as a precaution; the user may lower it to the company's zakatable-asset ratio for long-term holdings);
  personal-use/rental real estate 0% (rent saved is already cash); collectible receivables included; debts due within
  the year deducted (setting); zakat is due only if net ≥ nisab on the hawl date.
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
