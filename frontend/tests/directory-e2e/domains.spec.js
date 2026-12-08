import { expect, test } from '@playwright/test';
import { staffDashboardGrants } from '../staff-dashboard-fixture.js';
import { catalogChoices } from './catalog-choices.fixture.js';

const allUrl = '/dashboard/admin/subscriptions';
const domainsUrl = allUrl + '/domains';
const vendors = [
    { id: 61, vendorName: 'GoDaddy', status: 'active' },
    { id: 62, vendorName: 'Hostinger PTE', status: 'active' },
    { id: 63, vendorName: 'Additional Registrar', status: 'active' },
];
const products = vendors.map((vendor, index) => ({
    id: index + 71,
    vendorId: vendor.id,
    vendorName: vendor.vendorName,
    productName: index === 2 ? 'Domain Registration Plus' : 'Domain Registration',
    categoryName: 'Domain Registration',
    status: 'active',
}));
const columns = ['Domain Name', 'Vendor', 'Billing Cycle', 'Department', 'Monthly Equivalent Cost',
    'Renewal Date', 'Status', 'Actions'];
const nextRenewal = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);

const employeeBuh = { id: 5, name: 'Rathinavel', status: 'Active' };
const employeeDivisions = [
    { id: 3, divisionName: 'Power Engineering (L)', buh: employeeBuh, status: 'active' },
    { id: 4, divisionName: 'Other fixture division', buh: employeeBuh, status: 'active' },
];
const employeeDepartments = [
    { id: 32, departmentName: 'Research & Development (L)', division: employeeDivisions[0], buh: employeeBuh, status: 'active' },
    { id: 33, departmentName: 'Operations fixture', division: employeeDivisions[0], buh: employeeBuh, status: 'active' },
    { id: 34, departmentName: 'Other fixture department', division: employeeDivisions[1], buh: employeeBuh, status: 'active' },
];
const employeeChoices = [
    { id: 101, fullName: 'Research Fixture', employeeCode: 'EMP-101', buhId: 5, divisionId: 3, departmentId: 32 },
    { id: 102, fullName: 'Operations Fixture', employeeCode: 'EMP-102', buhId: 5, divisionId: 3, departmentId: 33 },
    { id: 103, fullName: 'Other Division Fixture', employeeCode: 'EMP-103', buhId: 5, divisionId: 4, departmentId: 34 },
    { id: 104, fullName: 'Other BUH Fixture', employeeCode: 'EMP-104', buhId: 7, divisionId: 8, departmentId: 19 },
];
const longDomain = 'g-d-01-deliberately-long-domain-name-for-mobile-overflow.example';

function domainRow(index, vendor, product, options = {}) {
    const name = options.name ?? 'domain-' + index + '.example';
    return {
        id: index, domainId: index, subscriptionName: name, domainName: name, sourceIdentifier: name,
        vendorId: vendor.id, vendorName: vendor.vendorName, productId: product.id, productName: product.productName,
        categoryName: product.categoryName, productCategoryName: product.categoryName, internalNotes: 'Saved domain note',
        subscriptionReferenceId: null, renewalDate: options.renewalDate ?? null, revision: 'domain-test-' + index,
        expenseClassification: 'COS', sourceCost: { currency: 'USD', monthlyAmount: '12.50' }, cost: options.cost ?? null,
        sourceMonthlyEstimate: options.status === 'active' || options.missingEstimate ? null
            : { currency: 'INR', amount: '120.50', verified: false },
        verifiedMonthlyCost: options.verifiedMonthlyCost ?? null,
        billingCycle: options.billingCycle ?? 'yearly', status: options.status ?? 'draft',
        scopeType: 'unassigned', scopeId: null, buhId: null, buhCode: null, buhHeadName: null,
        divisionId: null, divisionName: null, departmentId: null, departmentName: null,
    };
}

function originalDomains() {
    return [
        ...Array.from({ length: 24 }, (_, index) => domainRow(100 + index, vendors[0], products[0], {
            name: index === 0 ? longDomain : 'g-d-' + String(index + 1).padStart(2, '0') + '.example',
            billingCycle: index === 23 ? 'two_year' : 'yearly',
            status: index === 23 ? 'active' : 'draft',
            renewalDate: index === 23 ? nextRenewal : null,
            ...(index === 23 && {
                cost: { currency: 'INR', totalAmount: '21107.92', monthlyEquivalent: '879.50' },
                verifiedMonthlyCost: { currency: 'INR', amount: '879.50' },
            }),
        })),
        ...Array.from({ length: 7 }, (_, index) => domainRow(200 + index, vendors[1], products[1], {
            name: 'host-' + String(index + 1).padStart(2, '0') + '.example',
            missingEstimate: index === 6,
        })),
    ];
}

const isDomain = item => item.categoryName === 'Domain Registration';

function directory(table, query) {
    const q = (query.q ?? '').toLowerCase();
    const all = table.filter(isDomain).sort((left, right) => left.domainName.localeCompare(right.domainName));
    const filtered = all.filter(item =>
        (!q || item.domainName.toLowerCase().includes(q)) &&
        (!query.vendorId || item.vendorId === Number(query.vendorId)) &&
        (!query.billingCycle || item.billingCycle === query.billingCycle) &&
        (!query.status || item.status === query.status));
    const pageSize = Number(query.pageSize) || 15;
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const page = Math.min(Number(query.page) || 1, totalPages);
    const items = filtered.slice(pageSize * (page - 1), pageSize * page)
        .map(({ sourceIdentifier: _sourceIdentifier, ...item }) => item);
    const byVendor = vendors.flatMap(vendor => {
        const count = all.filter(item => item.vendorId === vendor.id).length;
        return count ? [{ id: vendor.id, name: vendor.vendorName, count }] : [];
    });
    return {
        items,
        pagination: { page, pageSize, total: filtered.length, totalPages },
        summary: { total: all.length, upcomingRenewals: all.filter(item => item.renewalDate === nextRenewal).length, byVendor },
    };
}

async function useDomainResponses(page, role = 'admin') {
    const user = { id: 'domains-test', email: 'domains@example.test', displayName: 'Domains test user', role };
    const workspace = role === 'it_manager' ? 'it-manager' : 'admin';
    const state = { domains: originalDomains(), reads: [], detailReads: [], writes: [], catalogs: 0, unavailable: false, canEdit: true,
        readiness: new Map(), detailUnavailable: false,
        otherServices: [
            { id: 901, subscriptionName: 'Website fixture', vendorName: 'WIX', productName: 'Website Subscription',
                categoryName: 'Website Services', status: 'draft' },
            { id: 902, subscriptionName: 'Software fixture', vendorId: 61, vendorName: 'GoDaddy', productName: 'Software licence',
                categoryName: 'Software', status: 'draft' },
        ],
    };
    const records = () => [...state.otherServices, ...state.domains];
    const root = '/subscriptions/domains';
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const method = request.method();
        const url = new URL(request.url());
        const endpoint = url.pathname.slice('/api/v1'.length);
        const send = (data, status = 200) => route.fulfill({ status, json: data });
        const actions = { create: state.canEdit, edit: state.canEdit, preparePurchase: state.canPrepare,
            activateDomain: state.canActivate };
        if (endpoint === '/auth/me') return send({ user, passwordChangeRequired: false });
        if (endpoint === '/dashboards/' + workspace) return send({ user, role, capabilities: staffDashboardGrants[role] });
        if (endpoint === '/auth/csrf') return send({ csrfToken: 'domains-test-csrf' });
        if (endpoint === '/notifications') return send({ items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } });
        if (endpoint === '/subscriptions' && method === 'GET') return send({ items: records().filter(row => !isDomain(row)), actions });
        if (endpoint === '/subscriptions/catalog' && method === 'GET') {
            return send({ vendors: [vendors[0]], products: [
                { id: 81, vendorId: 61, productName: 'Software licence', status: 'active' },
            ] });
        }
        if (endpoint === '/org/buh') return send({ items: [employeeBuh] });
        if (endpoint === '/org/divisions') return send({ items: employeeDivisions });
        if (endpoint === '/org/departments') return send({ items: employeeDepartments });
        if (endpoint === root + '/catalog' && method === 'GET') {
            state.catalogs++;
            const scope = url.searchParams.get('scopeType');
            const scopeId = Number(url.searchParams.get('scopeId'));
            const q = (url.searchParams.get('q') ?? '').toLowerCase();
            const owners = employeeChoices.filter(item => (!scope || scope === 'organization' || item[scope + 'Id'] === scopeId)
                && [item.fullName, item.employeeCode].some(value => value.toLowerCase().includes(q)));
            if (url.searchParams.get('kind') === 'owners') return send({ items: owners, pagination: { page: 1, hasNext: false } });
            return send(catalogChoices(url.searchParams, { vendors, products }));
        }
        if (endpoint === root && method === 'GET') {
            const query = Object.fromEntries(url.searchParams);
            state.reads.push(query);
            if (state.unavailable) return send({ error: { code: 'UNAVAILABLE', message: 'Domains are temporarily unavailable.' } }, 503);
            return send({ ...directory(records(), query), actions });
        }
        if (endpoint === '/subscriptions/123/financial' && method === 'GET') {
            const period = {
                id: 123, effectiveFrom: '2026-12-01', serviceStart: '2026-12-02', serviceEnd: '2028-12-01',
                planName: 'Registrar fixture plan', purchaseOrderNumber: 'DOMAIN-PO-123', maximumAllowedUsers: 3,
                billingCycle: 'two_year', pricingModel: 'fixed', currency: 'INR', fixedPrice: '21107.92',
                totalAmount: '21107.92', contractualRecurringCost: '21107.92', discountAmount: 0,
            };
            return send({ subscriptionId: 123, history: [period], invoiceTotals: [], current: period });
        }
        if (endpoint === '/subscriptions/123/approval-history') return send({ items: [{
            id: 24, requestType: 'renewal', status: 'approved', requestedAmount: '21107.92', currency: 'INR',
            decisionActorName: 'Domain approver', history: [],
        }] });
        if (endpoint === '/subscriptions/123/financial-adjustments') {
            return send({ items: [], actions: { record: false } });
        }
        if (endpoint === '/subscriptions/123/documents') return send({ items: [], actions: { upload: false } });
        if (endpoint === '/renewals') {
            expect(url.searchParams.get('q')).toBe('g-d-24.example');
            return send({ items: [{
                termId: 124, subscriptionId: 123, subscriptionName: 'g-d-24.example', vendorName: 'GoDaddy',
                renewalDate: nextRenewal, renewalStatus: 'renewed',
            }], summary: {}, pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1 } });
        }
        if (endpoint === '/subscriptions/123/invoices' && method === 'GET') {
            return send({ items: [{ id: 12, invoiceNumber: 'DOMAIN-INVOICE-123', invoiceDate: '2026-12-02',
                currency: 'INR', amount: '21107.92', paymentStatus: 'unpaid' }], actions: { record: false, pay: false } });
        }
        const lifecycle = /^\/subscriptions\/(\d+)\/(lifecycle|cancel)$/.exec(endpoint);
        if (lifecycle) {
            const item = state.domains.find(record => record.id === Number(lifecycle[1]));
            if (lifecycle[2] === 'cancel') {
                expect(method).toBe('POST');
                expect(request.headers()['x-csrf-token']).toBe('domains-test-csrf');
                state.writes.push({ method, action: 'cancel', id: item.id, body: request.postDataJSON() });
                item.status = 'cancelled';
            }
            return send({ status: item.status, actions: { cancel: item.status === 'active' },
                impact: { cancellationDate: nextRenewal, financialThroughDate: nextRenewal } });
        }
        if (endpoint === '/subscriptions/200/activate-license-purchase' && method === 'POST') {
            const domain = state.domains.find(item => item.id === 200);
            expect(domain.purchaseApprovalStatus).toBe('approved');
            expect(request.headers()['x-csrf-token']).toBe('domains-test-csrf');
            const body = request.postDataJSON();
            expect(body).toEqual({ revision: domain.revision });
            state.writes.push({ method, action: 'activate', id: domain.id, body });
            domain.status = 'active';
            return send({ item: { subscriptionId: domain.id, status: domain.status, purchasedQuantity: 0,
                poolId: null, financialPeriodId: null } });
        }
        const id = endpoint.startsWith(root + '/') ? Number(endpoint.slice(root.length + 1)) : null;
        const current = state.domains.find(item => item.id === id);
        if (id && method === 'GET') {
            state.detailReads.push(id);
            if (state.detailUnavailable) return send({ error: { code: 'UNAVAILABLE', message: 'Draft reasons are temporarily unavailable.' } }, 503);
            if (!current) return send({ error: { code: 'NOT_FOUND', message: 'Domain not found.' } }, 404);
            const sourceEntries = current.billingCycle === 'two_year'
                ? [{ sourceKey: 'ROW-024', billingCycle: '2 Year', twoYear: '21107.92', yearlyInrAmount: '10553.96' }]
                : undefined;
            return send({ item: { ...current, sourceEntries, purchaseReadiness: state.readiness.get(id) }, actions });
        }
        if ((endpoint === root && method === 'POST') || (id && method === 'PATCH')) {
            expect(request.headers()['x-csrf-token']).toBe('domains-test-csrf');
            const draft = request.postDataJSON();
            const product = products.find(item => item.id === draft.productId && (draft.vendorId == null || item.vendorId === draft.vendorId));
            const vendor = vendors.find(item => item.id === product?.vendorId);
            expect(vendor).toBeTruthy();
            expect(product).toBeTruthy();
            expect(method === 'POST' || current?.status === 'draft').toBe(true);
            if (method === 'POST' && state.domains.some(item => item.subscriptionName === draft.subscriptionName
                && item.vendorId === vendor.id && item.productId === draft.productId
                && item.scopeType === draft.scopeType && item.scopeId === draft.scopeId)) {
                return send({ error: { code: 'SUBSCRIPTION_ALREADY_EXISTS', message: 'Open the existing record.' } }, 409);
            }
            state.writes.push({ method, id, draft });
            const department = draft.scopeType === 'department' ? employeeDepartments.find(row => row.id === draft.scopeId) : null;
            const owner = employeeChoices.find(employee => employee.id === draft.ownerEmployeeId);
            const item = {
                ...domainRow(id ?? 301, vendor, product, { name: draft.subscriptionName, missingEstimate: !draft.sourceCost?.monthlyAmount }),
                billingCycle: draft.billingCycle,
                ...(!current ? {} : { sourceIdentifier: current.sourceIdentifier }),
                scopeId: draft.scopeId, scopeType: draft.scopeType, sourceCost: draft.sourceCost,
                ...(department && { departmentId: department.id, departmentName: department.departmentName,
                    divisionId: department.division.id, buhId: department.buh.id }),
                ...(owner && { ownerEmployeeId: owner.id, ownerName: owner.fullName }),
            };
            state.domains = [...state.domains.filter(row => row.id !== item.id), item];
            return send({ item }, method === 'POST' ? 201 : 200);
        }
        throw new Error('Unexpected Domains fixture request ' + method + ' ' + endpoint);
    });
    return state;
}

const tableOf = page => page.getByRole('table', { name: 'Domain directory', exact: true });
const rowsOf = page => tableOf(page).locator('tbody tr');

async function expectCards(page, counts) {
    for (const [index, label] of ['Total Domains', 'GoDaddy Domains', 'Hostinger Domains', 'Upcoming Renewals'].entries()) {
        const card = page.getByText(label, { exact: true }).locator('..');
        await expect(card.locator('dd').first()).toHaveText(String(counts[index]));
    }
}

async function searchDomains(page, term) {
    await page.getByRole('searchbox', { name: 'Search domains', exact: true }).fill(term);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
}


async function chooseOption(scope, label, option, search = typeof option === 'string' ? option : '') {
    const box = scope.getByRole('combobox', { name: label, exact: true });
    await box.fill(search);
    await scope.getByRole('listbox', { name: label, exact: true })
        .getByRole('option', typeof option === 'string' ? { name: option, exact: true } : { name: option }).click();
}

test('Domains uses category data, summary counts, server filters and pagination with mobile overflow contained', async ({ page }) => {
    const state = await useDomainResponses(page);
    await page.goto(domainsUrl);
    const table = tableOf(page);
    await expect(page.getByRole('heading', { name: 'Domains', exact: true })).toBeVisible();
    const link = page.getByRole('link', { name: 'Domains', exact: true });
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(link.locator('svg.lucide-globe')).toHaveAttribute('aria-hidden', 'true');
    const subscriptionsNav = page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('list')
        .filter({ has: page.getByRole('link', { name: 'All Subscriptions', exact: true }) });
    await expect(subscriptionsNav.getByRole('link')).toHaveText([
        'All Subscriptions', 'Cost Allocation', 'Domains', 'Approval Requests', 'Renewals',
    ]);
    await expectCards(page, [31, 24, 7, 1]);
    await expect(table.getByRole('columnheader')).toHaveText(columns);
    await expect(rowsOf(page)).toHaveCount(15);
    await expect(table.getByRole('cell', { name: 'Website fixture', exact: true })).toHaveCount(0);
    await expect(table.getByRole('cell', { name: 'Software fixture', exact: true })).toHaveCount(0);
    const firstRow = table.getByRole('row').filter({ hasText: longDomain });
    await expect(firstRow.getByRole('cell').nth(4)).toContainText('\u20b9120.50 / month \u00b7 Unverified estimate');
    await expect(firstRow.getByRole('cell').nth(5)).toContainText('Not set');
    const view = firstRow.getByRole('button', { name: 'View ' + longDomain });
    const edit = firstRow.getByRole('button', { name: 'Edit ' + longDomain });
    await expect(view.locator('svg.lucide-eye')).toHaveAttribute('aria-hidden', 'true');
    await expect(edit.locator('svg.lucide-pencil')).toHaveAttribute('aria-hidden', 'true');

    const pagination = page.getByRole('navigation', { name: /Pagination/i });
    await pagination.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(pagination.getByRole('button', { name: 'Page 2', exact: true })).toHaveAttribute('aria-current', 'page');
    expect(state.reads.at(-1)).toMatchObject({ page: '2' });
    await pagination.getByRole('button', { name: 'Page 3', exact: true }).click();
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(table.getByRole('cell', { name: 'host-07.example', exact: true })).toBeVisible();
    await expect(rowsOf(page).first().getByRole('cell').nth(4)).toContainText('Not set');

    await page.getByRole('combobox', { name: 'Vendor', exact: true }).selectOption({ label: 'GoDaddy' });
    await expect(rowsOf(page)).toHaveCount(15);
    expect(Number(state.reads.at(-1).page ?? 1)).toBe(1);
    expect(state.reads.at(-1)).toMatchObject({ vendorId: '61' });
    await page.getByRole('combobox', { name: 'Billing cycle', exact: true }).selectOption('two_year');
    await expect(table.getByRole('cell', { name: 'g-d-24.example', exact: true })).toBeVisible();
    expect(state.reads.at(-1)).toMatchObject({ vendorId: '61', billingCycle: 'two_year' });
    await expect(table.getByRole('cell', { name: nextRenewal, exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: '\u20b9879.50 / month', exact: true })).toBeVisible();
    await expect(table.getByText('21,107.92', { exact: false })).toHaveCount(0);
    await table.getByRole('button', { name: 'View g-d-24.example', exact: true }).click();
    const contract = page.getByRole('dialog', { name: 'g-d-24.example', exact: true });
    await expect(contract.getByText('Domain ID', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('123');
    for (const [label, value] of [['Vendor', 'GoDaddy'], ['Product', 'Domain Registration'], ['Billing Cycle', '2 years'],
        ['Monthly Equivalent Cost', '\u20b9879.50 / month'], ['Renewal Date', nextRenewal], ['Status', 'Active']]) {
        await expect(contract.getByText(label, { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(value);
    }
    const displayedLabels = (await contract.locator('dt, summary').allTextContents()).map(label => label.toLowerCase());
    for (const label of ['Additional Details', 'Plan', 'Plan Name', 'Subscription Owner', 'Product Category',
        'Subscription Description', 'Subscription Reference ID', 'External Vendor Account ID', 'Responsible IT Manager',
        'Billing Start Date', 'Subscription Start Date', 'Subscription End Date', 'Auto Renewal',
        'Renewal Notice Period (days)', 'Maximum Allowed Users', 'Purchase Order Number', 'Vendor Portal URL', 'Internal Notes']) {
        expect(displayedLabels).not.toContain(label.toLowerCase());
    }
    await expect(contract.getByText('BUH', { exact: true })).toBeVisible();
    await expect(contract.locator('dt', { hasText: /^Division$/ })).toBeVisible();
    await expect(contract.getByText('Finance Terms', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('COS');
    await expect(contract.getByRole('link', { name: 'Open Cost Allocation' }))
        .toHaveAttribute('href', '/dashboard/admin/subscriptions/cost-allocation?subscriptionId=123');
    const original = contract.getByRole('table', { name: 'Source entries (1)', exact: true });
    await expect(original.getByText('\u20b921,107.92 / 2 years', { exact: true })).toBeVisible();
    await expect(original.getByText('\u20b910,553.96 / year', { exact: true })).toBeVisible();
    await expect(contract.getByRole('tab')).toHaveText(['Overview', 'Renewal History', 'Documents']);
    await contract.getByRole('button', { name: 'Financial details', exact: true }).click();
    const posted = contract.getByRole('region', { name: 'Current posted financial period' });
    await expect(posted.getByText('Total amount', { exact: true }).locator('xpath=following-sibling::dd'))
        .toHaveText('\u20b921,107.92 / 2 years');
    await expect(posted.getByText('Discount', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('\u20b90.00');
    await expect(posted.getByText('Tax amount', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('\u2014');
    await contract.getByText('2026-12-01 onward', { exact: true }).click();
    await expect(contract.getByText(/^(?:Plan|Service start|Service end|Purchase order number|Maximum allowed users)$/iu)).toHaveCount(0);
    await expect(contract.getByText(/Registrar fixture plan|DOMAIN-PO-123/u)).toHaveCount(0);
    await contract.getByText('Invoices', { exact: true }).click();
    const invoice = contract.getByRole('region', { name: 'Invoice DOMAIN-INVOICE-123' });
    await expect(invoice.getByText('\u20b921,107.92', { exact: true })).toBeVisible();
    await expect(invoice.getByText('Unpaid', { exact: true })).toBeVisible();
    await expect(contract.getByRole('button', { name: /Record invoice|Mark invoice paid/ })).toHaveCount(0);
    await contract.getByText('Financial adjustments', { exact: true }).click();
    await expect(contract.getByText('No financial adjustments recorded.')).toBeVisible();
    await contract.getByRole('tab', { name: 'Renewal History', exact: true }).click();
    await expect(contract.getByRole('link', { name: 'Request #24', exact: true }))
        .toHaveAttribute('href', '/dashboard/admin/subscriptions/approval-requests?requestId=24');
    await expect(contract.getByText('Domain approver', { exact: true })).toBeVisible();
    await contract.getByRole('tab', { name: 'Documents', exact: true }).click();
    await expect(contract.getByText('No documents have been uploaded.')).toBeVisible();
    await contract.getByRole('button', { name: 'Close details', exact: true }).click();
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption({ label: 'Draft' });
    await expect(page.getByText('No domains found.', { exact: true })).toBeVisible();
    expect(state.reads.at(-1)).toMatchObject({ status: 'draft', billingCycle: 'two_year', vendorId: '61' });
    await expectCards(page, [31, 24, 7, 1]);

    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await searchDomains(page, 'HOST-07');
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(table.getByRole('cell', { name: 'host-07.example', exact: true })).toBeVisible();
    expect(state.reads.at(-1).q.toLowerCase()).toBe('host-07');
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();

    await page.setViewportSize({ width: 375, height: 850 });
    await page.reload();
    await expect(rowsOf(page)).toHaveCount(15);
    const region = page.getByRole('region', { description: 'Scroll to see more columns' });
    expect(await region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const nameCell = firstRow.getByRole('cell', { name: longDomain, exact: true });
    const wordStyle = await nameCell.evaluate(cell => {
        const { overflowWrap, wordBreak } = getComputedStyle(cell);
        return { overflowWrap, wordBreak };
    });
    expect(wordStyle.overflowWrap).not.toBe('anywhere');
    expect(wordStyle.wordBreak).not.toBe('break-all');
    expect((await view.boundingBox()).y).toBe((await edit.boundingBox()).y);
});

test('Domains shows illustrative amounts and renewals inline alongside genuine Draft fields and actions', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-08T12:00:00Z'));
    const state = await useDomainResponses(page);
    state.canPrepare = true;
    state.canActivate = true;
    state.domains.find(item => item.id === 104).renewalDate = '2027-09-30';
    state.domains.find(item => item.id === 201).status = 'pending_approval';
    const savedDomains = structuredClone(state.domains);
    await page.goto(domainsUrl);
    const draftName = 'g-d-05.example';
    const draft = rowsOf(page).filter({ hasText: draftName });
    const statusOf = row => row.getByRole('cell').nth(6);
    const status = page.getByRole('combobox', { name: 'Status', exact: true });
    const upcoming = page.getByText('Upcoming Renewals', { exact: true }).locator('..');
    await expect(page.getByText('DEMO labels mark illustrative values for Draft domains.', { exact: true })).toBeVisible();
    await expect(statusOf(draft).getByText('Draft', { exact: true })).toBeVisible();
    await expect(statusOf(draft).getByText(/Active/u)).toHaveCount(0);
    await expect(draft.getByRole('cell').nth(4)).toContainText('\u20b9120.50 / month \u00b7 Unverified estimate');
    await expect(draft.getByRole('cell').nth(4).getByText('\u20b9120.50 / month \u00b7 DEMO', { exact: true })).toBeVisible();
    await expect(draft.getByRole('cell').nth(5)).toContainText('2027-09-30');
    await expect(draft.getByRole('cell').nth(5).getByText('2026-12-28 \u00b7 DEMO', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /DEMO preview/iu })).toHaveCount(0);
    await expect(page.getByRole('region', { name: /Renewal preview/iu })).toHaveCount(0);
    await expect(status.getByRole('option', { name: 'Active \u00b7 DEMO', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Domain', exact: true })).toBeEnabled();
    await expect(draft.getByRole('button', { name: 'Edit ' + draftName, exact: true })).toBeEnabled();
    await expect(draft.getByRole('button', { name: 'Opening Purchase for ' + draftName, exact: true })).toBeEnabled();
    await expect(draft.getByRole('button', { name: 'Why Draft? for ' + draftName, exact: true })).toBeEnabled();
    await draft.getByRole('button', { name: 'View ' + draftName, exact: true }).click();
    const real = page.getByRole('dialog', { name: draftName, exact: true });
    await expect(real.getByText('Status', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('Draft');
    await expect(real.getByText('Renewal Date', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('2027-09-30');
    await expect(real.getByText('Simulated status', { exact: true })).toHaveCount(0);
    await real.getByRole('button', { name: 'Close details', exact: true }).click();
    await page.reload();
    await expect(page).toHaveURL(new RegExp(domainsUrl + '$', 'u'));
    await expect(draft.getByRole('cell').nth(5).getByText('2026-12-28 \u00b7 DEMO', { exact: true })).toBeVisible();

    await status.selectOption({ label: 'Draft' });
    await page.getByRole('combobox', { name: 'Vendor', exact: true }).selectOption({ label: 'GoDaddy' });
    await page.getByRole('combobox', { name: 'Billing cycle', exact: true }).selectOption('yearly');
    await searchDomains(page, draftName);
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(upcoming.locator('dd').first()).toHaveText('1');
    await expect(upcoming.getByText('DEMO \u00b7 1 in the next 90 days', { exact: true })).toBeVisible();
    expect(state.reads).toContainEqual(expect.objectContaining({
        status: 'draft', vendorId: '61', billingCycle: 'yearly', q: draftName,
    }));

    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await status.selectOption({ label: 'Pending approval' });
    const pending = rowsOf(page).filter({ hasText: 'host-02.example' });
    await expect(statusOf(pending)).toHaveText('Pending approval');
    await expect(pending.getByText(/\u00b7 DEMO/u)).toHaveCount(0);
    await expect(pending.getByRole('button', { name: 'Verify & Activate host-02.example', exact: true })).toBeEnabled();
    await status.selectOption({ label: 'Active' });
    const active = rowsOf(page).filter({ hasText: 'g-d-24.example' });
    await expect(statusOf(active)).toHaveText('Active');
    await expect(active.getByRole('cell').nth(4)).toHaveText('\u20b9879.50 / month');
    await expect(active.getByRole('cell').nth(5)).toHaveText(nextRenewal);
    await expect(active.getByText(/\u00b7 DEMO/u)).toHaveCount(0);
    expect(state.domains).toEqual(savedDomains);
    expect(state.writes).toHaveLength(0);
});

test('Why Draft opens the selected genuine Draft reasons without changing purchase actions or data', async ({ page }) => {
    const state = await useDomainResponses(page);
    const draftName = 'g-d-05.example';
    const draftId = 104;
    state.detailUnavailable = true;
    state.domains.find(item => item.id === 105).status = 'archived';
    state.domains.find(item => item.id === 201).status = 'pending_approval';
    state.readiness.set(draftId, {
        missing: 3, total: 4, complete: 1,
        items: [
            { key: 'startDate', label: 'Registration date', done: false, detail: 'Enter the actual registration date in Edit Domain.', owner: 'requester' },
            { key: 'documents', label: 'Actual invoice evidence', done: false, detail: 'Attach the supplier invoice to its record in Invoices.', owner: 'finance' },
            { key: 'approvalPolicy', label: 'Purchase approval configured', done: false, detail: 'An IT Admin must configure an eligible purchase approver in Application Settings.', owner: 'admin' },
            { key: 'billingCycle', label: 'Billing cycle', done: true, detail: 'Saved yearly cycle.', owner: 'requester' },
        ],
    });
    const savedDomains = structuredClone(state.domains);
    await page.goto(domainsUrl);
    const draft = rowsOf(page).filter({ hasText: draftName });
    const whyDraft = draft.getByRole('button', { name: 'Why Draft? for ' + draftName, exact: true });
    await expect(whyDraft).toBeVisible();
    await expect(draft.getByRole('button', { name: 'Edit ' + draftName, exact: true })).toBeEnabled();
    await expect(rowsOf(page).filter({ hasText: 'g-d-06.example' }).getByRole('button', { name: /^Why Draft\?/u })).toHaveCount(0);
    expect(state.detailReads).toEqual([]);

    await whyDraft.click();
    const dialog = page.getByRole('dialog', { name: 'Why Draft? \u00b7 ' + draftName, exact: true });
    await expect(dialog.getByRole('alert')).toContainText('temporarily unavailable');
    const failedReads = state.detailReads.length;
    expect(failedReads).toBeGreaterThan(0);
    state.detailUnavailable = false;
    await dialog.getByRole('button', { name: /Retry/u }).click();
    for (const [label, detail, owner] of [
        ['Registration date', 'Enter the actual registration date in Edit Domain.', 'Requester'],
        ['Actual invoice evidence', 'Attach the supplier invoice to its record in Invoices.', 'Finance'],
        ['Purchase approval configured', 'An IT Admin must configure an eligible purchase approver in Application Settings.', 'IT Admin'],
    ]) {
        const reason = dialog.getByRole('listitem').filter({ hasText: label });
        await expect(reason.getByText(detail, { exact: true })).toBeVisible();
        await expect(reason.getByText(owner, { exact: true })).toBeVisible();
    }
    await expect(dialog.getByText('3 of 4 saved checks still need attention.', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Saved yearly cycle.', { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button')).toHaveCount(1);
    expect(state.detailReads.length).toBeGreaterThan(failedReads);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    const status = page.getByRole('combobox', { name: 'Status', exact: true });
    for (const [label, name] of [['Active', 'g-d-24.example'], ['Pending approval', 'host-02.example']]) {
        await status.selectOption({ label });
        const row = rowsOf(page).filter({ hasText: name });
        await expect(row).toBeVisible();
        await expect(row.getByRole('button', { name: /^Why Draft\?/u })).toHaveCount(0);
    }
    await status.selectOption({ label: 'Draft' });
    await expect(draft.getByText('Draft', { exact: true })).toBeVisible();
    await expect(draft.getByText(/Active/u)).toHaveCount(0);
    await whyDraft.click();
    await expect(dialog.getByText('Actual invoice evidence', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Simulated status', { exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const firstChecklist = state.readiness.get(draftId);
    state.readiness.set(draftId, { missing: 0, complete: firstChecklist.total, total: firstChecklist.total,
        items: firstChecklist.items.map(item => ({ ...item, done: true })) });
    await whyDraft.click();
    await expect(dialog.getByText('All saved checks are complete. The domain is still Draft until activation is completed.',
        { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button')).toHaveText(['Close']);
    expect(new Set(state.detailReads)).toEqual(new Set([draftId]));
    expect(state.domains).toEqual(savedDomains);
    expect(state.writes).toHaveLength(0);
});

test('IT Manager sees inline DEMO beside a genuine Draft and permitted actions', async ({ page }) => {
    const state = await useDomainResponses(page, 'it_manager');
    state.canPrepare = true;
    await page.goto('/dashboard/it-manager/subscriptions/domains');
    const row = rowsOf(page).filter({ hasText: 'g-d-05.example' });
    await expect(row.getByText('Draft', { exact: true })).toBeVisible();
    await expect(row.getByText(/Active/u)).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Edit g-d-05.example', exact: true })).toBeEnabled();
    await expect(row.getByRole('button', { name: 'Opening Purchase for g-d-05.example', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: /DEMO preview/iu })).toHaveCount(0);
    expect(state.writes).toHaveLength(0);
});

test('Add, View and Edit use a domain-only catalog and scoped mutations while All Subscriptions keeps other services', async ({ page }) => {
    const state = await useDomainResponses(page);
    await page.goto(domainsUrl);
    const addButton = page.getByRole('button', { name: 'Add Domain', exact: true });
    await addButton.click();
    const add = page.getByRole('dialog', { name: 'Add Domain', exact: true });
    const vendor = add.getByRole('combobox', { name: 'Vendor', exact: true });
    const product = add.getByRole('combobox', { name: 'Product', exact: true });
    const save = add.getByRole('button', { name: 'Save Domain', exact: true });
    await expect(product).toBeEnabled();
    await expect(add.getByRole('combobox', { name: 'Employee Name', exact: true })).toBeDisabled();
    await expect(add.getByText(/Additional details|Purchase and activation|Subscription configuration|Source cost information/iu)).toHaveCount(0);
    await expect(add.getByRole('combobox', { name: /subscription owner|responsible IT manager/iu })).toHaveCount(0);
    await expect(add.getByRole('combobox', { name: 'Billing cycle', exact: true })).toHaveValue('');
    await expect(add.getByRole('combobox', { name: 'Organizational scope', exact: true })).toHaveValue('unassigned');
    await expect(add.getByRole('combobox', { name: 'Currency', exact: true })).toHaveValue('');
    await expect(add.getByLabel('Monthly amount', { exact: true })).toHaveValue('');
    await save.click();
    await expect(add.getByText('Enter a domain name.', { exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(0);
    await vendor.click();
    const vendorOptions = add.getByRole('listbox', { name: 'Vendor', exact: true });
    await expect(vendorOptions.getByRole('option', { name: 'Additional Registrar', exact: true })).toBeVisible();
    await expect(vendorOptions.getByRole('option', { name: 'WIX', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await product.click();
    const productOptions = add.getByRole('listbox', { name: 'Product', exact: true });
    await expect(productOptions.getByRole('option', { name: 'Domain Registration \u2014 GoDaddy', exact: true })).toBeVisible();
    await expect(productOptions.getByRole('option', { name: 'Domain Registration \u2014 Hostinger PTE', exact: true })).toBeVisible();
    await productOptions.getByRole('option', { name: 'Domain Registration Plus \u2014 Additional Registrar', exact: true }).click();
    await expect(vendor).toHaveValue('');
    await add.getByLabel('Domain name', { exact: true }).fill('aa-new-domain.example');
    await save.click();
    await expect(add).toBeHidden();
    expect(state.writes.at(-1)).toEqual({ method: 'POST', id: null, draft: {
        subscriptionName: 'aa-new-domain.example', productId: 73, billingCycle: null, scopeType: 'unassigned',
        scopeId: null, sourceCost: null,
    } });
    await expectCards(page, [32, 24, 7, 1]);

    const table = tableOf(page);
    const row = table.getByRole('row').filter({ hasText: 'aa-new-domain.example' });
    await expect(row.getByRole('cell', { name: 'Additional Registrar', exact: true })).toBeVisible();
    await expect(row.getByRole('cell').nth(6).getByText('Draft', { exact: true })).toBeVisible();
    const openView = row.getByRole('button', { name: 'View aa-new-domain.example', exact: true });
    await openView.click();
    const view = page.getByRole('dialog', { name: 'aa-new-domain.example', exact: true });
    await expect(view.getByText('Additional Registrar', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(openView).toBeFocused();

    await row.getByRole('button', { name: 'Edit aa-new-domain.example', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Domain', exact: true });
    await expect(edit.getByRole('combobox', { name: 'Vendor', exact: true })).toHaveValue('Additional Registrar');
    await expect(edit.getByRole('combobox', { name: 'Product', exact: true })).toHaveValue('Domain Registration Plus');
    await expect(edit.getByRole('combobox', { name: 'Owner', exact: true })).toBeVisible();
    await expect(edit.getByLabel('Purchase order number', { exact: true })).toBeHidden();
    await edit.getByText('Advanced details', { exact: true }).click();
    await expect(edit.getByLabel('Purchase order number', { exact: true })).toBeVisible();
    await edit.getByLabel('Domain name', { exact: true }).fill('aa-renamed-domain.example');
    await edit.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(edit).toBeHidden();
    expect(state.writes.at(-1)).toMatchObject({ method: 'PATCH', id: 301, draft: {
        subscriptionName: 'aa-renamed-domain.example', vendorId: 63, productId: 73, revision: 'domain-test-301',
    } });
    expect(state.catalogs).toBeGreaterThanOrEqual(2);

    await page.reload();
    await expect(table.getByRole('cell', { name: 'aa-renamed-domain.example', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: 'aa-new-domain.example', exact: true })).toHaveCount(0);
    await addButton.click();
    await add.getByLabel('Domain name', { exact: true }).fill('aa-renamed-domain.example');
    await chooseOption(add, 'Vendor', 'Additional Registrar');
    await product.click();
    await expect(productOptions.getByRole('option')).toHaveText(['Domain Registration Plus']);
    await productOptions.getByRole('option', { name: 'Domain Registration Plus', exact: true }).click();
    await save.click();
    await expect(add.getByText('Open the existing record.', { exact: true })).toBeVisible();
    await expect(add.getByLabel('Domain name', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    expect(state.writes).toHaveLength(2);
    await add.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.goto(allUrl);
    const all = page.getByRole('table', { name: 'Subscription register', exact: true });
    await expect(all.locator('tbody tr')).toHaveCount(2);
    await expect(all.getByRole('cell', { name: 'Website fixture', exact: true })).toBeVisible();
    await expect(all.getByRole('cell', { name: 'Software fixture', exact: true })).toBeVisible();
    await expect(all.getByRole('cell', { name: 'aa-renamed-domain.example', exact: true })).toHaveCount(0);
});


test('Add Domain filters Employee Name by BUH, division and department and saves its owner', async ({ page }) => {
    const state = await useDomainResponses(page);
    await page.goto(domainsUrl);
    await page.getByRole('button', { name: 'Add Domain', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Domain', exact: true });
    const label = 'Employee Name';
    const employee = add.getByRole('combobox', { name: label, exact: true });
    const employeeList = add.getByRole('listbox', { name: label, exact: true });
    const options = employeeList.getByRole('option');
    await expect(employee).toBeDisabled();
    await add.getByRole('combobox', { name: 'Organizational scope', exact: true }).selectOption('department');
    await add.getByRole('combobox', { name: 'BUH', exact: true }).selectOption({ label: 'Rathinavel' });
    await employee.click();
    await expect(options).toHaveText(['Research Fixture (EMP-101)', 'Operations Fixture (EMP-102)', 'Other Division Fixture (EMP-103)']);
    await employeeList.getByRole('option', { name: 'Other Division Fixture (EMP-103)', exact: true }).click();
    await add.getByRole('combobox', { name: 'Division', exact: true }).selectOption({ label: 'Power Engineering (L)' });
    await expect(employee).toHaveValue('');
    await employee.click();
    await expect(options).toHaveText(['Research Fixture (EMP-101)', 'Operations Fixture (EMP-102)']);
    await employeeList.getByRole('option', { name: 'Operations Fixture (EMP-102)', exact: true }).click();
    await add.getByRole('combobox', { name: 'Department', exact: true }).selectOption({ label: 'Research & Development (L)' });
    await expect(employee).toHaveValue('');
    await employee.click();
    await expect(options).toHaveText(['Research Fixture (EMP-101)']);
    await chooseOption(add, label, 'Research Fixture (EMP-101)', 'EMP-101');
    await chooseOption(add, 'Product', 'Domain Registration Plus \u2014 Additional Registrar', 'Domain Registration Plus');
    const name = 'employee-scope-fixture.example';
    await add.getByRole('textbox', { name: 'Domain name', exact: true }).fill(name);
    await add.getByRole('button', { name: 'Save Domain', exact: true }).click();
    await expect(add).toBeHidden();
    expect(state.writes.at(-1).draft).toMatchObject({ productId: 73, scopeType: 'department', scopeId: 32, ownerEmployeeId: 101 });
    expect(state.writes.at(-1).draft).not.toHaveProperty('vendorId');
    await page.reload();
    await page.getByRole('button', { name: 'Edit ' + name, exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Domain', exact: true });
    await expect(edit.getByRole('combobox', { name: 'Owner', exact: true })).toHaveValue('Research Fixture');
    await expect(edit.getByRole('combobox', { name: 'Department', exact: true })).toHaveValue('32');
});

test('Verify & Activate shows the approval blocker and refreshes the approved active domain', async ({ page }) => {
    const state = await useDomainResponses(page);
    const name = 'host-01.example';
    const domain = state.domains.find(item => item.id === 200);
    domain.status = 'pending_approval';
    domain.purchaseApprovalStatus = 'pending';
    state.canActivate = true;

    await page.goto(domainsUrl);
    await searchDomains(page, name);
    const row = tableOf(page).getByRole('row').filter({ hasText: name });
    const action = row.getByRole('button', { name: 'Verify & Activate ' + name, exact: true });
    const activation = page.getByRole('dialog', { name: 'Verify & Activate Domain', exact: true });
    await action.click();
    await expect(activation.getByText(/authorized approver must approve/u)).toBeVisible();
    await expect(activation.getByRole('button', { name: 'Verify & Activate', exact: true })).toHaveCount(0);
    await activation.getByRole('button', { name: 'Close', exact: true }).click();
    expect(state.writes).toEqual([]);

    // The separate Approvals workflow has recorded its authorized decision.
    domain.purchaseApprovalStatus = 'approved';
    await action.click();
    await activation.getByRole('button', { name: 'Verify & Activate', exact: true }).click();
    await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
    await page.reload();
    await searchDomains(page, name);
    await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
    await expect(action).toHaveCount(0);
    expect(state.writes).toEqual([{ method: 'POST', action: 'activate', id: domain.id, body: { revision: domain.revision } }]);
});

test('Admin cancels an active domain through the shared lifecycle transition', async ({ page }) => {
    const state = await useDomainResponses(page);
    await page.goto(domainsUrl);
    await page.getByRole('searchbox').fill('g-d-24');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('button', { name: 'View g-d-24.example' }).click();
    const dialog = page.getByRole('dialog', { name: 'g-d-24.example' });
    await dialog.getByRole('tab', { name: 'Renewal History', exact: true }).click();
    await dialog.getByRole('button', { name: 'Cancel domain', exact: true }).click();
    await dialog.getByRole('checkbox', { name: 'I reviewed the financial impact.' }).check();
    await dialog.getByRole('textbox', { name: 'Reason' }).fill('Retire an unused registration');
    await dialog.getByRole('button', { name: 'Confirm cancel domain' }).click();
    await expect(dialog.getByText('Subscription status saved as Cancelled.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(tableOf(page).getByRole('cell', { name: 'Cancelled', exact: true })).toBeVisible();
    expect(state.writes).toEqual([{ method: 'POST', action: 'cancel', id: 123,
        body: { confirmed: true, reason: 'Retire an unused registration', cancellationDate: nextRenewal } }]);
    await page.getByRole('button', { name: 'View g-d-24.example' }).click();
    await dialog.getByRole('tab', { name: 'Renewal History', exact: true }).click();
    await dialog.getByRole('link', { name: 'Open renewal history' }).click();
    await expect(page.getByRole('searchbox', { name: 'Search renewals' })).toHaveValue('g-d-24.example');
    await expect(page.getByRole('row', { name: /g-d-24\.example.*Renewed/u })).toBeVisible();
});

test('All Subscriptions paginates and filters the non-domain collection', async ({ page }) => {
    const state = await useDomainResponses(page);
    state.otherServices.push(...Array.from({ length: 14 }, (_, index) => ({
        id: 910 + index,
        subscriptionName: 'Future GoDaddy service ' + String(index + 1).padStart(2, '0'),
        vendorId: 61, vendorName: 'GoDaddy', productName: 'Software licence', categoryName: 'Software',
        status: index === 13 ? 'active' : 'draft',
    })));
    await page.goto(allUrl);
    const table = page.getByRole('table', { name: 'Subscription register', exact: true });
    const rows = table.locator('tbody tr');
    await expect(rows).toHaveCount(15);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(table.getByRole('cell', { name: 'Future GoDaddy service 14', exact: true })).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search subscriptions', exact: true }).fill('Future GoDaddy service');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(rows).toHaveCount(14);
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('Active');
    await expect(rows).toHaveCount(1);
    await expect(table.getByRole('cell', { name: 'Future GoDaddy service 14', exact: true })).toBeVisible();
    await page.reload();
    await expect(rows).toHaveCount(15);
    await expect(table.getByRole('cell', { name: longDomain, exact: true })).toHaveCount(0);
});

test('Domains distinguishes unavailable data from an empty result and respects read-only access', async ({ page }) => {
    const state = await useDomainResponses(page);
    state.unavailable = true;
    state.canEdit = false;
    await page.goto(domainsUrl);
    await expect(page.getByRole('alert')).toContainText('Domains are temporarily unavailable.');
    await expect(page.getByText('No domains found.', { exact: true })).toHaveCount(0);

    state.unavailable = false;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(rowsOf(page)).toHaveCount(15);
    const add = page.getByRole('button', { name: 'Add Domain', exact: true });
    if (await add.count()) await expect(add).toBeDisabled();
    const edit = rowsOf(page).first().getByRole('button', { name: /^Edit / });
    if (await edit.count()) await expect(edit).toBeDisabled();
    await expect(rowsOf(page).first().getByRole('button', { name: /^View / })).toBeEnabled();
    expect(state.writes).toHaveLength(0);
});
