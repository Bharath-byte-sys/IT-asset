'use strict';

const { once } = require('node:events');
const { createApp } = require('../app.js');
const { getDatabase } = require('../config/database.js');
const {
  dashboardFinanceFixtureConfig, assertDashboardFinanceFixtureDatabase,
  fixtureDatabaseName, fixtureBackendPort, fixtureFrontendOrigin, fixtureApprovalReference, fixtureMonth, fixturePresets,
  buhDemoApprovalReference,
} = require('../config/dashboard-finance-fixture.js');
const { loadEnvironment } = require('../config/env.js');
const { existingLocalApi, closeStartupDatabase } = require('../config/local-api-startup.js');
const { logServerError } = require('../config/server-error-log.js');
const { getAuthHttpOptions } = require('../modules/auth/auth.runtime.js');

const host = '127.0.0.1';
const mainFrontendOrigin = 'http://localhost:5173';
const service = 'dashboard-fixture';

function configureDashboardFixtureEnvironment(environment = loadEnvironment()) {
  if (environment.NODE_ENV !== 'development'
      || !['localhost', '127.0.0.1', '::1'].includes(environment.DB_HOST)
      || !['it_asset_management', fixtureDatabaseName].includes(environment.DB_NAME)
      || (environment.FRONTEND_ORIGIN && ![mainFrontendOrigin, fixtureFrontendOrigin].includes(environment.FRONTEND_ORIGIN))) {
    throw new Error('Dashboard fixture startup requires the local AssetCentral development configuration.');
  }
  Object.assign(environment, {
    DASHBOARD_FINANCE_FIXTURE: '1',
    DB_NAME: fixtureDatabaseName,
    FRONTEND_ORIGIN: fixtureFrontendOrigin,
    PORT: String(fixtureBackendPort),
    AUTH_ENABLED: 'true',
    AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS: 'false',
    AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY: 'false',
    AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN: 'false',
  });
  dashboardFinanceFixtureConfig(environment);
  return environment;
}

async function checkFixtureDatabase() {
  const db = getDatabase();
  await assertDashboardFinanceFixtureDatabase(db);
  const { total } = await db('subscription_cost_allocation_months')
    .where({ period_month: fixtureMonth + '-01', approval_reference: fixtureApprovalReference })
    .whereIn('subscription_id', fixturePresets.map(preset => preset.id))
    .whereNotNull('posted_at').countDistinct('subscription_id as total').first();
  const { demo } = await db('subscription_cost_allocation_months')
    .where({ approval_reference: buhDemoApprovalReference }).whereNotNull('posted_at').count('id as demo').first();
  if (Number(total) !== fixturePresets.length && !(Number(demo) > 0)) {
    throw new Error('The dashboard fixture is incomplete. Run npm.cmd run setup:dashboard-fixture or setup:buh-demo first.');
  }
}

async function startDashboardFixture() {
  try {
    const environment = configureDashboardFixtureEnvironment();
    await checkFixtureDatabase();
    const auth = getAuthHttpOptions(environment, host, { cookieNamespace: service });
    const server = createApp(auth, { checkHealth: checkFixtureDatabase, healthService: service }).listen(fixtureBackendPort, host);
    await once(server, 'listening');
    server.once('close', () => { void closeStartupDatabase('Dashboard fixture'); });
    console.info('Dashboard fixture is using ' + fixtureDatabaseName + ' at ' + fixtureFrontendOrigin + '.');
    return server;
  } catch (error) {
    const existing = await existingLocalApi(error, service, fixtureFrontendOrigin);
    if (existing) {
      console.info('Dashboard fixture API is already healthy on ' + existing + '.');
      await closeStartupDatabase('Dashboard fixture');
      return null;
    }
    logServerError('Dashboard fixture startup failed.', error);
    if (error.code === 'EADDRINUSE') console.error('Port ' + fixtureBackendPort + ' is in use. The dashboard fixture uses its dedicated API port.');
    await closeStartupDatabase('Dashboard fixture');
    throw error;
  }
}

if (require.main === module) {
  startDashboardFixture().catch(() => { process.exitCode = 1; });
}

module.exports = { configureDashboardFixtureEnvironment, startDashboardFixture };
