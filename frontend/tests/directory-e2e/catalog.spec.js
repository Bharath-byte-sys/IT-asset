import { expect, test } from '@playwright/test';
import { catalogChoices } from './catalog-choices.fixture.js';

const home = '/dashboard/admin/vendors-products/';
const user = { id: 'catalog-test', email: 'catalog-test@example.test', displayName: 'Synthetic Catalog Admin', role: 'admin' };
const vendors = Array.from({ length: 16 }, (_, index) => ({
    id: index + 1,
    vendorName: 'Synthetic Vendor ' + String(index + 1).padStart(2, '0'),
    vendorCode: null,
    vendorCategory: index === 0 ? 'Software' : null,
    website: null,
    status: index === 15 ? 'inactive' : 'active',
    subscriptionCount: index === 0 ? 1 : 0,
    monthlyCost: index === 0 ? [{ currency: 'USD', amount: '14.50' }] : null,
    contacts: [
        {
            id: index + 100, contactName: 'Synthetic Buyer ' + (index + 1), contactPhone: '+00 555 0100',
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
            return route.fulfill({ json: { items: state.items, actions } });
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
            if (payload.vendorName === vendors[0].vendorName && !vendor) {
                return route.fulfill({
                    status: 409, json: { error: { code: 'DUPLICATE_VENDOR', message: 'That vendor already exists.' } },
                });
            }
            if (match?.[2]) {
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
                return route.fulfill({ json: id ? { item: present(existing), actions } : { items: rows.map(present), actions } });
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
    const { calls } = await useCatalogResponses(page);
    await page.goto(home + 'vendors');

    const vendorTable = page.getByRole('table', { name: 'Vendor directory', exact: true });
    await expect(vendorTable.getByRole('columnheader')).toHaveText([
        'Vendor ID', 'Vendor Name', 'Vendor Category', 'Website', 'Contact Person', 'Contact Email', 'Contact Number',
        'Number of Subscriptions', 'Total Monthly Cost', 'Status', 'Actions',
    ]);
    await expect(vendorTable.locator('tbody tr')).toHaveCount(15);
    const first = vendorTable.locator('tbody tr').first();
    await expect(first.getByRole('cell')).toHaveText([
        '1', vendors[0].vendorName, 'Software', 'Not provided', vendors[0].contacts[0].contactName,
        vendors[0].contacts[0].contactEmail, '+00 555 0100', '1', 'USD 14.50', 'Active', /View\s*Edit\s*Deactivate/,
    ]);
    const view = first.getByRole('button', { name: 'View ' + vendors[0].vendorName, exact: true });
    const edit = first.getByRole('button', { name: 'Edit ' + vendors[0].vendorName, exact: true });
    await expect(view.locator('svg.lucide-eye')).toHaveAttribute('aria-hidden', 'true');
    await expect(edit.locator('svg.lucide-pencil')).toHaveAttribute('aria-hidden', 'true');
    expect((await view.boundingBox()).y).toBe((await edit.boundingBox()).y);
    await view.click();
    const details = page.getByRole('dialog', { name: vendors[0].vendorName, exact: true });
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
    await search.fill(vendors[0].vendorName.toLowerCase());
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(vendorTable.locator('tbody tr')).toHaveCount(1);
    await expect(vendorTable.getByRole('cell', { name: vendors[0].vendorName, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Clear search and filters', exact: true }).click();

    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption({ label: 'Inactive' });
    await expect(vendorTable.locator('tbody tr')).toHaveCount(1);
    await expect(vendorTable.getByRole('cell', { name: vendors[15].vendorName, exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Products', exact: true }).click();
    const productTable = page.getByRole('table', { name: 'Product catalog', exact: true });
    await expect(productTable.getByRole('columnheader')).toHaveText([
        'Product ID', 'Product Name', 'Vendor Name', 'Product Category', 'Billing Type', 'Status', 'Actions',
    ]);
    await expect(productTable.locator('tbody tr')).toHaveCount(2);
    const product = productTable.locator('tbody tr').filter({ hasText: products[0].productName });
    await expect(product.getByRole('cell').first()).toHaveText('1');
    await expect(product.getByRole('cell', { name: products[0].vendorName, exact: true })).toBeVisible();
    await expect(product.getByRole('cell', { name: products[0].categoryName, exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Product Categories', exact: true }).click();
    const categoryTable = page.getByRole('table', { name: 'Product category catalog', exact: true });
    await expect(categoryTable.locator('tbody tr')).toHaveCount(2);
    await expect(categoryTable.getByRole('cell', { name: categories[0].description, exact: true })).toBeVisible();
    await page.reload();
    await expect(categoryTable.getByRole('cell', { name: categories[0].categoryName, exact: true })).toBeVisible();
    expect(new Set(calls)).toEqual(new Set(['/vendors', '/vendors/1', '/products', '/product-categories']));
});

test('category and product forms refresh counts, retain inactive assignments, and protect domain classification', async ({ page }) => {
    const state = await useCatalogResponses(page);
    state.categories.push({ id: 3, categoryName: 'Domain Registration', status: 'active', isProtected: true });
    state.products.push({ id: 3, vendorId: 1, categoryId: 3, productName: 'Synthetic Domain Product', status: 'active', hasSubscriptions: true });

    await page.goto(home + 'product-categories');
    const table = page.getByRole('table', { name: 'Product category catalog' });
    const summary = page.getByLabel('Product category summary');
    await expect(summary.locator('dd')).toHaveText(['3', '2', '1']);
    await expect(table.getByRole('columnheader')).toHaveText([
        'Category ID', 'Category Name', 'Description', 'Number of Products', 'Status', 'Actions',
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
    await expect(created.getByRole('cell').nth(3)).toHaveText('0');
    await created.getByRole('button', { name: 'Edit Fixture category' }).click();
    await expect(edit.getByLabel('Description')).toHaveValue('A category for this test');
    await edit.getByLabel('Category Name').fill('Renamed fixture category');
    await edit.getByRole('button', { name: 'Save Category' }).click();
    const renamed = table.getByRole('row').filter({ hasText: 'Renamed fixture category' });
    await expect(renamed.getByRole('cell').first()).toHaveText('4');
    await renamed.getByRole('button', { name: 'View Renamed fixture category' }).click();
    await expect(page.getByRole('dialog', { name: 'View Category' }).getByText('A category for this test')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('link', { name: 'Products', exact: true }).click();
    await page.getByRole('button', { name: 'Add Product', exact: true }).click();
    const addProduct = page.getByRole('dialog', { name: 'Add Product' });
    const select = addProduct.getByRole('combobox', { name: 'Product Category' });
    await expect(select.locator('option', { hasText: 'Renamed fixture category' })).toHaveCount(1);
    await expect(select.locator('option', { hasText: 'Synthetic Equipment' })).toHaveCount(0);
    await addProduct.getByLabel('Product Name').fill('Fixture product');
    await addProduct.getByRole('combobox', { name: 'Vendor', exact: true }).selectOption('1');
    await select.selectOption('4');
    await addProduct.getByLabel('Default Billing Type').fill('monthly');
    await addProduct.getByLabel('Default License Type').selectOption('4');
    await addProduct.getByLabel('Website').fill('https://example.test/product');
    await addProduct.getByRole('button', { name: 'Save Product' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Fixture product' })).toContainText('Renamed fixture category');
    expect(state.writes.at(-1)).toMatchObject({ method: 'POST', path: '/products', payload: { categoryId: 4, vendorId: 1, defaultLicenseTypeId: 4, defaultBillingType: 'monthly' } });

    await page.getByRole('link', { name: 'Product Categories', exact: true }).click();
    await expect(renamed.getByRole('cell').nth(3)).toHaveText('1');
    await renamed.getByRole('button', { name: 'Deactivate Renamed fixture category' }).click();
    await page.getByRole('dialog', { name: 'Deactivate Category' }).getByRole('button', { name: 'Deactivate Category' }).click();
    await expect(summary.locator('dd')).toHaveText(['4', '2', '2']);
    await page.reload();
    await expect(renamed.getByRole('cell').nth(3)).toHaveText('1');

    await page.getByRole('link', { name: 'Products', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Fixture product' }).click();
    const editProduct = page.getByRole('dialog', { name: 'Edit Product' });
    await expect(editProduct.getByRole('combobox', { name: 'Vendor', exact: true })).toHaveValue('1');
    await expect(editProduct.getByLabel('Default Billing Type')).toHaveValue('monthly');
    await expect(editProduct.getByRole('combobox', { name: 'Product Category' }).locator('option:checked')).toHaveText('Renamed fixture category (Inactive)');
    await expect(editProduct.getByRole('combobox', { name: 'Product Category' }).locator('option', { hasText: 'Domain Registration' })).toHaveCount(1);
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
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Edit Synthetic Subscription Tool' }).click();
    await expect(editProduct.getByRole('combobox', { name: 'Product Category' }).locator('option', { hasText: 'Domain Registration' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Edit Synthetic Domain Product' }).click();
    await expect(editProduct.getByRole('combobox', { name: 'Product Category' })).toBeDisabled();
    await page.keyboard.press('Escape');

    await page.getByRole('link', { name: 'Product Categories', exact: true }).click();
    await renamed.getByRole('button', { name: 'Activate Renamed fixture category' }).click();
    await page.getByRole('dialog', { name: 'Activate Category' }).getByRole('button', { name: 'Activate Category' }).click();
    await expect(summary.locator('dd')).toHaveText(['4', '3', '1']);
});

test('vendor forms save, retain values on a conflict, and reload the saved status', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 850 });
    const state = await useCatalogResponses(page);
    await page.goto(home + 'vendors');
    const region = page.getByRole('region', { name: 'Vendor directory', description: 'Scroll to see more columns' });
    expect(await region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Add Vendor', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Vendor' });
    await add.getByLabel('Vendor Name').fill(vendors[0].vendorName);
    await add.getByLabel('Vendor Category').fill('Equipment');
    await add.getByRole('textbox', { name: 'Address', exact: true }).fill('Fixture first address');
    await add.getByLabel('GST Number').fill('27AAPFU0939F1ZV');
    await add.getByLabel('Contact Person').fill('Fixture Contact');
    await add.getByLabel('Contact Email').fill('fixture-contact@example.test');
    await add.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(add.getByRole('alert')).toHaveText('That vendor already exists.');
    await expect(add.getByLabel('Vendor Category')).toHaveValue('Equipment');
    await add.getByLabel('Vendor Name').fill('Fixture Vendor');
    await add.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(add).toBeHidden();
    await expect(page.getByText('Vendor saved.', { exact: true })).toBeVisible();
    expect(state.writes.at(-1)).toMatchObject({
        path: '/vendors', method: 'POST',
        payload: { vendorName: 'Fixture Vendor', vendorCode: 'FIXTURE-VENDOR', address: 'Fixture first address',
            gstNumber: '27AAPFU0939F1ZV', contact: { contactName: 'Fixture Contact', contactEmail: 'fixture-contact@example.test' } },
    });

    const search = page.getByRole('searchbox', { name: 'Search vendors' });
    await search.fill('Fixture Vendor');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const row = page.getByRole('row').filter({ hasText: 'Fixture Vendor' });
    await row.getByRole('button', { name: 'Edit Fixture Vendor' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Vendor' });
    await expect(edit.getByLabel('Contact Email')).toHaveValue('fixture-contact@example.test');
    await expect(edit.getByLabel('Vendor Code')).toHaveValue('FIXTURE-VENDOR');
    await expect(edit.getByLabel('Vendor Code')).not.toBeEditable();
    await expect(edit.getByLabel('GST Number')).toHaveValue('27AAPFU0939F1ZV');
    await expect(edit.getByRole('textbox', { name: 'Address', exact: true })).toHaveValue('Fixture first address');
    await edit.getByRole('textbox', { name: 'Address', exact: true }).fill('Fixture second address');
    await edit.getByLabel('Contact Number').fill('+00 555 0101');
    await edit.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(row.getByRole('cell', { name: '+00 555 0101' })).toBeVisible();
    expect(state.writes.at(-1)).toMatchObject({ path: '/vendors/17', method: 'PATCH', payload: { contact: { id: 200 } } });

    await row.getByRole('button', { name: 'Deactivate Fixture Vendor' }).click();
    const deactivate = page.getByRole('dialog', { name: 'Deactivate Vendor' });
    await deactivate.getByLabel('Status change reason').fill('Fixture vendor review');
    await deactivate.getByRole('button', { name: 'Deactivate Vendor' }).click();
    await expect(row.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
    await page.reload();
    await search.fill('Fixture Vendor');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(row.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();

    await row.getByRole('button', { name: 'View Fixture Vendor' }).click();
    const view = page.getByRole('dialog', { name: 'Fixture Vendor' });
    await expect(view.getByText('Fixture second address')).toBeVisible();
    await expect(view.getByText('27AAPFU0939F1ZV')).toBeVisible();
    await page.keyboard.press('Escape');
    await row.getByRole('button', { name: 'Activate Fixture Vendor' }).click();
    const activate = page.getByRole('dialog', { name: 'Activate Vendor' });
    await activate.getByLabel('Status change reason').fill('Fixture approved');
    await activate.getByRole('button', { name: 'Activate Vendor' }).click();
    await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
    expect(state.writes.at(-1)).toEqual({ path: '/vendors/17/status', method: 'PATCH', payload: { status: 'active', reason: 'Fixture approved' } });
});

test('Admin can add and edit a secondary vendor contact without changing the original contact', async ({ page }) => {
    const state = await useCatalogResponses(page);
    const vendor = state.items[0];
    const original = { ...vendor.contacts[0] };
    await page.goto(home + 'vendors');
    const editButton = page.getByRole('button', { name: 'Edit ' + vendor.vendorName, exact: true });
    const edit = page.getByRole('dialog', { name: 'Edit Vendor' });
    await editButton.click();
    await edit.getByRole('combobox', { name: 'Vendor contact' }).selectOption('');
    await edit.getByLabel('Contact Person').fill('Alternate billing contact');
    await edit.getByLabel('Contact Email').fill('alternate@example.test');
    await edit.getByRole('button', { name: 'Save Vendor' }).click();
    await expect(edit).toBeHidden();
    expect(state.writes.at(-1).payload.contact).toEqual({
        contactName: 'Alternate billing contact', contactEmail: 'alternate@example.test', contactPhone: null,
    });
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
