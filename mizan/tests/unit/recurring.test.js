import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import {
  nextOccurrence, dueOccurrences, pendingRecurring, upcomingRecurring, materializeRecurring, firstOccurrenceFrom,
} from '../../src/domain/recurring.js';

const rule = (f, over = {}) => f.recurring({
  name: 'قاعدة',
  template: { type: 'expense', amount: egp(100), accountId: 'acc1', categoryId: 'exp_utilities', note: 'فاتورة' },
  frequency: 'monthly', interval: 1, startDate: '2026-01-31', ...over,
});

test('monthly keeps the start day anchor (31 -> 28 -> 31)', () => {
  const f = fixture();
  const r = rule(f);
  assert.equal(nextOccurrence('2026-01-31', r), '2026-02-28');
  assert.equal(nextOccurrence('2026-02-28', r), '2026-03-31');
  assert.equal(nextOccurrence('2026-03-31', r), '2026-04-30');
  assert.equal(nextOccurrence('2027-12-31', r), '2028-01-31');
  const q = rule(f, { interval: 3 });
  assert.equal(nextOccurrence('2026-01-31', q), '2026-04-30');
});

test('weekly with interval, yearly with leap day', () => {
  const f = fixture();
  const w = rule(f, { frequency: 'weekly', interval: 2, startDate: '2026-12-25' });
  assert.equal(nextOccurrence('2026-12-25', w), '2027-01-08');
  const y = rule(f, { frequency: 'yearly', startDate: '2024-02-29' });
  assert.equal(nextOccurrence('2024-02-29', y), '2025-02-28');
  assert.equal(nextOccurrence('2025-02-28', y), '2026-02-28');
  assert.equal(nextOccurrence('2027-02-28', y), '2028-02-29');
  const y2 = rule(f, { frequency: 'yearly', interval: 2, startDate: '2026-05-10' });
  assert.equal(nextOccurrence('2026-05-10', y2), '2028-05-10');
});

test('moving nextDate moves the schedule: no extra occurrence days later', () => {
  const f = fixture();
  // rent from Jan 1, moved to the 25th: Nov 25, Dec 25, Jan 25 (not Nov 25, Dec 1, Jan 1)
  const r = rule(f, { startDate: '2026-01-01', nextDate: '2026-11-25' });
  assert.deepEqual(dueOccurrences(r, '2027-01-31'), ['2026-11-25', '2026-12-25', '2027-01-25']);
  assert.deepEqual(upcomingRecurring(f.state, '2026-11-24', 40).map((x) => x.date), ['2026-11-25', '2026-12-25']);
  // a month end clamped from the start day keeps the start day (31 -> 30 -> 31)
  const e = rule(f, { startDate: '2026-01-31', nextDate: '2026-04-30' });
  assert.deepEqual(dueOccurrences(e, '2026-07-31'), ['2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31']);
  // moved to a month end that is not clamped: that day is kept
  const m = rule(f, { startDate: '2026-01-15', nextDate: '2026-11-30' });
  assert.equal(nextOccurrence('2026-11-30', m), '2026-12-30');
  const y = rule(f, { frequency: 'yearly', startDate: '2025-03-10', nextDate: '2026-03-20' });
  assert.equal(nextOccurrence('2026-03-20', y), '2027-03-20');
});

test('dueOccurrences walks from nextDate to asOf inclusive', () => {
  const f = fixture();
  const r = rule(f, { startDate: '2026-10-15', nextDate: '2026-10-15' });
  assert.deepEqual(dueOccurrences(r, '2026-12-15'), ['2026-10-15', '2026-11-15', '2026-12-15']);
  assert.deepEqual(dueOccurrences(r, '2026-12-14'), ['2026-10-15', '2026-11-15']);
  assert.deepEqual(dueOccurrences(r, '2026-10-14'), []);
});

test('dueOccurrences respects endDate, active flag and max', () => {
  const f = fixture();
  const r = rule(f, { startDate: '2026-10-15', nextDate: '2026-10-15', endDate: '2026-11-15' });
  assert.deepEqual(dueOccurrences(r, '2027-01-01'), ['2026-10-15', '2026-11-15']);
  const inactive = rule(f, { startDate: '2026-10-15', active: false });
  assert.deepEqual(dueOccurrences(inactive, '2027-01-01'), []);
  const daily = rule(f, { frequency: 'weekly', startDate: '2020-01-01' });
  assert.equal(dueOccurrences(daily, '2026-12-09').length, 24);
  assert.equal(dueOccurrences(daily, '2026-12-09', 5).length, 5);
});

test('dueOccurrences starts at nextDate, not startDate', () => {
  const f = fixture();
  const r = rule(f, { startDate: '2026-01-31', nextDate: '2026-12-31' });
  assert.deepEqual(dueOccurrences(r, '2026-12-31'), ['2026-12-31']);
});

test('pendingRecurring merges rules oldest first', () => {
  const f = fixture();
  rule(f, { name: 'A', startDate: '2026-11-20', nextDate: '2026-11-20' });
  rule(f, { name: 'B', frequency: 'weekly', startDate: '2026-12-01', nextDate: '2026-12-01' });
  rule(f, { name: 'C', startDate: '2026-12-30' });
  rule(f, { name: 'D', startDate: '2026-11-01', active: false });
  const p = pendingRecurring(f.state, '2026-12-09');
  assert.deepEqual(p.map((x) => `${x.date}:${x.rule.name}`), [
    '2026-11-20:A', '2026-12-01:B', '2026-12-08:B',
  ]);
  assert.deepEqual(pendingRecurring({ recurring: [] }, '2026-12-09'), []);
});

test('upcomingRecurring lists occurrences after asOf within the window', () => {
  const f = fixture();
  rule(f, { name: 'A', startDate: '2026-12-09', nextDate: '2026-12-09' });         // today -> pending, then Jan 9 (31 days) out
  rule(f, { name: 'B', frequency: 'weekly', startDate: '2026-12-10' });            // Dec 10, 17, 24, 31, Jan 7 (29 days)
  rule(f, { name: 'C', startDate: '2026-12-20', endDate: '2026-12-25', template: { type: 'income', amount: 500 } });
  rule(f, { name: 'D', startDate: '2026-12-20', active: false });
  const u = upcomingRecurring(f.state, '2026-12-09', 30);
  assert.deepEqual(u.map((x) => `${x.date}:${x.rule.name}`), [
    '2026-12-10:B', '2026-12-17:B', '2026-12-20:C', '2026-12-24:B', '2026-12-31:B', '2027-01-07:B',
  ]);
  assert.equal(u[2].amount, 500);
  assert.equal(u[0].amount, egp(100));
  const short = upcomingRecurring(f.state, '2026-12-09', 7);
  assert.deepEqual(short.map((x) => x.date), ['2026-12-10']);
});

test('upcomingRecurring skips overdue occurrences of a stale rule', () => {
  const f = fixture();
  rule(f, { frequency: 'weekly', startDate: '2026-11-01', nextDate: '2026-11-01' });
  const u = upcomingRecurring(f.state, '2026-12-09', 10);
  assert.deepEqual(u.map((x) => x.date), ['2026-12-13']);
});

test('materializeRecurring builds tx data by type', () => {
  const f = fixture();
  const exp = rule(f);
  assert.deepEqual(materializeRecurring(exp, '2026-12-31'), {
    type: 'expense', amount: egp(100), accountId: 'acc1', categoryId: 'exp_utilities', note: 'فاتورة',
    date: '2026-12-31', recurringId: exp.id,
  });
  const tr = rule(f, { template: { type: 'transfer', amount: 5000, accountId: 'a', toAccountId: 'b', categoryId: 'ignored' } });
  const t = materializeRecurring(tr, '2026-12-01');
  assert.equal(t.toAccountId, 'b');
  assert.equal('categoryId' in t, false);
  assert.equal(t.note, 'قاعدة'); // falls back to the rule name
  const rp = rule(f, { template: { type: 'repay_out', amount: 100, accountId: 'a', debtId: 'd1' } });
  const p = materializeRecurring(rp, '2026-12-01');
  assert.equal(p.debtId, 'd1');
  assert.equal(p.recurringId, rp.id);
  const inc = rule(f, { template: { type: 'income', amount: 100, accountId: 'a', categoryId: 'inc_salary' } });
  assert.equal(materializeRecurring(inc, '2026-12-01').categoryId, 'inc_salary');
});

// --- multi-currency (SPEC 13.4) -------------------------------------------------------------------------

test('upcoming and pending carry the template currency and the base value at the occurrence date', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  const acc = f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(5000), openingDate: '2026-01-01' });
  const r = f.recurring({
    name: 'إيجار', template: { type: 'expense', amount: sar(1000), accountId: acc.id, categoryId: 'exp_housing' },
    frequency: 'monthly', interval: 1, startDate: '2026-11-15', nextDate: '2026-11-15',
  });
  const pending = pendingRecurring(f.state, '2026-12-09');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].currency, 'SAR');
  assert.equal(pending[0].amount, sar(1000));
  assert.equal(pending[0].amountBase, Math.round(sar(1000) * 14.2)); // 11/15 rate
  const up = upcomingRecurring(f.state, '2026-12-09', 30);
  assert.equal(up[0].date, '2026-12-15');
  assert.equal(up[0].currency, 'SAR');
  assert.equal(up[0].amount, sar(1000));
  assert.equal(up[0].amountBase, Math.round(sar(1000) * 14.33));
  assert.equal(r.template.amount, sar(1000));
});

test('materializeRecurring fills toAmount for a cross-currency transfer at the posting date', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  const from = f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(5000), openingDate: '2026-01-01' });
  const to = f.account({ type: 'bank', openingBalance: 0, openingDate: '2026-01-01' });
  const r = f.recurring({
    name: 'تحويل', template: { type: 'transfer', amount: sar(1000), accountId: from.id, toAccountId: to.id },
    frequency: 'monthly', interval: 1, startDate: '2026-11-15',
  });
  const tx = materializeRecurring(r, '2026-11-20', f.state);
  assert.equal(tx.toAmount, Math.round(sar(1000) * 14.2));
  assert.equal(materializeRecurring(r, '2026-12-20', f.state).toAmount, Math.round(sar(1000) * 14.33));
  // without state the old behaviour: no toAmount
  assert.equal('toAmount' in materializeRecurring(r, '2026-11-20'), false);
  // a template toAmount wins
  const fixed = { ...r, template: { ...r.template, toAmount: egp(14500) } };
  assert.equal(materializeRecurring(fixed, '2026-11-20', f.state).toAmount, egp(14500));
  // same currency: nothing is added
  const same = f.account({ type: 'bank', currency: 'SAR', openingBalance: 0, openingDate: '2026-01-01' });
  const r2 = { ...r, template: { ...r.template, toAccountId: same.id } };
  assert.equal('toAmount' in materializeRecurring(r2, '2026-11-20', f.state), false);
});

test('firstOccurrenceFrom: where a rule that fell behind continues when the missed occurrences are skipped', () => {
  const rule = { frequency: 'monthly', interval: 1, startDate: '2026-01-31', nextDate: '2026-01-31', active: true };
  assert.equal(firstOccurrenceFrom(rule, '2026-12-10'), '2026-12-31', 'keeps the anchor day');
  assert.equal(firstOccurrenceFrom(rule, '2026-12-31'), '2026-12-31', 'on the day itself');
  assert.equal(firstOccurrenceFrom(rule, '2025-06-01'), '2026-01-31', 'not started yet: its first date');
  assert.equal(firstOccurrenceFrom({ ...rule, frequency: 'weekly', startDate: '2026-12-01', nextDate: '2026-12-01' }, '2026-12-10'), '2026-12-15');
  assert.equal(firstOccurrenceFrom({ ...rule, startDate: 'x', nextDate: null }, '2026-12-10'), null);
});

test('a broken rule never throws: an unknown frequency or bad dates give null and []', () => {
  const broken = [
    { frequency: 'hourly', interval: 1, startDate: '2026-01-01', nextDate: '2026-01-01', active: true },
    { frequency: 'monthly', interval: 1, startDate: 'never', nextDate: 'never', active: true },
    { frequency: 'monthly', interval: 9000, startDate: '2026-01-01', nextDate: '2026-01-01', active: true },
  ];
  for (const rule of broken) {
    assert.doesNotThrow(() => nextOccurrence(rule.nextDate, rule));
    assert.doesNotThrow(() => dueOccurrences(rule, '2026-12-10'));
    assert.doesNotThrow(() => firstOccurrenceFrom(rule, '2026-12-10'));
    const due = dueOccurrences(rule, '2026-12-10');
    assert.ok(Array.isArray(due) && due.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), JSON.stringify(due));
  }
});
