'use strict';

// Bulk allocation by department: the operator picks one license pool, one or more departments,
// and the employees in them. Every employee is saved with the same rules as a single allocation
// (pool lock, eligibility, duplicate and capacity checks, history, notification and audit),
// all in one transaction, so either every selected seat is saved or none is.

const { AuthError } = require('../auth/auth.service.js');
const { readAllocationText, readCalendarDate, readId } = require('./license-allocation.validation.js');

const maxEmployees = 500;
const maxDepartments = 100;

function invalid(message) {
  return new AuthError(400, 'INVALID_LICENSE_BULK_REQUEST', message);
}

// Only original employees: SAMPLE (SMP...) and test fixture records are never offered for allocation.
function originalEmployees(db) {
  return db('employees as e')
    .whereRaw("COALESCE(CAST(e.employee_code AS BINARY) NOT LIKE 'SMP%', TRUE)")
    .whereRaw("COALESCE(LOWER(e.work_email) NOT LIKE '%@sample.assetcentral.test' AND LOWER(e.work_email) NOT LIKE '%@example.invalid', TRUE)");
}

const eligibleEmployee = 'e.is_active = TRUE AND e.exit_date IS NULL';

function readIdList(value, label, limit) {
  const items = Array.isArray(value) ? value
    : typeof value === 'string' && value.trim() ? value.split(',') : null;
  if (!items || !items.length || items.length > limit) throw invalid('Select 1 to ' + limit + ' ' + label + 's.');
  const ids = items.map(item => readId(typeof item === 'string' ? item.trim() : item, label));
  if (new Set(ids).size !== ids.length) throw invalid('Select each ' + label + ' only once.');
  return ids;
}

function readFields(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
    throw invalid('Use the supported bulk allocation fields.');
  }
}

function readEmployeeQuery(query) {
  readFields(query, ['poolId', 'departmentIds']);
  return {
    poolId: query.poolId === undefined || query.poolId === '' ? null : readId(query.poolId, 'license pool'),
    departmentIds: readIdList(query.departmentIds, 'department', maxDepartments),
  };
}

function readEmployeeAllocation(body, actorUserId) {
  readFields(body, ['poolId', 'employeeIds', 'effectiveDate', 'expiryDate', 'reason', 'notes']);
  const effectiveDate = readCalendarDate(body.effectiveDate, 'effective date');
  const expiryDate = body.expiryDate == null || body.expiryDate === '' ? null : readCalendarDate(body.expiryDate, 'expiry date');
  if (expiryDate && expiryDate < effectiveDate) throw invalid('Expiry date cannot precede the effective date.');
  return {
    poolId: readId(body.poolId, 'license pool'),
    employeeIds: readIdList(body.employeeIds, 'employee', maxEmployees),
    effectiveDate, expiryDate,
    reason: readAllocationText(body.reason, 'a reason', 400),
    notes: readAllocationText(body.notes, 'notes', 500, true),
    actorUserId: readId(actorUserId, 'operator'),
  };
}

// Departments with the number of employees who can receive a seat. Archived departments are left out.
async function readBulkDepartments(db) {
  const rows = await db('departments as d')
    .leftJoin('divisions as v', 'v.id', 'd.division_id')
    .whereNull('d.archived_at')
    .leftJoin(originalEmployees(db).whereRaw(eligibleEmployee).select('e.department_id').count('* as total')
      .groupBy('e.department_id').as('staff'), 'staff.department_id', 'd.id')
    .select('d.id', 'd.department_name as name', 'd.status', 'v.division_name as divisionName',
      db.raw('COALESCE(staff.total, 0) AS employeeCount'))
    .orderBy('d.department_name').orderBy('d.id');
  return rows.map(row => ({ ...row, id: Number(row.id), employeeCount: Number(row.employeeCount) }));
}

// Employees of the chosen departments. With a pool, each one says whether it already holds a seat there.
async function readBulkEmployees(db, { poolId, departmentIds }) {
  let pool = null;
  if (poolId != null) {
    pool = await db('subscription_license_pools as p').join('license_types as lt', 'lt.id', 'p.license_type_id')
      .where('p.id', poolId).first('p.id', 'p.subscription_id as subscriptionId', 'lt.is_exclusive as exclusive');
    if (!pool) throw new AuthError(404, 'LICENSE_POOL_NOT_FOUND', 'The license pool could not be found.');
  }
  const rows = await originalEmployees(db)
    .leftJoin('departments as d', 'd.id', 'e.department_id')
    .leftJoin('divisions as v', 'v.id', 'd.division_id')
    .whereIn('e.department_id', departmentIds)
    .select('e.id', 'e.full_name as name', 'e.work_email as email', 'e.department_id as departmentId',
      'd.department_name as departmentName', 'v.division_name as divisionName',
      db.raw('CASE WHEN ' + eligibleEmployee + ' THEN TRUE ELSE FALSE END AS active'))
    .orderBy('d.department_name').orderBy('e.full_name').orderBy('e.id');
  const ids = rows.map(row => Number(row.id));
  let held = new Set();
  if (pool && ids.length) {
    const holders = await db('license_allocations').whereIn('employee_id', ids).where(match => {
      match.where('license_pool_id', pool.id).whereNotNull('active_employee_id');
      if (Number(pool.exclusive) === 1) match.orWhere(exclusive => exclusive.where('subscription_id', pool.subscriptionId)
        .whereNotNull('exclusive_employee_id'));
    }).pluck('employee_id');
    held = new Set(holders.map(Number));
  }
  return rows.map(({ active, ...row }) => {
    const id = Number(row.id);
    const status = !Number(active) ? 'inactive' : held.has(id) ? 'already_allocated' : 'eligible';
    return { ...row, id, departmentId: row.departmentId == null ? null : Number(row.departmentId), status,
      selectable: status === 'eligible' };
  });
}

// Before saving, explain which employees cannot take a seat instead of failing on the first one.
async function checkEmployeeSelection(db, input) {
  const employees = await originalEmployees(db).whereIn('e.id', input.employeeIds)
    .select('e.id', 'e.full_name as name', 'e.department_id as departmentId');
  if (employees.length !== input.employeeIds.length) {
    throw new AuthError(409, 'LICENSE_BULK_INVALID_SELECTION', 'One or more selected employees could not be found. Refresh and select again.');
  }
  const departmentIds = [...new Set(employees.map(row => row.departmentId).filter(id => id != null).map(Number))];
  const listed = departmentIds.length
    ? await readBulkEmployees(db, { poolId: input.poolId, departmentIds }) : [];
  const status = new Map(listed.map(row => [row.id, row.status]));
  const blocked = employees.filter(row => status.get(Number(row.id)) !== 'eligible');
  if (blocked.length) {
    const names = blocked.slice(0, 5).map(row => row.name).join(', ') + (blocked.length > 5 ? ' and ' + (blocked.length - 5) + ' more' : '');
    throw new AuthError(409, 'LICENSE_BULK_INVALID_SELECTION',
      'These employees are inactive or already hold this license: ' + names + '. Clear them and try again.');
  }
}

async function confirmEmployeeAllocation(tx, input, audit, { lockPool, occupiedSeats, allocateOne }) {
  // Lock the pool first, as a single allocation does, then count the free seats once.
  const pool = await lockPool(tx, input.poolId);
  const free = Number(pool.purchased_quantity) - await occupiedSeats(tx, pool.id);
  if (input.employeeIds.length > free) {
    throw new AuthError(409, 'LICENSE_POOL_FULL', 'Only ' + Math.max(0, free) + ' seat' + (free === 1 ? ' is' : 's are') +
      ' free in this license pool. Select fewer employees.');
  }
  await checkEmployeeSelection(tx, input);
  const items = [];
  for (const employeeId of input.employeeIds) {
    items.push(await allocateOne(tx, {
      poolId: input.poolId, employeeId, actorUserId: input.actorUserId, reason: input.reason,
      effectiveDate: input.effectiveDate, expiryDate: input.expiryDate, notes: input.notes, allocationDate: null,
    }, { ...audit, bulkAllocation: true }));
  }
  return items;
}

module.exports = {
  confirmEmployeeAllocation, readBulkDepartments, readBulkEmployees, readEmployeeAllocation, readEmployeeQuery,
};
