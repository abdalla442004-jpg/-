import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { makeZakatRecord, makeSnapshot } from '../../src/core/schema.js';
import { percentOf } from '../../src/core/money.js';
import { convert } from '../../src/core/fx.js';
import { buildInstallments } from '../../src/domain/debts.js';
import {
  nisabInfo, zakatRate, hawlInfo, computeZakat, buildZakatRecord, zakatPaidFor, suggestHawlStart, ZAKAT_SHARES_CLAIMS,
  ZAKAT_TRADE_GOODS_CLAIMS,
} from '../../src/domain/zakat.js';
import { ZAKAT_JEWELRY_OPTIONS, ZAKAT_JEWELRY_CLAIMS, ZAKAT_NISAB_CLAIMS } from '../../src/core/constants.js';
import { claimById, sourceById, sourceIdsForClaims } from '../../src/core/sources.js';

// 21K gold at 5,250 EGP/g -> nisab = 85 g of 21K (the default karat) = 446,250 EGP; 85 g of 24K at 6,000 = 510,000 EGP
const PRICES = { gold24: egp(6000), gold21: egp(5250), gold18: egp(4500), silver: egp(75) };
const NISAB = 85 * PRICES.gold21;
const NISAB_24 = 85 * PRICES.gold24;

/** Prices fresh, hawl started 2026-01-01 (Hijri) -> due 2026-12-21. */
function zf(settings = {}, today = '2026-12-09') {
  return fixture({
    today,
    settings: { metalPrices: { ...PRICES }, metalPricesUpdatedAt: '2026-12-05', hawlStartDate: '2026-01-01', ...settings },
  });
}

const byId = (z, id) => z.items.find((it) => it.id === id);
const codes = (z) => z.warnings.map((w) => w.code);

// How a zakat text would name a school of law or the majority ("الحنفية" holds "حنفي", "المالكية" holds "مالكي", and
// "الشافعي" is in "الشافعية"; "الأحناف" and "الشوافع" are the common Egyptian names of the Hanafis and Shafi'is). A text
// that names one must cite a verified claim whose quote names it (SPEC §15.0).
const SCHOOL_TERMS = Object.freeze([
  'حنفي', 'حنيفة', 'أحناف', 'مالكي', 'الشافعي', 'شوافع', 'الحنابلة', 'حنبلي', 'الإمام أحمد', 'جمهور', 'مذهب',
]);
// Mizan's own rule on the scope of the jewelry setting, appended to both jewelry notes (names no school)
const JEWELRY_SCOPE = 'وميزان يطبّق اختيارك على كل ذهب أو فضة علّمته حُليًّا للاستعمال الشخصي.';
const SCHOOL_NAMES = new RegExp(SCHOOL_TERMS.join('|'));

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

test('nisabInfo: 85 g of 21K gold by default, 85 g of 24K or 595 g of silver on request', () => {
  assert.equal(NISAB, egp(446250));
  assert.deepEqual(nisabInfo({ metalPrices: PRICES }), {
    basis: 'gold', karat: 21, metal: 'gold21', priceKey: 'gold21', fromGold24: false, grams: 85, pricePerGram: egp(5250),
    value: NISAB, missingPrice: false, currency: 'EGP', priceCurrency: 'EGP', pricePerGramBase: egp(5250),
    label: 'قيمة 85 جرام ذهب عيار 21', priceName: 'سعر جرام الذهب عيار 21',
    claimIds: [...ZAKAT_NISAB_CLAIMS], sourceIds: ['ifta-fatwa-8087', 'ifta-fatwa-8848'],
  });
  assert.deepEqual(nisabInfo({ nisabGoldKarat: 24, metalPrices: PRICES }), {
    basis: 'gold', karat: 24, metal: 'gold24', priceKey: 'gold24', fromGold24: false, grams: 85, pricePerGram: egp(6000),
    value: NISAB_24, missingPrice: false, currency: 'EGP', priceCurrency: 'EGP', pricePerGramBase: egp(6000),
    label: 'قيمة 85 جرام ذهب عيار 24 (ذهب خالص)', priceName: 'سعر جرام الذهب عيار 24', claimIds: [], sourceIds: [],
  });
  // the karat setting does not touch the silver nisab
  for (const nisabGoldKarat of [21, 24]) {
    assert.deepEqual(nisabInfo({ nisabBasis: 'silver', nisabGoldKarat, metalPrices: { ...PRICES, silver: egp(75.5) } }), {
      basis: 'silver', karat: null, metal: 'silver', priceKey: 'silver', fromGold24: false, grams: 595, pricePerGram: egp(75.5),
      value: 595 * 7550, missingPrice: false, currency: 'EGP', priceCurrency: 'EGP', pricePerGramBase: egp(75.5),
      label: 'قيمة 595 جرام فضة', priceName: 'سعر جرام الفضة', claimIds: [], sourceIds: [],
    });
  }
  // fractional minor price rounds the nisab half away from zero: 85 x 577500.5 = 49087542.5, 85 x 660000.5 = 56100042.5
  assert.equal(nisabInfo({ metalPrices: { gold21: 577500.5 } }).value, 49087543);
  assert.equal(nisabInfo({ nisabGoldKarat: 24, metalPrices: { gold24: 660000.5 } }).value, 56100043);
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
    'account', 'account', 'account', 'account',
    'holding', 'holding', 'holding', 'holding', 'holding',
    'receivable', 'receivable',
    'deduction', 'deduction', 'deduction', 'deduction',
  ]);
  assert.deepEqual(z.totals, {
    cash: egp(21000 + 389000 + 100000 + 1000),
    investments: egp(105000 + 2000 + 50000),
    receivables: egp(4000),
    gross: egp(672000),
    deductions: egp(500 + 12000 + 2000),
    net: egp(657500),
  });
  assert.deepEqual(z.nisab, nisabInfo(s.f.state.settings));
  assert.equal(z.rate, 2.5);
  assert.equal(z.aboveNisab, true);
  assert.equal(z.due, egp(16437.5));
  assert.deepEqual(codes(z), []);
});

test('computeZakat: every account counts; a negative balance is a debt due now, deducted from the base', () => {
  const s = fullScenario();
  const z = computeZakat(s.f.state, s.f.today);
  const bank = byId(z, s.bank.id);
  assert.deepEqual(bank, {
    kind: 'account', id: s.bank.id, label: 'بنك مصر', value: egp(389000), currency: 'EGP', valueBase: egp(389000),
    pct: 100, zakatable: egp(389000), note: '',
  });
  assert.equal(byId(z, s.savings.id).zakatable, egp(100000), 'emergency savings are zakatable too');
  const wallet = byId(z, s.wallet.id);
  assert.equal(wallet.kind, 'deduction');
  assert.equal(wallet.label, 'محفظة');
  assert.equal(wallet.value, egp(500));
  assert.equal(wallet.pct, 100);
  assert.equal(wallet.zakatable, -egp(500));
  assert.match(wallet.note, /بالسالب/);
  assert.match(wallet.note, /دين مستحق الآن/);
  assert.equal(byId(z, s.oldEmpty.id), undefined, 'archived and empty');
  assert.equal(byId(z, s.notYet.id), undefined, 'opened after the valuation date');
  assert.equal(byId(z, s.oldSafe.id).zakatable, egp(1000));
  assert.match(byId(z, s.oldSafe.id).note, /مؤرشف/);

  // not deducting debts: the negative balance stays listed at 0
  s.f.state.settings.zakatDeductDebts = false;
  const off = byId(computeZakat(s.f.state, s.f.today), s.wallet.id);
  assert.equal(off.kind, 'account');
  assert.equal(off.value, egp(-500));
  assert.equal(off.pct, 0);
  assert.equal(off.zakatable, 0);
  assert.match(off.note, /لا يُخصم/);
});

test('computeZakat: an overdraft or credit card balance lowers the base like any debt due now', () => {
  // silver nisab: 595 g x 78 = 46,410
  const f = zf({ nisabBasis: 'silver', metalPrices: { ...PRICES, silver: egp(78) }, hawlStartDate: '2025-12-20' });
  f.account({ type: 'bank', name: 'جاري', openingBalance: egp(100000), openingDate: '2025-01-01' });
  const card = f.account({ type: 'other', name: 'بطاقة ائتمان', openingBalance: 0, openingDate: '2025-01-01' });
  f.tx({ type: 'expense', amount: egp(30000), accountId: card.id, categoryId: 'exp_shopping', date: '2026-11-20' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.hawl.status, 'due');
  assert.equal(z.totals.cash, egp(100000));
  assert.equal(z.totals.deductions, egp(30000));
  assert.equal(z.totals.net, egp(70000));
  assert.equal(z.due, egp(1750));
  assert.equal(byId(z, card.id).zakatable, -egp(30000));

  f.state.settings.zakatDeductDebts = false;
  const off = computeZakat(f.state, f.today);
  assert.equal(off.totals.deductions, 0);
  assert.equal(off.totals.net, egp(100000));
  assert.equal(off.due, egp(2500));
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
  assert.equal(jewelry.zakatable, 0, 'personal jewelry exempt by default (Mizan\'s default, settings.zakatJewelry)');
  // both views with who holds each, as Dar al-Ifta fatwa 8848 names them, and the item cites it
  assert.match(jewelry.note, /جمهور الفقهاء \(المالكية، والشافعية في الأظهر، والحنابلة في ظاهر المذهب\)/);
  assert.match(jewelry.note, /رأي الحنفية، وقول للإمام الشافعي ورواية عن الإمام أحمد/);
  assert.match(jewelry.note, /ويمكنك اختيار الرأي الثاني من الإعدادات/);
  // this note also shows under Mizan's default, which the user may never have changed: it says that the first view is
  // Mizan's default before it offers the second
  assert.match(jewelry.note, /والرأي الأول هو ما يأخذ به ميزان افتراضيًا، ويمكنك اختيار الرأي الثاني من الإعدادات/);
  // the views speak of a woman's adornment jewelry; applying the setting to all gold or silver marked as personal
  // jewelry is Mizan's own rule, and the note says so after the two views
  assert.ok(jewelry.note.endsWith(` ${JEWELRY_SCOPE}`), jewelry.note);
  assert.ok(jewelry.note.indexOf(JEWELRY_SCOPE) > jewelry.note.indexOf(ZAKAT_JEWELRY_OPTIONS.zakatable.note));
  assert.doesNotMatch(JEWELRY_SCOPE, SCHOOL_NAMES);
  assert.deepEqual(jewelry.claimIds, ['sharia:ifta-8848-jewelry-zakat']);
  assert.deepEqual(jewelry.sourceIds, ['ifta-fatwa-8848']);

  const flat = byId(z, s.flat.id);
  assert.equal(flat.label, 'شقة التجمع (عقار)');
  assert.equal(flat.value, egp(2000000));
  assert.equal(flat.zakatable, 0);
  // the test is the intent at purchase (trade), not whether it is offered for sale
  assert.match(flat.note, /لم تشتره بنية التجارة/);
  assert.match(flat.note, /الإيجار المدخر/);
  assert.match(flat.note, /اجعل نسبة الزكاة 100%/);
  assert.doesNotMatch(flat.note, /معروض للبيع/);
  // zakat every hawl on real estate bought for trade is disputed (fatwa 6851): the note labels it as Mizan's rule and
  // says only that scholars differ, naming no one
  assert.match(flat.note, /وقاعدة ميزان أن يُزكّى كل حول بقيمته السوقية حتى لو لم تعرضه للبيع بعد \(وفي ذلك خلاف بين العلماء\)/);
  assert.doesNotMatch(flat.note, SCHOOL_NAMES);
  assert.equal(flat.claimIds, undefined, 'the note on real estate not held for trade names no view and cites nothing');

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

test('computeZakat: personal jewelry counts when the user picks the view that it is zakatable', () => {
  const s = fullScenario({ zakatJewelry: 'zakatable' });
  const z = computeZakat(s.f.state, s.f.today);
  const jewelry = byId(z, s.jewelry.id);
  assert.equal(jewelry.pct, 100);
  assert.equal(jewelry.zakatable, egp(157500));
  assert.match(jewelry.note, /حسب اختيارك/);
  assert.ok(jewelry.note.includes(ZAKAT_JEWELRY_OPTIONS.zakatable.note) && jewelry.note.includes(ZAKAT_JEWELRY_OPTIONS.exempt.note));
  assert.ok(jewelry.note.endsWith(`${ZAKAT_JEWELRY_OPTIONS.exempt.note} ${JEWELRY_SCOPE}`), 'Mizan\'s scope rule after the two views');
  assert.ok(!jewelry.note.includes('افتراضيًا'), 'the user picked this view: the note does not speak of the default');
  assert.deepEqual(jewelry.claimIds, ['sharia:ifta-8848-jewelry-zakat']);
  assert.deepEqual(jewelry.sourceIds, ['ifta-fatwa-8848']);
  assert.equal(z.totals.investments, egp(157000 + 157500));
});

test('computeZakat: receivables and debt deductions', () => {
  const s = fullScenario();
  const z = computeZakat(s.f.state, s.f.today);
  assert.deepEqual(byId(z, s.brother.id), {
    kind: 'receivable', id: s.brother.id, label: 'مستحق من أخويا محمد', value: egp(4000), currency: 'EGP', valueBase: egp(4000),
    pct: 100, zakatable: egp(4000), note: '',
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
  assert.equal(z.due, egp(11156.25)); // 2.5% of 446,250

  const below = zf();
  below.account({ type: 'bank', openingBalance: NISAB - 1, openingDate: '2026-01-01' });
  const zb = computeZakat(below.state, below.today);
  assert.equal(zb.aboveNisab, false);
  assert.equal(zb.due, 0);
  assert.ok(codes(zb).includes('below_nisab'));

  // 44,625,020 x 2.5% = 1,115,625.5 -> rounds half away from zero
  const half = zf();
  half.account({ type: 'bank', openingBalance: NISAB + 20, openingDate: '2026-01-01' });
  assert.equal(computeZakat(half.state, half.today).due, 1115626);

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
  // neither a 21K nor a 24K price (an 18K price is never used for the nisab)
  const f = zf({ metalPrices: { gold24: 0, gold21: 0, gold18: egp(4500), silver: 0 } });
  f.account({ type: 'bank', openingBalance: egp(10000000), openingDate: '2026-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.nisab.missingPrice, true);
  assert.equal(z.aboveNisab, false);
  assert.equal(z.due, 0);
  assert.equal(z.remainingCurrent, 0);
  assert.deepEqual(codes(z), ['missing_price'], 'no below_nisab or stale warning without a price');
  assert.equal(z.warnings[0].message, 'سعر الذهب غير مُدخل: لا يمكن معرفة النصاب، وهو قيمة 85 جرام ذهب عيار 21، ولا حساب الزكاة المستحقة. أدخل من الإعدادات سعر جرام الذهب عيار 21 (أو سعر عيار 24 ليُحسب منه).');
  // 85 g of 24K needs the 24K price: a 21K price alone does not give it
  f.state.settings.nisabGoldKarat = 24;
  f.state.settings.metalPrices.gold21 = egp(5250);
  const z24 = computeZakat(f.state, f.today);
  assert.equal(z24.nisab.missingPrice, true);
  assert.equal(z24.warnings[0].message, 'سعر الذهب غير مُدخل: لا يمكن معرفة النصاب، وهو قيمة 85 جرام ذهب عيار 24 (ذهب خالص)، ولا حساب الزكاة المستحقة. أدخل من الإعدادات سعر جرام الذهب عيار 24.');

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
  assert.match(z.warnings[1].message, /يبدأ حولك من اليوم الذي تبلغ فيه أموالك النصاب/);
});

test('computeZakat: below the nisab mid-hawl, the message gives both views on the hawl without naming who holds them', () => {
  const f = zf(); // running, due 2026-12-21
  f.account({ type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.hawl.status, 'running');
  assert.deepEqual(codes(z), ['below_nisab']);
  const msg = z.warnings[0].message;
  // no verified page names who holds which view (src/core/sources.js), so the message names no school (SPEC §6.2)
  assert.doesNotMatch(msg, SCHOOL_NAMES);
  assert.match(msg, /رأيان معروفان عند العلماء/);
  assert.match(msg, /الأول أن العبرة ببلوغ النصاب في أول الحول وآخره، فلا ينقطع الحول بنقص المال في أثنائه/);
  assert.match(msg, /والثاني أن الحول ينقطع متى نقص المال عن النصاب/);
  // Mizan's choice is labelled as Mizan's, and the user who follows the other view is told what to do
  assert.match(msg, /وميزان يأخذ بالرأي الأول/);
  assert.match(msg, /فإن أخذت بالرأي الثاني فعدّل تاريخ بداية الحول/);
});

test('computeZakat: real estate held for sale is zakatable at market value', () => {
  const f = zf();
  const plot = f.holding({
    name: 'أرض للبيع', assetClass: 'real_estate', zakatablePct: 100, price: egp(300000),
    openingQuantity: 1, openingCost: egp(250000), openingDate: '2025-01-01',
  });
  const item = byId(computeZakat(f.state, f.today), plot.id);
  assert.equal(item.zakatable, egp(300000));
  assert.match(item.note, /بنية التجارة/);
  assert.match(item.note, /عروض التجارة/);
  // who holds each view on a trader who waits for the price to rise, and the view Dar al-Ifta chose, as fatwa 6851
  // states them, with what it answered (shares held for a rise); then the same body's fatwa 8767, whose yearly rule for
  // shares bought to be sold when their price rises is the one Mizan applies; Mizan's view and why, and both fatwas
  // cited (SPEC §11, §15.0)
  assert.match(item.note, /يرى الجمهور من الحنفية والشافعية والحنابلة أن عليه الزكاة لكل سنة بقيمته وإن لم يُبَع/);
  assert.match(item.note, /ويرى المالكية أنه لا زكاة عليه إلا بعد البيع، فإذا باعه زكّاه لسنة واحدة/);
  assert.ok(item.note.includes('واختارت دار الإفتاء المصرية رأي المالكية في فتواها 6851 (2021) عن أسهم يشتريها صاحبها وينتظر ارتفاع سعرها، '
    + 'أما فتواها 8767 (2025) فترى أن السهم الذي اشتراه صاحبه متربصًا بغلاء سعره ليبيعه يُزكّى زكاة عروض التجارة بقيمته السوقية في نهاية الحول.'), item.note);
  assert.ok(item.note.endsWith('وميزان يأخذ برأي الجمهور، وهو ما يوافق فتوى 8767، فيحسب زكاته كل حول بقيمته السوقية، فاسأل عالمًا تثق فيه.'), item.note);
  assert.deepEqual(item.claimIds, [...ZAKAT_TRADE_GOODS_CLAIMS]);
  assert.deepEqual(item.claimIds, ['sharia:ifta-6851-trade-goods-mutarabbis', 'sharia:ifta-8767-zakah-shares']);
  assert.deepEqual(item.sourceIds, ['ifta-fatwa-6851', 'ifta-fatwa-8767']);
  // the numbers and years in the note are those of the cited sources, and what it says of each fatwa is in its quote
  for (const id of item.sourceIds) {
    const s = sourceById(id);
    assert.ok(item.note.includes(`${s.number} (${s.year})`), `${id}: ${s.number} (${s.year})`);
  }
  assert.match(claimById('sharia:ifta-6851-trade-goods-mutarabbis').quote, /وربما أشتري الأسهم وأنتظر فترة طويلة حتى يرتفع سعر الأسهم/);
  assert.match(claimById('sharia:ifta-6851-trade-goods-mutarabbis').quote, /الذي نختاره للفتوى هو قول المالكية/);
  const q8767 = claimById('sharia:ifta-8767-zakah-shares').quote;
  for (const part of ['واشتراها المساهم متربصًا بها غلاء الأسعار ليبيعها', 'زكاة عروض التجارة', 'بحساب قيمتها السوقية في نهاية الحول']) {
    assert.ok(q8767.includes(part), part);
  }
});

test('who holds a view: a zakat text names a school or the majority only when it cites a claim whose quote names it', () => {
  const cited = [];
  const check = (where, text, claimIds) => {
    const named = SCHOOL_TERMS.filter((t) => String(text).includes(t));
    if (!named.length) return;
    assert.ok(Array.isArray(claimIds) && claimIds.length > 0, `${where}: names ${named.join('، ')} and cites a claim`);
    const quotes = claimIds.map((id) => {
      const c = claimById(id);
      assert.ok(c, `${where}: ${id} is in the registry`);
      return c.quote;
    });
    for (const t of named) assert.ok(quotes.some((q) => q.includes(t)), `${where}: «${t}» is in a quote it cites`);
    cited.push(...claimIds);
  };
  // the settings options (each note names who holds its view), with frozen citations
  for (const [key, o] of Object.entries(ZAKAT_JEWELRY_OPTIONS)) {
    check(`jewelry option ${key}`, `${o.label} ${o.note}`, o.claimIds);
    assert.deepEqual(o.claimIds, [...ZAKAT_JEWELRY_CLAIMS], key);
    assert.deepEqual(o.sourceIds, sourceIdsForClaims(ZAKAT_JEWELRY_CLAIMS), key);
    assert.ok(Object.isFrozen(o.claimIds) && Object.isFrozen(o.sourceIds), key);
  }
  // every item note and warning of breakdowns with each kind of holding, account and debt, under both jewelry choices
  for (const zakatJewelry of ['exempt', 'zakatable']) {
    const s = fullScenario({ zakatJewelry });
    const opening = { openingQuantity: 1, openingDate: '2025-01-01' };
    s.f.holding({ ...opening, name: 'أرض للتجارة', assetClass: 'real_estate', zakatablePct: 100, price: egp(300000), openingCost: egp(250000) });
    s.f.holding({ ...opening, name: 'محل', assetClass: 'real_estate', zakatablePct: 50, price: egp(300000), openingCost: egp(250000) });
    s.f.holding({ ...opening, name: 'ورشة', assetClass: 'business', price: egp(200000), openingCost: egp(200000) });
    s.f.holding({ ...opening, name: 'صندوق', assetClass: 'equity_fund', zakatablePct: 0, price: egp(10), openingCost: egp(10) });
    s.f.holding({ ...opening, name: 'خاتم فضة', assetClass: 'silver', isPersonalJewelry: true, openingQuantity: 50, openingCost: egp(4000) });
    s.f.holding({ ...opening, name: 'سهم بلا سعر', assetClass: 'stock', openingQuantity: 10, openingCost: egp(500) });
    const z = computeZakat(s.f.state, s.f.today);
    for (const it of z.items) check(`${zakatJewelry}: ${it.label}`, it.note || '', it.claimIds);
    for (const w of z.warnings) assert.doesNotMatch(w.message, SCHOOL_NAMES, `${zakatJewelry}: ${w.code}`);
    // a silver ring marked as personal jewelry gets the jewelry note, which says that Mizan applies the choice to it
    const ring = z.items.find((it) => it.label.startsWith('خاتم فضة'));
    assert.ok(ring && ring.note.includes(JEWELRY_SCOPE), `${zakatJewelry}: ${ring && ring.note}`);
  }
  // the below-nisab warning, in each hawl state (running, due, not set), names no school: no verified page does
  for (const hawlStartDate of ['2026-01-01', '2025-12-20', null]) {
    const f = zf({ hawlStartDate });
    f.account({ type: 'cash', openingBalance: egp(1000), openingDate: '2026-01-01' });
    const z = computeZakat(f.state, f.today);
    assert.ok(codes(z).includes('below_nisab'), String(hawlStartDate));
    for (const w of z.warnings) assert.doesNotMatch(w.message, SCHOOL_NAMES, `${hawlStartDate}: ${w.code}`);
  }
  // the texts that name who holds a view are the jewelry notes (fatwa 8848) and trade real estate (fatwas 6851 and 8767)
  assert.deepEqual([...new Set(cited)].sort(),
    ['sharia:ifta-6851-trade-goods-mutarabbis', 'sharia:ifta-8767-zakah-shares', 'sharia:ifta-8848-jewelry-zakat']);
});

test('computeZakat: a business share counts only its zakatable assets; shares say how to set the percentage', () => {
  const f = zf();
  f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const shop = f.holding({
    name: 'ورشة', assetClass: 'business', price: egp(200000),
    openingQuantity: 1, openingCost: egp(200000), openingDate: '2025-01-01',
  });
  const partner = f.holding({
    name: 'محل', assetClass: 'business', price: egp(100000), zakatablePct: 30,
    openingQuantity: 1, openingCost: egp(100000), openingDate: '2025-01-01',
  });
  const stock = f.holding({
    name: 'سهم', assetClass: 'stock', price: egp(50), openingQuantity: 100, openingCost: egp(5000), openingDate: '2025-01-01',
  });
  const fund = f.holding({
    name: 'صندوق', assetClass: 'equity_fund', price: egp(10), openingQuantity: 100, openingCost: egp(1000), openingDate: '2025-01-01',
  });
  const z = computeZakat(f.state, f.today);
  for (const item of [byId(z, shop.id), byId(z, partner.id)]) {
    assert.match(item.note, /أمواله الزكوية فقط/);
    assert.match(item.note, /المعدات والمباني/);
  }
  assert.equal(byId(z, partner.id).zakatable, egp(30000));
  for (const item of [byId(z, stock.id), byId(z, fund.id)]) {
    assert.equal(item.pct, 100);
    assert.match(item.note, /للمتاجرة/);
    assert.match(item.note, /طويل الأجل/);
    assert.match(item.note, /مجمع الفقه الإسلامي/);
    assert.match(item.note, /يُخرج الزكاة عنك \(قرار المجمع 28 \(4\/3\)\) فاجعلها 0%/);
    // both views on shares held for the long term, with the decision numbers the registry verified
    assert.match(item.note, /معيار أيوفي للزكاة \(35\)/);
    assert.match(item.note, /121 \(13\/3\)/);
    assert.match(item.note, /دار الإفتاء المصرية \(فتوى 8767\)/);
    // fatwa 8767 limits zakat on the profit only to a non-commercial company's shares not bought for trade; a commercial
    // company's shares are zakated at market value, so 0% is offered for the first only
    assert.match(item.note, /أسهم الشركة غير التجارية \(الخدمية والإنتاجية والصناعية\) التي لم تشترها للتجارة لا زكاة في أصلها/);
    assert.match(item.note, /أما أسهم الشركة التجارية فتُزكّى زكاة عروض التجارة بقيمتها السوقية/);
    assert.match(item.note, /على رأي دار الإفتاء اجعلها 0% في أسهم الشركة غير التجارية/);
    assert.doesNotMatch(item.note, /أن الأسهم غير التجارية/);
    assert.doesNotMatch(item.note, /3\/4|3\/13|120/);
    assert.deepEqual(item.claimIds, [...ZAKAT_SHARES_CLAIMS]);
    assert.deepEqual(item.sourceIds, ['aaoifi-ss35', 'iifa-121', 'ifta-fatwa-8767', 'iifa-28']);
    for (const id of item.claimIds) assert.ok(claimById(id), `${id} is in the registry`);
    for (const id of item.sourceIds) assert.ok(sourceById(id), `${id} is in the registry`);
  }
  for (const item of [byId(z, shop.id), byId(z, partner.id)]) assert.equal(item.claimIds, undefined, 'only shares carry the shares claims');
});

test('computeZakat: riba and impermissible income waiting to be given away is not zakatable', () => {
  // silver nisab: 595 g x 78 = 46,410. Halal money 40,000 + riba interest 10,000 -> 40,000, below the nisab
  const f = zf({ nisabBasis: 'silver', metalPrices: { ...PRICES, silver: egp(78) }, hawlStartDate: '2025-12-20' });
  f.account({ type: 'bank', name: 'بنك إسلامي', openingBalance: egp(40000), openingDate: '2025-01-01' });
  const conv = f.account({ type: 'bank', name: 'بنك تقليدي', openingBalance: 0, openingDate: '2025-01-01' });
  f.tx({ type: 'income', amount: egp(10000), accountId: conv.id, categoryId: 'inc_interest', date: '2026-06-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.hawl.status, 'due');
  assert.equal(z.totals.cash, egp(50000));
  assert.deepEqual(byId(z, 'purification'), {
    kind: 'deduction',
    id: 'purification',
    label: 'مبالغ التطهير (فوائد ربوية وأرباح غير مشروعة)',
    value: egp(10000),
    currency: 'EGP',
    valueBase: egp(10000),
    pct: 100,
    zakatable: -egp(10000),
    note: byId(z, 'purification').note,
  });
  assert.match(byId(z, 'purification').note, /ليست ملكًا لك/);
  assert.equal(z.totals.net, egp(40000));
  assert.equal(z.aboveNisab, false);
  assert.equal(z.due, 0);

  // deducted whatever the debts setting: it is not the user's money at all
  f.state.settings.zakatDeductDebts = false;
  assert.equal(computeZakat(f.state, f.today).totals.net, egp(40000));

  // once given away, nothing is left to deduct
  f.tx({ type: 'charity', amount: egp(10000), accountId: conv.id, purification: true, date: '2026-12-01' });
  const after = computeZakat(f.state, f.today);
  assert.equal(byId(after, 'purification'), undefined);
  assert.equal(after.totals.net, egp(40000));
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
  // 5,000 of last year's zakat is still unpaid: a debt due now, deducted from this hawl's base
  const unpaid = before.items.find((it) => it.kind === 'deduction');
  assert.equal(unpaid.value, egp(5000));
  assert.match(unpaid.label, /زكاة حول سابق لم تُخرج/);
  assert.equal(before.totals.net, egp(783000));
  assert.equal(before.due, egp(19575));

  // paid in advance for this hawl (due 2026-12-21), plus one dated after asOf
  f.tx({ type: 'zakat', amount: egp(5000), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-12-05' });
  f.tx({ type: 'zakat', amount: egp(3000), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-12-10' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.currentHawlKey, '2026-12-21');
  assert.equal(z.totals.cash, egp(788000), 'zakat paid in advance still counts as part of the wealth');
  assert.equal(z.due, before.due, 'paying early never lowers the amount due');
  assert.match(byId(z, bank.id).note, /مقدمًا/);
  assert.equal(z.paidCurrent, egp(5000));
  assert.equal(z.remainingCurrent, egp(14575));
  assert.deepEqual(z.records.map((r) => [r.record.hawlEnd, r.paid, r.remaining]), [
    ['2025-12-31', egp(4000), egp(5000)],
    ['2024-12-31', egp(8000), 0],
  ]);
  assert.equal(z.unpaidRecordsTotal, egp(5000));

  const later = computeZakat(f.state, '2026-12-12');
  assert.equal(later.paidCurrent, egp(8000));
  assert.equal(later.due, before.due);
  assert.equal(later.remainingCurrent, egp(11575));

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

test('zakatPaidFor sums zakat payments by hawl key; untagged payments pay the open hawl', () => {
  const f = zf(); // open hawl 2026-01-01 -> 2026-12-21
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: '2025-01-01' });
  f.tx({ type: 'zakat', amount: egp(100), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-06-01' });
  f.tx({ type: 'zakat', amount: egp(50), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-12-30' });
  f.tx({ type: 'zakat', amount: egp(70), accountId: bank.id, hawlKey: '2025-12-31', date: '2026-01-02' });
  // no hawl key (a recurring zakat rule, a quick entry): paid after the open hawl started -> that hawl
  f.tx({ type: 'zakat', amount: egp(30), accountId: bank.id, date: '2026-06-01' });
  // paid before any hawl started: pays none
  f.tx({ type: 'zakat', amount: egp(40), accountId: bank.id, date: '2025-12-15' });
  f.tx({ type: 'charity', amount: egp(999), accountId: bank.id, date: '2026-06-01' });
  assert.equal(zakatPaidFor(f.state, '2026-12-21'), egp(180));
  assert.equal(zakatPaidFor(f.state, '2026-12-21', '2026-12-09'), egp(130));
  assert.equal(zakatPaidFor(f.state, '2026-12-21', '2026-05-31'), 0);
  assert.equal(zakatPaidFor(f.state, '2025-12-31'), egp(70));
  assert.equal(zakatPaidFor(f.state, null), 0);
  assert.equal(zakatPaidFor(f.state, '2030-01-01'), 0);
});

test('computeZakat: zakat paid without a hawl key (a monthly recurring rule) is credited to the hawl', () => {
  // silver nisab 44,625; hawl 2025-12-25 -> 2026-12-14; 500 a month for 10 months, no hawl key
  const f = zf({ nisabBasis: 'silver', hawlStartDate: '2025-12-25' });
  const bank = f.account({ type: 'bank', openingBalance: egp(200000), openingDate: '2025-01-01' });
  for (let m = 2; m <= 11; m += 1) {
    f.tx({ type: 'zakat', amount: egp(500), accountId: bank.id, date: `2026-${String(m).padStart(2, '0')}-01` });
  }
  const z = computeZakat(f.state, f.today);
  assert.equal(z.hawl.dueDate, '2026-12-14');
  assert.equal(z.totals.cash, egp(200000), 'paid in advance, so still part of the wealth');
  assert.match(byId(z, bank.id).note, /مقدمًا/);
  assert.equal(z.due, egp(5000));
  assert.equal(z.paidCurrent, egp(5000));
  assert.equal(z.remainingCurrent, 0);

  // close the hawl: the saved record keeps the payments and the next hawl starts with nothing paid
  const rec = buildZakatRecord(f.state, '2026-12-15', f.env());
  assert.equal(rec.hawlEnd, '2026-12-14');
  assert.equal(rec.due, egp(5000));
  f.state.zakatRecords.push(rec);
  f.state.settings.hawlStartDate = rec.hawlEnd;
  const next = computeZakat(f.state, '2026-12-15');
  assert.deepEqual(next.records.map((r) => [r.paid, r.remaining]), [[egp(5000), 0]]);
  assert.equal(next.unpaidRecordsTotal, 0);
  assert.equal(next.paidCurrent, 0);
  assert.equal(next.totals.cash, egp(195000), 'no add-back: those payments belonged to the closed hawl');
  assert.equal(zakatPaidFor(f.state, rec.hawlEnd), egp(5000));
});

test('computeZakat: an untagged payment after closing a hawl settles the saved record first', () => {
  const f = zf({ hawlStartDate: '2025-12-20' }); // due 2026-12-09 = today
  const bank = f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const rec = buildZakatRecord(f.state, f.today, f.env());
  assert.equal(rec.due, egp(15000));
  f.state.zakatRecords.push(rec);
  f.state.settings.hawlStartDate = rec.hawlEnd;
  const pay = f.tx({ type: 'zakat', amount: egp(15000), accountId: bank.id, date: '2026-12-10' });
  const z = computeZakat(f.state, '2026-12-15');
  assert.deepEqual(z.records.map((r) => [r.paid, r.remaining]), [[egp(15000), 0]]);
  assert.equal(z.unpaidRecordsTotal, 0);
  assert.equal(z.paidCurrent, 0);
  assert.equal(z.totals.cash, egp(585000), 'it paid the closed hawl: no add-back to the new one');

  // paying more than the record needs: the rest is an advance on the open hawl
  pay.amount = egp(20000);
  const over = computeZakat(f.state, '2026-12-15');
  assert.deepEqual(over.records.map((r) => [r.paid, r.remaining]), [[egp(15000), 0]]);
  assert.equal(over.paidCurrent, egp(5000));
  assert.equal(over.totals.cash, egp(585000), '580,000 + the 5,000 paid in advance');
});

test('computeZakat: untagged payments pay older unpaid hawls first, split across them', () => {
  const f = zf();
  const bank = f.account({ type: 'bank', openingBalance: egp(800000), openingDate: '2024-01-01' });
  f.state.zakatRecords.push(makeZakatRecord({ hawlStart: '2024-01-12', hawlEnd: '2024-12-31', due: egp(8000) }, f.env()));
  f.state.zakatRecords.push(makeZakatRecord({ hawlStart: '2025-01-01', hawlEnd: '2025-12-31', due: egp(9000) }, f.env()));
  f.tx({ type: 'zakat', amount: egp(12000), accountId: bank.id, date: '2026-02-01' });
  const z = computeZakat(f.state, f.today);
  assert.deepEqual(z.records.map((r) => [r.record.hawlEnd, r.paid, r.remaining]), [
    ['2025-12-31', egp(4000), egp(5000)],
    ['2024-12-31', egp(8000), 0],
  ]);
  assert.equal(z.paidCurrent, 0);
  assert.equal(zakatPaidFor(f.state, '2024-12-31', '2026-01-31'), 0, 'not paid yet on that date');
});

test('computeZakat: unpaid zakat of an earlier hawl is deducted; paying it late never changes this hawl', () => {
  // silver nisab 44,625; 400,000 in the bank; last hawl's zakat of 10,000 not paid yet
  const f = zf({ nisabBasis: 'silver' });
  const bank = f.account({ type: 'bank', openingBalance: egp(400000), openingDate: '2024-01-01' });
  const old = makeZakatRecord({ hawlStart: '2025-01-12', hawlEnd: '2025-12-31', due: egp(10000) }, f.env());
  f.state.zakatRecords.push(old);
  const z = computeZakat(f.state, f.today);
  const item = byId(z, old.id);
  assert.equal(item.kind, 'deduction');
  assert.equal(item.value, egp(10000));
  assert.equal(item.zakatable, -egp(10000));
  assert.match(item.label, /^زكاة حول سابق لم تُخرج \(/);
  assert.match(item.note, /دين واجب الأداء فورًا/);
  assert.equal(z.totals.net, egp(390000));
  assert.equal(z.due, egp(9750));
  assert.equal(z.remainingCurrent + z.unpaidRecordsTotal, egp(19750));

  // part of it paid now: the base stays wealth minus what is still owed
  f.tx({ type: 'zakat', amount: egp(4000), accountId: bank.id, hawlKey: '2025-12-31', date: '2026-06-01' });
  const partly = computeZakat(f.state, f.today);
  assert.equal(partly.totals.cash, egp(396000));
  assert.equal(byId(partly, old.id).value, egp(6000));
  assert.equal(partly.totals.net, egp(390000));
  assert.equal(partly.due, egp(9750));
  assert.equal(partly.unpaidRecordsTotal, egp(6000));

  // the debts setting off: not deducted
  f.state.settings.zakatDeductDebts = false;
  const off = computeZakat(f.state, f.today);
  assert.equal(byId(off, old.id), undefined);
  assert.equal(off.totals.net, egp(396000));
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
  assert.equal(rec.due, egp(16437.5));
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
  assert.match(r3.note, /وينتهي الحول/, 'a hawl that ends below the nisab lapses');
  assert.match(r3.note, /تبلغ فيه أموالك النصاب مرة أخرى/);
});

// ---------------------------------------------------------------------------
// suggestHawlStart
// ---------------------------------------------------------------------------

test('suggestHawlStart: earliest snapshot date whose zakatable net reached the nisab', () => {
  const f = zf({ hawlStartDate: null });
  const bank = f.account({ type: 'bank', openingBalance: egp(400000), openingDate: '2026-01-01' });
  f.tx({ type: 'income', amount: egp(110000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-04-15' }); // above NISAB
  // the snapshot's stored net worth does not matter: the zakatable net on its date does
  f.state.snapshots = [
    makeSnapshot({ month: '2026-05', date: '2026-05-31', netWorth: egp(600000) }),
    makeSnapshot({ month: '2026-03', date: '2026-03-31', netWorth: egp(900000) }),
    makeSnapshot({ month: '2026-04', date: '2026-04-30', netWorth: egp(1) }),
    makeSnapshot({ month: '2027-01', date: '2027-01-31', netWorth: egp(900000) }),
  ];
  assert.equal(suggestHawlStart(f.state, f.today), '2026-04-30');
  assert.equal(suggestHawlStart(f.state, '2026-04-10'), null, 'future snapshots are ignored');
  // a temporary balance above the nisab on 2026-02-01
  f.tx({ type: 'income', amount: egp(200000), accountId: bank.id, categoryId: 'inc_other', date: '2026-01-20' });
  f.tx({ type: 'expense', amount: egp(200000), accountId: bank.id, categoryId: 'exp_other', date: '2026-02-10' });
  f.state.snapshots.push(makeSnapshot({ month: '2026-02', netWorth: egp(0) }));
  assert.equal(suggestHawlStart(f.state, f.today), '2026-02-01', 'snapshot without a date -> start of its month');
});

test('suggestHawlStart: a home and personal jewelry raise net worth, not zakatable wealth', () => {
  const f = zf({ hawlStartDate: null });
  f.account({ type: 'bank', openingBalance: egp(30000), openingDate: '2026-01-01' });
  f.holding({ assetClass: 'real_estate', price: egp(2000000), openingQuantity: 1, openingCost: egp(2000000), openingDate: '2020-01-01' });
  f.holding({
    assetClass: 'gold', karat: 21, priceSource: 'gold21', isPersonalJewelry: true,
    openingQuantity: 60, openingCost: egp(180000), openingDate: '2019-01-01',
  });
  f.state.snapshots = ['2026-01', '2026-02', '2026-03'].map((m) => makeSnapshot({ month: m, date: `${m}-28`, netWorth: egp(2345000) }));
  assert.equal(suggestHawlStart(f.state, f.today), null);
  // a debt due within the year counts against the nisab too: 460,000 reaches 446,250, 440,000 does not
  f.account({ type: 'cash', openingBalance: egp(430000), openingDate: '2026-03-01' });
  assert.equal(suggestHawlStart(f.state, f.today), '2026-03-28');
  f.debt({ direction: 'i_owe', person: 'خالي', openingAmount: egp(20000), date: '2026-01-01' });
  assert.equal(suggestHawlStart(f.state, f.today), null);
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
  f.state.settings.metalPrices.gold21 = 0;
  assert.equal(suggestHawlStart(f.state, f.today), '2026-12-09', 'the 21K price is worked out from the 24K one');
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

// ---------------------------------------------------------------------------
// Currencies (SPEC §13.4): valued in the base currency at the rate of the hawl date
// ---------------------------------------------------------------------------

/** Base EGP with saved riyal rates (14 from Oct, 14.2 from Nov, 14.33 from 7 Dec), an EGP bank and riyal wealth. */
function riyalScenario(today = '2026-12-25') {
  const f = zf({ fxRates: sarRates() }, today);
  const bank = f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(400000), openingDate: '2025-06-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(20000), openingDate: '2025-06-01' });
  const fund = f.holding({ name: 'صندوق الراجحي', assetClass: 'equity_fund', currency: 'SAR', price: sar(12) });
  f.tx({ type: 'buy', amount: sar(10000), accountId: rajhi.id, holdingId: fund.id, quantity: 1000, date: '2026-10-05' });
  const brother = f.debt({ direction: 'owed_to_me', person: 'أخويا في الرياض', currency: 'SAR', openingAmount: sar(1000), date: '2026-03-01' });
  const colleague = f.debt({ direction: 'i_owe', person: 'زميل', currency: 'SAR', openingAmount: sar(500), date: '2026-05-01' });
  return { f, bank, rajhi, fund, brother, colleague };
}

const pick = (it) => [it.value, it.currency, it.valueBase, it.zakatable];

test('single currency: every item is in the base currency and valueBase equals value', () => {
  const s = fullScenario();
  const z = computeZakat(s.f.state, s.f.today);
  assert.equal(z.currency, 'EGP');
  assert.equal(z.nisab.currency, 'EGP');
  assert.equal(z.nisab.pricePerGramBase, z.nisab.pricePerGram);
  for (const it of z.items) {
    assert.equal(it.currency, 'EGP', it.label);
    assert.equal(it.valueBase, it.value, it.label);
  }
  assert.equal(codes(z).includes('fx_estimated'), false);
});

test('a hawl where the riyal rate changed during the year: every item is valued at the hawl date rate', () => {
  const s = riyalScenario('2026-12-25');
  const z = computeZakat(s.f.state, s.f.today);
  assert.equal(z.currency, 'EGP');
  assert.equal(z.valuationDate, '2026-12-21');
  // the rate of the due date (14.33, saved 7 Dec), not the 14 or 14.2 of earlier in the year
  assert.deepEqual(byId(z, s.rajhi.id), {
    kind: 'account', id: s.rajhi.id, label: 'الراجحي', value: sar(10000), currency: 'SAR', valueBase: egp(143300),
    pct: 100, zakatable: egp(143300), note: '',
  });
  assert.deepEqual(pick(byId(z, s.fund.id)), [sar(12000), 'SAR', egp(171960), egp(171960)]);
  assert.deepEqual(pick(byId(z, s.brother.id)), [sar(1000), 'SAR', egp(14330), egp(14330)]);
  assert.deepEqual(pick(byId(z, s.colleague.id)), [sar(500), 'SAR', egp(7165), -egp(7165)]);
  assert.deepEqual(pick(byId(z, s.bank.id)), [egp(400000), 'EGP', egp(400000), egp(400000)]);
  assert.deepEqual(z.totals, {
    cash: egp(400000 + 143300), investments: egp(171960), receivables: egp(14330),
    gross: egp(729590), deductions: egp(7165), net: egp(722425),
  });
  assert.equal(z.aboveNisab, true);
  assert.equal(z.due, percentOf(egp(722425), 2.5));
  assert.equal(codes(z).includes('fx_estimated'), false, 'every rate is saved');

  // while the hawl runs the wealth is valued on asOf, at that day's rate: 14.2 on 15 Nov
  const mid = computeZakat(s.f.state, '2026-11-15');
  assert.equal(mid.valuationDate, '2026-11-15');
  assert.equal(byId(mid, s.rajhi.id).valueBase, egp(142000));
  assert.equal(byId(mid, s.fund.id).valueBase, egp(170400));
  assert.equal(byId(mid, s.brother.id).valueBase, egp(14200));
  assert.equal(byId(mid, s.colleague.id).zakatable, -egp(7100));
  assert.equal(mid.totals.net, egp(400000 + 142000 + 170400 + 14200 - 7100));

  // the record that closes the hawl is in the base currency; its breakdown keeps native value, currency and base value
  const rec = buildZakatRecord(s.f.state, s.f.today, s.f.env());
  assert.equal(rec.currency, 'EGP');
  assert.equal(rec.hawlEnd, '2026-12-21');
  assert.equal(rec.net, egp(722425));
  assert.equal(rec.due, z.due);
  assert.deepEqual(rec.breakdown.find((it) => it.id === s.rajhi.id), byId(z, s.rajhi.id));
});

test('a payment made in SAR toward an EGP-base hawl is converted at the payment date', () => {
  const f = zf({ fxRates: sarRates() });
  f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(5000), openingDate: '2025-01-01' });
  const old = makeZakatRecord({ hawlStart: '2025-01-13', hawlEnd: '2026-01-01', currency: 'EGP', due: egp(10000) }, f.env());
  f.state.zakatRecords.push(old);
  f.tx({ type: 'zakat', amount: sar(500), accountId: rajhi.id, hawlKey: '2026-01-01', date: '2026-10-15' }); // x 14 = 7,000
  f.tx({ type: 'zakat', amount: sar(100), accountId: rajhi.id, hawlKey: '2026-01-01', date: '2026-11-15' }); // x 14.2 = 1,420
  assert.equal(zakatPaidFor(f.state, '2026-01-01', f.today), egp(8420));
  let z = computeZakat(f.state, f.today);
  assert.deepEqual(z.records, [{
    record: old, paid: egp(8420), remaining: egp(1580), currency: 'EGP', remainingBase: egp(1580),
    // a record saved before dueByCurrency owes its whole due in its own currency
    byCurrency: { EGP: { due: egp(10000), paid: egp(8420), remaining: egp(1580), remainingBase: egp(1580) } },
  }]);
  assert.equal(z.unpaidRecordsTotal, egp(1580));
  assert.deepEqual(pick(byId(z, old.id)), [egp(1580), 'EGP', egp(1580), -egp(1580)]);

  // a later rate never changes what was already paid
  f.state.settings.fxRates = [...sarRates(), { date: '2026-12-08', currency: 'SAR', rate: 15 }];
  assert.equal(zakatPaidFor(f.state, '2026-01-01', f.today), egp(8420));
  f.state.settings.fxRates = sarRates();

  // an untagged riyal payment settles the old hawl first (1,580 / 14.33 = 110.26 riyals); the other 89.74 riyals
  // are paid in advance for the open hawl, at the same date's rate (x 14.33 = 1,285.97)
  f.tx({ type: 'zakat', amount: sar(200), accountId: rajhi.id, date: '2026-12-08' });
  assert.equal(zakatPaidFor(f.state, '2026-01-01', f.today), egp(10000));
  assert.equal(zakatPaidFor(f.state, '2026-12-21', f.today), egp(1285.97));
  z = computeZakat(f.state, f.today);
  assert.equal(z.records[0].remaining, 0);
  assert.equal(z.records[0].remainingBase, 0);
  assert.equal(z.unpaidRecordsTotal, 0);
  assert.equal(z.paidCurrent, egp(1285.97));
  assert.equal(z.remainingCurrent, z.due - egp(1285.97));
  // the advance still counts as wealth, in riyals, in the account it was paid from: 4,200 + 89.74 riyals
  const acc = byId(z, rajhi.id);
  assert.equal(acc.value, sar(4289.74));
  assert.equal(acc.currency, 'SAR');
  assert.equal(acc.valueBase, Math.round(sar(4289.74) * 14.33));
  assert.match(acc.note, /مقدمًا/);
});

test('a saved hawl in riyals keeps its currency: EGP payments convert into riyals at their own date', () => {
  const f = zf({ fxRates: sarRates(), hawlStartDate: '2026-11-01' });
  const bank = f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const rec = makeZakatRecord({ hawlStart: '2025-11-12', hawlEnd: '2026-11-01', currency: 'SAR', due: sar(1000) }, f.env());
  f.state.zakatRecords.push(rec);
  f.tx({ type: 'zakat', amount: egp(7100), accountId: bank.id, hawlKey: '2026-11-01', date: '2026-11-10' }); // / 14.2 = 500 riyals
  assert.equal(zakatPaidFor(f.state, '2026-11-01', f.today), sar(500), 'in the record currency');
  const z = computeZakat(f.state, f.today);
  // still owed: 500 riyals, worth 7,165 EGP at the asOf rate (14.33)
  assert.deepEqual(z.records, [{
    record: rec, paid: sar(500), remaining: sar(500), currency: 'SAR', remainingBase: egp(7165),
    byCurrency: { SAR: { due: sar(1000), paid: sar(500), remaining: sar(500), remainingBase: egp(7165) } },
  }]);
  assert.equal(z.unpaidRecordsTotal, egp(7165));
  assert.deepEqual(pick(byId(z, rec.id)), [sar(500), 'SAR', egp(7165), -egp(7165)]);
});

test('paidCurrent is in the base currency even when the current hawl was saved in riyals', () => {
  const f = zf({ fxRates: sarRates() }, '2026-12-25');
  const bank = f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(5000), openingDate: '2025-01-01' });
  const rec = makeZakatRecord({ hawlStart: '2026-01-01', hawlEnd: '2026-12-21', currency: 'SAR', due: sar(1000) }, f.env());
  f.state.zakatRecords.push(rec);
  f.tx({ type: 'zakat', amount: sar(300), accountId: rajhi.id, hawlKey: '2026-12-21', date: '2026-12-22' });
  f.tx({ type: 'zakat', amount: egp(1433), accountId: bank.id, hawlKey: '2026-12-21', date: '2026-12-23' }); // = 100 riyals
  const z = computeZakat(f.state, f.today);
  assert.equal(z.currentHawlKey, '2026-12-21');
  assert.equal(z.records[0].paid, sar(400));
  assert.equal(z.records[0].remaining, sar(600));
  assert.equal(z.records[0].remainingBase, egp(600 * 14.33));
  assert.equal(z.unpaidRecordsTotal, egp(600 * 14.33));
  assert.equal(z.paidCurrent, egp(300 * 14.33) + egp(1433), 'the 400 riyals settled, in EGP at the hawl date rate');
  assert.equal(z.remainingCurrent, 0, 'the saved record tracks what is owed');
});

test('nisab: the metal price converts from metalPricesCurrency into the base currency at the valuation date', () => {
  const settings = { metalPrices: { gold21: sar(420) }, metalPricesCurrency: 'SAR', fxRates: sarRates() };
  // 21K at 420 riyals x 14.33 = 6,018.60 EGP a gram on the hawl date -> 85 g = 511,581 EGP
  assert.deepEqual(nisabInfo(settings, '2026-12-21'), {
    basis: 'gold', karat: 21, metal: 'gold21', priceKey: 'gold21', fromGold24: false, grams: 85, pricePerGram: sar(420),
    value: egp(511581), missingPrice: false, currency: 'EGP', priceCurrency: 'SAR', pricePerGramBase: egp(6018.6),
    label: 'قيمة 85 جرام ذهب عيار 21', priceName: 'سعر جرام الذهب عيار 21',
    claimIds: [...ZAKAT_NISAB_CLAIMS], sourceIds: ['ifta-fatwa-8087', 'ifta-fatwa-8848'],
  });
  assert.equal(nisabInfo(settings, '2026-11-15').value, egp(506940), 'x 14.2 in November');
  assert.equal(nisabInfo(settings).value, egp(511581), 'no date: the latest rate');
  // base SAR, prices in EGP: 6,000 / 14.33 = 418.70202373 riyals a gram (6 decimals of a halala kept) -> 35,589.67
  const inRiyals = nisabInfo({ currency: 'SAR', metalPrices: { gold21: egp(6000) }, fxRates: sarRates() }, '2026-12-21');
  assert.equal(inRiyals.currency, 'SAR');
  assert.equal(inRiyals.priceCurrency, 'EGP');
  assert.equal(inRiyals.pricePerGram, egp(6000));
  assert.equal(inRiyals.pricePerGramBase, 41870.202373);
  assert.equal(inRiyals.value, 3558967);

  // computeZakat compares the wealth with the nisab of the same date
  const f = zf(settings);
  f.account({ type: 'bank', openingBalance: egp(509000), openingDate: '2025-01-01' });
  const z = computeZakat(f.state, '2026-11-15');
  assert.equal(z.nisab.value, egp(506940));
  assert.equal(z.aboveNisab, true, '509,000 >= 506,940 at the November rate');
  assert.equal(computeZakat(f.state, '2026-12-25').aboveNisab, false, 'below 511,581 on the due date');
});

test('base SAR: EGP money is converted into riyals at the hawl date and the record is in riyals', () => {
  const f = zf({ currency: 'SAR', fxRates: sarRates() });
  const bank = f.account({ type: 'bank', name: 'بنك مصر', currency: 'EGP', openingBalance: egp(143300), openingDate: '2025-01-01' });
  f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(30000), openingDate: '2025-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.currency, 'SAR');
  assert.deepEqual(pick(byId(z, bank.id)), [egp(143300), 'EGP', sar(10000), sar(10000)]);
  assert.equal(z.totals.net, sar(40000));
  assert.equal(z.nisab.currency, 'SAR');
  // the EGP 21K price in riyals: 5,250 / 14.33 = 366.36427076 riyals a gram -> 85 g = 31,140.96
  assert.equal(z.nisab.value, 3114096, 'the EGP gold price in riyals: 31,140.96');
  assert.equal(z.due, sar(1000));
  // the UI passes no currency in env: the record still takes the base currency
  const rec = buildZakatRecord(f.state, f.today, { uid: f.uid, now: '2026-12-09T10:00:00.000Z', today: f.today });
  assert.equal(rec.currency, 'SAR');
  assert.equal(rec.due, sar(1000));
  assert.equal(rec.nisab, 3114096);
});

test('purification money is deducted per currency it is owed in, at the valuation date rate', () => {
  const f = zf({ fxRates: sarRates() });
  const bank = f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(1000), openingDate: '2025-01-01' });
  f.tx({ type: 'income', amount: egp(500), accountId: bank.id, categoryId: 'inc_interest', date: '2026-06-01' });
  f.tx({ type: 'income', amount: sar(100), accountId: rajhi.id, categoryId: 'inc_interest', date: '2026-10-10' });
  const z = computeZakat(f.state, f.today);
  const own = byId(z, 'purification');
  assert.deepEqual(pick(own), [egp(500), 'EGP', egp(500), -egp(500)]);
  assert.deepEqual(byId(z, 'purification:SAR'), {
    kind: 'deduction',
    id: 'purification:SAR',
    label: 'مبالغ التطهير بالريال (فوائد ربوية وأرباح غير مشروعة)',
    value: sar(100),
    currency: 'SAR',
    valueBase: egp(1433),
    pct: 100,
    zakatable: -egp(1433),
    note: own.note,
  });
  assert.equal(z.totals.deductions, egp(500 + 1433));
  // once the riyals are given away only the EGP line is left
  f.tx({ type: 'charity', amount: sar(100), accountId: rajhi.id, purification: true, date: '2026-12-01' });
  const after = computeZakat(f.state, f.today);
  assert.equal(byId(after, 'purification:SAR'), undefined);
  assert.equal(after.totals.deductions, egp(500));
});

test('riyal wealth valued without a saved rate is flagged', () => {
  const f = zf();
  f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(1000), openingDate: '2025-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(byId(z, rajhi.id).valueBase, egp(14330), 'the indicative rate (14.33) until a rate is saved');
  const w = z.warnings.find((x) => x.code === 'fx_estimated');
  assert.ok(w);
  assert.match(w.message, /الريال/);
  f.state.settings.fxRates = sarRates();
  assert.equal(codes(computeZakat(f.state, f.today)).includes('fx_estimated'), false);
  // metal prices quoted in riyals need the rate too
  const g = zf({ metalPricesCurrency: 'SAR', metalPrices: { gold24: sar(420) } });
  g.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  assert.ok(codes(computeZakat(g.state, g.today)).includes('fx_estimated'));
});

test('suggestHawlStart compares each snapshot date with the nisab at that date\'s rate', () => {
  // metal prices in riyals: 85 g of 21K x 420 riyals = 35,700 riyals = 499,800 EGP at 14 (Oct), 506,940 at 14.2 (Nov)
  const f = zf({ metalPricesCurrency: 'SAR', metalPrices: { gold21: sar(420) }, fxRates: sarRates(), hawlStartDate: null });
  f.account({ type: 'bank', openingBalance: egp(503000), openingDate: '2025-01-01' });
  f.state.snapshots.push(makeSnapshot({ month: '2026-11', date: '2026-11-05' }), makeSnapshot({ month: '2026-10', date: '2026-10-05' }));
  assert.equal(suggestHawlStart(f.state, f.today), '2026-10-05', '503,000 >= 499,800 on 5 Oct');
  f.state.snapshots = [makeSnapshot({ month: '2026-11', date: '2026-11-05' })];
  assert.equal(suggestHawlStart(f.state, f.today), null, '503,000 < 506,940 in November and < 511,581 today');
});

// ---------------------------------------------------------------------------
// Currencies: zakat is owed per currency (2.5% of what is held in each); the base currency only combines them
// ---------------------------------------------------------------------------

test('zakat is owed per currency: the riyals owed never depend on the base currency, even paid late', () => {
  const rates = () => [{ date: '2026-12-21', currency: 'SAR', rate: 14.33 }, { date: '2027-01-15', currency: 'SAR', rate: 15 }];
  for (const currency of ['EGP', 'SAR']) {
    const f = zf({
      currency, nisabBasis: 'silver', metalPrices: { ...PRICES, silver: egp(78) }, metalPricesUpdatedAt: '2027-01-19',
      hawlStartDate: '2025-12-21', zakatCalendar: 'gregorian', fxRates: rates(),
    }, '2027-01-20');
    const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(100000), openingDate: '2025-01-01' });
    const rec = buildZakatRecord(f.state, f.today, f.env());
    assert.equal(rec.currency, currency);
    assert.equal(rec.valuationDate, '2026-12-21');
    assert.deepEqual(rec.dueByCurrency, { SAR: sar(2577) }, `2.577% of 100,000 riyals (base ${currency})`);
    f.state.zakatRecords.push(rec);
    f.state.settings.hawlStartDate = rec.hawlEnd;
    // 2,000 riyals paid a month late, after the riyal rose from 14.33 to 15 pounds
    f.tx({ type: 'zakat', amount: sar(2000), accountId: rajhi.id, hawlKey: rec.hawlEnd, date: '2027-01-20' });
    const z = computeZakat(f.state, f.today);
    const [row] = z.records;
    const left = currency === 'SAR' ? sar(577) : egp(577 * 15); // what the last 577 riyals cost today
    assert.deepEqual(row.byCurrency, { SAR: { due: sar(2577), paid: sar(2000), remaining: sar(577), remainingBase: left } });
    assert.equal(row.remainingBase, left);
    assert.equal(z.unpaidRecordsTotal, left);
    // in the record currency: paid at the hawl date rate (like the due), what is left at today's rate, so prefilling a
    // payment with it pays the last 577 riyals exactly
    assert.equal(row.paid, currency === 'SAR' ? sar(2000) : egp(2000 * 14.33));
    assert.equal(row.remaining, left);
    assert.equal(zakatPaidFor(f.state, rec.hawlEnd), currency === 'SAR' ? sar(2000) : egp(2000 * 14.33));
    // the riyals still owed are deducted from the next hawl, in riyals (id record.id in the record's own currency)
    const id = currency === 'SAR' ? rec.id : `${rec.id}:SAR`;
    assert.deepEqual(pick(byId(z, id)).slice(0, 2), [sar(577), 'SAR']);
    // the pay form prefills `remaining` and converts it into the paying account's currency: that settles the hawl
    const rest = convert(row.remaining, row.currency, 'SAR', f.state.settings, f.today);
    assert.equal(rest, sar(577));
    f.tx({ type: 'zakat', amount: rest, accountId: rajhi.id, hawlKey: rec.hawlEnd, date: f.today });
    const settled = computeZakat(f.state, f.today);
    assert.deepEqual([settled.records[0].remaining, settled.records[0].byCurrency.SAR.remaining, settled.unpaidRecordsTotal], [0, 0, 0]);
  }
});

test('zakat paid early in riyals is credited at the hawl date rate, the rate it is added back at', () => {
  const f = zf({
    nisabBasis: 'silver', metalPrices: { ...PRICES, silver: egp(78) }, metalPricesUpdatedAt: '2026-12-25',
    hawlStartDate: '2025-12-21', zakatCalendar: 'gregorian',
    fxRates: [{ date: '2026-03-01', currency: 'SAR', rate: 12 }, { date: '2026-12-21', currency: 'SAR', rate: 14.33 }],
  }, '2026-12-26');
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(100000), openingDate: '2025-01-01' });
  f.tx({ type: 'zakat', amount: sar(1000), accountId: rajhi.id, hawlKey: '2026-12-21', date: '2026-03-10' }); // riyal at 12
  const z = computeZakat(f.state, f.today);
  assert.equal(byId(z, rajhi.id).value, sar(100000), 'the advance is still part of the wealth');
  assert.equal(byId(z, rajhi.id).valueBase, egp(1433000), 'valued at the hawl date rate');
  assert.equal(z.due, egp(36928.41));
  assert.deepEqual(z.dueByCurrency, { SAR: sar(2577) });
  assert.equal(z.paidCurrent, egp(14330), '1,000 riyals at 14.33, not 12,000 pounds at the payment date');
  assert.deepEqual(z.currentByCurrency, {
    SAR: { due: sar(2577), paid: sar(1000), remaining: sar(1577), remainingBase: egp(1577 * 14.33) },
  });
  assert.equal(z.remainingCurrent, egp(1577 * 14.33), 'with the advance, 2,577 riyals in all');
  assert.equal(zakatPaidFor(f.state, '2026-12-21', f.today), egp(14330));
});

test('a mixed hawl: each currency owes its share; a payment settles its own currency first, the rest the other', () => {
  const f = zf({ fxRates: [...sarRates(), { date: '2027-01-10', currency: 'SAR', rate: 15 }] }, '2026-12-25');
  const bank = f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(400000), openingDate: '2025-06-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(20000), openingDate: '2025-06-01' });
  const z = computeZakat(f.state, f.today);
  // 2.5% of 400,000 pounds and of 20,000 riyals (286,600 pounds on the hawl date)
  assert.equal(z.due, egp(17165));
  assert.deepEqual(z.dueByCurrency, { EGP: egp(10000), SAR: sar(500) });
  assert.deepEqual(z.currentByCurrency, {
    EGP: { due: egp(10000), paid: 0, remaining: egp(10000), remainingBase: egp(10000) },
    SAR: { due: sar(500), paid: 0, remaining: sar(500), remainingBase: egp(7165) },
  });
  assert.equal(z.remainingCurrent, z.due);
  const rec = buildZakatRecord(f.state, f.today, f.env());
  assert.deepEqual(rec.dueByCurrency, z.dueByCurrency);
  assert.equal(rec.valuationDate, '2026-12-21');
  f.state.zakatRecords.push(rec);
  f.state.settings.hawlStartDate = rec.hawlEnd;
  // 600 riyals paid when the riyal is at 15: 500 settle the riyal zakat, the other 100 pay 1,500 of the pound zakat
  f.tx({ type: 'zakat', amount: sar(600), accountId: rajhi.id, hawlKey: rec.hawlEnd, date: '2027-01-12' });
  const after = computeZakat(f.state, '2027-01-12');
  assert.deepEqual(after.records[0].byCurrency, {
    EGP: { due: egp(10000), paid: egp(1500), remaining: egp(8500), remainingBase: egp(8500) },
    SAR: { due: sar(500), paid: sar(500), remaining: 0, remainingBase: 0 },
  });
  assert.equal(after.unpaidRecordsTotal, egp(8500), 'owed in pounds now: a later riyal rate never changes it');
  // an untagged payment in pounds settles the pound zakat of the closed hawl
  f.tx({ type: 'zakat', amount: egp(8500), accountId: bank.id, date: '2027-01-13' });
  const done = computeZakat(f.state, '2027-01-13');
  assert.equal(done.records[0].remaining, 0);
  assert.equal(done.unpaidRecordsTotal, 0);
  assert.equal(done.paidCurrent, 0, 'nothing left over for the open hawl');
});

test('debts owed in one currency come off its own wealth first, then the other currency\'s', () => {
  const f = zf({ fxRates: sarRates() }, '2026-12-25');
  f.account({ type: 'bank', name: 'بنك مصر', openingBalance: egp(10000), openingDate: '2025-06-01' });
  f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(100000), openingDate: '2025-06-01' });
  f.debt({ direction: 'i_owe', person: 'تاجر', openingAmount: egp(50000), date: '2026-06-01', dueDate: '2027-03-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.totals.net, egp(10000 + 1433000 - 50000));
  assert.equal(z.due, egp(34825));
  // the 40,000 pounds the pound balance cannot cover (2,791.35 riyals) come off the riyals: 2.5% of 97,208.65
  assert.deepEqual(z.dueByCurrency, { SAR: sar(2430.22) });
  assert.ok(Math.abs(sar(2430.22) * 14.33 - z.due) < 14.33 / 2, 'within half a halala of the amount due');
});

test('unpaid zakat of an earlier hawl is deducted in each currency it is owed in', () => {
  const f = zf({ fxRates: sarRates(), nisabBasis: 'silver' });
  f.account({ type: 'bank', openingBalance: egp(400000), openingDate: '2024-01-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(5000), openingDate: '2024-01-01' });
  const old = makeZakatRecord({
    hawlStart: '2025-01-12', hawlEnd: '2025-12-31', due: egp(10800), dueByCurrency: { EGP: egp(8000), SAR: sar(200) },
    valuationDate: '2025-12-31',
  }, f.env());
  f.state.zakatRecords.push(old);
  f.tx({ type: 'zakat', amount: sar(50), accountId: rajhi.id, hawlKey: '2025-12-31', date: '2026-10-15' });
  const z = computeZakat(f.state, f.today);
  assert.deepEqual(pick(byId(z, old.id)), [egp(8000), 'EGP', egp(8000), -egp(8000)]);
  const riyals = byId(z, `${old.id}:SAR`);
  assert.deepEqual(pick(riyals), [sar(150), 'SAR', egp(2149.5), -egp(2149.5)]);
  assert.match(riyals.label, /^زكاة حول سابق لم تُخرج بالريال \(/);
  // each currency's wealth less the zakat still owed in it: 392,000 pounds and 4,800 riyals
  assert.deepEqual(z.dueByCurrency, { EGP: egp(9800), SAR: sar(120) });
  assert.deepEqual(z.records[0].byCurrency, {
    EGP: { due: egp(8000), paid: 0, remaining: egp(8000), remainingBase: egp(8000) },
    SAR: { due: sar(200), paid: sar(50), remaining: sar(150), remainingBase: egp(2149.5) },
  });
  assert.equal(z.unpaidRecordsTotal, egp(8000 + 2149.5));
});

test('a rate saved long before the hawl date is flagged (fx_stale) and named in the record', () => {
  const fxRates = [{ date: '2026-06-01', currency: 'SAR', rate: 12 }, { date: '2026-12-25', currency: 'SAR', rate: 14.33 }];
  const f = zf({ fxRates }, '2026-12-26');
  f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(1000), openingDate: '2025-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.valuationDate, '2026-12-21');
  const w = z.warnings.find((x) => x.code === 'fx_stale');
  assert.ok(w, 'the June rate (12) values riyals held on 21 December');
  assert.equal(w.currency, 'SAR');
  assert.match(w.message, /الريال/);
  assert.match(w.message, /1 يونيو 2026/);
  assert.match(w.message, /21 ديسمبر 2026/);
  assert.equal(codes(z).includes('fx_estimated'), false);
  const rec = buildZakatRecord(f.state, f.today, f.env());
  assert.match(rec.note, /سعر صرف الريال المستخدم محفوظ بتاريخ 1 يونيو 2026/);
  // a rate saved on the hawl date clears it
  f.state.settings.fxRates = [...fxRates, { date: '2026-12-21', currency: 'SAR', rate: 14.3 }];
  assert.equal(codes(computeZakat(f.state, f.today)).includes('fx_stale'), false);
  assert.equal(buildZakatRecord(f.state, f.today, f.env()).note, '');
  // one currency only: nothing is converted, nothing to flag
  const g = zf({ fxRates: [{ date: '2026-06-01', currency: 'SAR', rate: 12 }] }, '2026-12-26');
  g.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  assert.equal(codes(computeZakat(g.state, g.today)).includes('fx_stale'), false);
});

test('base SAR: pounds valued with the placeholder riyal rate are flagged', () => {
  const f = zf({ currency: 'SAR' });
  f.account({ type: 'bank', name: 'بنك مصر', currency: 'EGP', openingBalance: egp(143300), openingDate: '2025-01-01' });
  f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(30000), openingDate: '2025-01-01' });
  const w = computeZakat(f.state, f.today).warnings.find((x) => x.code === 'fx_estimated');
  assert.ok(w, 'every pound (and the gold price in pounds) is converted with the riyal rate');
  assert.match(w.message, /الريال/);
  assert.match(buildZakatRecord(f.state, f.today, f.env()).note, /بسعر تقريبي/);
  f.state.settings.fxRates = sarRates();
  assert.equal(codes(computeZakat(f.state, f.today)).includes('fx_estimated'), false);
});

// ---------------------------------------------------------------------------
// final review: wealth read on the first recorded date, the metal price of the due date, rounding remainders
// ---------------------------------------------------------------------------

test('a hawl that ended before anything was recorded is assessed on the balances as first recorded (onboarding)', () => {
  // onboarding with a past hawl start (due 2026-11-09) while the opening balances are dated today
  const f = zf({ hawlStartDate: '2025-11-20', metalPricesUpdatedAt: '2026-11-09' }, '2026-12-10');
  const bank = f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2026-12-10' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.hawl.status, 'due');
  assert.equal(z.valuationDate, '2026-11-09');
  assert.equal(z.wealthDate, '2026-12-10');
  assert.equal(z.totals.net, egp(600000));
  assert.equal(z.aboveNisab, true);
  assert.equal(z.due, egp(15000), 'not "below the nisab" on an empty ledger');
  assert.deepEqual(codes(z), ['no_data_before_valuation']);
  assert.match(z.warnings[0].message, /\(9 نوفمبر 2026\)/);
  assert.match(z.warnings[0].message, /\(10 ديسمبر 2026\)/);
  // closing the hawl saves the number the page shows, and says where the balances came from
  const rec = buildZakatRecord(f.state, f.today, f.env());
  assert.equal(rec.hawlEnd, '2026-11-09');
  assert.equal(rec.valuationDate, '2026-11-09');
  assert.equal(rec.due, z.due);
  assert.match(rec.note, /كما سُجّلت أول مرة \(10 ديسمبر 2026\)/);
  // a payment toward it is credited against the same dues
  f.tx({ type: 'zakat', amount: egp(5000), accountId: bank.id, hawlKey: z.currentHawlKey, date: f.today });
  assert.equal(zakatPaidFor(f.state, z.currentHawlKey, f.today), egp(5000));
  assert.equal(computeZakat(f.state, f.today).remainingCurrent, egp(10000));
  // before the first record nothing stands in for the wealth yet
  assert.equal(computeZakat(f.state, '2026-12-09').totals.net, 0);
  // once anything is recorded on or before the due date, the due date's balances count as before
  f.account({ type: 'cash', openingBalance: egp(1000), openingDate: '2026-10-01' });
  const z2 = computeZakat(f.state, f.today);
  assert.equal(z2.wealthDate, '2026-11-09');
  assert.equal(z2.totals.net, egp(1000));
  assert.ok(!codes(z2).includes('no_data_before_valuation'));
});

test('a hawl closed after its due date is judged against the metal price of the due date, not today\'s', () => {
  const f = zf({ hawlStartDate: '2025-12-20', metalPricesUpdatedAt: '2026-12-20' }, '2026-12-20'); // due 2026-12-09
  f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' });
  const z = computeZakat(f.state, f.today);
  assert.equal(z.valuationDate, '2026-12-09');
  assert.deepEqual(codes(z), ['stale_price'], 'a price entered today is 11 days after the due date');
  assert.equal(z.warnings[0].valuationDate, '2026-12-09');
  assert.match(z.warnings[0].message, /بسعر يوم تمام الحول \(9 ديسمبر 2026\)/);
  assert.match(z.warnings[0].message, /محفوظ بتاريخ 20 ديسمبر 2026/);
  for (const near of ['2026-12-02', '2026-12-09', '2026-12-16']) {
    f.state.settings.metalPricesUpdatedAt = near;
    assert.deepEqual(codes(computeZakat(f.state, f.today)), [], `${near} is within a week of the due date`);
  }
  f.state.settings.metalPricesUpdatedAt = '2026-12-17';
  assert.deepEqual(codes(computeZakat(f.state, f.today)), ['stale_price']);
  // a running hawl is judged against its own day, with the plain "updated N days ago" message (no valuation date)
  f.state.settings.metalPricesUpdatedAt = '2026-11-30';
  const open = computeZakat(f.state, '2026-12-08');
  assert.equal(open.valuationDate, '2026-12-08');
  assert.deepEqual(codes(open), ['stale_price']);
  assert.equal(open.warnings[0].valuationDate, undefined);
  assert.match(open.warnings[0].message, /منذ 8 أيام/);
  f.state.settings.metalPricesUpdatedAt = '2026-12-01';
  assert.deepEqual(codes(computeZakat(f.state, '2026-12-08')), []);
});

test('paying what the pay form prefills settles the hawl for any rate and currency pair (no remainder stays owed)', () => {
  let seed = 20261209;
  const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const seen = new Set();
  let tested = 0;
  for (let i = 0; i < 240; i += 1) {
    const base = i % 2 ? 'SAR' : 'EGP';
    const rate = Math.round((9 + rnd() * 9) * 10000) / 10000;
    const f = zf({ currency: base, hawlStartDate: '2025-12-20', fxRates: [{ date: '2025-06-01', currency: 'SAR', rate }] });
    const pound = f.account({ type: 'bank', currency: 'EGP', openingBalance: Math.floor(rnd() * 2e8), openingDate: '2025-01-01' });
    const riyal = f.account({ type: 'bank', currency: 'SAR', openingBalance: Math.floor(rnd() * 2e7), openingDate: '2025-01-01' });
    const z0 = computeZakat(f.state, f.today);
    if (!(z0.remainingCurrent > 0)) continue;
    const pay = Math.floor(i / 2) % 2 ? riyal : pound;
    // what src/ui/forms/zakatForms.js prefills: the remaining zakat converted into the paying account's currency
    const amount = convert(z0.remainingCurrent, base, pay.currency, f.state.settings, f.today);
    f.tx({ type: 'zakat', amount, accountId: pay.id, hawlKey: z0.currentHawlKey, date: f.today });
    const z1 = computeZakat(f.state, f.today);
    assert.equal(z1.remainingCurrent, 0, JSON.stringify({ i, base, rate, pay: pay.currency, amount, due: z0.dueByCurrency }));
    seen.add(`${base}<-${pay.currency}`);
    tested += 1;
  }
  assert.ok(tested >= 200, `tested ${tested}`);
  assert.equal(seen.size, 4, 'every base and payment currency pair');
});

test('a real shortfall stays owed: only a remainder below one minor unit of either currency counts as paid', () => {
  const f = zf({ hawlStartDate: '2025-12-20', fxRates: [{ date: '2025-06-01', currency: 'SAR', rate: 14.33 }] });
  f.account({ type: 'bank', openingBalance: egp(600000), openingDate: '2025-01-01' }); // owes 15,000 pounds
  const rajhi = f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(40000), openingDate: '2025-01-01' }); // and 1,000 riyals
  const z0 = computeZakat(f.state, f.today);
  assert.deepEqual(z0.dueByCurrency, { EGP: egp(15000), SAR: sar(1000) });
  // the pound zakat in riyals at 14.33 is 1,046.755... riyals: the form prefills 1,046.76; two halalas less is short
  const egpInSar = convert(egp(15000), 'EGP', 'SAR', f.state.settings, f.today);
  assert.equal(egpInSar, sar(1046.76));
  f.tx({ type: 'zakat', amount: sar(1000) + egpInSar - 2, accountId: rajhi.id, hawlKey: z0.currentHawlKey, date: f.today });
  const short = computeZakat(f.state, f.today);
  assert.deepEqual(short.currentByCurrency.SAR, { due: sar(1000), paid: sar(1000), remaining: 0, remainingBase: 0 });
  assert.ok(short.currentByCurrency.EGP.remaining > 0 && short.currentByCurrency.EGP.remaining <= egp(0.5),
    JSON.stringify(short.currentByCurrency.EGP));
  // the last two halalas settle it
  f.tx({ type: 'zakat', amount: 2, accountId: rajhi.id, hawlKey: z0.currentHawlKey, date: f.today });
  assert.equal(computeZakat(f.state, f.today).remainingCurrent, 0);
});
