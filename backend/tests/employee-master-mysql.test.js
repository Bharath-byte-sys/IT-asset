'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createCostAllocationService } = require('../src/modules/cost-allocation/cost-allocation.service.js');
const { createOrganizationRepository } = require('../src/modules/organization/organization.repository.js');
const { createOrganizationService } = require('../src/modules/organization/organization.service.js');
const { readEmployeeCreate, readEmployeeEdit } = require('../src/modules/organization/organization.validation.js');
const { allocate } = require('../src/modules/licenses/license-allocation-mutations.js');
const { createLicenseExitService } = require('../src/modules/licenses/license-exit.service.js');
const { readOperationalLicenseMetrics } = require('../src/modules/licenses/license-operational-metrics.js');
const { draftRevision, packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');
const { createSubscriptionPurchaseService } = require('../src/modules/subscriptions/subscription-purchase.service.js');
const { subscriptionRevisionFields } = require('../src/modules/subscriptions/subscription.repository.js');
const migration = require('../database/migrations/20261127100001_complete_employee_master.cjs');

const baseline = '2026-11-27';

async function migrateFixture(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  const migrationSource = {
    getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
    getMigrationName: file => file,
    // The old staging retirement migration only permits the named main database.
    getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
  };
  await db.migrate.latest({ migrationSource });
}

async function setClock(trx, day) {
  await trx.raw('SET timestamp = ?', [Date.parse(day + 'T13:00:00.000Z') / 1000]);
  const [[{ actual }]] = await trx.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS actual");
  assert.equal(actual, day);
}

async function seedOrganization(trx) {
  const [buh1] = await trx('buh_master').insert({ buh_code: 'Employee Fixture BUH A' });
  const [buh2] = await trx('buh_master').insert({ buh_code: 'Employee Fixture BUH B' });
  const [division1] = await trx('divisions').insert({ division_name: 'Design A', buh_id: buh1 });
  const [division2] = await trx('divisions').insert({ division_name: 'Design B', buh_id: buh1 });
  const [division3] = await trx('divisions').insert({ division_name: 'Operations', buh_id: buh2 });
  async function department(department_name, division_id, status = 'active') {
    const [id] = await trx('departments').insert({ department_name, division_id, status });
    return { buhId: division_id === division3 ? buh2 : buh1, divisionId: division_id, departmentId: id };
  }
  return {
    initial: await department('Project Alpha', division1),
    nextDepartment: await department('Project Beta', division1),
    nextDivision: await department('Project Gamma', division2),
    nextBuh: await department('Line Operations', division3),
    inactive: await department('Former Department', division1, 'inactive'),
  };
}

async function seedPurchase(trx, ownerId, actorId) {
  const [vendor] = await trx('vendors').insert({ vendor_name: 'Employee Fixture Vendor' });
  const [category] = await trx('product_categories').insert({ category_name: 'Employee Fixture Software' });
  const [product] = await trx('products').insert({ vendor_id: vendor, category_id: category, product_name: 'Employee Fixture Product' });
  const [licenseTypeId] = await trx('license_types').insert({ code: 'EMPLOYEE-FIXTURE', name: 'Test Seat', is_exclusive: false });
  const [subscriptionId] = await trx('subscriptions').insert({
    subscription_name: 'Employee Fixture Shared License', vendor_id: vendor, product_id: product,
    owner_employee_id: ownerId, responsible_it_manager_user_id: actorId,
    internal_notes: packDraftNotes({ scopeType: 'organization', sourceCost: null }),
  });
  await trx('subscription_terms').insert({ subscription_id: subscriptionId, billing_cycle: 'monthly',
    start_date: baseline, billing_start_date: baseline });
  const saved = await trx('subscriptions as s').where('s.id', subscriptionId).first(...subscriptionRevisionFields);
  const purchase = await createSubscriptionPurchaseService(() => trx).activate(subscriptionId, {
    revision: draftRevision({ ...saved, billingCycle: 'monthly' }), planName: 'Employee Fixture Plan', licenseTypeId,
    purchasedQuantity: 2, currency: 'USD', billingCycle: 'monthly', effectiveFrom: baseline, renewalDate: '2026-12-27',
    unitPrice: '300.00', reason: 'Isolated fixture purchase', verified: true,
  }, actorId);
  return { subscriptionId, poolId: purchase.poolId };
}

test('Employee Master preserves organization and license history across real MySQL lifecycle operations', {
  skip: process.env.EMPLOYEE_MASTER_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: _schema, ...connection } = config.connection;
  const schema = 'employee_master_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  let db;
  let created = false;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    const [[{ selected }]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(selected, schema);
    await migrateFixture(db);
    await migration.up(db);
    await migration.down(db);
    await migration.up(db);

    await db.transaction(async trx => {
      try {
        await setClock(trx, baseline);
        const { initial, nextDepartment, nextDivision, nextBuh, inactive } = await seedOrganization(trx);
        const [managerId] = await trx('employees').insert({
          employee_code: 'MGR-FIXTURE', full_name: 'Fixture Manager', work_email: 'employee-fixture-manager@example.invalid',
          department_id: initial.departmentId,
        });
        const [role] = await trx('roles').insert({ code: 'it_manager', name: 'Employee Fixture Manager' });
        const [viewPermissionId] = await trx('permissions').insert({ code: 'subscriptions.view' });
        await trx('role_permissions').insert({ role_id: role, permission_id: viewPermissionId });
        const [actorId] = await trx('users').insert({ employee_id: managerId, role_id: role, status: 'active', password_hash: 'disabled-fixture' });
        await trx('app_settings').insert({ setting_key: 'purchase_approval',
          setting_value: JSON.stringify({ mode: 'disabled', basis: 'contract_total' }), revision: 1, updated_by: actorId,
          updated_at: trx.raw('UTC_TIMESTAMP(3)') });
        const employees = createOrganizationService(createOrganizationRepository(() => trx));
        const [inactiveBuhId] = await trx('buh_master').insert({ buh_code: 'FIXTURE-INACTIVE-UNIT', status: 'Inactive' });
        const divisionValues = { divisionName: 'Fixture New Division', buhId: initial.buhId };
        await assert.rejects(employees.createDivision({ ...divisionValues, buhId: inactiveBuhId }, undefined, actorId),
          /selected BUH is inactive/);
        const addedDivision = await employees.createDivision(divisionValues, undefined, actorId);
        assert.equal(addedDivision.buh.id, initial.buhId);
        assert.deepEqual([addedDivision.departmentCount, addedDivision.employeeCount], [0, 0]);
        assert.equal((await trx('divisions').where('id', addedDivision.id).first()).division_name, divisionValues.divisionName);
        assert.equal((await trx('audit_logs').where({ module: 'organization', action: 'division_created',
          record_id: String(addedDivision.id) }).first()).actor_user_id, actorId);
        await assert.rejects(employees.createDivision(divisionValues, undefined, actorId), { status: 409 });
        const create = details => employees.createEmployee(readEmployeeCreate(details), actorId);
        const worker = {
          employeeCode: 'EMP-0001', fullName: 'Fixture Employee', workEmail: 'employee-fixture@example.invalid',
          departmentId: initial.departmentId, reportingManagerId: managerId, designation: 'Engineer',
        };
        const createdWorker = await create(worker);
        const workerId = createdWorker.id;
        assert.deepEqual([createdWorker.department.id, createdWorker.division.id, createdWorker.buh.id],
          [initial.departmentId, initial.divisionId, initial.buhId]);
        assert.equal(createdWorker.reportingManager.id, managerId);
        const history = () => employees.listEmployeeOrganizationHistory(workerId);
        const [initialPeriod] = (await history()).items;
        assert.deepEqual([initialPeriod.source, initialPeriod.effectiveFrom, initialPeriod.actorName, initialPeriod.reason],
          ['creation', baseline, 'Fixture Manager', 'Employee created.']);

        await assert.rejects(create({ ...worker, employeeCode: 'emp-0001', workEmail: 'duplicate-id@example.invalid' }),
          { status: 409, code: 'DUPLICATE_EMPLOYEE_CODE' });
        await assert.rejects(create({ ...worker, employeeCode: 'EMP-DUP-EMAIL', workEmail: worker.workEmail.toUpperCase() }),
          { status: 409, code: 'DUPLICATE_EMPLOYEE_EMAIL' });
        const extra = { ...worker, employeeCode: 'EMP-EXTRA', workEmail: 'extra-employee@example.invalid' };
        await assert.rejects(create({ ...extra, departmentId: inactive.departmentId }), /department is inactive/);
        await assert.rejects(create({ ...extra, departmentId: 9999 }), /department does not exist/);
        await assert.rejects(create({ ...extra, buhId: nextBuh.buhId }), /do not match/);
        await assert.rejects(create({ ...extra, reportingManagerId: 9999 }), /existing active reporting manager/);
        await assert.rejects(employees.createEmployee(readEmployeeCreate(extra), 9999), { code: 'ORGANIZATION_REFERENCE_CONFLICT' });
        assert.equal(await trx('employees').where('employee_code', extra.employeeCode).first('id'), undefined);

        const edited = await employees.editEmployee(workerId, readEmployeeEdit({ fullName: 'Fixture Engineer', designation: 'Senior Engineer' }), actorId);
        assert.equal(edited.designation, 'Senior Engineer');
        assert.equal(edited.fullName, 'Fixture Engineer');
        assert.equal(edited.reportingManager.id, managerId);
        await assert.rejects(employees.editEmployee(workerId, { workEmail: 'EMPLOYEE-FIXTURE-MANAGER@EXAMPLE.INVALID' }, actorId),
          { code: 'DUPLICATE_EMPLOYEE_EMAIL' });
        await assert.rejects(employees.editEmployee(workerId, { reportingManagerId: workerId }, actorId), /own reporting manager/);
        await assert.rejects(employees.editEmployee(managerId, { reportingManagerId: workerId }, actorId), /reporting cycle/);
        await assert.rejects(employees.updateEmployee(workerId, nextDepartment.departmentId, undefined, actorId),
          { code: 'EMPLOYEE_TRANSFER_REQUIRES_REVIEW' });

        let directory = await employees.listEmployees({ page: 2, pageSize: 1, sort: 'fullName', direction: 'asc' });
        assert.deepEqual(directory.summary, { total: 2, active: 2, inactive: 0, exited: 0 });
        assert.deepEqual(directory.pagination, { page: 2, pageSize: 1, total: 2, totalPages: 2 });
        assert.equal(directory.items[0].id, managerId);
        directory = await employees.listEmployees({ q: 'Senior Engineer', buhId: initial.buhId, divisionId: initial.divisionId,
          departmentId: initial.departmentId, status: 'active', pageSize: 1, sort: 'buh' });
        assert.equal(directory.items[0].id, workerId);
        const managerOptions = await employees.listEmployeeManagers({ q: 'Fixture', excludeId: workerId, hideEmployeeCode: true });
        assert.deepEqual(managerOptions, [{ id: managerId, fullName: 'Fixture Manager' }]);

        const exit = createLicenseExitService(() => trx);
        await employees.setEmployeeActiveStatus(workerId, false, 'Administrative review', actorId);
        assert.deepEqual((await employees.listEmployees({ status: 'inactive' })).items.map(row => row.id), [workerId]);
        await assert.rejects(create({ ...extra, reportingManagerId: workerId }), /existing active reporting manager/);
        assert.equal((await exit.list({})).total, 0);
        await employees.setEmployeeActiveStatus(workerId, true, null, actorId);
        const audit = await trx('employee_master_audit_events').where('employee_id', workerId)
          .select('event_type', 'actor_user_id', 'reason').orderBy('id');
        assert.deepEqual(audit.map(event => [event.event_type, event.actor_user_id, event.reason]),
          [['created', actorId, null], ['edited', actorId, null], ['deactivated', actorId, 'Administrative review'], ['activated', actorId, null]]);
        await assert.rejects(trx('employee_master_audit_events').where('employee_id', workerId).delete(), /append-only/);
        await assert.rejects(migration.down(trx), /Cannot remove saved employee profiles/);

        const { subscriptionId, poolId } = await seedPurchase(trx, managerId, actorId);
        const allocationId = await allocate(trx, { poolId, employeeId: workerId, effectiveDate: baseline, expiryDate: '2026-12-27',
          actorUserId: actorId, reason: 'Fixture assignment' });
        const allocation = () => trx('license_allocations').where('id', allocationId).first();
        const originalAllocation = await allocation();
        let current = initial;
        const transfer = (destination, date) => employees.transferEmployee(workerId,
          { ...destination, effectiveDate: date, expectedDepartmentId: current.departmentId, reason: 'Approved fixture transfer' }, actorId);
        await assert.rejects(transfer(nextDepartment, '2026-11-26'), /on or after the current organization period/);
        await assert.rejects(transfer(inactive, baseline), /department is inactive/);
        for (const [destination, date] of [[nextDepartment, '2026-11-28'], [nextDivision, '2026-11-29'], [nextBuh, '2026-11-30']]) {
          await setClock(trx, date);
          const assigned = await transfer(destination, date);
          assert.deepEqual([assigned.department.id, assigned.division.id, assigned.buh.id],
            [destination.departmentId, destination.divisionId, destination.buhId]);
          current = destination;
        }
        assert.deepEqual(await allocation(), originalAllocation);
        const periods = (await history()).items;
        assert.deepEqual(periods.map(item => [item.department.id, item.effectiveFrom, item.effectiveTo]), [
          [nextBuh.departmentId, '2026-11-30', null],
          [nextDivision.departmentId, '2026-11-29', '2026-11-30'],
          [nextDepartment.departmentId, '2026-11-28', '2026-11-29'],
          [initial.departmentId, baseline, '2026-11-28'],
        ]);

        await setClock(trx, '2026-12-01');
        const finance = createCostAllocationService({ database: () => trx, async approvedPolicy() {
          return { approvalReference: 'ISOLATED EMPLOYEE FINANCE FIXTURE', recognitionMethod: 'calendar_days',
            taxBasis: 'discounted_pre_tax', oneTimeTreatment: 'excluded', reportingCurrency: 'original',
            exchangeRateTreatment: 'not_converted', pendingTreatment: 'separate', closingMethod: 'completed_month' };
        } });
        await finance.addRule(subscriptionId, { method: 'seat_based', effectiveFrom: baseline, targets: [] }, actorId);
        const preview = await finance.preview(subscriptionId, { month: '2026-11', recognitionMethod: 'calendar_days' });
        assert.deepEqual(preview.rollups.departments.map(row => [row.id, row.amount]),
          [initial, nextDepartment, nextDivision, nextBuh].map(item => [item.departmentId, '10.00']));
        await finance.post(subscriptionId, { month: '2026-11' }, actorId);
        await finance.close(subscriptionId, { month: '2026-11' }, actorId);
        const ledger = () => trx('subscription_cost_allocations').where('subscription_id', subscriptionId).orderBy('id');
        const postedBefore = await ledger();
        await assert.rejects(transfer(initial, '2026-11-30'), { code: 'EMPLOYEE_TRANSFER_PERIOD_LOCKED' });
        assert.deepEqual(await ledger(), postedBefore);
        assert.deepEqual((await history()).items, periods);

        const metricsBefore = await readOperationalLicenseMetrics(trx);
        const exited = await exit.markExited(workerId, { exitDate: '2026-12-01', remarks: 'Fixture departure' }, actorId);
        assert.equal(exited.flaggedAllocations, 1);
        assert.equal((await allocation()).status, 'allocated');
        const queue = await exit.list({});
        assert.equal(queue.items[0].employeeId, workerId);
        assert.equal(queue.items[0].outstandingCount, 1);
        const employeeDetail = await employees.getEmployee(workerId, { includeAllocations: true });
        assert.equal(employeeDetail.employmentStatus, 'exited');
        assert.equal(employeeDetail.exitRemarks, 'Fixture departure');
        assert.equal(employeeDetail.allocations.active[0].pendingDeallocation, true);
        await assert.rejects(employees.setEmployeeActiveStatus(workerId, true, null, actorId), { code: 'EMPLOYEE_ALREADY_EXITED' });

        assert.deepEqual(await exit.revokeAll(workerId, { revocationDate: '2026-12-01', reason: 'Fixture employee exit' }, actorId),
          { reclaimedCount: 1 });
        assert.equal((await exit.list({})).total, 0);
        assert.equal((await allocation()).status, 'revoked');
        const after = await employees.getEmployee(workerId, { includeAllocations: true });
        assert.deepEqual(after.allocations.active, []);
        assert.equal(after.allocations.history[0].id, allocationId);
        assert.equal(after.allocations.history[0].status, 'revoked');
        assert.deepEqual(after.organizationHistory.items, periods);
        const metricsAfter = await readOperationalLicenseMetrics(trx);
        assert.equal(metricsAfter.totalAvailable, metricsBefore.totalAvailable + 1);
        const events = await trx('license_allocation_history').where('license_allocation_id', allocationId)
          .pluck('event_type').orderBy('id');
        assert.deepEqual(events, ['allocated', 'revoked']);
        assert.deepEqual(await ledger(), postedBefore);

        // Archived sample rows keep their history but leave the normal directory.
        await assert.rejects(trx('employees').where('id', managerId).update({ archived_at: trx.fn.now(3) }),
          /chk_employees_archived_exited/);
        const listedBefore = await employees.listEmployees({});
        await trx('employees').where('id', workerId).update({ archived_at: trx.fn.now(3) });
        const listedAfter = await employees.listEmployees({});
        assert.deepEqual(listedAfter.items.map(row => row.id), listedBefore.items.map(row => row.id).filter(id => id !== workerId));
        assert.deepEqual([listedAfter.summary.total, listedAfter.summary.exited],
          [listedBefore.summary.total - 1, listedBefore.summary.exited - 1]);
        assert.deepEqual((await employees.getEmployee(workerId)).organizationHistory.items, periods);
      } finally {
        await trx.raw('SET timestamp = DEFAULT');
      }
    });
  } finally {
    if (db) await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
