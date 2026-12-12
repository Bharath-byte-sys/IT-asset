'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionPurchaseService } = require('../src/modules/subscriptions/subscription-purchase.service.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');

test('isolated MySQL lets the saved policy give IT Admins direct activation without an approval record', {
  skip: process.env.ADMIN_DIRECT_ACTIVATION_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const { database: _main, ...connection } = config.connection;
  const schema = 'admin_direct_fixture_' + randomBytes(6).toString('hex');
  const server = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  try {
    await server.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    const directory = path.resolve(__dirname, '../database/migrations');
    await db.migrate.latest({ migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    } });

    const [buh] = await db('buh_master').insert({ buh_code: 'DIRECT-BUH' });
    const [division] = await db('divisions').insert({ division_name: 'Direct Division', buh_id: buh });
    const [department] = await db('departments').insert({ department_name: 'Direct Department', division_id: division });
    const grants = {
      admin: ['dashboard.admin.view', 'settings.manage', 'licenses.view', 'requests.monitor'],
      it_manager: ['subscriptions.view', 'subscriptions.create', 'subscriptions.update', 'requests.submit'],
    };
    const roles = {};
    for (const [code, codes] of Object.entries(grants)) {
      [roles[code]] = await db('roles').insert({ code, name: code });
      await db('permissions').insert(codes.map(value => ({ code: value }))).onConflict('code').ignore();
      const ids = await db('permissions').whereIn('code', codes).pluck('id');
      await db('role_permissions').insert(ids.map(id => ({ role_id: roles[code], permission_id: id }))).onConflict().ignore();
    }
    const people = {};
    for (const [key, role] of [['admin', 'admin'], ['otherAdmin', 'admin'], ['manager', 'it_manager']]) {
      const [employee] = await db('employees').insert({ employee_code: 'DIRECT-' + key, full_name: 'Direct ' + key,
        work_email: key + '@direct.example.invalid', department_id: department });
      const [id] = await db('users').insert({ employee_id: employee, role_id: roles[role], status: 'active', password_hash: 'fixture-disabled' });
      people[key] = { id, employee, role };
    }
    const [vendorId] = await db('vendors').insert({ vendor_name: 'Direct Vendor' });
    const [software] = await db('product_categories').insert({ category_name: 'Direct Software' });
    const [domains] = await db('product_categories').insert({ category_name: 'Domain Registration' });
    const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: software, product_name: 'Direct Product' });
    const [domainProduct] = await db('products').insert({ vendor_id: vendorId, category_id: domains, product_name: 'Direct Domain' });
    const [licenseTypeId] = await db('license_types').insert({ code: 'DIRECT-SEAT', name: 'Direct Seat', is_exclusive: false });
    const [[dates]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
      "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 30 DAY), '%Y-%m-%d') AS renewal");

    const subscriptions = createSubscriptionService(createSubscriptionRepository(() => db));
    const purchase = createSubscriptionPurchaseService(() => db);
    const approvals = createApprovalsService({ database: () => db });
    const audit = { ipAddress: '127.0.0.1' };
    const activate = (saved, actor = people.admin) => purchase.activate(saved.id, saved.body, actor.id, audit);
    const reload = async id => {
      const item = await subscriptions.get(id, { nonDomainOnly: true, userId: people.admin.id });
      return item.revision;
    };
    const draft = async (name, fields = {}) => {
      const made = await subscriptions.createDraft({ subscriptionName: name, vendorId, productId, billingCycle: 'monthly',
        scopeType: 'department', scopeId: department, ownerEmployeeId: people.manager.employee,
        responsibleManagerUserId: people.manager.id, startDate: dates.today, billingStartDate: dates.today,
        planName: 'Direct Plan', renewalDate: dates.renewal, ...fields },
      { userId: people.admin.id, nonDomainOnly: true, ...audit });
      return { id: made.id, body: { revision: await reload(made.id), planName: 'Direct Plan', licenseTypeId,
        purchasedQuantity: 5, currency: 'INR', billingCycle: 'monthly', effectiveFrom: dates.today,
        renewalDate: dates.renewal, pricingModel: 'per_seat', unitPrice: '20.00', verified: true, reason: 'Direct contract' } };
    };
    const state = async id => ({
      status: (await db('subscriptions').where({ id }).first('status')).status,
      periods: await db('subscription_financial_history as f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
        .where('t.subscription_id', id).select('f.id', 'f.total_amount as total', 'f.quantity', 'f.changed_by as actor'),
      pools: await db('subscription_license_pools').where({ subscription_id: id }).select('id', 'purchased_quantity as quantity', 'status'),
      requests: await db('approval_requests').where({ subscription_id: id }).select('status', 'decision_actor_user_id as decider'),
    });
    const untouched = async id => {
      assert.deepEqual(await state(id), { status: 'draft', periods: [], pools: [], requests: [] });
      assert.equal(await db('audit_logs').where({ module: 'subscriptions', record_id: id }).where('action', 'like', '%activated%').first('id'), undefined);
    };
    const savePolicy = async values => {
      const { policy } = await approvals.settings(people.admin);
      return approvals.saveSettings(people.admin, { approverUserIds: [people.admin.id], expectedRevision: policy?.revision ?? null, ...values });
    };
    await savePolicy({ mode: 'always_required' });

    await t.test('the existing policy still refuses direct activation', async () => {
      const saved = await draft('Policy unchanged');
      await assert.rejects(activate(saved), { code: 'PURCHASE_APPROVAL_REQUIRED' });
      await untouched(saved.id);
    });

    await t.test('the policy change is revisioned, audited and limited to an authorized Admin', async () => {
      assert.throws(() => approvals.saveSettings(people.manager, { mode: 'always_required', adminDirectActivation: true,
        approverUserIds: [people.admin.id], expectedRevision: 1 }), { status: 403 });
      await assert.rejects(approvals.saveSettings(people.admin, { mode: 'always_required', adminDirectActivation: true,
        approverUserIds: [people.admin.id], expectedRevision: 9 }), { code: 'APPROVAL_POLICY_CHANGED' });
      const { policy } = await savePolicy({ mode: 'always_required', adminDirectActivation: true });
      assert.equal(policy.adminDirectActivation, true);
      assert.equal(policy.revision, 2);
      const event = await db('audit_logs').where({ action: 'approval_policy_configured' }).orderBy('id', 'desc').first('previous_values', 'new_values');
      assert.equal(event.previous_values.adminDirectActivation, undefined);
      assert.equal(event.new_values.adminDirectActivation, true);
    });

    await t.test('an Admin activates once, with complete history and no approval decision', async () => {
      const saved = await draft('Direct activation');
      await untouched(saved.id);
      const attempts = await Promise.allSettled([activate(saved), activate(saved, people.otherAdmin)]);
      const done = attempts.filter(result => result.status === 'fulfilled');
      assert.equal(done.length, 1);
      assert.equal(attempts.find(result => result.status === 'rejected').reason.status, 409);
      const actual = await state(saved.id);
      assert.equal(actual.status, 'active');
      assert.equal(actual.periods.length, 1);
      assert.equal(actual.periods[0].total, '100.00');
      assert.deepEqual(actual.pools.map(({ quantity, status }) => ({ quantity, status })), [{ quantity: 5, status: 'active' }]);
      assert.deepEqual(actual.requests, []);
      assert.equal((await db('license_pool_capacity_history').where({ license_pool_id: actual.pools[0].id })).length, 1);
      const events = await db('audit_logs').where({ module: 'subscriptions', record_id: saved.id }).where('action', 'like', '%activated%');
      assert.equal(events.length, 1);
      assert.equal(events[0].actor_user_id, actual.periods[0].actor);
      const { previous_values: before, new_values: after } = events[0];
      assert.equal(before.status, 'draft');
      assert.deepEqual([after.status, after.activationMethod, after.policyMode, after.policyRevision, after.financialPeriodId, after.licensePoolId],
        ['active', 'admin_direct', 'always_required', 2, actual.periods[0].id, actual.pools[0].id]);
      assert.equal(Number((await db('approval_history').count('* as n').first()).n), 0);
      await assert.rejects(activate(saved), { status: 409 });
      assert.deepEqual(await state(saved.id), actual);
    });

    await t.test('incomplete or unauthorized activation leaves the Draft unchanged', async () => {
      const missing = await draft('Missing manager', { responsibleManagerUserId: null });
      await assert.rejects(activate(missing), /responsible IT Manager/u);
      await untouched(missing.id);
      const saved = await draft('Validation');
      for (const patch of [{ verified: false }, { purchasedQuantity: 0 }, { licenseTypeId: null }, { reason: '' }]) {
        assert.ok(await purchase.activate(saved.id, { ...saved.body, ...patch }, people.admin.id, audit).then(() => false, () => true));
      }
      await assert.rejects(purchase.activate(saved.id, { ...saved.body, revision: 'f'.repeat(64) }, people.admin.id, audit), { status: 409 });
      await assert.rejects(activate(saved, people.manager), { code: 'PURCHASE_APPROVAL_REQUIRED' });
      await untouched(saved.id);
      await db('users').where({ id: people.otherAdmin.id }).update({ status: 'disabled' });
      await assert.rejects(activate(saved, people.otherAdmin), { code: 'PURCHASE_APPROVAL_REQUIRED' });
      await db('users').where({ id: people.otherAdmin.id }).update({ status: 'active' });
      await untouched(saved.id);
    });

    await t.test('a failed audit write rolls back the status, financial history and pool', async () => {
      const saved = await draft('Atomic activation');
      await db.raw("CREATE TRIGGER fail_activation_audit BEFORE INSERT ON audit_logs FOR EACH ROW BEGIN " +
        "IF NEW.action = 'opening_purchase_activated' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit unavailable'; END IF; END");
      try {
        await assert.rejects(activate(saved), /audit unavailable/u);
      } finally {
        await db.raw('DROP TRIGGER fail_activation_audit');
      }
      await untouched(saved.id);
      assert.equal((await activate(saved)).status, 'active');
    });

    await t.test('an IT Manager still needs a different authorized Admin', async () => {
      const saved = await draft('Manager approval');
      const submitted = await approvals.submitSubscription(people.manager, saved.id, saved.body, audit);
      assert.equal(submitted.subscriptionStatus, 'pending_approval');
      await assert.rejects(activate(saved), { status: 409 }, 'Direct activation cannot bypass a pending decision.');
      assert.throws(() => approvals.decide(people.manager, submitted.item.id, 'approve', {}), { status: 403 });
      await assert.rejects(approvals.decide(people.otherAdmin, submitted.item.id, 'approve', {}), { status: 403 });
      assert.deepEqual((await state(saved.id)).periods, []);
      await approvals.decide(people.admin, submitted.item.id, 'approve', {}, audit);
      const actual = await state(saved.id);
      assert.deepEqual([actual.status, actual.periods.length, actual.pools.length], ['active', 1, 1]);
      assert.deepEqual(actual.requests, [{ status: 'approved', decider: people.admin.id }]);

      await savePolicy({ mode: 'always_required', adminDirectActivation: true, approverUserIds: [people.admin.id, people.otherAdmin.id] });
      const own = await draft('Admin request');
      const request = await approvals.submitSubscription(people.admin, own.id, own.body, audit);
      await assert.rejects(approvals.decide(people.admin, request.item.id, 'approve', {}), { code: 'APPROVAL_SELF_DECISION' });
      assert.equal((await state(own.id)).status, 'pending_approval');
    });

    await t.test('imported purchases keep their separate Finance approval', async () => {
      const saved = await draft('Imported purchase');
      const notes = JSON.stringify({ organizationWide: false, provenance: { workbookSource: { sourceKey: 'fixture:1', values: {} } } });
      await db('subscriptions').where({ id: saved.id }).update({ internal_notes: '\n[AssetCentral subscription draft v1]\n' + notes });
      saved.body.revision = await reload(saved.id);
      await assert.rejects(activate(saved), { code: 'PURCHASE_APPROVAL_REQUIRED' });
      await untouched(saved.id);
    });

    await t.test('domains still need matching invoice evidence', async () => {
      const options = { userId: people.admin.id, domainOnly: true, includeInternalNotes: true, ...audit };
      const { id } = await subscriptions.createDraft({ subscriptionName: 'direct.example.test', vendorId, productId: domainProduct,
        billingCycle: 'monthly', scopeType: 'department', scopeId: department, ownerEmployeeId: people.manager.employee,
        responsibleManagerUserId: people.manager.id, startDate: dates.today, renewalDate: dates.renewal }, options);
      const body = { revision: (await subscriptions.get(id, options)).revision, planName: null, licenseTypeId: null, purchasedQuantity: 0,
        pricingModel: 'fixed', fixedPrice: '120.00', currency: 'INR', billingCycle: 'monthly', effectiveFrom: dates.today,
        renewalDate: dates.renewal, verified: true, reason: 'Registrar invoice' };
      await assert.rejects(activate({ id, body }), /invoice/iu);
      await untouched(id);
      const [invoice] = await db('subscription_invoices').insert({ subscription_id: id, invoice_number: 'REG-1',
        invoice_date: dates.today, currency: 'INR', invoice_amount: '120.00' });
      await db('subscription_documents').insert({ subscription_id: id, document_type: 'invoice', invoice_id: invoice,
        original_filename: 'reg.pdf', storage_key: randomUUID(), mime_type: 'application/pdf', file_size_bytes: 10,
        sha256: 'a'.repeat(64), uploaded_by: people.admin.id });
      assert.equal((await activate({ id, body })).status, 'active');
      const actual = await state(id);
      assert.deepEqual([actual.status, actual.periods.length, actual.pools, actual.requests], ['active', 1, [], []]);
      const event = await db('audit_logs').where({ action: 'domain_purchase_verified_and_activated', record_id: id }).first('new_values');
      assert.deepEqual([event.new_values.activationMethod, event.new_values.approvalRequestId], ['admin_direct', null]);
    });

    await t.test('turning the setting off restores the approval requirement', async () => {
      await savePolicy({ mode: 'threshold', thresholdAmount: '10.00', currency: 'INR', adminDirectActivation: true,
        approverUserIds: [people.admin.id, people.otherAdmin.id] });
      assert.equal((await activate(await draft('Above threshold'))).status, 'active');
      await savePolicy({ mode: 'always_required', approverUserIds: [people.admin.id, people.otherAdmin.id] });
      const saved = await draft('Setting removed');
      await assert.rejects(activate(saved), { code: 'PURCHASE_APPROVAL_REQUIRED' });
      await untouched(saved.id);
    });
  } finally {
    await db.destroy();
    try {
      if (created) await server.raw('DROP DATABASE ??', [schema]);
    } finally {
      await server.destroy();
    }
  }
});
