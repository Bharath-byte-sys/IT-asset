'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const knex = require('knex');
const express = require('express');
const { createApiRoutes } = require('../src/api/index.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');

const frontend = 'http://127.0.0.1:5173';
const permission = 'dashboard.admin.view';

async function api(t, repository, { employeeCodePasswordsEnabled = false, purchase } = {}) {
  const sessions = new Map();
  const permissions = new Map();
  function grant(role, grants = [permission], restrictions = {}) {
    const token = newAuthToken();
    const id = String(sessions.size + 1);
    sessions.set(token, { user: { id, role }, ...restrictions });
    permissions.set(id, grants);
    return token;
  }

  const auth = {
    enabled: true,
    origin: frontend,
    secureCookies: false,
    employeeCodePasswordsEnabled,
    service: { async getSession(token) { return sessions.get(token) ?? null; } },
  };
  const app = express();
  app.use(express.json());
  const loadPermissions = async id => permissions.get(id) ?? [];
  app.use('/api/v1', createApiRoutes(auth, loadPermissions, undefined, undefined, undefined,
    createSubscriptionService({ purchaseApprovalOptions: async () => ({ policy: null }), ...repository }, purchase)));
  app.use(errorHandler);
  const server = createServer(app);
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));

  function request(path, { token, method = 'GET', origin = frontend, csrf = false, body } = {}) {
    const headers = new Headers();
    if (origin) headers.set('Origin', origin);
    const cookies = token ? ['iam_session=' + token] : [];
    if (csrf) {
      const csrfToken = newAuthToken();
      headers.set('X-CSRF-Token', csrfToken);
      cookies.push('iam_csrf=' + csrfToken);
    }
    if (cookies.length) headers.set('Cookie', cookies.join('; '));
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + path, {
      headers, method, body: JSON.stringify(body),
    });
  }
  return { request, grant };
}

async function expectError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal((await response.json()).error.code, code);
}

test('subscription reads require a full authorized Admin or Manager session', async t => {
  let reads = 0;
  const read = async () => { reads++; return []; };
  const { request, grant } = await api(t, { list: read, catalog: read, get: read });
  const admin = grant('admin');
  const manager = grant('it_manager', [permission]);
  const businessUser = grant('business_user');
  const missingGrant = grant('admin', []);
  const temporary = grant('admin', [permission], { passwordChangeRequired: true });
  const preview = grant('admin', [permission], { developmentEmployeeCodeLogin: true });

  for (const path of ['/subscriptions', '/subscriptions/catalog', '/subscriptions/1']) {
    await expectError(await request(path), 401, 'UNAUTHENTICATED');
    await expectError(await request(path, { token: manager }), 403, 'FORBIDDEN');
    await expectError(await request(path, { token: businessUser }), 403, 'FORBIDDEN');
    await expectError(await request(path, { token: missingGrant }), 403, 'FORBIDDEN');
    await expectError(await request(path, { token: temporary }), 403, 'PASSWORD_CHANGE_REQUIRED');
    await expectError(await request(path, { token: preview }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
    await expectError(await request(path, { token: admin, origin: 'http://example.test' }), 403, 'ORIGIN_REJECTED');

    const preflight = await request(path, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), path.endsWith('/1') ? 'GET, PATCH, OPTIONS' : path.endsWith('/catalog') ? 'GET, OPTIONS' : 'GET, POST, OPTIONS');
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), frontend);
    for (const method of ['PUT', 'DELETE']) {
      assert.equal((await request(path, { token: admin, method })).status, 404);
    }
  }
  assert.equal(reads, 0);
});

test('regular register pages are validated and preserve dashboard scope and session authorization', async t => {
  const pagination = { page: 2, pageSize: 15, total: 16, totalPages: 2 };
  const calls = [];
  const { request, grant } = await api(t, {
    list: async () => [],
    listPage: async (page, options) => { calls.push({ page, options }); return { items: [], pagination }; },
  });
  const token = grant('it_manager', ['subscriptions.view']);
  const denied = grant('business_user', ['subscriptions.view']);
  const url = '/subscriptions?page=2&pageSize=15&q=Tagged%20record&sort=vendorName&direction=desc&status=archived&buhId=13';
  await expectError(await request(url, { token: denied }), 403, 'FORBIDDEN');
  for (const query of ['page=0', 'page=1&page=2', 'pageSize=101', 'sort=plan', 'direction=down', 'q=bad%0Dvalue',
    'minCost=1', 'minCost=2&maxCost=1&costCurrency=USD', 'renewalTo=2026-02-31', 'billingCycle=unsupported']) {
    await expectError(await request('/subscriptions?' + query, { token }), 400, 'INVALID_SUBSCRIPTION_REGISTER_QUERY');
  }
  const response = await request(url, { token });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { items: [], pagination, actions: { create: false, edit: false } });
  assert.deepEqual(calls.map(({ page, options }) => ({ page, filters: options.filters, archivedOnly: options.archivedOnly })), [{
    page: { q: 'Tagged record', page: 2, pageSize: 15, sort: 'vendorName', direction: 'desc' },
    filters: { buhId: 13, status: 'archived' }, archivedOnly: true,
  }]);
  assert.deepEqual(await (await request('/subscriptions', { token })).json(), { items: [], actions: { create: false, edit: false } });
  assert.equal(calls.length, 1);
});

test('subscription API preserves saved contract amounts and missing fields on list and detail reads', async t => {
  const draft = {
    id: 1, subscriptionName: 'Example draft', subscriptionReferenceId: null, vendorId: 2, vendorName: 'Example vendor',
    productId: 3, productName: 'Example product', billingCycle: 'monthly', cost: null, buhId: null, buhCode: null,
    buhHeadName: null, divisionId: 4, divisionName: 'Example division', departmentId: null, departmentName: null, status: 'draft',
  };
  const active = {
    ...draft, id: 2, subscriptionName: 'Example active', status: 'active',
    buhId: 7, buhHeadName: 'Example head', cost: { currency: 'INR', totalAmount: '0.00', monthlyEquivalent: '0.00' },
  };
  const items = [draft, active];
  const { request, grant } = await api(t, {
    async list(options) {
      assert.deepEqual(options, { hideEmployeeBuhCodes: true });
      return items;
    },
    async get(id, options) {
      assert.deepEqual(options, { hideEmployeeBuhCodes: true, nonDomainOnly: true });
      return items.find(item => item.id === id);
    },
  }, { employeeCodePasswordsEnabled: true });
  const token = grant('admin');

  for (const [path, body] of [['/subscriptions', { items }], ['/subscriptions/2', { item: active }]]) {
    const response = await request(path, { token });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.deepEqual(await response.json(), { ...body, actions: { create: false, edit: false } });
  }
  await expectError(await request('/subscriptions/3', { token }), 404, 'SUBSCRIPTION_NOT_FOUND');
  for (const invalid of ['0', '1x', '4294967296']) {
    await expectError(await request('/subscriptions/' + invalid, { token }), 400, 'INVALID_SUBSCRIPTION_ID');
  }
});

test('subscription reads expose Finance Terms and calendar renewal dates and keep source identifiers out of the register', async t => {
  const builder = knex({ client: 'mysql2' });
  t.after(() => builder.destroy());
  const base = { id: 1, subscriptionName: 'Example registration', status: 'draft', currency: null, renewalDate: null };
  const withRenewal = {
    ...base, id: 2, renewalDate: '2027-01-01',
    internalNotes: packDraftNotes({ scopeType: 'unassigned', sourceCost: null }, null, {
      expenseClassification: 'OPEX', recordType: 'website_tracking', workbookSource: { values: { 'Domain ID': 'test-domain.example' } },
    }),
  };
  const rows = [base, withRenewal];
  builder.client.runner = query => ({ async run() {
    const compiled = query.toSQL();
    if (compiled.sql.includes(' AS purchasedSeats')) return [];
    // Draft detail reads its purchase readiness evidence separately: no invoices, documents, requests or policy in this fixture.
    if (/from `(subscription_invoices|subscription_documents|approval_requests|app_settings)`/u.test(compiled.sql)) {
      return compiled.sql.includes('count(*)') ? { n: 0 } : undefined;
    }
    if (/^select `internal_notes` as `internalNotes` from `subscriptions`/u.test(compiled.sql)) return { internalNotes: null };
    assert.ok(compiled.sql.includes("DATE_FORMAT(t.renewal_date, '%Y-%m-%d') as renewalDate"));
    assert.match(compiled.sql, /TRIM\(t\.status\) = 'current'/u);
    if (compiled.method === 'first') return rows.find(row => row.id === compiled.bindings.find(Number.isInteger));
    return rows;
  } });
  const { request, grant } = await api(t, createSubscriptionRepository(() => builder));
  const token = grant('admin');
  const { items } = await (await request('/subscriptions', { token })).json();
  assert.deepEqual(items.map(item => [item.expenseClassification, item.renewalDate]), [[null, null], ['OPEX', '2027-01-01']]);
  assert.ok(items.every(item => !Object.hasOwn(item, 'sourceIdentifier') && !Object.hasOwn(item, 'internalNotes')
    && !Object.hasOwn(item, 'sourceRecordType')));
  const { item } = await (await request('/subscriptions/2', { token })).json();
  assert.equal(item.renewalDate, '2027-01-01');
  assert.equal(item.sourceIdentifier, 'test-domain.example');
  assert.equal(item.sourceRecordType, 'website_tracking');
  assert.equal(item.expenseClassification, 'OPEX');
  assert.equal(Object.hasOwn(item, 'internalNotes'), false);
  assert.equal(Object.hasOwn(item, 'workbookSource'), false);
});

test('non-domain subscription details use the same real seat counts as the register', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const rows = [2, 3, 4].map(id => ({ id, status: 'active', currency: null }));
  const seatQueries = [];
  db.client.runner = query => ({ async run() {
    const { sql, method, bindings } = query.toSQL();
    const ids = [...new Set(bindings.filter(Number.isInteger))];
    if (sql.includes(' AS purchasedSeats')) {
      seatQueries.push(ids);
      return ids.includes(2) ? [{ subscriptionId: 2, purchasedSeats: '10', allocatedSeats: '4', availableSeats: '5' }] : [];
    }
    if (sql.startsWith('select count(')) return { total: '2' };
    if (sql.startsWith('select `s`.`id` from')) return [{ id: 2 }, { id: 3 }];
    if (method === 'first') return rows.find(({ id }) => ids.includes(id));
    return rows.filter(({ id }) => ids.includes(id));
  } });
  const repository = createSubscriptionRepository(() => withTestTransaction(db));
  const { request, grant } = await api(t, repository);
  const token = grant('admin');
  async function read(path) {
    const response = await request(path, { token });
    assert.equal(response.status, 200);
    return response.json();
  }

  const counts = ({ purchasedSeats, allocatedSeats, availableSeats }) => [purchasedSeats, allocatedSeats, availableSeats];
  const { items } = await read('/subscriptions?page=1');
  assert.deepEqual(counts(items[0]), [10, 4, 5]);
  assert.deepEqual(counts((await read('/subscriptions/2')).item), counts(items[0]));
  for (const path of ['/subscriptions/3', '/subscriptions/domains/4']) {
    assert.deepEqual(counts((await read(path)).item), [undefined, undefined, undefined]);
  }
  assert.deepEqual(seatQueries, [[2, 3], [2], [3]]);
});

test('subscription listings and subscription or domain details provide workbook entries without private import metadata', async t => {
  const builder = knex({ client: 'mysql2' });
  t.after(() => builder.destroy());
  const grouped = {
    id: 9, subscriptionName: 'Example service review', status: 'draft', currency: null,
    internalNotes: packDraftNotes({ scopeType: 'unassigned', sourceCost: null }, 'private internal text', {
      sourceKey: 'GROUP-001', recordType: 'service_review', billingEvidence: 'private evidence',
      workbookSources: [{
        sourceKey: 'SRC-001', filename: 'private source filename', checksum: 'private hash', sheet: 'private sheet',
        values: {
          Domain: 'Example service', 'Domain ID': 'account@example.test', Renewal: 'Monthly', '3year': 123, '2year': null,
          'Yearly INR Amount': null, 'Monthly INR Amount': 0, 'Yearly USD Amount': null, 'Monthly usd': 27.72,
          Division: 'Example division', Department: 'Example department', 'Dep-Heads': 'Example head', 'Finance Terms': 'COS',
          'Not a workbook field': 'private note',
        },
      }, {
        sourceKey: 'SRC-002',
        values: { 'Domain ID': 'another-account@example.test', 'Yearly USD Amount': '120.00' },
      }],
    }),
  };
  builder.client.runner = query => ({
    async run() { return query.toSQL().method === 'first' ? grouped : [grouped]; },
  });
  const { request, grant } = await api(t, createSubscriptionRepository(() => builder));
  const token = grant('admin');

  for (const path of ['/subscriptions', '/subscriptions/9', '/subscriptions/domains/9']) {
    await expectError(await request(path), 401, 'UNAUTHENTICATED');
    const response = await request(path, { token });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const data = await response.json();
    const item = data.item ?? data.items[0];
    assert.deepEqual(item.sourceEntries, [{
      sourceKey: 'SRC-001', sourceService: 'Example service', identifier: 'account@example.test', billingCycle: 'Monthly',
      threeYear: 123, twoYear: null, yearlyInrAmount: null, monthlyInrAmount: 0, yearlyUsdAmount: null, monthlyUsdAmount: 27.72,
      division: 'Example division', department: 'Example department', sourceHead: 'Example head', financeTerms: 'COS', canCorrectEmail: true,
    }, {
      sourceKey: 'SRC-002', sourceService: null, identifier: 'another-account@example.test', billingCycle: null,
      threeYear: null, twoYear: null, yearlyInrAmount: null, monthlyInrAmount: null, yearlyUsdAmount: '120.00', monthlyUsdAmount: null,
      division: null, department: null, sourceHead: null, financeTerms: null, canCorrectEmail: true,
    }]);
    assert.equal(item.canCorrectSourceEntries, path.includes('/domains/') ? undefined : true);
    assert.equal(data.actions.editSourceEntries, undefined);
    assert.equal(item.cost, null);
    assert.doesNotMatch(JSON.stringify(item), /private|workbookSources|provenance/u);
  }
});

test('subscription API reports an unavailable schema without exposing database details', async t => {
  const { request, grant } = await api(t, {
    async list() {
      throw Object.assign(new Error('private database detail'), { code: 'ER_NO_SUCH_TABLE' });
    },
  });
  const response = await request('/subscriptions', { token: grant('admin') });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: { code: 'SUBSCRIPTION_SCHEMA_UNAVAILABLE', message: 'The subscription tables or links are unavailable.' },
  });
});

const validDraft = {
  subscriptionName: 'Fixture Subscription', vendorId: 2, productId: 3,
  billingCycle: 'monthly', scopeType: 'department', scopeId: 7,
  sourceCost: { currency: 'INR', monthlyAmount: '1000.00', equivalentCurrency: 'USD', equivalentAmount: '12.00' },
  revision: null,
};

test('draft mutations require an IT Admin write grant, full session, verified origin and CSRF', async t => {
  let writes = 0;
  const record = (value, { userId, ipAddress }) => {
    writes += 1;
    assert.equal(userId, '1');
    assert.equal(typeof ipAddress, 'string');
    assert.deepEqual(value, validDraft);
    return { id: 1, ...value, status: 'draft', cost: null };
  };
  const { request, grant } = await api(t, {
    createDraft: record,
    updateDraft(id, value, options) {
      assert.equal(id, 1);
      return record(value, options);
    },
    get: async () => ({ id: 2, status: 'active' }),
    list: async () => [],
  });
  const full = grant('admin', [permission, 'settings.manage']);
  const readOnly = grant('admin');
  const writeOnly = grant('admin', ['settings.manage']);
  const manager = grant('it_manager', [permission, 'settings.manage']);
  const preview = grant('admin', [permission, 'settings.manage'], { developmentEmployeeCodeLogin: true });

  for (const [method, path] of [['POST', '/subscriptions'], ['PATCH', '/subscriptions/1']]) {
    const send = (token, opts = {}) => request(path, { method, token, body: validDraft, ...opts });
    await expectError(await send(), 401, 'UNAUTHENTICATED');
    for (const token of [readOnly, writeOnly, manager]) {
      await expectError(await send(token, { csrf: true }), 403, 'FORBIDDEN');
    }
    await expectError(await send(preview, { csrf: true }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
    await expectError(await send(full, { csrf: true, origin: 'http://example.test' }), 403, 'ORIGIN_REJECTED');
    await expectError(await send(full, { csrf: true, origin: null }), 403, 'CSRF_REJECTED');
    await expectError(await send(full), 403, 'CSRF_REJECTED');
    const result = await send(full, { csrf: true });
    assert.equal(result.status, method === 'POST' ? 201 : 200);
    assert.deepEqual(await result.json(), { item: { id: 1, ...validDraft, status: 'draft', cost: null } });
  }
  assert.equal(writes, 2);
  assert.deepEqual(await (await request('/subscriptions', { token: full })).json(),
    { items: [], actions: { create: true, edit: true, editActive: true, preparePurchase: true } });
  assert.deepEqual(await (await request('/subscriptions/2', { token: full })).json(),
    { item: { id: 2, status: 'active' }, actions: { create: true, edit: true } });
});

test('Manager grants independently control create and edit for subscriptions and domains', async t => {
  const calls = [];
  const { request, grant } = await api(t, {
    list: async () => Array.from({ length: 17 }, (_, index) => ({ id: index + 1, status: 'draft' })),
    listDomains: async () => ({ items: Array.from({ length: 31 }, (_, index) => ({ id: index + 50, status: 'draft' })) }),
    domainCatalog: async () => ({ vendors: [], products: [] }),
    get: async id => ({ id, status: id === 2 ? 'active' : 'draft' }),
    createDraft(draft, options) {
      calls.push({ op: 'create', options });
      return { id: 3, ...draft, status: 'draft' };
    },
    updateDraft(id, draft, options) {
      calls.push({ op: 'edit', options });
      return { id, ...draft, status: 'draft' };
    },
  });
  const view = 'subscriptions.view';
  const create = 'subscriptions.create';
  const update = 'subscriptions.update';
  const full = grant('it_manager', [view, create, update]);
  const readOnly = grant('it_manager', [view]);
  const canCreate = grant('it_manager', [view, create]);
  const canEdit = grant('it_manager', [view, update]);
  const noView = grant('it_manager', [create, update]);
  const business = grant('business_user', [view, create, update]);

  for (const [path, count, domain] of [['/subscriptions', 17, false], ['/subscriptions/domains', 31, true]]) {
    await expectError(await request(path, { token: business }), 403, 'FORBIDDEN');
    for (const [token, flags] of [[full, { create: true, edit: true }], [readOnly, { create: false, edit: false }],
      [canCreate, { create: true, edit: false }], [canEdit, { create: false, edit: true }]]) {
      const listing = await request(path, { token });
      assert.equal(listing.status, 200);
      assert.deepEqual((await listing.json()).actions, { ...flags, ...(flags.edit && { editActive: true, preparePurchase: true }) });
    }
    const result = await (await request(path, { token: full })).json();
    assert.equal(result.items.length, count);
    const active = await (await request(path + '/2', { token: full })).json();
    assert.deepEqual(active.actions, { create: true, edit: true });

    for (const [endpoint, method, allowed, refused] of [[path, 'POST', canCreate, canEdit], [path + '/1', 'PATCH', canEdit, canCreate]]) {
      const send = (token, options = {}) => request(endpoint, { token, method, body: validDraft, csrf: true, ...options });
      for (const token of [refused, business, noView, readOnly]) {
        await expectError(await send(token), 403, 'FORBIDDEN');
      }
      await expectError(await send(allowed, { csrf: false }), 403, 'CSRF_REJECTED');
      const saved = await send(allowed);
      assert.equal(saved.status, method === 'POST' ? 201 : 200);
      assert.equal((await saved.json()).item.status, 'draft');
      const { options } = calls.at(-1);
      assert.equal(domain ? options.domainOnly : options.nonDomainOnly, true);
    }
  }
  assert.equal(calls.length, 4);
});

test('Manager editor lookups require a write grant and validate cascading filters', async t => {
  const calls = [];
  const { request, grant } = await api(t, {
    lookups(kind, filters) {
      calls.push([kind, filters]);
      return [{ id: 7, fullName: 'Fixture Employee' }];
    },
  });
  const full = grant('it_manager', ['subscriptions.view', 'subscriptions.create']);
  const editor = grant('it_manager', ['subscriptions.view', 'subscriptions.update']);
  const readOnly = grant('it_manager', ['subscriptions.view']);
  const noView = grant('it_manager', ['subscriptions.update']);
  const denied = grant('business_user', ['subscriptions.view', 'subscriptions.create']);
  const path = '/subscriptions/lookups/';
  await expectError(await request(path + 'buhs'), 401, 'UNAUTHENTICATED');
  for (const token of [denied, noView, readOnly]) {
    await expectError(await request(path + 'buhs', { token }), 403, 'FORBIDDEN');
  }
  for (const suffix of ['buhs', 'divisions?buhId=1', 'departments?buhId=1&divisionId=2', 'employees?departmentId=3']) {
    const response = await request(path + suffix, { token: suffix.startsWith('employees') ? editor : full });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), { items: [{ id: 7, fullName: 'Fixture Employee' }] });
  }
  assert.deepEqual(calls, [['buhs', {}], ['divisions', { buhId: 1 }],
    ['departments', { buhId: 1, divisionId: 2 }], ['employees', { departmentId: 3 }]]);
  for (const suffix of ['employees', 'employees?departmentId=3&email=test', 'buhs?limit=500']) {
    await expectError(await request(path + suffix, { token: full }), 400, 'INVALID_SUBSCRIPTION_LOOKUP');
  }
  await expectError(await request(path + 'employees?departmentId=1&departmentId=2', { token: full }),
    400, 'INVALID_ORGANIZATION_INPUT');
  await expectError(await request(path + 'unknown', { token: full }), 404, 'SUBSCRIPTION_LOOKUP_NOT_FOUND');
  assert.equal((await request(path + 'employees?departmentId=3', { method: 'POST', token: full })).status, 404);
  assert.equal(calls.length, 4);
});

test('employee lookup selects only active names and IDs in the requested department', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  db.client.runner = query => ({ async run() {
    assert.deepEqual(query.toSQL().bindings, [3, true]);
    const { sql } = query.toSQL();
    assert.match(sql, /select .id., .full_name. as .fullName. from .employees. where .department_id. = \? and .is_active. = \?/u);
    assert.doesNotMatch(sql, /employee_code|email|password/u);
    return [{ id: 7, fullName: 'Fixture Employee' }];
  } });
  const repo = createSubscriptionRepository(() => db);
  assert.deepEqual(await repo.lookups('employees', { departmentId: 3 }), [{ id: 7, fullName: 'Fixture Employee' }]);
});

test('draft validation rejects state changes, invented provenance and malformed scope or source costs', async t => {
  let writes = 0;
  const { request, grant } = await api(t, {
    createDraft() {
      writes += 1;
    },
  });
  const token = grant('admin', [permission, 'settings.manage']);
  const invalid = [
    { ...validDraft, status: 'active' },
    { ...validDraft, provenance: { sourceKey: 'SRC-001' } },
    { ...validDraft, sourceCostAttribution: 'invalid' },
    { ...validDraft, subscriptionName: ' ' },
    { ...validDraft, productId: '3' },
    { ...validDraft, billingCycle: 'unknown' },
    { ...validDraft, scopeType: 'organization' },
    { ...validDraft, scopeId: null },
    { ...validDraft, costCenterId: '3' },
    { ...validDraft, costCenterId: 0 },
    { ...validDraft, scopeType: 'organization', scopeId: null, costCenterId: 1 },
    { ...validDraft, sourceCost: { currency: 'USD', monthlyAmount: '1.234' } },
    { ...validDraft, sourceCost: { currency: 'USD', monthlyAmount: '1.00', equivalentCurrency: 'USD', equivalentAmount: '1.00' } },
    { ...validDraft, sourceCost: { currency: 'USD', monthlyAmount: '1.00', equivalentCurrency: 'INR' } },
    { ...validDraft, revision: 'invalid' },
  ];
  for (const body of invalid) {
    const result = await request('/subscriptions', { method: 'POST', token, csrf: true, body });
    await expectError(result, 400, 'INVALID_SUBSCRIPTION_DRAFT');
  }
  assert.equal(writes, 0);
});

test('private draft import validates and keeps original money and attribution separate from editable notes', async () => {
  let batch;
  const service = createSubscriptionService({
    createImportedDrafts(entries) {
      batch = entries;
      return [];
    },
  });
  const entries = [{
    draft: validDraft,
    provenance: {
      sourceKey: 'SRC-003', sourceCostAttribution: 'Example Head', expenseClassification: 'COS',
      expectedDivisionId: 12, expectedVendorName: 'Example Vendor', expectedProductName: 'Example Product',
    },
  }];
  assert.throws(() => service.createImportedDrafts([...entries, ...entries]), { code: 'SUBSCRIPTION_DUPLICATE_SOURCE' });
  assert.deepEqual(await service.createImportedDrafts(entries), []);
  assert.deepEqual(batch[0].draft, validDraft);
  assert.equal(batch[0].expectedDivisionId, 12);
  const { packDraftNotes, readDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');
  const initial = packDraftNotes(validDraft, 'a legacy note', batch[0].provenance);
  const revised = packDraftNotes({ ...validDraft, sourceCost: null }, initial);
  assert.deepEqual(readDraftNotes(revised), {
    original: 'a legacy note',
    metadata: { organizationWide: false, sourceCost: null, provenance: batch[0].provenance },
  });
  assert.deepEqual(batch[0].provenance.originalSourceCost, validDraft.sourceCost);
});

test('domain reads use shared grants and pass validated filters and scope', async t => {
  const calls = [];
  const page = {
    items: [], pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 },
    summary: { total: 0, upcomingRenewals: 0, byVendor: [] },
  };
  const catalog = { vendors: [], products: [] };
  const { request, grant } = await api(t, {
    listDomains(filters, options) {
      calls.push({ filters, options });
      return page;
    },
    domainCatalog: async () => catalog,
    get(id, options) {
      assert.equal(id, 5);
      assert.deepEqual(options, { domainOnly: true, hideEmployeeBuhCodes: true });
      return { id, domainId: id, domainName: 'existing-domain.example', status: 'draft' };
    },
  }, { employeeCodePasswordsEnabled: true });
  const admin = grant('admin');
  const manager = grant('it_manager');
  const preview = grant('admin', [permission], { developmentEmployeeCodeLogin: true });
  for (const endpoint of ['/subscriptions/domains', '/subscriptions/domains/catalog', '/subscriptions/domains/5']) {
    await expectError(await request(endpoint), 401, 'UNAUTHENTICATED');
    await expectError(await request(endpoint, { token: manager }), 403, 'FORBIDDEN');
    await expectError(await request(endpoint, { token: preview }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
  }

  const response = await request('/subscriptions/domains?q=%20example%20&vendorId=6&billingCycle=yearly&status=draft&page=2&pageSize=10',
    { token: admin });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { ...page, actions: { create: false, edit: false } });
  assert.deepEqual(calls, [{
    filters: { q: 'example', vendorId: 6, billingCycle: 'yearly', status: 'draft', page: 2, pageSize: 10 },
    options: { domainOnly: true, hideEmployeeBuhCodes: true },
  }]);
  assert.deepEqual(await (await request('/subscriptions/domains/catalog', { token: admin })).json(), catalog);
  assert.deepEqual(await (await request('/subscriptions/domains/5', { token: admin })).json(), {
    item: { id: 5, domainId: 5, domainName: 'existing-domain.example', status: 'draft' },
    actions: { create: false, edit: false },
  });

  for (const invalid of ['vendorId=0', 'billingCycle=invalid', 'status=active&status=draft', 'page=-1',
    'pageSize=101', 'q=%0A', 'unexpected=value']) {
    await expectError(await request('/subscriptions/domains?' + invalid, { token: admin }), 400, 'INVALID_DOMAIN_FILTER');
  }
  assert.equal(calls.length, 1);
});

function withTestTransaction(builder, checkOptions = () => {}) {
  const database = (...args) => builder(...args);
  database.raw = (...args) => builder.raw(...args);
  database.transaction = async (operation, options) => {
    checkOptions(options);
    return operation(database);
  };
  return database;
}

test('domain repository paginates by linked category and counts only stored upcoming dates', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const database = withTestTransaction(db, options => {
    assert.deepEqual(options, { isolationLevel: 'repeatable read' });
  });
  let rowQuery = 0;
  let countQuery = 0;
  let summaryQuery = 0;
  const domainFilters = ['%used!%!_name!!%', 6, 'yearly', 'draft'];
  db.client.runner = query => ({ async run() {
    const { method, sql, bindings } = query.toSQL();
    assert.match(sql, /inner join .products. as .p. on .p.\..id. = .s.\..product_id. and .p.\..vendor_id. = .s.\..vendor_id./u);
    assert.match(sql, /inner join .product_categories. as .pc. on .pc.\..id. = .p.\..category_id./u);
    assert.match(sql, /TRIM\(t\.status\) = 'current'/u);
    assert.ok(bindings.includes('Domain Registration'));
    if (sql.includes('group by')) {
      summaryQuery++;
      assert.match(sql, /t\.renewal_date BETWEEN CURRENT_DATE AND DATE_ADD\(CURRENT_DATE, INTERVAL 30 DAY\)/u);
      assert.match(sql, /s\.status NOT IN \('cancelled', 'archived'\)/u);
      assert.ok(domainFilters.every(binding => !bindings.includes(binding)));
      return [
        { id: 6, name: 'Example vendor', count: '20', upcomingRenewals: '2' },
        { id: 3, name: 'Other vendor', count: '11', upcomingRenewals: '1' },
      ];
    }
    assert.match(sql, /LIKE \? ESCAPE '!'/u);
    assert.ok(domainFilters.every(binding => bindings.includes(binding)));
    if (method === 'first') {
      countQuery++;
      assert.ok(sql.includes('count('));
      return { total: '16' };
    }
    rowQuery++;
    assert.match(sql, /order by .s.\..subscription_name. asc, .s.\..id. asc limit \? offset \?$/u);
    assert.deepEqual(bindings.slice(-2), [15, 15]);
    return [{ id: 17, subscriptionName: 'saved-domain.example', status: 'draft', currency: null, renewalDate: null }];
  } });
  const repo = createSubscriptionRepository(() => database);
  const result = await repo.listDomains({ q: 'used%_name!', vendorId: 6, billingCycle: 'yearly', status: 'draft',
    page: 50, pageSize: 15 });
  assert.deepEqual([countQuery, rowQuery, summaryQuery], [1, 1, 1]);
  assert.deepEqual(result.pagination, { page: 2, pageSize: 15, total: 16, totalPages: 2 });
  assert.deepEqual(result.summary, {
    total: 31, upcomingRenewals: 3,
    byVendor: [{ id: 6, name: 'Example vendor', count: 20 }, { id: 3, name: 'Other vendor', count: 11 }],
  });
  assert.deepEqual(result.items.map(({ domainId, domainName, renewalDate }) => ({ domainId, domainName, renewalDate })),
    [{ domainId: 17, domainName: 'saved-domain.example', renewalDate: null }]);
});

test('scoped domain writes preserve CSRF protection and reject unlinked products and existing non-domains', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const database = withTestTransaction(db);
  let productChecks = 0;
  let recordChecks = 0;
  db.client.runner = query => ({ async run() {
    const { sql, bindings, method } = query.toSQL();
    assert.ok(['select', 'first'].includes(method), 'Non-domain records must never be written');
    if (sql.includes('from ' + db.ref('vendors').toSQL().sql)) return [{ id: 2, status: 'active' }];
    if (sql.includes('from ' + db.ref('products').toSQL().sql)) {
      productChecks++;
      assert.match(sql, /inner join .product_categories./u);
      assert.ok(bindings.includes('Domain Registration'));
      assert.deepEqual(bindings.filter(Number.isInteger).slice(0, 2).sort((left, right) => left - right), [2, 3]);
      return undefined;
    }
    if (!sql.includes('inner join')) return { vendor_id: 2 };
    recordChecks++;
    assert.match(sql, /inner join .product_categories./u);
    assert.ok(bindings.includes('Domain Registration'));
    return undefined;
  } });
  const { request, grant } = await api(t, createSubscriptionRepository(() => database));
  const readOnly = grant('admin');
  const full = grant('admin', [permission, 'settings.manage']);
  const write = (method, path, token, csrf) => request(path, { method, token, csrf, body: validDraft });
  for (const [method, path] of [['POST', '/subscriptions/domains'], ['PATCH', '/subscriptions/domains/1']]) {
    await expectError(await write(method, path, undefined, false), 401, 'UNAUTHENTICATED');
    await expectError(await write(method, path, readOnly, true), 403, 'FORBIDDEN');
    await expectError(await write(method, path, full, false), 403, 'CSRF_REJECTED');
  }
  await expectError(await request('/subscriptions/domains', { method: 'POST', token: full, csrf: true,
    body: { ...validDraft, costCenterId: 1 } }), 400, 'INVALID_SUBSCRIPTION_DRAFT');
  await expectError(await write('POST', '/subscriptions/domains', full, true), 400, 'INVALID_SUBSCRIPTION_PRODUCT');
  await expectError(await write('PATCH', '/subscriptions/domains/1', full, true), 404, 'SUBSCRIPTION_NOT_FOUND');
  assert.deepEqual([productChecks, recordChecks], [1, 1]);
});

test('subscription vendor choices include active vendors without products and preserve the domain filter', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const repository = createSubscriptionRepository(() => db);
  const newVendor = { id: 21, vendorName: 'New Vendor' };
  db.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    assert.match(sql, /from `vendors` as `v` where `v`\.`status` = \?/u);
    assert.equal(bindings[0], 'active');
    assert.ok(bindings.includes('%New Vendor%'));
    assert.ok(bindings.includes(26));
    if (bindings.includes('Domain Registration')) {
      assert.match(sql, /exists \(select .*from `products` as `p`/u);
      assert.match(sql, /`p`\.`vendor_id` = `v`\.`id`/u);
      return [];
    }
    assert.doesNotMatch(sql, /\bexists\b/u);
    return [newVendor];
  } });
  const { request, grant } = await api(t, repository);
  const token = grant('admin', [permission, 'settings.manage']);
  const suffix = '/catalog?kind=vendors&q=New%20Vendor';
  const regular = await request('/subscriptions' + suffix, { token });
  assert.equal(regular.status, 200);
  assert.equal(regular.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await regular.json(), { items: [newVendor], pagination: { page: 1, hasNext: false } });

  const domains = await request('/subscriptions/domains' + suffix, { token });
  assert.equal(domains.status, 200);
  assert.deepEqual(await domains.json(), { items: [], pagination: { page: 1, hasNext: false } });
});

test('Add derives an omitted vendor from the selected eligible product on either route', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const repository = createSubscriptionRepository(() => withTestTransaction(db));
  const catalogSelections = [];
  const auditOrder = [];
  let contract;
  db.client.runner = query => ({ async run() {
    const { sql, bindings, method } = query.toSQL();
    if (sql.includes('from `products` as `p`')) {
      assert.match(sql, /inner join .vendors./u);
      assert.equal(bindings.filter(value => value === 'active').length, 2);
      assert.ok(bindings.includes('Domain Registration'));
      if (method === 'first') {
        auditOrder.push('resolve');
        assert.ok(bindings.includes(3));
        return { vendor_id: 2 };
      }
      const filtered = sql.includes('`p`.`vendor_id` = ?');
      catalogSelections.push(filtered);
      assert.equal(sql.includes('`v`.`vendor_name` as `vendorName`'), !filtered);
      const items = [
        { id: 3, vendorId: 2, productName: 'Fixture Product', vendorName: 'First Vendor' },
        { id: 4, vendorId: 8, productName: 'Fixture Product', vendorName: 'Other Vendor' },
      ];
      return filtered ? [{ id: 3, vendorId: 2, productName: 'Fixture Product' }] : items;
    }
    if (sql.includes('from `vendors`')) {
      auditOrder.push('lock vendor');
      assert.match(sql, /for update$/u);
      return [{ id: bindings[0], status: 'active' }];
    }
    if (sql.includes('from `products`')) {
      auditOrder.push('check product');
      assert.match(sql, /(?:for share|lock in share mode)$/u);
      const ids = bindings.filter(Number.isInteger);
      assert.equal(ids[0], 3);
      return ids[1] === 2 ? { id: 3, status: 'active' } : undefined;
    }
    if (sql.includes('TRIM(`s`.`subscription_name`)')) return [];
    if (method === 'insert' && sql.startsWith('insert into `subscriptions`')) {
      auditOrder.push('save');
      const { subscription_name: subscriptionName, vendor_id: vendorId, product_id: productId, status } = query._single.insert;
      contract = { id: 23, subscriptionName, vendorId, productId, status, billingCycle: null };
      return [23];
    }
    if (method === 'insert') return [44];
    return contract;
  } });
  const { request, grant } = await api(t, repository);
  const token = grant('admin', [permission, 'settings.manage']);
  const write = (route, body, method = 'POST') => request(route, { method, token, csrf: true, body });
  for (const route of ['/subscriptions', '/subscriptions/domains']) {
    const [all, filtered] = await Promise.all(['', '&vendorId=2'].map(async filter =>
      (await request(route + '/catalog?kind=products' + filter, { token })).json()));
    assert.deepEqual(all.items.map(item => item.vendorName), ['First Vendor', 'Other Vendor']);
    assert.deepEqual(filtered.items.map(item => item.vendorId), [2]);
    await expectError(await request(route + '/catalog?kind=products&vendorId=0', { token }),
      400, 'INVALID_SUBSCRIPTION_CATALOG_CHOICE');

    const fields = { subscriptionName: 'Vendor resolved draft', productId: 3 };
    const response = await write(route, fields);
    assert.equal(response.status, 201);
    const { item } = await response.json();
    assert.deepEqual([item.vendorId, item.productId, item.status], [2, 3, 'draft']);
    assert.deepEqual(auditOrder.splice(0), ['resolve', 'lock vendor', 'check product', 'save']);

    await expectError(await write(route, { ...fields, vendorId: 8 }), 400, 'INVALID_SUBSCRIPTION_PRODUCT');
    assert.deepEqual(auditOrder.splice(0), ['lock vendor', 'check product']);
    // Vendor and product are optional; a left-out product is saved under the Not specified placeholder.
    assert.equal(auditOrder.length, 0);
  }
  assert.deepEqual(catalogSelections.sort(), [false, false, true, true]);
});

test('a scoped Add Domain saves its normal subscription and term when the product belongs to the category', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const database = withTestTransaction(db);
  const draft = { ...validDraft, subscriptionName: 'new-domain.example', scopeType: 'unassigned', scopeId: null };
  const inserted = [];
  db.client.runner = query => ({ async run() {
    const { method, sql, bindings } = query.toSQL();
    if (method === 'insert') {
      if (sql.startsWith('insert into ' + db.ref('subscriptions').toSQL().sql + ' ')) {
        assert.ok(bindings.includes(draft.subscriptionName));
        inserted.push('subscriptions');
        return [23];
      }
      if (sql.startsWith('insert into ' + db.ref('audit_logs').toSQL().sql + ' ')) {
        const saved = query._single.insert;
        assert.equal(saved.module, 'subscriptions');
        assert.equal(saved.action, 'draft_created');
        assert.equal(saved.record_id, 23);
        inserted.push('audit_logs');
        return [44];
      }
      assert.ok(sql.startsWith('insert into ' + db.ref('subscription_terms').toSQL().sql + ' '));
      assert.deepEqual(bindings, ['monthly', 23]);
      inserted.push('subscription_terms');
      return [35];
    }
    if (sql.includes('from ' + db.ref('vendors').toSQL().sql)) {
      return [{ id: draft.vendorId, status: 'active' }];
    }
    if (sql.includes('from ' + db.ref('products').toSQL().sql)) {
      assert.ok(bindings.includes('Domain Registration'));
      return { id: draft.productId, status: 'active' };
    }
    if (sql.includes('TRIM(' + db.ref('s.subscription_name').toSQL().sql + ')')) return [];
    assert.ok(bindings.includes('Domain Registration') && bindings.includes(23));
    return {
      id: 23, subscriptionName: draft.subscriptionName, status: 'draft', billingCycle: 'monthly', currency: null,
      vendorId: draft.vendorId, productId: draft.productId, internalNotes: packDraftNotes(draft),
    };
  } });
  const { request, grant } = await api(t, createSubscriptionRepository(() => database));
  const token = grant('admin', [permission, 'settings.manage']);
  const result = await request('/subscriptions/domains', { method: 'POST', token, csrf: true, body: draft });
  assert.equal(result.status, 201);
  const { item } = await result.json();
  assert.deepEqual(inserted, ['subscriptions', 'subscription_terms', 'audit_logs']);
  assert.deepEqual([item.domainId, item.domainName, item.status], [23, draft.subscriptionName, 'draft']);
});

test('new Department and Cost Center assignments require an eligible hierarchy while preserving unchanged historic assignments', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const database = withTestTransaction(db);
  const centers = [
    { id: 3, department_id: 7, status: 'active' },
    { id: 4, department_id: 8, status: 'active' },
    { id: 5, department_id: 7, status: 'inactive' },
    { id: 9, department_id: 7, status: 'active', archived_at: '2026-12-02' },
  ];
  let savedCenter;
  let linkedCenter = null;
  let departmentStatus = 'inactive';
  let departmentArchived = false;
  let buhArchived = false;
  let reads = 0;
  const row = () => ({
    id: 23, ...validDraft, departmentId: validDraft.scopeId, status: 'draft', costCenterId: linkedCenter,
    costCenterStatus: centers.find(center => center.id === linkedCenter)?.status,
    costCenterArchived: centers.find(center => center.id === linkedCenter)?.archived_at != null,
  });
  db.client.runner = query => ({ async run() {
    const { sql, bindings, method } = query.toSQL();
    const ref = column => db.ref(column).toSQL().sql;
    if (sql.includes('from ' + ref('vendors'))) return [{ id: 2, status: 'active' }];
    if (sql.includes('from ' + ref('products'))) return { id: 3, status: 'active' };
    if (sql.includes('from ' + ref('departments'))) {
      const [departmentId] = bindings;
      if (sql.includes(ref('eligible_division'))) {
        for (const table of ['departments', 'eligible_division', 'eligible_buh']) {
          assert.ok(sql.includes(ref(table + '.archived_at') + ' is null'));
        }
        if (departmentId === 7 && (departmentStatus !== 'active' || departmentArchived || buhArchived)) return;
      }
      return { id: departmentId };
    }
    if (sql.includes('from ' + ref('cost_centers'))) {
      reads++;
      assert.match(sql, /(?:for share|lock in share mode)$/u);
      for (const table of ['cost_centers', 'eligible_department', 'eligible_division', 'eligible_buh']) {
        assert.ok(sql.includes(ref(table + '.archived_at') + ' is null'));
      }
      const [centerId, departmentId, status] = bindings;
      assert.equal(status, 'active');
      return centers.find(center => center.id === centerId && center.department_id === departmentId
        && center.status === status && center.archived_at == null);
    }
    if (method === 'insert' && sql.startsWith('insert into ' + ref('subscriptions'))) {
      assert.ok(sql.includes(ref('cost_center_id')));
      assert.ok(bindings.includes(3) && bindings.includes(7));
      savedCenter = linkedCenter = 3;
      return [23];
    }
    if (method === 'insert' && sql.startsWith('insert into ' + ref('subscription_terms'))) return [24];
    if (method === 'update' && sql.startsWith('update ' + ref('subscriptions'))) {
      assert.ok(!sql.includes(ref('cost_center_id')), 'An unchanged assignment must be preserved without rewriting it');
      return 1;
    }
    if (sql.includes('TRIM(' + ref('s.subscription_name') + ')')) return [];
    if (sql.includes('exists (select ' + ref('child.id'))) return undefined;
    if (sql.endsWith('for update') && sql.includes('from ' + ref('subscription_terms'))) return { id: 24, billing_cycle: 'monthly' };
    if (sql.endsWith('for update') || sql.includes('left join ' + ref('cost_centers'))) return row();
    if (sql.startsWith('select ' + ref('vendor_id'))) return { vendor_id: 2 };
    assert.fail('Unexpected query: ' + sql);
  } });
  const service = createSubscriptionService(createSubscriptionRepository(() => database));
  await assert.rejects(service.createDraft({ ...validDraft, costCenterId: 3 }, { nonDomainOnly: true }),
    { code: 'INVALID_SUBSCRIPTION_SCOPE' });
  assert.equal(savedCenter, undefined);
  assert.equal(reads, 0);
  departmentStatus = 'active';
  buhArchived = true;
  await assert.rejects(service.createDraft({ ...validDraft, costCenterId: 3 }, { nonDomainOnly: true }),
    { code: 'INVALID_SUBSCRIPTION_SCOPE' });
  buhArchived = false;
  for (const costCenterId of [4, 5, 6, 9]) {
    await assert.rejects(service.createDraft({ ...validDraft, costCenterId }, { nonDomainOnly: true }),
      { code: 'INVALID_SUBSCRIPTION_COST_CENTER' });
    assert.equal(savedCenter, undefined);
  }
  const item = await service.createDraft({ ...validDraft, costCenterId: 3 }, { nonDomainOnly: true });
  assert.equal(item.costCenterId, 3);
  assert.equal(item.costCenterStatus, 'active');
  centers[0].status = 'inactive';
  centers[0].archived_at = '2026-12-02';
  departmentArchived = true;
  const preserved = await service.updateDraft('23', { ...validDraft, revision: item.revision }, { nonDomainOnly: true });
  assert.equal(preserved.costCenterId, 3);
  assert.equal(preserved.costCenterStatus, 'inactive');
  assert.equal(preserved.costCenterArchived, true);
  await assert.rejects(service.updateDraft('23', { ...validDraft, scopeId: 8 }, { nonDomainOnly: true }),
    { code: 'INVALID_SUBSCRIPTION_COST_CENTER' });
  assert.equal(reads, 6);
});

test('the subscription register includes uncategorized products and keeps domain products out of regular records', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const services = [
    { id: 1, subscriptionName: 'Example website', productName: 'Website Subscription', vendorId: 2,
      vendorName: 'Example registrar', status: 'active', currency: null,
      subscriptionReferenceId: 'DEMO-LICENSE-ORIGINAL-1', category: 'Website Services' },
    { id: 2, subscriptionName: 'example.test', productName: 'Domain Registration', vendorId: 2,
      vendorName: 'Example registrar', status: 'draft', currency: null, category: 'Domain Registration' },
    { id: 5, subscriptionName: 'Example uncategorized', productName: 'Uncategorized Product', vendorId: 2,
      vendorName: 'Example registrar', status: 'draft', currency: null, category: null },
  ];
  const archived = [
    { id: 3, subscriptionName: 'Legacy example', status: 'archived',
      subscriptionReferenceId: 'DEMO-LICENSE-MS365', category: 'Website Services' },
    { id: 4, subscriptionName: 'legacy.test', status: 'archived', category: 'Domain Registration' },
  ];
  // The register flags sample financial periods with the shared DEMO condition; its four bindings (DEMO, SAMPLE SMP-, demo reason, fixture) are checked once.
  const sampleBindings = ['DEMO-LICENSE-%', 'SMP-%', 'DEMO / NOT REAL PROCUREMENT%', 'DASHBOARD FIXTURE / NOT ACTUAL COMPANY EXPENDITURE%'];
  db.client.runner = query => ({ async run() {
    const { sql, bindings: allBindings } = query.toSQL();
    const sampleAt = allBindings.findIndex((value, index) => sampleBindings.every((expected, offset) => allBindings[index + offset] === expected));
    if (sampleAt >= 0) assert.match(sql, / AS isSampleFinancial,/u);
    const bindings = sampleAt < 0 ? allBindings : allBindings.filter((_, index) => index < sampleAt || index >= sampleAt + sampleBindings.length);
    if (sql.includes('from ' + db.ref('cost_centers').toSQL().sql)) {
      assert.deepEqual(bindings, ['active', 'active', 'active', 'Active']);
      return [{ id: 10, departmentId: 7, costCenterCode: 'FIX-01', costCenterName: 'Fixture Procurement', status: 'active' }];
    }
    if (['buh_master', 'divisions', 'departments'].some(table => sql.includes('from ' + db.ref(table).toSQL().sql))) return [];
    assert.match(sql, /left join .product_categories. as .pc. on .pc.\..id. = .p.\..category_id./u);
    assert.match(sql, /\(.p.\..category_id. is null or .pc.\..category_name. <> \?\)/u);
    assert.equal(bindings[0], 'Domain Registration');
    if (sql.includes('from ' + db.ref('products').toSQL().sql)) {
      return [{ vendorId: 2, vendorName: 'Example registrar', vendorStatus: 'active',
        productId: 3, productName: 'Website Subscription', productStatus: 'active' }];
    }
    assert.match(sql, /inner join .products. as .p. on .p.\..id. = .s.\..product_id. and .p.\..vendor_id. = .s.\..vendor_id./u);
    const archive = sql.includes('`s`.`status` = ?');
    if (!archive) assert.match(sql, /`s`\.`status` <> \?/u);
    assert.deepEqual(bindings, ['Domain Registration', 'archived']);
    return (archive ? archived : services).filter(row => row.category !== bindings[0])
      .map(({ category, ...row }) => row);
  } });
  const repository = createSubscriptionRepository(() => db);
  const { request, grant } = await api(t, repository);
  const token = grant('admin');
  for (const path of ['/subscriptions', '/subscriptions?includeDomains=true']) {
    const list = await request(path, { token });
    assert.equal(list.status, 200);
    assert.deepEqual((await list.json()).items.map(item => [item.id, item.vendorId, item.productName, item.isDemoLicense]),
      [[1, 2, 'Website Subscription', true], [5, 2, 'Uncategorized Product', undefined]]);
  }
  const catalog = await request('/subscriptions/catalog', { token });
  assert.equal(catalog.status, 200);
  assert.deepEqual(await catalog.json(), {
    vendors: [{ id: 2, vendorName: 'Example registrar', status: 'active' }],
    products: [{ id: 3, vendorId: 2, productName: 'Website Subscription', status: 'active' }],
    costCenters: [{ id: 10, departmentId: 7, costCenterCode: 'FIX-01', costCenterName: 'Fixture Procurement', status: 'active' }],
    owners: [], responsibleManagers: [], registerFilters: { buhs: [], divisions: [], departments: [] },
  });
  assert.deepEqual((await repository.list()).map(item => item.id), [1, 5]);
  const history = await request('/subscriptions?includeDomains=true&status=archived', { token });
  assert.equal(history.status, 200);
  assert.deepEqual((await history.json()).items.map(item => [item.id, item.status, item.isDemoLicense]),
    [[3, 'archived', true]]);
});

test('the non-domain routes reject Domain Registration products and changes to existing domains', async t => {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const database = withTestTransaction(db);
  let productChecks = 0;
  let recordChecks = 0;
  db.client.runner = query => ({ async run() {
    const { sql, bindings, method } = query.toSQL();
    assert.ok(['select', 'first'].includes(method), 'Domain records must never be written through All Subscriptions');
    if (sql.includes('from ' + db.ref('vendors').toSQL().sql)) return [{ id: 2, status: 'active' }];
    if (sql.includes('from ' + db.ref('products').toSQL().sql)) {
      productChecks++;
      assert.match(sql, /left join .product_categories. as .pc. on .pc.\..id. = .products.\..category_id./u);
      assert.match(sql, /\(.products.\..category_id. is null or .pc.\..category_name. <> \?\)/u);
      assert.ok(bindings.includes('Domain Registration'));
      return undefined;
    }
    if (!sql.includes('inner join')) return { vendor_id: 2 };
    recordChecks++;
    assert.match(sql, /.pc.\..category_name. <> \?/u);
    assert.ok(bindings.includes('Domain Registration'));
    return undefined;
  } });
  const { request, grant } = await api(t, createSubscriptionRepository(() => database));
  const token = grant('admin', [permission, 'settings.manage']);
  await expectError(await request('/subscriptions', { token, method: 'POST', csrf: true, body: validDraft }),
    400, 'INVALID_SUBSCRIPTION_PRODUCT');
  await expectError(await request('/subscriptions/1', { token, method: 'PATCH', csrf: true, body: validDraft }),
    404, 'SUBSCRIPTION_NOT_FOUND');
  await expectError(await request('/subscriptions/1', { token }), 404, 'SUBSCRIPTION_NOT_FOUND');
  assert.deepEqual([productChecks, recordChecks], [1, 2]);
});

test('Domain purchase and editing use existing staff permissions and the configured approval mode', async t => {
  let policy = { mode: 'always_required', currency: null, thresholdAmount: null };
  let canReview = true;
  let hasApprovers = true;
  const edits = [];
  const draft = { id: 4, status: 'draft' };
  const active = { id: 5, status: 'active' };
  const pending = { id: 6, status: 'pending_approval' };
  const { request, grant } = await api(t, {
    listDomains: async () => ({ items: [draft, active, pending] }),
    get: async id => [draft, active, pending].find(row => row.id === id),
    purchaseApprovalOptions: async () => ({ policy, canReview, hasApprovers }),
    updateMetadata: async (id, input, options) => {
      edits.push({ id, input, domainOnly: options.domainOnly });
      return active;
    },
  });
  const admin = grant('admin', [permission, 'settings.manage', 'licenses.view', 'requests.monitor']);
  const manager = grant('it_manager', ['subscriptions.view', 'subscriptions.update', 'requests.submit']);
  const viewer = grant('it_manager', ['subscriptions.view']);
  const action = async (id, token) => (await (await request('/subscriptions/domains/' + id, { token })).json()).actions;
  const adminEdit = { create: true, edit: true, editActive: true, preparePurchase: true, activateDomain: true };
  const managerEdit = { create: false, edit: true, editActive: true, preparePurchase: true };
  assert.deepEqual(await action(4, admin), { ...adminEdit, approvalPolicy: policy, canReviewPurchase: true, submit: true });
  policy = { mode: 'threshold', currency: 'USD', thresholdAmount: '10.00' };
  assert.deepEqual(await action(4, admin), { ...adminEdit, approvalPolicy: policy, canReviewPurchase: true, activate: true, submit: true });
  canReview = false;
  assert.deepEqual(await action(4, admin), { ...adminEdit, approvalPolicy: policy, canReviewPurchase: false, activate: true });
  assert.deepEqual(await action(4, manager), { ...managerEdit, approvalPolicy: policy, canReviewPurchase: false });
  const alwaysRequired = { mode: 'always_required', currency: null, thresholdAmount: null };
  policy = { ...alwaysRequired, adminDirectActivation: true };
  assert.deepEqual(await action(4, admin), { ...adminEdit, approvalPolicy: policy, canReviewPurchase: false, activate: true });
  assert.deepEqual(await action(4, manager), { ...managerEdit, approvalPolicy: alwaysRequired, canReviewPurchase: false });
  const limitedAdmin = grant('admin', [permission, 'settings.manage', 'requests.monitor']);
  assert.equal((await action(4, limitedAdmin)).activate, undefined);
  draft.importedPurchase = true;
  assert.equal((await action(4, admin)).activate, undefined);
  delete draft.importedPurchase;
  hasApprovers = false;
  assert.deepEqual(await action(4, admin), adminEdit);
  assert.deepEqual(await action(4, manager), managerEdit);
  policy = null;
  assert.deepEqual(await action(4, admin), adminEdit);
  assert.deepEqual(await action(4, manager), managerEdit);
  assert.equal((await (await request('/subscriptions/domains', { token: admin })).json()).actions.activateDomain, true);
  assert.equal((await action(6, admin)).activateDomain, true);
  assert.equal((await action(6, manager)).activateDomain, undefined);
  assert.equal((await action(6, viewer)).activateDomain, undefined);
  assert.equal((await action(5, admin)).activateDomain, undefined);
  assert.equal((await action(5, manager)).edit, true);
  assert.equal((await action(6, manager)).edit, false);
  const body = { revision: 'b'.repeat(64), description: 'Updated active contract information' };
  const patch = (token, input) => request('/subscriptions/domains/5', { token, method: 'PATCH', csrf: true, body: input });
  assert.equal((await patch(viewer, body)).status, 403);
  assert.equal((await patch(manager, { ...body, status: 'cancelled' })).status, 400);
  assert.equal((await patch(manager, { ...body, costCenterId: 1 })).status, 400);
  assert.equal((await patch(manager, body)).status, 200);
  assert.deepEqual(edits, [{ id: 5, input: body, domainOnly: true }]);
});


test('authorized staff can prepare imported Drafts without Finance policy, with no direct activation action', async t => {
  const draft = { id: 4, status: 'draft', importedPurchase: true };
  const preview = { currency: 'INR', totalAmount: '21107.92', monthlyEquivalent: '879.50' };
  const payload = { revision: 'a'.repeat(64), billingCycle: 'two_year', pricingModel: 'fixed', currency: 'INR', fixedPrice: '21107.92' };
  const { request, grant } = await api(t, { get: async () => draft }, { purchase: {
    async preview(id, body) { assert.equal(id, '4'); assert.deepEqual(body, payload); return preview; },
  } });
  const admin = grant('admin', [permission, 'settings.manage', 'licenses.view', 'requests.monitor']);
  const readOnly = grant('admin');
  const detail = await request('/subscriptions/4', { token: admin });
  assert.deepEqual((await detail.json()).actions, { create: true, edit: true, editActive: true, preparePurchase: true });
  const path = '/subscriptions/4/opening-purchase/preview';
  const post = (token, csrf) => request(path, { method: 'POST', body: payload, token, csrf });
  await expectError(await post(admin, false), 403, 'CSRF_REJECTED');
  await expectError(await post(readOnly, true), 403, 'FORBIDDEN');
  assert.deepEqual(await (await post(admin, true)).json(), preview);
});

test('Save & Activate is advertised only to fully authorized Admins and requires CSRF', async t => {
  const calls = [];
  const draft = { id: 4, status: 'draft' };
  const active = { id: 5, status: 'active' };
  const demo = { id: 6, status: 'draft', isDemoLicense: true };
  const item = { subscriptionId: 4, status: 'active', termId: 10, financialPeriodId: 20, poolId: 30, purchasedQuantity: 3 };
  const { request, grant } = await api(t, {
    list: async () => [draft, active, demo],
    get: async id => [draft, active, demo].find(row => row.id === id),
    purchaseApprovalOptions: async () => ({ policy: { mode: 'disabled', currency: null, thresholdAmount: null } }),
  }, { purchase: { async activate(id, body, userId, audit) { calls.push({ id, body, userId, audit }); return item; } } });
  const full = grant('admin', [permission, 'settings.manage', 'licenses.view']);
  const settingsOnly = grant('admin', [permission, 'settings.manage']);
  const manager = grant('it_manager', ['subscriptions.view', 'settings.manage', 'licenses.view']);
  const preview = grant('admin', [permission, 'settings.manage', 'licenses.view'], { developmentEmployeeCodeLogin: true });

  for (const path of ['/subscriptions', '/subscriptions/4']) {
    assert.equal((await (await request(path, { token: full })).json()).actions.activate, true);
    assert.equal((await (await request(path, { token: settingsOnly })).json()).actions.activate, undefined);
    assert.equal((await (await request(path, { token: manager })).json()).actions.activate, undefined);
  }
  for (const path of ['/subscriptions/5', '/subscriptions/6']) {
    assert.equal((await (await request(path, { token: full })).json()).actions.activate, undefined);
  }
  const body = { verified: true };
  const post = (token, options = {}) => request('/subscriptions/4/activate-license-purchase',
    { token, method: 'POST', body, ...options });
  await expectError(await post(), 401, 'UNAUTHENTICATED');
  await expectError(await post(full), 403, 'CSRF_REJECTED');
  await expectError(await post(settingsOnly, { csrf: true }), 403, 'FORBIDDEN');
  await expectError(await post(manager, { csrf: true }), 403, 'FORBIDDEN');
  await expectError(await post(preview, { csrf: true }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
  await expectError(await post(full, { csrf: true, origin: 'http://example.test' }), 403, 'ORIGIN_REJECTED');
  assert.deepEqual(calls, []);
  const response = await post(full, { csrf: true });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { item });
  assert.deepEqual(calls, [{ id: '4', body, userId: '1', audit: { ipAddress: '127.0.0.1' } }]);
});
