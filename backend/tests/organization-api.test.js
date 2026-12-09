'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const express = require('express');
const { createApiRoutes } = require('../src/api/index.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createOrganizationService } = require('../src/modules/organization/organization.service.js');

const frontend = 'http://127.0.0.1:5173';

const employeeActions = canManage => ({
  add: canManage, edit: canManage, markExited: canManage, transfer: canManage,
  deactivate: canManage, activate: canManage, import: canManage, viewOrganizationHistory: true,
});

const employeeDirectory = (items = []) => ({
  items, summary: { total: items.length, active: items.length, inactive: 0, exited: 0 },
  pagination: { page: 1, pageSize: Math.max(items.length, 1), total: items.length, totalPages: 1 },
});

async function expectedError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal((await response.json()).error.code, code);
}

async function api(t, service, { employeeCodePasswordsEnabled = false } = {}) {
  const sessions = new Map();
  const grants = new Map();
  function grant(role, permissions, passwordChangeRequired = false, developmentEmployeeCodeLogin = false) {
    const token = newAuthToken();
    const id = String(sessions.size + 1);
    sessions.set(token, { user: { id, role }, passwordChangeRequired, developmentEmployeeCodeLogin });
    grants.set(id, permissions);
    return token;
  }
  const auth = {
    enabled: true,
    employeeCodePasswordsEnabled,
    origin: frontend,
    secureCookies: false,
    service: { async getSession(token) { return sessions.get(token) ?? null; } },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createApiRoutes(auth, async (id) => grants.get(id) ?? [], service));
  app.use(errorHandler);
  const server = createServer(app);
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  function request(path, { method = 'GET', token, body, csrf = false, origin = frontend } = {}) {
    const headers = new Headers({ Origin: origin });
    const cookies = [];
    if (token) cookies.push('iam_session=' + token);
    if (csrf) {
      const csrfToken = newAuthToken();
      headers.set('X-CSRF-Token', csrfToken);
      cookies.push('iam_csrf=' + csrfToken);
    }
    if (cookies.length) headers.set('Cookie', cookies.join('; '));
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch(url + path, { method, headers, body: JSON.stringify(body) });
  }
  return { request, grant };
}

test('Organization writes require an admin grant and a CSRF token and only Organization permits PUT preflight', async (t) => {
  const calls = [];
  const { request, grant } = await api(t, {
    async createBuh(data, _options, actor, audit) { calls.push({ actor, audit }); return { id: 10, ...data }; },
    async updateBuh(id, data, _options, actor, audit) { calls.push({ actor, audit }); return { id, ...data }; },
    async updateDivision(id, buhId, _impact, _options, actor, audit) {
      calls.push({ actor, audit });
      return { id, buhId };
    },
    async createDepartment(data, _options, actor, audit) { calls.push({ actor, audit }); return { id: 11, ...data }; },
    async updateDepartment(id, data, _options, actor, audit) { calls.push({ actor, audit }); return { id, ...data }; },
  });
  const permits = ['employees.view', 'users.manage'];
  const admin = grant('admin', permits);
  const reader = grant('admin', ['employees.view']);
  const manager = grant('it_manager', permits);
  const business = grant('business_user', permits);
  const passwordChange = grant('admin', permits, true);
  const orgPreflight = await request('/org/buh/10', { method: 'OPTIONS' });
  assert.equal(orgPreflight.status, 204);
  assert.match(orgPreflight.headers.get('Access-Control-Allow-Methods'), /\bPUT\b/);
  const authPreflight = await request('/auth/csrf', { method: 'OPTIONS' });
  assert.doesNotMatch(authPreflight.headers.get('Access-Control-Allow-Methods'), /\bPUT\b/);
  assert.equal(orgPreflight.headers.get('Access-Control-Allow-Origin'), frontend);
  const invalidOrigin = await request('/org/buh/10', { method: 'OPTIONS', origin: 'http://example.test' });
  await expectedError(invalidOrigin, 403, 'ORIGIN_REJECTED');

  const body = { buhCode: ' SAMPLE-UNIT ' };
  const post = { method: 'POST', body, csrf: true };
  await expectedError(await request('/org/buh', post), 401, 'UNAUTHENTICATED');
  await expectedError(await request('/org/buh', { ...post, token: passwordChange }), 403, 'PASSWORD_CHANGE_REQUIRED');
  for (const token of [reader, manager, business]) {
    await expectedError(await request('/org/buh', { ...post, token }), 403, 'FORBIDDEN');
    await expectedError(await request('/org/buh/10', {
      ...post, method: 'PUT', token, body: { buhCode: 'SAMPLE-UNIT', headEmployeeId: null, status: 'Inactive' },
    }), 403, 'FORBIDDEN');
  }
  await expectedError(await request('/org/buh', { ...post, token: admin, csrf: false }), 403, 'CSRF_REJECTED');
  await expectedError(await request('/org/buh', { ...post, token: admin, body: { ...body, buhLabel: 'Not valid' } }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request('/org/buh', { ...post, token: admin, body: { ...body, buhName: 'x'.repeat(151) } }), 400,
    'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request('/org/buh/10', { ...post, method: 'PUT', token: admin }), 400, 'INVALID_ORGANIZATION_INPUT');
  for (const invalidBody of [{ buhCode: ' ' }, { ...body, headEmployeeId: 0 }, { ...body, status: 'Invalid' }]) {
    await expectedError(await request('/org/buh', { ...post, token: admin, body: invalidBody }), 400, 'INVALID_ORGANIZATION_INPUT');
  }
  assert.equal(calls.length, 0);

  const created = await request('/org/buh', { ...post, token: admin });
  assert.equal(created.status, 201);
  assert.deepEqual(await created.json(), {
    item: { id: 10, buhCode: 'SAMPLE-UNIT', buhName: null, headEmployeeId: null, status: 'Active' },
  });
  const updated = await request('/org/buh/10', {
    ...post, method: 'PUT', token: admin, body: { buhCode: 'SAMPLE-UNIT', headEmployeeId: 42, status: 'Inactive' },
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), {
    item: { id: 10, buhCode: 'SAMPLE-UNIT', headEmployeeId: 42, status: 'Inactive' },
  });
  for (const [path, method, body, status] of [
    ['/org/divisions/11', 'PUT', { buhId: 10 }, 200],
    ['/org/departments', 'POST', { divisionId: 11, departmentName: 'Fixture Department' }, 201],
    ['/org/departments/11', 'PUT', { divisionId: 11, departmentName: 'Renamed Department' }, 200],
  ]) {
    await expectedError(await request(path, { method, token: reader, body, csrf: true }), 403, 'FORBIDDEN');
    assert.equal((await request(path, { method, token: admin, body, csrf: true })).status, status);
  }
  assert.deepEqual(calls, Array.from({ length: 5 }, () => ({ actor: 1, audit: { ipAddress: '127.0.0.1' } })));
});

test('Division creation requires an Admin write grant, CSRF and a named active parent', async t => {
  const writes = [];
  const { request, grant } = await api(t, {
    async createDivision(data, options, actor, audit) {
      writes.push({ data, options, actor, audit });
      return { id: 11, divisionName: data.divisionName, buh: { id: data.buhId }, departmentCount: 0, employeeCount: 0 };
    },
  });
  const admin = grant('admin', ['employees.view', 'users.manage']);
  const reader = grant('admin', ['employees.view']);
  const manager = grant('it_manager', ['employees.view', 'users.manage']);
  const create = (token, body, csrf = true) => request('/org/divisions', { method: 'POST', token, body, csrf });
  const body = { divisionName: '  Fixture Division  ', buhId: 3 };
  await expectedError(await create(reader, body), 403, 'FORBIDDEN');
  await expectedError(await create(manager, body), 403, 'FORBIDDEN');
  await expectedError(await create(admin, body, false), 403, 'CSRF_REJECTED');
  for (const invalid of [{ ...body, buhId: null }, { ...body, divisionName: '  ' }, { ...body, departmentId: 2 }]) {
    await expectedError(await create(admin, invalid), 400, 'INVALID_ORGANIZATION_INPUT');
  }
  const response = await create(admin, body);
  assert.equal(response.status, 201);
  assert.deepEqual((await response.json()).item, {
    id: 11, divisionName: 'Fixture Division', buh: { id: 3 }, departmentCount: 0, employeeCount: 0,
  });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].data, { divisionName: 'Fixture Division', buhId: 3 });
  assert.equal(writes[0].actor, 1);
  assert.equal(writes[0].audit.ipAddress, '127.0.0.1');
});

test('employee transfer and history use organization grants, CSRF, typed dates and the authenticated actor', async (t) => {
  const calls = [];
  const history = { items: [], currentDate: '2026-11-27', earliestEffectiveDate: '2026-11-27' };
  const { request, grant } = await api(t, {
    async listEmployees() { return employeeDirectory(); },
    async listEmployeeOrganizationHistory(id, options) {
      calls.push({ id, options });
      return history;
    },
    async transferEmployee(id, data, actorUserId, options) {
      calls.push({ id, data, actorUserId, options });
      return { id, department: { id: data.departmentId } };
    },
  }, { employeeCodePasswordsEnabled: true });
  const admin = grant('admin', ['employees.view', 'users.manage']);
  const reader = grant('admin', ['employees.view']);
  const manager = grant('it_manager', ['users.manage']);
  const preview = grant('admin', ['employees.view', 'users.manage'], false, true);
  const path = '/employees/12/transfer';
  const historyPath = '/employees/12/organization-history';
  const data = { buhId: 3, divisionId: 4, departmentId: 5, expectedDepartmentId: 7,
    effectiveDate: '2026-11-27', reason: 'Support rotation' };
  const post = { method: 'POST', body: { ...data, reason: ' Support rotation ' }, csrf: true };

  assert.deepEqual((await (await request('/employees', { token: admin })).json()).actions,
    employeeActions(true));
  await expectedError(await request(historyPath), 401, 'UNAUTHENTICATED');
  await expectedError(await request(historyPath, { token: manager }), 403, 'FORBIDDEN');
  await expectedError(await request(path, { ...post, token: reader }), 403, 'FORBIDDEN');
  await expectedError(await request(path, { ...post, token: manager }), 403, 'FORBIDDEN');
  await expectedError(await request(path, { ...post, token: preview }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
  await expectedError(await request(path, { ...post, token: admin, csrf: false }), 403, 'CSRF_REJECTED');
  await expectedError(await request(path, { ...post, token: admin, body: { ...data, effectiveDate: '2026-02-30' } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request(path, { ...post, token: admin, body: { ...data, expectedDepartmentId: undefined } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  assert.deepEqual(calls, []);

  for (const token of [reader, preview]) {
    assert.deepEqual(await (await request(historyPath, { token })).json(), history);
  }
  const response = await request(path, { ...post, token: admin });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { item: { id: 12, department: { id: 5 } } });
  const options = { hideEmployeeBuhCodes: true, hideEmployeeCode: true };
  assert.deepEqual(calls, [{ id: 12, options }, { id: 12, options }, { id: 12, data, actorUserId: 1, options }]);
});

test('preview Admin can read authorized directories but cannot mutate or obtain Employee Codes', async (t) => {
  let writeCalls = 0;
  const write = async () => { writeCalls++; };
  const head = { id: 1, employeeCode: 'SYNTHETIC-CODE', fullName: 'Synthetic Employee' };
  const displayLabel = 'Reference Employee';
  const headDivision = { id: 5, divisionName: 'Head Employment Division' };
  const divisions = [{ id: 3, divisionName: 'Owned Division', departmentCount: 1, employeeCount: 2 }];
  const buhFields = { headEmployee: head, headDivision, divisions };
  const headless = { id: 8, buhCode: 'UNASSIGNED-UNIT', headEmployee: null, headDivision: null, divisions: [] };
  const unit = options => options?.hideEmployeeBuhCodes
    ? { id: 7, buhCode: null, buhName: displayLabel, displayLabel }
    : { id: 7, buhCode: head.employeeCode, buhName: displayLabel };
  const { request, grant } = await api(t, {
    async listBuh(options) { return [{ ...unit(options), ...buhFields }, headless]; },
    async getBuh(_id, options) { return { ...unit(options), ...buhFields }; },
    async getDivision(id, options) { return { id, buh: unit(options) }; },
    async listDepartments(options) { return [{ id: 2, buh: unit(options), headEmployee: head }]; },
    async listEmployees(filters) {
      return employeeDirectory([{ id: 1, employeeCode: filters.hideEmployeeCode ? null : head.employeeCode, buh: unit(filters) }]);
    },
    createBuh: write, updateBuh: write, updateDivision: write,
    createDepartment: write, updateDepartment: write, updateEmployee: write,
  });
  const admin = grant('admin', ['employees.view', 'users.manage'], false, true);
  const previewManager = grant('it_manager', ['org.manage'], false, true);
  const permanent = grant('admin', ['employees.view', 'users.manage']);
  const readOnlyAdmin = grant('admin', ['employees.view']);
  const safeBuh = { id: 7, buhCode: null, buhName: displayLabel, displayLabel };
  const safeDetails = { ...safeBuh, headEmployee: { id: head.id, fullName: head.fullName }, headDivision, divisions };
  const buhs = await request('/org/buh', { token: admin });
  assert.deepEqual(await buhs.json(), { items: [safeDetails, headless], actions: { view: true, edit: false } });
  const buh = await request('/org/buh/7', { token: admin });
  assert.deepEqual(await buh.json(), {
    item: safeDetails,
    actions: { view: true, edit: false },
  });
  const division = await request('/org/divisions/3', { token: admin });
  assert.deepEqual(await division.json(), { item: { id: 3, buh: safeBuh }, actions: { view: true, edit: false } });
  const departments = await request('/org/departments', { token: admin });
  assert.deepEqual(await departments.json(), {
    items: [{ id: 2, buh: safeBuh, headEmployee: safeDetails.headEmployee }], actions: { view: true, edit: false },
  });
  const employees = await request('/employees?q=SYNTHETIC-CODE', { token: admin });
  assert.deepEqual(await employees.json(), { ...employeeDirectory([{ id: 1, employeeCode: null, buh: safeBuh }]), actions: employeeActions(false) });
  const authorizedDetails = { id: 7, buhCode: head.employeeCode, buhName: displayLabel, ...buhFields };
  const realPermissions = await request('/org/buh/7', { token: permanent });
  assert.deepEqual(await realPermissions.json(), { item: authorizedDetails, actions: { view: true, edit: true } });
  const reader = await request('/org/buh', { token: readOnlyAdmin });
  assert.deepEqual(await reader.json(), { items: [authorizedDetails, headless], actions: { view: true, edit: false } });
  await expectedError(await request('/org/buh/7', { token: previewManager }), 403, 'FORBIDDEN');
  for (const [method, path] of [
    ['POST', '/org/buh'], ['PUT', '/org/buh/7'], ['PUT', '/org/divisions/1'],
    ['POST', '/org/departments'], ['PUT', '/org/departments/9'], ['PUT', '/employees/1'],
  ]) {
    await expectedError(await request(path, { method, token: admin, csrf: true, body: {} }),
      403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
  }
  assert.equal(writeCalls, 0);
});

test('Organization list endpoints pass validated cascaded filters and require an explicit directory grant', async (t) => {
  const received = [];
  const spy = (type) => async (params) => { received.push({ type, params }); return type === 'employees' ? employeeDirectory() : []; };
  const { request, grant } = await api(t, {
    listDivisions: spy('divisions'), listDepartments: spy('departments'), listEmployees: spy('employees'),
  });
  const admin = grant('admin', ['employees.view']);
  const manager = grant('it_manager', ['subscriptions.view']);
  const noGrant = grant('admin', ['users.manage']);
  for (const token of [manager, noGrant]) {
    await expectedError(await request('/employees?q=Example', { token }), 403, 'FORBIDDEN');
  }
  await expectedError(await request('/org/divisions?buhId=0', { token: admin }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request('/employees?departmentId=1&departmentId=2', { token: admin }), 400, 'INVALID_ORGANIZATION_INPUT');

  for (const path of [
    '/org/divisions?buhId=3',
    '/org/departments?buhId=3&divisionId=4',
    '/employees?buhId=3&divisionId=4&departmentId=5&q=%20Name%25%20',
  ]) {
    const response = await request(path, { token: admin });
    assert.equal(response.status, 200);
    const expected = path.startsWith('/employees')
      ? { ...employeeDirectory(), actions: employeeActions(false) } : { items: [], actions: { view: true, edit: false } };
    assert.deepEqual(await response.json(), expected);
  }
  assert.deepEqual(received, [
    { type: 'divisions', params: { buhId: 3 } },
    { type: 'departments', params: { buhId: 3, divisionId: 4 } },
    { type: 'employees', params: { buhId: 3, divisionId: 4, departmentId: 5, q: 'Name%' } },
  ]);
});

test('Employee Master authorizes profile and reviewed organization edits and scopes allocation details', async t => {
  const calls = [];
  const { request, grant } = await api(t, {
    async listEmployees(filters) { calls.push(['list', filters]); return employeeDirectory(); },
    async listEmployeeManagers(filters) { calls.push(['managers', filters]); return [{ id: 12, fullName: 'Fixture Manager' }]; },
    async getEmployee(id, options) { calls.push(['detail', id, options]); return { id }; },
    async createEmployee(data, actor) { calls.push(['create', data, actor]); return { id: 14 }; },
    async editEmployee(id, data, actor) { calls.push(['edit', id, data, actor]); return { id }; },
    async setEmployeeActiveStatus(id, status, reason, actor) {
      calls.push(['status', id, status, reason, actor]); return { id };
    },
  });
  const admin = grant('admin', ['employees.view', 'users.manage', 'licenses.view']);
  const readOnly = grant('admin', ['employees.view']);
  const manager = grant('it_manager', ['users.manage', 'licenses.view']);
  const preview = grant('admin', ['employees.view', 'users.manage'], false, true);
  const employee = { employeeCode: ' EMP-01 ', fullName: ' Employee Name ', workEmail: 'employee@example.invalid',
    departmentId: 8, reportingManagerId: 12, employmentStatus: 'active' };
  const submit = { method: 'POST', csrf: true, token: admin, body: employee };
  assert.equal((await request('/employees', submit)).status, 201);
  await expectedError(await request('/employees', { ...submit, body: { ...employee, workEmail: 'user..name@example.invalid' } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request('/employees', { ...submit, body: { ...employee, employmentStatus: 'exited' } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request('/employees', { ...submit, csrf: false }), 403, 'CSRF_REJECTED');
  await expectedError(await request('/employees', { ...submit, token: manager }), 403, 'FORBIDDEN');
  await expectedError(await request('/employees', { ...submit, token: readOnly }), 403, 'FORBIDDEN');
  await expectedError(await request('/employees', { ...submit, token: preview }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');

  const edit = { method: 'PUT', csrf: true, token: admin, body: { fullName: ' Revised Name ', designation: ' ' } };
  assert.equal((await request('/employees/14', edit)).status, 200);
  await expectedError(await request('/employees/14', { ...edit, body: { ...edit.body, departmentId: 9 } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request('/employees/14', { ...edit, body: { ...edit.body, employmentStatus: 'inactive' } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  const transfer = { buhId: 1, divisionId: 2, departmentId: 9, expectedDepartmentId: 8,
    effectiveDate: '2026-12-09', reason: ' Reviewed move ' };
  assert.equal((await request('/employees/14', { ...edit, body: { ...edit.body, ...transfer } })).status, 200);
  await expectedError(await request('/employees/14', { ...edit, body: { ...transfer, reason: '' } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request('/employees/14', { ...edit, body: { ...transfer, buhId: null } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  const firstAssignment = { designation: ' Specialist ', buhId: null, divisionId: 2, departmentId: 9, expectedDepartmentId: null };
  assert.equal((await request('/employees/14', { ...edit, body: firstAssignment })).status, 200);
  await expectedError(await request('/employees/14', { ...edit, token: readOnly, body: transfer }),
    403, 'FORBIDDEN');

  for (const token of [admin, readOnly]) assert.equal((await request('/employees/14', { token })).status, 200);
  await expectedError(await request('/employees/14', { token: manager }), 403, 'FORBIDDEN');
  assert.equal((await request('/employees/managers?excludeId=14&q=Fixture', { token: readOnly })).status, 200);
  const longEmail = 'a'.repeat(64) + '@' + ['b'.repeat(63), 'c'.repeat(63), 'd'.repeat(58), 'co'].join('.');
  assert.equal(longEmail.length, 254);
  assert.equal((await request('/employees/managers?q=' + encodeURIComponent(longEmail), { token: readOnly })).status, 200);
  await expectedError(await request('/employees/managers?q=' + encodeURIComponent(longEmail + 'x'), { token: readOnly }),
    400, 'INVALID_ORGANIZATION_INPUT');
  assert.equal((await request('/employees?status=inactive&page=2&pageSize=10&sort=workEmail&direction=desc', { token: readOnly })).status, 200);
  await expectedError(await request('/employees?pageSize=101', { token: readOnly }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request('/employees?sort=unknown', { token: readOnly }), 400, 'INVALID_ORGANIZATION_INPUT');

  assert.equal((await request('/employees/14/deactivate', { ...submit, body: { reason: 'Access suspended' } })).status, 200);
  await expectedError(await request('/employees/14/deactivate', { ...submit, body: { reason: ' ' } }),
    400, 'INVALID_ORGANIZATION_INPUT');
  assert.equal((await request('/employees/14/activate', { ...submit, body: {} })).status, 200);
  assert.deepEqual(calls, [
    ['create', { employeeCode: 'EMP-01', fullName: 'Employee Name', workEmail: 'employee@example.invalid',
      departmentId: 8, designation: null, reportingManagerId: 12, employmentStatus: 'active' }, 1],
    ['edit', 14, { fullName: 'Revised Name', designation: null }, 1],
    ['edit', 14, { fullName: 'Revised Name', designation: null, organization: { ...transfer, reason: 'Reviewed move' } }, 1],
    ['edit', 14, { designation: 'Specialist', organization: { buhId: null, divisionId: 2, departmentId: 9, expectedDepartmentId: null } }, 1],
    ['detail', 14, { includeAllocations: true }],
    ['detail', 14, { includeAllocations: false }],
    ['managers', { q: 'Fixture', excludeId: 14 }],
    ['managers', { q: longEmail }],
    ['list', { status: 'inactive', sort: 'workEmail', direction: 'desc', page: 2, pageSize: 10 }],
    ['status', 14, false, 'Access suspended', 1],
    ['status', 14, true, null, 1],
  ]);
});


test('Employee profiles reject self, indirect cycles, archived and exited reporting managers before writing', async () => {
  const employee = { id: 14, reporting_manager_employee_id: null };
  const activeManager = { is_active: true, archived_at: null, exit_date: null };
  const tx = {
    async findEmployeeProfile(id) {
      if (id === employee.id) return employee;
      if (id === 15) return { ...activeManager, reporting_manager_employee_id: 16 };
      if (id === 16) return { ...activeManager, reporting_manager_employee_id: employee.id };
      if (id === 17) return { ...activeManager, archived_at: '2026-11-22', reporting_manager_employee_id: null };
      if (id === 18) return { ...activeManager, exit_date: '2026-11-22', reporting_manager_employee_id: null };
      return null;
    },
    async updateEmployeeProfile() { assert.fail('An invalid manager must not be written.'); },
  };
  const service = createOrganizationService({ transaction: work => work(tx) });
  for (const [id, message] of [[14, /own reporting manager/u], [15, /reporting cycle/u],
    [17, /active reporting manager/u], [18, /active reporting manager/u], [99, /active reporting manager/u]]) {
    await assert.rejects(service.editEmployee(employee.id, { reportingManagerId: id }, 1), { status: 400, message });
  }
});

test('Division ownership can fill an unassigned division and cannot move or clear an established owner', async (t) => {
  let owner = null;
  let updateCount = 0;
  const impact = { departmentCount: 2, employeeCount: 12 };
  const writes = [];
  const service = createOrganizationService({
    transaction: (work) => work({
      async findDivision(id) { if (id === 1) return { buh_id: owner }; },
      async findBuh(id) {
        if (id === 2) return { status: 'Active' };
        if (id === 3) return { status: 'Inactive' };
      },
      async setDivisionBuh(id, buhId) {
        if (updateCount === 0) return 0;
        writes.push({ id, buhId });
        owner = buhId;
        return updateCount;
      },
      async listDivisions({ id }) { return [{ id, buh: owner === null ? null : { id: owner }, ...impact }]; },
    }),
  });
  const { request, grant } = await api(t, service);
  const token = grant('admin', ['users.manage']);
  const setOwner = (buhId, expectedImpact) =>
    request('/org/divisions/1', { method: 'PUT', csrf: true, token, body: { buhId, expectedImpact } });
  const manager = grant('it_manager', ['users.manage']);

  await expectedError(await request('/org/divisions/1', { method: 'PUT', csrf: true, token: manager, body: { buhId: 2 } }), 403, 'FORBIDDEN');
  assert.equal((await setOwner(null)).status, 200);
  await expectedError(await setOwner(2, { ...impact, employeeCount: -1 }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await setOwner(2, { departmentCount: 2 }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await setOwner(3), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await setOwner(4), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await setOwner(2), 409, 'ORGANIZATION_WRITE_CONFLICT');

  updateCount = 1;
  await expectedError(await setOwner(2, { ...impact, employeeCount: 11 }), 409, 'DIVISION_IMPACT_CHANGED');
  assert.deepEqual(writes, []);
  const updated = await setOwner(2, impact);
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { item: { id: 1, buh: { id: 2 }, ...impact } });
  assert.equal((await setOwner(2)).status, 200);
  await expectedError(await setOwner(null), 409, 'DIVISION_OWNERSHIP_REQUIRES_REVIEW');
  await expectedError(await setOwner(3), 409, 'DIVISION_OWNERSHIP_REQUIRES_REVIEW');
  assert.deepEqual(writes, [{ id: 1, buhId: 2 }]);
});

test('delegated Managers can read or manage organization masters without receiving administrative access', async t => {
  const writes = [];
  const list = async () => [{ id: 9 }];
  const item = async id => ({ id });
  const { request, grant } = await api(t, {
    listBuh: list, getBuh: item, listDivisions: list, getDivision: item,
    listDepartments: list, getDepartment: item,
    async listCostCenters() { return { items: await list() }; },
    getCostCenter: item,
    async listEmployees(options) {
      assert.equal(Boolean(options.includeManagedAccountStatus), delegated);
      return employeeDirectory(delegated ? [{ id: 9, hasLinkedAccount: true }, { id: 10, hasLinkedAccount: false }] : []);
    },
    async getEmployee(id, options) {
      assert.equal(options.includeManagedAccountStatus, true);
      return { id, hasLinkedAccount: id === 9 };
    },
    async createBuh(data, _options, actor) { writes.push(['buh', actor]); return { id: 9, ...data }; },
    async createDivision(data, _options, actor) { writes.push(['division', actor]); return { id: 9, ...data }; },
    async updateDivision(id, buhId, _impact, _options, actor, audit) {
      assert.equal(buhId, undefined);
      assert.equal(audit.divisionName, 'New division name');
      writes.push(['division edit', actor]);
      return { id };
    },
    async createDepartment(data, _options, actor) { writes.push(['department', actor]); return { id: 9, ...data }; },
    async updateDepartmentStatus(id, data, _options, actor) {
      writes.push(['department status', actor]);
      return { id, ...data };
    },
    async updateDivisionStatus(id, data, _options, actor) {
      writes.push(['division status', actor]);
      return { id, ...data };
    },
    async createCostCenter(data, _options, actor) { writes.push(['cost center', actor]); return { id: 9, ...data }; },
    async createEmployee(data, actor) { writes.push(['employee', actor]); return { id: 9, ...data }; },
  });
  const manager = grant('it_manager', ['subscriptions.view']);
  const reader = grant('it_manager', ['employees.view']);
  const editor = grant('it_manager', ['org.manage']);
  const business = grant('business_user', ['employees.view', 'org.manage']);
  let delegated = false;

  for (const path of ['/org/buh', '/org/divisions', '/org/departments', '/org/cost-centers', '/employees']) {
    await expectedError(await request(path, { token: manager }), 403, 'FORBIDDEN');
    await expectedError(await request(path, { token: business }), 403, 'FORBIDDEN');
    assert.equal((await (await request(path, { token: reader })).json()).actions.edit, false);
    delegated = true;
    const result = await (await request(path, { token: editor })).json();
    assert.equal(result.actions.edit, true);
    if (path === '/employees') {
      assert.equal(result.items[0].actions.editWorkEmail, false);
      assert.equal(result.items[0].actions.deactivate, false);
      assert.equal(result.items[0].actions.markExited, false);
      assert.equal(result.items[1].actions.markExited, true);
      assert.equal(Object.hasOwn(result.items[0], 'hasLinkedAccount'), false);
    }
    delegated = false;
  }
  for (const [id, permitted] of [[9, false], [10, true]]) {
    const { actions } = await (await request('/employees/' + id, { token: editor })).json();
    assert.equal(actions.editWorkEmail, permitted);
    assert.equal(actions.markExited, permitted);
    assert.equal(actions.edit, true);
  }
  for (const [method, path, body, passed] of [
    ['POST', '/org/buh', { buhCode: 'DELEGATED' }, 201],
    ['POST', '/org/divisions', { divisionName: 'Delegated division', buhId: 9 }, 201],
    ['PUT', '/org/divisions/9', { divisionName: 'New division name' }, 200],
    ['PATCH', '/org/divisions/9/status', { status: 'inactive', reason: 'Division merged.' }, 200],
    ['POST', '/org/departments', { departmentName: 'Delegated department', divisionId: 9 }, 201],
    ['PATCH', '/org/departments/9/status', { status: 'inactive', reason: 'Team moved.' }, 200],
    ['POST', '/org/cost-centers', { costCenterCode: 'DLG', costCenterName: 'Delegated Center', buhId: 9,
      divisionId: 9, departmentId: 9, status: 'active' }, 201],
    ['POST', '/employees', { employeeCode: 'DELEGATED', fullName: 'Delegated Employee',
      workEmail: 'delegated@example.invalid', departmentId: 9 }, 201],
  ]) {
    const input = { method, body, csrf: true };
    for (const token of [manager, reader, business]) {
      await expectedError(await request(path, { ...input, token }), 403, 'FORBIDDEN');
    }
    await expectedError(await request(path, { ...input, csrf: false, token: editor }), 403, 'CSRF_REJECTED');
    assert.equal((await request(path, { ...input, token: editor })).status, passed);
  }
  assert.deepEqual(writes, ['buh', 'division', 'division edit', 'division status', 'department', 'department status',
    'cost center', 'employee']
    .map(action => [action, 3]));
  for (const path of ['/admin/users', '/admin/roles', '/admin/organization-scope-options', '/audit-logs', '/audit-logs/export',
    '/approvals/settings', '/notifications/settings']) {
    await expectedError(await request(path, { token: editor }), 403, 'FORBIDDEN');
  }
});

test('department deactivation blocks active dependencies, and linked login email changes require user administration', async () => {
  const mutations = [];
  let departmentStatus = 'active';
  let hasDependents = true;
  const service = createOrganizationService({
    transaction: work => work({
      findDepartment: async () => ({ id: 9, status: departmentStatus, division_id: 7 }),
      departmentHasActiveDependents: async () => hasDependents,
      setDepartmentStatus: async (_id, status) => { mutations.push(status); departmentStatus = status; },
      findDivision: async () => ({ id: 7, buh_id: null }),
      listDepartments: async () => [{ id: 9, status: departmentStatus }],
      lockLinkedAccount: async () => ({ id: 4 }),
      findEmployeeProfile: async () => ({ full_name: 'Original Name', work_email: 'original@example.invalid' }),
      findEmployeeEmail: async () => null,
      updateEmployeeProfile: async (_id, data) => mutations.push(data),
      clearLinkedAccountRecovery: async id => mutations.push(id),
      addEmployeeAuditEvent: async () => {},
      listEmployees: async () => [{ id: 9 }],
    }),
  });
  await assert.rejects(service.updateDepartmentStatus(9, { status: 'inactive', reason: 'Team moved' }),
    { status: 409, code: 'DEPARTMENT_HAS_ACTIVE_DEPENDENTS' });
  await assert.rejects(service.editEmployee(9, { workEmail: 'different@example.invalid' }, 2, undefined,
    { allowLinkedAccountEmail: false }), { status: 403, code: 'FORBIDDEN' });
  assert.deepEqual(mutations, []);
  hasDependents = false;
  assert.equal((await service.updateDepartmentStatus(9, { status: 'inactive', reason: 'Team moved' })).status, 'inactive');
  assert.equal((await service.updateDepartmentStatus(9, { status: 'active', reason: null })).status, 'active');
  await service.editEmployee(9, { fullName: 'Revised Name', workEmail: 'original@example.invalid' },
    2, undefined, { allowLinkedAccountEmail: false });
  assert.deepEqual(mutations, ['inactive', 'active', { fullName: 'Revised Name', workEmail: 'original@example.invalid' }]);
});

test('Organization service fills an unassigned employee department once and protects existing assignments', async () => {
  let department = null;
  const departmentWrites = [];
  const service = createOrganizationService({
    transaction: (work) => work({
      async findEmployee() { return { department_id: department }; },
      async findDepartment(id) {
        if (id === 7) return { division_id: 2, status: 'active' };
        if (id === 8) return { division_id: null, status: 'active' };
      },
      async findDivision(id) { assert.equal(id, 2); return { buh_id: null }; },
      history: {
        currentDate: async () => '2026-11-27',
        departmentSnapshot: async (id) => ({ department_id: id }),
        findOpen: async () => ({ id: 17, department_id: null, effectiveFrom: '2026-11-27' }),
        close: async () => 1,
        append: async (change) => {
          assert.equal(change.source, 'assignment');
          assert.equal(change.actorUserId, 41);
        },
      },
      async assignEmployeeDepartment(id, value) {
        departmentWrites.push({ id, value });
        department = value;
        return 1;
      },
      async listEmployees({ id }) { return [{ id, department: { id: department } }]; },
    }),
  });
  await assert.rejects(service.updateEmployee(1, 8), { status: 400, code: 'INVALID_ORGANIZATION_INPUT' });
  assert.deepEqual(await service.updateEmployee(1, 7, undefined, 41), { id: 1, department: { id: 7 } });
  assert.deepEqual(await service.updateEmployee(1, 7), { id: 1, department: { id: 7 } });
  await assert.rejects(service.updateEmployee(1, 8), { status: 409, code: 'EMPLOYEE_TRANSFER_REQUIRES_REVIEW' });
  assert.deepEqual(departmentWrites, [{ id: 1, value: 7 }]);
});

test('employee transfer validates the complete destination and dates before closing the history period', async () => {
  const writes = [];
  const state = { locked: false, employee: { id: 1, department_id: 5, is_active: true, exit_date: null } };
  const today = '2026-11-27';
  const destination = { department_id: 10, division_id: 20, buh_id: 30 };
  const service = createOrganizationService({
    transaction: work => work({
      findEmployeeForTransfer: async () => state.employee,
      findDepartment: async (id) => id === 10 && { division_id: 20, status: 'active' },
      findDivision: async (id) => id === 20 && { buh_id: 30 },
      findBuh: async () => ({ status: 'Active' }),
      history: {
        currentDate: async () => today,
        departmentSnapshot: async () => destination,
        findOpen: async () => ({ id: 90, department_id: 5, effectiveFrom: '2026-11-25' }),
        hasLockedAttribution: async () => state.locked,
        close: async (id, date) => { writes.push(['close', id, date]); return 1; },
        append: async data => { writes.push(['append', data]); },
      },
      transferEmployeeDepartment: async (...ids) => { writes.push(['employee', ...ids]); return 1; },
      listEmployees: async ({ id }) => [{ id, department: { id: destination.department_id } }],
    }),
  });
  const input = { departmentId: 10, divisionId: 20, buhId: 30, expectedDepartmentId: 5, effectiveDate: today, reason: 'Test' };
  for (const change of [{ departmentId: 9 }, { buhId: 31 }, { divisionId: 21 }, { effectiveDate: '2026-11-24' },
    { effectiveDate: '2026-11-28' }, { departmentId: 5 }]) {
    await assert.rejects(service.transferEmployee(1, { ...input, ...change }, 45), { status: 400 });
  }
  await assert.rejects(service.transferEmployee(1, { ...input, expectedDepartmentId: 8 }, 45),
    { code: 'EMPLOYEE_TRANSFER_STALE' });
  state.employee.exit_date = today;
  await assert.rejects(service.transferEmployee(1, input, 45), { status: 400 });
  state.employee.exit_date = null;
  state.locked = true;
  await assert.rejects(service.transferEmployee(1, input, 45), { code: 'EMPLOYEE_TRANSFER_PERIOD_LOCKED' });
  assert.deepEqual(writes, []);
  state.locked = false;
  const item = await service.transferEmployee(1, input, 45);
  assert.deepEqual(item, { id: 1, department: { id: 10 } });
  assert.deepEqual(writes, [
    ['close', 90, today],
    ['append', { employeeId: 1, organization: destination, effectiveFrom: today, source: 'transfer', reason: 'Test', actorUserId: 45 }],
    ['employee', 1, 5, 10],
  ]);
});

test('Organization service canonicalizes Power suffixes, stops department moves, and maps duplicate codes', async () => {
  const calls = [];
  const service = createOrganizationService({
    transaction: (work) => work({
      async findBuh() { return { status: 'Inactive' }; },
      async findDivision(id) {
        return id === 3 ? { division_name: 'Power Engineering (S)', buh_id: null } : { buh_id: 2 };
      },
      async findDepartment() { return { division_id: 3 }; },
      async findEmployee(id) { if (id === 1) return { is_active: false }; },
      async insertDepartment(data) { calls.push(data); return 7; },
      async listDepartments({ id }) { return [{ id }]; },
      async insertBuh() { throw Object.assign(new Error('private SQL text'), { code: 'ER_DUP_ENTRY' }); },
    }),
  });
  assert.deepEqual(await service.createDepartment({ divisionId: 3, departmentName: 'Business Centre(s) (S)' }), { id: 7 });
  assert.deepEqual(calls, [{ divisionId: 3, departmentName: 'Business Centre (S)' }]);
  await assert.rejects(service.createDepartment({ divisionId: 3, departmentName: 'Business Centre (L)' }), { status: 400 });
  await assert.rejects(service.createDepartment({ divisionId: 4, departmentName: 'Example' }), { status: 400, message: 'The selected BUH is inactive.' });
  await assert.rejects(service.updateDepartment(7, { divisionId: 4, departmentName: 'Example' }), { status: 409, code: 'DEPARTMENT_MOVE_REQUIRES_REVIEW' });
  await assert.rejects(service.createBuh({ buhCode: 'SAMPLE', headEmployeeId: 1, status: 'Active' }), { status: 400, message: 'The selected head employee is inactive.' });
  await assert.rejects(service.createBuh({ buhCode: 'SAMPLE', headEmployeeId: 2, status: 'Active' }), { status: 400, message: 'The selected head employee does not exist.' });
  await assert.rejects(service.createBuh({ buhCode: 'SAMPLE', headEmployeeId: null, status: 'Active' }), {
    status: 409, code: 'DUPLICATE_ORGANIZATION_RECORD', message: 'That BUH code or BUH name is already in use.',
  });
});

for (const employeeCodePasswordsEnabled of [true, false]) {
  test('permanent Admin code visibility follows development password policy: ' + employeeCodePasswordsEnabled, async (t) => {
    const code = 'SYNTHETIC-PRIVATE-CODE';
    const head = { id: 42, fullName: 'Synthetic Head', employeeCode: code };
    const optionsSeen = [];
    function buh(options) {
      optionsSeen.push(options);
      return { id: 1, buhCode: options?.hideEmployeeBuhCodes ? null : code, buhName: 'Synthetic Unit' };
    }
    function employee(options) {
      return { id: 42, employeeCode: options?.hideEmployeeCode ? null : code, fullName: 'Synthetic Head', buh: buh(options) };
    }
    const { request, grant } = await api(t, {
      async listBuh(options) { return [{ ...buh(options), headEmployee: head }]; },
      async getBuh(_id, options) { return { ...buh(options), headEmployee: head }; },
      async listDivisions(options) { return [{ id: 1, buh: buh(options), headEmployee: head }]; },
      async getDivision(_id, options) { return { id: 1, buh: buh(options), headEmployee: head }; },
      async listDepartments(options) { return [{ id: 1, buh: buh(options), headEmployee: head }]; },
      async getDepartment(_id, options) { return { id: 1, buh: buh(options), headEmployee: head }; },
      async listEmployees(options) { return employeeDirectory([employee(options)]); },
      async createBuh(_data, options) { return { ...buh(options), headEmployee: head }; },
      async updateBuh(_id, _data, options) { return { ...buh(options), headEmployee: head }; },
      async updateDivision(_id, _buhId, _impact, options) { return { id: 1, buh: buh(options), headEmployee: head }; },
      async createDepartment(_data, options) { return { id: 1, buh: buh(options), headEmployee: head }; },
      async updateDepartment(_id, _data, options) { return { id: 1, buh: buh(options), headEmployee: head }; },
      async updateDepartmentStatus(_id, _data, options) { return { id: 1, buh: buh(options), headEmployee: head }; },
      async updateEmployee(_id, _departmentId, options) { return employee(options); },
    }, { employeeCodePasswordsEnabled });
    const admin = grant('admin', ['employees.view', 'users.manage']);
    for (const path of ['/org/buh', '/org/buh/1', '/org/divisions', '/org/divisions/1', '/org/departments', '/org/departments/1', '/employees?q=' + code]) {
      const response = await request(path, { token: admin });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.equal(text.includes(code), !employeeCodePasswordsEnabled, path);
      assert.match(text, /Synthetic/);
    }
    for (const [method, path, body] of [
      ['POST', '/org/buh', { buhCode: code }],
      ['PUT', '/org/buh/1', { buhCode: code, headEmployeeId: 42, status: 'Active' }],
      ['PUT', '/org/divisions/1', { buhId: 1 }],
      ['POST', '/org/departments', { departmentName: 'Synthetic Department', divisionId: 1 }],
      ['PUT', '/org/departments/1', { departmentName: 'Synthetic Department', divisionId: 1 }],
      ['PATCH', '/org/departments/1/status', { status: 'inactive', reason: 'Synthetic department closed.' }],
      ['PUT', '/employees/42', { departmentId: 1 }],
    ]) {
      const response = await request(path, { method, token: admin, csrf: true, body });
      assert.ok([200, 201].includes(response.status), path);
      assert.equal((await response.text()).includes(code), !employeeCodePasswordsEnabled, path);
    }
    assert.ok(optionsSeen.length > 10);
    assert.ok(optionsSeen.every(options => employeeCodePasswordsEnabled ? options?.hideEmployeeBuhCodes === true : !options?.hideEmployeeBuhCodes));
    const noPermission = grant('admin', []);
    const wrongRole = grant('business_user', ['employees.view']);
    for (const path of ['/org/buh', '/employees']) {
      await expectedError(await request(path), 401, 'UNAUTHENTICATED');
      for (const token of [noPermission, wrongRole]) await expectedError(await request(path, { token }), 403, 'FORBIDDEN');
    }
  });
}

test('BUH writes reject appointing an employee who already heads another BUH', async () => {
  const headedBy = new Map([[20, 1]]);
  const lookups = [];
  const writes = [];
  const service = createOrganizationService({
    transaction: work => work({
      findEmployee: async () => ({ is_active: true }),
      findBuh: async id => ({ id, buh_code: 'SYN-' + id, buh_name: null, head_employee_id: id === 1 ? 20 : null, status: 'Active' }),
      findBuhHeadedBy: async (employeeId, excludeId) => {
        lookups.push([employeeId, excludeId]);
        const owner = headedBy.get(employeeId);
        return owner != null && owner !== excludeId ? { id: owner } : undefined;
      },
      insertBuh: async data => { writes.push(['insert', data]); return 9; },
      updateBuh: async (id, data) => { writes.push(['update', id, data]); return 1; },
      listBuh: async ({ id }) => [{ id }],
      addCentralAuditEvent: async () => {},
    }),
  });
  const duplicate = { status: 409, code: 'DUPLICATE_BUH_HEAD', message: 'The selected employee is already the head of another BUH.' };

  await assert.rejects(service.createBuh({ buhCode: 'SYN-NEW', headEmployeeId: 20, status: 'Active' }), duplicate);
  await assert.rejects(service.updateBuh(2, { buhCode: 'SYN-2', headEmployeeId: 20, status: 'Active' }), duplicate);
  assert.deepEqual(writes, []);

  // The BUH that already has this head can still be saved, and other heads remain available.
  await service.updateBuh(1, { buhCode: 'SYN-1', buhName: 'Renamed', headEmployeeId: 20, status: 'Active' });
  await service.createBuh({ buhCode: 'SYN-NEW', headEmployeeId: 21, status: 'Active' });
  assert.deepEqual(lookups, [[20, null], [20, 2], [21, null]]);
  assert.deepEqual(writes.map(([kind]) => kind), ['update', 'insert']);
});

test('Organization mutations preserve code-protection options when rereading their saved records', async () => {
  const options = { hideEmployeeBuhCodes: true, hideEmployeeCode: true };
  const reads = [];
  const read = async filters => { reads.push(filters); return [{ id: 1 }]; };
  const service = createOrganizationService({
    transaction: work => work({
      findBuh: async () => ({ head_employee_id: null, status: 'Active' }),
      findDivision: async () => ({ buh_id: 1, division_name: 'Synthetic Division' }),
      findDepartment: async () => ({ division_id: 1 }),
      findEmployee: async () => ({ department_id: 1 }),
      insertBuh: async () => 1, updateBuh: async () => 1,
      insertDepartment: async () => 1, updateDepartment: async () => 1,
      listBuh: read, listDivisions: read, listDepartments: read, listEmployees: read,
    }),
  });
  await service.createBuh({ buhCode: 'SYNTHETIC', headEmployeeId: null }, options);
  await service.updateBuh(1, { buhCode: 'SYNTHETIC', headEmployeeId: null }, options);
  await service.updateDivision(1, 1, undefined, options);
  await service.createDepartment({ departmentName: 'Synthetic', divisionId: 1 }, options);
  await service.updateDepartment(1, { departmentName: 'Synthetic', divisionId: 1 }, options);
  await service.updateEmployee(1, 1, options);
  assert.equal(reads.length, 6);
  assert.ok(reads.every(filters => filters.id === 1 && filters.hideEmployeeCode && filters.hideEmployeeBuhCodes));
});

test('Cost Center master uses organization permissions, validates changes, and supports filtered paging', async t => {
  const calls = [];
  const result = {
    items: [{ id: 12, costCenterCode: 'CC-12', costCenterName: 'Synthetic Center', status: 'active' }],
    summary: { total: 2, active: 1, inactive: 1 },
    pagination: { page: 1, pageSize: 5, total: 1, totalPages: 1 },
  };
  const { request, grant } = await api(t, {
    async listCostCenters(filters) { calls.push(['list', filters]); return result; },
    async getCostCenter(id, options) {
      calls.push(['get', id, options]);
      return { ...result.items[0], departmentLocked: true, subscriptions: [{ id: 42, subscriptionName: 'Synthetic subscription' }] };
    },
    async createCostCenter(data) { calls.push(['create', data]); return { id: 12, ...data }; },
    async updateCostCenter(id, data) { calls.push(['edit', id, data]); return { id, ...data }; },
    async updateCostCenterStatus(id, status) { calls.push(['status', id, status]); return { id, status }; },
  }, { employeeCodePasswordsEnabled: true });
  const permitted = ['employees.view', 'users.manage'];
  const admin = grant('admin', permitted);
  const reader = grant('admin', ['employees.view']);
  const manager = grant('it_manager', ['subscriptions.view', 'users.manage']);
  const business = grant('business_user', permitted);
  const preview = grant('admin', permitted, false, true);
  const path = '/org/cost-centers';
  const statusPath = path + '/12/status';
  const valid = { costCenterCode: ' CC-12 ', costCenterName: ' Synthetic  Center ',
    buhId: 3, divisionId: 4, departmentId: 5, status: 'active' };
  const normalized = { ...valid, costCenterCode: 'CC-12', costCenterName: 'Synthetic Center' };
  const post = { method: 'POST', body: valid, csrf: true };

  const preflight = await request(statusPath, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /\bPATCH\b/);
  await expectedError(await request(path), 401, 'UNAUTHENTICATED');
  for (const token of [manager, business]) {
    await expectedError(await request(path, { token }), 403, 'FORBIDDEN');
    await expectedError(await request(path, { ...post, token }), 403, 'FORBIDDEN');
  }
  await expectedError(await request(path, { ...post, token: preview }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
  await expectedError(await request(path, { ...post, token: reader }), 403, 'FORBIDDEN');
  await expectedError(await request(path, { ...post, token: admin, csrf: false }), 403, 'CSRF_REJECTED');
  await expectedError(await request(path + '?pageSize=101', { token: admin }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request(path + '?status=unknown', { token: admin }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request(path, { ...post, token: admin, body: { ...valid, departmentId: null } }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request(statusPath, { method: 'PATCH', token: admin, csrf: true, body: { status: 'removed' } }), 400, 'INVALID_ORGANIZATION_INPUT');
  await expectedError(await request(statusPath, { method: 'PATCH', token: admin, body: { status: 'inactive' } }), 403, 'CSRF_REJECTED');
  assert.deepEqual(calls, []);

  const query = '?q=Suite%25&status=active&buhId=3&divisionId=4&departmentId=5&page=1&pageSize=5';
  assert.deepEqual(await (await request(path + query, { token: reader })).json(),
    { ...result, actions: { view: true, edit: false } });
  const item = await (await request(path + '/12', { token: admin })).json();
  assert.deepEqual(item.actions, { view: true, edit: true });
  assert.equal(item.item.departmentLocked, true);
  assert.equal(item.item.subscriptions[0].id, 42);
  const created = await request(path, { ...post, token: admin });
  assert.equal(created.status, 201);
  const edit = await request(path + '/12', { ...post, method: 'PUT', token: admin });
  assert.equal(edit.status, 200);
  const deactivated = await request(statusPath, { method: 'PATCH', token: admin, csrf: true, body: { status: 'inactive' } });
  assert.deepEqual(await deactivated.json(), { item: { id: 12, status: 'inactive' } });
  const activated = await request(statusPath, { method: 'PATCH', token: admin, csrf: true, body: { status: 'active' } });
  assert.deepEqual(await activated.json(), { item: { id: 12, status: 'active' } });
  const protectedOptions = { hideEmployeeBuhCodes: true, hideEmployeeCode: true };
  assert.deepEqual(calls, [
    ['list', { q: 'Suite%', buhId: 3, divisionId: 4, departmentId: 5, status: 'active', page: 1, pageSize: 5, ...protectedOptions }],
    ['get', 12, protectedOptions], ['create', normalized], ['edit', 12, normalized],
    ['status', 12, 'inactive'], ['status', 12, 'active'],
  ]);
});
