'use strict';
const { officialOnly } = require('./financial-data-class.js');

const { fixtureMonth } = require('../../config/dashboard-finance-fixture.js');
const { AuthError } = require('../auth/auth.service.js');
const { hasDashboardFixturePrice } = require('./dashboard-fixture-finance.js');
const { calendarMonth, dayIndex } = require('./cost-calculation.service.js');
const { calculateCostAllocationPreview } = require('./cost-allocation-preview.service.js');
const { buildDailySeatUsage, buildDatedPoolStates } = require('./cost-allocation-seat-history.js');
const { dateColumn, demoCondition, periodRows, subscriptionScope } = require('./financial-read.service.js');
const { preferBuhNameSql } = require('../organization/buh-name.js');
const { loadUserAllocation } = require('../cost-allocation/subscription-user-allocation.js');

const revisionActions = ['seat_capacity_revised', 'price_and_capacity_revised', 'price_revised', 'financial_terms_revised'];

function isoDay(day) {
  return new Date(day * 86400000).toISOString().slice(0, 10);
}

async function readSubscription(db, subscriptionId) {
  const subscription = await subscriptionScope(db, { includeDomains: true }).where('s.id', subscriptionId)
    .leftJoin('cost_centers as cc', join => join.on('cc.id', 's.cost_center_id').andOn('cc.department_id', 's.department_id'))
    .first('s.id', 's.department_id as owningDepartmentId', 's.pricing_model as pricingModel', 'cc.id as costCenterId',
      'cc.cost_center_name as costCenterName', 'cc.cost_center_code as costCenterCode', db.raw('?? AS isDemo', [demoCondition(db)]));
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  return { ...subscription, isDemo: Boolean(Number(subscription.isDemo)) };
}

async function readDepartments(db, departmentIds) {
  if (!departmentIds.length) return new Map();
  const rows = await db('departments as d').whereIn('d.id', departmentIds)
    .leftJoin('divisions as v', 'v.id', 'd.division_id')
    .leftJoin('buh_master as b', 'b.id', 'v.buh_id')
    .select('d.id as departmentId', 'd.department_name as departmentName', 'v.id as divisionId', 'v.division_name as divisionName',
      'b.id as buhId',
      db.raw(preferBuhNameSql('b.id', "CASE WHEN EXISTS (SELECT 1 FROM employees AS code_owner WHERE LOCATE(code_owner.employee_code, b.buh_code) > 0) " +
        "THEN CONCAT('BUH ', b.id) ELSE b.buh_code END") + ' AS buhName'));
  return new Map(rows.map(row => [row.departmentId, row]));
}

// Allocation timestamps are UTC-valued DATETIME(3). Compare against literal UTC midnights and keep the indexed subscription filter.
function loadAllocations(db, subscriptionId, firstDate, exclusiveEndDate) {
  return db('license_allocations as a').where('a.subscription_id', subscriptionId)
    .where('a.allocated_at', '<', exclusiveEndDate + ' 00:00:00.000')
    .where(group => group.whereNull('a.revoked_at').orWhere('a.revoked_at', '>=', firstDate + ' 00:00:00.000'))
    .where(group => group.whereNull('a.expiry_date').orWhere('a.expiry_date', '>=', firstDate))
    .select('a.id', 'a.license_pool_id as poolId', 'a.seat_number as seatNumber', 'a.employee_id as employeeId', 'a.status as currentStatus',
      // A recorded holder (no employee) keeps the organization saved on the seat.
      'a.department_id as departmentId', 'a.department_name as departmentName', 'a.division_id as divisionId',
      'a.division_name as divisionName', 'a.buh_id as buhId', 'a.buh_name as buhName',
      dateColumn(db, 'a.allocated_at', 'allocatedDate'), dateColumn(db, 'a.effective_date', 'effectiveDate'),
      dateColumn(db, 'a.expiry_date', 'expiryDate'), dateColumn(db, 'a.revoked_at', 'revokedDate'));
}

// occurred_at is also a UTC-valued DATETIME(3); DATE_FORMAT preserves its stored calendar day.
function loadEvents(db, ids) {
  if (!ids.length) return [];
  return db('license_allocation_history as h').whereIn('h.license_allocation_id', ids)
    .select('h.license_allocation_id as allocationId', 'h.event_type as eventType', 'h.previous_status as previousStatus',
      'h.new_status as newStatus', dateColumn(db, 'h.occurred_at', 'occurredDate'))
    .orderBy('h.occurred_at').orderBy('h.id');
}

function loadMemberships(db, ids, firstDate, lastDate) {
  if (!ids.length) return [];
  return db('employee_organization_history as h').whereIn('h.employee_id', ids)
    .where('h.effective_from', '<=', lastDate)
    .where(group => group.whereNull('h.effective_to').orWhere('h.effective_to', '>', firstDate))
    .select('h.employee_id as employeeId', 'h.department_id as departmentId', 'h.department_name as departmentName',
      'h.division_id as divisionId', 'h.division_name as divisionName', 'h.buh_id as buhId',
      db.raw(preferBuhNameSql('h.buh_id', "CASE WHEN EXISTS (SELECT 1 FROM employees AS code_owner WHERE LOCATE(code_owner.employee_code, h.buh_label) > 0) " +
        "THEN CONCAT('BUH ', h.buh_id) ELSE h.buh_label END") + ' AS buhName'),
      dateColumn(db, 'h.effective_from', 'effectiveFrom'), dateColumn(db, 'h.effective_to', 'effectiveTo'));
}

function loadPools(db, subscriptionId) {
  return db('subscription_license_pools as p').innerJoin('license_types as lt', 'lt.id', 'p.license_type_id')
    .where('p.subscription_id', subscriptionId)
    .select('p.id as poolId', 'p.license_type_id as licenseTypeId', 'p.purchased_quantity as purchased',
      'p.status', 'lt.name as licenseType', dateColumn(db, 'p.created_at', 'createdDate'),
      dateColumn(db, 'p.updated_at', 'updatedDate'))
    .orderBy('p.id');
}

function auditValues(raw) {
  return typeof raw === 'string' ? JSON.parse(raw) : raw;
}

function loadPoolAudits(db, subscriptionId, poolIds) {
  return db('audit_logs as a').where(query => query
    .where({ 'a.module': 'subscriptions', 'a.action': 'opening_purchase_activated', 'a.record_id': subscriptionId })
    .orWhere(poolAudit => poolAudit.where('a.module', 'licenses').whereIn('a.record_id', poolIds)
      .whereIn('a.action', revisionActions)))
    .select('a.module', 'a.action', 'a.record_id as recordId', 'a.previous_values as previousValues',
      'a.new_values as newValues', dateColumn(db, 'a.occurred_at', 'recordedDate'))
    .orderBy('a.occurred_at', 'desc').orderBy('a.id', 'desc');
}

function loadRenewals(db, subscriptionId) {
  return db('subscription_renewals as r').innerJoin('subscription_terms as origin', 'origin.id', 'r.subscription_term_id')
    .where({ 'origin.subscription_id': subscriptionId, 'r.renewal_status': 'renewed' })
    .whereNotNull('r.completed_at').whereNotNull('r.successor_term_id')
    .select('r.subscription_term_id as priorTermId', 'r.successor_term_id as successorTermId',
      dateColumn(db, 'r.completed_at', 'recordedDate'));
}

function addCapacityChange(mutationsByPool, poolId, before, after, recordedDate, source) {
  if (!before?.effectiveTo || before.effectiveFrom > before.effectiveTo || before.effectiveTo >= after.effectiveFrom
      || before.quantity == null || after.quantity == null || Number(before.quantity) === Number(after.quantity)) return;
  const changes = mutationsByPool.get(poolId) ?? [];
  changes.push({
    before: Number(before.quantity), after: Number(after.quantity), effectiveFrom: after.effectiveFrom,
    previousFrom: before.effectiveFrom, previousTo: before.effectiveTo, recordedDate, source,
  });
  mutationsByPool.set(poolId, changes);
}

async function loadPoolEvidence(db, subscriptionId, pools, periods) {
  const poolIds = new Set(pools.map(pool => pool.poolId));
  const periodById = new Map(periods.map(period => [period.id, period]));
  const mutationsByPool = new Map();
  const periodLinks = new Map();
  if (!poolIds.size || !periods.length) return { mutationsByPool, periodLinks };
  const [events, approvals, renewals] = await Promise.all([
    loadPoolAudits(db, subscriptionId, [...poolIds]),
    db('approval_requests').where({ subscription_id: subscriptionId, request_type: 'subscription', status: 'approved' })
      .pluck('snapshot'),
    loadRenewals(db, subscriptionId),
  ]);

  function link(period, poolId) {
    if (!period || !poolIds.has(poolId)) return;
    const links = periodLinks.get(period.id) ?? new Set();
    links.add(poolId);
    periodLinks.set(period.id, links);
  }

  for (const event of events) {
    const next = auditValues(event.newValues);
    const prior = auditValues(event.previousValues);
    const poolId = Number(event.module === 'licenses' ? event.recordId : next?.licensePoolId);
    const nextPeriod = periodById.get(Number(next?.financialPeriodId));
    if (!nextPeriod || !poolIds.has(poolId) || nextPeriod.effectiveFrom !== next?.effectiveFrom ||
        nextPeriod.quantity == null || Number(nextPeriod.quantity) !== Number(next?.purchasedQuantity)) continue;
    link(nextPeriod, poolId);
    const priorPeriod = periodById.get(Number(prior?.financialPeriodId));
    if (priorPeriod && Number(prior.purchasedQuantity) === Number(priorPeriod.quantity)) {
      link(priorPeriod, poolId);
      addCapacityChange(mutationsByPool, poolId, priorPeriod, nextPeriod, event.recordedDate, 'capacity_revision');
    }
  }

  for (const raw of approvals) {
    const approval = auditValues(raw);
    const matchingPeriods = periods.filter(period => period.effectiveFrom === approval?.effectiveFrom
      && period.totalAmount === approval?.totalAmount && period.currency === approval?.currency
      && Number(period.quantity) === Number(approval?.purchasedQuantity));
    const pool = pools.find(row => row.licenseTypeId === Number(approval?.licenseTypeId));
    if (matchingPeriods.length === 1 && pool) link(matchingPeriods[0], pool.poolId);
  }

  for (const renewal of renewals) {
    // Renewal can change capacity only when there is a single active pool. Require
    // a unique pool already on record at completion before reconstructing capacity.
    const then = pools.filter(pool => pool.createdDate <= renewal.recordedDate);
    if (then.length !== 1 || then[0].status !== 'active') continue;
    const [pool] = then;
    const next = periods.filter(period => period.termId === renewal.successorTermId).at(-1);
    if (!next) continue;
    const prior = periods.find(period => period.termId === renewal.priorTermId
      && period.effectiveTo && period.effectiveTo < next.effectiveFrom);
    link(next, pool.poolId);
    link(prior, pool.poolId);
    addCapacityChange(mutationsByPool, pool.poolId, prior, next, renewal.recordedDate, 'renewal');
  }

  for (const changes of mutationsByPool.values()) {
    changes.sort((a, b) => b.recordedDate.localeCompare(a.recordedDate) || b.effectiveFrom.localeCompare(a.effectiveFrom));
  }
  return { mutationsByPool, periodLinks };
}

async function loadUsage(db, subscriptionId, month, asOf, periods, pools) {
  const window = calendarMonth(month);
  const asOfDay = dayIndex(asOf);
  const last = Math.min(window.last, asOfDay);
  const { mutationsByPool, periodLinks } = await loadPoolEvidence(db, subscriptionId, pools, periods);
  const poolStatesByDay = buildDatedPoolStates({ first: window.first, last, pools, mutationsByPool });
  const result = { hasLicensePools: pools.length > 0, poolStatesByDay, periodLinks };
  if (!pools.length || last < window.first) return result;
  const first = Math.max(window.first, Math.min(...pools.map(pool => dayIndex(pool.createdDate))));
  // A later pool cannot establish that earlier capacity was unused.
  if (last < first) return result;
  const firstDate = isoDay(first);
  const monthEnd = isoDay(last);
  const exclusiveEndDate = isoDay(last + 1);
  const allocations = await loadAllocations(db, subscriptionId, firstDate, exclusiveEndDate);
  const [events, memberships] = await Promise.all([
    loadEvents(db, allocations.map(item => item.id)),
    loadMemberships(db, [...new Set(allocations.map(item => item.employeeId).filter(id => id != null))], firstDate, monthEnd),
  ]);
  return { ...result, usageByDay: buildDailySeatUsage({ first, last, allocations, events, memberships, asOfDay }) };
}

// projectRemainingDays: for the month in progress, show the remaining days with today's seats (live preview only).
async function loadCostAllocationPreview(db, subscriptionId, month, rules, { projectRemainingDays = false } = {}) {
  const [subscription, periods, pools, current, recordedUsers, seatRecords] = await Promise.all([
    readSubscription(db, subscriptionId),
    periodRows(db, [subscriptionId]),
    loadPools(db, subscriptionId),
    db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first(),
    loadUserAllocation(db, subscriptionId),
    db('license_allocations').where('subscription_id', subscriptionId).count('* as n').first(),
  ]);
  const { asOf } = current;
  // Without a saved rule, a real subscription follows its assigned seats (Licenses > Allocations). Before any seat is
  // assigned, the users already recorded on the subscription are used; with neither, the owning department carries the
  // cost until the first seat is assigned. Demo and SAMPLE records keep their saved rules.
  const hasSeats = Number(seatRecords.n) > 0;
  const defaultBasis = subscription.isDemo ? null
    : hasSeats ? 'seats' : recordedUsers ? 'users' : subscription.owningDepartmentId != null ? 'owner'
      : pools.length ? 'seats' : null;
  const userAllocation = defaultBasis === 'users' ? recordedUsers : null;
  const departmentIds = new Set(rules.flatMap(rule => (rule.targets ?? []).map(target => target.departmentId)));
  if (subscription.owningDepartmentId != null) departmentIds.add(subscription.owningDepartmentId);
  for (const row of userAllocation?.departments ?? []) departmentIds.add(row.departmentId);
  const [organizations, seatHistory] = await Promise.all([
    readDepartments(db, [...departmentIds]),
    loadUsage(db, subscriptionId, month, asOf, periods, pools),
  ]);
  const fixture = subscription.isDemo && month === fixtureMonth && await hasDashboardFixturePrice(db, subscriptionId);
  const preview = calculateCostAllocationPreview({
    subscription: fixture ? { ...subscription, isDemo: false } : subscription,
    month, periods, rules, organizations, ...seatHistory, asOf, userAllocation, defaultBasis, projectRemainingDays,
  });
  const noFinancialPeriod = preview.issues.find(issue => issue.code === 'NO_FINANCIAL_PERIOD');
  if (noFinancialPeriod) {
    const lastDate = isoDay(calendarMonth(month).last);
    const term = await officialOnly(db('subscription_terms'), 'subscription_terms').where('subscription_id', subscriptionId)
      .where(query => query.whereNull('start_date').orWhere('start_date', '<=', lastDate))
      .where(query => query.whereNull('end_date').orWhere('end_date', '>=', month + '-01')).first('id');
    if (!term) {
      noFinancialPeriod.code = 'SUBSCRIPTION_TERM_REQUIRED';
      noFinancialPeriod.message = 'No saved subscription term covers this month.';
    }
  }
  return preview;
}

module.exports = { loadCostAllocationPreview, readDepartments };
