'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { invalidAllocation } = require('./license-allocation.validation.js');

const openStatuses = ['pending', 'allocated'];
const relationPrefix = /^\[allocation:(from|to):([1-9][0-9]*)\]\n/u;

function notFound(code, subject) {
  return new AuthError(404, code, 'The ' + subject + ' could not be found.');
}

function ineligible() {
  return new AuthError(409, 'LICENSE_ALLOCATION_INELIGIBLE',
    'Select an active subscription, license pool, license type, and eligible employee.');
}

function closed() {
  return new AuthError(409, 'LICENSE_ALLOCATION_CLOSED', 'This allocation is no longer open for this action.');
}

function poolFull() {
  return new AuthError(409, 'LICENSE_POOL_FULL', 'No seat is available in this license pool.');
}

function duplicate() {
  return new AuthError(409, 'LICENSE_ALLOCATION_DUPLICATE', 'The employee already holds or reserves a matching license.');
}

async function lockPool(db, id) {
  const pool = await db('subscription_license_pools')
    .where({ id }).first('id', 'subscription_id', 'license_type_id', 'purchased_quantity', 'status').forUpdate();
  if (!pool) throw notFound('LICENSE_POOL_NOT_FOUND', 'license pool');
  return pool;
}

async function lockSource(db, id) {
  // Pool ownership is immutable. Take the pool lock before the allocation lock
  // so closing and reassigning share the lock order used by new assignments.
  const reference = await db('license_allocations').where({ id }).first('license_pool_id');
  if (!reference) throw notFound('LICENSE_ALLOCATION_NOT_FOUND', 'allocation');
  const pool = await lockPool(db, reference.license_pool_id);
  const source = await db('license_allocations').where({ id, license_pool_id: pool.id })
    .first('id', 'status', 'employee_id', 'seat_number', 'pending_deallocation',
      db.raw("DATE_FORMAT(allocated_at, '%Y-%m-%d') AS allocationDate"),
      db.raw("DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiryDate")).forUpdate();
  if (!source) throw notFound('LICENSE_ALLOCATION_NOT_FOUND', 'allocation');
  return { source, pool };
}

function elapsedCurrentTerm(db, parentColumn, today) {
  return db('subscription_terms as current_term').whereColumn('current_term.subscription_id', parentColumn)
    .whereRaw("TRIM(current_term.status) = 'current'").where('current_term.end_date', '<', today).select('current_term.id');
}

function readySubscription(db, subscriptionId, today) {
  return db('subscriptions as managed_subscription').where('managed_subscription.id', subscriptionId)
    .whereNotExists(elapsedCurrentTerm(db, 'managed_subscription.id', today)).first('managed_subscription.status').forShare();
}

async function eligibleAssignment(db, pool, employeeId, today) {
  const subscription = await readySubscription(db, pool.subscription_id, today);
  const type = await db('license_types').where({ id: pool.license_type_id }).first('status', 'is_exclusive').forShare();
  const employee = await db('employees').where({ id: employeeId }).first('is_active', 'exit_date').forShare();
  if (!employee) throw notFound('LICENSE_EMPLOYEE_NOT_FOUND', 'employee');
  if (!assignmentIsEligible(pool, subscription, type, employee)) throw ineligible();
  return Number(type.is_exclusive) === 1;
}

function assignmentIsEligible(pool, subscription, type, employee) {
  return pool.status === 'active' && subscription?.status === 'active' && type?.status === 'active' &&
    Number(employee?.is_active) === 1 && employee.exit_date == null;
}

async function validateAssignment(db, pool, employeeId, today) {
  const exclusive = await eligibleAssignment(db, pool, employeeId, today);
  const existing = await db('license_allocations').where(matches => {
    matches.where({ license_pool_id: pool.id, active_employee_id: employeeId });
    if (exclusive) matches.orWhere({ subscription_id: pool.subscription_id, exclusive_employee_id: employeeId });
  }).first('id');
  if (existing) throw duplicate();
  return exclusive;
}

async function firstFreeSeat(db, pool) {
  const capacity = Number(pool.purchased_quantity);
  if (capacity === 0) throw poolFull();

  // With the pool locked, the lowest free seat is either 1 or the first gap
  // after an occupied seat. Query the generated active-seat index.
  const [[row]] = await db.raw(`
    SELECT CASE WHEN NOT EXISTS (
      SELECT 1 FROM license_allocations WHERE license_pool_id = ? AND active_seat_number = 1
    ) THEN 1 ELSE (
      SELECT occupied_slot.active_seat_number + 1 FROM license_allocations AS occupied_slot
      LEFT JOIN license_allocations AS next_slot ON next_slot.license_pool_id = occupied_slot.license_pool_id
        AND next_slot.active_seat_number = occupied_slot.active_seat_number + 1
      WHERE occupied_slot.license_pool_id = ? AND occupied_slot.active_seat_number < ?
        AND next_slot.active_seat_number IS NULL
      ORDER BY occupied_slot.active_seat_number LIMIT 1
    ) END AS seatNumber
  `, [pool.id, pool.id, capacity]);
  if (row.seatNumber == null) throw poolFull();
  return Number(row.seatNumber);
}

async function currentLicenseDate(db) {
  const [[{ today }]] = await db.raw('SELECT CAST(UTC_DATE() AS CHAR) AS today');
  return today;
}

function checkAssignmentDates({ allocationDate, effectiveDate, expiryDate }, today) {
  if (allocationDate > today) throw invalidAllocation('Allocation date cannot be in the future.');
  if (effectiveDate < allocationDate) throw invalidAllocation('Effective date cannot precede allocation date.');
  if (expiryDate && (expiryDate < effectiveDate || expiryDate < today)) {
    throw invalidAllocation('Expiry date cannot precede the effective date or today.');
  }
}

async function insertAllocation(db, { pool, employeeId, seatNumber, exclusive, actorUserId, notes,
  allocationDate, effectiveDate, expiryDate, status, today }) {
  const [id] = await db('license_allocations').insert({
    license_pool_id: pool.id, subscription_id: pool.subscription_id, employee_id: employeeId,
    seat_number: seatNumber, is_exclusive: exclusive, status, notes,
    allocated_by_user_id: actorUserId, effective_date: effectiveDate, expiry_date: expiryDate,
    allocated_at: allocationDate === today ? db.raw('UTC_TIMESTAMP(3)') : allocationDate + ' 00:00:00.000',
  });
  return id;
}

async function closeAllocation(db, id, actorUserId, revocationDate, today) {
  if (revocationDate > today) throw invalidAllocation('Revocation date cannot be in the future.');
  // The date may match a past assignment day. Preserve the timestamp constraint
  // while rejecting a whole day earlier than the recorded allocation.
  const closedAt = revocationDate === today ? db.raw('UTC_TIMESTAMP(3)')
    : db.raw('GREATEST(allocated_at, CAST(? AS DATETIME(3)))', [revocationDate + ' 00:00:00.000']);
  const updated = await db('license_allocations').where({ id }).whereIn('status', openStatuses)
    .whereRaw('DATE(allocated_at) <= ?', [revocationDate]).update({
      status: 'revoked', pending_deallocation: false, revoked_by_user_id: actorUserId, revoked_at: closedAt,
    });
  if (updated !== 1) throw invalidAllocation('Revocation date cannot precede allocation date.');
}

function historyEvent(licenseAllocationId, eventType, actorUserId, remarks,
  { previousStatus = null, newStatus, relatedAllocationId = null }) {
  return {
    license_allocation_id: licenseAllocationId, event_type: eventType, actor_user_id: actorUserId, remarks,
    previous_status: previousStatus, new_status: newStatus, related_allocation_id: relatedAllocationId,
  };
}

function readHistoryRelation(event) {
  if (event.eventType !== 'reassigned') return event;
  if (event.relatedAllocationId != null) {
    return { ...event, reassignmentDirection: event.newStatus === 'revoked' ? 'to' : 'from' };
  }

  // Earlier events stored this relationship in the remarks. Read it without
  // changing the original event or inferring either of its statuses.
  const match = event.newStatus == null && relationPrefix.exec(event.remarks ?? '');
  if (!match) return event;
  return {
    ...event,
    remarks: event.remarks.slice(match[0].length),
    reassignmentDirection: match[1],
    relatedAllocationId: Number(match[2]),
  };
}

async function allocate(db, input) {
  const { poolId, employeeId, reason, actorUserId } = input;
  const today = await currentLicenseDate(db);
  const allocationDate = input.allocationDate ?? today;
  checkAssignmentDates({ ...input, allocationDate }, today);
  const status = input.effectiveDate > today ? 'pending' : 'allocated';
  const pool = await lockPool(db, poolId);
  const exclusive = await validateAssignment(db, pool, employeeId, today);
  const seatNumber = await firstFreeSeat(db, pool);
  const id = await insertAllocation(db, { ...input, pool, seatNumber, exclusive, allocationDate, status, today });
  await db('license_allocation_history').insert(
    historyEvent(id, status === 'pending' ? 'reserved' : 'allocated', actorUserId, reason, { newStatus: status }),
  );
  return id;
}

async function revoke(db, { id, reason, actorUserId, revocationDate }, onLocked) {
  const { source } = await lockSource(db, id);
  if (!openStatuses.includes(source.status)) throw closed();
  onLocked?.({ source: { ...source } });
  const today = await currentLicenseDate(db);
  await closeAllocation(db, id, actorUserId, revocationDate, today);
  await db('license_allocation_history').insert(
    historyEvent(id, 'revoked', actorUserId, reason, { previousStatus: source.status, newStatus: 'revoked' }),
  );
  return id;
}

async function reassign(db, input, onLocked) {
  const { id, employeeId, reason, actorUserId } = input;
  const { source, pool } = await lockSource(db, id);
  if (source.status !== 'allocated' || Boolean(source.pending_deallocation)) throw closed();
  if (Number(source.employee_id) === employeeId) throw duplicate();
  onLocked?.({ source: { ...source } });
  const today = await currentLicenseDate(db);
  const expiryDate = source.expiryDate ?? null;
  checkAssignmentDates({ ...input, allocationDate: today, expiryDate }, today);
  const status = input.effectiveDate > today ? 'pending' : 'allocated';
  const exclusive = await validateAssignment(db, pool, employeeId, today);

  await closeAllocation(db, id, actorUserId, today, today);
  const newId = await insertAllocation(db, {
    ...input, pool, seatNumber: source.seat_number, exclusive, allocationDate: today, expiryDate, status, today,
  });
  await db('license_allocation_history').insert([
    historyEvent(id, 'reassigned', actorUserId, reason, {
      previousStatus: source.status, newStatus: 'revoked', relatedAllocationId: newId,
    }),
    historyEvent(newId, 'reassigned', actorUserId, reason, { newStatus: status, relatedAllocationId: id }),
  ]);
  return newId;
}

module.exports = {
  allocate, revoke, reassign, readHistoryRelation, closeAllocation, historyEvent, lockPool,
  openStatuses, currentLicenseDate, assignmentIsEligible, elapsedCurrentTerm, readySubscription,
};
