import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as f from '../../src/ui/format.js';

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
