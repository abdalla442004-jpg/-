import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { makeCategory } from '../../src/core/schema.js';
import { computePurification } from '../../src/domain/purification.js';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function base() {
  const f = fixture({ today: '2026-12-09' });
  const bank = f.account({ type: 'bank', name: 'بنك', openingBalance: egp(100000), openingDate: '2025-01-01' });
  return { f, bank };
}

test('empty state: nothing to purify', () => {
  const f = fixture();
  assert.deepEqual(computePurification(f.state, f.today), {
    items: [], total: 0, paid: 0, remaining: 0, currency: 'EGP',
    byCurrency: { EGP: { due: 0, disposed: 0, remaining: 0, remainingBase: 0 } }, remainingBase: 0,
  });
});

test('riba interest is disposed of in full; normal income is untouched', () => {
  const { f, bank } = base();
  f.tx({ type: 'income', amount: egp(10000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-11-01' });
  f.tx({ type: 'income', amount: egp(300), accountId: bank.id, categoryId: 'inc_interest', date: '2026-11-02' });
  f.tx({ type: 'income', amount: egp(200), accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-09' });
  f.tx({ type: 'income', amount: egp(999), accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-10' });
  const r = computePurification(f.state, f.today);
  assert.equal(r.items.length, 1);
  const [it] = r.items;
  assert.equal(it.kind, 'interest');
  assert.equal(it.categoryId, 'inc_interest');
  assert.equal(it.label, 'فوائد ربوية (للتخلص منها)');
  assert.equal(it.base, egp(500), 'the interest dated after asOf is not counted yet');
  assert.equal(it.pct, 100);
  assert.equal(it.amount, egp(500));
  assert.match(it.note, /لا بنية الصدقة/);
  assert.equal(r.total, egp(500));
  assert.equal(computePurification(f.state).total, egp(1499), 'no asOf -> everything');
});

test('each dispose category gets its own line', () => {
  const { f, bank } = base();
  const extra = makeCategory({ id: 'cat_late_fee', name: 'غرامات تأخير محصلة', kind: 'income', dispose: true }, f.env());
  f.state.categories.push(extra);
  f.tx({ type: 'income', amount: egp(300), accountId: bank.id, categoryId: 'inc_interest', date: '2026-11-02' });
  f.tx({ type: 'income', amount: egp(120), accountId: bank.id, categoryId: extra.id, date: '2026-11-03' });
  const r = computePurification(f.state, f.today);
  assert.deepEqual(r.items.map((it) => [it.categoryId, it.amount]), [['inc_interest', egp(300)], [extra.id, egp(120)]]);
  assert.equal(r.total, egp(420));
});

test('holding profits are purified by purificationPct; capital gains only when enabled', () => {
  const { f, bank } = base();
  const fund = f.holding({ name: 'صندوق أسهم', assetClass: 'equity_fund', price: egp(15), purificationPct: 2.5 });
  f.tx({ type: 'buy', amount: egp(10000), accountId: bank.id, holdingId: fund.id, quantity: 1000, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: egp(1000), accountId: bank.id, holdingId: fund.id, date: '2026-06-01' });
  f.tx({ type: 'sell', amount: egp(7000), accountId: bank.id, holdingId: fund.id, quantity: 500, date: '2026-09-01' }); // +2,000 realized
  const r = computePurification(f.state, f.today);
  assert.deepEqual(r.items, [{
    kind: 'holding', holdingId: fund.id, label: 'صندوق أسهم', base: egp(1000), pct: 2.5, amount: egp(25),
    currency: 'EGP', amountBase: egp(25), income: egp(1000), gains: 0, note: r.items[0].note,
  }]);
  assert.match(r.items[0].note, /العوائد الموزعة/);
  assert.equal(r.total, egp(25));

  f.state.settings.purifyCapitalGains = true;
  const withGains = computePurification(f.state, f.today);
  assert.equal(withGains.items[0].base, egp(3000));
  assert.equal(withGains.items[0].gains, egp(2000));
  assert.equal(withGains.items[0].amount, egp(75));
  assert.match(withGains.items[0].note, /الأرباح الرأسمالية/);
  assert.equal(computePurification(f.state, '2026-07-01').items[0].amount, egp(25), 'sale after asOf ignored');
});

test('realized losses never reduce the purification of income', () => {
  const { f, bank } = base();
  f.state.settings.purifyCapitalGains = true;
  const stock = f.holding({ name: 'سهم', assetClass: 'stock', price: egp(5), purificationPct: 4 });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: stock.id, quantity: 100, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: egp(100), accountId: bank.id, holdingId: stock.id, date: '2026-03-01' });
  f.tx({ type: 'sell', amount: egp(400), accountId: bank.id, holdingId: stock.id, quantity: 50, date: '2026-04-01' }); // -100 realized
  const [it] = computePurification(f.state, f.today).items;
  assert.equal(it.gains, 0);
  assert.equal(it.base, egp(100));
  assert.equal(it.amount, egp(4));
});

test('a later realized loss never cancels purification already owed on an earlier gain', () => {
  const { f, bank } = base();
  f.state.settings.purifyCapitalGains = true;
  const stock = f.holding({ name: 'سهم', assetClass: 'stock', price: egp(500), purificationPct: 5 });
  f.tx({ type: 'buy', amount: egp(200000), accountId: bank.id, holdingId: stock.id, quantity: 200, date: '2026-01-01' });
  f.tx({ type: 'sell', amount: egp(140000), accountId: bank.id, holdingId: stock.id, quantity: 100, date: '2026-05-01' }); // +40,000
  assert.equal(computePurification(f.state, '2026-06-01').total, egp(2000));
  f.tx({ type: 'sell', amount: egp(60000), accountId: bank.id, holdingId: stock.id, quantity: 100, date: '2026-09-01' }); // -40,000
  const [it] = computePurification(f.state, f.today).items;
  assert.equal(it.gains, egp(40000));
  assert.equal(it.amount, egp(2000), 'still owed: the loss came after the gain');
});

test('a non-compliant holding purifies all of its realized profit', () => {
  const { f, bank } = base();
  const bad = f.holding({ name: 'سهم بنك تقليدي', assetClass: 'stock', price: egp(12), shariaStatus: 'noncompliant' });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: bad.id, quantity: 100, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: egp(80), accountId: bank.id, holdingId: bad.id, date: '2026-03-01' });
  f.tx({ type: 'sell', amount: egp(600), accountId: bank.id, holdingId: bad.id, quantity: 50, date: '2026-05-01' }); // +100 realized
  const r = computePurification(f.state, f.today);
  const [it] = r.items;
  assert.equal(it.pct, 100, 'even with purificationPct 0');
  assert.equal(it.income, egp(80));
  assert.equal(it.gains, egp(100), 'gains included even when purifyCapitalGains is off');
  assert.equal(it.amount, egp(180));
  assert.match(it.note, /غير متوافق/);
});

test('the non-compliant note says exiting is required, not just better', () => {
  const { f, bank } = base();
  const bad = f.holding({ name: 'شهادة بفائدة', assetClass: 'other', price: egp(100), shariaStatus: 'noncompliant' });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: bad.id, quantity: 10, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: egp(90), accountId: bank.id, holdingId: bad.id, date: '2026-06-01' });
  const [it] = computePurification(f.state, f.today).items;
  assert.match(it.note, /غير متوافق حسب قواعد ميزان: اخرج منه في أقرب فرصة/);
  assert.match(it.note, /والأحوط أن تتخلص من أرباحه الرأسمالية/);
  assert.match(it.note, /عوائده المحرّمة كاملة/);
  assert.doesNotMatch(it.note, /الأحوط التخلص من كل أرباحه/);
});

test('profits with an unknown purification percentage ask for it instead of counting as clean', () => {
  const { f, bank } = base();
  const stock = f.holding({ name: 'سهم شركة أسمنت', assetClass: 'stock', price: egp(50) });
  stock.purificationPct = null; // unknown (not a declared 0%)
  f.tx({ type: 'buy', amount: egp(50000), accountId: bank.id, holdingId: stock.id, quantity: 1000, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: egp(3000), accountId: bank.id, holdingId: stock.id, date: '2026-06-01' });
  const declared = f.holding({ name: 'صندوق بيطهّر بنفسه', assetClass: 'equity_fund', price: egp(10), purificationPct: 0 });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: declared.id, quantity: 100, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: egp(100), accountId: bank.id, holdingId: declared.id, date: '2026-06-01' });
  const r = computePurification(f.state, f.today);
  assert.deepEqual(r.items, [{
    kind: 'holding', holdingId: stock.id, label: 'سهم شركة أسمنت', base: egp(3000), pct: null, amount: 0,
    currency: 'EGP', amountBase: 0, income: egp(3000), gains: 0, needsPct: true, note: r.items[0].note,
  }]);
  assert.match(r.items[0].note, /لم تحدد نسبة التطهير/);
  assert.equal(r.total, 0);
  assert.equal(r.remaining, 0);
  // no profit yet: nothing to ask
  const g = base();
  const quiet = g.f.holding({ name: 'سهم', assetClass: 'stock', price: egp(50), openingQuantity: 10, openingCost: egp(500), openingDate: '2026-01-01' });
  quiet.purificationPct = null;
  assert.deepEqual(computePurification(g.f.state, g.f.today).items, []);
});

test('holdings without a percentage or without profit add nothing; archived ones still count', () => {
  const { f, bank } = base();
  const clean = f.holding({ name: 'صكوك', assetClass: 'sukuk', price: egp(100) });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: clean.id, quantity: 10, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: egp(50), accountId: bank.id, holdingId: clean.id, date: '2026-03-01' });
  f.holding({ name: 'بدون أرباح', assetClass: 'equity_fund', price: egp(10), purificationPct: 5, openingQuantity: 10, openingCost: egp(100), openingDate: '2026-01-01' });
  const old = f.holding({ name: 'قديم', assetClass: 'equity_fund', price: egp(10), purificationPct: 10, archived: true });
  f.tx({ type: 'buy', amount: egp(100), accountId: bank.id, holdingId: old.id, quantity: 10, date: '2025-02-01' });
  f.tx({ type: 'profit', amount: egp(30), accountId: bank.id, holdingId: old.id, date: '2025-06-01' });
  const r = computePurification(f.state, f.today);
  assert.deepEqual(r.items.map((it) => [it.holdingId, it.amount]), [[old.id, egp(3)]]);
});

test('amounts round to the nearest piaster', () => {
  const { f, bank } = base();
  const fund = f.holding({ name: 'صندوق', assetClass: 'equity_fund', price: egp(10), purificationPct: 2.5 });
  f.tx({ type: 'buy', amount: egp(100), accountId: bank.id, holdingId: fund.id, quantity: 10, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: 33333, accountId: bank.id, holdingId: fund.id, date: '2026-02-01' }); // 2.5% = 833.325
  f.tx({ type: 'profit', amount: 1, accountId: bank.id, holdingId: fund.id, date: '2026-03-01' });
  assert.equal(computePurification(f.state, f.today).items[0].amount, 833); // 33334 x 2.5% = 833.35
  f.tx({ type: 'profit', amount: 6, accountId: bank.id, holdingId: fund.id, date: '2026-04-01' }); // 33340 x 2.5% = 833.5
  assert.equal(computePurification(f.state, f.today).items[0].amount, 834);
});

test('paid counts only purification charity up to asOf; remaining never goes negative', () => {
  const { f, bank } = base();
  f.tx({ type: 'income', amount: egp(500), accountId: bank.id, categoryId: 'inc_interest', date: '2026-10-01' });
  f.tx({ type: 'charity', amount: egp(200), accountId: bank.id, purification: true, date: '2026-10-05' });
  f.tx({ type: 'charity', amount: egp(1000), accountId: bank.id, date: '2026-10-06' }); // personal sadaqa
  f.tx({ type: 'charity', amount: egp(150), accountId: bank.id, purification: true, date: '2026-12-20' });
  const r = computePurification(f.state, f.today);
  assert.equal(r.total, egp(500));
  assert.equal(r.paid, egp(200));
  assert.equal(r.remaining, egp(300));
  const later = computePurification(f.state, '2026-12-31');
  assert.equal(later.paid, egp(350));
  assert.equal(later.remaining, egp(150));
  f.tx({ type: 'charity', amount: egp(400), accountId: bank.id, purification: true, date: '2026-12-25' });
  const over = computePurification(f.state, '2026-12-31');
  assert.equal(over.paid, egp(750));
  assert.equal(over.remaining, 0);
});

test('computePurification does not mutate the state', () => {
  const { f, bank } = base();
  f.state.settings.purifyCapitalGains = true;
  const fund = f.holding({ name: 'صندوق', assetClass: 'equity_fund', price: egp(15), purificationPct: 3 });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: fund.id, quantity: 100, date: '2026-01-01' });
  f.tx({ type: 'profit', amount: egp(100), accountId: bank.id, holdingId: fund.id, date: '2026-02-01' });
  f.tx({ type: 'income', amount: egp(50), accountId: bank.id, categoryId: 'inc_interest', date: '2026-02-02' });
  f.tx({ type: 'charity', amount: egp(10), accountId: bank.id, purification: true, date: '2026-02-03' });
  const before = JSON.stringify(f.state);
  deepFreeze(f.state);
  const r = computePurification(f.state, f.today);
  assert.equal(JSON.stringify(f.state), before);
  assert.equal(r.total, egp(53));
  assert.equal(r.remaining, egp(43));
});

// ---------------------------------------------------------------------------
// Currencies (SPEC §13.4): owed in the currency it was earned in
// ---------------------------------------------------------------------------

/** Base EGP with saved riyal rates (14 from Oct, 14.2 from Nov, 14.33 from 7 Dec), an EGP and an SAR account. */
function fxBase(settings = {}) {
  const f = fixture({ today: '2026-12-09', settings: { fxRates: sarRates(), ...settings } });
  const bank = f.account({ type: 'bank', name: 'بنك مصر', currency: 'EGP', openingBalance: egp(100000), openingDate: '2025-01-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(20000), openingDate: '2025-01-01' });
  return { f, bank, rajhi };
}

test('a purification due in SAR settled partly in SAR and partly in EGP', () => {
  const { f, bank, rajhi } = fxBase();
  f.tx({ type: 'income', amount: sar(300), accountId: rajhi.id, categoryId: 'inc_interest', date: '2026-10-10' });
  f.tx({ type: 'charity', amount: sar(100), accountId: rajhi.id, purification: true, date: '2026-10-20' });
  // no EGP due: the whole EGP disposal settles riyals at its own date's rate (1,420 / 14.2 = 100 riyals)
  f.tx({ type: 'charity', amount: egp(1420), accountId: bank.id, purification: true, date: '2026-11-15' });
  const r = computePurification(f.state, f.today);
  assert.deepEqual(r.items, [{
    kind: 'interest', categoryId: 'inc_interest', label: 'فوائد ربوية (للتخلص منها)', base: sar(300), pct: 100,
    amount: sar(300), currency: 'SAR', amountBase: egp(300 * 14.33), note: r.items[0].note,
  }]);
  assert.deepEqual(r.byCurrency, {
    EGP: { due: 0, disposed: 0, remaining: 0, remainingBase: 0 },
    SAR: { due: sar(300), disposed: sar(200), remaining: sar(100), remainingBase: egp(1433) },
  });
  // still owed: 100 riyals, valued at the asOf rate (14.33), not at the rates the disposals used
  assert.equal(r.currency, 'EGP');
  assert.equal(r.remainingBase, egp(1433));
  assert.equal(r.remaining, egp(1433));
  assert.equal(r.total, egp(4299));
  assert.equal(r.paid, egp(4299 - 1433));
  assert.equal(r.total - r.paid, r.remaining);

  // an EGP disposal at 14.33 settles the last 100 riyals exactly
  f.tx({ type: 'charity', amount: egp(1433), accountId: bank.id, purification: true, date: '2026-12-08' });
  const done = computePurification(f.state, f.today);
  assert.deepEqual(done.byCurrency.SAR, { due: sar(300), disposed: sar(300), remaining: 0, remainingBase: 0 });
  assert.deepEqual(done.byCurrency.EGP, { due: 0, disposed: 0, remaining: 0, remainingBase: 0 });
  assert.equal(done.remainingBase, 0);
  assert.equal(done.paid, done.total);

  // giving more than is owed: the excess stays with its own currency as an over-disposal
  f.tx({ type: 'charity', amount: sar(10), accountId: rajhi.id, purification: true, date: '2026-12-09' });
  const over = computePurification(f.state, f.today);
  assert.deepEqual(over.byCurrency.SAR, { due: sar(300), disposed: sar(310), remaining: 0, remainingBase: 0 });
  assert.equal(over.remaining, 0);
  assert.equal(over.paid, egp(4299) + egp(143.3));
});

test('an SAR disposal settles riyals first, then the base currency at its own date, then nothing more', () => {
  const { f, bank, rajhi } = fxBase();
  f.tx({ type: 'income', amount: egp(1000), accountId: bank.id, categoryId: 'inc_interest', date: '2026-10-01' });
  f.tx({ type: 'income', amount: sar(50), accountId: rajhi.id, categoryId: 'inc_interest', date: '2026-10-02' });
  f.tx({ type: 'charity', amount: sar(100), accountId: rajhi.id, purification: true, date: '2026-11-10' });
  const r = computePurification(f.state, f.today);
  // one line per currency of the same category, the base currency first
  assert.deepEqual(r.items.map((it) => [it.categoryId, it.currency, it.amount, it.amountBase]), [
    ['inc_interest', 'EGP', egp(1000), egp(1000)],
    ['inc_interest', 'SAR', sar(50), egp(50 * 14.33)],
  ]);
  // 50 riyals settle the riyal due; the other 50 riyals = 710 EGP at 14.2 (the disposal date) settle EGP
  assert.deepEqual(r.byCurrency, {
    EGP: { due: egp(1000), disposed: egp(710), remaining: egp(290), remainingBase: egp(290) },
    SAR: { due: sar(50), disposed: sar(50), remaining: 0, remainingBase: 0 },
  });
  assert.equal(r.remainingBase, egp(290));
  assert.equal(r.total, egp(1000) + egp(716.5));
  assert.equal(r.total - r.paid, r.remaining);
  // a disposal dated after asOf is not counted yet
  assert.equal(computePurification(f.state, '2026-11-09').remainingBase, egp(1000) + egp(50 * 14.2));
});

test('holding purification is owed in the holding currency', () => {
  const { f, rajhi } = fxBase();
  const fund = f.holding({ name: 'صندوق الراجحي', assetClass: 'equity_fund', currency: 'SAR', price: sar(12), purificationPct: 2.5 });
  f.tx({ type: 'buy', amount: sar(10000), accountId: rajhi.id, holdingId: fund.id, quantity: 1000, date: '2026-10-05' });
  f.tx({ type: 'profit', amount: sar(1000), accountId: rajhi.id, holdingId: fund.id, date: '2026-11-05' });
  const r = computePurification(f.state, f.today);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].currency, 'SAR');
  assert.equal(r.items[0].amount, sar(25));
  assert.equal(r.items[0].amountBase, egp(25 * 14.33), 'valued at the asOf rate');
  assert.deepEqual(r.byCurrency.SAR, { due: sar(25), disposed: 0, remaining: sar(25), remainingBase: egp(358.25) });
  assert.equal(r.remainingBase, egp(358.25));
});

test('base SAR: byCurrency lists the riyal first and values everything in riyals', () => {
  const { f, bank } = fxBase({ currency: 'SAR' });
  f.tx({ type: 'income', amount: egp(1433), accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-08' });
  const r = computePurification(f.state, f.today);
  assert.deepEqual(Object.keys(r.byCurrency), ['SAR', 'EGP']);
  assert.equal(r.currency, 'SAR');
  assert.deepEqual(r.byCurrency.EGP, { due: egp(1433), disposed: 0, remaining: egp(1433), remainingBase: sar(100) });
  assert.equal(r.remainingBase, sar(100));
  assert.equal(r.total, sar(100));
});

test('a disposal in the other currency of what is left, converted, settles it: no rounding remainder stays owed', () => {
  const { f, bank, rajhi } = fxBase();
  // 1,000 pounds of interest; at 14.33 the pay form converts it into 69.78 riyals (999.95 pounds)
  f.tx({ type: 'income', amount: egp(1000), accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-01' });
  f.tx({ type: 'charity', amount: sar(69.78), accountId: rajhi.id, purification: true, date: '2026-12-08' });
  const r = computePurification(f.state, f.today);
  assert.deepEqual(r.byCurrency.EGP, { due: egp(1000), disposed: egp(1000), remaining: 0, remainingBase: 0 });
  assert.equal(r.remaining, 0);
  assert.equal(r.paid, r.total);

  // riyals owed, given away in pounds converted at the same rate
  const two = fxBase();
  two.f.tx({ type: 'income', amount: sar(12.37), accountId: two.rajhi.id, categoryId: 'inc_interest', date: '2026-12-01' });
  two.f.tx({ type: 'charity', amount: egp(177.26), accountId: two.bank.id, purification: true, date: '2026-12-08' });
  assert.equal(computePurification(two.f.state, two.f.today).remaining, 0);
});

test('a real shortfall stays owed: two halalas short of the pounds owed is not a rounding remainder', () => {
  const { f, bank, rajhi } = fxBase();
  f.tx({ type: 'income', amount: egp(1000), accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-01' });
  f.tx({ type: 'charity', amount: sar(69.76), accountId: rajhi.id, purification: true, date: '2026-12-08' });
  const r = computePurification(f.state, f.today);
  // 69.76 riyals = 999.66 pounds at 14.33: 34 piasters are still owed
  assert.deepEqual(r.byCurrency.EGP, { due: egp(1000), disposed: egp(999.66), remaining: egp(0.34), remainingBase: egp(0.34) });
  assert.equal(r.remaining, egp(0.34));
});
