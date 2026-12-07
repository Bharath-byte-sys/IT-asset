import { expect, test } from '@playwright/test';
import { catalogChoices } from './catalog-choices.fixture.js';

const registerUrl = '/dashboard/admin/subscriptions';
const optionalColumns = ['Subscription ID', 'Plan', 'Subscription Owner', 'Purchased Seats', 'Allocated Seats', 'Available Seats'];
const user = { id: 'subscription-test', email: 'subscription-test@example.test', displayName: 'Test Admin', role: 'admin' };
const subscriptions = [
    {
        id: 1, subscriptionName: 'Test Division Draft', subscriptionReferenceId: null, vendorId: 21,
        vendorName: 'Test Services Vendor', productId: 31, productName: 'Test Workflow Tool', status: 'draft',
        planName: 'Operations', ownerName: 'Contract Owner', purchasedSeats: 10, allocatedSeats: 0, availableSeats: 10,
        billingCycle: 'yearly', expenseClassification: 'COS', renewalDate: null, cost: null, buhId: null, buhCode: null, buhHeadName: null,
        sourceCost: { currency: 'USD', monthlyAmount: '15.00' },
        scopeType: 'division', scopeId: 41, divisionId: 41, divisionName: 'Test Division',
        departmentId: null, departmentName: null,
    },
    {
        id: 2, subscriptionName: 'Test Organization Subscription', subscriptionReferenceId: null, vendorId: 22,
        vendorName: 'Test Equipment Vendor', productId: 32, productName: 'Test Laptop Rental', status: 'active',
        planName: 'Equipment plan', ownerName: 'Equipment Owner', purchasedSeats: 12, allocatedSeats: 7, availableSeats: 3,
        billingCycle: 'monthly', cost: { currency: 'INR', totalAmount: '12345.67', monthlyEquivalent: '12345.67' },
        buhId: null, buhCode: null, buhHeadName: null,
        divisionId: null, divisionName: null, departmentId: null, departmentName: null,
    },
    {
        id: 3, subscriptionName: 'Test Managed Subscription', subscriptionReferenceId: null, vendorId: 21,
        vendorName: 'Test Services Vendor', productId: 33, productName: 'Test Management Tool', status: 'pending_approval',
        billingCycle: 'yearly', expenseClassification: 'OPEX', renewalDate: '2027-01-01',
        cost: { currency: 'USD', totalAmount: '180.00', monthlyEquivalent: '15.00' },
        buhId: 51, buhCode: 'TEST-BUH-051', buhHeadName: 'Test BUH Head',
        divisionId: 42, divisionName: 'Test Managed Division', departmentId: 62, departmentName: 'Test Department',
    },
];

async function useSubscriptionResponses(page) {
    const suppliers = [
        { id: 21, vendorName: 'Test Services Vendor', status: 'active' },
        { id: 22, vendorName: 'Test Equipment Vendor', status: 'active' },
    ];
    const products = subscriptions.map(row => ({
        id: row.productId, vendorId: row.vendorId, productName: row.productName, status: 'active', categoryName: 'Software',
        defaultBillingType: row.productId === 32 ? 'Monthly' : null,
    }));
    products.push({ id: 34, vendorId: 21, productName: 'Domain Registration', status: 'active', categoryName: 'Domain Registration' });
    const buhs = [
        { id: 51, buhCode: 'TEST-BUH-051', headEmployee: { fullName: 'Test BUH Head' }, status: 'Active' },
        { id: 52, buhCode: 'TEST-BUH-052', headEmployee: { fullName: 'Test Alternate Head' }, status: 'Active' },
        { id: 53, buhCode: 'TEST-BUH-053', headEmployee: { fullName: 'Retired BUH Head' }, status: 'Inactive' },
    ];
    const divisions = [
        { id: 41, divisionName: 'Test Division', buh: null, status: 'active' },
        { id: 42, divisionName: 'Test Managed Division', buh: buhs[0], status: 'active' },
        { id: 43, divisionName: 'Test Alternate Division', buh: buhs[1], status: 'active' },
        { id: 44, divisionName: 'Retired Division', buh: buhs[0], status: 'inactive' },
    ];
    const departments = [
        { id: 62, departmentName: 'Test Department', division: divisions[1], buh: buhs[0], status: 'active' },
        { id: 63, departmentName: 'Test Alternate Department', division: divisions[2], buh: buhs[1], status: 'active' },
        { id: 64, departmentName: 'Retired Department', division: divisions[1], buh: buhs[0], status: 'inactive' },
    ];
    const costCenters = [
        { id: 201, departmentId: 62, costCenterCode: 'TEST-201', costCenterName: 'First Test Center', status: 'active' },
        { id: 202, departmentId: 63, costCenterCode: 'TEST-202', costCenterName: 'Second Test Center', status: 'active' },
    ];
    const state = { items: [...subscriptions], buhs, divisions, departments, costCenters, unavailable: false, canEdit: true, reads: 0,
        detailReads: 0, detailFailure: false, departmentReadFailure: undefined, saveFailure: false, catalogReads: 0, writes: [] };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/dashboards/admin') {
            return route.fulfill({ json: { user, role: 'admin', capabilities: ['dashboard.admin.view'] } });
        }
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        if (path === '/subscriptions/catalog' && method === 'GET') {
            state.catalogReads++;
            return route.fulfill({ json: catalogChoices(url.searchParams, {
                vendors: suppliers, products: products.filter(product => product.categoryName !== 'Domain Registration'),
                costCenters: costCenters.filter(center => center.status === 'active' && !center.archived),
                owners: [{ id: 81, fullName: 'Contract Owner' },
                    ...Array.from({ length: 60 }, (_, index) => ({ id: 300 + index, fullName: 'Fixture Owner ' + (index + 1) }))],
                responsibleManagers: [{ id: 91, fullName: 'Test Manager' }],
                registerFilters: {
                    buhs: buhs.map(row => ({ id: row.id, buhName: row.headEmployee.fullName })),
                    divisions: divisions.map(row => ({ ...row, buhId: row.buh?.id })),
                    departments: departments.map(row => ({ ...row, buhId: row.buh.id, divisionId: row.division.id })),
                },
            }) });
        }
        if (path === '/org/buh') return route.fulfill({ json: { items: buhs.filter(item => !item.archived) } });
        if (path === '/org/divisions') {
            const buhId = url.searchParams.get('buhId');
            return route.fulfill({ json: { items: divisions.filter(item =>
                !item.archived && (!buhId || String(item.buh?.id) === buhId)) } });
        }
        if (path === '/org/departments') {
            const buhId = url.searchParams.get('buhId');
            const divisionId = url.searchParams.get('divisionId');
            if (state.departmentReadFailure === buhId) return route.fulfill({
                status: 503, json: { error: { code: 'UNAVAILABLE', message: 'The department directory is unavailable.' } },
            });
            return route.fulfill({ json: { items: departments.filter(item =>
                !item.archived && (!buhId || String(item.buh?.id) === buhId)
                && (!divisionId || String(item.division?.id) === divisionId)) } });
        }
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'test-csrf' } });
        if (/^\/subscriptions\/\d+\/approval-history$/u.test(path) && method === 'GET') {
            return route.fulfill({ json: { items: [] } });
        }
        if (path === '/subscriptions/2/financial' && method === 'GET') {
            state.financialReads = (state.financialReads ?? 0) + 1;
            const period = {
                id: 401, termId: 81, billingCycle: 'monthly', pricingModel: 'per_seat', planName: 'Posted fixture plan',
                quantity: 30, currency: 'INR', effectiveFrom: '2026-11-16', serviceStart: '2026-11-01', serviceEnd: '2026-11-30',
                unitPrice: '400.00', totalAmount: '12000.00', discountAmount: '0.00', taxAmount: '0.00',
                contractualRecurringCost: '12000.00', monthlyEquivalentCost: '12000.00', annualizedRecurringCost: '144000.00',
                monthlyCostPerSeat: '400.00', allocatedLicenseCost: '7200.00', unusedLicenseCost: '4800.00',
            };
            return route.fulfill({ json: {
                subscriptionId: 2, isDemo: false, asOf: '2026-11-27', current: period, history: [
                    { ...period, changedBy: 'Finance Reviewer', changedAt: '2026-11-16T09:30:00.123Z',
                        reason: 'Verified price and quantity revision',
                        previousValues: { currency: 'INR', unitPrice: '350.00', quantity: 24 },
                        newValues: { currency: 'INR', unitPrice: '400.00', quantity: 30 } },
                    { ...period, id: 400, planName: 'Previous fixture plan', quantity: 24, totalAmount: '9600.00',
                        effectiveFrom: '2026-11-01', effectiveTo: '2026-11-15', reason: 'Prior confirmed price' },
                ],
                invoiceTotals: [{ currency: 'INR', amount: '11500.00' }, { currency: 'USD', amount: '125.00' }],
                renewalForecast: { currency: 'INR', amount: '12900.00', renewalDate: '2026-12-01' },
                ...(url.searchParams.get('recognitionMethod') === 'calendar_days' && {
                    recognitionPreview: { month: url.searchParams.get('month'), method: 'calendar_days', calendarDays: 30,
                        amounts: [{ currency: 'INR', amount: '10800.00' }], unrecognizedPeriodCount: 0 },
                }),
            } });
        }
        const detailId = path.startsWith('/subscriptions/') ? Number(path.split('/').at(-1)) : null;
        if (method === 'POST' || method === 'PATCH') {
            expect(request.headers()['x-csrf-token']).toBe('test-csrf');
            const previous = state.items.find(item => item.id === detailId);
            const draft = request.postDataJSON();
            expect(products.find(product => product.id === draft.productId)?.categoryName).not.toBe('Domain Registration');
            state.writes.push({ method, draft });
            if (state.saveFailure) return route.fulfill({
                status: 409, json: { error: { code: 'SUBSCRIPTION_ALREADY_EXISTS', message: 'This draft already exists. Choose a different name.' } },
            });
            const department = draft.scopeType === 'department' ? departments.find(item => item.id === draft.scopeId) : null;
            const division = draft.scopeType === 'division' ? divisions.find(item => item.id === draft.scopeId) : department?.division;
            const buh = draft.scopeType === 'buh' ? buhs.find(item => item.id === draft.scopeId) : division?.buh;
            const costCenterId = Object.hasOwn(draft, 'costCenterId') ? draft.costCenterId : previous?.costCenterId ?? null;
            const center = costCenters.find(row => row.id === costCenterId);
            const item = {
                ...previous, ...draft, id: previous?.id ?? 100, revision: 'test-revision', status: 'draft', cost: null,
                ownerName: draft.ownerEmployeeId === 81 ? 'Contract Owner' : previous?.ownerName,
                responsibleManagerName: draft.responsibleManagerUserId === 91 ? 'Test Manager' : previous?.responsibleManagerName,
                costCenterId, costCenterCode: center?.costCenterCode, costCenterName: center?.costCenterName, costCenterStatus: center?.status,
                vendorName: suppliers.find(vendor => vendor.id === draft.vendorId).vendorName,
                productName: products.find(product => product.id === draft.productId && product.vendorId === draft.vendorId).productName,
                buhId: buh?.id ?? null, buhCode: buh?.buhCode ?? null, buhHeadName: buh?.headEmployee.fullName ?? null,
                divisionId: division?.id ?? null, divisionName: division?.divisionName ?? null,
                departmentId: department?.id ?? null, departmentName: department?.departmentName ?? null,
            };
            state.items = [...state.items.filter(row => row.id !== item.id), item];
            return route.fulfill({ status: method === 'POST' ? 201 : 200, json: { item } });
        }
        expect(method).toBe('GET');
        if (detailId) {
            state.detailReads++;
            if (state.detailFailure) return route.fulfill({
                status: 503, json: { error: { code: 'UNAVAILABLE', message: 'This subscription is temporarily unavailable.' } },
            });
            const saved = state.items.find(row => row.id === detailId);
            const center = costCenters.find(row => row.id === saved.costCenterId);
            const item = { ...saved, costCenterStatus: center?.status, costCenterArchived: center?.archived, ...(detailId === 1 && {
                sourceIdentifier: 'test-workspace.example', sourceRecordType: 'website_tracking',
            }) };
            return route.fulfill({ json: { item, actions: { edit: state.canEdit && item.status === 'draft' } } });
        }
        expect(path).toBe('/subscriptions');
        state.reads++;
        if (state.unavailable) {
            return route.fulfill({
                status: 503,
                json: { error: { code: 'UNAVAILABLE', message: 'The subscription register is temporarily unavailable.' } },
            });
        }
        return route.fulfill({ json: { items: state.items, actions: { create: state.canEdit, edit: state.canEdit } } });
    });
    return state;
}


async function chooseOption(scope, label, option, search = typeof option === 'string' ? option : '') {
    const box = scope.getByRole('combobox', { name: label, exact: true });
    await box.fill(search);
    await scope.getByRole('listbox', { name: label, exact: true })
        .getByRole('option', typeof option === 'string' ? { name: option, exact: true } : { name: option }).click();
}

test('register displays saved subscriptions and their available fields after reload', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 850 });
    const state = await useSubscriptionResponses(page);
    await page.goto(registerUrl);
    const table = page.getByRole('table', { name: 'Subscription register' });
    await expect(table.getByRole('columnheader')).toHaveText([
        'Subscription Name', 'Vendor Name', 'Product Name', 'Billing Cycle', 'BUH',
        'Division', 'Department', 'Finance Terms', 'Subscription Cost', 'Next Renewal Date', 'Status', 'Actions',
    ]);
    const division = table.getByRole('row').filter({ hasText: subscriptions[0].subscriptionName });
    await expect(division.getByRole('cell')).toHaveText([
        'Test Division Draft', 'Test Services Vendor', 'Test Workflow Tool', 'Yearly',
        'Pending ownership', 'Test Division', 'Not scoped', 'COS', '$15.00 / month (monthly equivalent) \u00b7 Unverified source',
        'Not set', 'Draft', '',
    ]);
    await expect(division.getByRole('button', { name: /^(View|Edit) Test Division Draft$/ })).toHaveCount(2);
    await page.getByRole('button', { name: 'Columns', exact: true }).click();
    const columnOptions = page.getByRole('group', { name: 'Show more columns' });
    await expect(columnOptions.getByRole('checkbox')).toHaveCount(6);
    for (const column of optionalColumns) await columnOptions.getByRole('checkbox', { name: column, exact: true }).check();
    await expect(table.getByRole('columnheader')).toHaveText([
        'Subscription ID', 'Subscription Name', 'Vendor Name', 'Product Name', 'Billing Cycle', 'BUH',
        'Division', 'Department', 'Finance Terms', 'Subscription Cost', 'Next Renewal Date',
        'Plan', 'Subscription Owner', 'Purchased Seats', 'Allocated Seats', 'Available Seats', 'Status', 'Actions',
    ]);
    await expect(division.getByRole('cell')).toHaveText([
        '1', 'Test Division Draft', 'Test Services Vendor', 'Test Workflow Tool', 'Yearly',
        'Pending ownership', 'Test Division', 'Not scoped', 'COS', '$15.00 / month (monthly equivalent) \u00b7 Unverified source',
        'Not set', 'Operations', 'Contract Owner', '10', '0', '10', 'Draft', '',
    ]);
    const active = table.getByRole('row').filter({ hasText: subscriptions[1].subscriptionName });
    await expect(active.getByRole('cell').nth(0)).toHaveText('2');
    await expect(active.getByRole('cell').nth(11)).toHaveText('Equipment plan');
    await expect(active.getByRole('cell').nth(12)).toHaveText('Equipment Owner');
    await expect(active.getByRole('cell').nth(13)).toHaveText('12');
    await expect(active.getByRole('cell').nth(14)).toHaveText('7');
    await expect(active.getByRole('cell').nth(15)).toHaveText('3');
    for (const column of optionalColumns) await columnOptions.getByRole('checkbox', { name: column, exact: true }).uncheck();
    await page.keyboard.press('Escape');
    await expect(table.getByRole('columnheader')).toHaveCount(12);
    const organization = table.getByRole('row').filter({ hasText: subscriptions[1].subscriptionName });
    await expect(organization.getByRole('cell', { name: '\u20b912,345.67 / month', exact: true })).toBeVisible();
    await expect(organization.getByRole('cell', { name: 'Not scoped', exact: true })).toHaveCount(3);
    const managed = table.getByRole('row').filter({ hasText: subscriptions[2].subscriptionName });
    await expect(managed.getByRole('cell', { name: 'TEST-BUH-051 \u2014 Head: Test BUH Head', exact: true })).toBeVisible();
    await expect(managed.getByRole('cell', { name: 'Test Department', exact: true })).toBeVisible();
    await expect(managed.getByRole('cell', { name: '$180.00 / year ($15.00 / month equivalent)', exact: true })).toBeVisible();
    await expect(managed.getByRole('cell', { name: 'OPEX', exact: true })).toBeVisible();
    await expect(managed.getByRole('cell', { name: '2027-01-01', exact: true })).toBeVisible();
    await expect(managed.getByRole('cell', { name: 'Pending approval', exact: true })).toBeVisible();
    await expect(table.getByText('test-workspace.example')).toHaveCount(0);

    const region = page.getByRole('region', { name: 'Subscription register', description: 'Scroll to see more columns' });
    expect(await region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const view = division.getByRole('button', { name: 'View ' + subscriptions[0].subscriptionName });
    const edit = division.getByRole('button', { name: 'Edit ' + subscriptions[0].subscriptionName });
    await expect(view.locator('svg.lucide-eye')).toHaveAttribute('aria-hidden', 'true');
    await expect(edit.locator('svg.lucide-pencil')).toHaveAttribute('aria-hidden', 'true');
    expect((await view.boundingBox()).y).toBe((await edit.boundingBox()).y);
    state.detailFailure = true;
    await view.click();
    const details = page.getByRole('dialog', { name: subscriptions[0].subscriptionName, exact: true });
    await expect(details.getByRole('alert')).toContainText('This subscription is temporarily unavailable.');
    await expect(details.getByText('Pending ownership')).toHaveCount(0);
    state.detailFailure = false;
    state.items = state.items.map(item => item.id === 1 ? {
        ...item, sourceScope: 'Current detail from API', description: '   ',
        sourceMonthlyEstimate: { currency: 'USD', amount: '15.00', verified: false },
        purchaseReadiness: { complete: 1, total: 2, missing: 1, items: [
            { key: 'owner', label: 'Subscription owner saved', done: true },
            { key: 'documents', label: 'Supporting documents saved', done: false, owner: 'finance' },
        ] },
    } : item);
    await details.getByRole('button', { name: 'Retry' }).click();
    await expect(details.getByText('BUH', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('Not set');
    await expect(details.getByText('Monthly equivalent cost', { exact: true }).locator('xpath=following-sibling::dd'))
        .toHaveText('$15.00 / month \u00b7 Unverified estimate');
    await expect(details.getByRole('button', { name: 'Edit Draft', exact: true })).toBeVisible();

    const readiness = details.getByText('Purchase readiness \u00b7 1 of 2 complete', { exact: true });
    await expect(readiness.locator('..')).toHaveJSProperty('open', false);
    await expect(details.getByText('Supporting documents saved', { exact: true })).toBeHidden();
    await readiness.click();
    await expect(details.getByRole('region', { name: 'Purchase readiness' }).getByText('Supporting documents saved')).toBeVisible();

    const additional = details.getByText('Additional Details', { exact: true });
    await expect(additional.locator('..')).toHaveJSProperty('open', false);
    await expect(details.getByText('Current detail from API')).toBeHidden();
    await additional.click();
    await expect(details.getByText('Current detail from API')).toBeVisible();
    await expect(details.getByText('Subscription description', { exact: true })).toHaveCount(0);
    await expect(details.getByText('Allocated Seats', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('0');
    await expect(details.getByText('Original Domain ID', { exact: true })).toBeVisible();
    await expect(details.getByText('Provisional website tracking', { exact: true })).toBeVisible();
    await expect(details.getByText('test-workspace.example', { exact: true })).toBeVisible();
    await expect(details.getByRole('link', { name: 'Open Cost Allocation' }))
        .toHaveAttribute('href', '/dashboard/admin/subscriptions/cost-allocation?subscriptionId=1');
    expect(state.detailReads).toBe(2);
    await page.keyboard.press('Escape');
    await expect(view).toBeFocused();
    await edit.click();
    const editDetails = page.getByRole('dialog', { name: 'Edit Subscription', exact: true });
    await expect(editDetails.getByLabel('Subscription name')).toHaveValue(subscriptions[0].subscriptionName);
    await expect(editDetails.getByRole('combobox', { name: 'BUH', exact: true })).toHaveValue('');
    await expect(editDetails.getByRole('combobox', { name: 'Division', exact: true })).toHaveValue('41');
    await expect(editDetails.getByRole('button', { name: 'Save as Draft' })).toBeEnabled();
    await expect(organization.getByRole('button', { name: 'Edit ' + subscriptions[1].subscriptionName })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(edit).toBeFocused();

    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Draft' });
    await expect(division).toBeVisible();
    await expect(organization).toHaveCount(0);

    const readsBeforeReload = state.reads;
    await page.reload();
    await expect(division).toBeVisible();
    await expect(organization).toBeVisible();
    expect(state.reads).toBeGreaterThan(readsBeforeReload);
});

test('reads separate financial figures, posted history, and optional calendar-day preview on a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 430, height: 850 });
    const state = await useSubscriptionResponses(page);
    await page.goto(registerUrl);
    const view = page.getByRole('button', { name: 'View ' + subscriptions[1].subscriptionName });
    await view.click();
    const details = page.getByRole('dialog', { name: subscriptions[1].subscriptionName });
    const additional = details.getByText('Additional Details', { exact: true });
    await expect(additional.locator('..')).toHaveJSProperty('open', false);
    await expect(details.getByRole('button', { name: 'Financial details', exact: true })).toBeHidden();
    expect(state.financialReads).toBeUndefined();
    await additional.click();
    await details.getByRole('button', { name: 'Financial details', exact: true }).click();
    const financial = details.getByRole('region', { name: 'Financial details' });
    await expect(financial.getByText('Actual invoice expenditure', { exact: true }).locator('xpath=following-sibling::dd'))
        .toContainText('\u20b911,500.00');
    await expect(financial.getByText('Forecast renewal cost', { exact: true }).locator('xpath=following-sibling::dd'))
        .toContainText('\u20b912,900.00');
    const currentPeriod = financial.getByRole('region', { name: 'Current posted financial period' });
    for (const [label, amount] of [
        ['Contractual recurring cost', '\u20b912,000.00 / month'],
        ['Monthly equivalent cost', '\u20b912,000.00 / month'],
        ['Annualized recurring cost', '\u20b91,44,000.00 / year'],
        ['Monthly cost per purchased seat', '\u20b9400.00 / month'],
        ['Allocated license cost', '\u20b97,200.00 / month'],
        ['Unused license cost', '\u20b94,800.00 / month'],
    ]) {
        await expect(currentPeriod.getByText(label, { exact: true }).locator('xpath=following-sibling::dd')).toContainText(amount);
    }
    await expect(financial.getByText('$125.00', { exact: true })).toBeVisible();
    await financial.getByText('2026-11-01 to 2026-11-15', { exact: true }).click();
    await expect(financial.getByText('Previous fixture plan', { exact: true })).toBeVisible();
    await expect(financial.getByText('Prior confirmed price', { exact: true })).toBeVisible();
    await financial.getByText('2026-11-16 onward', { exact: true }).click();
    await expect(financial.getByText('Finance Reviewer', { exact: true })).toBeVisible();
    await expect(financial.locator('time[datetime="2026-11-27"]')).toBeVisible();
    await expect(financial.locator('time[datetime="2026-11-16T09:30:00.123Z"]')).toBeVisible();
    await expect(financial.getByText('Verified price and quantity revision', { exact: true })).toBeVisible();
    const changes = financial.getByRole('region', { name: 'Previous and new financial values' });
    await expect(changes.getByText('Previous \u20b9350.00', { exact: false })).toBeVisible();
    await expect(changes.getByText('New \u20b9400.00', { exact: true })).toBeVisible();
    await expect(changes.getByText('Previous 24', { exact: false })).toBeVisible();
    await expect(changes.getByText('New 30', { exact: true })).toBeVisible();
    expect(state.financialReads).toBe(1);
    await financial.getByText('Calendar-day recognition preview', { exact: true }).click();
    await financial.getByLabel('Recognition month').fill('2026-11');
    await financial.getByRole('button', { name: 'Preview calendar-day recognition' }).click();
    await expect(financial.getByRole('status')).toContainText('\u20b910,800.00');
    expect(state.financialReads).toBe(2);
    expect(state.writes).toHaveLength(0);
    expect(await details.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(view).toBeFocused();
});

test('register distinguishes an unavailable API from a successful empty response', async ({ page }) => {
    const state = await useSubscriptionResponses(page);
    state.unavailable = true;
    state.items = [];
    await page.goto(registerUrl);
    await expect(page.getByRole('alert')).toHaveText('The subscription register is temporarily unavailable.');
    await expect(page.getByText('No subscriptions found.', { exact: true })).toHaveCount(0);

    state.unavailable = false;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText('No subscriptions found.', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('table', { name: 'Subscription register' }).locator('tbody tr')).toHaveCount(0);
});

test('register requests bounded SQL pages and rejects a superseded search response', async ({ page }) => {
    await useSubscriptionResponses(page);
    const history = [];
    const rows = Array.from({ length: 17 }, (_, index) => ({
        ...subscriptions[1], id: index + 10, subscriptionName: 'Paged record ' + String(index + 1).padStart(2, '0'),
    }));
    let release;
    let finish;
    const hold = new Promise(resolve => { release = resolve; });
    const finished = new Promise(resolve => { finish = resolve; });
    await page.route(url => url.pathname === '/api/v1/subscriptions', async route => {
        const query = Object.fromEntries(new URL(route.request().url()).searchParams);
        history.push(query);
        const selected = query.q === 'slow result' ? [rows[0]] : query.q ? [rows.at(-1)] : rows;
        const items = query.direction === 'desc' ? selected.toReversed() : selected;
        const pageSize = Number(query.pageSize);
        const pageNumber = Number(query.page);
        const offset = (pageNumber - 1) * pageSize;
        const respond = () => route.fulfill({ json: { items: items.slice(offset, offset + pageSize),
            pagination: { page: pageNumber, pageSize, total: selected.length, totalPages: Math.ceil(selected.length / pageSize) },
            actions: { create: true } } });
        if (query.q !== 'slow result') return respond();
        await hold;
        // The HTTP client can abort before Playwright releases the deliberately delayed response.
        try { await respond(); } catch {} finally { finish(); }
    });

    try {
        await page.goto(registerUrl);
        const table = page.getByRole('table', { name: 'Subscription register' });
        await expect(table.locator('tbody tr')).toHaveCount(15);
        expect(history.at(-1)).toMatchObject({ page: '1', pageSize: '15', sort: 'subscriptionName', direction: 'asc' });
        await page.getByRole('button', { name: 'Page 2' }).click();
        await expect(table.locator('tbody tr')).toHaveCount(2);
        expect(history.at(-1).page).toBe('2');
        await page.getByRole('button', { name: 'Filter', exact: true }).click();
        await page.getByRole('combobox', { name: 'Sort by' }).selectOption('id:desc');
        await expect(table.locator('tbody tr').first()).toContainText('Paged record 17');
        expect(history.at(-1)).toMatchObject({ page: '1', sort: 'id', direction: 'desc' });
        const search = page.getByRole('searchbox', { name: 'Search subscriptions' });
        await search.fill('slow result');
        await search.press('Enter');
        await expect.poll(() => history.at(-1)?.q).toBe('slow result');
        await expect(table.locator('tbody tr')).toHaveCount(0);
        await search.fill('quick result');
        await search.press('Enter');
        await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('Active');
        await expect.poll(() => history.at(-1)).toMatchObject({ q: 'quick result', status: 'active', page: '1' });
        await expect(table.locator('tbody tr')).toHaveCount(1);
        await expect(table.locator('tbody tr')).toContainText('Paged record 17');
        release();
        await finished;
        await expect(table.locator('tbody tr')).toContainText('Paged record 17');
        await expect(table.getByText('Paged record 01', { exact: true })).toHaveCount(0);
    } finally {
        release();
    }
});

test('saved source entries are expandable, searchable and available in subscription details', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 850 });
    const state = await useSubscriptionResponses(page);
    const sourceEntry = {
        sourceKey: 'SRC-039', identifier: 'first-account@example.test', billingCycle: '2 Year',
        twoYear: '21107.92', yearlyInrAmount: '286053', monthlyInrAmount: 0,
        yearlyUsdAmount: '2981', monthlyUsdAmount: '248.41',
        division: 'Source Division', department: 'Source Department', sourceHead: 'Source Head One', financeTerms: 'COS',
    };
    const secondEntry = {
        ...sourceEntry, sourceKey: 'SRC-040', identifier: 'second-account@example.test', billingCycle: '3 Year',
        twoYear: null, threeYear: '10319.10', yearlyUsdAmount: null, monthlyUsdAmount: null,
        division: 'Second Source Division', department: 'Second Source Department', sourceHead: 'Source Head Two',
    };
    state.items = [
        ...state.items.slice(1),
        ...Array.from({ length: 13 }, (_, index) => ({
            ...subscriptions[2], id: 10 + index, subscriptionName: 'Additional subscription ' + index,
        })),
        { ...subscriptions[0], ownerName: null, purchasedSeats: null, allocatedSeats: null, availableSeats: null,
            sourceCost: null, sourceEntries: [sourceEntry, secondEntry] },
    ];
    await page.goto(registerUrl);
    const table = page.getByRole('table', { name: 'Subscription register' });
    await page.getByRole('button', { name: 'Page 2' }).click();
    const toggle = table.getByRole('button', { name: 'Source entries (2) for Test Division Draft', exact: true });
    await expect(table.getByRole('cell', { name: 'See source entries', exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const accounts = table.getByRole('table', { name: 'Source entries (2)', exact: true });
    await expect(accounts.getByRole('columnheader')).toHaveText([
        'Domain ID or email', 'Billing cycle', 'Original INR', 'Original USD', 'Division', 'Department', 'Source Head', 'Finance Terms',
    ]);
    const entry = accounts.getByRole('row').filter({ hasText: sourceEntry.identifier });
    for (const value of [sourceEntry.identifier, '2 years', '\u20b921,107.92 / 2 years',
        '\u20b92,86,053.00 / year', '\u20b90.00 / month', '$2,981.00 / year', '$248.41 / month',
        sourceEntry.division, sourceEntry.department, sourceEntry.sourceHead, sourceEntry.financeTerms]) {
        await expect(entry.getByText(value, { exact: true })).toBeVisible();
    }
    const threeYearEntry = accounts.getByRole('row').filter({ hasText: secondEntry.identifier });
    await expect(threeYearEntry.getByRole('cell', { name: '3 years', exact: true })).toBeVisible();
    await expect(threeYearEntry.getByText('\u20b910,319.10 / 3 years', { exact: true })).toBeVisible();
    await expect(threeYearEntry.getByRole('cell', { name: '\u2014', exact: true })).toBeVisible();
    await expect(accounts.getByRole('row')).toHaveCount(3);
    await expect(threeYearEntry.getByRole('cell', { name: secondEntry.division, exact: true })).toBeVisible();
    await expect(threeYearEntry.getByRole('cell', { name: secondEntry.department, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Columns', exact: true }).click();
    const columnOptions = page.getByRole('group', { name: 'Show more columns' });
    for (const column of optionalColumns) await columnOptions.getByRole('checkbox', { name: column, exact: true }).check();
    await expect(accounts.getByRole('columnheader').filter({ hasText: /^(Subscription ID|Plan|Subscription Owner|Purchased Seats|Allocated Seats|Available Seats)$/ }))
        .toHaveText(optionalColumns);
    for (const sourceRow of [entry, threeYearEntry]) {
        await expect(sourceRow.getByRole('cell')).toHaveCount(14);
        await expect(sourceRow.locator('td:nth-last-child(-n+6)'))
            .toHaveText(['1', 'Operations', 'Not set', 'Not set', 'Not set', 'Not set']);
    }
    const registerScroll = page.getByRole('region', { name: 'Subscription register', description: 'Scroll to see more columns' });
    expect(await registerScroll.evaluate(element => {
        element.scrollLeft = element.scrollWidth;
        const scrolled = element.scrollLeft > 0;
        element.scrollLeft = 0;
        return scrolled;
    })).toBe(true);
    for (const column of optionalColumns) await columnOptions.getByRole('checkbox', { name: column, exact: true }).uncheck();
    await page.keyboard.press('Escape');
    await expect(accounts.getByRole('columnheader')).toHaveCount(8);
    for (const sourceRow of [entry, threeYearEntry]) await expect(sourceRow.getByRole('cell')).toHaveCount(8);
    await expect(page.getByRole('status')).toHaveText('Showing 16\u201316 of 16');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await toggle.click();
    await expect(accounts).toHaveCount(0);

    const search = page.getByRole('searchbox', { name: 'Search subscriptions' });
    await search.fill(secondEntry.identifier.toUpperCase());
    await search.press('Enter');
    const matching = table.getByRole('table', { name: 'Source entries (1)', exact: true });
    await expect(matching.getByText(secondEntry.identifier, { exact: true })).toBeVisible();
    await expect(matching.getByText(sourceEntry.identifier, { exact: true })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Pagination' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    const status = page.getByRole('combobox', { name: 'Status' });
    await status.selectOption('Active');
    await expect(page.getByText('No records match your search or filters.', { exact: true })).toBeVisible();
    await status.selectOption('Draft');
    await expect(matching.getByText(secondEntry.identifier, { exact: true })).toBeVisible();

    await table.getByRole('button', { name: 'View Test Division Draft' }).click();
    const details = page.getByRole('dialog', { name: 'Test Division Draft' });
    const source = details.locator('summary', { hasText: /^Source entries \(2\)$/u });
    const detailRows = details.getByRole('table', { name: 'Source entries (2)', exact: true });
    await expect(source.locator('..')).toHaveJSProperty('open', false);
    await expect(detailRows).toBeHidden();
    await source.click();
    await expect(detailRows.getByRole('row')).toHaveCount(3);
    await expect(detailRows).toHaveAccessibleDescription('Unverified source amounts. INR and USD are shown as recorded.');
    await expect(detailRows.getByText(sourceEntry.identifier, { exact: true })).toBeVisible();
    await expect(detailRows.getByText('\u20b921,107.92 / 2 years', { exact: true })).toBeVisible();
    await expect(detailRows.getByText('\u20b910,319.10 / 3 years', { exact: true })).toBeVisible();
    const scroll = details.getByRole('region', { name: 'Source entry columns' });
    expect(await scroll.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    await details.getByRole('button', { name: 'Close', exact: true }).click();
    const darkMode = page.getByRole('button', { name: 'Dark mode', exact: true });
    await darkMode.click();
    await expect(darkMode).toHaveAttribute('aria-pressed', 'true');
    await expect(matching.getByText(secondEntry.identifier, { exact: true })).toBeVisible();

    await page.reload();
    await expect(darkMode).toHaveAttribute('aria-pressed', 'true');
    await search.fill(sourceEntry.sourceKey);
    await search.press('Enter');
    await expect(matching.getByText(sourceEntry.identifier, { exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(0);
});

test('authorized Add and Edit save drafts, keep failed inputs, and reload updated API rows', async ({ page }) => {
    const state = await useSubscriptionResponses(page);
    await page.goto(registerUrl);
    const table = page.getByRole('table', { name: 'Subscription register' });
    await page.getByRole('button', { name: 'Add Subscription' }).click();
    const add = page.getByRole('dialog', { name: 'Add Subscription' });
    const vendor = add.getByRole('combobox', { name: 'Vendor', exact: true });
    const product = add.getByRole('combobox', { name: 'Product', exact: true });
    const name = add.getByLabel('Subscription name');
    const save = add.getByRole('button', { name: 'Save as Draft' });
    await expect(product).toBeDisabled();
    await expect(add.getByRole('searchbox')).toHaveCount(0);
    for (const section of ['Subscription configuration', 'Financial details', 'Additional details']) {
        await expect(add.locator('details', { hasText: section })).not.toHaveAttribute('open');
    }
    await expect(add.getByLabel('Plan name')).toBeHidden();
    await expect(add.getByLabel('Purchase order number')).toBeHidden();
    await expect(add.getByLabel('Subscription description')).toBeHidden();
    await expect(add.getByRole('combobox', { name: 'Subscription owner', exact: true })).toBeVisible();
    await expect(add.getByRole('combobox', { name: 'Responsible IT manager', exact: true })).toBeVisible();
    await expect(add.getByRole('combobox', { name: 'Billing cycle', exact: true })).toBeVisible();
    await expect(add.getByRole('combobox', { name: 'Currency', exact: true })).toBeVisible();
    await expect(add.getByLabel('Monthly amount', { exact: true })).toBeVisible();
    await expect(add.getByLabel('Equivalent currency')).toBeHidden();
    await name.fill('Test Saved Draft');
    await chooseOption(add, 'Vendor', 'Test Services Vendor');
    await product.click();
    const productOptions = add.getByRole('listbox', { name: 'Product', exact: true });
    await expect(productOptions.getByRole('option', { name: 'Test Workflow Tool', exact: true })).toBeVisible();
    await expect(productOptions.getByRole('option', { name: 'Domain Registration', exact: true })).toHaveCount(0);
    await productOptions.getByRole('option', { name: 'Test Workflow Tool', exact: true }).click();
    await expect(product).toHaveValue('Test Workflow Tool');
    expect(state.catalogReads).toBeGreaterThan(0);
    await chooseOption(add, 'Vendor', 'Test Equipment Vendor');
    await expect(product).toHaveValue('');
    await product.click();
    await expect(productOptions.getByRole('option', { name: 'Test Laptop Rental', exact: true })).toBeVisible();
    await expect(productOptions.getByRole('option', { name: 'Test Workflow Tool' })).toHaveCount(0);
    await productOptions.getByRole('option', { name: 'Test Laptop Rental', exact: true }).click();
    await expect(add.getByRole('combobox', { name: 'Billing cycle' })).toHaveValue('monthly');
    for (const section of ['Subscription configuration', 'Financial details', 'Additional details']) {
        await add.getByText(section, { exact: true }).click();
    }
    await add.getByLabel('Subscription description').fill('Internal workflow access');
    await add.getByLabel('Subscription reference ID').fill('TEST-CONTRACT-100');
    await add.getByLabel('External vendor account ID').fill('vendor-100');
    const owner = add.getByRole('combobox', { name: 'Subscription owner', exact: true });
    await chooseOption(add, 'Subscription owner', 'Contract Owner');
    await expect(owner).toHaveValue('Contract Owner');
    await owner.click();
    const ownerOptions = add.getByRole('listbox', { name: 'Subscription owner', exact: true });
    await expect(ownerOptions.getByRole('option')).toHaveCount(26);
    await expect(ownerOptions.getByRole('option').first()).toHaveText('None');
    await add.getByRole('button', { name: 'Show more choices' }).click();
    await expect(ownerOptions.getByRole('option', { name: 'Fixture Owner 26' })).toBeAttached();
    await expect(ownerOptions.getByRole('option')).toHaveCount(51);
    await ownerOptions.evaluate(list => { list.scrollTop = list.scrollHeight; });
    await expect(ownerOptions.getByRole('option')).toHaveCount(62);
    const ownerNames = await ownerOptions.getByRole('option').allTextContents();
    expect(new Set(ownerNames).size).toBe(ownerNames.length);
    await expect(ownerOptions.getByRole('option', { name: 'Fixture Owner 60', exact: true })).toBeAttached();
    await expect(add.getByRole('button', { name: 'Show more choices' })).toHaveCount(0);
    await owner.fill('no search match');
    await expect(add.getByText('No matching choices.', { exact: true })).toBeVisible();
    await owner.press('Escape');
    await expect(owner).toHaveValue('Contract Owner');
    await chooseOption(add, 'Responsible IT manager', 'Test Manager');
    await add.getByLabel('Plan name').fill('Standard');
    await add.getByLabel('Subscription start date').fill('2026-11-30');
    await add.getByLabel('Billing start date').fill('2026-12-01');
    await add.getByLabel('Subscription end date').fill('2027-12-01');
    await add.getByLabel('Renewal date').fill('2027-11-30');
    await add.getByLabel('Auto renewal').selectOption('true');
    await add.getByLabel('Renewal notice period (days)').fill('0');
    await add.getByLabel('Maximum allowed users').fill('15');
    await add.getByLabel('Purchase order number').fill('TEST-PO-100');
    await add.getByLabel('Vendor portal URL').fill('https://supplier.example.test/account');
    await add.getByLabel('Internal notes').fill('Review the seat allowance.');
    await add.getByRole('combobox', { name: 'Organizational scope' }).selectOption({ label: 'Department' });
    const buh = add.getByRole('combobox', { name: 'BUH', exact: true });
    const division = add.getByRole('combobox', { name: 'Division', exact: true });
    const department = add.getByRole('combobox', { name: 'Department', exact: true });
    await expect(division).toBeDisabled();
    await expect(department).toBeDisabled();
    await buh.selectOption('51');
    await division.selectOption({ label: 'Test Managed Division' });
    await department.selectOption({ label: 'Test Department' });
    await expect(save).toBeEnabled();
    state.departmentReadFailure = '52';
    await buh.selectOption('52');
    await expect(division).toHaveValue('');
    await expect(department).toHaveValue('');
    await expect(save).toBeDisabled();
    await division.selectOption({ label: 'Test Alternate Division' });
    await expect(division.getByRole('option', { name: 'Test Managed Division' })).toHaveCount(0);
    await expect(add.getByRole('alert')).toContainText('The department directory is unavailable.');
    await expect(save).toBeDisabled();
    state.departmentReadFailure = undefined;
    await add.getByRole('button', { name: 'Retry' }).click();
    await department.selectOption({ label: 'Test Alternate Department' });
    await expect(department.getByRole('option', { name: 'Test Department', exact: true })).toHaveCount(0);
    const currency = add.getByRole('combobox', { name: 'Currency', exact: true });
    await expect(currency.locator('option')).toHaveText(['Not set', 'INR', 'USD', 'Other…']);
    await currency.selectOption('other');
    await add.getByLabel('Other currency code').fill('nzd');
    await expect(add.getByLabel('Other currency code')).toHaveValue('NZD');
    await currency.selectOption('INR');
    await expect(add.getByLabel('Other currency code')).toHaveCount(0);
    await add.getByLabel('Monthly amount', { exact: true }).fill('849.50');
    await add.getByLabel('Equivalent currency').fill('USD');
    await add.getByLabel('Equivalent amount').fill('10.50');
    state.saveFailure = true;
    await save.click();
    await expect(add.getByRole('alert')).toHaveText('This draft already exists. Choose a different name.');
    await expect(name).toHaveValue('Test Saved Draft');
    await expect(table.getByRole('cell', { name: 'Test Saved Draft', exact: true })).toHaveCount(0);
    state.saveFailure = false;
    await save.click();
    await expect(add).toBeHidden();
    await expect(page.getByText('Subscription draft saved.', { exact: true })).toBeVisible();
    expect(state.writes.at(-1)).toEqual({ method: 'POST', draft: {
        subscriptionName: 'Test Saved Draft', vendorId: 22, productId: 32, billingCycle: 'monthly',
        description: 'Internal workflow access', subscriptionReferenceId: 'TEST-CONTRACT-100',
        externalVendorAccountId: 'vendor-100', ownerEmployeeId: 81, responsibleManagerUserId: 91, planName: 'Standard',
        startDate: '2026-11-30', billingStartDate: '2026-12-01', endDate: '2027-12-01', renewalDate: '2027-11-30',
        autoRenewal: true, renewalNoticeDays: 0, maximumAllowedUsers: 15, purchaseOrderNumber: 'TEST-PO-100',
        vendorPortalUrl: 'https://supplier.example.test/account', internalNotes: 'Review the seat allowance.',
        scopeType: 'department', scopeId: 63, sourceCost: {
            currency: 'INR', monthlyAmount: '849.50', equivalentCurrency: 'USD', equivalentAmount: '10.50',
        },
    } });
    const savedRow = table.getByRole('row').filter({ hasText: 'Test Saved Draft' });
    await expect(savedRow.getByText('Test Equipment Vendor')).toBeVisible();
    await expect(savedRow.getByText('Test Alternate Head', { exact: false })).toBeVisible();
    await expect(savedRow.getByText('Test Alternate Division', { exact: true })).toBeVisible();
    await expect(savedRow.getByText('Test Alternate Department', { exact: true })).toBeVisible();
    await expect(savedRow.getByText('\u20b9849.50 / month ($10.50 / month equivalent) \u00b7 Unverified source')).toBeVisible();
    await savedRow.getByRole('button', { name: 'Edit Test Saved Draft' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Subscription' });
    await expect(edit.getByRole('combobox', { name: 'Vendor', exact: true })).toHaveValue('Test Equipment Vendor');
    await expect(edit.getByRole('combobox', { name: 'Product', exact: true })).toHaveValue('Test Laptop Rental');
    await expect(edit.getByRole('combobox', { name: 'BUH', exact: true })).toHaveValue('52');
    await expect(edit.getByRole('combobox', { name: 'Division', exact: true })).toHaveValue('43');
    await expect(edit.getByRole('combobox', { name: 'Department', exact: true })).toHaveValue('63');
    await expect(edit.getByLabel('Subscription description')).toHaveValue('Internal workflow access');
    await expect(edit.getByRole('combobox', { name: 'Responsible IT manager', exact: true })).toHaveValue('Test Manager');
    for (const section of ['Subscription configuration', 'Financial details']) {
        await edit.getByText(section, { exact: true }).click();
    }
    await expect(edit.getByLabel('Purchase order number')).toHaveValue('TEST-PO-100');
    await expect(edit.getByLabel('Renewal notice period (days)')).toHaveValue('0');
    await expect(edit.getByRole('combobox', { name: 'Currency', exact: true })).toHaveValue('INR');
    await expect(edit.getByLabel('Monthly amount', { exact: true })).toHaveValue('849.50');
    await expect(edit.getByLabel('Monthly amount', { exact: true })).toHaveAccessibleDescription('\u20b9849.50 / month');
    await expect(edit.getByLabel('Equivalent amount', { exact: true })).toHaveValue('10.50');
    await expect(edit.getByLabel('Equivalent amount', { exact: true })).toHaveAccessibleDescription('$10.50');
    await edit.getByLabel('Monthly amount', { exact: true }).fill('0');
    await expect(edit.getByLabel('Monthly amount', { exact: true })).toHaveAccessibleDescription('\u20b90.00 / month');
    await edit.getByLabel('Monthly amount', { exact: true }).fill('849.50');
    await edit.getByLabel('Subscription name').fill('Test Renamed Draft');
    await edit.getByRole('button', { name: 'Save as Draft' }).click();
    await expect(edit).toBeHidden();
    expect(state.writes.at(-1)).toMatchObject({ method: 'PATCH', draft: { subscriptionName: 'Test Renamed Draft', revision: 'test-revision' } });
    await page.reload();
    await expect(table.getByRole('cell', { name: 'Test Renamed Draft', exact: true })).toBeVisible();
    await expect(savedRow).toHaveCount(0);
    await page.getByRole('button', { name: 'View Test Renamed Draft' }).click();
    const details = page.getByRole('dialog', { name: 'Test Renamed Draft' });
    await expect(details.getByText('Test Manager', { exact: true })).toBeVisible();
    await expect(details.getByText('TEST-PO-100')).toBeHidden();
    await details.getByText('Additional Details', { exact: true }).click();
    await expect(details.getByText('TEST-PO-100')).toBeVisible();
    await details.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByLabel('Plan', { exact: true }).fill('Standard');
    await page.getByRole('combobox', { name: 'Department', exact: true }).selectOption('63');
    await page.getByLabel('Minimum cost').fill('10.00');
    await page.getByLabel('Cost currency').fill('USD');
    const filtered = page.waitForRequest(request => new URL(request.url()).searchParams.get('planName') === 'Standard');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    const params = new URL((await filtered).url()).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ departmentId: '63', minCost: '10.00', costCurrency: 'USD', page: '1' });
    state.canEdit = false;
    await page.reload();
    await expect(page.getByRole('button', { name: 'Add Subscription' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit Test Renamed Draft' })).toHaveCount(0);
    const view = page.getByRole('button', { name: 'View Test Renamed Draft' });
    await expect(view).toBeEnabled();
    await view.click();
    await expect(details.getByText('Additional Details', { exact: true })).toBeVisible();
    await expect(details.getByRole('button', { name: 'Edit Draft', exact: true })).toHaveCount(0);
});

test('cost center choices follow the department and preserve an existing inactive assignment', async ({ page }) => {
    const state = await useSubscriptionResponses(page);
    await page.goto(registerUrl);
    const table = page.getByRole('table', { name: 'Subscription register' });
    await page.getByRole('button', { name: 'Add Subscription' }).click();
    const add = page.getByRole('dialog', { name: 'Add Subscription' });
    await add.getByLabel('Subscription name').fill('Test Cost Center Draft');
    await chooseOption(add, 'Vendor', 'Test Services Vendor');
    await chooseOption(add, 'Product', 'Test Workflow Tool');
    await add.getByText('Additional details', { exact: true }).click();
    const center = add.getByRole('combobox', { name: 'Cost Center', exact: true });
    await expect(center).toBeDisabled();
    await add.getByRole('combobox', { name: 'Organizational scope' }).selectOption('department');
    const buh = add.getByRole('combobox', { name: 'BUH', exact: true });
    const division = add.getByRole('combobox', { name: 'Division', exact: true });
    const department = add.getByRole('combobox', { name: 'Department', exact: true });
    await expect(buh.getByRole('option', { name: 'Retired BUH Head' })).toHaveCount(0);
    await buh.selectOption('51');
    await expect(division).toBeEnabled();
    await expect(division.getByRole('option', { name: 'Retired Division' })).toHaveCount(0);
    await division.selectOption('42');
    await expect(department).toBeEnabled();
    await expect(department.getByRole('option', { name: 'Retired Department' })).toHaveCount(0);
    await department.selectOption('62');
    const centerOptions = add.getByRole('listbox', { name: 'Cost Center', exact: true });
    await center.click();
    await expect(centerOptions.getByRole('option', { name: /First Test Center/ })).toBeVisible();
    await expect(centerOptions.getByRole('option', { name: /Second Test Center/ })).toHaveCount(0);
    await centerOptions.getByRole('option', { name: /First Test Center/ }).click();
    await buh.selectOption('52');
    await expect(center).toBeDisabled();
    await expect(center).toHaveValue('');
    await division.selectOption('43');
    await department.selectOption('63');
    await center.click();
    await expect(centerOptions.getByRole('option', { name: /Second Test Center/ })).toBeVisible();
    await expect(centerOptions.getByRole('option', { name: /First Test Center/ })).toHaveCount(0);
    await centerOptions.getByRole('option', { name: /Second Test Center/ }).click();
    await add.getByRole('button', { name: 'Save as Draft' }).click();
    await expect(add).toBeHidden();
    expect(state.writes.at(-1).draft).toMatchObject({ scopeId: 63, costCenterId: 202 });

    state.costCenters.find(row => row.id === 202).status = 'inactive';
    await page.reload();
    const row = table.getByRole('row').filter({ hasText: 'Test Cost Center Draft' });
    await row.getByRole('button', { name: 'View Test Cost Center Draft' }).click();
    const view = page.getByRole('dialog', { name: 'Test Cost Center Draft' });
    await expect(view.getByText(/TEST-202.*Second Test Center \(Inactive\)/)).toBeVisible();
    await view.getByRole('button', { name: 'Close', exact: true }).click();

    await row.getByRole('button', { name: 'Edit Test Cost Center Draft' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Subscription' });
    await edit.getByText('Additional details', { exact: true }).click();
    const savedCenter = edit.getByRole('combobox', { name: 'Cost Center', exact: true });
    await expect(savedCenter).toHaveValue(/Second Test Center \(Inactive\)/u);
    await edit.getByRole('button', { name: 'Save as Draft' }).click();
    await expect(edit).toBeHidden();
    expect(state.writes.at(-1).draft.costCenterId).toBe(202);

    state.buhs.find(item => item.id === 52).archived = true;
    state.divisions.find(item => item.id === 43).archived = true;
    state.departments.find(item => item.id === 63).archived = true;
    state.costCenters.find(item => item.id === 202).archived = true;
    await page.reload();
    await row.getByRole('button', { name: 'View Test Cost Center Draft' }).click();
    await expect(view.getByText(/Second Test Center \(Archived\)/u)).toBeVisible();
    await view.getByRole('button', { name: 'Close', exact: true }).click();

    await row.getByRole('button', { name: 'Edit Test Cost Center Draft' }).click();
    await edit.getByText('Additional details', { exact: true }).click();
    await expect(edit.getByRole('combobox', { name: 'BUH', exact: true })).toHaveValue('52');
    await expect(edit.getByRole('combobox', { name: 'Division', exact: true })).toHaveValue('43');
    await expect(edit.getByRole('combobox', { name: 'Department', exact: true })).toHaveValue('63');
    await expect(savedCenter).toHaveValue(/Second Test Center \(Archived\)/u);
    await expect(savedCenter).toBeDisabled();
    await edit.getByRole('button', { name: 'Save as Draft' }).click();
    await expect(edit).toBeHidden();
    expect(state.writes.at(-1).draft).toMatchObject({ scopeId: 63, costCenterId: 202 });

    await row.getByRole('button', { name: 'Edit Test Cost Center Draft' }).click();
    await edit.getByText('Additional details', { exact: true }).click();
    await expect(savedCenter).toHaveValue(/Second Test Center \(Archived\)/u);
    await edit.getByRole('combobox', { name: 'Organizational scope' }).selectOption('unassigned');
    await expect(savedCenter).toHaveValue('');
    await edit.getByRole('button', { name: 'Save as Draft' }).click();
    await expect(edit).toBeHidden();
    expect(state.writes.at(-1).draft).toMatchObject({ scopeType: 'unassigned', costCenterId: null });
});
