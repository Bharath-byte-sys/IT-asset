'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig, getDatabase, closeDatabase } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { hashPassword } = require('../src/modules/auth/auth.service.js');
const dashboardPermissions = require('../src/modules/dashboard/dashboard.permissions.json');

const frontend = path.resolve(__dirname, '../../frontend');
const frontendRequire = createRequire(path.join(frontend, 'package.json'));
const host = '127.0.0.1';
const port = 5184;
const origin = 'http://' + host + ':' + port;
const disposal = '20261207000001_add_physical_asset_dispose_permission.cjs';
const stagingRemoval = '20261118000012_drop_employee_import_staging.cjs';

function migrationSource({ includeDisposal }) {
  const directory = path.resolve(__dirname, '../database/migrations');
  return {
    getMigrations: () => readdirSync(directory).filter(name =>
      name.endsWith('.cjs') && (includeDisposal || name !== disposal)).sort(),
    getMigrationName: name => name,
    getMigration: name => name === stagingRemoval
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, name)),
  };
}

async function seed(db, password) {
  const [buh] = await db('buh_master').insert({ buh_code: 'TMP-BUH', buh_name: 'Temporary unit' });
  const [division] = await db('divisions').insert({ division_name: 'Temporary division', buh_id: buh });
  const [department] = await db('departments').insert({ department_name: 'Temporary department', division_id: division });
  const hash = await hashPassword(password);
  const users = {};
  for (const [role, name] of [['admin', 'Fixture Administrator'], ['it_manager', 'Fixture Manager'],
    ['business_user', 'Fixture Business User']]) {
    const email = role + '@approval-fixture.example.test';
    const [employee] = await db('employees').insert({ employee_code: 'TMP-' + role, full_name: name,
      work_email: email, department_id: department });
    const [roleId] = await db('roles').insert({ code: role, name });
    const [id] = await db('users').insert({ employee_id: employee, role_id: roleId, status: 'active', password_hash: hash });
    users[role] = { id, employee, email };
    const { permission, capabilities } = dashboardPermissions[role];
    const assetGrants = role === 'business_user' ? ['organization.finance.view']
      : ['physical-assets.view', 'physical-assets.assign'];
    const codes = [permission, ...capabilities, ...assetGrants];
    await db('permissions').insert(codes.map(code => ({ code }))).onConflict('code').ignore();
    const ids = await db('permissions').whereIn('code', codes).pluck('id');
    await db('role_permissions').insert(ids.map(permissionId => ({ role_id: roleId, permission_id: permissionId })));
  }
  await db('user_organization_scopes').insert({ user_id: users.business_user.id, department_id: department });
  const [vendor] = await db('vendors').insert({ vendor_name: 'Fixture vendor', vendor_code: 'TMP-VND' });
  const [category] = await db('product_categories').insert({ category_name: 'Fixture software' });
  const [product] = await db('products').insert({ vendor_id: vendor, category_id: category, product_name: 'Fixture product' });
  const [license] = await db('license_types').insert({ code: 'TMP-LIC', name: 'Fixture Named License', is_exclusive: false });
  return { ...users, buh, division, department, vendor, product, license };
}

test('a minimal browser draft and independent purchase approval survive reload in isolated MySQL', {
  skip: process.env.APPROVAL_UI_MYSQL_TEST !== '1',
  timeout: 150000,
}, async t => {
  const environment = loadEnvironment();
  const config = readDatabaseConfig(environment);
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(config.connection.host));
  assert.equal(config.connection.database, 'it_asset_management');
  const { database: _configuredSchema, ...connection } = config.connection;
  const schema = 'approval_ui_fixture_' + randomBytes(6).toString('hex');
  assert.match(schema, /^approval_ui_fixture_[0-9a-f]{12}$/u);
  const connector = knex({ ...config, connection });
  const password = randomBytes(24).toString('base64url') + 'F1!';
  let created = false;
  let db;
  let api;
  let vite;
  let browser;
  try {
    await connector.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    Object.assign(process.env, { DB_NAME: schema, AUTH_ENABLED: 'true', NODE_ENV: 'development', FRONTEND_ORIGIN: origin,
      AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'false', AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN: 'false' });
    db = getDatabase();
    db.on('query-error', (error, query) => {
      if (/approval_|subscription_financial_history/u.test(query.sql ?? '')) {
        t.diagnostic('Isolated approval SQL error: ' + error.code + ' ' + error.sqlMessage);
      }
    });
    const [[identity]] = await db.raw('SELECT DATABASE() AS schemaName');
    assert.equal(identity.schemaName, schema);
    await db.migrate.latest({ migrationSource: migrationSource({ includeDisposal: false }) });
    const fixture = await seed(db, password);
    const [, applied] = await db.migrate.up({ name: disposal, migrationSource: migrationSource({ includeDisposal: true }) });
    assert.deepEqual(applied, [disposal]);
    const roles = await db('role_permissions as rp').join('permissions as p', 'p.id', 'rp.permission_id')
      .join('roles as r', 'r.id', 'rp.role_id').where('p.code', 'physical-assets.dispose').orderBy('r.code').pluck('r.code');
    assert.deepEqual(roles, ['admin', 'it_manager']);

    const { createApp } = require('../src/app.js');
    api = createApp().listen(0, host);
    await once(api, 'listening');
    const { createServer } = await import(pathToFileURL(frontendRequire.resolve('vite')).href);
    vite = await createServer({ root: frontend, mode: 'test',
      define: { 'import.meta.env.VITE_AUTH_MODE': JSON.stringify('api'), 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api/v1') },
      server: { host, port, strictPort: true, proxy: { '/api/v1': 'http://' + host + ':' + api.address().port } },
    });
    await vite.listen();
    const { chromium, expect } = frontendRequire('@playwright/test');
    browser = await chromium.launch({ channel: 'chrome' });

    async function login(user) {
      const context = await browser.newContext({ baseURL: origin });
      const { csrfToken } = await (await context.request.get('/api/v1/auth/csrf')).json();
      const response = await context.request.post('/api/v1/auth/login', {
        headers: { Origin: origin, 'X-CSRF-Token': csrfToken }, data: { email: user.email, password },
      });
      assert.equal(response.status(), 200);
      return context;
    }
    async function post(context, route, data, expectedStatus) {
      const { csrfToken } = await (await context.request.get('/api/v1/auth/csrf')).json();
      const response = await context.request.post('/api/v1' + route, {
        headers: { Origin: origin, 'X-CSRF-Token': csrfToken }, data,
      });
      assert.equal(response.status(), expectedStatus);
      return response.json();
    }

    const admin = await login(fixture.admin);
    const manager = await login(fixture.it_manager);
    const business = await login(fixture.business_user);
    assert.equal((await business.request.get('/api/v1/approvals')).status(), 403);
    assert.equal((await manager.request.get('/api/v1/physical-assets/approval-settings')).status(), 403);
    const adminPage = await admin.newPage();
    const approvals = '/subscriptions/approval-requests';
    await adminPage.goto('/dashboard/admin' + approvals);
    await adminPage.getByRole('button', { name: 'Configure policy' }).click();
    await adminPage.getByLabel('Approval rule for new subscriptions').selectOption('always_required');
    await adminPage.getByRole('checkbox', { name: 'Fixture Administrator' }).check();
    await adminPage.getByRole('button', { name: 'Save approval policy' }).click();
    await expect(adminPage.getByText('Approval policy saved.')).toBeVisible();
    await adminPage.reload();
    await adminPage.getByRole('button', { name: 'Configure policy' }).click();
    await expect(adminPage.getByRole('checkbox', { name: 'Fixture Administrator' })).toBeChecked();

    await adminPage.goto('/dashboard/admin/physical-assets/transfers');
    await adminPage.getByRole('button', { name: 'Configure approvers' }).click();
    for (const name of ['Transfer approvers', 'Disposal approvers']) {
      await adminPage.getByRole('group', { name }).getByRole('checkbox', { name: /Fixture Administrator/u }).check();
    }
    await adminPage.getByRole('button', { name: 'Save Approvers' }).click();
    await expect(adminPage.getByRole('dialog', { name: 'Asset approvers' })).toHaveCount(0);
    await adminPage.reload();
    await adminPage.getByRole('button', { name: 'Configure approvers' }).click();
    for (const name of ['Transfer approvers', 'Disposal approvers']) {
      await expect(adminPage.getByRole('group', { name }).getByRole('checkbox',
        { name: /Fixture Administrator/u })).toBeChecked();
    }

    const today = new Date().toISOString().slice(0, 10);
    const renewal = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const subscriptionName = 'Fixture Browser Subscription';
    const managerPage = await manager.newPage();
    await managerPage.goto('/dashboard/it-manager/subscriptions');
    async function choose(dialog, name, choice) {
      await dialog.getByRole('combobox', { name, exact: true }).click();
      await dialog.getByRole('listbox', { name, exact: true }).getByRole('option', { name: choice, exact: true }).click();
    }

    await managerPage.getByRole('button', { name: 'Add Subscription', exact: true }).click();
    const add = managerPage.getByRole('dialog', { name: 'Add Subscription' });
    await expect(add.getByText(/Additional details|Purchase and activation|Subscription configuration/iu)).toHaveCount(0);
    await expect(add.getByRole('button', { name: /Submit for Approval|Save & Activate/u })).toHaveCount(0);
    await expect(add.getByRole('combobox', { name: 'Subscription owner', exact: true })).toHaveCount(0);
    await expect(add.getByRole('combobox', { name: 'Responsible IT manager', exact: true })).toHaveCount(0);
    await add.getByLabel('Subscription name', { exact: true }).fill(subscriptionName);
    await choose(add, 'Vendor', 'Fixture vendor');
    await choose(add, 'Product', 'Fixture product');
    await expect(add.getByRole('combobox', { name: 'Billing cycle', exact: true })).toHaveValue('');
    await expect(add.getByRole('combobox', { name: 'Organizational scope', exact: true })).toHaveValue('unassigned');
    await expect(add.getByRole('combobox', { name: 'Currency', exact: true })).toHaveValue('');
    await expect(add.getByLabel('Monthly amount', { exact: true })).toHaveValue('');
    await expect(add.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    const creation = managerPage.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/v1/subscriptions');
    await add.getByRole('button', { name: 'Save', exact: true }).click();
    const createdDraft = await creation;
    assert.equal(createdDraft.status(), 201);
    const { item: draft } = await createdDraft.json();
    assert.equal(draft.status, 'draft');
    assert.equal(draft.cost, null);
    assert.equal(draft.sourceCost, null);
    assert.equal(draft.billingCycle, null);
    assert.equal(draft.purchaseDraft, undefined);
    assert.deepEqual(await db('subscriptions').where('id', draft.id).first('status', 'vendor_id', 'product_id',
      'buh_id', 'division_id', 'department_id', 'owner_employee_id', 'responsible_it_manager_user_id'), {
      status: 'draft', vendor_id: fixture.vendor, product_id: fixture.product, buh_id: null, division_id: null,
      department_id: null, owner_employee_id: null, responsible_it_manager_user_id: null,
    });
    const terms = await db('subscription_terms').where('subscription_id', draft.id)
      .select('id', 'status', 'billing_cycle', 'plan_name', 'billing_start_date', 'start_date', 'end_date', 'renewal_date');
    assert.equal(terms.length, 1);
    const [{ id: draftTermId, ...termFields }] = terms;
    assert.deepEqual(termFields, {
      status: 'current', billing_cycle: null, plan_name: null, billing_start_date: null,
      start_date: null, end_date: null, renewal_date: null,
    });
    const duplicate = await post(manager, '/subscriptions',
      { subscriptionName, vendorId: fixture.vendor, productId: fixture.product }, 409);
    assert.equal(duplicate.error.code, 'SUBSCRIPTION_ALREADY_EXISTS');
    assert.deepEqual(await db('subscriptions').where('subscription_name', subscriptionName).pluck('id'), [draft.id]);
    assert.equal(await db('subscription_financial_history as history')
      .join('subscription_terms as term', 'term.id', 'history.subscription_term_id')
      .where('term.subscription_id', draft.id).first('history.id'), undefined);
    for (const table of ['subscription_license_pools', 'approval_requests']) {
      assert.equal(await db(table).where('subscription_id', draft.id).first('id'), undefined);
    }

    await managerPage.getByRole('button', { name: 'View ' + subscriptionName }).click();
    const view = managerPage.getByRole('dialog', { name: subscriptionName });
    await expect(view.getByText('Fixture vendor', { exact: true })).toBeVisible();
    await expect(view.getByText('Draft', { exact: true })).toBeVisible();
    await view.getByRole('button', { name: 'Edit Draft', exact: true }).click();
    const editor = managerPage.getByRole('dialog', { name: 'Edit Subscription' });
    for (const [name, value] of [['Billing cycle', 'monthly'], ['Organizational scope', 'department'],
      ['BUH', String(fixture.buh)], ['Division', String(fixture.division)], ['Department', String(fixture.department)]]) {
      await editor.getByRole('combobox', { name, exact: true }).selectOption(value);
    }
    await editor.getByText('Source cost information', { exact: true }).click();
    await editor.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('USD');
    await choose(editor, 'Subscription owner', 'Fixture Manager');
    await choose(editor, 'Responsible IT manager', 'Fixture Manager');
    await editor.getByLabel('Plan name', { exact: true }).fill('Fixture plan');
    await editor.getByLabel('Subscription start date', { exact: true }).fill(today);
    await editor.getByLabel('Billing start date', { exact: true }).fill(today);
    await editor.getByLabel('Renewal date', { exact: true }).fill(renewal);
    await editor.getByRole('button', { name: 'Save as Draft', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await managerPage.reload();
    await managerPage.getByRole('button', { name: 'Edit ' + subscriptionName }).click();
    await expect(editor.getByLabel('Plan name', { exact: true })).toHaveValue('Fixture plan');
    await expect(editor.getByRole('combobox', { name: 'Billing cycle', exact: true })).toHaveValue('monthly');
    await expect(editor.getByRole('combobox', { name: 'Department', exact: true })).toHaveValue(String(fixture.department));
    await expect(editor.getByRole('combobox', { name: 'Subscription owner', exact: true })).toHaveValue('Fixture Manager');
    assert.deepEqual(await db('subscription_terms').where('subscription_id', draft.id).select('id', 'billing_cycle'),
      [{ id: draftTermId, billing_cycle: 'monthly' }]);
    await expect(editor.getByRole('combobox', { name: 'Responsible IT manager', exact: true })).toHaveValue('Fixture Manager');
    await editor.getByText('Source cost information', { exact: true }).click();
    await expect(editor.getByRole('combobox', { name: 'Currency', exact: true })).toHaveValue('USD');
    await expect(editor.getByLabel('Monthly amount', { exact: true })).toHaveValue('');
    await expect(editor.getByRole('group', { name: 'Purchase and activation', exact: true })).toBeVisible();
    await editor.getByRole('combobox', { name: 'License type', exact: true }).selectOption(String(fixture.license));
    await editor.getByLabel('Purchased quantity').fill('2');
    await editor.getByLabel('Unit price', { exact: true }).fill('10.00');
    await editor.getByLabel('Purchase currency', { exact: true }).fill('USD');
    await editor.getByLabel('Effective date (UTC)').fill(today);
    await editor.getByLabel('Purchase reference or reason').fill('Fixture contract reference');
    await editor.getByRole('checkbox', { name: /verified the purchase details/iu }).check();
    await editor.getByRole('button', { name: 'Submit for Approval' }).click();
    await expect(managerPage.getByRole('cell', { name: 'Pending approval', exact: true })).toBeVisible();
    const { id: requestId } = await db('approval_requests').where('subscription_id', draft.id).first('id');
    await post(manager, '/approvals/' + requestId + '/approve', {}, 403);

    await adminPage.goto('/dashboard/admin' + approvals + '?requestId=' + requestId);
    const approvalDialog = adminPage.getByRole('dialog');
    await approvalDialog.getByRole('button', { name: 'Approve', exact: true }).click();
    await approvalDialog.getByRole('button', { name: 'Confirm Approve', exact: true }).click();
    await expect(approvalDialog.getByText('Request approved.', { exact: true })).toBeVisible();
    await managerPage.reload();
    const row = managerPage.getByRole('row').filter({ hasText: subscriptionName });
    await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();

    const settings = await db('app_settings').orderBy('setting_key').select('setting_key', 'revision');
    assert.deepEqual(settings, [{ setting_key: 'physical_asset_approvals', revision: 1 },
      { setting_key: 'purchase_approval', revision: 1 }]);
    assert.deepEqual(await db('approval_decision_makers').pluck('user_id'), [fixture.admin.id]);
    const request = await db('approval_requests').where('id', requestId).first('status', 'requester_user_id', 'decision_actor_user_id');
    assert.deepEqual(request, { status: 'approved', requester_user_id: fixture.it_manager.id, decision_actor_user_id: fixture.admin.id });
    assert.deepEqual(await db('approval_history').where('approval_request_id', requestId).orderBy('id').pluck('action'), ['submitted', 'approved']);
    assert.equal(Number((await db('subscription_cost_allocation_months').count('* as count').first()).count), 0);
    t.diagnostic('Isolated MySQL saved 2 settings, 1 decision maker, 1 request and 2 history records. Chrome read back the saved state.');
  } finally {
    try {
      await browser?.close();
      await vite?.close();
      if (api) await new Promise(resolve => { api.close(resolve); api.closeAllConnections(); });
      await closeDatabase();
      if (created) await connector.raw('DROP DATABASE ??', [schema]);
    } finally { await connector.destroy(); }
  }
});
