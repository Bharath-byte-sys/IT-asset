'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { createApp } = require('../src/app.js');
const { authenticate } = require('../src/middleware/authenticate.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { cookieSettings } = require('../src/modules/auth/auth.http.js');
const { getAuthHttpOptions } = require('../src/modules/auth/auth.runtime.js');
const { createAuthService, hashPassword } = require('../src/modules/auth/auth.service.js');

const credentials = { email: 'fixture@example.test', password: 'Synthetic passphrase for cookie isolation' };

async function startFixture(t, { origin, id, passwordHash, cookieNamespace }) {
    const user = { id, role: 'admin', email: credentials.email, displayName: 'Fixture User' };
    const account = { user, employeeCode: 'FIXTURE-CODE', passwordHash, active: true,
        mustChangePassword: false, temporaryPasswordExpiresAt: null };
    const sessions = new Map();
    const repository = {
        async findAccountByEmail(email) {
            return email === user.email ? account : null;
        },
        async createSession(session) {
            sessions.set(session.tokenHash.toString('hex'), { ...session, account, revokedAt: null });
            return true;
        },
        async findSession(tokenHash) {
            return sessions.get(tokenHash.toString('hex'));
        },
        async revokeSession(tokenHash) {
            sessions.delete(tokenHash.toString('hex'));
        },
    };
    const auth = getAuthHttpOptions({ AUTH_ENABLED: 'true', NODE_ENV: 'development', FRONTEND_ORIGIN: origin },
        '127.0.0.1', { cookieNamespace });
    auth.service = createAuthService(repository, {});
    const app = express();
    app.get('/api/v1/protected-fixture', authenticate(auth), (_request, response) => {
        response.json({ id: response.locals.auth.user.id });
    });
    app.use(createApp(auth));
    app.use(errorHandler);

    const server = app.listen(0, '127.0.0.1');
    t.after(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
    return (endpoint, { cookies, csrf, body } = {}) => fetch(base + endpoint, {
        method: body ? 'POST' : 'GET',
        headers: {
            Origin: origin,
            ...(cookies && { Cookie: cookies }),
            ...(csrf && { 'X-CSRF-Token': csrf }),
            ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
    });
}

function storeCookie(response, expectedName, jar) {
    const [cookie] = response.headers.getSetCookie();
    assert.ok(cookie);
    const [pair] = cookie.split(';');
    assert.equal(pair.split('=')[0], expectedName);
    assert.match(cookie, /Path=\/api\/v1;.*HttpOnly; SameSite=Strict/);
    jar.set(expectedName, pair);
    return pair;
}

async function issueCsrf(request, expectedName, jar) {
    const response = await request('/auth/csrf');
    assert.equal(response.status, 200);
    const cookie = storeCookie(response, expectedName, jar);
    const { csrfToken } = await response.json();
    return { cookie, csrfToken };
}

test('main and demo retain independent sessions and CSRF on the same cookie host', async t => {
    const passwordHash = await hashPassword(credentials.password);
    const main = await startFixture(t, { origin: 'http://localhost:5173', id: '1', passwordHash });
    const demo = await startFixture(t, { origin: 'http://localhost:5177', id: '2', passwordHash, cookieNamespace: 'demo' });
    const jar = new Map();
    const sharedCookies = () => [...jar.values()].join('; ');
    const mainCsrf = await issueCsrf(main, 'iam_csrf', jar);
    const demoCsrf = await issueCsrf(demo, 'iam_demo_csrf', jar);

    for (const [request, otherCsrf] of [[main, demoCsrf], [demo, mainCsrf]]) {
        const response = await request('/auth/login', {
            cookies: sharedCookies(), csrf: otherCsrf.csrfToken, body: credentials,
        });
        assert.equal(response.status, 403);
        assert.equal((await response.json()).error.code, 'CSRF_REJECTED');
    }
    for (const [request, csrf, sessionName] of [[main, mainCsrf, 'iam_session'], [demo, demoCsrf, 'iam_demo_session']]) {
        const response = await request('/auth/login', {
            cookies: sharedCookies(), csrf: csrf.csrfToken, body: credentials,
        });
        assert.equal(response.status, 200);
        storeCookie(response, sessionName, jar);
    }

    for (const [request, id, otherSessionName] of [[main, '1', 'iam_demo_session'], [demo, '2', 'iam_session']]) {
        const restored = await request('/auth/me', { cookies: sharedCookies() });
        assert.equal(restored.status, 200);
        assert.equal((await restored.json()).user.id, id);
        const protectedResponse = await request('/protected-fixture', { cookies: sharedCookies() });
        assert.equal(protectedResponse.status, 200);
        assert.deepEqual(await protectedResponse.json(), { id });
        assert.equal((await request('/protected-fixture', { cookies: jar.get(otherSessionName) })).status, 401);
    }

    const logout = await demo('/auth/logout', { cookies: sharedCookies(), csrf: demoCsrf.csrfToken, body: {} });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.getSetCookie()[0], /^iam_demo_session=;/);
    assert.equal((await demo('/auth/me', { cookies: sharedCookies() })).status, 401);
    assert.equal((await main('/auth/me', { cookies: sharedCookies() })).status, 200);
});

test('secure cookies keep their host prefix and default names', () => {
    assert.deepEqual(cookieSettings(true), {
        session: '__Host-iam_session', csrf: '__Host-iam_csrf',
        options: { secure: true, httpOnly: true, sameSite: 'strict', path: '/' },
    });
    assert.deepEqual(cookieSettings(true, 'demo'), {
        session: '__Host-iam_demo_session', csrf: '__Host-iam_demo_csrf',
        options: { secure: true, httpOnly: true, sameSite: 'strict', path: '/' },
    });
});
