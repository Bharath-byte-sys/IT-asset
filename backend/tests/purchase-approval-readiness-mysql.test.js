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
const { readDraft } = require('../src/modules/subscriptions/subscription-draft.validation.js');

async function migrate(db) {
  const directory = path.join(__dirname, '../database/migrations');
  await db.migrate.latest({ migrationSource: {
    getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
    getMigrationName: file => file,
    getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
  } });
}

async function seed(db) {
  const rolePermissions = {
    admin: ['dashboard.admin.view', 'settings.manage', 'requests.monitor', 'licenses.view'],
    it_manager: ['requests.submit', 'subscriptions.update', 'subscriptions.view'],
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
  async function user(tag, role, extra = {}) {
    const [employeeId] = await db('employees').insert({ employee_code: 'READY-' + tag, full_name: 'Readiness ' + tag,
      work_email: tag.toLowerCase() + '@example.invalid' });
    const [id] = await db('users').insert({ employee_id: employeeId, role_id: roles[role], status: 'active',
      password_hash: 'fixture-disabled', password_change_required: false, ...extra });
    return { id, role };
  }
  const admin = await user('ADMIN', 'admin');
  const temporaryAdmin = await user('TEMP-ADMIN', 'admin', { password_change_required: true });
  const manager = await user('MANAGER', 'it_manager');

  const [vendorId] = await db('vendors').insert({ vendor_name: 'Readiness Vendor', status: 'active' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Readiness Software' });
  const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Readiness Product' });
  const notes = '\n[AssetCentral subscription draft v1]\n' + JSON.stringify({
    sourceCost: { currency: 'USD', monthlyAmount: '42.64' },
    provenance: { recordType: 'service_review', workbookSources: [
      { sourceKey: 'ROW-1', values: { 'Monthly usd': 21.32, Renewal: 'Monthly' } },
      { sourceKey: 'ROW-2', values: { 'Monthly usd': 21.32, Renewal: 'Monthly' } },
    ] },
  });
  const [draftId] = await db('subscriptions').insert({ vendor_id: vendorId, product_id: productId, subscription_name: 'Readiness Draft',
    pricing_model: 'per_seat', status: 'draft', internal_notes: notes });
  await db('subscription_terms').insert({ subscription_id: draftId, status: 'current', billing_cycle: 'monthly' });
  return { admin, temporaryAdmin, manager, vendorId, draftId };
}

async function draftSnapshot(db, id) {
  const subscription = await db('subscriptions').where({ id }).first();
  const terms = await db('subscription_terms').where({ subscription_id: id }).select();
  const periods = Number((await db('subscription_financial_history').count('* as n'))[0].n);
  const requests = Number((await db('approval_requests').count('* as n'))[0].n);
  return { subscription: { ...subscription, updated_at: String(subscription.updated_at) }, terms, periods, requests };
}

const missing = readiness => readiness.items.filter(item => !item.done).map(item => item.key);

test('isolated MySQL validates purchase approval configuration and reports Draft readiness without changing Drafts', {
  skip: process.env.PURCHASE_READINESS_MYSQL_TEST !== '1',
  timeout: 180000,
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: mainSchema, ...connection } = config.connection;
  const schema = 'purchase_readiness_fixture_' + randomBytes(6).toString('hex');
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
    const { admin, temporaryAdmin, manager, vendorId, draftId } = await seed(db);
    const approvals = createApprovalsService({ database: () => db });
    const subscriptions = createSubscriptionRepository(() => db);
    const vendorOf = async () => (await createCatalogRepository(() => db).listVendors({})).find(row => row.id === vendorId);
    const before = await draftSnapshot(db, draftId);

    // Unconfigured: the checklist and the vendor both name the missing approval policy.
    const unconfigured = (await subscriptions.get(draftId, {})).purchaseReadiness;
    const incompleteInputs = ['owner', 'itManager', 'organization', 'startDate', 'billingStartDate', 'renewalDate',
      'plan', 'quantity', 'licenseType', 'currency', 'price', 'documents', 'invoice'];
    assert.deepEqual(missing(unconfigured), [...incompleteInputs, 'approvalPolicy', 'approval']);
    assert.equal(unconfigured.items.find(item => item.key === 'approval').detail, 'Submission is blocked until purchase approval is configured.');
    assert.equal(unconfigured.items.find(item => item.key === 'price').detail,
      'Only an unverified source estimate exists; confirm the price from the contract or invoice.');
    assert.ok((await vendorOf()).verifiedCostReasons.some(reason => reason.code === 'approval_policy_unconfigured'));
    assert.deepEqual((await approvals.settings(admin)).candidates.map(row => row.id), [admin.id],
      'Only active Admins with permanent sign-in and the monitoring grant can decide.');

    // Validation rejects incomplete or unauthorized configuration.
    const save = (actor, body) => approvals.saveSettings(actor, { approverUserIds: [admin.id], expectedRevision: null, ...body });
    // Some guards throw before returning a promise; wrapping each call checks both forms.
    const rejectsWith = async (promise, status, code) => assert.rejects(async () => promise(), error => {
      assert.equal(error.status ?? error.statusCode, status, error.message);
      if (code) assert.equal(error.code, code);
      return true;
    });
    await rejectsWith(() => save(manager, { mode: 'disabled' }), 403);
    await rejectsWith(() => save(admin, { mode: 'unknown' }), 400);
    await rejectsWith(() => save(admin, { mode: 'threshold', thresholdAmount: '50000.00' }), 400);
    await rejectsWith(() => save(admin, { mode: 'always_required', thresholdAmount: '1.00', currency: 'INR' }), 400);
    await rejectsWith(() => approvals.saveSettings(admin, { mode: 'disabled', approverUserIds: [] }), 400);
    await rejectsWith(() => save(admin, { mode: 'always_required', approverUserIds: [] }), 409, 'APPROVAL_AUTHORITY_REQUIRED');
    await rejectsWith(() => save(admin, { mode: 'always_required', approverUserIds: [temporaryAdmin.id] }), 409, 'APPROVER_NOT_ELIGIBLE');
    assert.equal(await db('app_settings').first('setting_key'), undefined, 'Rejected saves store nothing.');

    // A valid threshold policy is saved once, audited and protected against stale edits.
    const saved = await save(admin, { mode: 'threshold', thresholdAmount: '50000.00', currency: 'INR' });
    assert.deepEqual([saved.policy.mode, saved.policy.thresholdAmount, saved.policy.currency, saved.policy.revision],
      ['threshold', '50000.00', 'INR', 1]);
    assert.deepEqual(saved.approvers.map(row => row.id), [admin.id]);
    assert.equal(await db('audit_logs').where({ module: 'approvals', action: 'approval_policy_configured' }).count('* as n').first()
      .then(row => Number(row.n)), 1);
    await rejectsWith(() => save(admin, { mode: 'disabled', expectedRevision: null }), 409, 'APPROVAL_POLICY_CHANGED');
    // A refresh reads the same saved policy.
    assert.deepEqual((await approvals.settings(admin)).policy, saved.policy);

    // Configured: only the approval-policy item clears; the Draft itself is untouched and gains no verified cost.
    const configured = (await subscriptions.get(draftId, {})).purchaseReadiness;
    assert.deepEqual(missing(configured), [...incompleteInputs, 'approval']);
    assert.equal(configured.items.find(item => item.key === 'approval').detail, 'Not submitted for approval yet.');
    const vendor = await vendorOf();
    assert.equal(vendor.verifiedMonthlyCost, null);
    assert.deepEqual(vendor.sourceMonthlyEstimate, [{ currency: 'USD', amount: '42.64' }]);
    assert.ok(!vendor.verifiedCostReasons.some(reason => reason.code.startsWith('approval_policy')));
    assert.ok(vendor.verifiedCostReasons.some(reason => reason.code === 'purchase_not_submitted'));
    assert.deepEqual(await draftSnapshot(db, draftId), before, 'Configuration and readiness reads never change the Draft.');

    // The editor omits verified when its checkbox is unchecked.
    const input = {
      subscriptionName: 'One-time quote', vendorId, productId: before.subscription.product_id, billingCycle: 'one_time',
      purchaseDraft: { pricingModel: 'fixed', fixedPrice: '42.64', currency: 'USD' },
    };
    const options = { userId: admin.id };
    const oneTime = await subscriptions.createDraft(readDraft(input), options);
    const reopened = await subscriptions.get(oneTime.id, {});
    const check = (item, key) => item.purchaseReadiness.items.find(entry => entry.key === key);
    assert.equal(reopened.renewalDate, null);
    assert.equal(check(reopened, 'renewalDate').done, true);
    assert.equal(check(reopened, 'renewalDate').detail, 'One-time purchases do not renew.');
    assert.equal(check(reopened, 'price').done, false);
    assert.equal(check(reopened, 'currency').done, true);
    assert.equal(check(reopened, 'currency').detail, 'USD');
    assert.equal(check(reopened, 'documents').done, false);
    assert.match(check(reopened, 'price').detail, /saved purchase price is unverified/u);

    await subscriptions.updateDraft(oneTime.id, readDraft({
      ...input, revision: reopened.revision, purchaseDraft: { ...input.purchaseDraft, verified: true },
    }), options);
    const verified = await subscriptions.get(oneTime.id, {});
    assert.equal(check(verified, 'price').done, true);
    assert.equal(check(verified, 'price').detail, null);
    assert.equal(verified.status, 'draft');
    assert.equal(verified.verifiedMonthlyCost, null);
    assert.deepEqual(await draftSnapshot(db, draftId), before, 'Readiness changes do not post prices or start approvals.');
  } finally {
    await db?.destroy();
    if (created) await owner.raw('DROP DATABASE ??', [schema]);
    await owner.destroy();
  }
});
