import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { buildInstallments, computeDebts } from '../../src/domain/debts.js';

test('buildInstallments splits exactly and as equally as possible', () => {
  const f = fixture();
  const list = buildInstallments({ total: 1000, count: 3, firstDueDate: '2026-01-31', frequency: 'monthly' }, f.uid);
  assert.equal(list.length, 3);
  assert.equal(list.reduce((s, i) => s + i.amount, 0), 1000);
  const amounts = list.map((i) => i.amount);
  assert.ok(Math.max(...amounts) - Math.min(...amounts) <= 1);
  assert.deepEqual(list.map((i) => i.dueDate), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.equal(new Set(list.map((i) => i.id)).size, 3);
});

test('buildInstallments puts the rounding remainder on the last installments', () => {
  const f = fixture();
  const three = buildInstallments({ total: egp(1000), count: 3, firstDueDate: '2026-01-05' }, f.uid);
  assert.deepEqual(three.map((i) => i.amount), [33333, 33333, 33334]);
  const twelve = buildInstallments({ total: egp(12000.05), count: 12, firstDueDate: '2026-01-05' }, f.uid);
  assert.deepEqual(twelve.map((i) => i.amount), [...Array(7).fill(100000), ...Array(5).fill(100001)]);
  assert.equal(twelve.reduce((s, i) => s + i.amount, 0), egp(12000.05));
});

test('buildInstallments weekly, degenerate inputs', () => {
  const f = fixture();
  const w = buildInstallments({ total: egp(100), count: 4, firstDueDate: '2026-12-30', frequency: 'weekly' }, f.uid);
  assert.deepEqual(w.map((i) => i.dueDate), ['2026-12-30', '2027-01-06', '2027-01-13', '2027-01-20']);
  assert.equal(w.reduce((s, i) => s + i.amount, 0), egp(100));
  assert.deepEqual(buildInstallments({ total: 0, count: 3, firstDueDate: '2026-01-01' }, f.uid), []);
  assert.deepEqual(buildInstallments({ total: 100, count: 0, firstDueDate: '2026-01-01' }, f.uid), []);
  const tiny = buildInstallments({ total: 2, count: 5, firstDueDate: '2026-01-01' }, f.uid);
  assert.equal(tiny.length, 2);
  assert.ok(tiny.every((i) => i.amount === 1));
  const one = buildInstallments({ total: 7, count: 1, firstDueDate: '2026-01-01' }, f.uid);
  assert.deepEqual(one.map((i) => i.amount), [7]);
});

test('empty state', () => {
  const f = fixture();
  const r = computeDebts(f.state, f.today);
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.upcoming, []);
  assert.equal(r.totals.receivable, 0);
});

test('repayments apply to installments in dueDate order with statuses', () => {
  const f = fixture({ today: '2026-12-09' });
  const acc = f.account({ type: 'cash' });
  const d = f.debt({
    direction: 'owed_to_me', person: 'أحمد', openingAmount: egp(3000), date: '2026-09-01',
    installments: [
      { id: 'i3', dueDate: '2027-02-01', amount: egp(1000) },
      { id: 'i1', dueDate: '2026-11-01', amount: egp(1000) },
      { id: 'i2', dueDate: '2026-12-20', amount: egp(1000) },
    ],
  });
  f.tx({ type: 'repay_in', amount: egp(1500), accountId: acc.id, debtId: d.id, date: '2026-11-05' });
  const { items, owedToMe, totals, upcoming } = computeDebts(f.state, f.today);
  const it = items[0];
  assert.equal(it.principal, egp(3000));
  assert.equal(it.repaid, egp(1500));
  assert.equal(it.outstanding, egp(1500));
  assert.equal(it.progressPct, 50);
  assert.deepEqual(it.schedule.map((s) => s.id), ['i1', 'i2', 'i3']);
  assert.deepEqual(it.schedule.map((s) => s.status), ['paid', 'due_soon', 'upcoming']);
  assert.equal(it.schedule[1].paid, egp(500));
  assert.equal(it.schedule[1].remaining, egp(500));
  assert.deepEqual(it.nextDue, { date: '2026-12-20', amount: egp(500), currency: 'EGP', amountBase: egp(500) });
  assert.equal(it.isOverdue, false);
  assert.equal(owedToMe.length, 1);
  assert.equal(totals.receivable, egp(1500));
  assert.equal(totals.collectibleReceivable, egp(1500));
  assert.equal(upcoming.length, 1);
  assert.equal(upcoming[0].amount, egp(500));
  assert.equal(upcoming[0].overdue, false);
});

test('overdue, partial and due_soon boundaries', () => {
  const f = fixture({ today: '2026-12-09' });
  const acc = f.account({ type: 'cash' });
  const d = f.debt({
    direction: 'i_owe', person: 'البنك', openingAmount: egp(400), date: '2026-01-01',
    installments: [
      { id: 'a', dueDate: '2026-12-08', amount: egp(100) },   // overdue
      { id: 'b', dueDate: '2026-12-09', amount: egp(100) },   // due today -> due_soon
      { id: 'c', dueDate: '2027-01-08', amount: egp(100) },   // today+30 -> due_soon
      { id: 'e', dueDate: '2027-01-09', amount: egp(100) },   // today+31 -> upcoming
    ],
  });
  f.tx({ type: 'repay_out', amount: egp(40), accountId: acc.id, debtId: d.id, date: '2026-06-01' });
  const it = computeDebts(f.state, f.today).items[0];
  assert.deepEqual(it.schedule.map((s) => s.status), ['overdue', 'due_soon', 'due_soon', 'upcoming']);
  assert.equal(it.overdueAmount, egp(60));
  assert.equal(it.isOverdue, true);
  const r = computeDebts(f.state, f.today);
  assert.equal(r.totals.overduePayable, egp(60));
  assert.equal(r.totals.overdueReceivable, 0);
  assert.equal(r.totals.payable, egp(360));
  assert.equal(r.upcoming.length, 3);
  assert.equal(r.upcoming[0].overdue, true);
  assert.equal(r.upcoming[0].date, '2026-12-08');

  // partial: later installment partly paid but not overdue / due soon
  const g = fixture({ today: '2026-12-09' });
  const acc2 = g.account({ type: 'cash' });
  const d2 = g.debt({
    direction: 'owed_to_me', openingAmount: 300, date: '2026-01-01',
    installments: [{ id: 'p', dueDate: '2027-06-01', amount: 300 }],
  });
  g.tx({ type: 'repay_in', amount: 100, accountId: acc2.id, debtId: d2.id, date: '2026-12-01' });
  assert.equal(computeDebts(g.state, g.today).items[0].schedule[0].status, 'partial');
});

test('unscheduled remainder is due at debt.dueDate', () => {
  const f = fixture({ today: '2026-12-09' });
  f.debt({
    direction: 'owed_to_me', openingAmount: 1000, date: '2026-01-01', dueDate: '2026-12-01',
    installments: [{ id: 'x', dueDate: '2026-11-01', amount: 600 }],
  });
  const it = computeDebts(f.state, f.today).items[0];
  assert.equal(it.schedule.length, 2);
  assert.equal(it.schedule[1].amount, 400);
  assert.equal(it.schedule[1].dueDate, '2026-12-01');
  assert.equal(it.schedule[1].status, 'overdue');
  assert.equal(it.overdueAmount, 1000);
});

test('unscheduled remainder without dueDate has no due date', () => {
  const f = fixture({ today: '2026-12-09' });
  f.debt({
    direction: 'owed_to_me', openingAmount: 1000, date: '2026-01-01',
    installments: [{ id: 'x', dueDate: '2027-03-01', amount: 600 }],
  });
  const r = computeDebts(f.state, f.today);
  const it = r.items[0];
  assert.equal(it.schedule[1].dueDate, null);
  assert.equal(it.schedule[1].status, 'upcoming');
  assert.deepEqual(it.nextDue, { date: '2027-03-01', amount: 600, currency: 'EGP', amountBase: 600 });
  assert.equal(r.upcoming.length, 0);
});

test('debt without installments uses dueDate; none without dueDate', () => {
  const f = fixture({ today: '2026-12-09' });
  const acc = f.account({ type: 'cash' });
  const a = f.debt({ direction: 'owed_to_me', person: 'علي', openingAmount: egp(500), date: '2026-10-01', dueDate: '2026-12-15' });
  f.debt({ direction: 'owed_to_me', person: 'منى', openingAmount: egp(200), date: '2026-10-01' });
  f.tx({ type: 'repay_in', amount: egp(100), accountId: acc.id, debtId: a.id, date: '2026-11-01' });
  const r = computeDebts(f.state, f.today);
  const ia = r.items.find((i) => i.debt.id === a.id);
  assert.equal(ia.schedule.length, 1);
  assert.equal(ia.schedule[0].amount, egp(500));
  assert.equal(ia.schedule[0].remaining, egp(400));
  assert.equal(ia.schedule[0].status, 'due_soon');
  const ib = r.items.find((i) => i.debt.person === 'منى');
  assert.deepEqual(ib.schedule, []);
  assert.equal(ib.nextDue, null);
  assert.equal(ib.outstanding, egp(200));
  // sorted by next due: dated one first, undated last
  assert.deepEqual(r.owedToMe.map((i) => i.debt.person), ['علي', 'منى']);
  assert.equal(r.totals.receivable, egp(600));
});

test('closed debts stay in items but are excluded from lists and totals', () => {
  const f = fixture({ today: '2026-12-09' });
  f.debt({ direction: 'owed_to_me', openingAmount: egp(500), date: '2026-01-01', dueDate: '2026-11-01', closed: true });
  f.debt({ direction: 'i_owe', openingAmount: egp(300), date: '2026-01-01', dueDate: '2026-12-10' });
  const r = computeDebts(f.state, f.today);
  assert.equal(r.items.length, 2);
  assert.equal(r.owedToMe.length, 0);
  assert.equal(r.iOwe.length, 1);
  assert.equal(r.totals.receivable, 0);
  assert.equal(r.totals.overdueReceivable, 0);
  assert.equal(r.totals.payable, egp(300));
  assert.equal(r.upcoming.length, 1);
});

test('non-collectible receivables and fully paid debts', () => {
  const f = fixture({ today: '2026-12-09' });
  const acc = f.account({ type: 'cash' });
  f.debt({ direction: 'owed_to_me', openingAmount: egp(500), date: '2026-01-01', collectible: false });
  const paid = f.debt({ direction: 'owed_to_me', openingAmount: egp(100), date: '2026-01-01', dueDate: '2026-11-01' });
  f.tx({ type: 'repay_in', amount: egp(100), accountId: acc.id, debtId: paid.id, date: '2026-10-01' });
  const r = computeDebts(f.state, f.today);
  assert.equal(r.totals.receivable, egp(500));
  assert.equal(r.totals.collectibleReceivable, 0);
  const ip = r.items.find((i) => i.debt.id === paid.id);
  assert.equal(ip.schedule[0].status, 'paid');
  assert.equal(ip.progressPct, 100);
  assert.equal(r.upcoming.length, 0);
});

test('additional lend transactions increase principal', () => {
  const f = fixture({ today: '2026-12-09' });
  const acc = f.account({ type: 'cash' });
  const d = f.debt({ direction: 'owed_to_me', openingAmount: egp(100), date: '2026-01-01', dueDate: '2026-12-20' });
  f.tx({ type: 'lend', amount: egp(50), accountId: acc.id, debtId: d.id, date: '2026-12-01' });
  const it = computeDebts(f.state, f.today).items[0];
  assert.equal(it.principal, egp(150));
  assert.equal(it.schedule[0].amount, egp(150));
});

test('installments adding up to more than the debt: the excess comes off the last ones', () => {
  // murabaha of 12 x 1,000; the seller then gave a 2,000 discount (amount edited to 10,000)
  const f = fixture({ today: '2026-12-09' });
  const bank = f.account({ type: 'bank', openingBalance: egp(50000), openingDate: '2025-12-01' });
  const d = f.debt({
    direction: 'i_owe', person: 'معرض', kind: 'murabaha', openingAmount: egp(10000), date: '2025-12-20',
    installments: buildInstallments({ total: egp(12000), count: 12, firstDueDate: '2026-01-05' }, f.uid),
  });
  for (let m = 1; m <= 10; m += 1) {
    f.tx({ type: 'repay_out', amount: egp(1000), accountId: bank.id, debtId: d.id, date: `2026-${String(m).padStart(2, '0')}-05` });
  }
  let r = computeDebts(f.state, f.today);
  let it = r.items[0];
  assert.equal(it.outstanding, 0);
  assert.equal(it.schedule.length, 10);
  assert.ok(it.schedule.every((e) => e.status === 'paid'));
  assert.equal(it.overdueAmount, 0);
  assert.equal(it.isOverdue, false);
  assert.equal(it.nextDue, null);
  assert.equal(r.totals.overduePayable, 0);
  assert.deepEqual(r.upcoming, []);

  // a 1,500 discount: the 11th installment keeps 500, the 12th disappears
  d.openingAmount = egp(10500);
  r = computeDebts(f.state, f.today);
  it = r.items[0];
  assert.equal(it.outstanding, egp(500));
  assert.deepEqual(it.schedule.slice(-1).map((e) => [e.dueDate, e.amount, e.remaining, e.status]), [
    ['2026-11-05', egp(500), egp(500), 'overdue'],
  ]);
  assert.equal(it.overdueAmount, egp(500));
  assert.deepEqual(it.nextDue, { date: '2026-11-05', amount: egp(500), currency: 'EGP', amountBase: egp(500) });
  assert.equal(it.schedule.reduce((s, e) => s + e.amount, 0), it.principal);
});

// --- multi-currency (SPEC 13.4) -------------------------------------------------------------------------

test('a SAR debt keeps native figures, totals convert at the rate of asOf', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  const d = f.debt({ direction: 'i_owe', person: 'سعد', openingAmount: sar(1000), date: '2026-10-05', currency: 'SAR', dueDate: '2026-12-20' });
  const r = computeDebts(f.state, f.today);
  const [it] = r.iOwe;
  assert.equal(it.debt.id, d.id);
  assert.equal(it.currency, 'SAR');
  assert.equal(it.outstanding, sar(1000)); // native
  assert.equal(it.outstandingBase, Math.round(sar(1000) * 14.33)); // 12/07 rate, not the 10/05 one
  assert.equal(r.totals.payable, it.outstandingBase);
  assert.equal(r.currency, 'EGP');
  assert.deepEqual(it.nextDue, { date: '2026-12-20', amount: sar(1000), currency: 'SAR', amountBase: it.outstandingBase });
  assert.equal(r.upcoming[0].currency, 'SAR');
  assert.equal(r.upcoming[0].amount, sar(1000));
  assert.equal(r.upcoming[0].amountBase, it.outstandingBase);
});

test('overdue totals are in base and mixed currencies add up in base', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  f.debt({ direction: 'owed_to_me', person: 'أ', openingAmount: sar(100), date: '2026-10-05', currency: 'SAR', dueDate: '2026-12-01', collectible: true });
  f.debt({ direction: 'owed_to_me', person: 'ب', openingAmount: egp(500), date: '2026-10-05', dueDate: '2026-12-01', collectible: true });
  const r = computeDebts(f.state, f.today);
  const sarBase = Math.round(sar(100) * 14.33);
  assert.equal(r.totals.receivable, sarBase + egp(500));
  assert.equal(r.totals.overdueReceivable, sarBase + egp(500));
  assert.equal(r.totals.collectibleReceivable, sarBase + egp(500));
  const sarItem = r.items.find((x) => x.currency === 'SAR');
  assert.equal(sarItem.overdueAmount, sar(100));
  assert.equal(sarItem.overdueAmountBase, sarBase);
});
