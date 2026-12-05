import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { createApp } from '../src/app';
import { authenticate } from '../src/middleware/authenticate';
import { authorize } from '../src/middleware/authorize';
import { errorHandler } from '../src/middleware/errorHandler';
import type { AuthHttpOptions } from '../src/modules/auth/auth.http';
import { createAuthService, hashAuthToken, hashPassword, newAuthToken } from '../src/modules/auth/auth.service';
import type { AuthAccount, AuthRepository, AuthSession, Role } from '../src/modules/auth/auth.types';
import { createDashboardRoutes } from '../src/modules/dashboard/dashboard.routes';

const ORIGIN = 'http://localhost:5173';
const AUTH = '/api/v1/auth';
const EMPLOYEE_CODE = 'SYNTHETIC-EMPLOYEE-123';
const PASSWORD = 'A synthetic passphrase for account tests';
const REPLACEMENT = 'A different passphrase for account tests';
const USER = { id: '101', email: 'example.user@example.test', displayName: 'Example User', role: 'business_user' } as const;

interface Csrf {
  cookie: string;
  token: string;
}

interface RequestOptions {
  body?: unknown;
  csrf?: Csrf;
  session?: string;
  origin?: string | null;
  method?: string;
}

interface FixtureOptions {
  temporary?: boolean;
  allowTemporary?: boolean;
  allowDevelopmentLogin?: boolean;
  secureCookies?: boolean;
}

function makeRepository(account: AuthAccount, now: () => Date) {
  const sessions = new Map<string, AuthSession>();
  const resets = new Map<string, Date>();
  const key = (tokenHash: Buffer) => tokenHash.toString('hex');

  function validReset(tokenHash: Buffer, time: Date) {
    const expiry = resets.get(key(tokenHash));
    return account.active && expiry !== undefined && expiry > time;
  }

  function replacePassword(newPasswordHash: string, time: Date) {
    account.passwordHash = newPasswordHash;
    account.mustChangePassword = false;
    account.temporaryPasswordExpiresAt = null;
    for (const session of sessions.values()) session.revokedAt = time;
    resets.clear();
  }

  const repository: AuthRepository = {
    async findAccountByEmail(email) {
      return account.user.email === email ? account : null;
    },
    async findSession(tokenHash) {
      return sessions.get(key(tokenHash)) ?? null;
    },
    async createSession(session, expectedPasswordHash, expectedDevelopmentEmployeeCode) {
      const temporary = session.passwordChangeOnly || expectedDevelopmentEmployeeCode !== undefined;
      if (!account.active || account.passwordHash !== expectedPasswordHash || account.user.id !== session.userId
        || account.mustChangePassword !== temporary
        || (expectedDevelopmentEmployeeCode !== undefined && account.employeeCode !== expectedDevelopmentEmployeeCode)
        || (temporary && (!account.temporaryPasswordExpiresAt || account.temporaryPasswordExpiresAt <= now()))) {
        return false;
      }
      sessions.set(key(session.tokenHash), { ...session, account, revokedAt: null });
      return true;
    },
    async revokeSession(tokenHash) {
      const session = sessions.get(key(tokenHash));
      if (session) session.revokedAt = now();
    },
    async completePasswordChange(userId, tokenHash, expectedHash, newHash, time, expectedCode) {
      const session = sessions.get(key(tokenHash));
      if (account.user.id !== userId || account.passwordHash !== expectedHash || account.employeeCode !== expectedCode
        || !session?.passwordChangeOnly || session.revokedAt || session.expiresAt <= time) {
        return false;
      }
      replacePassword(newHash, time);
      return true;
    },
    async findPasswordResetAccount(tokenHash, time) {
      return validReset(tokenHash, time) ? account : null;
    },
    async consumePasswordReset(tokenHash, newHash, time, expectedId, expectedCode) {
      if (!validReset(tokenHash, time) || account.user.id !== expectedId || account.employeeCode !== expectedCode) {
        return false;
      }
      replacePassword(newHash, time);
      return true;
    },
  };

  return {
    repository,
    sessions,
    issueReset(expiresAt: Date) {
      const token = newAuthToken();
      resets.set(key(hashAuthToken(token)), expiresAt);
      return token;
    },
  };
}

async function fixture(
  t: TestContext,
  { temporary = false, allowTemporary = true, allowDevelopmentLogin = false, secureCookies = false }: FixtureOptions = {},
) {
  let time = Date.UTC(2030, 0, 1);
  const now = () => new Date(time);
  const account: AuthAccount = {
    user: USER,
    employeeCode: EMPLOYEE_CODE,
    passwordHash: await hashPassword(temporary ? EMPLOYEE_CODE : PASSWORD),
    active: true,
    mustChangePassword: temporary,
    temporaryPasswordExpiresAt: temporary ? new Date(time + 5 * 60_000) : null,
  };
  const store = makeRepository(account, now);
  const config: AuthHttpOptions = {
    enabled: true,
    origin: ORIGIN,
    secureCookies,
    service: createAuthService(store.repository, {
      allowLocalTemporaryCredentials: allowTemporary,
      allowDevelopmentEmployeeCodeLogin: allowDevelopmentLogin,
      now,
    }),
  };

  const app = express();
  function protect(path: string, roles: Role[], access: Parameters<typeof authorize>[1]) {
    app.get('/api/v1/example/' + path, authenticate(config),
      authorize(roles, access, async (id, role, permission) =>
        id === USER.id && role === USER.role && permission === 'example.read'),
      (_request, response) => response.sendStatus(204));
  }
  protect('global', ['business_user'], { permission: 'example.read', scope: 'global' });
  protect('admin', ['admin'], { permission: 'example.read', scope: 'global' });
  protect('write', ['business_user'], { permission: 'example.write', scope: 'global' });
  protect('financial', ['business_user'], { permission: 'example.read', scope: 'financial' });
  protect('organization', ['business_user'], { permission: 'example.read', scope: 'organization' });
  app.use('/api/v1/dashboards', createDashboardRoutes(config, async (id, role, permissions, developmentLogin) => {
    if (id !== USER.id || role !== USER.role || account.mustChangePassword !== developmentLogin) return [];
    return permissions.filter((permission) => permission === 'dashboard.business_user.view');
  }));
  app.use(createApp(config));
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

  function request(path: string, { body, csrf, session, origin = ORIGIN, method }: RequestOptions = {}) {
    const headers = new Headers();
    if (origin !== null) headers.set('Origin', origin);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (csrf) headers.set('X-CSRF-Token', csrf.token);
    const cookies = [csrf?.cookie, session].filter(Boolean).join('; ');
    if (cookies) headers.set('Cookie', cookies);
    return fetch(base + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  const cookiePrefix = secureCookies ? '__Host-' : '';
  return {
    account,
    now,
    request,
    ...store,
    advance(milliseconds: number) { time += milliseconds; },
    async csrf(): Promise<Csrf> {
      const response = await request(AUTH + '/csrf');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      const { csrfToken } = await response.json() as { csrfToken: string };
      const cookie = findCookie(response, cookiePrefix + 'iam_csrf');
      assert.match(csrfToken, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(cookie.split('=', 2)[1], csrfToken);
      return { cookie, token: csrfToken };
    },
    async login(csrf: Csrf, password: string, passwordChangeRequired = false) {
      const response = await request(AUTH + '/login', {
        body: { email: ' Example.User@Example.test ', password }, csrf,
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { user: USER, passwordChangeRequired });
      return findCookie(response, cookiePrefix + 'iam_session');
    },
  };
}

function findCookie(response: Response, name: string) {
  const value = response.headers.getSetCookie().find((cookie) => cookie.startsWith(name + '='));
  assert.ok(value, 'Missing ' + name + ' cookie');
  assert.match(value, /;\s*HttpOnly(?:;|$)/i);
  assert.match(value, /;\s*SameSite=Strict(?:;|$)/i);
  if (name.startsWith('__Host-')) {
    assert.match(value, /;\s*Secure(?:;|$)/i);
    assert.match(value, /;\s*Path=\/(?:;|$)/i);
    assert.doesNotMatch(value, /;\s*Domain=/i);
  } else {
    assert.match(value, /;\s*Path=\/api\/v1(?:;|$)/i);
  }
  return value.split(';', 1)[0];
}

async function expectError(response: Response, status: number, code: string) {
  assert.equal(response.status, status);
  const body = await response.json() as { error: { code: string } };
  assert.equal(body.error.code, code);
}

test('login enforces origin and CSRF and logout revokes the opaque cookie', async (t) => {
  const app = await fixture(t);
  const csrf = await app.csrf();
  const body = { email: USER.email, password: PASSWORD };
  const preflight = await app.request(AUTH + '/login', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.match(preflight.headers.get('Access-Control-Allow-Headers') ?? '', /X-CSRF-Token/);
  await expectError(await app.request(AUTH + '/login', { body }), 403, 'CSRF_REJECTED');
  await expectError(await app.request(AUTH + '/login', { body, csrf, origin: null }), 403, 'CSRF_REJECTED');
  await expectError(await app.request(AUTH + '/login', { body, csrf: { ...csrf, token: newAuthToken() } }),
    403, 'CSRF_REJECTED');
  const wrongOrigin = await app.request(AUTH + '/login', { body, csrf, origin: 'http://wrong.example.test' });
  assert.equal(wrongOrigin.headers.get('Access-Control-Allow-Origin'), null);
  await expectError(wrongOrigin, 403, 'ORIGIN_REJECTED');

  assert.match(app.account.passwordHash, /^\$argon2id\$v=19\$/);
  const session = await app.login(csrf, PASSWORD);
  const token = session.split('=', 2)[1];
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(app.sessions.has(token), false);
  assert.equal(app.sessions.has(hashAuthToken(token).toString('hex')), true);
  const me = await app.request(AUTH + '/me', { session });
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { user: USER, passwordChangeRequired: false });
  assert.equal((await app.request('/api/v1/example/global', { session })).status, 204);
  for (const route of ['admin', 'write', 'financial', 'organization']) {
    await expectError(await app.request('/api/v1/example/' + route, { session }), 403, 'FORBIDDEN');
  }
  await expectError(await app.request(AUTH + '/logout', { method: 'POST', session }), 403, 'CSRF_REJECTED');
  const loggedOut = await app.request(AUTH + '/logout', { method: 'POST', csrf, session });
  assert.equal(loggedOut.status, 200);
  assert.equal(findCookie(loggedOut, 'iam_session'), 'iam_session=');
  await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
});

test('secure cookie mode uses host-only cookies restricted to HTTPS', async (t) => {
  const app = await fixture(t, { secureCookies: true });
  assert.match(await app.login(await app.csrf(), PASSWORD), /^__Host-iam_session=/);
});

test('a temporary session can change the password and cannot reach a protected route', async (t) => {
  const app = await fixture(t, { temporary: true });
  const csrf = await app.csrf();
  const session = await app.login(csrf, EMPLOYEE_CODE, true);
  const otherSession = await app.login(csrf, EMPLOYEE_CODE, true);
  const me = await app.request(AUTH + '/me', { session });
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { user: USER, passwordChangeRequired: true });
  await expectError(await app.request('/api/v1/example/global', { session }), 403, 'PASSWORD_CHANGE_REQUIRED');
  await expectError(await app.request(AUTH + '/change-password', { csrf, body: { newPassword: REPLACEMENT } }),
    401, 'UNAUTHENTICATED');
  for (const newPassword of ['too short', EMPLOYEE_CODE.toLowerCase()]) {
    await expectError(await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword } }),
      400, 'WEAK_PASSWORD');
  }
  const changed = await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword: REPLACEMENT } });
  assert.equal(changed.status, 200);
  assert.equal(findCookie(changed, 'iam_session'), 'iam_session=');
  await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
  await expectError(await app.request(AUTH + '/me', { session: otherSession }), 401, 'UNAUTHENTICATED');
  await expectError(await app.request(AUTH + '/login', { csrf, body: { email: USER.email, password: EMPLOYEE_CODE } }),
    401, 'INVALID_CREDENTIALS');
  const regularSession = await app.login(csrf, REPLACEMENT);
  assert.equal((await app.request('/api/v1/example/global', { session: regularSession })).status, 204);
});

test('opted-in employee-code sign-in grants the assigned role without changing the credential', async (t) => {
  const app = await fixture(t, { temporary: true, allowDevelopmentLogin: true });
  const originalAccount = { ...app.account };
  const csrf = await app.csrf();
  for (const password of [PASSWORD, EMPLOYEE_CODE.toLowerCase()]) {
    const response = await app.request(AUTH + '/login', { csrf, body: { email: USER.email, password } });
    assert.deepEqual(response.headers.getSetCookie(), []);
    await expectError(response, 401, 'INVALID_CREDENTIALS');
  }

  const restrictedService = createAuthService(app.repository, { allowLocalTemporaryCredentials: true, now: app.now });
  const restricted = await restrictedService.login(USER.email, EMPLOYEE_CODE);
  assert.equal(restricted.passwordChangeRequired, true);
  assert.match(restricted.token, /^[A-Za-z0-9_-]{43}$/);
  await expectError(await app.request('/api/v1/dashboards/business-user', { session: 'iam_session=' + restricted.token }),
    403, 'PASSWORD_CHANGE_REQUIRED');
  await expectError(await app.request(AUTH + '/me', { session: 'iam_session=dev.' + restricted.token }),
    401, 'UNAUTHENTICATED');

  const session = await app.login(csrf, EMPLOYEE_CODE);
  const token = session.split('=', 2)[1];
  assert.match(token, /^dev\.[A-Za-z0-9_-]{43}$/);
  const saved = app.sessions.get(hashAuthToken(token).toString('hex'));
  assert.equal(saved?.passwordChangeOnly, false);
  assert.deepEqual(saved.expiresAt, originalAccount.temporaryPasswordExpiresAt);
  assert.deepEqual(app.account, originalAccount);
  assert.equal(await restrictedService.getSession(token), null);
  await expectError(await app.request(AUTH + '/me', { session: 'iam_session=' + token.slice(4) }),
    401, 'UNAUTHENTICATED');

  const me = await app.request(AUTH + '/me', { session });
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { user: USER, passwordChangeRequired: false });
  const dashboard = await app.request('/api/v1/dashboards/business-user', { session });
  assert.equal(dashboard.status, 200);
  assert.deepEqual(await dashboard.json(), {
    user: USER, role: USER.role, capabilities: ['dashboard.business_user.view'],
  });
  await expectError(await app.request('/api/v1/dashboards/admin', { session }), 403, 'FORBIDDEN');
  await expectError(await app.request('/api/v1/example/financial', { session }), 403, 'FORBIDDEN');

  const logout = await app.request(AUTH + '/logout', { csrf, session, method: 'POST' });
  assert.equal(logout.status, 200);
  assert.equal(findCookie(logout, 'iam_session'), 'iam_session=');
  await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
});

test('opted-in employee-code credentials protect against expiry and non-Argon2 storage', async (t) => {
  const app = await fixture(t, { temporary: true, allowDevelopmentLogin: true });
  const csrf = await app.csrf();
  const body = { email: USER.email, password: EMPLOYEE_CODE };
  const passwordHash = app.account.passwordHash;
  app.account.passwordHash = EMPLOYEE_CODE;
  await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
  app.account.passwordHash = passwordHash;

  const session = await app.login(csrf, EMPLOYEE_CODE);
  app.advance(5 * 60_000);
  await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
  await expectError(await app.request('/api/v1/dashboards/business-user', { session }), 401, 'UNAUTHENTICATED');
  await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
});

test('temporary credentials fail when disabled or when their expiry is reached', async (t) => {
  const body = { email: USER.email, password: EMPLOYEE_CODE };
  const disabled = await fixture(t, { temporary: true, allowTemporary: false });
  await expectError(await disabled.request(AUTH + '/login', { csrf: await disabled.csrf(), body }),
    401, 'INVALID_CREDENTIALS');

  const expiring = await fixture(t, { temporary: true });
  const csrf = await expiring.csrf();
  const session = await expiring.login(csrf, EMPLOYEE_CODE, true);
  expiring.advance(5 * 60_000);
  await expectError(await expiring.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
  await expectError(await expiring.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
});

test('password reset consumes a valid token digest once, revokes sessions and does not enumerate accounts', async (t) => {
  const app = await fixture(t);
  const csrf = await app.csrf();
  const known = await app.request(AUTH + '/forgot-password', { csrf, body: { email: USER.email } });
  const unknown = await app.request(AUTH + '/forgot-password', { csrf, body: { email: 'missing@example.test' } });
  assert.equal(known.status, 202);
  assert.equal(unknown.status, 202);
  assert.deepEqual(await known.json(), await unknown.json());

  const session = await app.login(csrf, PASSWORD);
  const expiredToken = app.issueReset(app.now());
  await expectError(await app.request(AUTH + '/reset-password', { csrf, body: { token: expiredToken, password: REPLACEMENT } }),
    400, 'INVALID_RESET_TOKEN');
  const token = app.issueReset(new Date(app.now().getTime() + 60_000));
  await expectError(await app.request(AUTH + '/reset-password', { csrf, body: { token, password: EMPLOYEE_CODE } }),
    400, 'WEAK_PASSWORD');
  const body = { token, password: REPLACEMENT };
  const changed = await app.request(AUTH + '/reset-password', { csrf, session, body });
  assert.equal(changed.status, 200);
  assert.equal(findCookie(changed, 'iam_session'), 'iam_session=');
  await expectError(await app.request(AUTH + '/reset-password', { csrf, body }), 400, 'INVALID_RESET_TOKEN');
  await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
  await expectError(await app.request(AUTH + '/login', { csrf, body: { email: USER.email, password: PASSWORD } }),
    401, 'INVALID_CREDENTIALS');
  await app.login(csrf, REPLACEMENT);
});

test('login rate limits repeated invalid submissions', async (t) => {
  const app = await fixture(t);
  const csrf = await app.csrf();
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await expectError(await app.request(AUTH + '/login', { csrf, body: {} }), 400, 'INVALID_REQUEST');
  }
  const limited = await app.request(AUTH + '/login', { csrf, body: {} });
  assert.ok(limited.headers.get('Retry-After'));
  await expectError(limited, 429, 'RATE_LIMITED');
});
