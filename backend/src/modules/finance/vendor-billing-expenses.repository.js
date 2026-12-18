'use strict';

const { calculateVendorBilling } = require('../vendors/vendor-billing.js');
const { calculateRecordedRecurringCosts, sumMoney } = require('./cost-calculation.service.js');
const { demoCondition } = require('./financial-read.service.js');
const { officialOnly } = require('./financial-data-class.js');

const subscriptionFilters = ['buhId', 'divisionId', 'departmentId', 'subscriptionId', 'productId', 'categoryId', 'status'];

function canReadDirectExpenses(filters) {
  return subscriptionFilters.every(key => filters[key] == null);
}

function billingPeriods(db, vendorId) {
  const query = db('vendor_billing_periods as b').join('vendors as v', 'v.id', 'b.vendor_id')
    .select('v.id as vendorId', 'v.vendor_name as vendorName', 'v.status as vendorStatus',
      'b.billing_cycle as billingCycle', 'b.currency', 'b.amount');
  if (vendorId != null) query.where('v.id', vendorId);
  return query;
}

function nullableDate(query, column, operator, date) {
  return query.where(period => period.whereNull(column).orWhere(column, operator, date));
}

async function subscriptionCoverage(db, vendorIds, { from, to, current }) {
  if (!vendorIds.length) return [];
  const query = db('subscriptions as s').join('subscription_terms as t', 't.subscription_id', 's.id')
    .join('subscription_financial_history as f', 'f.subscription_term_id', 't.id')
    .modify(officialOnly, 't').modify(officialOnly, 'f')
    .whereIn('s.vendor_id', vendorIds)
    .whereRaw('NOT ??', [demoCondition(db)])
    .whereNot('t.billing_cycle', 'one_time')
    .where('f.effective_from', '<=', to)
    .modify(nullableDate, 'f.effective_to', '>=', from)
    .modify(nullableDate, 't.start_date', '<=', to)
    .modify(nullableDate, 't.end_date', '>=', from)
    .select('s.vendor_id as vendorId', 't.billing_cycle as billingCycle', 'f.total_amount as totalAmount',
      'f.monthly_equivalent as monthlyEquivalent', 'f.billing_months as billingMonths', 'f.currency',
      'f.tax_amount as taxAmount', 'f.tax_percentage as taxPercentage', {
        starts: db.raw("DATE_FORMAT(GREATEST(f.effective_from, COALESCE(t.start_date, f.effective_from)), '%Y-%m-%d')"),
        ends: db.raw("DATE_FORMAT(LEAST(COALESCE(f.effective_to, '9999-12-31'), COALESCE(t.end_date, '9999-12-31')), '%Y-%m-%d')"),
      });
  if (current) query.where('s.status', 'active').whereRaw("TRIM(t.status) = 'current'");
  else query.whereNotIn('s.status', ['draft', 'pending_approval']);
  const periods = await query;
  return periods.filter(row => row.starts <= row.ends && /^[A-Z]{3}$/u.test(row.currency?.trim().toUpperCase() ?? '')
    && calculateRecordedRecurringCosts(row));
}

async function readCurrentVendorExpenses(db, asOf = db.raw('UTC_DATE()'), { vendorId } = {}) {
  const date = db.raw('LEAST(UTC_DATE(), DATE(?))', [asOf]);
  const cutoff = db.raw("LEAST(UTC_TIMESTAMP(6), TIMESTAMP(?, '23:59:59.999999'))", [date]);
  const bills = await billingPeriods(db, vendorId).where('v.status', 'active')
    .where('b.effective_from', '<=', cutoff).modify(nullableDate, 'b.effective_to', '>', cutoff);
  const coverage = await subscriptionCoverage(db, bills.map(row => row.vendorId), { from: date, to: date, current: true });
  const vendorIdsWithSubscriptions = new Set(coverage.map(row => row.vendorId));
  return bills.filter(({ vendorId }) => !vendorIdsWithSubscriptions.has(vendorId))
    .map(({ vendorId, billingCycle, currency, amount }) => ({
      vendorId, currency, ...calculateVendorBilling(billingCycle, amount),
    }));
}

function monthEnd(month) {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index, 0)).toISOString().slice(0, 10);
}

function nextMonth(month) {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index, 1)).toISOString().slice(0, 7);
}

const earlier = (left, right) => left < right ? left : right;
const later = (left, right) => left > right ? left : right;

async function readHistoricalVendorExpenses(db, filters, asOf, postedVendorMonths) {
  if (!canReadDirectExpenses(filters)) return [];
  const { now } = await db.select({ now: db.raw("DATE_FORMAT(UTC_TIMESTAMP(6), '%Y-%m-%d %H:%i:%s.%f')") }).first();
  const through = earlier(now, earlier(asOf, filters.to ?? asOf) + ' 23:59:59.999999');
  if (filters.from && filters.from > through.slice(0, 10)) return [];
  const query = billingPeriods(db, filters.vendorId).where('b.effective_from', '<=', through);
  if (filters.from) query.modify(nullableDate, 'b.effective_to', '>', filters.from + ' 00:00:00');
  const bills = await query.select({
    starts: db.raw("DATE_FORMAT(b.effective_from, '%Y-%m-%d %H:%i:%s.%f')"),
    ends: db.raw("DATE_FORMAT(b.effective_to, '%Y-%m-%d %H:%i:%s.%f')"),
  }).orderBy('b.effective_from', 'desc');
  if (!bills.length) return [];

  const vendorIds = [...new Set(bills.map(row => row.vendorId))];
  const firstBill = bills.at(-1).starts.slice(0, 10);
  const from = filters.from ? later(filters.from, firstBill) : firstBill;
  const to = through.slice(0, 10);
  const [coverage, postings] = await Promise.all([
    subscriptionCoverage(db, vendorIds, { from, to }),
    postedVendorMonths(vendorIds, from, to),
  ]);
  const competingPostings = new Set(postings.map(row => row.vendorId + ':' + row.month));
  const periodsByVendor = Map.groupBy(coverage, row => row.vendorId);
  const totals = new Map();

  // Use the rate at the end of each selected month or the current rate for the current month.
  for (const [vendorId, periods] of Map.groupBy(bills, row => row.vendorId)) {
    const competingPeriods = periodsByVendor.get(vendorId) ?? [];
    const firstMonth = later(periods.at(-1).starts.slice(0, 7), from.slice(0, 7));
    for (let month = firstMonth; month <= to.slice(0, 7); month = nextMonth(month)) {
      if (competingPostings.has(vendorId + ':' + month)) continue;
      const starts = later(month + '-01', from);
      const ends = earlier(monthEnd(month), to);
      const cutoff = earlier(through, ends + ' 23:59:59.999999');
      const bill = periods.find(row => row.starts <= cutoff && (row.ends == null || row.ends > cutoff));
      if (!bill || (month === now.slice(0, 7) && bill.vendorStatus !== 'active')) continue;
      if (competingPeriods.some(period => period.starts <= ends && period.ends >= starts)) continue;
      const { monthlyEquivalentCost } = calculateVendorBilling(bill.billingCycle, bill.amount);
      const key = vendorId + ':' + bill.currency;
      const total = totals.get(key) ?? { id: vendorId, name: bill.vendorName, currency: bill.currency, amounts: [] };
      total.amounts.push(monthlyEquivalentCost);
      totals.set(key, total);
    }
  }
  return [...totals.values()].sort((left, right) => left.id - right.id || left.currency.localeCompare(right.currency))
    .map(({ amounts, ...row }) => ({ ...row, amount: sumMoney(amounts) }));
}

function combineRecurringCosts(subscriptionCosts, vendorCosts) {
  const byCurrency = Map.groupBy([...subscriptionCosts, ...vendorCosts], row => row.currency);
  return [...byCurrency].sort(([left], [right]) => left.localeCompare(right)).map(([currency, rows]) => ({
    currency,
    monthlyEquivalentCost: sumMoney(rows.map(row => row.monthlyEquivalentCost)),
    annualizedRecurringCost: sumMoney(rows.map(row => row.annualizedRecurringCost)),
  }));
}

module.exports = { canReadDirectExpenses, combineRecurringCosts, readCurrentVendorExpenses, readHistoricalVendorExpenses };
