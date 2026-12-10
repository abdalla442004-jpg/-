import { test } from 'node:test';
import assert from 'node:assert/strict';
import { investText } from '../../src/domain/investHelpers.js';

// formatMoney isolates the number for bidi (U+2066..U+2069); the words are what matter here
const plain = (text) => text.replace(/[\u2066-\u2069]/g, '');

test('investText money: whole pounds, but an amount under one pound keeps its piasters (never "0")', () => {
  const t = investText({ currency: 'EGP' });
  assert.equal(plain(t.money(123456)), '1,235 ج.م');
  assert.equal(plain(t.money(40)), '0.40 ج.م');
  assert.equal(plain(t.money(-5)), '-0.05 ج.م');
  assert.equal(plain(t.money(0)), '0 ج.م');
  const s = investText({ currency: 'SAR' });
  assert.equal(plain(s.money(99)), '0.99 ر.س');
  assert.equal(plain(s.money(99, 'EGP')), '0.99 ج.م');
});

test('investText count: Arabic counting forms', () => {
  const t = investText({});
  assert.equal(t.months(1), 'شهر');
  assert.equal(t.months(2), 'شهرين');
  assert.equal(t.months(5), '5 شهور');
  assert.equal(t.months(14), '14 شهر');
  assert.equal(t.points(5), '5 نقاط');
  assert.equal(t.points(2.5), '2.5 نقطة');
  // the dual stands alone ("فاضل خطوتين", never "فاضل 2 خطوتين")
  const steps = (n) => t.count(n, ['خطوة واحدة', 'خطوتين', 'خطوات', 'خطوة']);
  assert.deepEqual([1, 2, 3, 10, 11].map(steps), ['خطوة واحدة', 'خطوتين', '3 خطوات', '10 خطوات', '11 خطوة']);
  assert.equal(investText({ digits: 'arab' }).count(4, ['خطوة واحدة', 'خطوتين', 'خطوات', 'خطوة']), '٤ خطوات');
});
