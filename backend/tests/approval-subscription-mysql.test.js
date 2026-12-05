'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { prepareSubscriptionSubmission, activateSubmittedSubscription, markSubscriptionPending,
  returnSubmittedSubscription } = require('../src/modules/approvals/approval-subscription.service.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createSubscriptionPurchaseService } = require('../src/modules/subscriptions/subscription-purchase.service.js');

async function migrateSubscriptionFixture(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      // Subscription mutations now write the centralized audit log, so this
      // integration fixture must represent the current application schema.
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

test('isolated MySQL protects staged purchases and posts one exact opening period only after the approval adapter activates', {
  skip: process.env.APPROVAL_SUBSCRIPTION_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for approval fixtures.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'approval_subscription_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    const [[database]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(database.selected, schema);
    await migrateSubscriptionFixture(db);

    const [ownerId] = await db('employees').insert({ employee_code: 'APPROVAL-OWNER', full_name: 'Approval Fixture Owner',
      work_email: 'approval-owner@example.invalid' });
    const [operatorEmployee] = await db('employees').insert({ employee_code: 'APPROVAL-OPERATOR',
      full_name: 'Approval Fixture Admin', work_email: 'approval-admin@example.invalid' });
    const [managerRole] = await db('roles').insert({ code: 'it_manager', name: 'IT Manager Fixture' });
    const [adminRole] = await db('roles').insert({ code: 'admin', name: 'Admin Fixture' });
    const [viewPermissionId] = await db('permissions').insert({ code: 'subscriptions.view' });
    await db('role_permissions').insert({ role_id: managerRole, permission_id: viewPermissionId });
    const [manager] = await db('users').insert({ employee_id: ownerId, role_id: managerRole, status: 'active', password_hash: 'fixture-disabled' });
    const [approver] = await db('users').insert({ employee_id: operatorEmployee, role_id: adminRole, status: 'active', password_hash: 'fixture-disabled' });

    const [buhId] = await db('buh_master').insert({ buh_code: 'APPROVAL-FIXTURE-BUH' });
    const [divisionId] = await db('divisions').insert({ division_name: 'Approval Division', buh_id: buhId });
    const [departmentId] = await db('departments').insert({ department_name: 'Approval Department', division_id: divisionId });
    const [vendorId] = await db('vendors').insert({ vendor_name: 'Approval Fixture Vendor' });
    const [categoryId] = await db('product_categories').insert({ category_name: 'Approval Fixture Software' });
    const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Approval Product' });
    const [licenseTypeId] = await db('license_types').insert({ code: 'APPROVAL-TYPE',
      name: 'Approval Fixture License', is_exclusive: false });
    const [[dates]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
      "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 3 MONTH), '%Y-%m-%d') AS renewalDate");
    const repository = createSubscriptionRepository(() => db);
    const subscriptions = createSubscriptionService(repository);
    const purchase = createSubscriptionPurchaseService(() => db);
    const txOptions = { isolationLevel: 'read committed' };
    const options = { userId: manager, nonDomainOnly: true };

    async function draft(name) {
      const fields = { subscriptionName: name, vendorId, productId, billingCycle: 'quarterly', scopeType: 'department',
        scopeId: departmentId, ownerEmployeeId: ownerId, responsibleManagerUserId: manager,
        startDate: dates.today, billingStartDate: dates.today, maximumAllowedUsers: 4, purchaseOrderNumber: 'APPROVED-PO' };
      const made = await subscriptions.createDraft(fields, options);
      const saved = await subscriptions.get(made.id, options);
      return { id: made.id, fields, payload: {
        revision: saved.revision, planName: 'Approval Fixture Plan', licenseTypeId, purchasedQuantity: 3,
        currency: 'USD', billingCycle: 'quarterly', effectiveFrom: dates.today, renewalDate: dates.renewalDate,
        unitPrice: '10.01', discountAmount: '0.01', taxPercentage: '18', verified: true, reason: 'Original purchase evidence',
      } };
    }

    async function stage(tx, saved) {
      const prepared = await prepareSubscriptionSubmission(tx, saved.id, saved.payload, manager);
      const request = { ...prepared, id: 17, subscriptionId: saved.id, renewalId: null, requesterId: manager, status: 'pending' };
      await markSubscriptionPending(tx, request);
      return request;
    }

    const first = await draft('Approval test draft');
    const concurrent = await Promise.allSettled([
      db.transaction(tx => stage(tx, first), txOptions),
      db.transaction(tx => stage(tx, first), txOptions),
    ]);
    const [pending] = concurrent.filter(item => item.status === 'fulfilled');
    const denied = concurrent.filter(item => item.status === 'rejected');
    assert.equal(denied.length, 1, denied.map(({ reason }) => reason.message).join(" | "));
    assert.equal(denied[0].reason.code, 'LICENSE_PURCHASE_CONFLICT');
    const request = JSON.parse(JSON.stringify(pending.value));
    const snapshot = request.snapshot;
    assert.equal(snapshot.departmentName, 'Approval Department');
    assert.equal(snapshot.buhId, buhId);
    assert.equal(snapshot.ownerName, 'Approval Fixture Owner');
    assert.equal(snapshot.responsibleManagerName, snapshot.ownerName);
    assert.equal(request.requestedAmount, '35.42');
    assert.equal(snapshot.monthlyEquivalent, '10.01');
    assert.equal(snapshot.purchaseOrderNumber, 'APPROVED-PO');
    assert.equal(snapshot.maximumAllowedUsers, 4);
    assert.equal((await db('subscriptions').where('id', first.id).first('status')).status, 'pending_approval');
    assert.equal(await db('subscription_financial_history').first('id'), undefined);
    assert.equal(await db('subscription_license_pools').first('id'), undefined);
    await assert.rejects(subscriptions.updateDraft(first.id, first.fields, options), { code: 'SUBSCRIPTION_NOT_DRAFT' });
    await assert.rejects(purchase.activate(first.id, first.payload, approver), { code: 'LICENSE_PURCHASE_CONFLICT' });

    const activated = await db.transaction(tx => activateSubmittedSubscription(tx, request, approver), txOptions);
    assert.equal(activated.status, 'active');
    assert.equal(activated.purchasedQuantity, 3);
    assert.equal((await db('subscription_financial_history').where('id', activated.financialPeriodId).first('total_amount')).total_amount, '35.42');
    assert.deepEqual(await db('subscription_license_pools').where('id', activated.poolId).first('purchased_quantity', 'status'),
      { purchased_quantity: 3, status: 'active' });
    assert.equal(await db('subscription_cost_allocations').first('id'), undefined);
    await assert.rejects(db.transaction(tx => activateSubmittedSubscription(tx, request, approver), txOptions),
      { code: 'LICENSE_PURCHASE_CONFLICT' });

    const returned = await draft('Returned approval test draft');
    const returningRequest = await db.transaction(tx => stage(tx, returned), txOptions);
    // An out-of-workflow saved contract edit must not become part of the submitted evidence.
    await db('subscription_terms').where('subscription_id', returned.id).update({ purchase_order_number: 'Amended out of workflow' });
    await assert.rejects(db.transaction(tx => activateSubmittedSubscription(tx, returningRequest, approver), txOptions),
      { code: 'SUBSCRIPTION_APPROVAL_CONFLICT' });
    await db.transaction(tx => returnSubmittedSubscription(tx, returningRequest), txOptions);
    assert.equal((await db('subscriptions').where('id', returned.id).first('status')).status, 'draft');

    const bypass = await draft('Policy-exempt approval test draft');
    const applyExemption = async tx => {
      const prepared = await prepareSubscriptionSubmission(tx, bypass.id, bypass.payload, manager);
      return activateSubmittedSubscription(tx, { ...prepared, id: null, subscriptionId: bypass.id, renewalId: null }, manager);
    };
    await assert.rejects(db.transaction(async tx => {
      await applyExemption(tx);
      throw new Error('Fixture failure late in the transaction');
    }, txOptions), /Fixture failure late/u);
    assert.equal((await db('subscriptions').where('id', bypass.id).first('status')).status, 'draft');
    assert.equal(await db('subscription_license_pools').where('subscription_id', bypass.id).first('id'), undefined);
    const exempted = await db.transaction(applyExemption, txOptions);
    assert.equal(exempted.status, 'active');
    assert.equal((await db('subscription_financial_history').where('id', exempted.financialPeriodId).first('changed_by')).changed_by, manager);

    const [domainCategory] = await db('product_categories').insert({ category_name: 'Domain Registration' });
    const [domainProduct] = await db('products').insert({ vendor_id: vendorId, category_id: domainCategory, product_name: 'Domain registration' });
    const domainOptions = { userId: manager, domainOnly: true };
    const domainDraft = await subscriptions.createDraft({
      subscriptionName: 'approval-fixture.example.test', vendorId, productId: domainProduct, billingCycle: 'quarterly',
      scopeType: 'department', scopeId: departmentId, ownerEmployeeId: ownerId, responsibleManagerUserId: manager,
      startDate: dates.today, billingStartDate: dates.today,
    }, domainOptions);
    const domainPurchase = {
      revision: domainDraft.revision, planName: 'Quarterly registration', licenseTypeId: null, purchasedQuantity: 0,
      currency: 'USD', billingCycle: 'quarterly', effectiveFrom: dates.today, renewalDate: dates.renewalDate,
      pricingModel: 'fixed', fixedPrice: '120.00', verified: true, reason: 'Verified domain contract evidence',
    };
    const domainRequest = await db.transaction(async tx => {
      const prepared = await prepareSubscriptionSubmission(tx, domainDraft.id, domainPurchase, manager);
      const request = { ...prepared, id: 18, subscriptionId: domainDraft.id, renewalId: null, requesterId: manager, status: 'pending' };
      await markSubscriptionPending(tx, request);
      return request;
    }, txOptions);
    assert.equal(domainRequest.snapshot.licenseTypeId, null);
    assert.equal(domainRequest.snapshot.licenseTypeName, null);
    assert.equal(domainRequest.snapshot.purchasedQuantity, 0);
    assert.equal(domainRequest.snapshot.monthlyEquivalent, '40.00');
    assert.equal(await db('subscription_license_pools').where('subscription_id', domainDraft.id).first('id'), undefined);
    assert.equal(await db('subscription_financial_history').join('subscription_terms', 'subscription_terms.id',
      'subscription_financial_history.subscription_term_id').where('subscription_terms.subscription_id', domainDraft.id)
      .first('subscription_financial_history.id'), undefined);
    const domainActivated = await db.transaction(tx => activateSubmittedSubscription(tx, domainRequest, approver), txOptions);
    assert.equal(domainActivated.status, 'active');
    assert.equal(domainActivated.poolId, null);
    assert.equal(await db('subscription_license_pools').where('subscription_id', domainDraft.id).first('id'), undefined);
    const domainFinancial = await db('subscription_financial_history').where('id', domainActivated.financialPeriodId)
      .first('quantity', 'pricing_model', 'total_amount', 'monthly_equivalent');
    assert.deepEqual(domainFinancial, { quantity: 0, pricing_model: 'fixed', total_amount: '120.00', monthly_equivalent: '40.00' });
    const domainActive = await subscriptions.get(domainDraft.id, domainOptions);
    assert.equal(domainActive.planName, 'Quarterly registration');
    const updated = await subscriptions.updateMetadata(domainDraft.id, {
      revision: domainActive.revision, description: 'Verified contact details',
    }, domainOptions);
    assert.equal(updated.description, 'Verified contact details');
    assert.throws(() => subscriptions.updateMetadata(domainDraft.id, {
      revision: updated.revision, unitPrice: '0.00',
    }, domainOptions), { status: 400 });
    assert.deepEqual(await db('subscription_financial_history').where('id', domainActivated.financialPeriodId)
      .first('quantity', 'pricing_model', 'total_amount', 'monthly_equivalent'), domainFinancial);
  } finally {
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
