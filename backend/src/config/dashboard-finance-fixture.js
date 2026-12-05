'use strict';

const { loadEnvironment } = require('./env.js');

const fixtureDatabaseName = 'it_asset_management_dashboard_fixture';
const fixtureBackendPort = 5018;
const fixtureFrontendOrigin = 'http://localhost:5178';
const fixtureMonth = '2027-01';
const fixtureAsOf = '2027-02-01';
const fixtureClock = Date.parse(fixtureAsOf + 'T00:00:00Z') / 1000;
const fixtureFinancialReason = 'DASHBOARD FIXTURE / NOT ACTUAL COMPANY EXPENDITURE';
const fixtureApprovalReference = 'DASHBOARD-FIXTURE-NOT-ACTUAL-' + fixtureMonth;
const fixtureNotice = 'Development demonstration data \u2014 not actual company expenditure.';
// BUH dashboard demonstration ledger: a separate, clearly labelled DEMO / PROJECTED dataset that only exists in the
// dedicated fixture database. Its reason starts with fixtureFinancialReason, so every official reader already treats it
// as demo data, and its approval reference starts with the excluded DASHBOARD-FIXTURE-NOT-ACTUAL- prefix.
const buhDemoApprovalReference = 'DASHBOARD-FIXTURE-NOT-ACTUAL-BUH-DEMO';
const buhDemoReferencePrefix = 'DEMO-BUH-';
const buhDemoReason = fixtureFinancialReason + ' / BUH DEMO PROJECTED';
const buhDemoLabel = 'DEMO / PROJECTED';
const buhDemoNotice = 'Demonstration and projected figures — not approved, invoiced or actual company expenditure.';
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);

const fixturePresets = Object.freeze([
  [48, 3, 15, 'Microsoft 365', '12000.00', 30, 'yearly'],
  [41, 11, 2, 'Slack', '6000.00', 20, 'monthly'],
  [49, 8, 16, 'Cursor', '12000.00', 12, 'monthly'],
  [40, 4, 7, 'Claude Code', '10000.00', 10, 'monthly'],
  [44, 17, 11, 'DocuSign', '7500.00', 15, 'yearly'],
  [46, 19, 13, 'Keka', '5000.00', 25, 'yearly'],
].map(([id, vendorId, productId, productName, defaultMonthlyCost, purchasedQuantity, billingCycle]) =>
  Object.freeze({ id, vendorId, productId, productName, defaultMonthlyCost, purchasedQuantity, billingCycle })));

function dashboardFinanceFixtureConfig(environment) {
  const optedIn = environment.DASHBOARD_FINANCE_FIXTURE === '1';
  const reservedName = environment.DB_NAME === fixtureDatabaseName;
  if (!optedIn && !reservedName) return false;
  if (!optedIn || !reservedName || environment.NODE_ENV !== 'development'
      || !localHosts.has(environment.DB_HOST) || environment.FRONTEND_ORIGIN !== fixtureFrontendOrigin) {
    throw new Error('Dashboard finance fixtures require explicit opt-in, local development, and the dedicated fixture database.');
  }
  return true;
}

async function assertDashboardFinanceFixtureDatabase(db, environment = loadEnvironment()) {
  if (!dashboardFinanceFixtureConfig(environment)) throw new Error('Dashboard finance fixture configuration is required.');
  const [[row]] = await db.raw('SELECT DATABASE() AS databaseName');
  if (row?.databaseName !== fixtureDatabaseName) throw new Error('The MySQL connection must use the dedicated dashboard fixture database.');
}

async function dashboardFinanceFixtureEnabled(db, environment = loadEnvironment()) {
  if (!dashboardFinanceFixtureConfig(environment)) return false;
  await assertDashboardFinanceFixtureDatabase(db, environment);
  return true;
}

async function readDatabaseUtcDate(db) {
  const { asOf } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first();
  return asOf;
}

async function readDashboardFinanceContext(db) {
  const fixtureFinance = await dashboardFinanceFixtureEnabled(db);
  return { fixtureFinance, asOf: fixtureFinance ? fixtureAsOf : await readDatabaseUtcDate(db) };
}

function initializeDashboardFixtureConnection(connection, done, useFixtureSetupClock) {
  connection.query('SELECT DATABASE() AS databaseName', (error, rows) => {
    if (error) return done(error, connection);
    if (rows[0]?.databaseName !== fixtureDatabaseName) {
      return done(new Error('The MySQL connection must use the dedicated dashboard fixture database.'), connection);
    }
    if (!useFixtureSetupClock) return done(null, connection);
    connection.query('SET timestamp = ?', [fixtureClock], clockError => done(clockError, connection));
  });
}

module.exports = {
  fixtureDatabaseName, fixtureBackendPort, fixtureFrontendOrigin, fixtureMonth, fixtureClock, fixtureFinancialReason,
  fixtureApprovalReference, fixtureNotice, fixturePresets,
  buhDemoApprovalReference, buhDemoReferencePrefix, buhDemoReason, buhDemoLabel, buhDemoNotice, dashboardFinanceFixtureConfig,
  assertDashboardFinanceFixtureDatabase, dashboardFinanceFixtureEnabled, initializeDashboardFixtureConnection,
  readDatabaseUtcDate, readDashboardFinanceContext,
};
