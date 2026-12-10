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
const { allocate } = require('../src/modules/licenses/license-allocation-mutations.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');

async function migrateFixture(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      // Staging retirement is explicitly restricted to the original main schema by design.
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

async function fixtureAccounts(db) {
  const rolePermissions = {
    admin: ['dashboard.admin.view', 'settings.manage', 'requests.monitor', 'licenses.view'],
    it_manager: ['requests.submit', 'subscriptions.update', 'subscriptions.view', 'licenses.view'],
    business_user: ['dashboard.business_user.view'],
  };
  const roles = {};
  for (const code of Object.keys(rolePermissions)) {
    const [id] = await db('roles').insert({ code, name: code });
    roles[code] = id;
  }
  const permissionIds = new Map();
  for (const [role, permissions] of Object.entries(rolePermissions)) {
    for (const code of permissions) {
      if (!permissionIds.has(code)) {
        const [id] = await db('permissions').insert({ code });
        permissionIds.set(code, id);
      }
      await db('role_permissions').insert({ role_id: roles[role], permission_id: permissionIds.get(code) });
    }
  }
  async function user(tag, role) {
    const [employeeId] = await db('employees').insert({ employee_code: 'APPROVAL-' + tag,
      full_name: 'Approval Fixture ' + tag, work_email: tag.toLowerCase() + '@example.invalid' });
    const [id] = await db('users').insert({ employee_id: employeeId, role_id: roles[role],
      status: 'active', password_hash: 'fixture-disabled' });
    return { id, role };
  }
  return {
    roles, manager: await user('MANAGER', 'it_manager'), otherManager: await user('OTHER-MANAGER', 'it_manager'),
    approver: await user('APPROVER', 'admin'), auditor: await user('AUDITOR', 'admin'),
    buh: await user('BUH', 'business_user'),
  };
}

async function purchaseFixture(db, manager) {
  const [buhId] = await db('buh_master').insert({ buh_code: 'APPROVAL-BUH' });
  const [divisionId] = await db('divisions').insert({ division_name: 'Approval Division', buh_id: buhId });
  const [departmentId] = await db('departments').insert({ department_name: 'Approval Department', division_id: divisionId });
  const [vendorId] = await db('vendors').insert({ vendor_name: 'Approval Fixture Vendor' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Approval Fixture Software' });
  const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Approval Product' });
  const [licenseTypeId] = await db('license_types').insert({ code: 'APPROVAL-SEAT', name: 'Approval Seat', is_exclusive: false });
  const [[dates]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
    "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 3 MONTH), '%Y-%m-%d') AS renewalDate");
  const subscriptions = createSubscriptionService(createSubscriptionRepository(() => db));
  const options = { userId: manager.id, nonDomainOnly: true };
  const { employee_id: ownerEmployeeId } = await db('users').where({ id: manager.id }).first('employee_id');
  await db('employees').where({ id: ownerEmployeeId }).update({ department_id: departmentId });

  async function draft(name) {
    const fields = { subscriptionName: name, vendorId, productId, billingCycle: 'quarterly', scopeType: 'department', scopeId: departmentId,
      ownerEmployeeId, responsibleManagerUserId: manager.id, startDate: dates.today, billingStartDate: dates.today };
    const item = await subscriptions.createDraft(fields, options);
    return { id: item.id, fields };
  }

  async function payload(saved, currency = 'USD') {
    const item = await subscriptions.get(saved.id, options);
    return {
      revision: item.revision, planName: 'Reviewed plan', purchasedQuantity: 3, licenseTypeId, billingCycle: 'quarterly',
      effectiveFrom: dates.today, renewalDate: dates.renewalDate, currency, unitPrice: '10.01', discountAmount: '0.01',
      taxPercentage: '18', verified: true, reason: 'Reviewed purchase evidence',
    };
  }

  return { draft, payload, subscriptions, options, departmentId, today: dates.today };
}

function denied(error) {
  return error != null && Number.isInteger(error.status) && error.status >= 400 && error.status < 500;
}

test('isolated MySQL approval rules and decisions preserve requests, audit, notifications and business state', {
  skip: process.env.APPROVALS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for approval fixtures.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'approvals_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;

  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    const [[identity]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(identity.selected, schema);
    await migrateFixture(db);
    const { roles, manager, otherManager, approver, auditor, buh } = await fixtureAccounts(db);
    const { draft, payload, subscriptions, options, departmentId, today } = await purchaseFixture(db, manager);
    const approvals = createApprovalsService({ database: () => db });
    const status = async id => (await db('subscriptions').where({ id }).first('status')).status;
    const requestRows = id => db('approval_requests').where('subscription_id', id).orderBy('id');
    const history = id => db('approval_history').where('approval_request_id', id).orderBy('id');
    const count = async table => Number((await db(table).count('* as count').first()).count);

    async function savePolicy(mode, { thresholdAmount = null, currency = null, ids = [approver.id] } = {}) {
      const policy = await db('app_settings').where('setting_key', 'purchase_approval').first('revision');
      return approvals.saveSettings(approver, { mode, thresholdAmount, currency, approverUserIds: ids,
        expectedRevision: policy?.revision ?? null });
    }

    async function submit(saved, actor = manager, currency = 'USD') {
      return approvals.submitSubscription(actor, saved.id, await payload(saved, currency));
    }

    async function lastRequest(saved) {
      return (await requestRows(saved.id)).at(-1);
    }

    const unconfigured = await draft('Unconfigured workflow');
    await assert.rejects(submit(unconfigured), { code: 'APPROVAL_POLICY_UNCONFIGURED' });
    assert.equal(await status(unconfigured.id), 'draft');
    assert.equal(await count('approval_requests'), 0);
    await assert.rejects(async () => approvals.list(buh, {}), { status: 403 });
    await assert.rejects(async () => approvals.saveSettings(manager, { mode: 'disabled', approverUserIds: [], expectedRevision: null }),
      { status: 403 });

    await savePolicy('threshold', { thresholdAmount: '35.42', currency: 'USD' });
    const foreignCurrency = await draft('Unsupported threshold currency');
    await assert.rejects(submit(foreignCurrency, manager, 'EUR'), denied);
    assert.equal(await status(foreignCurrency.id), 'draft');
    const equality = await draft('Threshold equality');
    await submit(equality);
    assert.equal(await status(equality.id), 'active', 'The threshold is exceeded only by a strictly larger contract total.');
    assert.equal((await requestRows(equality.id)).length, 0);
    const activatedWithoutRequest = await db('subscription_license_pools').where('subscription_id', equality.id).first('id');
    assert.ok(activatedWithoutRequest);

    await savePolicy('threshold', { thresholdAmount: '35.41', currency: 'USD' });
    const qualifying = await draft('Threshold pending');
    await submit(qualifying);
    const qualified = await lastRequest(qualifying);
    assert.equal(qualified.status, 'pending');
    assert.equal(qualified.requested_amount, '35.42');
    assert.equal(await status(qualifying.id), 'pending_approval');
    const pendingSnapshot = typeof qualified.snapshot === 'string' ? qualified.snapshot : JSON.stringify(qualified.snapshot);
    const duplicate = { ...qualified, snapshot: pendingSnapshot };
    for (const column of ['id', 'pending_target']) delete duplicate[column];
    await assert.rejects(db('approval_requests').insert(duplicate), { code: 'ER_DUP_ENTRY' });
    await approvals.withdrawSubscription(manager, qualifying.id, { remarks: 'Withdrew a threshold request' });

    await savePolicy('always_required');
    await db('users').where('id', approver.id).update({ status: 'disabled' });
    const nobody = await draft('No eligible approver');
    await assert.rejects(submit(nobody), { code: 'APPROVAL_AUTHORITY_UNCONFIGURED' });
    assert.equal(await status(nobody.id), 'draft');
    await db('users').where('id', approver.id).update({ status: 'active' });

    const lifecycle = await draft('Decision lifecycle fixture');
    const race = await Promise.allSettled([submit(lifecycle), submit(lifecycle)]);
    assert.equal(race.filter(outcome => outcome.status === 'fulfilled').length, 1,
      race.filter(outcome => outcome.status === 'rejected').map(outcome => outcome.reason.message).join(' | '));
    const original = await lastRequest(lifecycle);
    assert.equal(await status(lifecycle.id), 'pending_approval');
    assert.equal((await requestRows(lifecycle.id)).length, 1);
    assert.equal((await history(original.id))[0].action, 'submitted');
    assert.equal((await db('notification_logs').where('recipient_user_id', approver.id).where('record_id', original.id)).length, 1);
    assert.equal((await db('notification_logs').where('recipient_user_id', auditor.id).where('record_id', original.id)).length, 0);

    const page = await approvals.list(manager, { q: 'lifecycle', departmentId, sort: 'subscriptionName', pageSize: 1 });
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].id, String(original.id));
    assert.equal(page.pagination.total, 1);

    const exactSearchFilters = { status: 'pending', requestType: 'subscription', page: 99, pageSize: 1 };
    for (const q of ['Subscription #' + lifecycle.id, 'request # ' + original.id, String(original.id)]) {
      const exactPage = await approvals.list(approver, { ...exactSearchFilters, q });
      assert.deepEqual(exactPage.items.map(item => item.id), [String(original.id)]);
      assert.deepEqual(exactPage.pagination, { total: 1, totalPages: 1, pageSize: 1, page: 1 });
    }
    const targetSearch = { q: 'Subscription #' + lifecycle.id };
    assert.equal((await approvals.list(approver, { ...targetSearch, status: 'approved' })).pagination.total, 0);
    assert.equal((await approvals.list(approver, { ...targetSearch, requestType: 'renewal' })).pagination.total, 0);
    assert.equal((await approvals.list(otherManager, targetSearch)).pagination.total, 0);
    assert.equal((await approvals.list(approver, { q: 'Subscription #' + nobody.id })).pagination.total, 0);
    for (const q of ['Subscription #4294967296', 'Request #18446744073709551616']) {
      await assert.rejects(async () => approvals.list(approver, { q }), { status: 400, code: 'INVALID_APPROVAL_INPUT' });
    }

    const visible = await approvals.detail(manager, original.id);
    const own = visible.item ?? visible;
    assert.equal(own.snapshot.planName, 'Reviewed plan');
    assert.equal(own.snapshot.purchase, undefined);
    assert.equal(own.snapshot.revision, undefined);
    assert.equal(own.actions.withdraw, true);
    assert.equal(own.actions.approve, false);
    assert.equal((await approvals.list(otherManager, {})).items.length, 0);
    await assert.rejects(async () => approvals.detail(otherManager, original.id), denied);
    await assert.rejects(async () => approvals.decide(otherManager, original.id, 'withdraw', {}), denied);
    await assert.rejects(async () => approvals.decide(manager, original.id, 'approve', {}), { status: 403 });
    await assert.rejects(async () => approvals.decide(auditor, original.id, 'approve', {}), { status: 403 });

    // An operator promoted after submission still cannot approve their own original request.
    await db('users').where('id', manager.id).update({ role_id: roles.admin });
    await savePolicy('always_required', { ids: [approver.id, manager.id] });
    await assert.rejects(async () => approvals.decide({ id: manager.id, role: 'admin' }, original.id, 'approve', {}), { status: 403 });
    await db('users').where('id', manager.id).update({ role_id: roles.it_manager });
    await savePolicy('always_required');
    assert.equal((await lastRequest(lifecycle)).status, 'pending');
    assert.equal(await status(lifecycle.id), 'pending_approval');

    await assert.rejects(async () => approvals.decide(approver, original.id, 'return', { remarks: 'Short' }), { status: 400 });
    await approvals.decide(approver, original.id, 'return', { remarks: 'Correct the quarterly purchase evidence.' });
    assert.equal(await status(lifecycle.id), 'draft');
    assert.equal((await lastRequest(lifecycle)).status, 'returned');
    await subscriptions.updateDraft(lifecycle.id, { ...lifecycle.fields, subscriptionName: 'Corrected lifecycle fixture' }, options);
    await submit(lifecycle);
    const retry = await lastRequest(lifecycle);
    assert.notEqual(retry.id, original.id);
    assert.equal((await history(retry.id))[0].action, 'resubmitted');
    await assert.rejects(async () => approvals.decide(approver, retry.id, 'reject', {}), { status: 400 });
    await approvals.decide(approver, retry.id, 'reject', { remarks: 'Reject duplicate vendor paperwork.' });
    assert.equal(await status(lifecycle.id), 'draft');
    await submit(lifecycle);
    const withdrawal = await lastRequest(lifecycle);
    await approvals.withdrawSubscription(manager, lifecycle.id, { remarks: 'Will submit corrected documents.' });
    assert.equal((await lastRequest(lifecycle)).status, 'withdrawn');
    assert.equal(await status(lifecycle.id), 'draft');

    await submit(lifecycle);
    const final = await lastRequest(lifecycle);
    const previousHistory = await count('approval_history');
    const initialFinance = await count('subscription_financial_history');
    const initialPools = await count('subscription_license_pools');
    await db.raw("CREATE TRIGGER fixture_reject_notification BEFORE INSERT ON notification_logs FOR EACH ROW " +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Isolated notification failure'");
    try {
      await assert.rejects(async () => approvals.decide(approver, final.id, 'approve', {}), /Isolated notification failure/u);
      assert.equal((await lastRequest(lifecycle)).status, 'pending');
      assert.equal(await status(lifecycle.id), 'pending_approval');
      assert.equal(await count('approval_history'), previousHistory);
      assert.equal(await count('subscription_financial_history'), initialFinance);
      assert.equal(await count('subscription_license_pools'), initialPools);
    } finally {
      await db.raw('DROP TRIGGER fixture_reject_notification');
    }

    const decisions = await Promise.allSettled([
      approvals.decide(approver, final.id, 'approve', {}),
      approvals.decide(approver, final.id, 'approve', {}),
    ]);
    assert.equal(decisions.filter(outcome => outcome.status === 'fulfilled').length, 1,
      decisions.filter(outcome => outcome.status === 'rejected').map(outcome => outcome.reason.message).join(' | '));
    assert.equal((await lastRequest(lifecycle)).status, 'approved');
    assert.equal(await status(lifecycle.id), 'active');
    assert.equal(await count('subscription_financial_history'), initialFinance + 1);
    assert.equal(await count('subscription_license_pools'), initialPools + 1);
    assert.equal(await count('subscription_cost_allocations'), 0, 'Purchase approval must never post official monthly expenditure.');
    const pool = await db('subscription_license_pools').where('subscription_id', lifecycle.id).first('id', 'status', 'purchased_quantity');
    assert.equal(pool.status, 'active');
    assert.equal(pool.purchased_quantity, 3);
    const period = await db('subscription_financial_history as f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
      .where('t.subscription_id', lifecycle.id).first('f.total_amount', 'f.monthly_equivalent', 'f.changed_by');
    assert.deepEqual(period, { total_amount: '35.42', monthly_equivalent: '10.01', changed_by: approver.id });
    const [employeeId] = await db('employees').insert({ employee_code: 'APPROVAL-ALLOCATE-SEAT', full_name: 'Approved Seat Fixture',
      work_email: 'approval-seat@example.invalid', department_id: departmentId });
    const allocation = await db.transaction(tx => allocate(tx, { poolId: pool.id, employeeId, actorUserId: approver.id,
      effectiveDate: today, reason: 'Allocate a seat after purchase approval' }));
    assert.deepEqual(await db('license_allocations').where('id', allocation).first('subscription_id', 'status', 'seat_number'),
      { subscription_id: lifecycle.id, status: 'allocated', seat_number: 1 });
    const closingEvents = await history(final.id);
    assert.deepEqual(closingEvents.map(row => row.action), ['resubmitted', 'approved']);
    assert.equal(closingEvents[1].actor_user_id, approver.id);
    assert.equal((await db('audit_logs').where('approval_history_id', closingEvents[1].id)).length, 1);
    assert.equal((await db('notification_logs').where('approval_history_id', closingEvents[1].id)).length, 1);
    await assert.rejects(db('approval_history').where('id', closingEvents[1].id).update({ remarks: 'Rewrite' }), /immutable/u);
    await assert.rejects(db('approval_history').where('id', closingEvents[1].id).delete(), /immutable/u);
    await assert.rejects(db('approval_requests').where('id', final.id).update({ remarks: 'Rewrite decision' }), /immutable/u);
    assert.deepEqual((await requestRows(lifecycle.id)).map(row => row.status), ['returned', 'rejected', 'withdrawn', 'approved']);
    const subscriptionTimeline = await approvals.subscriptionHistory(manager, lifecycle.id);
    assert.equal((subscriptionTimeline.items ?? subscriptionTimeline).length, 4);
    assert.notEqual(withdrawal.id, final.id);

    const inbox = await approvals.notifications(manager);
    assert.ok(inbox.unreadCount > 0);
    const lastNotice = inbox.items[0];
    await assert.rejects(async () => approvals.markNotificationRead(otherManager, lastNotice.id), denied);
    await approvals.markNotificationRead(manager, lastNotice.id);
    assert.ok((await db('notification_logs').where('id', lastNotice.id).first('read_at')).read_at);

    await savePolicy('disabled', { ids: [] });
    const explicitlyDisabled = await draft('Disabled policy workflow');
    await submit(explicitlyDisabled);
    assert.equal(await status(explicitlyDisabled.id), 'active');
    assert.deepEqual(await requestRows(explicitlyDisabled.id), []);

    const [websiteCategoryId] = await db('product_categories').insert({ category_name: 'Website Services' });
    const [websiteProductId] = await db('products').insert({
      vendor_id: explicitlyDisabled.fields.vendorId, category_id: websiteCategoryId, product_name: 'Fixture hosted website',
    });
    const website = await subscriptions.createDraft({ ...explicitlyDisabled.fields,
      productId: websiteProductId, subscriptionName: 'Imported website requires Finance review', billingCycle: 'yearly',
    }, options);
    const notes = packDraftNotes({ scopeType: 'department' }, null, {
      recordType: 'website_tracking',
      workbookSources: [{ sourceKey: 'ROW-008', values: { Renewal: 'Yearly', 'Yearly INR Amount': 2400, 'Yearly USD Amount': 30 } }],
    });
    await db('subscriptions').where('id', website.id).update({ internal_notes: notes });
    const [[websiteDates]] = await db.raw("SELECT DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 1 YEAR), '%Y-%m-%d') AS renewal");
    const websitePurchase = {
      revision: (await subscriptions.get(website.id, options)).revision,
      planName: 'Fixture annual hosting', licenseTypeId: null, purchasedQuantity: 0, pricingModel: 'fixed',
      billingCycle: 'yearly', currency: 'INR', fixedPrice: '2400.00', effectiveFrom: today,
      renewalDate: websiteDates.renewal, verified: true, reason: 'Verified fixture hosting contract',
    };
    const submitWebsite = () => approvals.submitSubscription(manager, website.id, websitePurchase);
    const openingHistory = () => db('subscription_financial_history as f')
      .join('subscription_terms as term', 'term.id', 'f.subscription_term_id').where('term.subscription_id', website.id)
      .first('f.currency', 'f.total_amount', 'f.monthly_equivalent', 'f.pricing_model', 'f.quantity');
    await assert.rejects(submitWebsite(), { code: 'APPROVAL_POLICY_UNCONFIGURED' });
    assert.equal(await status(website.id), 'draft');
    assert.deepEqual(await requestRows(website.id), []);
    assert.equal(await openingHistory(), undefined);

    await savePolicy('threshold', { thresholdAmount: '10000.00', currency: 'INR' });
    const websitePending = await submitWebsite();
    assert.equal(websitePending.subscriptionStatus, 'pending_approval');
    assert.equal(await status(website.id), 'pending_approval');
    assert.equal(await openingHistory(), undefined);
    await approvals.decide(approver, websitePending.item.id, 'approve', {});
    assert.equal(await status(website.id), 'active');
    assert.deepEqual(await openingHistory(), {
      currency: 'INR', total_amount: '2400.00', monthly_equivalent: '200.00', pricing_model: 'fixed', quantity: 0,
    });
    assert.equal(await db('subscription_license_pools').where('subscription_id', website.id).first('id'), undefined);
    assert.equal((await db('subscriptions').where('id', website.id).first('internal_notes')).internal_notes, notes);

    await savePolicy('always_required', { ids: [approver.id, auditor.id] });
    const adminDraft = await draft('Admin submission subject to configured approval');
    const beforeAdminSubmission = [
      await count('subscription_financial_history'), await count('subscription_license_pools'),
    ];
    const adminPending = await submit(adminDraft, auditor);
    assert.equal(adminPending.subscriptionStatus, 'pending_approval');
    await assert.rejects(approvals.decide(auditor, adminPending.item.id, 'approve', {}), { code: 'APPROVAL_SELF_DECISION' });
    assert.deepEqual([
      await count('subscription_financial_history'), await count('subscription_license_pools'),
    ], beforeAdminSubmission);
    await approvals.decide(approver, adminPending.item.id, 'approve', {});
    assert.equal(await status(adminDraft.id), 'active');
  } finally {
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
