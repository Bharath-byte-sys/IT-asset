import { randomBytes } from 'node:crypto';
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
        if (path.startsWith('/physical-assets') || path === '/vendors') {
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
    await expect(page.getByRole('region', { name: 'Asset Returns' })).toBeVisible();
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

async function categoryTestApi() {
    const { PHASE2_CATEGORY_MYSQL_BASE_URL: baseUrl, PHASE2_CATEGORY_MYSQL_PROOF: proof,
        PHASE2_CATEGORY_MYSQL_REQUEST_ORIGIN: origin, PHASE2_CATEGORY_MYSQL_SESSION: session } = process.env;
    if (!baseUrl) return createFakePhysicalAssetApi({ masters: fixtureMasters });
    const target = new URL(baseUrl);
    const fixtureToken = /^[A-Za-z0-9_-]{43}$/u;
    if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.origin !== baseUrl
        || Number(target.port) < 1024 || origin !== 'http://127.0.0.1:5173'
        || !fixtureToken.test(proof ?? '') || !fixtureToken.test(session ?? '')) {
        throw new Error('Use the temporary MySQL fixture API with its fixture session.');
    }
    const confirmed = await fetch(baseUrl + '/_physical-asset-test-fixture', {
        headers: { 'X-Physical-Asset-Fixture': proof }, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (confirmed.status !== 204) throw new Error('The endpoint does not match the isolated Physical Assets fixture.');
    return {
        async handle(method, path, body) {
            if (method !== 'GET' && !(method === 'POST' && path === '/physical-assets/masters/categories')
                && !(method === 'PUT' && /^\/physical-assets\/masters\/categories\/\d+$/u.test(path))) {
                throw new Error('Only category writes are permitted in this test.');
            }
            const csrf = randomBytes(32).toString('base64url');
            const headers = {
                Origin: origin,
                Cookie: 'iam_session=' + session + '; iam_csrf=' + csrf,
                'Content-Type': 'application/json',
                'X-CSRF-Token': csrf,
            };
            const result = await fetch(baseUrl + '/api/v1' + path, {
                method, headers, redirect: 'error', ...(method !== 'GET' && { body: JSON.stringify(body) }),
            });
            return { status: result.status, json: await result.json() };
        },
    };
}

test('Register Asset assigns an optional searchable employee in one step and edit keeps custody behind Return or Transfer', async ({ page }) => {
    const { api } = await openWithRole(page, 'admin', 'register');
    const startForm = async (name, serial) => {
        await page.getByRole('main').getByRole('button', { name: 'Register Asset', exact: true }).click();
        const form = page.getByRole('dialog', { name: 'Register Asset' });
        await form.getByLabel('Asset name').fill(name);
        await form.locator('select[name="categoryId"]').selectOption({ label: 'Laptop' });
        await form.locator('select[name="manufacturerId"]').selectOption({ label: 'Northstar Fixture' });
        await form.locator('select[name="modelId"]').selectOption({ label: 'Fieldbook 14' });
        await form.getByLabel('Serial number').fill(serial);
        await form.locator('select[name="locationId"]').selectOption({ label: 'Fixture Store' });
        await form.getByRole('combobox', { name: 'BUH', exact: true }).selectOption('Fixture BUH East');
        await form.getByRole('combobox', { name: 'Division', exact: true }).selectOption('Fixture Platform');
        await form.getByRole('combobox', { name: 'Department', exact: true }).selectOption('Fixture Engineering');
        return form;
    };

    // Search by email, Employee ID or name; options read "Employee Name — Employee ID".
    let form = await startForm('Assigned Fixture Laptop', 'FX-REG-001');
    const picker = form.getByRole('combobox', { name: 'Current assigned employee' });
    await expect(picker).toHaveAttribute('placeholder', 'Unassigned — search name, Employee ID or email');
    const people = form.getByRole('listbox', { name: 'Current assigned employee' });
    await picker.fill('fx002@example');
    await expect(people.getByRole('option')).toHaveText(['Fixture Engineer — FX002']);
    await picker.fill('FX004');
    await expect(people.getByRole('option', { name: 'Fixture Unplaced — FX004' })).toHaveAttribute('aria-disabled', 'true');
    await picker.fill('engineer');
    await people.getByRole('option', { name: 'Fixture Engineer — FX002' }).click();
    // The employee's own organization is shown separately from the asset's owning organization.
    await expect(form.getByText("Assigned employee's Department")).toBeVisible();
    await expect(form.locator('.asset-ops-facts')).toContainText('Fixture Support');
    await expect(form.locator('.asset-ops-facts')).toContainText('Fixture BUH West');
    await expect(form.getByRole('combobox', { name: 'Department', exact: true })).toHaveValue('Fixture Engineering');
    await expect(form.locator('select[name="status"]')).toBeDisabled();
    await form.getByRole('button', { name: 'Register Asset' }).click();
    await expect(form).toHaveCount(0);
    const created = api.calls.filter(([name]) => name === 'createAsset').at(-1)[1];
    expect([created.assignedEmployeeId, created.status, created.departmentId]).toEqual(['102', 'available', '21']);
    expect(api.calls.some(([name]) => name === 'assignAsset')).toBe(false);
    const table = page.getByRole('table');
    const assignedRow = /LTP-0001.*Assigned Fixture Laptop.*Fixture Engineer.*Fixture Support.*Fixture Engineering.*Fixture Platform.*Fixture BUH East.*Assigned/;
    await expect(table.getByRole('row', { name: assignedRow })).toBeVisible();

    // Without an employee the asset is Available and Unassigned.
    form = await startForm('Unassigned Fixture Laptop', 'FX-REG-002');
    await form.getByRole('button', { name: 'Register Asset' }).click();
    await expect(form).toHaveCount(0);
    expect(api.calls.filter(([name]) => name === 'createAsset').at(-1)[1]).not.toHaveProperty('assignedEmployeeId');
    await expect(table.getByRole('row', { name: /LTP-0002.*Unassigned Fixture Laptop.*Available/ })).toBeVisible();

    // Persisted after a reload; Edit shows the holder read-only and points to Return or Transfer.
    await page.reload();
    await expect(table.getByRole('row', { name: assignedRow })).toBeVisible();
    await table.getByRole('button', { name: 'Edit LTP-0001' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Asset' });
    await expect(edit.getByLabel('Current assigned employee')).toHaveValue('Fixture Engineer — FX002');
    await expect(edit.getByLabel('Current assigned employee')).toHaveAttribute('readonly', '');
    await expect(edit.getByText('Use Transfers & Returns to change who holds this asset.')).toBeVisible();
    await expect(edit.getByRole('combobox', { name: 'Current assigned employee' })).toHaveCount(0);
    expect(api.state.assignments.filter(row => row.status === 'active')).toHaveLength(1);
});

test('Procurement Draft picks a searchable vendor, adds a new vendor, totals the cost and is still saved after a reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const { api } = await openWithRole(page, 'admin', 'procurement');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Procurement Drafts' })).toBeVisible();
    await expect(page.getByText('PREVIEW', { exact: true })).toHaveCount(0);
    await expect(main.getByText('No procurement drafts have been saved.')).toBeVisible();

    await main.getByRole('button', { name: 'New Procurement Draft' }).click();
    const form = page.getByRole('dialog', { name: 'New Procurement Draft' });
    await expect(form.getByText('PREVIEW', { exact: true })).toHaveCount(0);
    // Invoice number, tax and notes are not part of a draft.
    for (const removed of ['Invoice number', 'Tax total', 'Notes']) await expect(form.getByLabel(removed)).toHaveCount(0);

    // The vendor dropdown lists active vendors and filters as you type.
    const vendor = form.getByRole('combobox', { name: 'Vendor', exact: true });
    await vendor.click();
    const vendorList = form.getByRole('listbox', { name: 'Vendor' });
    await expect(vendorList.getByRole('option', { name: 'Fixture Hardware Vendor — FXV' })).toBeVisible();
    await vendor.fill('fixture hardware vendor');
    await expect(vendorList.getByRole('option')).toHaveText(['Fixture Hardware Vendor — FXV']);

    // A new name offers Add New Vendor; the small form refuses a duplicate and then saves through the Vendor API.
    await vendor.fill('Fixture Hardware Vendor');
    await expect(vendorList.getByRole('option', { name: /Add New Vendor/ })).toHaveCount(0);
    await vendor.fill('Orbit Fixture Supplies');
    await vendorList.getByRole('option', { name: 'Add New Vendor: “Orbit Fixture Supplies”' }).click();
    const vendorForm = form.getByRole('group', { name: 'Add New Vendor' });
    await expect(vendorForm.getByLabel('Vendor name')).toHaveValue('Orbit Fixture Supplies');
    await expect(vendorForm.getByLabel('Vendor code')).toHaveValue('ORBIT-FIXTURE-SUPPLIES');
    await expect(form.getByRole('button', { name: 'Save Draft' })).toBeDisabled();
    await vendorForm.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(vendorForm.getByRole('alert')).toHaveText('Enter the vendor name, vendor code and vendor category.');
    await vendorForm.getByLabel('Vendor name').fill('fixture hardware vendor');
    await vendorForm.getByLabel('Vendor category').selectOption('IT Hardware');
    await vendorForm.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(vendorForm.getByRole('alert')).toHaveText('A vendor named Fixture Hardware Vendor already exists. Choose it from the Vendor list.');
    await vendorForm.getByLabel('Vendor name').fill('Orbit Fixture Supplies');
    await vendorForm.getByLabel('Vendor code').fill('ORBIT');
    await vendorForm.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(vendorForm).toHaveCount(0);
    await expect(vendor).toHaveValue('Orbit Fixture Supplies — ORBIT');
    expect(api.calls.filter(([name]) => name === 'createVendor')).toEqual([
        ['createVendor', { vendorName: 'Orbit Fixture Supplies', vendorCode: 'ORBIT', vendorCategory: 'IT Hardware' }],
    ]);

    // The total is quantity × unit cost.
    await form.getByLabel('Purchase order number').fill('PO-FX-001');
    await form.getByLabel('Currency').selectOption('USD');
    await form.getByLabel('Asset model / item').selectOption({ label: 'Northstar Fixture Fieldbook 14 (FB14) · Laptop' });
    await form.getByLabel('Quantity').fill('3');
    await form.getByLabel('Unit cost').fill('1250.50');
    await expect(form.getByText('Total purchase cost')).toBeVisible();
    await expect(form.getByText('$3,751.50')).toBeVisible();
    await form.getByRole('button', { name: 'Save Draft' }).click();
    await expect(form).toHaveCount(0);
    const purchase = api.calls.find(([name]) => name === 'createProcurement')[1];
    expect(purchase).toEqual({ vendorId: api.vendors.at(-1).id, purchaseOrderNumber: 'PO-FX-001', purchaseDate: expect.any(String),
        currency: 'USD', lines: [{ modelId: '3', quantity: 3, unitCost: '1250.50' }] });
    const row = main.getByRole('row', { name: /PROC-000001.*PO-FX-001.*Orbit Fixture Supplies.*Northstar Fixture Fieldbook 14.*3.*\$3,751\.50.*Draft/ });
    await expect(row).toBeVisible();

    // Saved in the API, so a reload shows the same draft.
    await page.reload();
    await expect(main.getByRole('row', { name: /PROC-000001.*PO-FX-001.*Orbit Fixture Supplies.*\$3,751\.50.*Draft/ })).toBeVisible();
    await main.getByRole('button', { name: 'View Northstar Fixture Fieldbook 14' }).click();
    const detail = page.getByRole('dialog', { name: 'Northstar Fixture Fieldbook 14' });
    await expect(detail.getByText('$1,250.50')).toBeVisible();
    await expect(detail.getByText('Invoice number')).toHaveCount(0);
});

test('IT Manager without the register grant cannot create a procurement draft or add vendors', async ({ page }) => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters, actions: { masters: false, register: false, assign: true }, vendorWrites: false });
    await openWithRole(page, 'it_manager', 'procurement', api);
    await expect(page.getByRole('main').getByRole('heading', { name: 'Procurement Drafts' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New Procurement Draft' })).toHaveCount(0);
});

test('Admin adds, views and edits a category and can select it in the register after a reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const { requests } = await openWithRole(page, 'admin', 'masters', await categoryTestApi());
    await expect(page.locator('.internal-theme')).toHaveAttribute('data-theme', 'dark');
    const categoryTable = page.getByRole('table', { name: 'Categories' });
    await page.getByRole('button', { name: 'Add Category', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Category' });
    await expect(add.getByLabel('Name', { exact: true })).toBeVisible();
    await expect(add.getByLabel('Code', { exact: true })).toBeVisible();
    await expect(add.getByLabel('Status', { exact: true })).toBeVisible();
    await expect(add.getByLabel('Asset ID prefix')).not.toBeVisible();
    await expect(add.getByLabel('Parent category')).not.toBeVisible();
    await add.getByLabel('Name', { exact: true }).fill('Fixture Robotics Tools');
    await add.getByLabel('Code', { exact: true }).fill('QA-ROBOT');
    await add.getByText('Advanced Settings', { exact: true }).click();
    await expect(add.getByLabel('Asset ID prefix')).toHaveValue('QAROBOT');
    await expect(add.getByLabel('Capitalization applicable')).not.toBeChecked();
    await expect(add.getByLabel('Depreciation applicable')).not.toBeChecked();
    await add.getByLabel('Asset ID prefix').fill('QBTOOLS');
    await add.getByLabel('Parent category').selectOption({ label: 'Laptop' });
    await add.getByLabel('Description').fill('Fixture category notes');
    await add.getByLabel('Capitalization applicable').check();
    await add.getByLabel('Default useful life (months)').fill('60');
    await add.getByText('Advanced Settings', { exact: true }).click();
    await add.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(add).toHaveCount(0);
    await expect(categoryTable.getByRole('row', { name: /QA-ROBOT.*Fixture Robotics Tools.*Active/ })).toBeVisible();

    await categoryTable.getByRole('button', { name: 'View Fixture Robotics Tools', exact: true }).click();
    const original = page.getByRole('dialog', { name: 'Fixture Robotics Tools', exact: true });
    await expect(original.getByText('QBTOOLS', { exact: true })).toBeVisible();
    await expect(original.getByText('Fixture category notes', { exact: true })).toBeVisible();
    await original.getByRole('button', { name: 'Close', exact: true }).click();

    await categoryTable.getByRole('button', { name: 'Edit Fixture Robotics Tools', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Category' });
    await expect(edit.getByLabel('Asset ID prefix')).not.toBeVisible();
    await edit.getByLabel('Code', { exact: true }).fill('QA-ROBOT2');
    await edit.getByLabel('Name', { exact: true }).fill('Fixture Robotics Equipment');
    await edit.getByText('Advanced Settings', { exact: true }).click();
    await expect(edit.getByLabel('Asset ID prefix')).toHaveValue('QBTOOLS');
    await expect(edit.getByLabel('Capitalization applicable')).toBeChecked();
    await expect(edit.getByLabel('Depreciation applicable')).not.toBeChecked();
    await expect(edit.getByLabel('Default useful life (months)')).toHaveValue('60');
    await edit.getByLabel('Individual asset tracking required').uncheck();
    await edit.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(edit).toHaveCount(0);
    await expect(categoryTable.getByRole('row', { name: /QA-ROBOT2.*Fixture Robotics Equipment.*Active/ })).toBeVisible();

    const navigation = page.getByRole('navigation', { name: 'Admin navigation' });
    await navigation.getByRole('link', { name: 'Asset Register', exact: true }).click();
    await page.getByRole('main').getByRole('button', { name: 'Register Asset', exact: true }).click();
    const register = page.getByRole('dialog', { name: 'Register Asset' });
    await register.locator('select[name="categoryId"]').selectOption({ label: 'Fixture Robotics Equipment' });
    await expect(register.locator('select[name="categoryId"] option:checked')).toHaveText('Fixture Robotics Equipment');

    await page.reload();
    await navigation.getByRole('link', { name: 'Asset Masters', exact: true }).click();
    await categoryTable.getByRole('button', { name: 'View Fixture Robotics Equipment', exact: true }).click();
    const saved = page.getByRole('dialog', { name: 'Fixture Robotics Equipment', exact: true });
    await expect(saved.getByText('QBTOOLS', { exact: true })).toBeVisible();
    await expect(saved.getByText('Fixture category notes', { exact: true })).toBeVisible();
    const writes = requests.filter(([method]) => method !== 'GET');
    expect(writes.map(([method]) => method)).toEqual(['POST', 'PUT']);
    expect(writes.every(([, path]) => path.startsWith('/physical-assets/masters/categories'))).toBe(true);
});

test('Admin adds an asset master that persists after a reload', async ({ page }) => {
    await openWithRole(page, 'admin', 'masters');
    await page.getByRole('button', { name: 'Accessories' }).click();
    await page.getByRole('button', { name: 'Add Accessory' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Accessory' });
    await dialog.getByLabel('Code', { exact: true }).fill('MOUSE');
    await dialog.getByLabel('Name', { exact: true }).fill('Fixture Mouse');
    await dialog.getByLabel('Description').fill('Fixture optical peripheral');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveText('Accessory saved.');
    await page.reload();
    await page.getByRole('button', { name: 'Accessories' }).click();
    const table = page.getByRole('table', { name: 'Accessories' });
    await expect(table.getByRole('columnheader')).toHaveText(['Name', 'Code', 'Status', 'Actions']);
    await page.getByRole('searchbox', { name: 'Search accessories' }).fill('optical peripheral');
    await expect(table.getByRole('row', { name: /Fixture Mouse.*MOUSE.*Active/ })).toBeVisible();
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await table.getByRole('button', { name: 'View Fixture Mouse' }).click();
    await expect(page.getByRole('dialog', { name: 'Fixture Mouse' })).toContainText('Fixture optical peripheral');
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
    // Business Users land on the Physical Assets tab of their own dashboard, which reads only the scoped
    // /dashboards/business-user/physical-assets endpoint (covered by buh-physical-assets.test.jsx).
    await expect(page.getByRole('tab', { name: 'Physical Assets', selected: true })).toBeVisible();
    expect(requests.some(([, path]) => path.startsWith('/physical-assets') || path === '/employees' || path.startsWith('/org/'))).toBe(false);
    const dataRequests = requests.filter(([, path]) => !path.startsWith('/auth/') && path !== '/notifications');
    expect(dataRequests.length).toBeGreaterThan(0);
    expect(dataRequests.every(([method, path]) => method === 'GET' && path.startsWith('/dashboards/business-user'))).toBe(true);
    await expect(page.getByRole('link', { name: 'Asset Register' })).toHaveCount(0);
    await page.goto('/dashboard/business-user/physical-assets/register');
    // Any other Business User path stays on the dashboard-only view; the operational register never renders.
    await expect(page.getByRole('heading', { name: 'Business User Dashboard', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Asset Register' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Register Asset/i })).toHaveCount(0);
    expect(requests.some(([, path]) => path.startsWith('/physical-assets'))).toBe(false);
});

// Opt-in: PHASE2_MAIN_SNAPSHOT points at JSON exported from the live physical-asset service on main (kept outside the repo,
// because it lists real employees). The browser renders those records unchanged and they remain after a reload.
test('live MySQL data renders all five simplified Asset Masters tabs, the register and the dashboard', async ({ page }) => {
    test.skip(!process.env.PHASE2_MAIN_SNAPSHOT, 'Set PHASE2_MAIN_SNAPSHOT to an export of the live physical-asset API.');
    await page.emulateMedia({ colorScheme: 'dark' });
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
    const assigned = snapshot.items.filter(item => item.assignment);
    expect(assigned).toHaveLength(6);
    expect(assigned.every(item => item.assignment.isTest && item.departmentName && item.divisionName && item.buhName)).toBe(true);
    const registerHeaders = await table.getByRole('columnheader').allTextContents();
    for (const code of ['DSK-0001', 'PRN-0001', 'LAP-0001', 'MON-0002']) {
        const asset = snapshot.items.find(item => item.assetCode === code);
        await page.getByRole('searchbox', { name: 'Search assets' }).fill(code);
        const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: code, exact: true }) });
        const cell = header => row.locator('th, td').nth(registerHeaders.indexOf(header));
        await expect(row.getByText('SAMPLE', { exact: true })).toBeVisible();
        await expect(cell('Serial Number')).toHaveText(asset.serialNumber);
        for (const [header, key] of [['Owning Department', 'departmentName'], ['Owning Division', 'divisionName'], ['Owning BUH', 'buhName']]) {
            await expect(cell(header)).toHaveText(asset[key] ?? '\u2014');
        }
        await expect(cell('Status')).toHaveText(asset.assignment ? 'Assigned' : 'Available');
        if (asset.assignment) await expect(cell('Employee').getByText('TEST', { exact: true })).toBeVisible();
        else await expect(cell('Employee')).toHaveText('\u2014');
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

    // Organization filters list every active Phase 1 master and cascade BUH → Division → Department by owning organization.
    const { organization, organizationUnits: units } = snapshot.lookups;
    const filter = name => page.getByRole('combobox', { name, exact: true });
    const choices = name => filter(name).locator('option');
    const assetCount = count => page.getByRole('status').filter({ hasText: new RegExp('^' + count + ' assets?$') });
    await page.getByRole('searchbox', { name: 'Search assets' }).fill('');
    expect([units.buhs.length, units.divisions.length, organization.length]).toEqual([7, 12, 35]);
    await expect(choices('BUH')).toHaveCount(8);
    await expect(choices('Division')).toHaveCount(13);
    await expect(choices('Department')).toHaveCount(36);
    const owned = snapshot.items.find(item => item.departmentId != null);
    await filter('BUH').selectOption(String(owned.buhId));
    await expect(choices('Division')).toHaveCount(units.divisions.filter(row => row.buhId === owned.buhId).length + 1);
    await expect(choices('Department')).toHaveCount(organization.filter(row => row.buhId === owned.buhId).length + 1);
    await expect(assetCount(snapshot.items.filter(item => item.buhId === owned.buhId).length)).toBeVisible();
    await filter('Division').selectOption(String(owned.divisionId));
    await expect(choices('Department')).toHaveCount(organization.filter(row => row.divisionId === owned.divisionId).length + 1);
    await filter('Department').selectOption(String(owned.departmentId));
    const inDepartment = snapshot.items.filter(item => item.departmentId === owned.departmentId);
    await expect(assetCount(inDepartment.length)).toBeVisible();
    for (const item of inDepartment) await expect(table.getByRole('rowheader', { name: item.assetCode, exact: true })).toBeVisible();
    // A new BUH clears the Division and Department it no longer contains; a BUH without assets shows the empty state.
    const empty = units.buhs.find(buh => !snapshot.items.some(item => item.buhId === buh.id));
    await filter('BUH').selectOption(String(empty.id));
    await expect(filter('Division')).toHaveValue('');
    await expect(filter('Department')).toHaveValue('');
    await expect(assetCount(0)).toBeVisible();
    await expect(table.getByRole('cell', { name: 'No assets found.', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();

    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: /^12 assets$/ })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'BUH', exact: true }).locator('option')).toHaveCount(8);
    const desktop = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard/admin/physical-assets/masters');
    await expect(page.locator('.internal-theme')).toHaveAttribute('data-theme', 'dark');
    const { masters } = snapshot.lookups;
    const tabs = [
        { name: 'Categories', item: 'Category', rows: masters.categories,
            record: masters.categories.find(row => row.code === 'LAP'),
            columns: ['Code', 'Name', 'Status', 'Actions'], fields: [
                ['Asset ID prefix', 'assetCodePrefix'], ['Parent category', 'parentId', 'parentName'],
                ['Capitalization applicable', 'capitalizationApplicable'], ['Depreciation applicable', 'depreciationApplicable'],
                ['Default useful life (months)', 'defaultUsefulLifeMonths'], ['Individual asset tracking required', 'trackingRequired'],
            ] },
        { name: 'Manufacturers', item: 'Manufacturer', rows: masters.manufacturers, record: masters.manufacturers[0],
            columns: ['Code', 'Name', 'Status', 'Actions'], fields: [
                ['Website', 'website'], ['Contact email', 'contactEmail'], ['Contact phone', 'contactPhone'],
                ['Support information', 'supportInformation'],
            ] },
        { name: 'Models', item: 'Model', rows: masters.models,
            record: masters.models.find(row => row.name === 'Latitude 5450'),
            columns: ['Model Name', 'Manufacturer', 'Category', 'Status', 'Actions'], fields: [
                ['Model number', 'modelNumber'], ['Manufacturer', 'manufacturerId', 'manufacturerName'],
                ['Category', 'categoryId', 'categoryName'], ['Default warranty period (months)', 'defaultWarrantyMonths'],
            ] },
        { name: 'Locations', item: 'Location', rows: masters.locations, record: masters.locations[0],
            columns: ['Location Name', 'Type', 'Status', 'Actions'], fields: [
                ['Code', 'code'], ['Parent location', 'parentId', 'parentName'], ['Address', 'address'],
            ] },
        { name: 'Accessories', item: 'Accessory', rows: masters.accessories, record: masters.accessories[0],
            columns: ['Name', 'Code', 'Status', 'Actions'], fields: [['Description', 'description']] },
    ];
    for (const { name, item, rows, record, columns, fields } of tabs) {
        await page.getByRole('button', { name, exact: true }).click();
        const masterTable = page.getByRole('table', { name });
        await expect(masterTable.getByRole('columnheader')).toHaveText(columns);
        await expect(masterTable.locator('tbody tr')).toHaveCount(rows.length);
        const scrollRegion = masterTable.locator('xpath=..');
        await expect(scrollRegion).toHaveCSS('overflow-x', 'auto');
        expect((await scrollRegion.boundingBox()).width).toBeLessThanOrEqual(390);
        if (item === 'Model') {
            expect(await scrollRegion.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
        }
        await expect(page.getByRole('button', { name: 'Add ' + item, exact: true })).toBeVisible();
        await masterTable.getByRole('button', { name: 'View ' + record.name, exact: true }).click();
        const view = page.getByRole('dialog', { name: record.name, exact: true });
        for (const [label, key, displayKey = key] of fields) {
            const saved = record[displayKey];
            const value = typeof saved === 'boolean' ? (saved ? 'Yes' : 'No') : String(saved ?? '\u2014');
            const display = view.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
            await expect(display).toHaveText(value);
        }
        await view.getByRole('button', { name: 'Close dialog' }).click();
        await masterTable.getByRole('button', { name: 'Edit ' + record.name, exact: true }).click();
        const edit = page.getByRole('dialog', { name: 'Edit ' + item, exact: true });
        if (item === 'Category') await edit.getByText('Advanced Settings', { exact: true }).click();
        for (const [label, key] of fields) {
            const control = edit.getByLabel(label);
            const saved = record[key];
            if (typeof saved === 'boolean') await expect(control).toBeChecked({ checked: saved });
            else await expect(control).toHaveValue(String(saved ?? ''));
        }
        await edit.getByRole('button', { name: 'Cancel' }).click();
    }
    await page.setViewportSize(desktop);
    await page.goto('/dashboard/admin/physical-assets/dashboard');
    const card = label => page.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
    await expect(card('Total Registered Assets')).toHaveText('12');
    await expect(card('Sample / Test Assets')).toHaveText('12');
    await expect(card('Sample / Test Purchase Value (not official)')).toContainText('5,52,000');
    await expect(card(/^Total Purchase Value$/)).not.toContainText('5,52,000');
    expect(writes).toEqual([]);
});
