'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createCostAllocationRoutes } = require('../src/modules/cost-allocation/cost-allocation.routes.js');
const { createCostAllocationService } = require('../src/modules/cost-allocation/cost-allocation.service.js');
const { readRule } = require('../src/modules/cost-allocation/cost-allocation.validation.js');

const origin = 'http://127.0.0.1:5173';
const base = '/api/v1/cost-allocation';
const monthly = '/subscriptions/11/ledger';

test('cost allocation permissions and CSRF separate reading, configuration, and policy-controlled posting', async t => {
  const accounts = [
    ['admin', ['dashboard.admin.view', 'settings.manage']],
    ['admin', ['dashboard.admin.view']],
    ['it_manager', ['subscriptions.view', 'subscriptions.update', 'settings.manage']],
    ['it_manager', ['subscriptions.update']],
    ['business_user', ['subscriptions.view', 'settings.manage']],
    ['admin', ['dashboard.admin.view', 'settings.manage'], true],
  ].map(([role, grants, developmentEmployeeCodeLogin], index) => ({
    token: newAuthToken(), user: { role, id: String(index + 1) }, grants, developmentEmployeeCodeLogin,
  }));
  const csrf = newAuthToken();
  const auth = {
    enabled: true, secureCookies: false, origin,
    service: { async getSession(token) { return accounts.find(account => account.token === token); } },
  };
  const loadPermissions = async (id, _role, codes) => codes.filter(code => accounts[Number(id) - 1].grants.includes(code));
  const policyService = createCostAllocationService({ database: () => assert.fail('Policy must block all database access.') });
  const calls = [];
  const demoCalls = [];
  const development = { NODE_ENV: 'development', DB_NAME: 'it_asset_management',
    DB_HOST: '127.0.0.1', FRONTEND_ORIGIN: origin };
  let environment = { ...development, NODE_ENV: 'production' };
  const demo = {
    async catalog() {
      demoCalls.push(['catalog']);
      return { subscriptions: [{ id: 48 }] };
    },
    async preview(id, body) {
      demoCalls.push(['preview', id, body]);
      return { subscriptionId: Number(id), mode: 'demo_snapshot' };
    },
  };
  const service = {
    async catalog() { return { subscriptions: [], departments: [] }; },
    async rules(id) { calls.push(['rules', id]); return []; },
    async addRule(id, body, actor, audit) { calls.push(['add', id, actor, typeof audit.ipAddress === 'string']); return body; },
    async preview(id, query) { calls.push(['preview', id, query.month]); return { postingStatus: 'approval_required' }; },
    async ledger(id, query) { calls.push(['ledger', id, query.month]); return { status: 'unposted', items: [] }; },
    post: policyService.post,
    close: policyService.close,
  };

  const app = express();
  app.use(express.json());
  app.use(base, createCostAllocationRoutes(auth, loadPermissions, service, { demo, environment: () => environment }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  function request(path, index, { body, verified = true, requestOrigin = origin, extraHeaders } = {}) {
    const account = accounts[index];
    const headers = { Origin: requestOrigin, ...extraHeaders };
    if (account) headers.Cookie = 'iam_session=' + account.token + '; iam_csrf=' + csrf;
    if (body) {
      headers['Content-Type'] = 'application/json';
      if (verified) headers['X-CSRF-Token'] = csrf;
    }
    return fetch('http://127.0.0.1:' + server.address().port + base + path, {
      headers, ...(body && { method: 'POST', body: JSON.stringify(body) }),
    });
  }
  assert.equal((await request('/catalog')).status, 401);
  for (const index of [3, 4, 5]) assert.equal((await request('/catalog', index)).status, 403);
  const admin = await request('/catalog', 0);
  assert.equal(admin.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await admin.json()).actions, { configure: true, post: false, close: false });
  for (const index of [1, 2]) {
    const response = await request('/catalog', index);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).actions, { configure: false, post: false, close: false });
  }
  const rule = '/subscriptions/11/rules';
  const body = { method: 'seat_based', effectiveFrom: '2026-11-27', targets: [] };
  assert.equal((await request(rule, 1)).status, 200);
  assert.equal((await request(rule, 1, { body })).status, 403);
  assert.equal((await request(rule, 2, { body })).status, 403);
  assert.equal((await request(rule, 0, { body, requestOrigin: 'https://example.test' })).status, 403);
  assert.equal((await request(rule, 0, { body, verified: false })).status, 403);
  assert.equal((await request(rule, 0, { body })).status, 201);
  assert.equal((await request('/subscriptions/11/preview?month=2026-12&recognitionMethod=calendar_days', 2)).status, 200);
  assert.deepEqual(await (await request(monthly + '?month=2026-12', 2)).json(), { status: 'unposted', items: [] });
  for (const action of ['post', 'close']) {
    const pending = await request(monthly + '/' + action, 0, { body: { month: '2026-12' } });
    assert.equal(pending.status, 409);
    assert.equal((await pending.json()).error.code, 'ACCOUNTING_POLICY_APPROVAL_REQUIRED');
    const injected = await request(monthly + '/' + action, 0, { body: { month: '2026-12', approvalReference: 'client' } });
    assert.equal(injected.status, 400);
  }
  assert.deepEqual(calls, [['rules', '11'], ['add', '11', '1', true], ['preview', '11', '2026-12'], ['ledger', '11', '2026-12']]);

  const demoCatalog = '/demo/catalog';
  const demoPreview = '/subscriptions/48/demo-preview';
  for (const disallowed of [
    { NODE_ENV: 'production' }, { DB_NAME: 'it_asset_management_license_demo' },
    { DB_HOST: 'example.test' }, { FRONTEND_ORIGIN: 'http://localhost:5177' },
  ]) {
    environment = { ...development, ...disallowed };
    assert.equal((await request(demoCatalog, 0)).status, 404);
    assert.equal((await request(demoPreview, 0, { body: {} })).status, 404);
    assert.equal((await (await request('/catalog', 0)).json()).actions.demoPreview, undefined);
  }
  assert.deepEqual(demoCalls, []);
  environment = development;
  assert.equal((await (await request('/catalog', 0)).json()).actions.demoPreview, true);
  assert.equal((await request(demoCatalog)).status, 401);
  for (const index of [3, 4, 5]) assert.equal((await request(demoCatalog, index)).status, 403);
  assert.equal((await request(demoCatalog, 0, { extraHeaders: { 'X-Forwarded-For': '127.0.0.1' } })).status, 404);
  function requestWithHost(host) {
    return new Promise((resolve, reject) => {
      const request = http.get('http://127.0.0.1:' + server.address().port + base + demoCatalog, {
        headers: { Host: host, Origin: origin, Cookie: 'iam_session=' + accounts[0].token },
      }, response => {
        response.resume();
        response.once('end', () => resolve(response.statusCode));
      });
      request.once('error', reject);
    });
  }
  assert.equal(await requestWithHost('example.test'), 404);
  assert.equal(await requestWithHost('127.0.0.1:5173'), 200);
  assert.equal((await request(demoPreview, 0, { body: {}, verified: false })).status, 403);
  assert.equal((await request(demoPreview, 0, { body: {}, requestOrigin: 'http://example.test' })).status, 403);
  assert.equal((await request(demoPreview, 0, { body: [] })).status, 400);
  assert.equal((await request(demoPreview, 2, { body: {} })).status, 200);
  assert.equal((await request(demoPreview, 1, { body: {} })).status, 200);
  const monthOnly = { month: '2027-01' };
  assert.equal((await request(demoPreview, 2, { body: monthOnly })).status, 200);
  const override = { monthlyCost: '12000.00', method: 'seat_based', targets: [] };
  assert.equal((await request(demoPreview, 2, { body: { ...monthOnly, ...override } })).status, 403);
  assert.equal((await request(demoPreview, 2, { body: override })).status, 403);
  assert.equal((await request(demoPreview, 1, { body: override })).status, 403);
  assert.equal((await request(demoPreview, 0, { body: override })).status, 200);
  assert.deepEqual(demoCalls, [
    ['catalog'], ['preview', '48', {}], ['preview', '48', {}], ['preview', '48', monthOnly], ['preview', '48', override],
  ]);
});

test('rule validation rejects duplicate departments, inexact percentage shares, and invalid manual periods', () => {
  const start = { effectiveFrom: '2028-02-01' };
  assert.deepEqual(readRule({ ...start, method: 'percentage', targets: [
    { departmentId: 1, percentage: '33.3333' }, { departmentId: 2, percentage: '66.6667' },
  ] }).targets.map(target => target.percentage), ['33.3333', '66.6667']);
  for (const body of [
    { ...start, method: 'percentage', targets: [{ departmentId: 1, percentage: '40' },
      { departmentId: 2, percentage: '50' }] },
    { ...start, method: 'percentage', targets: [{ departmentId: 1, percentage: '99.9999' }] },
    { ...start, method: 'equal', targets: [{ departmentId: 1 }, { departmentId: 1 }] },
    { ...start, method: 'seat_based', targets: [{ departmentId: 1 }] },
    { ...start, method: 'equal', targets: [{ departmentId: 1, percentage: '100' }] },
    { ...start, method: 'manual', effectiveTo: '2028-02-28', targets: [{ departmentId: 1, amount: '0.01' }] },
    { ...start, method: 'manual', effectiveTo: '2028-02-29', targets: [{ departmentId: 1, amount: 0.01 }] },
  ]) assert.throws(() => readRule(body), { code: 'INVALID_COST_ALLOCATION' });
  assert.equal(readRule({ ...start, method: 'manual', effectiveTo: '2028-02-29',
    targets: [{ departmentId: 1, amount: '123.4' }] }).targets[0].amount, '123.40');
});

test('invalid dates, client policy input, and missing policy stop before any SQL', async () => {
  const service = createCostAllocationService({ database: () => assert.fail('Unexpected database access') });
  await assert.rejects(service.preview('1', { month: '2028-02' }), { code: 'INVALID_COST_ALLOCATION' });
  await assert.rejects(service.preview('1', { month: '2028-19', recognitionMethod: 'calendar_days' }), { code: 'INVALID_COST_ALLOCATION' });
  await assert.rejects(service.post('1', { month: '2028-02' }, '1'), { code: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED' });
  const incompletePolicy = createCostAllocationService({ database: () => assert.fail('Unexpected database access'),
    approvedPolicy: async () => ({ approvalReference: 'TEST-ONLY', recognitionMethod: 'calendar_days' }) });
  await assert.rejects(incompletePolicy.post('1', { month: '2028-02' }, '1'), { code: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED' });
});
