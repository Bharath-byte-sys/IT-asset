import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import { createApiRoutes } from '../src/api';
import { errorHandler } from '../src/middleware/errorHandler';
import type { AuthHttpOptions } from '../src/modules/auth/auth.http';
import { newAuthToken } from '../src/modules/auth/auth.service';
import type { PublicUser } from '../src/modules/auth/auth.types';

const origin = 'http://localhost:5173';
const dashboardPath = '/api/v1/dashboards';
const dashboards = [
  { path: '/admin', role: 'admin', codes: [
    'dashboard.admin.view', 'users.manage', 'roles.manage', 'settings.manage', 'employees.view', 'requests.monitor',
  ] },
  { path: '/it-manager', role: 'it_manager', codes: [
    'dashboard.it_manager.view', 'subscriptions.view', 'subscriptions.create', 'subscriptions.update',
    'requests.submit', 'licenses.view', 'licenses.allocate', 'licenses.revoke', 'reports.view',
  ] },
  { path: '/business-user', role: 'business_user', codes: ['dashboard.business_user.view'] },
] as const;

async function expectError(response: Response, status: number, code: string) {
  assert.equal(response.status, status);
  const body = await response.json() as { error: { code: string } };
  assert.equal(body.error.code, code);
}

test('each dashboard requires a full session, its own role, and its own permission', async (t) => {
  const accounts = dashboards.map(({ role }, index) => ({
    token: newAuthToken(),
    user: { id: String(index + 1), email: role + '@example.test', displayName: 'Example ' + role, role },
  }));
  const changePasswordToken = newAuthToken();
  const sessions = new Map<string, { user: PublicUser; passwordChangeRequired: boolean }>();
  for (const { token, user } of accounts) {
    sessions.set(token, { user, passwordChangeRequired: false });
  }
  sessions.set(changePasswordToken, { user: accounts[0].user, passwordChangeRequired: true });

  const unexpectedAuthCall = async () => assert.fail('Dashboard request called an unrelated auth service method.');
  const auth: AuthHttpOptions = {
    enabled: true,
    origin,
    secureCookies: false,
    service: {
      login: unexpectedAuthCall,
      logout: unexpectedAuthCall,
      changePassword: unexpectedAuthCall,
      resetPassword: unexpectedAuthCall,
      async getSession(token) { return token ? sessions.get(token) ?? null : null; },
    },
  };

  const grants = dashboards.map(({ codes }, index) => [
    ...codes,
    dashboards[(index + 1) % dashboards.length].codes[0],
    'finance.report',
  ]);
  let permissionReads = 0;
  const app = express();
  app.use('/api/v1', createApiRoutes(auth, async (userId, role) => {
    permissionReads += 1;
    const index = accounts.findIndex(({ user }) => user.id === userId && user.role === role);
    assert.ok(index >= 0);
    return grants[index];
  }));
  app.use(errorHandler);
  const server = createServer(app);
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;

  function request(path: string, token?: string, requestOrigin = origin, method = 'GET') {
    const headers = new Headers({ Origin: requestOrigin });
    if (token) headers.set('Cookie', 'iam_session=' + token);
    return fetch(base + dashboardPath + path, { method, headers });
  }

  const businessPath = dashboards[2].path;
  const preflight = await request(businessPath, undefined, origin, 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), 'true');
  const rejectedOrigin = await request(businessPath, accounts[2].token, 'http://example.test');
  assert.equal(rejectedOrigin.headers.get('Access-Control-Allow-Origin'), null);
  await expectError(rejectedOrigin, 403, 'ORIGIN_REJECTED');

  for (const [index, { path, role, codes }] of dashboards.entries()) {
    const readsBeforeRejection = permissionReads;
    await expectError(await request(path), 401, 'UNAUTHENTICATED');
    await expectError(await request(path, changePasswordToken), 403, 'PASSWORD_CHANGE_REQUIRED');
    for (const account of accounts.filter(({ user }) => user.role !== role)) {
      await expectError(await request(path, account.token), 403, 'FORBIDDEN');
    }
    assert.equal(permissionReads, readsBeforeRejection);

    const { token, user } = accounts[index];
    const result = await request(path, token);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await result.json(), { user, role, capabilities: codes });

    // A matching role still receives a 403 once its dashboard grant is absent.
    grants[index] = grants[index].filter((permission) => permission !== codes[0]);
    await expectError(await request(path, token), 403, 'FORBIDDEN');
  }
});
