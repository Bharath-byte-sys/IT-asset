import { expect } from '@playwright/test';
import { staffDashboardFixture } from '../staff-dashboard-fixture.js';
const apiOrigin = 'http://127.0.0.1:5016';
export const sampleEmail = 'ui.audit@example.test';
export const samplePassword = 'synthetic audit passphrase';
export const displayName = 'Synthetic Frontend QA Employee';
const slugs = { admin: 'admin', it_manager: 'it-manager', business_user: 'business-user' };
const permissions = {
    admin: ['dashboard.admin.view'],
    it_manager: ['dashboard.it_manager.view', 'subscriptions.view', 'licenses.view', 'reports.view'],
    business_user: ['dashboard.business_user.view'],
};
const reportDefinitions = [
    { type: 'license-utilization', label: 'License Utilization Report', dateMode: 'snapshot',
        columns: [{ key: 'subscriptionName', label: 'Subscription' }, { key: 'purchasedSeats', label: 'Purchased seats', format: 'integer' }] },
    { type: 'department-expenditure', label: 'Department-wise Expenditure', dateMode: 'periods',
        columns: [{ key: 'departmentName', label: 'Department' }, { key: 'currency', label: 'Currency' },
            { key: 'amount', label: 'Approved expenditure', format: 'money' }] },
];
const emptyPage = { page: 1, pageSize: 15, total: 0, totalPages: 1 };
const roleDirectory = [
    { id: 1, code: 'admin', name: 'IT Admin', permissionIds: [1] },
    { id: 2, code: 'it_manager', name: 'IT Manager', permissionIds: [2] },
    { id: 3, code: 'business_user', name: 'Business User', permissionIds: [] },
];
export async function useSyntheticApi(page, baseURL = 'http://127.0.0.1:5176') {
    const origin = new URL(baseURL).origin;
    const state = {
        role: null,
        nextRole: 'admin',
        changeRequired: false,
        sessionFailure: null,
        dashboardFailure: null,
        sessionDelay: null,
    };
    const unexpected = [];
    const errors = [];
    const calls = [];
    page.on('pageerror', error => { errors.push(error.message); });
    page.on('console', message => {
        if (message.type() === 'error' && !/^Failed to load resource:.*(401|403|503|ERR_FAILED)/.test(message.text())) {
            errors.push(message.text());
        }
    });
    // Everything except the isolated Vite server and the synthetic target is blocked.
    await page.context().route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === origin)
            return route.continue();
        if (url.origin !== apiOrigin || !url.pathname.startsWith('/api/v1/')) {
            unexpected.push(url.origin + url.pathname);
            return route.abort();
        }
        const headers = {
            'access-control-allow-origin': origin,
            'access-control-allow-credentials': 'true',
            'access-control-allow-methods': 'GET, POST, OPTIONS',
            'access-control-allow-headers': 'content-type,x-csrf-token',
        };
        const method = request.method();
        if (method === 'OPTIONS')
            return route.fulfill({ headers, status: 204 });
        const path = url.pathname.slice('/api/v1'.length);
        calls.push(method + ' ' + path);
        const respond = (status, json) => route.fulfill({ status, headers, json });
        const failure = (status, code, message) => respond(status, { error: { code, message } });
        const user = (role) => ({ id: 'synthetic-qa', email: sampleEmail, displayName, role });
        if (path === '/auth/me' && method === 'GET') {
            if (state.sessionDelay)
                await state.sessionDelay;
            if (state.sessionFailure === 'network')
                return route.abort('failed');
            if (state.sessionFailure === 'denied')
                return failure(403, 'FORBIDDEN', 'The test session is denied.');
            return state.role
                ? respond(200, { user: user(state.role), passwordChangeRequired: state.changeRequired })
                : failure(401, 'UNAUTHENTICATED', 'Sign in is required.');
        }
        if (path === '/auth/csrf' && method === 'GET')
            return respond(200, { csrfToken: 'ui-audit-csrf' });
        if (method === 'POST' && request.headers()['x-csrf-token'] !== 'ui-audit-csrf') {
            unexpected.push('Missing CSRF header on ' + path);
            return failure(403, 'CSRF_REJECTED', 'Request verification failed.');
        }
        if (path === '/auth/login' && method === 'POST') {
            const credentials = request.postDataJSON();
            if (credentials?.email !== sampleEmail || credentials?.password !== samplePassword) {
                return failure(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
            }
            state.role = state.nextRole;
            return respond(200, { user: user(state.role), passwordChangeRequired: state.changeRequired });
        }
        if (path === '/auth/logout' && method === 'POST') {
            state.role = null;
            state.changeRequired = false;
            return respond(200, { message: 'Signed out.' });
        }
        if (path === '/auth/change-password' && method === 'POST' && state.role && state.changeRequired) {
            expect(request.postDataJSON()).toEqual({ newPassword: samplePassword });
            state.role = null;
            state.changeRequired = false;
            return respond(200, { message: 'Password changed.' });
        }
        if (path === '/auth/forgot-password' && method === 'POST') {
            expect(request.postDataJSON()).toMatchObject({ email: sampleEmail });
            return respond(202, { message: 'Contact the local operator for password recovery.' });
        }
        if (method === 'GET' && ['/subscriptions/catalog', '/subscriptions/domains', '/subscriptions/domains/catalog'].includes(path)) {
            if (state.role !== 'admin' || state.changeRequired) return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            if (path.endsWith('/catalog') && url.searchParams.has('kind')) {
                return respond(200, { items: [], pagination: { page: Number(url.searchParams.get('page')), hasNext: false } });
            }
            return respond(200, path.endsWith('/catalog') ? { vendors: [], products: [] } : {
                items: [], actions: { create: true, edit: true },
                pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 },
                summary: { total: 0, upcomingRenewals: 0, byVendor: [] },
            });
        }
        if (path === '/org/cost-centers' && method === 'GET') {
            return state.role === 'admin' && !state.changeRequired
                ? respond(200, { items: [], summary: { total: 0, active: 0, inactive: 0 },
                    pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 }, actions: { view: true, edit: true } })
                : failure(403, 'FORBIDDEN', 'This operation is not permitted.');
        }
        if (['/cost-allocation/catalog', '/admin/users', '/admin/roles', '/audit-logs'].includes(path) && method === 'GET') {
            if (state.role !== 'admin' || state.changeRequired)
                return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            if (path === '/cost-allocation/catalog') return respond(200, {
                subscriptions: [], departments: [], actions: { configure: false, post: false, close: false, demoPreview: false },
            });
            if (path === '/admin/users') return respond(200, {
                items: [], filterOptions: { roles: roleDirectory, statuses: ['active', 'disabled'] },
                pagination: emptyPage, actions: { manage: false }, passwordReset: { configured: false },
            });
            if (path === '/admin/roles') return respond(200, {
                roles: roleDirectory, actions: { edit: false }, permissions: [
                    { id: 1, name: 'Open Admin dashboard', code: 'dashboard.admin.view', modules: ['Dashboard'],
                        requiredRoleCodes: ['admin'], allowedRoleCodes: ['admin'] },
                    { id: 2, name: 'View licenses', code: 'licenses.view', modules: ['License Management'],
                        requiredRoleCodes: [], allowedRoleCodes: ['admin', 'it_manager'] },
                ],
            });
            return respond(200, { items: [], filterOptions: { users: [], modules: [], actions: [] }, pagination: emptyPage });
        }
        if (method === 'GET' && ['/org/buh', '/org/divisions', '/org/departments', '/employees', '/subscriptions',
            '/vendors', '/products', '/products/license-types', '/product-categories'].includes(path)) {
            if (state.role !== 'admin' || state.changeRequired)
                return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            if (path === '/vendors' && url.searchParams.get('choices') === 'active') {
                return respond(200, {
                    items: [], pagination: { page: Number(url.searchParams.get('page') ?? 1), hasNext: false },
                });
            }
            return respond(200, {
                items: [],
                ...(path === '/employees' && { actions: {}, summary: { total: 0, active: 0, inactive: 0, exited: 0 },
                    pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 } }),
                ...(path === '/subscriptions' && { actions: { create: true, edit: true } }),
                ...(['/vendors', '/products', '/product-categories'].includes(path) && { actions: { view: true, edit: true } }),
            });
        }
        if (['/licenses/pools', '/licenses/exit-queue'].includes(path) && method === 'GET') {
            if (!['admin', 'it_manager'].includes(state.role) || state.changeRequired)
                return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            return respond(200, path === '/licenses/pools'
                ? { types: [], pools: [], pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 },
                    actions: { create: false, createType: false, revise: false } }
                : { items: [], total: 0, page: 1, pageSize: 15, actions: { revoke: false },
                    summary: { employeesAwaitingDeallocation: 0, outstandingLicenses: 0, assignedLicenses: 0, pendingReservations: 0 } });
        }
        if (path === '/licenses/allocations' && method === 'GET') {
            if (!['admin', 'it_manager'].includes(state.role) || state.changeRequired)
                return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            return respond(200, {
                items: [], page: 1, pageSize: 15, total: 0,
                summary: { totalPurchased: 0, totalAllocated: 0, totalAvailable: 0 },
                filterOptions: { licenseTypes: [], statuses: ['pending', 'allocated', 'revoked', 'expired'] },
            });
        }
        if (path === '/approvals' && method === 'GET') {
            return respond(200, {
                items: [], summary: { total: 0, pending: 0, approved: 0, rejected: 0, returned: 0, withdrawn: 0 },
                pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 }, actions: { configure: false }, policyConfigured: false,
            });
        }
        if (path === '/approvals/notifications' && method === 'GET') {
            return respond(200, { items: [], unreadCount: 0 });
        }
        if (path === '/notifications' && method === 'GET') {
            return respond(200, { items: [], unreadCount: 0, availableTypes: [],
                configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
                pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } });
        }
        if (path === '/notifications/settings' && method === 'GET') {
            return respond(200, { revision: null, renewalReminderDays: [60, 30, 15, 7], paymentReminderDays: null,
                unusedCapacityThresholdPercent: null, dailyScheduleUtc: '01:00',
                weeklyScheduleUtc: { day: 'monday', time: '02:00' },
                configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] } });
        }
        if (path === '/renewals' && method === 'GET') {
            if (!['admin', 'it_manager'].includes(state.role) || state.changeRequired)
                return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            return respond(200, { asOf: '2026-11-27', items: [], actions: { review: false, cancel: false },
                summary: { dueWithin7: 0, dueWithin15: 0, dueWithin30: 0, dueWithin60: 0, expired: 0, autoRenewal: 0 },
                pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 },
            });
        }
        if (path.startsWith('/reports/') && method === 'GET') {
            if (!['admin', 'it_manager'].includes(state.role) || state.changeRequired)
                return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            if (path === '/reports/catalog') return respond(200, {
                reports: reportDefinitions, filters: { financialYearStartMonth: null }, asOf: '2026-11-27',
            });
            const report = reportDefinitions.find(definition => path === '/reports/' + definition.type);
            if (report) return respond(200, {
                ...report, rows: [], pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 },
                emptyMessage: 'No report rows match the selected filters.',
            });
        }
        if (path.startsWith('/dashboards/') && method === 'GET') {
            if (state.dashboardFailure === 401) {
                state.role = null;
                return failure(401, 'UNAUTHENTICATED', 'Sign in is required.');
            }
            if (state.dashboardFailure === 403)
                return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            if (state.dashboardFailure === 503)
                return failure(503, 'UNAVAILABLE', 'The dashboard service is temporarily unavailable.');
            const overview = state.role !== 'business_user' && path === '/dashboards/' + slugs[state.role] + '/overview';
            if (!state.role || state.changeRequired || (!overview && path !== '/dashboards/' + slugs[state.role])) {
                return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
            }
            if (overview) return respond(200, staffDashboardFixture());
            return respond(200, {
                user: user(state.role), role: state.role, capabilities: permissions[state.role],
                ...(state.role === 'admin' && { financialMetrics: null }),
                ...(state.role === 'it_manager' && { summary: {
                    subscriptions: { total: 48, draft: 48, active: 0 },
                    domains: { total: 31, draft: 31, active: 0 }, vendors: { total: 19 },
                } }),
            });
        }
        unexpected.push(method + ' ' + path);
        return failure(404, 'NOT_FOUND', 'Unexpected synthetic request.');
    });
    return {
        state,
        calls,
        verify() {
            expect(unexpected).toEqual([]);
            expect(errors).toEqual([]);
        },
    };
}
