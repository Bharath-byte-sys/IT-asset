import { expect, test } from '@playwright/test';
import { staffDashboardFixture } from '../staff-dashboard-fixture.js';

const engineering = { id: 11, departmentName: 'Engineering', divisionId: 21, divisionName: 'Technology',
    buhId: 31, buhName: 'Business Services' };
const it = { ...engineering, id: 12, departmentName: 'IT' };
const operations = { ...engineering, id: 13, departmentName: 'Operations' };
const subscriptions = [
    { id: 41, subscriptionName: 'Fixture Fixed Subscription', pricingModel: 'fixed', departmentId: 11, status: 'active', isDemo: false },
    { id: 42, subscriptionName: 'Fixture Seat Subscription', pricingModel: 'per_seat', departmentId: 11, status: 'active', isDemo: false },
    { id: 43, subscriptionName: 'Fixture Demo Subscription', pricingModel: 'per_seat', departmentId: 11, status: 'active', isDemo: true },
];
const amount = (department, amount, bucket = 'allocated') => ({
    bucket, method: 'seat_based', departmentId: department?.id, departmentName: department?.departmentName,
    divisionId: department?.divisionId, divisionName: department?.divisionName, buhId: department?.buhId,
    buhName: department?.buhName, currency: 'INR', amount, financialPeriodId: 92, costCenterId: null,
});

async function allocationFixture(page, { role = 'admin', deny = false } = {}) {
    const slug = { admin: 'admin', it_manager: 'it-manager', business_user: 'business-user' }[role];
    const user = { id: 'fixture-user', email: 'fixture@example.test', displayName: 'Fixture Operator', role };
    const requests = { catalogReads: 0, writes: [], preview: [], ledger: [] };
    const rules = { 41: [{ id: 401, method: 'equal', effectiveFrom: '2026-09-01', effectiveTo: null,
        targets: [{ departmentId: 11, percentage: null, amount: null }] }] };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/dashboards/' + slug) return route.fulfill({ json: { user, role, capabilities: [] } });
        if (path === '/dashboards/' + slug + '/overview' && role !== 'business_user') {
            return route.fulfill({ json: staffDashboardFixture() });
        }
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'cost-allocation-csrf' } });
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        if (path === '/cost-allocation/catalog') {
            requests.catalogReads++;
            if (deny) return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Access denied.' } } });
            return route.fulfill({ json: { subscriptions, departments: [engineering, it, operations],
                actions: { configure: role === 'admin', post: false, close: false } } });
        }
        const match = /^\/cost-allocation\/subscriptions\/(\d+)\/(rules|preview|ledger)$/.exec(path);
        expect(match).not.toBeNull();
        const id = Number(match[1]);
        const action = match[2];
        if (action === 'rules') {
            if (request.method() === 'GET') return route.fulfill({ json: { items: rules[id] ?? [] } });
            expect(request.method()).toBe('POST');
            expect(request.headers()['x-csrf-token']).toBe('cost-allocation-csrf');
            const payload = request.postDataJSON();
            requests.writes.push({ id, payload });
            const item = { id: 402, ...payload };
            rules[id] = [item, ...(rules[id] ?? []).map(rule => ({ ...rule, effectiveTo: '2026-10-31' }))];
            return route.fulfill({ status: 201, json: { item } });
        }
        expect(request.method()).toBe('GET');
        const month = url.searchParams.get('month');
        requests[action].push({ id, month });
        if (action === 'ledger') {
            return route.fulfill({ json: { subscriptionId: id, month, ...(role === 'admin' ? { status: 'unposted', items: [] }
                : { status: 'closed', approvalReference: 'FIXTURE-APPROVED-01', postedAt: '2026-12-02T12:00:00.000Z',
                    closedAt: '2026-12-03T12:00:00.000Z', items: [{ id: 500, ...amount(engineering, '3920.00') }] }) } });
        }
        expect(url.searchParams.get('recognitionMethod')).toBe('calendar_days');
        return route.fulfill({ json: {
            month, subscriptionId: id, postingStatus: 'approval_required',
            totals: [{ currency: 'INR', recognizedAmount: '10000.00', allocatedAmount: '8500.00',
                unusedAmount: '1000.00', pendingAmount: '500.00', unattributedAmount: '0.00', reconciled: true }],
            lines: [amount(engineering, '4000.00'), amount(it, '2500.00'), amount(operations, '2000.00'),
                amount(null, '1000.00', 'unused'), amount(null, '500.00', 'pending')],
            issues: [], financialPeriodIds: [92], rollups: {
                departments: [{ id: 11, name: 'Engineering', currency: 'INR', amount: '4000.00' }],
                divisions: [{ id: 21, name: 'Technology', currency: 'INR', amount: '8500.00' }],
                buhs: [{ id: 31, name: 'Business Services', currency: 'INR', amount: '8500.00' }],
            },
        } });
    });
    const home = '/dashboard/' + slug;
    return { requests, home, url: home + '/subscriptions/cost-allocation' };
}

for (const [role, navigationName] of [['admin', 'Admin navigation'], ['it_manager', 'IT Manager navigation']]) {
    test(role + ' can open Cost Allocation from the sidebar, refresh, and open its direct URL', async ({ page }) => {
        const fixture = await allocationFixture(page, { role });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(fixture.home);
        await expect(page.getByText('Total Active Vendors', { exact: true })).toBeVisible();
        const sidebar = page.getByRole('navigation', { name: navigationName });
        const link = sidebar.getByRole('link', { name: 'Cost Allocation', exact: true });
        await expect(link).toHaveAttribute('href', fixture.url);
        await link.click();

        async function verifyCostAllocation() {
            await expect(page).toHaveURL(fixture.url);
            await expect(page).toHaveTitle('Cost Allocation \u00b7 IT Asset Management System');
            await expect(link).toHaveAttribute('aria-current', 'page');
            await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem'))
                .toHaveText(['Dashboard', 'Subscriptions', 'Cost Allocation']);
            await expect(page.getByRole('heading', { name: 'Cost Allocation', level: 1 })).toBeVisible();
            await expect(page.getByRole('combobox', { name: 'Subscription', exact: true })).toBeEnabled();
            await expect(page.getByRole('heading', { name: 'Page not found' })).toHaveCount(0);
        }

        await verifyCostAllocation();
        await page.reload();
        await verifyCostAllocation();
        await page.goto(fixture.url);
        await verifyCostAllocation();
        expect(fixture.requests.catalogReads).toBeGreaterThanOrEqual(3);
        expect(errors).toEqual([]);
    });
}

test('business users cannot open the admin or manager Cost Allocation route', async ({ page }) => {
    const fixture = await allocationFixture(page, { role: 'business_user' });
    for (const slug of ['admin', 'it-manager']) {
        await page.goto('/dashboard/' + slug + '/subscriptions/cost-allocation');
        await expect(page).toHaveURL(fixture.home);
        await expect(page.getByRole('heading', { name: 'Business User Dashboard' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Cost Allocation', exact: true })).toHaveCount(0);
    }
    expect(fixture.requests.catalogReads).toBe(0);
});

test('admin versions a percentage rule and reads a reconciled preview without posting', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.setViewportSize({ width: 430, height: 850 });
    await page.goto(fixture.url);
    await expect(page.getByRole('heading', { name: 'Cost Allocation', exact: true })).toBeVisible();
    const subscription = page.getByRole('combobox', { name: 'Subscription', exact: true });
    await subscription.selectOption('41');
    const open = page.getByRole('button', { name: 'Add allocation rule' });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Add allocation rule' });
    const options = dialog.getByRole('option');
    await expect(options).toHaveText(['Select a method', 'Dedicated subscription', 'Fixed shared equal',
        'Fixed shared license-based', 'Fixed shared percentage', 'Fixed shared manual']);
    await dialog.getByLabel('Allocation method').selectOption('percentage');
    await dialog.getByLabel('Effective from').fill('2026-11-01');
    await dialog.getByRole('combobox', { name: 'Department 1', exact: true }).selectOption('11');
    await dialog.getByLabel('Percentage for department 1').fill('62.5000');
    await dialog.getByRole('button', { name: 'Add department' }).click();
    await expect(dialog.getByRole('combobox', { name: 'Department 2', exact: true }).getByRole('option', { name: /Engineering/ }))
        .toBeDisabled();
    await dialog.getByRole('combobox', { name: 'Department 2', exact: true }).selectOption('12');
    await dialog.getByLabel('Percentage for department 2').fill('37.5000');
    await dialog.getByRole('checkbox', { name: /End the previous open rule/ }).check();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await dialog.getByRole('button', { name: 'Save allocation rule' }).click();
    await expect(page.getByText('Allocation rule saved.')).toBeVisible();
    await expect(open).toBeFocused();
    await expect(page.getByRole('table', { name: 'Saved allocation rules' }).getByText('2026-10-31')).toBeVisible();
    expect(fixture.requests.writes).toEqual([{ id: 41, payload: {
        method: 'percentage', effectiveFrom: '2026-11-01', effectiveTo: null,
        targets: [{ departmentId: 11, percentage: '62.5000' }, { departmentId: 12, percentage: '37.5000' }],
        supersedeCurrent: true,
    } }]);
    expect(fixture.requests.preview).toHaveLength(0);
    await subscription.selectOption('42');
    await expect(page).toHaveURL(/\?subscriptionId=42$/);
    await expect(page.getByText('No saved allocation rules for this subscription.')).toBeVisible();
    await page.getByLabel('Allocation month').fill('2026-12');
    await page.getByRole('button', { name: 'Preview calculation' }).click();
    const preview = page.getByRole('region', { name: 'Monthly allocation preview' });
    const totals = preview.getByRole('region', { name: 'INR totals' });
    for (const [label, value] of [
        ['Monthly recognized cost', 'INR 10,000.00'], ['Allocated amount', 'INR 8,500.00'],
        ['Unallocated amount', 'INR 1,000.00'], ['Pending reservation amount', 'INR 500.00'],
        ['Reconciliation status', 'Reconciled'],
    ]) await expect(totals.getByText(label, { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(value);
    const breakdown = preview.getByRole('table', { name: 'Allocation breakdown' });
    await expect(breakdown.getByRole('row').filter({ hasText: 'Engineering' }).getByRole('cell')).toHaveText([
        'Engineering', 'Technology', 'Business Services', 'Shared per-seat', 'Allocated', 'INR 4,000.00',
    ]);
    const rollupLabel = 'Department, division and BUH totals';
    await preview.getByText(rollupLabel, { exact: true }).click();
    const rollups = preview.getByRole('table', { name: rollupLabel });
    await expect(rollups.getByRole('row').filter({ hasText: 'Business Services' }).getByRole('cell')).toHaveText([
        'BUH', 'Business Services', 'INR 8,500.00',
    ]);
    const ledger = page.getByRole('region', { name: 'Monthly ledger' });
    await expect(ledger.getByText('Unposted')).toBeVisible();
    await expect(ledger.getByText('No approved expenditure has been posted for 2026-12.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Post allocation|Close month/ })).toHaveCount(0);
    expect(fixture.requests.preview).toEqual([{ id: 42, month: '2026-12' }]);
    expect(fixture.requests.ledger).toEqual(fixture.requests.preview);
    expect(fixture.requests.writes).toHaveLength(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await subscription.selectOption('43');
    await expect(page).toHaveURL(/\?subscriptionId=43$/);
    await expect(open).toHaveCount(0);
    await page.getByRole('button', { name: 'Preview calculation' }).click();
    await expect(preview.getByText('Demo purchase', { exact: true })).toBeVisible();
});

test('admin configures a whole leap-month manual rule and sees per-seat methods on seated contracts', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.goto(fixture.url + '?subscriptionId=41');
    const add = page.getByRole('button', { name: 'Add allocation rule' });
    const dialog = page.getByRole('dialog', { name: 'Add allocation rule' });
    await add.click();
    await dialog.getByRole('combobox', { name: 'Allocation method' }).selectOption('manual');
    await dialog.getByLabel('Rule month').fill('2028-02');
    await dialog.getByRole('combobox', { name: 'Department 1', exact: true }).selectOption('13');
    await dialog.getByLabel('Manual amount for department 1').fill('10000.00');
    await dialog.getByRole('checkbox', { name: /End the previous open rule/ }).check();
    await dialog.getByRole('button', { name: 'Save allocation rule' }).click();
    await expect(page.getByText('Allocation rule saved.')).toBeVisible();
    expect(fixture.requests.writes[0]).toEqual({ id: 41, payload: {
        method: 'manual', effectiveFrom: '2028-02-01', effectiveTo: '2028-02-29',
        targets: [{ departmentId: 13, amount: '10000.00' }], supersedeCurrent: true,
    } });
    await page.getByRole('combobox', { name: 'Subscription', exact: true }).selectOption('42');
    await expect(page.getByText('No saved allocation rules for this subscription.')).toBeVisible();
    await add.click();
    await expect(dialog.getByRole('option')).toHaveText(['Select a method', 'Dedicated subscription', 'Shared per-seat']);
    await dialog.getByRole('combobox', { name: 'Allocation method' }).selectOption('seat_based');
    await expect(dialog.getByRole('group', { name: 'Target departments' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(add).toBeFocused();
});

test('manager can read the locked ledger while configuration stays unavailable', async ({ page }) => {
    const fixture = await allocationFixture(page, { role: 'it_manager' });
    await page.goto(fixture.url + '?subscriptionId=42');
    await page.getByLabel('Allocation month').fill('2026-11');
    await page.getByRole('button', { name: 'Preview calculation' }).click();
    const ledger = page.getByRole('region', { name: 'Monthly ledger' });
    await expect(ledger.getByText('Closed and locked')).toBeVisible();
    await expect(ledger.getByText('FIXTURE-APPROVED-01')).toBeVisible();
    await expect(ledger.getByText('2026-12-03')).toBeVisible();
    await expect(ledger.getByText('INR 3,920.00', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add allocation rule' })).toHaveCount(0);
    expect(fixture.requests.writes).toHaveLength(0);
});

test('manager without the required permission sees access denied', async ({ page }) => {
    const fixture = await allocationFixture(page, { role: 'it_manager', deny: true });
    await page.goto(fixture.url);
    await expect(page.getByRole('alert')).toContainText('You do not have permission to access cost allocation.');
    await expect(page.getByRole('combobox', { name: 'Subscription', exact: true })).toHaveCount(0);
    expect(fixture.requests.preview).toHaveLength(0);
    expect(fixture.requests.writes).toHaveLength(0);
});
