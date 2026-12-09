'use strict';

const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { createDisposalEvidenceFixture } = require('./asset-disposal-evidence.fixture.js');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createAssetDepreciationService } = require('../src/modules/physical-assets/asset-depreciation.service.js');
const { createAssetDepreciationRoutes } = require('../src/modules/physical-assets/asset-depreciation.routes.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createPhysicalAssetApprovalService } = require('../src/modules/physical-assets/physical-asset-approval.js');
const { createPhysicalAssetService } = require('../src/modules/physical-assets/physical-asset.service.js');
const { createPhysicalAssetRepository } = require('../src/modules/physical-assets/physical-asset.repository.js');

const fixtureSchema = 'it_asset_management_e2e_tmp';
const manifest = [
  'depreciation_policies', 'asset_depreciation_schedules', 'asset_depreciation_entries', 'app_settings', 'physical_assets',
  'asset_status_history', 'asset_disposals', 'asset_disposal_approvals', 'asset_documents', 'audit_logs',
];

async function snapshot(db) {
  return db.transaction(async trx => {
    const [[{ schemaName, tables }]] = await trx.raw(
      "SELECT DATABASE() AS schemaName, COUNT(*) AS tables FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'");
    assert.equal(schemaName, fixtureSchema);
    assert.equal(Number(tables), 79);
    const result = {};
    for (const table of manifest) {
      const rows = await trx(table);
      result[table] = createHash('sha256').update(JSON.stringify(rows.map(row => JSON.stringify(row)).sort())).digest('hex');
    }
    return result;
  }, { readOnly: true });
}

async function actor(db, role) {
  const row = await db('users as u').join('roles as r', 'u.role_id', 'r.id').where({ 'r.code': role, 'u.status': 'active',
    'u.password_change_required': false }).orderBy('u.id').first('u.id');
  assert.ok(row, 'This existing test copy requires approved staff fixtures.');
  return { actorUserId: Number(row.id), role, ipAddress: '127.0.0.1' };
}

async function startApi(db, service, admin, testContext) {
  const origin = 'http://localhost:5173';
  const user = { id: String(admin.actorUserId), role: admin.role };
  const session = newAuthToken();
  const proof = newAuthToken();
  const auth = { enabled: true, origin, secureCookies: false,
    service: { getSession: async value => value === session ? { user } : null } };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createAssetDepreciationRoutes(auth, async (userId, _role, requested) => {
    const grants = await db('users as u').join('role_permissions as rp', 'rp.role_id', 'u.role_id')
      .join('permissions as p', 'p.id', 'rp.permission_id').where('u.id', userId).whereIn('p.code', requested).pluck('p.code');
    return grants;
  }, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  testContext.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  await once(server, 'listening');
  return async (path, body, status) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/physical-assets/depreciation' + path, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': proof,
        Cookie: 'iam_session=' + session + '; iam_csrf=' + proof }, body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
}

test('depreciation REST policies, schedules, idempotent posting and posted disposal balances in a rolled-back MySQL fixture', {
  skip: process.env.PHYSICAL_ASSET_DEPRECIATION_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.equal(config.connection.database, 'it_asset_management');
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(config.connection.host));
  const db = knex({ ...config, connection: { ...config.connection, database: fixtureSchema } });
  let outer;
  let evidence;
  try {
    const before = await snapshot(db);
    outer = await db.transaction();
    const [[{ today }]] = await outer.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
    const month = new Date(today + 'T00:00:00Z').getUTCMonth();
    const year = Number(today.slice(0, 4)) - Number(month < 4);
    const effective = String(year) + '-01-01';
    const start = String(year) + '-04-01';
    const may = String(year) + '-05-01';
    const tomorrow = new Date(today + 'T00:00:00Z');
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const model = await outer('asset_models as m').join('asset_categories as c', 'c.id', 'm.category_id')
      .where('c.depreciation_applicable', true).orderBy('m.id').first('m.id', 'm.category_id', 'm.manufacturer_id');
    assert.ok(model, 'The test copy requires an existing depreciation-enabled model.');
    const admin = await actor(outer, 'admin');
    const manager = await actor(outer, 'it_manager');
    const nonce = parseInt(randomBytes(4).toString('hex'), 16).toString().padStart(10, '0');
    const seed = async (suffix, currency) => {
      const [id] = await outer('physical_assets').insert({
        asset_code: 'DPF' + suffix + '-' + nonce,
        asset_name: 'Capitalized hardware fixture ' + suffix,
        serial_number: 'ROLLBACK-' + nonce + '-' + suffix,
        category_id: model.category_id, model_id: model.id, manufacturer_id: model.manufacturer_id,
        purchase_date: effective, depreciation_start_date: start, purchase_cost: '90000.00', capitalized_cost: '100000.00',
        currency, capitalization_status: 'capitalized', status: 'available', created_by: admin.actorUserId, data_class: 'official',
      });
      return Number(id);
    };
    const assetId = await seed('I', 'INR');
    const zeroAsset = await seed('U', 'USD');
    const service = createAssetDepreciationService({ database: () => outer, postingEnabled: () => true });
    const call = await startApi(outer, service, admin, t);
    const lockedService = createAssetDepreciationService({ database: () => outer, postingEnabled: () => false });
    const register = createPhysicalAssetService(createPhysicalAssetRepository(() => outer));
    const policyInput = {
      name: 'Rollback fixture depreciation ' + nonce, categoryId: model.category_id, method: 'straight_line',
      usefulLifeMonths: 60, residualValuePercent: '10.00', frequency: 'monthly', financialYearStartMonth: 4, effectiveDate: effective,
    };
    const { item: draft } = await call('/policies', policyInput, 201);
    const id = String(draft.id);
    assert.equal(draft.status, 'draft');
    const policy = await service.changePolicy(id, { ...policyInput, name: policyInput.name + ' revised' }, admin);
    assert.equal(policy.name, policyInput.name + ' revised');
    const request = { assetId, policyId: draft.id, startDate: start };
    await assert.rejects(service.generate(request, admin), { status: 409, code: 'DEPRECIATION_POLICY_APPROVAL_REQUIRED' });
    await assert.rejects(service.decidePolicy(id, 'retire', {}, admin), { status: 409, code: 'DEPRECIATION_POLICY_TRANSITION' });
    const preview = await service.preview(request);
    assert.equal(preview.periods[0].depreciationAmount, '1500.00');
    assert.equal(preview.status, 'preview');
    assert.equal((await register.getAsset(String(assetId))).netBookValue, null);
    assert.equal(await outer('asset_depreciation_schedules').where({ asset_id: assetId }).first('id'), undefined);
    await assert.rejects(service.preview({ ...request, startDate: tomorrow.toISOString().slice(0, 10) }), { status: 400 });

    const { item: approved } = await call('/policies/' + id + '/approve', { approvalReference: 'Isolated approval fixture ' + nonce }, 200);
    assert.equal(approved.status, 'approved');
    await assert.rejects(service.changePolicy(id, policyInput, admin), { status: 409, code: 'DEPRECIATION_POLICY_LOCKED' });
    const { item: schedule } = await call('/schedules', request, 201);
    const scheduleId = String(schedule.id);
    assert.equal(schedule.periods.length, 60);
    assert.equal(schedule.currentBookValue, null);
    assert.equal((await service.generate(request, admin)).id, schedule.id);
    assert.throws(() => lockedService.post(scheduleId, { periodStart: start }, admin),
      { status: 403, code: 'DEPRECIATION_POSTING_DISABLED' });
    await assert.rejects(service.post(scheduleId, { periodStart: may }, admin), { status: 409, code: 'DEPRECIATION_PERIOD_SEQUENCE' });

    const first = await call('/schedules/' + scheduleId + '/post', { periodStart: start }, 200);
    assert.equal(first.alreadyPosted, false);
    assert.equal(first.item.currentBookValue, '98500.00');
    assert.equal(first.item.postedAccumulatedDepreciation, '1500.00');
    assert.equal(first.item.periods[0].status, 'posted');
    assert.equal((await register.getAsset(String(assetId))).netBookValue, '98500.00');
    assert.equal((await call('/schedules/' + scheduleId + '/post', { periodStart: start }, 200)).alreadyPosted, true);
    assert.equal(Number((await outer('asset_depreciation_entries').where({ schedule_id: schedule.id, status: 'posted' })
      .count('* as total').first()).total), 1);
    await assert.rejects(outer('asset_depreciation_entries').where('id', first.item.periods[0].id).update({ status: 'calculated' }),
      { sqlState: '45000' });

    evidence = await createDisposalEvidenceFixture(() => outer);
    const disposal = createPhysicalAssetApprovalService({ database: () => outer, documents: evidence.documents });
    const choices = await disposal.settings();
    assert.ok(choices.eligibleApprovers.some(person => person.id === admin.actorUserId));
    await disposal.saveSettings({
      disposalApproverUserIds: [admin.actorUserId], transferApproverUserIds: choices.transferApproverUserIds, expectedRevision: choices.revision,
    }, admin);
    const requested = await disposal.createDisposal({ assetId, reason: 'Isolated accounting fixture', method: 'scrap', condition: 'good',
      proposedDate: today }, manager);
    const disposalId = String(requested.id);
    await disposal.decideDisposal(disposalId, 'approve', { remarks: 'Isolated approval fixture' }, admin);
    const completion = { disposalDate: today, sanitizedDate: today, sanitizationMethod: 'Secure erase',
      sanitizationCertificateRef: 'ISOLATED-DEPRECIATION-FIXTURE' };
    await assert.rejects(disposal.completeDisposal(disposalId, completion, manager), { status: 403 });
    await assert.rejects(disposal.completeDisposal(disposalId, { ...completion, bookValue: '90000.00' }, admin),
      { status: 409, code: 'DISPOSAL_BOOK_VALUE_CHANGED' });
    for (const documentType of ['disposal', 'sanitization']) {
      await evidence.documents.upload(disposalId, { documentType, encodedFilename: 'fixture.csv',
        bytes: Buffer.from('evidence,scope\n' + documentType + ',isolated fixture\n'), mimeType: 'text/csv' }, admin);
    }
    const completed = await disposal.completeDisposal(disposalId, completion, admin);
    assert.deepEqual([completed.purchaseCost, completed.postedAccumulatedDepreciation, completed.postedBookValue, completed.bookValue],
      ['90000.00', '1500.00', '98500.00', '98500.00']);

    const zeroDraft = await service.addPolicy({ ...policyInput, name: policyInput.name + ' zero', residualValuePercent: '100.00' }, admin);
    await service.decidePolicy(String(zeroDraft.id), 'approve', { approvalReference: 'Isolated zero fixture ' + nonce }, admin);
    const zeroSchedule = await service.generate({ assetId: zeroAsset, policyId: zeroDraft.id, startDate: start }, admin);
    const zero = await service.post(String(zeroSchedule.id), { periodStart: start }, admin);
    assert.equal(zero.item.currency, 'USD');
    assert.equal(zero.item.currentBookValue, '100000.00');
    assert.equal(zero.item.postedAccumulatedDepreciation, '0.00');
    const retired = await service.decidePolicy(String(zeroDraft.id), 'retire', {}, admin);
    assert.equal(retired.status, 'retired');
    await assert.rejects(service.post(String(zeroSchedule.id), { periodStart: may }, admin), { code: 'DEPRECIATION_POSTING_BLOCKED' });

    // A registered asset starts pending capitalization; Finance capitalization is the only route to a schedule.
    const [pendingAsset] = await outer('physical_assets').insert({
      asset_code: 'DPFP-' + nonce, asset_name: 'Pending capitalization fixture', serial_number: 'ROLLBACK-' + nonce + '-P',
      category_id: model.category_id, model_id: model.id, manufacturer_id: model.manufacturer_id, purchase_date: effective,
      purchase_cost: '48000.00', capitalized_cost: '48000.00', currency: 'INR', capitalization_status: 'pending',
      status: 'available', created_by: admin.actorUserId, data_class: 'official',
    });
    const pendingId = String(pendingAsset);
    await assert.rejects(service.capitalize(pendingId, {}, admin), { status: 400 });
    await assert.rejects(service.capitalize(pendingId, { financeReference: 'FIN-CAP-' + nonce, capitalizationDate: tomorrow.toISOString().slice(0, 10) }, admin), { status: 400 });
    const capitalized = await service.capitalize(pendingId, { financeReference: 'FIN-CAP-' + nonce }, admin);
    assert.equal(capitalized.capitalizationStatus, 'capitalized');
    assert.equal(capitalized.capitalizedCost, '48000.00');
    assert.equal(capitalized.depreciationStartDate, effective);
    const costHistory = await outer('asset_cost_history').where({ asset_id: pendingAsset, change_type: 'capitalization' }).first();
    assert.equal(costHistory.capitalized_cost_after, '48000.00');
    assert.equal(costHistory.actor_user_id, admin.actorUserId);
    await assert.rejects(service.capitalize(pendingId, { financeReference: 'FIN-CAP-' + nonce }, admin),
      { status: 409, code: 'DEPRECIATION_CAPITALIZATION_LOCKED' });
    assert.ok((await outer('audit_logs').where({ action: 'asset_depreciation_asset_capitalized', record_id: pendingAsset }).first('id')));

    const disposable = await service.addPolicy({ ...policyInput, name: policyInput.name + ' removable' }, admin);
    await service.deletePolicy(String(disposable.id), admin);
    const overview = await service.overview();
    assert.ok(overview.schedules.some(item => item.id === schedule.id && item.currency === 'INR'));
    assert.ok(overview.policies.every(item => item.id !== disposable.id));
    const auditActions = await outer('audit_logs').where('action', 'like', 'asset_depreciation_%').pluck('action');
    assert.ok(auditActions.includes('asset_depreciation_period_posted'));
    assert.ok(auditActions.includes('asset_depreciation_policy_deleted'));
    await outer.rollback();
    outer = undefined;
    assert.deepEqual(await snapshot(db), before);
  } finally {
    if (outer && !outer.isCompleted()) await outer.rollback();
    await db.destroy();
    await evidence?.cleanup();
  }
});

