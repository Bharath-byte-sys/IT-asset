'use strict';
const { officialOn, officialOnly } = require('../finance/financial-data-class.js');

const { dateColumn, demoCondition, subscriptionScope } = require('../finance/financial-read.service.js');
const { occupiedLicenseSeats } = require('../licenses/license-operational-metrics.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');

const scopeIds = {
  buhId: 'b.id', divisionId: 'dv.id', departmentId: 'd.id',
  vendorId: 'v.id', productId: 'p.id', status: 's.status',
};
const identity = [
  's.id as subscriptionId', 's.subscription_name as subscriptionName',
  'v.id as vendorId', 'v.vendor_name as vendorName', 'p.id as productId', 'p.product_name as productName',
  's.status as subscriptionStatus',
];

function subscriptionRows(db, filters) {
  const query = operationalSubscriptions(subscriptionScope(db))
    .join('vendors as v', 'v.id', 's.vendor_id')
    .leftJoin('departments as d', 'd.id', 's.department_id')
    .leftJoin('divisions as dv', 'dv.id',
      db.raw('CASE WHEN s.department_id IS NOT NULL THEN d.division_id ELSE s.division_id END'))
    .leftJoin('buh_master as b', 'b.id',
      db.raw('CASE WHEN s.department_id IS NOT NULL OR s.division_id IS NOT NULL THEN dv.buh_id ELSE s.buh_id END'));
  for (const [key, column] of Object.entries(scopeIds)) {
    if (filters[key] != null) query.where(column, filters[key]);
  }
  if (filters.q) {
    const pattern = '%' + filters.q.replace(/[!%_]/gu, '!$&') + '%';
    const fields = ['s.subscription_name', 's.subscription_reference_id', 'v.vendor_name', 'p.product_name',
      'd.department_name', 'dv.division_name'];
    query.where(matches => {
      for (const field of fields) matches.orWhereRaw("?? LIKE ? ESCAPE '!'", [field, pattern]);
    });
  }
  return query;
}

function dateRange(query, column, { from, to }) {
  if (from) query.where(column, '>=', from);
  if (to) query.where(column, '<=', to);
  return query;
}

function subscriptionCapacity(db) {
  return db('subscription_license_pools as pool')
    .join('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin(occupiedLicenseSeats(db), 'occupied.license_pool_id', 'pool.id')
    .where({ 'pool.status': 'active', 'lt.status': 'active' })
    .select('pool.subscription_id')
    .sum({ purchased: 'pool.purchased_quantity', occupied: 'occupied.seats', assigned: 'occupied.assigned' })
    .groupBy('pool.subscription_id').as('capacity');
}

async function readMaster(db, filters) {
  const query = subscriptionRows(db, filters)
    .leftJoin('subscription_terms as t', join => join.on('t.subscription_id', 's.id')
      .andOn(db.raw("TRIM(t.status) = 'current'")))
    .leftJoin(subscriptionCapacity(db), 'capacity.subscription_id', 's.id')
    .select(...identity, 't.plan_name as planName', 't.billing_cycle as billingCycle',
      dateColumn(db, 't.start_date', 'startDate'), dateColumn(db, 't.renewal_date', 'renewalDate'),
      'capacity.purchased', 'capacity.occupied', 'capacity.assigned', db.raw('?? AS isDemo', [demoCondition(db)]));
  const rows = await dateRange(query, 't.start_date', filters).orderBy('s.subscription_name').orderBy('s.id');
  return rows.map(({ purchased, occupied, assigned, isDemo, ...row }) => ({
    ...row, isDemo: Boolean(Number(isDemo)),
    purchasedSeats: Number(purchased ?? 0), allocatedSeats: Number(assigned ?? 0),
    occupiedSeats: Number(occupied ?? 0),
    availableSeats: Number(purchased ?? 0) - Number(occupied ?? 0),
    pendingSeats: Number(occupied ?? 0) - Number(assigned ?? 0),
  }));
}

const contractFields = [
  ['billingCycle', 't.billing_cycle', 'Billing cycle'],
  ['billingMonths', 'f.billing_months', 'Billing duration'],
  ['pricingModel', 'f.pricing_model', 'Pricing model'],
  ['discount', 'f.discount_amount', 'Discount'],
  ['taxRate', 'f.tax_percentage', 'Tax rate'],
  ['autoRenewal', 't.auto_renewal', 'Auto-renewal'],
  ['noticeDays', 't.renewal_notice_days', 'Renewal notice days'],
  ['starts', 't.start_date', 'Service start'],
  ['ends', 't.end_date', 'Service end'],
  ['renews', 't.renewal_date', 'Renewal date'],
];
const contractDateFields = new Set(['starts', 'ends', 'renews']);
const currentReportFields = [
  ['revisedPrice', 'f.unit_price'], ['revisedQuantity', 'f.quantity'], ['revisedPlan', 't.plan_name'],
];

function contractColumns(db, prior = false) {
  return contractFields.map(([key, column]) => {
    const alias = (prior ? 'previous_' : 'recorded_') + key;
    const source = prior ? column.replace(/^f\./u, 'old.').replace(/^t\./u, 'oldTerm.') : column;
    return contractDateFields.has(key) ? dateColumn(db, source, alias) : db.ref(source).as(alias);
  });
}

function formattedContractChange(row, [key, , label]) {
  const before = row['previous_' + key];
  const after = row['recorded_' + key];
  if (before == null || after == null || before === after) return null;
  const render = value => key === 'autoRenewal' ? (Number(value) === 1 ? 'enabled' : 'disabled') : value;
  return label + ' (' + render(before) + ' to ' + render(after) + ')';
}

function changeView(row) {
  const hasPredecessor = row.previousId != null && Number(row.sameDateCount) === 1
    && Number(row.previousDateCount) === 1 && row.previousFrom < row.effectiveFrom
    && ((row.previousTo != null && row.previousTo < row.effectiveFrom)
      || (row.previousTo == null && row.previous_ends != null && row.previous_ends < row.effectiveFrom));
  const result = {
    subscriptionId: row.subscriptionId, subscriptionName: row.subscriptionName,
    vendorId: row.vendorId, vendorName: row.vendorName, productId: row.productId, productName: row.productName,
    subscriptionStatus: row.subscriptionStatus, financialPeriodId: row.financialPeriodId,
    changeType: row.previousId == null && Number(row.sameDateCount) === 1
      ? 'First recorded financial period' : 'Recorded financial period',
    previousPrice: hasPredecessor ? row.previousPrice : null, revisedPrice: row.revisedPrice,
    previousCurrency: hasPredecessor ? row.previousCurrency : null, currency: row.currency,
    previousQuantity: hasPredecessor ? row.previousQuantity : null, revisedQuantity: row.revisedQuantity,
    previousPlan: hasPredecessor ? row.previousPlan : null, revisedPlan: row.revisedPlan,
    contractChanges: null, effectiveFrom: row.effectiveFrom, changedBy: row.changedBy,
    reason: row.reason, isDemo: Boolean(Number(row.isDemo)),
  };
  if (!hasPredecessor) return result;

  const changeTypes = [];
  const compared = (before, after) => before != null && after != null && before !== after;
  if (compared(result.previousPrice, result.revisedPrice) || compared(result.previousCurrency, result.currency)) {
    changeTypes.push('Price');
  }
  if (compared(result.previousQuantity, result.revisedQuantity)) changeTypes.push('Quantity');
  if (compared(result.previousPlan, result.revisedPlan)) changeTypes.push('Plan');
  const contractChanges = contractFields.map(field => formattedContractChange(row, field)).filter(Boolean);
  if (contractChanges.length) {
    changeTypes.push('Contract');
    result.contractChanges = contractChanges.join(', ');
  }
  if (changeTypes.length) result.changeType = changeTypes.join(', ') + ' change';
  return result;
}

async function readChangeHistory(db, filters) {
  // Select the predecessor before filtering effective dates so a range does not erase earlier recorded history.
  const timeline = subscriptionRows(db, filters)
    .join('subscription_terms as t', join => officialOn(join.on('t.subscription_id', 's.id'), 't'))
    .join('subscription_financial_history as f', join => officialOn(join.on('f.subscription_term_id', 't.id'), 'f'))
    .leftJoin('users as actor', 'actor.id', 'f.changed_by')
    .leftJoin('employees as person', 'person.id', 'actor.employee_id')
    .select(...identity, 'f.id as financialPeriodId', 'f.currency', 'f.change_reason as reason', 'person.full_name as changedBy',
      dateColumn(db, 'f.effective_from', 'effectiveFrom'), ...currentReportFields.map(([name, col]) => db.ref(col).as(name)),
      ...contractColumns(db), db.raw('?? AS isDemo', [demoCondition(db)]),
      db.raw('LAG(f.id) OVER (PARTITION BY s.id ORDER BY f.effective_from, f.id) AS previousId'),
      db.raw('COUNT(*) OVER (PARTITION BY s.id, f.effective_from) AS sameDateCount'));
  const previousDateCount = officialOnly(db('subscription_financial_history as same'), 'same')
    .join('subscription_terms as matchingTerm', 'matchingTerm.id', 'same.subscription_term_id')
    .whereColumn('matchingTerm.subscription_id', 'period.subscriptionId')
    .whereColumn('same.effective_from', 'old.effective_from')
    .count('*').as('previousDateCount');
  const query = db.from(timeline.as('period'))
    .leftJoin('subscription_financial_history as old', 'old.id', 'period.previousId')
    .leftJoin('subscription_terms as oldTerm', 'oldTerm.id', 'old.subscription_term_id')
    .select('period.*', 'old.unit_price as previousPrice', 'old.currency as previousCurrency',
      'old.quantity as previousQuantity', 'oldTerm.plan_name as previousPlan',
      dateColumn(db, 'old.effective_from', 'previousFrom'), dateColumn(db, 'old.effective_to', 'previousTo'),
      ...contractColumns(db, true), previousDateCount);
  const rows = await dateRange(query, 'period.effectiveFrom', filters)
    .orderBy('period.effectiveFrom', 'desc').orderBy('period.financialPeriodId', 'desc');
  return rows.map(changeView);
}

async function readSubscriptionReport(db, type, filters = {}) {
  const { asOf } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first();
  if (type === 'subscription-master') return { rows: await readMaster(db, filters), asOf };
  if (type === 'subscription-change-history') return { rows: await readChangeHistory(db, filters), asOf };
  throw new TypeError('Unsupported subscription report.');
}

module.exports = { readSubscriptionReport };
