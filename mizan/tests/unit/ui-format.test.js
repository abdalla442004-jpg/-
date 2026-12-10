import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as f from '../../src/ui/format.js';
import { amountInputError, MSG_AMOUNT_DECIMALS } from '../../src/ui/components/form.js';
import { axisLabelPlan } from '../../src/ui/components/charts.js';
import { timesText, postedText } from '../../src/ui/components/startupNotices.js';
import { undoAction } from '../../src/ui/components/toast.js';

beforeEach(() => f.setFormatOptions({ digits: 'latn', currency: 'EGP' }));

test('money wraps core formatMoney with latin digits by default', () => {
  assert.equal(f.money(1250000), '⁦12,500⁩ ج.م');
  assert.equal(f.money(125050), '⁦1,250.50⁩ ج.م');
});

test('money passes options through (compact, sign, decimals, currency)', () => {
  assert.equal(f.money(1250000, { compact: true }), '⁦12.5⁩ ألف ج.م');
  assert.equal(f.money(100, { sign: true }), '⁦+1⁩ ج.م');
  assert.equal(f.money(100, { decimals: 2, currency: false }), '⁦1.00⁩');
  assert.equal(f.moneySigned(-500), '⁦-5⁩ ج.م');
  assert.equal(f.moneyCompact(250000000), '⁦2.5⁩ مليون ج.م');
});

test('arab digits via setFormatOptions', () => {
  f.setFormatOptions({ digits: 'arab' });
  assert.deepEqual(f.getFormatOptions(), { digits: 'arab', currency: 'EGP' });
  assert.match(f.money(1250000), /١٢٬٥٠٠/);
  assert.equal(f.date('2026-12-09'), '٩ ديسمبر ٢٠٢٦');
  assert.equal(f.digitize('12 يوم'), '١٢ يوم');
  assert.equal(f.pct(12.5), '⁦١٢٫٥⁩٪'); // Arabic percent sign after the isolate: drawn on its left, as usual with these digits
});

test('invalid digits option is ignored', () => {
  f.setFormatOptions({ digits: 'bogus' });
  assert.equal(f.getFormatOptions().digits, 'latn');
});

test('pct, num, qty', () => {
  // The sign is inside the LTR isolate: Arabic text shows "12.5%" and "-3%" (outside it, it was drawn as "%12.5", "%-3").
  assert.equal(f.pct(12.5), '⁦12.5%⁩');
  assert.equal(f.pct(-3, 0), '⁦-3%⁩');
  assert.equal(f.pct(0), '⁦0%⁩');
  assert.equal(f.num(1234.567), '1,234.57');
  assert.equal(f.num(1234.5, 0), '1,235');
  assert.equal(f.qty(2.5, 'جرام'), '2.5 جرام');
  assert.equal(f.qty(3), '3');
});

test('dates', () => {
  assert.equal(f.date('2026-12-09'), '9 ديسمبر 2026');
  assert.equal(f.date('2026-12-09', 'short'), '9 ديسمبر');
  assert.equal(f.dateShort('2026-03-01'), '1 مارس');
  assert.match(f.hijri('2026-12-09'), /هـ$/);
  assert.equal(f.monthLabel('2026-12'), 'ديسمبر 2026');
  assert.equal(f.date('not-a-date'), '');
});

test('relative', () => {
  assert.equal(f.relative('2026-12-09', '2026-12-09'), 'اليوم');
  assert.equal(f.relative('2026-12-12', '2026-12-09'), 'بعد 3 أيام');
  assert.equal(f.relative('2026-12-06', '2026-12-09'), 'منذ 3 أيام');
});

test('minorToInput gives an editable plain string', () => {
  assert.equal(f.minorToInput(1250000), '12500');
  assert.equal(f.minorToInput(125050), '1250.5');
  assert.equal(f.minorToInput(1), '0.01');
  assert.equal(f.minorToInput(null), '');
});

test('moneyPlain drops the currency', () => {
  assert.equal(f.moneyPlain(5000), '⁦50⁩');
});

test('currency option: default currency, per-call override, symbol and name helpers', () => {
  assert.equal(f.money(1250000, { currency: 'SAR' }), '⁦12,500⁩ ر.س');
  assert.equal(f.money(1250000, { currency: false }), '⁦12,500⁩');
  assert.equal(f.moneySigned(-500, { currency: 'SAR' }), '⁦-5⁩ ر.س');
  assert.equal(f.moneyCompact(250000000, { currency: 'SAR' }), '⁦2.5⁩ مليون ر.س');
  assert.equal(f.moneyPlain(100, { currency: 'SAR' }), '⁦1⁩');
  assert.equal(f.currencySymbol('SAR'), 'ر.س');
  assert.equal(f.currencySymbol('EGP'), 'ج.م');
  assert.equal(f.currencyName('SAR'), 'ريال سعودي');
  assert.equal(f.currencyName('EGP'), 'جنيه مصري');
  f.setFormatOptions({ currency: 'SAR' });
  assert.equal(f.getFormatOptions().currency, 'SAR');
  assert.equal(f.money(100), '⁦1⁩ ر.س');
  assert.equal(f.currencySymbol(), 'ر.س');
  assert.equal(f.money(100, { currency: 'EGP' }), '⁦1⁩ ج.م');
  f.setFormatOptions({ currency: 'XXX' }); // unknown codes are ignored
  assert.equal(f.getFormatOptions().currency, 'SAR');
  assert.equal(f.currencySymbol('XXX'), 'ر.س');
});

// ----- shell kit helpers (pure parts; the DOM parts are covered by tests/e2e/journeys/shell.cjs) -----

test('amountInputError: more than two decimals is refused instead of being rounded silently', () => {
  assert.equal(amountInputError('10.555'), MSG_AMOUNT_DECIMALS);
  assert.equal(amountInputError('.555'), MSG_AMOUNT_DECIMALS);
  assert.equal(amountInputError('١٠٫٥٥٥'), MSG_AMOUNT_DECIMALS, 'Arabic digits and the Arabic decimal sign');
  assert.equal(amountInputError('1,250.125'), MSG_AMOUNT_DECIMALS);
  for (const ok of ['', '10', '10.5', '10.55', '10.500', '1,250.50', '١٠٫٥', 'abc']) assert.equal(amountInputError(ok), null, ok);
  // the thousands suffix multiplies by 1000, so it keeps three more decimals
  assert.equal(amountInputError('1.255k'), null);
  assert.equal(amountInputError('1.25555K'), null);
  assert.equal(amountInputError('1.255555k'), MSG_AMOUNT_DECIMALS);
});

test('axisLabelPlan: month labels drop the year, skip labels that would overlap, keep the newest month', () => {
  const months = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const tight = axisLabelPlan(months.map((m) => `${m} 2026`), 30);
  assert.equal(tight.twoLines, true);
  assert.deepEqual(tight.items.map((it) => it.i), [1, 3, 5, 7, 9, 11], 'every second label, counted from the last');
  assert.deepEqual(tight.items.map((it) => it.text), ['فبراير', 'أبريل', 'يونيو', 'أغسطس', 'أكتوبر', 'ديسمبر']);
  assert.deepEqual(tight.items.map((it) => it.sub), ['2026', null, null, null, null, null], 'the year once, under the first label');
  const roomy = axisLabelPlan(months.map((m) => `${m} 2026`), 60);
  assert.equal(roomy.items.length, 12);
  // the year comes back where it changes, also when the label of the first month of the year is skipped
  const span = axisLabelPlan(['نوفمبر 2025', 'ديسمبر 2025', 'يناير 2026', 'فبراير 2026'], 30);
  assert.deepEqual(span.items.map((it) => [it.text, it.sub]), [['ديسمبر', '2025'], ['فبراير', '2026']]);
  assert.deepEqual(axisLabelPlan(['نوفمبر ٢٠٢٥', 'ديسمبر ٢٠٢٥'], 60).items.map((it) => it.sub), ['٢٠٢٥', null], 'Arabic digits');
  // other labels stay on one line and as they are
  const plain = axisLabelPlan(['أ', 'ب', 'ج'], 36);
  assert.equal(plain.twoLines, false);
  assert.deepEqual(plain.items.map((it) => [it.i, it.text, it.sub]), [[0, 'أ', null], [1, 'ب', null], [2, 'ج', null]]);
  assert.deepEqual(axisLabelPlan([], 36), { items: [], twoLines: false });
});

test('timesText / postedText use the Arabic number forms', () => {
  assert.equal(timesText(1), 'مرة واحدة');
  assert.equal(timesText(2), 'مرتين');
  assert.equal(timesText(7), '7 مرات');
  assert.equal(timesText(12), '12 مرة');
  assert.equal(postedText(1), 'اتسجّلت معاملة واحدة');
  assert.equal(postedText(2), 'اتسجّلت معاملتين');
  assert.equal(postedText(7), 'اتسجّلت 7 معاملات');
  assert.equal(postedText(11), 'اتسجّلت 11 معاملة');
  f.setFormatOptions({ digits: 'arab' });
  assert.equal(timesText(7), '٧ مرات');
});

test('undoAction undoes the given number of steps while nothing else changed since', () => {
  let state = { n: 3 };
  const history = [{ n: 0 }, { n: 1 }, { n: 2 }];
  const store = {
    getState: () => state,
    undo: () => { if (!history.length) return false; state = history.pop(); return true; },
  };
  let done = null;
  const action = undoAction(store, 2, { onDone: (n) => { done = n; } });
  assert.equal(action.label, 'تراجع');
  action.onClick();
  assert.deepEqual(state, { n: 1 });
  assert.equal(done, 2);
  assert.equal(undoAction(store, 0).label, 'تراجع', 'a count below 1 still undoes one step');
});
