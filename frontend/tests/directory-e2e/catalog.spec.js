import { expect, test } from '@playwright/test';
import { catalogChoices } from './catalog-choices.fixture.js';

const home = '/dashboard/admin/vendors-products/';
const user = { id: 'catalog-test', email: 'catalog-test@example.test', displayName: 'Synthetic Catalog Admin', role: 'admin' };
const vendors = Array.from({ length: 16 }, (_, index) => ({
    id: index + 1,
    vendorName: 'Synthetic Vendor ' + String(index + 1).padStart(2, '0'),
    vendorCode: null,
    vendorCategory: index === 0 ? 'Software' : null,
    website: index === 0 ? 'https://synthetic-vendor.example.test' : null,
    status: index === 15 ? 'inactive' : 'active',
    subscriptionCount: index === 0 ? 1 : 0,
    monthlyCost: index === 0 ? [{ currency: 'USD', amount: '14.50' }] : null,
    contacts: [
        {
            id: index + 100, contactName: 'Synthetic Buyer ' + (index + 1),
            contactPhone: index === 0 ? '+00 555 0191' : '+00 555 0100',
            contactEmail: 'buyer' + (index + 1) + '@example.test', isPrimary: true, status: 'active',
        },
    ],
}));
const categories = [
    { id: 1, categoryName: 'Synthetic Software', description: 'Sample catalog classification', status: 'active' },
    { id: 2, categoryName: 'Synthetic Equipment', description: null, status: 'inactive' },
];
const licenseTypes = [{ id: 4, name: 'Fixture named seat' }, { id: 5, name: 'Fixture shared seat' }];
const products = [
    {
        id: 1, productName: 'Synthetic Subscription Tool', vendorId: 1, vendorName: vendors[0].vendorName,
        categoryId: 1, categoryName: categories[0].categoryName, status: 'active', description: null, hasSubscriptions: true,
        productWebsite: null, defaultBillingType: null,
    },
    {
        id: 2, productName: 'Synthetic Rental Service', vendorId: 16, vendorName: vendors[15].vendorName,
        categoryId: 2, categoryName: categories[1].categoryName, status: 'inactive', description: null,
        productWebsite: null, defaultBillingType: null,
    },
];
const subscription = {
    id: 1, subscriptionName: 'Synthetic Monthly Plan', productId: 1, productName: products[0].productName,
    billingCycle: 'monthly', status: 'active', cost: { currency: 'USD', totalAmount: '14.50', monthlyEquivalent: '14.50' },
};

async function useCatalogResponses(page, productFailure, canEdit = true) {
    const state = { calls: [], writes: [], productFailure, items: structuredClone(vendors),
        categories: structuredClone(categories), products: structuredClone(products) };
    const actions = { view: true, edit: canEdit };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        if (path === '/auth/me') {
            return route.fulfill({ json: { user, passwordChangeRequired: false } });
        }
        if (path === '/dashboards/admin') {
            return route.fulfill({ json: { user, role: 'admin', capabilities: ['dashboard.admin.view'] } });
        }
        if (path === '/auth/csrf') {
            return route.fulfill({ json: { csrfToken: 'synthetic-catalog-token' } });
        }
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        state.calls.push(path);
        const match = /^\/vendors\/(\d+)(\/status)?$/.exec(path);
        const vendor = state.items.find(item => String(item.id) === match?.[1]);
        if (method === 'GET' && path === '/vendors') {
            if (url.searchParams.has('choices')) {
                url.searchParams.set('kind', 'vendors');
                return route.fulfill({ json: catalogChoices(url.searchParams, { vendors: state.items }) });
            }
            const status = url.searchParams.get('status');
            const items = status ? state.items.filter(item => item.status === status) : state.items;
            return route.fulfill({ json: { items, actions } });
        }
        if (method === 'GET' && vendor && !match[2]) {
            const item = {
                ...vendor, products: products.filter(product => product.vendorId === vendor.id),
                subscriptions: vendor.id === 1 ? [subscription] : [],
            };
            return route.fulfill({ json: { item, actions } });
        }
        if ((path === '/vendors' && method === 'POST') || (vendor && method === 'PATCH')) {
            expect(canEdit).toBe(true);
            expect(request.headers()['x-csrf-token']).toBe('synthetic-catalog-token');
            const payload = request.postDataJSON();
            state.writes.push({ path, payload, method });
            if (!vendor && state.items.some(item => item.vendorName === payload.vendorName
                || (payload.vendorCode && item.vendorCode?.toLowerCase() === payload.vendorCode.toLowerCase()))) {
                return route.fulfill({
                    status: 409, json: { error: { code: 'VENDOR_DUPLICATE', message: 'That vendor already exists.' } },
                });
            }
            if (match?.[2]) {
                if (state.vendorStatusFailure) return route.fulfill({ status: 409,
                    json: { error: { code: 'VENDOR_SAVE_CONFLICT', message: 'Vendor status changed elsewhere. Try again.' } } });
                vendor.status = payload.status;
                return route.fulfill({ json: { item: vendor } });
            }
            const { contact, ...fields } = payload;
            const item = vendor ?? { id: 17, status: 'active', contacts: [], subscriptionCount: 0, monthlyCost: null };
            Object.assign(item, fields);
            if (contact) {
                const existing = item.contacts.find(entry => entry.id === contact.id);
                if (existing) Object.assign(existing, contact);
                else item.contacts.push({ ...contact, id: 200 + item.contacts.length, isPrimary: !item.contacts.length, status: 'active' });
            }
            if (!vendor) state.items.push(item);
            return route.fulfill({ status: vendor ? 200 : 201, json: { item } });
        }
        if (method === 'GET' && path === '/products' && state.productFailure) {
            const status = state.productFailure;
            return route.fulfill({
                status,
                json: { error: status === 401
                    ? { code: 'UNAUTHENTICATED', message: 'Sign in is required.' }
                    : { code: 'UNAVAILABLE', message: 'Catalog temporarily unavailable.' } },
            });
        }
        if (method === 'GET' && path === '/products/license-types') {
            return route.fulfill({ json: { items: licenseTypes } });
        }
        const catalogMatch = /^\/(products|product-categories)(?:\/(\d+)(\/status)?)?$/.exec(path);
        if (catalogMatch) {
            const [, collection, id] = catalogMatch;
            const categoriesRequest = collection === 'product-categories';
            const rows = categoriesRequest ? state.categories : state.products;
            const existing = rows.find(row => String(row.id) === id);
            const present = item => categoriesRequest
                ? { ...item, productCount: state.products.filter(product => product.categoryId === item.id).length }
                : { ...item, vendorName: state.items.find(vendor => vendor.id === item.vendorId)?.vendorName,
                    categoryName: state.categories.find(category => category.id === item.categoryId)?.categoryName,
                    defaultLicenseTypeName: licenseTypes.find(type => type.id === item.defaultLicenseTypeId)?.name };
            if (method === 'GET') {
                if (!id) return route.fulfill({ json: { items: rows.map(present), actions } });
                const item = present(existing);
                if (categoriesRequest && state.categoryDetailFailure) return route.fulfill({
                    status: 503, json: { error: { message: 'Category temporarily unavailable.' } },
                });
                if (categoriesRequest && !state.omitCategoryProducts) {
                    item.products = state.products.filter(product => product.categoryId === item.id)
                        .map(({ id, productName }) => ({ id, productName }));
                }
                return route.fulfill({ json: { item, actions } });
            }
            expect(canEdit).toBe(true);
            expect(request.headers()['x-csrf-token']).toBe('synthetic-catalog-token');
            const payload = request.postDataJSON();
            state.writes.push({ path, payload, method });
            if (categoriesRequest && payload.categoryName && rows.some(row => row !== existing
                && row.categoryName.toLowerCase() === payload.categoryName.trim().toLowerCase())) {
                return route.fulfill({
                    status: 409, json: { error: { code: 'DUPLICATE_CATEGORY', message: 'That category already exists.' } },
                });
            }
            const item = existing ?? { id: Math.max(...rows.map(row => row.id)) + 1 };
            Object.assign(item, payload);
            if (!existing) rows.push(item);
            return route.fulfill({ status: existing ? 200 : 201, json: { item: present(item) } });
        }
        throw new Error('Unexpected catalog test request: ' + method + ' ' + path);
    });
    return state;
}

test('catalog pages display API records with related names, vendor pagination, search, and status filter', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { calls, products: fixtureProducts, items: fixtureVendors } = await useCatalogResponses(page);
    Object.assign(fixtureVendors[1], { subscriptionCount: 3, draftSubscriptionCount: 3, monthlyCost: null,
        sourceMonthlyEstimate: [{ currency: 'INR', amount: '1489.67' }, { currency: 'USD', amount: '21.32' }],
        verifiedMonthlyCost: [{ currency: 'INR', amount: '1000.00' }],
        demoMonthlyCost: [{ currency: 'INR', amount: '250.00' }],
        sourceEstimateSubscriptionCount: 2, costUnavailableSubscriptionIds: [48],
        verifiedCostReasons: [
            { code: 'purchase_not_submitted', subscriptionIds: [1, 2], message: '2 Drafts (#1, #2) have no submitted opening purchase, so no financial history is posted.' },
            { code: 'approval_policy_unconfigured', subscriptionIds: [], message: 'Purchase approval is not configured; an IT Admin must configure it before any purchase can be submitted or activated.' },
        ] });
    const reasonText = fixtureVendors[1].verifiedCostReasons.map(reason => reason.message);
    Object.assign(fixtureVendors[2], { id: 9001, subscriptionCount: 1, draftSubscriptionCount: 0, monthlyCost: [{ currency: 'INR', amount: '123456.5' }] });
    fixtureProducts[0].defaultBillingType = 'monthly';
    fixtureProducts[1].billingCycles = ['monthly', 'yearly'];
    fixtureProducts.push({ ...fixtureProducts[1], id: 3, productName: 'Synthetic Spares', status: 'active', billingCycles: [] });
    await page.goto(home + 'vendors');

    const vendorTable = page.getByRole('table', { name: 'Vendor directory', exact: true });
    await expect(vendorTable.getByRole('columnheader')).toHaveText([
        'Vendor Name', 'Vendor Category', 'Contact Person', 'Contact Email',
        'Subscriptions', 'Monthly Cost', 'Status', 'Actions',
    ]);
    await expect(vendorTable.locator('tbody tr')).toHaveCount(15);
    const first = vendorTable.locator('tbody tr').first();
    await expect(first.getByRole('cell')).toHaveText([
        vendors[0].vendorName, 'Software', vendors[0].contacts[0].contactName,
        vendors[0].contacts[0].contactEmail, '1', 'USD 14.50OFFICIAL', 'Active',
        '', // Actions are icon buttons named by aria-label; they are checked by name below.
    ]);
    await expect(vendorTable.getByRole('columnheader', { name: 'Subscriptions', exact: true })).toHaveCSS('text-align', 'center');
    await expect(vendorTable.getByRole('columnheader', { name: 'Monthly Cost', exact: true })).toHaveCSS('text-align', 'end');
    await expect(first.getByRole('cell').nth(5)).toHaveCSS('text-align', 'end');
    await expect(first.getByRole('cell').nth(5).getByText('OFFICIAL')).toBeVisible();
    // Keep official, DEMO and estimated prices separate, with currencies grouped only within each source.
    const draftOnly = vendorTable.locator('tbody tr').nth(1);
    const cost = draftOnly.getByRole('cell').nth(5);
    const estimateNote = 'Estimate from the unverified price saved on 2 Draft subscriptions; it becomes the confirmed cost once the purchase '
        + 'is approved and activated. No price saved for subscription #48';
    await expect(cost.locator('.vendor-cost-badge')).toHaveText(['OFFICIAL', 'DEMO', 'Estimated']);
    await expect(cost.locator('.vendor-cost-group')).toHaveCount(3);
    await expect(cost.locator('.vendor-cost-group').nth(0)).toContainText('₹1,000.00');
    await expect(cost.locator('.vendor-cost-group').nth(1)).toContainText('₹250.00');
    await expect(cost.locator('.vendor-cost-group').nth(2).locator('.vendor-cost-pending')).toHaveAttribute('title', estimateNote);
    await expect(cost).toContainText('₹1,489.67 / USD 21.32');
    await expect(vendorTable.locator('tbody tr').nth(2).getByRole('cell').nth(5)).toHaveText('₹1,23,456.50OFFICIAL');
    await expect(vendorTable.locator('tbody tr').nth(3).getByRole('cell').nth(5)).toHaveText('Not availableNo subscriptions');
    await draftOnly.getByRole('button', { name: 'View ' + vendors[1].vendorName, exact: true }).click();
    const draftDetails = page.getByRole('dialog', { name: vendors[1].vendorName, exact: true });
    await expect(draftDetails.getByText('Monthly Cost', { exact: true })).toBeVisible();
    await expect(draftDetails.getByText(estimateNote, { exact: true })).toBeVisible();
    await expect(draftDetails.getByRole('list', { name: 'Why this is still an estimate' }).getByRole('listitem')).toHaveText(reasonText);
    await page.keyboard.press('Escape');
    const view = first.getByRole('button', { name: 'View ' + vendors[0].vendorName, exact: true });
    const edit = first.getByRole('button', { name: 'Edit ' + vendors[0].vendorName, exact: true });
    await expect(view.locator('svg.lucide-eye')).toHaveAttribute('aria-hidden', 'true');
    await expect(edit.locator('svg.lucide-pencil')).toHaveAttribute('aria-hidden', 'true');
    expect((await view.boundingBox()).y).toBe((await edit.boundingBox()).y);
    await view.click();
    const details = page.getByRole('dialog', { name: vendors[0].vendorName, exact: true });
    await expect(details.getByText(vendors[0].website, { exact: true })).toBeVisible();
    await expect(details.getByText(vendors[0].contacts[0].contactPhone, { exact: true })).toBeVisible();
    await expect(details.getByText(vendors[0].contacts[0].contactEmail)).toBeVisible();
    await expect(details.getByText(subscription.subscriptionName)).toBeVisible();
    await expect(details.getByText(products[0].productName, { exact: true }).first()).toBeVisible();
    await expect(details.getByText('USD 14.50', { exact: true })).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(view).toBeFocused();

    await page.getByRole('navigation', { name: 'Pagination', exact: true }).getByRole('button', { name: 'Next', exact: true }).click();
    await expect(vendorTable.locator('tbody tr')).toHaveCount(1);
    await expect(vendorTable.getByRole('cell', { name: vendors[15].vendorName, exact: true })).toBeVisible();
    const search = page.getByRole('searchbox', { name: 'Search vendors', exact: true });
    for (const term of [vendors[0].vendorName.toLowerCase(), vendors[0].website, vendors[0].contacts[0].contactPhone]) {
        await search.fill(term);
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await expect(vendorTable.locator('tbody tr')).toHaveCount(1);
        await expect(vendorTable.getByRole('cell', { name: vendors[0].vendorName, exact: true })).toBeVisible();
    }
    await search.fill('9001');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(vendorTable.locator('tbody tr')).toHaveCount(1);
    await expect(vendorTable.getByRole('cell', { name: vendors[2].vendorName, exact: true })).toBeVisible();
    await expect(vendorTable.getByRole('cell', { name: '9001', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();

    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption({ label: 'Inactive' });
    await expect(vendorTable.locator('tbody tr')).toHaveCount(1);
    await expect(vendorTable.getByRole('cell', { name: vendors[15].vendorName, exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption({ label: 'All' });
    const categoryFilter = page.getByRole('combobox', { name: 'Vendor Category', exact: true });
    await expect(categoryFilter.locator('option')).toHaveText(['All', 'Software & SaaS', 'Cloud & Hosting',
        'Domain Registration', 'Telecommunications', 'IT Hardware', 'IT Services', 'Other', 'Software', 'Not provided']);
    await categoryFilter.selectOption({ label: 'Software' });
    await expect(vendorTable.locator('tbody tr')).toHaveCount(1);
    await expect(vendorTable.getByRole('cell', { name: vendors[0].vendorName, exact: true })).toBeVisible();
    await categoryFilter.selectOption({ label: 'Not provided' });
    await expect(vendorTable.locator('tbody tr')).toHaveCount(15);
    await categoryFilter.selectOption({ label: 'Telecommunications' });
    await expect(page.getByText('No records match your search or filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await expect(vendorTable.locator('tbody tr')).toHaveCount(15);

    await page.getByRole('link', { name: 'Products', exact: true }).click();
    const productTable = page.getByRole('table', { name: 'Product catalog', exact: true });
    await expect(productTable.getByRole('columnheader')).toHaveText([
        'Product Name', 'Vendor Name', 'Product Category', 'Billing Type', 'Status', 'Actions',
    ]);
    await expect(productTable.locator('tbody tr')).toHaveCount(3);
    const product = productTable.locator('tbody tr').filter({ hasText: products[0].productName });
    await expect(product.getByRole('cell').first()).toHaveText(products[0].productName);
    await expect(product.getByRole('cell', { name: 'Monthly', exact: true })).toBeVisible();
    await expect(productTable.getByRole('cell', { name: 'Multiple billing cycles', exact: true })).toBeVisible();
    await expect(productTable.getByRole('cell', { name: 'Not provided', exact: true })).toBeVisible();
    await expect(productTable.locator('tbody tr').first().getByRole('cell')).toHaveCount(6);
    const productSearch = page.getByRole('searchbox', { name: 'Search products', exact: true });
    await productSearch.fill(products[0].categoryName);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(productTable.locator('tbody tr')).toHaveCount(1);
    await productSearch.fill('3');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(productTable.locator('tbody tr')).toHaveCount(1);
    await expect(productTable.locator('tbody tr').first().getByRole('cell').first()).toHaveText('Synthetic Spares');
    await expect(productTable.locator('tbody tr').first().getByRole('cell', { name: 'Not provided', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await expect(productTable.locator('tbody tr')).toHaveCount(3);
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption({ label: 'Inactive' });
    await expect(productTable.locator('tbody tr')).toHaveCount(1);
    await expect(productTable.locator('tbody tr').first().getByRole('cell').first()).toHaveText(products[1].productName);
    const billingType = page.getByRole('combobox', { name: 'Billing Type', exact: true });
    await billingType.selectOption('Monthly');
    await expect(page.getByText('No records match your search or filters.')).toBeVisible();
    await billingType.selectOption('Multiple billing cycles');
    await expect(productTable.locator('tbody tr')).toHaveCount(1);
    await page.getByRole('button', { name: 'View ' + products[1].productName, exact: true }).click();
    const mixedProduct = page.getByRole('dialog', { name: products[1].productName });
    await expect(mixedProduct.getByText('Multiple billing cycles', { exact: true })).toBeVisible();
    await expect(mixedProduct.getByText('Monthly, Yearly', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption({ label: 'All' });
    await billingType.selectOption('Not provided');
    await expect(productTable.locator('tbody tr')).toHaveCount(1);
    await expect(productTable.getByRole('cell', { name: 'Synthetic Spares', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();
    await expect(billingType).toHaveValue('');
    await expect(productTable.locator('tbody tr')).toHaveCount(3);
    await expect(product.getByRole('cell', { name: products[0].vendorName, exact: true })).toBeVisible();
    await expect(product.getByRole('cell', { name: products[0].categoryName, exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Product Categories', exact: true }).click();
    const categoryTable = page.getByRole('table', { name: 'Product category catalog', exact: true });
    await expect(categoryTable.locator('tbody tr')).toHaveCount(2);
    await expect(categoryTable.getByRole('cell', { name: categories[0].description, exact: true })).toBeVisible();
    await page.reload();
    await expect(categoryTable.getByRole('cell', { name: categories[0].categoryName, exact: true })).toBeVisible();
    expect(new Set(calls)).toEqual(new Set(['/vendors', '/vendors/1', '/vendors/2', '/products', '/product-categories']));
});

test('category view toggles the matching products and count inside the dialog', async ({ page }) => {
    const state = await useCatalogResponses(page, null, false);
    state.categories.push({ id: 3, categoryName: 'Fixture Empty', status: 'active' });
    state.products.push({ id: 3, categoryId: 2, productName: 'Synthetic Equipment Accessory', status: 'active' });
    await page.goto(home + 'product-categories');

    const view = page.getByRole('dialog', { name: 'View Category' });
    const toggle = view.getByRole('button', { name: 'View products', exact: true });
    const count = view.locator('dt:has-text("Number of Products") + dd > span');
    const names = view.getByRole('listitem');
    for (const [category, expectedNames] of [
        [categories[1], [products[1].productName, 'Synthetic Equipment Accessory']],
        [categories[0], [products[0].productName]],
        [state.categories[2], []],
    ]) {
        await page.getByRole('button', { name: 'View ' + category.categoryName, exact: true }).click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(count).toHaveText(String(expectedNames.length));
        await expect(names).toHaveCount(0);
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        if (expectedNames.length) await expect(names).toHaveText(expectedNames);
        else await expect(view.getByText('No products', { exact: true })).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(1);
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(names).toHaveCount(0);
        await expect(view.getByText('No products', { exact: true })).toBeHidden();
        await view.getByRole('button', { name: 'Close', exact: true }).click();
    }
    expect(state.calls.filter(path => /^\/product-categories\/\d+$/.test(path))).toEqual([
        '/product-categories/2', '/product-categories/1', '/product-categories/3',
    ]);
    expect(state.writes).toHaveLength(0);
});

test('category view reports missing product data and HTTP errors separately from an empty category', async ({ page }) => {
    const state = await useCatalogResponses(page, null, false);
    state.omitCategoryProducts = true;
    await page.goto(home + 'product-categories');
    await page.getByRole('button', { name: 'View Synthetic Equipment', exact: true }).click();

    const view = page.getByRole('dialog', { name: 'View Category' });
    const alert = view.getByRole('alert');
    const retry = view.getByRole('button', { name: 'Retry', exact: true });
    await expect(alert).toHaveText('The API did not return a complete product list. Try again.');
    await expect(view.getByText('No products', { exact: true })).toHaveCount(0);

    state.omitCategoryProducts = false;
    state.categoryDetailFailure = true;
    await retry.click();
    await expect(alert).toHaveText('Category temporarily unavailable.');
    await expect(view.getByText('No products', { exact: true })).toHaveCount(0);

    state.categoryDetailFailure = false;
    await retry.click();
    await view.getByRole('button', { name: 'View products', exact: true }).click();
    await expect(view.getByRole('listitem')).toHaveText([products[1].productName]);
    await expect(alert).toHaveCount(0);
});

test('category and product forms refresh counts, retain inactive assignments, and protect domain classification', async ({ page }) => {
    const state = await useCatalogResponses(page);
    state.categories.push({ id: 3, categoryName: 'Domain Registration', status: 'active', isProtected: true });
    state.products.push({ id: 3, vendorId: 1, categoryId: 3, productName: 'Synthetic Domain Product', status: 'active', hasSubscriptions: true,
        billingCycles: ['yearly', 'two_year'] });

    await page.goto(home + 'product-categories');
    const table = page.getByRole('table', { name: 'Product category catalog' });
    const summary = page.getByLabel('Product category summary');
    await expect(summary.locator('dd')).toHaveText(['3', '2', '1']);
    await expect(table.getByRole('columnheader')).toHaveText([
        'Category Name', 'Description', 'Products', 'Status', 'Actions',
    ]);

    const domain = table.getByRole('row').filter({ hasText: 'Domain Registration' });
    await expect(domain.getByRole('button', { name: 'Deactivate Domain Registration' })).toHaveCount(0);
    await domain.getByRole('button', { name: 'Edit Domain Registration' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Category' });
    await expect(edit.getByLabel('Category Name')).toHaveAttribute('readonly');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Add Category', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Category' });
    await add.getByLabel('Category Name').fill('  synthetic software  ');
    await add.getByLabel('Description').fill('A category for this test');
    await add.getByRole('button', { name: 'Save Category' }).click();
    await expect(add.getByRole('alert')).toHaveText('That category already exists.');
    await expect(add.getByLabel('Description')).toHaveValue('A category for this test');
    await add.getByLabel('Category Name').fill('  Fixture category  ');
    await add.getByRole('button', { name: 'Save Category' }).click();
    await expect(summary.locator('dd')).toHaveText(['4', '3', '1']);

    const created = table.getByRole('row').filter({ hasText: 'Fixture category' });
    await expect(created.getByRole('cell').nth(2)).toHaveText('0');
    await created.getByRole('button', { name: 'Edit Fixture category' }).click();
    await expect(edit.getByLabel('Description')).toHaveValue('A category for this test');
    await edit.getByLabel('Category Name').fill('Renamed fixture category');
    await edit.getByRole('button', { name: 'Save Category' }).click();
    const renamed = table.getByRole('row').filter({ hasText: 'Renamed fixture category' });
    await expect(renamed.getByRole('cell').first()).toHaveText('Renamed fixture category');
    await expect(table.getByRole('columnheader', { name: 'Products', exact: true })).toHaveCSS('text-align', 'center');
    await renamed.getByRole('button', { name: 'View Renamed fixture category' }).click();
    const categoryView = page.getByRole('dialog', { name: 'View Category' });
    await expect(categoryView.getByText('A category for this test')).toBeVisible();
    await expect(categoryView.getByText('Category ID', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    const categorySearch = page.getByRole('searchbox', { name: 'Search product categories', exact: true });
    await categorySearch.fill('4');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await expect(renamed).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();

    await page.getByRole('link', { name: 'Products', exact: true }).click();
    await page.getByRole('button', { name: 'Add Product', exact: true }).click();
    const addProduct = page.getByRole('dialog', { name: 'Add Product' });
    const select = addProduct.getByRole('combobox', { name: 'Product Category' });
    await expect(select.locator('option', { hasText: 'Renamed fixture category' })).toHaveCount(1);
    await expect(select.locator('option', { hasText: 'Synthetic Equipment' })).toHaveCount(0);
    await expect(addProduct.getByRole('searchbox')).toHaveCount(0);
    await expect(addProduct.getByLabel('Status')).toHaveValue('active');
    await expect(addProduct.getByLabel('Default License Type')).toBeHidden();
    await addProduct.getByLabel('Product Name').fill('Fixture product');
    await select.selectOption('4');
    await addProduct.getByRole('button', { name: 'Save Product' }).click();
    expect(await addProduct.getByRole('combobox', { name: 'Vendor', exact: true })
        .evaluate(element => element.validationMessage)).toBe('Select a vendor.');
    const vendorPicker = addProduct.getByRole('combobox', { name: 'Vendor', exact: true });
    await vendorPicker.fill(vendors[0].vendorName);
    await addProduct.getByRole('option', { name: vendors[0].vendorName, exact: true }).click();
    await expect(vendorPicker).toHaveValue(vendors[0].vendorName);
    const billing = addProduct.getByLabel('Default Billing Type');
    await expect(billing.locator('option')).toHaveText(['Not set', 'Monthly', 'Quarterly', 'Half yearly', 'Yearly',
        'Two year', 'Three year', 'Other multi-year', 'One time']);
    await billing.selectOption('monthly');
    await addProduct.getByText('Additional details', { exact: true }).click();
    await addProduct.getByLabel('Default License Type').selectOption('4');
    await addProduct.getByLabel('Website').fill('https://example.test/product');
    await addProduct.getByRole('button', { name: 'Save Product' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Fixture product' })).toContainText('Renamed fixture category');
    expect(state.writes.at(-1)).toMatchObject({ method: 'POST', path: '/products', payload: { categoryId: 4, vendorId: 1, defaultLicenseTypeId: 4, defaultBillingType: 'monthly' } });

    await page.getByRole('link', { name: 'Product Categories', exact: true }).click();
    await expect(renamed.getByRole('cell').nth(2)).toHaveText('1');
    await renamed.getByRole('button', { name: 'Deactivate Renamed fixture category' }).click();
    await page.getByRole('dialog', { name: 'Deactivate Category' }).getByRole('button', { name: 'Deactivate Category' }).click();
    await expect(summary.locator('dd')).toHaveText(['4', '2', '2']);
    await page.reload();
    await expect(renamed.getByRole('cell').nth(2)).toHaveText('1');

    await page.getByRole('link', { name: 'Products', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Fixture product' }).click();
    const editProduct = page.getByRole('dialog', { name: 'Edit Product' });
    await expect(editProduct.getByRole('combobox', { name: 'Vendor', exact: true })).toHaveValue(vendors[0].vendorName);
    await expect(editProduct.getByLabel('Default Billing Type')).toHaveValue('monthly');
    await expect(editProduct.getByRole('combobox', { name: 'Product Category' }).locator('option:checked')).toHaveText('Renamed fixture category (Inactive)');
    await expect(editProduct.getByRole('combobox', { name: 'Product Category' }).locator('option', { hasText: 'Domain Registration' })).toHaveCount(1);
    await editProduct.getByText('Additional details', { exact: true }).click();
    await expect(editProduct.getByLabel('Default License Type')).toHaveValue('4');
    await editProduct.getByLabel('Default License Type').selectOption('5');
    await editProduct.getByLabel('Description').fill('Updated without replacing the inactive category');
    await editProduct.getByRole('button', { name: 'Save Product' }).click();
    await expect(editProduct).toBeHidden();
    expect(state.writes.at(-1)).toEqual({ method: 'PUT', path: '/products/4',
        payload: { description: 'Updated without replacing the inactive category', defaultLicenseTypeId: 5 } });
    expect(state.products.find(product => product.id === 4).categoryId).toBe(4);
    await page.reload();
    await page.getByRole('button', { name: 'View Fixture product' }).click();
    const productView = page.getByRole('dialog', { name: 'Fixture product' });
    await expect(productView.getByText('Fixture shared seat')).toBeVisible();
    await expect(productView.getByText('https://example.test/product')).toBeVisible();
    await expect(productView.getByText('Updated without replacing the inactive category')).toBeVisible();
    await expect(productView.getByText('Product ID', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Edit Synthetic Subscription Tool' }).click();
    await expect(editProduct.getByRole('combobox', { name: 'Product Category' }).locator('option', { hasText: 'Domain Registration' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Edit Synthetic Domain Product' }).click();
    await expect(editProduct.getByRole('combobox', { name: 'Product Category' })).toBeDisabled();
    const mixedDefault = editProduct.getByLabel('Default Billing Type');
    await expect(mixedDefault).toHaveValue('');
    await expect(mixedDefault).toHaveAccessibleDescription('Verified subscription cycles are Yearly, 2 years.');
    await page.keyboard.press('Escape');

    await page.getByRole('link', { name: 'Product Categories', exact: true }).click();
    await renamed.getByRole('button', { name: 'Activate Renamed fixture category' }).click();
    await page.getByRole('dialog', { name: 'Activate Category' }).getByRole('button', { name: 'Activate Category' }).click();
    await expect(summary.locator('dd')).toHaveText(['4', '3', '1']);
});

test('vendor forms save, retain values on a conflict, and reload the saved status', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 850 });
    const state = await useCatalogResponses(page);
    state.items.at(-1).vendorCode = 'fixture-vendor';
    await page.goto(home + 'vendors');
    const region = page.getByRole('region', { name: 'Vendor directory', description: 'Scroll to see more columns' });
    expect(await region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Add Vendor', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Vendor' });
    const name = add.getByLabel('Vendor Name');
    const category = add.getByRole('combobox', { name: 'Vendor Category' });
    const additional = add.getByText('Additional Details', { exact: true });
    const website = add.getByLabel('Website');
    const saveAdd = add.getByRole('button', { name: 'Save Vendor' });
    await expect(website).toBeHidden();
    await expect(add.getByLabel('Status')).toHaveValue('active');
    await saveAdd.click();
    await expect(name).toBeFocused();
    expect(state.writes).toHaveLength(0);

    await name.fill(vendors[0].vendorName);
    await category.click();
    await expect(add.getByRole('listbox', { name: 'Vendor Category' }).getByRole('option')).toHaveText([
        'Software & SaaS', 'Cloud & Hosting', 'Domain Registration', 'Telecommunications',
        'IT Hardware', 'IT Services', 'Other', 'No category',
    ]);
    await category.fill('hardware');
    await expect(add.getByRole('listbox', { name: 'Vendor Category' }).getByRole('option')).toHaveText(['IT Hardware']);
    await category.press('Enter');
    await expect(category).toHaveValue('IT Hardware');

    await additional.click();
    await website.fill('invalid address');
    await additional.click();
    await saveAdd.click();
    await expect(website).toBeVisible();
    expect(state.writes).toHaveLength(0);
    await website.fill('https://vendor.example.test');
    await add.getByRole('textbox', { name: 'Address', exact: true }).fill('Fixture first address');
    await add.getByLabel('GST Number').fill('27AAPFU0939F1ZV');
    await add.getByLabel('Notes').fill('Preserve these notes');
    await additional.click();
    await add.getByLabel('Contact Person').fill('Fixture Contact');
    await add.getByLabel('Contact Email').fill('fixture-contact@example.test');
    await add.getByLabel('Contact Number').fill('+00 555 0100');
    await saveAdd.click();
    await expect(add.getByRole('alert')).toHaveText('That vendor already exists.');
    await expect(category).toHaveValue('IT Hardware');

    await name.fill('Fixture Vendor');
    await expect(add.getByLabel('Vendor Code')).toHaveValue('FIXTURE-VENDOR-2');
    state.items[14].vendorCode = 'FIXTURE-VENDOR-2';
    await saveAdd.click();
    await expect(add.getByLabel('Vendor Code')).toHaveValue('FIXTURE-VENDOR-3');
    await expect(add.getByRole('alert')).toHaveText('That vendor already exists.');
    await saveAdd.click();
    await expect(add).toBeHidden();
    await expect(page.getByText('Vendor saved.', { exact: true })).toBeVisible();
    expect(state.writes.at(-1)).toMatchObject({
        path: '/vendors', method: 'POST',
        payload: { vendorName: 'Fixture Vendor', vendorCode: 'FIXTURE-VENDOR-3', vendorCategory: 'IT Hardware',
            website: 'https://vendor.example.test', address: 'Fixture first address', notes: 'Preserve these notes',
            gstNumber: '27AAPFU0939F1ZV', status: 'active',
            contact: { contactName: 'Fixture Contact', contactEmail: 'fixture-contact@example.test', contactPhone: '+00 555 0100' } },
    });

    const search = page.getByRole('searchbox', { name: 'Search vendors' });
    await search.fill('Fixture Vendor');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const row = page.getByRole('row').filter({ hasText: 'Fixture Vendor' });
    await row.getByRole('button', { name: 'Edit Fixture Vendor' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Vendor' });
    await expect(edit.getByLabel('Contact Email')).toHaveValue('fixture-contact@example.test');
    await expect(edit.getByLabel('Contact Number')).toHaveValue('+00 555 0100');
    await expect(edit.getByLabel('Vendor Code')).toHaveValue('FIXTURE-VENDOR-3');
    await expect(edit.getByLabel('Vendor Code')).not.toBeEditable();
    await expect(edit.getByLabel('GST Number')).toBeHidden();
    await edit.getByText('Additional Details', { exact: true }).click();
    await expect(edit.getByLabel('Website')).toHaveValue('https://vendor.example.test');
    await expect(edit.getByLabel('GST Number')).toHaveValue('27AAPFU0939F1ZV');
    await expect(edit.getByRole('textbox', { name: 'Address', exact: true })).toHaveValue('Fixture first address');
    await edit.getByRole('textbox', { name: 'Address', exact: true }).fill('Fixture second address');
    await edit.getByText('Additional Details', { exact: true }).click();
    const editCategory = edit.getByRole('combobox', { name: 'Vendor Category' });
    await expect(editCategory).toHaveValue('IT Hardware');
    await editCategory.fill('hosting');
    await edit.getByRole('option', { name: 'Cloud & Hosting', exact: true }).click();
    await edit.getByLabel('Contact Number').fill('+00 555 0101');
    await edit.getByRole('combobox', { name: 'Status', exact: true }).selectOption('inactive');
    const reason = edit.getByLabel('Status change reason');
    await edit.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(reason).toBeFocused();
    await reason.fill('Fixture vendor review');
    await edit.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(row.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
    expect(state.writes.at(-1)).toMatchObject({ path: '/vendors/17', method: 'PATCH', payload: {
        vendorCategory: 'Cloud & Hosting', address: 'Fixture second address', status: 'inactive',
        reason: 'Fixture vendor review', contact: { id: 200, contactPhone: '+00 555 0101' },
    } });
    expect(state.writes.at(-1).payload).not.toHaveProperty('gstNumber');
    await page.reload();
    await search.fill('Fixture Vendor');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(row.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();

    await row.getByRole('button', { name: 'View Fixture Vendor' }).click();
    const view = page.getByRole('dialog', { name: 'Fixture Vendor' });
    await expect(view.getByText('https://vendor.example.test', { exact: true })).toBeVisible();
    await expect(view.getByText('+00 555 0101', { exact: true })).toBeVisible();
    await expect(view.getByText('Fixture second address')).toBeVisible();
    await expect(view.getByText('27AAPFU0939F1ZV')).toBeVisible();
    await expect(view.getByText('Preserve these notes')).toBeVisible();
    await page.keyboard.press('Escape');
    await row.getByRole('button', { name: 'Activate Fixture Vendor' }).click();
    const activate = page.getByRole('dialog', { name: 'Activate Vendor' });
    await expect(activate.getByRole('combobox', { name: 'Status', exact: true })).toHaveValue('active');
    await activate.getByLabel('Reason for Status Change').fill('Fixture approved');
    await activate.getByRole('button', { name: 'Save Status' }).click();
    await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
    expect(state.writes.at(-1)).toEqual({ path: '/vendors/17/status', method: 'PATCH', payload: { status: 'active', reason: 'Fixture approved' } });
});

test('vendor status confirmation validates the reason and refreshes only after the API confirms the change', async ({ page }) => {
    const state = await useCatalogResponses(page);
    const { vendorName, id } = state.items[0];
    await page.goto(home + 'vendors');
    const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: vendorName, exact: true }) });
    const deactivate = row.getByRole('button', { name: 'Deactivate ' + vendorName });
    const confirm = page.getByRole('dialog', { name: 'Deactivate Vendor' });
    await deactivate.click();
    await expect(confirm.getByText(vendorName, { exact: true })).toBeVisible();
    const status = confirm.getByRole('combobox', { name: 'Status', exact: true });
    await expect(status).toHaveValue('inactive');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    expect(state.writes).toHaveLength(0);

    await deactivate.click();
    const reason = confirm.getByLabel('Reason for Status Change');
    const save = confirm.getByRole('button', { name: 'Save Status' });
    await reason.fill('   ');
    await save.click();
    await expect(confirm.getByRole('alert')).toHaveText('Enter a reason for the status change.');
    await reason.fill('  Contract ended.  ');
    await status.selectOption('active');
    await save.click();
    await expect(confirm.getByRole('alert')).toHaveText('Choose a different status.');
    expect(state.writes).toHaveLength(0);

    await status.selectOption('inactive');
    state.vendorStatusFailure = true;
    await save.click();
    await expect(confirm.getByRole('alert')).toHaveText('Vendor status changed elsewhere. Try again.');
    await expect(reason).toHaveValue('  Contract ended.  ');
    expect(state.items[0].status).toBe('active');

    state.vendorStatusFailure = false;
    await save.click();
    await expect(confirm).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: 'Vendor deactivated.' })).toBeVisible();
    await expect(row.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
    expect(state.writes.at(-1)).toEqual({ path: '/vendors/' + id + '/status', method: 'PATCH',
        payload: { status: 'inactive', reason: 'Contract ended.' } });
    await page.reload();
    await expect(row.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
});

test('Admin can add and edit a secondary vendor contact without changing the original contact', async ({ page }) => {
    const state = await useCatalogResponses(page);
    const vendor = state.items[0];
    const original = { ...vendor.contacts[0] };
    await page.goto(home + 'vendors');
    const editButton = page.getByRole('button', { name: 'Edit ' + vendor.vendorName, exact: true });
    const edit = page.getByRole('dialog', { name: 'Edit Vendor' });
    await editButton.click();
    const category = edit.getByRole('combobox', { name: 'Vendor Category' });
    await expect(category).toHaveValue('Software');
    await category.click();
    await expect(edit.getByRole('option', { name: 'Software', exact: true })).toBeVisible();
    await category.press('Escape');
    await expect(edit).toBeVisible();
    await edit.getByRole('combobox', { name: 'Vendor contact' }).selectOption('');
    await edit.getByLabel('Contact Person').fill('Alternate billing contact');
    await edit.getByLabel('Contact Email').fill('alternate@example.test');
    await edit.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(edit).toBeHidden();
    expect(state.writes.at(-1).payload.contact).toEqual({
        contactName: 'Alternate billing contact', contactEmail: 'alternate@example.test', contactPhone: null,
    });
    expect(state.writes.at(-1).payload).not.toHaveProperty('vendorCategory');
    expect(vendor.vendorCategory).toBe('Software');
    const alternate = vendor.contacts.find(contact => contact.contactEmail === 'alternate@example.test');
    expect(vendor.contacts[0]).toEqual(original);
    expect(alternate).toBeDefined();

    await editButton.click();
    await edit.getByRole('combobox', { name: 'Vendor contact' }).selectOption(String(alternate.id));
    await edit.getByLabel('Contact Number').fill('+00 555 0120');
    await edit.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(edit).toBeHidden();
    expect(state.writes.at(-1).payload.contact).toEqual({
        id: alternate.id, contactName: 'Alternate billing contact', contactEmail: 'alternate@example.test', contactPhone: '+00 555 0120',
    });
    expect(vendor.contacts[0]).toEqual(original);
});

test('vendor code suggestions include inactive vendors when the directory is filtered', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const state = await useCatalogResponses(page);
    state.items.at(-1).vendorCode = 'FIXTURE-VENDOR';
    await page.goto(home + 'vendors?status=active');
    const addButton = page.getByRole('button', { name: 'Add Vendor', exact: true });
    await addButton.click();
    const add = page.getByRole('dialog', { name: 'Add Vendor' });
    const name = add.getByLabel('Vendor Name');
    const code = add.getByLabel('Vendor Code');
    await name.fill('Fixture Vendor');
    await expect(code).toHaveValue('FIXTURE-VENDOR-2');
    const [nameBounds, codeBounds] = await Promise.all([name.boundingBox(), code.boundingBox()]);
    expect(nameBounds.y).toBe(codeBounds.y);
    expect(nameBounds.x).toBeLessThan(codeBounds.x);
    await add.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(add).toBeHidden();
    await expect(addButton).toBeFocused();
    expect(state.writes).toHaveLength(0);
});

test('vendor controls respect the returned mutation capability', async ({ page }) => {
    const state = await useCatalogResponses(page, null, false);
    await page.goto(home + 'vendors');
    const row = page.getByRole('row').filter({ hasText: vendors[0].vendorName });
    await expect(row.getByRole('button', { name: 'View ' + vendors[0].vendorName })).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Add Vendor' })).toHaveCount(0);
    expect(state.writes).toHaveLength(0);
});

test('catalog failure shows the API error and retries the authorized read', async ({ page }) => {
    const state = await useCatalogResponses(page, 503);
    await page.goto(home + 'products');
    await expect(page.getByRole('alert')).toContainText('Catalog temporarily unavailable.');
    state.productFailure = null;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    const productTable = page.getByRole('table', { name: 'Product catalog', exact: true });
    await expect(productTable.getByRole('cell', { name: products[0].productName, exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(state.calls.length).toBeGreaterThanOrEqual(2);
    expect(state.calls.every(path => path === '/products')).toBe(true);
});

test('catalog session expiry returns to login', async ({ page }) => {
    await useCatalogResponses(page, 401);
    await page.goto(home + 'products');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Product catalog' })).toHaveCount(0);
});

test('a vendor without products can be selected for a product with an optional category', async ({ page }) => {
    const state = await useCatalogResponses(page);
    await page.goto(home + 'vendors');
    await page.getByRole('button', { name: 'Add Vendor', exact: true }).click();
    const vendorDialog = page.getByRole('dialog', { name: 'Add Vendor' });
    await vendorDialog.getByLabel('Vendor Name').fill('Fixture Productless Vendor');
    await vendorDialog.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(vendorDialog).toBeHidden();
    expect(state.writes.map(write => write.path)).toEqual(['/vendors']);

    await page.getByRole('link', { name: 'Products', exact: true }).click();
    await page.getByRole('button', { name: 'Add Product', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Product' });
    const name = add.getByLabel('Product Name');
    await expect(name).toHaveAttribute('required', '');
    await expect(add.getByLabel('Product Category')).toHaveValue('');
    await name.fill('Fixture Optional Category Product');
    await add.getByRole('combobox', { name: 'Vendor', exact: true }).fill('Fixture Productless Vendor');
    await add.getByRole('option', { name: 'Fixture Productless Vendor', exact: true }).click();
    await add.getByRole('button', { name: 'Save Product' }).click();
    await expect(add).toBeHidden();
    const created = state.products.find(product => product.productName === 'Fixture Optional Category Product');
    expect(created).toMatchObject({ categoryId: null, vendorId: 17 });

    const editButton = page.getByRole('button', { name: 'Edit Fixture Optional Category Product' });
    const edit = page.getByRole('dialog', { name: 'Edit Product' });
    for (const categoryId of ['1', '']) {
        await editButton.click();
        await edit.getByLabel('Product Category').selectOption(categoryId);
        await edit.getByRole('button', { name: 'Save Product' }).click();
        await expect(edit).toBeHidden();
        expect(state.writes.at(-1)).toMatchObject({
            method: 'PUT', path: '/products/' + created.id, payload: { categoryId: categoryId ? 1 : null },
        });
    }
});

test('a product saved with a new vendor appears at once in Products and Product Categories open in other tabs', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const state = await useCatalogResponses(page);
    const share = async () => {
        const tab = await context.newPage();
        const tabState = await useCatalogResponses(tab);
        Object.assign(tabState, { items: state.items, products: state.products, categories: state.categories });
        return tab;
    };
    const productsTab = await share();
    const categoriesTab = await share();
    await productsTab.goto(home + 'products');
    await categoriesTab.goto(home + 'product-categories');
    const softwareRow = categoriesTab.getByRole('row').filter({ hasText: 'Synthetic Software' });
    await expect(softwareRow.getByRole('cell').nth(2)).toHaveText('1');
    await expect(productsTab.getByRole('row').filter({ hasText: 'Synthetic Subscription Tool' })).toBeVisible();

    await page.goto(home + 'vendors');
    await page.getByRole('button', { name: 'Add Vendor', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Vendor' });
    await add.getByLabel('Vendor Name').fill('Fixture Vendor');
    await add.getByLabel('Product Name').fill('Fixture Office Suite');
    await add.getByLabel('Product Category').selectOption({ label: 'Synthetic Software' });
    await add.screenshot({ path: 'test-results/add-vendor-product.png' });
    await add.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(page.getByText('Vendor and product saved.', { exact: true })).toBeVisible();

    const added = productsTab.getByRole('row').filter({ hasText: 'Fixture Office Suite' });
    await expect(added).toContainText('Fixture Vendor');
    await expect(added).toContainText('Synthetic Software');
    await expect(softwareRow.getByRole('cell').nth(2)).toHaveText('2');
});
