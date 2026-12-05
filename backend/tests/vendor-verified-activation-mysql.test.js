'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createLicenseAllocationService } = require('../src/modules/licenses/license-allocation.service.js');
const { createLicenseAllocationRepository } = require('../src/modules/licenses/license-allocation.repository.js');

async function migrate(db) {
  const directory = path.join(__dirname, '../database/migrations');
  await db.migrate.latest({ migrationSource: {
    getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
    getMigrationName: file => file,
    getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
  } });
}

async function accounts(db) {
  const rolePermissions = {
    admin: ['dashboard.admin.view', 'settings.manage', 'requests.monitor', 'licenses.view'],
    it_manager: ['requests.submit', 'subscriptions.update', 'subscriptions.view', 'licenses.view'],
  };
  const roles = {};
  const permissions = new Map();
  for (const [role, codes] of Object.entries(rolePermissions)) {
    const existing = await db('roles').where({ code: role }).first('id');
    roles[role] = existing?.id ?? (await db('roles').insert({ code: role, name: role }))[0];
    for (const code of codes) {
      if (!permissions.has(code)) {
        const found = await db('permissions').where({ code }).first('id');
        permissions.set(code, found?.id ?? (await db('permissions').insert({ code }))[0]);
      }
      const linked = await db('role_permissions').where({ role_id: roles[role], permission_id: permissions.get(code) }).first('role_id');
      if (!linked) await db('role_permissions').insert({ role_id: roles[role], permission_id: permissions.get(code) });
    }
  }
  async function user(tag, role) {
    const [employeeId] = await db('employees').insert({ employee_code: 'VERIFIED-' + tag, full_name: 'Verified Fixture ' + tag,
      work_email: tag.toLowerCase() + '@example.invalid' });
    const [id] = await db('users').insert({ employee_id: employeeId, role_id: roles[role], status: 'active',
      password_hash: 'fixture-disabled', password_change_required: false });
    return { id, role, employeeId };
  }
  return { approver: await user('APPROVER', 'admin'), manager: await user('MANAGER', 'it_manager') };
}

const financialRows = db => db('subscription_financial_history').orderBy('id').select();

test('isolated MySQL: approved verified purchases flow into Vendor Verified Monthly Cost without mixing estimates, currencies or seats', {
  skip: process.env.VENDOR_VERIFIED_ACTIVATION_MYSQL_TEST !== '1',
  timeout: 240000,
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: mainSchema, ...connection } = config.connection;
  const schema = 'vendor_verified_fixture_' + randomBytes(6).toString('hex');
  assert.notEqual(schema, mainSchema);
  const owner = knex({ ...config, connection });
  let db;
  let created = false;
  try {
    await owner.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    const [[{ selected }]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(selected, schema);
    await migrate(db);

    const { approver, manager } = await accounts(db);
    const [buhId] = await db('buh_master').insert({ buh_code: 'VERIFIED-BUH' });
    const [divisionId] = await db('divisions').insert({ division_name: 'Verified Division', buh_id: buhId });
    const [departmentId] = await db('departments').insert({ department_name: 'Verified Department', division_id: divisionId });
    await db('employees').where({ id: manager.employeeId }).update({ department_id: departmentId });
    const [vendorId] = await db('vendors').insert({ vendor_name: 'Verified Fixture Vendor', status: 'active' });
    const [categoryId] = await db('product_categories').insert({ category_name: 'Verified Fixture Software' });
    const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Verified Product' });
    const [licenseTypeId] = await db('license_types').insert({ code: 'VERIFIED-SEAT', name: 'Verified Seat', is_exclusive: false });
    const [[dates]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
      "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 3 MONTH), '%Y-%m-%d') AS renewalDate");

    const repository = createSubscriptionRepository(() => db);
    const subscriptions = createSubscriptionService(repository);
    const approvals = createApprovalsService({ database: () => db });
    const options = { userId: manager.id, nonDomainOnly: true };
    const vendor = async () => (await createCatalogRepository(() => db).listVendors({})).find(row => row.id === vendorId);
    const status = async id => (await db('subscriptions').where({ id }).first('status')).status;

    async function draft(name, billingCycle) {
      const item = await subscriptions.createDraft({ subscriptionName: name, vendorId, productId, billingCycle,
        scopeType: 'department', scopeId: departmentId, ownerEmployeeId: manager.employeeId, responsibleManagerUserId: manager.id,
        startDate: dates.today, billingStartDate: dates.today }, options);
      return item.id;
    }
    async function submit(id, purchase) {
      const { revision } = await subscriptions.get(id, options);
      return approvals.submitSubscription(manager, id, { revision, planName: 'Verified plan', licenseTypeId,
        effectiveFrom: dates.today, renewalDate: dates.renewalDate, verified: true, reason: 'Signed contract and vendor invoice reviewed',
        ...purchase });
    }

    // Three genuine purchases under one vendor and one Draft that only has a workbook estimate.
    const perSeat = await draft('Per-seat quarterly', 'quarterly');
    const fixed = await draft('Fixed annual', 'yearly');
    const rupee = await draft('Per-seat monthly INR', 'monthly');
    const estimateOnly = await draft('Workbook estimate only', 'monthly');
    await db('subscriptions').where({ id: estimateOnly }).update({ internal_notes: '\n[AssetCentral subscription draft v1]\n' +
      JSON.stringify({ sourceCost: { currency: 'USD', monthlyAmount: '42.64' }, provenance: { recordType: 'service_review',
        workbookSources: [{ sourceKey: 'ROW-1', values: { 'Monthly usd': 42.64, Renewal: 'Monthly' } }] } }) });

    const initial = await vendor();
    assert.equal(initial.verifiedMonthlyCost, null);
    assert.ok(initial.verifiedCostReasons.some(reason => reason.code === 'approval_policy_unconfigured'));

    // An Admin configures approval for every purchase; nothing is approved automatically.
    await approvals.saveSettings(approver, { mode: 'always_required', thresholdAmount: null, currency: null,
      approverUserIds: [approver.id], expectedRevision: null });
    const submitted = [
      // 4 seats x USD 15.00 per quarterly cycle, USD 6.00 discount, 18% tax: (60 - 6) / 3 = USD 18.00 monthly before tax.
      await submit(perSeat, { purchasedQuantity: 4, currency: 'USD', billingCycle: 'quarterly', unitPrice: '15.00',
        discountAmount: '6.00', taxPercentage: '18' }),
      // Fixed USD 1,200.00 a year with 18% tax: USD 100.00 monthly before tax, whatever the seat count.
      await submit(fixed, { purchasedQuantity: 10, currency: 'USD', billingCycle: 'yearly', pricingModel: 'fixed',
        fixedPrice: '1200.00', taxPercentage: '18' }),
      // 2 seats x INR 500.00 monthly.
      await submit(rupee, { purchasedQuantity: 2, currency: 'INR', billingCycle: 'monthly', unitPrice: '500.00' }),
    ];
    assert.deepEqual(submitted.map(result => result.subscriptionStatus), ['pending_approval', 'pending_approval', 'pending_approval']);
    assert.deepEqual(await financialRows(db), [], 'Pending approval posts no financial history.');
    const pending = await vendor();
    assert.equal(pending.verifiedMonthlyCost, null);
    assert.ok(pending.verifiedCostReasons.some(reason => reason.code === 'pending_approval'
      && reason.subscriptionIds.length === 3));

    for (const result of submitted) await approvals.decide(approver, result.item.id, 'approve', {});
    assert.deepEqual([await status(perSeat), await status(fixed), await status(rupee), await status(estimateOnly)],
      ['active', 'active', 'active', 'draft']);
    const posted = await financialRows(db);
    assert.deepEqual(posted.map(row => [row.currency, row.monthly_equivalent, row.total_amount]),
      [['USD', '18.00', '63.72'], ['USD', '100.00', '1416.00'], ['INR', '1000.00', '1000.00']]);

    // Verified cost aggregates per currency; the Draft estimate stays separate and is never added in.
    for (const refresh of [1, 2]) {
      const row = await vendor();
      assert.deepEqual(row.verifiedMonthlyCost, [{ currency: 'INR', amount: '1000.00' }, { currency: 'USD', amount: '118.00' }],
        'refresh ' + refresh);
      assert.deepEqual(row.monthlyCost, row.verifiedMonthlyCost);
      assert.deepEqual(row.sourceMonthlyEstimate, [{ currency: 'USD', amount: '42.64' }]);
      assert.equal(row.sourceEstimateSubscriptionCount, 1);
      assert.ok(row.verifiedCostReasons.every(reason => !reason.subscriptionIds?.length
        || reason.subscriptionIds.every(id => id === estimateOnly)), JSON.stringify(row.verifiedCostReasons));
    }
    const item = await repository.get(perSeat, {});
    assert.deepEqual([item.costStatus, item.verifiedMonthlyCost, item.sourceMonthlyEstimate],
      ['verified', { currency: 'USD', amount: '18.00' }, null]);

    // Allocating a purchased seat changes allocation counts only, never the purchase cost or posted history.
    const pool = await db('subscription_license_pools').where({ subscription_id: perSeat }).first('id');
    const allocations = createLicenseAllocationService(createLicenseAllocationRepository(() => db));
    await allocations.allocate({ poolId: pool.id, employeeId: manager.employeeId, effectiveDate: dates.today,
      reason: 'Assigned for verified fixture work' }, approver.id);
    assert.equal(Number((await db('license_allocations').count('* as n').first()).n), 1);
    assert.deepEqual((await vendor()).verifiedMonthlyCost, [{ currency: 'INR', amount: '1000.00' }, { currency: 'USD', amount: '118.00' }]);
    assert.deepEqual(await financialRows(db), posted, 'Reads and allocation never rewrite financial history.');
  } finally {
    await db?.destroy();
    if (created) await owner.raw('DROP DATABASE ??', [schema]);
    await owner.destroy();
  }
});
