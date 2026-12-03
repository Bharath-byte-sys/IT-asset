import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createFakePhysicalAssetApi, fixtureMasters } from '../physical-asset-api.fixture.js';

const slugs = { admin: 'admin', it_manager: 'it-manager', business_user: 'business-user' };

// /api/v1/physical-assets is answered by an in-memory stand-in that lives in this test process, so its records survive
// page reloads the way MySQL rows do. Every record is fictional.
async function openWithRole(page, role, tail, api = createFakePhysicalAssetApi({ masters: fixtureMasters })) {
    const slug = slugs[role];
    const user = { id: 'phase-two-fixture', displayName: 'Fixture Account', email: 'fixture@example.test', role };
    const requests = [];
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname.slice('/api/v1'.length);
        requests.push([request.method(), path]);
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'fixture-token' } });
        if (path === '/dashboards/' + slug) return route.fulfill({
            json: { user, role, organizationScopeConfigured: true, capabilities: ['dashboard.' + role + '.view', 'licenses.view'] },
        });
        if (path === '/notifications') return route.fulfill({
            json: { items: [], unreadCount: 0, availableTypes: [], pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } },
        });
        if (path.startsWith('/physical-assets')) {
            if (request.method() !== 'GET' && request.headers()['x-csrf-token'] !== 'fixture-token') {
                return route.fulfill({ status: 403, json: { error: { code: 'CSRF', message: 'Missing CSRF token.' } } });
            }
            const { status, json } = await api.handle(request.method(), path, request.postDataJSON());
            return route.fulfill({ status, json });
        }
        return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/dashboard/' + slug + '/physical-assets/' + tail);
    return { requests, api };
}

test('Admin registers, assigns and returns an asset, and every change is still there after a reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const { requests, api } = await openWithRole(page, 'admin', 'register');
    await expect(page.getByRole('heading', { name: 'Asset Register', exact: true })).toBeVisible();
    await expect(page.getByText('No assets are registered yet.')).toBeVisible();
    await expect(page.getByText('SAMPLE DATA', { exact: true })).toHaveCount(0);
    const navigation = page.getByRole('navigation', { name: 'Admin navigation' });
    await expect(navigation.getByRole('button', { name: 'Physical Assets' })).toHaveAttribute('aria-expanded', 'true');
    await expect(navigation.getByRole('link', { name: 'Asset Masters' })).toBeVisible();

    await page.getByRole('main').getByRole('button', { name: 'Register Asset', exact: true }).click();
    let form = page.getByRole('dialog', { name: 'Register Asset' });
    await form.getByLabel('Asset name').fill('Fixture Laptop');
    await form.locator('select[name="categoryId"]').selectOption({ label: 'Laptop' });
    await form.locator('select[name="manufacturerId"]').selectOption({ label: 'Northstar Fixture' });
    await form.locator('select[name="modelId"]').selectOption({ label: 'Fieldbook 14' });
    await form.getByLabel('Serial number').fill('FX-E2E-001');
    await form.locator('select[name="locationId"]').selectOption({ label: 'Fixture Store' });
    // Organizational ownership through the cascading BUH → Division → Department selects.
    await form.getByRole('combobox', { name: 'BUH', exact: true }).selectOption('Fixture BUH East');
    await form.getByRole('combobox', { name: 'Division', exact: true }).selectOption('Fixture Platform');
    await form.getByRole('combobox', { name: 'Department', exact: true }).selectOption('Fixture Engineering');
    await form.getByRole('button', { name: 'Register Asset' }).click();
    await expect(form).toHaveCount(0);
    const table = page.getByRole('table');
    await expect(table.getByRole('columnheader', { name: 'Owning Division' })).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Owning BUH' })).toBeVisible();
    await expect(table.getByRole('row', { name: /LTP-0001.*Fixture Laptop.*FX-E2E-001.*—.*Fixture Engineering.*Fixture Platform.*Fixture BUH East.*Available/ })).toBeVisible();

    // A duplicate serial is refused by the API and the form stays open with its message.
    await page.getByRole('main').getByRole('button', { name: 'Register Asset', exact: true }).click();
    form = page.getByRole('dialog', { name: 'Register Asset' });
    await form.getByLabel('Asset name').fill('Duplicate Laptop');
    await form.locator('select[name="categoryId"]').selectOption({ label: 'Laptop' });
    await form.locator('select[name="manufacturerId"]').selectOption({ label: 'Northstar Fixture' });
    await form.locator('select[name="modelId"]').selectOption({ label: 'Fieldbook 14' });
    await form.getByLabel('Serial number').fill('fx-e2e-001');
    await form.locator('select[name="locationId"]').selectOption({ label: 'Fixture Store' });
    await form.getByRole('button', { name: 'Register Asset' }).click();
    await expect(form.getByRole('alert')).toHaveText('This serial number is already registered to LTP-0001.');
    await form.getByRole('button', { name: 'Cancel' }).click();

    await page.reload();
    await expect(table.getByRole('row', { name: /LTP-0001.*Fixture Laptop/ })).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(2);

    await table.getByRole('button', { name: 'Assign LTP-0001' }).click();
    const assign = page.getByRole('dialog', { name: 'Assign Asset' });
    await expect(assign.locator('select[name="employeeId"]').locator('option'))
        .toHaveText(['Choose an employee', 'Fixture Analyst (FX001)', 'Fixture Engineer (FX002)', 'Fixture Unplaced (FX004)']);
    await assign.locator('select[name="employeeId"]').selectOption('FX002');
    await expect(assign).toContainText('Fixture BUH West');
    await assign.getByRole('checkbox', { name: 'Charger' }).check();
    await assign.getByRole('button', { name: 'Assign Asset' }).click();
    await expect(assign).toHaveCount(0);
    // The assignee's own department (Fixture Support) shows under their name; the owning columns keep the asset's organization.
    await expect(table.getByRole('row', { name: /LTP-0001.*Fixture Engineer.*Fixture Support.*Fixture Engineering.*Fixture Platform.*Fixture BUH East.*Assigned/ })).toBeVisible();

    await page.reload();
    // The assignee's own department (Fixture Support) shows under their name; the owning columns keep the asset's organization.
    await expect(table.getByRole('row', { name: /LTP-0001.*Fixture Engineer.*Fixture Support.*Fixture Engineering.*Fixture Platform.*Fixture BUH East.*Assigned/ })).toBeVisible();
    await expect(table.getByRole('button', { name: 'Assign LTP-0001' })).toHaveCount(0);

    await page.goto('/dashboard/admin/physical-assets/transfers');
    await expect(page.getByText('Returns are saved to the database.')).toBeVisible();
    await page.getByRole('button', { name: 'Record Return' }).click();
    const giveBack = page.getByRole('dialog', { name: 'Record Asset Return' });
    await giveBack.locator('select').first().selectOption('LTP-0001');
    await giveBack.getByLabel('Outcome').selectOption('Under Inspection');
    await giveBack.getByRole('button', { name: 'Record Return' }).click();
    await expect(giveBack).toHaveCount(0);
    await page.reload();
    const returns = page.getByRole('region', { name: 'Asset Returns' });
    await expect(returns.getByRole('row', { name: /LTP-0001.*Fixture Engineer.*Under Inspection/ })).toBeVisible();

    await page.goto('/dashboard/admin/physical-assets/register');
    await expect(table.getByRole('row', { name: /LTP-0001.*—.*Fixture Engineering.*Fixture Platform.*Fixture BUH East.*Under Inspection/ })).toBeVisible();
    await table.getByRole('button', { name: 'View LTP-0001' }).click();
    const detail = page.getByRole('dialog', { name: 'Fixture Laptop' });
    await expect(detail.getByText(/Assigned → Under Inspection/)).toBeVisible();
    await expect(detail).toContainText('Organizational ownership');
    await expect(detail).toContainText('Current assignment');
    await expect(detail.getByText(/Assigned to Fixture Engineer \(FX002\)/)).toBeVisible();

    expect(api.state.assignments).toHaveLength(1);
    expect(api.state.returns).toHaveLength(1);
    expect(requests.some(([, path]) => path === '/employees' || path.startsWith('/org/'))).toBe(false);
    expect(requests.filter(([method]) => method !== 'GET').every(([, path]) => path.startsWith('/physical-assets'))).toBe(true);
});

test('Admin adds an asset master that persists after a reload', async ({ page }) => {
    await openWithRole(page, 'admin', 'masters');
    await page.getByRole('button', { name: 'Accessories' }).click();
    await page.getByRole('button', { name: 'Add Accessory' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Accessory' });
    await dialog.getByLabel('Code', { exact: true }).fill('MOUSE');
    await dialog.getByLabel('Name', { exact: true }).fill('Fixture Mouse');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveText('Accessory saved.');
    await page.reload();
    await page.getByRole('button', { name: 'Accessories' }).click();
    await expect(page.getByRole('row', { name: /MOUSE.*Fixture Mouse.*Active/ })).toBeVisible();
});

test('IT Manager can assign but not register without the grant, and cannot reach Asset Masters', async ({ page }) => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters, actions: { masters: false, register: false, assign: true } });
    await openWithRole(page, 'it_manager', 'register', api);
    const main = page.getByRole('main');
    await expect(main.getByRole('button', { name: 'Assign Asset', exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Register Asset', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Asset Masters' })).toHaveCount(0);
    await page.goto('/dashboard/it-manager/physical-assets/masters');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
});

test('Business User sees the dashboard without calling the asset API or seeing operations', async ({ page }) => {
    const { requests } = await openWithRole(page, 'business_user', 'dashboard');
    await expect(page.getByText('Your department’s asset dashboard is part of a later milestone.')).toBeVisible();
    expect(requests.some(([, path]) => path.startsWith('/physical-assets') || path === '/employees' || path.startsWith('/org/'))).toBe(false);
    await expect(page.getByRole('heading', { name: 'Asset Dashboard', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Asset Register' })).toHaveCount(0);
    await page.goto('/dashboard/business-user/physical-assets/register');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

// Opt-in: PHASE2_MAIN_SNAPSHOT points at JSON exported from the live physical-asset service on main (kept outside the repo,
// because it lists real employees). The browser renders those records unchanged and they remain after a reload.
test('imported main-database sample hardware renders as SAMPLE in the register, masters and dashboard after reloads', async ({ page }) => {
    test.skip(!process.env.PHASE2_MAIN_SNAPSHOT, 'Set PHASE2_MAIN_SNAPSHOT to an export of the live physical-asset API.');
    const snapshot = JSON.parse(readFileSync(process.env.PHASE2_MAIN_SNAPSHOT, 'utf8'));
    const writes = [];
    const api = {
        handle: async (method, path) => {
            if (method !== 'GET') { writes.push([method, path]); return { status: 409, json: { error: { code: 'READ_ONLY', message: 'Read-only check.' } } }; }
            if (path === '/physical-assets/lookups') return { status: 200, json: snapshot.lookups };
            if (path === '/physical-assets/records') return { status: 200, json: snapshot.records };
            if (path === '/physical-assets') return { status: 200, json: { items: snapshot.items } };
            const detail = snapshot.details[path.split('/')[2]];
            return detail ? { status: 200, json: { item: detail } } : { status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.' } } };
        },
    };
    await openWithRole(page, 'admin', 'register', api);
    const table = page.getByRole('table');
    await expect(page.getByText('12 fictional test assets are included')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /^12 assets$/ })).toBeVisible();
    // Unassigned sample hardware: Employee and the owning Department, Division and BUH all read "—".
    for (const code of ['DSK-0001', 'PRN-0001']) {
        await page.getByRole('searchbox', { name: 'Search assets' }).fill(code);
        await expect(table.getByRole('row', { name: new RegExp(code + String.raw`.*SAMPLE.*DEMO-2026-SN\S*\s*—\s*—\s*—\s*—.*Available`) })).toBeVisible();
    }
    // TEST-assigned sample hardware: the employee carries a TEST badge, and the owning columns show the organization the
    // workbook states for the asset (saved in physical_assets, separately from the assignment snapshot).
    const assigned = snapshot.items.filter(item => item.assignment);
    expect(assigned.length).toBe(6);
    expect(assigned.every(item => item.assignment.isTest && item.departmentName && item.divisionName && item.buhName)).toBe(true);
    for (const code of ['LAP-0001', 'MON-0002']) {
        await page.getByRole('searchbox', { name: 'Search assets' }).fill(code);
        const row = table.getByRole('row', { name: new RegExp(code
            + String.raw`.*SAMPLE.*DEMO-2026-SN.*TEST.*Research & Development \(S\)\s*Power Engineering \(S\)\s*\S.*Assigned`) });
        await expect(row).toBeVisible();
        await expect(row.getByText('TEST', { exact: true })).toBeVisible();
    }
    await page.getByRole('searchbox', { name: 'Search assets' }).fill('LAP-0001');
    await table.getByRole('button', { name: 'View LAP-0001' }).click();
    const detail = page.getByRole('dialog', { name: 'Latitude 5450' });
    await expect(detail).toContainText('SAMPLE / TEST — fictional, not company data');
    await expect(detail).toContainText('SHRI OMKAR SYSTEMS');
    await expect(detail).toContainText('TEST assignment of sample hardware — not genuine custody');
    await expect(detail).toContainText('Research & Development (S)');
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.getByText('Sample / Test Value (not official)', { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: /^12 assets$/ })).toBeVisible();
    await page.goto('/dashboard/admin/physical-assets/masters');
    await expect(page.getByRole('row', { name: /LAP.*Laptop.*LAP.*36.*Active/ })).toBeVisible();
    await page.getByRole('button', { name: 'Models' }).click();
    await expect(page.getByRole('row', { name: /5450.*Latitude 5450.*Dell.*Laptop/ })).toBeVisible();
    await page.goto('/dashboard/admin/physical-assets/dashboard');
    const card = label => page.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
    await expect(card('Total Registered Assets')).toHaveText('12');
    await expect(card('Sample / Test Assets')).toHaveText('12');
    await expect(card('Sample / Test Purchase Value (not official)')).toContainText('5,52,000');
    await expect(card(/^Total Purchase Value$/)).not.toContainText('5,52,000');
    expect(writes).toEqual([]);
});
