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
  const env = { DB_NAME: connectedName, FRONTEND_ORIGIN: 'http://localhost:5173' };
  t.mock.method(environment, 'loadEnvironment', () => env);
  t.mock.method(environment, 'getServerConfig', () => ({ port, frontendOrigin: env.FRONTEND_ORIGIN }));
  t.mock.method(database, 'getDatabase', () => ({ raw: async () => [[{ name: connectedName }]] }));
  t.mock.method(database, 'closeDatabase', async () => { closes++; });
  t.mock.method(authRuntime, 'getAuthHttpOptions', () => ({
    enabled: false, origin: env.FRONTEND_ORIGIN, service: {},
  }));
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
});
