import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp } from './_helpers.js';
import { makeZakatRecord, makeSnapshot } from '../../src/core/schema.js';
import { percentOf } from '../../src/core/money.js';
import { buildInstallments } from '../../src/domain/debts.js';
import {
  nisabInfo, zakatRate, hawlInfo, computeZakat, buildZakatRecord, zakatPaidFor, suggestHawlStart,
} from '../../src/domain/zakat.js';

// 24K gold at 6,000 EGP/g -> nisab = 85 g = 510,000 EGP
const PRICES = { gold24: egp(6000), gold21: egp(5250), gold18: egp(4500), silver: egp(75) };
const NISAB = egp(510000);

/** Prices fresh, hawl started 2026-01-01 (Hijri) -> due 2026-12-21. */
function zf(settings = {}, today = '2026-12-09') {
  return fixture({
    today,
    settings: { metalPrices: { ...PRICES }, metalPricesUpdatedAt: '2026-12-05', hawlStartDate: '2026-01-01', ...settings },
  });
}

const byId = (z, id) => z.items.find((it) => it.id === id);
const codes = (z) => z.warnings.map((w) => w.code);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

// ---------------------------------------------------------------------------
// nisab, rate, hawl
// ---------------------------------------------------------------------------

test('nisabInfo: 85 g of 24K gold by default, 595 g of silver on request', () => {
  assert.deepEqual(nisabInfo({ metalPrices: PRICES }), {
    basis: 'gold', grams: 85, pricePerGram: egp(6000), value: NISAB, missingPrice: false,
  });
  assert.deepEqual(nisabInfo({ nisabBasis: 'silver', metalPrices: { ...PRICES, silver: egp(75.5) } }), {
    basis: 'silver', grams: 595, pricePerGram: egp(75.5), value: 595 * 7550, missingPrice: false,
  });
  // fractional minor price rounds the nisab half away from zero: 85 x 660000.5 = 56100042.5
  assert.equal(nisabInfo({ metalPrices: { gold24: 660000.5 } }).value, 56100043);
});

test('nisabInfo flags a missing price', () => {
  for (const settings of [undefined, {}, { metalPrices: { gold24: 0 } }, { metalPrices: { gold24: -5 } }, { metalPrices: { gold24: 'x' } }]) {
    const n = nisabInfo(settings);
    assert.equal(n.basis, 'gold');
    assert.equal(n.value, 0);
    assert.equal(n.pricePerGram, 0);
    assert.equal(n.missingPrice, true);
  }
  // silver basis looks at the silver price only
  assert.equal(nisabInfo({ nisabBasis: 'silver', metalPrices: { gold24: egp(6000), silver: 0 } }).missingPrice, true);
});

test('zakatRate: 2.5% per Hijri year, 2.577% per Gregorian year', () => {
  assert.equal(zakatRate({}), 2.5);
  assert.equal(zakatRate(undefined), 2.5);
  assert.equal(zakatRate({ zakatCalendar: 'hijri' }), 2.5);
  assert.equal(zakatRate({ zakatCalendar: 'gregorian' }), 2.577);
});

test('hawlInfo: not set', () => {
  const f = zf({ hawlStartDate: null });
  assert.deepEqual(hawlInfo(f.state, f.today), {
    startDate: null, dueDate: null, daysLeft: null, status: 'not_set', calendar: 'hijri', dueDateHijri: null,
  });
  f.state.settings.hawlStartDate = '2026-13-01';
  assert.equal(hawlInfo(f.state, f.today).status, 'not_set', 'invalid date');
});

test('hawlInfo: running Hijri hawl with the Hijri due date', () => {
  const f = zf();
  assert.deepEqual(hawlInfo(f.state, f.today), {
    startDate: '2026-01-01', dueDate: '2026-12-21', daysLeft: 12, status: 'running', calendar: 'hijri',
    dueDateHijri: '12 رجب 1448 هـ',
  });
  f.state.settings.digits = 'arab';
  assert.equal(hawlInfo(f.state, f.today).dueDateHijri, '١٢ رجب ١٤٤٨ هـ');
});

test('hawlInfo: due exactly on the Hijri anniversary, and stays due afterwards', () => {
  // 29 Jumada al-Akhirah 1447 -> 29 Jumada al-Akhirah 1448
  const f = zf({ hawlStartDate: '2025-12-20' });
  const before = hawlInfo(f.state, '2026-12-08');
  assert.equal(before.dueDate, '2026-12-09');
  assert.equal(before.status, 'running');
  assert.equal(before.daysLeft, 1);
  const on = hawlInfo(f.state, '2026-12-09');
  assert.equal(on.status, 'due');
  assert.equal(on.daysLeft, 0);
  assert.equal(on.dueDateHijri, '29 جمادى الآخرة 1448 هـ');
  const after = hawlInfo(f.state, '2026-12-15');
  assert.equal(after.status, 'due');
  assert.equal(after.daysLeft, -6);
});

test('hawlInfo: a hawl starting on 1 Ramadan ends on 1 Ramadan; Gregorian hawl is one calendar year', () => {
  const f = zf({ hawlStartDate: '2026-02-18' });
  const h = hawlInfo(f.state, f.today);
  assert.equal(h.dueDate, '2027-02-08');
  assert.equal(h.dueDateHijri, '1 رمضان 1448 هـ');
  const g = zf({ zakatCalendar: 'gregorian' });
  const hg = hawlInfo(g.state, g.today);
  assert.equal(hg.calendar, 'gregorian');
  assert.equal(hg.dueDate, '2027-01-01');
  assert.equal(hg.daysLeft, 23);
});

// ---------------------------------------------------------------------------
// computeZakat: the zakatable base
// ---------------------------------------------------------------------------

function fullScenario(settings = {}) {
  const f = zf(settings);
  const cash = f.account({ type: 'cash', name: 'كاش', openingBalance: egp(20000), openingDate: '2026-01-01' });
  const bank = f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(400000), openingDate: '2026-01-01' });
  const savings = f.account({ type: 'savings', name: 'توفير', openingBalance: egp(100000), openingDate: '2026-01-01' });
  const wallet = f.account({ type: 'wallet', name: 'محفظة', openingBalance: egp(-500), openingDate: '2026-01-01' });
  const oldEmpty = f.account({ type: 'bank', name: 'حساب قديم', openingBalance: 0, archived: true, openingDate: '2025-01-01' });
  const oldSafe = f.account({ type: 'cash', name: 'خزنة قديمة', openingBalance: egp(1000), archived: true, openingDate: '2025-01-01' });
  const notYet = f.account({ type: 'bank', name: 'حساب جديد', openingBalance: egp(5000), openingDate: '2026-12-20' });

  const goldBars = f.holding({
    name: 'سبائك ذهب', assetClass: 'gold', karat: 21, priceSource: 'gold21',
    openingQuantity: 20, openingCost: egp(80000), openingDate: '2025-06-01',
  });
  const jewelry = f.holding({
    name: 'شبكة', assetClass: 'gold', karat: 21, priceSource: 'gold21', isPersonalJewelry: true,
    openingQuantity: 30, openingCost: egp(100000), openingDate: '2020-01-01',
  });
  const flat = f.holding({
    name: 'شقة التجمع', assetClass: 'real_estate', price: egp(2000000),
    openingQuantity: 1, openingCost: egp(1500000), openingDate: '2022-01-01',
  });
  const stock = f.holding({
    name: 'أسهم شركة', assetClass: 'stock', price: egp(50), zakatablePct: 40,
    openingQuantity: 100, openingCost: egp(4000), openingDate: '2026-01-01',
  });
  const cert = f.holding({
    name: 'شهادة بنك فيصل', assetClass: 'islamic_deposit', unit: 'egp', price: 100,
    openingQuantity: 50000, openingCost: egp(50000), openingDate: '2026-01-01',
  });
  const sold = f.holding({ name: 'صندوق اتباع', assetClass: 'equity_fund', price: egp(10) });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: sold.id, quantity: 100, date: '2026-02-01' });
  f.tx({ type: 'sell', amount: egp(1000), accountId: bank.id, holdingId: sold.id, quantity: 100, date: '2026-03-01' });

  const brother = f.debt({ direction: 'owed_to_me', person: 'أخويا محمد', openingAmount: egp(5000), date: '2026-03-01' });
  f.tx({ type: 'repay_in', amount: egp(1000), accountId: cash.id, debtId: brother.id, date: '2026-06-01' });
  const friend = f.debt({ direction: 'owed_to_me', person: 'صاحبي', openingAmount: egp(3000), collectible: false, date: '2025-01-01' });
  const settled = f.debt({ direction: 'owed_to_me', person: 'جار', openingAmount: egp(700), closed: true, date: '2025-01-01' });
  // 24 monthly installments of 1,000 from 2026-01-15; 11 paid -> 12 more fall due within 12 months
  const murabaha = f.debt({
    direction: 'i_owe', person: 'محل الأجهزة', kind: 'murabaha', openingAmount: egp(24000), date: '2026-01-01',
    installments: buildInstallments({ total: egp(24000), count: 24, firstDueDate: '2026-01-15' }, f.uid),
  });
  f.tx({ type: 'repay_out', amount: egp(11000), accountId: bank.id, debtId: murabaha.id, date: '2026-11-15' });
  const qard = f.debt({ direction: 'i_owe', person: 'خالي', openingAmount: egp(2000), date: '2026-05-01' });
  const later = f.debt({ direction: 'i_owe', person: 'شريك', openingAmount: egp(10000), date: '2026-05-01', dueDate: '2028-06-01' });
  const closedOwe = f.debt({ direction: 'i_owe', person: 'قديم', openingAmount: egp(999), closed: true, date: '2025-01-01' });
  return {
    f, cash, bank, savings, wallet, oldEmpty, oldSafe, notYet, goldBars, jewelry, flat, stock, cert, sold,
    brother, friend, settled, murabaha, qard, later, closedOwe,
  };
}

test('computeZakat: full breakdown, totals and amount due', () => {
  const s = fullScenario();
  const z = computeZakat(s.f.state, s.f.today);
  assert.equal(z.asOf, '2026-12-09');
  assert.equal(z.valuationDate, '2026-12-09');
  assert.deepEqual(z.items.map((it) => it.kind), [
    'account', 'account', 'account', 'account', 'account',
    'holding', 'holding', 'holding', 'holding', 'holding',
    'receivable', 'receivable',
    'deduction', 'deduction', 'deduction',
  ]);
  assert.deepEqual(z.totals, {
    cash: egp(21000 + 389000 + 100000 + 1000),
    investments: egp(105000 + 2000 + 50000),
    receivables: egp(4000),
    gross: egp(672000),
    deductions: egp(14000),
    net: egp(658000),
  });
  assert.deepEqual(z.nisab, nisabInfo(s.f.state.settings));
  assert.equal(z.rate, 2.5);
  assert.equal(z.aboveNisab, true);
  assert.equal(z.due, egp(16450));
  assert.deepEqual(codes(z), []);
});

test('computeZakat: every account counts, negative balances count as 0', () => {
  const s = fullScenario();
  const z = computeZakat(s.f.state, s.f.today);
  const bank = byId(z, s.bank.id);
  assert.deepEqual(bank, { kind: 'account', id: s.bank.id, label: 'بنك مصر', value: egp(389000), pct: 100, zakatable: egp(389000), note: '' });
  assert.equal(byId(z, s.savings.id).zakatable, egp(100000), 'emergency savings are zakatable too');
  const wallet = byId(z, s.wallet.id);
  assert.equal(wallet.value, egp(-500));
  assert.equal(wallet.zakatable, 0);
  assert.equal(wallet.pct, 0);
  assert.match(wallet.note, /بالسالب/);
  assert.equal(byId(z, s.oldEmpty.id), undefined, 'archived and empty');
  assert.equal(byId(z, s.notYet.id), undefined, 'opened after the valuation date');
  assert.equal(byId(z, s.oldSafe.id).zakatable, egp(1000));
  assert.match(byId(z, s.oldSafe.id).note, /مؤرشف/);
});

test('computeZakat: holdings by zakatablePct, real estate and jewelry notes, labels', () => {
  const s = fullScenario();
  const z = computeZakat(s.f.state, s.f.today);
  const gold = byId(z, s.goldBars.id);
  assert.equal(gold.label, 'سبائك ذهب', 'class name already in the holding name');
  assert.equal(gold.value, egp(105000));
  assert.equal(gold.zakatable, egp(105000));
  assert.match(gold.note, /بقيمته السوقية/);

  const jewelry = byId(z, s.jewelry.id);
  assert.equal(jewelry.label, 'شبكة (ذهب)');
  assert.equal(jewelry.value, egp(157500));
  assert.equal(jewelry.pct, 0);
  assert.equal(jewelry.zakatable, 0, 'personal jewelry exempt by default (majority view)');
  assert.match(jewelry.note, /جمهور الفقهاء/);
  assert.match(jewelry.note, /الحنفية/);

  const flat = byId(z, s.flat.id);
  assert.equal(flat.label, 'شقة التجمع (عقار)');
  assert.equal(flat.value, egp(2000000));
  assert.equal(flat.zakatable, 0);
  assert.match(flat.note, /عقار للسكن أو الإيجار: الزكاة في الإيجار المدخر فقط/);

  const stock = byId(z, s.stock.id);
  assert.equal(stock.pct, 40);
  assert.equal(stock.zakatable, egp(2000));
  assert.match(stock.note, /الأصول الزكوية/);

  const cert = byId(z, s.cert.id);
  assert.equal(cert.label, 'شهادة بنك فيصل (شهادة إسلامية)');
  assert.equal(cert.zakatable, egp(50000));
  assert.equal(cert.note, '');

  assert.equal(byId(z, s.sold.id), undefined, 'nothing held');
});

test('computeZakat: personal jewelry counts when the user follows the Hanafi view', () => {
  const s = fullScenario({ zakatJewelry: 'zakatable' });
  const z = computeZakat(s.f.state, s.f.today);
  const jewelry = byId(z, s.jewelry.id);
  assert.equal(jewelry.pct, 100);
  assert.equal(jewelry.zakatable, egp(157500));
  assert.match(jewelry.note, /حسب اختيارك/);
  assert.equal(z.totals.investments, egp(157000 + 157500));
});

test('computeZakat: receivables and debt deductions', () => {
  const s = fullScenario();
  const z = computeZakat(s.f.state, s.f.today);
  assert.deepEqual(byId(z, s.brother.id), {
    kind: 'receivable', id: s.brother.id, label: 'مستحق من أخويا محمد', value: egp(4000), pct: 100, zakatable: egp(4000), note: '',
  });
  const friend = byId(z, s.friend.id);
  assert.equal(friend.label, 'مستحق من صاحبي');
  assert.equal(friend.zakatable, 0, 'doubtful debts are not zakatable until received');
  assert.match(friend.note, /غير مرجو السداد/);
  assert.equal(byId(z, s.settled.id), undefined);

  const murabaha = byId(z, s.murabaha.id);
  assert.equal(murabaha.label, 'دين لـ محل الأجهزة');
  assert.equal(murabaha.value, egp(13000), 'outstanding');
  assert.equal(murabaha.zakatable, -egp(12000), 'only installments due within 12 months');
  assert.ok(Math.abs(murabaha.pct - (12000 / 13000) * 100) < 1e-9);
  assert.match(murabaha.note, /خلال 12 شهرًا/);

  const qard = byId(z, s.qard.id);
  assert.equal(qard.zakatable, -egp(2000), 'no due date: deducted in full');
  assert.match(qard.note, /بدون موعد سداد/);

  const later = byId(z, s.later.id);
  assert.equal(later.zakatable, 0, 'due after more than a year');
  assert.equal(later.pct, 0);
  assert.match(later.note, /بعد أكثر من 12 شهرًا/);
  assert.equal(byId(z, s.closedOwe.id), undefined);
});

test('computeZakat: deduction window boundary is asOf + 365 days', () => {
  const f = zf();
  f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2026-01-01' });
  const onLimit = f.debt({ direction: 'i_owe', person: 'أ', openingAmount: egp(1000), date: '2026-06-01', dueDate: '2027-12-09' });
  const pastLimit = f.debt({ direction: 'i_owe', person: 'ب', openingAmount: egp(1000), date: '2026-06-01', dueDate: '2027-12-10' });
  const overdue = f.debt({ direction: 'i_owe', person: 'ج', openingAmount: egp(1000), date: '2026-01-01', dueDate: '2026-10-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(byId(z, onLimit.id).zakatable, -egp(1000));
  assert.equal(byId(z, pastLimit.id).zakatable, 0);
  assert.equal(byId(z, overdue.id).zakatable, -egp(1000), 'overdue debts are deducted');
  assert.equal(z.totals.deductions, egp(2000));
});

test('computeZakat: deductions can never push the net below zero; the setting turns them off', () => {
  const f = zf();
  f.account({ type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' });
  f.debt({ direction: 'i_owe', person: 'خالي', openingAmount: egp(5000), date: '2026-05-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.totals.gross, egp(1000));
  assert.equal(z.totals.deductions, egp(5000));
  assert.equal(z.totals.net, 0);
  assert.equal(z.due, 0);

  f.state.settings.zakatDeductDebts = false;
  const off = computeZakat(f.state, f.today);
  assert.equal(off.items.filter((it) => it.kind === 'deduction').length, 0);
  assert.equal(off.totals.deductions, 0);
  assert.equal(off.totals.net, egp(1000));
});

test('computeZakat: a holding without any price is valued at cost, with a note', () => {
  const f = zf({ metalPrices: { ...PRICES, gold18: 0 } });
  const h = f.holding({
    name: 'ذهب 18', assetClass: 'gold', karat: 18, priceSource: 'gold18',
    openingQuantity: 10, openingCost: egp(30000), openingDate: '2026-01-01',
  });
  const item = byId(computeZakat(f.state, f.today), h.id);
  assert.equal(item.value, egp(30000));
  assert.match(item.note, /تكلفة الشراء/);
});

test('computeZakat: nisab boundary (net >= nisab) and rounding of the amount due', () => {
  const at = zf();
  at.account({ type: 'bank', openingBalance: NISAB, openingDate: '2026-01-01' });
  const z = computeZakat(at.state, at.today);
  assert.equal(z.aboveNisab, true);
  assert.equal(z.due, egp(12750));

  const below = zf();
  below.account({ type: 'bank', openingBalance: NISAB - 1, openingDate: '2026-01-01' });
  const zb = computeZakat(below.state, below.today);
  assert.equal(zb.aboveNisab, false);
  assert.equal(zb.due, 0);
  assert.ok(codes(zb).includes('below_nisab'));

  // 51,000,020 x 2.5% = 1,275,000.5 -> rounds half away from zero
  const half = zf();
  half.account({ type: 'bank', openingBalance: NISAB + 20, openingDate: '2026-01-01' });
  assert.equal(computeZakat(half.state, half.today).due, 1275001);

  // partial holdings round too: 333 x 40% = 133.2
  const part = zf();
  const h = part.holding({ assetClass: 'stock', price: 333, zakatablePct: 40, openingQuantity: 1, openingCost: 300, openingDate: '2026-01-01' });
  assert.equal(byId(computeZakat(part.state, part.today), h.id).zakatable, 133);
});

test('computeZakat: Gregorian hawl uses 2.577%', () => {
  const f = zf({ zakatCalendar: 'gregorian' });
  f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2026-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.rate, 2.577);
  assert.equal(z.hawl.dueDate, '2027-01-01');
  assert.equal(z.due, percentOf(egp(600000), 2.577));
  assert.equal(z.due, egp(15462));
});

// ---------------------------------------------------------------------------
// warnings
// ---------------------------------------------------------------------------

test('computeZakat on an empty state', () => {
  const f = fixture();
  const z = computeZakat(f.state, f.today);
  assert.deepEqual(z.items, []);
  assert.deepEqual(z.totals, { cash: 0, investments: 0, receivables: 0, gross: 0, deductions: 0, net: 0 });
  assert.equal(z.aboveNisab, false);
  assert.equal(z.due, 0);
  assert.equal(z.hawl.status, 'not_set');
  assert.equal(z.currentHawlKey, null);
  assert.equal(z.paidCurrent, 0);
  assert.equal(z.remainingCurrent, 0);
  assert.deepEqual(z.records, []);
  assert.equal(z.unpaidRecordsTotal, 0);
  assert.deepEqual(codes(z), ['missing_price', 'hawl_not_set']);
});

test('computeZakat: a missing gold price means the nisab cannot be judged', () => {
  const f = zf({ metalPrices: { gold24: 0, gold21: egp(5250), gold18: 0, silver: 0 } });
  f.account({ type: 'bank', openingBalance: egp(10000000), openingDate: '2026-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.nisab.missingPrice, true);
  assert.equal(z.aboveNisab, false);
  assert.equal(z.due, 0);
  assert.equal(z.remainingCurrent, 0);
  assert.deepEqual(codes(z), ['missing_price'], 'no below_nisab or stale warning without a price');
  assert.match(z.warnings[0].message, /^سعر الذهب غير مُدخل: لا يمكن معرفة النصاب/);
  assert.match(z.warnings[0].message, /عيار 24/);

  f.state.settings.nisabBasis = 'silver';
  f.state.settings.metalPrices.silver = 0;
  assert.match(computeZakat(f.state, f.today).warnings[0].message, /^سعر الفضة غير مُدخل: لا يمكن معرفة النصاب/);
});

test('computeZakat: stale metal prices after 7 days', () => {
  const f = zf({ metalPricesUpdatedAt: '2026-12-02' });
  f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2026-01-01' });
  assert.deepEqual(codes(computeZakat(f.state, f.today)), [], '7 days is still fresh');
  f.state.settings.metalPricesUpdatedAt = '2026-12-01';
  const z = computeZakat(f.state, f.today);
  assert.deepEqual(codes(z), ['stale_price']);
  assert.match(z.warnings[0].message, /منذ 8 أيام/);
  assert.equal(z.due, egp(15000), 'a stale price still gives an estimate');
  f.state.settings.metalPricesUpdatedAt = null;
  const unknown = computeZakat(f.state, f.today);
  assert.deepEqual(codes(unknown), ['stale_price']);
  assert.match(unknown.warnings[0].message, /غير معروف/);
});

test('computeZakat: warnings for an unset hawl and wealth below the nisab', () => {
  const f = zf({ hawlStartDate: null });
  f.account({ type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.deepEqual(codes(z), ['hawl_not_set', 'below_nisab']);
  assert.match(z.warnings[0].message, /بداية الحول/);
  assert.match(z.warnings[1].message, /أقل من النصاب/);
  assert.equal(z.currentHawlKey, null);
  assert.equal(z.hawl.status, 'not_set');

  // once the hawl date has passed, the message speaks about that date
  const due = zf({ hawlStartDate: '2025-12-20' }); // due 2026-12-09 = today
  due.account({ type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' });
  const zd = computeZakat(due.state, due.today);
  assert.deepEqual(codes(zd), ['below_nisab']);
  assert.match(zd.warnings[0].message, /في موعد الحول كان أقل من النصاب/);
});

test('computeZakat: real estate held for sale is zakatable at market value', () => {
  const f = zf();
  const plot = f.holding({
    name: 'أرض للبيع', assetClass: 'real_estate', zakatablePct: 100, price: egp(300000),
    openingQuantity: 1, openingCost: egp(250000), openingDate: '2025-01-01',
  });
  const item = byId(computeZakat(f.state, f.today), plot.id);
  assert.equal(item.zakatable, egp(300000));
  assert.match(item.note, /عروض تجارة/);
});

// ---------------------------------------------------------------------------
// payments, records, valuation date
// ---------------------------------------------------------------------------

test('computeZakat: payments for the current hawl, saved records newest first', () => {
  const f = zf();
  const bank = f.account({ type: 'bank', name: 'بنك', openingBalance: egp(800000), openingDate: '2025-01-01' });
  f.state.zakatRecords.push(makeZakatRecord({ hawlStart: '2024-01-12', hawlEnd: '2024-12-31', due: egp(8000) }, f.env()));
  f.state.zakatRecords.push(makeZakatRecord({ hawlStart: '2025-01-01', hawlEnd: '2025-12-31', due: egp(9000) }, f.env()));
  f.tx({ type: 'zakat', amount: egp(8000), accountId: bank.id, hawlKey: '2024-12-31', date: '2025-01-05' });
  f.tx({ type: 'zakat', amount: egp(4000), accountId: bank.id, hawlKey: '2025-12-31', date: '2026-01-10' });
  const before = computeZakat(f.state, f.today);
  assert.equal(before.totals.cash, egp(788000), 'last years\' zakat left the account');
  assert.equal(before.due, egp(19700));

  // paid in advance for this hawl (due 2026-12-21), plus one dated after asOf
  f.tx({ type: 'zakat', amount: egp(5000), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-12-05' });
  f.tx({ type: 'zakat', amount: egp(3000), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-12-10' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.currentHawlKey, '2026-12-21');
  assert.equal(z.totals.cash, egp(788000), 'zakat paid in advance still counts as part of the wealth');
  assert.equal(z.due, before.due, 'paying early never lowers the amount due');
  assert.match(byId(z, bank.id).note, /مقدمًا/);
  assert.equal(z.paidCurrent, egp(5000));
  assert.equal(z.remainingCurrent, egp(14700));
  assert.deepEqual(z.records.map((r) => [r.record.hawlEnd, r.paid, r.remaining]), [
    ['2025-12-31', egp(4000), egp(5000)],
    ['2024-12-31', egp(8000), 0],
  ]);
  assert.equal(z.unpaidRecordsTotal, egp(5000));

  const later = computeZakat(f.state, '2026-12-12');
  assert.equal(later.paidCurrent, egp(8000));
  assert.equal(later.due, before.due);
  assert.equal(later.remainingCurrent, egp(11700));

  f.tx({ type: 'zakat', amount: egp(20000), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-12-09' });
  assert.equal(computeZakat(f.state, f.today).remainingCurrent, 0, 'overpaying never goes negative');
});

test('computeZakat: once the hawl is due, balances are valued on the due date', () => {
  const f = zf({ hawlStartDate: '2025-12-20', metalPricesUpdatedAt: '2026-12-18' }, '2026-12-20');
  const bank = f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const atDue = computeZakat(f.state, '2026-12-09');
  assert.equal(atDue.hawl.status, 'due');
  assert.equal(atDue.due, egp(15000));
  f.tx({ type: 'income', amount: egp(100000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-15' });
  f.tx({ type: 'zakat', amount: egp(10000), accountId: bank.id, hawlKey: '2026-12-09', date: '2026-12-16' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.asOf, '2026-12-20');
  assert.equal(z.valuationDate, '2026-12-09');
  assert.equal(z.hawl.daysLeft, -11);
  assert.equal(z.totals.cash, egp(600000));
  assert.equal(z.due, egp(15000), 'later income and the payment itself do not change it');
  assert.equal(z.paidCurrent, egp(10000));
  assert.equal(z.remainingCurrent, egp(5000));
});

test('computeZakat: a saved record for the current hawl is not counted twice', () => {
  const f = zf({ hawlStartDate: '2025-12-20' }); // due 2026-12-09 = today
  const bank = f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  f.state.zakatRecords.push(makeZakatRecord({ hawlStart: '2025-12-20', hawlEnd: '2026-12-09', due: egp(15000) }, f.env()));
  f.tx({ type: 'zakat', amount: egp(6000), accountId: bank.id, hawlKey: '2026-12-09', date: '2026-12-09' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.currentHawlKey, '2026-12-09');
  assert.equal(z.paidCurrent, egp(6000));
  assert.equal(z.remainingCurrent, 0);
  assert.equal(z.records[0].remaining, egp(9000));
  assert.equal(z.unpaidRecordsTotal, egp(9000));
});

test('zakatPaidFor sums zakat payments by hawl key', () => {
  const f = zf();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: '2025-01-01' });
  f.tx({ type: 'zakat', amount: egp(100), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-06-01' });
  f.tx({ type: 'zakat', amount: egp(50), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-12-30' });
  f.tx({ type: 'zakat', amount: egp(70), accountId: bank.id, hawlKey: '2025-12-31', date: '2026-01-02' });
  f.tx({ type: 'zakat', amount: egp(30), accountId: bank.id, date: '2026-06-01' });
  f.tx({ type: 'charity', amount: egp(999), accountId: bank.id, date: '2026-06-01' });
  assert.equal(zakatPaidFor(f.state, '2026-12-21'), egp(150));
  assert.equal(zakatPaidFor(f.state, '2026-12-21', '2026-12-09'), egp(100));
  assert.equal(zakatPaidFor(f.state, '2025-12-31'), egp(70));
  assert.equal(zakatPaidFor(f.state, null), 0, 'payments without a hawl key are never matched');
  assert.equal(zakatPaidFor(f.state, '2030-01-01'), 0);
});

// ---------------------------------------------------------------------------
// buildZakatRecord
// ---------------------------------------------------------------------------

test('buildZakatRecord snapshots the running hawl', () => {
  const s = fullScenario();
  const env = s.f.env();
  const rec = buildZakatRecord(s.f.state, s.f.today, env);
  const z = computeZakat(s.f.state, s.f.today);
  assert.match(rec.id, /^zk_/);
  assert.equal(rec.calculatedAt, env.now);
  assert.equal(rec.hawlStart, '2026-01-01');
  assert.equal(rec.hawlEnd, '2026-12-21');
  assert.equal(rec.nisab, NISAB);
  assert.equal(rec.rate, 2.5);
  assert.equal(rec.zakatable, z.totals.gross);
  assert.equal(rec.deductions, z.totals.deductions);
  assert.equal(rec.net, z.totals.net);
  assert.equal(rec.due, egp(16450));
  assert.deepEqual(rec.breakdown, z.items);
  assert.notEqual(rec.breakdown, z.items, 'stored as a copy');
  assert.equal(rec.note, '');
});

test('buildZakatRecord after the due date values balances on the due date', () => {
  const f = zf({ hawlStartDate: '2025-12-20' }, '2026-12-20');
  const bank = f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  f.tx({ type: 'income', amount: egp(100000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-15' });
  const rec = buildZakatRecord(f.state, f.today, f.env());
  assert.equal(rec.hawlStart, '2025-12-20');
  assert.equal(rec.hawlEnd, '2026-12-09');
  assert.equal(rec.zakatable, egp(600000));
  assert.equal(rec.due, egp(15000));
  assert.equal(rec.due, computeZakat(f.state, f.today).due, 'same number the zakat page shows');
});

test('buildZakatRecord without a hawl, without a price, and below the nisab', () => {
  const noHawl = zf({ hawlStartDate: null });
  noHawl.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const r1 = buildZakatRecord(noHawl.state, noHawl.today, noHawl.env());
  assert.equal(r1.hawlStart, null);
  assert.equal(r1.hawlEnd, '2026-12-09');
  assert.equal(r1.due, egp(15000));
  assert.match(r1.note, /لم تكن بداية الحول محددة/);

  const noPrice = zf({ metalPrices: { gold24: 0, gold21: 0, gold18: 0, silver: 0 } });
  noPrice.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const r2 = buildZakatRecord(noPrice.state, noPrice.today, noPrice.env());
  assert.equal(r2.due, 0);
  assert.equal(r2.nisab, 0);
  assert.match(r2.note, /لم يكن سعر الذهب مُدخلًا/);

  const poor = zf();
  poor.account({ type: 'bank', openingBalance: egp(1000), openingDate: '2025-01-01' });
  const r3 = buildZakatRecord(poor.state, poor.today, poor.env());
  assert.equal(r3.due, 0);
  assert.match(r3.note, /أقل من النصاب/);
});

// ---------------------------------------------------------------------------
// suggestHawlStart
// ---------------------------------------------------------------------------

test('suggestHawlStart: earliest snapshot at or above the nisab', () => {
  const f = zf({ hawlStartDate: null });
  f.state.snapshots = [
    makeSnapshot({ month: '2026-05', date: '2026-05-31', netWorth: egp(600000) }),
    makeSnapshot({ month: '2026-03', date: '2026-03-31', netWorth: egp(400000) }),
    makeSnapshot({ month: '2026-04', date: '2026-04-30', netWorth: NISAB }),
    makeSnapshot({ month: '2027-01', date: '2027-01-31', netWorth: egp(900000) }),
  ];
  assert.equal(suggestHawlStart(f.state, f.today), '2026-04-30');
  assert.equal(suggestHawlStart(f.state, '2026-04-29'), null, 'future snapshots are ignored');
  f.state.snapshots.push(makeSnapshot({ month: '2026-02', netWorth: egp(700000) }));
  assert.equal(suggestHawlStart(f.state, f.today), '2026-02-01', 'snapshot without a date -> start of its month');
});

test('suggestHawlStart: today when the current zakatable net reaches the nisab, else null', () => {
  const f = zf({ hawlStartDate: null });
  f.state.snapshots = [makeSnapshot({ month: '2026-10', date: '2026-10-31', netWorth: egp(1000) })];
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: '2025-01-01' });
  // a home is not zakatable: net worth is above the nisab but zakatable wealth is not
  f.holding({ assetClass: 'real_estate', price: egp(2000000), openingQuantity: 1, openingCost: egp(2000000), openingDate: '2025-01-01' });
  assert.equal(suggestHawlStart(f.state, f.today), null);
  f.tx({ type: 'income', amount: egp(500000), accountId: bank.id, categoryId: 'inc_business', date: '2026-12-01' });
  assert.equal(suggestHawlStart(f.state, f.today), '2026-12-09');
  f.state.settings.metalPrices.gold24 = 0;
  assert.equal(suggestHawlStart(f.state, f.today), null, 'no price, no suggestion');
});

test('zakat functions never mutate the state', () => {
  const s = fullScenario();
  s.f.state.zakatRecords.push(makeZakatRecord({ hawlStart: '2025-01-01', hawlEnd: '2025-12-31', due: egp(9000) }, s.f.env()));
  s.f.state.snapshots.push(makeSnapshot({ month: '2026-05', date: '2026-05-31', netWorth: egp(600000) }));
  const env = s.f.env();
  const before = JSON.stringify(s.f.state);
  deepFreeze(s.f.state);
  computeZakat(s.f.state, s.f.today);
  computeZakat(s.f.state, '2027-01-15');
  buildZakatRecord(s.f.state, s.f.today, env);
  suggestHawlStart(s.f.state, s.f.today);
  hawlInfo(s.f.state, s.f.today);
  zakatPaidFor(s.f.state, '2025-12-31');
  assert.equal(JSON.stringify(s.f.state), before);
});
