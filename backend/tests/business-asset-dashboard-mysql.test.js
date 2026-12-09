'use strict';

// Phase 2 BUH physical asset dashboard against a temporary MySQL schema built from every migration.
// Run with PHYSICAL_ASSETS_MYSQL_TEST=1. It never connects to the main it_asset_management data:
// it creates its own database, seeds fictional fixture rows there and drops it afterwards.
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
const { createDashboardRoutes } = require('../src/modules/dashboard/dashboard.routes.js');
const { createBusinessDashboardService } = require('../src/modules/dashboard/business-dashboard.service.js');
const { createOrganizationAccessPolicy } = require('../src/modules/organization-access/organization-access.policy.js');
const { createOrganizationAccessRepository } = require('../src/modules/organization-access/organization-access.repository.js');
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

async function seed(db) {
  await db('buh_master').insert([
    { id: 11, buh_code: 'FIX-BUH-N', buh_name: 'Fixture North' },
    { id: 12, buh_code: 'FIX-BUH-S', buh_name: 'Fixture South' },
  ]);
  await db('divisions').insert([
    { id: 21, division_name: 'North Engineering', buh_id: 11 },
    { id: 22, division_name: 'South Operations', buh_id: 12 },
    { id: 23, division_name: 'North Planning', buh_id: 11 },
  ]);
  await db('departments').insert([
    { id: 31, department_name: 'North Development', division_id: 21 },
    { id: 32, department_name: 'South Support', division_id: 22 },
    { id: 33, department_name: 'North Strategy', division_id: 23 },
  ]);
  await db('employees').insert([
    { id: 1, employee_code: 'FIX-HEAD-N', full_name: 'Fixture North Head', work_email: 'north@example.test', department_id: 31 },
    { id: 2, employee_code: 'FIX-HEAD-S', full_name: 'Fixture South Head', work_email: 'south@example.test', department_id: 32 },
    { id: 3, employee_code: 'FIX-DEV', full_name: 'Fixture Developer', work_email: 'dev@example.test', department_id: 31 },
    { id: 4, employee_code: 'FIX-OPS', full_name: 'Fixture Operator', work_email: 'ops@example.test', department_id: 32 },
    { id: 5, employee_code: 'FIX-ADMIN', full_name: 'Fixture Administrator', work_email: 'admin@example.test', department_id: 31 },
    { id: 6, employee_code: 'FIX-STRAT', full_name: 'Fixture Strategy Head', work_email: 'strategy@example.test', department_id: 33 },
  ]);
  await db('buh_master').where('id', 11).update({ head_employee_id: 1 });
  await db('buh_master').where('id', 12).update({ head_employee_id: 2 });
  await db('roles').insert([{ id: 1, code: 'admin', name: 'Administrator' }, { id: 2, code: 'it_manager', name: 'IT Manager' },
    { id: 3, code: 'business_user', name: 'Business User' }]);
  for (const code of ['dashboard.business_user.view', 'organization.finance.view']) {
    await db('permissions').insert({ code, description: 'Fixture ' + code }).onConflict('code').ignore();
  }
  const permissionIds = await db('permissions').whereIn('code', ['dashboard.business_user.view', 'organization.finance.view']).pluck('id');
  await db('role_permissions').insert(permissionIds.map(id => ({ role_id: 3, permission_id: id })));
  const account = (id, employeeId, roleId) => ({ id, employee_id: employeeId, role_id: roleId, password_hash: 'fixture-unused-login',
    status: 'active', password_change_required: false, temporary_password_expires_at: null });
  await db('users').insert([account(1, 5, 1), account(10, 1, 3), account(11, 2, 3), account(12, 6, 3)]);
  await db('user_organization_scopes').insert([
    { user_id: 10, buh_id: 11 }, { user_id: 11, buh_id: 12 }, { user_id: 12, department_id: 33 },
  ]);
  await db('vendors').insert({ id: 1, vendor_name: 'Fixture Hardware Vendor' });
}

async function startApi(db) {
  const origin = 'http://127.0.0.1:5173';
  const sessions = new Map([['north', '10'], ['south', '11'], ['strategy', '12']].map(([name, id]) => [name, {
    token: newAuthToken(),
    session: { user: { id, role: 'business_user' }, passwordChangeRequired: false },
  }]));
  const auth = {
    enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return [...sessions.values()].find(item => item.token === token)?.session; } },
  };
  const policy = createOrganizationAccessPolicy(createOrganizationAccessRepository(() => db));
  const app = express();
  app.use('/api/v1/dashboards', createDashboardRoutes(auth, async (_id, _role, requested) => requested,
    undefined, undefined, createBusinessDashboardService(policy)));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function call(route, { account = 'north', status = 200, method = 'GET' } = {}) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/dashboards/business-user' + route, {
      method, headers: { Origin: origin, Cookie: 'iam_session=' + sessions.get(account).token },
    });
    const data = await response.json().catch(() => null);
    assert.equal(response.status, status, method + ' ' + route + ' ' + JSON.stringify(data));
    return data;
  }
  return { call, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}

const tableCounts = (db, tables) => Promise.all(tables.map(async table => [table, Number((await db(table).count('* as n').first()).n)]));

test('BUH physical asset dashboard reads scoped MySQL data and keeps SAMPLE hardware apart', {
  skip: process.env.PHYSICAL_ASSETS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local isolated MySQL server.');
  const { database: _main, ...connection } = config.connection;
  const admin = knex({ ...config, connection });
  const schema = 'buh_asset_dashboard_fixture_' + randomBytes(6).toString('hex');
  let created = false;
  let db;
  let api;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await migrate(db);
    await seed(db);

    // Fixture assets are created through the Phase 2 service so every database trigger and rule applies.
    const service = createPhysicalAssetService(createPhysicalAssetRepository(() => db));
    const context = { actorUserId: 1, ipAddress: '127.0.0.1' };
    const idOf = value => value?.id ?? value?.item?.id ?? value?.asset?.id;
    const laptop = idOf(await service.createMaster('categories', { code: 'LAP', name: 'Laptop' }, context));
    const monitor = idOf(await service.createMaster('categories', { code: 'MON', name: 'Monitor' }, context));
    const maker = idOf(await service.createMaster('manufacturers', { code: 'FX', name: 'Fixture Make' }, context));
    const laptopModel = idOf(await service.createMaster('models', { name: 'Book 14', manufacturerId: maker, categoryId: laptop }, context));
    const monitorModel = idOf(await service.createMaster('models', { name: 'View 24', manufacturerId: maker, categoryId: monitor }, context));
    const location = idOf(await service.createMaster('locations', { code: 'HQ', name: 'Head office store', locationType: 'store' }, context));
    const asset = async (name, values) => idOf(await service.createAsset({ name, manufacturerId: maker, vendorId: 1, currency: 'INR',
      condition: 'new', locationId: location, categoryId: laptop, modelId: laptopModel, departmentId: null, ...values }, context));
    const a1 = await asset('North Laptop', { serialNumber: 'SN-A1', purchaseDate: '2026-10-05', purchaseCost: '1000.00', departmentId: 31 });
    const a2 = await asset('Strategy Laptop', { serialNumber: 'SN-A2', purchaseDate: '2026-11-10', purchaseCost: '2000.00', departmentId: 33 });
    const a3 = await asset('South Monitor', { serialNumber: 'SN-A3', purchaseDate: '2026-11-12', purchaseCost: '5000.00', departmentId: 32,
      categoryId: monitor, modelId: monitorModel });
    const a4 = await asset('North Monitor', { serialNumber: 'SN-A4', purchaseDate: '2026-10-20', purchaseCost: '3000.00', departmentId: 31,
      categoryId: monitor, modelId: monitorModel });
    const unowned = await asset('Unowned Laptop', { serialNumber: 'SN-A5', purchaseDate: '2026-09-01', purchaseCost: '700.00' });
    const s1 = await asset('Sample Laptop', { serialNumber: 'DEMO-LAP-9', purchaseDate: '2026-10-01', purchaseCost: '9999.00', departmentId: 31,
      notes: '[SAMPLE DATA] Fictional fixture hardware' });
    assert.equal((await db('physical_assets').where('id', s1).first('data_class')).data_class, 'sample_test');
    assert.equal((await db('physical_assets').where('id', a1).first('data_class')).data_class, 'official');

    const handover = { employeeId: 3, assignedDate: '2026-12-01', assignmentType: 'permanent', condition: 'good', acknowledged: true };
    await service.assignAsset(String(a1), handover, context);
    await service.assignAsset(String(s1), handover, context);
    await db.raw('SET @asset_status_reason = ?, @app_user_id = ?', ['Fixture repair', 1]);
    await db('physical_assets').where('id', a4).update({ status: 'under_repair' });
    const [[{ today }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
    const plus = days => new Date(Date.parse(today + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
    await db('asset_warranties').insert([
      { asset_id: a1, provider_name: 'Fixture Make', start_date: '2025-01-01', end_date: plus(10), created_by: 1 },
      { asset_id: a2, provider_name: 'Fixture Make', start_date: '2025-01-01', end_date: plus(90), created_by: 1 },
      { asset_id: a3, provider_name: 'Fixture Make', start_date: '2025-01-01', end_date: plus(5), created_by: 1 },
      // A void warranty is not cover.
      { asset_id: a4, provider_name: 'Fixture Make', start_date: '2025-01-01', end_date: plus(3), created_by: 1, status: 'void' },
    ]);
    const [requestId] = await db('maintenance_requests').insert({ ticket_number: 'FIX-MR-1', asset_id: a4, issue_category: 'hardware',
      issue_description: 'Fixture repair', reported_by_user_id: 1, reported_at: today + ' 09:00:00', created_by: 1 });
    await db('maintenance_costs').insert([
      { maintenance_request_id: requestId, asset_id: a4, cost_type: 'parts', amount: '300.00', incurred_on: today, recorded_by_user_id: 1 },
      { maintenance_request_id: requestId, asset_id: a4, cost_type: 'labour', amount: '100.00', incurred_on: today,
        recovered_from_warranty: true, recorded_by_user_id: 1 },
    ]);

    const preserved = ['physical_assets', 'asset_assignments', 'asset_status_history', 'asset_warranties', 'maintenance_costs',
      'asset_depreciation_entries', 'audit_logs', 'user_organization_scopes', 'employees', 'buh_master', 'divisions', 'departments'];
    const before = await tableCounts(db, preserved);
    const classesBefore = await db('physical_assets').orderBy('id').pluck('data_class');
    api = await startApi(db);
    const { call } = api;

    // BUH North: official figures exclude the SAMPLE laptop, South's monitor and the unowned asset.
    const north = await call('/physical-assets');
    assert.equal(north.status, 'ready');
    assert.equal(north.warrantyWarningDays, 30);
    assert.deepEqual(north.official.kpis, {
      totalAssets: 3, assignedAssets: 1, availableAssets: 1, underRepairAssets: 1,
      warrantyExpiringSoon: 1, warrantyNotRecorded: 1,
      procurementCost: [{ currency: 'INR', amount: '6000.00' }],
      netBookValue: { status: 'not_available', amounts: [], assetsWithDepreciation: 0, assetsInScope: 3 },
    });
    const officialIds = north.official.reports.assets.map(item => item.id).sort((x, y) => x - y);
    assert.deepEqual(officialIds, [a1, a2, a4].sort((x, y) => x - y));
    assert.ok(north.official.reports.assets.every(item => !item.isSample));
    assert.deepEqual(north.operational.reports.assets.map(item => item.id).sort((x, y) => x - y), [...officialIds, s1].sort((x, y) => x - y));
    assert.equal(north.operational.kpis.totalAssets, 4);
    assert.deepEqual(north.operational.kpis.procurementCost, [{ currency: 'INR', amount: '15999.00' }]);
    assert.equal(north.official.reports.assets.find(item => item.id === a4).warrantyStatus, 'not_recorded');
    assert.equal(north.official.reports.assets.find(item => item.id === a1).warrantyStatus, 'expiring');
    assert.deepEqual(north.official.reports.employeeAllocation.map(row => [row.employeeCode, row.assetCode, row.isTest]),
      [['FIX-DEV', north.official.reports.assets.find(item => item.id === a1).assetCode, false]]);
    assert.deepEqual(north.official.charts.maintenanceExpenditure, [{ month: today.slice(0, 7), currency: 'INR', amount: '300.00' }]);
    assert.deepEqual(north.official.charts.categories.map(row => [row.name, row.count]), [['Laptop', 2], ['Monitor', 1]]);
    assert.deepEqual(north.official.charts.divisions.map(row => [row.name, row.count]), [['North Engineering', 2], ['North Planning', 1]]);
    assert.deepEqual(north.official.charts.monthlyProcurement,
      [{ month: '2026-10', currency: 'INR', amount: '4000.00' }, { month: '2026-11', currency: 'INR', amount: '2000.00' }]);
    assert.deepEqual(north.sample.counts, { totalAssets: 1, assignedAssets: 1, availableAssets: 0, underRepairAssets: 0 });
    assert.deepEqual(north.sample.assets.map(item => [item.id, item.isSample, item.assignment.isTest, item.warrantyStatus, item.netBookValue]),
      [[s1, true, true, 'not_recorded', null]]);
    const everyNumber = JSON.stringify(north.official);
    assert.ok(!everyNumber.includes('9999') && !everyNumber.includes('South Monitor'), 'Official data leaks SAMPLE or other-BUH values.');

    // Filters narrow within the grant; other BUH units are refused.
    const strategy = await call('/physical-assets?departmentId=33');
    assert.deepEqual(strategy.official.reports.assets.map(item => item.id), [a2]);
    assert.deepEqual(strategy.operational.reports.assets.map(item => item.id), [a2]);
    assert.equal(strategy.sample.assets.length, 0);
    await call('/physical-assets?departmentId=32', { status: 403 });
    await call('/physical-assets?divisionId=22', { status: 403 });
    await call('/physical-assets?buhId=12', { status: 403 });

    // BUH South sees only its own monitor; nothing of North's, sample or official.
    const south = await call('/physical-assets', { account: 'south' });
    assert.deepEqual(south.official.reports.assets.map(item => item.id), [a3]);
    assert.equal(south.official.kpis.warrantyExpiringSoon, 1);
    assert.deepEqual(south.official.kpis.procurementCost, [{ currency: 'INR', amount: '5000.00' }]);
    assert.equal(south.sample.assets.length, 0);
    assert.equal(south.official.reports.employeeAllocation.length, 0);
    await call('/physical-assets?departmentId=31', { account: 'south', status: 403 });

    // A department-level grant sees only that department.
    const dept = await call('/physical-assets', { account: 'strategy' });
    assert.deepEqual(dept.official.reports.assets.map(item => item.id), [a2]);
    await call('/physical-assets?divisionId=21', { account: 'strategy', status: 403 });
    assert.ok(![north, south, dept].some(report => JSON.stringify(report).includes('Unowned Laptop')));
    assert.ok(unowned);

    // Net book value stays "not available" until every official asset has a posted, unreversed entry.
    await db('physical_assets').whereIn('id', [a1, a2, a4]).update({
      capitalization_status: 'capitalized', capitalized_cost: db.ref('purchase_cost'),
    });
    await db('physical_assets').where('id', a1).update({ capitalized_cost: '1001.00' });
    const schedule = async (assetId, cost) => (await db('asset_depreciation_schedules').insert({ asset_id: assetId, method: 'straight_line',
      depreciable_cost: cost, useful_life_months: 36, start_date: '2026-11-01', created_by: 1 }))[0];
    const entry = (scheduleId, assetId, opening, status = 'posted') => ({
      schedule_id: scheduleId, asset_id: assetId, period_start: '2026-11-01', period_end: '2026-11-30', financial_year: '2026-27',
      opening_book_value: opening, depreciation_amount: (Number(opening) / 10).toFixed(2), accumulated_depreciation: (Number(opening) / 10).toFixed(2),
      closing_book_value: (Number(opening) * 0.9).toFixed(2), status,
      ...(status === 'calculated' ? {} : { posted_by_user_id: 1, posted_at: db.raw('UTC_TIMESTAMP(3)') }),
    });
    const s1Schedule = await schedule(a1, '1000.00');
    const s2Schedule = await schedule(a2, '2000.00');
    const s4Schedule = await schedule(a4, '3000.00');
    await db('asset_depreciation_entries').insert([entry(s1Schedule, a1, '1000.00'), entry(s2Schedule, a2, '2000.00'),
      entry(s4Schedule, a4, '3000.00', 'calculated')]);
    let nbv = (await call('/physical-assets')).official.kpis.netBookValue;
    assert.deepEqual(nbv, { status: 'not_available', amounts: [], assetsWithDepreciation: 2, assetsInScope: 3 });
    await db('asset_depreciation_entries').insert({ ...entry(s4Schedule, a4, '3000.00'), period_start: '2026-11-01' });
    const valued = await call('/physical-assets');
    nbv = valued.official.kpis.netBookValue;
    assert.deepEqual(nbv, { status: 'available', amounts: [{ currency: 'INR', amount: '5401.00' }], assetsWithDepreciation: 3, assetsInScope: 3 });
    assert.deepEqual(valued.operational.kpis.netBookValue, {
      status: 'not_available', amounts: [], assetsWithDepreciation: 3, assetsInScope: 4,
    });
    const staffAsset = await service.getAsset(String(a1));
    assert.equal(staffAsset.netBookValue, '901.00');
    assert.equal(staffAsset.accumulatedDepreciation, '100.00');
    // A reversed entry is no longer valid.
    await db('asset_depreciation_entries').where({ asset_id: a2, status: 'posted' }).update({ status: 'reversed' });
    nbv = (await call('/physical-assets')).official.kpis.netBookValue;
    assert.equal(nbv.status, 'not_available');
    assert.equal(nbv.assetsWithDepreciation, 2);

    // Read-only: no write route exists and dashboard reads change nothing.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await call('/physical-assets', { method, status: 404 });
    }
    const after = await tableCounts(db, preserved);
    const expectedAfter = before.map(([table, n]) => [table, table === 'asset_depreciation_entries' ? n + 4 : n]);
    assert.deepEqual(after, expectedAfter);
    assert.deepEqual(await db('physical_assets').orderBy('id').pluck('data_class'), classesBefore);
  } finally {
    await api?.close();
    await db?.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
