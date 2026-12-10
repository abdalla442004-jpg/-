import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseAmount, parseQuantity, roundMinor, toMinor, fromMinor, percentOf, allocateProportional,
  formatMoney, normalizeDigits, floorToStep,
} from '../../src/core/money.js';
import {
  addDays, addMonths, diffDays, monthEnd, monthKeysBetween, addMonthKey, toHijri, addHijriYears,
  addZakatYear, formatDate, formatHijri, relativeDays, isValidISO, todayISO,
} from '../../src/core/dates.js';
import { createEmptyState, migrate, validateState, makeTransaction, makeHolding } from '../../src/core/schema.js';
import {
  DEFAULT_CATEGORIES, RISK_PROFILES, ASSET_CLASSES, EMERGENCY_ALLOCATION, HORIZONS, PROHIBITED_INSTRUMENTS,
  SHARIA_DISCLAIMER, EGYPT_IFTA_NOTE, ZAKAT_JEWELRY_OPTIONS, DEFAULT_EXPECTED_RETURNS,
} from '../../src/core/constants.js';

const strip = (s) => s.replace(/[⁦⁩]/g, '');

test('parseAmount handles western, arabic digits, separators and k', () => {
  assert.equal(parseAmount('1,250.50'), 125050);
  assert.equal(parseAmount('١٬٢٥٠٫٥'), 125050);
  assert.equal(parseAmount('1250'), 125000);
  assert.equal(parseAmount('5k'), 500000);
  assert.equal(parseAmount('0.005'), 1);
  assert.equal(parseAmount('1.005'), 101);
  assert.equal(parseAmount(' 12 500 '), 1250000);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount('0', { allowZero: true }), 0);
  assert.equal(parseAmount('-5'), null);
  assert.equal(parseAmount('-5', { allowNegative: true }), -500);
  assert.equal(parseAmount(12.345), 1235);
});

test('parseAmount: "k" shifts the decimal point before rounding to piasters', () => {
  assert.equal(parseAmount('1.255k'), 125500);
  assert.equal(parseAmount('1.2345k'), 123450);
  assert.equal(parseAmount('0.005k'), 500);
  assert.equal(parseAmount('12.755k'), 1275500);
  assert.equal(parseAmount('1.23456k'), 123456);
  assert.equal(parseAmount('1.234567k'), 123457, 'the 6th decimal (a tenth of a piaster) rounds');
  assert.equal(parseAmount('2.5k'), 250000);
  assert.equal(parseAmount('.5k'), 50000);
  assert.equal(parseAmount('١٫٢٥٥k'), 125500);
  assert.equal(parseAmount('-1.255k', { allowNegative: true }), -125500);
  assert.equal(parseAmount('k'), null);
});

test('parseQuantity, rounding and helpers', () => {
  assert.equal(parseQuantity('20.5'), 20.5);
  assert.equal(parseQuantity('٢٠٫٥'), 20.5);
  assert.equal(parseQuantity('0'), null);
  assert.equal(parseQuantity('x'), null);
  assert.equal(roundMinor(100.4), 100);
  assert.equal(roundMinor(1.005 * 100), 101);
  assert.equal(roundMinor(-2.5), -3);
  assert.equal(toMinor(19.99), 1999);
  assert.equal(fromMinor(1999), 19.99);
  assert.equal(percentOf(100000, 2.5), 2500);
  assert.equal(floorToStep(123456, 1000), 123000);
  assert.equal(normalizeDigits('١٢٣٫٤'), '123.4');
});

test('allocateProportional always sums to total', () => {
  assert.deepEqual(allocateProportional(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocateProportional(10, [0, 0]), [0, 0]);
  const parts = allocateProportional(99999, [35, 10, 25, 20, 10]);
  assert.equal(parts.reduce((a, b) => a + b, 0), 99999);
  assert.deepEqual(allocateProportional(7, [0, 3, 0]), [0, 7, 0]);
});

test('formatMoney', () => {
  assert.equal(strip(formatMoney(1250000)), '12,500 ج.م');
  assert.equal(strip(formatMoney(125050)), '1,250.50 ج.م');
  assert.equal(strip(formatMoney(-125000)), '-1,250 ج.م');
  assert.equal(strip(formatMoney(125000, { sign: true })), '+1,250 ج.م');
  assert.equal(strip(formatMoney(1250000, { currency: false })), '12,500');
  assert.equal(strip(formatMoney(1250000, { compact: true })), '12.5 ألف ج.م');
  assert.equal(strip(formatMoney(125000000, { compact: true })), '1.25 مليون ج.م');
  // the unit is picked after rounding: never "1,000 ألف" or "1,000 مليون"
  assert.equal(strip(formatMoney(99995000, { compact: true })), '1 مليون ج.م'); // 999,950
  assert.equal(strip(formatMoney(99994000, { compact: true })), '999.9 ألف ج.م');
  assert.equal(strip(formatMoney(99999999000, { compact: true })), '1 مليار ج.م'); // 999,999,990
  assert.equal(strip(formatMoney(250000000000, { compact: true })), '2.5 مليار ج.م');
  assert.equal(strip(formatMoney(1250000, { digits: 'arab' })), '١٢٬٥٠٠ ج.م');
});

test('gregorian date arithmetic', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(addMonths('2026-02-28', 1, 31), '2026-03-31');
  assert.equal(diffDays('2026-12-01', '2026-12-09'), 8);
  assert.equal(monthEnd('2026-02'), '2026-02-28');
  assert.deepEqual(monthKeysBetween('2026-11', '2027-02'), ['2026-11', '2026-12', '2027-01', '2027-02']);
  assert.equal(addMonthKey('2026-01', -1), '2025-12');
  assert.ok(isValidISO('2026-02-28'));
  assert.ok(!isValidISO('2026-02-30'));
  assert.match(todayISO(new Date(2026, 11, 9)), /^2026-12-09$/);
});

test('hijri conversion and hijri year anniversary', () => {
  assert.deepEqual(toHijri('2026-12-09'), { year: 1448, month: 6, day: 29 });
  const next = addHijriYears('2026-12-09', 1);
  const h = toHijri(next);
  assert.equal(h.year, 1449);
  assert.equal(h.month, 6);
  assert.ok(h.day === 29 || h.day === 30 || h.day === 28);
  const d = diffDays('2026-12-09', next);
  assert.ok(d >= 353 && d <= 356, `hijri year length ${d}`);
  assert.equal(addZakatYear('2026-12-09', 'gregorian'), '2027-12-09');
  assert.equal(formatHijri('2026-12-09'), '29 جمادى الآخرة 1448 هـ');
});

test('arabic date formatting', () => {
  assert.equal(formatDate('2026-12-09'), '9 ديسمبر 2026');
  assert.equal(formatDate('2026-12-09', { weekday: true }), 'الأربعاء، 9 ديسمبر 2026');
  assert.equal(formatDate('2026-12-09', { style: 'short' }), '9 ديسمبر');
  assert.equal(relativeDays('2026-12-09', '2026-12-09'), 'اليوم');
  assert.equal(relativeDays('2026-12-08', '2026-12-09'), 'أمس');
  assert.equal(relativeDays('2026-12-14', '2026-12-09'), 'بعد 5 أيام');
  assert.equal(relativeDays('2026-11-09', '2026-12-09'), 'منذ 30 يومًا');
});

test('constants are consistent', () => {
  for (const p of Object.values(RISK_PROFILES)) {
    assert.equal(Object.values(p.allocation).reduce((a, b) => a + b, 0), 100);
    for (const k of Object.keys(p.allocation)) assert.ok(ASSET_CLASSES[k], k);
  }
  assert.equal(Object.values(EMERGENCY_ALLOCATION).reduce((a, b) => a + b, 0), 100);
  for (const h of Object.values(HORIZONS)) {
    if (h.allocation) assert.equal(Object.values(h.allocation).reduce((a, b) => a + b, 0), 100);
  }
  const ids = DEFAULT_CATEGORIES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('Sharia texts: trade intent for real estate; only verified citations; sukuk trading per SS 17', () => {
  const estate = ASSET_CLASSES.real_estate.conditions.join(' ');
  assert.ok(!estate.includes('المعدّ للبيع'), 'the test is the intention of trade, not being listed for sale');
  assert.match(estate, /بنية التجارة/);
  assert.match(estate, /ولو لم تعرضه للبيع/);
  assert.match(estate, /لا يجعله عروض تجارة/);
  // zakat every hawl is a disputed rule (Dar al-Ifta fatwa 6851): labelled as Mizan's, the dispute stated, no one named
  assert.match(estate, /قاعدة ميزان أن العقار المشترى بنية التجارة \(لإعادة بيعه والربح منه\) يُزكّى بقيمته السوقية كل حول، وفي ذلك خلاف بين العلماء/);
  assert.doesNotMatch(estate, /حنفي|حنيفة|أحناف|مالكي|الشافعي|شوافع|الحنابلة|حنبلي|الإمام أحمد|جمهور|مذهب/);

  // credit cards: no resolution number (IIFA 108 is not a verified source); the difference of opinion is stated
  const card = PROHIBITED_INSTRUMENTS.find((p) => p.name.includes('بطاقات الائتمان'));
  assert.ok(card);
  assert.ok(!card.name.includes('تدوير'), 'not limited to revolving a balance');
  assert.doesNotMatch(card.reason, /108|مجمع الفقه/);
  assert.match(card.reason, /خلاف بين العلماء المعاصرين/);
  assert.match(card.reason, /عالمًا تثق فيه/);

  // bank interest and certificates: no body's position is described or called the cautious view (no page verified)
  const bank = PROHIBITED_INSTRUMENTS[0];
  assert.match(bank.name, /«مضمون»/);
  for (const text of [bank.reason, EGYPT_IFTA_NOTE]) {
    assert.match(text, /خلاف معروف بين العلماء المعاصرين/);
    assert.doesNotMatch(text, /جمهور|مجمع الفقه|أيوفي|الأحوط|ترى جواز/);
  }
  assert.doesNotMatch(SHARIA_DISCLAIMER, /108|هيئة المحاسبة/);
  assert.match(SHARIA_DISCLAIMER, /\(17 و21 و35\)/);

  // sukuk: SS 17 5/2/13 to 5/2/16, which list no ijara; no sovereign sukuk promised to Egyptian individuals
  assert.ok(!ASSET_CLASSES.sukuk.contract.includes('مرابحة'));
  const trading = ASSET_CLASSES.sukuk.conditions.find((c) => c.includes('رقم 17'));
  assert.ok(trading);
  for (const re of [/صكوك السلم لا تُتداول/, /المرابحة بعد تسليم السلعة/, /الاستصناع/, /بعد قفل الاكتتاب/]) assert.match(trading, re);
  assert.doesNotMatch(trading, /الإجارة|القيمة الاسمية/);
  assert.doesNotMatch(ASSET_CLASSES.sukuk.examples.join(' '), /السيادية/);

  // no bank, fund manager, index or regulator by name; no gold funds as an alternative
  const named = Object.values(ASSET_CLASSES).flatMap((c) => [c.desc, ...c.examples, ...c.conditions])
    .concat(PROHIBITED_INSTRUMENTS.map((p) => p.alternative)).join(' ');
  assert.doesNotMatch(named, /فيصل|البركة|أبوظبي|الكبرى|EGX|البورصة المصرية|الرقابة المالية|صناديق الذهب المتوافقة/);

  // stock ratios as SS 21 states them; IIFA 63 and fatwa 3397 set no ratios; margin scoped to fatwa 5075's question
  const stock = ASSET_CLASSES.stock.conditions;
  assert.equal(stock.filter((c) => /لا تزيد عن 30% من القيمة السوقية للشركة/.test(c)).length, 2);
  assert.ok(stock.some((c) => /لا يزيد عن 5% من إجمالي دخل الشركة/.test(c)));
  assert.ok(stock.some((c) => /لا يذكر في نصه نسبًا/.test(c) && /77 و87/.test(c) && /3397 لا تحدد نسبًا/.test(c)));
  assert.ok(stock.some((c) => /بالصورة الواردة في السؤال \(فتوى 5075\)/.test(c)));
  assert.doesNotMatch(stock.join(' '), /أقل من 30%/);
  assert.doesNotMatch(ASSET_CLASSES.equity_fund.conditions.join(' '), /5 سنوات/);
});

test('Sharia texts: foreign currency earns nothing of its own; the jewelry notes cite who holds each view and rank neither', () => {
  // the class says it has no return of its own, so its default expected return is 0 wherever a default is read
  const fx = ASSET_CLASSES.foreign_currency;
  assert.match(fx.desc, /لا عائد ذاتي لها/);
  assert.equal(fx.expectedReturn, 0);
  assert.equal(DEFAULT_EXPECTED_RETURNS.foreign_currency, 0);
  assert.equal(DEFAULT_SETTINGS.expectedReturns.foreign_currency, 0);
  assert.equal(createEmptyState({ now: '2026-12-09T00:00:00.000Z' }).settings.expectedReturns.foreign_currency, 0);
  for (const [key, c] of Object.entries(ASSET_CLASSES)) {
    if (/لا عائد ذاتي|بلا عائد|بدون عائد|مفيش عائد/.test(c.desc)) assert.equal(c.expectedReturn, 0, `${key}: ${c.desc}`);
  }

  // personal jewelry: Mizan's default is exempt (SPEC §11); each note gives who holds its view and the view as Dar
  // al-Ifta fatwa 8848 states them, and cites it. Neither note calls its view the cautious or the stronger one, and the
  // fatwa's own choice is not in the notes (the learn screen gives it)
  assert.equal(DEFAULT_SETTINGS.zakatJewelry, 'exempt');
  assert.equal(ZAKAT_JEWELRY_OPTIONS.exempt.note,
    'رأي جمهور الفقهاء (المالكية، والشافعية في الأظهر، والحنابلة في ظاهر المذهب): لا زكاة في حُلي المرأة من الذهب والفضة الذي تتخذه للزينة.');
  assert.equal(ZAKAT_JEWELRY_OPTIONS.zakatable.note,
    'رأي الحنفية، وقول للإمام الشافعي ورواية عن الإمام أحمد: تجب الزكاة في حُلي المرأة من الذهب والفضة إذا بلغ النصاب.');
  for (const [key, o] of Object.entries(ZAKAT_JEWELRY_OPTIONS)) {
    assert.doesNotMatch(`${o.label} ${o.note}`, /أحوط|الأرجح|الراجح|الأصح|الأقوى|المعتمد|وعليه الفتوى|المختار للفتوى|دار الإفتاء/, key);
    assert.deepEqual(o.claimIds, ['sharia:ifta-8848-jewelry-zakat'], key);
    assert.deepEqual(o.sourceIds, ['ifta-fatwa-8848'], key);
  }
});

test('Sharia texts: the disclaimer ranks no view, and the README and the methodology quote it as it is', () => {
  // Mizan's defaults are not all the cautious choices (jewelry exempt, the gold nisab, debts deducted, capital gains not
  // purified) and no verified page ranks the views, so the disclaimer never says that Mizan takes the cautious view
  assert.doesNotMatch(SHARIA_DISCLAIMER, /أحوط|الأرجح|الراجح|الأصح|الأقوى/);
  assert.match(SHARIA_DISCLAIMER, /وفي باقي المسائل يتبع قواعده المعلنة واختياراتك في الإعدادات/);
  const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
  for (const file of ['../../README.md', '../../docs/sharia-methodology.md']) {
    assert.ok(read(file).includes(SHARIA_DISCLAIMER), `${file} quotes SHARIA_DISCLAIMER as it is`);
    assert.doesNotMatch(read(file), /بياخد بالأحوط|يأخذ بالرأي الأحوط/, file);
  }
});

test('schema: empty state validates, migrate fills defaults', () => {
  const s = createEmptyState({ now: '2026-12-09T00:00:00.000Z' });
  assert.equal(validateState(s).ok, true);
  const m = migrate({ settings: { emergencyMonths: 3 }, accounts: [] });
  assert.equal(m.settings.emergencyMonths, 3);
  assert.equal(m.settings.nisabBasis, 'gold');
  assert.equal(m.settings.nisabGoldKarat, 21, 'saved settings without the gold nisab karat get the default');
  assert.ok(m.categories.length >= DEFAULT_CATEGORIES.length);
  assert.throws(() => migrate({ schemaVersion: 999 }));
  assert.throws(() => migrate(null));
});

test('schema: validateState catches broken references', () => {
  const s = createEmptyState({ now: '2026-12-09T00:00:00.000Z' });
  s.transactions.push(makeTransaction({ type: 'expense', amount: 100, accountId: 'nope', date: '2026-12-01' }, { now: 'x', today: '2026-12-01' }));
  const r = validateState(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.path.endsWith('accountId')));
});

test('schema: makeTransaction keeps only relevant fields; makeHolding defaults from class', () => {
  const t = makeTransaction({ type: 'income', amount: 5, accountId: 'a', categoryId: 'inc_salary', holdingId: 'h' }, { today: '2026-12-01', now: 'n' });
  assert.equal(t.categoryId, 'inc_salary');
  assert.equal('holdingId' in t, false);
  const h = makeHolding({ assetClass: 'gold', karat: 21, priceSource: 'gold21' }, { today: '2026-12-01', now: 'n' });
  assert.equal(h.unit, 'gram');
  assert.equal(h.karat, 21);
  assert.equal(h.zakatablePct, 100);
  const r = makeHolding({ assetClass: 'real_estate' }, { today: '2026-12-01', now: 'n' });
  assert.equal(r.zakatablePct, 0);
  assert.equal(r.liquidity, 'locked');
});

// ---------------- F9: validateState rejects semantically broken states ----------------

import { fixture as fx, egp as pounds } from './_helpers.js';
import { validateState as validate, ledgerViolations } from '../../src/core/schema.js';
import { parseBackup as parse, serializeBackup as serialize } from '../../src/data/backup.js';
import { buildDemoState } from '../../src/data/demo.js';

function goodState() {
  const f = fx();
  const cash = f.account({ name: 'كاش', type: 'cash', openingBalance: pounds(1000) });
  const gold = f.holding({ name: 'ذهب', assetClass: 'gold', openingQuantity: 10 });
  const owed = f.debt({ person: 'أحمد', direction: 'owed_to_me', openingAmount: 5000 });
  f.debt({ person: 'سعيد', direction: 'i_owe', openingAmount: 5000 });
  f.goal({ name: 'سيارة', targetAmount: pounds(50000) });
  f.tx({ type: 'sell', amount: 100, quantity: 4, holdingId: gold.id, accountId: cash.id, date: '2026-05-01' });
  f.tx({ type: 'repay_in', amount: 1000, debtId: owed.id, accountId: cash.id, date: '2026-05-01' });
  f.tx({ type: 'income', amount: 100, accountId: cash.id, categoryId: 'inc_salary', date: '2026-05-01' });
  return JSON.parse(JSON.stringify(f.state));
}

// `repaired`: a stored/imported state with this value still loads: parseBackup (= loadableState: migrate +
// validateState + repairState) replaces the out-of-range value and says so in its warnings. Everything else refuses.
function rejects(mutate, pathPart, { repaired = false } = {}) {
  const s = goodState();
  mutate(s);
  const r = validate(s);
  assert.equal(r.ok, false, `should be rejected: ${pathPart}`);
  assert.ok(r.errors.some((e) => e.path.includes(pathPart)), `${pathPart} in ${JSON.stringify(r.errors.map((e) => e.path))}`);
  assert.ok(r.errors.every((e) => /[؀-ۿ]/.test(e.message)));
  const parsed = parse(serialize(s, '2026-12-09T00:00:00.000Z'));
  if (validate(migrate(s)).ok) {
    // migrate already repairs a few shapes (e.g. settings.expectedReturns)
    assert.equal(parsed.ok, true, `parseBackup accepts what migrate repairs: ${pathPart}`);
  } else if (repaired) {
    assert.equal(parsed.ok, true, `parseBackup repairs ${pathPart}: ${parsed.error}`);
    assert.ok(parsed.warnings.some((w) => /[؀-ۿ]/.test(w)), `a repair warning for ${pathPart}`);
    assert.equal(validate(parsed.state).ok, true, `the repaired state is valid: ${pathPart}`);
  } else {
    assert.equal(parsed.ok, false, `parseBackup refuses ${pathPart}`);
  }
}

test('F9: the baseline and the demo state are valid', () => {
  assert.equal(validate(goodState()).ok, true);
  assert.equal(validate(buildDemoState()).ok, true);
});

test('F9: ledger invariants are errors flagged ledger: true', () => {
  const s = goodState();
  s.transactions.find((t) => t.type === 'sell').quantity = 15; // sold 15 of 10
  let r = validate(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.every((e) => e.ledger === true));
  assert.deepEqual(ledgerViolations(s).holdings.length, 1);
  const s2 = goodState();
  s2.transactions.find((t) => t.type === 'repay_in').amount = 9000; // repaid 9000 of 5000
  r = validate(s2);
  assert.equal(r.ok, false);
  assert.equal(ledgerViolations(s2).debts.length, 1);
  assert.equal(parse(serialize(s, '2026-12-09T00:00:00.000Z')).ok, false);
});

test('F9: transactions: wrong debt direction, wrong category kind, bad adjust direction, bad amounts', () => {
  rejects((s) => { s.transactions.find((t) => t.type === 'repay_in').debtId = s.debts.find((d) => d.direction === 'i_owe').id; }, 'debtId');
  rejects((s) => { s.transactions.find((t) => t.type === 'income').categoryId = 'exp_food'; }, 'categoryId');
  rejects((s) => { s.transactions.push({ id: 'x1', type: 'adjust', direction: 'sideways', amount: 5, date: '2026-05-01', accountId: s.accounts[0].id }); }, 'direction');
  rejects((s) => { s.transactions.find((t) => t.type === 'sell').quantity = 1e308; }, 'quantity');
  rejects((s) => { s.transactions[0].amount = Number.MAX_SAFE_INTEGER; }, 'amount');
  rejects((s) => { s.transactions[0].goalId = 'ghost'; }, 'goalId');
});

test('F9: settings are validated with the same rules as settings/update', () => {
  rejects((s) => { s.settings.theme = 'x'; }, 'settings.theme', { repaired: true });
  rejects((s) => { s.settings.payday = 'abc'; }, 'settings.payday', { repaired: true });
  rejects((s) => { s.settings.expectedReturns = 'str'; }, 'settings.expectedReturns', { repaired: true });
  rejects((s) => { s.settings.emergencyMonths = -4; }, 'settings.emergencyMonths', { repaired: true });
  rejects((s) => { s.settings.hideAmounts = 'yes'; }, 'settings.hideAmounts', { repaired: true });
  // unknown legacy keys are tolerated in a stored/imported state
  const s = goodState();
  s.settings.legacyThing = 1;
  assert.equal(validate(s).ok, true);
});

test('F9: entity shapes: debts, goals, accounts, holdings, snapshots, budgets, recurring, zakat', () => {
  rejects((s) => { s.debts[0].openingAmount = -500; }, 'openingAmount');
  rejects((s) => { s.debts[0].date = 'garbage'; }, 'date');
  rejects((s) => { s.debts[0].kind = 'weird'; }, 'kind');
  rejects((s) => { s.snapshots = [null]; }, 'snapshots[0]');
  rejects((s) => { s.snapshots = [{ month: 'bad' }]; }, 'month');
  rejects((s) => { s.holdings[0].price = 'abc'; }, 'price', { repaired: true });
  rejects((s) => { s.holdings[0].prices = 'x'; }, 'prices', { repaired: true });
  rejects((s) => { s.holdings[0].unit = 'parsec'; }, 'unit');
  rejects((s) => { s.holdings[0].zakatablePct = 500; }, 'zakatablePct');
  rejects((s) => { s.budgets = { default: 'x' }; }, 'budgets.default');
  rejects((s) => { s.budgets = { default: { exp_food: -1 } }; }, 'budgets.default.exp_food', { repaired: true });
  rejects((s) => { s.budgets = { 'not-a-month': {} }; }, 'budgets');
  rejects((s) => { s.recurring.push({ id: 'r1', frequency: 'monthly', interval: 1, startDate: '2026-01-01', nextDate: '2026-01-01' }); }, 'template');
  rejects((s) => { s.goals[0].name = ''; }, 'goals[0].name');
  rejects((s) => { s.goals[0].targetAmount = -5; }, 'targetAmount');
  rejects((s) => { s.accounts[0].name = ''; }, 'accounts[0].name');
  rejects((s) => { s.accounts[0].goalId = 'ghost'; }, 'goalId');
  rejects((s) => { s.holdings[0].goalId = 'ghost'; }, 'goalId');
  rejects((s) => { s.zakatRecords.push({ id: 'z1', hawlEnd: 'x', nisab: 0, zakatable: 0, deductions: 0, net: 0, due: 0, rate: 2.5 }); }, 'hawlEnd');
  rejects((s) => { s.zakatRecords.push({ id: 'z1', hawlEnd: '2026-01-01', nisab: 1.5, zakatable: 0, deductions: 0, net: 0, due: 0, rate: 2.5 }); }, 'nisab');
  rejects((s) => { s.meta = 'x'; }, 'meta');
});

test('F9: warnings (not errors) for zakat payments without a hawl, missing recurring links and dangling templates', () => {
  const s = goodState();
  s.transactions.push({ id: 'z', type: 'zakat', amount: 10, date: '2026-05-01', accountId: s.accounts[0].id });
  s.transactions.push({ id: 'rr', type: 'expense', amount: 10, date: '2026-05-01', accountId: s.accounts[0].id, categoryId: 'exp_food', recurringId: 'gone' });
  const r = validate(s);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.length >= 2);
});

test('F10: validateState never throws on malformed items', () => {
  for (const patch of [{ transactions: [null] }, { debts: [null] }, { snapshots: [null] }, { accounts: [5] }, { recurring: [null] }, { holdings: ['x'] }]) {
    const s = { ...goodState(), ...patch };
    assert.doesNotThrow(() => validate(s));
    assert.equal(validate(s).ok, false, JSON.stringify(Object.keys(patch)));
  }
});

// ---------------- SPEC §13: currencies (constants, formatting, entities, migration, validation) ----------------

import { SCHEMA_VERSION, DEFAULT_SETTINGS, UNITS, CURRENCY } from '../../src/core/constants.js';
import { CURRENCY_SYMBOL } from '../../src/core/money.js';
import {
  makeAccount, makeGoal, makeDebt, makeRecurring, makeZakatRecord, makeSnapshot, txCurrencyIssue, settingsPatchErrors,
} from '../../src/core/schema.js';
import { sar, sarRates } from './_helpers.js';

const ENV = { today: '2026-12-01', now: '2026-12-01T00:00:00.000Z' };

test('currencies: constants and defaults', () => {
  assert.equal(SCHEMA_VERSION, 2);
  assert.equal(DEFAULT_SETTINGS.currency, 'EGP');
  assert.deepEqual(DEFAULT_SETTINGS.fxRates, []);
  assert.equal(DEFAULT_SETTINGS.metalPricesCurrency, 'EGP');
  assert.deepEqual(CURRENCY, { code: 'EGP', symbol: 'ج.م', name: 'جنيه مصري' }, 'old export kept');
  assert.equal(CURRENCY_SYMBOL, 'ج.م');
  assert.ok(UNITS.money && UNITS.money.ofCurrency);
  assert.ok(UNITS.egp && UNITS.egp.legacy, "'egp' kept for old data, flagged legacy");
  assert.equal(ASSET_CLASSES.islamic_savings.unit, 'money');
  assert.equal(ASSET_CLASSES.islamic_deposit.unit, 'money');
  const s = createEmptyState(ENV);
  assert.equal(s.schemaVersion, 2);
  assert.notEqual(s.settings.fxRates, DEFAULT_SETTINGS.fxRates, 'a fresh array per state');
});

test('formatMoney: currency false, true (= EGP) or a code', () => {
  assert.equal(strip(formatMoney(1250000, { currency: 'SAR' })), '12,500 ر.س');
  assert.equal(strip(formatMoney(125050, { currency: 'EGP' })), '1,250.50 ج.م');
  assert.equal(strip(formatMoney(1250000, { currency: true })), '12,500 ج.م');
  assert.equal(strip(formatMoney(-150, { currency: 'SAR', sign: true })), '-1.50 ر.س');
  assert.equal(strip(formatMoney(1250000, { currency: 'SAR', compact: true })), '12.5 ألف ر.س');
  assert.equal(strip(formatMoney(1250000, { currency: false })), '12,500');
  assert.equal(strip(formatMoney(1250000, { currency: 'XYZ' })), '12,500 ج.م', 'an unknown code falls back to the old symbol');
});

test('currencies: factories default to env.currency (the base), keep a valid given code, ignore an unknown one', () => {
  const sarEnv = { ...ENV, currency: 'SAR' };
  for (const make of [makeAccount, makeHolding, makeGoal, makeDebt, makeZakatRecord]) {
    assert.equal(make({}, ENV).currency, 'EGP', `${make.name}: EGP without a base`);
    assert.equal(make({}, sarEnv).currency, 'SAR', `${make.name}: the base currency`);
    assert.equal(make({ currency: 'EGP' }, sarEnv).currency, 'EGP', `${make.name}: a given code`);
    assert.equal(make({ currency: 'USD' }, sarEnv).currency, 'SAR', `${make.name}: an unknown code`);
  }
  assert.equal(makeAccount({}, { ...ENV, settings: { currency: 'SAR' } }).currency, 'SAR', 'env.settings.currency also works');
  assert.equal(makeSnapshot({ month: '2026-11' }).currency, 'EGP');
  assert.equal(makeSnapshot({ month: '2026-11' }, sarEnv).currency, 'SAR');
  assert.equal(makeSnapshot({ month: '2026-11', currency: 'EGP' }, sarEnv).currency, 'EGP');
});

test('currencies: toAmount is kept only on transfers, as a positive integer', () => {
  const t = (d) => makeTransaction({ type: 'transfer', amount: sar(3000), accountId: 'a', toAccountId: 'b', ...d }, ENV);
  assert.equal(t({ toAmount: 4200000 }).toAmount, 4200000);
  for (const bad of [0, -5, 1.5, '4200000', null, undefined, NaN]) assert.equal('toAmount' in t({ toAmount: bad }), false, String(bad));
  assert.equal('toAmount' in makeTransaction({ type: 'expense', amount: 5, accountId: 'a', toAmount: 7 }, ENV), false);
  const rec = (template) => makeRecurring({ name: 'تحويل', template }, ENV).template;
  assert.equal(rec({ type: 'transfer', amount: 300000, accountId: 'a', toAccountId: 'b', toAmount: 4200000 }).toAmount, 4200000);
  assert.equal('toAmount' in rec({ type: 'transfer', amount: 300000, accountId: 'a', toAccountId: 'b' }), false, 'may be omitted');
  assert.equal('toAmount' in rec({ type: 'expense', amount: 300000, accountId: 'a', toAmount: 5 }), false);
});

test('currencies: holdings: purification unknown (null) for stocks and equity funds; unit egp becomes money', () => {
  assert.equal(makeHolding({ assetClass: 'stock' }, ENV).purificationPct, null);
  assert.equal(makeHolding({ assetClass: 'equity_fund' }, ENV).purificationPct, null);
  assert.equal(makeHolding({ assetClass: 'stock', purificationPct: 3.5 }, ENV).purificationPct, 3.5);
  assert.equal(makeHolding({ assetClass: 'stock', purificationPct: 150 }, ENV).purificationPct, 100);
  assert.equal(makeHolding({ assetClass: 'stock', purificationPct: 0 }, ENV).purificationPct, 0, 'a declared 0 stays 0');
  assert.equal(makeHolding({ assetClass: 'gold' }, ENV).purificationPct, 0);
  assert.equal(makeHolding({ assetClass: 'sukuk' }, ENV).purificationPct, 0);
  assert.equal(makeHolding({ assetClass: 'islamic_deposit', unit: 'egp' }, ENV).unit, 'money');
  assert.equal(makeHolding({ assetClass: 'islamic_deposit' }, ENV).unit, 'money');
  assert.equal(makeHolding({ assetClass: 'gold', unit: 'gram' }, ENV).unit, 'gram');
});

/** A state as saved before currencies existed (schema 1). */
function v1State() {
  return {
    schemaVersion: 1,
    meta: { createdAt: '2026-01-01T00:00:00.000Z' },
    settings: { currency: 'EGP', emergencyMonths: 6 },
    accounts: [{ id: 'acc1', name: 'كاش', type: 'cash', openingBalance: 100000, openingDate: '2026-01-01' }],
    holdings: [{ id: 'h1', name: 'شهادة', assetClass: 'islamic_deposit', unit: 'egp', openingQuantity: 1000, openingCost: 100000, openingDate: '2026-01-01' }],
    debts: [{ id: 'd1', person: 'أحمد', direction: 'owed_to_me', kind: 'qard', openingAmount: 5000, date: '2026-01-01' }],
    goals: [{ id: 'g1', name: 'سيارة', targetAmount: 100000, priority: 2 }],
    zakatRecords: [{ id: 'z1', hawlEnd: '2026-06-01', nisab: 0, zakatable: 0, deductions: 0, net: 0, due: 0, rate: 2.5 }],
    snapshots: [{ month: '2026-05', date: '2026-05-31', netWorth: 1, cash: 1, investments: 0, receivables: 0, liabilities: 0 }],
    transactions: [],
  };
}

test('currencies: migrate 1 -> 2 fills every currency with the base, renames unit egp, cleans fxRates; idempotent', () => {
  const m = migrate(v1State());
  assert.equal(m.schemaVersion, 2);
  for (const c of ['accounts', 'holdings', 'debts', 'goals', 'zakatRecords', 'snapshots']) assert.equal(m[c][0].currency, 'EGP', c);
  assert.equal(m.holdings[0].unit, 'money');
  assert.deepEqual(m.settings.fxRates, []);
  assert.equal(m.settings.metalPricesCurrency, 'EGP');
  assert.equal(m.settings.emergencyMonths, 6);
  assert.equal(validateState(m).ok, true, JSON.stringify(validateState(m).errors));
  assert.deepEqual(migrate(m), m, 'idempotent');
  assert.deepEqual(migrate(JSON.parse(JSON.stringify(m))), m);

  // a base currency of SAR: data without a currency is in it; a present currency is kept
  const raw = v1State();
  raw.settings.currency = 'SAR';
  raw.accounts.push({ id: 'acc2', name: 'الأهلي', type: 'bank', currency: 'EGP', openingBalance: 0, openingDate: '2026-01-01' });
  raw.settings.fxRates = [{ date: '2026-12-07', currency: 'SAR', rate: '14.33' }, { date: 'x', currency: 'SAR', rate: 1 }, { date: '2026-11-01', currency: 'SAR', rate: 14.2 }];
  const m2 = migrate(raw);
  assert.equal(m2.accounts[0].currency, 'SAR');
  assert.equal(m2.accounts[1].currency, 'EGP');
  assert.deepEqual(m2.settings.fxRates, [{ date: '2026-11-01', currency: 'SAR', rate: 14.2 }, { date: '2026-12-07', currency: 'SAR', rate: 14.33 }]);
  // an unknown base becomes EGP; an unknown item currency is left for validateState to report
  const raw3 = v1State();
  raw3.settings.currency = 'USD';
  raw3.settings.metalPricesCurrency = 'XAU';
  raw3.accounts[0].currency = 'USD';
  const m3 = migrate(raw3);
  assert.equal(m3.settings.currency, 'EGP');
  assert.equal(m3.settings.metalPricesCurrency, 'EGP');
  assert.equal(m3.accounts[0].currency, 'USD');
  assert.ok(validateState(m3).errors.some((e) => e.path === 'accounts[0].currency'));
});

test('currencies: validateState: unknown currency codes are errors on every entity', () => {
  rejects((s) => { s.accounts[0].currency = 'USD'; }, 'accounts[0].currency');
  rejects((s) => { s.holdings[0].currency = 'usd'; }, 'holdings[0].currency');
  rejects((s) => { s.debts[0].currency = 5; }, 'debts[0].currency');
  rejects((s) => { s.goals[0].currency = ''; }, 'goals[0].currency');
  rejects((s) => { s.zakatRecords.push({ id: 'z1', hawlEnd: '2026-01-01', nisab: 0, zakatable: 0, deductions: 0, net: 0, due: 0, rate: 2.5, currency: 'XYZ' }); }, 'zakatRecords[0].currency');
  rejects((s) => { s.snapshots = [{ month: '2026-05', currency: 'XYZ' }]; }, 'snapshots[0].currency');
  rejects((s) => { s.settings.currency = 'USD'; }, 'settings.currency');
  rejects((s) => { s.settings.metalPricesCurrency = 'XAU'; }, 'settings.metalPricesCurrency');
  rejects((s) => { s.settings.fxRates = [{ date: '2026-12-07', currency: 'SAR', rate: 14.33 }, { date: '2026-12-08', currency: 'EGP', rate: 1 }]; }, 'settings.fxRates[1]');
  rejects((s) => { s.settings.fxRates = 'x'; }, 'settings.fxRates');
  const s = goodState();
  s.accounts[0].currency = 'SAR';
  s.holdings[0].currency = 'SAR';
  s.debts.forEach((d) => { d.currency = 'SAR'; });
  s.settings.fxRates = sarRates();
  assert.equal(validate(s).ok, true, JSON.stringify(validate(s).errors));
  delete s.goals[0].currency;
  assert.equal(validate(s).ok, true, 'a missing currency means the base currency');
});

test('currencies: validateState: purificationPct null is "unknown"; toAmount shape', () => {
  const s = goodState();
  s.holdings[0].purificationPct = null;
  assert.equal(validate(s).ok, true);
  rejects((x) => { x.holdings[0].purificationPct = 'abc'; }, 'purificationPct');
  rejects((x) => { x.recurring.push({ id: 'r1', name: 'x', frequency: 'monthly', interval: 1, startDate: '2026-01-01', nextDate: '2026-01-01', template: { type: 'transfer', amount: 5, toAmount: -1 } }); }, 'template.toAmount');
  const w = goodState();
  w.transactions.find((t) => t.type === 'income').toAmount = 50;
  const r = validate(w);
  assert.equal(r.ok, true, 'toAmount on a non-transfer is only a warning');
  assert.ok(r.warnings.some((x) => x.path.endsWith('toAmount')));
});

/** goodState() plus a SAR account and a SAR holding/debt; rates saved. */
function twoCurrencyState() {
  const s = goodState();
  s.settings.fxRates = sarRates();
  s.accounts.push({ ...s.accounts[0], id: 'rajhi', name: 'الراجحي', currency: 'SAR', openingBalance: sar(10000) });
  s.holdings.push({ ...s.holdings[0], id: 'fundSar', name: 'صندوق', assetClass: 'money_market', unit: 'unit', currency: 'SAR', openingQuantity: 0, openingCost: 0 });
  s.debts.push({ ...s.debts[0], id: 'debtSar', person: 'خالد', currency: 'SAR', openingAmount: sar(100) });
  return s;
}
const addTx = (s, t) => { s.transactions.push({ id: `t${s.transactions.length}`, date: '2026-06-01', createdAt: '2026-06-01T00:00:00.000Z', ...t }); return s.transactions.length - 1; };

test('currencies: transaction currency rules are ledger errors (tolerated on load), never fatal shapes', () => {
  const ok = twoCurrencyState();
  const egpId = ok.accounts[0].id; // كاش, EGP
  addTx(ok, { type: 'transfer', amount: sar(1000), toAmount: 1433000, accountId: 'rajhi', toAccountId: egpId });
  addTx(ok, { type: 'transfer', amount: 5000, toAmount: 350, accountId: egpId, toAccountId: 'rajhi' }); // 50 EGP -> 3.50 SAR
  addTx(ok, { type: 'buy', amount: sar(500), quantity: 50, accountId: 'rajhi', holdingId: 'fundSar' });
  addTx(ok, { type: 'repay_in', amount: sar(50), accountId: 'rajhi', debtId: 'debtSar' });
  addTx(ok, { type: 'expense', amount: 100, accountId: 'rajhi', categoryId: 'exp_food' });
  addTx(ok, { type: 'zakat', amount: 100, accountId: 'rajhi' });
  assert.equal(validate(ok).ok, true, JSON.stringify(validate(ok).errors));
  assert.deepEqual(ledgerViolations(ok).currency, []);

  const cases = [
    ['transfer_to_amount_missing', 'toAmount', () => ({ type: 'transfer', amount: sar(1000), accountId: 'rajhi', toAccountId: egpId })],
    ['transfer_to_amount_mismatch', 'toAmount', (s) => {
      s.accounts.push({ ...s.accounts[0], id: 'acc_x', name: 'تاني' });
      return { type: 'transfer', amount: 5000, toAmount: 4000, accountId: egpId, toAccountId: 'acc_x' };
    }],
    ['holding_currency', 'accountId', () => ({ type: 'buy', amount: 5000, quantity: 5, accountId: egpId, holdingId: 'fundSar' })],
    ['holding_currency', 'accountId', (s) => ({ type: 'profit', amount: 500, accountId: 'rajhi', holdingId: s.holdings[0].id })],
    ['debt_currency', 'accountId', () => ({ type: 'lend', amount: 5000, accountId: egpId, debtId: 'debtSar' })],
  ];
  for (const [code, field, build] of cases) {
    const s = twoCurrencyState();
    const i = addTx(s, build(s));
    const r = validate(s);
    assert.equal(r.ok, false, code);
    assert.deepEqual(r.errors.map((e) => e.path), [`transactions[${i}].${field}`], code);
    assert.ok(r.errors.every((e) => e.ledger === true && e.currency === true && /[؀-ۿ]/.test(e.message)), code);
    assert.ok(!r.errors.some((e) => !e.ledger), `${code}: tolerated by the store on load`);
    assert.deepEqual(ledgerViolations(s).currency, [s.transactions[i].id], code);
    assert.equal(txCurrencyIssue(s, s.transactions[i]).code, code);
    assert.equal(parse(serialize(s, '2026-12-09T00:00:00.000Z')).ok, false, `${code}: a backup with it is refused`);
  }
  // the debt message names the debt, the holding message the investment
  assert.match(txCurrencyIssue(ok, { type: 'lend', accountId: egpId, debtId: 'debtSar' }).message, /عملة الدين/);
  assert.match(txCurrencyIssue(ok, { type: 'buy', accountId: egpId, holdingId: 'fundSar' }).message, /عملة الاستثمار/);
});

test('currencies: txCurrencyIssue: unknown references and free types are not its business; lookup maps work', () => {
  const s = twoCurrencyState();
  const egpId = s.accounts[0].id;
  assert.equal(txCurrencyIssue(s, { type: 'buy', accountId: 'ghost', holdingId: 'fundSar' }), null);
  assert.equal(txCurrencyIssue(s, { type: 'buy', accountId: egpId, holdingId: 'ghost' }), null);
  assert.equal(txCurrencyIssue(s, { type: 'transfer', accountId: egpId, toAccountId: 'ghost', amount: 5 }), null);
  for (const type of ['income', 'expense', 'zakat', 'charity', 'adjust']) assert.equal(txCurrencyIssue(s, { type, accountId: 'rajhi', amount: 5 }), null, type);
  assert.equal(txCurrencyIssue(s, null), null);
  assert.equal(txCurrencyIssue(null, { type: 'buy' }), null);
  const lookup = { accounts: new Map(s.accounts.map((a) => [a.id, a])), holdings: new Map(s.holdings.map((h) => [h.id, h])), debts: new Map(s.debts.map((d) => [d.id, d])) };
  assert.equal(txCurrencyIssue(s, { type: 'buy', accountId: egpId, holdingId: 'fundSar' }, lookup).code, 'holding_currency');
  // an entity without a currency is in the base currency
  delete s.holdings.find((h) => h.id === 'fundSar').currency;
  assert.equal(txCurrencyIssue(s, { type: 'buy', accountId: egpId, holdingId: 'fundSar' }), null);
  assert.equal(txCurrencyIssue(s, { type: 'buy', accountId: 'rajhi', holdingId: 'fundSar' }).code, 'holding_currency');
});

test('currencies: settingsPatchErrors: base and metal currencies must be catalog codes; fxRates entries valid', () => {
  assert.deepEqual(settingsPatchErrors({ currency: 'SAR' }), []);
  assert.deepEqual(settingsPatchErrors({ currency: 'USD' }).map((e) => e.path), ['currency']);
  assert.deepEqual(settingsPatchErrors({ metalPricesCurrency: 'SAR' }), []);
  assert.deepEqual(settingsPatchErrors({ metalPricesCurrency: 'gold' }).map((e) => e.path), ['metalPricesCurrency']);
  assert.deepEqual(settingsPatchErrors({ fxRates: sarRates() }), []);
  assert.deepEqual(settingsPatchErrors({ fxRates: {} }).map((e) => e.path), ['fxRates']);
  assert.deepEqual(settingsPatchErrors({ fxRates: [...sarRates(), { date: '2026-12-08', currency: 'SAR', rate: -1 }] }).map((e) => e.path), ['fxRates[3]']);
});


test('currencies: zakat records keep dueByCurrency and valuationDate only when given; validateState warns on bad ones', () => {
  const old = makeZakatRecord({ hawlEnd: '2025-12-31', due: 5000 }, ENV);
  assert.equal('dueByCurrency' in old, false, 'records saved before them have neither');
  assert.equal('valuationDate' in old, false);
  const rec = makeZakatRecord({
    hawlEnd: '2026-12-21', due: 1716500, valuationDate: '2026-12-21',
    dueByCurrency: { EGP: 1000000, SAR: 50000, USD: 7, XAU: -1 },
  }, ENV);
  assert.deepEqual(rec.dueByCurrency, { EGP: 1000000, SAR: 50000 }, 'catalog codes with a positive amount only');
  assert.equal(rec.valuationDate, '2026-12-21');
  assert.deepEqual(makeZakatRecord({ hawlEnd: '2026-12-21', dueByCurrency: {} }, ENV).dueByCurrency, {}, 'nothing due');
  assert.equal('valuationDate' in makeZakatRecord({ hawlEnd: '2026-12-21', valuationDate: 'x' }, ENV), false);

  const s = goodState();
  s.zakatRecords = [{ ...rec }];
  const fine = validate(s);
  assert.equal(fine.ok, true, JSON.stringify(fine.errors));
  assert.equal(fine.warnings.some((w) => w.path.startsWith('zakatRecords[0].')), false);
  s.zakatRecords = [{ ...rec, dueByCurrency: { SAR: -5, USD: 1 }, valuationDate: '2027-01-01' }];
  const r = validate(s);
  assert.equal(r.ok, true, 'zakat falls back to `due` and hawlEnd: warnings only');
  for (const path of ['zakatRecords[0].dueByCurrency.SAR', 'zakatRecords[0].dueByCurrency.USD', 'zakatRecords[0].valuationDate']) {
    assert.ok(r.warnings.some((w) => w.path === path), path);
  }
});
