'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createAccessGrantRoutes } = require('../src/modules/user-access/access-grants.routes.js');
const { readScopeInput } = require('../src/modules/user-access/access-grants.service.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');

test('role and scope APIs separate permissions and require full sessions and CSRF on writes', async t => {
  const origin = 'http://127.0.0.1:5173';
  const sessions = new Map();
  const grants = new Map();
  function session(role, permissions, flags = {}) {
    const token = newAuthToken();
    const id = String(sessions.size + 1);
    sessions.set(token, { user: { id, role }, passwordChangeRequired: false, ...flags });
    grants.set(id, permissions);
    return token;
  }
  const calls = [];
  const service = {
    async roles() { return { roles: [], permissions: [] }; },
    async updatePermissions(id, body, actor) { calls.push(['role', id, body, actor]); return { id }; },
    async scopeOptions() { return { buhs: [], divisions: [], departments: [] }; },
    async scopes() { return []; },
    async assignScope(id, body, actor) { calls.push(['add', id, body, actor]); return { id: 8 }; },
    async revokeScope(id, scopeId, body, actor) { calls.push(['revoke', id, scopeId, body, actor]); return Number(scopeId); },
  };
  const auth = { enabled: true, origin, secureCookies: false, service: { getSession: token => sessions.get(token) } };
  const app = express();
  app.use(express.json());
  app.use('/admin', createAccessGrantRoutes(auth, async (id, _role, requested) =>
    requested.filter(code => grants.get(id)?.includes(code)), service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));

  async function request(path, token, status, { method = 'GET', body, csrf = false, code } = {}) {
    const csrfToken = newAuthToken();
    const cookies = token ? ['iam_session=' + token] : [];
    if (csrf) cookies.push('iam_csrf=' + csrfToken);
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/admin' + path, {
      method,
      headers: {
        Origin: origin, ...(cookies.length && { Cookie: cookies.join('; ') }),
        ...(csrf && { 'X-CSRF-Token': csrfToken }), ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    if (code) assert.equal(data.error.code, code);
    return data;
  }
  const admin = session('admin', ['dashboard.admin.view', 'roles.manage', 'users.manage']);
  const directoryAdmin = session('admin', ['dashboard.admin.view', 'users.manage']);
  const manager = session('it_manager', ['dashboard.admin.view', 'roles.manage', 'users.manage']);
  const businessUser = session('business_user', []);
  const preview = session('admin', ['dashboard.admin.view', 'roles.manage', 'users.manage'], { developmentEmployeeCodeLogin: true });
  await request('/roles', null, 401);
  await request('/roles', manager, 403);
  await request('/users/7/scopes', businessUser, 403);
  assert.deepEqual((await request('/roles', directoryAdmin, 200)).actions, { edit: false });
  assert.deepEqual((await request('/roles', preview, 200)).actions, { edit: false });
  assert.deepEqual((await request('/roles', admin, 200)).actions, { edit: true });
  await request('/organization-scope-options', preview, 403, { code: 'DEVELOPMENT_PREVIEW_READ_ONLY' });
  await request('/organization-scope-options', directoryAdmin, 200);
  await request('/roles/2/permissions', directoryAdmin, 403, { method: 'PUT', body: {}, csrf: true });
  await request('/roles/2/permissions', admin, 403, { method: 'PUT', body: {}, code: 'CSRF_REJECTED' });
  await request('/roles/2/permissions', admin, 200, { method: 'PUT', body: {}, csrf: true });
  await request('/users/7/scopes', admin, 201, { method: 'POST', body: {}, csrf: true });
  await request('/users/7/scopes/8', admin, 403, { method: 'DELETE', code: 'CSRF_REJECTED' });
  assert.deepEqual(await request('/users/7/scopes/8', admin, 200, { method: 'DELETE', csrf: true }), { id: 8 });
  assert.deepEqual(calls.map(call => call[0]), ['role', 'add', 'revoke']);
  for (const call of calls) assert.deepEqual(call.at(-1), { actorUserId: '1', ipAddress: '127.0.0.1' });
});

test('scope input selects exactly the applicable hierarchy fields and bounds optional reasons', () => {
  assert.deepEqual(readScopeInput({ level: 'buh', buhId: '12' }),
    { level: 'buh', buhId: 12, divisionId: null, departmentId: null, reason: null });
  assert.deepEqual(readScopeInput({ level: 'division', buhId: null, divisionId: 22, reason: ' Verified. ' }),
    { level: 'division', buhId: null, divisionId: 22, departmentId: null, reason: 'Verified.' });
  for (const value of [
    { level: 'constructor', buhId: 1 }, { level: 'buh', buhId: 1, divisionId: 2 },
    { level: 'department', buhId: 1, departmentId: 2 }, { level: 'buh', buhId: null },
    { level: 'division', buhId: 1, divisionId: [3] }, { level: 'buh', buhId: 4294967296 },
    { level: 'buh', buhId: 1, role: 'admin' }, { level: 'buh', buhId: 1, reason: 'a'.repeat(256) },
  ]) assert.throws(() => readScopeInput(value), { code: 'INVALID_ACCESS_INPUT' });
});
