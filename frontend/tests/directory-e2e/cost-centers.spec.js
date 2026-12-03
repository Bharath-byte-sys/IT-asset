import { expect, test } from '@playwright/test';

const url = '/dashboard/admin/organization/cost-centers';
const user = { id: 'cost-centers-test', email: 'cost-centers@example.test', displayName: 'Cost centers test admin', role: 'admin' };
const eastBuh = { id: 1, buhName: 'East unit', status: 'Active' };
const westBuh = { id: 2, buhName: 'West unit', status: 'Active' };
const eastDivision = { id: 3, divisionName: 'East division', buh: eastBuh, status: 'active' };
const westDivision = { id: 4, divisionName: 'West division', buh: westBuh, status: 'active' };
const departments = [
    { id: 7, departmentName: 'Design', division: eastDivision, buh: eastBuh, status: 'active' },
    { id: 8, departmentName: 'Operations', division: westDivision, buh: westBuh, status: 'active' },
];

// Mirrors GET /org/cost-centers: archived centers are never returned, so the fixture starts like main MySQL
// (only archived SMP samples) with an empty company list. State lives here, so it survives a page reload.
async function useCostCenterApi(page, { centers = [] } = {}) {
    const state = { centers: [...centers], writes: [], nextId: 500 };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const method = request.method();
        const address = new URL(request.url());
        const endpoint = address.pathname.slice('/api/v1'.length);
        const send = (data, status = 200) => route.fulfill({ status, json: data });
        const actions = { view: true, edit: true };
        if (endpoint === '/auth/me') return send({ user, passwordChangeRequired: false });
        if (endpoint === '/dashboards/admin') return send({ user, role: 'admin', capabilities: ['dashboard.admin.view', 'employees.view'] });
        if (endpoint === '/auth/csrf') return send({ csrfToken: 'cost-centers-csrf' });
        if (endpoint === '/notifications') return send({ items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } });
        if (endpoint === '/org/buh') return send({ items: [eastBuh, westBuh] });
        if (endpoint === '/org/divisions') return send({ items: [eastDivision, westDivision] });
        if (endpoint === '/org/departments') return send({ items: departments });
        if (endpoint === '/org/cost-centers' && method === 'GET') {
            const query = Object.fromEntries(address.searchParams);
            const q = (query.q ?? '').toLowerCase();
            const sorted = [...state.centers].sort((a, b) => a.costCenterCode.localeCompare(b.costCenterCode));
            const filtered = sorted.filter(item => (!q || [item.costCenterCode, item.costCenterName].some(v => v.toLowerCase().includes(q)))
                && (!query.status || item.status === query.status));
            const pageSize = Number(query.pageSize) || 15;
            const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
            const current = Math.min(Number(query.page) || 1, totalPages);
            const active = state.centers.filter(item => item.status === 'active').length;
            return send({ actions, items: filtered.slice((current - 1) * pageSize, current * pageSize),
                summary: { total: state.centers.length, active, inactive: state.centers.length - active },
                pagination: { page: current, pageSize, total: filtered.length, totalPages } });
        }
        if (method !== 'GET') expect(request.headers()['x-csrf-token']).toBe('cost-centers-csrf');
        if (endpoint === '/org/cost-centers' && method === 'POST') {
            const fields = request.postDataJSON();
            state.writes.push({ method, fields });
            const department = departments.find(row => row.id === fields.departmentId);
            const item = { id: state.nextId++, costCenterCode: fields.costCenterCode, costCenterName: fields.costCenterName,
                status: fields.status, department, division: department.division, buh: department.buh, subscriptions: [] };
            state.centers.push(item);
            return send({ item }, 201);
        }
        const match = /^\/org\/cost-centers\/(\d+)(\/status)?$/.exec(endpoint);
        const index = match ? state.centers.findIndex(item => item.id === Number(match[1])) : -1;
        if (index >= 0 && method === 'GET') return send({ item: { ...state.centers[index], departmentLocked: false }, actions });
        if (index >= 0 && method === 'PUT') {
            const fields = request.postDataJSON();
            state.writes.push({ method, fields });
            const department = departments.find(row => row.id === fields.departmentId);
            state.centers[index] = { ...state.centers[index], costCenterCode: fields.costCenterCode,
                costCenterName: fields.costCenterName, department, division: department.division, buh: department.buh };
            return send({ item: state.centers[index] });
        }
        if (index >= 0 && match[2] && method === 'PATCH') {
            const { status } = request.postDataJSON();
            state.writes.push({ method, status });
            state.centers[index] = { ...state.centers[index], status };
            return send({ item: state.centers[index] });
        }
        return send({ error: { code: 'NOT_FOUND', message: 'Unexpected fixture route ' + method + ' ' + endpoint } }, 404);
    });
    return state;
}

test('empty company list, add with cascading hierarchy, persistence, view, edit, deactivate and activate', async ({ page }) => {
    const state = await useCostCenterApi(page);
    await page.goto(url);
    const empty = page.getByRole('status').filter({ hasText: 'No company cost centers added yet' });
    await expect(empty).toBeVisible();
    await expect(empty).toContainText('Archived sample centers are hidden');
    await expect(page.getByLabel('Cost center totals')).toContainText('Total Cost Centers0');

    await empty.getByRole('button', { name: 'Add Cost Center' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Cost Center' });
    await dialog.getByRole('textbox', { name: 'Cost Center Name' }).fill('Design Services');
    await dialog.getByRole('textbox', { name: 'Cost Center Code' }).fill('CC-DES-01');
    const buh = dialog.getByRole('combobox', { name: 'BUH', exact: true });
    const division = dialog.getByRole('combobox', { name: 'Division', exact: true });
    const department = dialog.getByRole('combobox', { name: 'Department', exact: true });
    await expect(division).toBeDisabled();
    await expect(department).toBeDisabled();
    await buh.selectOption({ label: 'East unit' });
    await expect(division.locator('option', { hasText: 'West division' })).toHaveCount(0);
    await division.selectOption({ label: 'East division' });
    await expect(department.locator('option', { hasText: 'Operations' })).toHaveCount(0);
    await department.selectOption({ label: 'Design' });
    await dialog.getByRole('button', { name: 'Save Cost Center' }).click();

    const row = page.getByRole('row', { name: /CC-DES-01/ });
    await expect(row).toContainText('Design Services');
    await expect(row).toContainText('East division');
    await expect(page.getByRole('status').filter({ hasText: 'Cost center created.' })).toBeVisible();
    expect(state.writes[0].fields).toEqual({ costCenterName: 'Design Services', costCenterCode: 'CC-DES-01',
        status: 'active', buhId: 1, divisionId: 3, departmentId: 7 });

    await page.reload();
    await expect(page.getByRole('row', { name: /CC-DES-01/ })).toBeVisible();
    await expect(page.getByText('No company cost centers added yet')).toHaveCount(0);

    await page.getByRole('button', { name: 'View Design Services' }).click();
    const view = page.getByRole('dialog', { name: 'View Cost Center' });
    await expect(view).toContainText('CC-DES-01');
    await view.getByRole('button', { name: 'Close cost center dialog' }).click();

    await page.getByRole('button', { name: 'Edit Design Services' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Cost Center' });
    await edit.getByRole('textbox', { name: 'Cost Center Name' }).fill('Design Platform');
    await edit.getByRole('button', { name: 'Save Cost Center' }).click();
    await expect(page.getByRole('row', { name: /CC-DES-01/ })).toContainText('Design Platform');

    await page.getByRole('button', { name: 'Deactivate Design Platform' }).click();
    await page.getByRole('dialog', { name: 'Deactivate Cost Center' }).getByRole('button', { name: 'Deactivate Cost Center' }).click();
    await expect(page.getByRole('row', { name: /CC-DES-01/ })).toContainText('Inactive');
    await page.getByRole('button', { name: 'Activate Design Platform' }).click();
    await page.getByRole('dialog', { name: 'Activate Cost Center' }).getByRole('button', { name: 'Activate Cost Center' }).click();
    await expect(page.getByRole('row', { name: /CC-DES-01/ })).toContainText('Active');
    expect(state.writes.map(write => write.method)).toEqual(['POST', 'PUT', 'PATCH', 'PATCH']);
});

test('active and inactive centers list with search and server pagination', async ({ page }) => {
    const centers = Array.from({ length: 17 }, (_, index) => ({
        id: index + 1, costCenterCode: 'CC-' + String(index + 1).padStart(3, '0'), costCenterName: 'Center ' + (index + 1),
        status: index % 4 === 0 ? 'inactive' : 'active', department: departments[0], division: eastDivision, buh: eastBuh,
    }));
    await useCostCenterApi(page, { centers });
    await page.goto(url);
    await expect(page.getByRole('row', { name: /CC-001/ })).toContainText('Inactive');
    await expect(page.getByRole('row', { name: /CC-002/ })).toContainText('Active');
    await expect(page.locator('.cost-center-table tbody tr')).toHaveCount(15);
    await page.getByRole('button', { name: /next/i }).first().click();
    await expect(page.getByRole('row', { name: /CC-017/ })).toBeVisible();
    await expect(page.locator('.cost-center-table tbody tr')).toHaveCount(2);

    await page.getByRole('searchbox').fill('Center 16');
    await page.getByRole('searchbox').press('Enter');
    await expect(page.locator('.cost-center-table tbody tr')).toHaveCount(1);
    await expect(page.getByRole('row', { name: /CC-016/ })).toBeVisible();
    await page.getByRole('searchbox').fill('no such center');
    await page.getByRole('searchbox').press('Enter');
    await expect(page.getByText('No records match your search or filters.')).toBeVisible();
    await expect(page.getByText('No company cost centers added yet')).toHaveCount(0);
});
