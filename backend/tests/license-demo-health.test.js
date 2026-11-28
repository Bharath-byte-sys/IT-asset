'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const { createApp } = require('../src/app.js');

const origin = 'http://localhost:5177';
const auth = { origin, enabled: true, secureCookies: false, service: { getSession: async () => null } };

async function listen(t, options) {
  const server = createApp(auth, options).listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  return (path, requestOrigin = origin) => fetch(base + path, { headers: { Origin: requestOrigin } });
}

test('the demo readiness endpoint verifies its database without requiring a session', async t => {
  let count = 0;
  let available = true;
  const request = await listen(t, { checkHealth: async () => {
    count++;
    if (!available) throw new Error('Private database failure details');
  } });
  const ready = await request('/health');
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await ready.json(), { status: 'ok' });

  const rejected = await request('/health', 'http://127.0.0.1:5177');
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get('access-control-allow-origin'), null);
  assert.equal(count, 1);

  available = false;
  const unavailable = await request('/health');
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: 'unavailable' });
  assert.equal((await request('/auth/me')).status, 401);
});

test('the ordinary backend only exposes demo readiness when given a check', async t => {
  const request = await listen(t);
  assert.equal((await request('/health')).status, 404);
});
