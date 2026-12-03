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
  ]);
  await db('divisions').insert([
    { id: 21, division_name: 'Engineering', buh_id: 11 },
    { id: 22, division_name: 'Business Systems', buh_id: 12 },
    { id: 23, division_name: 'Archived Sample Division', buh_id: 13, status: 'inactive', archived_at: db.fn.now() },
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
  const all = ['physical-assets.view', 'physical-assets.masters', 'physical-assets.register', 'physical-assets.assign'];
  const accounts = new Map([
    ['admin', ['1', 'admin', all]],
    ['manager', ['2', 'it_manager', ['physical-assets.view', 'physical-assets.assign']]],
    ['business', ['3', 'business_user', all]],
  ].map(([name, [id, role, grants]]) => [name, { token: newAuthToken(), user: { id, role }, grants }]));
  const loadPermissions = async (id, _role, requested) =>
    requested.filter(grant => [...accounts.values()].some(account => account.user.id === id && account.grants.includes(grant)));
  const auth = {
    enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return [...accounts.values()].find(account => account.token === token); } },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createPhysicalAssetRoutes(auth, loadPermissions, createPhysicalAssetService(createPhysicalAssetRepository(() => db))));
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
  return {
    call, accounts,
    async raw(route, options) {
      try { return { ok: true, data: await call(route, options) }; } catch (error) { return { ok: false, error }; }
    },
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
  };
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
    assert.deepEqual(managerLookups.actions, { masters: false, register: false, assign: true });
    assert.deepEqual((await call('/physical-assets/lookups')).actions, { masters: true, register: true, assign: true });

    // Lookups reuse Phase 1 masters and leave out archived sample employees and units.
    assert.deepEqual(managerLookups.employees.map(employee => employee.employeeCode),
      ['FIX-ADMIN', 'FIX-DEV', 'FIX-MGR', 'FIX-OPS', 'FIX-NODEPT']);
    assert.equal(managerLookups.employees.find(employee => employee.employeeCode === 'FIX-NODEPT').departmentId, null);
    assert.deepEqual(managerLookups.employees.find(employee => employee.employeeCode === 'FIX-DEV'), {
      id: 3, employeeCode: 'FIX-DEV', fullName: 'Fixture Developer', departmentId: 31, departmentName: 'Development',
      divisionId: 21, divisionName: 'Engineering', buhId: 11, buhName: 'Fixture North',
    });
    assert.deepEqual(managerLookups.organization.map(row => row.departmentName), ['Development', 'IT Operations']);
    assert.deepEqual(managerLookups.vendors.map(vendor => vendor.name), ['Fixture Hardware Vendor']);
    assert.deepEqual(managerLookups.costCenters, [{ id: 41, departmentId: 31, code: 'FIX-CC', name: 'Fixture Center' }]);

    // Masters.
    const masters = '/physical-assets/masters/';
    await call(masters + 'categories', { method: 'POST', account: 'manager', body: { code: 'LAP', name: 'Laptop' }, status: 403 });
    const { item: laptop } = await call(masters + 'categories', { method: 'POST', status: 201,
      body: { code: 'LAP', name: ' Laptop ', assetCodePrefix: 'ltp', defaultUsefulLifeMonths: 36 } });
    assert.equal(laptop.assetCodePrefix, 'LTP');
    assert.equal(laptop.name, 'Laptop');
    await call(masters + 'categories', { method: 'POST', status: 409, code: 'ASSET_MASTER_DUPLICATE', body: { code: 'LAP2', name: 'Laptop' } });
    const { item: monitor } = await call(masters + 'categories', { method: 'POST', status: 201, body: { code: 'MON', name: 'Monitor' } });
    await call(masters + 'categories/' + laptop.id, { method: 'PUT', status: 409, code: 'ASSET_CATEGORY_CYCLE',
      body: { code: 'LAP', name: 'Laptop', parentId: laptop.id, assetCodePrefix: 'LTP' } });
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
    assert.equal(first.assetCode, 'LTP-0001');
    assert.deepEqual([first.status, first.buhName, first.divisionName, first.departmentName, first.costCenterCode],
      ['available', 'Fixture North', 'Engineering', 'Development', 'FIX-CC']);
    await call('/physical-assets', { method: 'POST', body: { ...asset, serialNumber: ' sn-0001 ' }, status: 409, code: 'ASSET_SERIAL_DUPLICATE' });
    const { item: second } = await call('/physical-assets', { method: 'POST', status: 201,
      body: { ...asset, name: 'Engineering Laptop 2', serialNumber: 'SN-0002', modelId: secondModel.id, departmentId: null, costCenterId: null } });
    assert.equal(second.assetCode, 'LTP-0002');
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
    assert.equal(renamed.assetCode, 'LTP-0001');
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
    const returned = await call('/physical-assets/' + first.id + '/returns', { method: 'POST', account: 'manager', status: 201,
      body: { returnDate: '2026-12-02', condition: 'fair', outcome: 'under_inspection', returnedItemIds: [itemIds[0]], inspectionRemarks: 'Charger missing' } });
    // Return closes the assignment but leaves the organizational owner and custodian in place.
    assert.deepEqual([returned.asset.status, returned.asset.assignment, returned.asset.custodianEmployeeId, returned.asset.departmentName],
      ['under_inspection', null, 4, 'IT Operations']);
    const records = await call('/physical-assets/records', { account: 'manager' });
    const returnRecord = records.returns.find(row => row.assetId === first.id);
    assert.deepEqual([returnRecord.returnStatus, returnRecord.accessoriesReturned, returnRecord.missingAccessories, returnRecord.receivedByName],
      ['partial', ['Docking station'], ['Charger'], 'Fixture Manager']);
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
    assert.deepEqual(listed.items.map(item => item.assetCode), ['LTP-0001', 'LTP-0002', 'LTP-0003']);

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
