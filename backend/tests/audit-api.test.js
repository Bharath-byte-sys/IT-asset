'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { Workbook } = require('exceljs');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createAuditRoutes } = require('../src/modules/audit/audit.routes.js');
const { readAuditQuery } = require('../src/modules/audit/audit.validation.js');
const { redactAuditValues, writeAuditEvent } = require('../src/modules/audit/audit.service.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');

const origin = 'http://127.0.0.1:5173';

async function fixture(t) {
  const sessions = new Map();
  const permissions = new Map();
  function session(role, grants = [], flags = {}) {
    const token = newAuthToken();
    const id = String(sessions.size + 1);
    sessions.set(token, { user: { id, role }, passwordChangeRequired: false, ...flags });
    permissions.set(id, grants);
    return token;
  }
  const calls = [];
  const item = { id: '17', userId: '1', userName: 'Audit Admin', module: 'subscriptions', action: 'updated',
    recordId: '8', occurredAt: '2026-11-27T07:00:00.000Z', remarks: 'Reviewed',
    previousValues: { status: 'draft' }, newValues: { status: 'active' }, ipAddress: null };
  const service = {
    async list(query) { calls.push(['list', { ...query }]); return { items: [item], filterOptions: { users: [], modules: [], actions: [] },
      pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 } }; },
    async exportRows(query) { calls.push(['export', { ...query }]); return [item]; },
  };
  const auth = { enabled: true, origin, secureCookies: false, service: { async getSession(token) {
    return sessions.get(token) ?? null;
  } } };
  const app = express();
  app.use('/api/v1/audit-logs', createAuditRoutes(auth, async id => permissions.get(String(id)) ?? [], service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  function request(path, { token, requestOrigin = origin } = {}) {
    return fetch('http://127.0.0.1:' + server.address().port + '/api/v1/audit-logs' + path, {
      headers: { Origin: requestOrigin, ...(token && { Cookie: 'iam_session=' + token }) },
    });
  }
  return { session, request, calls };
}

async function expectError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal((await response.json()).error.code, code);
}

test('audit list and export are read-only and restricted to authorized IT Admins', async t => {
  const { session, request, calls } = await fixture(t);
  const admin = session('admin', ['dashboard.admin.view']);
  const manager = session('it_manager', ['dashboard.admin.view']);
  const noGrant = session('admin');
  const temporary = session('admin', ['dashboard.admin.view'], { passwordChangeRequired: true });

  await expectError(await request('/'), 401, 'UNAUTHENTICATED');
  await expectError(await request('/', { token: manager }), 403, 'FORBIDDEN');
  await expectError(await request('/', { token: noGrant }), 403, 'FORBIDDEN');
  await expectError(await request('/', { token: temporary }), 403, 'PASSWORD_CHANGE_REQUIRED');
  await expectError(await request('/', { token: admin, requestOrigin: 'https://example.test' }), 403, 'ORIGIN_REJECTED');

  const listed = await request('/?module=subscriptions&page=1', { token: admin });
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).items[0].id, '17');
  const exported = await request('/export?module=subscriptions', { token: admin });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /spreadsheetml/);
  const workbook = new Workbook();
  await workbook.xlsx.load(Buffer.from(await exported.arrayBuffer()));
  assert.equal(workbook.getWorksheet('Audit Log').getCell('A2').text, '17');
  assert.deepEqual(calls.map(call => call[0]), ['list', 'export']);
});

test('audit query validation rejects ambiguous filters and normalizes pagination', () => {
  assert.deepEqual(readAuditQuery({ q: 'pool', from: '2026-11-01', to: '2026-11-27', userId: '2',
    module: 'licenses', action: 'allocated', sort: 'userName', direction: 'asc', page: '2', pageSize: '10' }), {
    q: 'pool', from: '2026-11-01', to: '2026-11-27', userId: 2, module: 'licenses', action: 'allocated',
    sort: 'userName', direction: 'asc', page: 2, pageSize: 10,
  });
  assert.throws(() => readAuditQuery({ from: '2026-11-28', to: '2026-11-27' }), { code: 'INVALID_AUDIT_FILTER' });
  assert.throws(() => readAuditQuery({ sort: 'previousValues' }), { code: 'INVALID_AUDIT_FILTER' });
  assert.throws(() => readAuditQuery({ pageSize: '101' }), { code: 'INVALID_AUDIT_FILTER' });
  assert.throws(() => readAuditQuery({ scope: 'all' }), { code: 'INVALID_AUDIT_FILTER' });
});

test('central audit writer recursively redacts secrets and accepts an explicit system actor', async () => {
  const input = { status: 'active', password: 'not-stored', nested: { accessToken: 'not-stored', visible: 3 },
    rows: [{ api_key: 'not-stored', name: 'safe' }] };
  assert.deepEqual(redactAuditValues(input), { status: 'active', password: '[REDACTED]',
    nested: { accessToken: '[REDACTED]', visible: 3 }, rows: [{ api_key: '[REDACTED]', name: 'safe' }] });
  let inserted;
  const table = name => ({ async insert(row) { assert.equal(name, 'audit_logs'); inserted = row; return ['88']; } });
  table.fn = { now() { return 'database-clock'; } };
  const id = await writeAuditEvent(table, { actorUserId: null, action: 'subscription_expired', module: 'subscriptions',
    recordId: 4, newValues: input, ipAddress: 'not-an-ip', remarks: 'Scheduled expiry check.' });
  assert.equal(id, '88');
  assert.equal(inserted.actor_user_id, null);
  assert.equal(inserted.ip_address, null);
  assert.equal(JSON.parse(inserted.new_values).nested.accessToken, '[REDACTED]');
  assert.equal(inserted.occurred_at, 'database-clock');
});
