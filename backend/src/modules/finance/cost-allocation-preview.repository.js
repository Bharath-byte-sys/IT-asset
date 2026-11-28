'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { calendarMonth, dayIndex } = require('./cost-calculation.service.js');
const { calculateCostAllocationPreview } = require('./cost-allocation-preview.service.js');
const { buildDailySeatUsage } = require('./cost-allocation-seat-history.js');
const { dateColumn, demoCondition, periodRows, subscriptionScope } = require('./financial-read.service.js');

const seatMethods = new Set(['seat_based', 'license_based']);

async function readSubscription(db, subscriptionId) {
  const subscription = await subscriptionScope(db).where('s.id', subscriptionId)
    .leftJoin('cost_centers as cc', join => join.on('cc.id', 's.cost_center_id').andOn('cc.department_id', 's.department_id'))
    .first('s.id', 's.department_id as owningDepartmentId', 'cc.id as costCenterId',
      db.raw('?? AS isDemo', [demoCondition(db)]));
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
      db.raw("CASE WHEN EXISTS (SELECT 1 FROM employees AS code_owner WHERE LOCATE(code_owner.employee_code, b.buh_code) > 0) " +
        "THEN CONCAT('BUH ', b.id) ELSE b.buh_code END AS buhName"));
  return new Map(rows.map(row => [row.departmentId, row]));
}

// Allocation timestamps are UTC-valued DATETIME(3). Compare against literal UTC midnights and keep the indexed subscription filter.
function loadAllocations(db, subscriptionId, firstDate, exclusiveEndDate) {
  return db('license_allocations as a').where('a.subscription_id', subscriptionId)
    .where('a.allocated_at', '<', exclusiveEndDate + ' 00:00:00.000')
    .where(group => group.whereNull('a.revoked_at').orWhere('a.revoked_at', '>=', firstDate + ' 00:00:00.000'))
    .where(group => group.whereNull('a.expiry_date').orWhere('a.expiry_date', '>=', firstDate))
    .select('a.id', 'a.license_pool_id as poolId', 'a.seat_number as seatNumber', 'a.employee_id as employeeId',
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
      db.raw("CASE WHEN EXISTS (SELECT 1 FROM employees AS code_owner WHERE LOCATE(code_owner.employee_code, h.buh_label) > 0) " +
        "THEN CONCAT('BUH ', h.buh_id) ELSE h.buh_label END AS buhName"),
      dateColumn(db, 'h.effective_from', 'effectiveFrom'), dateColumn(db, 'h.effective_to', 'effectiveTo'));
}

async function loadUsage(db, subscriptionId, month, asOf) {
  const window = calendarMonth(month);
  const last = Math.min(window.last, dayIndex(asOf));
  if (last < window.first) return null;
  if (!await db('subscription_license_pools').where('subscription_id', subscriptionId).first('id')) return null;
  const firstDate = month + '-01';
  const monthEnd = new Date(last * 86400000).toISOString().slice(0, 10);
  const exclusiveEndDate = new Date((last + 1) * 86400000).toISOString().slice(0, 10);
  const allocations = await loadAllocations(db, subscriptionId, firstDate, exclusiveEndDate);
  const [events, memberships] = await Promise.all([
    loadEvents(db, allocations.map(item => item.id)),
    loadMemberships(db, [...new Set(allocations.map(item => item.employeeId))], firstDate, monthEnd),
  ]);
  return buildDailySeatUsage({ first: window.first, last, allocations, events, memberships });
}

async function loadCostAllocationPreview(db, subscriptionId, month, rules) {
  const [subscription, periods, current] = await Promise.all([
    readSubscription(db, subscriptionId),
    periodRows(db, [subscriptionId]),
    db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first(),
  ]);
  const { asOf } = current;
  const departmentIds = new Set(rules.flatMap(rule => (rule.targets ?? []).map(target => target.departmentId)));
  if (subscription.owningDepartmentId != null) departmentIds.add(subscription.owningDepartmentId);
  const [organizations, usageByDay] = await Promise.all([
    readDepartments(db, [...departmentIds]),
    rules.some(rule => seatMethods.has(rule.method)) ? loadUsage(db, subscriptionId, month, asOf) : null,
  ]);
  return calculateCostAllocationPreview({ subscription, month, periods, rules, organizations, usageByDay, asOf });
}

module.exports = { loadCostAllocationPreview, readDepartments };
