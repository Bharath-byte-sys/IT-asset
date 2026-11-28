'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const test = require('node:test');

test('the demo starts the lifecycle only after a successful bind and keeps the primary startup error', async t => {
  const environment = require('../src/config/env.js');
  const database = require('../src/config/database.js');
  const authRuntime = require('../src/modules/auth/auth.runtime.js');
  const lifecycle = require('../src/modules/licenses/license-allocation-lifecycle.js');

  let port = 0;
  let workersStarted = 0;
  let closes = 0;
  let databaseError;
  let cleanupError;
  const env = { DB_HOST: '127.0.0.1' };
  t.mock.method(environment, 'loadEnvironment', () => env);
  t.mock.method(environment, 'getServerConfig', () => ({ port }));
  t.mock.method(database, 'getDatabase', () => ({
    raw: async () => {
      if (databaseError) throw databaseError;
      return [[{ name: 'it_asset_management_demo' }]];
    },
  }));
  t.mock.method(database, 'closeDatabase', async () => {
    closes++;
    if (cleanupError) throw cleanupError;
  });
  t.mock.method(authRuntime, 'getAuthHttpOptions', () => ({
    enabled: true, origin: 'http://localhost:5177', service: {},
  }));
  t.mock.method(lifecycle, 'startLicenseAllocationLifecycle', () => {
    workersStarted++;
    return () => {};
  });
  const info = t.mock.method(console, 'info', () => {});
  const errorLog = t.mock.method(console, 'error', () => {});
  const { startLicenseDemo } = require('../src/scripts/start-license-demo.js');

  const original = await startLicenseDemo();
  t.after(() => new Promise((resolve, reject) => original.close(error => error ? reject(error) : resolve())));
  port = original.address().port;
  assert.equal(workersStarted, 1);
  assert.equal(info.mock.callCount(), 2);

  assert.equal(await startLicenseDemo(), null);
  assert.equal(workersStarted, 1);
  assert.equal(info.mock.callCount(), 3);
  assert.match(info.mock.calls[2].arguments[0], /Reusing the existing process/u);
  assert.equal(closes, 1);

  const unverified = http.createServer((_request, response) => {
    response.setHeader('Access-Control-Allow-Origin', 'http://localhost:5177');
    response.setHeader('X-ITAM-Service', 'main');
    response.end('{"status":"ok"}');
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => unverified.close(error => error ? reject(error) : resolve())));
  await once(unverified, 'listening');
  port = unverified.address().port;

  await assert.rejects(startLicenseDemo, { code: 'EADDRINUSE' });
  assert.equal(workersStarted, 1);
  assert.equal(info.mock.callCount(), 3);
  assert.equal(closes, 2);
  assert.match(errorLog.mock.calls[0].arguments[1], /EADDRINUSE.*\n\s+at /u);
  assert.match(errorLog.mock.calls[1].arguments[0], /Port 5017 is in use/u);

  databaseError = Object.assign(new Error('Cannot open the fixture database'), {
    code: 'ER_BAD_DB_ERROR', errno: 1049, sqlState: '42000',
  });
  cleanupError = new Error('Fixture pool cleanup failed');
  await assert.rejects(startLicenseDemo, error => error === databaseError);
  assert.equal(workersStarted, 1);
  assert.equal(closes, 3);
  assert.match(errorLog.mock.calls[2].arguments[1], /Cannot open the fixture database\n\s+at /u);
  assert.deepEqual(errorLog.mock.calls[2].arguments[2], { code: 'ER_BAD_DB_ERROR', errno: 1049, sqlState: '42000' });
  assert.match(errorLog.mock.calls[3].arguments[1], /Fixture pool cleanup failed\n\s+at /u);
});

test('server error diagnostics keep driver details and trace frames without printing credentials or bound SQL', t => {
  const { logServerError } = require('../src/config/server-error-log.js');
  const saveUser = process.env.DB_USER;
  const savePassword = process.env.DB_PASSWORD;
  t.after(() => {
    if (saveUser === undefined) delete process.env.DB_USER;
    else process.env.DB_USER = saveUser;
    if (savePassword === undefined) delete process.env.DB_PASSWORD;
    else process.env.DB_PASSWORD = savePassword;
  });
  process.env.DB_USER = 'fixture-db-username';
  process.env.DB_PASSWORD = 'fixture-db-password';
  const errorLog = t.mock.method(console, 'error', () => {});
  const error = Object.assign(new Error('SELECT bound-private-value - Cannot authenticate fixture-db-username'), {
    sqlMessage: 'Cannot authenticate fixture-db-username with fixture-db-password',
    code: 'ER_ACCESS_DENIED_ERROR', errno: 1045, sqlState: '28000',
  });

  logServerError('License lifecycle check failed.', error);

  const [context, trace, details] = errorLog.mock.calls[0].arguments;
  assert.equal(context, 'License lifecycle check failed.');
  assert.match(trace, /Cannot authenticate \[redacted\] with \[redacted\]\n\s+at /u);
  assert.doesNotMatch(trace, /bound-private-value|fixture-db-username|fixture-db-password/u);
  assert.deepEqual(details, { code: 'ER_ACCESS_DENIED_ERROR', errno: 1045, sqlState: '28000' });
});
