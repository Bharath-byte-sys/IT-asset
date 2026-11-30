import { staffDashboardGrants } from '../staff-dashboard-fixture.js';
import { expect, test } from '@playwright/test';

const type = { id: 1, name: 'Fixture Named Seat', status: 'active' };
const pools = Array.from({ length: 27 }, (_, index) => ({
    id: index + 1, subscriptionId: index + 51, subscriptionName: 'Fixture Subscription ' + (index + 51),
    vendorId: index < 25 ? 1 : 2, vendorName: index < 25 ? 'Fixture Vendor A' : 'Fixture Vendor B',
    productName: 'Fixture Product', licenseTypeId: type.id, licenseTypeName: type.name,
    poolStatus: 'active', subscriptionStatus: 'active', purchasedQuantity: 6, assignedQuantity: 2,
    pendingQuantity: 1, reservedQuantity: 3, availableQuantity: 3, utilizationPercentage: 50,
    eligibility: { code: 'eligible', message: 'Available for employee allocation.' },
}));
const summary = { activePools: 27, totalPurchased: 162, totalAssigned: 54, totalPending: 27, totalAllocated: 81,
    totalAvailable: 81, utilizationPercentage: 50, unallocatedPercentage: 50 };

for (const [role, slug] of [['admin', 'admin'], ['it_manager', 'it-manager']]) {
    test(slug + ' uses server License Pools pages and keeps portfolio totals across filters', async ({ page }) => {
        const user = { id: 'pool-operator', email: 'fixture@example.test', displayName: 'Pool Fixture Operator', role };
        const requests = [];
        const types = [type];
        const savedPools = [...pools];
        const choice = { id: 90, name: 'Fixture New Subscription', status: 'active',
            revision: 'c'.repeat(64), confirmedPurchasedQuantity: 8, existingLicenseTypeIds: [] };
        await page.route('**/api/v1/**', async route => {
            const url = new URL(route.request().url());
            const send = json => route.fulfill({ json });
            if (url.pathname.endsWith('/auth/me')) return send({ user, passwordChangeRequired: false });
            if (url.pathname.endsWith('/dashboards/' + slug)) return send({ user, capabilities: staffDashboardGrants[user.role] });
            if (url.pathname.endsWith('/notifications')) return send({ items: [], unreadCount: 0, availableTypes: [],
                configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
                pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } });
            if (url.pathname.endsWith('/licenses/pools/filter-options')) {
                const kind = url.searchParams.get('kind');
                const items = kind === 'vendors' ? [{ id: 1, name: 'Fixture Vendor A' }, { id: 2, name: 'Fixture Vendor B' }] : [];
                return send({ items, pagination: { page: 1, hasNext: false } });
            }
            if (url.pathname.endsWith('/auth/csrf')) return send({ csrfToken: 'pool-setup-fixture-csrf' });
            if (url.pathname.endsWith('/licenses/pools/subscription-options')) {
                return send({ items: [choice], pagination: { page: 1, hasNext: false } });
            }
            if (role === 'admin' && route.request().method() === 'POST') {
                const body = route.request().postDataJSON();
                expect(route.request().headers()['x-csrf-token']).toBe('pool-setup-fixture-csrf');
                if (url.pathname.endsWith('/licenses/types')) {
                    expect(body).toEqual({ code: 'chrome-seat', name: 'Chrome Fixture Seat', description: '', isExclusive: false });
                    const item = { ...body, id: 12, status: 'active' };
                    types.push(item);
                    return route.fulfill({ status: 201, json: { item } });
                }
                if (url.pathname.endsWith('/licenses/pools')) {
                    expect(body).toEqual({ subscriptionId: choice.id, subscriptionRevision: choice.revision, licenseTypeId: 12 });
                    const item = { ...pools.at(-1), id: 28, subscriptionId: choice.id, subscriptionName: choice.name,
                        licenseTypeId: 12, licenseTypeName: types.at(-1).name, purchasedQuantity: 8, assignedQuantity: 0,
                        pendingQuantity: 0, reservedQuantity: 0, availableQuantity: 8, utilizationPercentage: 0 };
                    savedPools.push(item);
                    return route.fulfill({ status: 201, json: { item } });
                }
            }
            if (url.pathname.endsWith('/licenses/pools')) {
                const input = Object.fromEntries(url.searchParams);
                requests.push(input);
                const current = Number(input.page);
                const pageSize = Number(input.pageSize);
                expect(current).toBeGreaterThan(0);
                expect(pageSize).toBeGreaterThan(0);
                const rows = savedPools.filter(pool => !input.vendorId || String(pool.vendorId) === input.vendorId);
                const total = rows.length;
                const totalPages = Math.max(1, Math.ceil(total / pageSize));
                return send({ types, pools: rows.slice((current - 1) * pageSize, current * pageSize), summary,
                    pagination: { page: current, pageSize, total, totalPages }, hasSetupSubscriptions: true,
                    filterOptions: { subscriptionStatuses: ['active'], poolStatuses: ['active', 'inactive'] },
                    actions: { create: role === 'admin', createType: role === 'admin', revise: false } });
            }
            return route.fulfill({ status: 404, json: { error: { message: 'Unknown fixture route' } } });
        });
        await page.goto('/dashboard/' + slug + '/licenses/pools');
        const register = page.getByRole('table', { name: 'License pool register' });
        await expect(register.getByRole('row')).toHaveCount(16);
        await expect(page.getByText(/Showing 1.15 of 27/)).toBeVisible();
        await page.getByRole('button', { name: 'Next' }).click();
        await expect(register.getByRole('button', { name: 'View license pool 16' })).toBeVisible();
        expect(requests.at(-1)).toMatchObject({ page: '2', pageSize: '15' });
        await page.getByLabel('Pools per page').selectOption('25');
        await expect(register.getByRole('row')).toHaveCount(26);
        expect(requests.at(-1)).toMatchObject({ page: '1', pageSize: '25' });
        await page.getByText('Vendor, product and subscription filters', { exact: true }).click();
        await page.getByRole('combobox', { name: 'Vendor', exact: true }).selectOption('2');
        await expect(page.getByText('2 pools', { exact: true })).toBeVisible();
        await expect(register.getByRole('row')).toHaveCount(3);
        expect(requests.at(-1)).toMatchObject({ page: '1', vendorId: '2' });
        await expect(page.getByLabel('Operational license portfolio').getByText('162', { exact: true })).toBeVisible();
        if (role === 'admin') {
            await page.getByRole('button', { name: 'Manage License Types' }).click();
            await page.getByRole('button', { name: 'Add License Type' }).click();
            const typeForm = page.getByRole('dialog', { name: 'Add License Type' });
            await typeForm.getByLabel('License type code').fill('chrome-seat');
            await typeForm.getByLabel('License type name').fill('Chrome Fixture Seat');
            await typeForm.getByLabel('Assignment model').selectOption('no');
            await typeForm.getByRole('button', { name: 'Save License Type' }).click();
            await expect(page.getByText('License type saved.')).toBeVisible();
            await expect(page.getByRole('table', { name: 'License types' })
                .getByRole('cell', { name: 'Chrome Fixture Seat', exact: true })).toBeVisible();

            await page.getByRole('button', { name: 'Add License Pool' }).click();
            const poolForm = page.getByRole('dialog', { name: 'Add License Pool' });
            await poolForm.getByRole('combobox', { name: 'Subscription', exact: true }).selectOption(String(choice.id));
            await poolForm.getByLabel('License type', { exact: true }).selectOption('12');
            await poolForm.getByRole('button', { name: 'Save License Pool' }).click();
            await expect(page.getByText('License pool saved.')).toBeVisible();
            await expect(register.getByRole('row').filter({ hasText: choice.name })).toContainText('Chrome Fixture Seat');
        } else {
            await expect(page.getByRole('button', { name: 'Add License Pool' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Manage License Types' })).toHaveCount(0);
        }
    });
}
