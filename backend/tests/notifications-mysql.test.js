'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createNotificationService } = require('../src/modules/notifications/notification.service.js');
const { createNotificationRepository } = require('../src/modules/notifications/notification.repository.js');
const { jobKeys, runNotificationJobs } = require('../src/modules/notifications/notification-jobs.js');
const { createLicenseAllocationRepository } = require('../src/modules/licenses/license-allocation.repository.js');
const { createLicenseAllocationService } = require('../src/modules/licenses/license-allocation.service.js');
const { createLicenseExitService } = require('../src/modules/licenses/license-exit.service.js');

async function migrate(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

async function fixture(db) {
  const roles = {};
  for (const code of ['admin', 'it_manager', 'business_user']) {
    const [id] = await db('roles').insert({ code, name: code });
    roles[code] = id;
  }
  const [licenseRead] = await db('permissions').insert({ code: 'licenses.view' });
  await db('role_permissions').insert({ role_id: roles.admin, permission_id: licenseRead });

  async function employee(tag) {
    const [id] = await db('employees').insert({ employee_code: 'NOTICE-' + tag,
      full_name: 'Notification ' + tag, work_email: tag.toLowerCase() + '@example.invalid' });
    return id;
  }
  async function user(tag, role) {
    const employeeId = await employee(tag);
    const [id] = await db('users').insert({ employee_id: employeeId, role_id: roles[role],
      status: 'active', password_hash: 'fixture-disabled' });
    return { id, role, employeeId };
  }
  const admin = await user('ADMIN', 'admin');
  const manager = await user('MANAGER', 'it_manager');
  const otherManager = await user('OTHER-MANAGER', 'it_manager');
  const owner = await user('OWNER', 'business_user');
  const workerOne = await employee('WORKER-ONE');
  const workerTwo = await employee('WORKER-TWO');
  const workerThree = await employee('WORKER-THREE');
  const [buhId] = await db('buh_master').insert({ buh_code: 'NOTICE-BUH' });
  const [divisionId] = await db('divisions').insert({ division_name: 'Notification Division', buh_id: buhId });
  const [departmentId] = await db('departments').insert({ department_name: 'Notification Department', division_id: divisionId });
  await db('employees').whereIn('id', [admin.employeeId, manager.employeeId, otherManager.employeeId,
    owner.employeeId, workerOne, workerTwo, workerThree]).update({ department_id: departmentId });
  const [vendorId] = await db('vendors').insert({ vendor_name: 'Notification Vendor' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Notification Category' });
  const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId,
    product_name: 'Notification Product' });
  const [licenseTypeId] = await db('license_types').insert({ code: 'NOTICE-SEAT', name: 'Notification Seat', is_exclusive: false });
  const [[dates]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
    "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 30 DAY), '%Y-%m-%d') AS renewalDate, " +
    "DATE_FORMAT(DATE_SUB(UTC_DATE(), INTERVAL 1 DAY), '%Y-%m-%d') AS expiredDate, " +
    "DATE_FORMAT(DATE_SUB(UTC_DATE(), INTERVAL 20 DAY), '%Y-%m-%d') AS invoiceDate");
  async function subscription(name, values = {}) {
    const [id] = await db('subscriptions').insert({ subscription_name: name, vendor_id: vendorId, product_id: productId,
      status: 'active', owner_employee_id: owner.employeeId, responsible_it_manager_user_id: manager.id,
      department_id: departmentId, created_by: admin.id, ...values });
    return id;
  }
  const activeSubscription = await subscription('Notification Active Subscription');
  const expiredSubscription = await subscription('Notification Expired Subscription');
  const cancelledRenewalSubscription = await subscription('Notification Cancelled Renewal Subscription');
  const [activeTerm] = await db('subscription_terms').insert({ subscription_id: activeSubscription,
    billing_cycle: 'monthly', renewal_date: dates.renewalDate, renewal_notice_days: 45 });
  await db('subscription_terms').insert({ subscription_id: expiredSubscription,
    billing_cycle: 'monthly', end_date: dates.expiredDate });
  const [cancelledRenewalTerm] = await db('subscription_terms').insert({ subscription_id: cancelledRenewalSubscription,
    billing_cycle: 'monthly', renewal_date: dates.renewalDate, renewal_notice_days: 45 });
  await db('subscription_renewals').insert([
    { subscription_term_id: cancelledRenewalTerm, renewal_date: dates.renewalDate, renewal_status: 'pending' },
    { subscription_term_id: cancelledRenewalTerm, renewal_date: dates.renewalDate, renewal_status: 'cancelled' },
  ]);
  const [unpaidInvoice] = await db('subscription_invoices').insert({ subscription_id: activeSubscription,
    invoice_number: 'UNPAID-1', invoice_date: dates.invoiceDate, currency: 'USD', invoice_amount: '100.00',
    payment_status: 'unpaid' });
  const [unclassifiedInvoice] = await db('subscription_invoices').insert({ subscription_id: activeSubscription,
    invoice_number: 'UNCLASSIFIED-1', invoice_date: dates.invoiceDate, currency: 'USD', invoice_amount: '200.00' });
  const [poolId] = await db('subscription_license_pools').insert({ subscription_id: activeSubscription,
    license_type_id: licenseTypeId, purchased_quantity: 5 });
  return { admin, manager, otherManager, owner, workerOne, workerTwo, workerThree, activeSubscription, activeTerm,
    expiredSubscription, cancelledRenewalTerm, unpaidInvoice, unclassifiedInvoice, poolId, dates };
}

test('isolated MySQL verifies centralized notifications, scheduled recovery, lifecycle triggers, scope and immutability', {
  skip: process.env.NOTIFICATIONS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for notification fixtures.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'notifications_fixture_' + randomBytes(6).toString('hex');
  const adminDb = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  try {
    await adminDb.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    await migrate(db);
    // Recover a schema left after all earlier notification DDL committed but the
    // final scheduler table did not. The migration must be safe to rerun.
    await db.schema.dropTable('scheduled_job_state');
    await require('../database/migrations/20261127120001_extend_notifications_and_jobs.cjs').up(db);
    assert.equal(await db.schema.hasTable('scheduled_job_state'), true);
    const fx = await fixture(db);
    const allocations = createLicenseAllocationService(createLicenseAllocationRepository(() => db));
    const first = await allocations.allocate({ poolId: fx.poolId, employeeId: fx.workerOne,
      effectiveDate: fx.dates.today, reason: 'Notification allocation fixture' }, fx.admin.id);
    await allocations.revoke(String(first.id), { revocationDate: fx.dates.today, reason: 'Notification revocation fixture' }, fx.admin.id);
    const reassignedSource = await allocations.allocate({ poolId: fx.poolId, employeeId: fx.workerTwo,
      effectiveDate: fx.dates.today, reason: 'Notification reassignment source' }, fx.admin.id);
    await allocations.reassign(String(reassignedSource.id), { employeeId: fx.workerThree,
      effectiveDate: fx.dates.today, reason: 'Notification reassignment fixture' }, fx.admin.id);
    await allocations.allocate({ poolId: fx.poolId, employeeId: fx.workerTwo,
      effectiveDate: fx.dates.today, reason: 'Outstanding exit fixture' }, fx.manager.id);
    const exits = createLicenseExitService(() => db);
    assert.equal((await exits.markExited(fx.workerTwo, { exitDate: fx.dates.today,
      remarks: 'Notification employee exit fixture' }, fx.admin.id)).flaggedAllocations, 1);
    assert.equal((await exits.revokeAll(fx.workerTwo, { revocationDate: fx.dates.today,
      reason: 'Reclaim outstanding licenses after fixture exit' }, fx.admin.id)).reclaimedCount, 1);

    const initial = await runNotificationJobs(db, { asOf: fx.dates.today,
      jobs: [jobKeys.renewal, jobKeys.expiry, jobKeys.payment, jobKeys.unused], force: true });
    assert.equal(initial.configuration.paymentReminderConfigured, false);
    assert.equal(initial.configuration.unusedCapacityConfigured, false);
    assert.equal(await db('notification_logs').where('notification_type', 'payment_pending').count('* as n').first().then(r => Number(r.n)), 0);
    assert.equal(await db('notification_logs').where('notification_type', 'unused_capacity').count('* as n').first().then(r => Number(r.n)), 0);
    assert.ok(await db('notification_logs').where({ recipient_user_id: fx.owner.id,
      notification_type: 'renewal_due' }).first('id'));
    assert.equal(await db('notification_logs').where({ notification_type: 'renewal_due',
      source_record_id: fx.cancelledRenewalTerm }).count('* as n').first().then(r => Number(r.n)), 0);
    const ownerNavigation = await db('notification_logs').where({ recipient_user_id: fx.owner.id }).first('navigation_path');
    assert.equal(ownerNavigation.navigation_path, '/dashboard/business-user');

    const service = createNotificationService(createNotificationRepository(() => db));
    const savedSettings = await service.saveSettings(fx.admin, {
      renewalReminderDays: [60, 30, 15, 7], paymentReminderDays: 10,
      unusedCapacityThresholdPercent: 40, dailyScheduleUtc: '00:15',
      weeklyScheduleUtc: { day: 'monday', time: '00:45' }, expectedRevision: null,
    });
    assert.equal(savedSettings.revision, 1);
    await runNotificationJobs(db, { asOf: fx.dates.today, weeklyRunFor: fx.dates.today,
      jobs: [jobKeys.payment, jobKeys.unused], force: true });
    assert.ok(await db('notification_logs').where({ notification_type: 'payment_pending',
      source_record_id: fx.unpaidInvoice }).first('id'));
    assert.equal(await db('notification_logs').where({ notification_type: 'payment_pending',
      source_record_id: fx.unclassifiedInvoice }).count('* as n').first().then(r => Number(r.n)), 0);
    for (const recipientId of [fx.admin.id, fx.manager.id]) {
      assert.ok(await db('notification_logs').where({ recipient_user_id: recipientId,
        notification_type: 'unused_capacity', source_record_id: fx.poolId }).first('id'));
    }
    assert.equal(await db('notification_logs').where({ recipient_user_id: fx.otherManager.id,
      notification_type: 'unused_capacity' }).count('* as n').first().then(r => Number(r.n)), 0);

    const before = Number((await db('notification_logs').count('* as n').first()).n);
    await runNotificationJobs(db, { asOf: fx.dates.today, weeklyRunFor: fx.dates.today,
      jobs: [jobKeys.renewal, jobKeys.expiry, jobKeys.payment, jobKeys.unused], force: true });
    assert.equal(Number((await db('notification_logs').count('* as n').first()).n), before);

    const managerInbox = await service.list(fx.manager, { status: 'unread', page: '1', pageSize: '100' });
    assert.ok(managerInbox.unreadCount > 0);
    assert.equal(managerInbox.configuration.paymentReminderConfigured, true);
    const ownNotice = managerInbox.items[0];
    await assert.rejects(() => service.markRead(fx.owner, ownNotice.id), { status: 404, code: 'NOTIFICATION_NOT_FOUND' });
    await service.markRead(fx.manager, ownNotice.id);
    assert.ok((await db('notification_logs').where('id', ownNotice.id).first('read_at')).read_at);
    await service.markAllRead(fx.manager);
    assert.equal((await service.list(fx.manager, { status: 'unread' })).unreadCount, 0);

    const immutable = await db('notification_logs').first('id');
    await assert.rejects(() => db('notification_logs').where('id', immutable.id).update({ title: 'Changed' }),
      error => error?.code === 'ER_SIGNAL_EXCEPTION');
    await assert.rejects(() => db('notification_logs').where('id', immutable.id).del(),
      error => error?.code === 'ER_SIGNAL_EXCEPTION');

    await db('scheduled_job_state').where('job_key', jobKeys.expiry).update({
      last_succeeded_for: null, lease_owner: randomUUID(), lease_expires_at: db.raw('DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE)'),
    });
    const recovered = await runNotificationJobs(db, { asOf: fx.dates.today, jobs: [jobKeys.expiry] });
    assert.equal(recovered.jobs[0].status, 'completed');
    await db('scheduled_job_state').where('job_key', jobKeys.expiry).update({
      last_succeeded_for: null, lease_owner: randomUUID(), lease_expires_at: db.raw('DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE)'),
    });
    const protectedRun = await runNotificationJobs(db, { asOf: fx.dates.today, jobs: [jobKeys.expiry] });
    assert.equal(protectedRun.jobs[0].status, 'skipped');

    assert.ok(await db('notification_logs').where('notification_type', 'license_allocated').first('id'));
    assert.ok(await db('notification_logs').where('notification_type', 'license_revoked').first('id'));
    const exitRecipients = await db('notification_logs').where('notification_type', 'employee_exit_licenses')
      .pluck('recipient_user_id');
    assert.deepEqual(exitRecipients, [fx.admin.id]);
    const audits = await db('audit_logs').whereIn('action', [
      'license_allocated', 'license_revoked', 'license_reassigned', 'employee_exited',
      'employee_exit_licenses_revoked', 'notification_settings_updated',
    ]).select('action', 'previous_values as previousValues', 'new_values as newValues');
    const parsed = value => typeof value === 'string' ? JSON.parse(value) : value;
    const allocatedAudit = audits.find(row => row.action === 'license_allocated');
    assert.equal(allocatedAudit.previousValues, null);
    assert.equal(parsed(allocatedAudit.newValues).status, 'allocated');
    const revokedAudit = audits.find(row => row.action === 'license_revoked');
    assert.equal(parsed(revokedAudit.previousValues).status, 'allocated');
    assert.equal(parsed(revokedAudit.newValues).status, 'revoked');
    const reassignedAudit = audits.find(row => row.action === 'license_reassigned');
    assert.equal(parsed(reassignedAudit.previousValues).status, 'allocated');
    assert.equal(parsed(reassignedAudit.newValues).source.status, 'revoked');
    assert.equal(parsed(reassignedAudit.newValues).successor.employeeId, fx.workerThree);
    const exitAudit = audits.find(row => row.action === 'employee_exited');
    assert.equal(parsed(exitAudit.previousValues).isActive, true);
    assert.equal(parsed(exitAudit.newValues).flaggedAllocations, 1);
    const exitRevokeAudit = audits.find(row => row.action === 'employee_exit_licenses_revoked');
    assert.equal(parsed(exitRevokeAudit.previousValues).outstandingCount, 1);
    assert.equal(parsed(exitRevokeAudit.newValues).revokedCount, 1);
    const settingsAudit = audits.find(row => row.action === 'notification_settings_updated');
    assert.equal(settingsAudit.previousValues, null);
    assert.equal(parsed(settingsAudit.newValues).unusedCapacityThresholdPercent, 40);
  } finally {
    await db.destroy().catch(() => {});
    if (created) await adminDb.raw('DROP DATABASE ??', [schema]);
    await adminDb.destroy();
  }
});
