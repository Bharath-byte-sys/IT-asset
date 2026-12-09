'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

test('the main launcher verifies its database and reuses only its healthy listener', async t => {
  const environment = require('../src/config/env.js');
  const database = require('../src/config/database.js');
  const authRuntime = require('../src/modules/auth/auth.runtime.js');
  let port = 0;
  let connectedName = 'it_asset_management';
  let closes = 0;
  let authenticated = false;
  let readinessChecks = 0;
  const jobs = [];
  const env = { DB_NAME: connectedName, FRONTEND_ORIGIN: 'http://localhost:5173' };
  t.mock.method(environment, 'loadEnvironment', () => env);
  const getServerConfig = environment.getServerConfig;
  t.mock.method(environment, 'getServerConfig', () => ({ ...getServerConfig(env), port }));
  t.mock.method(database, 'getDatabase', () => ({ raw: async () => [[{ name: connectedName }]] }));
  t.mock.method(database, 'closeDatabase', async () => { closes++; });
  t.mock.method(authRuntime, 'getAuthHttpOptions', () => ({
    enabled: authenticated, origin: env.FRONTEND_ORIGIN, service: { getSession: async () => null },
  }));
  t.mock.method(require('../src/modules/finance/financial-data-class.js'), 'detectFinancialDataClass', async () => {
    readinessChecks++;
    return true;
  });
  t.mock.method(require('../src/modules/licenses/license-allocation-lifecycle.js'), 'startLicenseAllocationLifecycle', () => {
    jobs.push('license lifecycle');
    return () => {};
  });
  t.mock.method(require('../src/modules/notifications/notification-jobs.js'), 'startNotificationScheduler', () => {
    jobs.push('notification scheduler');
    return () => {};
  });
  const info = t.mock.method(console, 'info', () => {});
  const log = t.mock.method(console, 'error', () => {});
  const { startMainServer } = require('../src/server.js');

  const server = await startMainServer();
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  port = server.address().port;
  const health = await fetch('http://127.0.0.1:' + port + '/api/v1/health', { headers: { Origin: env.FRONTEND_ORIGIN } });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-itam-service'), 'main');
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.equal(await startMainServer(), null);
  assert.match(info.mock.calls.at(-1).arguments[0], /Reusing the existing process/u);
  assert.equal(closes, 1);

  const demoDatabase = 'it_asset_management_demo';
  connectedName = demoDatabase;
  await assert.rejects(startMainServer, /unexpected database/u);
  env.DB_NAME = demoDatabase;
  await assert.rejects(startMainServer, /requires the it_asset_management database/u);
  assert.equal(closes, 3);
  assert.equal(log.mock.callCount(), 2);

  async function openMain() {
    const main = await startMainServer();
    t.after(() => new Promise(resolve => { main.close(resolve); main.closeAllConnections(); }));
    return 'http://127.0.0.1:' + main.address().port + '/api/v1';
  }

  connectedName = env.DB_NAME = 'it_asset_management';
  port = 0;
  authenticated = true;
  const checksBeforePause = readinessChecks;
  env.ITAM_BACKGROUND_JOBS_ENABLED = 'false';
  const paused = await openMain();
  assert.equal((await fetch(paused + '/health')).status, 200);
  assert.equal((await fetch(paused + '/physical-assets/amc/1')).status, 401);
  assert.equal((await fetch(paused + '/physical-assets/depreciation/schedules/1')).status, 401);
  assert.equal(readinessChecks, checksBeforePause + 1);
  assert.deepEqual(jobs, []);
  assert.ok(info.mock.calls.some(call => call.arguments[0] === 'Background jobs are paused for this process.'));

  delete env.ITAM_BACKGROUND_JOBS_ENABLED;
  const normal = await openMain();
  assert.equal((await fetch(normal + '/health')).status, 200);
  assert.deepEqual(jobs, ['license lifecycle', 'notification scheduler']);
});

test('the background job setting defaults to enabled and rejects ambiguous values', () => {
  const { getServerConfig } = require('../src/config/env.js');
  assert.equal(getServerConfig({}).backgroundJobsEnabled, true);
  assert.equal(getServerConfig({ ITAM_BACKGROUND_JOBS_ENABLED: 'true' }).backgroundJobsEnabled, true);
  assert.equal(getServerConfig({ ITAM_BACKGROUND_JOBS_ENABLED: 'false' }).backgroundJobsEnabled, false);
  assert.throws(() => getServerConfig({ ITAM_BACKGROUND_JOBS_ENABLED: '0' }), /must be true or false/u);
});
