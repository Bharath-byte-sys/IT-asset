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
            const isWarrantyUpload = request.method() === 'POST' && /^\/physical-assets\/(warranties|procurements)\/\d+\/documents$/u.test(path);
            const body = isWarrantyUpload ? request.postDataBuffer() : request.postDataJSON();
            return route.fulfill(await api.handle(request.method(), path, body, request.headers(), role));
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
    await expect(assign.locator('select[name="employeeId"]').locator('option')).toHaveText(['Choose a department first']);
    await assign.locator('select[name="employeeDivisionId"]').selectOption({ label: 'Fixture Operations' });
    await assign.locator('select[name="employeeDepartmentId"]').selectOption({ label: 'Fixture Support' });
    await expect(assign.locator('select[name="employeeId"]').locator('option')).toHaveText(['Choose an employee', 'Fixture Engineer']);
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
    await expect(giveBack.getByRole('group', { name: 'Issued accessories', exact: true })
        .getByRole('combobox', { name: 'Charger', exact: true }).locator('option:checked')).toHaveText('Returned');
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

test('Register and Edit keep Custodian separate from assignment and show dedicated custody history after reload', async ({ page }) => {
    const { api } = await openWithRole(page, 'admin', 'register');
    const name = 'Fixture Laptop with Custodian';
    const assetId = 'LTP-0001';
    await page.getByRole('main').getByRole('button', { name: 'Register Asset', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Register Asset' });
    await expect(form.getByLabel(/Current assigned employee/iu)).toHaveCount(0);
    await expect(form.locator('select[name="status"]')).toHaveValue('Available');
    await form.getByLabel('Asset name').fill(name);
    await form.locator('select[name="categoryId"]').selectOption({ label: 'Laptop' });
    await form.locator('select[name="manufacturerId"]').selectOption({ label: 'Northstar Fixture' });
    await form.locator('select[name="modelId"]').selectOption({ label: 'Fieldbook 14' });
    await form.getByLabel('Serial number').fill('FX-REG-001');
    await form.locator('select[name="locationId"]').selectOption({ label: 'Fixture Store' });
    await form.getByRole('combobox', { name: 'BUH', exact: true }).selectOption('Fixture BUH East');
    await form.getByRole('combobox', { name: 'Division', exact: true }).selectOption('Fixture Platform');
    await form.getByRole('combobox', { name: 'Department', exact: true }).selectOption('Fixture Engineering');
    await form.locator('select[name="custodianEmployeeId"]').selectOption({ label: 'Fixture Analyst (FX001)' });
    await form.getByRole('button', { name: 'Register Asset' }).click();
    await expect(form).toHaveCount(0);
    expect(api.calls).toEqual([['createAsset', expect.objectContaining({
        custodianEmployeeId: '101', status: 'available', departmentId: '21',
    })]]);
    expect(api.calls[0][1]).not.toHaveProperty('assignedEmployeeId');
    expect(api.state.assignments).toHaveLength(0);

    const table = page.getByRole('table');
    const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: assetId, exact: true }) });
    const employee = row.getByRole('cell').nth(4);
    const view = row.getByRole('button', { name: 'View ' + assetId, exact: true });
    const assignButton = row.getByRole('button', { name: 'Assign ' + assetId, exact: true });
    const detail = page.getByRole('dialog', { name, exact: true });
    await page.reload();
    await expect(row.getByText('Available', { exact: true })).toBeVisible();
    await view.click();
    await expect(detail.getByText('Fixture Analyst', { exact: true })).toBeVisible();
    await expect(detail.getByText('Unassigned', { exact: true })).toBeVisible();
    await expect(detail.getByRole('heading', { name: 'Assignment history', exact: true })).toHaveCount(0);
    await detail.getByRole('button', { name: 'Close', exact: true }).click();

    await assignButton.click();
    const assign = page.getByRole('dialog', { name: 'Assign Asset' });
    await assign.locator('select[name="employeeDivisionId"]').selectOption({ label: 'Fixture Operations' });
    await assign.locator('select[name="employeeDepartmentId"]').selectOption({ label: 'Fixture Support' });
    await assign.locator('select[name="employeeId"]').selectOption('FX002');
    await assign.getByRole('button', { name: 'Assign Asset' }).click();
    await expect(assign).toHaveCount(0);
    await page.reload();
    await expect(row.getByText('Assigned', { exact: true })).toBeVisible();
    await expect(employee).toContainText('Fixture Engineer');
    await expect(assignButton).toHaveCount(0);
    expect(api.state.assignments).toMatchObject([{ employeeId: 102, status: 'active' }]);

    await row.getByRole('button', { name: 'Edit ' + assetId, exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Asset' });
    await expect(edit.getByLabel(/Current assigned employee/iu)).toHaveCount(0);
    await expect(edit.locator('select[name="custodianEmployeeId"]')).toHaveValue('101');
    await expect(edit.locator('select[name="locationId"]')).toBeDisabled();
    await expect(edit.getByRole('textbox', { name: 'Asset status', exact: true })).toBeHidden();
    await edit.locator('summary', { hasText: 'Additional details' }).click();
    await expect(edit.getByRole('textbox', { name: 'Asset status', exact: true })).toHaveValue('Assigned');
    await edit.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(edit).toHaveCount(0);
    const update = api.calls.find(([action]) => action === 'updateAsset')[2];
    expect(update).not.toHaveProperty('assignedEmployeeId');
    expect(update.custodianEmployeeId).toBe('101');
    await expect(employee).toContainText('Fixture Engineer');

    await page.goto('/dashboard/admin/physical-assets/transfers');
    await page.getByRole('button', { name: 'Record Return', exact: true }).click();
    const giveBack = page.getByRole('dialog', { name: 'Record Asset Return' });
    await giveBack.locator('select[name="assetId"]').selectOption(assetId);
    await giveBack.getByRole('button', { name: 'Record Return', exact: true }).click();
    await expect(giveBack).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Asset Returns' }).getByRole('row', {
        name: /LTP-0001.*Fixture Engineer.*Available/,
    })).toBeVisible();
    await page.goto('/dashboard/admin/physical-assets/register');
    await expect(row.getByText('Available', { exact: true })).toBeVisible();
    await expect(employee).toHaveText('\u2014');
    await view.click();
    await expect(detail.getByText('Unassigned', { exact: true })).toBeVisible();
    await expect(detail.getByText('Fixture Analyst', { exact: true })).toBeVisible();
    await expect(detail.getByText(/Assigned to Fixture Engineer \(FX002\)/u)).toBeVisible();
    await expect(detail.getByText(/Returned by Fixture Engineer \u00b7 Available/u)).toBeVisible();
    expect(api.state.assignments).toMatchObject([{ employeeId: 102, status: 'returned' }]);
    expect(api.state.returns).toHaveLength(1);
    expect(api.calls.map(([action]) => action)).toEqual(['createAsset', 'assignAsset', 'updateAsset', 'returnAsset']);
});

test('SAMPLE partial return keeps accessory counts in history and out of Employee Exit clearance', async ({ page }) => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const name = 'SAMPLE Fixture Return';
    const asset = await api.createAsset({
        name, serialNumber: 'DEMO-RETURN-001', notes: '[SAMPLE DATA] Fixture asset',
        categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4, departmentId: 21, currency: 'INR', status: 'available',
    });
    const { assignmentId } = await api.assignAsset(asset.id, {
        employeeId: 102, assignedDate: new Date(Date.now() - 86400_000).toISOString().slice(0, 10), accessoryIds: [5, 6],
    });
    const charger = api.state.items.find(item => item.name === 'Charger');
    const bag = api.state.items.find(item => item.name === 'Laptop bag');
    charger.quantity = 2;
    const { requests } = await openWithRole(page, 'admin', 'transfers', api);
    await page.getByRole('button', { name: 'Record Return', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Record Asset Return', exact: true });
    await dialog.locator('select[name="assetId"]').selectOption(asset.assetCode);
    const employee = dialog.getByRole('textbox', { name: 'Employee', exact: true });
    const receiver = dialog.getByRole('textbox', { name: 'Received By', exact: true });
    await expect(employee).toHaveValue('Fixture Engineer');
    await expect(employee).toHaveAttribute('readonly', '');
    await expect(receiver).toHaveValue('Fixture Account');
    await expect(receiver).toHaveAttribute('readonly', '');
    await expect(dialog.locator('select[name="condition"]')).toHaveValue('Good');
    const damage = dialog.getByRole('textbox', { name: 'Damage details', exact: true });
    await expect(damage).toHaveValue('');
    await expect(damage).not.toHaveAttribute('required', '');
    const issued = dialog.getByRole('group', { name: 'Issued accessories', exact: true });
    const chargerOutcome = issued.getByRole('combobox', { name: 'Charger (2 issued)', exact: true });
    const bagOutcome = issued.getByRole('combobox', { name: 'Laptop bag', exact: true });
    await expect(chargerOutcome.locator('option:checked')).toHaveText('Returned');
    await chargerOutcome.selectOption({ label: 'Partial' });
    await issued.getByRole('spinbutton', { name: 'Returned quantity for Charger', exact: true }).fill('1');
    await bagOutcome.selectOption({ label: 'Missing' });
    await dialog.locator('select[name="outcome"]').selectOption('Under Inspection');
    await dialog.getByRole('button', { name: 'Record Return', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(api.calls.at(-1)).toEqual(['returnAsset', String(asset.id), {
        assignmentId, condition: 'good', outcome: 'under_inspection', returnDate: expect.any(String),
        damageDetails: null, inspectionRemarks: null, returnedItems: [
            { assignmentItemId: charger.id, quantityReturned: 1 },
            { assignmentItemId: bag.id, quantityReturned: 0 },
        ],
    }]);
    expect(api.state.returns[0]).toMatchObject({ isTest: true, returnStatus: 'partial', receivedByName: 'Fixture Account' });
    await page.reload();
    const returns = page.getByRole('region', { name: 'Asset Returns', exact: true });
    const returnedRow = returns.getByRole('row').filter({ hasText: name });
    await expect(returnedRow).toContainText('Under Inspection');
    await expect(returns.getByRole('columnheader', { name: 'Custody', exact: true })).toHaveCount(0);
    await returnedRow.getByRole('button', { name: 'View ' + name, exact: true }).click();
    const detail = page.getByRole('dialog', { name, exact: true });
    const fact = label => detail.getByText(label, { exact: true }).locator('xpath=following-sibling::dd');
    await expect(fact('Return status')).toHaveText('Partial');
    await expect(fact('Received by')).toHaveText('Fixture Account');
    await expect(fact('Accessories returned')).toHaveText('Charger \u00d71');
    await expect(fact('Missing accessories')).toHaveText('Charger \u00d71, Laptop bag');

    await page.goto('/dashboard/admin/physical-assets/register');
    const registerRow = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: asset.assetCode, exact: true }) });
    await expect(registerRow.getByText('SAMPLE', { exact: true })).toHaveCount(0);
    await expect(registerRow.getByText('Under Inspection', { exact: true })).toBeVisible();
    await expect(registerRow.getByRole('cell').nth(4)).toHaveText('\u2014');
    await page.goto('/dashboard/admin/physical-assets/clearance');
    await page.getByRole('button', { name: 'Create Exit Checklist', exact: true }).click();
    const exit = page.getByRole('dialog', { name: 'Employee Exit Checklist', exact: true });
    await exit.getByRole('combobox', { name: 'Employee', exact: true }).selectOption('102');
    await expect(exit.getByText('No physical returns require clearance.', { exact: true })).toBeVisible();
    await expect(exit.getByText(/Returned with missing items/u)).toHaveCount(0);
    await expect(exit.getByText('DEMO-RETURN-001', { exact: true })).toHaveCount(0);
    expect(requests.filter(([method]) => method !== 'GET')).toEqual([['POST', '/physical-assets/' + asset.id + '/returns']]);
});

test('Manager persists employee exit clearance and Admin authorizes a documented return exception', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-09T12:00:00Z'));
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const base = { categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4 };
    const clean = await api.createAsset({ ...base, name: 'Fixture Exit Laptop', serialNumber: 'FX-EXIT-GOOD' });
    const damaged = await api.createAsset({ ...base, name: 'Fixture Exit Spare', serialNumber: 'FX-EXIT-DAMAGE' });
    await api.assignAsset(clean.id, { employeeId: 101, assignedDate: '2026-12-01' });
    await api.assignAsset(damaged.id, { employeeId: 101, assignedDate: '2026-12-02' });

    const { requests } = await openWithRole(page, 'it_manager', 'clearance', api);
    const checklist = page.getByRole('dialog', { name: 'Employee Exit Checklist', exact: true });
    const checks = checklist.getByRole('table', { name: 'Return checklist', exact: true });
    const assetRow = serial => checks.getByRole('row').filter({ hasText: serial });
    const finalize = checklist.getByRole('button', { name: 'Finalize Clearance', exact: true });
    const view = name => page.getByRole('button', { name: 'View ' + name + ' clearance', exact: true });
    await expect(page.getByText('PREVIEW', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Create Exit Checklist', exact: true }).click();
    await checklist.getByRole('combobox', { name: 'Employee', exact: true }).selectOption('101');
    await expect(assetRow(clean.serialNumber)).toContainText(clean.assetCode);
    await expect(assetRow(clean.serialNumber)).toContainText('Awaiting return');
    await expect(assetRow(damaged.serialNumber)).toContainText('Outstanding');
    await checklist.getByRole('textbox', { name: 'Notes', exact: true }).fill('Fixture exit initiated.');
    await checklist.getByRole('button', { name: 'Save Checklist', exact: true }).click();
    await expect(finalize).toBeDisabled();
    await expect(checklist.getByRole('button', { name: 'Authorize exception', exact: true })).toHaveCount(0);
    await expect(checklist).toContainText('Finalize clearance after outstanding returns and findings are resolved.');
    const blocked = await api.handle('POST', '/physical-assets/clearances/1/finalize', {}, {}, 'it_manager');
    expect(blocked).toMatchObject({ status: 409, json: { error: { code: 'ASSET_CLEARANCE_OUTSTANDING' } } });

    await checklist.getByRole('button', { name: 'Edit checklist', exact: true }).click();
    await checklist.getByRole('textbox', { name: 'Notes', exact: true }).fill('Updated fixture notes.');
    await checklist.getByRole('button', { name: 'Update checklist', exact: true }).click();
    await expect(checklist.getByText('Updated fixture notes.', { exact: true })).toBeVisible();
    await page.reload();
    await view('Fixture Analyst').click();
    await expect(checklist).toContainText('Updated fixture notes.');
    await expect(checklist.getByRole('heading', { name: 'Clearance history', exact: true })).toBeVisible();

    await assetRow(damaged.serialNumber).getByRole('button', { name: 'Record missing', exact: true }).click();
    await checklist.getByRole('textbox', { name: 'Reason', exact: true }).fill('Fixture asset was unavailable during inventory.');
    await checklist.getByRole('button', { name: 'Record missing asset', exact: true }).click();
    await expect(assetRow(damaged.serialNumber)).toContainText('Missing');
    await expect(finalize).toBeDisabled();

    const nav = page.getByRole('navigation', { name: 'IT Manager navigation', exact: true });
    await checklist.getByRole('button', { name: 'Close', exact: true }).click();
    await nav.getByRole('link', { name: 'Transfers & Returns', exact: true }).click();
    const returns = page.getByRole('region', { name: 'Asset Returns', exact: true });
    const returnDialog = page.getByRole('dialog', { name: 'Record Asset Return', exact: true });
    async function returnAsset(asset, issue) {
        await returns.getByRole('button', { name: 'Record Return', exact: true }).click();
        await returnDialog.locator('select[name="assetId"]').selectOption(asset.assetCode);
        if (issue) {
            await returnDialog.locator('select[name="condition"]').selectOption('Damaged');
            await returnDialog.locator('select[name="outcome"]').selectOption('Under Repair');
            await returnDialog.getByRole('textbox', { name: 'Damage details', exact: true }).fill(issue);
        }
        await returnDialog.getByRole('button', { name: 'Record Return', exact: true }).click();
        await expect(returnDialog).toHaveCount(0);
    }
    await returnAsset(clean);
    await returnAsset(damaged, 'Fixture screen damage.');
    await nav.getByRole('link', { name: 'Employee Exit Clearance', exact: true }).click();
    await view('Fixture Analyst').click();
    await expect(assetRow(clean.serialNumber).getByRole('cell', { name: 'Returned', exact: true })).toBeVisible();
    await expect(assetRow(damaged.serialNumber).getByRole('cell', { name: 'Damaged', exact: true })).toBeVisible();
    await expect(assetRow(damaged.serialNumber)).toContainText('Fixture screen damage.');
    await expect(finalize).toBeDisabled();
    expect(api.state.clearances[0].items.map(item => item.outcome)).toEqual(['returned', 'damaged']);
    expect((await api.handle('POST', '/physical-assets/clearances/1/exception', { reason: 'Fixture exception' }, {}, 'it_manager')).status).toBe(403);
    expect((await api.handle('GET', '/physical-assets/clearances', null, {}, 'business_user')).status).toBe(403);

    const admin = await page.context().newPage();
    const { requests: adminRequests } = await openWithRole(admin, 'admin', 'clearance', api);
    await admin.getByRole('button', { name: 'View Fixture Analyst clearance', exact: true }).click();
    const adminChecklist = admin.getByRole('dialog', { name: 'Employee Exit Checklist', exact: true });
    await adminChecklist.getByRole('button', { name: 'Authorize exception', exact: true }).click();
    await expect(adminChecklist.getByRole('textbox', { name: 'Reason', exact: true })).toHaveAttribute('required', '');
    await adminChecklist.getByRole('textbox', { name: 'Reason', exact: true }).fill('Fixture damage retained for repair.');
    await adminChecklist.getByRole('button', { name: 'Authorize exception', exact: true }).click();
    await expect(adminChecklist.getByText('Cleared With Exception', { exact: true }).first()).toBeVisible();
    await expect(adminChecklist.getByText('Exception approved by', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('Fixture Admin');
    await expect(adminChecklist.getByText('Exception reason', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('Fixture damage retained for repair.');
    await expect(adminChecklist.getByRole('button', { name: 'Edit checklist', exact: true })).toHaveCount(0);
    await admin.reload();
    await admin.getByRole('button', { name: 'View Fixture Analyst clearance', exact: true }).click();
    await expect(adminChecklist.getByText('Exception reason', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('Fixture damage retained for repair.');
    expect(adminRequests.filter(([method]) => method !== 'GET')).toEqual([['POST', '/physical-assets/clearances/1/exception']]);

    expect(requests.filter(([method]) => method !== 'GET')).toEqual([
        ['POST', '/physical-assets/clearances'], ['PUT', '/physical-assets/clearances/1'],
        ['POST', '/physical-assets/clearances/1/items/' + api.state.clearances[0].items[1].id + '/missing'],
        ['POST', '/physical-assets/' + clean.id + '/returns'], ['POST', '/physical-assets/' + damaged.id + '/returns'],
    ]);
    expect(api.state.assignments.map(row => row.status)).toEqual(['returned', 'returned']);
    expect(api.state.clearances[0].history.map(event => event.action)).toEqual([
        'created', 'updated', 'item_missing', 'return_recorded', 'return_recorded', 'cleared_with_exception',
    ]);
    await admin.close();
});

test('Procurement Draft validates inputs and saves, edits and reloads without registering assets', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const { api, requests } = await openWithRole(page, 'admin', 'procurement');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Procurement Drafts' })).toBeVisible();
    await expect(page.getByText('PREVIEW', { exact: true })).toHaveCount(0);
    await expect(main.getByText('No procurement drafts have been saved.')).toBeVisible();

    await main.getByRole('button', { name: 'New Procurement Draft' }).click();
    const form = page.getByRole('dialog', { name: 'New Procurement Draft' });
    await expect(form.getByText('PREVIEW', { exact: true })).toHaveCount(0);
    // Invoice, tax, notes and evidence can be recorded on the draft; the old "recorded during verification" note is gone.
    for (const label of ['Invoice number', 'Invoice date', 'Tax amount', 'Notes']) await expect(form.getByLabel(label, { exact: true })).toHaveCount(1);
    await expect(form.getByText('Invoice, tax and supporting evidence are recorded during purchase verification.')).toHaveCount(0);

    // The vendor dropdown lists active vendors and filters as you type.
    const vendor = form.getByRole('combobox', { name: 'Vendor', exact: true });
    await expect.poll(() => vendor.evaluate(input => input.validationMessage)).toBe('Select a vendor.');
    const currency = form.locator('select[name="currency"]');
    await expect(currency).toHaveValue('INR');
    await expect(currency.locator('option:not([value=""])')).toHaveText(['INR', 'USD', 'EUR', 'GBP']);
    await currency.selectOption('');
    expect(await currency.evaluate(input => input.validity.valueMissing)).toBe(true);
    await currency.selectOption('INR');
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
    await expect(form.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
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

    await expect(form.locator('input[name="poNumber"]')).toHaveValue('');
    await expect(form.locator('input[name="purchaseDate"]')).toHaveValue('');
    await currency.selectOption('USD');
    await form.locator('select[name="modelId"]').selectOption('3');
    await expect(form.getByRole('textbox', { name: 'Category', exact: true })).toHaveValue('Laptop');
    await expect(form.getByRole('textbox', { name: 'Manufacturer', exact: true })).toHaveValue('Northstar Fixture');
    await expect(form.getByRole('textbox', { name: 'Category', exact: true })).toHaveAttribute('readonly', '');
    await expect(form.getByRole('textbox', { name: 'Manufacturer', exact: true })).toHaveAttribute('readonly', '');
    const quantity = form.locator('input[name="quantity"]');
    await quantity.fill('100001');
    await form.locator('input[name="unitCost"]').fill('1250.50');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(form).toBeVisible();
    expect(api.calls.filter(([name]) => name === 'createProcurement')).toHaveLength(0);
    await quantity.fill('1');
    await form.locator('input[name="unitCost"]').fill('90071992547409.91');
    await expect(form.getByText('$9,00,71,99,25,47,409.91', { exact: true }).last()).toBeVisible();
    await quantity.fill('3');
    await form.locator('input[name="unitCost"]').fill('1250.50');
    await expect(form.getByText('Total purchase cost')).toBeVisible();
    await expect(form.getByText('$3,751.50', { exact: true }).last()).toBeVisible();
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(form).toHaveCount(0);
    const vendorId = api.vendors.at(-1).id;
    const purchase = api.calls.find(([name]) => name === 'createProcurement')[1];
    expect(purchase).toEqual({ vendorId, purchaseOrderNumber: null, purchaseDate: null,
        currency: 'USD', lines: [{ modelId: '3', quantity: 3, unitCost: '1250.50' }],
        invoiceNumber: null, invoiceDate: null, taxAmount: null, notes: null });
    const lineId = api.state.procurements[0].lines[0].id;
    const row = main.getByRole('row').filter({ hasText: 'PROC-000001' });
    await expect(row).toContainText('Orbit Fixture Supplies');
    await expect(row).toContainText('$3,751.50');
    await expect(row).toContainText('Draft');

    await page.reload();
    await expect(row).toContainText('$3,751.50');
    await row.getByRole('button', { name: 'Edit PROC-000001', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Procurement Draft', exact: true });
    await expect(edit.getByRole('combobox', { name: 'Vendor', exact: true })).toHaveValue('Orbit Fixture Supplies \u2014 ORBIT');
    await expect(edit.locator('input[name="poNumber"]')).toHaveValue('');
    await expect(edit.locator('input[name="purchaseDate"]')).toHaveValue('');
    await expect(edit.locator('select[name="modelId"]')).toHaveValue('3');
    await expect(edit.locator('select[name="currency"]')).toHaveValue('USD');
    await expect(edit.getByText('$3,751.50', { exact: true }).last()).toBeVisible();
    await edit.locator('input[name="poNumber"]').fill('PO-FX-001');
    await edit.locator('input[name="purchaseDate"]').fill('2026-01-01');
    await edit.locator('select[name="currency"]').selectOption('EUR');
    await edit.locator('input[name="quantity"]').fill('4');
    await edit.locator('input[name="unitCost"]').fill('1250.55');
    await expect(edit.getByText('\u20ac5,002.20', { exact: true }).last()).toBeVisible();
    await edit.getByLabel('Invoice number', { exact: true }).fill('INV-FX-9');
    await edit.getByLabel('Invoice date', { exact: true }).fill('2026-01-02');
    await edit.getByLabel('Tax amount', { exact: true }).fill('100');
    await edit.getByLabel('Notes', { exact: true }).fill('GST included');
    await edit.locator('select[name="documentType"]').selectOption('invoice');
    await edit.locator('input[type="file"]').setInputFiles({ name: 'invoice-fx-9.pdf', mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 fixture') });
    await expect(edit.getByText('\u20ac5,102.20', { exact: true })).toBeVisible();
    await edit.getByRole('button', { name: /^(Save|Save Changes)$/u }).click();
    await expect(edit).toHaveCount(0);
    const [, savedId, update] = api.calls.find(([name]) => name === 'updateProcurement');
    expect(savedId).toBe(1);
    expect({ ...update, vendorId: Number(update.vendorId) }).toEqual({
        vendorId, purchaseOrderNumber: 'PO-FX-001', purchaseDate: '2026-01-01',
        currency: 'EUR', lines: [{ id: lineId, modelId: '3', quantity: 4, unitCost: '1250.55' }],
        invoiceNumber: 'INV-FX-9', invoiceDate: '2026-01-02', taxAmount: '100', notes: 'GST included',
    });
    await page.reload();
    await expect(row).toContainText('PO-FX-001');
    await expect(row).toContainText('2026-01-01');
    await expect(row).toContainText('\u20ac5,102.20');
    await expect(row).toContainText('Draft');
    await row.getByRole('button', { name: 'View Northstar Fixture Fieldbook 14' }).click();
    const detail = page.getByRole('dialog', { name: 'Northstar Fixture Fieldbook 14' });
    await expect(detail.getByText('\u20ac1,250.55', { exact: true })).toBeVisible();
    await expect(detail.getByText('INV-FX-9', { exact: true })).toBeVisible();
    await expect(detail.getByText('\u20ac100.00', { exact: true })).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Invoice: invoice-fx-9.pdf' })).toBeVisible();
    expect(api.state.procurements).toMatchObject([{
        status: 'draft', invoiceNumber: 'INV-FX-9', invoiceDate: '2026-01-02', taxAmount: '100.00', totalAmount: '5102.20',
        lines: [{ id: lineId, categoryName: 'Laptop', manufacturerName: 'Northstar Fixture', quantity: 4, lineTotal: '5002.20' }],
    }]);
    expect(api.state.assets).toHaveLength(0);
    expect(api.state.assignments).toHaveLength(0);
    expect(api.state.statusHistory).toHaveLength(0);
    expect(requests.filter(([method]) => method !== 'GET')).toEqual([
        ['POST', '/vendors'], ['POST', '/physical-assets/procurements'], ['PUT', '/physical-assets/procurements/1'],
        ['POST', '/physical-assets/procurements/1/documents'],
    ]);
});

test('IT Manager without the register grant cannot create a procurement draft or add vendors', async ({ page }) => {
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters, actions: { masters: false, register: false, assign: true }, vendorWrites: false });
    await openWithRole(page, 'it_manager', 'procurement', api);
    await expect(page.getByRole('main').getByRole('heading', { name: 'Procurement Drafts' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New Procurement Draft' })).toHaveCount(0);
});

test('Admin adds, views and edits a category and can select it in the register after a reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const { requests, api } = await openWithRole(page, 'admin', 'masters', await categoryTestApi());
    const categoryPayloads = [];
    page.on('request', request => {
        if (['POST', 'PUT'].includes(request.method()) && new URL(request.url()).pathname.startsWith('/api/v1/physical-assets/masters/categories')) {
            categoryPayloads.push(request.postDataJSON());
        }
    });
    await expect(page.locator('.internal-theme')).toHaveAttribute('data-theme', 'dark');
    const categoryTable = page.getByRole('table', { name: 'Categories' });
    await page.getByRole('button', { name: 'Add Category', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Category' });
    await expect(add.getByLabel('Name', { exact: true })).toBeVisible();
    await expect(add.getByLabel('Code', { exact: true })).toBeVisible();
    await expect(add.getByLabel('Status', { exact: true })).toBeVisible();
    await expect(add.getByLabel(/Asset ID prefix/iu)).toHaveCount(0);
    await expect(add.getByLabel('Parent category')).not.toBeVisible();
    await add.getByLabel('Name', { exact: true }).fill('Fixture Robotics Tools');
    await add.getByLabel('Code', { exact: true }).fill('QA-ROBOT');
    await add.getByText('Advanced Settings', { exact: true }).click();
    await expect(add.getByLabel(/Asset ID prefix/iu)).toHaveCount(0);
    await expect(add.getByLabel('Capitalization applicable')).not.toBeChecked();
    await expect(add.getByLabel('Depreciation applicable')).not.toBeChecked();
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
    await expect(original.getByText('Asset ID prefix', { exact: true })).toHaveCount(0);
    await expect(original.getByText('Fixture category notes', { exact: true })).toBeVisible();
    await original.getByRole('button', { name: 'Close', exact: true }).click();

    await categoryTable.getByRole('button', { name: 'Edit Fixture Robotics Tools', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Category' });
    await expect(edit.getByLabel(/Asset ID prefix/iu)).toHaveCount(0);
    await edit.getByLabel('Code', { exact: true }).fill('QA-ROBOT2');
    await edit.getByLabel('Name', { exact: true }).fill('Fixture Robotics Equipment');
    await edit.getByText('Advanced Settings', { exact: true }).click();
    await expect(edit.getByLabel(/Asset ID prefix/iu)).toHaveCount(0);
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
    await expect(saved.getByText('Asset ID prefix', { exact: true })).toHaveCount(0);
    await expect(saved.getByText('Fixture category notes', { exact: true })).toBeVisible();
    const writes = requests.filter(([method]) => method !== 'GET');
    expect(writes.map(([method]) => method)).toEqual(['POST', 'PUT']);
    expect(writes.every(([, path]) => path.startsWith('/physical-assets/masters/categories'))).toBe(true);
    expect(categoryPayloads.map(payload => payload.code)).toEqual(['QA-ROBOT', 'QA-ROBOT2']);
    for (const payload of categoryPayloads) expect(payload).not.toHaveProperty('assetCodePrefix');
    const { json: lookups } = await api.handle('GET', '/physical-assets/lookups');
    expect(lookups.masters.categories.find(item => item.code === 'QA-ROBOT2').assetCodePrefix).toBe('QAROBOT');
});

test('IT Manager records a repair and sees its lifecycle, parts and costs after refresh', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-09T12:00:00Z'));
    const api = createFakePhysicalAssetApi({
        masters: fixtureMasters, actions: { masters: false, register: false, assign: true, dispose: false, maintenance: true },
    });
    const asset = await api.createAsset({
        name: 'Fixture SAMPLE Repair Laptop', serialNumber: 'DEMO-MAINT-001', notes: '[SAMPLE DATA] Repair fixture',
        categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4, departmentId: 21,
        currency: 'USD', status: 'available',
    });
    const { requests } = await openWithRole(page, 'it_manager', 'maintenance', api);
    const base = '/dashboard/it-manager/physical-assets/';
    const workspace = page.getByRole('region', { name: 'Physical Assets', exact: true });
    await expect(workspace.getByText('PREVIEW', { exact: true })).toHaveCount(0);
    await workspace.getByRole('button', { name: 'Add Maintenance Request', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Maintenance Request', exact: true });
    await expect(add.getByLabel('Ticket number', { exact: true })).toHaveAttribute('readonly', '');
    await add.getByRole('combobox', { name: 'Asset', exact: true }).selectOption(asset.assetCode);
    const detailsValue = label => add.getByLabel(label, { exact: true });
    await expect(detailsValue('Asset ID')).toHaveValue(asset.assetCode);
    await expect(detailsValue('Serial number')).toHaveValue(asset.serialNumber);
    await expect(detailsValue('Model')).toHaveValue('Fieldbook 14');
    await expect(detailsValue('Current asset status')).toHaveValue('Available');
    await add.getByRole('combobox', { name: 'Maintenance type', exact: true }).selectOption({ label: 'Repair' });
    await add.getByRole('combobox', { name: 'Issue category', exact: true }).selectOption({ label: 'Hardware' });
    await add.getByLabel('Issue description', { exact: true }).fill('Fictional power connector fault');
    await add.getByRole('combobox', { name: 'Reported by', exact: true }).selectOption('101');
    await add.getByLabel('Reported date', { exact: true }).fill('2026-12-07');
    await add.getByRole('combobox', { name: 'Service provider', exact: true }).selectOption('41');
    await add.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(add).toHaveCount(0);
    expect(api.calls.at(-1)).toEqual(['createMaintenance', expect.objectContaining({
        assetId: asset.id, maintenanceType: 'repair', issueCategory: 'hardware', reportedByEmployeeId: '101',
        reportedDate: '2026-12-07', serviceProviderVendorId: '41', issueDescription: 'Fictional power connector fault',
    })]);
    expect(api.calls.at(-1)[1]).not.toHaveProperty('ticketNumber');
    expect(api.calls.at(-1)[1]).not.toHaveProperty('status');
    const { id, ticketNumber } = api.state.maintenance[0];
    const row = workspace.getByRole('row').filter({ hasText: ticketNumber });
    const edit = page.getByRole('dialog', { name: 'Edit Maintenance Request', exact: true });
    async function startEdit() {
        await row.getByRole('button', { name: 'Edit ' + ticketNumber, exact: true }).click();
        await expect(edit).toBeVisible();
        return edit.getByRole('combobox', { name: 'Status', exact: true });
    }
    async function saveEdit() {
        await edit.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(edit).toHaveCount(0);
    }

    await expect(row).toContainText('Reported');
    let status = await startEdit();
    await status.selectOption({ label: 'Assigned' });
    await edit.getByRole('combobox', { name: 'Assigned technician', exact: true }).selectOption('501');
    await saveEdit();
    expect(api.calls.at(-1)).toEqual(['updateMaintenance', id, expect.objectContaining({
        status: 'assigned', expectedStatus: 'reported', technicianUserId: '501',
    })]);
    await expect(row).toContainText('Assigned');

    status = await startEdit();
    await status.selectOption({ label: 'In progress' });
    await edit.getByText('Repair Details', { exact: true }).click();
    await edit.getByLabel('Repair start date', { exact: true }).fill('2026-12-08');
    await saveEdit();
    await expect(row).toContainText('In progress');
    const assetRow = () => workspace.getByRole('row').filter({ hasText: asset.serialNumber });
    await page.goto(base + 'register');
    await expect(assetRow()).toContainText('Under Repair');

    await page.goto(base + 'maintenance');
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    status = await startEdit();
    await status.selectOption({ label: 'Resolved' });
    await edit.getByText('Repair Details', { exact: true }).click();
    await expect(edit.getByLabel('Repair start date', { exact: true })).toHaveValue('2026-12-08');
    await edit.getByLabel('Repair completion date', { exact: true }).fill('2026-12-09');
    await edit.getByLabel(/^Repair cost/u).fill('125.50');
    await edit.getByRole('textbox', { name: /^Parts replaced/u }).fill('Power connector\nHarness');
    await edit.getByLabel('Resolution remarks', { exact: true }).fill('Passed fixture power checks.');
    await saveEdit();
    expect(api.calls.at(-1)).toEqual(['updateMaintenance', id, expect.objectContaining({
        status: 'resolved', expectedStatus: 'in_progress', repairStartDate: '2026-12-08', repairCompletionDate: '2026-12-09',
    })]);
    expect(api.state.maintenance[0].costs.map(cost => [Number(cost.amount), cost.currency])).toEqual([[125.5, 'USD']]);
    expect(api.state.maintenance[0].parts).toMatchObject([{ name: 'Power connector', quantity: 1 }, { name: 'Harness', quantity: 1 }]);
    await expect(row).toContainText('Resolved');

    status = await startEdit();
    await status.selectOption({ label: 'Closed' });
    await saveEdit();
    await expect(row).toContainText('Closed');
    await expect(row.getByText('SAMPLE', { exact: true })).toHaveCount(0);
    await page.reload();
    await row.getByRole('button', { name: 'View ' + ticketNumber, exact: true }).click();
    const view = page.getByRole('dialog', { name: ticketNumber, exact: true });
    await expect(view).toContainText('Fixture Engineer');
    await expect(view).toContainText('Power connector');
    await expect(view).toContainText('Passed fixture power checks.');
    await expect(view.getByRole('heading', { name: 'Status history', exact: true })).toBeVisible();
    expect(api.state.maintenance[0].statusHistory.map(event => event.status)).toEqual([
        'reported', 'assigned', 'in_progress', 'resolved', 'closed',
    ]);
    expect(api.state.maintenance[0].costs).toHaveLength(1);

    await page.goto(base + 'register');
    await expect(assetRow()).toContainText('Available');
    await assetRow().getByRole('button', { name: 'View ' + asset.assetCode, exact: true }).click();
    const assetDetail = page.getByRole('dialog', { name: asset.name, exact: true });
    await expect(assetDetail.getByRole('heading', { name: 'Maintenance history', exact: true })).toBeVisible();
    await expect(assetDetail.getByText(new RegExp(ticketNumber + '.*Closed', 'u'))).toBeVisible();
    await page.goto(base + 'dashboard');
    await expect(page.getByRole('region', { name: 'Maintenance Expenditure (USD)', exact: true })).toContainText(/125\.5(?:0)?/u);
    await expect(page.getByRole('region', { name: /^SAMPLE Maintenance Expenditure/u })).toHaveCount(0);
    await page.goto(base + 'reports');
    await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption({ label: 'Maintenance History' });
    const report = page.getByRole('table', { name: 'Maintenance History', exact: true });
    const repair = report.getByRole('row').filter({ hasText: asset.assetCode });
    await expect(page.getByRole('combobox', { name: 'Data scope', exact: true })).toHaveCount(0);
    await expect(repair).toContainText('Passed fixture power checks.');
    await expect(repair).toContainText('Fixture Hardware Vendor');
    await expect(repair).toContainText(/USD\s+125\.5(?:0)?/u);
    await expect(repair).toContainText('Closed');
    expect(requests.filter(([method, path]) => method !== 'GET' && path.startsWith('/physical-assets'))).toEqual([
        ['POST', '/physical-assets/maintenance-requests'],
        ...Array.from({ length: 4 }, () => ['PUT', '/physical-assets/maintenance-requests/' + id]),
    ]);
});

test('IT Manager saves SAMPLE Physical Verification results and sees reconciliation after refresh', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.clock.setFixedTime(new Date('2026-12-09T12:00:00Z'));
    const api = createFakePhysicalAssetApi({
        masters: fixtureMasters, actions: { masters: false, register: false, assign: true, dispose: false, verification: true },
    });
    const [matched, mismatch, missing] = await Promise.all(['Matched', 'Mismatch', 'Missing'].map(result => api.createAsset({
        name: 'Fixture SAMPLE Verification ' + result, serialNumber: 'DEMO-VERIFY-' + result.toUpperCase(),
        notes: '[SAMPLE DATA] Physical verification fixture', categoryId: 1, manufacturerId: 2, modelId: 3,
        locationId: 4, departmentId: 21, status: 'available', condition: 'good',
    })));
    const before = structuredClone(api.state.assets);
    const { requests } = await openWithRole(page, 'it_manager', 'verification', api);
    await expect(page.locator('.internal-theme')).toHaveAttribute('data-theme', 'dark');
    const workspace = page.getByRole('region', { name: 'Physical Assets', exact: true });
    const base = '/dashboard/it-manager/physical-assets/';
    const form = page.getByRole('dialog', { name: 'Verify Physical Asset', exact: true });
    const field = label => form.getByLabel(label, { exact: true });
    const select = label => form.getByRole('combobox', { name: label, exact: true });
    const savedRow = asset => workspace.getByRole('row').filter({ hasText: asset.name });

    async function start(asset) {
        await workspace.getByRole('button', { name: 'Verify Asset', exact: true }).click();
        await select('Asset').selectOption(asset.assetCode);
        await expect(field('Registered Serial Number')).toHaveValue(asset.serialNumber);
        await expect(field('Registered Location')).toHaveValue('Fixture Store');
        await expect(field('Verified By')).toHaveValue('Fixture Account');
        await expect(field('Verified By')).toHaveAttribute('readonly', '');
        await expect(field('Observed Serial Number')).toHaveValue('');
        await expect(select('Observed Location')).toHaveValue('');
        await field('Verification Date').fill('2026-12-08');
    }
    async function observe(serialNumber) {
        await field('Observed Serial Number').fill(serialNumber);
        await select('Observed Location').selectOption({ label: 'Fixture Store' });
        await select('Physical Condition').selectOption({ label: 'Good' });
    }
    async function save() {
        await form.getByRole('button', { name: 'Save Verification', exact: true }).click();
        await expect(form).toHaveCount(0);
    }

    await start(matched);
    await observe(matched.serialNumber.toLowerCase());
    await select('Verification Result').selectOption({ label: 'Matched' });
    await save();
    await expect(savedRow(matched)).toContainText('Matched');
    await expect(savedRow(matched).getByText('SAMPLE', { exact: true })).toHaveCount(0);

    await start(mismatch);
    await observe('FX-SCANNED-DIFFERENT');
    await select('Verification Result').selectOption({ label: 'Matched' });
    await field('Findings').fill('Scanned serial differs from the label in the register.');
    await form.getByRole('button', { name: 'Save Verification', exact: true }).click();
    await expect(form.getByRole('alert')).toContainText('Serial number or location differs from the register. Select Mismatch.');
    expect(api.state.stocktake).toHaveLength(1);
    await select('Verification Result').selectOption({ label: 'Mismatch' });
    await save();
    await expect(savedRow(mismatch).getByRole('cell', { name: 'Mismatch', exact: true })).toBeVisible();

    await start(missing);
    await observe(missing.serialNumber);
    await select('Verification Result').selectOption({ label: 'Missing' });
    await expect(field('Observed Serial Number')).toBeDisabled();
    await expect(field('Observed Serial Number')).toHaveValue('');
    await expect(select('Observed Location')).toBeDisabled();
    await expect(select('Physical Condition')).toBeDisabled();
    await field('Findings').fill('Asset unavailable at the registered location.');
    await save();
    await expect(savedRow(missing).getByRole('cell', { name: 'Missing', exact: true })).toBeVisible();
    expect(api.state.stocktake).toMatchObject([
        { assetId: matched.id, result: 'matched', verifiedByName: 'Fixture Account', verificationDate: '2026-12-08' },
        { assetId: mismatch.id, result: 'mismatch', observedSerialNumber: 'FX-SCANNED-DIFFERENT' },
        { assetId: missing.id, result: 'missing', observedSerialNumber: null, observedLocationId: null, physicalCondition: null },
    ]);
    expect(api.state.assets).toEqual(before);
    const writes = api.calls.filter(([action]) => action === 'createVerification');
    expect(writes).toHaveLength(3);
    for (const [, payload] of writes) {
        expect(payload.requestKey).toMatch(/^[0-9a-f-]{36}$/u);
        expect(payload).not.toHaveProperty('verifiedByName');
        expect(payload).not.toHaveProperty('registeredLocationId');
    }

    await page.reload();
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    await savedRow(mismatch).getByRole('button', { name: 'View ' + mismatch.name, exact: true }).click();
    const view = page.getByRole('dialog');
    await expect(view).toContainText('Fixture Account');
    await expect(view).toContainText(mismatch.serialNumber);
    await expect(view).toContainText('FX-SCANNED-DIFFERENT');
    await expect(view).toContainText('Scanned serial differs from the label in the register.');

    await page.goto(base + 'register');
    const inventoryRow = workspace.getByRole('row').filter({ hasText: mismatch.serialNumber });
    await expect(inventoryRow).toContainText('Fixture Store');
    await expect(inventoryRow).toContainText('Available');
    await expect(inventoryRow).not.toContainText('FX-SCANNED-DIFFERENT');

    await page.goto(base + 'reports');
    await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption({ label: 'Asset Reconciliation Report' });
    const report = page.getByRole('table', { name: 'Asset Reconciliation Report', exact: true });
    const reportRow = asset => report.getByRole('row').filter({ hasText: asset.assetCode });
    await expect(page.getByRole('combobox', { name: 'Data scope', exact: true })).toHaveCount(0);
    await expect(reportRow(matched)).toContainText('Matched');
    await expect(reportRow(mismatch)).toContainText('FX-SCANNED-DIFFERENT');
    await expect(reportRow(mismatch)).toContainText('Mismatch');
    await expect(reportRow(missing)).toContainText('Missing');
    expect(requests.filter(([method, path]) => method !== 'GET' && path.startsWith('/physical-assets'))).toEqual(
        Array.from({ length: 3 }, () => ['POST', '/physical-assets/verifications']),
    );
});

test('IT Manager reads persisted transfer and disposal reports without workflow write access', async ({ page }) => {
    const api = createFakePhysicalAssetApi({
        masters: fixtureMasters, actions: { masters: false, register: false, assign: false, dispose: false },
    });
    const fields = { categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4, departmentId: 21, purchaseDate: '2025-06-01' };
    const first = await api.createAsset({
        ...fields, name: 'Fixture Transferred Laptop', serialNumber: 'FX-TRANSFER-01', purchaseCost: '1000.00', currency: 'INR',
    });
    const second = await api.createAsset({
        ...fields, name: 'Fixture Disposed Laptop', serialNumber: 'DEMO-HISTORY-02', purchaseCost: '500.00', currency: 'USD',
        notes: '[SAMPLE DATA] History fixture', status: 'disposed',
    });
    await api.assignAsset(first.id, { employeeId: 101, assignedDate: '2026-12-08' });

    const transfers = Array.from({ length: 7 }, (_, position) => ({
        id: position + 1, reference: 'TRF-' + String(position + 1).padStart(6, '0'),
        assetId: first.id, assetCode: first.assetCode, assetName: first.name, transferType: 'employee',
        previousEmployee: position === 0 ? 'Original Holder' : 'Fixture Engineer', previousEmployeeCode: 'FX002',
        newEmployee: 'Historical Receiver', newEmployeeCode: 'FX104', previousDepartment: 'Fixture Support',
        newDepartment: 'Fixture Operations Lab', previousDivision: 'Fixture Operations', newDivision: 'Fixture Platform',
        previousBuh: 'Fixture BUH West', newBuh: 'Fixture BUH East', previousLocation: 'Fixture Store', newLocation: 'Fixture Lab',
        transferDate: '2026-12-0' + (position + 1), status: 'completed',
        approvedBy: 'Fixture Approver',
        history: [{ id: position + 101, fromStatus: 'requested', toStatus: 'approved',
            actorName: 'Fixture Approver', occurredAt: '2026-12-0' + (position + 1) + 'T10:00:00.000Z' }],
    }));
    api.state.transferHistory.push(...transfers, {
        ...transfers[0], id: 12, reference: 'TRF-000012', assetId: 99, assetCode: 'NOT-IN-INVENTORY',
    });
    api.state.disposalHistory.push({
        id: 4, reference: 'DSP-000004', assetId: second.id, assetCode: second.assetCode, assetName: second.name,
        status: 'completed', method: 'e_waste', reason: 'Failed fixture inspection', disposalDate: '2026-12-08', currency: 'USD',
        registeredPurchaseCost: '500.00', registeredCurrency: 'USD', postedAccumulatedDepreciation: null, postedBookValue: null,
        purchaseCost: '450.00', accumulatedDepreciation: null, bookValue: '0.00', saleValue: '0.00',
    });

    const { requests } = await openWithRole(page, 'it_manager', 'reports', api);
    const workspace = page.getByRole('region', { name: 'Physical Assets', exact: true });
    const select = name => workspace.getByRole('combobox', { name, exact: true });
    const report = name => workspace.getByRole('table', { name, exact: true });
    const transfer = report('Asset Transfer History');
    const disposal = report('Asset Disposal Report');
    const search = workspace.getByRole('searchbox', { name: 'Search report', exact: true });
    const csv = workspace.getByRole('button', { name: 'Excel CSV', exact: true });
    const pdf = workspace.getByRole('button', { name: 'Print / PDF', exact: true });
    const refresh = workspace.getByRole('button', { name: 'Refresh', exact: true });
    const transferLoads = () => requests.filter(([method, path]) => method === 'GET' && path === '/physical-assets/transfers').length;
    async function exportReport(filename) {
        const download = page.waitForEvent('download');
        await csv.click();
        const exported = await download;
        expect(exported.suggestedFilename()).toBe(filename);
        return readFileSync(await exported.path(), 'utf8');
    }

    expect(transferLoads()).toBe(0);
    await select('Report').selectOption({ label: 'Asset Transfer History' });
    await expect(transfer).toBeVisible();
    await select('Sort by').selectOption({ label: 'Transfer Date' });
    await select('Sort direction').selectOption({ label: 'Ascending' });
    await expect(transfer.locator('tbody tr')).toHaveCount(6);
    await expect(transfer.getByText('NOT-IN-INVENTORY', { exact: true })).toHaveCount(0);
    await expect(transfer.getByText('Fixture Analyst', { exact: true })).toHaveCount(0);
    await expect(transfer.getByText('Original Holder', { exact: true })).toBeVisible();
    await expect(transfer.getByText('Historical Receiver', { exact: true }).first()).toBeVisible();
    await expect(transfer.getByText('Fixture Support', { exact: true }).first()).toBeVisible();
    await expect(transfer.getByText('Fixture Operations Lab', { exact: true }).first()).toBeVisible();
    await expect(transfer.getByText(/Fixture Approver/u).first()).toBeVisible();
    await select('Sort direction').selectOption({ label: 'Descending' });
    await expect(transfer.locator('tbody tr').first()).toContainText('TRF-000007');
    await workspace.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(transfer.locator('tbody tr')).toHaveCount(1);
    await expect(transfer.locator('tbody tr').first()).toContainText('TRF-000001');

    await search.fill('TRF-000006');
    await expect(transfer.locator('tbody tr')).toHaveCount(1);
    await expect(transfer.locator('tbody tr').first()).toContainText('TRF-000006');
    await search.clear();
    await select('Department').selectOption({ label: 'Fixture Support' });
    await select('Status').selectOption({ label: 'Completed' });
    await workspace.getByLabel('Transfer date from', { exact: true }).fill('2026-12-04');
    await workspace.getByLabel('Transfer date through', { exact: true }).fill('2026-12-06');
    await expect(transfer.locator('tbody tr')).toHaveCount(3);
    await expect(transfer.locator('tbody tr').first()).toContainText('TRF-000006');
    await expect(pdf).toBeEnabled();
    const exportedText = await exportReport('assetcentral-transfer.csv');
    expect(exportedText).toContain('Historical Receiver');
    expect(exportedText).toContain('Fixture Support');
    for (const reference of ['TRF-000006', 'TRF-000005', 'TRF-000004']) expect(exportedText).toContain(reference);
    for (const reference of ['TRF-000007', 'TRF-000001', 'TRF-000012']) expect(exportedText).not.toContain(reference);

    await select('Report').selectOption({ label: 'Asset Disposal Report' });
    const disposed = disposal.getByRole('row').filter({ hasText: second.assetCode });
    await expect(disposed).toContainText('Failed fixture inspection');
    await expect(disposed.getByRole('cell', { name: /^USD\s*500$/u })).toBeVisible();
    await expect(disposed.getByRole('cell', { name: /^USD\s*450$/u })).toHaveCount(0);
    await expect(disposed.getByRole('cell', { name: 'N/A', exact: true }).first()).toBeVisible();
    await expect(disposed.getByRole('cell', { name: /^USD\s*0$/u })).toHaveCount(2);
    await expect(disposed).toContainText('2026-12-08');
    const disposalCsv = await exportReport('assetcentral-disposal.csv');
    expect(disposalCsv).toContain('"N/A"');
    expect(disposalCsv).toContain('"0.00"');
    expect(disposalCsv).toContain('"500.00"');
    expect(disposalCsv).not.toContain('"450.00"');
    api.state.disposalHistory = [];
    await refresh.click();
    await expect(workspace.getByText('No disposals have been recorded.', { exact: true })).toBeVisible();
    await expect(disposal).toHaveCount(0);
    await expect(csv).toBeDisabled();

    api.state.transferReportError = 'Fixture transfer history is temporarily unavailable.';
    await select('Report').selectOption({ label: 'Asset Transfer History' });
    await expect(workspace.getByRole('alert')).toContainText(api.state.transferReportError);
    await expect(transfer).toHaveCount(0);
    await expect(csv).toBeDisabled();
    await expect(pdf).toBeDisabled();
    await expect(workspace.getByText('No transfer history has been recorded.', { exact: true })).toHaveCount(0);
    api.state.transferReportError = null;
    api.state.transferHistory = [];
    await workspace.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(workspace.getByText('No transfer history has been recorded.', { exact: true })).toBeVisible();
    await expect(workspace.getByRole('alert')).toHaveCount(0);
    await expect(csv).toBeDisabled();

    api.state.transferHistory = [transfers[0]];
    const priorLoads = transferLoads();
    await refresh.click();
    await expect(transfer.getByText('TRF-000001', { exact: true })).toBeVisible();
    expect(transferLoads()).toBeGreaterThan(priorLoads);
    for (const action of ['Request Transfer', 'Configure approvers', 'Complete Disposal']) {
        await expect(workspace.getByRole('button', { name: action, exact: true })).toHaveCount(0);
    }
    expect(requests.filter(([method]) => method !== 'GET')).toEqual([]);
});

test('Warranty navigation and Refresh pick up changes saved outside the workspace', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-08T12:00:00Z'));
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const asset = await api.createAsset({
        name: 'Fixture Warranty Refresh Laptop', serialNumber: 'DEMO-WAR-REFRESH',
        notes: '[SAMPLE DATA] Fixture asset', categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4,
    });
    const { requests } = await openWithRole(page, 'admin', 'register', api);
    await expect(page.getByRole('rowheader', { name: asset.assetCode, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View ' + asset.assetCode, exact: true }).click();
    const detail = page.getByRole('dialog', { name: asset.name, exact: true });
    await expect(detail.getByText('Warranty expiry', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('Not recorded');
    await detail.getByRole('button', { name: 'Close', exact: true }).click();
    const fetches = () => requests.filter(([method, path]) => method === 'GET' && path === '/physical-assets/records').length;
    const initialFetches = fetches();

    const cover = {
        assetId: asset.id, providerName: 'Fixture Initial Warranty Provider', warrantyReference: 'WAR-REFRESH-01',
        warrantyType: 'manufacturer', startDate: '2026-11-01', endDate: '2027-01-20',
    };
    const saved = await api.handle('POST', '/physical-assets/warranties', cover);
    expect(saved.status).toBe(201);
    const nav = page.getByRole('navigation', { name: 'Admin navigation', exact: true });
    await nav.getByRole('link', { name: 'Warranty & AMC', exact: true }).click();
    const warrantyTable = page.getByRole('table', { name: 'Warranties', exact: true });
    const warrantyRow = warrantyTable.getByRole('row').filter({ hasText: cover.warrantyReference });
    await expect(warrantyRow).toContainText(cover.providerName);
    await expect(warrantyRow).toContainText(cover.startDate);
    await expect(warrantyRow).toContainText(cover.endDate);
    await expect(warrantyRow.getByText('SAMPLE', { exact: true })).toHaveCount(0);
    await expect(warrantyTable.getByText('Without warranty', { exact: true })).toHaveCount(0);
    expect(fetches()).toBeGreaterThan(initialFetches);

    const updated = { ...cover, providerName: 'Fixture Updated Warranty Provider', endDate: '2026-12-03' };
    expect((await api.handle('PUT', '/physical-assets/warranties/' + saved.json.item.id, updated)).status).toBe(200);
    api.state.warranties.push({ ...saved.json.item, id: 90, warrantyReference: 'WAR-VOID-REFRESH', status: 'void' });
    await expect(warrantyRow).toContainText(cover.providerName);
    const beforeRefresh = fetches();
    const workspace = page.getByRole('region', { name: 'Physical Assets', exact: true });
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(warrantyRow).toContainText(updated.providerName);
    await expect(warrantyRow).toContainText(updated.endDate);
    await expect(warrantyRow.getByText('Expired', { exact: true })).toBeVisible();
    await expect(warrantyRow.getByRole('button', { name: 'View WAR-REFRESH-01', exact: true })).toBeVisible();
    await expect(warrantyRow.getByRole('button', { name: 'Edit WAR-REFRESH-01', exact: true })).toBeVisible();
    await expect(warrantyRow.getByRole('button', { name: /^Add Warranty/u })).toHaveCount(0);
    const voidRow = warrantyTable.getByRole('row').filter({ hasText: 'WAR-VOID-REFRESH' });
    await expect(voidRow.getByRole('button', { name: 'View WAR-VOID-REFRESH', exact: true })).toBeVisible();
    await expect(voidRow.getByRole('button', { name: /^(Add Warranty|Edit)/u })).toHaveCount(0);
    expect(fetches()).toBeGreaterThan(beforeRefresh);

    await nav.getByRole('link', { name: 'Reports', exact: true })
        .and(page.locator('a[href="/dashboard/admin/physical-assets/reports"]')).click();
    await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption({ label: 'Warranty Expiry Report' });
    await page.getByRole('combobox', { name: 'Expiry window', exact: true }).selectOption({ label: 'Expired' });
    const expired = page.getByRole('table', { name: 'Warranty Expiry Report' }).getByRole('row').filter({ hasText: asset.serialNumber });
    await expect(expired).toContainText(updated.providerName);
    await expect(expired).toContainText(updated.endDate);
    expect(requests.filter(([method]) => method !== 'GET')).toEqual([]);
});

test('Warranty can be added from its uncovered row and shares one report and CSV', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-08T12:00:00Z'));
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters });
    const asset = await api.createAsset({
        name: 'Fixture SAMPLE Warranty Laptop', serialNumber: 'DEMO-WAR-001', notes: '[SAMPLE DATA] Warranty fixture',
        categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4, currency: 'INR', status: 'available',
    });
    api.state.failWarrantyUpload = true;
    const { requests } = await openWithRole(page, 'admin', 'warranty', api);
    const warranties = page.getByRole('table', { name: 'Warranties', exact: true });
    const coverage = page.getByRole('combobox', { name: 'Coverage', exact: true });
    await coverage.selectOption({ label: 'Without warranty' });
    const uncovered = warranties.getByRole('row').filter({ hasText: asset.assetCode });
    await expect(uncovered.getByText('Without warranty', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add Warranty', exact: true })).toBeEnabled();
    await expect(uncovered.getByRole('button', { name: /^Edit/u })).toHaveCount(0);
    await uncovered.getByRole('button', { name: 'Add Warranty ' + asset.assetCode, exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Warranty', exact: true });
    await expect(add.getByRole('combobox', { name: 'Asset', exact: true })).toHaveValue(asset.assetCode);
    await add.getByRole('textbox', { name: 'Provider', exact: true }).fill('Fixture Hardware Support');
    await add.getByRole('textbox', { name: 'Reference', exact: true }).fill('WAR-FX-001');
    await add.getByLabel('Start date', { exact: true }).fill('2026-12-01');
    await add.getByLabel('End date', { exact: true }).fill('2026-11-30');
    await add.getByRole('combobox', { name: 'Warranty type', exact: true }).selectOption({ label: 'Vendor / Depot' });
    const notes = add.getByRole('textbox', { name: 'Notes', exact: true });
    await expect(notes).toHaveValue('');
    await expect(notes).not.toHaveAttribute('required', '');
    await add.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(add).toBeVisible();
    expect(api.state.warranties).toHaveLength(0);
    await add.getByLabel('End date', { exact: true }).fill('2026-12-28');

    const filename = 'Fixture Warranty.pdf';
    const bytes = Buffer.from('%PDF-1.4\n% Fictional warranty evidence\n%%EOF\n');
    await add.getByLabel('Supporting document', { exact: true }).setInputFiles({
        name: filename, mimeType: 'application/pdf', buffer: bytes,
    });
    await add.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(add.getByRole('alert')).toContainText('Warranty saved. Attachment failed.');
    expect(api.state.warranties).toMatchObject([{ assetId: asset.id, warrantyType: 'vendor', warrantyReference: 'WAR-FX-001',
        startDate: '2026-12-01', endDate: '2026-12-28', coverageNotes: null, isSample: true }]);
    expect(api.state.warrantyDocuments).toHaveLength(0);
    await add.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(add).toHaveCount(0);
    expect(api.state.warranties).toHaveLength(1);
    expect(api.state.warrantyDocuments).toMatchObject([{ warrantyId: 1, originalFilename: filename, mimeType: 'application/pdf', bytes }]);
    expect(requests.filter(([method, path]) => method === 'POST' && path === '/physical-assets/warranties')).toHaveLength(1);
    expect(requests.filter(([method, path]) => method === 'POST' && path === '/physical-assets/warranties/1/documents')).toHaveLength(2);

    const row = warranties.getByRole('row').filter({ hasText: 'WAR-FX-001' });
    await expect(coverage).toHaveValue('All');
    await expect(page.getByRole('searchbox', { name: 'Search warranties', exact: true })).toHaveValue(asset.assetCode);
    await expect(row.getByRole('button', { name: 'View WAR-FX-001', exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Edit WAR-FX-001', exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: /^Add Warranty/u })).toHaveCount(0);
    await page.reload();
    await coverage.selectOption({ label: 'Expires in 30 days' });
    await expect(row.getByText('SAMPLE', { exact: true })).toHaveCount(0);
    await row.getByRole('button', { name: 'View WAR-FX-001', exact: true }).click();
    const view = page.getByRole('dialog', { name: 'WAR-FX-001', exact: true });
    await expect(view.getByText('Data classification', { exact: true })).toHaveCount(0);
    const file = view.getByRole('button', { name: 'Download ' + filename, exact: true });
    await expect(file).toBeVisible();
    const download = page.waitForEvent('download');
    await file.click();
    const downloaded = await download;
    expect(downloaded.suggestedFilename()).toBe(filename);
    expect(readFileSync(await downloaded.path())).toEqual(bytes);
    await view.getByRole('button', { name: 'Close', exact: true }).click();

    await row.getByRole('button', { name: 'Edit WAR-FX-001', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Warranty', exact: true });
    await expect(edit.getByLabel('End date', { exact: true })).toHaveValue('2026-12-28');
    await edit.getByLabel('End date', { exact: true }).fill('2027-01-22');
    await edit.getByRole('textbox', { name: 'Notes', exact: true }).fill('Extended under the fixture contract.');
    await edit.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(edit).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await coverage.selectOption({ label: 'Expires in 60 days' });
    await expect(row).toContainText('2027-01-22');
    expect(api.state.warranties).toMatchObject([{ id: 1, endDate: '2027-01-22', coverageNotes: 'Extended under the fixture contract.' }]);
    expect(api.state.warrantyDocuments).toHaveLength(1);

    await page.goto('/dashboard/admin/physical-assets/register');
    await page.getByRole('button', { name: 'View ' + asset.assetCode, exact: true }).click();
    const detail = page.getByRole('dialog', { name: asset.name, exact: true });
    await expect(detail.getByText('Warranty expiry', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('2027-01-22');
    await expect(detail.getByText('Data class', { exact: true })).toHaveCount(0);
    // Keep an official fixture warranty outside the 60-day window and in a different trend month.
    const officialAsset = await api.createAsset({
        name: 'Fixture Official Warranty Laptop', serialNumber: 'FX-WAR-OFFICIAL',
        categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4, currency: 'INR', status: 'available',
    });
    const officialWarranty = await api.handle('POST', '/physical-assets/warranties', {
        assetId: officialAsset.id, providerName: 'Fixture Official Support', warrantyType: 'manufacturer',
        warrantyReference: 'WAR-OFFICIAL-FX', startDate: '2026-12-01', endDate: '2027-02-16',
    });
    expect(officialWarranty.status).toBe(201);
    await page.goto('/dashboard/admin/physical-assets/dashboard');
    const metric = label => page.locator('dt', { hasText: new RegExp('^' + label + '$', 'u') })
        .locator('xpath=following-sibling::dd[1]');
    await expect(metric('Warranty Expiring in 30 Days')).toHaveText('0');
    await expect(metric('Warranty Expiring in 60 Days')).toHaveText('1');
    await expect(metric('Total Registered Assets')).toHaveText('2');
    await expect(metric('Sample / Test Assets')).toHaveCount(0);
    const trend = page.getByRole('region', { name: 'Warranty Expiry Trend', exact: true });
    await expect(trend.getByRole('listitem')).toHaveCount(2);
    await expect(trend.getByRole('listitem').filter({ hasText: 'Feb 2027' })).toBeVisible();
    await expect(trend.getByRole('listitem').filter({ hasText: 'Jan 2027' })).toBeVisible();

    await page.goto('/dashboard/admin/physical-assets/reports');
    await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption({ label: 'Warranty Expiry Report' });
    await expect(page.getByRole('combobox', { name: 'Data scope', exact: true })).toHaveCount(0);
    const report = page.getByRole('table', { name: 'Warranty Expiry Report' });
    const sampleRow = report.getByRole('row').filter({ hasText: 'DEMO-WAR-001' });
    const officialRow = report.getByRole('row').filter({ hasText: 'FX-WAR-OFFICIAL' });
    await expect(officialRow).toContainText('Fixture Official Support');
    await expect(sampleRow).toContainText('Fixture Hardware Support');
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Excel CSV', exact: true }).click();
    const exported = await pending;
    expect(exported.suggestedFilename()).toBe('assetcentral-warranty.csv');
    const csv = readFileSync(await exported.path(), 'utf8');
    expect(csv).toContain('FX-WAR-OFFICIAL');
    expect(csv).toContain('DEMO-WAR-001');
    expect(csv).not.toMatch(/OFFICIAL DATA|SAMPLE DATA/u);
    const window = page.getByRole('combobox', { name: 'Expiry window', exact: true });
    await window.selectOption({ label: 'Next 60 days' });
    await expect(sampleRow).toContainText('2027-01-22');
    await expect(officialRow).toHaveCount(0);
    await window.selectOption({ label: 'Next 30 days' });
    await expect(sampleRow).toHaveCount(0);
    expect(api.state.assets[0]).toMatchObject({ status: 'available', serialNumber: 'DEMO-WAR-001' });
    expect(requests.filter(([method, path]) => method !== 'GET' && !path.startsWith('/physical-assets/warranties'))).toEqual([]);
});

test('Warranty directory exposes no write actions without the warranty grant', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-08T12:00:00Z'));
    const grants = { masters: false, register: true, assign: true, warranty: true };
    const api = createFakePhysicalAssetApi({ masters: fixtureMasters, actions: grants });
    const assetFields = { categoryId: 1, manufacturerId: 2, modelId: 3, locationId: 4 };
    const uncoveredAsset = await api.createAsset({ ...assetFields, name: 'Fixture without warranty', serialNumber: 'FX-NO-WAR' });
    const coveredAsset = await api.createAsset({ ...assetFields, name: 'Fixture with warranty', serialNumber: 'FX-HAS-WAR' });
    const response = await api.handle('POST', '/physical-assets/warranties', {
        assetId: coveredAsset.id, startDate: '2026-12-01', endDate: '2027-01-01',
        providerName: 'Fixture Warranty Provider', warrantyReference: 'VIEW-WARRANTY-FX', warrantyType: 'manufacturer',
    });
    expect(response.status).toBe(201);
    grants.warranty = false;
    const { requests } = await openWithRole(page, 'it_manager', 'warranty', api);
    const table = page.getByRole('table', { name: 'Warranties', exact: true });
    const uncovered = table.getByRole('row').filter({ hasText: uncoveredAsset.assetCode });
    const covered = table.getByRole('row').filter({ hasText: 'VIEW-WARRANTY-FX' });
    await expect(uncovered.getByText('Without warranty', { exact: true })).toBeVisible();
    await expect(uncovered.getByRole('button', { name: 'View ' + uncoveredAsset.name, exact: true })).toBeVisible();
    await expect(covered.getByRole('button', { name: 'View VIEW-WARRANTY-FX', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Add Warranty/u })).toHaveCount(0);
    await expect(table.getByRole('button', { name: /^Edit/u })).toHaveCount(0);
    await covered.getByRole('button', { name: 'View VIEW-WARRANTY-FX', exact: true }).click();
    const view = page.getByRole('dialog', { name: 'VIEW-WARRANTY-FX', exact: true });
    await expect(view.getByText('Fixture Warranty Provider', { exact: true })).toBeVisible();
    expect(requests.filter(([method]) => method !== 'GET')).toEqual([]);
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
    await expect(page.getByText(/fictional test assets are included/u)).toHaveCount(0);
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
        await expect(row.getByText('SAMPLE', { exact: true })).toHaveCount(0);
        await expect(cell('Serial Number')).toHaveText(asset.serialNumber);
        for (const [header, key] of [['Owning Department', 'departmentName'], ['Owning Division', 'divisionName'], ['Owning BUH', 'buhName']]) {
            await expect(cell(header)).toHaveText(asset[key] ?? '\u2014');
        }
        await expect(cell('Status')).toHaveText(asset.assignment ? 'Assigned' : 'Available');
        if (asset.assignment) await expect(cell('Employee')).toContainText(asset.assignment.employeeName);
        else await expect(cell('Employee')).toHaveText('\u2014');
    }
    await page.getByRole('searchbox', { name: 'Search assets' }).fill('LAP-0001');
    await table.getByRole('button', { name: 'View LAP-0001' }).click();
    const detail = page.getByRole('dialog', { name: 'Latitude 5450' });
    await expect(detail.getByText('Data class', { exact: true })).toHaveCount(0);
    await expect(detail).toContainText('SHRI OMKAR SYSTEMS');
    await expect(detail.getByText('Custody type', { exact: true })).toHaveCount(0);
    await expect(detail).toContainText('Research & Development (S)');
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.getByText('Sample / Test Value (not official)', { exact: true })).toHaveCount(0);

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
                ['Parent category', 'parentId', 'parentName'],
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
        if (item === 'Category') await expect(view.getByText('Asset ID prefix', { exact: true })).toHaveCount(0);
        for (const [label, key, displayKey = key] of fields) {
            const saved = record[displayKey];
            const value = typeof saved === 'boolean' ? (saved ? 'Yes' : 'No') : String(saved ?? '\u2014');
            const display = view.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
            await expect(display).toHaveText(value);
        }
        await view.getByRole('button', { name: 'Close dialog' }).click();
        await masterTable.getByRole('button', { name: 'Edit ' + record.name, exact: true }).click();
        const edit = page.getByRole('dialog', { name: 'Edit ' + item, exact: true });
        if (item === 'Category') {
            await edit.getByText('Advanced Settings', { exact: true }).click();
            await expect(edit.getByLabel(/Asset ID prefix/iu)).toHaveCount(0);
        }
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
    await expect(card('Sample / Test Assets')).toHaveCount(0);
    await expect(card(/^Total Purchase Value$/)).toContainText('5,52,000');
    expect(writes).toEqual([]);
});
