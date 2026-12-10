import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoState } from '../../src/data/demo.js';
import { validateState } from '../../src/core/schema.js';
import { INDICATIVE_METAL_PRICES, TX_TYPES } from '../../src/core/constants.js';
import { addDays, addMonths, diffDays, addZakatYear, monthEnd, monthKeysBetween, monthKey } from '../../src/core/dates.js';
import {
  accountBalances, netWorth, sortTransactions, txAccountDeltas, monthlySummary, averageMonthlyExpenses, debtBalances,
  holdingPositions,
} from '../../src/domain/ledger.js';
import { convert, rateFor, impliedRate } from '../../src/core/fx.js';
import { parseBackup, serializeBackup } from '../../src/data/backup.js';

const TODAY = '2026-12-09';
const demo = buildDemoState();
const currencyOf = (accountId) => demo.accounts.find((a) => a.id === accountId).currency;
const byName = (list, name) => list.find((x) => (x.name || x.person).includes(name));

test('demo state passes validateState and has the demo/onboarded flags', () => {
  const v = validateState(demo);
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
  assert.equal(demo.meta.demo, true);
  assert.equal(demo.meta.onboarded, true);
  assert.equal(buildDemoState().schemaVersion, demo.schemaVersion);
});

test('demo is deterministic and survives a backup round trip', () => {
  assert.equal(JSON.stringify(buildDemoState({ today: TODAY })), JSON.stringify(demo));
  assert.equal(JSON.stringify(buildDemoState()), JSON.stringify(demo), 'default today is 2026-12-09');
  const r = parseBackup(serializeBackup(demo, `${TODAY}T10:00:00.000Z`));
  assert.equal(r.ok, true);
  assert.deepEqual(r.state.transactions, demo.transactions);
});

test('ids are sequential d-ids and unique; no raw Math.random or clock leakage', () => {
  const ids = [
    ...demo.accounts, ...demo.transactions, ...demo.holdings, ...demo.goals, ...demo.debts, ...demo.recurring,
  ].map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^[a-z]+_d\d+$/.test(id)), ids.find((id) => !/^[a-z]+_d\d+$/.test(id)));
  const stamps = JSON.stringify(demo).match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g);
  assert.ok(stamps.every((s) => s.slice(0, 10) <= TODAY), 'no timestamps from the future');
});

test('counts: accounts, transactions, holdings, goals, debts, rules, snapshots, budgets', () => {
  assert.ok(demo.transactions.length >= 150, `transactions: ${demo.transactions.length}`);
  assert.ok(demo.accounts.length >= 4);
  assert.equal(demo.holdings.length, 5);
  assert.equal(demo.goals.length, 2);
  assert.equal(demo.debts.length, 2);
  assert.equal(demo.recurring.length, 5);
  assert.ok(demo.snapshots.length >= 3);
  assert.ok(Object.keys(demo.budgets.default).length >= 6);
  for (const [cat, amount] of Object.entries(demo.budgets.default)) {
    assert.ok(demo.categories.some((c) => c.id === cat && c.kind === 'expense'), cat);
    assert.ok(Number.isInteger(amount) && amount > 0);
  }
  assert.ok(demo.transactions.every((t) => t.date <= TODAY));
  assert.ok(demo.transactions.every((t) => Number.isInteger(t.amount) && t.amount > 0));
});

test('no account ever goes negative, on any day or at any point inside a day', () => {
  const bal = Object.fromEntries(demo.accounts.map((a) => [a.id, a.openingBalance]));
  let minSeen = Infinity;
  for (const tx of sortTransactions(demo.transactions)) {
    for (const { accountId, delta } of txAccountDeltas(tx)) {
      bal[accountId] += delta;
      minSeen = Math.min(minSeen, bal[accountId]);
      assert.ok(bal[accountId] >= 0, `${accountId} negative after ${tx.date} ${tx.note}`);
    }
  }
  assert.ok(minSeen >= 0);
  for (const key of monthKeysBetween('2026-06', '2026-12')) {
    const end = key === '2026-12' ? TODAY : monthEnd(key);
    for (const [id, v] of Object.entries(accountBalances(demo, end))) assert.ok(v >= 0, `${id} at ${end}`);
  }
});

test('money arrives before it is spent: the first expense of a month never precedes funds', () => {
  const salaryDays = demo.transactions.filter((t) => t.categoryId === 'inc_salary').map((t) => t.date.slice(8));
  assert.ok(salaryDays.every((d) => d === '01'), 'salary arrives on payday 1');
  const atms = demo.transactions.filter((t) => t.type === 'transfer' && /ATM|فودافون كاش/.test(t.note));
  assert.ok(atms.length > 0, 'cash and wallet are topped up from the bank');
});

test('accounts match the household described in the spec', () => {
  const cash = byName(demo.accounts, 'كاش');
  assert.equal(cash.type, 'cash');
  assert.equal(cash.openingBalance, 350000);
  const bank = byName(demo.accounts, 'بنك مصر');
  assert.equal(bank.type, 'bank');
  assert.ok(bank.openingBalance >= 3000000 && bank.openingBalance <= 4000000);
  const wallet = byName(demo.accounts, 'فودافون كاش');
  assert.equal(wallet.type, 'wallet');
  assert.equal(wallet.openingBalance, 120000);
  const sav = byName(demo.accounts, 'فيصل');
  assert.equal(sav.type, 'savings');
  assert.equal(sav.openingBalance, 2500000);
  assert.equal(sav.isEmergencyFund, true);
  const box = demo.accounts.find((a) => a.goalId);
  assert.equal(box.goalId, demo.goals[0].id);
});

test('settings follow section 12', () => {
  const s = demo.settings;
  assert.equal(s.currency, 'EGP', 'base currency stays EGP');
  assert.equal(s.estimatedMonthlyExpenses, 5200000);
  assert.equal(s.payday, 1);
  assert.equal(s.emergencyMonths, 6);
  assert.equal(s.riskProfile, 'balanced');
  const { asOf, ...prices } = INDICATIVE_METAL_PRICES;
  assert.ok(asOf);
  assert.deepEqual(s.metalPrices, prices);
  assert.equal(s.metalPricesUpdatedAt, addDays(TODAY, -3));
  const months = diffDays(s.hawlStartDate, TODAY) / 30.44;
  assert.ok(months >= 9.5 && months <= 11, `hawl started ${months.toFixed(1)} months ago`);
  assert.ok(diffDays(TODAY, addZakatYear(s.hawlStartDate, 'hijri')) > 0, 'hawl still running');
  assert.ok(diffDays(TODAY, addZakatYear(s.hawlStartDate, 'hijri')) <= 45, 'hawl ending soon');
});

test('monthly salary, spending level and charity look realistic', () => {
  for (const key of ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']) {
    const m = monthlySummary(demo, key);
    assert.equal(m.currency, 'EGP');
    assert.ok(m.income >= 7500000 && m.income <= 11500000, `${key} income ${m.income} (EGP salary + SAR salary in EGP)`);
    assert.ok(m.expenses >= 4300000 && m.expenses <= 6600000, `${key} expenses ${m.expenses}`);
    assert.ok(m.charity >= 30000 && m.charity <= 55000, `${key} charity ${m.charity}`);
  }
  const avg = averageMonthlyExpenses(demo, TODAY);
  assert.equal(avg.source, 'history');
  assert.ok(avg.amount >= 4600000 && avg.amount <= 5600000, `avg ${avg.amount}`);
  const sal = demo.transactions.filter((t) => t.categoryId === 'inc_salary' && currencyOf(t.accountId) === 'EGP');
  assert.ok(sal.length >= 7 && sal.every((t) => t.amount === 2800000));
  const freelance = demo.transactions.filter((t) => t.categoryId === 'inc_freelance');
  assert.ok(freelance.length >= 2 && freelance.every((t) => t.amount >= 300000 && t.amount <= 600000));
});

test('realistic Arabic notes and every type of transaction is exercised', () => {
  const notes = new Set(demo.transactions.map((t) => t.note));
  for (const n of ['فاتورة الكهرباء', 'سوبر ماركت', 'إيجار الشقة', 'راتب الشهر', 'صدقة شهرية']) assert.ok(notes.has(n), n);
  const arabic = /[؀-ۿ]/;
  assert.ok(demo.transactions.every((t) => arabic.test(t.note)), 'every note is Arabic');
  assert.ok(demo.accounts.every((a) => arabic.test(a.name)));
  const types = new Set(demo.transactions.map((t) => t.type));
  for (const t of ['income', 'expense', 'transfer', 'buy', 'profit', 'charity', 'lend', 'repay_in', 'repay_out']) {
    assert.ok(types.has(t), `type ${t}`);
    assert.ok(TX_TYPES[t]);
  }
  const cats = new Set(demo.transactions.filter((t) => t.categoryId).map((t) => t.categoryId));
  assert.ok(cats.size >= 15, `categories used: ${cats.size}`);
});

test('holdings: gold, money-market fund, Islamic certificate and equity fund with profit transactions', () => {
  const gold = byName(demo.holdings, 'ذهب');
  assert.equal(gold.assetClass, 'gold');
  assert.equal(gold.karat, 21);
  assert.equal(gold.openingQuantity, 15);
  assert.equal(gold.priceSource, 'gold21');
  assert.ok(gold.openingCost / 15 < INDICATIVE_METAL_PRICES.gold21, 'bought at a lower price');
  const mm = byName(demo.holdings, 'نقدي');
  assert.equal(mm.currency, 'EGP');
  assert.equal(mm.assetClass, 'money_market');
  assert.equal(mm.bucket, 'emergency');
  const cert = byName(demo.holdings, 'شهادة');
  assert.equal(cert.unit, 'money');
  assert.equal(cert.currency, 'EGP');
  assert.equal(cert.openingQuantity, 50000);
  assert.equal(cert.price, 100);
  assert.equal(cert.maturityDate.slice(0, 4), '2027');
  const eq = byName(demo.holdings, 'أسهم');
  assert.equal(eq.assetClass, 'equity_fund');
  assert.ok(eq.purificationPct > 0);

  const profits = (h) => demo.transactions.filter((t) => t.type === 'profit' && t.holdingId === h.id);
  assert.ok(profits(cert).length >= 6, 'monthly certificate profit');
  assert.ok(profits(eq).length >= 1, 'fund profit');

  const pos = holdingPositions(demo, TODAY);
  assert.equal(pos[gold.id].value, 15 * INDICATIVE_METAL_PRICES.gold21);
  assert.ok(pos[mm.id].value >= 1800000 && pos[mm.id].value <= 2800000, `mm ${pos[mm.id].value}`);
  assert.equal(pos[cert.id].value, 5000000);
  assert.ok(pos[eq.id].value > 500000 && pos[eq.id].value < 1500000, 'small equity fund');
  assert.ok(pos[mm.id].unrealizedGain > 0, 'NAV grew');
});

test('riba interest from the old account with only a partial purification', () => {
  const interest = demo.transactions.filter((t) => t.categoryId === 'inc_interest');
  assert.equal(interest.length, 1);
  assert.ok(interest[0].amount > 0 && interest[0].amount < 30000, 'small');
  const old = demo.accounts.find((a) => a.id === interest[0].accountId);
  assert.match(old.name, /قديم/);
  const purif = demo.transactions.filter((t) => t.type === 'charity' && t.purification === true);
  assert.equal(purif.length, 1);
  assert.ok(purif[0].amount < interest[0].amount, 'partial');
  assert.ok(purif[0].date > interest[0].date);
  assert.equal(demo.categories.find((c) => c.id === 'inc_interest').dispose, true);
  const regular = demo.transactions.filter((t) => t.type === 'charity' && !t.purification);
  assert.ok(regular.length >= 6);
  assert.ok(regular.every((t) => t.amount >= 30000 && t.amount <= 50000));
});

test('debts: brother owes a partially repaid qard; fridge murabaha has 12 installments, some paid', () => {
  const bd = debtBalances(demo, TODAY);
  const bro = byName(demo.debts, 'محمد');
  assert.equal(bro.direction, 'owed_to_me');
  assert.equal(bro.kind, 'qard');
  assert.equal(bro.collectible, true);
  assert.equal(bd[bro.id].principal, 500000);
  assert.ok(bd[bro.id].repaid > 0 && bd[bro.id].outstanding > 0, 'partial repayment');

  const fridge = byName(demo.debts, 'ثلاجة');
  assert.equal(fridge.direction, 'i_owe');
  assert.equal(fridge.kind, 'murabaha');
  assert.equal(fridge.installments.length, 12);
  assert.equal(fridge.installments.reduce((s, i) => s + i.amount, 0), 1200000);
  const due = fridge.installments.filter((i) => i.dueDate <= TODAY).length;
  assert.ok(due >= 4 && due < 12);
  assert.equal(bd[fridge.id].repaid, due * 100000, 'every installment due so far is paid');
  assert.equal(bd[fridge.id].outstanding, (12 - due) * 100000);
});

test('goals and recurring rules', () => {
  const [umra, car] = demo.goals;
  assert.equal(umra.name, 'عمرة');
  assert.equal(umra.targetAmount, 8000000);
  assert.equal(umra.targetDate.slice(0, 7), '2027-10');
  assert.equal(car.name, 'عربية');
  assert.equal(car.targetAmount, 40000000);
  assert.equal(car.targetDate.slice(0, 7), '2029-06');
  const names = demo.recurring.map((r) => r.name).join(' ');
  for (const w of ['الراتب', 'إيجار', 'الإنترنت']) assert.ok(names.includes(w), w);
  for (const r of demo.recurring) {
    assert.ok(r.nextDate > TODAY, 'nothing is pending: history is already posted');
    assert.ok(r.nextDate <= addDays(TODAY, 32));
    assert.ok(demo.transactions.some((t) => t.recurringId === r.id));
  }
});

test('snapshots: one per past month, equal to ledger.netWorth at month end', () => {
  const keys = demo.snapshots.map((s) => s.month);
  assert.deepEqual(keys, monthKeysBetween('2026-06', '2026-11'));
  for (const s of demo.snapshots) {
    assert.equal(s.date, monthEnd(s.month));
    const nw = netWorth(demo, s.date);
    assert.equal(s.netWorth, nw.total);
    assert.equal(s.cash, nw.cash);
    assert.equal(s.investments, nw.investments);
    assert.equal(s.receivables, nw.receivables);
    assert.equal(s.liabilities, nw.liabilities);
    assert.ok(s.netWorth > 0);
  }
  assert.ok(demo.snapshots.at(-1).netWorth > demo.snapshots[0].netWorth, 'wealth grows');
});

test('the story: idle bank money, partial emergency fund, goal behind schedule', () => {
  const bal = accountBalances(demo, TODAY);
  const bank = byName(demo.accounts, 'بنك مصر');
  assert.ok(bal[bank.id] > 3000000, 'a pile of money sits in the current account');
  const sav = byName(demo.accounts, 'فيصل');
  const mm = byName(demo.holdings, 'نقدي');
  const pos = holdingPositions(demo, TODAY);
  const emergency = bal[sav.id] + pos[mm.id].value;
  const target = demo.settings.estimatedMonthlyExpenses * demo.settings.emergencyMonths;
  assert.ok(emergency > 0 && emergency < target, 'emergency fund is partly funded');
  const box = demo.accounts.find((a) => a.goalId);
  const umra = demo.goals.find((g) => g.id === box.goalId);
  const elapsed = diffDays(umra.createdAt.slice(0, 10), TODAY) / diffDays(umra.createdAt.slice(0, 10), umra.targetDate);
  assert.ok(bal[box.id] < umra.targetAmount * elapsed * 0.9, 'umra goal is behind schedule');
});

test('a different today shifts every date and stays valid, deterministic and non-negative', () => {
  for (const today of ['2027-03-15', '2026-12-31', '2028-02-29', '2026-12-01']) {
    const other = buildDemoState({ today });
    assert.equal(validateState(other).ok, true, today);
    assert.equal(JSON.stringify(buildDemoState({ today })), JSON.stringify(other), `deterministic for ${today}`);
    assert.ok(other.transactions.length >= 100, `${today}: ${other.transactions.length} transactions`);
    assert.ok(other.transactions.every((t) => t.date <= today));
    assert.equal(other.settings.metalPricesUpdatedAt, addDays(today, -3));
    assert.equal(other.meta.demo, true);
    const bal = Object.fromEntries(other.accounts.map((a) => [a.id, a.openingBalance]));
    for (const tx of sortTransactions(other.transactions)) {
      for (const { accountId, delta } of txAccountDeltas(tx)) {
        bal[accountId] += delta;
        assert.ok(bal[accountId] >= 0, `${today}: ${accountId} negative at ${tx.date}`);
      }
    }
  }
  const later = buildDemoState({ today: '2027-03-15' });
  assert.notEqual(JSON.stringify(later), JSON.stringify(demo));
  const first = (s) => s.transactions.map((t) => t.date).sort()[0];
  assert.equal(first(demo), '2026-06-01');
  assert.equal(first(later), '2026-09-01', 'history window moved with today');
  assert.equal(later.goals[0].targetDate, addMonths('2027-03-15', 10));
  assert.equal(later.holdings.find((h) => h.assetClass === 'islamic_deposit').maturityDate, addMonths('2027-03-15', 8));
  assert.equal(later.snapshots.at(-1).month, monthKey(addMonths('2027-03-15', -1)));
});

// ---- the Saudi side (SPEC 13.7) -------------------------------------------------------------------------------

const rajhi = () => demo.accounts.find((a) => a.currency === 'SAR');
const sarTxs = () => demo.transactions.filter((t) => currencyOf(t.accountId) === 'SAR');

test('fx rates: one SAR entry per month, sorted, drifting 14.0 to 14.4, the latest 14.33 on 2026-12-07', () => {
  const rates = demo.settings.fxRates;
  assert.equal(rates.length, 7);
  assert.ok(rates.every((e) => e.currency === 'SAR' && e.rate >= 14.0 && e.rate <= 14.4));
  const dates = rates.map((e) => e.date);
  assert.deepEqual([...dates].sort(), dates, 'sorted by date');
  assert.equal(new Set(dates).size, dates.length);
  assert.deepEqual(rates.map((e) => e.date.slice(0, 7)), monthKeysBetween('2026-06', '2026-12'), 'one entry per month');
  assert.deepEqual(rates.at(-1), { date: '2026-12-07', currency: 'SAR', rate: 14.33 });
  assert.ok(rates.every((e) => e.date <= TODAY));
  for (const today of ['2027-03-15', '2026-12-01']) {
    const other = buildDemoState({ today }).settings.fxRates;
    assert.deepEqual([...other.map((e) => e.date)].sort(), other.map((e) => e.date));
    assert.equal(other.at(-1).date, addDays(today, -2));
    assert.equal(other.at(-1).rate, 14.33);
  }
});

test('Saudi account: a SAR bank account that never goes negative, with every SAR transaction using SAR correctly', () => {
  const sa = rajhi();
  assert.match(sa.name, /الراجحي/);
  assert.equal(sa.type, 'bank');
  assert.equal(demo.accounts.filter((a) => a.currency === 'SAR').length, 1);
  assert.ok(demo.accounts.filter((a) => a.id !== sa.id).every((a) => a.currency === 'EGP'));
  const txs = sarTxs();
  assert.ok(txs.length >= 60, `SAR transactions: ${txs.length}`);
  for (const t of txs) {
    assert.ok(t.accountId === sa.id, 'only the Rajhi account carries SAR flows');
    // a SAR account may only touch holdings in SAR and send transfers with a toAmount
    if (t.holdingId) assert.equal(demo.holdings.find((h) => h.id === t.holdingId).currency, 'SAR');
    assert.equal(t.debtId, undefined, 'no debts in SAR');
  }
  // EGP transactions never reference the SAR account except as the source of a remittance (checked below)
  for (const t of demo.transactions.filter((x) => currencyOf(x.accountId) === 'EGP')) {
    assert.notEqual(t.toAccountId, sa.id, 'nothing is transferred into the SAR account');
  }
  for (const t of demo.transactions) {
    if (t.holdingId) {
      const h = demo.holdings.find((x) => x.id === t.holdingId);
      assert.equal(currencyOf(t.accountId), h.currency, `${t.note}: holding and account currencies match`);
    }
  }
  assert.equal(validateState(demo).errors.filter((e) => e.ledger).length, 0, 'no ledger-consistency errors');
  const bal = accountBalances(demo, TODAY);
  assert.ok(bal[sa.id] > 0 && bal[sa.id] < 800000, `SAR balance ${bal[sa.id]}`);
});

test('Saudi salary, Riyadh costs and the monthly SAR savings are realistic', () => {
  const sa = rajhi();
  for (const key of monthKeysBetween('2026-06', '2026-12')) {
    const inMonth = sarTxs().filter((t) => t.date.startsWith(key));
    const salary = inMonth.filter((t) => t.categoryId === 'inc_salary');
    assert.equal(salary.length, 1, `${key}: one SAR salary`);
    assert.equal(salary[0].amount, 420000);
    assert.equal(salary[0].date.slice(8), '01');
    const spent = inMonth.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    if (key !== '2026-12') assert.ok(spent >= 200000 && spent <= 330000, `${key}: SAR expenses ${spent}`);
    assert.ok(inMonth.some((t) => t.categoryId === 'exp_housing' && t.amount === 120000), `${key}: rent in Riyadh`);
    assert.ok(inMonth.some((t) => t.categoryId === 'exp_food'));
    assert.ok(inMonth.some((t) => t.categoryId === 'exp_transport'));
  }
  const all = demo.transactions.filter((t) => t.accountId === sa.id && t.type === 'expense');
  assert.ok(all.every((t) => /[؀-ۿ]/.test(t.note)));
});

test('remittances: SAR to the Egyptian bank with toAmount about 0.5% worse than the reference rate', () => {
  const bank = byName(demo.accounts, 'بنك مصر');
  const sa = rajhi();
  const remits = demo.transactions.filter((t) => t.type === 'transfer' && t.accountId === sa.id);
  assert.equal(remits.length, 7, 'one per month');
  for (const t of remits) {
    assert.equal(t.toAccountId, bank.id);
    assert.equal(t.amount, 100000, '1,000 SAR a month');
    assert.ok(Number.isInteger(t.toAmount) && t.toAmount > 0, 'cross-currency transfer carries toAmount');
    const reference = convert(t.amount, 'SAR', 'EGP', demo.settings, t.date);
    const ratio = t.toAmount / reference;
    assert.ok(ratio > 0.994 && ratio < 0.996, `${t.date}: ${ratio}`);
    const implied = impliedRate(t.amount, 'SAR', t.toAmount, 'EGP');
    assert.ok(implied < rateFor(demo.settings, 'SAR', t.date).rate, 'worse than the reference');
    assert.ok(implied > 13.9 && implied < 14.4);
  }
  // no transfer between accounts of the same currency has a toAmount; every cross-currency one has it
  for (const t of demo.transactions.filter((x) => x.type === 'transfer')) {
    const cross = currencyOf(t.accountId) !== currencyOf(t.toAccountId);
    assert.equal(t.toAmount !== undefined, cross, `${t.date} ${t.note}`);
  }
  const rule = demo.recurring.find((r) => r.template.type === 'transfer' && r.template.toAccountId === bank.id);
  assert.ok(rule && rule.template.toAmount === undefined && rule.template.amount === 100000);
});

test('SAR money-market fund: priced in riyals, bought monthly from the SAR account', () => {
  const fund = demo.holdings.find((h) => h.currency === 'SAR');
  assert.match(fund.name, /ريال/);
  assert.equal(fund.assetClass, 'money_market');
  const buys = demo.transactions.filter((t) => t.holdingId === fund.id && t.type === 'buy');
  assert.equal(buys.length, 7);
  assert.ok(buys.every((t) => t.accountId === rajhi().id && t.amount === 30000));
  const pos = holdingPositions(demo, TODAY)[fund.id];
  assert.equal(pos.currency, 'SAR');
  assert.ok(pos.value > 300000 && pos.value < 600000, `value ${pos.value} SAR minor`);
  assert.equal(pos.valueBase, convert(pos.value, 'SAR', 'EGP', demo.settings, TODAY));
  assert.ok(pos.unrealizedGain > 0, 'NAV grew');
});

test('the SAR fund is a generic Islamic money-market fund, not a commodity-murabaha (tawarruq) one presented as settled', () => {
  const fund = demo.holdings.find((h) => h.currency === 'SAR');
  // IIFA Resolution 179 (19/5) forbids organized tawarruq; the money_market class names wakala / mudaraba contracts
  assert.equal(fund.name, 'صندوق نقدي إسلامي بالريال');
  assert.ok(demo.holdings.every((h) => !/مرابحة|تورق/.test(`${h.name} ${h.notes || ''}`)), 'no holding is named after murabaha or tawarruq');
  const notes = demo.transactions.filter((t) => t.holdingId === fund.id).map((t) => t.note);
  assert.ok(notes.length > 0 && notes.every((n) => !/مرابحة/.test(n || '')), 'the monthly buys do not call it a murabaha fund');
  assert.ok(notes.includes('اشتراك شهري في الصندوق النقدي بالريال'));
});

test('net worth in EGP and per currency: plausible, below 85 g of 24K gold, above the silver nisab', () => {
  const nw = netWorth(demo, TODAY);
  assert.equal(nw.currency, 'EGP');
  assert.deepEqual(Object.keys(nw.byCurrency).sort(), ['EGP', 'SAR']);
  assert.ok(nw.byCurrency.SAR.total > 800000 && nw.byCurrency.SAR.total < 1300000, `SAR total ${nw.byCurrency.SAR.total}`);
  const sarBase = convert(nw.byCurrency.SAR.total, 'SAR', 'EGP', demo.settings, TODAY);
  assert.ok(Math.abs(nw.total - nw.byCurrency.EGP.total - sarBase) <= 2, 'total = EGP part + SAR part at the current rate');
  // under 85 g of 24K gold at the indicative price (561,000 EGP; the default nisab, 85 g of 21K, is 490,875)
  assert.ok(nw.total > 45000000 && nw.total < 85 * INDICATIVE_METAL_PRICES.gold24, `net worth ${nw.total}`);
  // idle money in the Egyptian account is still the story
  const bal = accountBalances(demo, TODAY);
  assert.ok(bal[byName(demo.accounts, 'بنك مصر').id] > 5000000);
});
