'use strict';

const { getDatabase } = require('../../config/database.js');
const { filterDashboardSubscriptions } = require('../dashboard/it-dashboard-scope.js');
const { subscriptionScope } = require('../finance/financial-read.service.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');
const { allocate, revoke, reassign, readHistoryRelation, currentLicenseDate, lockPool } = require('./license-allocation-mutations.js');
const { confirmEmployeeAllocation, readBulkDepartments, readBulkEmployees } = require('./license-bulk-employee-allocation.js');
const { confirmedBulkRows, readBulkPreview, readBulkSources } = require('./license-bulk-allocation-source.js');
const { readOperationalLicenseMetrics } = require('./license-operational-metrics.js');
const { eligibleRecipientIds, writeNotifications } = require('../notifications/notification.repository.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { holderNameSql, recordedHoldersEnabled } = require('./license-holder-schema.js');

const baseSearchColumns = [
  's.subscription_name', 'v.vendor_name', 'p.product_name', 'lt.name', 'e.full_name', 'e.work_email',
  'a.buh_name', 'a.division_name', 'a.department_name', 'actor_employee.full_name',
];
const searchColumns = () => recordedHoldersEnabled() ? [...baseSearchColumns, 'a.holder_label'] : baseSearchColumns;
// A seat belongs to an employee or, for users already recorded on the subscription, to a recorded holder.
function itemFields(db) {
  return [
    'a.id', 'pool.id as licensePoolId', 'a.seat_number as seatNumber',
    's.id as subscriptionId', 's.subscription_name as subscriptionName', 'v.vendor_name as vendorName',
    'p.product_name as productName', 'lt.name as licenseTypeName',
    'a.employee_id as employeeId', db.raw(holderNameSql() + ' AS employeeName'), 'e.work_email as emailAddress',
    ...(recordedHoldersEnabled() ? ['a.holder_label as holderLabel', 'a.source_entry_key as sourceEntryKey'] : []),
    'a.buh_name as buhName', 'a.division_name as divisionName', 'a.department_name as departmentName',
    'a.allocated_at as allocatedAt', 'a.revoked_at as revokedAt', 'a.status',
    'a.notes', 'a.pending_deallocation as pendingDeallocation',
  ];
}
const readSnapshot = { readOnly: true };

function linkedAllocations(db, { includeActor = true } = {}) {
  const allocations = db('license_allocations as a')
    .innerJoin('subscription_license_pools as pool', join =>
      join.on('pool.id', 'a.license_pool_id').andOn('pool.subscription_id', 'a.subscription_id'))
    .innerJoin('subscriptions as s', 's.id', 'pool.subscription_id')
    .innerJoin('vendors as v', 'v.id', 's.vendor_id')
    .innerJoin('products as p', join => join.on('p.id', 's.product_id').andOn('p.vendor_id', 's.vendor_id'))
    .innerJoin('license_types as lt', 'lt.id', 'pool.license_type_id')
    // Recorded holders have no employee record.
    [recordedHoldersEnabled() ? 'leftJoin' : 'innerJoin']('employees as e', 'e.id', 'a.employee_id');
  if (includeActor) allocations.leftJoin('users as actor', 'actor.id', 'a.allocated_by_user_id')
    .leftJoin('employees as actor_employee', 'actor_employee.id', 'actor.employee_id');
  return allocations;
}

function filterAllocations(query, { q, status, licenseTypeId, poolId }) {
  if (poolId !== undefined) query.where('a.license_pool_id', poolId);
  if (status !== undefined) query.where('a.status', status);
  if (licenseTypeId !== undefined) query.where('pool.license_type_id', licenseTypeId);
  if (q) {
    const pattern = '%' + q.replace(/[!%_]/g, '!$&') + '%';
    const numericId = /^[1-9][0-9]*$/u.test(q) && Number(q) <= 4294967295 ? Number(q) : null;
    query.where(matches => {
      for (const column of searchColumns()) matches.orWhereRaw("?? LIKE ? ESCAPE '!'", [column, pattern]);
      if (numericId !== null) matches.orWhere('a.id', numericId).orWhere('a.employee_id', numericId);
    });
  }
  if (poolId === undefined && !['revoked', 'expired'].includes(status)) operationalSubscriptions(query);
  return query;
}

async function readEmployeeLicenseAllocations(db, employeeId) {
  const rows = await linkedAllocations(db).where('a.employee_id', employeeId)
    .select('a.id', 'a.subscription_id as subscriptionId', 's.subscription_name as subscriptionName',
      'v.vendor_name as vendorName', 'p.product_name as productName', 'lt.name as licenseTypeName',
      'a.seat_number as seatNumber', 'a.status', 'a.allocated_at as allocatedAt', 'a.revoked_at as revokedAt',
      'a.pending_deallocation as pendingDeallocation',
      db.raw("DATE_FORMAT(a.effective_date, '%Y-%m-%d') AS effectiveDate"),
      db.raw("DATE_FORMAT(a.expiry_date, '%Y-%m-%d') AS expiryDate"))
    .orderBy('a.allocated_at', 'desc').orderBy('a.id', 'desc');
  const open = row => row.status === 'allocated' || row.status === 'pending';
  return { active: rows.filter(open).map(allocationView), history: rows.filter(row => !open(row)).map(allocationView) };
}

async function readAllocationHistory(db, id) {
  const events = await db('license_allocation_history as h')
    .leftJoin('users as actor', 'actor.id', 'h.actor_user_id')
    .leftJoin('employees as actor_employee', 'actor_employee.id', 'actor.employee_id')
    .where('h.license_allocation_id', id)
    .select('h.id', 'h.event_type as eventType', 'h.actor_user_id as actorUserId',
      'h.previous_status as previousStatus', 'h.new_status as newStatus', 'h.related_allocation_id as relatedAllocationId',
      db.raw("CASE WHEN h.actor_user_id IS NULL AND h.event_type IN ('allocated', 'reserved', 'revoked') " +
        "THEN 'Demo seed' ELSE actor_employee.full_name END AS actorName"),
      'h.remarks', 'h.occurred_at as occurredAt')
    .orderBy('h.occurred_at', 'desc').orderBy('h.id', 'desc');
  return events.map(readHistoryRelation);
}

function allocationFields(db) {
  return [
    ...itemFields(db),
    db.raw("CASE WHEN a.allocated_by_user_id IS NULL THEN 'Demo seed' ELSE actor_employee.full_name END AS allocatedBy"),
    db.raw("DATE_FORMAT(a.allocated_at, '%Y-%m-%d') AS allocationDate"),
    db.raw("DATE_FORMAT(a.effective_date, '%Y-%m-%d') AS effectiveDate"),
    db.raw("DATE_FORMAT(a.expiry_date, '%Y-%m-%d') AS expiryDate"),
  ];
}

function allocationView(row) {
  return Object.hasOwn(row, 'pendingDeallocation')
    ? { ...row, pendingDeallocation: Boolean(row.pendingDeallocation) }
    : row;
}

async function readAllocationDetail(db, id) {
  const row = await linkedAllocations(db).where('a.id', id).first(...allocationFields(db));
  if (!row) return undefined;
  return { ...allocationView(row), history: await readAllocationHistory(db, id) };
}

async function writeAllocationNotification(tx, kind, input, item) {
  // Query-compiler unit fixtures intentionally have no persisted relation data.
  // A real saved allocation always includes both fields from readAllocationDetail.
  if (item.subscriptionId == null || item.subscriptionName == null) return;
  const subscription = await tx('subscriptions').where('id', item.subscriptionId)
    .first('responsible_it_manager_user_id as responsibleManagerUserId', 'subscription_reference_id as reference');
  // SAMPLE (SMP-) license actions keep their allocation history but never notify anyone.
  if (/^SMP-/u.test(subscription?.reference ?? '')) return;
  const recipientIds = await eligibleRecipientIds(tx, {
    userIds: [input.actorUserId, subscription?.responsibleManagerUserId].filter(value => value != null),
  });
  const revoked = kind === 'revoke';
  await writeNotifications(tx, {
    recipientIds, type: revoked ? 'license_revoked' : 'license_allocated',
    title: revoked ? 'License revoked' : 'License allocation completed',
    message: 'A license ' + (revoked ? 'was revoked from' : 'was allocated for') + ' ' + item.subscriptionName + '.',
    sourceModule: 'license_allocations', sourceRecordId: item.id,
    dedupeKey: (revoked ? 'license_revoked:' : 'license_allocated:') + 'allocation:' + item.id,
    target: 'allocations', payload: { allocationId: String(item.id), action: kind },
  });
}

function allocationAuditValues(item, overrides = {}) {
  return {
    allocationId: Number(item.id), licensePoolId: item.licensePoolId == null ? null : Number(item.licensePoolId),
    subscriptionId: item.subscriptionId == null ? null : Number(item.subscriptionId),
    employeeId: item.employeeId == null ? null : Number(item.employeeId),
    seatNumber: item.seatNumber == null ? null : Number(item.seatNumber),
    status: item.status ?? null, pendingDeallocation: Boolean(item.pendingDeallocation),
    effectiveDate: item.effectiveDate ?? null, expiryDate: item.expiryDate ?? null,
    revokedAt: item.revokedAt ?? null, ...overrides,
  };
}

async function writeAllocationAudit(tx, kind, input, item, locked, audit = {}) {
  if (item.subscriptionId == null) return;
  if (kind === 'allocate') {
    await writeAuditEvent(tx, { actorUserId: input.actorUserId, module: 'licenses', action: 'license_allocated',
      recordId: item.id, previousValues: null, newValues: allocationAuditValues(item,
        audit.workbookSourceKey ? { workbookSourceKey: audit.workbookSourceKey } : {}), remarks: input.reason,
      ipAddress: audit.ipAddress });
    return;
  }
  const sourceItem = kind === 'reassign' ? await readAllocationDetail(tx, input.id) : item;
  const source = locked?.source;
  const previous = allocationAuditValues(sourceItem, {
    status: source?.status ?? null, pendingDeallocation: Boolean(source?.pending_deallocation), revokedAt: null,
  });
  const next = kind === 'reassign'
    ? { source: allocationAuditValues(sourceItem), successor: allocationAuditValues(item) }
    : allocationAuditValues(item);
  await writeAuditEvent(tx, { actorUserId: input.actorUserId, module: 'licenses',
    action: kind === 'reassign' ? 'license_reassigned' : 'license_revoked',
    recordId: kind === 'reassign' ? input.id : item.id, previousValues: previous, newValues: next, remarks: input.reason,
    ipAddress: audit.ipAddress });
}

async function writeAllocationChange(tx, operation, input, kind, audit = {}) {
  let locked;
  const id = await operation(tx, input, context => { locked = context; });
  const item = await readAllocationDetail(tx, id);
  if (!item) throw new Error('Saved allocation could not be read.');
  if (kind === 'reassign') {
    await writeAllocationNotification(tx, 'revoke', input, { ...item, id: input.id });
    await writeAllocationNotification(tx, 'allocate', input, item);
  } else {
    await writeAllocationNotification(tx, kind, input, item);
  }
  await writeAllocationAudit(tx, kind, input, item, locked, audit);
  return item;
}

const writeOptions = { isolationLevel: 'read committed' };

function createLicenseAllocationRepository(database = getDatabase) {
  return {
    list(filters) {
      return database().transaction(async db => {
        const matching = filterAllocations(linkedAllocations(db), filters);
        let summaryOptions;
        if (filters.portfolio) {
          const subscriptions = filterDashboardSubscriptions(db, subscriptionScope(db).select('s.id'),
            filters.portfolio, db.raw('UTC_DATE()'));
          matching.whereIn('s.id', subscriptions).where({ 'pool.status': 'active', 's.status': 'active', 'lt.status': 'active' })
            .whereNotNull('a.active_seat_number');
          summaryOptions = { subscriptionIds: subscriptions };
        }
        const { count } = await matching.clone().count('a.id as count').first();
        const total = Number(count);
        const { pageSize } = filters;
        const page = Math.min(filters.page, Math.max(1, Math.ceil(total / pageSize)));
        const pageIds = matching.select('a.id')
          .orderBy('a.allocated_at', 'desc').orderBy('a.id', 'desc')
          .limit(pageSize).offset((page - 1) * pageSize);
        const items = await linkedAllocations(db)
          .join(pageIds.as('allocation_page'), 'allocation_page.id', 'a.id')
          .select(...allocationFields(db))
          .orderBy('a.allocated_at', 'desc').orderBy('a.id', 'desc');
        const summary = await readOperationalLicenseMetrics(db, summaryOptions);
        const licenseTypes = await db('license_types').select('id', 'name').orderBy('name').orderBy('id');
        return { items: items.map(allocationView), total, page, pageSize, summary, licenseTypes };
      }, readSnapshot);
    },

    get(id) {
      return database().transaction(db => readAllocationDetail(db, id), readSnapshot);
    },

    allocate(input, audit) {
      return database().transaction(tx => writeAllocationChange(tx, allocate, input, 'allocate', audit), writeOptions);
    },

    revoke(input, audit) {
      return database().transaction(tx => writeAllocationChange(tx, revoke, input, 'revoke', audit), writeOptions);
    },

    reassign(input, audit) {
      return database().transaction(tx => writeAllocationChange(tx, reassign, input, 'reassign', audit), writeOptions);
    },

    bulkSources() {
      return database().transaction(readBulkSources, readSnapshot);
    },

    bulkPreview(input, options) {
      return database().transaction(tx => readBulkPreview(tx, input, options), readSnapshot);
    },

    bulkConfirm(input, audit) {
      return database().transaction(async tx => {
        const preview = await readBulkPreview(tx, input, { lock: true, hideEmployeeCodes: audit.hideEmployeeCodes });
        const chosen = confirmedBulkRows(preview, input);
        const effectiveDate = await currentLicenseDate(tx);
        const items = [];
        for (const { employeeId, sourceKey } of chosen) {
          items.push(await writeAllocationChange(tx, allocate, {
            poolId: input.poolId, employeeId: Number(employeeId), actorUserId: input.actorUserId,
            reason: input.reason, effectiveDate, expiryDate: null, notes: null,
          }, 'allocate', { ...audit, workbookSourceKey: sourceKey }));
        }
        return items;
      }, writeOptions);
    },

    bulkDepartments() {
      return database().transaction(readBulkDepartments, readSnapshot);
    },

    bulkEmployees(input) {
      return database().transaction(tx => readBulkEmployees(tx, input), readSnapshot);
    },

    bulkAllocateEmployees(input, audit) {
      return database().transaction(tx => confirmEmployeeAllocation(tx, input, audit, {
        lockPool,
        occupiedSeats: async (db, poolId) => Number((await db('license_allocations')
          .where('license_pool_id', poolId).whereNotNull('active_seat_number').count('* as seats').first()).seats),
        allocateOne: (db, item, itemAudit) => writeAllocationChange(db, allocate, item, 'allocate', itemAudit),
      }), writeOptions);
    },
  };
}

module.exports = { createLicenseAllocationRepository, linkedAllocations, allocationFields, allocationView, readEmployeeLicenseAllocations };
