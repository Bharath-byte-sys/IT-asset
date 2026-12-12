'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createApprovalRoutes } = require('../src/modules/approvals/approvals.routes.js');
const { requiresApproval } = require('../src/modules/approvals/approvals.service.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { readApprovalQuery, readPolicyInput, readDecision, readApprovalId } = require('../src/modules/approvals/approvals.validation.js');

const origin = 'http://127.0.0.1:5173';

async function testApi(t, service) {
  const sessions = new Map();
  const permissionGrants = new Map();
  function session(role, permissions, sessionFlags = {}) {
    const token = newAuthToken();
    const id = String(sessions.size + 1);
    sessions.set(token, { user: { id, role }, passwordChangeRequired: false, ...sessionFlags });
    permissionGrants.set(id, permissions);
    return token;
  }
  const auth = { enabled: true, origin, secureCookies: false, service: { async getSession(token) {
    return sessions.get(token) ?? null;
  } } };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createApprovalRoutes(auth, async id => permissionGrants.get(id) ?? [], service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  function fetchApi(path, { method = 'GET', token, body, csrf = false, browserOrigin = origin } = {}) {
    const tokenCsrf = newAuthToken();
    const cookieParts = [];
    if (token) cookieParts.push('iam_session=' + token);
    if (csrf) cookieParts.push('iam_csrf=' + tokenCsrf);
    const headers = { Origin: browserOrigin, ...(cookieParts.length && { Cookie: cookieParts.join('; ') }),
      ...(csrf && { 'X-CSRF-Token': tokenCsrf }), ...(body !== undefined && { 'Content-Type': 'application/json' }) };
    return fetch(base + path, { method, headers, body: JSON.stringify(body) });
  }
  return { session, fetchApi };
}

async function expectError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal((await response.json()).error.code, code);
}

test('imported purchases require a separate decision even when the amount is below the configured threshold', () => {
  const threshold = { mode: 'threshold', thresholdAmount: '1000.00', currency: 'USD' };
  assert.equal(requiresApproval(threshold, '100.00', 'USD'), false);
  assert.equal(requiresApproval(threshold, '100.00', 'USD', { importedPurchase: true }), true);
  assert.equal(requiresApproval(threshold, '100.00', 'INR', { importedPurchase: true }), true);
  assert.throws(() => requiresApproval({ mode: 'disabled' }, '100.00', 'USD', { importedPurchase: true }),
    { code: 'APPROVAL_POLICY_UNCONFIGURED' });
});

test('approval configuration and decisions enforce the existing staff grants, full sessions and CSRF', async t => {
  const calls = [];
  const service = {
    async list(actor, query, actions) { calls.push(['list', actor.role, { ...query }, actions]); return { items: [] }; },
    async submitSubscription(actor, id, payload) { calls.push(['submit', actor.role, id, payload]); return { item: { id: '15' }, subscriptionStatus: 'pending_approval' }; },
    async decide(actor, id, action, payload) { calls.push(['decide', actor.role, id, action, payload]); return { item: { id, status: action } }; },
    async saveSettings(actor, payload) { calls.push(['settings', actor.role, payload]); return { policy: payload }; },
    async withdrawSubscription(actor, id, payload) { calls.push(['withdraw', actor.role, id, payload]); return { item: { id, status: 'withdrawn' } }; },
    async subscriptionHistory(actor, id) { calls.push(['history', actor.role, id]); return { items: [] }; },
    async markNotificationRead(actor, id) { calls.push(['notification', actor.role, id]); return { read: true }; },
  };
  const { session, fetchApi } = await testApi(t, service);
  const admin = session('admin', ['settings.manage', 'requests.monitor']);
  const purchaser = session('admin', ['dashboard.admin.view', 'settings.manage', 'licenses.view', 'requests.monitor']);
  const observer = session('admin', ['requests.monitor']);
  const manager = session('it_manager', ['requests.submit', 'subscriptions.update']);
  const tracker = session('it_manager', ['requests.submit']);
  const historyReader = session('it_manager', ['subscriptions.view']);
  const buh = session('business_user', ['requests.monitor', 'requests.submit', 'subscriptions.update', 'settings.manage', 'requests.decide']);
  const preview = session('admin', ['settings.manage', 'requests.monitor'], { developmentEmployeeCodeLogin: true });
  const restricted = session('admin', ['requests.monitor'], { passwordChangeRequired: true });
  await expectError(await fetchApi('/approvals'), 401, 'UNAUTHENTICATED');
  await expectError(await fetchApi('/approvals', { token: buh }), 403, 'FORBIDDEN');
  await expectError(await fetchApi('/approvals', { token: preview }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
  await expectError(await fetchApi('/approvals', { token: restricted }), 403, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await fetchApi('/approvals?status=pending', { token: manager })).status, 200);
  assert.equal((await fetchApi('/approvals?status=pending', { token: admin })).status, 200);
  assert.deepEqual(calls.slice(0, 2), [
    ['list', 'it_manager', { status: 'pending' }, { canConfigure: false }],
    ['list', 'admin', { status: 'pending' }, { canConfigure: true }],
  ]);
  const purchase = { planName: 'Illustrative terms' };
  const post = { method: 'POST', csrf: true, body: purchase };
  for (const token of [tracker, admin, buh]) {
    await expectError(await fetchApi('/subscriptions/23/submit', { ...post, token }), 403, 'FORBIDDEN');
  }
  await expectError(await fetchApi('/subscriptions/23/submit', { ...post, token: manager, csrf: false }), 403, 'CSRF_REJECTED');
  assert.equal((await fetchApi('/subscriptions/23/submit', { ...post, token: manager })).status, 201);
  assert.equal((await fetchApi('/subscriptions/24/submit', { ...post, token: purchaser })).status, 201);
  await expectError(await fetchApi('/approvals/15/approve', { ...post, token: manager }), 403, 'FORBIDDEN');
  await expectError(await fetchApi('/approvals/15/reject', { ...post, token: observer, csrf: false }), 403, 'CSRF_REJECTED');
  assert.equal((await fetchApi('/approvals/15/return', { ...post, token: admin, body: { remarks: 'Specify the funded quantity.' } })).status, 200);
  await expectError(await fetchApi('/approvals/settings', { ...post, method: 'PUT', token: observer }), 403, 'FORBIDDEN');
  await expectError(await fetchApi('/approvals/settings', { ...post, method: 'PUT', token: admin, browserOrigin: 'https://another.example' }),
    403, 'ORIGIN_REJECTED');
  const policy = { mode: 'always_required', approverUserIds: [1], expectedRevision: null };
  assert.equal((await fetchApi('/approvals/settings', { ...post, method: 'PUT', token: admin, body: policy })).status, 200);
  await expectError(await fetchApi('/subscriptions/23/approval-history', { token: tracker }), 403, 'FORBIDDEN');
  await expectError(await fetchApi('/approvals', { token: historyReader }), 403, 'FORBIDDEN');
  assert.equal((await fetchApi('/subscriptions/23/approval-history', { token: historyReader })).status, 200);
  assert.equal((await fetchApi('/subscriptions/23/withdraw', { ...post, token: manager, body: {} })).status, 200);
  await expectError(await fetchApi('/approvals/notifications/91/read', { ...post, token: buh, body: {} }), 403, 'FORBIDDEN');
  assert.equal((await fetchApi('/approvals/notifications/91/read', { ...post, token: manager, body: {} })).status, 200);
  assert.deepEqual(calls.slice(2), [
    ['submit', 'it_manager', '23', purchase],
    ['submit', 'admin', '24', purchase],
    ['decide', 'admin', '15', 'return', { remarks: 'Specify the funded quantity.' }],
    ['settings', 'admin', policy],
    ['history', 'it_manager', '23'],
    ['withdraw', 'it_manager', '23', {}],
    ['notification', 'it_manager', '91'],
  ]);
});

test('approval validation rejects precision ambiguity, short remarks, extraneous policy fields and invalid IDs', () => {
  const base = { mode: 'threshold', thresholdAmount: '35.4', currency: 'USD', approverUserIds: [3, '3'], expectedRevision: null };
  assert.deepEqual(readPolicyInput(base), {
    policy: { mode: 'threshold', thresholdAmount: '35.40', currency: 'USD', basis: 'contract_total' },
    approverUserIds: [3], expectedRevision: null,
  });
  const direct = { mode: 'always_required', adminDirectActivation: true, approverUserIds: [3], expectedRevision: 1 };
  assert.deepEqual(readPolicyInput(direct).policy, { mode: 'always_required', thresholdAmount: null, currency: null,
    basis: 'contract_total', adminDirectActivation: true });
  assert.equal(Object.hasOwn(readPolicyInput({ ...direct, adminDirectActivation: false }).policy, 'adminDirectActivation'), false);
  for (const patch of [{ mode: 'disabled' }, { adminDirectActivation: 'true' }, { adminDirectActivation: null }]) {
    assert.throws(() => readPolicyInput({ ...direct, ...patch }), { code: 'INVALID_APPROVAL_INPUT' });
  }
  for (const patch of [{ thresholdAmount: '1.005' }, { currency: 'usd' }, { thresholdAmount: 3.10 },
    { mode: 'disabled' }, { expectedRevision: undefined }, { approved: true }]) {
    assert.throws(() => readPolicyInput({ ...base, ...patch }), { code: 'INVALID_APPROVAL_INPUT' });
  }
  assert.equal(readDecision({ remarks: '  ' }, 'approved'), null);
  assert.throws(() => readDecision({ remarks: 'too short' }, 'rejected'), { code: 'INVALID_APPROVAL_INPUT' });
  assert.throws(() => readDecision({}, 'returned'), { code: 'INVALID_APPROVAL_INPUT' });
  assert.equal(readApprovalId('18446744073709551615'), '18446744073709551615');
  assert.throws(() => readApprovalId('18446744073709551616'), { code: 'INVALID_APPROVAL_INPUT' });
  assert.throws(() => readApprovalQuery({ requestType: 'invoice' }), { code: 'INVALID_APPROVAL_INPUT' });
  assert.throws(() => readApprovalQuery({ sort: 'snapshot' }), { code: 'INVALID_APPROVAL_INPUT' });
});
