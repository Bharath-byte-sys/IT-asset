'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createPhysicalAssetRoutes } = require('../src/modules/physical-assets/physical-asset.routes.js');
const { createPhysicalAssetApprovalService } = require('../src/modules/physical-assets/physical-asset-approval.js');
const { createPhysicalAssetService } = require('../src/modules/physical-assets/physical-asset.service.js');
const { createPhysicalAssetRepository } = require('../src/modules/physical-assets/physical-asset.repository.js');
const { createDisposalEvidenceFixture } = require('./asset-disposal-evidence.fixture.js');

const origin = 'http://localhost:5173';
const schema = 'it_asset_management_e2e_tmp';

async function snapshot(db) {
  const tables = ['physical_assets', 'asset_disposals', 'asset_disposal_approvals', 'asset_documents', 'asset_status_history',
    'asset_transfers', 'asset_transfer_history', 'app_settings', 'audit_logs'];
  return db.transaction(async tx => Object.fromEntries(await Promise.all(tables.map(async name => [
    name, createHash('sha256').update(JSON.stringify((await tx(name)).map(row => JSON.stringify(row)).sort())).digest('hex'),
  ]))), { readOnly: true });
}

async function startApi(transaction, documents) {
  const database = () => transaction;
  const roles = ['admin', 'it_manager'];
  const accounts = new Map();
  for (const role of roles) {
    const row = await transaction('users as u').join('roles as r', 'r.id', 'u.role_id')
      .where({ 'r.code': role, 'u.status': 'active', 'u.password_change_required': false })
      .whereNull('u.temporary_password_expires_at').orderBy('u.id').first('u.id', 'u.role_id');
    assert.ok(row, role);
    const grants = await transaction('role_permissions as rp').join('permissions as p', 'p.id', 'rp.permission_id')
      .where('rp.role_id', row.role_id).pluck('p.code');
    accounts.set(role, { token: newAuthToken(), user: { id: String(row.id), role }, grants });
  }
  const app = express();
  app.use(express.json());
  const auth = { enabled: true, secureCookies: false, origin, service: {
    getSession: async token => [...accounts.values()].find(session => session.token === token) ?? null,
  } };
  app.use('/api/v1', createPhysicalAssetRoutes(auth, async (_id, role, required) => {
    const account = accounts.get(role);
    return required.filter(permission => account.grants.includes(permission));
  }, createPhysicalAssetService(createPhysicalAssetRepository(database)),
  createPhysicalAssetApprovalService({ database, documents }), documents));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const api = 'http://127.0.0.1:' + server.address().port + '/api/v1/physical-assets';
  async function call(route, { account = 'admin', method = 'GET', body, file, csrf = true, status = 200, code } = {}) {
    const selected = accounts.get(account);
    const proof = newAuthToken();
    const headers = {
      Origin: origin, Cookie: 'iam_session=' + selected.token + '; iam_csrf=' + proof,
      ...(csrf && { 'X-CSRF-Token': proof }),
      ...(file ? { 'Content-Type': 'text/csv', 'X-Document-Filename': 'fixture-only.csv', 'X-Document-Type': file }
        : body && { 'Content-Type': 'application/json' }),
    };
    const response = await fetch(api + route, { method, headers, body: file ? body : body && JSON.stringify(body) });
    const result = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
    assert.equal(response.status, status, method + ' ' + route + ' ' + JSON.stringify(result));
    if (code) assert.equal(result.error.code, code);
    return result;
  }
  return { call, accounts, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}

test('disposal routes protect approval and completion and verify physical evidence on an existing SAMPLE asset', {
  skip: process.env.PHASE2_DISPOSAL_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.equal(config.connection.database, 'it_asset_management');
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const db = knex({ ...config, connection: { ...config.connection, database: schema } });
  let outer;
  let api;
  let evidence;
  try {
    const [[info]] = await db.raw("SELECT DATABASE() AS name, (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE') AS tables");
    assert.deepEqual([info.name, Number(info.tables)], [schema, 79]);
    const baseline = await snapshot(db);
    outer = await db.transaction();
    const [[{ today, yesterday }]] = await outer.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
      "DATE_FORMAT(DATE_SUB(UTC_DATE(), INTERVAL 1 DAY), '%Y-%m-%d') AS yesterday");
    const asset = await outer('physical_assets').where({ asset_code: 'LAP-0005', data_class: 'sample_test', status: 'available' }).first('id', 'asset_code', 'location_id');
    assert.ok(asset, 'Use the preexisting available SAMPLE laptop.');
    assert.equal(Number((await outer('asset_disposals').where('asset_id', asset.id).count('* as n').first()).n), 0);
    evidence = await createDisposalEvidenceFixture(() => outer);
    api = await startApi(outer, evidence.documents);
    const { call, accounts } = api;
    const admin = Number(accounts.get('admin').user.id);
    const manager = Number(accounts.get('it_manager').user.id);
    const requester = { method: 'POST', account: 'it_manager' };
    const draft = { assetId: asset.id, reason: 'Retire hardware in isolated fixture', method: 'e_waste', condition: 'good',
      proposedDate: today, dataSanitizationRequired: false };
    const initial = await call('/approval-settings');
    assert.deepEqual(initial.disposalApproverUserIds, []);
    await call('/approval-settings', { method: 'PUT', body: { expectedRevision: initial.revision,
      transferApproverUserIds: [admin], disposalApproverUserIds: [] } });
    const location = await outer('asset_locations').where('status', 'active').whereNot('id', asset.location_id ?? 0).first('id');
    assert.ok(location, 'Existing alternative location is required for transfer regression.');
    const transfer = (await call('/transfers', { ...requester, body: { assetId: asset.id, toLocationId: location.id,
      transferDate: today, reason: 'Isolated transfer regression' }, status: 201 })).item;
    const moved = (await call('/transfers/' + transfer.id + '/approve', { method: 'POST', body: {} })).item;
    assert.equal(moved.status, 'completed');
    assert.deepEqual(moved.history.map(entry => entry.toStatus), ['requested', 'approved', 'completed']);
    const auditCount = await outer('audit_logs').where({ module: 'physical_assets', record_id: asset.id }).count('* as n').first();
    const settings = await call('/approval-settings');
    assert.deepEqual(settings.disposalApproverUserIds, []);
    assert.deepEqual(settings.transferApproverUserIds, [admin]);
    assert.ok(settings.eligibleApprovers.some(person => person.id === admin));
    assert.match((await call('/approval-overview', { account: requester.account })).disposalApproval.blocker, /No eligible/u);
    await call('/disposals', { ...requester, body: draft, status: 409, code: 'ASSET_APPROVAL_AUTHORITY_UNCONFIGURED' });
    assert.equal(await outer('asset_disposals').where('asset_id', asset.id).first(), undefined);
    const configValues = { expectedRevision: settings.revision, transferApproverUserIds: settings.transferApproverUserIds };
    await call('/approval-settings', { account: 'it_manager', status: 403 });
    await call('/approval-settings', { ...requester, method: 'PUT', body: { ...configValues, disposalApproverUserIds: [admin] }, status: 403 });
    await call('/approval-settings', { method: 'PUT', body: { ...configValues, disposalApproverUserIds: [admin] }, csrf: false, status: 403 });
    await call('/approval-settings', { method: 'PUT', body: { ...configValues, disposalApproverUserIds: [manager] }, status: 400 });
    const saved = await call('/approval-settings', { method: 'PUT', body: {
      expectedRevision: settings.revision, disposalApproverUserIds: [admin],
    } });
    assert.deepEqual(saved.transferApproverUserIds, settings.transferApproverUserIds);
    assert.deepEqual((await call('/approval-settings')).disposalApproverUserIds, [admin]);
    await call('/approval-settings', { method: 'PUT', body: { ...configValues, disposalApproverUserIds: [admin] },
      status: 409, code: 'ASSET_APPROVAL_SETTINGS_CHANGED' });
    const overview = await call('/approval-overview');
    assert.equal(overview.actions.completeDisposal, true);
    assert.match(overview.disposalApproval.blocker, /other than the requester/u);
    assert.equal((await call('/approval-overview', { account: 'it_manager' })).actions.completeDisposal, false);
    await call('/disposals', { method: 'POST', body: draft, status: 409, code: 'ASSET_APPROVAL_AUTHORITY_UNCONFIGURED' });

    await call('/disposals', { ...requester, body: { ...draft, method: 'unlisted' }, status: 400 });
    await call('/disposals', { ...requester, body: { ...draft, expectedSaleValue: '-1' }, status: 400 });
    const first = (await call('/disposals', { ...requester, body: draft, status: 201 })).item;
    await call('/disposals', { ...requester, body: draft, status: 409, code: 'ASSET_DISPOSAL_OPEN' });
    assert.deepEqual(first.pendingApprovers.map(person => person.id), [admin]);
    assert.equal(first.dataSanitizationRequired, true);
    const firstPath = '/disposals/' + first.id;
    await call(firstPath + '/approve', { ...requester, body: {}, status: 403, code: 'ASSET_APPROVAL_SELF_DECISION' });
    await call('/approval-settings', { method: 'PUT', body: { ...configValues, expectedRevision: saved.revision, disposalApproverUserIds: [] },
      status: 409, code: 'ASSET_DISPOSAL_APPROVER_REQUIRED_FOR_PENDING' });
    const rejected = (await call(firstPath + '/reject', { method: 'POST', body: { remarks: 'Keep the fixture for reassessment' } })).item;
    assert.deepEqual([rejected.status, rejected.assetStatus, rejected.approvals[0].decision], ['rejected', 'available', 'rejected']);

    const second = (await call('/disposals', { ...requester, body: draft, status: 201 })).item;
    const itemPath = '/disposals/' + second.id;
    const complete = body => call(itemPath + '/complete', { method: 'POST', ...body });
    const completion = { disposalDate: today, bookValue: '150.05', saleValue: '0.00' };
    await complete({ body: completion, status: 409, code: 'ASSET_DISPOSAL_STATUS' });

    // Simulate a legacy self-decision on the existing SAMPLE asset in a separate savepoint.
    const legacy = await outer.transaction();
    try {
      await legacy('asset_disposal_approvals').insert({
        disposal_id: second.id, approval_level: 1, approver_user_id: manager,
        decision: 'approved', decided_at: legacy.raw('UTC_TIMESTAMP(3)'),
      });
      await legacy('asset_disposals').where('id', second.id).update({ status: 'approved' });
      const legacyService = createPhysicalAssetApprovalService({ database: () => legacy, documents: evidence.documents });
      await assert.rejects(legacyService.completeDisposal(String(second.id), completion, { actorUserId: admin, role: 'admin' }),
        { status: 409, code: 'ASSET_DISPOSAL_APPROVAL_REQUIRED' });
    } finally {
      await legacy.rollback();
    }

    const approved = (await call(itemPath + '/approve', { method: 'POST', body: { remarks: 'Isolated test approval' } })).item;
    assert.equal(approved.assetStatus, 'available');
    assert.equal(approved.approvals[0].approverId, admin);
    await complete({ ...requester, body: completion, status: 403 });
    await complete({ body: { ...completion, disposalDate: yesterday }, status: 400 });
    await complete({ body: { ...completion, bookValue: '150.005' }, status: 400 });
    await complete({ body: completion, status: 400 });
    const sanitized = { ...completion, sanitizedDate: today, sanitizationMethod: 'Secure erase', sanitizationCertificateRef: 'FIXTURE-WIPE-01' };
    await complete({ body: { ...sanitized, bookValue: null }, status: 400 });
    await complete({ body: sanitized, status: 409, code: 'ASSET_DISPOSAL_EVIDENCE_REQUIRED' });

    const binary = type => 'evidence,reference\n' + type + ',TEST-ONLY\n';
    await call(itemPath + '/documents', { ...requester, file: 'disposal', body: binary('disposal'), csrf: false, status: 403 });
    const doc = (await call(itemPath + '/documents', { ...requester, file: 'disposal', body: binary('disposal'), status: 201 })).item;
    assert.equal(await call(itemPath + '/documents/' + doc.id + '/download'), binary('disposal'));
    await complete({ body: sanitized, status: 409, code: 'ASSET_DISPOSAL_EVIDENCE_REQUIRED' });
    await call(itemPath + '/documents', { ...requester, file: 'sanitization', body: binary('sanitization'), status: 201 });
    const docs = await call(itemPath + '/documents');
    assert.deepEqual(docs.items.map(item => item.documentType), ['disposal', 'sanitization']);

    const completed = (await complete({ body: sanitized })).item;
    assert.deepEqual([completed.status, completed.assetStatus, completed.bookValue, completed.postedBookValue, completed.gainLoss],
      ['completed', 'disposed', '150.05', null, '-150.05']);
    assert.deepEqual(completed.documents.map(item => item.documentType), ['disposal', 'sanitization']);
    const { item: registered } = await call('/' + asset.id);
    assert.equal(registered.status, 'disposed');
    await complete({ body: sanitized, status: 409, code: 'ASSET_DISPOSAL_STATUS' });
    await call('/disposals', { ...requester, body: draft, status: 409, code: 'ASSET_DISPOSED' });
    await call('', { method: 'POST', body: { assetCode: asset.asset_code }, status: 400 });
    const list = await call('/disposals', { account: 'it_manager' });
    assert.ok(list.items.some(item => item.id === completed.id && item.assetStatus === 'disposed'));
    assert.ok(list.items.some(item => item.id === rejected.id && item.status === 'rejected'));
    await call(itemPath + '/documents', { ...requester, file: 'disposal', body: binary('after'), status: 409,
      code: 'ASSET_DISPOSAL_DOCUMENTS_CLOSED' });
    const history = await outer('audit_logs').where({ module: 'physical_assets', record_id: asset.id }).orderBy('id').pluck('action');
    assert.deepEqual(history.slice(Number(auditCount.n)), [
      'asset_disposal_submitted', 'asset_disposal_rejected', 'asset_disposal_submitted', 'asset_disposal_approved',
      'asset_disposal_document_uploaded', 'asset_disposal_document_uploaded', 'asset_disposal_completed',
    ]);
    await assert.rejects(outer('asset_disposal_approvals').where({ disposal_id: completed.id }).update({ decision: 'rejected' }), /immutable/u);
    const cleared = await call('/approval-settings', { method: 'PUT', body: {
      expectedRevision: saved.revision, disposalApproverUserIds: [],
    } });
    assert.deepEqual([cleared.disposalApproverUserIds, cleared.transferApproverUserIds], [[], [admin]]);
    await api.close();
    api = undefined;
    await outer.rollback();
    outer = undefined;
    assert.deepEqual(await snapshot(db), baseline);
  } finally {
    if (api) await api.close();
    if (outer && !outer.isCompleted()) await outer.rollback();
    await db.destroy();
    await evidence?.cleanup();
  }
});
