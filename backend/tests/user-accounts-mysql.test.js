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
const { createAuthService, hashPassword, newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createUserAccountRoutes } = require('../src/modules/user-access/user-accounts.routes.js');
const { createUserAccountService } = require('../src/modules/user-access/user-accounts.service.js');
const { readEdit, readCreate, readList } = require('../src/modules/user-access/user-accounts.validation.js');
const { createOrganizationRepository } = require('../src/modules/organization/organization.repository.js');
const { createOrganizationService } = require('../src/modules/organization/organization.service.js');
const { createLicenseExitService } = require('../src/modules/licenses/license-exit.service.js');

test('account inputs require typed IDs, supported fields and explicit initial Business User scope', () => {
  assert.throws(() => readCreate({ employeeId: 3, role: 'business_user' }), { code: 'INVALID_USER_ACCOUNT_INPUT' });
  assert.throws(() => readCreate({ employeeId: 3, role: 'admin', password: 'test' }), { code: 'INVALID_USER_ACCOUNT_INPUT' });
  assert.throws(() => readEdit({ employeeId: 4, expectedRevision: 'a'.repeat(64) }), { code: 'INVALID_USER_ACCOUNT_INPUT' });
  assert.throws(() => readEdit({ name: 'Updated' }), { code: 'INVALID_USER_ACCOUNT_INPUT' });
  for (const filters of [{ page: ['2', '3'] }, { direction: 'descending' }, { pageSize: 101 }, { q: 'invalid\u0000' }]) {
    assert.throws(() => readList(filters), { code: 'INVALID_USER_ACCOUNT_INPUT' });
  }
});

test('isolated accounts use the existing login, recovery, role and history records', {
  skip: process.env.USER_ACCOUNTS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const schema = 'user_accounts_fixture_' + randomBytes(6).toString('hex');
  const { database: _main, ...connection } = config.connection;
  const adminDb = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  const directory = path.join(__dirname, '../database/migrations');
  let created = false;
  let server;
  try {
    await adminDb.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    const [[selected]] = await db.raw('SELECT DATABASE() AS name');
    assert.equal(selected.name, schema);
    await db.migrate.latest({ migrationSource: {
      getMigrations: () => readdirSync(directory).filter(name => name.endsWith('.cjs')).sort(),
      getMigrationName: name => name,
      getMigration: name => name === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, name)),
    } });

    const roleIds = {};
    for (const code of ['admin', 'it_manager', 'business_user']) {
      [roleIds[code]] = await db('roles').insert({ code, name: code });
    }
    for (const code of ['users.manage', 'roles.manage', 'requests.monitor', 'settings.manage']) {
      const [permissionId] = await db('permissions').insert({ code });
      await db('role_permissions').insert({ role_id: roleIds.admin, permission_id: permissionId });
    }
    async function employee(key) {
      const [id] = await db('employees').insert({
        full_name: 'Fixture ' + key, employee_code: 'FX-' + key, work_email: key + '@example.invalid',
      });
      return id;
    }
    const ownerEmployee = await employee('admin');
    const targetEmployee = await employee('target');
    const spareEmployee = await employee('spare');
    const fixturePassword = 'Fixture accounts passphrase!';
    const passwordHash = await hashPassword(fixturePassword);
    const [actorId] = await db('users').insert({ employee_id: ownerEmployee, role_id: roleIds.admin,
      status: 'active', password_hash: passwordHash });
    const [buhId] = await db('buh_master').insert({ buh_code: 'Fixture Unit' });
    const [secondBuhId] = await db('buh_master').insert({ buh_code: 'Fixture Outside' });
    const [divisionId] = await db('divisions').insert({ division_name: 'Fixture Division', buh_id: buhId });
    const [departmentId] = await db('departments').insert({ department_name: 'Fixture Department', division_id: divisionId });
    await db('employees').whereIn('id', [ownerEmployee, targetEmployee, spareEmployee]).update({ department_id: departmentId });

    const authService = createAuthService(createAuthRepository(() => db), {});
    const employees = createOrganizationService(createOrganizationRepository(() => db));
    const exitService = createLicenseExitService(() => db);
    const origin = 'http://localhost:5173';
    const outbox = [];
    let failDelivery = false;
    const accountService = createUserAccountService({ database: () => db, deliverPasswordReset: async entry => {
      if (failDelivery) throw new Error('Fixture delivery failure');
      outbox.push(entry);
    } });
    const grant = (id, role, requested) => db('role_permissions as rp')
      .join('permissions as p', 'p.id', 'rp.permission_id').join('users as u', 'u.role_id', 'rp.role_id')
      .join('roles as r', 'r.id', 'u.role_id').where({ 'u.id': id, 'u.status': 'active', 'r.code': role })
      .whereIn('p.code', requested).pluck('p.code');
    const app = express();
    app.use(express.json());
    app.use('/admin', createUserAccountRoutes({ enabled: true, origin, secureCookies: false, service: authService }, grant, accountService));
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const adminSession = await authService.login('admin@example.invalid', fixturePassword);
    async function call(endpoint, { method = 'GET', body, token = adminSession.token, csrf = true, status = 200 } = {}) {
      const csrfToken = newAuthToken();
      const headers = { Origin: origin, Cookie: 'iam_csrf=' + csrfToken + (token ? '; iam_session=' + token : '') };
      if (csrf) headers['X-CSRF-Token'] = csrfToken;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/admin' + endpoint, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      const result = await response.json();
      assert.equal(response.status, status, method + ' ' + endpoint + ': ' + JSON.stringify(result));
      return result;
    }
    const post = (endpoint, body, opts) => call(endpoint, { method: 'POST', body, ...opts });
    const patch = (endpoint, body, opts) => call(endpoint, { method: 'PATCH', body, ...opts });

    await call('/users', { token: null, status: 401 });
    const listing = await call('/users?role=admin&sort=lastLoginAt&direction=desc&pageSize=1&q=FIXTURE');
    assert.equal(listing.pagination.total, 1);
    assert.ok(listing.items[0].lastLoginAt);
    assert.equal((await call('/users/lookups?q=target')).employees[0].id, targetEmployee);
    const adminAccount = listing.items[0];
    const self = await patch('/users/' + actorId + '/status', {
      status: 'disabled', expectedRevision: adminAccount.revision,
    }, { status: 409 });
    assert.equal(self.error.code, 'SELF_DEACTIVATION_FORBIDDEN');
    await assert.rejects(employees.setEmployeeActiveStatus(ownerEmployee, false, 'Fixture blocked deactivation', actorId),
      { code: 'SELF_DEACTIVATION_FORBIDDEN' });
    const [[dates]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
    await assert.rejects(exitService.markExited(ownerEmployee, { exitDate: dates.today, remarks: 'Fixture blocked exit' }, actorId),
      { code: 'SELF_DEACTIVATION_FORBIDDEN' });
    assert.equal((await patch('/users/' + actorId, {
      role: 'it_manager', expectedRevision: adminAccount.revision,
    }, { status: 409 })).error.code, 'LAST_ACTIVE_ADMIN');

    const validScope = { level: 'division', buhId, divisionId };
    const add = { employeeId: targetEmployee, role: 'business_user', status: 'active', initialScope: validScope };
    await post('/users', add, { csrf: false, status: 403 });
    await post('/users', { ...add, initialScope: { ...validScope, buhId: secondBuhId } }, { status: 400 });
    assert.equal(await db('users').where('employee_id', targetEmployee).first('id'), undefined);
    const { item, setupDelivery } = await post('/users', add, { status: 201 });
    assert.equal(setupDelivery, 'sent');
    assert.equal(item.credentialSetupPending, true);
    assert.equal(item.scopes[0].divisionId, divisionId);
    assert.equal(outbox.length, 1);
    await post('/users', add, { status: 409 });
    await assert.rejects(authService.login(item.email, fixturePassword), { code: 'INVALID_CREDENTIALS' });
    assert.equal(outbox[0].email, item.email);
    const newPassword = 'Fixture business user passphrase!';
    await authService.resetPassword(outbox[0].token, newPassword);
    await assert.rejects(authService.resetPassword(outbox[0].token, newPassword), { code: 'INVALID_RESET_TOKEN' });
    const businessSession = await authService.login(item.email, newPassword);
    assert.equal(businessSession.user.role, 'business_user');
    await call('/users', { token: businessSession.token, status: 403 });

    const endpoint = '/users/' + item.id;
    await patch(endpoint, { email: 'spare@example.invalid', expectedRevision: item.revision }, { status: 409 });
    await patch(endpoint, { role: 'it_manager', expectedRevision: item.revision }, { status: 409 });
    const changed = await patch(endpoint, { name: 'Updated fixture', email: 'new-target@example.invalid',
      reason: 'Official directory correction', expectedRevision: item.revision });
    assert.equal(changed.item.email, 'new-target@example.invalid');
    assert.equal(await authService.getSession(businessSession.token), null);
    await patch(endpoint, { name: 'Stale', expectedRevision: item.revision }, { status: 409 });
    const signIn = await authService.login(changed.item.email, newPassword);
    await patch(endpoint + '/status', { status: 'disabled', expectedRevision: changed.item.revision });
    assert.equal(await authService.getSession(signIn.token), null);
    await assert.rejects(authService.login(changed.item.email, newPassword), { code: 'INVALID_CREDENTIALS' });
    const { item: disabled } = await call(endpoint);
    const { item: reactivated } = await patch(endpoint + '/status', { status: 'active', expectedRevision: disabled.revision });
    assert.equal(reactivated.scopes.length, 1);

    failDelivery = true;
    assert.equal((await post(endpoint + '/password-reset', { reason: 'Fixture delivery failure' }, { status: 503 })).error.code,
      'PASSWORD_RESET_DELIVERY_FAILED');
    assert.equal((await db('users').where('id', item.id).first('password_reset_token_hash')).password_reset_token_hash, null);
    failDelivery = false;
    assert.deepEqual(await post(endpoint + '/password-reset', { reason: 'Verified account recovery' }),
      { status: 'initiated', delivery: 'email' });
    await post(endpoint + '/password-reset', {}, { status: 409 });

    const unconfigured = createUserAccountService({ database: () => db });
    await assert.rejects(unconfigured.reset(actorId, item.id, {}), { code: 'PASSWORD_RESET_DELIVERY_UNCONFIGURED' });
    const pendingReset = outbox.at(-1).token;
    const beforeEmployeeSuspension = await authService.login(changed.item.email, newPassword);
    await employees.setEmployeeActiveStatus(targetEmployee, false, 'Fixture temporary employment suspension', actorId);
    const { item: suspended } = await call(endpoint);
    assert.equal(suspended.status, 'active');
    assert.equal(suspended.employeeActive, false);
    assert.equal(suspended.scopes.length, 1);
    assert.equal(await authService.getSession(beforeEmployeeSuspension.token), null);
    await employees.setEmployeeActiveStatus(targetEmployee, true, null, actorId);
    assert.equal(await authService.getSession(beforeEmployeeSuspension.token), null);
    await assert.rejects(authService.resetPassword(pendingReset, newPassword), { code: 'INVALID_RESET_TOKEN' });
    assert.equal((await authService.login(changed.item.email, newPassword)).user.role, 'business_user');

    const { item: staff } = await unconfigured.create(actorId, { employeeId: spareEmployee, role: 'admin' });
    assert.equal(staff.status, 'disabled');
    const { item: activeStaff, setupDelivery: inactiveTransport } = await unconfigured.setStatus(actorId, staff.id,
      { status: 'active', expectedRevision: staff.revision });
    assert.equal(inactiveTransport, 'not_configured');
    const activeAdminLogin = await accountService.reset(actorId, staff.id, {});
    assert.equal(activeAdminLogin.status, 'initiated');
    await authService.resetPassword(outbox.at(-1).token, fixturePassword);
    const beforeAdministratorSuspension = await authService.login(staff.email, fixturePassword);
    await db('approval_decision_makers').insert({ user_id: staff.id, configured_by: actorId, configured_at: db.fn.now(3) });
    await employees.setEmployeeActiveStatus(spareEmployee, false, 'Fixture Administrator suspension', actorId);
    assert.equal(await db('approval_decision_makers').where('user_id', staff.id).first('user_id'), undefined);
    await employees.setEmployeeActiveStatus(spareEmployee, true, null, actorId);
    assert.equal(await authService.getSession(beforeAdministratorSuspension.token), null);
    const staffSession = await authService.login(staff.email, fixturePassword);
    await db('approval_decision_makers').insert({ user_id: staff.id, configured_by: actorId, configured_at: db.fn.now(3) });
    const revised = await patch('/users/' + staff.id, { role: 'it_manager', expectedRevision: activeStaff.revision });
    assert.equal(revised.item.role, 'it_manager');
    assert.equal(await authService.getSession(staffSession.token), null);
    assert.equal(await db('approval_decision_makers').where('user_id', staff.id).first('user_id'), undefined);
    const managerSession = await authService.login(staff.email, fixturePassword);
    await call('/users', { token: managerSession.token, status: 403 });
    await exitService.markExited(spareEmployee, { exitDate: dates.today, remarks: 'Fixture account holder exited' }, actorId);
    assert.equal(await authService.getSession(managerSession.token), null);
    await assert.rejects(authService.login(staff.email, fixturePassword), { code: 'INVALID_CREDENTIALS' });

    const audits = await db('audit_logs').select('actor_user_id', 'record_id', 'action', 'previous_values', 'new_values', 'ip_address', 'remarks');
    for (const action of ['user_created', 'user_role_assigned', 'user_role_changed', 'user_profile_updated',
      'user_activated', 'user_deactivated', 'user_access_suspended', 'organization_scope_assigned',
      'password_reset_initiated', 'approval_authority_revoked']) {
      assert.ok(audits.some(row => row.action === action && row.actor_user_id === actorId), action);
    }
    assert.ok(audits.some(row => row.action === 'user_profile_updated' && row.ip_address === '127.0.0.1' &&
      row.remarks === 'Official directory correction'));
    const serialized = JSON.stringify(audits);
    assert.doesNotMatch(serialized, /argon2|password_hash|session_token_hash/u);
    for (const entry of outbox) assert.ok(!serialized.includes(entry.token));
    assert.equal(Number((await db('employees').count({ total: '*' }).first()).total), 3);
  } finally {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await db.destroy();
    if (created) await adminDb.raw('DROP DATABASE ??', [schema]);
    await adminDb.destroy();
  }
});
