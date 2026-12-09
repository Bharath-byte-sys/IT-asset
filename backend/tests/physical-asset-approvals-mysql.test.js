'use strict';

// Phase 2 transfer and disposal approval workflow (PRD Document 2 §5.8, §5.15) through the HTTP API, in a throwaway
// MySQL schema built from the real migrations. Run with PHYSICAL_ASSET_APPROVALS_MYSQL_TEST=1.

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createPhysicalAssetRoutes } = require('../src/modules/physical-assets/physical-asset.routes.js');
const { createPhysicalAssetService } = require('../src/modules/physical-assets/physical-asset.service.js');
const { createPhysicalAssetRepository } = require('../src/modules/physical-assets/physical-asset.repository.js');
const { createPhysicalAssetApprovalService } = require('../src/modules/physical-assets/physical-asset-approval.js');
const { ensurePhysicalAssetPermissions } = require('../src/modules/physical-assets/physical-asset.provision.js');
const { createDisposalEvidenceFixture } = require('./asset-disposal-evidence.fixture.js');

async function migrate(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

async function seed(db) {
  await db('buh_master').insert([{ id: 11, buh_code: 'FIX-BUH-N', buh_name: 'Fixture North' },
    { id: 12, buh_code: 'FIX-BUH-S', buh_name: 'Fixture South' }]);
  await db('divisions').insert([{ id: 21, division_name: 'Engineering', buh_id: 11 }, { id: 22, division_name: 'Business Systems', buh_id: 12 }]);
  await db('departments').insert([{ id: 31, department_name: 'Development', division_id: 21 },
    { id: 32, department_name: 'IT Operations', division_id: 22 }]);
  await db('employees').insert([
    { id: 1, employee_code: 'FIX-ADMIN', full_name: 'Fixture Administrator', work_email: 'admin@example.test', department_id: 31 },
    { id: 2, employee_code: 'FIX-MGR', full_name: 'Fixture Manager', work_email: 'manager@example.test', department_id: 32 },
    { id: 3, employee_code: 'FIX-DEV', full_name: 'Fixture Developer', work_email: 'dev@example.test', department_id: 31 },
    { id: 4, employee_code: 'FIX-OPS', full_name: 'Fixture Operator', work_email: 'ops@example.test', department_id: 32 },
    { id: 5, employee_code: 'FIX-BUH', full_name: 'Fixture BUH Head', work_email: 'buh@example.test', department_id: 31 },
    { id: 7, employee_code: 'FIX-ADMIN2', full_name: 'Second Administrator', work_email: 'admin2@example.test', department_id: 31 },
  ]);
  await db('roles').insert([{ id: 1, code: 'admin', name: 'Administrator' }, { id: 2, code: 'it_manager', name: 'IT Manager' },
    { id: 3, code: 'business_user', name: 'Business User' }]);
  await db('users').insert([{ id: 1, employee_id: 1, role_id: 1, password_hash: 'fixture-unused-login' },
    { id: 2, employee_id: 2, role_id: 2, password_hash: 'fixture-unused-login' },
    { id: 3, employee_id: 5, role_id: 3, password_hash: 'fixture-unused-login' },
    { id: 7, employee_id: 7, role_id: 1, password_hash: 'fixture-unused-login' }]);
  // Approver eligibility mirrors Phase 1: active accounts with a permanent password only.
  await db('users').update({ status: 'active', password_change_required: false, temporary_password_expires_at: null });
  await ensurePhysicalAssetPermissions(db);
  await db('vendors').insert({ id: 1, vendor_name: 'Fixture Hardware Vendor' });
  await db('cost_centers').insert({ id: 41, department_id: 31, cost_center_code: 'FIX-CC', cost_center_name: 'Fixture Center' });
}

async function startApi(db, documents) {
  const origin = 'http://127.0.0.1:5173';
  const all = ['physical-assets.view', 'physical-assets.masters', 'physical-assets.register', 'physical-assets.assign',
    'physical-assets.dispose', 'settings.manage'];
  const accounts = new Map([
    ['admin', ['1', 'admin', all]],
    ['admin2', ['7', 'admin', all]],
    ['manager', ['2', 'it_manager', ['physical-assets.view', 'physical-assets.assign', 'physical-assets.dispose']]],
    // An IT Manager whose Admin removed the dispose grant.
    ['managerNoDispose', ['8', 'it_manager', ['physical-assets.view', 'physical-assets.assign']]],
    // A Business User never holds Phase 2 grants (PRD §4.3); give it every grant to prove the role check still refuses it.
    ['business', ['3', 'business_user', all]],
  ].map(([name, [id, role, grants]]) => [name, { token: newAuthToken(), user: { id, role }, grants }]));
  const loadPermissions = async (id, _role, requested) =>
    requested.filter(grant => [...accounts.values()].some(account => account.user.id === id && account.grants.includes(grant)));
  const auth = { enabled: true, origin, secureCookies: false,
    service: { async getSession(token) { return [...accounts.values()].find(account => account.token === token); } } };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createPhysicalAssetRoutes(auth, loadPermissions,
    createPhysicalAssetService(createPhysicalAssetRepository(() => db)), createPhysicalAssetApprovalService({ database: () => db, documents }), documents));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function call(route, { method = 'GET', account = 'admin', body, status = 200, code, csrf = true } = {}) {
    const token = newAuthToken();
    const headers = { Origin: origin, Cookie: 'iam_session=' + accounts.get(account).token + (method === 'GET' ? '' : '; iam_csrf=' + token) };
    if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + route, { method, headers, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, method + ' ' + route + ' as ' + account + ' ' + JSON.stringify(data));
    if (code) assert.equal(data.error?.code, code);
    return data;
  }
  return { call, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}

test('Phase 2 transfer and disposal approvals persist through the API with role checks in isolated MySQL', {
  skip: process.env.PHYSICAL_ASSET_APPROVALS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use a local isolated MySQL server.');
  const { database: _main, ...connection } = config.connection;
  const admin = knex({ ...config, connection });
  const schema = 'physical_approvals_fixture_' + randomBytes(6).toString('hex');
  let created = false;
  let db;
  let api;
  let evidence;
  try {
    await admin.raw('CREATE DATABASE ??', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    await migrate(db);
    await seed(db);
    evidence = await createDisposalEvidenceFixture(() => db);
    api = await startApi(db, evidence.documents);
    const { call } = api;
    const today = new Date().toISOString().slice(0, 10);

    const masters = '/physical-assets/masters/';
    const { item: laptop } = await call(masters + 'categories', { method: 'POST', status: 201, body: { code: 'LAP', name: 'Laptop', assetCodePrefix: 'LTP' } });
    const { item: maker } = await call(masters + 'manufacturers', { method: 'POST', status: 201, body: { code: 'NS', name: 'Northstar' } });
    const { item: model } = await call(masters + 'models', { method: 'POST', status: 201,
      body: { name: 'Fieldbook 14', manufacturerId: maker.id, categoryId: laptop.id } });
    const { item: store } = await call(masters + 'locations', { method: 'POST', status: 201, body: { code: 'STORE', name: 'Store', locationType: 'store' } });
    const { item: lab } = await call(masters + 'locations', { method: 'POST', status: 201, body: { code: 'LAB', name: 'Lab' } });
    const asset = serial => ({ name: 'Laptop ' + serial, categoryId: laptop.id, manufacturerId: maker.id, modelId: model.id, serialNumber: serial,
      locationId: store.id, vendorId: 1, purchaseDate: '2026-11-01', purchaseCost: '90000.00', currency: 'INR', departmentId: 31,
      costCenterId: 41, condition: 'good' });
    const { item: first } = await call('/physical-assets', { method: 'POST', status: 201, body: asset('SN-A1') });
    const { item: second } = await call('/physical-assets', { method: 'POST', status: 201, body: asset('SN-A2') });
    await call('/physical-assets/' + first.id + '/assignments', { method: 'POST', status: 201,
      body: { employeeId: 3, assignedDate: today, assignmentType: 'permanent', condition: 'good', accessoryIds: [], acknowledged: true } });

    // Role checks: Business Users have no Phase 2 access; only Admins with settings.manage configure approvers.
    await call('/physical-assets/transfers', { account: 'business', status: 403 });
    await call('/physical-assets/disposals', { account: 'business', status: 403 });
    await call('/physical-assets/approval-settings', { account: 'manager', status: 403 });
    await call('/physical-assets/approval-settings', { account: 'business', status: 403 });

    // Nothing is configured by default, so no request can be submitted.
    let overview = await call('/physical-assets/approval-overview', { account: 'manager' });
    assert.deepEqual([overview.transferApproval.configured, overview.disposalApproval.configured], [false, false]);
    const transferBody = { assetId: first.id, toEmployeeId: 4, toLocationId: lab.id, transferDate: today, reason: 'Team change' };
    await call('/physical-assets/transfers', { method: 'POST', account: 'manager', body: transferBody, status: 409,
      code: 'ASSET_APPROVAL_AUTHORITY_UNCONFIGURED' });

    // Configure: Admin 1 approves transfers; Admin 1 approves disposals. IT Managers and Business Users are refused.
    const settings = await call('/physical-assets/approval-settings');
    assert.deepEqual(settings.eligibleApprovers.map(row => row.id), [1, 7]);
    await call('/physical-assets/approval-settings', { method: 'PUT', status: 400,
      body: { transferApproverUserIds: [2], disposalApproverUserIds: [], expectedRevision: 0 } });
    await call('/physical-assets/approval-settings', { method: 'PUT', status: 403, csrf: false,
      body: { transferApproverUserIds: [1], disposalApproverUserIds: [1], expectedRevision: 0 } });
    await call('/physical-assets/approval-settings', { method: 'PUT',
      body: { transferApproverUserIds: [1], disposalApproverUserIds: [1], expectedRevision: 0 } });
    overview = await call('/physical-assets/approval-overview');
    assert.deepEqual([overview.transferApproval.canApprove, overview.disposalApproval.canApprove], [true, true]);

    // Transfer: requested by the IT Manager, refused for the requester, approved by the configured Admin.
    await call('/physical-assets/transfers', { method: 'POST', account: 'business', body: transferBody, status: 403 });
    const { item: requested } = await call('/physical-assets/transfers', { method: 'POST', account: 'manager', body: transferBody, status: 201 });
    assert.deepEqual([requested.status, requested.transferType, requested.previousEmployeeCode, requested.newEmployeeCode],
      ['requested', 'mixed', 'FIX-DEV', 'FIX-OPS']);
    await call('/physical-assets/transfers/' + requested.id + '/approve', { method: 'POST', account: 'manager', body: {}, status: 403,
      code: 'ASSET_APPROVAL_SELF_DECISION' });
    await call('/physical-assets/transfers/' + requested.id + '/approve', { method: 'POST', account: 'admin2', body: {}, status: 403,
      code: 'ASSET_APPROVAL_NOT_CONFIGURED_APPROVER' });
    await call('/physical-assets/transfers/' + requested.id + '/approve', { method: 'POST', account: 'business', body: {}, status: 403 });
    const { item: done } = await call('/physical-assets/transfers/' + requested.id + '/approve', { method: 'POST',
      body: { remarks: 'Approved' } });
    assert.deepEqual([done.status, done.approvedBy, done.history.map(entry => entry.toStatus)],
      ['completed', 'Fixture Administrator', ['requested', 'approved', 'completed']]);
    const { item: moved } = await call('/physical-assets/' + first.id, { account: 'manager' });
    assert.deepEqual([moved.assignment.employeeCode, moved.locationName, moved.departmentName], ['FIX-OPS', 'Lab', 'Development']);
    const listed = await call('/physical-assets/transfers', { account: 'manager' });
    assert.equal(listed.items.length, 1);

    // Ownership transfer to another BUH, rejected with a reason.
    const { item: ownership } = await call('/physical-assets/transfers', { method: 'POST', account: 'manager', status: 201,
      body: { assetId: second.id, toDepartmentId: 32, transferDate: today, reason: 'Move to IT Operations' } });
    assert.equal(ownership.transferType, 'buh');
    await call('/physical-assets/transfers/' + ownership.id + '/reject', { method: 'POST', body: {}, status: 400 });
    const { item: rejected } = await call('/physical-assets/transfers/' + ownership.id + '/reject', { method: 'POST',
      body: { remarks: 'Budget owner disagrees' } });
    assert.deepEqual([rejected.status, rejected.approvedBy, rejected.decidedBy], ['rejected', null, 'Fixture Administrator']);
    assert.equal((await call('/physical-assets/' + second.id)).item.departmentName, 'Development');

    // Disposal requester/approver separation (approved 2026-12-05): the IT Manager requests with physical-assets.dispose.
    // Without that grant the request is refused, and the only configured approver cannot be the requester.
    const disposalBody = { assetId: second.id, reason: 'Battery failure', method: 'e_waste', condition: 'poor', proposedDate: today,
      expectedCharges: '250.00', dataSanitizationRequired: true };
    await call('/physical-assets/disposals', { method: 'POST', account: 'managerNoDispose', body: disposalBody, status: 403 });
    await call('/physical-assets/disposals', { method: 'POST', account: 'business', body: disposalBody, status: 403 });
    await call('/physical-assets/disposals', { method: 'POST', account: 'manager', status: 409, code: 'ASSET_DISPOSAL_ASSIGNED',
      body: { ...disposalBody, assetId: first.id } });
    // With a single configured approver (Admin 1), that Admin cannot request: nobody else could approve it.
    await call('/physical-assets/disposals', { method: 'POST', body: disposalBody, status: 409, code: 'ASSET_APPROVAL_AUTHORITY_UNCONFIGURED' });
    const { item: disposal } = await call('/physical-assets/disposals', { method: 'POST', account: 'manager', body: disposalBody, status: 201 });
    assert.equal(disposal.status, 'pending_approval');
    await call('/physical-assets/disposals/' + disposal.id + '/complete', { method: 'POST', status: 409,
      code: 'ASSET_DISPOSAL_STATUS', body: { disposalDate: today, bookValue: '60000.00' } });
    await call('/physical-assets/disposals/' + disposal.id + '/approve', { method: 'POST', account: 'manager', body: {}, status: 403,
      code: 'ASSET_APPROVAL_SELF_DECISION' });
    await call('/physical-assets/disposals/' + disposal.id + '/approve', { method: 'POST', account: 'admin2', body: {}, status: 403,
      code: 'ASSET_APPROVAL_NOT_CONFIGURED_APPROVER' });
    const { item: approved } = await call('/physical-assets/disposals/' + disposal.id + '/approve', { method: 'POST', body: { remarks: 'OK' } });
    assert.deepEqual([approved.status, approved.approvedBy], ['approved', 'Fixture Administrator']);
    await call('/physical-assets/disposals/' + disposal.id + '/complete', { method: 'POST', account: 'manager', status: 403,
      body: { disposalDate: today, bookValue: '60000.00' } });
    await call('/physical-assets/disposals/' + disposal.id + '/complete', { method: 'POST', status: 400,
      body: { disposalDate: today, bookValue: '60000.00' } });
    for (const documentType of ['disposal', 'sanitization']) {
      await evidence.documents.upload(String(disposal.id), { documentType, encodedFilename: 'fixture.csv',
        bytes: Buffer.from('evidence,scope\n' + documentType + ',isolated fixture\n'), mimeType: 'text/csv' },
      { actorUserId: 1, role: 'admin', ipAddress: '127.0.0.1' });
    }
    const { item: completed } = await call('/physical-assets/disposals/' + disposal.id + '/complete', { method: 'POST',
      body: { disposalDate: today, bookValue: '60000.00', saleValue: '0.00', sanitizedDate: today, sanitizationMethod: 'Secure erase',
        sanitizationCertificateRef: 'CERT-1' } });
    assert.deepEqual([completed.status, completed.assetStatus, completed.gainLoss, completed.purchaseCost],
      ['completed', 'disposed', '-60250.00', '90000.00']);
    await call('/physical-assets/transfers', { method: 'POST', account: 'manager', status: 409, code: 'ASSET_TRANSFER_STATUS',
      body: { assetId: second.id, toLocationId: lab.id, transferDate: today, reason: 'After disposal' } });

    // Audit trail and immutable history.
    const actions = (await db('audit_logs').where('module', 'physical_assets').pluck('action'));
    for (const action of ['asset_transfer_requested', 'asset_transfer_approved', 'asset_transfer_completed', 'asset_transfer_rejected',
      'asset_disposal_submitted', 'asset_disposal_approved', 'asset_disposal_completed']) assert.ok(actions.includes(action), action);
    await assert.rejects(db('asset_transfer_history').where('transfer_id', requested.id).del(), /immutable/u);
    await assert.rejects(db('asset_disposal_approvals').where('disposal_id', disposal.id).update({ decision: 'rejected' }), /immutable/u);
  } finally {
    await api?.close();
    await db?.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
    await evidence?.cleanup();
  }
});
