import { staffDashboardGrants } from '../staff-dashboard-fixture.js';
import { expect, test } from '@playwright/test';

const home = '/dashboard/admin';
const usersUrl = home + '/administration/users';
const rolesUrl = home + '/administration/roles-permissions';
const roles = [
    { id: 1, code: 'admin', name: 'IT Admin', permissionIds: [1], revision: 'a'.repeat(64) },
    { id: 2, code: 'it_manager', name: 'IT Manager', permissionIds: [2], revision: 'b'.repeat(64) },
    { id: 3, code: 'business_user', name: 'Business User', permissionIds: [], revision: 'c'.repeat(64) },
];
const options = {
    buhs: [{ id: 10, name: 'North BUH' }, { id: 20, name: 'South BUH' }],
    divisions: [{ id: 11, name: 'North Division', buhId: 10 }, { id: 21, name: 'South Division', buhId: 20 }],
    departments: [{ id: 12, name: 'North Department', divisionId: 11 }, { id: 22, name: 'South Department', divisionId: 21 }],
};
const permissions = [
    { id: 1, code: 'dashboard.admin.view', name: 'Open Admin dashboard', modules: ['Dashboard', 'Audit Logs'],
        allowedRoleCodes: ['admin'], requiredRoleCodes: ['admin'] },
    { id: 2, code: 'licenses.view', name: 'View licenses', modules: ['License Management'],
        allowedRoleCodes: ['admin', 'it_manager'], requiredRoleCodes: [] },
    { id: 3, code: 'reports.view', name: 'View reports', modules: ['Reports and Exports'],
        allowedRoleCodes: ['it_manager'], requiredRoleCodes: [] },
];

function account(id, name, role, status = 'active', scopes = []) {
    return { id, employeeId: id + 20, employeeName: name, name, email: `account-${id}@example.test`, role, status, scopes,
        revision: String(id), lastLoginAt: '2026-11-27T10:00:00.000Z', employeeActive: true, credentialSetupPending: false };
}

async function fixture(page, { configured = true, canManage = true, denyUsers = false, role = 'admin' } = {}) {
    const dashboard = role.replace('_', '-');
    const user = { id: 1, displayName: 'Current administrator', email: 'admin@example.test', role };
    const state = { queries: [], actions: [], roles: structuredClone(roles), accounts: [
        account(1, 'Current administrator', 'admin'),
        account(2, 'Business fixture', 'business_user', 'active', [{ id: 70, level: 'buh', buhId: 10, buhName: 'North BUH' }]),
        ...Array.from({ length: 14 }, (_, index) => account(3 + index, `Manager ${String(index + 1).padStart(2, '0')}`, 'it_manager')),
    ] };
    const find = id => state.accounts.find(item => item.id === Number(id));
    const settings = { passwordReset: { configured }, actions: { manage: canManage } };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        const json = (body, status = 200) => route.fulfill({ json: body, status });
        if (path === '/auth/me') return json({ user, passwordChangeRequired: false });
        if (path === '/dashboards/' + dashboard) return json({ user, role, capabilities: staffDashboardGrants[user.role] });
        if (path === '/auth/csrf') return json({ csrfToken: 'user-access-fixture-csrf' });
        if (path === '/notifications') return json({ items: [], availableTypes: [], unreadCount: 0,
            pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 } });
        if (method !== 'GET') {
            expect(request.headers()['x-csrf-token']).toBe('user-access-fixture-csrf');
            state.actions.push({ method, path, data: request.postDataJSON() });
        }
        if (path === '/admin/users' && method === 'GET') {
            if (denyUsers) return json({ error: { code: 'FORBIDDEN', message: 'Your role cannot manage user accounts.' } }, 403);
            const query = Object.fromEntries(url.searchParams);
            state.queries.push(query);
            const result = state.accounts.filter(item => (!query.role || item.role === query.role) &&
                (!query.status || item.status === query.status) &&
                (!query.q || (item.name + ' ' + item.email).toLowerCase().includes(query.q.toLowerCase())));
            result.sort((a, b) => String(a[query.sort]).localeCompare(String(b[query.sort])) * (query.direction === 'desc' ? -1 : 1));
            const pageSize = Number(query.pageSize);
            const totalPages = Math.max(1, Math.ceil(result.length / pageSize));
            const current = Math.min(Number(query.page), totalPages);
            return json({ ...settings, items: result.slice((current - 1) * pageSize, current * pageSize),
                filterOptions: { roles: state.roles, statuses: ['active', 'disabled'] },
                pagination: { page: current, pageSize, total: result.length, totalPages } });
        }
        if (path === '/admin/users/lookups') return json({ ...settings, roles: state.roles,
            employees: [{ id: 91, name: 'Unlinked fixture employee', email: 'unlinked@example.test' }] });
        if (path === '/admin/organization-scope-options') return json(options);
        if (path === '/admin/users' && method === 'POST') {
            const { employeeId, role: chosenRole, status, initialScope } = request.postDataJSON();
            const item = { ...account(71, 'Unlinked fixture employee', chosenRole, status, [{
                id: 80, ...initialScope, buhName: 'North BUH', divisionName: 'North Division', departmentName: 'North Department',
            }]), employeeId, email: 'unlinked@example.test', lastLoginAt: null, credentialSetupPending: true };
            state.accounts.push(item);
            return json({ item, setupDelivery: 'inactive' }, 201);
        }
        const savedUser = /^\/admin\/users\/(\d+)$/u.exec(path);
        if (savedUser) {
            const item = find(savedUser[1]);
            if (method === 'PATCH') {
                const { name, email } = request.postDataJSON();
                Object.assign(item, { name, employeeName: name, email, revision: 'changed-revision' });
            }
            return json({ ...settings, item });
        }
        const userAction = /^\/admin\/users\/(\d+)\/(status|password-reset|scopes)(?:\/(\d+))?$/u.exec(path);
        if (userAction) {
            const item = find(userAction[1]);
            if (userAction[2] === 'status') {
                item.status = request.postDataJSON().status;
                return json({ item, setupDelivery: item.status === 'active' ? 'sent' : null });
            }
            if (userAction[2] === 'password-reset') return json({ status: 'initiated', delivery: 'email' });
            if (method === 'GET') return json({ items: item.scopes });
            if (method === 'POST') {
                const scope = { id: 81, ...request.postDataJSON(), buhName: 'South BUH', divisionName: 'South Division' };
                item.scopes.push(scope);
                return json({ item: scope }, 201);
            }
            item.scopes = item.scopes.filter(scope => String(scope.id) !== userAction[3]);
            return json({ id: Number(userAction[3]) });
        }
        if (path === '/admin/roles') return json({ roles: state.roles, permissions, actions: { edit: canManage } });
        const permissionRole = /^\/admin\/roles\/(\d+)\/permissions$/u.exec(path);
        if (permissionRole) {
            const item = state.roles.find(row => String(row.id) === permissionRole[1]);
            item.permissionIds = request.postDataJSON().permissionIds;
            item.revision = 'f'.repeat(64);
            return json({ item });
        }
        throw new Error('Unexpected user-access API request ' + method + ' ' + path);
    });
    return state;
}

test('admin lists, creates, views, edits, activates, resets and deactivates a linked account', async ({ page }) => {
    const state = await fixture(page);
    await page.goto(usersUrl);
    await expect(page.getByRole('heading', { name: 'Account directory' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('row', { name: /Current administrator/u }).getByRole('button', { name: 'Deactivate' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Next' }).click();
    await expect.poll(() => state.queries.at(-1)).toMatchObject({ page: '2' });
    await page.getByRole('combobox', { name: 'Application role', exact: true }).selectOption('business_user');
    await page.getByLabel('Sort by').selectOption('lastLoginAt');
    await expect.poll(() => state.queries.at(-1)).toMatchObject({ role: 'business_user', page: '1', sort: 'lastLoginAt' });
    await page.getByRole('combobox', { name: 'Account status', exact: true }).selectOption('disabled');
    await expect(page.getByText('No user accounts match these filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();

    await page.getByRole('button', { name: 'Add User' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox', { name: 'Linked employee', exact: true }).click();
    await dialog.getByRole('option', { name: 'Unlinked fixture employee', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Application role', exact: true }).selectOption('business_user');
    await expect(dialog.getByRole('button', { name: 'Create User' })).toBeDisabled();
    await dialog.getByLabel('Scope level').selectOption('department');
    await dialog.getByRole('combobox', { name: 'BUH', exact: true }).selectOption('10');
    await dialog.getByRole('combobox', { name: 'Division', exact: true }).selectOption('11');
    await dialog.getByRole('combobox', { name: 'Department', exact: true }).selectOption('12');
    await dialog.getByRole('button', { name: 'Create User' }).click();
    await expect(page.getByText('User account created.')).toBeVisible();
    expect(state.actions.at(-1)).toEqual({ method: 'POST', path: '/admin/users', data: { employeeId: 91, role: 'business_user',
        status: 'disabled', initialScope: { level: 'department', buhId: 10, divisionId: 11, departmentId: 12 } } });

    await page.getByPlaceholder('Name or official email').fill('Unlinked');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const row = page.getByRole('row', { name: /Unlinked fixture employee/u });
    await row.getByRole('button', { name: 'View Unlinked fixture employee' }).click();
    await expect(dialog.getByText('No recorded login')).toBeVisible();
    await expect(dialog.getByText('Department · North BUH / North Division / North Department')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await row.getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByLabel('User name', { exact: true }).fill('Unlinked employee updated');
    await dialog.getByLabel('Official email').fill('updated@example.test');
    await dialog.getByRole('button', { name: 'Save User' }).click();
    await expect(page.getByText('User account updated.')).toBeVisible();
    expect(state.actions.at(-1).data).toMatchObject({ name: 'Unlinked employee updated', email: 'updated@example.test', expectedRevision: '71' });
    const updated = page.getByRole('row', { name: /Unlinked employee updated/u });
    await updated.getByRole('button', { name: 'Activate', exact: true }).click();
    await dialog.getByRole('button', { name: 'Activate User', exact: true }).click();
    await expect(page.getByText('User account activated. A password setup link was sent.')).toBeVisible();
    await updated.getByRole('button', { name: 'Password reset' }).click();
    await dialog.getByLabel('Reason (optional)').fill('Authorized fixture reset');
    await dialog.getByRole('button', { name: 'Initiate reset' }).click();
    await expect(page.getByText('Password reset initiated.')).toBeVisible();
    expect(state.actions.at(-1).data).toEqual({ reason: 'Authorized fixture reset' });
    await updated.getByRole('button', { name: 'Deactivate', exact: true }).click();
    await dialog.getByRole('button', { name: 'Deactivate User' }).click();
    await expect(page.getByText('User account deactivated.')).toBeVisible();
    await expect(updated.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
});

test('scope dialog uses cascading organization choices and sends exact assign and revoke requests', async ({ page }) => {
    const state = await fixture(page, { configured: false });
    await page.goto(usersUrl);
    await expect(page.getByText(/Password reset delivery is unconfigured/u)).toBeVisible();
    const row = page.getByRole('row', { name: /Business fixture/u });
    await row.getByRole('button', { name: 'Manage scopes' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('North BUH', { exact: false }).first()).toBeVisible();
    await dialog.getByLabel('Scope level').selectOption('division');
    await dialog.getByRole('combobox', { name: 'BUH', exact: true }).selectOption('20');
    await expect(dialog.getByRole('combobox', { name: 'Division', exact: true })
        .getByRole('option', { name: 'North Division' })).toHaveCount(0);
    await expect(dialog.getByRole('combobox', { name: 'Department', exact: true })).toHaveCount(0);
    await dialog.getByRole('combobox', { name: 'Division', exact: true }).selectOption('21');
    await dialog.getByRole('button', { name: 'Add scope' }).click();
    await expect(dialog.getByText('Organization scope assigned.')).toBeVisible();
    expect(state.actions.at(-1)).toEqual({ method: 'POST', path: '/admin/users/2/scopes',
        data: { level: 'division', buhId: 20, divisionId: 21 } });
    await dialog.getByRole('button', { name: 'Revoke scope South BUH / South Division' }).click();
    await dialog.getByLabel('Reason (optional)').fill('End temporary access');
    await dialog.getByRole('button', { name: 'Revoke scope', exact: true }).click();
    await expect(dialog.getByText('Organization scope revoked.')).toBeVisible();
    expect(state.actions.at(-1)).toEqual({ method: 'DELETE', path: '/admin/users/2/scopes/81', data: { reason: 'End temporary access' } });
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await row.getByRole('button', { name: 'Password reset' }).click();
    await expect(dialog.getByText('Password reset email delivery is unconfigured.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Initiate reset' })).toBeDisabled();
});

test('permission matrix groups live grants and saves only the selected role with its revision', async ({ page }) => {
    const state = await fixture(page);
    await page.goto(rolesUrl);
    await expect(page.getByRole('heading', { name: 'Permission matrix' })).toBeVisible();
    await expect(page.getByText('License Management', { exact: true })).toBeVisible();
    await expect(page.getByText('Required', { exact: true }).first()).toBeVisible();
    await page.getByLabel('Role to edit').selectOption('2');
    await page.getByRole('button', { name: 'Edit role grants' }).click();
    await expect(page.getByRole('checkbox', { name: 'IT Manager dashboard.admin.view' })).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'IT Manager reports.view' }).check();
    await page.getByLabel('Reason (optional)').fill('Authorize operational reports');
    await page.getByRole('button', { name: 'Save permissions' }).click();
    await expect(page.getByText('Permissions saved for IT Manager.')).toBeVisible();
    expect(state.actions.at(-1)).toEqual({ method: 'PUT', path: '/admin/roles/2/permissions',
        data: { permissionIds: [2, 3], expectedRevision: 'b'.repeat(64), reason: 'Authorize operational reports' } });
});

test('direct administration routes handle API denial and read-only roles', async ({ page }) => {
    await fixture(page, { canManage: false, denyUsers: true });
    await page.goto(usersUrl);
    await expect(page.getByRole('heading', { name: 'User management access denied' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add User' })).toHaveCount(0);
    await page.goto(rolesUrl);
    await expect(page.getByRole('heading', { name: 'Permission matrix' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit role grants' })).toHaveCount(0);
});
