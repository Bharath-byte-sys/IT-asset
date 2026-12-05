import { staffDashboardGrants } from '../staff-dashboard-fixture.js';
import { test, expect } from '@playwright/test';

const seatColumns = [
    { key: 'poolId', label: 'Pool ID', format: 'integer' }, { key: 'subscription', label: 'Subscription' },
    { key: 'buhName', label: 'Owning BUH' },
    { key: 'allocationOrganizationSummary', label: 'Assigned seats by organization', format: 'multiline' },
    { key: 'purchasedSeats', label: 'Purchased seats', format: 'integer' }, { key: 'occupiedSeats', label: 'Occupied seats', format: 'integer' },
    { key: 'utilizationPercentage', label: 'Utilization', format: 'percent' },
];
const expenseColumns = [
    { key: 'name', label: 'Department' }, { key: 'currency', label: 'Currency' }, { key: 'amount', label: 'Amount', format: 'money' },
];
const renewalColumns = [
    { key: 'subscriptionName', label: 'Subscription' }, { key: 'currency', label: 'Previous currency' },
    { key: 'previousCost', label: 'Previous Cost', format: 'money', currencyKey: 'currency' },
    { key: 'expectedRenewalCost', label: 'Expected Renewal Cost', format: 'money', currencyKey: 'renewalCurrency' },
];
const reports = [
    { type: 'license-utilization', label: 'License Utilization', dateMode: 'snapshot', columns: seatColumns },
    { type: 'department-expenditure', label: 'Department Expenditure', dateMode: 'periods', columns: expenseColumns },
    { type: 'renewal-report', label: 'Renewal Report', dateMode: 'renewals', columns: renewalColumns },
];
const options = {
    buhs: [{ id: 1, name: 'Fixture BUH' }, { id: 2, name: 'Alternate BUH' }],
    divisions: [{ id: 3, buhId: 1, name: 'Design' }, { id: 4, buhId: 2, name: 'Operations' }],
    departments: [{ id: 6, divisionId: 3, name: 'Architecture' }, { id: 7, divisionId: 4, name: 'Field' }],
    vendors: [{ id: 10, name: 'Software Publisher' }, { id: 11, name: 'Alternate Publisher' }],
    products: [{ id: 12, vendorId: 10, name: 'Desktop Suite' }, { id: 13, vendorId: 11, name: 'Storage Suite' }],
    statuses: ['active', 'draft'], renewalStatuses: ['review_required', 'expired'], financialYearStartMonth: null,
};
const summary = {
    pools: 16, purchasedSeats: 112, occupiedSeats: 66, assignedSeats: 66, pendingSeats: 0,
    unusedSeats: 46, utilizationPercentage: '58.93', unusedPercentage: '41.07',
    organizationNote: 'Organization filters match subscription ownership or assigned employee organizations. Seat totals cover each full license pool.',
};
function fixtureUser(role) {
    return { id: 'report-fixture', email: 'reports@example.test', displayName: 'Report Fixture', role };
}

async function useReports(page, { role = 'admin', permit = true, exportDenied = false } = {}) {
    const user = fixtureUser(role);
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const state = { requests: [], reports: [], exports: [], unexpected: [] };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        state.requests.push({ method: request.method(), path });
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/dashboards/' + slug) return route.fulfill({ json: { user, role, capabilities: staffDashboardGrants[user.role] } });
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        if (path === '/reports/catalog') {
            if (!permit) return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Denied by fixture.' } } });
            return route.fulfill({ json: {
                reports: role === 'it_manager' ? reports.slice(0, 1) : reports, filters: options, asOf: '2026-11-27',
            } });
        }
        const match = /^\/reports\/([^/]+)(\/export)?$/.exec(path);
        if (match) {
            const [, type, isExport] = match;
            const definition = reports.find(report => report.type === type);
            const query = Object.fromEntries(url.searchParams);
            if (isExport) {
                state.exports.push({ type, query });
                if (exportDenied) return route.fulfill({ status: 403, json: {
                    error: { code: 'FORBIDDEN', message: 'Export authorization changed.' },
                } });
                const isPdf = query.format === 'pdf';
                return route.fulfill({
                    contentType: isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    body: isPdf ? '%PDF-1.7\nfixture' : Buffer.from([0x50, 0x4b, 0x03, 0x04, 65, 66, 67]),
                });
            }
            state.reports.push({ type, query });
            const number = Number(query.page);
            const pageSize = Number(query.pageSize);
            const rows = type === 'license-utilization' ? Array.from({ length: query.q ? 1 : number === 1 ? 15 : 1 }, (_, index) => ({
                poolId: (number - 1) * pageSize + index + 1,
                subscription: 'Saved subscription ' + ((number - 1) * pageSize + index + 1),
                purchasedSeats: 8, occupiedSeats: 3, utilizationPercentage: '37.50', buhName: null,
                allocationOrganizationSummary: 'Fixture BUH / Design / Architecture (2 seats)\nAlternate BUH / Operations / Field (1 seat)',
            })) : type === 'renewal-report' ? [{ subscriptionName: 'Scheduled renewal', currency: 'INR',
                previousCost: '18000.00', expectedRenewalCost: '240.00', renewalCurrency: 'USD' }] : [];
            return route.fulfill({ json: {
                ...definition, rows, pagination: { page: number, pageSize,
                    total: type === 'license-utilization' ? (query.q ? 1 : 16) : rows.length,
                    totalPages: type === 'license-utilization' && !query.q ? 2 : 1 },
                ...(type === 'license-utilization' && { summary }),
                ...(type === 'renewal-report' && { summary: { expectedByCurrency: [{ currency: 'USD', amount: '240.00' }] } }),
                emptyMessage: 'No approved expenditure has been posted for these filters.',
            } });
        }
        state.unexpected.push(path);
        return route.fulfill({ status: 500, json: { error: { code: 'UNEXPECTED_FIXTURE_REQUEST' } } });
    });
    await page.goto('/dashboard/' + slug + '/reports');
    return state;
}

test('Admin filters, sorts, paginates, and downloads the full selected report', async ({ page }) => {
    await page.setViewportSize({ width: 430, height: 850 });
    const state = await useReports(page);
    const initial = page.getByRole('table', { name: 'License Utilization' });
    await expect(initial.getByRole('cell', { name: 'Saved subscription 1', exact: true })).toBeVisible();
    await expect(initial.getByRole('columnheader', { name: 'Owning BUH' })).toBeVisible();
    await expect(initial.getByRole('columnheader', { name: 'Assigned seats by organization' })).toBeVisible();
    const firstPool = initial.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Saved subscription 1', exact: true }) });
    await expect(firstPool.getByText('Architecture (2 seats)', { exact: false })).toContainText('Operations / Field (1 seat)');
    await expect(page.getByText('Seat totals cover each full license pool.', { exact: false })).toBeVisible();
    await expect(page.getByText('Current inventory as of 2026-11-27 UTC.')).toBeVisible();
    await expect(page.getByLabel('From date', { exact: true })).toHaveCount(0);
    const totals = page.getByRole('region', { name: 'Filtered license totals' });
    await expect(totals.getByText('Purchased seats').locator('xpath=following-sibling::dd')).toHaveText('112');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(initial.getByRole('cell', { name: 'Saved subscription 16', exact: true })).toBeVisible();
    expect(state.reports.at(-1).query).toEqual({ page: '2', pageSize: '15' });

    await page.getByRole('combobox', { name: 'BUH', exact: true }).selectOption('1');
    const division = page.getByRole('combobox', { name: 'Division', exact: true });
    await expect(division.getByRole('option', { name: 'Operations' })).toHaveCount(0);
    await division.selectOption('3');
    const department = page.getByRole('combobox', { name: 'Department', exact: true });
    await expect(department.getByRole('option', { name: 'Field' })).toHaveCount(0);
    await department.selectOption('6');
    await page.getByRole('combobox', { name: 'Vendor', exact: true }).selectOption('10');
    const product = page.getByRole('combobox', { name: 'Product', exact: true });
    await expect(product.getByRole('option', { name: 'Storage Suite' })).toHaveCount(0);
    await product.selectOption('12');
    await page.getByRole('combobox', { name: 'Subscription status', exact: true }).selectOption('active');
    await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('saved');
    await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('occupiedSeats');
    await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('desc');
    await expect(page.getByRole('button', { name: 'Export Excel' })).toBeDisabled();
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(initial.getByRole('cell', { name: 'Saved subscription 1', exact: true })).toBeVisible();
    const filtered = { buhId: '1', divisionId: '3', departmentId: '6', vendorId: '10', productId: '12',
        status: 'active', q: 'saved', sort: 'occupiedSeats', direction: 'desc' };
    expect(state.reports.at(-1).query).toEqual({ ...filtered, page: '1', pageSize: '15' });
    for (const [format, label] of [['xlsx', 'Export Excel'], ['pdf', 'Export PDF']]) {
        const downloaded = page.waitForEvent('download');
        await page.getByRole('button', { name: label }).click();
        expect((await downloaded).suggestedFilename()).toBe('license-utilization.' + format);
        expect(state.exports.at(-1)).toEqual({ type: 'license-utilization', query: { ...filtered, format } });
    }
    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(page.getByRole('searchbox', { name: 'Search', exact: true })).toHaveValue('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(state.unexpected).toEqual([]);
    expect(state.requests.every(({ method }) => method === 'GET')).toBe(true);
});

test('Dated reports distinguish date ranges and explicit financial-year filters from empty approved data', async ({ page }) => {
    const state = await useReports(page);
    await page.getByRole('combobox', { name: 'Report type', exact: true }).selectOption('department-expenditure');
    await expect(page.getByText('No approved expenditure has been posted for these filters.')).toBeVisible();
    const from = page.getByLabel('From date', { exact: true });
    const through = page.getByLabel('Through date', { exact: true });
    await from.fill('2026-11-20');
    await through.fill('2026-11-19');
    await expect(page.getByRole('alert')).toContainText(/Through date must be/);
    await through.fill('2026-11-28');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page.getByText('No approved expenditure has been posted for these filters.')).toBeVisible();
    expect(state.reports.at(-1).query).toEqual({ from: '2026-11-20', to: '2026-11-28', page: '1', pageSize: '15' });
    await page.getByRole('combobox', { name: 'Reporting period' }).selectOption('financial-year');
    await page.getByLabel('Financial year start year').fill('2026');
    await page.getByRole('combobox', { name: 'Financial year start month' }).selectOption('4');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page.getByText('No approved expenditure has been posted for these filters.')).toBeVisible();
    expect(state.reports.at(-1).query).toEqual({ financialYear: '2026', financialYearStartMonth: '4', page: '1', pageSize: '15' });
    await expect(page.getByText('INR 0.00')).toHaveCount(0);
    expect(state.unexpected).toEqual([]);
});

test('Renewal Report separates subscription status and renewal status and preserves expected currency', async ({ page }) => {
    const state = await useReports(page);
    await expect(page.getByRole('combobox', { name: 'Renewal status', exact: true })).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Report type', exact: true }).selectOption('renewal-report');
    const table = page.getByRole('table', { name: 'Renewal Report' });
    await expect(table.getByRole('cell', { name: '18,000.00' })).toBeVisible();
    await expect(table.getByRole('cell', { name: 'USD 240.00' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Filtered renewal forecast' }).getByText('USD 240.00')).toBeVisible();
    await page.getByRole('combobox', { name: 'Subscription status', exact: true }).selectOption('active');
    await page.getByRole('combobox', { name: 'Renewal status', exact: true }).selectOption('review_required');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(table.getByRole('cell', { name: 'Scheduled renewal' })).toBeVisible();
    expect(state.reports.at(-1).query).toMatchObject({ status: 'active', renewalStatus: 'review_required' });
});

test('Manager only sees authorized reports and a denied export shows its API error', async ({ page }) => {
    const state = await useReports(page, { role: 'it_manager', exportDenied: true });
    const type = page.getByRole('combobox', { name: 'Report type' });
    await expect(type.getByRole('option')).toHaveText(['License Utilization']);
    await page.getByRole('button', { name: 'Export PDF' }).click();
    await expect(page.getByRole('alert')).toContainText('Export authorization changed.');
    expect(state.exports).toHaveLength(1);
    expect(state.unexpected).toEqual([]);
});

test('Manager without reports permission cannot query or export data', async ({ page }) => {
    const state = await useReports(page, { role: 'it_manager', permit: false });
    await expect(page.getByRole('alert')).toContainText('You do not have permission to view this report.');
    await expect(page.getByRole('button', { name: /Export/ })).toHaveCount(0);
    expect(state.reports).toHaveLength(0);
    expect(state.exports).toHaveLength(0);
});

test('BUH sees scoped approved-currency values, active subscriptions, and a meaningful empty filtered result', async ({ page }) => {
    await page.setViewportSize({ width: 430, height: 850 });
    const user = fixtureUser('business_user');
    const queries = [];
    const scope = { grants: [{ level: 'buh', id: 1, name: 'Fixture BUH' }],
        divisions: options.divisions.slice(0, 1), departments: options.departments.slice(0, 1) };
    await page.route('**/api/v1/**', async route => {
        const url = new URL(route.request().url());
        const path = url.pathname.slice('/api/v1'.length);
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/dashboards/business-user') return route.fulfill({ json: {
            user, capabilities: ['dashboard.business_user.view'], organizationScopeConfigured: true,
        } });
        if (path.endsWith('/scope')) return route.fulfill({ json: scope });
        expect(path).toBe('/dashboards/business-user/report');
        const query = Object.fromEntries(url.searchParams);
        queries.push(query);
        const periods = { currentMonth: '2026-11', previousMonth: '2026-10', yearStart: '2026-01' };
        if (query.month) return route.fulfill({ json: {
            reporting: { basis: 'calendar', financialYearStartMonth: null },
            expenditure: { status: 'empty', periods }, activeSubscriptions: { status: 'empty', items: [] },
        } });
        return route.fulfill({ json: {
            reporting: { basis: 'calendar', financialYearStartMonth: null },
            expenditure: { status: 'ready', periods, currentMonth: [{ currency: 'INR', amount: '1200.00' }, { currency: 'USD', amount: '50.00' }],
                previousMonth: [{ currency: 'INR', amount: '1000.00' }], yearToDate: [{ currency: 'INR', amount: '2200.00' }],
                monthChange: [{ currency: 'INR', amount: '200.00', percentage: '20.00' }],
                monthly: [{ month: '2026-10', currency: 'INR', amount: '1000.00' }],
                departments: [{ id: 6, name: 'Architecture', currency: 'INR', amount: '1200.00' }],
                divisions: [{ id: 3, name: 'Design', currency: 'USD', amount: '50.00' }],
                categories: [{ id: 15, name: 'Engineering software', currency: 'INR', amount: '1200.00' }],
                vendors: [{ id: 91, name: 'Fixture Publisher', currency: 'INR', amount: '1200.00' }],
                categoryComparison: [{ id: 15, name: 'Engineering software', currency: 'INR', currentAmount: '1200.00',
                    previousAmount: '1000.00', varianceAmount: '200.00', variancePercentage: '20.00' }],
                postedActiveSubscriptions: { count: 2, month: '2026-11' },
                subscriptions: [{ id: 20, name: 'Draft fixture history', currency: 'INR', amount: '1200.00' }],
            },
            activeSubscriptions: { status: 'ready', draftCount: 21, items: [{ id: 21, subscriptionName: 'Current saved subscription',
                productName: 'Fixture active software', departmentName: 'Architecture', divisionName: 'Design' }] },
        } });
    });
    await page.goto('/dashboard/business-user');
    const authorized = page.getByRole('region', { name: 'Authorized organization scope' });
    await authorized.getByText('Full scope details', { exact: true }).click();
    await expect(authorized.getByRole('listitem').filter({ hasText: 'Architecture' })).toBeVisible();
    const current = page.getByRole('heading', { name: 'Current Month Expenditure' }).locator('..');
    await expect(current.getByText('INR 1,200.00')).toBeVisible();
    await expect(current.getByText('USD 50.00')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Monthly Cost Change' }).locator('..').getByText('20.00%')).toBeVisible();
    const departmentChart = page.getByRole('group', { name: 'Department-wise Expenditure chart' });
    await expect(departmentChart.getByText('Architecture')).toBeVisible();
    expect(await departmentChart.locator('.buh-chart-bar').evaluate(bar => bar.getBoundingClientRect().width)).toBeGreaterThan(0);
    const departmentSection = page.getByRole('region', { name: 'Department-wise Expenditure' });
    await departmentSection.getByText('View data table').click();
    await expect(departmentSection.getByRole('table').getByText('Architecture')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Subscription Category-wise Expenditure chart' })
        .getByText('Engineering software')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Vendor-wise Expenditure chart' }).getByText('Fixture Publisher')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Division-wise Expenditure chart' }).getByText('Design')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Monthly Expenditure Trend chart' }).getByText('2026-10')).toBeVisible();
    const comparison = page.getByRole('table', { name: 'Current vs Previous Month by Category' });
    await expect(comparison.getByRole('row').filter({ hasText: 'Engineering software' }).getByRole('cell'))
        .toHaveText(['Engineering software', 'INR', '1,200.00', '1,000.00', '200.00', '20.00%']);
    // Dashboard-only view: no Draft, posted-count or subscription-wise duplicates of the PRD figures.
    for (const removed of ['Active Subscriptions With Posted Cost', 'Draft Subscriptions', 'Subscription-wise Expenditure'])
        await expect(page.getByRole('heading', { name: removed, exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Financial Year')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Active Subscriptions', exact: true }).locator('..').getByText('1', { exact: true })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Active subscriptions in scope' }).getByText('Current saved subscription')).toBeVisible();
    await page.getByRole('combobox', { name: 'Division', exact: true }).selectOption('3');
    await page.getByRole('combobox', { name: 'Department', exact: true }).selectOption('6');
    await page.getByRole('combobox', { name: 'Month', exact: true }).selectOption('11');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByText('No approved expenditure posted', { exact: true })).toBeVisible();
    await expect(page.getByText(/Finance-approved accounting policy and posted cost allocations/u)).toBeVisible();
    expect(queries.at(-1)).toEqual({ divisionId: '3', departmentId: '6', month: '11' });
    await expect(current.getByText('INR 1,200.00')).toHaveCount(0);
    await expect(page.getByRole('table', { name: 'Active subscriptions in scope' })).toHaveCount(0);
    await expect(page.getByText(/Charts and the current vs previous month comparison appear once/u)).toBeVisible();
    await expect(page.getByRole('group', { name: 'Department-wise Expenditure chart' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const level of ['division', 'department']) {
    test(`Business User Dashboard opens for a ${level} grant and shows authorized filters`, async ({ page }) => {
        const user = fixtureUser('business_user');
        const hasDivision = level === 'division';
        const division = options.divisions[0];
        const department = options.departments[0];
        const { id, name } = hasDivision ? division : department;
        await page.route('**/api/v1/**', async route => {
            const path = new URL(route.request().url()).pathname.slice('/api/v1'.length);
            if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
            if (path === '/dashboards/business-user') return route.fulfill({ json: {
                user, capabilities: ['dashboard.business_user.view'], organizationScopeConfigured: true,
            } });
            if (path.endsWith('/scope')) return route.fulfill({ json: {
                grants: [{ level, id, name }], divisions: hasDivision ? [division] : [], departments: [department],
            } });
            expect(path).toBe('/dashboards/business-user/report');
            // Charts render only when posted expenditure exists, so the scope check uses a posted fixture row.
            const row = { currency: 'INR', amount: '100.00' };
            return route.fulfill({ json: { reporting: { basis: 'calendar', financialYearStartMonth: null }, expenditure: {
                status: 'ready', periods: { currentMonth: '2026-11', previousMonth: '2026-10', yearStart: '2026-01' },
                currentMonth: [row], previousMonth: [], yearToDate: [row], monthChange: [], monthly: [{ month: '2026-11', ...row }],
                departments: [{ id: department.id, name: department.name, ...row }],
                divisions: hasDivision ? [{ id: division.id, name: division.name, ...row }] : [],
                categories: [], vendors: [], subscriptions: [], categoryComparison: [],
            }, activeSubscriptions: { status: 'empty', items: [] } } });
        });
        await page.goto('/dashboard/business-user');
        await expect(page.getByRole('heading', { name: 'Business User Dashboard' })).toBeVisible();
        const scope = page.getByRole('region', { name: 'Authorized organization scope' });
        await scope.getByText('Full scope details', { exact: true }).click();
        await expect(scope.getByText(hasDivision ? 'Division grants' : 'Department grants')).toBeVisible();
        const departmentControl = page.getByRole('combobox', { name: 'Department', exact: true });
        if (hasDivision) {
            await expect(departmentControl).toBeEnabled();
            await expect(page.getByRole('combobox', { name: 'Division', exact: true })).toBeEnabled();
            await expect(page.getByRole('heading', { name: 'Division-wise Expenditure' })).toBeVisible();
        } else {
            await expect(departmentControl).toBeDisabled();
            await expect(page.getByRole('combobox', { name: 'Division', exact: true })).toHaveCount(0);
            await expect(page.getByRole('heading', { name: 'Division-wise Expenditure' })).toHaveCount(0);
        }
        await expect(page.getByRole('heading', { name: 'Department-wise Expenditure' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Administration' })).toHaveCount(0);
    });
}
