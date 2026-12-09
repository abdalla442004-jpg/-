# Guide for Claude: working with the user's Mizan (ميزان) data from a chat

Audience: Claude, in any future chat of the user who owns a Mizan artifact. Mizan is an Arabic (RTL), offline-first,
Sharia-compliant personal finance app for an Egyptian user. It runs as a private Claude artifact, keeps its data in the
artifact database, and holds money in two currencies: Egyptian pound (EGP, 100 qirsh) and Saudi riyal (SAR, 100 halala).

The page itself is the only writer of the data documents. From a chat you do two things only:

1. READ the numbers (start with the summary document).
2. QUEUE requests in the inbox. The open page validates and applies them, then writes the result back.

Answer the user in the language and tone they use (usually Egyptian Arabic, short and warm).

## 1. Find the artifact and the user id

1. List the user's artifacts and pick the one whose title contains "ميزان" (`list_artifacts`, optionally with `query: "ميزان"`).
   If several match, prefer the one most recently changed; if it is still ambiguous, ask the user which one.
2. Get the user id with `db_whoami` for that artifact. Call it `<uid>`.
3. Every path below is under `data/users/<uid>/`. The segments alternate document / collection:
   `data/users/<uid>/summary` is a document, `data/users/<uid>/lists/inbox` is a collection and `.../lists/inbox/<id>` a document.

If the artifact has no data yet (first run), `summary` does not exist: tell the user to open Mizan once and finish the setup.

## 2. Read the summary first

Read the document `data/users/<uid>/summary` (`db_get`). It is written by the page a few seconds after anything changes,
so it can be a minute behind; check `updatedAt` and `today`. All amounts are integers in MINOR units
(100 = 1 pound or 1 riyal). Divide by 100 before you show a number.

```
{ v, app: 'mizan', updatedAt, today, baseCurrency: 'EGP', note,
  fx:        { base, rates: [{ currency, egpPerUnit, date, estimated, stale, missing }] },
  netWorth:  { currency, total, cash, investments, receivables, liabilities, byCurrency? },
  accounts:  [{ id, name, type, currency, balance, balanceBase }],
  month:     { key, currency, income, expenses, giving, net, savingsRatePct, topCategories: [{ id, name, amount }] },
  budgets:   { currency, total: { budget, spent, remaining }, items: [{ id, name, budget, spent, remaining, status }] },
  liquidity: { currency, available, target, idle, deficit, lostMonthlyProfitIfIdle,
               emergency: { current, target, coverageMonths, targetMonths } },
  zakat:     { currency, status, aboveNisab, due, remaining, paid, hawlEnd, hawlEndHijri, nisab, nisabBasis },
  purification: { currency, remaining },
  goals:     [{ id, name, currency, current, target, pct, targetDate, status }],
  debts:     [{ id, direction, person, kind, currency, outstanding, outstandingBase, nextDue, overdue }],
  upcoming:  [{ date, kind: 'recurring'|'debt'|'zakat', title, type, pending, amount, currency }],
  insights:  [{ id, severity, title, message }],
  categories:[{ id, name, kind: 'income'|'expense' }],
  holdings:  [{ id, name, assetClass, currency, value, valueBase }] }
```

Meaning of the fields you will use most:

- `balance` is in the account `currency`; `balanceBase` is the same amount in `baseCurrency`. Every section that has a
  `currency` field is in that currency. Fields ending in `Base` are in `baseCurrency`.
- `liquidity.idle` is "الفلوس المركونة": money above the operating cash and emergency-fund targets that earns nothing.
  `deficit > 0` means the user is below the operating target.
- `zakat.remaining` is what is still unpaid for the current hawl (lunar year); `hawlEnd` is the due date.
- `goals[].status`: `on_track`, `behind`, `overdue`, `done`, `no_date`.
- Use the ids from this document (`accounts[].id`, `categories[].id`, `holdings[].id`, `debts[].id`, `goals[].id`) for
  every request. Never guess or invent an id.

### 2.1 The `investing` section (optional)

Present when Mizan could build its investment advice (SPEC 15.5); a summary written by an older version has no
`investing`. It stays under 4 KB. Money is in minor units of `investing.currency` (the base currency); percentages have
1 decimal.

```
investing: { currency,
  profile:       { key: 'conservative'|'balanced'|'growth'|null, label, source: 'quiz'|'default'|'custom' },
  target:        { [assetClass]: pct },                      // the user's target allocation
  longTerm:      { value, maxAbsDriftPct, bandPct, withinBand },
  readiness:     { ready, items: [{ id, status }] },
  rebalance:     { status, buys: [{ assetClass, amount }], exits: [{ id, name, value }] },
  contribution:  { amount, source: 'savings'|'target'|'none' },
  concentration: [{ kind: 'holding'|'class', id, label, pct, limitPct }],
  advice:        [{ id, tone, title, body, sourceIds? }],    // the top 5 items; body is at most 200 chars
  sources:       [{ id, name, publisher, title, url }],      // verified sources cited by those items
  basis: 'mizan_calculations_and_defaults' }
```

- `readiness.items[].id` is one of `liquidity`, `emergency`, `interest_debt`, `zakat_purification`, `soon_money` and
  `risk_profile`. `ready` is true only when nothing blocks investing; when it is false, start with what blocks it.
- `rebalance.status` is one of `empty`, `balanced`, `plan`, `partial`, `needs_sells` (reaching the target needs a sale
  the user has not agreed to) and `needs_cash`. `exits` are non-compliant holdings to leave in full: only their capital
  goes back into the plan, and the profit is purified.
- Every number in this section is a Mizan calculation from the user's data or a Mizan default (`basis`). `sources` holds
  verified sources only. An advice item lists in `sourceIds` the ones that back its principle; they do not back Mizan's
  numbers. Name an outside body only when it is in `sources`, and give its `url`. Otherwise say the number is
  "حساب أو افتراض من ميزان". Never recommend a specific stock, fund, bank or product. Returns are expected, never
  guaranteed.
- The assistant inside the page ("اسأل ميزان") has three more tools. They run in the page only; a chat cannot call them.
  - `getInvestmentAdvice()` returns readiness with titles, every advice item with its `provenance` and `sourceIds`, the
    concentration checks and the sources.
  - `getRebalancePlan({ newMoney?, allowSells? })` returns the whole rebalancing plan: drift rows before and after,
    exits, sells, buys, leftover and notes. `newMoney` is in base minor units, and sales are planned only with
    `allowSells: true`.
  - `screenStock({ business, interestDebt, interestDeposits, denominator, denominatorKind, impermissibleIncome,
    totalRevenue })` screens one company with its own figures against Mizan's default ratios. Its note names a source,
    with its link, only when a verified source states those exact ratios. Screening methods differ, and the result is
    not a fatwa.

  From a chat, use this section. For a plan with new money, or for a stock screen, send the user to the
  "نصايح الاستثمار" screen in Mizan.

## 3. Read the raw documents for detail (only when the summary is not enough)

Layout under `data/users/<uid>/` (SPEC 14.2). Read only; never write these.

| Path | Content |
| --- | --- |
| `profile` | `{ app, format, schemaVersion, meta, settings, budgets, savedAt, writer, docs }`. `settings.currency` is the base currency, `settings.fxRates` the saved rates `[{ date, currency, rate }]` (rate = EGP per 1 unit). |
| `accounts`, `categories`, `holdings`, `recurring`, `goals`, `debts`, `zakatRecords`, `snapshots` | `{ items: [...], savedAt, writer }` |
| `lists/tx/<YYYY-MM>` (a collection of month documents; a big month may also have `YYYY-MM_2`, `YYYY-MM_3`...) | `{ month, items: [Tx], savedAt, writer }` sorted by date |
| `summary` | the compact snapshot of section 2 |
| `lists/inbox/<id>` | your requests and their results (section 4) |
| `lists/backups/...` | backups; ignore them |

Transaction shape (`Tx`): `{ id, type, date: 'YYYY-MM-DD', amount (minor units, > 0), accountId, note, categoryId?, toAccountId?,
toAmount?, holdingId?, quantity?, debtId?, hawlKey?, purification?, direction?, createdAt, updatedAt }`.
A transaction amount is in the currency of its `accountId`. A transfer between accounts of different currencies also has
`toAmount`, the amount received in the currency of `toAccountId`.

To answer "how much did I spend on X in month M" read `lists/tx/<M>` and add up the matching `expense` items (minor units,
check each account's currency; do not add EGP and SAR amounts together without converting at the saved rate).

## 4. Queue an action in the inbox

Add ONE document per request at `data/users/<uid>/lists/inbox/<id>` (`db_write`, a new `set`). Choose a fresh id of letters
and digits, for example `c` + a timestamp + a random suffix (`cmgx8k2q41`). Never reuse an id and never overwrite a request.

```
{
  "id": "<same as the document id>",
  "createdAt": "2026-12-09T10:15:00.000Z",       // ISO timestamp, now
  "source": "claude",
  "note": "صرفت 150 ريال بنزين",                   // a short Arabic sentence the user will see
  "status": "pending",
  "action": { "type": "tx/add", "payload": { "tx": { ... } } }
}
```

`action.payload` is the reducer action without its `type`. The page applies pending requests in `createdAt` order, as soon as
Mizan is open and writable (it can be a minute; if Mizan is closed, it happens the next time the user opens it).
The user sees "سجّلت N عمليات من Claude" with an undo button.

Size limits: a request is at most 16 KB, every text at most 500 characters, every list at most 120 items.

### 4.1 Whitelist

Only these `action.type` values are accepted; anything else is rejected:
`tx/add`, `tx/update`, `tx/delete`, `account/add`, `account/update`, `holding/add`, `holding/update`, `holding/setPrice`,
`goal/add`, `goal/update`, `debt/add`, `debt/update`, `recurring/add`, `recurring/update`, `budget/set`, `settings/update`
(only the keys `metalPrices` and `metalPricesUpdatedAt`), `fx/setRate`.
Not allowed from a chat: deleting accounts, goals, debts, holdings or rules, restoring or replacing the state, zakat records, base-currency change.

### 4.2 Rules for every request

- Money is an INTEGER in minor units. 150 riyals = `15000`. Never send floats, strings or "150.50" (use `15050`).
- The currency of a transaction is the currency of its account: do not send a `currency` field on a transaction. Pick the
  account whose `currency` matches what the user said (riyal / ريال = SAR, pound / جنيه = EGP).
- Dates are ISO `YYYY-MM-DD`; timestamps are ISO with `Z`. Use `today` from the summary for "today".
- Ids (`accountId`, `categoryId`, `toAccountId`, `holdingId`, `debtId`, `goalId`) must come from the summary or the raw docs.
- A category must have the same `kind` as the transaction type (`expense` -> an expense category, `income` -> an income category).
- If the user's request is unclear (which account, which amount, which currency), ask them before queuing.

### 4.3 `tx/add` payloads, one per type

`payload: { "tx": { ... } }`. Common fields: `type`, `date`, `amount`, `accountId`, `note` (short Arabic text).

```
// expense (categoryId: an expense category; omit it if none fits and the app files it under "other")
{ "type": "expense", "date": "2026-12-09", "amount": 15000, "accountId": "<SAR account>", "categoryId": "exp_transport", "note": "بنزين" }

// income (accountId = the account that receives it)
{ "type": "income", "date": "2026-12-01", "amount": 1200000, "accountId": "<id>", "categoryId": "inc_salary", "note": "المرتب" }

// transfer, same currency (no toAmount)
{ "type": "transfer", "date": "2026-12-09", "amount": 500000, "accountId": "<from>", "toAccountId": "<to>", "note": "للحصّالة" }

// transfer between currencies: amount in the FROM account currency, toAmount in the TO account currency
// "حوّلت 3000 ريال لأهلي مصر وصلوا 42800 جنيه"
{ "type": "transfer", "date": "2026-12-09", "amount": 300000, "accountId": "<SAR account>", "toAccountId": "<EGP account>", "toAmount": 4280000, "note": "تحويل للأهل" }

// zakat (hawlKey = the hawl end date from summary.zakat.hawlEnd, so the payment counts toward it)
{ "type": "zakat", "date": "2026-12-20", "amount": 757500, "accountId": "<id>", "hawlKey": "2027-01-06", "note": "زكاة المال" }

// charity; purification: true only for disposing of riba interest / impermissible income (not personal charity)
{ "type": "charity", "date": "2026-12-09", "amount": 50000, "accountId": "<id>", "purification": false, "note": "صدقة" }

// profit (income from an investment; the account must be in the holding currency)
{ "type": "profit", "date": "2026-12-09", "amount": 62700, "accountId": "<id>", "holdingId": "<holding id>", "note": "عائد الصندوق" }

// buy / sell (quantity is a plain number of units/grams; the account must be in the holding currency)
{ "type": "buy", "date": "2026-12-09", "amount": 100000, "accountId": "<id>", "holdingId": "<id>", "quantity": 2.5, "note": "شراء ذهب" }

// debts: lend / repay_in need an "owed_to_me" debt; borrow / repay_out need an "i_owe" debt; the account must be in the debt currency
{ "type": "repay_out", "date": "2026-12-05", "amount": 100000, "accountId": "<id>", "debtId": "<debt id>", "note": "قسط" }

// adjust (fix a balance; direction "in" adds, "out" subtracts)
{ "type": "adjust", "date": "2026-12-09", "amount": 2500, "accountId": "<id>", "direction": "out", "note": "تسوية" }
```

`tx/update` is `{ "type": "tx/update", "payload": { "id": "<tx id>", "patch": { "amount": 17500, "note": "..." } } }` and
`tx/delete` is `{ "payload": { "id": "<tx id>" } }`. Only change or delete a transaction after the user clearly asked and you
know its id (read it from `lists/tx/<month>`).

### 4.4 Other requests (same envelope)

```
account/add     payload { account: { name, type: 'cash'|'bank'|'wallet'|'savings'|'other', currency: 'EGP'|'SAR', openingBalance, openingDate? } }
account/update  payload { id, patch: { name?, notes?, archived? } }       // the currency cannot change once the account has transactions
holding/add     payload { holding: { name, assetClass, currency, unit: 'unit'|'gram'|'share'|'money', openingQuantity, openingCost, openingDate, price, expectedReturnPct?, shariaStatus? } }
holding/setPrice payload { id, price (minor units per unit, in the holding currency), date }
goal/add        payload { goal: { name, currency, targetAmount, targetDate, priority: 1|2|3 } }
goal/update     payload { id, patch: { targetAmount?, targetDate?, name? } }
debt/add        payload { debt: { direction: 'owed_to_me'|'i_owe', person, kind: 'qard'|'murabaha'|'other', currency, openingAmount, date, dueDate? } }
recurring/add   payload { rule: { name, template: { type, amount, accountId, categoryId? }, frequency: 'weekly'|'monthly'|'yearly', interval: 1, startDate, nextDate, autoPost } }
budget/set      payload { month: 'default'|'YYYY-MM', categoryId, amount (base-currency minor units, or null to clear) }
fx/setRate      payload { currency: 'SAR', rate: 14.33, date: '2026-12-09' }        // rate = EGP per 1 riyal; 0 < rate < 1,000,000
settings/update payload { patch: { metalPrices: { gold24, gold21, gold18, silver }, metalPricesUpdatedAt: 'YYYY-MM-DD' } }  // minor units per gram, in EGP
```
`fx/setRate` and the `currency` fields exist only in versions of Mizan that support two currencies: if a request comes back
rejected, tell the user to update the app.

## 5. Check the result

Read the same document again after a few seconds (`db_get data/users/<uid>/lists/inbox/<id>`), or list the collection.

- `status: 'pending'`: not applied yet (Mizan is closed, or still loading). Tell the user it will be applied the next time
  they open Mizan. Do not queue the same thing again.
- `status: 'claimed'`: the page is applying it right now. Wait and read again.
- `status: 'applied'`: done. `resultId` is the id of the new entity (for example the new transaction id).
- `status: 'rejected'`: `error` holds an Arabic explanation from the app's validation (for example "المبلغ أكبر من المتبقي على الدين").
  Show it to the user, fix the cause with them, then queue a NEW request with a new id.

Never claim that something was saved before the status is `applied`.

## 6. What never to do

- Never write `profile`, `accounts`, `categories`, `holdings`, `recurring`, `goals`, `debts`, `zakatRecords`, `snapshots`,
  `summary` or `lists/tx/*` directly. The page is their only writer; a direct write can corrupt the user's data or be lost.
- Never invent ids, accounts, categories or amounts. If an id is not in the summary or raw docs, ask.
- Never use floats or decimal strings for money; never send major units (150) where minor units (15000) are required.
- Never add or compare amounts of different currencies without converting (use `*Base` fields or the saved rate); never
  hide which currency a number is in.
- Never reuse or overwrite an inbox document, and never queue the same request twice because the first is still `pending`.
- Never delete data, or change settings other than metal prices, from a chat. Tell the user to do it in the app.
- Never recommend interest-bearing accounts, treasury bills, conventional bonds, gambling or leveraged trading.

## 7. How to answer questions

1. Use the numbers in the summary (and raw docs when needed). Show money in major units with the currency symbol:
   `1234500` EGP-minor is "12,345 ج.م", `15000` SAR-minor is "150 ر.س". When a number is in a foreign currency, also give the
   base equivalent using the `*Base` field ("≈ 2,150 ج.م").
2. Say when the rate is an estimate (`fx.rates[].estimated` or `missing`) or old (`stale`), and suggest saving a rate
   in Mizan (Settings, then exchange rates) or queueing `fx/setRate` if the user gives you today's rate.
3. Be concrete and short: the answer first, one or two supporting numbers, then a next step. No tables unless asked.
4. Sharia caution:
   - Expected returns are "expected", never guaranteed.
   - Recommend only compliant vehicles: Islamic savings accounts, Islamic money-market funds, sukuk, gold (hand-to-hand),
     compliant equity funds, real estate, halal business. Mention the conditions a ruling depends on.
   - Interest from a conventional bank is not income: it must be disposed of for public benefit without the intention of
     charity (تطهير). It appears in `purification.remaining`.
   - For zakat details, inheritance and disputed rulings give the general rule, say it is general guidance and refer complex
     or personal cases to a qualified scholar or Dar al-Ifta (دار الإفتاء).
5. If the summary looks old (`updatedAt` far from `today`) or a number looks odd, say so and ask the user to open Mizan.

## 8. Examples

User: "سجّل إني صرفت 150 ريال بنزين النهارده"
1. Read the summary: pick the SAR account (`currency: 'SAR'`, for example "الراجحي (ريال)") and category `exp_transport`.
2. Write `lists/inbox/c...` with `action: { type: 'tx/add', payload: { tx: { type: 'expense', date: <today>, amount: 15000, accountId: <id>, categoryId: 'exp_transport', note: 'بنزين' } } }`.
3. Read it back; when `applied`: "تمام، اتسجّلت: بنزين 150 ر.س (≈ 2,150 ج.م)".

User: "قبضت المرتب 12000 جنيه في بنك مصر" -> `income`, `amount: 1200000`, `inc_salary`, the EGP account named like "بنك مصر".

User: "حوّلت 3000 ريال للأهل ووصلهم 42800 جنيه" -> cross-currency `transfer` with `amount: 300000` and `toAmount: 4280000` (section 4.3).
If the user did not say what arrived, ask; do not guess `toAmount`.

User: "كام فلوسي المركونة؟" -> read `liquidity.idle` and `liquidity.lostMonthlyProfitIfIdle` from the summary; answer, then
point to the plan screen "وزّع فلوسك" for compliant options.

User: "هل عليّ زكاة؟" -> read `zakat` (`aboveNisab`, `remaining`, `hawlEnd`, `hawlEndHijri`); give the amount and the date, add the
fiqh caution, and offer to queue the `zakat` payment when they pay.

User: "حدّث سعر الريال 14.4" -> `fx/setRate` with `{ currency: 'SAR', rate: 14.4, date: <today> }`.

User: "امسح آخر معاملة" -> read the latest month document, show the transaction you found, ask for confirmation, then queue
`tx/delete` with its id. Tell the user they can undo it from the notification in Mizan.
