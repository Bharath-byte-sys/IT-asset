'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { loadEnvironment } = require('../src/config/env.js');
const { readDatabaseConfig } = require('../src/config/database.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { createAssetAmcRoutes } = require('../src/modules/physical-assets/asset-amc.routes.js');
const { createAssetAmcService } = require('../src/modules/physical-assets/asset-amc.service.js');

const base = '/api/v1/physical-assets/amc';
const origin = 'http://127.0.0.1:5173';
const view = 'physical-assets.view';
const register = 'physical-assets.register';

async function startApi(t, service, adminId = 1) {
  const current = {
    admin: { id: adminId, role: 'admin', grants: [view, register] },
    reader: { id: 101, role: 'admin', grants: [view] },
    manager: { id: 102, role: 'it_manager', grants: [view, register] },
    business: { id: 103, role: 'business_user', grants: [view, register] },
    blocked: { id: 104, role: 'it_manager', grants: [] },
  };
  const sessions = new Map();
  function signIn(actor) {
    const token = newAuthToken();
    const entry = current[actor];
    sessions.set(token, { user: { id: String(entry.id), role: entry.role } });
    return token;
  }
  const tokens = Object.fromEntries(Object.keys(current).map(actor => [actor, signIn(actor)]));
  const auth = { enabled: true, secureCookies: false, origin,
    service: { getSession: async token => sessions.get(token) } };
  const loadPermissions = async (id, role, requested) => {
    const account = Object.values(current).find(actor => String(actor.id) === id && actor.role === role);
    return requested.filter(grant => account?.grants.includes(grant));
  };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createAssetAmcRoutes(auth, loadPermissions, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

  async function call(path, { actor = 'admin', token = tokens[actor], method = 'GET', body, csrf = true } = {}) {
    const headers = { Origin: origin };
    if (token) headers.Cookie = 'iam_session=' + token;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['X-CSRF-Token'] = newAuthToken();
      if (csrf) headers.Cookie += '; iam_csrf=' + headers['X-CSRF-Token'];
    }
    const response = await fetch('http://127.0.0.1:' + server.address().port + base + path,
      { headers, method, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, payload: await response.json(), cache: response.headers.get('cache-control') };
  }

  return { call, signIn };
}

test('AMC routes keep Manager read-only, BUH dashboard-only and Admin writes CSRF-protected', async t => {
  const calls = [];
  const service = {
    list: async query => { calls.push(['list', query.report]); return { items: [] }; },
    get: async id => ({ id }),
    create: async (body, context) => { calls.push(['create', context.actorUserId, body]); return { id: 7 }; },
    update: async (id, body, context) => { calls.push(['update', id, context.actorUserId, body]); return { id }; },
    setStatus: async (id, body, context) => { calls.push(['status', id, context.actorUserId, body]); return { id }; },
  };
  const { call } = await startApi(t, service);
  assert.equal((await call('', { actor: null })).status, 401);
  assert.equal((await call('', { actor: 'business' })).status, 403);
  assert.equal((await call('/42', { actor: 'blocked' })).status, 403);
  const manager = await call('?report=active', { actor: 'manager' });
  assert.equal(manager.status, 200);
  assert.equal(manager.cache, 'no-store');
  assert.equal(manager.payload.actions.manage, false);
  assert.deepEqual((await call('/42', { actor: 'manager' })).payload, { item: { id: '42' } });
  const admin = await call('');
  assert.equal(admin.payload.actions.manage, true);
  const write = { method: 'POST', body: { status: 'active' } };
  assert.equal((await call('/7/status', { ...write, actor: 'manager' })).status, 403);
  assert.equal((await call('', { ...write, actor: 'reader' })).status, 403);
  assert.equal((await call('', { ...write, actor: 'business' })).status, 403);
  assert.equal((await call('', { ...write, csrf: false })).status, 403);
  assert.equal((await call('', write)).status, 201);
  assert.equal((await call('/7', { ...write, method: 'PUT' })).status, 200);
  assert.equal((await call('/7/status', write)).status, 200);
  assert.deepEqual(calls, [['list', 'active'], ['list', undefined], ['create', 1, { status: 'active' }],
    ['update', '7', 1, { status: 'active' }], ['status', '7', 1, { status: 'active' }]]);
});

test('AMC validates complete contract fields and refuses unsupported status changes before reading MySQL', async () => {
  const body = {
    vendorId: 1, contractReference: 'TEST-AMC', startDate: '2026-12-01', endDate: '2026-12-31',
    renewalDate: '2027-01-01', contractValue: '0.00', currency: 'INR', coverageDetails: 'Hardware repair',
    serviceFrequency: 'monthly', assetIds: [1],
  };
  const database = () => Object.assign(() => assert.fail('Invalid AMC input reached MySQL'), {
    transaction: async work => work(),
  });
  const service = createAssetAmcService(database);
  for (const [patch, error] of [
    [{ vendorId: 0 }, 'AMC vendor'],
    [{ startDate: '2026-02-30' }, 'real contract start date'],
    [{ endDate: '2026-11-30' }, 'end date cannot precede'],
    [{ renewalDate: null }, 'renewal date'],
    [{ renewalDate: '2026-11-30' }, 'renewal date cannot precede'],
    [{ contractValue: '' }, 'contract value'],
    [{ contractValue: '0.001' }, 'up to two decimals'],
    [{ currency: '\u212AIN' }, 'three-letter currency'],
    [{ contractReference: ' ' }, 'contract reference'],
    [{ coverageDetails: ' ' }, 'coverage details'],
    [{ serviceFrequency: 'daily' }, 'valid service frequency'],
    [{ assetIds: '1' }, 'covered assets as a list'],
    [{ assetIds: [1, '1'] }, 'once'],
    [{ status: 'active' }, 'unsupported fields'],
  ]) {
    await assert.rejects(service.create({ ...body, ...patch }, { actorUserId: 1 }),
      { status: 400, message: new RegExp(error, 'u') });
  }
  await assert.rejects(service.setStatus('1', { status: 'terminated' }, { actorUserId: 1 }), { status: 400, message: /terminating/u });
  await assert.rejects(service.setStatus('1', { status: 'renewed' }, { actorUserId: 1 }), { status: 400 });
  assert.throws(() => service.list({ report: 'unscoped' }), { status: 400 });
});

test('AMC CRUD, non-posting amounts, audit and reports persist through fresh sessions in rollback-only MySQL', {
  skip: process.env.PHASE2_AMC_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use an isolated local schema.');
  const demo = 'it_asset_management_demo_20261205';
  assert.notEqual(config.connection.database, demo, 'Do not repurpose the application database.');
  const db = knex({ ...config, connection: { ...config.connection, database: demo }, pool: { min: 0, max: 2 } });
  try {
    const [[info]] = await db.raw('SELECT DATABASE() AS schema_name');
    assert.equal(info.schema_name, demo);
    const trx = await db.transaction();
    const reference = 'TEST-AMC-' + randomUUID();
    const dates = await trx.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
      "DATE_FORMAT(DATE_SUB(UTC_DATE(), INTERVAL 2 DAY), '%Y-%m-%d') AS began, " +
      "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 10 DAY), '%Y-%m-%d') AS renewal, " +
      "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 60 DAY), '%Y-%m-%d') AS extended");
    const { today, began, renewal, extended } = dates[0][0];
    try {
      const [assets, vendor, actor] = await Promise.all([
        trx('physical_assets').where('data_class', 'sample_test').whereNot('status', 'disposed').orderBy('id').limit(2).select('id', 'asset_code'),
        trx('vendors').where('status', 'active').orderBy('id').first('id', 'vendor_name'),
        trx('users as u').join('roles as r', 'r.id', 'u.role_id').where({ 'r.code': 'admin', 'u.status': 'active' }).orderBy('u.id').first('u.id'),
      ]);
      assert.equal(assets.length, 2);
      assert.ok(vendor && actor);
      const { call, signIn } = await startApi(t, createAssetAmcService(() => trx), Number(actor.id));
      const payload = {
        vendorId: vendor.id, contractReference: reference, startDate: began, endDate: today,
        renewalDate: began, contractValue: '500.05', currency: 'usd', coverageDetails: 'ISOLATED TEST parts coverage',
        serviceFrequency: 'quarterly', assetIds: [assets[0].id],
      };
      const created = await call('', { method: 'POST', body: payload });
      assert.equal(created.status, 201, JSON.stringify(created.payload));
      const current = created.payload.item;
      const id = '/' + current.id;
      assert.equal(current.vendorName, vendor.vendor_name);
      assert.equal(current.currency, 'USD');
      assert.equal(current.contractValue, '500.05');
      assert.equal(current.status, 'draft');
      assert.equal(current.coverageStatus, 'draft');
      assert.equal(current.assets[0].assetCode, assets[0].asset_code);
      assert.deepEqual(current.assetIds, [assets[0].id]);
      const duplicate = await call('', { method: 'POST', body: { ...payload, contractReference: '  ' + reference.toLowerCase() + '  ' } });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.payload.error.code, 'AMC_DUPLICATE_REFERENCE');

      const invalidVendor = await call(id, { method: 'PUT', body: { ...payload, vendorId: 4294967295 } });
      const invalidAsset = await call(id, { method: 'PUT', body: { ...payload, assetIds: [4294967295] } });
      assert.equal(invalidVendor.status, 400);
      assert.equal(invalidAsset.status, 400);

      const activateFirst = await call(id + '/status', { method: 'POST', body: { status: 'active' } });
      assert.equal(activateFirst.status, 200);
      assert.equal(activateFirst.payload.item.coverageStatus, 'active');
      assert.equal(activateFirst.payload.item.renewalDue, true);
      const expired = await call('', { method: 'POST', body: { ...payload, contractReference: reference + '-EXPIRED', endDate: began } });
      assert.equal(expired.status, 201);
      // Seed only a historic, already-existing active row to exercise date-derived expiry without changing the test clock.
      await trx('asset_amc_contracts').where('id', expired.payload.item.id).update({ status: 'active' });
      const ended = (await call('/' + expired.payload.item.id)).payload.item;
      assert.equal(ended.coverageStatus, 'expired');
      assert.equal(ended.renewalDue, true);
      assert.equal(ended.editable, false);

      const edited = await call(id, { method: 'PUT',
        body: { ...payload, assetIds: assets.map(item => item.id), endDate: extended, renewalDate: renewal, contractValue: '1250.00' } });
      assert.equal(edited.status, 200, JSON.stringify(edited.payload));
      assert.equal(edited.payload.item.contractValue, '1250.00');
      assert.equal(edited.payload.item.assets.length, 2);
      assert.ok(edited.payload.item.assets.every(asset => asset.coveredTo === extended));
      const fresh = await call(id, { token: signIn('manager') });
      assert.deepEqual(fresh.payload.item, edited.payload.item);
      assert.ok((await call('?report=active', { actor: 'manager' })).payload.items.some(row => row.id === current.id));
      const due = (await call('?report=renewals-due', { actor: 'manager' })).payload;
      assert.equal(due.renewalWithinDays, 30);
      assert.ok(due.items.some(row => row.id === current.id));
      assert.ok(due.items.some(row => row.id === expired.payload.item.id));
      const terminated = await call(id + '/status', { method: 'POST', body: { status: 'terminated', reason: 'ISOLATED TEST termination' } });
      assert.equal(terminated.status, 200);
      assert.equal(terminated.payload.item.coverageStatus, 'terminated');
      assert.equal(terminated.payload.item.renewalDue, false);
      assert.equal((await call(id + '/status', { method: 'POST', body: { status: 'active' } })).status, 409);
      assert.equal((await call(id, { method: 'PUT', body: payload })).status, 409);
      const audit = await trx('audit_logs').where({ module: 'physical_assets', record_id: current.id }).where('action', 'like', 'amc_contract_%')
        .orderBy('id').select('action', 'remarks');
      assert.deepEqual(audit.map(row => row.action),
        ['amc_contract_created', 'amc_contract_status_changed', 'amc_contract_updated', 'amc_contract_status_changed']);
      assert.equal(audit.at(-1).remarks, 'ISOLATED TEST termination');
    } finally {
      await trx.rollback();
    }
    assert.equal(await db('asset_amc_contracts').where('contract_reference', 'like', reference + '%').first(), undefined);
  } finally {
    await db.destroy();
  }
});
