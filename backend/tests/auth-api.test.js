'use strict';

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("node:http");
const test = require("node:test");
const express = require("express");
const { createApp } = require("../src/app.js");
const { authenticate } = require("../src/middleware/authenticate.js");
const { authorize } = require("../src/middleware/authorize.js");
const { errorHandler } = require("../src/middleware/errorHandler.js");
const { createAuthService, hashAuthToken, hashPassword, newAuthToken, verifyPassword } = require("../src/modules/auth/auth.service.js");
const { isDirectLoopbackRequest } = require("../src/modules/auth/auth.local-http.js");
const { createPasswordResetLinkBuilder, PASSWORD_RESET_LIFETIME_SECONDS } = require("../src/modules/auth/auth.recovery.js");
const { createDashboardRoutes } = require("../src/modules/dashboard/dashboard.routes.js");
const ORIGIN = 'http://127.0.0.1:5173';
const AUTH = '/api/v1/auth';
const EMPLOYEE_CODE = 'SYNTHETIC-EMPLOYEE-123';
const PASSWORD = 'A synthetic passphrase for account tests';
const REPLACEMENT = 'A different passphrase for account tests';
const USER = { id: '101', email: 'example.user@example.test', displayName: 'Example User', role: 'business_user' };
function makeRepository(account, now) {
    const sessions = new Map();
    const resets = new Map();
    const recoveryLookups = [];
    const key = (tokenHash) => tokenHash.toString('hex');
    function validReset(tokenHash, time) {
        const expiry = resets.get(key(tokenHash));
        return account.active && expiry !== undefined && expiry > time;
    }
    function temporaryStateMatches(time, recovery) {
        if (!account.temporaryPasswordExpiresAt)
            return false;
        if (!recovery)
            return account.temporaryPasswordExpiresAt > time;
        return (recovery.mode === 'preview' || account.temporaryPasswordExpiresAt <= time)
            && account.employeeCode === recovery.employeeCode
            && account.roleId === recovery.roleId && account.user.email === recovery.email;
    }
    function replacePassword(newPasswordHash, time) {
        account.passwordHash = newPasswordHash;
        account.mustChangePassword = false;
        account.temporaryPasswordExpiresAt = null;
        for (const session of sessions.values())
            session.revokedAt = time;
        resets.clear();
    }
    const repository = {
        async findAccountByEmail(email) {
            return account.linked && account.user.email === email ? account : null;
        },
        async findSession(tokenHash) {
            return sessions.get(key(tokenHash)) ?? null;
        },
        async createSession(session, expectedPasswordHash, recovery) {
            if (!account.active || account.passwordHash !== expectedPasswordHash || account.user.id !== session.userId
                || account.mustChangePassword !== session.passwordChangeOnly
                || (session.passwordChangeOnly && !temporaryStateMatches(now(), recovery))) {
                return false;
            }
            sessions.set(key(session.tokenHash), { ...session, account, revokedAt: null });
            return true;
        },
        async revokeSession(tokenHash) {
            const session = sessions.get(key(tokenHash));
            if (session)
                session.revokedAt = now();
        },
        async completePasswordChange(userId, tokenHash, expectedHash, newHash, time, expectedCode, recovery) {
            const session = sessions.get(key(tokenHash));
            if (account.user.id !== userId || account.passwordHash !== expectedHash || account.employeeCode !== expectedCode
                || !temporaryStateMatches(time, recovery)
                || !session?.passwordChangeOnly || session.revokedAt || session.expiresAt <= time) {
                return false;
            }
            replacePassword(newHash, time);
            return true;
        },
        async replaceVerifiedPermanentPassword(userId, expectedHash, newHash, identity) {
            if (!account.active || account.mustChangePassword || account.temporaryPasswordExpiresAt !== null
                || account.user.id !== userId || account.passwordHash !== expectedHash || account.user.email !== identity.email
                || account.roleId !== identity.roleId || account.employeeCode !== identity.employeeCode) return false;
            replacePassword(newHash, now());
            return true;
        },
        async issuePasswordReset(email, tokenHash) {
            recoveryLookups.push(email);
            if (email !== account.user.email || !account.active || [...resets.values()].some(expiry => expiry > now()))
                return null;
            resets.clear();
            resets.set(key(tokenHash), new Date(now().getTime() + PASSWORD_RESET_LIFETIME_SECONDS * 1000));
            return account.user.email;
        },
        async cancelPasswordReset(tokenHash) {
            resets.delete(key(tokenHash));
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
        recoveryLookups,
        resets,
        issueReset(expiresAt) {
            const token = newAuthToken();
            resets.set(key(hashAuthToken(token)), expiresAt);
            return token;
        },
    };
}
async function fixtureState(user, temporary) {
    let time = Date.UTC(2030, 0, 1);
    const now = () => new Date(time);
    const account = {
        user,
        roleId: '1',
        linked: true,
        employeeCode: EMPLOYEE_CODE,
        passwordHash: await hashPassword(temporary ? EMPLOYEE_CODE : PASSWORD),
        active: true,
        mustChangePassword: temporary,
        temporaryPasswordExpiresAt: temporary ? new Date(time + 5 * 60_000) : null,
    };
    return {
        account,
        now,
        store: makeRepository(account, now),
        advance(milliseconds) { time += milliseconds; },
    };
}
async function fixture(t, {
    temporary = false, allowTemporary = true, secureCookies = false,
    user = USER, deliverPasswordReset,
    isApprovedLocalAccount, developmentPreview = false, employeeCodePasswordsEnabled = false,
    state,
} = {}) {
    const persisted = state ?? await fixtureState(user, temporary);
    const { account, now, store, advance } = persisted;
    let previewEnabled = developmentPreview;
    const config = {
        enabled: true,
        employeeCodePasswordsEnabled,
        origin: ORIGIN,
        secureCookies,
        allowLocalRecovery: isApprovedLocalAccount ? request => isDirectLoopbackRequest(request, '127.0.0.1', ORIGIN) : undefined,
        allowDevelopmentPreview: request => previewEnabled && isDirectLoopbackRequest(request, '127.0.0.1', ORIGIN),
        service: createAuthService(store.repository, {
            allowLocalTemporaryCredentials: allowTemporary,
            isApprovedLocalAccount,
            allowDevelopmentPreview: developmentPreview,
            deliverPasswordReset,
            now,
        }),
    };
    const app = express();
    function protect(path, roles, access) {
        app.get('/api/v1/example/' + path, authenticate(config), authorize(roles, access, async (id, role, permission) => id === USER.id && role === USER.role && permission === 'example.read'), (_request, response) => response.sendStatus(204));
    }
    protect('global', ['business_user'], { permission: 'example.read', scope: 'global' });
    protect('admin', ['admin'], { permission: 'example.read', scope: 'global' });
    protect('write', ['business_user'], { permission: 'example.write', scope: 'global' });
    protect('financial', ['business_user'], { permission: 'example.read', scope: 'financial' });
    protect('organization', ['business_user'], { permission: 'example.read', scope: 'organization' });
    app.use('/api/v1/dashboards', createDashboardRoutes(config, async (id, role, permissions, developmentLogin) => {
        if (id !== account.user.id || role !== account.user.role || account.mustChangePassword !== developmentLogin)
            return [];
        return permissions.filter(permission => permission === 'dashboard.' + role + '.view'
            || (developmentLogin && ['employees.view', 'users.manage', 'reports.view', 'subscriptions.create'].includes(permission)));
    }, async () => false, undefined, undefined, undefined, async () => undefined));
    app.use(createApp(config));
    app.use(errorHandler);
    const server = createServer(app);
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    t.after(() => new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
    }));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = 'http://127.0.0.1:' + address.port;
    function request(path, { body, csrf, session, origin = ORIGIN, method, extraHeaders } = {}) {
        const headers = new Headers(extraHeaders);
        if (!headers.has('Sec-Fetch-Site'))
            headers.set('Sec-Fetch-Site', 'same-site');
        if (origin !== null)
            headers.set('Origin', origin);
        if (body !== undefined)
            headers.set('Content-Type', 'application/json');
        if (csrf)
            headers.set('X-CSRF-Token', csrf.token);
        const cookies = [csrf?.cookie, session].filter(Boolean).join('; ');
        if (cookies)
            headers.set('Cookie', cookies);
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
        advance,
        state: persisted,
        disablePreview() { previewEnabled = false; },
        async csrf() {
            const response = await request(AUTH + '/csrf');
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('Cache-Control'), 'no-store');
            const { csrfToken } = await response.json();
            const cookie = findCookie(response, cookiePrefix + 'iam_csrf');
            assert.match(csrfToken, /^[A-Za-z0-9_-]{43}$/);
            assert.equal(cookie.split('=', 2)[1], csrfToken);
            return { cookie, token: csrfToken };
        },
        async login(csrf, password, passwordChangeRequired = false, preview = false) {
            const response = await request(AUTH + '/login', {
                body: { email: ' Example.User@Example.test ', password }, csrf,
            });
            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), { user: account.user, passwordChangeRequired, ...(preview ? { developmentPreview: true } : {}), ...(employeeCodePasswordsEnabled ? { employeeCodesHidden: true } : {}) });
            return findCookie(response, cookiePrefix + 'iam_session');
        },
    };
}
function findCookie(response, name) {
    const value = response.headers.getSetCookie().find((cookie) => cookie.startsWith(name + '='));
    assert.ok(value, 'Missing ' + name + ' cookie');
    assert.match(value, /;\s*HttpOnly(?:;|$)/i);
    assert.match(value, /;\s*SameSite=Strict(?:;|$)/i);
    if (name.startsWith('__Host-')) {
        assert.match(value, /;\s*Secure(?:;|$)/i);
        assert.match(value, /;\s*Path=\/(?:;|$)/i);
        assert.doesNotMatch(value, /;\s*Domain=/i);
    }
    else {
        assert.match(value, /;\s*Path=\/api\/v1(?:;|$)/i);
    }
    return value.split(';', 1)[0];
}
async function expectError(response, status, code) {
    assert.equal(response.status, status);
    const body = await response.json();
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
    await expectError(await app.request(AUTH + '/login', { body, csrf: { ...csrf, token: newAuthToken() } }), 403, 'CSRF_REJECTED');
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
test('login-page password change uses verified email, rotates the hash and ends all old sessions', async t => {
    const app = await fixture(t);
    const csrf = await app.csrf();
    const path = AUTH + '/change-password-with-credentials';
    const session = await app.login(csrf, PASSWORD);
    const otherSession = await app.login(csrf, PASSWORD);
    const reset = app.issueReset(new Date(app.now().getTime() + 60_000));
    const body = { email: ' ' + USER.email.toUpperCase() + ' ', oldPassword: PASSWORD,
        newPassword: REPLACEMENT, confirmPassword: REPLACEMENT };
    const oldHash = app.account.passwordHash;
    const changed = await app.request(path, { body, csrf });
    assert.equal(changed.status, 200);
    assert.equal(findCookie(changed, 'iam_session'), 'iam_session=');
    assert.notEqual(app.account.passwordHash, oldHash);
    assert.ok(await verifyPassword(app.account.passwordHash, REPLACEMENT));
    for (const stale of [session, otherSession]) {
        await expectError(await app.request(AUTH + '/me', { session: stale }), 401, 'UNAUTHENTICATED');
    }
    await expectError(await app.request(AUTH + '/reset-password', { csrf, body: { token: reset, password: PASSWORD } }), 400, 'INVALID_RESET_TOKEN');
    await expectError(await app.request(AUTH + '/login', { csrf, body: { email: USER.email, password: PASSWORD } }), 401, 'INVALID_CREDENTIALS');
    const current = await app.login(csrf, REPLACEMENT);
    assert.equal((await app.request(AUTH + '/me', { session: current })).status, 200);
});

test('login-page password change enforces password policy and keeps temporary credentials on their existing path', async t => {
    const app = await fixture(t);
    const csrf = await app.csrf();
    const path = AUTH + '/change-password-with-credentials';
    const oldHash = app.account.passwordHash;
    const body = { email: USER.email, oldPassword: PASSWORD, newPassword: REPLACEMENT, confirmPassword: REPLACEMENT };
    await expectError(await app.request(path, { body }), 403, 'CSRF_REJECTED');
    await expectError(await app.request(path, { body, csrf, origin: 'https://unrelated.example.test' }), 403, 'ORIGIN_REJECTED');
    await expectError(await app.request(path, { body: { ...body, confirmPassword: PASSWORD }, csrf }), 400, 'PASSWORD_CONFIRMATION_MISMATCH');
    for (const change of [{ email: 'unknown@example.test' }, { oldPassword: REPLACEMENT }]) {
        await expectError(await app.request(path, { body: { ...body, ...change }, csrf }), 401, 'INVALID_CREDENTIALS');
    }
    assert.equal(app.account.passwordHash, oldHash);
    for (const newPassword of [PASSWORD, EMPLOYEE_CODE.toLowerCase(), 'short']) {
        const body = { email: USER.email, oldPassword: PASSWORD, newPassword, confirmPassword: newPassword };
        await expectError(await app.request(path, { body, csrf }), 400, 'WEAK_PASSWORD');
    }
    assert.equal(app.account.passwordHash, oldHash);
    const temporary = await fixture(t, { temporary: true, isApprovedLocalAccount: async () => true });
    const temporaryCsrf = await temporary.csrf();
    for (const expired of [false, true]) {
        if (expired) temporary.advance(6 * 60_000);
        const body = { email: USER.email, oldPassword: EMPLOYEE_CODE, newPassword: REPLACEMENT, confirmPassword: REPLACEMENT };
        await expectError(await temporary.request(path, { body, csrf: temporaryCsrf }), 401, 'INVALID_CREDENTIALS');
    }
});

test('the sign-in and login-page change endpoints share their credential verification rate limit', async t => {
    const app = await fixture(t);
    const csrf = await app.csrf();
    for (let attempt = 0; attempt < 8; attempt += 1) {
        const path = attempt % 2 ? '/change-password-with-credentials' : '/login';
        await expectError(await app.request(AUTH + path, { csrf, body: {} }), 400, 'INVALID_REQUEST');
    }
    for (const path of ['/change-password-with-credentials', '/login']) {
        await expectError(await app.request(AUTH + path, { csrf, body: {} }), 429, 'RATE_LIMITED');
    }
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
    await expectError(await app.request(AUTH + '/change-password', { csrf, body: { newPassword: REPLACEMENT } }), 401, 'UNAUTHENTICATED');
    for (const newPassword of ['too short', EMPLOYEE_CODE.toLowerCase()]) {
        await expectError(await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword } }), 400, 'WEAK_PASSWORD');
    }
    const changed = await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword: REPLACEMENT } });
    assert.equal(changed.status, 200);
    assert.equal(findCookie(changed, 'iam_session'), 'iam_session=');
    await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
    await expectError(await app.request(AUTH + '/me', { session: otherSession }), 401, 'UNAUTHENTICATED');
    await expectError(await app.request(AUTH + '/login', { csrf, body: { email: USER.email, password: EMPLOYEE_CODE } }), 401, 'INVALID_CREDENTIALS');
    const regularSession = await app.login(csrf, REPLACEMENT);
    assert.equal((await app.request('/api/v1/example/global', { session: regularSession })).status, 204);
});
test('expired local recovery verifies the stored credential and permits only password change', async (t) => {
    const admin = { ...USER, role: 'admin' };
    let approved = true;
    const isApprovedLocalAccount = async (code, role) => approved && code === EMPLOYEE_CODE && role === admin.role;
    const app = await fixture(t, { temporary: true, user: admin, isApprovedLocalAccount });
    app.advance(5 * 60_000);
    const originalExpiry = app.account.temporaryPasswordExpiresAt;
    const csrf = await app.csrf();
    const body = { email: admin.email, password: EMPLOYEE_CODE };

    for (const options of [
        { body, extraHeaders: { 'X-Original-Host': 'public.example.test' } },
        { body, extraHeaders: { 'Sec-Fetch-Site': 'same-origin' } },
        { body: { ...body, password: PASSWORD } },
    ]) {
        const response = await app.request(AUTH + '/login', { csrf, ...options });
        assert.deepEqual(response.headers.getSetCookie(), []);
        await expectError(response, 401, 'INVALID_CREDENTIALS');
    }
    approved = false;
    await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
    approved = true;
    const session = await app.login(csrf, EMPLOYEE_CODE, true);
    const otherSession = await app.login(csrf, EMPLOYEE_CODE, true);
    assert.equal(app.account.temporaryPasswordExpiresAt, originalExpiry);
    assert.equal([...app.sessions.values()].every(value => value.passwordChangeOnly), true);
    assert.equal([...app.sessions.values()][0].expiresAt.getTime() - app.now().getTime(), 15 * 60_000);
    const token = session.split('=', 2)[1];
    assert.equal(token.startsWith('local-recovery.'), true);
    const restarted = createAuthService(app.repository, { allowLocalTemporaryCredentials: true, isApprovedLocalAccount, now: app.now });
    assert.equal(await restarted.getSession(token, { recovery: true }), null);

    const me = await app.request(AUTH + '/me', { session });
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), { user: admin, passwordChangeRequired: true });
    await expectError(await app.request(AUTH + '/me', { session, extraHeaders: { Via: '1.1 proxy' } }), 401, 'UNAUTHENTICATED');
    await expectError(await app.request('/api/v1/dashboards/admin', { session }), 401, 'UNAUTHENTICATED');
    await expectError(await app.request('/api/v1/employees', { session }), 401, 'UNAUTHENTICATED');
    await expectError(await app.request(AUTH + '/change-password', { session, body: { newPassword: REPLACEMENT } }), 403, 'CSRF_REJECTED');
    await expectError(await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword: EMPLOYEE_CODE } }), 400, 'WEAK_PASSWORD');
    await expectError(await app.request(AUTH + '/change-password', {
        csrf, session, body: { newPassword: REPLACEMENT }, extraHeaders: { 'X-Real-IP': '192.0.2.1' },
    }), 401, 'UNAUTHENTICATED');
    assert.equal((await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword: REPLACEMENT } })).status, 200);
    assert.equal(app.account.mustChangePassword, false);
    assert.equal(app.account.temporaryPasswordExpiresAt, null);
    assert.equal(await verifyPassword(app.account.passwordHash, REPLACEMENT), true);
    await expectError(await app.request(AUTH + '/me', { session: otherSession }), 401, 'UNAUTHENTICATED');
    await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
    const permanentSession = await app.login(csrf, REPLACEMENT);
    assert.equal((await app.request('/api/v1/dashboards/admin', { session: permanentSession })).status, 200);
    await expectError(await app.request('/api/v1/dashboards/it-manager', { session: permanentSession }), 403, 'FORBIDDEN');
});

test('local recovery rejects missing, inactive, non-Argon2, and expired recovery sessions', async (t) => {
    const app = await fixture(t, { temporary: true, isApprovedLocalAccount: async () => true });
    app.advance(5 * 60_000);
    const csrf = await app.csrf();
    const body = { email: USER.email, password: EMPLOYEE_CODE };
    await expectError(await app.request(AUTH + '/login', { csrf, body: { ...body, email: 'unknown@example.test' } }), 401, 'INVALID_CREDENTIALS');
    app.account.linked = false;
    await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
    app.account.linked = true;
    app.account.active = false;
    await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
    app.account.active = true;
    const originalHash = app.account.passwordHash;
    app.account.passwordHash = EMPLOYEE_CODE;
    await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
    app.account.passwordHash = originalHash;
    const session = await app.login(csrf, EMPLOYEE_CODE, true);
    app.advance(15 * 60_000);
    await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
    await expectError(await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword: REPLACEMENT } }), 401, 'UNAUTHENTICATED');
});

const previewRoles = [
    ['admin', 'admin', 'employees.view'],
    ['it_manager', 'it-manager', 'reports.view'],
    ['business_user', 'business-user'],
];
for (const [role, path, readCapability] of previewRoles) {
    test('expired temporary credentials open only the read-only ' + role + ' preview', async (t) => {
        const user = { ...USER, role };
        const isApprovedLocalAccount = async (code, assignedRole) => code === EMPLOYEE_CODE && assignedRole === role;
        const app = await fixture(t, { temporary: true, user, isApprovedLocalAccount, developmentPreview: true });
        app.advance(5 * 60_000);
        const originalAccount = { ...app.account };
        const csrf = await app.csrf();
        const session = await app.login(csrf, EMPLOYEE_CODE, false, true);
        assert.deepEqual(app.account, originalAccount);
        assert.equal([...app.sessions.values()][0].passwordChangeOnly, true);
        const me = await app.request(AUTH + '/me', { session });
        assert.deepEqual(await me.json(), { user, passwordChangeRequired: false, developmentPreview: true });
        const result = await app.request('/api/v1/dashboards/' + path, { session });
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), {
            user, role, capabilities: ['dashboard.' + role + '.view', ...(readCapability ? [readCapability] : [])],
            ...(role === 'business_user' ? { organizationScopeConfigured: false } : {}),
        });
        for (const [, otherPath] of previewRoles.filter(([, other]) => other !== path)) {
            await expectError(await app.request('/api/v1/dashboards/' + otherPath, { session }), 403, 'FORBIDDEN');
        }
        await expectError(await app.request(AUTH + '/me', { session, extraHeaders: { Via: '1.1 proxy' } }), 401, 'UNAUTHENTICATED');
        await expectError(await app.request(AUTH + '/change-password', {
            session, csrf, body: { newPassword: REPLACEMENT },
        }), 401, 'UNAUTHENTICATED');
        assert.deepEqual(app.account, originalAccount);

        const token = session.split('=', 2)[1];
        const restarted = createAuthService(app.repository, { allowDevelopmentPreview: true, isApprovedLocalAccount, now: app.now });
        assert.equal(await restarted.getSession(token, { preview: true }), null);
        app.disablePreview();
        await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
        await expectError(await app.request('/api/v1/dashboards/' + path, { session }), 401, 'UNAUTHENTICATED');
        await app.login(csrf, EMPLOYEE_CODE, true);
    });
}

test('preview requires Argon2, approved active enrollment, CSRF, and direct loopback', async (t) => {
    let approved = true;
    const app = await fixture(t, { temporary: true, developmentPreview: true, isApprovedLocalAccount: async () => approved });
    app.advance(5 * 60_000);
    const csrf = await app.csrf();
    const body = { email: USER.email, password: EMPLOYEE_CODE };
    await expectError(await app.request(AUTH + '/login', { body }), 403, 'CSRF_REJECTED');
    await expectError(await app.request(AUTH + '/login', { csrf, body: { ...body, password: PASSWORD } }), 401, 'INVALID_CREDENTIALS');
    await expectError(await app.request(AUTH + '/login', { csrf, body: { ...body, email: 'unknown@example.test' } }), 401, 'INVALID_CREDENTIALS');
    await expectError(await app.request(AUTH + '/login', { csrf, body, extraHeaders: { 'Sec-Fetch-Site': 'same-origin' } }), 401, 'INVALID_CREDENTIALS');
    app.account.active = false;
    await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
    app.account.active = true;
    app.account.linked = false;
    await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
    app.account.linked = true;
    approved = false;
    await expectError(await app.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
    assert.equal(app.sessions.size, 0);
});

test('permanent passwords still create ordinary sessions with preview enabled', async (t) => {
    const app = await fixture(t, { developmentPreview: true, isApprovedLocalAccount: async () => true });
    const csrf = await app.csrf();
    await expectError(await app.request(AUTH + '/login', { csrf, body: { email: USER.email, password: EMPLOYEE_CODE } }), 401, 'INVALID_CREDENTIALS');
    const session = await app.login(csrf, PASSWORD);
    app.disablePreview();
    const me = await app.request(AUTH + '/me', { session });
    assert.deepEqual(await me.json(), { user: USER, passwordChangeRequired: false });
});

test('temporary credentials fail when disabled or when their expiry is reached', async (t) => {
    const body = { email: USER.email, password: EMPLOYEE_CODE };
    const disabled = await fixture(t, { temporary: true, allowTemporary: false });
    await expectError(await disabled.request(AUTH + '/login', { csrf: await disabled.csrf(), body }), 401, 'INVALID_CREDENTIALS');
    const expiring = await fixture(t, { temporary: true });
    const csrf = await expiring.csrf();
    const session = await expiring.login(csrf, EMPLOYEE_CODE, true);
    expiring.advance(5 * 60_000);
    await expectError(await expiring.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
    await expectError(await expiring.request(AUTH + '/login', { csrf, body }), 401, 'INVALID_CREDENTIALS');
});
test('retirement rejects prior Preview and code-recovery cookies without changing temporary accounts', async (t) => {
    const before = await fixture(t, {
        temporary: true,
        developmentPreview: true,
        employeeCodePasswordsEnabled: true,
        isApprovedLocalAccount: async () => true,
    });
    before.advance(5 * 60_000);
    const csrf = await before.csrf();
    const login = { email: USER.email, password: EMPLOYEE_CODE };
    const preview = await before.login(csrf, EMPLOYEE_CODE, false, true);
    const recoveryLogin = await before.request(AUTH + '/login', { csrf, body: { ...login, purpose: 'password-change' } });
    assert.equal(recoveryLogin.status, 200);
    assert.deepEqual(await recoveryLogin.json(), { user: USER, passwordChangeRequired: true, employeeCodesHidden: true });
    const recovery = findCookie(recoveryLogin, 'iam_session');
    assert.match(preview, /^iam_session=dev-preview\./);
    assert.match(recovery, /^iam_session=local-recovery\./);
    assert.equal((await before.request(AUTH + '/me', { session: preview })).status, 200);
    assert.equal((await before.request(AUTH + '/me', { session: recovery })).status, 200);
    const originalAccount = { ...before.account };

    const after = await fixture(t, { state: before.state, allowTemporary: false });
    const freshCsrf = await after.csrf();
    for (const session of [preview, recovery]) {
        await expectError(await after.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
        await expectError(await after.request('/api/v1/dashboards/business-user', { session }), 401, 'UNAUTHENTICATED');
        await expectError(await after.request(AUTH + '/change-password', {
            csrf: freshCsrf, session, body: { newPassword: REPLACEMENT },
        }), 401, 'UNAUTHENTICATED');
    }
    for (const body of [login, { ...login, purpose: 'password-change' }]) {
        const response = await after.request(AUTH + '/login', { csrf: freshCsrf, body });
        assert.deepEqual(response.headers.getSetCookie(), []);
        await expectError(response, 401, 'INVALID_CREDENTIALS');
    }
    assert.deepEqual(after.account, originalAccount);
    assert.equal(after.sessions.size, 2);
    assert.ok([...after.sessions.values()].every(session => session.revokedAt === null));
});
test('password reset consumes a valid token digest once, revokes sessions and does not enumerate accounts', async (t) => {
    const app = await fixture(t);
    const csrf = await app.csrf();
    const known = await app.request(AUTH + '/forgot-password', { csrf, body: { email: USER.email } });
    const unknown = await app.request(AUTH + '/forgot-password', { csrf, body: { email: 'missing@example.test' } });
    assert.equal(known.status, 202);
    assert.equal(unknown.status, 202);
    assert.deepEqual(await known.json(), await unknown.json());
    assert.equal(app.recoveryLookups.length, 0);
    assert.equal(app.resets.size, 0);
    const session = await app.login(csrf, PASSWORD);
    const expiredToken = app.issueReset(app.now());
    await expectError(await app.request(AUTH + '/reset-password', { csrf, body: { token: expiredToken, password: REPLACEMENT } }), 400, 'INVALID_RESET_TOKEN');
    const token = app.issueReset(new Date(app.now().getTime() + 60_000));
    await expectError(await app.request(AUTH + '/reset-password', { csrf, body: { token, password: EMPLOYEE_CODE } }), 400, 'WEAK_PASSWORD');
    const body = { token, password: REPLACEMENT };
    const changed = await app.request(AUTH + '/reset-password', { csrf, session, body });
    assert.equal(changed.status, 200);
    assert.equal(findCookie(changed, 'iam_session'), 'iam_session=');
    await expectError(await app.request(AUTH + '/reset-password', { csrf, body }), 400, 'INVALID_RESET_TOKEN');
    await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
    await expectError(await app.request(AUTH + '/login', { csrf, body: { email: USER.email, password: PASSWORD } }), 401, 'INVALID_CREDENTIALS');
    await app.login(csrf, REPLACEMENT);
});
test('protected recovery delivery feeds a one-time reset and an authorized Admin sign-in', { timeout: 10000 }, async (t) => {
    const admin = { ...USER, role: 'admin' };
    const buildResetLink = createPasswordResetLinkBuilder(ORIGIN);
    const deliveries = [];
    let delivered;
    const app = await fixture(t, {
        user: admin,
        async deliverPasswordReset({ email, token }) {
            deliveries.push({ to: email, resetUrl: buildResetLink(token) });
            delivered?.();
        },
    });
    const csrf = await app.csrf();
    const session = await app.login(csrf, PASSWORD);
    const forgot = (email) => app.request(AUTH + '/forgot-password', { csrf, body: { email } });
    await expectError(await forgot('not-an-email'), 400, 'INVALID_REQUEST');
    const unknown = await forgot('nobody@example.test');
    assert.equal(unknown.status, 202);
    const delivery = new Promise(resolve => { delivered = resolve; });
    const known = await forgot(' Example.User@Example.test ');
    assert.equal(known.status, 202);
    assert.equal(known.headers.get('cache-control'), 'no-store');
    assert.deepEqual(known.headers.getSetCookie(), []);
    const receipt = await known.json();
    assert.deepEqual(receipt, await unknown.json());
    assert.deepEqual(Object.keys(receipt), ['message']);
    await delivery;
    assert.equal(deliveries.length, 1);

    const { to, resetUrl } = deliveries[0];
    assert.equal(to, admin.email);
    const link = new URL(resetUrl);
    assert.equal(link.origin, ORIGIN);
    assert.equal(link.pathname, '/reset-password');
    assert.equal(link.search, '');
    const token = new URLSearchParams(link.hash.slice(1)).get('token');
    assert.ok(token?.length === 43, 'Transport must receive a reset token');
    assert.equal(JSON.stringify(receipt).includes(token), false);
    const expiry = app.resets.get(hashAuthToken(token).toString('hex'));
    assert.equal(app.resets.size, 1);
    assert.equal(expiry?.getTime() - app.now().getTime(), 15 * 60_000);

    const duplicate = await forgot(admin.email);
    assert.equal(duplicate.status, 202);
    assert.deepEqual(await duplicate.json(), receipt);
    const reset = (value, password = REPLACEMENT) =>
        app.request(AUTH + '/reset-password', { csrf, session, body: { token: value, password } });
    await expectError(await reset(newAuthToken()), 400, 'INVALID_RESET_TOKEN');
    assert.equal((await reset(token)).status, 200);
    assert.equal(deliveries.length, 1);
    assert.equal(app.resets.size, 0);
    assert.equal(app.account.passwordHash.startsWith('$argon2id$'), true);
    assert.equal(await verifyPassword(app.account.passwordHash, REPLACEMENT), true);
    await expectError(await reset(token), 400, 'INVALID_RESET_TOKEN');
    await expectError(await app.request(AUTH + '/me', { session }), 401, 'UNAUTHENTICATED');
    const newSession = await app.login(csrf, REPLACEMENT);
    const dashboard = await app.request('/api/v1/dashboards/admin', { session: newSession });
    assert.equal(dashboard.status, 200);
    assert.deepEqual(await dashboard.json(), {
        user: admin, role: 'admin', capabilities: ['dashboard.admin.view'],
    });
    await expectError(await app.request('/api/v1/dashboards/it-manager', { session: newSession }), 403, 'FORBIDDEN');
});

test('recovery endpoints limit repeated requests independently', async (t) => {
    const app = await fixture(t);
    const csrf = await app.csrf();
    for (const [path, body, rejected] of [
        ['/forgot-password', { email: 'nobody@example.test' }, 202],
        ['/reset-password', { token: newAuthToken(), password: REPLACEMENT }, 400],
    ]) {
        for (let attempt = 0; attempt < 5; attempt += 1)
            assert.equal((await app.request(AUTH + path, { csrf, body })).status, rejected);
        await expectError(await app.request(AUTH + path, { csrf, body }), 429, 'RATE_LIMITED');
    }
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

for (const expired of [false, true]) {
    test('explicit password setup bypasses Preview with an ' + (expired ? 'expired' : 'unexpired') + ' temporary Admin credential', async (t) => {
        const admin = { ...USER, role: 'admin' };
        const app = await fixture(t, { temporary: true, user: admin, developmentPreview: true, isApprovedLocalAccount: async () => true });
        if (expired) app.advance(5 * 60_000);
        const csrf = await app.csrf();
        const preview = await app.login(csrf, EMPLOYEE_CODE, false, true);
        const body = { email: admin.email, password: EMPLOYEE_CODE, purpose: 'password-change' };
        await expectError(await app.request(AUTH + '/login', { body }), 403, 'CSRF_REJECTED');
        await expectError(await app.request(AUTH + '/login', { csrf, body: { ...body, purpose: 'unsupported' } }), 400, 'INVALID_REQUEST');
        await expectError(await app.request(AUTH + '/login', { csrf, body: { ...body, password: PASSWORD } }), 401, 'INVALID_CREDENTIALS');
        if (expired) {
            await expectError(await app.request(AUTH + '/login', { csrf, body, extraHeaders: { Via: '1.1 proxy' } }), 401, 'INVALID_CREDENTIALS');
        }
        const setup = await app.request(AUTH + '/login', { csrf, body });
        assert.equal(setup.status, 200);
        assert.deepEqual(await setup.json(), { user: admin, passwordChangeRequired: true });
        const session = findCookie(setup, 'iam_session');
        const me = await app.request(AUTH + '/me', { session });
        assert.deepEqual(await me.json(), { user: admin, passwordChangeRequired: true });
        assert.notEqual((await app.request('/api/v1/employees', { session })).status, 200);
        await expectError(await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword: EMPLOYEE_CODE } }), 400, 'WEAK_PASSWORD');
        assert.equal((await app.request(AUTH + '/change-password', { csrf, session, body: { newPassword: REPLACEMENT } })).status, 200);
        await expectError(await app.request(AUTH + '/me', { session: preview }), 401, 'UNAUTHENTICATED');
        await expectError(await app.request(AUTH + '/login', { csrf, body: { email: admin.email, password: EMPLOYEE_CODE } }), 401, 'INVALID_CREDENTIALS');
        const permanent = await app.login(csrf, REPLACEMENT);
        assert.equal((await app.request('/api/v1/dashboards/admin', { session: permanent })).status, 200);
    });
}

test('expired password setup cannot bypass disabled recovery', async (t) => {
    const app = await fixture(t, { temporary: true, developmentPreview: true });
    app.advance(5 * 60_000);
    const csrf = await app.csrf();
    await expectError(await app.request(AUTH + '/login', {
        csrf, body: { email: USER.email, password: EMPLOYEE_CODE, purpose: 'password-change' },
    }), 401, 'INVALID_CREDENTIALS');
});

test('login and restored sessions report code protection while development passwords remain enabled', async (t) => {
    const app = await fixture(t, { employeeCodePasswordsEnabled: true });
    const csrf = await app.csrf();
    const session = await app.login(csrf, PASSWORD);
    assert.deepEqual(await (await app.request(AUTH + '/me', { session })).json(), {
        user: USER, passwordChangeRequired: false, employeeCodesHidden: true,
    });
});
