'use strict';

const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createPhysicalAssetRoutes } = require('../src/modules/physical-assets/physical-asset.routes.js');
const { createPhysicalAssetRepository } = require('../src/modules/physical-assets/physical-asset.repository.js');
const { createPhysicalAssetService } = require('../src/modules/physical-assets/physical-asset.service.js');
const { readAsset, readMaster } = require('../src/modules/physical-assets/physical-asset.validation.js');

const fixtureSchema = 'it_asset_management_e2e_tmp';
const fields = {
  LAP: [
    ['processor', 'Processor', 'text', null, 'Core i5'],
    ['ram', 'RAM', 'number', 'GB', '16'],
    ['storage', 'Storage', 'number', 'GB', '512'],
    ['os', 'Operating System', 'text', null, 'Windows 11'],
    ['screen_size', 'Screen Size', 'number', 'in', '14'],
  ],
  DSK: [
    ['processor', 'Processor', 'text', null, 'Core i7'],
    ['ram', 'RAM', 'number', 'GB', '32'],
    ['storage', 'Storage', 'number', 'GB', '1024'],
    ['os', 'Operating System', 'text', null, 'Linux'],
  ],
  MON: [
    ['screen_size', 'Screen Size', 'number', 'in', '27'],
    ['resolution', 'Resolution', 'text', null, '2560 x 1440'],
    ['panel_type', 'Panel Type', 'text', null, 'IPS'],
  ],
  NET: [
    ['port_count', 'Port Count', 'number', null, '24'],
    ['throughput', 'Throughput', 'number', 'Gbps', '10'],
    ['device_type', 'Device Type', 'text', null, 'Switch'],
  ],
};

test('asset specification values and category definitions reject malformed shapes before persistence', () => {
  const input = { name: 'Fixture', categoryId: 1, manufacturerId: 1, modelId: 1, serialNumber: 'DEMO-C1',
    locationId: 1, notes: '[SAMPLE DATA] Test fixture' };
  assert.equal(readAsset(input, { creating: true }).specifications, undefined);
  assert.deepEqual(readAsset({ ...input, specifications: [{ attributeId: 1, value: 32 }, { attributeId: 2, value: null }] },
    { creating: false }).specifications, [{ attributeId: 1, value: '32' }, { attributeId: 2, value: null }]);
  assert.throws(() => readAsset({ ...input, specifications: [{ attributeId: 1 }] }, { creating: true }), /value/u);
  assert.throws(() => readAsset({ ...input, specifications: [{ attributeId: 1, value: '1' }, { attributeId: 1, value: '2' }] },
    { creating: true }), /once/u);
  const definition = { categoryId: 1, key: 'processor', label: 'Processor', dataType: 'text', appliesTo: 'both' };
  assert.equal(readMaster('specification-attributes', definition).is_required, false);
  assert.throws(() => readMaster('specification-attributes', { ...definition, key: 'Processor' }), /lowercase/u);
  assert.throws(() => readMaster('specification-attributes', { ...definition, dataType: 'unknown' }), /data type/u);
});

const tables = ['asset_categories', 'asset_models', 'asset_specification_attributes', 'model_specifications',
  'asset_specifications', 'physical_assets', 'asset_status_history', 'asset_assignments', 'asset_code_sequences', 'audit_logs'];

async function snapshot(db) {
  return db.transaction(async trx => {
    const [[{ schemaName, count }]] = await trx.raw(
      "SELECT DATABASE() AS schemaName, COUNT(*) AS count FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'");
    assert.equal(schemaName, fixtureSchema);
    assert.equal(Number(count), 79);
    const result = {};
    for (const table of tables) {
      const rows = await trx(table);
      result[table] = createHash('sha256').update(JSON.stringify(rows.map(row => JSON.stringify(row)).sort())).digest('hex');
    }
    return result;
  }, { readOnly: true });
}

async function startApi(trx, t) {
  const origin = 'http://localhost:5173';
  const people = await trx('users as u').join('roles as r', 'r.id', 'u.role_id')
    .where({ 'u.status': 'active', 'u.password_change_required': false })
    .whereIn('r.code', ['admin', 'it_manager', 'business_user']).select('u.id', 'r.code').orderBy('u.id');
  const roles = new Map();
  for (const role of ['admin', 'it_manager', 'business_user']) {
    const entry = people.find(person => person.code === role);
    assert.ok(entry, 'Existing isolated schema requires an active ' + role + ' account.');
    roles.set(role, { id: String(entry.id), role, displayName: 'Isolated ' + role });
  }
  const sessions = new Map();
  function newSession(role) {
    const token = newAuthToken();
    sessions.set(token, { user: roles.get(role), passwordChangeRequired: false });
    return token;
  }
  const auth = { enabled: true, origin, secureCookies: false, service: { getSession: async token => sessions.get(token) } };
  const grants = (id, _role, requested) => trx('users as u').join('role_permissions as rp', 'rp.role_id', 'u.role_id')
    .join('permissions as p', 'p.id', 'rp.permission_id').where('u.id', id).whereIn('p.code', requested).pluck('p.code');
  const service = createPhysicalAssetService(createPhysicalAssetRepository(() => trx));
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createPhysicalAssetRoutes(auth, grants, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  const csrf = newAuthToken();
  const adminToken = newSession('admin');
  async function request(path, { method = 'GET', payload, supposed = 200, session = adminToken, withCsrf = true } = {}) {
    const response = await fetch(base + '/physical-assets' + path, {
      method, headers: { Origin: origin, Cookie: 'iam_session=' + session + '; iam_csrf=' + csrf,
        ...(withCsrf && { 'X-CSRF-Token': csrf }), ...(payload && { 'Content-Type': 'application/json' }) },
      ...(payload && { body: JSON.stringify(payload) }),
    });
    const json = await response.json();
    assert.equal(response.status, supposed, method + ' ' + path + ' ' + JSON.stringify(json));
    return json;
  }
  return { request, newSession };
}

test('category definitions, model defaults and asset overrides persist through isolated MySQL REST and roll back', {
  skip: process.env.PHASE2_SPECIFICATIONS_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.equal(config.connection.database, 'it_asset_management');
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(config.connection.host));
  const db = knex({ ...config, connection: { ...config.connection, database: fixtureSchema } });
  let outer;
  try {
    const before = await snapshot(db);
    outer = await db.transaction();
    const { request, newSession } = await startApi(outer, t);
    const manager = newSession('it_manager');
    const buh = newSession('business_user');
    const { masters } = await request('/lookups');
    const nonce = randomBytes(3).toString('hex');
    const all = new Map();
    const registerPath = '/masters/specification-attributes';
    const sampleInput = { categoryId: masters.categories[0].id, key: 'processor', label: 'Processor',
      dataType: 'text', appliesTo: 'both' };
    await request(registerPath, { method: 'POST', payload: sampleInput, supposed: 403, session: manager });
    await request(registerPath, { method: 'POST', payload: sampleInput, supposed: 403, withCsrf: false });
    await request('/lookups', { session: buh, supposed: 403 });

    for (const [code, definitions] of Object.entries(fields)) {
      const category = masters.categories.find(item => item.code === code);
      const model = masters.models.find(item => item.categoryId === category.id && item.status === 'active');
      assert.ok(model, 'An existing active model is required for ' + code);
      const modelInput = { name: model.name, modelNumber: model.modelNumber, manufacturerId: model.manufacturerId,
        categoryId: model.categoryId, description: model.description, defaultWarrantyMonths: model.defaultWarrantyMonths, status: model.status };
      const attributes = [];
      for (const [key, label, dataType, unit, value] of definitions) {
        const input = { categoryId: category.id, key: key + '_' + nonce, label, dataType, unit, appliesTo: 'both',
          required: key === 'ram', sortOrder: attributes.length, status: 'active' };
        const saved = (await request(registerPath, { method: 'POST', payload: input, supposed: 201 })).item;
        attributes.push({ ...saved, value });
      }
      const profile = attributes.map(attribute => ({ attributeId: attribute.id, value: attribute.value }));
      const modelPath = '/masters/models/' + model.id;
      const result = await request(modelPath, { method: 'PUT', payload: { ...modelInput, specifications: profile } });
      for (const specification of profile) assert.ok(result.item.specifications.some(item => item.attributeId === specification.attributeId
        && item.value === specification.value));
      all.set(code, { category, model, attributes, modelInput, modelPath, profile });
    }

    const { category, model, attributes, modelInput, modelPath } = all.get('LAP');
    const ram = attributes.find(attr => attr.label === 'RAM');
    const ramPath = registerPath + '/' + ram.id;
    const { id: _ramId, value: _ramValue, ...ramInput } = ram;
    const changed = await request(ramPath, { method: 'PUT', payload: { ...ramInput, label: 'Installed RAM' } });
    assert.equal(changed.item.label, 'Installed RAM');
    await request(ramPath, { method: 'PUT', payload: { ...ramInput, dataType: 'text' }, supposed: 409 });
    await request(ramPath, { method: 'PUT', payload: { ...ramInput, key: 'changed_key' }, supposed: 409 });
    await request(registerPath, { method: 'POST', payload: ramInput, supposed: 409 });
    const assetAttr = (await request(registerPath, { method: 'POST', supposed: 201, payload: {
      categoryId: category.id, key: 'imaged_on_' + nonce, label: 'Imaged on', dataType: 'date', appliesTo: 'asset', required: true,
    } })).item;
    await request(modelPath, { method: 'PUT', supposed: 409,
      payload: { ...modelInput, specifications: [{ attributeId: assetAttr.id, value: '2026-12-01' }] } });

    const location = masters.locations.find(item => item.status === 'active');
    assert.ok(location);
    const asset = { name: 'SAMPLE technical specification fixture', categoryId: category.id, manufacturerId: model.manufacturerId,
      modelId: model.id, serialNumber: 'DEMO-SPECS-' + nonce, notes: '[SAMPLE DATA] Rollback fixture', locationId: location.id };
    await request('', { method: 'POST', payload: asset, supposed: 400 });
    const valid = { ...asset, specifications: [{ attributeId: assetAttr.id, value: '2026-12-01' }] };
    const created = (await request('', { method: 'POST', payload: valid, supposed: 201 })).item;
    assert.equal(created.isSample, true);
    assert.equal(created.status, 'available');
    assert.equal(created.assignment, null);
    assert.deepEqual(created.specifications, valid.specifications);
    assert.equal((await outer('asset_specifications').where({ asset_id: created.id, attribute_id: ram.id }).first()), undefined);

    const assetPath = '/' + created.id;
    const override = { attributeId: ram.id, value: '32' };
    const wrong = all.get('MON').attributes[0];
    await request(assetPath, { method: 'PUT', payload: { ...asset, specifications: [{ ...override, value: 'many' }] }, supposed: 400 });
    await request(assetPath, { method: 'PUT', payload: { ...asset, specifications: [{ attributeId: wrong.id, value: '15' }] }, supposed: 400 });
    await request(assetPath, { method: 'PUT', payload: { ...asset, specifications: [override] } });
    const fresh = newSession('admin');
    const detail = (await request(assetPath, { session: fresh })).item;
    assert.equal(detail.assetCode, created.assetCode);
    assert.equal(detail.serialNumber, asset.serialNumber);
    assert.equal(detail.manufacturerId, asset.manufacturerId);
    assert.equal(detail.modelId, asset.modelId);
    assert.ok(detail.specifications.some(item => item.attributeId === ram.id && item.value === '32'));
    assert.ok((await request('', { session: fresh })).items.find(item => item.id === created.id).specifications
      .some(item => item.attributeId === ram.id && item.value === '32'));
    const retriedModel = (await request('/lookups', { session: fresh })).masters.models.find(item => item.id === model.id);
    assert.ok(retriedModel.specifications.some(item => item.attributeId === ram.id && item.value === '16'));
    const reset = (await request(assetPath, { method: 'PUT', payload: { ...asset, specifications: [{ ...override, value: null }] } })).item;
    assert.deepEqual(reset.specifications, valid.specifications);
    assert.equal(await outer('asset_assignments').where('asset_id', created.id).first('id'), undefined);
    const audit = await outer('audit_logs').where({ module: 'physical_assets', record_id: created.id, action: 'asset_updated' }).count('* as n').first();
    assert.equal(Number(audit.n), 2);
    await outer.rollback();
    outer = undefined;
    assert.deepEqual(await snapshot(db), before);
  } finally {
    if (outer && !outer.isCompleted()) await outer.rollback();
    await db.destroy();
  }
});
