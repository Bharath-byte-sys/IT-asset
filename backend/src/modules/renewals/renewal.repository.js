'use strict';
const { officialOnly } = require('../finance/financial-data-class.js');

const { createHash } = require('node:crypto');
const { filterDashboardSubscriptions } = require('../dashboard/it-dashboard-scope.js');
const { dayIndex, sumMoney } = require('../finance/cost-calculation.service.js');
const { dateColumn, demoWorkflowCondition, sampleCondition, subscriptionScope } = require('../finance/financial-read.service.js');
const { occupiedLicenseSeats } = require('../licenses/license-operational-metrics.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');

const currentTerm = "TRIM(t.status) = 'current'";
const terminal = new Set(['renewed', 'renewal_rejected', 'cancelled']);
const replaceable = new Set(['renewal_rejected', 'cancelled']);
const managedStatus = new Map([
  ['upcoming', 'upcoming'], ['review_required', 'review_required'], ['pending', 'review_required'],
  ['renewal_approved', 'renewal_approved'], ['approved', 'renewal_approved'], ['renewed', 'renewed'],
  ['renewal_rejected', 'renewal_rejected'], ['rejected', 'renewal_rejected'], ['declined', 'renewal_rejected'],
  ['cancelled', 'cancelled'], ['canceled', 'cancelled'], ['expired', 'expired'],
]);

function renewableSubscription(status) {
  return status === 'active' || status === 'expired';
}

// Replacement requests and approved cancellation need migration 20261211000001. Without it, the saved constraints
// allow one managed renewal per term, so neither action is offered.
async function renewalReplacementSupported(db) {
  const key = await db('information_schema.statistics').whereRaw('table_schema = DATABASE()')
    .where({ table_name: 'subscription_renewals', index_name: 'uq_sub_renewals_managed_term' }).first('expression as expression');
  return key?.expression?.includes('renewal_rejected') === true;
}

function renewalRevision(row) {
  return createHash('sha256').update(JSON.stringify([
    // Expiry changes eligibility, while an already submitted quote stays the same.
    Number(row.termId), renewableSubscription(row.subscriptionStatus) ? 'active' : row.subscriptionStatus,
    row.termStatus, row.renewalDate ?? null,
    row.renewalId == null ? null : Number(row.renewalId), row.savedRenewalStatus ?? null, row.renewalUpdatedAt ?? null,
    row.expectedRenewalCost ?? null, row.renewalCurrency ?? null, row.expectedSeats == null ? null : Number(row.expectedSeats),
    row.remarks ?? null, row.previousFinancialPeriodId ?? null, row.purchasedSeats ?? null,
  ])).digest('hex');
}

function poolCounts(db) {
  return db('subscription_license_pools as pool')
    .join('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin(occupiedLicenseSeats(db), 'occupied.license_pool_id', 'pool.id')
    .where({ 'pool.status': 'active', 'lt.status': 'active' })
    .select('pool.subscription_id').sum('pool.purchased_quantity as purchasedSeats')
    .sum('occupied.assigned as assignedSeats').sum('occupied.seats as occupiedSeats')
    .groupBy('pool.subscription_id').as('seats');
}

function latestRenewal(db) {
  return db('subscription_renewals as candidate').whereColumn('candidate.subscription_term_id', 't.id')
    .orderBy('candidate.workflow_version', 'desc').orderBy('candidate.id', 'desc').select('candidate.id').limit(1);
}

function latestPriorPeriod(db) {
  return officialOnly(db('subscription_financial_history as prior'), 'prior').whereColumn('prior.subscription_term_id', 't.id')
    .where('prior.effective_from', '<=', db.raw('UTC_DATE()'))
    .orderBy('prior.effective_from', 'desc').orderBy('prior.id', 'desc').select('prior.id').limit(1);
}

function renewalScope(db, includeDomains) {
  return operationalSubscriptions(subscriptionScope(db, { includeDomains }))
    .join('vendors as v', 'v.id', 's.vendor_id')
    .join('subscription_terms as t', 't.subscription_id', 's.id')
    .modify(query => officialOnly(query, 't'))
    .leftJoin('subscription_renewals as r', 'r.id', latestRenewal(db))
    .where(builder => builder.whereNotNull('r.id').orWhere(current => current.whereRaw(currentTerm)
      .whereNotIn('s.status', ['draft', 'pending_approval', 'archived'])
      .where(subscribed => subscribed.whereNotNull('t.renewal_date').orWhereNotNull('t.end_date')
        .orWhere('t.auto_renewal', true).orWhere('s.status', 'expired'))));
}

function scheduleFields(db, includeForecast = true) {
  return ['t.id as termId', 's.id as subscriptionId', 's.subscription_name as subscriptionName',
    's.status as subscriptionStatus', 'v.vendor_name as vendorName', 't.auto_renewal as autoRenewal',
    'r.renewal_status as savedRenewalStatus',
    ...(includeForecast ? ['r.expected_renewal_cost as expectedRenewalCost', 'r.renewal_currency as renewalCurrency'] : []),
    db.raw('?? AS isDemo', [demoWorkflowCondition(db)]),
    db.raw('?? AS isSample', [sampleCondition(db)]),
    db.raw(currentTerm + ' AS isCurrentTerm'), dateColumn(db, 't.end_date', 'endDate'),
    db.raw("DATE_FORMAT(COALESCE(r.renewal_date, t.renewal_date, t.end_date), '%Y-%m-%d') AS renewalDate")];
}

function renewalRows(db, includeDomains) {
  return renewalScope(db, includeDomains)
    .leftJoin('subscription_financial_history as f', 'f.id', latestPriorPeriod(db))
    .leftJoin(poolCounts(db), 'seats.subscription_id', 's.id')
    .leftJoin('users as manager', 'manager.id', 's.responsible_it_manager_user_id')
    .leftJoin('employees as manager_employee', 'manager_employee.id', 'manager.employee_id')
    .leftJoin('employees as owner', 'owner.id', 's.owner_employee_id')
    .select(...scheduleFields(db), 't.status as termStatus', 't.plan_name as planName', 't.billing_cycle as billingCycle',
      ...(includeDomains ? [db.raw("pc.category_name = 'Domain Registration' AS isDomain")] : []),
      't.renewal_notice_days as renewalNoticeDays', 't.maximum_allowed_users as maximumAllowedUsers',
      't.purchase_order_number as purchaseOrderNumber', 's.buh_id as buhId',
      's.division_id as divisionId', 's.department_id as departmentId',
      'v.id as vendorId', 'p.id as productId', 'p.product_name as productName',
      'r.id as renewalId', 'r.workflow_version as workflowVersion', 'r.expected_seats as expectedSeats',
      'r.remarks', 'r.decision_reason as decisionReason', 'r.approval_reference as approvalReference', 'r.successor_term_id as successorTermId',
      'r.reviewed_by as reviewedBy', 'r.decision_by as decidedBy', 'r.completed_by as completedBy',
      'f.id as previousFinancialPeriodId',
      'f.total_amount as previousCost', 'f.pricing_model as pricingModel', 'f.currency', 'f.quantity as previousQuantity',
      'seats.purchasedSeats', 'seats.assignedSeats', 'seats.occupiedSeats',
      db.raw('COALESCE(manager_employee.full_name, owner.full_name) AS renewalOwnerName'),
      dateColumn(db, 't.start_date', 'startDate'), dateColumn(db, 't.renewal_date', 'savedRenewalDate'),
      db.raw("DATE_FORMAT(r.updated_at, '%Y-%m-%d %H:%i:%s.%f') AS renewalUpdatedAt"),
      ...[['reviewed_at', 'reviewedAt'], ['decision_at', 'decidedAt'], ['completed_at', 'completedAt']].map(([column, alias]) =>
        db.raw("DATE_FORMAT(??, '%Y-%m-%dT%H:%i:%s.%fZ') AS ??", ['r.' + column, alias])));
}

async function renewalDate(db) {
  const row = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first();
  return row.asOf;
}

function renewalScheduleStatus(row, asOf) {
  const current = row.isCurrentTerm === true || Number(row.isCurrentTerm) === 1;
  const isDemo = Boolean(Number(row.isDemo));
  const expired = current && (row.subscriptionStatus === 'expired' || (row.endDate != null && row.endDate < asOf));
  const persisted = managedStatus.get(row.savedRenewalStatus?.trim().toLowerCase()) ?? null;
  const autoRenewal = Boolean(Number(row.autoRenewal));
  const renewalStatus = persisted && terminal.has(persisted) ? persisted : current && row.subscriptionStatus === 'cancelled'
    ? 'cancelled' : persisted ?? (expired ? 'expired' : 'upcoming');
  const daysUntilRenewal = row.renewalDate == null ? null : dayIndex(row.renewalDate) - dayIndex(asOf);
  return { current, autoRenewal, isDemo, expired, renewalStatus, daysUntilRenewal,
    renewalCurrency: row.renewalCurrency?.trim().toUpperCase() ?? null };
}

function describeRenewal(row, asOf, replacements = false) {
  const { isCurrentTerm, termStatus, savedRenewalStatus, renewalUpdatedAt: _updated, isDomain: domainCategory, savedRenewalDate, ...data } = row;
  const isDomain = Number(domainCategory) === 1;
  const schedule = renewalScheduleStatus(row, asOf);
  const { current, isDemo, expired, renewalStatus, daysUntilRenewal } = schedule;
  const purchasedSeats = row.purchasedSeats == null ? null : Number(row.purchasedSeats);
  const occupiedSeats = purchasedSeats == null ? null : Number(row.occupiedSeats ?? 0);
  const assignedSeats = purchasedSeats == null ? null : Number(row.assignedSeats ?? 0);
  const renewalNoticeDays = row.renewalNoticeDays == null ? null : Number(row.renewalNoticeDays);
  const reminderDue = current && !expired && !terminal.has(renewalStatus) && renewalNoticeDays != null
    && daysUntilRenewal != null && daysUntilRenewal >= 0 && daysUntilRenewal <= renewalNoticeDays;
  // Overdue is calculated from the saved renewal date. A term without one is never given an assumed date.
  const overdue = current && !terminal.has(renewalStatus) && savedRenewalDate != null && savedRenewalDate < asOf;
  const managed = Number(row.workflowVersion) === 1;
  const editable = current && !isDemo && renewableSubscription(row.subscriptionStatus) && row.billingCycle !== 'one_time'
    && row.renewalDate != null;
  const canReview = editable && (row.renewalId == null || (managed && renewalStatus === 'review_required'));
  const canRestart = editable && replacements && managed && replaceable.has(renewalStatus);
  return { ...data, ...schedule, isSample: Number(row.isSample) === 1, savedRenewalStatus, ...(isDomain && { isDomain }),
    currency: row.currency?.trim().toUpperCase() ?? null,
    purchasedSeats, assignedSeats, occupiedSeats, pendingSeats: purchasedSeats == null ? null : occupiedSeats - assignedSeats,
    expectedSeats: row.expectedSeats == null ? null : Number(row.expectedSeats),
    renewalNoticeDays, reminderDue, overdue, canReview, canRestart, canDecide: false, canComplete: false,
    canCancel: (canReview && renewalStatus === 'review_required')
      || (editable && replacements && managed && renewalStatus === 'renewal_approved'),
    revision: renewalRevision(row) };
}

function dueWithin(row, days) {
  return row.current && !row.expired && !terminal.has(row.renewalStatus) && row.renewalStatus !== 'expired'
    && row.daysUntilRenewal != null && row.daysUntilRenewal >= 0 && row.daysUntilRenewal <= days;
}

function isExpired(row) {
  return row.current && (row.expired || row.renewalStatus === 'expired');
}

function isAutoRenewing(row) {
  return row.current && row.autoRenewal && !terminal.has(row.renewalStatus);
}

function summarize(rows, forecastRows) {
  const expectations = new Map();
  for (const row of forecastRows) {
    if (!row.current || row.isDemo || isExpired(row) || terminal.has(row.renewalStatus)
        || row.expectedRenewalCost == null || row.renewalCurrency == null) continue;
    const values = expectations.get(row.renewalCurrency) ?? [];
    values.push(row.expectedRenewalCost);
    expectations.set(row.renewalCurrency, values);
  }
  return {
    ...Object.fromEntries([7, 15, 30, 60].map(days => ['dueWithin' + days, rows.filter(row => dueWithin(row, days)).length])),
    expired: rows.filter(isExpired).length,
    autoRenewal: rows.filter(isAutoRenewing).length,
    expectedByCurrency: [...expectations].sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, amounts]) => ({ currency, amount: sumMoney(amounts) })),
  };
}

function filterRenewalRows(db, query, filters, asOf) {
  if (filters.portfolio) {
    filterDashboardSubscriptions(db, query, filters, asOf);
    query.where('s.status', 'active').whereRaw(currentTerm)
      .where(builder => builder.whereNull('t.billing_cycle').orWhereNot('t.billing_cycle', 'one_time'))
      .whereRaw('COALESCE(r.renewal_date, t.renewal_date) >= ?', [asOf]);
  }
  for (const [key, column] of [['buhId', 's.buh_id'], ['divisionId', 's.division_id'], ['departmentId', 's.department_id'],
    ['vendorId', 's.vendor_id'], ['productId', 's.product_id'], ['status', 's.status']]) {
    if (filters.portfolio && key !== 'productId') continue;
    if (filters[key] != null) query.where(column, filters[key]);
  }
  for (const [key, operator] of [['from', '>='], ['to', '<=']]) {
    if (filters[key]) query.where(db.raw('COALESCE(r.renewal_date, t.renewal_date, t.end_date)'), operator, filters[key]);
  }
  if (filters.q) {
    const term = '%' + filters.q.replace(/[!%_]/gu, '!$&') + '%';
    query.where(group => {
      for (const field of ['s.subscription_name', 'v.vendor_name', 'p.product_name', 't.plan_name',
        'manager_employee.full_name', 'owner.full_name']) {
        group.orWhereRaw("?? LIKE ? ESCAPE '!'", [field, term]);
      }
    });
  }
  return query;
}

async function readRenewalCalendar(db, filters = {}, asOf, { scheduleOnly = false, includeDomains = false } = {}) {
  asOf ??= await renewalDate(db);
  const compact = scheduleOnly && !filters.q;
  const source = compact ? renewalScope(db, includeDomains).select(...scheduleFields(db, false)) : renewalRows(db, includeDomains);
  const raw = await filterRenewalRows(db, source, filters, asOf)
    .orderByRaw('COALESCE(r.renewal_date, t.renewal_date, t.end_date) IS NULL')
    .orderByRaw('COALESCE(r.renewal_date, t.renewal_date, t.end_date)').orderBy('t.id');
  const rows = raw.map(row => compact ? { ...row, ...renewalScheduleStatus(row, asOf) } : describeRenewal(row, asOf)).filter(row => {
    if (filters.portfolio && !dueWithin(row, Infinity)) return false;
    const matchesStatus = filters.renewalStatus == null || (filters.renewalStatus === 'expired'
      ? isExpired(row) : row.renewalStatus === filters.renewalStatus);
    return matchesStatus && (filters.autoRenewal == null || isAutoRenewing(row) === filters.autoRenewal);
  });
  const selected = filters.days ? rows.filter(row => dueWithin(row, filters.days)) : rows;
  const summary = scheduleOnly ? { dueWithin30: rows.filter(row => dueWithin(row, 30)).length } : summarize(rows, selected);
  return { asOf, rows: selected, summary };
}

async function readRenewalTerm(db, termId, asOf) {
  const row = await renewalRows(db, true).where('t.id', termId).first();
  return row && describeRenewal(row, asOf ?? await renewalDate(db), await renewalReplacementSupported(db));
}

// Finalized requests for the same term, newest first. Each keeps its own quote, decision and approval request.
async function readPreviousRenewals(db, row) {
  if (row.renewalId == null) return [];
  const rows = await db('subscription_renewals as r')
    .leftJoin('approval_requests as a', 'a.id', db('approval_requests as latest').whereColumn('latest.renewal_id', 'r.id')
      .max('latest.id'))
    .where({ 'r.subscription_term_id': row.termId, 'r.workflow_version': 1 }).where('r.id', '<', row.renewalId)
    .orderBy('r.id', 'desc')
    .select('r.id as renewalId', 'r.renewal_status as renewalStatus', 'r.expected_renewal_cost as expectedRenewalCost',
      'r.renewal_currency as renewalCurrency', 'r.expected_seats as expectedSeats', 'r.decision_reason as decisionReason',
      db.raw("DATE_FORMAT(r.decision_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS decidedAt"),
      'a.id as approvalRequestId', 'a.requester_user_id as requesterId');
  return rows;
}

module.exports = { readPreviousRenewals, readRenewalCalendar, readRenewalTerm, renewalDate, renewableSubscription };
