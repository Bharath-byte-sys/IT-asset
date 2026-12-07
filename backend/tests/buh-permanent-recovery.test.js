'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { verifyPassword } = require('../src/modules/auth/auth.password.js');
const { authorizeMainAdmin, loadRecoveryTarget, recoveryArguments, saveRecoveryPassword, verifyRecoveredLogin } = require('../src/scripts/setup-buh-permanent-login.js');

const origin = 'http://localhost:5173';
const adminEmail = 'admin-fixture@example.test';
const adminPassword = 'synthetic admin password';
const csrfToken = 'A'.repeat(43);
const sessionToken = 'E'.repeat(43);
const target = {
    id: 5,
    employee_id: 9,
    work_email: 'rahultholath.m@illuminei.com',
    role_id: 3,
    role_code: 'business_user',
    employee_code: 'SYNTHETIC-EMPLOYEE-5',
    employee_active: 1,
    status: 'active',
    password_change_required: 0,
    temporary_expires_ms: null,
};
const sudarsan = { ...target, id: 9, employee_id: 2, work_email: 'techteam@illuminei.com' };
const additionalBuhs = [
    [{ ...target, id: 3, employee_id: 3, work_email: 'nithish.s@illuminei.com' }, 2],
    [{ ...target, id: 4, employee_id: 67, work_email: 'pratistha.s@illuminei.com' }, 6],
    [{ ...target, id: 7, employee_id: 59, work_email: 'sam.z@illuminei.com' }, 4],
    [{ ...target, id: 8, employee_id: 87, work_email: 'saran.kannan@illuminei.com' }, 7],
];
const otherUserIds = [1, 2, 3, 4, 6, 7, 8, 9];
const replacement = 'synthetic new BUH password';

function authFixture({
    service = 'main', role = 'admin', passwordChangeRequired = false, userId = '1',
    email = adminEmail, password = adminPassword, loginStatus = 200, buhId = 3,
    grants = [{ level: 'buh', id: buhId, name: 'Fixture BUH' }], scopeStatus = 200, reportStatus = 200,
} = {}) {
    const methods = [];
    const identity = { user: { id: userId, role }, passwordChangeRequired };
    let revoked = false;
    const fetchRequest = async (location, options = {}) => {
        const url = new URL(location);
        assert.equal(url.origin, origin);
        const method = options.method ?? 'GET';
        const headers = new Headers(options.headers);
        methods.push(method + ' ' + url.pathname);
        if (url.pathname === '/api/v1/health') {
            return Response.json({ status: 'ok' }, { headers: { 'X-ITAM-Service': service } });
        }
        if (url.pathname === '/api/v1/auth/csrf') {
            return Response.json({ csrfToken }, {
                headers: { 'Set-Cookie': 'iam_csrf=' + csrfToken + '; Path=/api/v1; HttpOnly; SameSite=Strict' },
            });
        }
        if (url.pathname === '/api/v1/auth/login') {
            assert.equal(method, 'POST');
            assert.equal(options.redirect, 'error');
            assert.equal(headers.get('origin'), origin);
            assert.equal(headers.get('x-csrf-token'), csrfToken);
            assert.match(headers.get('cookie'), new RegExp('(?:^|; )iam_csrf=' + csrfToken + '(?:;|$)'));
            assert.deepEqual(JSON.parse(options.body), { email, password });
            if (loginStatus !== 200) {
                return Response.json({ error: { code: 'INVALID_CREDENTIALS' } }, { status: loginStatus });
            }
            return Response.json(identity, {
                headers: { 'Set-Cookie': 'iam_session=' + sessionToken + '; Path=/api/v1; HttpOnly; SameSite=Strict' },
            });
        }
        if (url.pathname === '/api/v1/auth/me') {
            assert.equal(method, 'GET');
            assert.match(headers.get('cookie'), new RegExp('(?:^|; )iam_session=' + sessionToken + '(?:;|$)'));
            return revoked ? Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }) : Response.json(identity);
        }
        if (url.pathname === '/api/v1/dashboards/business-user/scope') {
            assert.equal(method, 'GET');
            assert.match(headers.get('cookie'), new RegExp('(?:^|; )iam_session=' + sessionToken + '(?:;|$)'));
            return Response.json({ grants, divisions: [], departments: [] }, { status: scopeStatus });
        }
        if (url.pathname === '/api/v1/dashboards/business-user/report') {
            assert.equal(method, 'GET');
            assert.match(headers.get('cookie'), new RegExp('(?:^|; )iam_session=' + sessionToken + '(?:;|$)'));
            return Response.json({}, { status: reportStatus });
        }
        if (url.pathname === '/api/v1/auth/logout') {
            assert.equal(method, 'POST');
            assert.equal(headers.get('origin'), origin);
            assert.equal(headers.get('x-csrf-token'), csrfToken);
            const cookie = headers.get('cookie');
            assert.match(cookie, new RegExp('(?:^|; )iam_csrf=' + csrfToken + '(?:;|$)'));
            assert.match(cookie, new RegExp('(?:^|; )iam_session=' + sessionToken + '(?:;|$)'));
            revoked = true;
            return Response.json({ message: 'Signed out.' });
        }
        assert.fail('Unexpected path in authentication fixture: ' + url.pathname);
    };
    return { fetchRequest, methods, revoke: () => { revoked = true; } };
}

test('BUH recovery proves an existing IT Admin session via main CSRF authentication and rechecks it before use', async () => {
    const fixture = authFixture();
    const admin = await authorizeMainAdmin(fixture.fetchRequest, adminEmail, adminPassword);
    assert.equal(Number(admin.userId), 1);
    assert.ok(fixture.methods.indexOf('GET /api/v1/health') < fixture.methods.indexOf('POST /api/v1/auth/login'));
    const before = fixture.methods.filter(method => method === 'GET /api/v1/auth/me').length;
    await admin.verify();
    assert.equal(fixture.methods.filter(method => method === 'GET /api/v1/auth/me').length, before + 1);
    fixture.revoke();
    await assert.rejects(admin.verify());
    await admin.logout();
    assert.equal(fixture.methods.at(-1), 'POST /api/v1/auth/logout');
});

test('BUH recovery rejects another service, a non-admin login, and password-change-only sessions', async () => {
    const otherService = authFixture({ service: 'license-demo' });
    await assert.rejects(authorizeMainAdmin(otherService.fetchRequest, adminEmail, adminPassword));
    assert.deepEqual(otherService.methods, ['GET /api/v1/health']);
    for (const options of [{ role: 'it_manager' }, { passwordChangeRequired: true }]) {
        const fixture = authFixture(options);
        await assert.rejects(authorizeMainAdmin(fixture.fetchRequest, adminEmail, adminPassword));
    }
});

test('BUH recovery verifies authorization and passes only the selected account to permanent password storage', async () => {
    const actions = [];
    const repository = {
        async setPermanentPasswords(updates, preserved) {
            actions.push('write');
            assert.equal(updates.length, 1);
            assert.deepEqual(updates[0].account, target);
            assert.deepEqual(preserved, otherUserIds);
            assert.equal(await verifyPassword(updates[0].passwordHash, replacement), true);
            return { updated: 1, preserved: otherUserIds.length };
        },
    };
    async function authorize() { actions.push('authorize'); }
    const result = await saveRecoveryPassword(repository, target, replacement, otherUserIds, authorize);
    assert.deepEqual(result, { updated: 1, preserved: otherUserIds.length });
    assert.deepEqual(actions, ['authorize', 'write']);
});

test('BUH recovery performs no writes after a denied authorization, cancellation, or invalid password', async () => {
    const repository = { async setPermanentPasswords() { assert.fail('Unexpected credential write'); } };
    async function deny() { throw new Error('fixture authorization denied'); }
    async function allow() {}
    await assert.rejects(saveRecoveryPassword(repository, target, replacement, otherUserIds, deny));
    await assert.rejects(saveRecoveryPassword(repository, target, target.employee_code, otherUserIds, allow));
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(saveRecoveryPassword(repository, target, replacement, otherUserIds, allow, controller.signal));
});

test('local recovery selects exactly one of the five requested BUH accounts', () => {
    for (const userId of [3, 4, 7, 8, 9]) {
        assert.deepEqual(recoveryArguments(['--local-recovery', String(userId)]), { userId, verifyOnly: false });
    }
    assert.deepEqual(recoveryArguments(['--local-recovery', '3', '--verify']), { userId: 3, verifyOnly: true });
    for (const args of [[], ['5'], ['6'], ['3', '4']]) assert.throws(() => recoveryArguments(['--local-recovery', ...args]));
});

test('BUH recovery requires the selected active head and exactly one existing BUH grant', async () => {
    const fixtures = [
        { account: target, buhId: 3 },
        { account: { ...target, id: 6, employee_id: 64, work_email: 'rathinavel.rr@illuminei.com' }, buhId: 5 },
        { account: sudarsan, buhId: 1 },
        ...additionalBuhs.map(([account, buhId]) => ({ account, buhId })),
    ];
    for (const { account, buhId } of fixtures) {
        const scope = { buh_id: buhId, division_id: null, department_id: null };
        const repository = {
            async readPermanentSetupAccounts(ids) {
                assert.deepEqual(ids, [account.id]);
                return [account];
            },
        };
        function databaseWithScope(scopes, appointedHead = true) {
            const trx = table => ({
                where(filter, key) {
                    if (table === 'buh_master') {
                        assert.deepEqual(filter, { id: buhId, head_employee_id: account.employee_id, status: 'Active' });
                        return { first: async () => appointedHead ? { id: buhId } : undefined };
                    }
                    assert.equal(table, 'user_organization_scopes');
                    assert.equal(filter, 'user_id');
                    assert.equal(key, account.id);
                    return { select: async () => scopes };
                },
            });
            return {
                async transaction(operation, options) {
                    assert.equal(options.readOnly, true);
                    return operation(trx);
                },
            };
        }
        assert.deepEqual(await loadRecoveryTarget(databaseWithScope([scope]), repository, account.id), account);
        await assert.rejects(loadRecoveryTarget(databaseWithScope([scope], false), repository, account.id));
        await assert.rejects(loadRecoveryTarget(databaseWithScope([scope, scope]), repository, account.id));
        await assert.rejects(loadRecoveryTarget(databaseWithScope([{ ...scope, division_id: 2 }]), repository, account.id));
    }
});

test('BUH recovery checks cancellation again after administrator authorization completes', async () => {
    const controller = new AbortController();
    const repository = { async setPermanentPasswords() { assert.fail('Unexpected credential write'); } };
    await assert.rejects(saveRecoveryPassword(repository, target, replacement, otherUserIds,
        async () => controller.abort(), controller.signal), { name: 'AbortError' });
});

test('BUH recovery verifies the new credential, restored BUH identity and exact scope, then signs out', async () => {
    for (const [account, buhId] of [
        [target, 3],
        [{ ...target, id: 6, employee_id: 64, work_email: 'rathinavel.rr@illuminei.com' }, 5],
        [sudarsan, 1],
        ...additionalBuhs,
    ]) {
        const fixture = authFixture({
            role: 'business_user', userId: String(account.id), email: account.work_email, password: replacement, buhId,
        });
        await verifyRecoveredLogin(fixture.fetchRequest, account, replacement);
        assert.deepEqual(fixture.methods, [
            'GET /api/v1/health', 'GET /api/v1/auth/csrf', 'POST /api/v1/auth/login',
            'GET /api/v1/auth/me', 'GET /api/v1/dashboards/business-user/scope', 'GET /api/v1/dashboards/business-user/report',
            'GET /api/v1/auth/csrf', 'POST /api/v1/auth/logout',
        ]);
    }
});

test('a recovered credential rejected by the main login fails verification before any scope call', async () => {
    const fixture = authFixture({
        role: 'business_user', userId: '5', email: target.work_email, password: replacement, loginStatus: 401,
    });
    await assert.rejects(verifyRecoveredLogin(fixture.fetchRequest, target, replacement), /sign-in failed with HTTP 401/u);
    assert.deepEqual(fixture.methods, ['GET /api/v1/health', 'GET /api/v1/auth/csrf', 'POST /api/v1/auth/login']);
});

test('BUH recovery closes a session when its principal, restored identity or scope fails verification', async () => {
    for (const [overrides, expected, requestsScope] of [
        [{ userId: '6' }, /session for the expected account is required/u, false],
        [{ role: 'it_manager' }, /session for the expected account is required/u, false],
        [{ passwordChangeRequired: true }, /session for the expected account is required/u, false],
        [{ scopeStatus: 403 }, /scope verification failed with HTTP 403/u, true],
        [{ buhId: 5 }, /returned an unexpected BUH/u, true],
        [{ grants: [{ level: 'division', id: 3 }] }, /returned an unexpected BUH/u, true],
        [{ grants: [{ level: 'buh', id: 3 }, { level: 'division', id: 3 }] }, /returned an unexpected BUH/u, true],
        [{ reportStatus: 403 }, /dashboard verification failed with HTTP 403/u, true],
    ]) {
        const fixture = authFixture({
            role: 'business_user', userId: '5', email: target.work_email, password: replacement, ...overrides,
        });
        await assert.rejects(verifyRecoveredLogin(fixture.fetchRequest, target, replacement), expected);
        assert.equal(fixture.methods.includes('GET /api/v1/dashboards/business-user/scope'), requestsScope);
        assert.equal(fixture.methods.at(-1), 'POST /api/v1/auth/logout');
    }

    const fixture = authFixture({ role: 'business_user', userId: '5', email: target.work_email, password: replacement });
    fixture.revoke();
    await assert.rejects(verifyRecoveredLogin(fixture.fetchRequest, target, replacement), /session is no longer active/u);
    assert.equal(fixture.methods.includes('GET /api/v1/dashboards/business-user/scope'), false);
    assert.equal(fixture.methods.at(-1), 'POST /api/v1/auth/logout');
});

test('BUH recovery rejects CR and LF before authorizing or writing a browser-incompatible password', async () => {
    const repository = { async setPermanentPasswords() { assert.fail('Unexpected credential write'); } };
    async function authorize() { assert.fail('Unexpected authorization after invalid input'); }
    for (const lineBreak of ['\r', '\n', '\r\n']) {
        const invalid = replacement + lineBreak + 'pasted continuation';
        await assert.rejects(saveRecoveryPassword(repository, target, invalid, otherUserIds, authorize), /without line breaks/u);
    }
});
