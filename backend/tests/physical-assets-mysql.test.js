'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createPhysicalAssetRoutes } = require('../src/modules/physical-assets/physical-asset.routes.js');
const { createPhysicalAssetService } = require('../src/modules/physical-assets/physical-asset.service.js');
const { createPhysicalAssetRepository } = require('../src/modules/physical-assets/physical-asset.repository.js');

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

// Fixture organization mirrors main MySQL: active units, archived sample units and an archived sample employee.
async function seed(db) {
  await db('buh_master').insert([
    { id: 11, buh_code: 'FIX-BUH-N', buh_name: 'Fixture North' },
    { id: 12, buh_code: 'FIX-BUH-S', buh_name: 'Fixture South' },
    { id: 13, buh_code: 'SMP-BUH', buh_name: 'Archived Sample BUH', status: 'Inactive', archived_at: db.fn.now() },
    { id: 14, buh_code: 'FIX-BUH-E', buh_name: 'Fixture East' },
  ]);
  await db('divisions').insert([
    { id: 21, division_name: 'Engineering', buh_id: 11 },
    { id: 22, division_name: 'Business Systems', buh_id: 12 },
    { id: 23, division_name: 'Archived Sample Division', buh_id: 13, status: 'inactive', archived_at: db.fn.now() },
    // An active BUH and Division without any Department still appear in organization filters.
    { id: 24, division_name: 'Planning', buh_id: 14 },
  ]);
  await db('departments').insert([
    { id: 31, department_name: 'Development', division_id: 21 },
    { id: 32, department_name: 'IT Operations', division_id: 22 },
    { id: 33, department_name: 'Archived Sample Department', division_id: 23, status: 'inactive', archived_at: db.fn.now() },
  ]);
  await db('employees').insert([
    { id: 1, employee_code: 'FIX-ADMIN', full_name: 'Fixture Administrator', work_email: 'admin@example.test', department_id: 31 },
    { id: 2, employee_code: 'FIX-MGR', full_name: 'Fixture Manager', work_email: 'manager@example.test', department_id: 32 },
    { id: 3, employee_code: 'FIX-DEV', full_name: 'Fixture Developer', work_email: 'dev@example.test', department_id: 31 },
    { id: 4, employee_code: 'FIX-OPS', full_name: 'Fixture Operator', work_email: 'ops@example.test', department_id: 32 },
    { id: 5, employee_code: 'FIX-NODEPT', full_name: 'Fixture Unplaced', work_email: 'unplaced@example.test', department_id: null },
  ]);
  await db('roles').insert([{ id: 1, code: 'admin', name: 'Administrator' }, { id: 2, code: 'it_manager', name: 'IT Manager' },
    { id: 3, code: 'business_user', name: 'Business User' }]);
  await db('users').insert([{ id: 1, employee_id: 1, role_id: 1, password_hash: 'fixture-unused-login' },
    { id: 2, employee_id: 2, role_id: 2, password_hash: 'fixture-unused-login' }]);
  await db('employees').insert({ id: 6, employee_code: 'SMP-0001', full_name: 'Archived Sample Person', work_email: 'smp@example.test',
    department_id: 33, is_active: false, exit_date: '2026-01-01', exit_remarks: 'Archived sample', exited_by_user_id: 1, archived_at: db.fn.now() });
  await db('vendors').insert([{ id: 1, vendor_name: 'Fixture Hardware Vendor' }, { id: 2, vendor_name: 'Retired Vendor', status: 'inactive' }]);
  await db('cost_centers').insert({ id: 41, department_id: 31, cost_center_code: 'FIX-CC', cost_center_name: 'Fixture Center' });
}

async function startApi(db) {
  const origin = 'http://127.0.0.1:5173';
  const all = ['physical-assets.view', 'physical-assets.masters', 'physical-assets.register', 'physical-assets.assign', 'physical-assets.dispose'];
  const accounts = new Map([
    ['admin', ['1', 'admin', all, 'Fixture Administrator']],
    ['manager', ['2', 'it_manager', ['physical-assets.view', 'physical-assets.assign', 'physical-assets.dispose'], 'Fixture Manager']],
    ['business', ['3', 'business_user', all, 'Fixture Business User']],
  ].map(([name, [id, role, grants, displayName]]) => [name, { token: newAuthToken(), user: { id, role, displayName }, grants }]));
  const loadPermissions = async (id, _role, requested) =>
    requested.filter(grant => [...accounts.values()].some(account => account.user.id === id && account.grants.includes(grant)));
  const auth = {
    enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return [...accounts.values()].find(account => account.token === token); } },
  };
  const proof = newAuthToken();
  const app = express();
  app.get('/_physical-asset-test-fixture', (request, response) =>
    response.sendStatus(request.get('X-Physical-Asset-Fixture') === proof ? 204 : 404));
  app.use(express.json());
  app.use('/api/v1', createPhysicalAssetRoutes(auth, loadPermissions, createPhysicalAssetService(createPhysicalAssetRepository(() => db))));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function request(route, { method = 'GET', account = 'admin', body } = {}) {
    const token = newAuthToken();
    const headers = { Origin: origin, Cookie: 'iam_session=' + accounts.get(account).token + (method === 'GET' ? '' : '; iam_csrf=' + token) };
    if (method !== 'GET') headers['X-CSRF-Token'] = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + route, { method, headers, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }
  async function call(route, { status = 200, code, ...options } = {}) {
    const response = await request(route, options);
    assert.equal(response.status, status, (options.method ?? 'GET') + ' ' + route + ' ' + JSON.stringify(response.data));
    if (code) assert.equal(response.data.error?.code, code);
    return response.data;
  }
  return {
    call, request, accounts, origin, proof, baseUrl: 'http://127.0.0.1:' + server.address().port,
    async raw(route, options) {
      try { return { ok: true, data: await call(route, options) }; } catch (error) { return { ok: false, error }; }
    },
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
  };
}

// Opt in from the MySQL test so Chromium can exercise the same temporary schema while it is running.
async function runCategoryBrowserTest(api) {
  const frontend = path.resolve(__dirname, '../../frontend');
  const { stdout } = await promisify(execFile)(process.execPath, [
    path.join(frontend, 'node_modules/@playwright/test/cli.js'), 'test',
    '--config', 'playwright.directory.config.js', 'physical-assets.spec.js',
    '--grep', 'Admin adds, views and edits a category',
  ], {
    cwd: frontend,
    env: {
      ...process.env,
      PHASE2_CATEGORY_MYSQL_BASE_URL: api.baseUrl,
      PHASE2_CATEGORY_MYSQL_REQUEST_ORIGIN: api.origin,
      PHASE2_CATEGORY_MYSQL_PROOF: api.proof,
      PHASE2_CATEGORY_MYSQL_SESSION: api.accounts.get('admin').token,
    },
    timeout: 90_000,
  });
  console.log(stdout.trim());
}

test('Phase 2 masters, registration, assignment and return persist with audit history in isolated MySQL', {
  skip: process.env.PHYSICAL_ASSETS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local isolated MySQL server.');
  const { database: _main, ...connection } = config.connection;
  const admin = knex({ ...config, connection });
  const schema = 'physical_assets_fixture_' + randomBytes(6).toString('hex');
  let created = false;
  let db;
  let api;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await migrate(db);
    await seed(db);
    const phaseOneBefore = await Promise.all(['employees', 'buh_master', 'divisions', 'departments', 'cost_centers', 'vendors']
      .map(async table => [table, Number((await db(table).count('* as n').first()).n)]));
    api = await startApi(db);
    const { call } = api;

    // Permissions: business users are blocked; IT Managers read and assign but cannot manage masters or register by default.
    await call('/physical-assets/lookups', { account: 'business', status: 403, code: 'FORBIDDEN' });
    const managerLookups = await call('/physical-assets/lookups', { account: 'manager' });
    assert.equal(managerLookups.receiverName, 'Fixture Manager');
    assert.deepEqual(managerLookups.actions, { masters: false, register: false, assign: true, dispose: true, warranty: false,
      maintenance: true, verification: true });
    assert.deepEqual((await call('/physical-assets/lookups')).actions, { masters: true, register: true, assign: true, dispose: true, warranty: true,
      maintenance: true, verification: true });

    // Lookups reuse Phase 1 masters and leave out archived sample employees and units.
    assert.deepEqual(managerLookups.employees.map(employee => employee.employeeCode),
      ['FIX-ADMIN', 'FIX-DEV', 'FIX-MGR', 'FIX-OPS', 'FIX-NODEPT']);
    assert.equal(managerLookups.employees.find(employee => employee.employeeCode === 'FIX-NODEPT').departmentId, null);
    assert.deepEqual(managerLookups.employees.find(employee => employee.employeeCode === 'FIX-DEV'), {
      id: 3, employeeCode: 'FIX-DEV', fullName: 'Fixture Developer', email: 'dev@example.test', departmentId: 31, departmentName: 'Development',
      divisionId: 21, divisionName: 'Engineering', buhId: 11, buhName: 'Fixture North',
    });
    assert.deepEqual(managerLookups.organization.map(row => row.departmentName), ['Development', 'IT Operations']);
    assert.deepEqual(managerLookups.organizationUnits, {
      buhs: [{ id: 14, name: 'Fixture East' }, { id: 11, name: 'Fixture North' }, { id: 12, name: 'Fixture South' }],
      divisions: [{ id: 22, name: 'Business Systems', buhId: 12 }, { id: 21, name: 'Engineering', buhId: 11 },
        { id: 24, name: 'Planning', buhId: 14 }],
    });
    assert.deepEqual(managerLookups.vendors.map(vendor => vendor.name), ['Fixture Hardware Vendor']);
    assert.deepEqual(managerLookups.costCenters, [{ id: 41, departmentId: 31, code: 'FIX-CC', name: 'Fixture Center' }]);

    // Masters.
    const masters = '/physical-assets/masters/';
    await call(masters + 'categories', { method: 'POST', account: 'manager', body: { code: 'LAP', name: 'Laptop' }, status: 403 });
    const { item: laptop } = await call(masters + 'categories', { method: 'POST', status: 201,
      body: { code: 'LAP', name: ' Laptop ', defaultUsefulLifeMonths: 36 } });
    assert.equal(laptop.assetCodePrefix, 'LAP');
    assert.equal(laptop.name, 'Laptop');
    await call(masters + 'categories', { method: 'POST', status: 409, code: 'ASSET_MASTER_DUPLICATE', body: { code: 'LAP2', name: 'Laptop' } });
    const { item: monitor } = await call(masters + 'categories', { method: 'POST', status: 201, body: { code: 'MON', name: 'Monitor' } });
    assert.deepEqual([monitor.assetCodePrefix, monitor.parentId, monitor.capitalizationApplicable, monitor.depreciationApplicable,
      monitor.trackingRequired], ['MON', null, false, false, true]);
    await call(masters + 'categories', { method: 'POST', status: 409, code: 'ASSET_MASTER_DUPLICATE',
      body: { code: 'laP', name: 'Duplicate laptop code' } });
    const { item: specialLaptop } = await call(masters + 'categories', { method: 'POST', status: 201,
      body: { code: 'LA-P', name: 'Specialty laptops', assetCodePrefix: 'IGNORED' } });
    assert.equal(specialLaptop.assetCodePrefix, 'LAP2');
    await call(masters + 'categories', { method: 'POST', status: 404, code: 'ASSET_MASTER_REFERENCE_NOT_FOUND',
      body: { code: 'INVALIDP', name: 'Invalid parent', parentId: 99 } });

    const { item: child } = await call(masters + 'categories', { method: 'POST', status: 201,
      body: { code: 'LAP-DK/1', name: 'Laptop docks', parentId: laptop.id, description: 'Docking hardware',
        capitalizationApplicable: true, depreciationApplicable: false, defaultUsefulLifeMonths: 24, trackingRequired: false } });
    assert.deepEqual([child.assetCodePrefix, child.parentId, child.parentName], ['LAPDK1', laptop.id, 'Laptop']);
    const childPath = masters + 'categories/' + child.id;
    const { item: editedChild } = await call(childPath, { method: 'PUT',
      body: { code: 'LAP-DOCK', name: 'Laptop docking hardware', status: 'active', assetCodePrefix: 'MON' } });
    assert.deepEqual([editedChild.id, editedChild.assetCodePrefix, editedChild.parentId, editedChild.description,
      editedChild.capitalizationApplicable, editedChild.depreciationApplicable, editedChild.defaultUsefulLifeMonths,
      editedChild.trackingRequired], [child.id, 'LAPDK1', laptop.id, 'Docking hardware', true, false, 24, false]);
    for (const parentId of [laptop.id, child.id]) {
      await call(masters + 'categories/' + laptop.id, { method: 'PUT', status: 409, code: 'ASSET_CATEGORY_CYCLE',
        body: { code: 'LAP', name: 'Laptop', parentId } });
    }
    const prefixRace = await Promise.all(['FIX-RACE', 'FIX-RACE/'].map(code => api.request(masters + 'categories', {
      method: 'POST',
      body: { code, name: 'Concurrent prefix ' + code },
    })));
    assert.deepEqual(prefixRace.map(reply => reply.status), [201, 201]);
    assert.deepEqual(prefixRace.map(reply => reply.data.item.assetCodePrefix).sort(), ['FIXRACE', 'FIXRACE2']);
    const otherCategory = prefixRace[0].data.item;
    const parentRace = await Promise.all([[monitor, otherCategory], [otherCategory, monitor]].map(([category, parent]) =>
      api.request(masters + 'categories/' + category.id, {
        method: 'PUT',
        body: { code: category.code, name: category.name, parentId: parent.id },
      })));
    assert.deepEqual(parentRace.map(reply => reply.status).sort(), [200, 409]);
    assert.equal(parentRace.find(reply => reply.status === 409).data.error.code, 'ASSET_CATEGORY_CYCLE');
    const { item: maker } = await call(masters + 'manufacturers', { method: 'POST', status: 201,
      body: { code: 'NS', name: 'Northstar', website: 'https://northstar.example', contactEmail: 'help@northstar.example' } });
    const { item: retiredMaker } = await call(masters + 'manufacturers', { method: 'POST', status: 201,
      body: { code: 'OLD', name: 'Old Maker', status: 'inactive' } });
    await call(masters + 'models', { method: 'POST', status: 409, code: 'ASSET_MASTER_REFERENCE_INACTIVE',
      body: { name: 'Legacy', manufacturerId: retiredMaker.id, categoryId: laptop.id } });
    const { item: model } = await call(masters + 'models', { method: 'POST', status: 201,
      body: { name: 'Fieldbook 14', modelNumber: 'FB14', manufacturerId: maker.id, categoryId: laptop.id, defaultWarrantyMonths: 24 } });
    const { item: secondModel } = await call(masters + 'models', { method: 'POST', status: 201,
      body: { name: 'Fieldbook 16', manufacturerId: maker.id, categoryId: laptop.id } });
    await db('asset_specification_attributes').insert([
      { id: 101, category_id: laptop.id, attribute_key: 'ram', attribute_label: 'Memory', data_type: 'number',
        unit: 'GB', applies_to: 'model', is_required: true },
      { id: 102, category_id: laptop.id, attribute_key: 'touch', attribute_label: 'Touchscreen', data_type: 'boolean' },
      { id: 103, category_id: laptop.id, attribute_key: 'legacy', attribute_label: 'Legacy configuration', status: 'inactive' },
      { id: 104, category_id: monitor.id, attribute_key: 'resolution', attribute_label: 'Resolution' },
      { id: 105, category_id: laptop.id, attribute_key: 'per_asset', attribute_label: 'Device setting', applies_to: 'asset' },
    ]);
    await db('model_specifications').insert({ model_id: model.id, attribute_id: 103, value_text: 'Stored legacy value' });
    const modelPath = masters + 'models/' + model.id;
    const modelDetails = { name: model.name, modelNumber: 'FB14', manufacturerId: maker.id, categoryId: laptop.id, defaultWarrantyMonths: 24 };
    const legacyValue = { attributeId: 103, value: 'Stored legacy value' };
    assert.deepEqual((await call(modelPath, { method: 'PUT', body: modelDetails })).item.specifications, [legacyValue]);
    const lookups = (await call('/physical-assets/lookups')).masters;
    const memory = lookups.specificationAttributes.find(attribute => attribute.id === 101);
    assert.deepEqual(memory, { id: 101, categoryId: laptop.id, key: 'ram', label: 'Memory', dataType: 'number',
      unit: 'GB', appliesTo: 'model', required: true, sortOrder: 0, status: 'active' });
    assert.equal(lookups.specificationAttributes.some(attribute => attribute.id === 105), true);
    assert.deepEqual(lookups.models.find(item => item.id === model.id).specifications, [legacyValue]);
    await call(masters + 'models', { method: 'POST', status: 400, code: 'INVALID_PHYSICAL_ASSET_INPUT',
      body: { ...modelDetails, name: 'Invalid missing specification' } });
    assert.equal(await db('asset_models').where('model_name', 'Invalid missing specification').first('id'), undefined);
    await call(modelPath, { method: 'PUT', status: 400, code: 'INVALID_PHYSICAL_ASSET_INPUT',
      body: { ...modelDetails, specifications: [{ attributeId: 101, value: 'large' }] } });
    await call(modelPath, { method: 'PUT', status: 409, code: 'ASSET_MODEL_SPECIFICATION_RELATION',
      body: { ...modelDetails, specifications: [{ attributeId: 104, value: '4K' }] } });
    await call(modelPath, { method: 'PUT', status: 409, code: 'ASSET_MODEL_SPECIFICATION_RELATION',
      body: { ...modelDetails, specifications: [{ attributeId: 103, value: null }] } });
    const { item: savedModel } = await call(modelPath, { method: 'PUT', body: { ...modelDetails,
      specifications: [{ attributeId: 101, value: 16 }, { attributeId: 102, value: false }] } });
    assert.deepEqual(savedModel.specifications, [{ attributeId: 101, value: '16' }, { attributeId: 102, value: 'false' }, legacyValue]);
    const { item: editedSpecifications } = await call(modelPath, { method: 'PUT', body: { ...modelDetails,
      specifications: [{ attributeId: 101, value: 32 }, { attributeId: 102, value: null }] } });
    assert.deepEqual(editedSpecifications.specifications, [{ attributeId: 101, value: '32' }, legacyValue]);
    await call(modelPath, { method: 'PUT', status: 400, code: 'INVALID_PHYSICAL_ASSET_INPUT',
      body: { ...modelDetails, specifications: [{ attributeId: 101, value: null }] } });
    await call(modelPath, { method: 'PUT', status: 409, code: 'ASSET_MODEL_SPECIFICATIONS_IN_USE',
      body: { ...modelDetails, categoryId: monitor.id } });
    await call(modelPath, { method: 'PUT', status: 409, code: 'ASSET_MASTER_REFERENCE_INACTIVE',
      body: { ...modelDetails, manufacturerId: retiredMaker.id } });
    const { item: newModel } = await call(masters + 'models', { method: 'POST', status: 201, body: {
      ...modelDetails, name: 'Configured model', specifications: [{ attributeId: 101, value: 8 }] } });
    assert.deepEqual(newModel.specifications, [{ attributeId: 101, value: '8' }]);
    const latestModelAudit = await db('audit_logs').where({ module: 'physical_assets', action: 'model_updated' }).orderBy('id', 'desc').first();
    const auditedSpecifications = values => (typeof values === 'string' ? JSON.parse(values) : values).specifications;
    assert.deepEqual(auditedSpecifications(latestModelAudit.previous_values), { 101: '16', 102: 'false', 103: 'Stored legacy value' });
    assert.deepEqual(auditedSpecifications(latestModelAudit.new_values), { 101: '32', 103: 'Stored legacy value' });

    const { item: location } = await call(masters + 'locations', { method: 'POST', status: 201,
      body: { code: 'HQ-STORE', name: 'Head office store', locationType: 'store' } });
    const { item: lab } = await call(masters + 'locations', { method: 'POST', status: 201, body: { code: 'LAB', name: 'Engineering lab', parentId: location.id } });
    const { item: dock } = await call(masters + 'accessories', { method: 'POST', status: 201, body: { code: 'DOCK', name: 'Docking station' } });
    const { item: charger } = await call(masters + 'accessories', { method: 'POST', status: 201, body: { code: 'CHG', name: 'Charger' } });
    await call(masters + 'unknown', { method: 'POST', status: 404, body: {} });

    // Registration: generated Asset IDs, reference rules and duplicate serial detection.
    const asset = { name: 'Engineering Laptop 1', categoryId: laptop.id, manufacturerId: maker.id, modelId: model.id,
      serialNumber: 'SN-0001', locationId: location.id, vendorId: 1, purchaseDate: '2026-11-01', purchaseCost: '98500.00',
      currency: 'INR', departmentId: 31, costCenterId: 41, condition: 'new' };
    await call('/physical-assets', { method: 'POST', account: 'manager', body: asset, status: 403 });
    await call('/physical-assets', { method: 'POST', body: { ...asset, modelId: model.id, categoryId: monitor.id }, status: 409, code: 'ASSET_MODEL_MISMATCH' });
    await call('/physical-assets', { method: 'POST', body: { ...asset, vendorId: 2 }, status: 409, code: 'ASSET_VENDOR_INACTIVE' });
    await call('/physical-assets', { method: 'POST', body: { ...asset, departmentId: 33, costCenterId: null }, status: 409, code: 'ASSET_DEPARTMENT_INELIGIBLE' });
    await call('/physical-assets', { method: 'POST', body: { ...asset, departmentId: 32 }, status: 409, code: 'ASSET_COST_CENTER_MISMATCH' });
    await call('/physical-assets', { method: 'POST', body: { ...asset, residualValue: '99999' }, status: 400 });
    await call('/physical-assets', { method: 'POST', body: { ...asset, status: 'assigned' }, status: 400 });
    const { item: first } = await call('/physical-assets', { method: 'POST', body: asset, status: 201 });
    assert.equal(first.assetCode, 'LAP-0001');
    // Warranty expiry is the latest active asset_warranties end date; superseded or void cover is ignored.
    assert.equal(first.warrantyEndDate, null);
    const warranties = '/physical-assets/warranties';
    const cover = { assetId: first.id, providerName: 'Fixture Maker', startDate: '2026-04-01',
      endDate: '2027-03-31', warrantyType: 'manufacturer', warrantyReference: 'FIX-REF' };
    await call(warranties, { method: 'POST', account: 'manager', status: 403, body: cover });
    const { item: savedWarranty } = await call(warranties, { method: 'POST', status: 201, body: cover });
    const { item: duplicateWarranty } = await call(warranties, { method: 'POST', status: 201, body: cover });
    assert.equal(duplicateWarranty.id, savedWarranty.id);
    const warrantyPath = warranties + '/' + savedWarranty.id;
    await call(warrantyPath, { method: 'PUT', status: 409, code: 'ASSET_WARRANTY_ASSET_IMMUTABLE',
      body: { ...cover, assetId: first.id + 1 } });
    const { item: editedWarranty } = await call(warrantyPath, { method: 'PUT', body: { ...cover, supportContact: 'Fixture contact' } });
    assert.deepEqual([editedWarranty.id, editedWarranty.assetId, editedWarranty.status, editedWarranty.supportContact],
      [savedWarranty.id, first.id, 'active', 'Fixture contact']);
    assert.deepEqual((await call(warrantyPath, { account: 'manager' })).item, editedWarranty);
    const [historicalId] = await db('asset_warranties').insert({
      asset_id: first.id, provider_name: 'Fixture Maker', start_date: '2026-04-01', end_date: '2029-03-31', status: 'void', created_by: 1,
    });
    await call(warranties + '/' + historicalId, { method: 'PUT', status: 409, code: 'ASSET_WARRANTY_READ_ONLY', body: cover });
    const warrantyRecords = (await call('/physical-assets/records', { account: 'manager' })).warranties;
    assert.deepEqual(warrantyRecords.map(row => [row.id, row.status]), [[historicalId, 'void'], [savedWarranty.id, 'active']]);
    assert.equal((await call('/physical-assets/' + first.id)).item.warrantyEndDate, '2027-03-31');
    const laptopAfterRegistration = (await call('/physical-assets/lookups')).masters.categories.find(item => item.id === laptop.id);
    assert.equal(laptopAfterRegistration.assetCodePrefixLocked, true);
    const { item: savedLaptop } = await call(masters + 'categories/' + laptop.id, { method: 'PUT',
      body: { code: 'LAP-RENAMED', name: 'Laptop', status: 'active', assetCodePrefix: 'NEWLAP' } });
    assert.deepEqual([savedLaptop.id, savedLaptop.code, savedLaptop.assetCodePrefix, savedLaptop.defaultUsefulLifeMonths],
      [laptop.id, 'LAP-RENAMED', 'LAP', 36]);
    assert.deepEqual([first.status, first.buhName, first.divisionName, first.departmentName, first.costCenterCode],
      ['available', 'Fixture North', 'Engineering', 'Development', 'FIX-CC']);
    await call('/physical-assets', { method: 'POST', body: { ...asset, serialNumber: ' sn-0001 ' }, status: 409, code: 'ASSET_SERIAL_DUPLICATE' });
    const { item: second } = await call('/physical-assets', { method: 'POST', status: 201,
      body: { ...asset, name: 'Engineering Laptop 2', serialNumber: 'SN-0002', modelId: secondModel.id, departmentId: null, costCenterId: null } });
    assert.equal(second.assetCode, 'LAP-0002');
    assert.equal(second.departmentName, null);
    const { item: third } = await call('/physical-assets', { method: 'POST', status: 201,
      body: { ...asset, name: 'Race Laptop', serialNumber: 'SN-0003', departmentId: null, costCenterId: null } });

    // Assignment: eligibility, organization snapshot and one open assignment per asset.
    const assignPath = id => '/physical-assets/' + id + '/assignments';
    const handover = { employeeId: 3, assignedDate: '2026-12-01', assignmentType: 'permanent', condition: 'good',
      accessoryIds: [dock.id, charger.id], acknowledged: true };
    await call(assignPath(first.id), { method: 'POST', body: { ...handover, employeeId: 6 }, status: 409, code: 'ASSET_EMPLOYEE_INELIGIBLE' });
    await call(assignPath(first.id), { method: 'POST', body: { ...handover, employeeId: 5 }, status: 409, code: 'ASSET_EMPLOYEE_ORGANIZATION_MISSING' });
    await call(assignPath(first.id), { method: 'POST', body: { ...handover, expectedReturnDate: '2026-11-01' }, status: 400 });
    await call(assignPath(first.id), { method: 'POST', account: 'business', body: handover, status: 403 });
    const assigned = await call(assignPath(first.id), { method: 'POST', account: 'manager', body: { ...handover, employeeId: 4 }, status: 201 });
    // Assignment never rewrites ownership: the asset keeps its own department, division, BUH, cost center and custodian.
    assert.deepEqual([assigned.asset.status, assigned.asset.assignment.employeeCode, assigned.asset.departmentName, assigned.asset.divisionName,
      assigned.asset.buhName, assigned.asset.costCenterCode, assigned.asset.custodianEmployeeId],
    ['assigned', 'FIX-OPS', 'Development', 'Engineering', 'Fixture North', 'FIX-CC', null]);
    assert.equal(assigned.asset.assignment.isTest, false);
    assert.equal((await db('asset_assignments').where('asset_id', first.id).first('data_class')).data_class, 'official');
    // The API reports the assignee's organization from the assignment snapshot, separately from ownership.
    assert.deepEqual([assigned.asset.assignment.departmentName, assigned.asset.assignment.divisionName, assigned.asset.assignment.buhName],
      ['IT Operations', 'Business Systems', 'Fixture South']);
    assert.deepEqual(await db('physical_assets').where('id', first.id).first('department_id', 'cost_center_id', 'custodian_employee_id')
      .then(row => [row.department_id, row.cost_center_id, row.custodian_employee_id]), [31, 41, null]);
    await call(assignPath(first.id), { method: 'POST', body: handover, status: 409, code: 'ASSET_ALREADY_ASSIGNED' });
    const snapshot = await db('asset_assignments').where('asset_id', first.id).first();
    assert.deepEqual([snapshot.employee_code_snapshot, snapshot.department_name, snapshot.division_name, snapshot.buh_label, snapshot.status],
      ['FIX-OPS', 'IT Operations', 'Business Systems', 'Fixture South', 'active']);

    // Two simultaneous assignments of one asset: exactly one succeeds.
    const race = await Promise.all([3, 4].map(employeeId => api.raw(assignPath(third.id), {
      method: 'POST', body: { ...handover, employeeId, accessoryIds: [] }, status: 201 })));
    assert.equal(race.filter(result => result.ok).length, 1);
    assert.equal(Number((await db('asset_assignments').where({ asset_id: third.id, status: 'active' }).count('* as n').first()).n), 1);

    // While assigned only the location is locked; ownership stays editable and the assignment snapshot is unaffected.
    const editable = { ...asset, departmentId: 32, costCenterId: null, name: 'Engineering Laptop 1 (renamed)' };
    await call('/physical-assets/' + first.id, { method: 'PUT', body: { ...editable, locationId: lab.id }, status: 409, code: 'ASSET_CUSTODY_LOCKED' });
    const { item: renamed } = await call('/physical-assets/' + first.id, { method: 'PUT', body: { ...editable, custodianEmployeeId: 4 } });
    assert.equal(renamed.name, 'Engineering Laptop 1 (renamed)');
    assert.equal(renamed.assetCode, 'LAP-0001');
    assert.deepEqual([renamed.status, renamed.assignment.employeeCode, renamed.departmentName, renamed.custodianEmployeeId],
      ['assigned', 'FIX-OPS', 'IT Operations', 4]);
    assert.equal((await db('asset_assignments').where('asset_id', first.id).first('department_name')).department_name, 'IT Operations');

    // Return: partial accessories, outcome status and closed assignment.
    const itemIds = (await db('asset_assignment_items').where('assignment_id', assigned.assignmentId).orderBy('id')).map(row => Number(row.id));
    await call('/physical-assets/' + second.id + '/returns', { method: 'POST', status: 409, code: 'ASSET_NOT_ASSIGNED',
      body: { returnDate: '2026-12-02', condition: 'good', outcome: 'available' } });
    await call('/physical-assets/' + first.id + '/returns', { method: 'POST', status: 400,
      body: { returnDate: '2026-12-02', condition: 'damaged', outcome: 'available' } });
    await call('/physical-assets/' + first.id + '/returns', { method: 'POST', status: 409, code: 'ASSET_RETURN_BEFORE_ASSIGNMENT',
      body: { returnDate: '2026-11-30', condition: 'good', outcome: 'available' } });
    const returnPath = '/physical-assets/' + first.id + '/returns';
    const inspected = { returnDate: '2026-12-02', condition: 'good', outcome: 'under_inspection', damageDetails: '',
      assignmentId: assigned.assignmentId, returnedItems: [{ assignmentItemId: itemIds[0], quantityReturned: 1 }],
      inspectionRemarks: 'Charger and one dock missing' };
    await db('asset_assignment_items').where('id', itemIds[0]).update({ quantity: 2 });
    await call(returnPath, { method: 'POST', account: 'manager', status: 409, code: 'ASSET_RETURN_ASSIGNMENT_CHANGED',
      body: { ...inspected, assignmentId: assigned.assignmentId + 1 } });
    await call(returnPath, { method: 'POST', account: 'manager', status: 409, code: 'ASSET_RETURN_QUANTITY_EXCEEDS_ISSUED',
      body: { ...inspected, returnedItems: [{ assignmentItemId: itemIds[0], quantityReturned: 3 }] } });
    assert.equal(await db('asset_returns').where('asset_id', first.id).first('id'), undefined);
    const returned = await call(returnPath, { method: 'POST', account: 'manager', status: 201, body: inspected });
    // Return closes the assignment but leaves the organizational owner and custodian in place.
    assert.deepEqual([returned.asset.status, returned.asset.assignment, returned.asset.custodianEmployeeId, returned.asset.departmentName],
      ['under_inspection', null, 4, 'IT Operations']);
    const records = await call('/physical-assets/records', { account: 'manager' });
    const returnRecord = records.returns.find(row => row.assetId === first.id);
    assert.deepEqual([returnRecord.returnStatus, returnRecord.accessoriesReturned, returnRecord.missingAccessories, returnRecord.receivedByName,
      returnRecord.damageDetails], ['partial', ['Docking station'], ['Docking station', 'Charger'], 'Fixture Manager', null]);
    assert.deepEqual(returnRecord.accessoryResults,
      [{ assignmentItemId: itemIds[0], name: 'Docking station', quantityReturned: 1, quantityMissing: 1 },
        { assignmentItemId: itemIds[1], name: 'Charger', quantityReturned: 0, quantityMissing: 1 }]);
    assert.equal(records.assignments.find(row => row.id === assigned.assignmentId).status, 'returned');
    await call('/physical-assets/' + first.id + '/returns', { method: 'POST', status: 409, code: 'ASSET_NOT_ASSIGNED',
      body: { returnDate: '2026-12-02', condition: 'good', outcome: 'available' } });
    await call(assignPath(first.id), { method: 'POST', body: handover, status: 409, code: 'ASSET_NOT_AVAILABLE' });

    // History and audit survive and are immutable.
    const { item: detail } = await call('/physical-assets/' + first.id, { account: 'manager' });
    assert.deepEqual(detail.history.statusHistory.map(row => row.toStatus), ['under_inspection', 'assigned', 'available']);
    assert.equal(detail.history.statusHistory.at(-1).reason, 'Registered');
    assert.equal(detail.history.assignments.length, 1);
    await assert.rejects(db('asset_status_history').where('asset_id', first.id).del());
    await assert.rejects(db('asset_assignments').where('id', assigned.assignmentId).update({ handover_remarks: 'changed' }));
    const auditActions = (await db('audit_logs').where('module', 'physical_assets').orderBy('id').pluck('action'));
    for (const action of ['category_created', 'manufacturer_created', 'model_created', 'location_created', 'accessory_created',
      'asset_registered', 'asset_assigned', 'asset_updated', 'asset_returned']) assert.ok(auditActions.includes(action), action);
    const listed = await call('/physical-assets', { account: 'manager' });
    assert.deepEqual(listed.items.map(item => item.assetCode), ['LAP-0001', 'LAP-0002', 'LAP-0003']);

    if (process.env.PHYSICAL_ASSETS_CATEGORY_BROWSER_TEST === '1') {
      await runCategoryBrowserTest(api);
      const saved = await db('asset_categories').where('category_code', 'QA-ROBOT2').first();
      assert.ok(saved, 'The Chromium save must persist in the isolated schema');
      assert.deepEqual([saved.category_name, saved.asset_code_prefix, saved.parent_category_id, saved.description,
        Boolean(saved.capitalization_applicable), Boolean(saved.depreciation_applicable), saved.default_useful_life_months,
        Boolean(saved.asset_tracking_required), saved.status],
      ['Fixture Robotics Equipment', 'QAROBOT', laptop.id, 'Fixture category notes', true, false, 60, false, 'active']);
      assert.deepEqual(await db('physical_assets').orderBy('id').pluck('asset_code'), ['LAP-0001', 'LAP-0002', 'LAP-0003']);
    }

    // Registration stores Custodian and ownership but leaves employee handover to the Assign action.
    const assetCount = async () => Number((await db('physical_assets').count('* as n').first()).n);
    const countBefore = await assetCount();
    await call('/physical-assets', { method: 'POST', status: 400, code: 'INVALID_PHYSICAL_ASSET_INPUT',
      body: { ...asset, serialNumber: 'SN-REG-X', assignedEmployeeId: 3 } });
    assert.equal(await assetCount(), countBefore, 'A stale registration request creates no asset.');

    const { item: registered } = await call('/physical-assets', { method: 'POST', status: 201,
      body: { ...asset, name: 'Registered with custodian', serialNumber: 'SN-REG-1', custodianEmployeeId: 3 } });
    assert.deepEqual([registered.status, registered.assignment, registered.custodianEmployeeId, registered.departmentName,
      registered.costCenterCode], ['available', null, 3, 'Development', 'FIX-CC']);
    assert.equal(await db('asset_assignments').where('asset_id', registered.id).first('id'), undefined);
    const { item: registeredDetail } = await call('/physical-assets/' + registered.id);
    assert.deepEqual(registeredDetail.history.statusHistory.map(row => row.toStatus), ['available']);
    assert.deepEqual(registeredDetail.history.assignments, []);
    const { item: stocked } = await call('/physical-assets', { method: 'POST', status: 201,
      body: { ...asset, name: 'Registered in stock', serialNumber: 'SN-REG-2', status: 'in_stock' } });
    assert.deepEqual([stocked.status, stocked.assignment], ['in_stock', null]);
    await call(assignPath(stocked.id), { method: 'POST', body: handover, status: 409, code: 'ASSET_NOT_AVAILABLE' });

    const { asset: handedOver } = await call(assignPath(registered.id), { method: 'POST', status: 201,
      body: { ...handover, accessoryIds: [] } });
    assert.deepEqual([handedOver.status, handedOver.assignment.employeeCode, handedOver.assignment.departmentName,
      handedOver.assignment.divisionName, handedOver.assignment.buhName, handedOver.assignment.isTest, handedOver.custodianEmployeeId],
    ['assigned', 'FIX-DEV', 'Development', 'Engineering', 'Fixture North', false, 3]);

    // Persisted after a fresh read: one open assignment, Registered → Assigned history and both audit events.
    const { item: reloaded } = await call('/physical-assets/' + handedOver.id, { account: 'manager' });
    assert.equal(reloaded.status, 'assigned');
    assert.deepEqual(reloaded.history.statusHistory.map(row => row.toStatus), ['assigned', 'available']);
    assert.equal(reloaded.history.statusHistory.at(-1).reason, 'Registered');
    assert.equal(reloaded.history.statusHistory[0].reason, 'Assigned to FIX-DEV');
    assert.equal(reloaded.history.assignments.length, 1);
    const openRows = await db('asset_assignments').where({ asset_id: handedOver.id, status: 'active' })
      .select('employee_id', 'employee_code_snapshot', 'department_name', 'data_class');
    assert.deepEqual(openRows.map(row => ({ ...row })), [{ employee_id: 3, employee_code_snapshot: 'FIX-DEV',
      department_name: 'Development', data_class: 'official' }]);
    assert.deepEqual(await db('audit_logs').where({ module: 'physical_assets', record_id: handedOver.id }).where('action', 'like', 'asset\_%').orderBy('id').pluck('action'),
      ['asset_registered', 'asset_assigned']);
    // Assigning separately registered sample hardware still records TEST custody.
    const { item: sample } = await call('/physical-assets', { method: 'POST', status: 201,
      body: { ...asset, name: 'Fixture sample laptop', serialNumber: 'DEMO-REG-1', notes: '[SAMPLE DATA] fixture' } });
    assert.deepEqual([sample.isSample, sample.status, sample.assignment], [true, 'available', null]);
    const { asset: assignedSample } = await call(assignPath(sample.id), { method: 'POST', status: 201,
      body: { ...handover, employeeId: 4, accessoryIds: [] } });
    assert.deepEqual([assignedSample.isSample, assignedSample.status, assignedSample.assignment.isTest], [true, 'assigned', true]);
    assert.equal((await db('asset_assignments').where('asset_id', sample.id).first('data_class')).data_class, 'sample_test');
    assert.match((await db('asset_status_history').where({ asset_id: sample.id, to_status: 'assigned' }).first('reason')).reason,
      /^TEST assignment/u);
    // Duplicate assignment is refused; changing the holder still requires Return or Transfer.
    await call(assignPath(handedOver.id), { method: 'POST', body: { ...handover, employeeId: 4, accessoryIds: [] },
      status: 409, code: 'ASSET_ALREADY_ASSIGNED' });
    await call('/physical-assets/' + handedOver.id, { method: 'PUT', status: 400,
      body: { ...asset, name: 'Registered with custodian', serialNumber: 'SN-REG-1', assignedEmployeeId: 4 } });

    // Phase 1 master rows are untouched.
    const phaseOneAfter = await Promise.all(phaseOneBefore.map(async ([table]) => [table, Number((await db(table).count('* as n').first()).n)]));
    assert.deepEqual(phaseOneAfter, phaseOneBefore);
  } finally {
    await api?.close();
    await db?.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});

// Set PHASE2_SAMPLE_WORKBOOK to the demo .xlsx to check the sample import end to end on an isolated database.
test('the Phase 2 hardware sample imports through the services, stays unassigned and is idempotent in isolated MySQL', {
  skip: process.env.PHYSICAL_ASSETS_MYSQL_TEST !== '1' || !process.env.PHASE2_SAMPLE_WORKBOOK,
}, async () => {
  const { buildPlan, readWorkbook } = require('../src/scripts/phase2-sample-workbook.js');
  const { applyPlan, applyTestAssignments } = require('../src/scripts/import-phase2-hardware-sample.js');
  const { planTestAssignments } = require('../src/scripts/phase2-sample-workbook.js');
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local isolated MySQL server.');
  const { database: _main, ...connection } = config.connection;
  const admin = knex({ ...config, connection });
  const schema = 'physical_assets_sample_' + randomBytes(6).toString('hex');
  let created = false;
  let db;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await migrate(db);
    await seed(db);
    // The three existing Phase 1 hardware suppliers the workbook names.
    await db('vendors').insert(['SHRI OMKAR SYSTEMS', 'SUKRA PEAK TECH SYSTEMS', 'QUADRASYSTEMS.NET INDIA PRIVATE LIMITED']
      .map((vendor_name, index) => ({ id: 10 + index, vendor_name })));
    const phaseOneBefore = await Promise.all(['employees', 'buh_master', 'divisions', 'departments', 'cost_centers', 'vendors']
      .map(async table => [table, Number((await db(table).count('* as n').first()).n)]));
    const plan = buildPlan(readWorkbook(process.env.PHASE2_SAMPLE_WORKBOOK));
    const service = createPhysicalAssetService(createPhysicalAssetRepository(() => db));

    const dryRun = await applyPlan({ plan, service, actorUserId: 1, apply: false });
    assert.equal(dryRun.assets.inserted, 12);
    assert.equal(Number((await db('physical_assets').count('* as n').first()).n), 0, 'A dry run writes nothing.');

    const first = await applyPlan({ plan, service, actorUserId: 1, apply: true });
    assert.deepEqual(['categories', 'manufacturers', 'models', 'locations', 'accessories', 'assets'].map(group => first[group].inserted),
      [7, 6, 8, 4, 5, 12]);
    const again = await applyPlan({ plan, service, actorUserId: 1, apply: true });
    assert.deepEqual(['categories', 'manufacturers', 'models', 'locations', 'accessories', 'assets'].map(group => again[group].inserted),
      [0, 0, 0, 0, 0, 0]);

    const assets = await service.listAssets();
    assert.equal(assets.length, 12);
    assert.deepEqual([...new Set(assets.map(asset => asset.assetCode.split('-')[0]))].sort(), ['DSK', 'LAP', 'MON', 'NET', 'PRN', 'UPS']);
    assert.ok(assets.every(asset => asset.isSample && asset.status === 'available' && asset.assignment === null
      && asset.custodianEmployeeId === null && asset.departmentId === null && asset.capitalizationStatus === 'not_capitalized'));
    assert.equal(assets.reduce((total, asset) => total + Number(asset.purchaseCost), 0), 552000);
    assert.equal(Number((await db('asset_assignments').count('* as n').first()).n), 0);
    assert.equal(Number((await db('asset_status_history').count('* as n').first()).n), 12);
    assert.equal(Number((await db('audit_logs').where('module', 'physical_assets').count('* as n').first()).n), 42);
    const phaseOneAfter = await Promise.all(phaseOneBefore.map(async ([table]) => [table, Number((await db(table).count('* as n').first()).n)]));
    assert.deepEqual(phaseOneAfter, phaseOneBefore);
    assert.ok((await db('physical_assets').pluck('data_class')).every(value => value === 'sample_test'));

    // TEST assignments: the workbook's existing employee codes, stood in for here by isolated fixture employees.
    const count = async (table, where = {}) => Number((await db(table).where(where).count('* as n').first()).n);
    await db('employees').insert([['ILINT151', 31], ['IL010245', 31], ['IL010287', 32], ['IL010207', 32]].map(([code, department], index) => ({
      id: 50 + index, employee_code: code, full_name: 'Workbook Stand-in ' + code, work_email: code.toLowerCase() + '@example.test', department_id: department })));
    const assignmentPlan = planTestAssignments(readWorkbook(process.env.PHASE2_SAMPLE_WORKBOOK));
    assert.deepEqual(assignmentPlan.assignments.map(item => item.ref), ['AS-DEMO-001', 'AS-DEMO-002', 'AS-DEMO-004', 'AS-DEMO-005', 'AS-DEMO-006', 'AS-DEMO-007']);
    assert.deepEqual(assignmentPlan.skipped.map(item => item.ref), ['AS-DEMO-003', 'AS-DEMO-008', 'AS-DEMO-009']);
    const notificationsBefore = await count('notification_logs');
    const planned = await applyTestAssignments({ plan: assignmentPlan, service, actorUserId: 1, apply: false });
    assert.equal(planned.inserted, 6);
    assert.equal(await count('asset_assignments'), 0, 'A dry run writes nothing.');
    assert.equal((await applyTestAssignments({ plan: assignmentPlan, service, actorUserId: 1, apply: true })).inserted, 6);
    assert.deepEqual(await applyTestAssignments({ plan: assignmentPlan, service, actorUserId: 1, apply: true })
      .then(result => [result.inserted, result.existing]), [0, 6]);

    // Every test assignment is stamped sample_test by the database; ownership and custodian stay empty.
    assert.equal(await count('asset_assignments', { data_class: 'sample_test', status: 'active' }), 6);
    const held = (await service.listAssets()).filter(asset => asset.assignment);
    assert.equal(held.length, 6);
    assert.ok(held.every(asset => asset.assignment.isTest && asset.isSample && asset.status === 'assigned'
      && asset.departmentId === null && asset.custodianEmployeeId === null && asset.assignment.departmentName));
    assert.ok((await service.records()).assignments.every(row => row.isTest));
    const lap = held.find(asset => asset.assignment.employeeCode === 'ILINT151' && asset.assetCode === 'LAP-0001');
    assert.equal(lap.assignment.departmentName, 'Development');
    assert.ok((await db('asset_status_history').where('to_status', 'assigned').pluck('reason')).every(reason => reason.startsWith('TEST assignment')));
    const audits = await db('audit_logs').where({ module: 'physical_assets', action: 'asset_assigned' }).pluck('new_values');
    assert.equal(audits.length, 6);
    assert.ok(audits.every(values => (typeof values === 'string' ? JSON.parse(values) : values).data_class === 'sample_test'));
    assert.equal(await count('notification_logs'), notificationsBefore, 'Test assignments send no notifications.');

    // Database isolation guards.
    const rejects = (promise, pattern) => assert.rejects(promise, error => pattern.test(error.message));
    const [clearanceId] = await db('employee_asset_clearances').insert({ employee_id: 50, exit_date: '2026-12-31', initiated_by_user_id: 1 });
    const open = await db('asset_assignments').where({ employee_id: 50, status: 'active' }).first('id', 'asset_id');
    await rejects(db('employee_asset_clearance_items').insert({ clearance_id: clearanceId, assignment_id: open.id, asset_id: open.asset_id }),
      /cannot appear on an employee exit clearance/);
    await rejects(db('asset_assignments').where('id', open.id).update({ data_class: 'official' }), /data class cannot change/);
    await rejects(db('physical_assets').where('id', open.asset_id).update({ data_class: 'official' }), /data class cannot change/);
    await rejects(db('physical_assets').where('id', open.asset_id).update({ notes: 'No marker' }), /chk_physical_assets_data_class/);
    await rejects(db('physical_assets').insert({ ...(await db('physical_assets').where('id', open.asset_id).first()), id: undefined,
      asset_code: 'LAP-9999', serial_number: 'REAL-1', internal_tag_number: null, status: 'available', data_class: 'sample_test',
      created_at: undefined, updated_at: undefined }),
    /chk_physical_assets_data_class/);
  } finally {
    await db?.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
