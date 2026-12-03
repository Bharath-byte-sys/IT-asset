'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { configureDashboardFixtureEnvironment } = require('../src/scripts/start-dashboard-fixture.js');
const { assertDashboardFinanceFixtureDatabase, fixtureDatabaseName, fixtureFrontendOrigin } = require('../src/config/dashboard-finance-fixture.js');
const { cookieSettings } = require('../src/modules/auth/auth.http.js');

const local = {
  NODE_ENV: 'development', DB_HOST: '127.0.0.1', DB_NAME: 'it_asset_management',
  FRONTEND_ORIGIN: 'http://localhost:5173',
};

test('the fixture launcher selects its dedicated schema, localhost ports, and ordinary authentication', () => {
  const configured = configureDashboardFixtureEnvironment({ ...local, AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN: 'true' });
  assert.equal(configured.DB_NAME, fixtureDatabaseName);
  assert.equal(configured.PORT, '5018');
  assert.equal(configured.FRONTEND_ORIGIN, 'http://localhost:5178');
  assert.equal(configured.DASHBOARD_FINANCE_FIXTURE, '1');
  assert.equal(configured.AUTH_ENABLED, 'true');
  assert.equal(configured.AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN, 'false');
  assert.equal(configured.AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS, 'false');
  assert.equal(configured.AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY, 'false');
  assert.equal(configureDashboardFixtureEnvironment({ ...local, PORT: '5000', FRONTEND_ORIGIN: fixtureFrontendOrigin }).PORT, '5018');
});

test('the launcher rejects both remote and production configuration and the physical main schema', async () => {
  for (const override of [
    { NODE_ENV: 'production' }, { DB_HOST: '192.0.2.10' },
    { DB_NAME: 'it_asset_management_demo' }, { FRONTEND_ORIGIN: 'http://localhost:5177' },
  ]) {
    assert.throws(() => configureDashboardFixtureEnvironment({ ...local, ...override }), /local AssetCentral/);
  }
  const environment = configureDashboardFixtureEnvironment({ ...local });
  await assert.rejects(assertDashboardFinanceFixtureDatabase({
    raw: async () => [[{ databaseName: local.DB_NAME }]],
  }, environment), /dedicated dashboard fixture database/);
});

test('main, license demo, and dashboard fixture cookies use distinct names', () => {
  const names = [undefined, 'demo', 'dashboard-fixture'].map(namespace => cookieSettings(false, namespace));
  assert.equal(new Set(names.map(item => item.session)).size, names.length);
  assert.equal(new Set(names.map(item => item.csrf)).size, names.length);
  assert.equal(names[2].options.path, '/api/v1');
  assert.equal(names[2].options.httpOnly, true);
});
