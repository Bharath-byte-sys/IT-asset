'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { createAuthRoutes } = require('../src/modules/auth/auth.routes.js');
const { createAuthService, hashPassword } = require('../src/modules/auth/auth.service.js');
const { createDashboardRoutes } = require('../src/modules/dashboard/dashboard.routes.js');
const { createBusinessDashboardService } = require('../src/modules/dashboard/business-dashboard.service.js');
const { createOrganizationAccessPolicy } = require('../src/modules/organization-access/organization-access.policy.js');
const { createOrganizationAccessRepository } = require('../src/modules/organization-access/organization-access.repository.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');

const origin = 'http://127.0.0.1:5173';
const business = '/dashboards/business-user';
const password = 'Synthetic long password for BUH dashboard tests';
const availableScope = [
  { userId: '51', employeeId: 91, id: 31, name: 'BUH 31', headName: 'Fixture Head A' },
  { userId: '61', employeeId: 64, id: 51, name: 'Fixture BUH B', headName: 'Fixture Head B' },
  { userId: '71', employeeId: 65, headName: 'Fixture Division Head' },
  { userId: '81', employeeId: 66, headName: 'Fixture Department Head' },
];
const divisions = [
  { id: 2, name: 'Division A', buhId: 31 },
  { id: 3, name: 'Division B', buhId: 51 },
  { id: 12, name: 'Division C', buhId: 51 },
];
const departments = [
  { id: 6, name: 'Department A', divisionId: 2 },
  { id: 34, name: 'Department B', divisionId: 3 },
  { id: 54, name: 'Department C', divisionId: 12 },
];
const buhGrant = ({ id, name }) => ({ level: 'buh', id, name });
const divisionGrant = { level: 'division', id: 3, name: 'Division B' };
const departmentGrant = { level: 'department', id: 34, name: 'Department B' };

async function fixture(t) {
  const passwordHash = await hashPassword(password);
  const accounts = availableScope.map(({ userId, headName }) => ({
    user: { id: userId, role: 'business_user', displayName: headName, email: 'buh' + userId + '@example.test' },
    active: true,
    passwordHash,
    employeeCode: 'Synthetic code ' + userId,
    mustChangePassword: false,
    temporaryPasswordExpiresAt: null,
  }));
  const sessions = new Map();
  const service = createAuthService({
    async findAccountByEmail(email) {
      return accounts.find(account => account.user.email === email);
    },
    async createSession(session, expectedHash) {
      const account = accounts.find(item => item.user.id === session.userId && item.passwordHash === expectedHash);
      assert.ok(account);
      sessions.set(session.tokenHash.toString('hex'), { ...session, account, revokedAt: null });
      return true;
    },
    async findSession(tokenHash) {
      return sessions.get(tokenHash.toString('hex'));
    },
    async revokeSession(tokenHash) {
      sessions.delete(tokenHash.toString('hex'));
    },
  }, { allowLocalTemporaryCredentials: false });
  const auth = { origin, secureCookies: false, enabled: true, service };

  // Exercise production Knex query construction without connecting to company data.
  const compiler = knex({ client: 'mysql2' });
  const db = table => compiler(table);
  db.raw = (...args) => compiler.raw(...args);
  const controls = {
    financePermission: true, dashboardPermission: true, schemaAvailable: true, scopeQueries: 0,
    grants: new Map([
      ['51', [buhGrant(availableScope[0])]], ['61', [buhGrant(availableScope[1])]],
      ['71', [divisionGrant]], ['81', [departmentGrant]],
    ]),
    expenditureQueries: [],
  };
  db.transaction = async (callback, options) => {
    assert.equal(options.readOnly, true);
    return callback(db);
  };
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings, method } = query.toSQL();
    if (sql.includes('from `users` as `u`')) {
      assert.match(sql, /`u`\.`temporary_password_expires_at` is null/u);
      assert.deepEqual(bindings.slice(1, 6), ['active', false, true, 'business_user', 'organization.finance.view']);
      return controls.financePermission && availableScope.find(scope => scope.userId === String(bindings[0]));
    }
    if (sql.includes('from `user_organization_scopes` as `s`')) {
      if (!controls.schemaAvailable) throw Object.assign(new Error('Missing fixture scope table.'), { code: 'ER_NO_SUCH_TABLE' });
      assert.match(sql, /left join `buh_master` as `b` on `b`\.`id` = COALESCE\(s.buh_id, v.buh_id\)/u);
      assert.match(sql, /`s`\.`user_id` = \? and \(`b`\.`id` is null or `b`\.`status` = \?\)/u);
      assert.match(sql, /CASE WHEN code_owner\.id IS NULL THEN NULLIF\(TRIM\(b\.buh_code\)/u);
      assert.deepEqual(bindings.slice(1), ['Active']);
      return (controls.grants.get(String(bindings[0])) ?? []).map(({ level, id, name }) => ({ [level + 'Id']: id, name }));
    }
    controls.scopeQueries++;
    assert.match(sql, /where \(/u);
    let index = 0;
    const grantIds = Object.fromEntries(
      [...sql.matchAll(/(`\w+`.`\w+`) in \(([?, ]+)\)/gu)].map(([, column, slots]) => {
        const count = slots.split('?').length - 1;
        return [column, bindings.slice(index, index += count)];
      }),
    );
    if (sql.includes('1 = ?')) index++;
    const authorizedDivisions = divisions.filter(division =>
      grantIds['`v`.`buh_id`']?.includes(division.buhId) || grantIds['`v`.`id`']?.includes(division.id));
    if (sql.includes('from `divisions` as `v`')) {
      if (method === 'first') return authorizedDivisions.find(division => division.id === bindings[index]);
      return authorizedDivisions.map(({ id, name }) => ({ id, name }));
    }
    if (sql.includes('from `departments` as `d`')) {
      assert.match(sql, /inner join `divisions` as `v` on `v`\.`id` = `d`\.`division_id`/u);
      const authorizedDepartments = departments.filter(department =>
        grantIds['`d`.`id`']?.includes(department.id) ||
          authorizedDivisions.some(division => department.divisionId === division.id));
      if (method === 'first') {
        return authorizedDepartments.find(department => department.id === bindings[index] &&
          (!sql.includes('and `v`.`id` = ?') || department.divisionId === bindings[index + 1]));
      }
      return authorizedDepartments;
    }
    assert.fail('Unexpected query ' + sql);
  } });

  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', createAuthRoutes(auth));
  app.use('/api/v1/dashboards', createDashboardRoutes(
    auth, async (_id, _role, requested) => controls.dashboardPermission ? requested : [], undefined, undefined,
    createBusinessDashboardService(createOrganizationAccessPolicy(createOrganizationAccessRepository(() => db)),
      undefined, undefined, async (transaction, grants, filters) => {
        assert.equal(transaction, db);
        controls.expenditureQueries.push({ grants, ...filters });
        return { status: 'empty' };
      }, async (transaction) => {
        assert.equal(transaction, db);
        return { status: 'empty', items: [] };
      }),
  ));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await compiler.destroy();
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  function request(path, options = {}) {
    return fetch(base + path, { ...options, headers: { Origin: origin, ...options.headers } });
  }
  async function csrf() {
    const response = await request('/auth/csrf');
    const { csrfToken } = await response.json();
    return { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': csrfToken };
  }
  async function login(index) {
    const response = await request('/auth/login', {
      method: 'POST',
      headers: { ...await csrf(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: accounts[index].user.email, password }),
    });
    assert.equal(response.status, 200);
    return { Cookie: response.headers.get('set-cookie').split(';')[0] };
  }
  async function logout(headers) {
    const csrfHeaders = await csrf();
    const response = await request('/auth/logout', {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: csrfHeaders.Cookie + '; ' + headers.Cookie },
    });
    assert.equal(response.status, 200);
  }
  return { request, login, logout, controls };
}

async function expectError(result, status, code) {
  assert.equal(result.status, status);
  if (code) assert.equal((await result.json()).error.code, code);
}

test('business dashboard exposes only server-derived scope and validates both scope and period filters', async t => {
  const { request, login, logout, controls } = await fixture(t);
  const headersA = await login(0);
  const headersB = await login(1);

  for (const [index, headers, ownedDivisions, ownedDepartments, otherDivision, otherDepartment] of [
    [0, headersA, [2], [6], 12, 54],
    [1, headersB, [3, 12], [34, 54], 2, 6],
  ]) {
    const scope = await request(business + '/scope', { headers });
    assert.equal(scope.status, 200);
    assert.equal(scope.headers.get('cache-control'), 'no-store');
    const result = await scope.json();
    const grants = [buhGrant(availableScope[index])];
    assert.deepEqual(result, {
      grants,
      divisions: divisions.filter(division => ownedDivisions.includes(division.id)).map(({ id, name }) => ({ id, name })),
      departments: departments.filter(department => ownedDepartments.includes(department.id)),
    });
    const report = await request(business + '/report?month=12&divisionId=' + ownedDivisions[0] +
      '&departmentId=' + ownedDepartments[0], { headers });
    assert.equal(report.status, 200);
    assert.equal(report.headers.get('cache-control'), 'no-store');
    assert.deepEqual(controls.expenditureQueries.at(-1), { grants, month: '12',
      divisionId: ownedDivisions[0], departmentId: ownedDepartments[0] });
    assert.deepEqual(await report.json(), {
      reporting: { currency: null, financialYearStartMonth: null, basis: 'calendar' },
      expenditure: { status: 'empty' },
      activeSubscriptions: { status: 'empty', items: [] },
    });

    for (const query of ['divisionId=' + otherDivision, 'departmentId=' + otherDepartment, 'divisionId=4294967295',
      'buhId=' + availableScope[1 - index].id]) {
      await expectError(await request(business + '/report?' + query, { headers }), 403, 'FORBIDDEN');
    }
    for (const query of ['buhId=0', 'divisionId=0', 'departmentId=2&departmentId=2', 'month=13', 'month=2025-13', 'month=2025-09&month=2025-10', 'financialYear=2026']) {
      await expectError(await request(business + '/report?' + query, { headers }), 400);
    }
    await expectError(await request(business + '/scope?buhId=31', { headers }), 400, 'INVALID_DASHBOARD_FILTER');
    await expectError(await request('/dashboards/admin', { headers }), 403, 'FORBIDDEN');
    await expectError(await request('/dashboards/it-manager', { headers }), 403, 'FORBIDDEN');
  }

  assert.equal(controls.expenditureQueries.length, 2);
  assert.equal((await request(business + '/report?month=2025-09', { headers: headersB })).status, 200);
  assert.deepEqual(controls.expenditureQueries.at(-1), { grants: [buhGrant(availableScope[1])], month: '2025-09' });
  await expectError(await request(business + '/report?divisionId=3&departmentId=54', { headers: headersB }), 403, 'FORBIDDEN');
  await logout(headersA);
  await expectError(await request(business + '/scope', { headers: headersA }), 401, 'UNAUTHENTICATED');
  assert.equal((await request(business + '/scope', { headers: headersB })).status, 200);
});

test('business dashboard fails closed without both permissions, an explicit active scope, or schema', async t => {
  const { request, login, controls } = await fixture(t);
  const headers = await login(0);
  for (const endpoint of ['/scope', '/report']) {
    await expectError(await request(business + endpoint), 401, 'UNAUTHENTICATED');
  }
  for (const flag of ['dashboardPermission', 'financePermission', 'schemaAvailable']) {
    controls[flag] = false;
    for (const endpoint of ['/scope', '/report?divisionId=2']) {
      const response = await request(business + endpoint, { headers });
      if (flag === 'schemaAvailable') {
        await expectError(response, 503, 'ORGANIZATION_ACCESS_UNAVAILABLE');
      } else {
        await expectError(response, 403, 'FORBIDDEN');
      }
    }
    controls[flag] = true;
  }
  controls.grants.delete('51');
  await expectError(await request(business + '/scope', { headers }), 403, 'FORBIDDEN');
  await expectError(await request(business + '/report', { headers }), 403, 'FORBIDDEN');
  assert.equal(controls.scopeQueries, 0);
});

test('division and department grants constrain filters and scope changes take effect for the current session', async t => {
  const { request, login, controls } = await fixture(t);
  const divisionHeaders = await login(2);
  const departmentHeaders = await login(3);
  const scope = async headers => (await request(business + '/scope', { headers })).json();
  assert.deepEqual(await scope(divisionHeaders), {
    grants: [divisionGrant], divisions: [{ id: 3, name: 'Division B' }], departments: [departments[1]],
  });
  assert.deepEqual(await scope(departmentHeaders), {
    grants: [departmentGrant], divisions: [], departments: [departments[1]],
  });
  await expectError(await request(business + '/report?divisionId=3', { headers: departmentHeaders }), 403, 'FORBIDDEN');
  await expectError(await request(business + '/report?departmentId=54', { headers: divisionHeaders }), 403, 'FORBIDDEN');
  const overlap = [departmentGrant, divisionGrant, buhGrant(availableScope[0])];
  controls.grants.set('81', overlap);
  assert.deepEqual((await scope(departmentHeaders)).departments.map(({ id }) => id), [6, 34]);
  assert.equal((await request(business + '/report', { headers: departmentHeaders })).status, 200);
  assert.deepEqual(controls.expenditureQueries.at(-1), { grants: overlap });
  controls.grants.set('81', [departmentGrant]);
  await expectError(await request(business + '/report?departmentId=6', { headers: departmentHeaders }), 403, 'FORBIDDEN');
});
