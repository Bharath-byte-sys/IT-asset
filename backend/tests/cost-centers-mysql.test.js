'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { createApiRoutes } = require('../src/api/index.js');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createOrganizationRepository } = require('../src/modules/organization/organization.repository.js');
const { createOrganizationService } = require('../src/modules/organization/organization.service.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');
const { createCatalogService } = require('../src/modules/vendors/catalog.service.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');

async function seedDatabase(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
  await db('buh_master').insert([{ id: 11, buh_code: 'Fixture North' }, { id: 12, buh_code: 'Fixture South' }]);
  await db('divisions').insert([
    { id: 21, division_name: 'Engineering', buh_id: 11 },
    { id: 22, division_name: 'Business Systems', buh_id: 12 },
  ]);
  await db('departments').insert([
    { id: 31, department_name: 'Development', division_id: 21 },
    { id: 32, department_name: 'Product', division_id: 21 },
    { id: 33, department_name: 'IT Operations', division_id: 22 },
  ]);
  await db('employees').insert({
    id: 1, employee_code: 'FIX-ADMIN', full_name: 'Fixture Administrator', work_email: 'admin@example.test', department_id: 31,
  });
  await db('roles').insert({ id: 1, code: 'admin', name: 'Administrator' });
  await db('users').insert({ id: 1, employee_id: 1, role_id: 1, password_hash: 'fixture-unused-login' });
  await db('vendors').insert({ id: 1, vendor_name: 'Fixture Vendor' });
  await db('product_categories').insert({ id: 1, category_name: 'Fixture Software' });
  await db('products').insert({ id: 1, vendor_id: 1, category_id: 1, product_name: 'Fixture Product' });
}

async function startApi(db) {
  const origin = 'http://127.0.0.1:5173';
  const adminPermissions = ['employees.view', 'users.manage', 'dashboard.admin.view', 'settings.manage'];
  const accounts = new Map([
    ['admin', ['admin', adminPermissions]],
    ['reader', ['admin', ['employees.view']]],
    ['manager', ['it_manager', ['subscriptions.view', 'subscriptions.create']]],
    ['buh', ['business_user', ['employees.view', 'users.manage', 'subscriptions.view']]],
  ].map(([name, [role, grants]], index) => [
    name, { token: newAuthToken(), user: { id: String(index + 1), role }, grants },
  ]));
  const loadPermissions = async (id, _role, requested) =>
    requested.filter(grant => [...accounts.values()].some(account => account.user.id === id && account.grants.includes(grant)));
  const auth = {
    enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return [...accounts.values()].find(account => account.token === token); } },
  };
  const organizations = createOrganizationService(createOrganizationRepository(() => db));
  const subscriptions = createSubscriptionService(createSubscriptionRepository(() => db));
  const catalog = createCatalogService(createCatalogRepository(() => db));
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createApiRoutes(auth, loadPermissions, organizations, undefined, catalog, subscriptions));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    async call(path, { method = 'GET', account = 'admin', body, csrf = true, status = 200, code } = {}) {
      const headers = { Origin: origin };
      const cookies = [];
      if (accounts.has(account)) cookies.push('iam_session=' + accounts.get(account).token);
      if (method !== 'GET' && csrf) {
        const token = newAuthToken();
        cookies.push('iam_csrf=' + token);
        headers['X-CSRF-Token'] = token;
      }
      if (cookies.length > 0) headers.Cookie = cookies.join('; ');
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + path, {
        method, headers, body: JSON.stringify(body),
      });
      const data = await response.json();
      assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(data));
      if (code) assert.equal(data.error?.code, code);
      return data;
    },
    async close() {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

test('Cost Center HTTP workflows persist and enforce department-scoped subscription linkage in isolated MySQL', {
  skip: process.env.COST_CENTERS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local isolated MySQL server.');
  const { database: _configuredDatabase, ...connection } = config.connection;
  const admin = knex({ ...config, connection });
  const schema = 'cost_centers_fixture_' + randomBytes(6).toString('hex');
  let created = false;
  let db;
  let api;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await seedDatabase(db);
    api = await startApi(db);
    const { call } = api;
    const vendorInput = { vendorName: 'Role audit vendor', vendorCode: 'RBAC-VENDOR' };
    const vendorRequest = { method: 'POST', body: vendorInput };
    await call('/vendors', { ...vendorRequest, account: 'manager', status: 403, code: 'FORBIDDEN' });
    assert.equal(await db('vendors').where('vendor_code', vendorInput.vendorCode).first('id'), undefined);
    const { item: vendor } = await call('/vendors', { ...vendorRequest, status: 201 });
    assert.ok(await db('vendors').where({ id: vendor.id, vendor_code: vendorInput.vendorCode }).first('id'));
    const centersPath = '/org/cost-centers';
    const subscriptionsPath = '/subscriptions';
    const centerInput = {
      costCenterCode: ' FIX-CC-01 ', costCenterName: ' Build  Tools % ', buhId: 11, divisionId: 21, departmentId: 31,
      status: 'active',
    };
    const addCenter = (body, options) => call(centersPath, { method: 'POST', body, status: 201, ...options });
    const editCenter = (id, body, options) => call(centersPath + '/' + id, { method: 'PUT', body, ...options });
    const setStatus = (id, status, options) => call(centersPath + '/' + id + '/status',
      { method: 'PATCH', body: { status }, ...options });

    assert.deepEqual((await call(centersPath)).summary, { total: 0, active: 0, inactive: 0 });
    await call(centersPath, { account: 'anonymous', status: 401, code: 'UNAUTHENTICATED' });
    for (const account of ['manager', 'buh']) await call(centersPath, { account, status: 403, code: 'FORBIDDEN' });
    await addCenter(centerInput, { account: 'reader', status: 403, code: 'FORBIDDEN' });
    await addCenter(centerInput, { csrf: false, status: 403, code: 'CSRF_REJECTED' });
    await addCenter({ ...centerInput, buhId: 12 }, { status: 400, code: 'INVALID_ORGANIZATION_INPUT' });

    assert.deepEqual((await call('/org/divisions?buhId=11')).items.map(row => row.id), [21]);
    assert.deepEqual((await call('/org/departments?buhId=11&divisionId=21')).items.map(row => row.id), [31, 32]);
    assert.deepEqual((await call('/org/departments?buhId=11&divisionId=22')).items, []);
    const changeBuh = { method: 'PUT', body: { buhCode: 'Fixture North', headEmployeeId: null, status: 'Inactive' } };
    await call('/org/buh/11', { ...changeBuh, status: 409, code: 'BUH_HAS_ACTIVE_DIVISIONS' });
    assert.equal((await db('buh_master').where('id', 11).first('status')).status, 'Active');
    const [inactiveBuh] = await db('buh_master').insert({ buh_code: 'Fixture no divisions' });
    await call('/org/buh/' + inactiveBuh, { ...changeBuh, body: { ...changeBuh.body, buhCode: 'Fixture no divisions' } });
    assert.equal((await db('buh_master').where('id', inactiveBuh).first('status')).status, 'Inactive');
    const changeDepartment = { method: 'PATCH', body: { status: 'inactive', reason: 'Confirmed no active dependencies.' } };
    await call('/org/departments/31/status', { ...changeDepartment, status: 409, code: 'DEPARTMENT_HAS_ACTIVE_DEPENDENTS' });
    assert.equal((await db('departments').where('id', 31).first('status')).status, 'active');
    await call('/org/departments/32/status', { ...changeDepartment, account: 'manager', status: 403, code: 'FORBIDDEN' });
    assert.equal((await db('departments').where('id', 32).first('status')).status, 'active');
    await call('/org/departments/32/status', changeDepartment);
    assert.equal((await db('departments').where('id', 32).first('status')).status, 'inactive');
    await call('/org/departments/32/status', { ...changeDepartment, body: { status: 'active' } });
    assert.equal((await db('departments').where('id', 32).first('status')).status, 'active');

    // PRD §5.9: a Division is deactivated, never deleted, once nothing active depends on it.
    const divisionStatus = status => db('divisions').where('id', 22).first('status').then(row => row.status);
    const changeDivision = { method: 'PATCH', body: { status: 'inactive', reason: 'Division merged into Engineering.' } };
    await call('/org/divisions/22/status', { ...changeDivision, status: 409, code: 'DIVISION_HAS_ACTIVE_DEPARTMENTS' });
    await call('/org/divisions/22/status', { ...changeDivision, account: 'manager', status: 403, code: 'FORBIDDEN' });
    await call('/org/divisions/22/status', { ...changeDivision, csrf: false, status: 403, code: 'CSRF_REJECTED' });
    await call('/org/divisions/22/status', { method: 'PATCH', body: { status: 'inactive' }, status: 400,
      code: 'INVALID_ORGANIZATION_INPUT' });
    assert.equal(await divisionStatus(), 'active');
    await call('/org/departments/33/status', changeDepartment);
    const { item: retiredDivision } = await call('/org/divisions/22/status', changeDivision);
    assert.equal(retiredDivision.status, 'inactive');
    assert.equal((await call('/org/divisions/22')).item.status, 'inactive');
    assert.equal((await call('/org/departments/33')).item.employeeEligible, false);
    await call('/org/departments', { method: 'POST', body: { departmentName: 'Late addition', divisionId: 22 },
      status: 400, code: 'INVALID_ORGANIZATION_INPUT' });
    await call('/org/departments/33/status', { ...changeDepartment, body: { status: 'active' }, status: 400,
      code: 'INVALID_ORGANIZATION_INPUT' });
    // An inactive Division no longer blocks its BUH, and an inactive BUH blocks the Division's reactivation.
    const southBuh = { method: 'PUT', body: { buhCode: 'Fixture South', headEmployeeId: null, status: 'Inactive' } };
    await call('/org/buh/12', southBuh);
    await call('/org/divisions/22/status', { ...changeDivision, body: { status: 'active' }, status: 400,
      code: 'INVALID_ORGANIZATION_INPUT' });
    await call('/org/buh/12', { ...southBuh, body: { ...southBuh.body, status: 'Active' } });
    assert.equal((await call('/org/divisions/22/status', { ...changeDivision, body: { status: 'active' } })).item.status, 'active');
    await call('/org/departments/33/status', { ...changeDepartment, body: { status: 'active' } });
    assert.deepEqual(await db('audit_logs').where({ module: 'organization', record_id: 22 })
      .whereIn('action', ['division_activated', 'division_deactivated']).orderBy('id').pluck('action'),
    ['division_deactivated', 'division_activated']);

    // PRD §3: a configurable BUH Name is the label shown on related organization records.
    const nameBuh = (id, code, buhName, options) => call('/org/buh/' + id,
      { method: 'PUT', body: { buhCode: code, buhName, headEmployeeId: null, status: 'Active' }, ...options });
    assert.equal((await nameBuh(11, 'Fixture North', '  North   Business Unit ')).item.name, 'North Business Unit');
    assert.equal((await call('/org/departments/31')).item.buh.displayLabel, 'North Business Unit');
    assert.equal((await call('/org/divisions/21')).item.buh.name, 'North Business Unit');
    await nameBuh(12, 'Fixture South', 'north business unit', { status: 409, code: 'DUPLICATE_ORGANIZATION_RECORD' });
    await call('/org/buh/11', { method: 'PUT', body: { buhCode: 'Fixture North', headEmployeeId: null, status: 'Active' } });
    assert.equal((await db('buh_master').where('id', 11).first('buh_name')).buh_name, 'North Business Unit');
    const namedAudit = await db('audit_logs').where({ module: 'organization', action: 'buh_modified', record_id: 11 })
      .orderBy('id', 'desc').first('new_values');
    const namedValues = typeof namedAudit.new_values === 'string' ? JSON.parse(namedAudit.new_values) : namedAudit.new_values;
    assert.equal(namedValues.buhName, 'North Business Unit');
    await nameBuh(11, 'Fixture North', '');
    assert.equal((await db('buh_master').where('id', 11).first('buh_name')).buh_name, null);

    const { item: first } = await addCenter(centerInput);
    assert.equal(first.costCenterCode, 'FIX-CC-01');
    assert.equal(first.costCenterName, 'Build Tools %');
    assert.deepEqual(first.department, { id: 31, departmentName: 'Development' });
    assert.deepEqual(first.division, { id: 21, divisionName: 'Engineering' });
    assert.equal(first.buh.id, 11);
    assert.deepEqual(first.subscriptions, []);
    await addCenter({ ...centerInput, costCenterCode: 'fix-cc-01', costCenterName: 'Alternate tools' },
      { status: 409, code: 'DUPLICATE_ORGANIZATION_RECORD' });
    await addCenter({ ...centerInput, costCenterCode: 'FIX-CC-DUP' }, { status: 409, code: 'DUPLICATE_ORGANIZATION_RECORD' });

    const { item: second } = await addCenter({
      ...centerInput, costCenterCode: 'FIX-CC-02', costCenterName: 'Cloud services', status: 'inactive',
    });
    const { item: third } = await addCenter({
      costCenterCode: 'FIX-CC-03', costCenterName: 'Network tools', buhId: 12, divisionId: 22, departmentId: 33,
      status: 'active',
    });
    const list = await call(centersPath + '?pageSize=1&page=2', { account: 'reader' });
    assert.deepEqual(list.actions, { view: true, edit: false });
    assert.deepEqual(list.summary, { total: 3, active: 2, inactive: 1 });
    assert.deepEqual(list.pagination, { page: 2, pageSize: 1, total: 3, totalPages: 3 });
    assert.equal(list.items[0].id, second.id);
    const filtered = await call(centersPath + '?buhId=11&divisionId=21&departmentId=31&status=inactive&page=8&pageSize=1');
    assert.deepEqual(filtered.summary, list.summary);
    assert.deepEqual(filtered.pagination, { page: 1, pageSize: 1, total: 1, totalPages: 1 });
    assert.deepEqual(filtered.items.map(row => row.id), [second.id]);
    assert.deepEqual((await call(centersPath + '?q=%25')).items.map(row => row.id), [first.id]);
    assert.deepEqual((await call(centersPath + '?q=fix-cc-03')).items.map(row => row.id), [third.id]);

    const editedInput = { ...centerInput, costCenterCode: 'FIX-CC-01A', costCenterName: 'Development Tools %' };
    const { item: edited } = await editCenter(first.id, editedInput);
    assert.equal(edited.costCenterName, editedInput.costCenterName);
    assert.deepEqual(await db('cost_centers').where({ id: first.id }).first('department_id', 'cost_center_code'), {
      department_id: 31, cost_center_code: 'FIX-CC-01A',
    });

    const { costCenters: activeOptions } = await call(subscriptionsPath + '/catalog', { account: 'manager' });
    assert.deepEqual(activeOptions.map(row => [row.id, row.departmentId]), [[first.id, 31], [third.id, 33]]);
    const draft = {
      subscriptionName: 'Fixture Department Subscription', vendorId: 1, productId: 1,
      billingCycle: 'monthly', scopeType: 'department', scopeId: 31, costCenterId: first.id, sourceCost: null,
    };
    const addDraft = (body, options) => call(subscriptionsPath, { method: 'POST', body, status: 201, ...options });
    await addDraft({ ...draft, costCenterId: third.id }, { status: 400, code: 'INVALID_SUBSCRIPTION_COST_CENTER' });
    await addDraft({ ...draft, costCenterId: second.id }, { status: 400, code: 'INVALID_SUBSCRIPTION_COST_CENTER' });

    const { item: saved } = await addDraft(draft);
    assert.equal(saved.costCenterId, first.id);
    assert.equal(saved.costCenterStatus, 'active');
    assert.equal(saved.divisionId, 21);
    assert.equal(saved.buhId, 11);
    assert.deepEqual(await db('subscriptions').where({ id: saved.id }).first('cost_center_id', 'department_id'), {
      cost_center_id: first.id, department_id: 31,
    });
    await assert.rejects(db('subscriptions').where({ id: saved.id }).update({ cost_center_id: third.id }),
      { code: 'ER_NO_REFERENCED_ROW_2' });

    const path = centersPath + '/' + first.id;
    const { item: linked } = await call(path);
    assert.equal(linked.departmentLocked, true);
    assert.deepEqual(linked.subscriptions, [{ id: saved.id, subscriptionName: draft.subscriptionName, status: 'draft' }]);
    await editCenter(first.id, { ...editedInput, departmentId: 32 },
      { status: 409, code: 'COST_CENTER_DEPARTMENT_LINKED' });

    assert.equal((await setStatus(first.id, 'inactive')).item.status, 'inactive');
    assert.deepEqual((await call(centersPath)).summary, { total: 3, active: 1, inactive: 2 });
    assert.deepEqual((await call(subscriptionsPath + '/catalog')).costCenters.map(row => row.id), [third.id]);
    const itemPath = subscriptionsPath + '/' + saved.id;
    const { item: detail } = await call(itemPath);
    assert.equal(detail.costCenterStatus, 'inactive');
    assert.equal(detail.costCenterId, first.id);
    const { item: updated } = await call(itemPath, {
      method: 'PATCH', body: { ...draft, subscriptionName: 'Renamed Fixture Subscription', revision: detail.revision },
    });
    assert.equal(updated.costCenterId, first.id);
    assert.equal(updated.costCenterStatus, 'inactive');
    assert.equal((await db('subscriptions').where({ id: saved.id }).first('cost_center_id')).cost_center_id, first.id);
    assert.equal((await call(path)).item.subscriptions[0].subscriptionName, 'Renamed Fixture Subscription');

    assert.equal((await setStatus(first.id, 'active')).item.status, 'active');
    assert.deepEqual((await call(centersPath)).summary, { total: 3, active: 2, inactive: 1 });
    assert.deepEqual((await call(subscriptionsPath + '/catalog')).costCenters.map(row => row.id), [first.id, third.id]);
    assert.deepEqual(await db('audit_logs').where({ module: 'cost_centers', record_id: first.id, actor_user_id: 1 })
      .orderBy('id').pluck('action'), [
      'cost_center_created', 'cost_center_modified', 'cost_center_deactivated', 'cost_center_activated',
    ]);

    const { item: activeDraft } = await addDraft({ ...draft, subscriptionName: 'Fixture Active Cost Center', costCenterId: null });
    const activePath = subscriptionsPath + '/' + activeDraft.id;
    await db('subscriptions').where({ id: activeDraft.id }).update({ status: 'pending_approval' });
    await db('subscriptions').where({ id: activeDraft.id }).update({ status: 'active' });
    const { item: active } = await call(activePath);
    const saveCenter = (revision, costCenterId, options) => call(activePath, {
      method: 'PATCH', body: { revision, costCenterId }, ...options,
    });
    await saveCenter(active.revision, third.id, { status: 400, code: 'INVALID_SUBSCRIPTION_COST_CENTER' });
    await saveCenter(active.revision, second.id, { status: 400, code: 'INVALID_SUBSCRIPTION_COST_CENTER' });
    const { item: assigned } = await saveCenter(active.revision, first.id);
    assert.notEqual(assigned.revision, active.revision);
    assert.equal(assigned.status, 'active');
    assert.equal(assigned.costCenterId, first.id);
    assert.deepEqual(await db('subscriptions').where({ id: active.id }).first('cost_center_id', 'department_id'), {
      cost_center_id: first.id, department_id: 31,
    });
    assert.equal((await call(activePath)).item.costCenterId, first.id);
    await saveCenter(active.revision, null, { status: 409, code: 'SUBSCRIPTION_SAVE_CONFLICT' });
    const { item: cleared } = await saveCenter(assigned.revision, null);
    assert.equal(cleared.costCenterId, null);
    assert.equal((await db('subscriptions').where({ id: active.id }).first('cost_center_id')).cost_center_id, null);
    const audit = await db('audit_logs').where({ module: 'subscriptions', action: 'commercial_metadata_updated', record_id: active.id })
      .orderBy('id').pluck('new_values');
    assert.deepEqual(audit.map(value => (typeof value === 'string' ? JSON.parse(value) : value).costCenterId), [first.id, null]);

    const archivedAt = db.fn.now();
    await db('cost_centers').where('id', first.id).update({ archived_at: archivedAt });
    await setStatus(first.id, 'active', { status: 409, code: 'COST_CENTER_ARCHIVED' });
    await addDraft({ ...draft, subscriptionName: 'New Archived Center Assignment' },
      { status: 400, code: 'INVALID_SUBSCRIPTION_COST_CENTER' });
    assert.deepEqual((await call(subscriptionsPath + '/catalog?kind=costCenters&departmentId=31')).items, []);

    await db('divisions').where('id', 22).update({ status: 'inactive' });
    await addCenter({ ...centerInput, costCenterCode: 'FIX-CC-04', buhId: 12, divisionId: 22, departmentId: 33 },
      { status: 400, code: 'INVALID_ORGANIZATION_INPUT' });
    assert.deepEqual((await call(subscriptionsPath + '/catalog')).costCenters, []);
    assert.deepEqual((await call(subscriptionsPath + '/lookups/divisions?buhId=12', { account: 'manager' })).items, []);
    await addDraft({ ...draft, subscriptionName: 'New Inactive Division Assignment', scopeId: 33, costCenterId: third.id },
      { status: 400, code: 'INVALID_SUBSCRIPTION_SCOPE' });

    await db('departments').where('id', 31).update({ archived_at: archivedAt });
    const { item: archivedDetail } = await call(itemPath);
    assert.equal(archivedDetail.costCenterArchived, true);
    assert.equal(archivedDetail.costCenterId, first.id);
    assert.deepEqual((await call(path)).item.subscriptions.map(item => item.id), [saved.id]);
    const { item: preserved } = await call(itemPath, {
      method: 'PATCH', body: { ...draft, subscriptionName: 'Preserved Historical Subscription', revision: archivedDetail.revision },
    });
    assert.equal(preserved.costCenterId, first.id);
    assert.equal(preserved.costCenterArchived, true);
  } finally {
    try {
      if (api) await api.close();
      if (db) await db.destroy();
      if (created) await admin.raw('DROP DATABASE ??', [schema]);
    } finally {
      await admin.destroy();
    }
  }
});
