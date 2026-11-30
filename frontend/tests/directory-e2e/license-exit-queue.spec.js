import { expect, test } from '@playwright/test';
import { staffDashboardFixture, staffDashboardGrants } from '../staff-dashboard-fixture.js';

const employee = {
    employeeId: 7, employeeCode: 'FIX-007', employeeName: 'Exiting Fixture Employee',
    emailAddress: 'exit@example.test', buhName: 'Fixture BUH', divisionName: 'Fixture Division',
    departmentName: 'Fixture Department', exitDate: '2026-11-12',
};
const activeAllocations = [
    { id: 55, vendorName: 'Fixture Vendor A', productName: 'Fixture Product A', subscriptionName: 'Fixture Plan A',
        licenseTypeName: 'Named User', allocationDate: '2026-11-10', status: 'allocated' },
    { id: 56, vendorName: 'Fixture Vendor B', productName: 'Fixture Product B', subscriptionName: 'Fixture Plan B',
        licenseTypeName: 'Named User', allocationDate: '2026-11-11', status: 'allocated' },
    { id: 57, vendorName: 'Fixture Vendor C', productName: 'Fixture Product C', subscriptionName: 'Fixture Plan C',
        licenseTypeName: 'Named User', allocationDate: '2026-11-11', status: 'allocated' },
].map(item => ({ ...item, ...employee, pendingDeallocation: true,
    history: [{ id: 1, eventType: 'allocated', actorName: 'Fixture Operator', newStatus: 'allocated' }] }));

async function exitQueueFixture(page, { role = 'admin', canRevoke = true, pending = false, waitForFailure } = {}) {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const user = { id: '11', email: 'fixture.operator@example.test', displayName: 'Fixture Operator', role };
    let outstanding = activeAllocations.map(item => pending && item.id === 57 ? { ...item, status: 'pending' } : item);
    const requests = { list: [], writes: [] };
    let fail = Boolean(waitForFailure);

    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'exit-queue-csrf' } });
        if (path === '/dashboards/' + slug) return route.fulfill({ json: { user, role, capabilities: staffDashboardGrants[user.role] } });
        if (path === '/dashboards/' + slug + '/overview') return route.fulfill({ json: staffDashboardFixture() });
        if (path === '/notifications') {
            return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
                configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
                pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        }
        if (path === '/licenses/exit-queue') {
            expect(request.method()).toBe('GET');
            const q = url.searchParams.get('q') ?? '';
            const status = url.searchParams.get('status') ?? '';
            requests.list.push({ q, status });
            if (fail) {
                await waitForFailure;
                return route.fulfill({ status: 503, json: { error: { message: 'The Exit Queue is unavailable.' } } });
            }
            const matchesEmployee = [employee.employeeName, employee.employeeCode, employee.emailAddress]
                .some(value => value.toLowerCase().includes(q.toLowerCase()));
            const allocations = outstanding.filter(item => matchesEmployee && (!status || item.status === status));
            const items = allocations.length ? [{ ...employee, allocations, outstandingCount: allocations.length,
                totalOutstandingCount: outstanding.length }] : [];
            const pendingReservations = outstanding.filter(item => item.status === 'pending').length;
            return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 15, actions: { revoke: canRevoke },
                summary: { employeesAwaitingDeallocation: outstanding.length ? 1 : 0,
                    outstandingLicenses: outstanding.length, assignedLicenses: outstanding.length - pendingReservations,
                    pendingReservations } } });
        }
        const allocation = /^\/licenses\/allocations\/(\d+)(\/revoke)?$/.exec(path);
        if (allocation && request.method() === 'GET') {
            return route.fulfill({ json: { item: outstanding.find(item => String(item.id) === allocation[1]) } });
        }
        expect(request.method()).toBe('POST');
        expect(request.headers()['x-csrf-token']).toBe('exit-queue-csrf');
        expect(canRevoke).toBe(true);
        requests.writes.push({ path, body: request.postDataJSON() });
        if (allocation?.[2]) {
            const item = outstanding.find(row => String(row.id) === allocation[1]);
            outstanding = outstanding.filter(row => row !== item);
            return route.fulfill({ json: { item: { ...item, status: 'revoked', pendingDeallocation: false } } });
        }
        expect(path).toBe('/licenses/exit-queue/7/revoke-all');
        const reclaimedCount = outstanding.length;
        outstanding = [];
        return route.fulfill({ json: { reclaimedCount } });
    });

    const home = '/dashboard/' + slug;
    return { home, url: home + '/licenses/exit-queue', requests, recover() { fail = false; } };
}

async function expectSummary(page, values) {
    for (const [label, value] of [
        ['Employees Awaiting Deallocation', values.employees],
        ['Outstanding Licenses', values.outstanding],
        ['Assigned Licenses', values.assigned],
        ['Pending Reservations', values.pending],
    ]) {
        const card = page.getByLabel('Exit Queue summary').getByText(label, { exact: true })
            .locator('xpath=ancestor-or-self::dt/following-sibling::dd[1]');
        await expect(card).toHaveText(String(value));
    }
}

test('Admin reviews and reclaims three outstanding assignments individually and in bulk', async ({ page }) => {
    const fixture = await exitQueueFixture(page);
    await page.goto(fixture.home);
    const navigation = page.getByRole('navigation', { name: 'Admin navigation' });
    await navigation.getByRole('button', { name: 'Licenses', exact: true }).click();
    await navigation.getByRole('link', { name: 'Exit Queue', exact: true }).click();
    await expect(page).toHaveURL(fixture.url);
    const queue = page.getByRole('region', { name: 'License exit queue' });
    const table = queue.getByRole('table', { name: 'License exit queue' });
    await expect(table.getByRole('columnheader')).toHaveText(['Employee Code', 'Employee Name', 'Official Email',
        'BUH', 'Division', 'Department', 'Exit Date', 'Outstanding Licenses', 'Actions']);
    const row = table.getByRole('row').filter({ hasText: employee.employeeName });
    for (const value of [employee.employeeCode, employee.employeeName, employee.emailAddress, employee.buhName,
        employee.divisionName, employee.departmentName, employee.exitDate, '3']) {
        await expect(row.getByRole('cell', { name: value, exact: true })).toBeVisible();
    }
    await expectSummary(page, { employees: 1, outstanding: 3, assigned: 3, pending: 0 });

    const search = queue.getByRole('searchbox', { name: 'Search exited employees' });
    await search.fill('unknown');
    await search.press('Enter');
    await expect(queue.getByText('No exited employees match these filters.')).toBeVisible();
    await expectSummary(page, { employees: 1, outstanding: 3, assigned: 3, pending: 0 });
    await search.fill(employee.employeeCode);
    await search.press('Enter');
    await expect(row).toBeVisible();
    expect(fixture.requests.list).toContainEqual({ q: employee.employeeCode, status: '' });

    const open = row.getByRole('button', { name: 'View outstanding licenses for ' + employee.employeeName });
    await open.click();
    const details = page.getByRole('dialog', { name: 'Outstanding licenses for ' + employee.employeeName });
    for (const value of ['Fixture Vendor A', 'Fixture Product A', 'Fixture Plan A', 'Named User', '55', '2026-11-10', 'Allocated']) {
        await expect(details.getByText(value, { exact: true }).first()).toBeVisible();
    }
    await details.getByRole('button', { name: 'View allocation 55' }).click();
    const history = page.getByRole('dialog', { name: 'License allocation details' });
    await expect(history.getByRole('region', { name: 'Allocation history' }).getByText('Fixture Operator')).toBeVisible();
    await history.getByRole('button', { name: 'Close', exact: true }).click();
    if (!await details.isVisible()) await open.click();
    await details.getByRole('button', { name: 'Revoke allocation 55' }).click();

    const single = page.getByRole('dialog', { name: 'Revoke License' });
    await single.getByRole('button', { name: 'Revoke License', exact: true }).click();
    await expect(single.getByRole('alert')).toContainText('Enter a reason');
    expect(fixture.requests.writes).toHaveLength(0);
    const revocationDate = '2026-11-12';
    await single.getByLabel('Revocation date').fill(revocationDate);
    await single.getByLabel('Reason').fill('Confirmed individual reclamation');
    await single.getByRole('button', { name: 'Revoke License', exact: true }).click();
    await expectSummary(page, { employees: 1, outstanding: 2, assigned: 2, pending: 0 });

    await queue.getByRole('button', { name: 'Clear search and filters' }).click();
    await row.getByRole('button', { name: 'Revoke all licenses for ' + employee.employeeName }).click();
    const bulk = page.getByRole('dialog', { name: 'Revoke All Licenses' });
    await expect(bulk.getByText('All outstanding licenses').locator('xpath=following-sibling::dd')).toHaveText('2');
    await bulk.getByLabel('Revocation date').fill(revocationDate);
    await bulk.getByLabel('Reason').fill('Confirmed bulk reclamation');
    await bulk.getByRole('button', { name: 'Revoke All', exact: true }).click();
    await expect(queue.getByText('2 licenses reclaimed.')).toBeVisible();
    await expect(queue.getByText('No licenses await reclamation.', { exact: true })).toBeVisible();
    await expect(row).toHaveCount(0);
    await expectSummary(page, { employees: 0, outstanding: 0, assigned: 0, pending: 0 });
    expect(fixture.requests.writes).toEqual([
        { path: '/licenses/allocations/55/revoke', body: { reason: 'Confirmed individual reclamation', revocationDate } },
        { path: '/licenses/exit-queue/7/revoke-all', body: { reason: 'Confirmed bulk reclamation', revocationDate } },
    ]);
});

test('Manager without revoke permission can retry and filter pending reservations while seeing queue-wide counts', async ({ page }) => {
    let releaseFailure;
    const waitForFailure = new Promise(resolve => { releaseFailure = resolve; });
    const fixture = await exitQueueFixture(page, { role: 'it_manager', canRevoke: false, pending: true, waitForFailure });
    await page.setViewportSize({ width: 425, height: 890 });
    await page.goto(fixture.url);
    const queue = page.getByRole('region', { name: 'License exit queue' });
    await expect(queue.getByText(/Loading the Exit Queue/)).toBeVisible();
    releaseFailure();
    await expect(queue.getByRole('alert')).toContainText('The Exit Queue is unavailable.');
    fixture.recover();
    await queue.getByRole('button', { name: 'Retry', exact: true }).click();
    await expectSummary(page, { employees: 1, outstanding: 3, assigned: 2, pending: 1 });

    await queue.getByLabel('Assignment status').selectOption('pending');
    await expect(queue.getByRole('columnheader', { name: 'Matching Licenses' })).toBeVisible();
    const open = queue.getByRole('button', { name: 'View outstanding licenses for ' + employee.employeeName });
    await open.click();
    const details = page.getByRole('dialog', { name: 'Outstanding licenses for ' + employee.employeeName });
    await expect(details.getByText('Showing 1 of 3 outstanding licenses.')).toBeVisible();
    await expect(details.getByRole('button', { name: 'View allocation 57' })).toBeVisible();
    await expect(details.getByRole('button', { name: 'View allocation 55' })).toHaveCount(0);
    await expect(details.getByRole('button', { name: 'Revoke allocation 57' })).toHaveCount(0);
    await details.getByRole('button', { name: 'Close outstanding licenses' }).click();
    await expect(queue.getByRole('button', { name: /Revoke all licenses/ })).toHaveCount(0);
    await expectSummary(page, { employees: 1, outstanding: 3, assigned: 2, pending: 1 });
    expect(fixture.requests.list).toContainEqual({ q: '', status: 'pending' });
    expect(fixture.requests.writes).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
