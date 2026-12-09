'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { allocationFields, allocationView, linkedAllocations } = require('./license-allocation.repository.js');
const { closeAllocation, currentLicenseDate, historyEvent, lockPool, openStatuses } = require('./license-allocation-mutations.js');
const { invalidAllocation, readAllocationChange, readAllocationText, readCalendarDate, readId } = require('./license-allocation.validation.js');
const { eligibleRecipientIds, writeNotifications } = require('../notifications/notification.repository.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { preferBuhNameSql } = require('../organization/buh-name.js');
const { lockEmployeeAccount, suspendEmployeeAccount } = require('../user-access/access-write-guard.js');
const { assertExitClearanceReady } = require('../physical-assets/employee-asset-clearance.js');

function listFilters(query) {
  if (Object.keys(query).some(key => !['q', 'status', 'page', 'pageSize'].includes(key))) {
    throw invalidAllocation('Use supported Exit Queue filters.');
  }
  const { q = '', status, page: rawPage = '1', pageSize: rawPageSize = '15' } = query;
  if (typeof q !== 'string' || [...q].length > 255 || /[\x00-\x1f\x7f]/u.test(q)) {
    throw invalidAllocation('Enter up to 255 characters to search the Exit Queue.');
  }
  if (status !== undefined && !openStatuses.includes(status)) {
    throw invalidAllocation('Select a supported outstanding allocation status.');
  }
  const page = readId(rawPage, 'page');
  const pageSize = readId(rawPageSize, 'page size');
  if (pageSize > 100) throw invalidAllocation('Select a page size of 100 or fewer.');
  return { q: q.trim(), status, page, pageSize };
}

function outstanding(query, alias, status) {
  query.where(alias + '.pending_deallocation', true);
  return status === undefined ? query.whereIn(alias + '.status', openStatuses) : query.where(alias + '.status', status);
}

function queueEmployees(db, { q, status }, hideEmployeeCode) {
  const flags = outstanding(db('license_allocations as flagged'), 'flagged', status)
    .whereColumn('flagged.employee_id', 'e.id').select('flagged.id');
  const employees = db('employees as e').whereNotNull('e.exit_date').whereExists(flags);
  if (q) {
    const pattern = '%' + q.replace(/[!%_]/gu, '!$&') + '%';
    const columns = ['e.full_name', 'e.work_email'];
    if (!hideEmployeeCode) columns.push('e.employee_code');
    const employeeId = /^[1-9]\d{0,9}$/u.test(q) && Number(q) <= 4294967295 ? Number(q) : null;
    employees.where(match => {
      for (const column of columns) match.orWhereRaw("?? LIKE ? ESCAPE '!'", [column, pattern]);
      if (employeeId !== null) match.orWhere('e.id', employeeId);
    });
  }
  return employees;
}

async function readQueueSummary(db) {
  const totals = await outstanding(db('license_allocations as a'), 'a')
    .innerJoin('employees as e', 'e.id', 'a.employee_id').whereNotNull('e.exit_date')
    .countDistinct('a.employee_id as employeesAwaitingDeallocation')
    .count('a.id as outstandingLicenses')
    .select(
      db.raw("COUNT(CASE WHEN a.status = 'allocated' THEN 1 END) AS assignedLicenses"),
      db.raw("COUNT(CASE WHEN a.status = 'pending' THEN 1 END) AS pendingReservations"),
    ).first();
  return Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, Number(value)]));
}

async function readExitQueue(db, filters, hideEmployeeCode) {
  const employees = queueEmployees(db, filters, hideEmployeeCode);
  const summary = await readQueueSummary(db);
  const total = filters.q || filters.status !== undefined
    ? Number((await employees.clone().count('e.id as total').first()).total)
    : summary.employeesAwaitingDeallocation;
  const { pageSize } = filters;
  const page = Math.min(filters.page, Math.max(1, Math.ceil(total / pageSize)));
  // Revoke All always acts on every open assignment, regardless of the list filter.
  const totalOutstanding = outstanding(db('license_allocations as employee_open'), 'employee_open')
    .whereColumn('employee_open.employee_id', 'e.id').count('*').as('totalOutstandingCount');
  const fields = [
    totalOutstanding, 'e.id as employeeId', 'e.full_name as employeeName', 'e.work_email as emailAddress',
    'org_division.division_name as divisionName', 'org_department.department_name as departmentName',
    db.raw("DATE_FORMAT(e.exit_date, '%Y-%m-%d') AS exitDate"),
    db.raw(preferBuhNameSql('org_buh.id', `CASE WHEN code_owner.id IS NULL THEN org_buh.buh_code
      ELSE CONCAT('BUH ', org_buh.id) END`) + ' AS buhName'),
  ];
  if (!hideEmployeeCode) fields.push('e.employee_code as employeeCode');
  const rows = await employees
    .leftJoin('departments as org_department', 'org_department.id', 'e.department_id')
    .leftJoin('divisions as org_division', 'org_division.id', 'org_department.division_id')
    .leftJoin('buh_master as org_buh', 'org_buh.id', 'org_division.buh_id')
    .leftJoin('employees as code_owner', 'code_owner.employee_code', 'org_buh.buh_code')
    .select(fields).orderBy('e.exit_date', 'desc').orderBy('e.id', 'desc')
    .limit(pageSize).offset((page - 1) * pageSize);
  if (!rows.length) return { items: [], total, page, pageSize, summary };

  const allocations = await outstanding(linkedAllocations(db), 'a', filters.status)
    .whereIn('a.employee_id', rows.map(row => row.employeeId))
    .select(allocationFields(db)).orderBy('a.allocated_at', 'desc').orderBy('a.id', 'desc');
  const byEmployee = new Map();
  for (const allocation of allocations.map(allocationView)) {
    const items = byEmployee.get(allocation.employeeId) ?? [];
    items.push(allocation);
    byEmployee.set(allocation.employeeId, items);
  }
  return {
    items: rows.map(row => {
      const items = byEmployee.get(row.employeeId) ?? [];
      return { ...row, totalOutstandingCount: Number(row.totalOutstandingCount),
        outstandingCount: items.length, allocations: items };
    }),
    total, page, pageSize, summary,
  };
}

function employeeNotFound() {
  return new AuthError(404, 'LICENSE_EMPLOYEE_NOT_FOUND', 'The employee could not be found.');
}

function explicitExitRequired() {
  return new AuthError(409, 'LICENSE_EMPLOYEE_EXIT_REQUIRED', 'Record the employee exit before reclaiming these allocations.');
}

function exitInput(body, actorUserId) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['exitDate', 'remarks'].includes(key))) {
    throw invalidAllocation('Send the exit date and remarks.');
  }
  return {
    exitDate: readCalendarDate(body.exitDate, 'exit date'),
    remarks: readAllocationText(body.remarks, 'exit remarks', 400),
    actorUserId: readId(actorUserId, 'operator'),
  };
}

async function markExit(db, employeeId, { exitDate, remarks, actorUserId }, audit = {}) {
  const today = await currentLicenseDate(db);
  if (exitDate > today) throw invalidAllocation('Exit date cannot be in the future.');
  const account = await lockEmployeeAccount(db, employeeId, actorUserId);
  const employee = await db('employees').where({ id: employeeId }).first(
    'is_active as isActive', 'exited_by_user_id as exitedByUserId', 'exit_remarks',
    db.raw("DATE_FORMAT(exit_date, '%Y-%m-%d') AS exitDate"),
  ).forUpdate();
  if (!employee) throw employeeNotFound();
  if (employee.exitDate) {
    if (employee.exitDate !== exitDate || employee.exit_remarks !== remarks) {
      throw new AuthError(409, 'LICENSE_EMPLOYEE_ALREADY_EXITED', 'An exit has already been recorded for this employee.');
    }
    return { employeeId, exitDate, flaggedAllocations: 0 };
  }

  await assertExitClearanceReady(db, employeeId);
  await suspendEmployeeAccount(db, account, { actorUserId, employeeWasActive: Boolean(employee.isActive), reason: remarks,
    ipAddress: audit.ipAddress });
  await db('employees').where({ id: employeeId }).update({
    is_active: false, exit_date: exitDate, exit_remarks: remarks, exited_by_user_id: actorUserId,
  });
  const flaggedAllocations = await db('license_allocations')
    .where({ employee_id: employeeId }).whereIn('status', openStatuses).update({ pending_deallocation: true });
  if (flaggedAllocations > 0 && db.client?.config?.connection != null) {
    const recipientIds = await eligibleRecipientIds(db, {
      includeAdmins: true, includeManagers: true, permission: 'licenses.view',
    });
    await writeNotifications(db, {
      recipientIds, type: 'employee_exit_licenses', title: 'Employee exit has outstanding licenses',
      message: 'An employee exit has outstanding licenses requiring review in the License Exit Queue.',
      sourceModule: 'employees', sourceRecordId: employeeId,
      dedupeKey: 'employee_exit_licenses:employee:' + employeeId + ':exit:' + exitDate,
      target: 'exitQueue', payload: { employeeId: String(employeeId), outstandingCount: flaggedAllocations },
    });
  }
  if (db.client?.config?.connection != null) {
    await writeAuditEvent(db, {
      actorUserId, module: 'employees', action: 'employee_exited', recordId: employeeId,
      previousValues: { isActive: Boolean(employee.isActive), exitDate: null, exitRemarks: null, exitedByUserId: null },
      newValues: { isActive: false, exitDate, exitRemarks: remarks, exitedByUserId: actorUserId, flaggedAllocations },
      remarks, ipAddress: audit.ipAddress,
    });
  }
  return { employeeId, exitDate, flaggedAllocations };
}

async function reclaimExit(db, employeeId, { revocationDate, reason, actorUserId }, audit = {}) {
  const today = await currentLicenseDate(db);
  if (revocationDate > today) throw invalidAllocation('Revocation date cannot be in the future.');
  const employee = await db('employees').where({ id: employeeId }).first('exit_date');
  if (!employee) throw employeeNotFound();
  if (!employee.exit_date) throw explicitExitRequired();

  // Exit and flags commit together. Assignment and activation are blocked
  // for an explicitly exited employee, so newly appearing pools are impossible.
  const flagged = outstanding(db('license_allocations').where({ employee_id: employeeId }), 'license_allocations');
  const pools = await flagged.clone().distinct('license_pool_id').orderBy('license_pool_id');
  for (const { license_pool_id: id } of pools) await lockPool(db, id);
  if (!pools.length) return { reclaimedCount: 0 };
  const allocations = await flagged.whereIn('license_pool_id', pools.map(pool => pool.license_pool_id))
    .select('id', 'status', 'subscription_id').orderBy('license_pool_id').orderBy('id').forUpdate();

  const events = [];
  for (const { id, status } of allocations) {
    await closeAllocation(db, id, actorUserId, revocationDate, today);
    events.push(historyEvent(id, 'revoked', actorUserId, reason, { previousStatus: status, newStatus: 'revoked' }));
  }
  if (events.length) await db('license_allocation_history').insert(events);
  if (allocations.length && db.client?.config?.connection != null) {
    const subscriptionIds = [...new Set(allocations.map(row => Number(row.subscription_id)))];
    const subscriptions = await db('subscriptions').whereIn('id', subscriptionIds)
      .select('id', 'subscription_name as subscriptionName',
        'responsible_it_manager_user_id as responsibleManagerUserId', 'subscription_reference_id as reference');
    for (const subscription of subscriptions) {
      if (/^SMP-/u.test(subscription.reference ?? '')) continue; // SAMPLE actions never notify

      const closed = allocations.filter(row => Number(row.subscription_id) === Number(subscription.id));
      const recipientIds = await eligibleRecipientIds(db, {
        userIds: [actorUserId, subscription.responsibleManagerUserId].filter(value => value != null),
      });
      await writeNotifications(db, {
        recipientIds, type: 'license_revoked', title: 'Licenses revoked',
        message: closed.length + (closed.length === 1 ? ' license was' : ' licenses were') +
          ' reclaimed for ' + subscription.subscriptionName + ' through the License Exit Queue.',
        sourceModule: 'license_allocations', sourceRecordId: closed[0].id,
        dedupeKey: 'license_revoked:exit:' + employeeId + ':subscription:' + subscription.id + ':date:' + revocationDate,
        target: 'allocations', payload: { employeeId: String(employeeId), action: 'exit_revoke_all', count: closed.length },
      });
    }
    const statusCounts = Object.fromEntries(openStatuses.map(status => [status,
      allocations.filter(row => row.status === status).length]));
    await writeAuditEvent(db, {
      actorUserId, module: 'licenses', action: 'employee_exit_licenses_revoked', recordId: employeeId,
      previousValues: { outstandingCount: allocations.length, statusCounts },
      newValues: { revokedCount: allocations.length, revocationDate }, remarks: reason, ipAddress: audit.ipAddress,
    });
  }
  return { reclaimedCount: allocations.length };
}

async function exitOperation(work) {
  try {
    return await work();
  } catch (error) {
    if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error?.code)) {
      throw new AuthError(503, 'LICENSE_EXIT_UNAVAILABLE', 'The Exit Queue is unavailable.');
    }
    if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_SIGNAL_EXCEPTION'].includes(error?.code)) {
      throw new AuthError(409, 'LICENSE_EXIT_CONFLICT', 'The exit record or assignments changed. Reload and try again.');
    }
    throw error;
  }
}

function createLicenseExitService(database = getDatabase) {
  return {
    async list(query, { hideEmployeeCode = false } = {}) {
      const filters = listFilters(query);
      return exitOperation(() => database().transaction(
        db => readExitQueue(db, filters, hideEmployeeCode), { readOnly: true },
      ));
    },

    async markExited(value, body, actorUserId, audit = {}) {
      const id = readId(value, 'employee ID');
      const input = exitInput(body, actorUserId);
      return exitOperation(() => database().transaction(
        db => markExit(db, id, input, audit), { isolationLevel: 'read committed' },
      ));
    },

    async revokeAll(value, body, actorUserId, audit = {}) {
      const id = readId(value, 'employee ID');
      const input = readAllocationChange(body, actorUserId, 'revokeAll');
      return exitOperation(() => database().transaction(
        db => reclaimExit(db, id, input, audit), { isolationLevel: 'read committed' },
      ));
    },
  };
}

module.exports = { createLicenseExitService };
