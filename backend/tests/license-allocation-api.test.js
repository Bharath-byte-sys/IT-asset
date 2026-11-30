'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { createApiRoutes } = require('../src/api/index.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createLicenseAllocationRepository } = require('../src/modules/licenses/license-allocation.repository.js');
const { createLicenseAllocationService } = require('../src/modules/licenses/license-allocation.service.js');

const origin = 'http://127.0.0.1:5173';
const path = '/licenses/allocations';
const item = {
  id: 17, subscriptionName: 'Fixture Subscription', vendorName: 'Fixture Vendor',
  productName: 'Fixture Product', licenseTypeName: 'Fixture Type',
  employeeId: 29, employeeName: 'Fixture Employee', emailAddress: 'fixture@example.test',
  buhName: 'BUH 4', divisionName: 'Fixture Division', departmentName: 'Fixture Department',
  allocatedAt: '2026-11-25T00:00:00.000Z', revokedAt: null, status: 'allocated', allocatedBy: 'Fixture Operator',
};
const historyEntry = {
  id: 42, eventType: 'allocated', actorName: 'Fixture Operator',
  occurredAt: item.allocatedAt, remarks: null,
};
const detail = { ...item, effectiveDate: '2026-11-25', expiryDate: null, history: [historyEntry] };
const type = { id: 3, name: 'Fixture Type' };
const summary = {
  activePools: 1, totalPurchased: 5, totalAllocated: 2, totalAvailable: 3,
  utilizationPercentage: 40, unallocatedPercentage: 60, totalAssigned: 1, totalPending: 1,
};

async function fixture(t, poolId) {
  const roles = ['admin', 'it_manager', 'business_user'];
  const accounts = roles.map((role, index) => ({
    token: newAuthToken(),
    user: { id: String(index + 1), role },
  }));
  const permissions = new Map([
    ['admin', new Set(['dashboard.admin.view'])],
    ['it_manager', new Set(['licenses.view'])],
    ['business_user', new Set(['licenses.view', 'licenses.allocate', 'licenses.revoke', 'settings.manage'])],
  ]);
  const auth = {
    enabled: true,
    origin,
    secureCookies: false,
    service: {
      async getSession(token) {
        const account = accounts.find(account => account.token === token);
        return account && { user: account.user, passwordChangeRequired: false, developmentEmployeeCodeLogin: false };
      },
    },
  };
  const controls = { reads: 0, schemaAvailable: true, changes: [], setupReads: [], lookups: [] };
  function read() {
    controls.reads++;
    if (!controls.schemaAvailable) throw Object.assign(new Error('Missing fixture table.'), { code: 'ER_NO_SUCH_TABLE' });
  }
  const service = createLicenseAllocationService({
    async list(filters) {
      read();
      assert.deepEqual(filters, {
        q: 'Fixture', status: 'allocated', licenseTypeId: 3, page: 2, pageSize: 10,
        ...(poolId !== undefined && { poolId }),
      });
      return { items: [item], total: 11, page: 2, pageSize: 10, summary, licenseTypes: [type] };
    },
    async get(id) {
      read();
      return id === item.id ? detail : undefined;
    },
    async allocate(input) {
      controls.changes.push({ action: 'allocate', input });
      return detail;
    },
    async revoke(input) {
      controls.changes.push({ action: 'revoke', input });
      return { ...detail, status: 'revoked' };
    },
    async reassign(input) {
      controls.changes.push({ action: 'reassign', input });
      return { ...detail, id: 18 };
    },
  });
  const setup = {
    async list({ canCreate }) {
      controls.setupReads.push(canCreate);
      return { types: [type], pools: [], subscriptions: [], actions: { create: canCreate } };
    },
    async poolPage(criteria, grants) {
      controls.poolPage = { criteria, grants };
      return { pools: [item], pagination: { page: criteria.page, pageSize: criteria.pageSize, total: 51 }, summary };
    },
    async poolOptions(criteria) {
      controls.poolOptions = criteria;
      return { items: [type], pagination: { page: criteria.page, hasNext: false } };
    },
    async subscriptionOptions(criteria) {
      controls.subscriptionOptions = criteria;
      return { items: [type], pagination: { page: criteria.page, hasNext: false } };
    },
    async listTypes() {
      return [type];
    },
    async createType(body, actorId, audit) {
      controls.changes.push({ action: 'createType', input: body, actorId, audit });
      return type;
    },
    async updateType(id, input, actorId, audit) {
      controls.changes.push({ action: 'updateType', id, input, actorId, audit });
      return { ...type, ...input };
    },
    async createPool(body, actorId, audit) {
      controls.changes.push({ action: 'createPool', input: body, actorId, audit });
      return { id: 9 };
    },
    async lookups(query) {
      controls.lookups.push({ ...query });
      return [{ id: 29, name: 'Fixture Employee' }];
    },
    async reviseCapacity(id, body, actorId, audit) {
      controls.changes.push({ action: 'reviseCapacity', id, body, actorId, audit });
      return { id: Number(id) };
    },
  };
  const exit = {
    async list(query) {
      return { items: [], total: 0, page: Number(query.page ?? 1), pageSize: 15,
        summary: { employeesAwaitingDeallocation: 0, outstandingLicenses: 0, assignedLicenses: 0, pendingReservations: 0 } };
    },
    async markExited(id, body, actorId) {
      controls.changes.push({ action: 'markExited', id, body, actorId });
      return { employeeId: Number(id), exitDate: body.exitDate, flaggedAllocations: 2 };
    },
    async revokeAll(id, body, actorId) {
      controls.changes.push({ action: 'revokeAll', id, body, actorId });
      return { reclaimedCount: 2 };
    },
  };
  const employeeDirectory = {
    items: [{ id: 29, exitDate: null }],
    summary: { total: 1, active: 1, inactive: 0, exited: 0 },
    pagination: { page: 1, pageSize: 1, total: 1, totalPages: 1 },
  };
  const directory = { async listEmployees() { return employeeDirectory; } };

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createApiRoutes(auth, async (_id, role, requested) =>
    requested.filter(code => permissions.get(role)?.has(code)),
  directory, undefined, undefined, undefined, undefined, service, setup, exit));
  app.use((_request, response) => response.sendStatus(404));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  function request(endpoint, role, { method = 'GET', body, csrf, requestOrigin = origin } = {}) {
    const token = accounts.find(account => account.user.role === role)?.token;
    const cookies = [token && 'iam_session=' + token, csrf?.cookie].filter(Boolean).join('; ');
    const headers = { Origin: requestOrigin };
    if (cookies) headers.Cookie = cookies;
    if (csrf) headers['X-CSRF-Token'] = csrf.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(url + endpoint, { method, headers, body: JSON.stringify(body) });
  }
  async function issueCsrf() {
    const response = await request('/auth/csrf');
    assert.equal(response.status, 200);
    const { csrfToken } = await response.json();
    return { token: csrfToken, cookie: response.headers.get('set-cookie').split(';')[0] };
  }
  return { controls, permissions, request, issueCsrf };
}

async function expectError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal((await response.json()).error.code, code);
}

const list = path + '?q=Fixture&status=allocated&licenseTypeId=3&page=2&pageSize=10';

test('allocation lists and details require the license read grant for Admin and Manager', async t => {
  const { controls, permissions, request } = await fixture(t);
  for (const [role, status] of [['admin', 403], ['business_user', 403], [undefined, 401]]) {
    assert.equal((await request(list, role)).status, status);
    assert.equal((await request(path + '/17', role)).status, status);
  }
  assert.equal(controls.reads, 0);
  permissions.get('admin').add('licenses.view');
  for (const role of ['admin', 'it_manager']) {
    const response = await request(list, role);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      items: [item], total: 11, page: 2, pageSize: 10, summary,
      filterOptions: { licenseTypes: [type], statuses: ['pending', 'allocated', 'revoked', 'expired'] },
      actions: { allocate: false, revoke: false, reassign: false },
    });
    assert.deepEqual(await (await request(path + '/17', role)).json(), { item: detail });
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      assert.equal((await request(path, role, { method })).status, 404);
      assert.equal((await request(path + '/17', role, { method })).status, 404);
    }
    assert.equal((await request(path + '/17', role, { method: 'POST' })).status, 404);
  }
  assert.equal(controls.reads, 4);
});

test('the related pool allocation page requires a permitted role and validates pool IDs', async t => {
  const { controls, permissions, request } = await fixture(t, 9);
  const endpoint = list + '&poolId=9';
  await expectError(await request(endpoint, undefined), 401, 'UNAUTHENTICATED');
  await expectError(await request(endpoint, 'business_user'), 403, 'FORBIDDEN');
  await expectError(await request(endpoint, 'admin'), 403, 'FORBIDDEN');
  for (const poolId of ['0', '4294967296', '9&poolId=10']) {
    await expectError(await request(list + '&poolId=' + poolId, 'it_manager'), 400, 'INVALID_LICENSE_ALLOCATION_FILTER');
  }
  assert.equal(controls.reads, 0);
  permissions.get('admin').add('licenses.view');
  for (const role of ['admin', 'it_manager']) {
    const response = await request(endpoint, role);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).items, [item]);
  }
  assert.equal(controls.reads, 2);
});

test('allocation actions require their current grants and CSRF, with both grants required for reassignment', async t => {
  const { controls, permissions, request, issueCsrf } = await fixture(t);
  const csrf = await issueCsrf();
  const manager = 'it_manager';
  const grants = permissions.get(manager);
  const allocate = { poolId: 4, employeeId: 29, allocationDate: '2026-11-26', effectiveDate: '2026-11-26',
    expiryDate: null, notes: null, reason: 'Fixture assignment' };
  const revoke = { revocationDate: '2026-11-26', reason: 'Fixture release' };
  const reassign = { employeeId: 30, effectiveDate: '2026-11-26', notes: null, reason: 'Fixture transfer' };
  const lookupPath = path + '/lookups?kind=employees&q=Fixture';
  const writes = [[path, allocate], [path + '/17/revoke', revoke], [path + '/17/reassign', reassign]];
  const post = (endpoint, body, token = csrf, role = manager) => request(endpoint, role, { method: 'POST', csrf: token, body });

  for (const [endpoint, body] of writes) {
    await expectError(await request(endpoint, undefined, { method: 'POST', csrf, body }), 401, 'UNAUTHENTICATED');
    await expectError(await post(endpoint, body, csrf, 'business_user'), 403, 'FORBIDDEN');
    await expectError(await post(endpoint, body), 403, 'FORBIDDEN');
  }
  await expectError(await request(lookupPath, 'business_user'), 403, 'FORBIDDEN');
  await expectError(await request(lookupPath, manager), 403, 'FORBIDDEN');
  assert.deepEqual(controls.changes, []);

  grants.add('licenses.allocate');
  let result = await (await request(list, manager)).json();
  assert.deepEqual(result.actions, { allocate: true, revoke: false, reassign: false });
  await expectError(await post(path + '/17/reassign', reassign), 403, 'FORBIDDEN');
  await expectError(await post(path + '/17/revoke', revoke), 403, 'FORBIDDEN');
  await expectError(await post(path, allocate, null), 403, 'CSRF_REJECTED');
  await expectError(await post(path, allocate, { ...csrf, token: newAuthToken() }), 403, 'CSRF_REJECTED');
  assert.deepEqual(controls.changes, []);
  const lookup = await request(lookupPath, manager);
  assert.equal(lookup.status, 200);
  assert.deepEqual(await lookup.json(), { items: [{ id: 29, name: 'Fixture Employee' }] });
  assert.deepEqual(controls.lookups, [{ kind: 'employees', q: 'Fixture' }]);
  const allocated = await post(path, allocate);
  assert.equal(allocated.status, 201);
  assert.deepEqual(await allocated.json(), { item: detail });

  grants.delete('licenses.allocate');
  grants.add('licenses.revoke');
  result = await (await request(list, manager)).json();
  assert.deepEqual(result.actions, { allocate: false, revoke: true, reassign: false });
  await expectError(await post(path + '/17/reassign', reassign), 403, 'FORBIDDEN');
  await expectError(await post(path + '/17/revoke', revoke, null), 403, 'CSRF_REJECTED');
  const revoked = await post(path + '/17/revoke', revoke);
  assert.equal(revoked.status, 200);
  assert.equal((await revoked.json()).item.status, 'revoked');

  grants.add('licenses.allocate');
  result = await (await request(list, manager)).json();
  assert.deepEqual(result.actions, { allocate: true, revoke: true, reassign: true });
  await expectError(await post(path + '/17/reassign', reassign, null), 403, 'CSRF_REJECTED');
  const reassigned = await post(path + '/17/reassign', reassign);
  assert.equal(reassigned.status, 201);
  assert.equal((await reassigned.json()).item.id, 18);

  grants.delete('licenses.view');
  await expectError(await request(list, manager), 403, 'FORBIDDEN');
  await expectError(await request(lookupPath, manager), 403, 'FORBIDDEN');
  for (const [endpoint, body] of writes) await expectError(await post(endpoint, body), 403, 'FORBIDDEN');
  assert.deepEqual(controls.changes, [
    { action: 'allocate', input: { ...allocate, actorUserId: 2 } },
    { action: 'revoke', input: { ...revoke, id: 17, actorUserId: 2 } },
    { action: 'reassign', input: { ...reassign, id: 17, actorUserId: 2 } },
  ]);
});

test('license setup requires Admin view access and settings permission, with CSRF on both writes', async t => {
  const { controls, permissions, request, issueCsrf } = await fixture(t);
  const csrf = await issueCsrf();
  const admin = permissions.get('admin');
  const manager = permissions.get('it_manager');
  const writes = [
    ['/licenses/types', { code: 'FIXTURE', name: 'Fixture Type', isExclusive: false }, type],
    ['/licenses/pools', { subscriptionId: 4, licenseTypeId: 3, purchasedQuantity: 2, verified: true }, { id: 9 }],
  ];
  const post = (endpoint, role, body, token = csrf, requestOrigin) =>
    request(endpoint, role, { method: 'POST', csrf: token, body, requestOrigin });

  admin.add('settings.manage');
  manager.add('settings.manage');
  for (const role of ['admin', 'it_manager', 'business_user']) {
    if (role === 'it_manager') {
      const setup = await request('/licenses/setup', role);
      assert.equal(setup.status, 200);
      assert.deepEqual((await setup.json()).actions, { create: false });
    } else {
      await expectError(await request('/licenses/setup', role), 403, 'FORBIDDEN');
    }
    for (const [endpoint, body] of writes) await expectError(await post(endpoint, role, body), 403, 'FORBIDDEN');
  }
  assert.deepEqual(controls.setupReads, [false]);
  admin.add('licenses.view');
  admin.delete('settings.manage');
  const readOnlySetup = await request('/licenses/setup', 'admin');
  assert.equal(readOnlySetup.status, 200);
  assert.deepEqual((await readOnlySetup.json()).actions, { create: false });
  for (const [endpoint, body] of writes) await expectError(await post(endpoint, 'admin', body), 403, 'FORBIDDEN');
  assert.deepEqual(controls.changes, []);

  admin.add('settings.manage');
  const editableSetup = await request('/licenses/setup', 'admin');
  assert.equal(editableSetup.status, 200);
  assert.deepEqual((await editableSetup.json()).actions, { create: true });
  for (const [endpoint, body, item] of writes) {
    await expectError(await post(endpoint, 'admin', body, null), 403, 'CSRF_REJECTED');
    await expectError(await post(endpoint, 'admin', body, csrf, 'http://untrusted.example.test'), 403, 'ORIGIN_REJECTED');
    const saved = await post(endpoint, 'admin', body);
    assert.equal(saved.status, 201);
    assert.deepEqual(await saved.json(), { item });
  }
  assert.deepEqual(controls.setupReads, [false, false, true]);
  assert.deepEqual(controls.changes, [
    { action: 'createType', input: writes[0][1], actorId: '1', audit: { ipAddress: '127.0.0.1' } },
    { action: 'createPool', input: writes[1][1], actorId: '1', audit: { ipAddress: '127.0.0.1' } },
  ]);
});

test('license type edits require a signed-in Admin with read/setup grants and CSRF', async t => {
  const { controls, permissions, request, issueCsrf } = await fixture(t);
  const csrf = await issueCsrf();
  const admin = permissions.get('admin');
  const manager = permissions.get('it_manager');
  const input = { name: 'Updated Fixture Type', description: null, status: 'inactive' };
  const edit = (role, validCsrf = csrf) => request('/licenses/types/3', role,
    { method: 'PATCH', body: input, csrf: validCsrf });

  await expectError(await edit(), 401, 'UNAUTHENTICATED');
  await expectError(await edit('admin'), 403, 'FORBIDDEN');
  admin.add('licenses.view');
  await expectError(await edit('admin'), 403, 'FORBIDDEN');
  manager.add('settings.manage');
  await expectError(await edit('it_manager'), 403, 'FORBIDDEN');
  await expectError(await edit('business_user'), 403, 'FORBIDDEN');
  admin.add('settings.manage');
  await expectError(await edit('admin', null), 403, 'CSRF_REJECTED');
  assert.deepEqual(controls.changes, []);

  const saved = await edit('admin');
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { item: { ...type, ...input } });
  assert.deepEqual(controls.changes, [
    { action: 'updateType', id: '3', input, actorId: '1', audit: { ipAddress: '127.0.0.1' } },
  ]);
});

test('License Pools validates bounded register queries and protects setup candidates with existing grants', async t => {
  const { controls, permissions, request } = await fixture(t);
  const endpoint = '/licenses/pools';
  const paged = endpoint + '?page=2&pageSize=25&q=Fixture&sort=assigned&direction=desc&vendorId=9'
    + '&productId=7&subscriptionId=19&licenseTypeId=3&subscriptionStatus=active&poolStatus=inactive&scopeVendorId=9';
  await expectError(await request(paged), 401, 'UNAUTHENTICATED');
  await expectError(await request(paged, 'business_user'), 403, 'FORBIDDEN');
  await expectError(await request(paged, 'admin'), 403, 'FORBIDDEN');
  const manager = await request(paged, 'it_manager');
  assert.equal(manager.status, 200);
  assert.equal((await manager.json()).pagination.total, 51);
  assert.deepEqual(controls.poolPage, { criteria: {
    page: 2, pageSize: 25, q: 'Fixture', sort: 'assigned', direction: 'desc', vendorId: 9,
    productId: 7, subscriptionId: 19, licenseTypeId: 3, subscriptionStatus: 'active', poolStatus: 'inactive',
    eligibility: undefined, scope: { vendorId: 9 }, scopeOperational: false,
  }, grants: { canCreate: false, canRevise: false } });
  for (const invalid of ['?page=0', '?pageSize=101', '?sort=other', '?page=1&direction=up',
    '?page=1&licenseTypeId=4294967296', '?page=1&eligibility=unknown', '?page=1&poolStatus=draft']) {
    await expectError(await request(endpoint + invalid, 'it_manager'), 400, 'INVALID_LICENSE_POOL_QUERY');
  }
  permissions.get('admin').add('licenses.view');
  permissions.get('admin').add('settings.manage');
  assert.equal((await request(paged, 'admin')).status, 200);
  assert.deepEqual(controls.poolPage.grants, { canCreate: true, canRevise: true });
  const filters = await request(endpoint + '/filter-options?kind=vendors&q=Fixture&page=2', 'it_manager');
  assert.deepEqual(await filters.json(), { items: [type], pagination: { page: 2, hasNext: false } });
  assert.equal(controls.poolOptions.kind, 'vendors');
  await expectError(await request(endpoint + '/filter-options?kind=other', 'admin'), 400, 'INVALID_LICENSE_POOL_QUERY');
  await expectError(await request(endpoint + '/subscription-options', 'it_manager'), 403, 'FORBIDDEN');
  const choices = await request(endpoint + '/subscription-options?q=Fixture', 'admin');
  assert.equal(choices.status, 200);
  assert.deepEqual(controls.subscriptionOptions, { q: 'Fixture', page: 1 });
  assert.deepEqual(await (await request('/licenses/types', 'it_manager')).json(), { items: [type] });
});

test('Exit Queue honors license roles, only Admin records employee exits, and revocation requires CSRF', async t => {
  const { controls, permissions, request, issueCsrf } = await fixture(t);
  const csrf = await issueCsrf();
  const queue = '/licenses/exit-queue';
  const mark = '/employees/29/exit';
  const bulk = queue + '/29/revoke-all';
  const markBody = { exitDate: '2026-11-26', remarks: 'Fixture exit' };
  const revokeBody = { revocationDate: '2026-11-26', reason: 'Employee exit' };
  const post = (endpoint, role, body, token = csrf) => request(endpoint, role, { method: 'POST', csrf: token, body });
  await expectError(await request(queue + '?page=2'), 401, 'UNAUTHENTICATED');
  await expectError(await request(queue, 'business_user'), 403, 'FORBIDDEN');
  await expectError(await post(bulk, 'business_user', revokeBody), 403, 'FORBIDDEN');
  await expectError(await post(bulk, 'it_manager', revokeBody), 403, 'FORBIDDEN');
  await expectError(await post(mark, 'admin', markBody), 403, 'FORBIDDEN');

  const adminGrants = permissions.get('admin');
  adminGrants.add('licenses.view').add('employees.view').add('users.manage');
  const managerGrants = permissions.get('it_manager');
  managerGrants.add('licenses.revoke').add('users.manage');
  await expectError(await post(mark, 'it_manager', markBody), 403, 'FORBIDDEN');
  await expectError(await post(mark, 'business_user', markBody), 403, 'FORBIDDEN');
  await expectError(await post(mark, 'admin', markBody, null), 403, 'CSRF_REJECTED');
  await expectError(await post(bulk, 'it_manager', revokeBody, null), 403, 'CSRF_REJECTED');
  assert.deepEqual(controls.changes, []);

  for (const [role, revoke] of [['admin', false], ['it_manager', true]]) {
    const page = await request(queue + '?page=2', role);
    assert.equal(page.status, 200);
    assert.deepEqual(await page.json(), { items: [], total: 0, page: 2, pageSize: 15,
      summary: { employeesAwaitingDeallocation: 0, outstandingLicenses: 0, assignedLicenses: 0, pendingReservations: 0 },
      actions: { revoke } });
  }
  const directory = await request('/employees', 'admin');
  const employeeList = await directory.json();
  assert.deepEqual(employeeList.items, [{ id: 29, exitDate: null }]);
  assert.deepEqual(employeeList.actions, {
    add: true, edit: true, markExited: true, transfer: true,
    deactivate: true, activate: true, import: true, viewOrganizationHistory: true,
  });
  const marked = await post(mark, 'admin', markBody);
  assert.equal(marked.status, 200);
  assert.deepEqual(await marked.json(), { item: { employeeId: 29, exitDate: markBody.exitDate, flaggedAllocations: 2 } });
  const reclaimed = await post(bulk, 'it_manager', revokeBody);
  assert.equal(reclaimed.status, 200);
  assert.deepEqual(await reclaimed.json(), { reclaimedCount: 2 });
  assert.deepEqual(controls.changes, [
    { action: 'markExited', id: '29', body: markBody, actorId: '1' },
    { action: 'revokeAll', id: '29', body: revokeBody, actorId: '2' },
  ]);
});

test('capacity revisions require the Manager revision permissions or Admin setup permissions and CSRF', async t => {
  const { controls, permissions, request, issueCsrf } = await fixture(t);
  const csrf = await issueCsrf();
  const endpoint = '/licenses/pools/17/revise-capacity';
  const body = { purchasedQuantity: 5, reason: 'Fixture revision' };
  const post = (role, token = csrf) => request(endpoint, role, { method: 'POST', csrf: token, body });
  await expectError(await post('it_manager'), 403, 'FORBIDDEN');
  await expectError(await post('business_user'), 403, 'FORBIDDEN');
  const manager = permissions.get('it_manager');
  manager.add('subscriptions.view');
  await expectError(await post('it_manager'), 403, 'FORBIDDEN');
  manager.add('subscriptions.update');
  await expectError(await post('it_manager', null), 403, 'CSRF_REJECTED');

  const admin = permissions.get('admin');
  admin.add('licenses.view');
  await expectError(await post('admin'), 403, 'FORBIDDEN');
  admin.add('settings.manage');
  await expectError(await post('admin', null), 403, 'CSRF_REJECTED');
  assert.deepEqual(controls.changes, []);
  for (const role of ['it_manager', 'admin']) {
    const saved = await post(role);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { item: { id: 17 } });
  }
  assert.deepEqual(controls.changes.map(change => change.actorId), ['2', '1']);
  assert.deepEqual(controls.changes.map(change => change.audit), [
    { ipAddress: '127.0.0.1' }, { ipAddress: '127.0.0.1' },
  ]);
});

test('invalid filters cannot reach data, absent IDs are 404, and unavailable schema is explicit', async t => {
  const { controls, request } = await fixture(t);
  for (const query of ['status=draft', 'page=0', 'pageSize=101', 'licenseTypeId=2&licenseTypeId=3', 'buhId=2', 'q=%00']) {
    const response = await request(path + '?' + query, 'it_manager');
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_LICENSE_ALLOCATION_FILTER');
  }
  assert.equal((await request(path + '/4294967296', 'it_manager')).status, 400);
  assert.equal(controls.reads, 0);
  const missing = await request(path + '/18', 'it_manager');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'LICENSE_ALLOCATION_NOT_FOUND');
  controls.schemaAvailable = false;
  for (const endpoint of [path, path + '/17']) {
    const unavailable = await request(endpoint, 'it_manager');
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).error.code, 'LICENSE_ALLOCATIONS_UNAVAILABLE');
  }
});

test('allocation queries use stored organization snapshots and persisted seat counts', async t => {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const queryDb = table => compiler(table);
  queryDb.raw = (...args) => compiler.raw(...args);
  let inSnapshot = false;
  queryDb.transaction = async (callback, options) => {
    assert.deepEqual(options, { readOnly: true });
    inSnapshot = true;
    try {
      return await callback(queryDb);
    } finally {
      inSnapshot = false;
    }
  };
  const queries = [];
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings, method } = query.toSQL();
    queries.push({ sql, bindings, inSnapshot });
    if (sql.startsWith('select count(')) return { count: '13' };
    if (sql.includes('AS activePools')) return { activePools: '1', totalPurchased: '5', totalAllocated: '2', totalAssigned: '1' };
    if (sql.includes('from `license_types`')) return [type];
    if (sql.includes('from `license_allocation_history`')) {
      return [historyEntry];
    }
    if (method === 'first' && sql.includes('AS effectiveDate')) return { ...item, effectiveDate: detail.effectiveDate, expiryDate: null };
    return [item];
  } });

  const repository = createLicenseAllocationRepository(() => queryDb);
  assert.deepEqual(await repository.list({ q: 'A%_!', status: 'allocated', licenseTypeId: 3, page: 6, pageSize: 10 }), {
    items: [item], total: 13, page: 2, pageSize: 10, summary, licenseTypes: [type],
  });
  assert.deepEqual(await repository.get(17), detail);
  const [count, list, totals, types, detailQuery, history] = queries;
  assert.ok(queries.every(query => query.inSnapshot));
  assert.match(count.sql, /`a`\.`status` = \? and `pool`\.`license_type_id` = \? and \(/u);
  assert.equal(count.bindings[2], '%A!%!_!!%');
  assert.deepEqual(list.bindings.slice(-2), [10, 10]);
  assert.match(list.sql, /order by `a`\.`allocated_at` desc, `a`\.`id` desc/u);
  for (const { sql } of [list, detailQuery]) {
    assert.match(sql, /`pool`\.`subscription_id` = `a`\.`subscription_id`/u);
    assert.match(sql, /`a`\.`buh_name` as `buhName`/u);
    assert.match(sql, /`a`\.`division_name` as `divisionName`/u);
    assert.match(sql, /`a`\.`department_name` as `departmentName`/u);
    assert.doesNotMatch(sql, /employee_code|`e`\.`department_id`/u);
  }
  assert.equal(detailQuery.bindings[0], 17);
  assert.equal(history.bindings[0], 17);
  assert.match(history.sql, /`h`\.`license_allocation_id` = \?/u);
  assert.match(totals.sql, /sum\(pool\.purchased_quantity\)/iu);
  assert.match(totals.sql, /from `license_allocations` where `active_seat_number` is not null group by `license_pool_id`/u);
  assert.match(totals.sql, /inner join `subscriptions` as `s` on `s`\.`id` = `pool`\.`subscription_id`/u);
  assert.match(totals.sql, /inner join `license_types` as `lt` on `lt`\.`id` = `pool`\.`license_type_id`/u);
  assert.match(totals.sql, /where `pool`\.`status` = \? and `s`\.`status` = \? and `lt`\.`status` = \?/u);
  assert.deepEqual(totals.bindings, ['active', 'active', 'active', 1]);
  assert.ok(list.bindings.includes('DEMO-LICENSE-MS365'));
  assert.ok(!detailQuery.bindings.includes('DEMO-LICENSE-MS365'));
  assert.match(types.sql, /from `license_types` order by/u);

  queries.length = 0;
  await repository.list({ status: 'revoked', page: 1, pageSize: 10 });
  assert.ok(queries[0].bindings.includes('revoked'));
  assert.ok(!queries[0].bindings.includes('DEMO-LICENSE-MS365'));
  assert.deepEqual(queries[2].bindings, ['active', 'active', 'active', 1]);

  queries.length = 0;
  await repository.list({ poolId: 9, page: 1, pageSize: 10 });
  assert.match(queries[0].sql, /`a`\.`license_pool_id` = \?/u);
  assert.deepEqual(queries[0].bindings, [9, 1]);
  assert.match(queries[1].sql, /`a`\.`license_pool_id` = \?/u);
  assert.deepEqual(queries[1].bindings, [9, 10]);
});
