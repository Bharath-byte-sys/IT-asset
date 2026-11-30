'use strict';

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("node:http");
const test = require("node:test");
const express = require("express");
const { createDashboardRoutes } = require("../src/modules/dashboard/dashboard.routes.js");
const { errorHandler } = require("../src/middleware/errorHandler.js");
const { newAuthToken } = require("../src/modules/auth/auth.service.js");
const { hasOrganizationScope } = require("../src/modules/dashboard/dashboard.repository.js");
const origin = 'http://localhost:5173';
const dashboardPath = '/api/v1/dashboards';
const dashboards = [
    { path: '/admin', role: 'admin', codes: [
            'dashboard.admin.view', 'users.manage', 'roles.manage', 'settings.manage', 'employees.view', 'requests.monitor', 'licenses.view',
        ] },
    { path: '/it-manager', role: 'it_manager', codes: [
            'dashboard.it_manager.view', 'subscriptions.view', 'subscriptions.create', 'subscriptions.update',
            'requests.submit', 'licenses.view', 'licenses.allocate', 'licenses.revoke', 'reports.view',
        ] },
    { path: '/business-user', role: 'business_user', codes: ['dashboard.business_user.view'] },
];
async function expectError(response, status, code) {
    assert.equal(response.status, status);
    const body = await response.json();
    assert.equal(body.error.code, code);
}
test('each dashboard requires a full session, its own role, and its own permission', async (t) => {
    const accounts = dashboards.map(({ role }, index) => ({
        token: newAuthToken(),
        user: { id: String(index + 1), email: role + '@example.test', displayName: 'Example ' + role, role },
    }));
    const changePasswordToken = newAuthToken();
    const sessions = new Map();
    for (const { token, user } of accounts) {
        sessions.set(token, { user, passwordChangeRequired: false });
    }
    sessions.set(changePasswordToken, { user: accounts[0].user, passwordChangeRequired: true });
    const unexpectedAuthCall = async () => assert.fail('Dashboard request called an unrelated auth service method.');
    const auth = {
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
    let scopeError = Object.assign(new Error('Missing scope table.'), { code: 'ER_NO_SUCH_TABLE' });
    let scopeReads = 0;
    let summaryReads = 0;
    let licenseReads = 0;
    let financialReads = 0;
    const financialMetrics = { asOf: '2026-11-27',
        recurringByCurrency: [{ currency: 'INR', monthlyEquivalentCost: '10000.00', annualizedRecurringCost: '120000.00' }],
        invoiceByCurrency: [{ currency: 'USD', amount: '80.00' }],
        missingPeriodCount: 1, excludedDemoCount: 2 };
    const licenseMetrics = { activePools: 2, totalPurchased: 14, totalAllocated: 9, totalAvailable: 5,
        utilizationPercentage: 64.29, unallocatedPercentage: 35.71 };
    const summary = { subscriptions: { total: 48, draft: 48, active: 0 }, domains: { total: 31, draft: 31, active: 0 }, vendors: { total: 19 } };
    const scopeDatabase = () => (table) => {
        assert.equal(table, 'user_organization_scopes');
        return {
            where(column, userId) {
                assert.equal(column, 'user_id');
                assert.equal(userId, accounts[2].user.id);
                return {
                    async first(field) {
                        assert.equal(field, 'id');
                        if (scopeError) throw scopeError;
                        return { id: 1 };
                    },
                };
            },
        };
    };
    const app = express();
    app.use(dashboardPath, createDashboardRoutes(auth, async (userId, role) => {
        permissionReads += 1;
        const index = accounts.findIndex(({ user }) => user.id === userId && user.role === role);
        assert.ok(index >= 0);
        return grants[index];
    }, async (userId) => {
        assert.equal(userId, accounts[2].user.id);
        scopeReads += 1;
        return hasOrganizationScope(userId, scopeDatabase);
    }, async () => {
        summaryReads += 1;
        return summary;
    }, undefined, async () => {
        licenseReads += 1;
        return licenseMetrics;
    }, async () => {
        financialReads += 1;
        return financialMetrics;
    }));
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
    function request(path, token, requestOrigin = origin, method = 'GET') {
        const headers = new Headers({ Origin: requestOrigin });
        if (token)
            headers.set('Cookie', 'iam_session=' + token);
        return fetch(base + dashboardPath + path, { method, headers });
    }
    const businessPath = dashboards[2].path;
    assert.equal((await request('/admin/overview/demo-preview', accounts[0].token)).status, 404);
    assert.equal((await request('/it-manager/overview/demo-preview', accounts[1].token)).status, 404);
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
        const actual = await result.json();
        if (role === 'business_user') {
            assert.deepEqual(actual, { user, role, capabilities: codes, organizationScopeConfigured: false });
            scopeError = null;
            const configured = await request(path, token);
            assert.deepEqual(await configured.json(), { user, role, capabilities: codes, organizationScopeConfigured: true });
            scopeError = Object.assign(new Error('Database connection lost.'), { code: 'PROTOCOL_CONNECTION_LOST' });
            await expectError(await request(path, token), 500, 'INTERNAL_ERROR');
        }
        else if (role === 'it_manager') {
            assert.deepEqual(actual, { user, role, capabilities: codes, summary, licenseMetrics, financialMetrics });
            grants[index] = grants[index].filter(code => code !== 'subscriptions.view');
            const restricted = await request(path, token);
            assert.equal(restricted.status, 200);
            assert.deepEqual(await restricted.json(), { user, role, capabilities: codes.filter(code => code !== 'subscriptions.view'), licenseMetrics });
        }
        else {
            assert.deepEqual(actual, { user, role, capabilities: codes, licenseMetrics, financialMetrics });
            grants[index] = grants[index].filter(code => code !== 'licenses.view');
            const restricted = await request(path, token);
            assert.deepEqual(await restricted.json(), { user, role, capabilities: codes.filter(code => code !== 'licenses.view'), financialMetrics });
        }
        // A matching role still receives a 403 once its dashboard grant is absent.
        grants[index] = grants[index].filter((permission) => permission !== codes[0]);
        await expectError(await request(path, token), 403, 'FORBIDDEN');
    }
    assert.equal(scopeReads, 3);
    assert.equal(summaryReads, 1);
    assert.equal(licenseReads, 3);
    assert.equal(financialReads, 3);
});
