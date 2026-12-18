'use strict';
const { officialOnly } = require('../finance/financial-data-class.js');
const { entriesOf } = require('../cost-allocation/subscription-user-allocation.js');

const { demoCondition, subscriptionScope } = require('../finance/financial-read.service.js');
const { verifiedDashboardFixturePeriods } = require('../finance/dashboard-fixture-finance.js');
const { calculateLicenseSeatMetrics, readOperationalPoolMetrics } = require('../licenses/license-operational-metrics.js');
const { createOrganizationRepository } = require('../organization/organization.repository.js');
const { statuses } = require('../reports/reports.definition.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');
const { financialYearLabel, financialYearOf, financialYearStartMonth } = require('./it-dashboard-filters.js');
const { filterDashboardSubscriptions, organizationFields } = require('./it-dashboard-scope.js');

async function readItDashboardFilterOptions(db, { asOf, filters, mayReadSubscriptions, mayReadLicenses, mayReadExpenditure,
  hideEmployeeCodes = true }) {
  let buhs = [], divisions = [], departments = [], vendors = [];
  const calendarYears = new Set([Number(asOf.slice(0, 4))]);
  if (filters.calendarYear !== undefined) calendarYears.add(filters.calendarYear);
  if (mayReadSubscriptions || mayReadLicenses) {
    const directory = createOrganizationRepository(() => db);
    const options = { hideEmployeeBuhCodes: hideEmployeeCodes };
    const vendorOptions = db('vendors as v').select('v.id', 'v.vendor_name as name').orderBy('v.vendor_name').orderBy('v.id');
    if (!mayReadSubscriptions) {
      vendorOptions.whereExists(db('subscriptions as s')
        .join('subscription_license_pools as pool', 'pool.subscription_id', 's.id')
        .join('license_types as lt', 'lt.id', 'pool.license_type_id')
        .whereColumn('s.vendor_id', 'v.id').where({ 's.status': 'active', 'pool.status': 'active', 'lt.status': 'active' })
        .select(db.raw('1')));
    }
    const [buhRows, divisionRows, departmentRows, vendorRows] = await Promise.all([
      directory.listBuh(options), directory.listDivisions(options), directory.listDepartments(options), vendorOptions,
    ]);
    buhs = buhRows.map(row => ({ id: Number(row.id), name: row.displayLabel }));
    divisions = divisionRows.map(row => ({ id: Number(row.id), name: row.divisionName, buhId: row.buh ? Number(row.buh.id) : null }));
    departments = departmentRows.map(row => ({
      id: Number(row.id), name: row.departmentName, divisionId: row.division ? Number(row.division.id) : null,
      buhId: row.buh ? Number(row.buh.id) : null,
    }));
    vendors = vendorRows.map(row => ({ ...row, id: Number(row.id) }));
  }
  if (mayReadSubscriptions) {
    const invoices = await officialOnly(db('subscription_invoices'), 'subscription_invoices').whereNotNull('invoice_date')
      .distinct(db.raw('YEAR(invoice_date) AS year'));
    for (const { year } of invoices) calendarYears.add(Number(year));
  }
  if (mayReadExpenditure) {
    // Calendar options cover the available posting years for either dashboard data source.
    const postings = await db('subscription_cost_allocation_months').whereNotNull('posted_at')
      .whereRaw('CHAR_LENGTH(TRIM(approval_reference)) > 0').distinct(db.raw('YEAR(period_month) AS year'));
    for (const { year } of postings) calendarYears.add(Number(year));
    const billingYears = await db('vendor_billing_periods').where('effective_from', '<', db.raw('DATE_ADD(?, INTERVAL 1 DAY)', [asOf]))
      .distinct({ from: db.raw('YEAR(effective_from)'), through: db.raw('YEAR(LEAST(COALESCE(DATE(effective_to), ?), ?))', [asOf, asOf]) });
    for (const { from, through } of billingYears) {
      for (let year = Number(from); year <= Number(through); year++) calendarYears.add(year);
    }
  }
  // Each calendar year with data touches two April-March financial years; list those that have started.
  const currentFinancialYear = financialYearOf(asOf);
  const financialYears = new Set([currentFinancialYear, ...(filters.financialYear ? [filters.financialYear] : [])]);
  for (const year of calendarYears) {
    for (const label of [financialYearLabel(year - 1), financialYearLabel(year)]) if (label <= currentFinancialYear) financialYears.add(label);
  }
  return { calendarYears: [...calendarYears].sort((a, b) => b - a), financialYearStartMonth,
    financialYears: [...financialYears].sort().reverse(), buhs, divisions, departments, vendors, statuses };
}

function currentPortfolio(db, filters, asOf) {
  return filterDashboardSubscriptions(db, operationalSubscriptions(subscriptionScope(db)), filters, asOf);
}

async function readItDashboardPortfolio(db, filters, asOf) {
  return currentPortfolio(db, filters, asOf).select('s.id', 's.status');
}

async function hasGenuinePortfolioFinancialHistory(db, subscriptionIds, { from, to }, fixtureFinance = false) {
  if (!subscriptionIds.length) return false;
  // This check describes the current filtered portfolio, clipped to the selected calendar window.
  const row = await officialOnly(db('subscription_financial_history as f'), 'f')
    .join('subscription_terms as t', 't.id', 'f.subscription_term_id')
    .join('subscriptions as s', 's.id', 't.subscription_id')
    .whereIn('s.id', subscriptionIds)
    .where(group => {
      group.whereRaw('NOT ??', [demoCondition(db)]);
      if (fixtureFinance) group.orWhereIn('f.id', verifiedDashboardFixturePeriods(db).select('fp.id'));
    })
    .where('f.effective_from', '<=', to)
    .whereRaw('GREATEST(f.effective_from, COALESCE(t.start_date, ?), ?) <= ' +
      'LEAST(COALESCE(f.effective_to, ?), COALESCE(t.end_date, ?), ?)', [from, from, to, to, to])
    .first('f.id');
  return Boolean(row);
}

async function countActiveVendors(db, filters, asOf) {
  const query = db('vendors as v').where('v.status', 'active');
  if (filters.vendorId !== undefined) query.where('v.id', filters.vendorId);
  if (filters.status !== undefined || organizationFields.some(key => filters[key] !== undefined)) {
    query.whereExists(currentPortfolio(db, filters, asOf).whereColumn('s.vendor_id', 'v.id').select(db.raw('1')));
  }
  const { total } = await query.count('* as total').first();
  return Number(total);
}

function seatRollup(purchased, assigned, occupied) {
  const usage = calculateLicenseSeatMetrics(purchased, occupied);
  return {
    purchased: usage.totalPurchased, assigned, pending: occupied - assigned,
    available: usage.totalAvailable, unallocatedPercentage: usage.unallocatedPercentage,
    utilization: calculateLicenseSeatMetrics(purchased, assigned).utilizationPercentage,
  };
}

function summarizePoolRows(rows) {
  const totals = { purchased: 0, assigned: 0, occupied: 0 };
  for (const { purchasedSeats, assignedSeats, occupiedSeats } of rows) {
    totals.purchased += purchasedSeats;
    totals.assigned += assignedSeats;
    totals.occupied += occupiedSeats;
  }
  return seatRollup(totals.purchased, totals.assigned, totals.occupied);
}

// A subscription with no seat assigned in Licenses yet, but whose saved records name its users: those users are
// counted as using its seats (at most the purchased seats). A subscription recorded only for the whole organization
// ("Org / Org") has no named users, so it is shown as organization-wide and left out of the overall percentage.
function recordedSeatUse(internalNotes, seats) {
  if (seats.assigned > 0 || seats.pending > 0) return null;
  const entries = entriesOf(internalNotes);
  if (!entries.length) return null;
  const organization = value => String(value ?? '').trim().toLowerCase() === 'org';
  const people = entries.filter(entry => !(organization(entry.division) && organization(entry.department))).length;
  if (!people) return { recordNote: 'organization_wide', utilization: null };
  const inUse = Math.min(people, seats.purchased);
  return { recordNote: 'from_records', recordedUsers: people, assigned: inUse,
    available: seats.purchased - inUse,
    utilization: calculateLicenseSeatMetrics(seats.purchased, inUse).utilizationPercentage };
}

async function readItDashboardSeats(db, subscriptionIds) {
  const rows = await readOperationalPoolMetrics(db, { subscriptionIds });
  const bySubscription = new Map();
  for (const pool of rows) {
    const group = bySubscription.get(pool.subscriptionId) ?? { subscriptionName: pool.subscriptionName, rows: [] };
    group.rows.push(pool);
    bySubscription.set(pool.subscriptionId, group);
  }
  const unassigned = [...bySubscription].filter(([, group]) => group.rows.every(pool => !pool.assignedSeats)).map(([id]) => id);
  const notes = new Map(unassigned.length
    ? (await db('subscriptions').whereIn('id', unassigned).select('id', 'internal_notes as internalNotes'))
      .map(row => [Number(row.id), row.internalNotes])
    : []);
  const items = [...bySubscription].map(([subscriptionId, group]) => {
    const { unallocatedPercentage: _unallocated, ...seats } = summarizePoolRows(group.rows);
    return { subscriptionId, subscriptionName: group.subscriptionName, ...seats,
      ...recordedSeatUse(notes.get(Number(subscriptionId)), seats) };
  }).sort((a, b) => a.subscriptionName.localeCompare(b.subscriptionName) || a.subscriptionId - b.subscriptionId);
  // Overall: assigned seats plus recorded users; organization-wide subscriptions are not counted.
  const counted = items.filter(item => item.recordNote !== 'organization_wide');
  const totals = seatRollup(counted.reduce((sum, item) => sum + item.purchased, 0),
    counted.reduce((sum, item) => sum + item.assigned, 0),
    counted.reduce((sum, item) => sum + item.assigned + item.pending, 0));
  return { totals, items };
}

module.exports = {
  readItDashboardFilterOptions, readItDashboardPortfolio, hasGenuinePortfolioFinancialHistory, countActiveVendors, readItDashboardSeats,
};
