'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createPhysicalAssetRoutes } = require('../src/modules/physical-assets/physical-asset.routes.js');
const { createPhysicalAssetService } = require('../src/modules/physical-assets/physical-asset.service.js');
const { createPhysicalAssetRepository } = require('../src/modules/physical-assets/physical-asset.repository.js');
const { createCatalogRoutes } = require('../src/modules/vendors/catalog.routes.js');
const { createCatalogService } = require('../src/modules/vendors/catalog.service.js');
const { createCatalogRepository } = require('../src/modules/vendors/catalog.repository.js');

async function migrate(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

async function seed(db) {
  await db('buh_master').insert({ id: 11, buh_code: 'FIX-BUH', buh_name: 'Fixture BUH' });
  await db('divisions').insert({ id: 21, division_name: 'Fixture Division', buh_id: 11 });
  await db('departments').insert({ id: 31, department_name: 'Fixture Department', division_id: 21 });
  await db('employees').insert([
    { id: 1, employee_code: 'FIX-ADMIN', full_name: 'Fixture Administrator', work_email: 'admin@example.test', department_id: 31 },
    { id: 2, employee_code: 'FIX-REG', full_name: 'Fixture Registrar', work_email: 'registrar@example.test', department_id: 31 },
    { id: 3, employee_code: 'FIX-ASSIGN', full_name: 'Fixture Assigner', work_email: 'assigner@example.test', department_id: 31 },
  ]);
  await db('roles').insert([{ id: 1, code: 'admin', name: 'Administrator' }, { id: 2, code: 'it_manager', name: 'IT Manager' },
    { id: 3, code: 'business_user', name: 'Business User' }]);
  await db('users').insert([{ id: 1, employee_id: 1, role_id: 1, password_hash: 'fixture-unused-login' },
    { id: 2, employee_id: 2, role_id: 2, password_hash: 'fixture-unused-login' },
    { id: 3, employee_id: 3, role_id: 2, password_hash: 'fixture-unused-login' }]);
  await db('vendors').insert([{ id: 1, vendor_name: 'Fixture Hardware Vendor', vendor_code: 'FIX-HW' },
    { id: 2, vendor_name: 'Retired Vendor', vendor_code: 'RETIRED', status: 'inactive' }]);
}

async function startApi(db) {
  const origin = 'http://127.0.0.1:5173';
  const accounts = new Map([
    // The administrator holds every grant, including settings.manage for the Vendor API.
    ['admin', ['1', 'admin', null]],
    ['registrar', ['2', 'it_manager', ['physical-assets.view', 'physical-assets.register', 'subscriptions.view']]],
    ['assigner', ['3', 'it_manager', ['physical-assets.view', 'physical-assets.assign', 'subscriptions.view']]],
  ].map(([name, [id, role, grants]]) => [name, { token: newAuthToken(), user: { id, role }, grants }]));
  const loadPermissions = async (id, _role, requested) => {
    const account = [...accounts.values()].find(item => item.user.id === String(id));
    return requested.filter(grant => account && (account.grants === null || account.grants.includes(grant)));
  };
  const auth = {
    enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return [...accounts.values()].find(account => account.token === token); } },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createPhysicalAssetRoutes(auth, loadPermissions, createPhysicalAssetService(createPhysicalAssetRepository(() => db))));
  app.use('/api/v1', createCatalogRoutes(auth, loadPermissions, createCatalogService(createCatalogRepository(() => db))));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function call(route, { method = 'GET', account = 'admin', body, status = 200, code } = {}) {
    const token = newAuthToken();
    const headers = { Origin: origin, Cookie: 'iam_session=' + accounts.get(account).token + (method === 'GET' ? '' : '; iam_csrf=' + token) };
    if (method !== 'GET') headers['X-CSRF-Token'] = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + route, { method, headers, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, method + ' ' + route + ' ' + JSON.stringify(data));
    if (code) assert.equal(data.error?.code, code);
    return data;
  }
  return { call, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}

const count = async (db, table) => Number((await db(table).count('* as n').first()).n);

test('Procurement drafts save to asset_procurements and asset_purchase_lines, and new vendors use the Vendor API, in isolated MySQL', {
  skip: process.env.PHYSICAL_ASSETS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local isolated MySQL server.');
  const { database: _main, ...connection } = config.connection;
  const admin = knex({ ...config, connection });
  const schema = 'physical_procurement_fixture_' + randomBytes(6).toString('hex');
  let created = false;
  let db;
  let api;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await migrate(db);
    await seed(db);
    api = await startApi(db);
    const { call } = api;

    // Masters and one SAMPLE asset with its own purchase history.
    const masters = '/physical-assets/masters/';
    const { item: laptop } = await call(masters + 'categories', { method: 'POST', status: 201, body: { code: 'LAP', name: 'Laptop' } });
    const { item: maker } = await call(masters + 'manufacturers', { method: 'POST', status: 201, body: { code: 'NS', name: 'Northstar' } });
    const { item: model } = await call(masters + 'models', { method: 'POST', status: 201,
      body: { name: 'Fieldbook 14', modelNumber: 'FB14', manufacturerId: maker.id, categoryId: laptop.id } });
    const { item: retiredModel } = await call(masters + 'models', { method: 'POST', status: 201,
      body: { name: 'Fieldbook 10', manufacturerId: maker.id, categoryId: laptop.id, status: 'inactive' } });
    const { item: store } = await call(masters + 'locations', { method: 'POST', status: 201,
      body: { code: 'STORE', name: 'IT store', locationType: 'store' } });
    const { item: sample } = await call('/physical-assets', { method: 'POST', status: 201, body: {
      name: 'Fixture sample laptop', categoryId: laptop.id, manufacturerId: maker.id, modelId: model.id, serialNumber: 'DEMO-PROC-1',
      locationId: store.id, vendorId: 1, purchaseOrderNumber: 'PO-SAMPLE', invoiceNumber: 'INV-SAMPLE', purchaseDate: '2026-10-01',
      purchaseCost: '1000.00', currency: 'INR', notes: '[SAMPLE DATA] fixture' } });
    const sampleBefore = await db('physical_assets').where('id', sample.id).first();
    const historyBefore = await count(db, 'asset_status_history');

    // Validation: required fields, totals computed by the server, and invoice/tax/notes are not accepted from a draft.
    const draft = { vendorId: 1, purchaseOrderNumber: ' PO-2026-001 ', purchaseDate: '2026-11-20', currency: 'usd',
      lines: [{ modelId: model.id, quantity: 3, unitCost: '1250.50' }] };
    await call('/physical-assets/procurements', { method: 'POST', status: 400, code: 'INVALID_PHYSICAL_ASSET_INPUT',
      body: { ...draft, invoiceNumber: 'INV-1' } });
    await call('/physical-assets/procurements', { method: 'POST', status: 400, code: 'INVALID_PHYSICAL_ASSET_INPUT',
      body: { ...draft, lines: [{ ...draft.lines[0], taxAmount: '10.00' }] } });
    await call('/physical-assets/procurements', { method: 'POST', status: 400, body: { ...draft, vendorId: 'abc' } });
    await call('/physical-assets/procurements', { method: 'POST', status: 400, body: { ...draft, lines: [] } });
    await call('/physical-assets/procurements', { method: 'POST', status: 400, body: { ...draft, lines: [{ ...draft.lines[0], quantity: 0 }] } });
    await call('/physical-assets/procurements', { method: 'POST', status: 400, body: { ...draft, lines: [{ ...draft.lines[0], unitCost: '1.234' }] } });
    await call('/physical-assets/procurements', { method: 'POST', status: 400, body: { ...draft, purchaseDate: '2999-01-01' } });
    await call('/physical-assets/procurements', { method: 'POST', status: 409, code: 'ASSET_VENDOR_INACTIVE', body: { ...draft, vendorId: 2 } });
    await call('/physical-assets/procurements', { method: 'POST', status: 404, code: 'ASSET_VENDOR_NOT_FOUND', body: { ...draft, vendorId: 99 } });
    await call('/physical-assets/procurements', { method: 'POST', status: 409, code: 'ASSET_MODEL_INACTIVE',
      body: { ...draft, lines: [{ ...draft.lines[0], modelId: retiredModel.id }] } });

    // Permissions: saving needs physical-assets.register; reading needs physical-assets.view.
    await call('/physical-assets/procurements', { method: 'POST', account: 'assigner', status: 403, body: draft });
    assert.equal(await count(db, 'asset_procurements'), 0);

    const { item: saved } = await call('/physical-assets/procurements', { method: 'POST', account: 'registrar', status: 201, body: draft });
    assert.deepEqual({ ...saved, createdAt: undefined, lines: undefined }, {
      id: saved.id, reference: 'PROC-' + String(saved.id).padStart(6, '0'), vendorId: 1, vendorName: 'Fixture Hardware Vendor',
      purchaseOrderNumber: 'PO-2026-001', invoiceNumber: null, purchaseDate: '2026-11-20', currency: 'USD',
      subtotalAmount: '3751.50', taxAmount: '0.00', totalAmount: '3751.50', status: 'draft', createdByName: 'Fixture Registrar',
      createdAt: undefined, lines: undefined,
    });
    assert.deepEqual(saved.lines.map(line => [line.lineNumber, line.categoryId, line.modelId, line.manufacturerName, line.modelName,
      line.quantity, line.unitCost, line.lineTotal]), [[1, laptop.id, model.id, 'Northstar', 'Fieldbook 14', 3, '1250.50', '3751.50']]);

    // A repeated Save for the same vendor and PO is refused, so drafts are not duplicated.
    await call('/physical-assets/procurements', { method: 'POST', status: 409, code: 'ASSET_PROCUREMENT_PO_DUPLICATE',
      body: { ...draft, purchaseOrderNumber: 'PO-2026-001' } });

    // MySQL rows: invoice, tax and notes columns are kept and stay empty for the later verified workflow.
    const row = await db('asset_procurements').where('id', saved.id).first();
    assert.deepEqual([row.vendor_id, row.purchase_order_number, row.invoice_number, row.invoice_date, row.notes, row.tax_amount,
      row.subtotal_amount, row.total_amount, row.status, row.posted_at, row.created_by],
    [1, 'PO-2026-001', null, null, null, '0.00', '3751.50', '3751.50', 'draft', null, 2]);
    const lines = await db('asset_purchase_lines').where('procurement_id', saved.id);
    assert.deepEqual(lines.map(line => [line.line_number, line.category_id, line.model_id, line.quantity, line.unit_cost, line.tax_amount,
      line.line_total]), [[1, laptop.id, model.id, 3, '1250.50', '0.00', '3751.50']]);
    const auditRow = await db('audit_logs').where({ module: 'physical_assets', action: 'procurement_draft_created', record_id: saved.id }).first();
    assert.equal(auditRow.actor_user_id, 2);

    // Persistence after a refresh: a fresh read through the records and procurement endpoints returns the draft.
    const records = await call('/physical-assets/records', { account: 'assigner' });
    assert.deepEqual(records.procurements.map(item => item.id), [saved.id]);
    assert.deepEqual((await call('/physical-assets/procurements', { account: 'assigner' })).items.map(item => item.reference), [saved.reference]);

    const editPath = '/physical-assets/procurements/' + saved.id;
    const edit = { ...draft, purchaseOrderNumber: '', purchaseDate: '', currency: 'INR',
      lines: [{ id: saved.lines[0].id, modelId: model.id, quantity: 2, unitCost: '99.95' }] };
    await call(editPath, { method: 'PUT', account: 'assigner', status: 403, body: edit });
    await call(editPath, { method: 'PUT', status: 409, code: 'ASSET_PROCUREMENT_LINES_CHANGED',
      body: { ...edit, lines: [{ ...edit.lines[0], id: 99999 }] } });
    const { item: edited } = await call(editPath, { method: 'PUT', account: 'registrar', body: edit });
    assert.deepEqual([edited.id, edited.reference, edited.status, edited.purchaseOrderNumber, edited.purchaseDate,
      edited.currency, edited.totalAmount], [saved.id, saved.reference, 'draft', null, null, 'INR', '199.90']);
    assert.deepEqual(edited.lines.map(line => [line.id, line.lineNumber, line.quantity, line.unitCost, line.lineTotal]),
      [[saved.lines[0].id, 1, 2, '99.95', '199.90']]);
    assert.deepEqual((await call('/physical-assets/procurements', { account: 'assigner' })).items, [edited]);
    const editAudit = await db('audit_logs').where({ module: 'physical_assets', action: 'procurement_draft_updated', record_id: saved.id }).first();
    assert.equal(editAudit.actor_user_id, 2);

    // Add New Vendor goes through the existing Vendor API: administrators only, duplicates refused, then usable at once.
    const vendorCount = await count(db, 'vendors');
    await call('/vendors', { method: 'POST', account: 'registrar', status: 403,
      body: { vendorName: 'Brand New Supplier', vendorCode: 'BRAND-NEW-SUPPLIER', vendorCategory: 'IT Hardware' } });
    await call('/vendors', { method: 'POST', status: 409, code: 'VENDOR_DUPLICATE',
      body: { vendorName: 'fixture hardware vendor', vendorCode: 'FIX-HW-2', vendorCategory: 'IT Hardware' } });
    await call('/vendors', { method: 'POST', status: 409, code: 'VENDOR_DUPLICATE',
      body: { vendorName: 'Another Supplier', vendorCode: 'FIX-HW', vendorCategory: 'IT Hardware' } });
    assert.equal(await count(db, 'vendors'), vendorCount);
    const { item: vendor } = await call('/vendors', { method: 'POST', status: 201,
      body: { vendorName: 'Brand New Supplier', vendorCode: 'BRAND-NEW-SUPPLIER', vendorCategory: 'IT Hardware' } });
    assert.equal(await count(db, 'vendors'), vendorCount + 1);
    const lookups = await call('/physical-assets/lookups', { account: 'registrar' });
    assert.deepEqual(lookups.vendors.map(item => item.name), ['Brand New Supplier', 'Fixture Hardware Vendor']);
    const { item: second } = await call('/physical-assets/procurements', { method: 'POST', account: 'registrar', status: 201,
      body: { vendorId: vendor.id, currency: 'INR', lines: [
        { modelId: model.id, quantity: 1, unitCost: 999 }, { modelId: model.id, quantity: 1, unitCost: 1 },
      ] } });
    assert.deepEqual([second.vendorName, second.totalAmount, second.currency, second.purchaseOrderNumber, second.purchaseDate],
      ['Brand New Supplier', '1000.00', 'INR', null, null]);
    const secondPath = '/physical-assets/procurements/' + second.id;
    const reorder = { vendorId: vendor.id, currency: 'INR', lines: second.lines.toReversed().map(line =>
      ({ id: line.id, modelId: line.modelId, quantity: line.quantity + 1, unitCost: line.unitCost })) };
    const { item: reordered } = await call(secondPath, { method: 'PUT', status: 200, body: reorder });
    assert.deepEqual(reordered.lines.map(line => [line.id, line.lineNumber, line.quantity]),
      second.lines.map(line => [line.id, line.lineNumber, 2]));
    assert.equal(reordered.totalAmount, '2000.00');

    // Recorded invoice evidence and cancelled status are locked to draft editing.
    await db('asset_procurements').where('id', second.id).update({ invoice_number: 'FIXTURE-INVOICE' });
    await call(secondPath, { method: 'PUT', status: 409, code: 'ASSET_PROCUREMENT_DRAFT_LOCKED', body: reorder });
    assert.equal((await db('asset_procurements').where('id', second.id).first('invoice_number')).invoice_number, 'FIXTURE-INVOICE');
    await db('asset_procurements').where('id', saved.id).update({ status: 'cancelled' });
    await call(editPath, { method: 'PUT', status: 409, code: 'ASSET_PROCUREMENT_DRAFT_LOCKED', body: edit });

    // Existing vendors, the SAMPLE asset and its purchase and status history are untouched.
    assert.deepEqual(await db('physical_assets').where('id', sample.id).first(), sampleBefore);
    assert.equal(sampleBefore.data_class, 'sample_test');
    assert.equal(await count(db, 'asset_status_history'), historyBefore);
    assert.deepEqual((await db('vendors').whereIn('id', [1, 2]).orderBy('id')).map(item => [item.vendor_name, item.status]),
      [['Fixture Hardware Vendor', 'active'], ['Retired Vendor', 'inactive']]);
    assert.equal(await count(db, 'asset_procurements'), 2);
    assert.equal(await count(db, 'asset_purchase_lines'), 3);
  } finally {
    await api?.close();
    await db?.destroy();
    if (created) await admin.raw('DROP DATABASE IF EXISTS ??', [schema]);
    await admin.destroy();
  }
});
