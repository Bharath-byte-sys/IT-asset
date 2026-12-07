import { expect, test } from '@playwright/test';
import { catalogChoices } from './catalog-choices.fixture.js';
import { staffDashboardFixture } from '../staff-dashboard-fixture.js';

const home = '/dashboard/it-manager';
const manager = { id: '401', role: 'it_manager', email: 'manager@example.test', displayName: 'Fixture IT Manager' };
const business = { id: '402', role: 'business_user', email: 'business@example.test', displayName: 'Fixture Business User' };
const grants = ['dashboard.it_manager.view', 'subscriptions.view', 'subscriptions.create', 'subscriptions.update',
    'requests.submit', 'licenses.view', 'licenses.allocate', 'licenses.revoke', 'reports.view'];
const vendor = { id: 1, vendorName: 'Fixture Supplier', status: 'active', contacts: [], subscriptionCount: 17 };
const domainVendor = { id: 2, vendorName: 'Fixture Registrar', status: 'active', contacts: [], subscriptionCount: 31 };
const product = { id: 4, productName: 'Fixture Software', vendorId: 1, vendorName: vendor.vendorName, categoryName: 'Software', status: 'active' };
const domainProduct = { id: 5, productName: 'Domain Registration', vendorId: 2, status: 'active' };
const buh = { id: 7, status: 'Active', buhCode: 'FIXTURE-BUH', headEmployee: { fullName: 'Fixture Head' } };
const division = { id: 8, divisionName: 'Fixture Division', buh: { id: buh.id }, status: 'active' };
const department = { id: 9, departmentName: 'Fixture Department', division: { id: division.id }, buh: { id: buh.id }, status: 'active' };
const sourceEntry = { sourceKey: 'SRC-001', identifier: 'source-account@example.test', billingCycle: 'Monthly',
    monthlyInrAmount: 100, monthlyUsdAmount: 1.2, division: division.divisionName, department: department.departmentName,
    sourceHead: 'Fixture Head', financeTerms: 'COS' };

function makeRows(total, domain = false) {
    return Array.from({ length: total }, (_, i) => {
        const label = String(i + 1).padStart(2, '0');
        const name = domain ? 'fixture-domain-' + label + '.test' : 'Fixture Subscription ' + label;
        return { id: (domain ? 100 : 0) + i + 1, subscriptionName: name, status: 'draft', billingCycle: 'monthly',
            vendorId: domain ? domainVendor.id : vendor.id, vendorName: domain ? domainVendor.vendorName : vendor.vendorName,
            productId: domain ? domainProduct.id : product.id, productName: domain ? domainProduct.productName : product.productName,
            scopeType: 'unassigned', scopeId: null, cost: null, renewalDate: null,
            ...(domain ? { domainId: 101 + i, domainName: name } : i === 0 ? { sourceEntries: [sourceEntry] } : {}),
        };
    });
}

async function setup(page, firstUser = manager, { extraGrants = [], domainPurchase = false } = {}) {
    const state = { calls: [], writes: [], items: makeRows(17), domains: makeRows(31, true), user: firstUser };
    const actions = { create: true, edit: true };
    const domainActions = { ...actions, ...(domainPurchase && { submit: true, activate: false }) };
    const orgActions = { view: true, edit: extraGrants.includes('org.manage') };
    state.items.at(-1).status = 'active';
    if (domainPurchase) {
        // Submission requires saved contacts, scope and start dates (SubscriptionOpeningPurchase openingDraftRequirement).
        const today = new Date().toISOString().slice(0, 10);
        Object.assign(state.domains[0], { revision: 'a'.repeat(64), ownerEmployeeId: 1, responsibleManagerUserId: 2,
            scopeType: 'organization', startDate: today, billingStartDate: today });
    }
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        const json = (body, status = 200) => route.fulfill({ json: body, status });
        state.calls.push({ path, method, query: Object.fromEntries(url.searchParams) });
        if (path === '/auth/csrf') return json({ csrfToken: 'fixture-token' });
        if (path === '/auth/login') {
            expect(request.headers()['x-csrf-token']).toBe('fixture-token');
            expect(request.postDataJSON()).toEqual({ email: manager.email, password: 'fixture-password' });
            state.user = manager;
        }
        if (path === '/auth/logout') {
            expect(request.headers()['x-csrf-token']).toBe('fixture-token');
            state.user = null;
            return json({});
        }
        if (!state.user) return json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in is required.' } }, 401);
        const session = { user: state.user, passwordChangeRequired: false };
        if (path === '/auth/me' || path === '/auth/login') return json(session);
        if (path === '/notifications') return json({ items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } });
        if (path === '/dashboards/business-user' && state.user.role === 'business_user') {
            return json({ user: state.user, role: state.user.role, capabilities: ['dashboard.business_user.view'] });
        }
        if (state.user.role !== 'it_manager' || path === '/dashboards/admin' || (path.startsWith('/org/') && !extraGrants.length)) {
            return json({ error: { code: 'FORBIDDEN', message: 'This operation is not permitted.' } }, 403);
        }
        if (path === '/dashboards/it-manager') return json({ user: manager, role: manager.role, capabilities: [...grants, ...extraGrants] });
        if (path === '/org/buh') return json({ items: [buh], actions: orgActions });
        if (path === '/org/divisions') return json({ items: [division], actions: orgActions });
        if (path === '/org/departments') return json({ items: [{ ...department, status: 'active' }], actions: orgActions });
        if (path === '/org/departments/' + department.id + '/status' && orgActions.edit && method === 'PATCH') {
            const payload = request.postDataJSON();
            state.writes.push({ path, method, payload });
            return json({ item: { ...department, status: payload.status } });
        }
        if (path === '/subscriptions/101/submit' && method === 'POST' && domainPurchase) {
            const payload = request.postDataJSON();
            expect(request.headers()['x-csrf-token']).toBe('fixture-token');
            state.writes.push({ path, method, payload });
            return json({ subscriptionStatus: 'pending_approval', item: { id: 81, subscriptionId: 101 } }, 201);
        }
        if (path === '/dashboards/it-manager/overview') {
            const filters = Object.fromEntries(url.searchParams);
            if (filters.calendarYear === '2025' && filters.month === '11') {
                const inr = { currency: 'INR', amount: '800.00' };
                const usd = { currency: 'USD', amount: '25.00' };
                return json(staffDashboardFixture({ filters: { ...filters, from: '2025-11-01', to: '2025-11-30' },
                    expenditure: {
                        status: 'ready',
                        monthly: [{ month: '2025-11', ...inr }, { month: '2025-11', ...usd }],
                        buhs: [{ id: buh.id, name: 'Fixture BUH', ...inr }],
                        divisions: [{ id: division.id, name: division.divisionName, ...inr }],
                        departments: [{ id: department.id, name: department.departmentName, ...inr }],
                        vendors: [{ id: vendor.id, name: vendor.vendorName, ...inr }],
                        categories: [{ id: 1, name: 'Software', ...inr }],
                        byCurrency: [{ ...inr, allocatedAmount: '500.00', pendingAmount: '100.00',
                            unusedAmount: '125.00', unattributedAmount: '75.00' }],
                    },
                }));
            }
            return json(staffDashboardFixture({ filters }));
        }
        if (path === '/approvals') return json({
            items: [], summary: { total: 0, pending: 0, approved: 0, rejected: 0, returned: 0, withdrawn: 0 },
            pagination: { page: 1, pageSize: Number(url.searchParams.get('pageSize')), total: 0, totalPages: 1 },
            policyConfigured: false, actions: { configure: false },
        });
        if (path === '/approvals/notifications') return json({ items: [], unreadCount: 0 });
        if (/^\/subscriptions\/\d+\/approval-history$/u.test(path)) return json({ items: [] });
        if (path === '/vendors' && method === 'GET') return json({ items: [vendor, { ...vendor, id: 3, vendorName: 'Former Supplier', status: 'inactive' }], actions });
        if (path === '/vendors/1' && method === 'GET') return json({ item: { ...vendor, products: [product], subscriptions: [] }, actions });
        if (path === '/products' && method === 'GET') return json({ items: [product] });
        const category = { id: 1, categoryName: 'Software', status: 'active', productCount: 1, isProtected: false };
        if (method === 'GET' && path === '/product-categories') return json({ items: [category], actions: { view: true, edit: false } });
        if (method === 'GET' && path === '/product-categories/1') return json({
            item: { ...category, products: [{ id: product.id, productName: product.productName }] },
            actions: { view: true, edit: false },
        });
        if (path.startsWith('/vendors') && method !== 'GET') {
            return json({ error: { code: 'FORBIDDEN', message: 'This operation is not permitted.' } }, 403);
        }
        if (path === '/subscriptions/catalog') return json(catalogChoices(url.searchParams, { vendors: [vendor], products: [product] }));
        if (path === '/subscriptions/domains/catalog') {
            return json(catalogChoices(url.searchParams, { vendors: [domainVendor], products: [domainProduct] }));
        }
        if (path === '/subscriptions/lookups/buhs') return json({ items: [buh] });
        if (path === '/subscriptions/lookups/divisions') {
            expect(url.searchParams.get('buhId')).toBe(String(buh.id));
            return json({ items: [division] });
        }
        if (path === '/subscriptions/lookups/departments') {
            expect(url.searchParams.get('buhId')).toBe(String(buh.id));
            expect(url.searchParams.get('divisionId')).toBe(String(division.id));
            return json({ items: [department] });
        }
        const isDomain = path.startsWith('/subscriptions/domains');
        if (path === '/subscriptions' || path === '/subscriptions/domains' || /^\/subscriptions\/(?:domains\/)?\d+$/.test(path)) {
            const items = isDomain ? state.domains : state.items;
            if (method === 'POST' || method === 'PATCH') {
                const payload = request.postDataJSON();
                expect(request.headers()['x-csrf-token']).toBe('fixture-token');
                expect(payload).not.toHaveProperty('status');
                expect(payload.productId).toBe(isDomain ? domainProduct.id : product.id);
                const previous = items.find(item => String(item.id) === path.split('/').at(-1));
                const draft = { ...previous, ...payload, id: previous?.id ?? 200, status: 'draft',
                    vendorName: isDomain ? domainVendor.vendorName : vendor.vendorName,
                    productName: isDomain ? domainProduct.productName : product.productName,
                    ...(payload.scopeType === 'department' && { buhId: buh.id, buhHeadName: buh.headEmployee.fullName,
                        divisionId: division.id, divisionName: division.divisionName, departmentId: department.id,
                        departmentName: department.departmentName }),
                    ...(isDomain && { domainId: previous?.id ?? 200, domainName: payload.subscriptionName }),
                };
                if (previous) Object.assign(previous, draft);
                else items.unshift(draft);
                state.writes.push({ path, method, payload });
                return json({ item: draft }, method === 'POST' ? 201 : 200);
            }
            const id = /^\d+$/.test(path.split('/').at(-1)) ? Number(path.split('/').at(-1)) : null;
            if (id) return json({ item: items.find(item => item.id === id),
                actions: isDomain ? domainActions : actions });
            if (!isDomain) return json({ items, actions });
            const pageNumber = Number(url.searchParams.get('page') ?? 1);
            const pageSize = Number(url.searchParams.get('pageSize') ?? 15);
            const filtered = items.filter(item =>
                (!url.searchParams.get('q') || item.domainName.includes(url.searchParams.get('q'))) &&
                (!url.searchParams.get('status') || item.status === url.searchParams.get('status')));
            return json({ items: filtered.slice((pageNumber - 1) * pageSize, pageNumber * pageSize), actions: domainActions,
                pagination: { page: pageNumber, pageSize, total: filtered.length, totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)) },
                summary: { total: items.length, upcomingRenewals: 0, byVendor: [{ id: 2, name: domainVendor.vendorName, count: items.length }] },
            });
        }
        throw new Error('Unexpected Manager fixture request: ' + method + ' ' + path);
    });
    return state;
}


async function chooseOption(scope, label, option, search = typeof option === 'string' ? option : '') {
    const box = scope.getByRole('combobox', { name: label, exact: true });
    await box.fill(search);
    await scope.getByRole('listbox', { name: label, exact: true })
        .getByRole('option', typeof option === 'string' ? { name: option, exact: true } : { name: option }).click();
}

test('Manager logs in to a data-backed dashboard and can navigate, refresh, use themes, and log out on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 850 });
    const state = await setup(page, null);
    await page.goto('/login');
    await page.getByLabel('Official Email').fill(manager.email);
    await page.getByLabel('Password', { exact: true }).fill('fixture-password');
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(home + '$'));
    await expect(page.getByRole('heading', { name: 'IT Manager Dashboard' })).toBeVisible();
    await expect(page.locator('.admin-overview__metric')).toHaveCount(10);
    for (const [label, count] of [['Total Active Vendors', '19'], ['Total Active Subscriptions', '1'],
        ['Total Purchased Seats', '14'], ['Total Allocated Seats', '9'], ['Total Available Seats', '3'],
        ['Total Monthly Recurring Cost', 'INR 10,000.00'], ['Total Annualized Cost', 'INR 1,20,000.00'],
        ['Renewals Due in 30 Days', '1'], ['Expired Subscriptions', '2'], ['Unallocated License Percentage', '21.43%']]) {
        await expect(page.locator('.admin-overview__metric').filter({ has: page.getByText(label, { exact: true }) }).locator('dd').first())
            .toHaveText(count);
    }
    const utilization = page.getByRole('region', { name: 'License utilization percentage' });
    await expect(utilization.locator('dt').filter({ hasText: 'Assigned utilization' }).locator('+ dd')).toHaveText('64.29%');
    await expect(utilization.getByText(/^(Assigned seats|Available seats|Occupied seats|Unallocated capacity)$/i)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Subscription costs and expenditure' })).toHaveCount(0);
    await expect(utilization.locator('dt').filter({ hasText: 'Pending reservations' }).locator('+ dd')).toHaveText('2');
    await expect(page.getByRole('region', { name: 'Monthly subscription expenditure' }))
        .toContainText('No approved expenditure.');
    await expect(page.getByRole('table', { name: 'Upcoming renewal schedule' })).toContainText('Fixture Software');
    await page.getByRole('button', { name: 'Dark mode' }).click();
    await expect(page.getByRole('button', { name: 'Dark mode' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const drawer = page.getByRole('dialog', { name: 'IT Manager sidebar' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText(/Administration|Organization|Audit Log|Roles & Permissions/)).toHaveCount(0);
    const subscriptions = drawer.getByRole('button', { name: 'Subscriptions', exact: true });
    if (await subscriptions.getAttribute('aria-expanded') === 'false') await subscriptions.click();
    await drawer.getByRole('link', { name: 'My Submissions' }).click();
    await expect(drawer).not.toBeVisible();
    await expect(page.getByRole('heading', { name: 'My Submissions', exact: true }).first()).toBeVisible();
    await expect(page.getByText('No approval requests found.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Configure policy' })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Dark mode' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Dark mode' }).click();
    await expect(page.getByRole('button', { name: 'Dark mode' })).toHaveAttribute('aria-pressed', 'false');
    await page.goto('/dashboard/admin/administration/settings');
    await expect(page).toHaveURL(new RegExp(home + '$'));
    expect(state.calls.some(call => call.path === '/dashboards/admin')).toBe(false);
    await page.getByLabel('Account menu').click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(state.user).toBeNull();
});

test('Manager organization routes and controls reflect explicit view or management grants', async ({ page }) => {
    const state = await setup(page, manager, { extraGrants: ['employees.view'] });
    await page.goto(home + '/organization/divisions');
    await expect(page.getByRole('heading', { name: 'Division directory' })).toBeVisible();
    const navigation = page.getByRole('navigation', { name: 'IT Manager navigation' });
    await expect(navigation.getByRole('button', { name: 'Organization Master' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add Division' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit Fixture Division' })).toHaveCount(0);
    await page.getByRole('link', { name: 'View departments in Fixture Division' }).click();
    await expect(page).toHaveURL(/\/it-manager\/organization\/departments\?divisionId=8$/);
    await expect(page.getByRole('button', { name: 'Deactivate Fixture Department' })).toHaveCount(0);
    expect(state.writes).toEqual([]);
});

test('Manager without a master grant cannot open or load the direct organization page', async ({ page }) => {
    const state = await setup(page);
    await page.goto(home + '/organization/departments');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Organization Master', exact: true })).toHaveCount(0);
    expect(state.calls.some(call => call.path.startsWith('/org/'))).toBe(false);
});

test('Manager with org.manage can use the delegated Department status action', async ({ page }) => {
    const state = await setup(page, manager, { extraGrants: ['org.manage'] });
    await page.goto(home + '/organization/departments');
    await expect(page.getByRole('button', { name: 'Add Department' })).toBeVisible();
    await page.getByRole('button', { name: 'Deactivate Fixture Department' }).click();
    const dialog = page.getByRole('dialog', { name: 'Deactivate department' });
    await dialog.getByRole('textbox', { name: 'Reason' }).fill('Department no longer used');
    await dialog.getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.getByText('Department deactivated.')).toBeVisible();
    expect(state.writes).toEqual([{ path: '/org/departments/9/status', method: 'PATCH',
        payload: { status: 'inactive', reason: 'Department no longer used' } }]);
    await expect(page.getByRole('button', { name: 'Administration' })).toHaveCount(0);
});

test('Manager submits a verified fixed-price domain purchase through approval without license seats', async ({ page }) => {
    const state = await setup(page, manager, { domainPurchase: true });
    await page.goto(home + '/subscriptions/domains');
    await page.getByRole('button', { name: 'Submit fixture-domain-01.test for approval' }).click();
    const dialog = page.getByRole('dialog', { name: 'Submit domain for approval' });
    await expect(dialog.getByLabel('License type')).toHaveCount(0);
    await expect(dialog.getByLabel('Purchased quantity')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Save & Activate' })).toHaveCount(0);
    await dialog.getByLabel('Plan', { exact: true }).fill('Registration');
    await dialog.getByRole('combobox', { name: 'Billing cycle', exact: true }).selectOption('monthly');
    await dialog.getByLabel('Fixed price for the billing cycle').fill('250');
    await dialog.getByLabel('Currency', { exact: true }).fill('INR');
    const today = new Date().toISOString().slice(0, 10);
    const renewal = new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10);
    await dialog.getByLabel('Effective date (UTC)').fill(today);
    await dialog.getByLabel('Renewal date (UTC)').fill(renewal);
    await dialog.getByLabel('Purchase reference or reason').fill('Verified registration');
    await dialog.getByLabel('I verified the domain purchase amount').check();
    await dialog.getByRole('button', { name: 'Submit for Approval', exact: true }).click();
    await expect(page.getByText('Domain submitted for approval.')).toBeVisible();
    expect(state.writes).toEqual([{ method: 'POST', path: '/subscriptions/101/submit', payload: {
        revision: 'a'.repeat(64), planName: 'Registration', licenseTypeId: null, purchasedQuantity: 0, currency: 'INR',
        billingCycle: 'monthly', effectiveFrom: today, renewalDate: renewal, verified: true,
        reason: 'Verified registration', fixedPrice: '250', pricingModel: 'fixed',
    } }]);
});

test('staff dashboard applies cascading filters and projects the matching drill-down period', async ({ page }) => {
    const state = await setup(page);
    await page.goto(home);
    const select = name => page.getByRole('combobox', { name, exact: true });
    const buhFilter = select('BUH');
    const divisionFilter = select('Division');
    const departmentFilter = select('Department');
    await expect(select('Financial Year')).toBeDisabled();
    await expect(page.getByText('Financial Year requires an approved company calendar.')).toBeVisible();
    await buhFilter.selectOption(String(buh.id));
    await expect(divisionFilter.getByRole('option', { name: 'Second Division' })).toHaveCount(0);
    await divisionFilter.selectOption(String(division.id));
    await expect(departmentFilter.getByRole('option', { name: 'Second Department' })).toHaveCount(0);
    await departmentFilter.selectOption(String(department.id));
    await buhFilter.selectOption('10');
    await expect(divisionFilter).toHaveValue('');
    await expect(departmentFilter).toHaveValue('');
    await buhFilter.selectOption(String(buh.id));
    await divisionFilter.selectOption(String(division.id));
    await departmentFilter.selectOption(String(department.id));
    await select('Calendar Year').selectOption('2025');
    await select('Month').selectOption('11');
    await select('Vendor').selectOption(String(vendor.id));
    await select('Subscription Status').selectOption('active');
    expect(state.calls.filter(call => call.path.endsWith('/overview')).at(-1).query).toEqual({});
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    const monthly = page.getByRole('region', { name: 'Monthly subscription expenditure' });
    await expect(monthly.getByText('INR 800.00')).toBeVisible();
    await expect(monthly.getByText('USD 25.00')).toBeVisible();
    expect(state.calls.filter(call => call.path.endsWith('/overview')).at(-1).query).toEqual({
        calendarYear: '2025', month: '11', buhId: '7', divisionId: '8', departmentId: '9', vendorId: '1', status: 'active',
    });
    const dept = page.getByRole('region', { name: 'Department-wise expenditure' });
    const reportHref = await dept.getByRole('link', { name: 'View report' }).getAttribute('href');
    const reportQuery = new URL(reportHref, 'http://localhost').searchParams;
    expect(Object.fromEntries(reportQuery)).toEqual({ report: 'department-expenditure',
        from: '2025-11-01', to: '2025-11-30', buhId: '7', divisionId: '8', departmentId: '9', vendorId: '1', status: 'active' });
    await expect(page.getByRole('link', { name: 'View Total Allocated Seats' })).toHaveAttribute('href',
        home + '/licenses/allocations?buhId=7&divisionId=8&departmentId=9&vendorId=1&subscriptionStatus=active&status=allocated&portfolio=true');
    await page.getByRole('link', { name: 'View Total Active Vendors' }).click();
    await expect.poll(() => state.calls.filter(call => call.path === '/vendors').at(-1)?.query).toEqual({
        buhId: '7', divisionId: '8', departmentId: '9', vendorId: '1', subscriptionStatus: 'active', status: 'active',
    });
    await expect(page.getByRole('table', { name: 'Vendor directory' })).toContainText('Fixture Supplier');
    await page.goBack();
    await expect(monthly.getByText('USD 25.00')).toBeVisible();
    await page.getByRole('link', { name: 'View Total Active Subscriptions' }).click();
    await expect.poll(() => state.calls.filter(call => call.path === '/subscriptions').at(-1)?.query).toEqual({
        buhId: '7', divisionId: '8', departmentId: '9', vendorId: '1', status: 'active',
        page: '1', pageSize: '100', sort: 'subscriptionName', direction: 'asc',
    });
    await page.goBack();
    await expect(monthly.getByText('USD 25.00')).toBeVisible();
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(monthly).toContainText('No approved expenditure.');
    expect(state.calls.filter(call => call.path.endsWith('/overview')).at(-1).query).toEqual({});
});

test('Manager browses all 17 non-domain and 31 domain fixture records and saves only drafts', async ({ page }) => {
    const state = await setup(page);
    await page.goto(home + '/subscriptions');
    const register = page.getByRole('table', { name: 'Subscription register' });
    await expect(register.locator('tbody > tr')).toHaveCount(15);
    await page.getByRole('button', { name: 'Page 2' }).click();
    await expect(register.locator('tbody > tr')).toHaveCount(2);
    await expect(register.getByRole('button', { name: 'Edit Fixture Subscription 17' })).toHaveCount(0);
    const search = page.getByRole('searchbox', { name: 'Search subscriptions' });
    await search.fill(sourceEntry.identifier);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(register.getByText(sourceEntry.identifier, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View Fixture Subscription 01' }).click();
    const detail = page.getByRole('dialog', { name: 'Fixture Subscription 01' });
    const source = detail.locator('summary', { hasText: /^Source entries \(1\)$/u });
    await expect(source.locator('..')).toHaveJSProperty('open', false);
    await expect(detail.getByText(sourceEntry.identifier, { exact: true })).toBeHidden();
    await source.click();
    await expect(detail.getByText(sourceEntry.identifier, { exact: true })).toBeVisible();
    await detail.getByRole('button', { name: 'Edit Draft', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Edit Subscription' }).getByLabel('Subscription name'))
        .toHaveValue('Fixture Subscription 01');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Clear search and filters' }).click();

    await page.getByRole('button', { name: 'Add Subscription' }).click();
    const add = page.getByRole('dialog', { name: 'Add Subscription' });
    await add.getByLabel('Subscription name').fill('A Manager saved fixture');
    await chooseOption(add, 'Vendor', vendor.vendorName);
    await chooseOption(add, 'Product', product.productName);
    await add.getByRole('combobox', { name: 'Billing cycle', exact: true }).selectOption('monthly');
    await add.getByRole('combobox', { name: 'Organizational scope', exact: true }).selectOption('department');
    await add.getByRole('combobox', { name: 'BUH', exact: true }).selectOption(String(buh.id));
    await add.getByRole('combobox', { name: 'Division', exact: true }).selectOption(String(division.id));
    await add.getByRole('combobox', { name: 'Department', exact: true }).selectOption(String(department.id));
    await expect(add.getByRole('button', { name: /activate|submit for approval|archive/i })).toHaveCount(0);
    await add.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(register.getByText('A Manager saved fixture', { exact: true })).toBeVisible();
    expect(state.writes[0].payload).toMatchObject({ billingCycle: 'monthly', scopeType: 'department', scopeId: department.id });
    await page.getByRole('button', { name: 'Edit A Manager saved fixture' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Subscription' });
    await edit.getByLabel('Subscription name').fill('A Manager updated fixture');
    await edit.getByRole('button', { name: 'Save as Draft' }).click();
    await expect(register.getByText('A Manager updated fixture', { exact: true })).toBeVisible();
    await page.reload();
    await expect(register.getByText('A Manager updated fixture', { exact: true })).toBeVisible();
    expect(state.writes.map(entry => entry.method)).toEqual(['POST', 'PATCH']);
    expect(state.calls.some(call => call.path.startsWith('/org/'))).toBe(false);

    await page.goto(home + '/subscriptions/domains');
    const domains = page.getByRole('table', { name: 'Domain directory' });
    await expect(domains.locator('tbody > tr')).toHaveCount(15);
    await expect(page.getByText('Showing 1\u201315 of 31')).toBeVisible();
    await page.getByRole('button', { name: 'Page 3' }).click();
    await expect(domains.locator('tbody > tr')).toHaveCount(1);
    await expect(domains.getByText('fixture-domain-31.test')).toBeVisible();
    await expect(domains.getByText('A Manager updated fixture')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Domain' })).toBeEnabled();
    await page.getByRole('button', { name: 'View fixture-domain-31.test' }).click();
    const domainDetails = page.getByRole('dialog', { name: 'fixture-domain-31.test' });
    await expect(domainDetails).toBeVisible();
    await domainDetails.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Add Domain' }).click();
    const addDomain = page.getByRole('dialog', { name: 'Add Domain' });
    await addDomain.getByLabel('Domain name').fill('new-fixture-domain.test');
    await chooseOption(addDomain, 'Vendor', domainVendor.vendorName);
    await chooseOption(addDomain, 'Product', domainProduct.productName);
    await addDomain.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('INR');
    await addDomain.getByRole('button', { name: 'Save Domain', exact: true }).click();
    await expect(page.getByText('Domain draft saved.', { exact: true })).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search domains' }).fill('new-fixture-domain.test');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('button', { name: 'Edit new-fixture-domain.test' }).click();
    const editDomain = page.getByRole('dialog', { name: 'Edit Domain' });
    await expect(editDomain.getByRole('combobox', { name: 'Currency', exact: true })).toHaveValue('INR');
    await expect(editDomain.getByLabel('Monthly amount', { exact: true })).toHaveValue('');
    await editDomain.getByLabel('Domain name').fill('updated-fixture-domain.test');
    await editDomain.getByRole('button', { name: 'Save Draft' }).click();
    await expect(editDomain).not.toBeVisible();
    expect(state.writes.slice(-2).map(({ path, method }) => [path, method])).toEqual([
        ['/subscriptions/domains', 'POST'], ['/subscriptions/domains/200', 'PATCH'],
    ]);
    expect(state.writes.slice(-2).map(({ payload }) => payload.sourceCost)).toEqual([{ currency: 'INR' }, { currency: 'INR' }]);
});

test('Manager vendor and product catalogs expose View, Search and Filter without mutation controls', async ({ page }) => {
    const state = await setup(page);
    await page.goto(home + '/vendors');
    const list = page.getByRole('table', { name: 'Vendor directory' });
    await expect(list.getByText(vendor.vendorName)).toBeVisible();
    await expect(page.getByRole('button', { name: /add vendor|edit|activate|deactivate/i })).toHaveCount(0);
    await list.getByRole('button', { name: 'View ' + vendor.vendorName }).click();
    await expect(page.getByRole('dialog', { name: vendor.vendorName })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('searchbox', { name: 'Search vendors' }).fill('Former Supplier');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(list.locator('tbody > tr')).toHaveCount(1);
    await expect(list.getByText('Former Supplier')).toBeVisible();
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption({ label: 'Active' });
    await expect(list.locator('tbody > tr')).toHaveCount(0);

    for (const [path, tableName] of [['products', 'Product catalog'], ['product-categories', 'Product category catalog']]) {
        await page.goto(home + '/' + path);
        await page.getByRole('table', { name: tableName }).getByRole('button', { name: /^View / }).click();
        const detail = page.getByRole('dialog');
        await expect(detail.getByText('Software', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: /add (product|category)|edit|activate|deactivate/i })).toHaveCount(0);
    }
    expect(state.calls.filter(call => call.method !== 'GET')).toEqual([]);
});

test('Business Users cannot navigate directly to the Manager workspace or load Manager API data', async ({ page }) => {
    const state = await setup(page, business);
    await page.goto(home + '/subscriptions/domains');
    await expect(page).toHaveURL(/\/dashboard\/business-user$/);
    await expect(page.getByRole('heading', { name: 'Business User Dashboard' })).toBeVisible();
    expect(state.calls.some(call => call.path === '/dashboards/it-manager' || call.path.startsWith('/subscriptions'))).toBe(false);
});
