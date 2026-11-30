'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Workbook } = require('exceljs');
const PDFDocument = require('pdfkit');
const { closeDatabase, getDatabase, readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const {
  assertDashboardFinanceFixtureDatabase, dashboardFinanceFixtureConfig, fixtureClock, fixtureDatabaseName,
  fixtureFrontendOrigin, fixtureNotice,
} = require('../src/config/dashboard-finance-fixture.js');
const { createItDashboardService } = require('../src/modules/dashboard/it-dashboard.service.js');
const { sumMoney } = require('../src/modules/finance/cost-calculation.service.js');
const { getReportDefinition } = require('../src/modules/reports/reports.definition.js');
const { exportReport } = require('../src/modules/reports/reports.export.js');
const { createReportsService } = require('../src/modules/reports/reports.service.js');

const enabled = {
  NODE_ENV: 'development', DB_HOST: '127.0.0.1', DB_NAME: fixtureDatabaseName, DB_USER: 'fixture',
  DB_PASSWORD: 'fixture-placeholder', FRONTEND_ORIGIN: fixtureFrontendOrigin, DASHBOARD_FINANCE_FIXTURE: '1',
};

test('dashboard fixture configuration rejects mismatched database, opt-in, origin and production settings', async () => {
  assert.equal(dashboardFinanceFixtureConfig({ ...enabled, DB_NAME: 'it_asset_management', DASHBOARD_FINANCE_FIXTURE: undefined }), false);
  for (const patch of [
    { DB_NAME: 'it_asset_management' }, { DASHBOARD_FINANCE_FIXTURE: undefined }, { NODE_ENV: 'production' },
    { FRONTEND_ORIGIN: 'https://example.invalid' }, { DB_HOST: 'example.invalid' },
  ]) assert.throws(() => readDatabaseConfig({ ...enabled, ...patch }), /dedicated fixture database/u);

  assert.throws(() => readDatabaseConfig({ ...enabled, DB_NAME: 'it_asset_management', DASHBOARD_FINANCE_FIXTURE: undefined },
    { useFixtureSetupClock: true }), /dedicated fixture database/u);

  const alias = databaseName => ({ async raw(sql) {
    assert.equal(sql, 'SELECT DATABASE() AS databaseName');
    return [[{ databaseName }]];
  } });
  await assertDashboardFinanceFixtureDatabase(alias(fixtureDatabaseName), enabled);
  await assert.rejects(assertDashboardFinanceFixtureDatabase(alias('it_asset_management'), enabled), /dedicated dashboard fixture database/u);
});

test('runtime fixture connections keep real time and the setup clock requires a verified fixture connection', async () => {
  const runtime = readDatabaseConfig(enabled).pool.afterCreate;
  const setup = readDatabaseConfig(enabled, { useFixtureSetupClock: true }).pool.afterCreate;
  const calls = [];
  function connect(configure, databaseName) {
    return new Promise((resolve, reject) => {
      const connection = { query(sql, args, callback) {
        calls.push(sql);
        if (sql.startsWith('SELECT')) return args(null, [{ databaseName }]);
        assert.deepEqual(args, [fixtureClock]);
        callback(null);
      } };
      configure(connection, (error, ready) => error ? reject(error) : resolve(ready));
    });
  }
  await assert.rejects(connect(setup, 'it_asset_management'), /dedicated dashboard fixture database/u);
  assert.deepEqual(calls.splice(0), ['SELECT DATABASE() AS databaseName']);
  await connect(runtime, fixtureDatabaseName);
  assert.deepEqual(calls.splice(0), ['SELECT DATABASE() AS databaseName']);
  await connect(setup, fixtureDatabaseName);
  assert.deepEqual(calls, ['SELECT DATABASE() AS databaseName', 'SET timestamp = ?']);
  assert.equal(new Date(fixtureClock * 1000).toISOString(), '2027-02-01T00:00:00.000Z');
});

const expenditure = [
  ['monthly', 'monthly-cost-trends', '52500.00'],
  ['vendors', 'vendor-expenditure', '52500.00'],
  ['categories', 'category-expenditure', '52500.00'],
  ['departments', 'department-expenditure', '30800.00'],
  ['divisions', 'division-expenditure', '30800.00'],
  ['buhs', 'buh-expenditure', '30800.00'],
];

test('normal staff dashboards, six reports, and twelve exports use persisted fixture finance and notice', {
  skip: process.env.DASHBOARD_FINANCE_FIXTURE_TEST !== '1',
}, async t => {
  assert.equal(dashboardFinanceFixtureConfig(loadEnvironment()), true);
  const read = createItDashboardService({ loadPermissions: async (_id, _role, requested) => requested });
  const reports = createReportsService();
  const filters = { from: '2027-01-01', to: '2027-01-31' };
  const sum = rows => sumMoney(rows.map(row => row.amount));
  try {
    const [[{ nowMs, utcDate }]] = await getDatabase().raw(
      "SELECT UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS nowMs, DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS utcDate");
    assert.ok(Math.abs(Number(nowMs) - Date.now()) < 10_000, 'The auth database must run on real time.');
    const admin = await read.getOverview({ user: { id: 1, role: 'admin' } }, 'admin');
    const manager = await read.getOverview({ user: { id: 2, role: 'it_manager' } }, 'it_manager');
    assert.equal(admin.asOf, '2027-02-01');
    assert.equal(admin.actions, undefined);
    assert.equal(admin.environmentNotice, fixtureNotice);
    assert.deepEqual(manager, admin);
    assert.deepEqual(admin.financial.recurringByCurrency,
      [{ currency: 'INR', monthlyEquivalentCost: '52500.00', annualizedRecurringCost: '630000.00' }]);
    const catalog = await reports.catalog(expenditure.map(([, type]) => getReportDefinition(type)));
    assert.equal(catalog.environmentNotice, fixtureNotice);
    assert.equal(catalog.asOf, utcDate);
    const draw = t.mock.method(PDFDocument.prototype, 'text');
    for (const [chart, type, total] of expenditure) {
      const definition = getReportDefinition(type);
      const report = await reports.report(definition, { ...filters, pageSize: '100' });
      assert.equal(report.environmentNotice, fixtureNotice, type);
      assert.equal(report.asOf, admin.asOf, type);
      assert.equal(sum(admin.charts.expenditure[chart]), total, chart);
      assert.equal(sum(report.rows), total, type);
      const column = definition.columns.findIndex(item => item.key === 'amount') + 1;
      const expected = report.rows.map(row => row.currency + ' ' + row.amount);
      const excel = await reports.exportData(definition, { ...filters, format: 'xlsx' });
      const workbook = new Workbook();
      await workbook.xlsx.load((await exportReport(excel)).buffer);
      assert.equal(workbook.getWorksheet('Context').getCell('B2').value, fixtureNotice, type);
      const sheet = workbook.getWorksheet('Report');
      assert.deepEqual(expected, expected.map((_value, index) => sheet.getRow(index + 2).getCell(column).value), type);
      const pdf = await reports.exportData(definition, { ...filters, format: 'pdf' });
      draw.mock.resetCalls();
      const { buffer } = await exportReport(pdf);
      assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
      const calls = draw.mock.calls;
      assert.ok(calls.some(call => String(call.arguments[0]).includes(fixtureNotice)), type);
      const table = calls.filter(call => call.arguments[3]?.paragraphGap === 0);
      const amountHeading = definition.columns[column - 1].label;
      const columnX = table.find(call => call.arguments[0] === amountHeading)?.arguments[1];
      assert.ok(Number.isFinite(columnX), type);
      const renderedAmounts = table.filter(call => call.arguments[1] === columnX && call.arguments[0] !== amountHeading)
        .map(call => call.arguments[0]);
      assert.deepEqual(renderedAmounts, expected, type);
    }
    const { summary } = await reports.report(getReportDefinition('monthly-cost-trends'), filters);
    assert.deepEqual(summary.byCurrency, [{ currency: 'INR', amount: '52500.00', allocatedAmount: '30800.00',
      pendingAmount: '0.00', unusedAmount: '21700.00', unattributedAmount: '0.00' }]);
  } finally {
    await closeDatabase();
  }
});
