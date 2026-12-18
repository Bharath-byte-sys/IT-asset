'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const express = require('express');
const knex = require('knex');
const { createApiRoutes } = require('../src/api/index.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createCatalogService } = require('../src/modules/vendors/catalog.service.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');

const frontend = 'http://127.0.0.1:5173';
const permission = 'dashboard.admin.view';
const manage = 'settings.manage';

async function api(t, service) {
  const sessions = new Map();
  const permissions = new Map();
  function grant(role, grants = [permission], restrictions = {}) {
    const token = newAuthToken();
    const id = String(sessions.size + 1);
    sessions.set(token, { user: { id, role }, ...restrictions });
    permissions.set(id, grants);
    return token;
  }

  const auth = {
    enabled: true,
    origin: frontend,
    secureCookies: false,
    service: { async getSession(token) { return sessions.get(token) ?? null; } },
  };
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use('/api/v1', createApiRoutes(auth, async id => permissions.get(id) ?? [], undefined, undefined, service));
  app.use(errorHandler);
  const server = createServer(app);
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));

  function request(path, { token, method = 'GET', origin = frontend, body, csrfHeader, csrfCookie } = {}) {
    const headers = new Headers({ Origin: origin });
    if (token) headers.set('Cookie', 'iam_session=' + token + (csrfCookie ? '; iam_csrf=' + csrfCookie : ''));
    if (csrfHeader) headers.set('X-CSRF-Token', csrfHeader);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + path, { headers, method, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  return { request, grant };
}

async function expectError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal((await response.json()).error.code, code);
}

test('catalog reads require a full authorized Admin or Manager session', async t => {
  let reads = 0;
  const load = async () => { reads++; return []; };
  const { request, grant } = await api(t, { listVendors: load, listProducts: load, listProductCategories: load });
  const admin = grant('admin');
  const manager = grant('it_manager');
  const missingGrant = grant('admin', []);
  const temporary = grant('admin', [permission], { passwordChangeRequired: true });
  const preview = grant('admin', [permission], { developmentEmployeeCodeLogin: true });

  for (const path of ['/vendors', '/products', '/product-categories']) {
    await expectError(await request(path), 401, 'UNAUTHENTICATED');
    await expectError(await request(path, { token: manager }), 403, 'FORBIDDEN');
    await expectError(await request(path, { token: missingGrant }), 403, 'FORBIDDEN');
    await expectError(await request(path, { token: temporary }), 403, 'PASSWORD_CHANGE_REQUIRED');
    await expectError(await request(path, { token: preview }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
    await expectError(await request(path, { token: admin, origin: 'http://example.test' }), 403, 'ORIGIN_REJECTED');

    const preflight = await request(path, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), frontend);
  }
  assert.equal(reads, 0);
});

test('Managers with subscription view can read the catalog without write actions', async t => {
  const item = { id: 7, vendorName: 'Fixture Vendor' };
  const load = async () => [item];
  const { request, grant } = await api(t, {
    listVendors: load, getVendor: async () => item, listProducts: load, listProductCategories: load,
    getProduct: async () => item, getProductCategory: async () => item,
    listProductLicenseTypes: async () => [{ id: 4, name: 'Fixture seat' }],
  });
  const manager = grant('it_manager', ['subscriptions.view', manage]);
  const business = grant('business_user', ['subscriptions.view', manage]);
  for (const path of ['/vendors', '/vendors/7', '/products', '/products/7', '/product-categories', '/product-categories/7']) {
    const read = await request(path, { token: manager });
    assert.equal(read.status, 200);
    const payload = await read.json();
    assert.deepEqual(payload.actions, { view: true, edit: false });
    await expectError(await request(path, { token: business }), 403, 'FORBIDDEN');
  }
  const choices = await request('/products/license-types', { token: manager });
  assert.equal(choices.status, 200);
  assert.deepEqual(await choices.json(), { items: [{ id: 4, name: 'Fixture seat' }] });
  await expectError(await request('/products/license-types', { token: business }), 403, 'FORBIDDEN');
});

test('catalog routes serve each collection and avoid caching confidential catalog data', async t => {
  const vendor = { id: 1, vendorName: 'Example vendor', status: 'active', contacts: [] };
  const category = { id: 2, categoryName: 'Example category', description: null, status: 'active' };
  const product = { id: 3, productName: 'Example product', vendorId: vendor.id, vendorName: vendor.vendorName,
    categoryId: category.id, categoryName: category.categoryName, status: 'active' };
  const { request, grant } = await api(t, {
    listVendors: async () => [vendor],
    listProducts: async () => [product],
    listProductCategories: async () => [category],
  });
  const token = grant('admin');

  for (const [path, items] of [['/vendors', [vendor]], ['/products', [product]], ['/product-categories', [category]]]) {
    const response = await request(path, { token });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
    const expected = { items, actions: { view: true, edit: false } };
    assert.deepEqual(await response.json(), expected);
  }
});

test('catalog service reports a missing schema without exposing database details', async t => {
  const service = createCatalogService({
    async listProducts() {
      throw Object.assign(new Error('private database detail'), { code: 'ER_NO_SUCH_TABLE' });
    },
  });
  const { request, grant } = await api(t, service);
  const response = await request('/products', { token: grant('admin') });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: { code: 'CATALOG_SCHEMA_UNAVAILABLE', message: 'The catalog tables or links are unavailable.' },
  });
});

test('catalog writes require a full Admin session, write capability, and CSRF verification', async t => {
  let writes = 0;
  const modify = async () => { writes++; return { id: 7 }; };
  const { request, grant } = await api(t, {
    createVendor: modify, updateVendor: modify, updateVendorStatus: modify,
    createProductCategory: modify, updateProductCategory: modify, updateProductCategoryStatus: modify,
    createProduct: modify, updateProduct: modify,
  });
  const admin = grant('admin', [permission, manage]);
  const readOnlyAdmin = grant('admin');
  const writeOnlyAdmin = grant('admin', [manage]);
  const employee = grant('business_user', [permission, manage]);
  const manager = grant('it_manager', ['subscriptions.view', permission, manage]);
  const temporary = grant('admin', [permission, manage], { passwordChangeRequired: true });
  const preview = grant('admin', [permission, manage], { developmentEmployeeCodeLogin: true });
  const csrf = newAuthToken();

  for (const [path, method, body] of [
    ['/vendors', 'POST', { vendorName: 'Fixture vendor' }],
    ['/vendors/7', 'PATCH', { vendorName: 'Fixture vendor renamed' }],
    ['/vendors/7/status', 'PATCH', { status: 'inactive', reason: 'Contract review complete' }],
    ['/product-categories', 'POST', { categoryName: 'Fixture category', status: 'active' }],
    ['/product-categories/7', 'PUT', { categoryName: 'Renamed' }],
    ['/product-categories/7/status', 'PATCH', { status: 'inactive' }],
    ['/products', 'POST', { productName: 'Fixture product', categoryId: 7, vendorId: 2 }],
    ['/products/7', 'PUT', { categoryId: 8 }],
  ]) {
    const input = { method, body, csrfCookie: csrf, csrfHeader: csrf };
    await expectError(await request(path, input), 401, 'UNAUTHENTICATED');
    await expectError(await request(path, { ...input, token: readOnlyAdmin }), 403, 'FORBIDDEN');
    await expectError(await request(path, { ...input, token: writeOnlyAdmin }), 403, 'FORBIDDEN');
    await expectError(await request(path, { ...input, token: employee }), 403, 'FORBIDDEN');
    await expectError(await request(path, { ...input, token: manager }), 403, 'FORBIDDEN');
    await expectError(await request(path, { ...input, token: temporary }), 403, 'PASSWORD_CHANGE_REQUIRED');
    await expectError(await request(path, { ...input, token: preview }), 403, 'DEVELOPMENT_PREVIEW_READ_ONLY');
    await expectError(await request(path, { ...input, token: admin, csrfHeader: newAuthToken() }), 403, 'CSRF_REJECTED');
    await expectError(await request(path, { ...input, token: admin, csrfCookie: undefined }), 403, 'CSRF_REJECTED');
    await expectError(await request(path, { ...input, token: admin, origin: 'https://example.test' }), 403, 'ORIGIN_REJECTED');
  }
  for (const path of ['/vendors/7', '/product-categories/7', '/products/7']) {
    assert.equal((await request(path, { token: admin, method: 'DELETE' })).status, 404);
  }
  assert.equal(writes, 0);
});

test('vendor read exposes real details and products can be scoped to one vendor', async t => {
  const vendor = {
    id: 16, vendorName: 'Fixture Vendor', vendorCategory: null,
    contacts: [{ id: 2, contactName: 'Fixture Contact', contactEmail: 'contact@example.test', contactPhone: null }],
    subscriptionCount: 1, monthlyCost: null,
  };
  const product = { id: 8, vendorId: 16, productName: 'Fixture Product' };
  const detail = {
    ...vendor, products: [product],
    subscriptions: [{ id: 3, subscriptionName: 'Fixture Draft', billingCycle: 'monthly', status: 'draft', cost: null }],
  };
  const filters = [];
  const service = createCatalogService({
    listVendors: async () => [vendor],
    getVendor: async id => id === 16 ? detail : null,
    listProducts: async vendorId => {
      filters.push(vendorId);
      return vendorId === 16 || vendorId === undefined ? [product] : [];
    },
  });
  const { request, grant } = await api(t, service);
  const admin = grant('admin', [permission, manage]);

  const list = await request('/vendors', { token: admin });
  assert.deepEqual(await list.json(), { items: [vendor], actions: { view: true, edit: true } });
  await expectError(await request('/vendors/16'), 401, 'UNAUTHENTICATED');
  const response = await request('/vendors/16', { token: admin });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { item: detail, actions: { view: true, edit: true } });
  await expectError(await request('/vendors/17', { token: admin }), 404, 'VENDOR_NOT_FOUND');
  for (const path of ['/products', '/products?vendorId=16']) {
    assert.deepEqual(await (await request(path, { token: admin })).json(), { items: [product], actions: { view: true, edit: true } });
  }
  await expectError(await request('/products?vendorId=16&vendorId=17', { token: admin }), 400, 'INVALID_VENDOR_ID');
  await expectError(await request('/products?vendorId=0', { token: admin }), 400, 'INVALID_VENDOR_ID');
  assert.deepEqual(filters, [undefined, 16]);
});

test('vendor writes validate metadata and preserve repository contact and duplicate checks', async t => {
  const operations = [];
  const audits = [];
  const service = createCatalogService({
    async createVendor(payload, audit) {
      audits.push(audit);
      operations.push(['create', payload]);
      if (payload.vendor.vendor_name === 'Duplicate') {
        throw Object.assign(new Error('private database detail'), { code: 'ER_DUP_ENTRY' });
      }
      return { id: 16, vendorName: payload.vendor.vendor_name, status: payload.vendor.status,
        address: payload.vendor.address, gstNumber: payload.vendor.gst_number };
    },
    async updateVendor(id, payload, audit) {
      audits.push(audit);
      operations.push(['update', id, payload]);
      if (id !== 16) return null;
      if (payload.contact?.id === 9) throw Object.assign(new Error('private contact detail'), { code: 'VENDOR_CONTACT_MISMATCH' });
      return { id, status: payload.vendor.status ?? 'active' };
    },
  });
  const { request, grant } = await api(t, service);
  const csrf = newAuthToken();
  const admin = grant('admin', [permission, manage]);
  const write = (path, method, body) => request(path, { token: admin, method, body, csrfHeader: csrf, csrfCookie: csrf });
  const contact = { contactName: 'Fixture Contact', contactEmail: 'contact@example.test', contactPhone: ' +00 1234 ' };

  const create = await write('/vendors', 'POST', { vendorName: '  Fixture vendor  ', website: 'https://example.test',
    address: '  Fixture address  ', gstNumber: '27aapfu0939f1zv', status: 'active', contact });
  assert.equal(create.status, 201);
  assert.deepEqual(await create.json(), { item: { id: 16, vendorName: 'Fixture vendor', status: 'active',
    address: 'Fixture address', gstNumber: '27AAPFU0939F1ZV' } });
  const edit = await write('/vendors/16', 'PATCH', {
    vendorCategory: 'Fixture category',
    contact: { id: 2, contactName: contact.contactName, contactEmail: contact.contactEmail },
  });
  assert.equal(edit.status, 200);
  const deactivate = await write('/vendors/16/status', 'PATCH', { status: 'inactive', reason: ' Vendor review ' });
  assert.equal(deactivate.status, 200);
  assert.deepEqual(await deactivate.json(), { item: { id: 16, status: 'inactive' } });
  const reactivate = await write('/vendors/16/status', 'PATCH', { status: 'active', reason: 'Vendor approved' });
  assert.equal(reactivate.status, 200);
  assert.deepEqual(await reactivate.json(), { item: { id: 16, status: 'active' } });
  assert.deepEqual(operations, [
    ['create', { vendor: { vendor_name: 'Fixture vendor', website: 'https://example.test',
      address: 'Fixture address', gst_number: '27AAPFU0939F1ZV', status: 'active' },
      contact: { contact_name: 'Fixture Contact', contact_email: 'contact@example.test', contact_phone: '+00 1234' } }],
    ['update', 16, { vendor: { vendor_category: 'Fixture category' },
      contact: { id: 2, contact_name: 'Fixture Contact', contact_email: 'contact@example.test' } }],
    ['update', 16, { vendor: { status: 'inactive' }, reason: 'Vendor review' }],
    ['update', 16, { vendor: { status: 'active' }, reason: 'Vendor approved' }],
  ]);
  assert.equal(audits.length, 4);
  assert.ok(audits.every(audit => audit.actorUserId === '1' && typeof audit.ipAddress === 'string'));

  for (const body of [
    {}, { vendorName: '' }, { vendorName: 'Example', website: 'javascript:alert(1)' },
    { vendorName: 'Example', contact: { ...contact, contactEmail: 'invalid' } },
    { vendorName: 'Example', contact: { ...contact, id: 1 } }, { vendorName: 'Example', status: 'deleted' },
    { vendorName: 'Example', gstNumber: 'INVALID' }, { vendorName: 'Example', address: 'x'.repeat(1001) },
  ]) {
    await expectError(await write('/vendors', 'POST', body), 400, 'INVALID_VENDOR');
  }
  await expectError(await write('/vendors/16/status', 'PATCH', { status: 'deleted' }), 400, 'INVALID_VENDOR');
  for (const status of ['active', 'inactive']) {
    for (const reason of [undefined, '', ' \t\n ', 42, 'x'.repeat(256)]) {
      await expectError(await write('/vendors/16/status', 'PATCH', { status, reason }), 400, 'INVALID_VENDOR');
    }
  }
  await expectError(await write('/vendors/16/status', 'PATCH', {
    status: 'inactive', reason: 'Contract expired', actorUserId: 99,
  }), 400, 'INVALID_VENDOR');
  await expectError(await write('/vendors/0/status', 'PATCH', { status: 'active' }), 400, 'INVALID_VENDOR_ID');
  assert.equal(operations.length, 4);
  assert.equal(audits.length, 4);
  await expectError(await write('/vendors', 'POST', { vendorName: 'Duplicate' }), 409, 'VENDOR_DUPLICATE');
  await expectError(await write('/vendors/16', 'PATCH', { contact: { ...contact, id: 9 } }), 409, 'VENDOR_CONTACT_MISMATCH');
  await expectError(await write('/vendors/17/status', 'PATCH', { status: 'active', reason: 'Review complete' }), 404, 'VENDOR_NOT_FOUND');
});

test('category detail returns every matching product name and derives the count', async t => {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const db = table => compiler(table);
  db.raw = compiler.raw.bind(compiler);
  db.transaction = (work, options) => {
    assert.equal(options.readOnly, true);
    return work(db);
  };
  const records = [
    { id: 9, categoryId: 4, productName: 'Fixture equipment', status: 'inactive' },
    { id: 7, categoryId: 4, productName: 'Fixture service', status: 'active' },
    { id: 8, categoryId: 3, productName: 'Fixture software', status: 'active' },
  ];
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    const categoryId = bindings.at(-1);
    if (sql.includes('from `product_categories` as `c`')) {
      assert.match(sql, /where `c`\.`id` = \?/);
      if (![3, 4, 5].includes(categoryId)) return [];
      return [{ id: categoryId, categoryName: 'Fixture category', status: 'inactive', productCount: '0', isProtected: 0 }];
    }
    assert.equal(sql, 'select `id`, `product_name` as `productName` from `products` where `category_id` = ? order by `product_name` asc, `id` asc');
    return records.filter(row => row.categoryId === categoryId).map(({ id, productName }) => ({ id, productName }));
  } });
  const { request, grant } = await api(t, createCatalogService(createCatalogRepository(() => db)));
  const token = grant('it_manager', ['subscriptions.view']);
  const view = id => request('/product-categories/' + id, { token });
  for (const [id, products] of [
    [4, [{ id: 9, productName: 'Fixture equipment' }, { id: 7, productName: 'Fixture service' }]],
    [3, [{ id: 8, productName: 'Fixture software' }]],
    [5, []],
  ]) {
    const response = await view(id);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.item.id, id);
    assert.equal(result.item.productCount, products.length);
    assert.deepEqual(result.item.products, products);
    assert.deepEqual(result.actions, { view: true, edit: false });
  }
  await expectError(await view(6), 404, 'PRODUCT_CATEGORY_NOT_FOUND');
  await expectError(await request('/product-categories/4', { token: grant('business_user', ['subscriptions.view']) }), 403, 'FORBIDDEN');
});

test('category writes validate input, save updates to the same ID, and return product counts', async t => {
  const categories = new Map([[1, {
    id: 1, categoryName: 'Domain Registration', description: null, status: 'active', productCount: 2, isProtected: true,
  }]]);
  const operations = [];
  const audits = [];
  const filters = [];
  const service = createCatalogService({
    listProductCategories: async filter => {
      filters.push(filter);
      return [...categories.values()];
    },
    getProductCategory: async id => categories.get(id),
    async createProductCategory(payload, audit) {
      operations.push(['create', payload]);
      audits.push(audit);
      if ([...categories.values()].some(item => item.categoryName.toLowerCase() === payload.category_name.toLowerCase())) {
        throw Object.assign(new Error('private database detail'), { code: 'ER_DUP_ENTRY' });
      }
      const item = { id: 2, categoryName: payload.category_name, description: payload.description,
        status: payload.status, productCount: 0, isProtected: false };
      categories.set(item.id, item);
      return item;
    },
    async updateProductCategory(id, payload, audit) {
      operations.push(['update', id, payload]);
      audits.push(audit);
      const category = categories.get(id);
      if (!category) return null;
      if (category.isProtected && payload.category_name !== undefined) {
        throw Object.assign(new Error('protected fixture name'), { code: 'DOMAIN_CATEGORY_PROTECTED' });
      }
      const updated = { ...category, categoryName: payload.category_name ?? category.categoryName,
        description: Object.hasOwn(payload, 'description') ? payload.description : category.description };
      categories.set(id, updated);
      return updated;
    },
    async updateProductCategoryStatus(id, status, audit) {
      operations.push(['status', id, status]);
      audits.push(audit);
      const category = categories.get(id);
      if (!category) return null;
      if (category.isProtected && status === 'inactive') {
        throw Object.assign(new Error('protected fixture status'), { code: 'DOMAIN_CATEGORY_PROTECTED' });
      }
      const updated = { ...category, status };
      categories.set(id, updated);
      return updated;
    },
  });
  const { request, grant } = await api(t, service);
  const token = grant('admin', [permission, manage]);
  const csrf = newAuthToken();
  const write = (path, method, body) => request(path, { token, method, body, csrfHeader: csrf, csrfCookie: csrf });
  const path = '/product-categories';
  const read = suffix => request(path + suffix, { token });

  for (const body of [{}, { categoryName: '   ' }, { categoryName: 'Fixture', status: 'enabled' },
    { categoryName: 'Fixture', description: {} }, { categoryName: 'Fixture', id: 2 },
    { categoryName: 'Fixture', actorUserId: 9 }]) {
    await expectError(await write(path, 'POST', body), 400, 'INVALID_PRODUCT_CATEGORY');
  }
  await expectError(await write(path + '/2', 'PUT', { status: 'inactive' }), 400, 'INVALID_PRODUCT_CATEGORY');
  await expectError(await write(path + '/2/status', 'PATCH', { status: 'deleted' }), 400, 'INVALID_PRODUCT_CATEGORY');
  await expectError(await read('/0'), 400, 'INVALID_PRODUCT_CATEGORY_ID');
  await expectError(await read('/9'), 404, 'PRODUCT_CATEGORY_NOT_FOUND');
  await expectError(await write(path, 'POST', { categoryName: '  domain  registration  ', status: 'active' }),
    409, 'DOMAIN_CATEGORY_PROTECTED');
  assert.deepEqual(operations, []);

  const create = await write(path, 'POST', { categoryName: '  Fixture Category  ', description: '  Notes  ', status: 'active' });
  const created = { id: 2, categoryName: 'Fixture Category', description: 'Notes', status: 'active', productCount: 0,
    isProtected: false };
  assert.equal(create.status, 201);
  assert.deepEqual(await create.json(), { item: created });
  assert.deepEqual(await (await read('/2')).json(), { item: created, actions: { view: true, edit: true } });
  assert.equal((await (await read('')).json()).items.find(item => item.id === 1).productCount, 2);
  assert.equal((await read('?status=active&search=%20Fixture%20')).status, 200);
  await expectError(await read('?status=deleted'), 400, 'INVALID_PRODUCT_CATEGORY');
  assert.deepEqual(filters, [{}, { status: 'active', search: 'Fixture' }]);
  await expectError(await write(path, 'POST', { categoryName: '  fixture  category  ', status: 'inactive' }),
    409, 'PRODUCT_CATEGORY_DUPLICATE');

  const edit = await write(path + '/2', 'PUT', { categoryName: 'Renamed Category', description: '' });
  const edited = { ...created, categoryName: 'Renamed Category', description: null };
  assert.equal(edit.status, 200);
  assert.deepEqual(await edit.json(), { item: edited });
  for (const status of ['inactive', 'active']) {
    const response = await write(path + '/2/status', 'PATCH', { status });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { item: { ...edited, status } });
  }
  assert.deepEqual(await (await read('/2')).json(), { item: edited, actions: { view: true, edit: true } });
  await expectError(await write(path + '/1', 'PUT', { categoryName: 'Renamed Domain' }), 409, 'DOMAIN_CATEGORY_PROTECTED');
  await expectError(await write(path + '/1/status', 'PATCH', { status: 'inactive' }), 409, 'DOMAIN_CATEGORY_PROTECTED');
  assert.deepEqual(operations.map(([operation]) => operation), [
    'create', 'create', 'update', 'status', 'status', 'update', 'status',
  ]);
  assert.deepEqual(audits, operations.map(() => ({ actorUserId: '1', ipAddress: '127.0.0.1' })));
});

test('product write routes persist the category ID and surface protected or inactive assignment conflicts', async t => {
  const attempted = [];
  const audits = [];
  const service = createCatalogService({
    async createProduct(fields, audit) {
      audits.push(audit);
      attempted.push(fields);
      if (fields.category_id === 4) throw Object.assign(new Error('inactive fixture'), { code: 'INACTIVE_PRODUCT_CATEGORY' });
      return { id: 11, productName: fields.product_name, vendorId: fields.vendor_id, categoryId: fields.category_id };
    },
    async updateProduct(id, fields, audit) {
      audits.push(audit);
      attempted.push(fields);
      if (fields.category_id === 1) throw Object.assign(new Error('protected fixture'), { code: 'DOMAIN_CATEGORY_PROTECTED' });
      return { id, categoryId: fields.category_id };
    },
  });
  const { request, grant } = await api(t, service);
  const token = grant('admin', [permission, manage]);
  const csrf = newAuthToken();
  const write = (path, method, body) => request(path, { token, method, body, csrfHeader: csrf, csrfCookie: csrf });

  const product = { productName: ' Fixture Product ', vendorId: '3', categoryId: '2', defaultLicenseTypeId: '8' };
  const create = await write('/products', 'POST', product);
  assert.equal(create.status, 201);
  assert.deepEqual(await create.json(), { item: { id: 11, productName: 'Fixture Product', vendorId: 3, categoryId: 2 } });
  const update = await write('/products/11', 'PUT', { categoryId: '3', defaultLicenseTypeId: null });
  assert.equal(update.status, 200);
  assert.deepEqual(await update.json(), { item: { id: 11, categoryId: 3 } });
  await expectError(await write('/products', 'POST', { ...product, categoryId: '4' }), 409, 'INACTIVE_PRODUCT_CATEGORY');
  await expectError(await write('/products/11', 'PUT', { categoryId: '1' }), 409, 'DOMAIN_CATEGORY_PROTECTED');
  await expectError(await write('/products/11', 'PUT', { defaultLicenseTypeId: 0 }), 400, 'INVALID_PRODUCT_LICENSE_TYPE_ID');
  const uncategorized = await write('/products', 'POST', { productName: 'Fixture uncategorized', vendorId: 3 });
  assert.equal(uncategorized.status, 201);
  assert.equal((await uncategorized.json()).item.categoryId, null);
  const cleared = await write('/products/11', 'PUT', { categoryId: null });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).item.categoryId, null);
  assert.equal((await write('/products/11', 'PUT', { productName: 'Renamed' })).status, 200);
  await expectError(await write('/products', 'POST', { productName: ' ', vendorId: 3 }), 400, 'INVALID_PRODUCT');
  await expectError(await write('/products', 'POST', { productName: 'Fixture no vendor' }), 400, 'INVALID_VENDOR_ID');
  await expectError(await write('/products/11', 'PUT', { categoryId: 0 }), 400, 'INVALID_PRODUCT_CATEGORY_ID');
  assert.deepEqual(attempted.map(fields => fields.category_id), [2, 3, 4, 1, null, null, undefined]);
  assert.deepEqual(attempted.map(fields => fields.default_license_type_id), [8, null, 8, undefined, undefined, undefined, undefined]);
  assert.equal(audits.length, 7);
  assert.ok(audits.every(audit => audit.actorUserId === '1' && typeof audit.ipAddress === 'string'));
});

test('repository safeguards protect subscription classification and preserve existing inactive assignments', async t => {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const db = table => compiler(table);
  db.raw = (...args) => compiler.raw(...args);
  db.transaction = async work => work(db);
  const repository = createCatalogRepository(() => db);
  const categories = new Map([
    [1, { id: 1, categoryName: 'Domain Registration', status: 'active', isProtected: 1 }],
    [2, { id: 2, categoryName: 'Regular software', status: 'active', isProtected: 0 }],
    [3, { id: 3, categoryName: 'Retired software', status: 'inactive', isProtected: 0 }],
  ]);
  const categoryByProduct = new Map([[11, 2], [12, 1], [13, 3], [14, 2]]);
  const linkedProducts = new Set([11, 12]);
  const writes = [];
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    if (sql.startsWith('select') && sql.includes('from `product_categories` where `id` = ?')) {
      assert.match(sql, /for update/);
      return categories.get(bindings[1]);
    }
    if (sql.startsWith('select') && sql.includes('from `product_categories` where `id` in')) {
      assert.match(sql, /(?:for share|lock in share mode)/);
      return bindings.slice(1).map(id => categories.get(id)).filter(Boolean);
    }
    if (sql.startsWith('select') && sql.includes('from `products` where `id` = ?')) {
      assert.match(sql, /for update/);
      return { id: bindings[0], vendor_id: 1, category_id: categoryByProduct.get(bindings[0]) };
    }
    if (sql.startsWith('select') && sql.includes('from `products` as `p`')) {
      const [id] = bindings;
      assert.match(sql, /exists [(]+select .* from `subscriptions`/i);
      return { id, categoryId: categoryByProduct.get(id), hasSubscriptions: Number(linkedProducts.has(id)), currentBillingCycles: id === 11 ? 'monthly,yearly' : null };
    }
    if (sql.startsWith('select') && sql.includes('from `subscriptions` where `product_id` = ?')) {
      return linkedProducts.has(bindings[0]) ? { id: 1 } : undefined;
    }
    if (sql.startsWith('update `products`') && sql.includes('`category_id` = ?')) {
      categoryByProduct.set(bindings.at(-1), bindings[0]);
    }
    if (/^(?:update|insert)/.test(sql)) {
      writes.push({ sql, bindings });
      return 1;
    }
    assert.fail('Unexpected catalog query: ' + sql);
  } });

  const protectedCategory = { code: 'DOMAIN_CATEGORY_PROTECTED' };
  await assert.rejects(() => repository.updateProductCategory(1, { category_name: 'Renamed' }), protectedCategory);
  await assert.rejects(() => repository.updateProductCategoryStatus(1, 'inactive'), protectedCategory);
  await assert.rejects(() => repository.updateProduct(11, { category_id: 1 }), protectedCategory);
  await assert.rejects(() => repository.updateProduct(12, { category_id: 2 }), protectedCategory);
  await assert.rejects(() => repository.updateProduct(12, { category_id: null }), protectedCategory);

  const inactive = { code: 'INACTIVE_PRODUCT_CATEGORY' };
  await assert.rejects(() => repository.updateProduct(11, { category_id: 3 }), inactive);
  await assert.rejects(() => repository.createProduct({ vendor_id: 1, category_id: 3, product_name: 'New' }), inactive);
  assert.deepEqual(writes, []);

  assert.deepEqual(await repository.getProduct(11), { id: 11, categoryId: 2, hasSubscriptions: true, billingCycles: ['monthly', 'yearly'] });
  assert.deepEqual(await repository.getProduct(14), { id: 14, categoryId: 2, hasSubscriptions: false, billingCycles: [] });
  assert.deepEqual(await repository.updateProduct(13, { category_id: 3, description: 'Retained assignment' }),
    { id: 13, categoryId: 3, hasSubscriptions: false, billingCycles: [] });
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /^update `products`/);
  assert.deepEqual(writes[0].bindings, [3, 'Retained assignment', 13]);

  for (const categoryId of [1, 2]) {
    assert.deepEqual(await repository.updateProduct(14, { category_id: categoryId }),
      { id: 14, categoryId, hasSubscriptions: false, billingCycles: [] });
    assert.deepEqual(writes.at(-1).bindings, [categoryId, 14]);
  }
});

test('vendor reads normalize posted recurring costs and require complete verified pricing', async t => {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const db = table => compiler(table);
  db.raw = (...args) => compiler.raw(...args);
  db.transaction = async (read, { readOnly }) => {
    assert.equal(readOnly, true);
    return read(db);
  };
  const vendors = [1, 2, 3, 4, 5, 6].map(id => ({ id }));
  const yearly = { vendorId: 1, billingCycle: 'yearly', currency: 'INR', totalAmount: '141600.00', taxAmount: '21600.00' };
  const prices = [
    yearly,
    { ...yearly, billingCycle: 'quarterly', currency: 'inr', totalAmount: '35400.00', taxAmount: '5400.00' },
    { ...yearly, billingCycle: 'monthly', currency: 'USD', totalAmount: '118.00', taxAmount: '18.00' },
    { ...yearly, billingCycle: 'one_time', monthlyEquivalent: '1000.00' },
    { ...yearly, vendorId: 2, isDemo: 1 },
    { vendorId: 2, billingCycle: 'yearly', currency: null, isDemo: 0 },
    { ...yearly, vendorId: 3, billingCycle: 'one_time', monthlyEquivalent: null },
    { ...yearly, vendorId: 4, monthlyEquivalent: '0.00' },
  ];
  // Each subscription is counted once: verified, workbook estimate, sample data or unavailable.
  const notes = metadata => '\n[AssetCentral subscription draft v1]\n' + JSON.stringify(metadata);
  const seatRow = { sourceKey: 'ROW-S', values: { 'Monthly usd': 21.32, Renewal: 'Monthly' } };
  const costSources = [
    { id: 1, vendorId: 1, status: 'active', billingCycle: 'yearly', financialId: 9, isDemo: 0, internalNotes: null },
    { id: 2, vendorId: 2, status: 'active', billingCycle: 'yearly', financialId: 8, isDemo: 1, internalNotes: null },
    { id: 3, vendorId: 5, status: 'draft', billingCycle: 'yearly', financialId: null, isDemo: 0,
      internalNotes: notes({ sourceCost: { currency: 'INR', monthlyAmount: '74.92', equivalentCurrency: 'USD', equivalentAmount: '0.78' },
        provenance: { workbookSources: [{ sourceKey: 'ROW-1', values: { 'Yearly INR Amount': 899, Renewal: 'Yearly' } }] } }) },
    { id: 4, vendorId: 5, status: 'pending_approval', billingCycle: 'monthly', financialId: null, isDemo: 0,
      internalNotes: notes({ sourceCost: { currency: 'USD', monthlyAmount: '42.64' }, provenance: { workbookSources: [seatRow, seatRow] } }) },
    { id: 5, vendorId: 5, status: 'draft', billingCycle: 'monthly', financialId: null, isDemo: 0,
      internalNotes: notes({ sourceCost: { currency: 'INR', monthlyAmount: '1000.00' } }) },
    { id: 6, vendorId: 6, status: 'draft', billingCycle: null, financialId: null, isDemo: 0,
      internalNotes: notes({ sourceCost: null, provenance: { workbookSources: [{ sourceKey: 'ROW-2', values: { 'Yearly INR Amount': 173873 } }] } }) },
    { id: 7, vendorId: 6, status: 'draft', billingCycle: 'monthly', financialId: null, isDemo: 0,
      internalNotes: notes({ sourceCost: { currency: 'USD', monthlyAmount: '2132.00' }, provenance: { workbookSources: [seatRow] } }) },
  ];
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    if (sql.includes('from `vendor_billing_periods`')) return [];
    if (sql.includes('from `vendors`')) {
      return bindings.includes(1) ? [vendors[0]] : vendors;
    }
    if (sql.includes('from `vendor_contacts`') || sql.includes('from `products` as `p`')) return [];
    if (sql.includes('from `app_settings`')) return undefined; // No purchase approval policy is configured.
    if (sql.includes('inner join `products` as `p`')) {
      assert.ok(bindings.includes('DEMO / NOT REAL PROCUREMENT%'));
      return [
        { ...yearly, id: 10, subscriptionName: 'Annual', isDemo: 0 },
        { ...yearly, id: 11, subscriptionName: 'Sample', isDemo: 1 },
      ];
    }
    if (sql.includes('`s`.`internal_notes` as `internalNotes`') && sql.includes('left join `subscription_financial_history`')
      && !sql.includes('inner join `products` as `p`')) {
      for (const status of ['draft', 'pending_approval', 'active']) assert.ok(bindings.includes(status));
      return bindings.includes(1) ? costSources.filter(row => row.vendorId === 1) : costSources;
    }
    if (sql.includes('left join `subscription_financial_history`')) {
      assert.ok(bindings.includes('active'));
      assert.ok(bindings.includes('DEMO / NOT REAL PROCUREMENT%'));
      assert.match(sql, /UTC_DATE\(\)/u);
      assert.match(sql, /COUNT\(\*\) = 1/u);
      return bindings.includes(1) ? prices.filter(row => row.vendorId === 1) : prices;
    }
    if (sql.includes('from `subscriptions` as `s`')) {
      return [{ vendorId: 5, subscriptionCount: 1, draftCount: 1 }, { vendorId: 6, subscriptionCount: 1, draftCount: 0 }];
    }
    assert.fail('Unexpected catalog query: ' + sql);
  } });

  const { request, grant } = await api(t, createCatalogService(createCatalogRepository(() => db)));
  const options = { token: grant('admin') };
  const list = await request('/vendors', options);
  assert.equal(list.status, 200);
  const { items } = await list.json();
  const verified = [{ currency: 'INR', amount: '20000.00' }, { currency: 'USD', amount: '100.00' }];
  assert.deepEqual(items.map(item => item.monthlyCost), [verified, null, null, [{ currency: 'INR', amount: '0.00' }], null, null]);
  assert.equal(items[4].draftSubscriptionCount, 1);
  assert.deepEqual(items.map(item => item.verifiedMonthlyCost), items.map(item => item.monthlyCost));
  assert.deepEqual(items.map(item => item.demoMonthlyCost), [
    null, [{ currency: 'INR', amount: '10000.00' }], null, null, null, null,
  ]);
  assert.deepEqual(items.map(item => [item.sourceMonthlyEstimate, item.sourceEstimateSubscriptionCount,
    item.costUnavailableSubscriptionIds, item.sampleSubscriptionCount]), [
    [null, 0, [], 0],
    [null, 0, [], 1],
    [null, 0, [], 0],
    [null, 0, [], 0],
    // INR workbook and entered estimates total together; USD stays separate and the USD equivalent is never added.
    [[{ currency: 'INR', amount: '1074.92' }, { currency: 'USD', amount: '42.64' }], 3, [], 0],
    // No billing cycle (#6) and a total that no longer matches its single seat row (#7) are reported, not estimated.
    [null, 0, [6, 7], 0],
  ]);
  // A vendor without a verified amount gets the exact reasons, naming the subscriptions involved.
  assert.deepEqual(items[0].verifiedCostReasons, []);
  assert.deepEqual(items[1].verifiedCostReasons.map(reason => [reason.code, reason.subscriptionIds]), [['sample_only', [2]]]);
  assert.equal(items[1].verifiedCostReasons[0].message, '1 sample subscription (#2) is DEMO data and never counts as genuine expenditure.');
  assert.deepEqual(items[2].verifiedCostReasons.map(reason => reason.code), ['no_subscriptions']);
  assert.deepEqual(items[5].verifiedCostReasons.map(reason => [reason.code, reason.subscriptionIds]), [
    ['purchase_not_submitted', [6, 7]], ['missing_contract_dates', [6, 7]], ['missing_responsible_it_manager', [6, 7]],
    ['missing_owner', [6, 7]], ['missing_scope', [6, 7]], ['missing_invoice_evidence', [6, 7]], ['approval_policy_unconfigured', []],
  ]);

  const detail = await request('/vendors/1', options);
  assert.equal(detail.status, 200);
  const { item } = await detail.json();
  assert.deepEqual(item.monthlyCost, verified);
  assert.deepEqual(item.subscriptions.map(row => row.cost), [
    { currency: 'INR', totalAmount: '141600.00', monthlyEquivalent: '10000.00' },
    { currency: 'INR', totalAmount: '141600.00', monthlyEquivalent: '10000.00' },
  ]);
  assert.deepEqual(item.subscriptions.map(row => [row.isSample, row.sourceEstimate]), [[false, null], [true, null]]);
});

test('vendor billing is optional and validates all required fields on create and edit', async t => {
  const saved = [];
  const service = createCatalogService({
    async createVendor(payload) { saved.push(payload); return { id: 16 }; },
    async updateVendor(id, payload) { saved.push(payload); return { id }; },
  });
  const { request, grant } = await api(t, service);
  const token = grant('admin', [permission, manage]);
  const csrf = newAuthToken();
  const write = (path, method, body) => request(path, { token, method, body, csrfHeader: csrf, csrfCookie: csrf });
  assert.equal((await write('/vendors', 'POST', { vendorName: 'Vendor without billing' })).status, 201);
  assert.equal(Object.hasOwn(saved[0], 'billingDetails'), false);
  const billing = { billingCycle: 'every_two_months', currency: 'GBP', amount: '101.01' };
  assert.equal((await write('/vendors', 'POST', { vendorName: 'Vendor with billing', billingDetails: billing })).status, 201);
  assert.deepEqual(saved[1].billingDetails, billing);
  assert.equal((await write('/vendors/16', 'PATCH', { billingDetails: null })).status, 200);
  assert.equal(saved[2].billingDetails, null);
  for (const billingDetails of [true, {}, { ...billing, billingCycle: 'one_time' }, { ...billing, currency: 'Other' },
    { ...billing, currency: 'ZZZ' }, { ...billing, amount: '' }, { ...billing, amount: -1 },
    { ...billing, amount: '1.001' }, { ...billing, amount: '1000000000000' },
    { ...billing, monthlyEquivalentCost: '50.51' }]) {
    await expectError(await write('/vendors', 'POST', { vendorName: 'Invalid billing', billingDetails }), 400, 'INVALID_VENDOR');
    await expectError(await write('/vendors/16', 'PATCH', { billingDetails }), 400, 'INVALID_VENDOR');
  }
  assert.equal(saved.length, 3);
});
