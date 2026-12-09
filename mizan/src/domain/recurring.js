// Recurring transaction rules: occurrence math and materialization. Pure functions.
import {
  addDays, addMonths, daysInMonth, isValidISO, parseISO,
} from '../core/dates.js';

const SAFETY_LIMIT = 5000;

function stepOf(rule) {
  return Math.max(1, Math.floor(Number(rule.interval) || 1));
}

/**
 * Day of month that monthly/yearly occurrences keep: the day of the rule's current nextDate, so
 * moving nextDate moves the whole schedule. When nextDate is a month end clamped from a later start
 * day (start 31 -> Feb 28, Apr 30) the start day is kept (31 -> 28 -> 31).
 */
function anchorDay(dateISO, rule) {
  const start = parseISO(isValidISO(rule.startDate) ? rule.startDate : dateISO).getUTCDate();
  if (!isValidISO(rule.nextDate)) return start;
  const nd = parseISO(rule.nextDate);
  const day = nd.getUTCDate();
  const monthEnd = day === daysInMonth(nd.getUTCFullYear(), nd.getUTCMonth() + 1);
  return monthEnd && start > day ? start : day;
}

/** Next occurrence after dateISO. Monthly/yearly keep the anchor day (see anchorDay). */
export function nextOccurrence(dateISO, rule) {
  const n = stepOf(rule);
  if (rule.frequency === 'weekly') return addDays(dateISO, 7 * n);
  const anchor = anchorDay(dateISO, rule);
  if (rule.frequency === 'yearly') return addMonths(dateISO, 12 * n, anchor);
  return addMonths(dateISO, n, anchor);
}

function withinEnd(rule, date) {
  return !rule.endDate || date <= rule.endDate;
}

/** Occurrences from rule.nextDate up to asOf (inclusive), at most `max`. */
export function dueOccurrences(rule, asOf, max = 24) {
  if (!rule || rule.active === false) return [];
  const out = [];
  let d = rule.nextDate || rule.startDate;
  while (d && d <= asOf && withinEnd(rule, d) && out.length < max) {
    out.push(d);
    d = nextOccurrence(d, rule);
  }
  return out;
}

export function pendingRecurring(state, asOf) {
  const out = [];
  for (const rule of state.recurring || []) {
    for (const date of dueOccurrences(rule, asOf)) out.push({ rule, date });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Occurrences strictly after asOf and within `days` days after it. */
export function upcomingRecurring(state, asOf, days = 30) {
  const limit = addDays(asOf, days);
  const out = [];
  for (const rule of state.recurring || []) {
    if (rule.active === false) continue;
    let d = rule.nextDate || rule.startDate;
    for (let i = 0; d && d <= limit && withinEnd(rule, d) && i < SAFETY_LIMIT; i += 1) {
      if (d > asOf) out.push({ rule, date: d, amount: rule.template.amount });
      d = nextOccurrence(d, rule);
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Transaction data (for makeTransaction) for one occurrence of a rule. */
export function materializeRecurring(rule, date) {
  const t = rule.template;
  const tx = {
    type: t.type,
    amount: t.amount,
    accountId: t.accountId || null,
    note: t.note || rule.name || '',
    date,
    recurringId: rule.id,
  };
  if (t.type === 'transfer') tx.toAccountId = t.toAccountId || null;
  else if (t.type === 'repay_out') tx.debtId = t.debtId || null;
  else if (t.categoryId) tx.categoryId = t.categoryId;
  else if (t.type === 'income' || t.type === 'expense') tx.categoryId = null;
  return tx;
}
