'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { createAuthRepository } = require('../src/modules/auth/auth.repository.js');
const { createAuthService, hashPassword } = require('../src/modules/auth/auth.service.js');
const { createLicenseAllocationRepository } = require('../src/modules/licenses/license-allocation.repository.js');
const { createLicenseAllocationService } = require('../src/modules/licenses/license-allocation.service.js');
const { jobKeys, runNotificationJobs } = require('../src/modules/notifications/notification-jobs.js');
const { createSubscriptionLifecycleRoutes } = require('../src/modules/subscription-lifecycle/subscription-lifecycle.routes.js');
const { createSubscriptionLifecycleService } = require('../src/modules/subscription-lifecycle/subscription-lifecycle.service.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionPurchaseService } = require('../src/modules/subscriptions/subscription-purchase.service.js');
const { createApprovalRoutes } = require('../src/modules/approvals/approvals.routes.js');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service.js');
const { createSubscriptionRoutes } = require('../src/modules/subscriptions/subscription.routes.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');
const { noteMarker, readDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');

const origin = 'http://localhost:5173';
const password = 'Subscription lifecycle fixture!';
const reason = 'Verified lifecycle fixture reason';
const directory = path.resolve(__dirname, '../database/migrations');

function migrate(db) {
  return db.migrate.latest({ migrationSource: {
    getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
    getMigrationName: file => file,
    getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
  } });
}

async function fixture(db) {
  const [vendorId] = await db('vendors').insert({ vendor_name: 'Lifecycle vendor' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Lifecycle software' });
  const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Lifecycle product' });
  const [licenseTypeId] = await db('license_types').insert({ code: 'LIFE', name: 'Lifecycle assigned seats', is_exclusive: false });
  const [[dates]] = await db.raw(`SELECT CAST(UTC_DATE() AS CHAR) AS today,
    CAST(DATE_ADD(UTC_DATE(), INTERVAL 3 DAY) AS CHAR) AS after,
    CAST(DATE_SUB(UTC_DATE(), INTERVAL 2 DAY) AS CHAR) AS yesterday,
    CAST(DATE_SUB(UTC_DATE(), INTERVAL 8 DAY) AS CHAR) AS originalStartDate`);
  const hash = await hashPassword(password);
  const adminGrants = ['dashboard.admin.view', 'settings.manage', 'licenses.view', 'licenses.revoke'];
  const managerGrants = ['subscriptions.view', 'subscriptions.create', 'subscriptions.update', 'licenses.view', 'licenses.revoke'];
  const ids = {};
  for (const [role, grants] of Object.entries({ admin: adminGrants, it_manager: managerGrants, business_user: [] })) {
    const [roleId] = await db('roles').insert({ code: role, name: role });
    for (const code of grants) {
      let permission = await db('permissions').where({ code }).first('id');
      if (!permission) { const [id] = await db('permissions').insert({ code }); permission = { id }; }
      await db('role_permissions').insert({ role_id: roleId, permission_id: permission.id });
    }
    const email = role + '@example.invalid';
    const [employee] = await db('employees').insert({ employee_code: 'LIFE-' + role, full_name: role, work_email: email });
    const [id] = await db('users').insert({ employee_id: employee, role_id: roleId, password_hash: hash,
      status: 'active', password_change_required: false });
    ids[role] = { id, employee, email };
  }
  async function contract(name, status = 'active', endDate = dates.after, financial = {}) {
    const [id] = await db('subscriptions').insert({ subscription_name: name, vendor_id: vendorId, product_id: productId,
      responsible_it_manager_user_id: ids.it_manager.id, status });
    const [term] = await db('subscription_terms').insert({ subscription_id: id, billing_cycle: 'monthly',
      start_date: dates.originalStartDate, end_date: endDate, renewal_date: endDate });
    const [period] = await db('subscription_financial_history').insert({ subscription_term_id: term,
      currency: 'USD', quantity: 3, total_amount: '30.00', monthly_equivalent: '30.00', effective_from: dates.originalStartDate, ...financial });
    const [pool] = await db('subscription_license_pools').insert({ subscription_id: id, license_type_id: licenseTypeId,
      purchased_quantity: 3 });
    return { id, term, period, pool };
  }
  return { dates, ids, contract, vendorId, productId, licenseTypeId };
}

function savedFinancialPeriod(db, id) {
  return db('subscription_financial_history').where({ id })
    .first('total_amount', 'monthly_equivalent', db.raw("DATE_FORMAT(effective_to, '%Y-%m-%d') AS effectiveTo"));
}

async function withHttp(db, service, ids, run) {
  const auth = createAuthService(createAuthRepository(() => db), {});
  const loadPermissions = (id, role, requested) => db('users as u').join('roles as r', 'r.id', 'u.role_id')
    .join('role_permissions as rp', 'rp.role_id', 'r.id').join('permissions as p', 'p.id', 'rp.permission_id')
    .where({ 'u.id': id, 'u.status': 'active', 'r.code': role }).whereIn('p.code', requested).pluck('p.code');
  const app = express();
  app.use(express.json());
  const authConfig = { enabled: true, origin, secureCookies: false, service: auth };
  app.use('/api/v1', createSubscriptionLifecycleRoutes(authConfig, loadPermissions, service));
  app.use('/api/v1', createApprovalRoutes(authConfig, loadPermissions, createApprovalsService({ database: () => db })));
  app.use('/api/v1', createSubscriptionRoutes(authConfig, loadPermissions,
    createSubscriptionService(createSubscriptionRepository(() => db), createSubscriptionPurchaseService(() => db))));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const tokens = Object.fromEntries(await Promise.all(Object.entries(ids)
      .map(async ([role, row]) => [role, (await auth.login(row.email, password)).token])));
    const csrf = randomBytes(32).toString('base64url');
    const api = async (path, method, role, body, verified = true) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + path,
        { method, headers: { Origin: origin, 'Content-Type': 'application/json',
          ...(role && { Cookie: 'iam_session=' + tokens[role] + '; iam_csrf=' + csrf }),
          ...(verified && { 'X-CSRF-Token': csrf }) }, ...(body && { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() };
    };
    const request = (id, operation, role = 'admin', body, verified) =>
      api('/subscriptions/' + id + '/' + operation, body ? 'POST' : 'GET', role, body, verified);
    await run(request, api);
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
}

test('subscription lifecycle API and expiry scheduler preserve licenses, posted dates and audit history in isolated MySQL', {
  skip: process.env.SUBSCRIPTION_LIFECYCLE_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use only local fixture MySQL.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'subscription_lifecycle_fixture_' + randomBytes(6).toString('hex');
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
    const { dates, ids, contract, vendorId, productId, licenseTypeId } = await fixture(db);
    const status = id => db('subscriptions').where({ id }).first('status').then(row => row.status);
    const service = createSubscriptionLifecycleService(() => db);
    const subscriptions = createSubscriptionRepository(() => db);
    const licenses = createLicenseAllocationService(createLicenseAllocationRepository(() => db));
    const allocateFor = (poolId, employeeId, effectiveDate = dates.today) => licenses.allocate({
      poolId, employeeId, effectiveDate, reason,
    }, ids.admin.id);

    const active = await contract('Regular lifecycle example');
    const draft = await contract('Draft lifecycle example', 'draft');
    const approval = await contract('Pending lifecycle example', 'pending_approval');
    const protectedContract = await contract('Finance-protected example');
    const expiry = await contract('Past dated active example', 'active', dates.yesterday);
    const manualExpiry = await contract('Past dated suspended example', 'suspended', dates.yesterday);
    const assign = await allocateFor(active.pool, ids.admin.employee);
    const pending = await allocateFor(active.pool, ids.it_manager.employee, dates.after);
    const body = { reason };
    const cancellation = { ...body, cancellationDate: dates.today, confirmed: true };
    await db('subscription_cost_allocations').insert({ subscription_id: protectedContract.id,
      period_month: dates.today.slice(0, 7) + '-01', allocation_basis: 'organization_wide', amount: '1.00', is_locked: true });

    await assert.rejects(service.change(active.id, 'cancel', cancellation, { manage: true, actorId: 4294967295 }),
      { code: 'ER_NO_REFERENCED_ROW_2' });
    assert.equal(await status(active.id), 'active');
    assert.equal((await savedFinancialPeriod(db, active.period)).effectiveTo, null);
    await assert.rejects(db('subscriptions').where({ id: approval.id }).update({ status: 'cancelled' }),
      { code: 'ER_SIGNAL_EXCEPTION' });
    await assert.rejects(allocateFor(expiry.pool, ids.admin.employee), { code: 'LICENSE_ALLOCATION_INELIGIBLE' });

    await withHttp(db, service, ids, async request => {
      assert.equal((await request(active.id, 'lifecycle', null)).status, 401);
      assert.equal((await request(active.id, 'lifecycle', 'business_user')).status, 403);
      assert.equal((await request(active.id, 'suspend', 'it_manager', body)).status, 403);
      assert.equal((await request(active.id, 'suspend', 'admin', body, false)).body.error.code, 'CSRF_REJECTED');
      const manager = await request(active.id, 'lifecycle', 'it_manager');
      assert.equal(manager.status, 200);
      assert.ok(Object.values(manager.body.actions).every(flag => flag === false));
      assert.equal(manager.body.impact.canRevoke, true);
      assert.equal((await request(draft.id, 'suspend', 'admin', body)).status, 409);
      assert.equal((await request(approval.id, 'cancel', 'admin', cancellation)).status, 409);
      assert.equal((await request(active.id, 'expire', 'admin', body)).status, 409);
      assert.equal((await request(active.id, 'suspend', 'admin', { reason: '  ' })).status, 400);

      const suspended = await request(active.id, 'suspend', 'admin', body);
      assert.equal(suspended.body.status, 'suspended');
      assert.equal(suspended.body.impact.assignedSeats, 1);
      assert.equal(suspended.body.impact.pendingReservations, 1);
      assert.equal(suspended.body.impact.openAllocations.length, 2);
      assert.equal(suspended.body.impact.financialPeriods[0].monthlyEquivalent, '30.00');
      assert.equal((await savedFinancialPeriod(db, active.period)).effectiveTo, null);
      await assert.rejects(allocateFor(active.pool, ids.business_user.employee), { code: 'LICENSE_ALLOCATION_INELIGIBLE' });
      assert.equal((await request(active.id, 'reactivate', 'admin', body)).body.status, 'active');
      const restored = await allocateFor(active.pool, ids.business_user.employee);
      await licenses.revoke(String(restored.id), { revocationDate: dates.today, reason }, ids.admin.id);

      const locked = await request(protectedContract.id, 'cancel', 'admin', cancellation);
      assert.equal(locked.body.error.code, 'SUBSCRIPTION_CANCELLATION_BLOCKED');
      assert.equal((await savedFinancialPeriod(db, protectedContract.period)).effectiveTo, null);
      assert.equal(await status(protectedContract.id), 'active');
      assert.equal((await request(active.id, 'cancel', 'admin', { ...cancellation, cancellationDate: dates.after })).status, 400);
      assert.equal((await request(active.id, 'cancel', 'admin', { ...cancellation, confirmed: false })).status, 400);

      const cancelled = await request(active.id, 'cancel', 'admin', cancellation);
      assert.equal(cancelled.body.status, 'cancelled');
      assert.equal(cancelled.body.cancelledOn, dates.today);
      assert.equal(cancelled.body.impact.assignedSeats, 1);
      assert.equal(cancelled.body.impact.pendingReservations, 1);
      assert.deepEqual(await savedFinancialPeriod(db, active.period),
        { total_amount: '30.00', monthly_equivalent: '30.00', effectiveTo: dates.today });
      await assert.rejects(allocateFor(active.pool, ids.business_user.employee), { code: 'LICENSE_ALLOCATION_INELIGIBLE' });
      assert.equal((await request(active.id, 'reactivate', 'admin', body)).status, 409);
      assert.equal((await request(active.id, 'archive', 'admin', body)).body.error.code, 'SUBSCRIPTION_ALLOCATIONS_OUTSTANDING');
      await assert.rejects(db('subscriptions').where({ id: active.id }).update({ status: 'archived' }),
        { code: 'ER_SIGNAL_EXCEPTION' });
      await licenses.revoke(String(assign.id), { revocationDate: dates.today, reason }, ids.admin.id);
      assert.equal((await request(active.id, 'archive', 'admin', body)).body.error.code, 'SUBSCRIPTION_ALLOCATIONS_OUTSTANDING');
      await licenses.revoke(String(pending.id), { revocationDate: dates.today, reason }, ids.admin.id);
      assert.equal((await request(active.id, 'archive', 'admin', body)).body.status, 'archived');
      assert.ok((await subscriptions.list({ archivedOnly: true })).some(item => item.id === active.id));
      assert.ok(!(await subscriptions.list()).some(item => item.id === active.id));
      assert.equal((await subscriptions.get(active.id, { nonDomainOnly: true })).status, 'archived');
      assert.equal((await request(active.id, 'suspend', 'admin', body)).status, 409);
      assert.equal((await request(active.id, 'lifecycle')).body.cancelledOn, dates.today);
      assert.equal((await request(manualExpiry.id, 'reactivate', 'admin', body)).status, 409);
      assert.equal((await request(manualExpiry.id, 'expire', 'admin', body)).body.status, 'expired');
    });

    const actions = await db('audit_logs').where({ module: 'subscriptions', record_id: active.id })
      .select('action', 'actor_user_id', 'remarks').orderBy('id');
    assert.deepEqual(actions.map(row => row.action),
      ['subscription_suspended', 'subscription_reactivated', 'subscription_cancelled', 'subscription_archived']);
    assert.ok(actions.every(row => row.actor_user_id === ids.admin.id && row.remarks === reason));
    const getExpiryNotices = () => db('notification_logs').where('notification_type', 'subscription_expired')
      .orderBy('id').pluck('id');
    const first = await runNotificationJobs(db, { asOf: dates.today, jobs: [jobKeys.expiry], force: true });
    assert.equal(first.jobs[0].transitioned, 1);
    assert.equal(await status(expiry.id), 'expired');
    assert.equal((await savedFinancialPeriod(db, expiry.period)).effectiveTo, null);
    const systemAudit = await db('audit_logs').where({ action: 'subscription_expired', record_id: expiry.id }).first();
    assert.equal(systemAudit.actor_user_id, null);
    const notices = await getExpiryNotices();
    assert.equal(notices.length, 4);
    const retry = await runNotificationJobs(db, { asOf: dates.today, jobs: [jobKeys.expiry], force: true });
    assert.equal(retry.jobs[0].transitioned, 0);
    assert.deepEqual(await getExpiryNotices(), notices);

    const options = { page: 1, pageSize: 2, sort: 'id', direction: 'desc', q: '' };
    const page = await subscriptions.listPage(options, {});
    assert.deepEqual(page.pagination, { page: 1, pageSize: 2, total: 5, totalPages: 3 });
    assert.deepEqual(page.items.map(row => row.id), [manualExpiry.id, expiry.id]);
    const last = await subscriptions.listPage({ ...options, page: 99 }, {});
    assert.equal(last.pagination.page, 3);
    assert.deepEqual(last.items.map(row => row.id), [draft.id]);
    const archived = await subscriptions.listPage(options, { archivedOnly: true, filters: { status: 'archived' } });
    assert.deepEqual(archived.items.map(row => row.id), [active.id]);

    const [buhId] = await db('buh_master').insert({ buh_code: 'LIFE-admin' });
    await db('subscriptions').where({ id: draft.id }).update({ buh_id: buhId,
      internal_notes: 'Private marker note' + noteMarker + JSON.stringify({ provenance: { workbookSources: [{
        sourceKey: 'REGISTER-FIXTURE', values: { 'Domain ID': 'sample%_login@example.invalid',
          'Monthly INR Amount': 54321, 'Private raw field': 'confidential marker' },
      }] } }) });
    for (const q of ['SAMPLE%_LOGIN', '54321', 'register-fixture', 'LIFE-admin']) {
      const filtered = await subscriptions.listPage({ ...options, q }, { filters: { status: 'draft', buhId } });
      assert.deepEqual(filtered.items.map(row => row.id), [draft.id]);
      assert.doesNotMatch(JSON.stringify(filtered.items[0]), /confidential marker|Private marker note/u);
    }
    for (const q of ['private marker note', 'confidential marker', 'life-admin', 'sampleXXlogin']) {
      const filtered = await subscriptions.listPage({ ...options, q }, { hideEmployeeBuhCodes: true });
      assert.equal(filtered.pagination.total, 0);
    }
    await db('employees').insert(Array.from({ length: 27 }, (_, index) => ({
      employee_code: 'CHOICE-' + (index + 1), full_name: 'Choice Employee ' + String(index + 1).padStart(2, '0'),
      is_active: index !== 26, work_email: 'choice-' + (index + 1) + '@example.invalid',
    })));
    await withHttp(db, service, ids, async (_request, api) => {
      const choice = '/subscriptions/catalog?kind=';
      await t.test('catalog choices are bounded, eligible, searchable and protected', async () => {
        assert.equal((await api(choice + 'owners', 'GET', 'business_user')).status, 403);
        assert.equal((await api(choice + 'products', 'GET', 'it_manager')).status, 200, 'Any vendor lists active products.');
        assert.equal((await api(choice + 'owners&page=10001', 'GET', 'admin')).status, 400);
        const domainOwners = '/subscriptions/domains/catalog?kind=owners&q=Choice%20Employee%2026';
        assert.equal((await api(domainOwners, 'GET', 'business_user')).status, 403);
        const domainOwner = await api(domainOwners, 'GET', 'admin');
        assert.equal(domainOwner.status, 200);
        assert.deepEqual(domainOwner.body.items.map(item => item.fullName), ['Choice Employee 26']);
        const first = await api(choice + 'owners&q=Choice%20Employee', 'GET', 'it_manager');
        assert.equal(first.status, 200);
        assert.equal(first.body.items.length, 25);
        assert.deepEqual(first.body.pagination, { page: 1, hasNext: true });
        const last = await api(choice + 'owners&q=Choice%20Employee&page=2', 'GET', 'admin');
        assert.deepEqual(last.body.items.map(item => item.fullName), ['Choice Employee 26']);
        assert.deepEqual(last.body.pagination, { page: 2, hasNext: false });
        const coded = await api(choice + 'owners&q=CHOICE-26', 'GET', 'admin');
        assert.equal(coded.body.items[0]?.fullName, 'Choice Employee 26');
        assert.ok(!Object.hasOwn(coded.body.items[0], 'employeeCode'));
        const emailed = await api(choice + 'owners&q=choice-26%40example', 'GET', 'admin');
        assert.deepEqual(emailed.body.items.map(item => item.fullName), ['Choice Employee 26']);
        assert.ok(!Object.hasOwn(emailed.body.items[0], 'workEmail'));
        const inactive = await api(choice + 'owners&q=choice-27%40example', 'GET', 'admin');
        assert.deepEqual(inactive.body.items, []);
        const ownProducts = await api(choice + 'products&vendorId=' + vendorId, 'GET', 'it_manager');
        assert.deepEqual(ownProducts.body.items.map(item => item.id), [productId]);
        const unrelated = await api(choice + 'products&vendorId=4294967295', 'GET', 'it_manager');
        assert.deepEqual(unrelated.body.items, []);
      });
      const input = {
        subscriptionName: 'Isolated commercial example', vendorId, productId, billingCycle: 'monthly',
        description: 'Example commercial purpose', subscriptionReferenceId: 'LIFE-COMMERCIAL-1',
        externalVendorAccountId: 'vendor account fixture',
        ownerEmployeeId: ids.admin.employee, responsibleManagerUserId: ids.it_manager.id, scopeType: 'organization', scopeId: null,
        vendorPortalUrl: 'https://portal.example.invalid/contract', internalNotes: 'Example private note',
        planName: 'Commercial arrangement', billingStartDate: dates.today, startDate: dates.originalStartDate,
        endDate: dates.after, renewalDate: dates.after, autoRenewal: true, renewalNoticeDays: 10,
        maximumAllowedUsers: 5, purchaseOrderNumber: 'PO-123',
      };
      const badNotice = await api('/subscriptions', 'POST', 'it_manager', { ...input, renewalNoticeDays: 366 });
      assert.equal(badNotice.body.error.code, 'INVALID_SUBSCRIPTION_DRAFT');
      const badDates = await api('/subscriptions', 'POST', 'it_manager', { ...input, endDate: input.startDate });
      assert.equal(badDates.body.error.code, 'INVALID_SUBSCRIPTION_DRAFT');
      const create = await api('/subscriptions', 'POST', 'it_manager', input);
      assert.equal(create.status, 201, JSON.stringify(create.body));
      const { item } = create.body;
      assert.equal(item.createdBy, ids.it_manager.id);
      assert.ok(item.createdAt);
      const endpoint = '/subscriptions/' + item.id;
      const detail = (await api(endpoint, 'GET', 'admin')).body.item;
      for (const [key, value] of Object.entries(input)) assert.equal(detail[key], value, key);
      assert.equal(detail.ownerName, 'admin');
      assert.equal(detail.responsibleManagerName, 'it_manager');
      const duplicate = await api('/subscriptions', 'POST', 'admin', { ...input, subscriptionName: 'Duplicate reference' });
      assert.equal(duplicate.body.error.code, 'SUBSCRIPTION_REFERENCE_EXISTS');
      const invalidManager = await api(endpoint, 'PATCH', 'it_manager', {
        ...input, responsibleManagerUserId: ids.admin.id, revision: item.revision,
      });
      assert.equal(invalidManager.body.error.code, 'INVALID_SUBSCRIPTION_MANAGER');

      const change = await api(endpoint, 'PATCH', 'it_manager', { ...input, renewalNoticeDays: 11, revision: item.revision });
      assert.equal(change.status, 200, JSON.stringify(change.body));
      const { item: edited } = change.body;
      assert.notEqual(edited.revision, item.revision);
      const term = await db('subscription_terms').where('subscription_id', item.id).first();
      assert.equal(term.renewal_notice_days, 11);
      assert.equal(term.maximum_allowed_users, 5);
      assert.equal(term.purchase_order_number, 'PO-123');

      const opening = {
        revision: edited.revision, planName: input.planName, licenseTypeId, purchasedQuantity: 3, currency: 'USD',
        billingCycle: input.billingCycle, effectiveFrom: dates.today, renewalDate: dates.after,
        unitPrice: '12.00', taxPercentage: '5', verified: true, reason: 'Fixture contract evidence',
      };
      const blockedOpening = await api(endpoint + '/activate-license-purchase', 'POST', 'admin', opening);
      assert.equal(blockedOpening.status, 409);
      assert.equal(blockedOpening.body.error.code, 'APPROVAL_POLICY_UNCONFIGURED');
      assert.equal(await status(item.id), 'draft');
      assert.equal(await db('subscription_financial_history').where('subscription_term_id', term.id).first('id'), undefined);
      // The blocked Draft adds nothing verified: the vendor keeps only its existing posted amount.
      const vendorBefore = (await createCatalogRepository(() => db).listVendors({})).find(row => row.id === vendorId);
      assert.deepEqual(vendorBefore.verifiedMonthlyCost, [{ currency: 'USD', amount: '30.00' }]);
      assert.equal((await api(endpoint, 'GET', 'admin')).body.item.verifiedMonthlyCost, null);
      await db('app_settings').insert({ setting_key: 'purchase_approval',
        setting_value: JSON.stringify({ mode: 'disabled', basis: 'contract_total' }), revision: 1, updated_by: ids.admin.id,
        updated_at: db.raw('UTC_TIMESTAMP(3)') });
      const purchase = await api(endpoint + '/activate-license-purchase', 'POST', 'admin', opening);
      assert.equal(purchase.status, 200, JSON.stringify(purchase.body));
      const before = await db('subscription_financial_history').where('subscription_term_id', term.id).first();
      assert.equal(before.total_amount, '37.80');
      // Posted history flows to the vendor automatically: 3 seats x USD 12.00 monthly, before tax, and no estimate remains.
      assert.equal(before.monthly_equivalent, '36.00');
      for (const refresh of [1, 2]) {
        const vendorAfter = (await createCatalogRepository(() => db).listVendors({})).find(row => row.id === vendorId);
        assert.deepEqual(vendorAfter.verifiedMonthlyCost, [{ currency: 'USD', amount: '66.00' }], 'refresh ' + refresh);
        assert.equal(vendorAfter.sourceMonthlyEstimate, null);
        assert.deepEqual(vendorAfter.verifiedCostReasons, []);
      }
      const activeItem = (await api(endpoint, 'GET', 'admin')).body.item;
      assert.deepEqual([activeItem.costStatus, activeItem.verifiedMonthlyCost, activeItem.sourceMonthlyEstimate],
        ['verified', { currency: 'USD', amount: '36.00' }, null]);
      const active = (await api(endpoint, 'GET', 'it_manager')).body;
      assert.equal(active.actions.edit, true);
      assert.equal(active.item.licenseTypeId, licenseTypeId);

      const blocked = await api(endpoint, 'PATCH', 'it_manager', { revision: active.item.revision, purchaseOrderNumber: 'OTHER' });
      assert.equal(blocked.body.error.code, 'INVALID_SUBSCRIPTION_DRAFT');
      const metadata = await api(endpoint, 'PATCH', 'it_manager', {
        revision: active.item.revision, description: 'Updated description', internalNotes: 'Updated confidential note',
      });
      assert.equal(metadata.status, 200, JSON.stringify(metadata.body));
      const stale = await api(endpoint, 'PATCH', 'it_manager', { revision: active.item.revision, description: 'Old version' });
      assert.equal(stale.body.error.code, 'SUBSCRIPTION_SAVE_CONFLICT');
      const refreshed = (await api(endpoint, 'GET', 'admin')).body.item;
      assert.equal(refreshed.description, 'Updated description');
      assert.equal(refreshed.internalNotes, 'Updated confidential note');
      assert.equal(refreshed.maximumAllowedUsers, 5);
      assert.equal(refreshed.purchaseOrderNumber, 'PO-123');
      assert.deepEqual(await db('subscription_financial_history').where('id', before.id).first(), before);
      const audit = await db('audit_logs').where({ module: 'subscriptions', record_id: item.id }).orderBy('id');
      assert.deepEqual(audit.map(event => event.action),
        ['draft_created', 'draft_updated', 'opening_purchase_activated', 'commercial_metadata_updated']);
      assert.doesNotMatch(JSON.stringify(audit), /Updated confidential note|vendor account fixture/u);
      const register = '/subscriptions?page=1&productId=' + productId + '&planName=Commercial&billingCycle=monthly'
        + '&renewalFrom=' + dates.after + '&renewalTo=' + dates.after + '&minCost=37.80&maxCost=37.80&costCurrency=';
      const matching = (await api(register + 'USD', 'GET', 'it_manager')).body;
      assert.deepEqual(matching.items.map(({ id, purchasedSeats, allocatedSeats, availableSeats }) =>
        ({ id, purchasedSeats, allocatedSeats, availableSeats })), [{ id: item.id, purchasedSeats: 3, allocatedSeats: 0, availableSeats: 3 }]);
      assert.equal((await api(register + 'INR', 'GET', 'it_manager')).body.pagination.total, 0);
      assert.equal((await api('/subscriptions?q=LIFE-COMMERCIAL-1', 'GET', 'it_manager')).body.pagination.total, 1);
    });

    await t.test('saved purchase Draft survives reopening without posting financial history or entitlements', async () => {
      await withHttp(db, service, ids, async (_request, api) => {
        const input = {
          subscriptionName: 'Resumable purchase fixture', vendorId, productId, planName: 'Staged plan',
          scopeType: 'organization', billingCycle: 'other_multi_year', billingStartDate: dates.originalStartDate,
          startDate: dates.originalStartDate, endDate: dates.after, renewalDate: dates.after, purchaseOrderNumber: 'TEST-PO',
          ownerEmployeeId: ids.admin.employee, responsibleManagerUserId: ids.it_manager.id,
          purchaseDraft: {
            pricingModel: 'per_seat', licenseTypeId: String(licenseTypeId), purchasedQuantity: '12',
            billingMonths: '18', currency: 'USD', unitPrice: '21.05', discountAmount: '5.00', taxPercentage: '5.25',
            exchangeCurrency: 'INR', exchangeRate: '83.123456', effectiveFrom: dates.today,
            verified: false, reason: 'Fixture purchase quote', sourceMode: 'manual',
          },
        };
        const saved = await api('/subscriptions', 'POST', 'admin', input);
        assert.equal(saved.status, 201, JSON.stringify(saved.body));
        assert.deepEqual(saved.body.item.purchaseDraft, input.purchaseDraft);
        const endpoint = '/subscriptions/' + saved.body.item.id;
        const reopened = (await api(endpoint, 'GET', 'it_manager')).body.item;
        assert.deepEqual(reopened.purchaseDraft, input.purchaseDraft);
        assert.equal(reopened.planName, input.planName);
        assert.equal(reopened.renewalDate, input.renewalDate);
        assert.equal(reopened.purchaseOrderNumber, input.purchaseOrderNumber);
        const list = (await api('/subscriptions?q=Resumable+purchase+fixture', 'GET', 'admin')).body.items;
        assert.equal(list.length, 1);
        assert.equal(list[0].purchaseDraft, undefined);

        const rejected = await api(endpoint, 'PATCH', 'admin', { ...input, revision: reopened.revision,
          purchaseDraft: { ...input.purchaseDraft, totalAmount: '123.00' } });
        assert.equal(rejected.body.error.code, 'INVALID_SUBSCRIPTION_DRAFT');
        const { purchaseDraft, ...olderEditorPayload } = input;
        const edited = await api(endpoint, 'PATCH', 'admin', { ...olderEditorPayload, revision: reopened.revision,
          description: 'Older editor keeps saved purchase fields' });
        assert.equal(edited.status, 200, JSON.stringify(edited.body));
        assert.deepEqual(edited.body.item.purchaseDraft, purchaseDraft);
        const reset = await api(endpoint, 'PATCH', 'admin', { ...olderEditorPayload,
          revision: edited.body.item.revision, purchaseDraft: {} });
        assert.equal(reset.status, 200, JSON.stringify(reset.body));
        const cleared = (await api(endpoint, 'GET', 'admin')).body.item;
        assert.equal(cleared.purchaseDraft, undefined);
        assert.equal(cleared.status, 'draft');
        assert.equal(cleared.cost, null);
        const term = await db('subscription_terms').where('subscription_id', cleared.id).first('id');
        assert.equal(await db('subscription_financial_history').where('subscription_term_id', term.id).first('id'), undefined);
        assert.equal(await db('subscription_license_pools').where('subscription_id', cleared.id).first('id'), undefined);
      });
    });
  } finally {
    if (db) await db.destroy();
    if (created) await owner.raw('DROP DATABASE ??', [schema]);
    await owner.destroy();
  }
});

test('source entry corrections operate within five groups on isolated MySQL', {
  skip: process.env.SOURCE_ENTRIES_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use only local fixture MySQL.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'subscription_source_fixture_' + randomBytes(6).toString('hex');
  assert.match(schema, /^subscription_source_fixture_[a-f0-9]{12}$/u);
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
    const { ids, contract } = await fixture(db);
    const [buhId] = await db('buh_master').insert({ buh_code: 'SOURCE-TEST' });
    const [divisionId] = await db('divisions').insert({ division_name: 'Correction division', buh_id: buhId });
    const [otherDivisionId] = await db('divisions').insert({ division_name: 'Other division', buh_id: buhId });
    const [departmentId] = await db('departments').insert({ department_name: 'Correction department', division_id: divisionId });
    const groups = [];
    for (const [index, count] of [10, 10, 28, 34, 5].entries()) {
      const group = await contract('Source group ' + index, index === 4 ? 'active' : 'draft');
      const rows = Array.from({ length: count }, (_, position) => ({
        sourceKey: 'ROW-' + index + '-' + position,
        rowNumber: position + 1,
        values: {
          'Domain ID': index === 4 ? 'SOURCE-REFERENCE-' + position : 'source-' + index + '-' + position + '@example.invalid',
          Renewal: 'Monthly', 'Monthly INR Amount': 100, 'Monthly usd': 10,
          Division: 'Imported division', Department: 'Imported department',
        },
      }));
      await db('subscriptions').where({ id: group.id }).update({
        internal_notes: 'Original note' + noteMarker + JSON.stringify({
          provenance: { sourceKey: 'GROUP-' + index, recordType: 'service_review', workbookSources: rows },
        }),
      });
      await db('subscription_terms').where({ id: group.term }).update({ plan_name: 'Unchanged plan' });
      groups.push({ ...group, rows });
    }
    function savedContract() {
      return Promise.all([
        db('subscriptions').select('id', 'subscription_name', 'vendor_id', 'product_id', 'buh_id',
          'division_id', 'department_id', 'owner_employee_id', 'status').orderBy('id'),
        db('subscription_terms').orderBy('id'),
        db('subscription_license_pools').orderBy('id'),
        db('subscription_financial_history').orderBy('id'),
      ]);
    }
    const before = await savedContract();
    await withHttp(db, createSubscriptionLifecycleService(() => db), ids, async (_request, api) => {
      const root = '/subscriptions/';
      const first = groups[0];
      const firstDetail = (await api(root + first.id, 'GET', 'admin')).body.item;
      const row = first.rows[0];
      const next = { revision: firstDetail.revision, entries: [{ sourceKey: row.sourceKey, monthlyUsdAmount: '12.50' }] };
      const corrections = id => root + id + '/source-entries';
      assert.equal((await api(corrections(first.id), 'PATCH', 'business_user', next)).status, 403);
      assert.equal((await api(corrections(first.id), 'PATCH', 'admin', next, false)).status, 403);
      const invalidCorrections = [
        [{ sourceKey: row.sourceKey, divisionId: otherDivisionId, departmentId }],
        [{ sourceKey: row.sourceKey, monthlyUsdAmount: '12.50' }, { sourceKey: row.sourceKey, monthlyUsdAmount: '15.00' }],
        [{ sourceKey: groups[1].rows[0].sourceKey, monthlyUsdAmount: '12.50' }],
        [{ sourceKey: row.sourceKey, planName: 'Unrelated plan change' }],
      ];
      for (const entries of invalidCorrections) {
        const rejected = await api(corrections(first.id), 'PATCH', 'admin', { ...next, entries });
        assert.equal(rejected.status, 400, JSON.stringify(rejected));
      }
      const duplicate = await api(corrections(first.id), 'PATCH', 'admin', {
        ...next, entries: [{ sourceKey: row.sourceKey, email: first.rows[1].values['Domain ID'].toUpperCase() }],
      });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.error.code, 'SUBSCRIPTION_DUPLICATE_SOURCE_EMAIL');
      const active = groups.at(-1);
      const activeDetail = (await api(root + active.id, 'GET', 'admin')).body.item;
      const unsupported = await api(corrections(active.id), 'PATCH', 'admin', {
        revision: activeDetail.revision, entries: [{ sourceKey: active.rows[0].sourceKey, email: 'changed@example.invalid' }],
      });
      assert.equal(unsupported.status, 400, JSON.stringify(unsupported));
      for (const [index, group] of groups.entries()) {
        const detail = (await api(root + group.id, 'GET', 'admin')).body;
        assert.equal(detail.item.canCorrectSourceEntries, true);
        assert.equal(detail.item.sourceEntries.length, group.rows.length);
        const single = await api(corrections(group.id), 'PATCH', 'admin', {
          revision: detail.item.revision,
          entries: [{ sourceKey: group.rows[0].sourceKey, monthlyUsdAmount: '12.50',
            ...(index !== 4 && { email: 'corrected-' + index + '@example.invalid' }) }],
        });
        assert.equal(single.status, 200, JSON.stringify(single.body));
        assert.notEqual(single.body.item.revision, detail.item.revision);
        assert.equal(single.body.item.sourceEntries[0].corrected, true);
        assert.equal(Number(single.body.item.sourceEntries[0].monthlyUsdAmount), 12.5);
        if (index !== 4) assert.equal(single.body.item.sourceEntries[0].identifier, 'corrected-' + index + '@example.invalid');
        const stale = await api(corrections(group.id), 'PATCH', 'admin', {
          revision: detail.item.revision, entries: [{ sourceKey: group.rows[0].sourceKey, monthlyUsdAmount: '13.00' }],
        });
        assert.equal(stale.status, 409, JSON.stringify(stale.body));
        const bulk = await api(corrections(group.id), 'PATCH', 'admin', {
          revision: single.body.item.revision,
          entries: group.rows.map(({ sourceKey }) => ({ sourceKey, divisionId, departmentId, monthlyInrAmount: '125.00' })),
        });
        assert.equal(bulk.status, 200, JSON.stringify(bulk.body));
        const refreshed = (await api(root + group.id, 'GET', 'admin')).body.item;
        assert.equal(refreshed.sourceEntries.length, group.rows.length);
        assert.equal(refreshed.planName, 'Unchanged plan');
        assert.deepEqual(refreshed.sourceEntries, bulk.body.item.sourceEntries);
        for (const entry of refreshed.sourceEntries) {
          assert.equal(entry.corrected, true);
          assert.equal(entry.division, 'Correction division');
          assert.equal(entry.department, 'Correction department');
          assert.equal(Number(entry.monthlyInrAmount), 125);
        }
        const { internal_notes: notes } = await db('subscriptions').where({ id: group.id }).first('internal_notes');
        const { original, metadata } = readDraftNotes(notes);
        assert.equal(original, 'Original note');
        assert.deepEqual(metadata.provenance.workbookSources, group.rows);
        const audit = await db('audit_logs').where({ module: 'subscriptions', action: 'source_entries_corrected', record_id: group.id })
          .orderBy('id');
        assert.equal(audit.length, 2);
        assert.ok(audit.every(event => event.actor_user_id === ids.admin.id && event.new_values != null));
        if (index !== 4) {
          const event = audit[0].new_values;
          const values = typeof event === 'string' ? JSON.parse(event) : event;
          assert.equal(values[0].email, '[REDACTED]');
        }
      }
      const register = await api('/subscriptions?q=Source%20group&page=1&pageSize=15', 'GET', 'admin');
      assert.equal(register.status, 200, JSON.stringify(register.body));
      assert.equal(register.body.actions.editSourceEntries, true);
      assert.equal(register.body.items.length, groups.length);
      assert.ok(register.body.items.every(item => item.sourceEntries.every(entry => entry.corrected)
        && item.purchasedSeats === 3 && item.planName === 'Unchanged plan'));
      const byCorrectedEmail = await api('/subscriptions?q=corrected-0%40example.invalid&page=1&pageSize=15', 'GET', 'admin');
      assert.deepEqual(byCorrectedEmail.body.items.map(item => item.id), [groups[0].id]);
    });
    assert.deepEqual(await savedContract(), before);
  } finally {
    if (db) await db.destroy();
    if (created) await owner.raw('DROP DATABASE ??', [schema]);
    await owner.destroy();
  }
});

test('draft edits and approved active amendments persist separately in isolated MySQL', {
  skip: process.env.SUBSCRIPTION_LIFECYCLE_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const { database: _main, ...connection } = config.connection;
  const schema = 'subscription_amendment_fixture_' + randomBytes(6).toString('hex');
  const owner = knex({ ...config, connection });
  let created = false;
  let db;
  try {
    await owner.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await migrate(db);
    const { dates, ids, contract, vendorId, productId, licenseTypeId } = await fixture(db);
    for (const [role, code] of [['admin', 'requests.monitor'], ['it_manager', 'requests.submit']]) {
      let permission = await db('permissions').where({ code }).first('id');
      if (!permission) {
        const [id] = await db('permissions').insert({ code });
        permission = { id };
      }
      const { id: roleId } = await db('roles').where({ code: role }).first('id');
      await db('role_permissions').insert({ role_id: roleId, permission_id: permission.id });
    }
    await db('app_settings').insert({ setting_key: 'purchase_approval',
      setting_value: JSON.stringify({ mode: 'always_required', basis: 'contract_total' }), revision: 1, updated_by: ids.admin.id,
      updated_at: db.raw('UTC_TIMESTAMP(3)') });
    await db('approval_decision_makers').insert({ user_id: ids.admin.id, configured_by: ids.admin.id,
      configured_at: db.raw('UTC_TIMESTAMP(3)') });
    const [buh] = await db('buh_master').insert({ buh_code: 'AMEND' });
    const [division] = await db('divisions').insert({ buh_id: buh, division_name: 'Amendment division' });
    const [department] = await db('departments').insert({ division_id: division, department_name: 'Amendment department' });
    const [center] = await db('cost_centers').insert({ department_id: department, cost_center_code: 'AMEND001', cost_center_name: 'Amendment costs' });
    const [updatedVendor] = await db('vendors').insert({ vendor_name: 'Amended vendor' });
    const [updatedProduct] = await db('products').insert({ vendor_id: updatedVendor, product_name: 'Amended product' });
    const row = await contract('Active amendment', 'active', dates.after, { unit_price: '10.00', pricing_model: 'per_seat' });
    const locked = await contract('Amendment with posted costs', 'active', dates.after, { unit_price: '10.00', pricing_model: 'per_seat' });
    const [posted] = await db('subscription_cost_allocations').insert({ subscription_id: locked.id,
      period_month: dates.today.slice(0, 7) + '-01', allocation_basis: 'organization_wide', amount: '9.00', is_locked: true });
    const licenses = createLicenseAllocationService(createLicenseAllocationRepository(() => db));
    await licenses.allocate({ poolId: row.pool, employeeId: ids.admin.employee, effectiveDate: dates.today, reason }, ids.admin.id);
    await licenses.allocate({ poolId: row.pool, employeeId: ids.it_manager.employee, effectiveDate: dates.after, reason }, ids.admin.id);

    await withHttp(db, createSubscriptionLifecycleService(() => db), ids, async (_request, api) => {
      const draft = { subscriptionName: 'Original draft', vendorId, productId, scopeType: 'department', scopeId: department,
        costCenterId: center, billingCycle: 'monthly', sourceCost: null };
      const createdDraft = await api('/subscriptions', 'POST', 'it_manager', draft);
      assert.equal(createdDraft.status, 201, JSON.stringify(createdDraft.body));
      const draftPath = '/subscriptions/' + createdDraft.body.item.id;
      const updatedDraft = await api(draftPath, 'PATCH', 'it_manager', { ...draft, subscriptionName: 'Changed draft',
        revision: createdDraft.body.item.revision, purchaseOrderNumber: 'DRAFT-PO' });
      assert.equal(updatedDraft.status, 200, JSON.stringify(updatedDraft.body));
      assert.equal((await api(draftPath, 'GET', 'admin')).body.item.purchaseOrderNumber, 'DRAFT-PO');

      const endpoint = '/subscriptions/' + row.id;
      const original = (await api(endpoint, 'GET', 'it_manager')).body.item;
      const details = { editActive: true, revision: original.revision, subscriptionName: 'Renamed active contract',
        scopeType: 'department', scopeId: department, costCenterId: center, vendorId: updatedVendor, productId: updatedProduct };
      assert.equal((await api(endpoint, 'PATCH', 'business_user', details)).status, 403);
      assert.equal((await api(endpoint, 'PATCH', 'it_manager', { ...details, productId })).status, 400);
      const edited = await api(endpoint, 'PATCH', 'it_manager', details);
      assert.equal(edited.status, 200, JSON.stringify(edited.body));
      const fresh = (await api(endpoint, 'GET', 'admin')).body.item;
      assert.equal(fresh.subscriptionName, details.subscriptionName);
      assert.deepEqual([fresh.vendorId, fresh.productId, fresh.buhId, fresh.divisionId, fresh.departmentId, fresh.costCenterId],
        [updatedVendor, updatedProduct, buh, division, department, center]);
      const amendment = endpoint + '/amendment';
      const choices = await api(amendment, 'GET', 'it_manager');
      assert.equal(choices.status, 200, JSON.stringify(choices.body));
      assert.deepEqual([choices.body.available, choices.body.licenseTypeId, choices.body.purchasedQuantity,
        choices.body.occupiedQuantity, choices.body.unitPrice], [true, licenseTypeId, 3, 2, '10.00']);
      const input = { revision: fresh.revision, effectiveFrom: dates.today, endDate: dates.after, renewalDate: dates.after,
        planName: 'New plan', billingCycle: 'quarterly', billingStartDate: dates.today, purchaseOrderNumber: 'AMEND-PO',
        autoRenewal: true, renewalNoticeDays: 2, maximumAllowedUsers: 5, discountAmount: '1', taxPercentage: '5',
        pricingModel: 'per_seat', currency: 'EUR', purchasedQuantity: 4, licenseTypeId, unitPrice: '12.00',
        reason: 'Approved amendment fixture', verified: true };
      const lockedPath = '/subscriptions/' + locked.id;
      const lockedRecord = (await api(lockedPath, 'GET', 'it_manager')).body.item;
      const lockedChange = await api(lockedPath + '/amendment', 'POST', 'it_manager', { ...input, revision: lockedRecord.revision });
      assert.equal(lockedChange.status, 409, JSON.stringify(lockedChange.body));
      assert.match(lockedChange.body.error.message, /posted expense month/);
      assert.equal((await db('subscription_cost_allocations').where({ id: posted }).first()).amount, '9.00');
      assert.equal((await savedFinancialPeriod(db, locked.period)).effectiveTo, null);
      const refused = await api(amendment, 'POST', 'it_manager', { ...input, purchasedQuantity: 1 });
      assert.equal(refused.body.error.code, 'SUBSCRIPTION_AMENDMENT_BLOCKED', JSON.stringify(refused.body));
      assert.match(refused.body.error.message, /reserved seats/);
      const submitted = await api(amendment, 'POST', 'it_manager', input);
      assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
      assert.equal(submitted.body.item.amendment, true);
      const approval = '/approvals/' + submitted.body.item.id + '/approve';
      assert.equal((await api(approval, 'POST', 'it_manager', {})).status, 403);
      assert.equal((await api(endpoint, 'GET', 'admin')).body.item.billingCycle, 'monthly');
      assert.equal((await savedFinancialPeriod(db, row.period)).effectiveTo, null);
      const approved = await api(approval, 'POST', 'admin', {});
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      assert.equal(approved.body.item.status, 'approved');
      const result = (await api(endpoint, 'GET', 'admin')).body.item;
      assert.equal(result.status, 'active');
      assert.equal(result.planName, input.planName);
      assert.equal(result.purchaseOrderNumber, input.purchaseOrderNumber);
      assert.equal(result.billingCycle, input.billingCycle);
      assert.equal(result.autoRenewal, true);
      assert.deepEqual([result.cost.currency, result.cost.totalAmount], ['EUR', '49.35']);
      assert.equal((await db('subscription_license_pools').where({ id: row.pool }).first()).purchased_quantity, 4);
      assert.equal((await db('subscription_terms').where({ id: row.term }).first()).status, 'superseded');
      const originalPeriod = await savedFinancialPeriod(db, row.period);
      assert.equal(originalPeriod.total_amount, '30.00');
      assert.equal(originalPeriod.monthly_equivalent, '30.00');
      assert.ok(originalPeriod.effectiveTo < dates.today);
      assert.equal((await db('audit_logs').where({ record_id: row.id, action: 'contract_amendment_applied' }).first()).actor_user_id, ids.admin.id);
      // Retire the original pool when its type changes so its dated capacity remains readable.
      const [newType] = await db('license_types').insert({ code: 'AMEND-NAMED', name: 'Revised license type', is_exclusive: false });
      const replaceable = await contract('Type-amended subscription', 'active', dates.after, { unit_price: '10.00', pricing_model: 'per_seat' });
      const typePath = '/subscriptions/' + replaceable.id;
      const typeRecord = (await api(typePath, 'GET', 'it_manager')).body.item;
      const switchType = await api(typePath + '/amendment', 'POST', 'it_manager',
        { ...input, revision: typeRecord.revision, licenseTypeId: newType, purchasedQuantity: 3 });
      assert.equal(switchType.status, 201, JSON.stringify(switchType.body));
      const typeApproved = await api('/approvals/' + switchType.body.item.id + '/approve', 'POST', 'admin', {});
      assert.equal(typeApproved.status, 200, JSON.stringify(typeApproved.body));
      assert.equal((await api(typePath, 'GET', 'admin')).body.item.licenseTypeId, newType);
      assert.deepEqual(await db('subscription_license_pools').where('subscription_id', replaceable.id).orderBy('id')
        .select('license_type_id', 'status', 'purchased_quantity'), [
        { license_type_id: licenseTypeId, status: 'inactive', purchased_quantity: 3 },
        { license_type_id: newType, status: 'active', purchased_quantity: 3 },
      ]);
      const { createCostAllocationRepository } = require('../src/modules/cost-allocation/cost-allocation.repository.js');
      const { loadCostAllocationPreview } = require('../src/modules/finance/cost-allocation-preview.repository.js');
      const rules = createCostAllocationRepository(() => db);
      const month = dates.today.slice(0, 7);
      const [[{ monthEnd }]] = await db.raw("SELECT CAST(LAST_DAY(UTC_DATE()) AS CHAR) AS monthEnd");
      const [otherDepartment] = await db('departments').insert({ division_id: division, department_name: 'Other amendment department' });
      await db('employees').where({ id: ids.admin.employee }).update({ department_id: department });
      async function submitChange(target, changes) {
        const saved = (await api('/subscriptions/' + target.id, 'GET', 'it_manager')).body.item;
        return api('/subscriptions/' + target.id + '/amendment', 'POST', 'it_manager', {
          revision: saved.revision, effectiveFrom: dates.today, reason, verified: true, ...changes,
        });
      }
      async function approveChange(request) {
        assert.equal(request.status, 201, JSON.stringify(request.body));
        const result = await api('/approvals/' + request.body.item.id + '/approve', 'POST', 'admin', {});
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return result;
      }
      async function addRule(target, method, targets = [{ departmentId: department }]) {
        await db('subscription_cost_allocation_rules').insert(targets.map(entry => ({
          subscription_id: target.id, rule_set_id: randomBytes(16).toString('hex'), allocation_method: method,
          department_id: ['dedicated', 'seat_based'].includes(method) ? null : entry.departmentId,
          allocation_percentage: entry.percentage ?? null, manual_amount: entry.amount ?? null,
          manual_currency: method === 'manual' ? 'USD' : null,
          effective_from: month + '-01', effective_to: method === 'manual' ? monthEnd : null, created_by: ids.admin.id,
        })));
      }

      // Each transition uses a separate contract so the existing same-day amendment restriction remains intact.
      for (const from of ['per_seat', 'fixed']) {
        for (const configured of [false, true]) {
          const target = await contract('Pricing transition ' + from + configured, 'active', dates.after,
            { pricing_model: from, unit_price: from === 'fixed' ? '30.00' : '10.00' });
          await db('subscription_terms').where({ id: target.term }).update({
            plan_name: 'Preserved plan', purchase_order_number: 'KEEP-PO', auto_renewal: true,
            maximum_allowed_users: 9, renewal_notice_days: 2,
          });
          await licenses.allocate({ poolId: target.pool, employeeId: ids.admin.employee, effectiveDate: dates.today, reason }, ids.admin.id);
          const assigned = await db('license_allocations').where('subscription_id', target.id);
          const allocationsBefore = await db('license_allocation_history').whereIn('license_allocation_id', assigned.map(row => row.id));
          if (configured) {
            const set = randomBytes(16).toString('hex');
            await db('subscription_cost_allocation_rules').insert([department, otherDepartment].map(departmentId => ({
              subscription_id: target.id, rule_set_id: set, allocation_method: 'percentage', department_id: departmentId,
              allocation_percentage: '50.0000', effective_from: month + '-01', created_by: ids.admin.id,
            })));
          }
          const savedRules = await rules.listRules(target.id);
          const to = from === 'fixed' ? 'per_seat' : 'fixed';
          await approveChange(await submitChange(target, { pricingModel: to, [to === 'fixed' ? 'fixedPrice' : 'unitPrice']: to === 'fixed' ? '45.00' : '15.00' }));
          const fresh = (await api('/subscriptions/' + target.id, 'GET', 'admin')).body.item;
          assert.equal(fresh.planName, 'Preserved plan');
          assert.equal(fresh.purchaseOrderNumber, 'KEEP-PO');
          assert.equal(fresh.autoRenewal, true);
          assert.equal(fresh.maximumAllowedUsers, 9);
          assert.equal(fresh.renewalNoticeDays, 2);
          assert.equal(fresh.endDate, dates.after);
          assert.equal(fresh.renewalDate, dates.after);
          assert.equal(fresh.billingCycle, 'monthly');
          assert.equal((await db('subscriptions').where({ id: target.id }).first()).pricing_model, to);
          assert.equal((await db('subscription_license_pools').where({ id: target.pool }).first()).purchased_quantity, 3);
          assert.deepEqual(await db('license_allocations').where('subscription_id', target.id), assigned);
          assert.deepEqual(await db('license_allocation_history').whereIn('license_allocation_id', assigned.map(row => row.id)), allocationsBefore);
          assert.deepEqual(await rules.listRules(target.id), savedRules);
          const preview = await loadCostAllocationPreview(db, target.id, month, savedRules);
          assert.ok(preview.totals.every(total => total.reconciled));
          const newest = await db('subscription_financial_history as f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
            .where('t.subscription_id', target.id).orderBy('f.id', 'desc').first('f.id', 'f.pricing_model', 'f.total_amount');
          assert.equal(newest.total_amount, '45.00');
          assert.ok(preview.lines.some(line => line.financialPeriodId === newest.id
            && line.method === (configured ? 'percentage' : to === 'fixed' ? 'license_based' : 'seat_based')));
          assert.equal((await savedFinancialPeriod(db, target.period)).total_amount, '30.00');
        }
      }

      const reduced = await contract('Safe capacity reduction', 'active', dates.after, { pricing_model: 'per_seat', unit_price: '10.00' });
      await licenses.allocate({ poolId: reduced.pool, employeeId: ids.admin.employee, effectiveDate: dates.today, reason }, ids.admin.id);
      const occupiedRows = await db('license_allocations').where('subscription_id', reduced.id);
      const incompatibleType = await submitChange(reduced, { licenseTypeId: newType });
      assert.equal(incompatibleType.status, 409, JSON.stringify(incompatibleType.body));
      assert.match(incompatibleType.body.error.message, /Release all assigned/);
      await approveChange(await submitChange(reduced, { purchasedQuantity: 2 }));
      assert.equal((await db('subscription_license_pools').where({ id: reduced.pool }).first()).purchased_quantity, 2);
      assert.deepEqual(await db('license_allocations').where('subscription_id', reduced.id), occupiedRows);

      for (const method of ['license_based', 'seat_based']) {
        const target = await contract('Seatless conflict ' + method, 'active', dates.after, { pricing_model: 'per_seat', unit_price: '10.00' });
        await addRule(target, method);
        const before = await rules.listRules(target.id);
        const refused = await submitChange(target, { pricingModel: 'fixed', fixedPrice: '30.00', purchasedQuantity: 0, licenseTypeId: null });
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.equal(refused.body.error.code, 'INCOMPATIBLE_COST_ALLOCATION_METHOD');
        assert.deepEqual(await rules.listRules(target.id), before);
        assert.equal((await db('subscription_license_pools').where({ id: target.pool }).first()).status, 'active');
      }

      const manual = await contract('Manual amount protection', 'active', dates.after, { pricing_model: 'fixed', unit_price: '30.00' });
      const recognized = await loadCostAllocationPreview(db, manual.id, month, []);
      await addRule(manual, 'manual', [{ departmentId: department, amount: recognized.totals[0].recognizedAmount }]);
      const manualBefore = await rules.listRules(manual.id);
      assert.equal((await submitChange(manual, { fixedPrice: '60.00' })).status, 409);
      assert.equal((await submitChange(manual, { currency: 'EUR' })).status, 409);
      await approveChange(await submitChange(manual, { planName: 'Same cost, new plan' }));
      assert.deepEqual(await rules.listRules(manual.id), manualBefore);

      const lateRule = await contract('Recheck rule at approval', 'active', dates.after, { pricing_model: 'per_seat', unit_price: '10.00' });
      const pending = await submitChange(lateRule, { pricingModel: 'fixed', fixedPrice: '30.00', purchasedQuantity: 0, licenseTypeId: null });
      assert.equal(pending.status, 201, JSON.stringify(pending.body));
      await addRule(lateRule, 'license_based');
      const blockedApproval = await api('/approvals/' + pending.body.item.id + '/approve', 'POST', 'admin', {});
      assert.equal(blockedApproval.status, 409, JSON.stringify(blockedApproval.body));
      assert.equal((await db('approval_requests').where({ id: pending.body.item.id }).first()).status, 'pending');
      assert.equal((await savedFinancialPeriod(db, lateRule.period)).effectiveTo, null);
      assert.equal((await db('subscription_license_pools').where({ id: lateRule.pool }).first()).status, 'active');

      const dedicated = await contract('Dedicated scope protection', 'active', dates.after, { pricing_model: 'fixed', unit_price: '30.00' });
      await db('subscriptions').where({ id: dedicated.id }).update({ department_id: department, division_id: division, buh_id: buh });
      await addRule(dedicated, 'dedicated');
      const dedicatedPath = '/subscriptions/' + dedicated.id;
      const dedicatedRecord = (await api(dedicatedPath, 'GET', 'it_manager')).body.item;
      const missingOwnerDepartment = await api(dedicatedPath, 'PATCH', 'it_manager',
        { editActive: true, revision: dedicatedRecord.revision, scopeType: 'organization', scopeId: null });
      assert.equal(missingOwnerDepartment.status, 409, JSON.stringify(missingOwnerDepartment.body));
      assert.equal(missingOwnerDepartment.body.error.code, 'ALLOCATION_DEPARTMENT_REQUIRED');
      const wrongOwner = await api(dedicatedPath, 'PATCH', 'it_manager',
        { revision: dedicatedRecord.revision, ownerEmployeeId: ids.business_user.employee });
      assert.equal(wrongOwner.status, 400, JSON.stringify(wrongOwner.body));
      assert.equal(wrongOwner.body.error.code, 'INVALID_SUBSCRIPTION_OWNER_SCOPE');
      assert.equal((await db('subscriptions').where({ id: dedicated.id }).first()).department_id, department);
      assert.equal((await db('subscription_cost_allocations').where({ id: posted }).first()).amount, '9.00');

    });
  } finally {
    try {
      if (db) await db.destroy();
      if (created) await owner.raw('DROP DATABASE ??', [schema]);
    } finally { await owner.destroy(); }
  }
});
