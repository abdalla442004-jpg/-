import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { computeGoals, horizonFor } from '../../src/domain/goals.js';

test('horizonFor boundaries', () => {
  assert.equal(horizonFor(0), 'short');
  assert.equal(horizonFor(12), 'short');
  assert.equal(horizonFor(12.1), 'medium');
  assert.equal(horizonFor(36), 'medium');
  assert.equal(horizonFor(37), 'long');
});

test('empty state and archived goals are excluded', () => {
  const f = fixture();
  assert.deepEqual(computeGoals(f.state, f.today), []);
  f.goal({ name: 'x', targetAmount: 100, archived: true });
  assert.deepEqual(computeGoals(f.state, f.today), []);
});

test('current value sums linked accounts and holdings', () => {
  const f = fixture({ today: '2026-12-09' });
  const acc = f.account({ type: 'savings', openingBalance: egp(2000), openingDate: '2026-01-01' });
  f.account({ type: 'cash', openingBalance: egp(999), openingDate: '2026-01-01' });
  const h = f.holding({ assetClass: 'gold', price: egp(10), openingQuantity: 50, openingCost: egp(400), openingDate: '2026-01-01' });
  const g = f.goal({ name: 'سيارة', targetAmount: egp(10000), targetDate: '2027-12-09', createdAt: '2026-06-09T09:00:00.000Z' });
  acc.goalId = g.id;
  h.goalId = g.id;
  const [r] = computeGoals(f.state, f.today);
  assert.equal(r.current, egp(2500));
  assert.equal(r.remaining, egp(7500));
  assert.equal(r.progressPct, 25);
  assert.equal(r.linkedAccounts.length, 1);
  assert.equal(r.linkedAccounts[0].balance, egp(2000));
  assert.equal(r.linkedHoldings[0].value, egp(500));
  assert.equal(r.horizon, 'short');
  // 365 days / 30.4375 = 11.99 months
  assert.ok(r.monthsLeft > 11.9 && r.monthsLeft < 12);
});

test('horizon short when <= 12 months, monthlyRequired rounding', () => {
  const f = fixture({ today: '2026-12-09' });
  f.goal({ name: 'سفر', targetAmount: 100000, targetDate: '2027-06-09', createdAt: '2026-12-01T00:00:00Z' });
  const [r] = computeGoals(f.state, f.today);
  assert.equal(r.horizon, 'short');
  assert.equal(r.monthlyRequired, Math.round(100000 / r.monthsLeft));
  assert.equal(r.status, 'behind');
});

test('monthlyRequired uses at least one month when less than a month remains', () => {
  const f = fixture({ today: '2026-12-09' });
  f.goal({ targetAmount: 90000, targetDate: '2026-12-19', createdAt: '2026-12-01T00:00:00Z' });
  const [r] = computeGoals(f.state, f.today);
  assert.ok(r.monthsLeft < 1);
  assert.equal(r.monthlyRequired, 90000);
});

test('statuses: done, overdue, no_date, on_track, behind', () => {
  const f = fixture({ today: '2026-12-09' });
  const mk = (name, extra, bal) => {
    const g = f.goal({ name, priority: 1, createdAt: '2026-01-01T00:00:00Z', ...extra });
    f.account({ type: 'savings', openingBalance: bal, openingDate: '2026-01-01', goalId: g.id });
    return g;
  };
  mk('done', { targetAmount: egp(1000), targetDate: '2027-01-01' }, egp(1000));
  mk('overdue', { targetAmount: egp(1000), targetDate: '2026-12-08' }, egp(10));
  mk('nodate', { targetAmount: egp(1000) }, egp(10));
  mk('track', { targetAmount: egp(1000), targetDate: '2027-01-01' }, egp(950));
  mk('behind', { targetAmount: egp(1000), targetDate: '2027-01-01' }, egp(100));
  const byName = Object.fromEntries(computeGoals(f.state, f.today).map((r) => [r.goal.name, r]));
  assert.equal(byName.done.status, 'done');
  assert.equal(byName.done.monthlyRequired, 0);
  assert.equal(byName.overdue.status, 'overdue');
  assert.equal(byName.overdue.monthsLeft, 0);
  assert.equal(byName.nodate.status, 'no_date');
  assert.equal(byName.nodate.monthsLeft, null);
  assert.equal(byName.nodate.horizon, 'long');
  assert.equal(byName.nodate.monthlyRequired, null, 'no date: no monthly pace, not the whole remaining amount');
  assert.equal(byName.track.status, 'on_track');
  assert.equal(byName.behind.status, 'behind');
});

test('overdue goal that is already funded is done; target date today is not overdue', () => {
  const f = fixture({ today: '2026-12-09' });
  const g = f.goal({ targetAmount: 500, targetDate: '2026-12-09', createdAt: '2026-01-01T00:00:00Z' });
  f.account({ type: 'cash', openingBalance: 100, openingDate: '2026-01-01', goalId: g.id });
  assert.equal(computeGoals(f.state, f.today)[0].status, 'behind');
  f.account({ type: 'cash', openingBalance: 400, openingDate: '2026-01-01', goalId: g.id });
  assert.equal(computeGoals(f.state, f.today)[0].status, 'done');
});

test('a goal created today with a future date: nothing expected yet', () => {
  const f = fixture({ today: '2026-12-09' });
  f.goal({ targetAmount: 1000, targetDate: '2027-12-09', createdAt: '2026-12-09T08:00:00Z' });
  assert.equal(computeGoals(f.state, f.today)[0].status, 'on_track');
});

test('a goal created after midnight local time (still yesterday in UTC) is not behind on its first day (regression)', () => {
  const f = fixture({ today: '2026-12-09' });
  // 01:30 on 9 December in Cairo is 23:30 UTC on the 8th: one "elapsed" day of twelve made it behind with nothing saved
  f.goal({ targetAmount: egp(1000), targetDate: '2026-12-20', createdAt: '2026-12-08T23:30:00.000Z' });
  assert.equal(computeGoals(f.state, '2026-12-09')[0].status, 'on_track');
  // the pace still applies once real days pass
  assert.equal(computeGoals(f.state, '2026-12-12')[0].status, 'behind');
});

test('sorted by priority then target date, undated last', () => {
  const f = fixture({ today: '2026-12-09' });
  f.goal({ name: 'c', priority: 2, targetAmount: 1, targetDate: '2027-01-01' });
  f.goal({ name: 'b', priority: 1, targetAmount: 1 });
  f.goal({ name: 'a', priority: 1, targetAmount: 1, targetDate: '2028-01-01' });
  f.goal({ name: 'd', priority: 2, targetAmount: 1, targetDate: '2026-12-31' });
  assert.deepEqual(computeGoals(f.state, f.today).map((r) => r.goal.name), ['a', 'b', 'd', 'c']);
});

test('goal with zero target is done and does not divide by zero', () => {
  const f = fixture();
  f.goal({ targetAmount: 0 });
  const [r] = computeGoals(f.state, f.today);
  assert.equal(r.status, 'done');
  assert.equal(r.progressPct, 100);
});

// --- multi-currency (SPEC 13.4) -------------------------------------------------------------------------

test('goal in SAR: linked EGP and SAR accounts convert into the goal currency at asOf', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  const egpAcc = f.account({ type: 'savings', openingBalance: egp(14330), openingDate: '2026-01-01' });
  const sarAcc = f.account({ type: 'savings', currency: 'SAR', openingBalance: sar(500), openingDate: '2026-01-01' });
  const g = f.goal({ name: 'عمرة', currency: 'SAR', targetAmount: sar(3000) });
  egpAcc.goalId = g.id;
  sarAcc.goalId = g.id;
  const [r] = computeGoals(f.state, f.today);
  assert.equal(r.currency, 'SAR');
  assert.equal(r.current, sar(1500)); // 14,330 EGP / 14.33 = 1,000 SAR
  assert.equal(r.remaining, sar(1500));
  assert.equal(r.progressPct, 50);
  assert.equal(r.currentBase, Math.round(sar(1500) * 14.33));
  const egpRow = r.linkedAccounts.find((x) => x.account.id === egpAcc.id);
  assert.equal(egpRow.balance, egp(14330)); // native stays native
  assert.equal(egpRow.currency, 'EGP');
  assert.equal(egpRow.balanceInGoal, sar(1000));
});

test('EGP goal funded by a SAR account and a SAR holding', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  const acc = f.account({ type: 'savings', currency: 'SAR', openingBalance: sar(100), openingDate: '2026-01-01' });
  const h = f.holding({ assetClass: 'fund', currency: 'SAR', price: sar(10), openingQuantity: 10, openingCost: sar(100), openingDate: '2026-01-01' });
  const g = f.goal({ name: 'x', targetAmount: egp(10000) });
  acc.goalId = g.id;
  h.goalId = g.id;
  const [r] = computeGoals(f.state, f.today);
  assert.equal(r.currency, 'EGP');
  assert.equal(r.current, Math.round(sar(100) * 14.33) + Math.round(sar(100) * 14.33));
  assert.equal(r.linkedHoldings[0].value, sar(100));
  assert.equal(r.linkedHoldings[0].currency, 'SAR');
  assert.equal(r.linkedHoldings[0].valueInGoal, Math.round(sar(100) * 14.33));
  // an old date uses the old rate (stock rule: asOf decides)
  const [old] = computeGoals(f.state, '2026-10-15');
  assert.equal(old.linkedAccounts[0].balanceInGoal, Math.round(sar(100) * 14));
});
