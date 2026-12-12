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
const directory = path.resolve(__dirname, '../database/migrations');
const host = '127.0.0.1';
const port = 5185;
const origin = 'http://' + host + ':' + port;
const stagingRemoval = '20261118000012_drop_employee_import_staging.cjs';
// Both workflows must work on the deployed schema, which has neither of these.
const undeployed = new Set(['20261209000001_add_subscription_status_approvals.cjs',
  '20261211000001_allow_renewal_replacement_requests.cjs']);
const migrationSource = {
  getMigrations: () => readdirSync(directory).filter(name => name.endsWith('.cjs') && !undeployed.has(name)).sort(),
  getMigrationName: name => name,
  getMigration: name => name === stagingRemoval ? { up: async () => {}, down: async () => {} } : require(path.join(directory, name)),
};
const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

test('renewal decisions and license reclamation work from the browser to isolated MySQL', {
  skip: process.env.RENEWAL_EXIT_UI_MYSQL_TEST !== '1', timeout: 240000,
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: _configured, ...connection } = config.connection;
  const schema = 'renewal_exit_ui_fixture_' + randomBytes(6).toString('hex');
  const connector = knex({ ...config, connection });
  const password = randomBytes(24).toString('base64url') + 'F1!';
  let created = false;
  let api;
  let vite;
  let browser;
  try {
    await connector.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    Object.assign(process.env, { DB_NAME: schema, AUTH_ENABLED: 'true', NODE_ENV: 'development', FRONTEND_ORIGIN: origin,
      AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'false', AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN: 'false' });
    const db = getDatabase();
    assert.equal((await db.raw('SELECT DATABASE() AS name'))[0][0].name, schema);
    await db.migrate.latest({ migrationSource });

    const insert = async (table, values) => (await db(table).insert(values))[0];
    const buh = await insert('buh_master', { buh_code: 'TMP-BUH', buh_name: 'Temporary unit' });
    const division = await insert('divisions', { division_name: 'Temporary division', buh_id: buh });
    const department = await insert('departments', { department_name: 'Temporary department', division_id: division });
    const employee = (code, name) => insert('employees', { employee_code: code, full_name: name,
      work_email: code.toLowerCase() + '@roundtrip-fixture.example.test', department_id: department });
    const hash = await hashPassword(password);
    const users = {};
    for (const [role, name] of [['admin', 'Fixture Administrator'], ['it_manager', 'Fixture Manager']]) {
      const roleId = await insert('roles', { code: role, name });
      const employeeId = await employee('TMP-' + role, name);
      users[role] = { id: await insert('users', { employee_id: employeeId, role_id: roleId, status: 'active', password_hash: hash }),
        employeeId, email: 'tmp-' + role + '@roundtrip-fixture.example.test' };
      const { permission, capabilities } = dashboardPermissions[role];
      const codes = [permission, ...capabilities];
      await db('permissions').insert(codes.map(code => ({ code }))).onConflict('code').ignore();
      await db('role_permissions').insert((await db('permissions').whereIn('code', codes).pluck('id'))
        .map(permissionId => ({ role_id: roleId, permission_id: permissionId })));
    }
    const vendor = await insert('vendors', { vendor_name: 'Fixture vendor', vendor_code: 'TMP-VND' });
    const category = await insert('product_categories', { category_name: 'Fixture software' });
    const product = await insert('products', { vendor_id: vendor, category_id: category, product_name: 'Fixture product' });
    const licenseType = await insert('license_types', { code: 'TMP-LIC', name: 'Fixture Named License', is_exclusive: false });
    async function contract(name) {
      const id = await insert('subscriptions', { subscription_name: name, vendor_id: vendor, product_id: product, status: 'active',
        owner_employee_id: users.it_manager.employeeId, responsible_it_manager_user_id: users.it_manager.id });
      const termId = await insert('subscription_terms', { subscription_id: id, plan_name: 'Fixture plan', billing_cycle: 'yearly',
        start_date: day(-340), billing_start_date: day(-340), end_date: day(20), renewal_date: day(20) });
      await insert('subscription_financial_history', { subscription_term_id: termId, currency: 'INR', pricing_model: 'fixed',
        quantity: 5, total_amount: '1200.00', monthly_equivalent: '100.00', effective_from: day(-340) });
      const poolId = await insert('subscription_license_pools', { subscription_id: id, license_type_id: licenseType,
        purchased_quantity: 5, status: 'active' });
      return { id, name, termId, poolId };
    }

    const { createApp } = require('../src/app.js');
    api = createApp().listen(0, host);
    await once(api, 'listening');
    const { createServer } = await import(pathToFileURL(frontendRequire.resolve('vite')).href);
    vite = await createServer({ root: frontend, mode: 'test', logLevel: 'error',
      define: { 'import.meta.env.VITE_AUTH_MODE': JSON.stringify('api'), 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api/v1') },
      server: { host, port, strictPort: true, proxy: { '/api/v1': 'http://' + host + ':' + api.address().port } } });
    await vite.listen();
    const { chromium, expect: baseExpect } = frontendRequire('@playwright/test');
    const expect = baseExpect.configure({ timeout: 15000 });
    browser = await chromium.launch({ channel: 'chrome' });

    async function post(context, route, data, expected) {
      const { csrfToken } = await (await context.request.get('/api/v1/auth/csrf')).json();
      const response = await context.request.post('/api/v1' + route, { headers: { Origin: origin, 'X-CSRF-Token': csrfToken }, data });
      assert.equal(response.status(), expected, route + ': ' + await response.text());
      return response.json();
    }
    async function login(user) {
      const context = await browser.newContext({ baseURL: origin });
      await post(context, '/auth/login', { email: user.email, password }, 200);
      return context;
    }
    const admin = await login(users.admin);
    const manager = await login(users.it_manager);
    const { createApprovalsService } = require('../src/modules/approvals/approvals.service.js');
    await createApprovalsService().saveSettings({ id: users.admin.id, role: 'admin' }, { mode: 'always_required', thresholdAmount: null,
      currency: null, approverUserIds: [users.admin.id], expectedRevision: null });
    const adminPage = await admin.newPage();
    const managerPage = await manager.newPage();

    async function openRenewal(page, workspace, { name }) {
      await page.goto('/dashboard/' + workspace + '/subscriptions/renewals');
      await page.getByRole('button', { name: 'View renewal for ' + name, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Renewal details' });
      await expect(dialog.getByText('Fixture vendor')).toBeVisible();
      return dialog;
    }
    async function requestByManager(item) {
      let dialog = await openRenewal(managerPage, 'it-manager', item);
      await dialog.getByRole('button', { name: /^(Start|Update) review$/u }).click();
      await dialog.getByLabel('Expected renewal cost').fill('1500.00');
      await dialog.getByLabel(/currency/iu).fill('INR');
      await dialog.getByRole('button', { name: 'Save renewal review' }).click();
      await expect(dialog).toHaveCount(0);
      dialog = await openRenewal(managerPage, 'it-manager', item);
      await dialog.getByRole('button', { name: 'Submit renewal for approval' }).click();
      await dialog.getByRole('button', { name: 'Confirm submission' }).click();
      await expect(dialog).toHaveCount(0);
      return db('approval_requests').where({ subscription_term_id: item.termId, status: 'pending' }).first();
    }
    async function openLinked(page, workspace, item, requestId) {
      const dialog = await openRenewal(page, workspace, item);
      await dialog.getByRole('link', { name: 'View approval request #' + requestId }).click();
      const approval = page.getByRole('dialog', { name: 'Approval request #' + requestId });
      await expect(approval.getByText('Requested renewal amount')).toBeVisible();
      return approval;
    }
    const action = (dialog, name) => dialog.getByRole('button', { name, exact: true });
    const renewalStatus = async item => (await db('subscription_renewals').where('subscription_term_id', item.termId).first()).renewal_status;
    const history = id => db('approval_history').where('approval_request_id', id).orderBy('id').pluck('action');

    for (const [name, button, outcome, saved, remarks] of [
      ['Approve Fixture', 'Approve', 'approved', 'renewal_approved', ''],
      ['Reject Fixture', 'Reject', 'rejected', 'renewal_rejected', 'The quote is too high'],
      ['Return Fixture', 'Send Back', 'returned', 'review_required', 'Please confirm the seats']]) {
      await t.test(button + ' is available to the approver inside the linked approval dialog', async () => {
        const item = await contract(name);
        const upcoming = await openRenewal(adminPage, 'admin', item);
        await expect(action(upcoming, 'Start review')).toBeVisible();
        await expect(action(upcoming, 'Complete renewal')).toHaveCount(0);
        const request = await requestByManager(item);
        const own = await openLinked(managerPage, 'it-manager', item, request.id);
        await expect(action(own, 'Withdraw')).toBeVisible();
        for (const denied of ['Approve', 'Reject', 'Send Back']) await expect(action(own, denied)).toHaveCount(0);
        await post(manager, '/approvals/' + request.id + '/approve', {}, 403);

        const dialog = await openLinked(adminPage, 'admin', item, request.id);
        for (const allowed of ['Approve', 'Reject', 'Send Back']) await expect(action(dialog, allowed)).toBeVisible();
        await action(dialog, button).click();
        if (remarks) await dialog.getByRole('textbox').fill(remarks);
        await action(dialog, 'Confirm ' + button).click();
        await expect(dialog.getByRole('status')).toContainText(/^Request /u);
        await expect(action(dialog, 'Approve')).toHaveCount(0);
        assert.equal((await db('approval_requests').where('id', request.id).first()).status, outcome);
        assert.equal(await renewalStatus(item), saved);
        assert.deepEqual(await history(request.id), ['submitted', outcome]);
        const after = await openRenewal(adminPage, 'admin', item);
        await expect(action(after, 'Complete renewal')).toHaveCount(outcome === 'approved' ? 1 : 0);
        assert.equal(Number((await db('subscription_financial_history').where('subscription_term_id', item.termId).count('* as n').first()).n), 1);
      });
    }

    await t.test('the only approver cannot submit or approve their own renewal', async () => {
      const item = await contract('Own Request Fixture');
      const detail = async () => (await (await admin.request.get('/api/v1/renewals/terms/' + item.termId)).json()).item;
      await post(admin, '/renewals/terms/' + item.termId + '/review', { revision: (await detail()).revision,
        expectedRenewalCost: '1500.00', renewalCurrency: 'INR', expectedSeats: 5 }, 200);
      const refused = await post(admin, '/renewals/terms/' + item.termId + '/submit', { revision: (await detail()).revision }, 409);
      assert.equal(refused.error.code, 'APPROVAL_AUTHORITY_UNCONFIGURED');
    });

    await t.test('Mark Exited flags open seats, and Revoke and Revoke All release them with history', async () => {
      const pools = [await contract('Exit Fixture A'), await contract('Exit Fixture B'), await contract('Exit Fixture C')];
      const leaver = await employee('TMP-LEAVER', 'Fixture Leaver');
      const unlicensed = await employee('TMP-NOLICENSE', 'Fixture Unlicensed');
      for (const { poolId } of pools) {
        await post(manager, '/licenses/allocations', { poolId, employeeId: leaver, allocationDate: day(0), effectiveDate: day(0),
          reason: 'Fixture seat' }, 201);
      }
      const rows = () => db('license_allocations').where('employee_id', leaver).orderBy('id');
      const occupied = async () => Number((await db('license_allocations').whereNotNull('active_seat_number').count('* as n').first()).n);
      assert.equal(await occupied(), 3);
      async function markExited(name, notice) {
        await adminPage.goto('/dashboard/admin/organization/employees');
        await adminPage.getByRole('searchbox').first().fill(name);
        await adminPage.getByRole('searchbox').first().press('Enter');
        await adminPage.getByRole('button', { name: 'Mark ' + name + ' exited' }).click();
        const dialog = adminPage.getByRole('dialog', { name: 'Mark Exited' });
        await dialog.getByLabel('Exit date').fill(day(0));
        await dialog.getByLabel('Remarks').fill('Fixture exit');
        await dialog.locator('button[type="submit"]').click();
        await expect(adminPage.getByText(notice, { exact: true })).toBeVisible();
      }
      await markExited('Fixture Unlicensed', 'Employee exit recorded.');
      await adminPage.goto('/dashboard/admin/licenses/exit-queue');
      await expect(adminPage.getByText('No licenses await reclamation.')).toBeVisible();
      assert.equal(await db('license_allocations').where('employee_id', unlicensed).first('id'), undefined);

      await markExited('Fixture Leaver', 'Employee exit recorded. Outstanding licenses are in Exit Queue.');
      assert.deepEqual((await rows()).map(row => [row.status, Number(row.pending_deallocation)]), Array(3).fill(['allocated', 1]));
      await adminPage.goto('/dashboard/admin/licenses/exit-queue');
      await adminPage.getByRole('button', { name: 'View outstanding licenses for Fixture Leaver' }).click();
      const [first] = await rows();
      await adminPage.getByRole('button', { name: 'Revoke allocation ' + first.id, exact: true }).click();
      const revoke = adminPage.getByRole('dialog', { name: 'Revoke License' });
      await revoke.getByLabel(/reason/iu).fill('Fixture single revoke');
      await action(revoke, 'Revoke License').click();
      await expect(adminPage.getByText('License reclaimed.')).toBeVisible();
      assert.equal(await occupied(), 2);
      await adminPage.getByRole('button', { name: 'Revoke all licenses for Fixture Leaver' }).click();
      const all = adminPage.getByRole('dialog', { name: 'Revoke All Licenses' });
      await action(all, 'Revoke All').click();
      await expect(adminPage.getByText('2 licenses reclaimed.')).toBeVisible();
      await expect(adminPage.getByText('No licenses await reclamation.')).toBeVisible();
      assert.equal(await occupied(), 0);
      const closed = await rows();
      assert.deepEqual(closed.map(row => [row.status, Number(row.pending_deallocation), row.revoked_by_user_id]),
        Array(3).fill(['revoked', 0, users.admin.id]));
      for (const { id } of closed) {
        assert.deepEqual(await db('license_allocation_history').where('license_allocation_id', id).orderBy('id').pluck('event_type'),
          ['allocated', 'revoked']);
      }
    });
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
