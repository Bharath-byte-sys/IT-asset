'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readdirSync } = require('node:fs');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');
const express = require('express');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createSubscriptionDocumentService } = require('../src/modules/subscription-documents/subscription-document.service.js');
const { createSubscriptionDocumentRoutes } = require('../src/modules/subscription-documents/subscription-document.routes.js');
const { createSubscriptionFinancialOperations } = require('../src/modules/subscriptions/subscription-financial-operations.service.js');
const { createSubscriptionFinancialOperationsRoutes } = require('../src/modules/subscriptions/subscription-financial-operations.routes.js');
const { createSubscriptionRoutes } = require('../src/modules/subscriptions/subscription.routes.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createSubscriptionPurchaseService } = require('../src/modules/subscriptions/subscription-purchase.service.js');
const { createFinancialReadService } = require('../src/modules/finance/financial-read.service.js');

const origin = 'http://localhost:5173';
const invoiceDate = '2025-02-01';
const invoiceBody = { invoiceNumber: 'FIXTURE-INV-1', invoiceDate, currency: 'USD', amount: '45.50',
  paymentMethod: 'Bank transfer', paymentDueDate: '2025-02-14' };

async function migrate(db) {
  const directory = path.join(__dirname, '../database/migrations');
  await db.migrate.latest({ migrationSource: {
    getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
    getMigrationName: file => file,
    getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
  } });
}

async function seed(db) {
  const accounts = {};
  for (const [role, grants] of Object.entries({
    admin: ['dashboard.admin.view', 'settings.manage'],
    it_manager: ['subscriptions.view', 'subscriptions.update'],
    business_user: ['subscriptions.view', 'subscriptions.update'],
  })) {
    const roleRow = await db('roles').where({ code: role }).first('id');
    const roleId = roleRow?.id ?? (await db('roles').insert({ code: role, name: role }))[0];
    const [employeeId] = await db('employees').insert({ employee_code: 'CONTRACT-' + role,
      full_name: 'Fixture ' + role, work_email: role + '@example.invalid' });
    const [id] = await db('users').insert({ employee_id: employeeId, role_id: roleId,
      status: 'active', password_hash: 'unused fixture session hash', password_change_required: false });
    accounts[role] = { token: newAuthToken(), user: { id, role }, grants };
  }
  const [vendorId] = await db('vendors').insert({ vendor_name: 'Fixture supplier' });
  const [categoryId] = await db('product_categories').insert({ category_name: 'Fixture contracts' });
  const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Fixture software' });
  const makeSubscription = async name => (await db('subscriptions').insert({ vendor_id: vendorId, product_id: productId,
    subscription_name: name, pricing_model: 'per_seat', status: 'active' }))[0];
  const first = await makeSubscription('Fixture commercial subscription');
  const second = await makeSubscription('Fixture separate subscription');
  const term = async subscriptionId => (await db('subscription_terms').insert({
    subscription_id: subscriptionId, status: 'current', billing_cycle: 'monthly', start_date: '2025-01-01',
  }))[0];
  const termId = await term(first);
  const secondTerm = await term(second);
  const period = async id => (await db('subscription_financial_history').insert({
    subscription_term_id: id, currency: 'USD', pricing_model: 'per_seat', quantity: 2, unit_price: '20.00',
    discount_amount: '5.00', tax_percentage: '10.0000', tax_amount: '3.50',
    total_amount: '38.50', monthly_equivalent: '35.00', exchange_currency: 'INR', exchange_rate: '82.2500',
    effective_from: '2025-01-01', effective_to: '2025-01-31',
  }))[0];
  return { accounts, first, second, termId, originalPeriod: await period(termId), unrelatedPeriod: await period(secondTerm) };
}

async function serve(t, db, storageDirectory, accounts) {
  const sessions = Object.values(accounts);
  const auth = { enabled: true, origin, secureCookies: false,
    service: { getSession: token => sessions.find(account => account.token === token) } };
  const permissions = async (id, _role, requested) =>
    requested.filter(code => sessions.find(account => String(account.user.id) === String(id))?.grants.includes(code));
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  const proof = newAuthToken();
  if (process.env.CONTRACT_FINANCE_BROWSER_TEST === '1') {
    const database = () => db;
    app.get('/contract-finance-fixture', (_request, response) => response.json({ proof }));
    app.use('/api/v1', createSubscriptionRoutes(auth, permissions,
      createSubscriptionService(createSubscriptionRepository(database), createSubscriptionPurchaseService(database)),
      createFinancialReadService(database)));
  }
  app.use('/api/v1', createSubscriptionFinancialOperationsRoutes(auth, permissions, createSubscriptionFinancialOperations(() => db)));
  app.use('/api/v1', createSubscriptionDocumentRoutes(auth, permissions, createSubscriptionDocumentService({
    database: () => db, settings: { storageDirectory, maxBytes: 5000 },
  })));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const request = (route, { role, method = 'GET', json, bytes, csrf = true } = {}) => {
    const headers = { Origin: origin };
    const account = accounts[role];
    if (account) headers.Cookie = 'iam_session=' + account.token;
    if (account && method !== 'GET' && csrf) {
      const token = newAuthToken();
      headers.Cookie += '; iam_csrf=' + token;
      headers['X-CSRF-Token'] = token;
    }
    if (json) headers['Content-Type'] = 'application/json';
    if (bytes) {
      headers['Content-Type'] = 'text/csv';
      headers['X-Document-Filename'] = 'fixture-evidence.csv';
    }
    return fetch(baseUrl + '/api/v1' + route, { method, headers, body: json ? JSON.stringify(json) : bytes });
  };
  return Object.assign(request, { baseUrl, proof });
}

async function runContractBrowser(request, session, storageDirectory) {
  const frontend = path.resolve(__dirname, '../../frontend');
  const config = path.join(storageDirectory, 'playwright.cjs');
  const baseURL = 'http://127.0.0.1:5177';
  await writeFile(config, 'module.exports = ' + JSON.stringify({
    testDir: path.join(frontend, 'tests/directory-e2e'), outputDir: path.join(storageDirectory, 'browser-results'),
    timeout: 45000, workers: 1, reporter: 'list',
    use: { baseURL, browserName: 'chromium', channel: 'chrome', headless: true },
    webServer: {
      cwd: frontend, command: 'npm run dev -- --host 127.0.0.1 --port 5177 --strictPort', url: baseURL,
      env: { VITE_AUTH_MODE: 'api', VITE_API_BASE_URL: '/api/v1' }, timeout: 30000,
    },
  }) + ';');
  const { stdout } = await promisify(execFile)(process.execPath, [
    path.join(frontend, 'node_modules/@playwright/test/cli.js'), 'test', '--config', config,
    'subscription-contract.spec.js', '--global-timeout=75000',
  ], {
    cwd: frontend, timeout: 90000,
    env: {
      ...process.env, CONTRACT_FINANCE_BROWSER_API: request.baseUrl, CONTRACT_FINANCE_BROWSER_PROOF: request.proof,
      CONTRACT_FINANCE_BROWSER_SESSION: session, CONTRACT_FINANCE_BROWSER_ORIGIN: origin,
    },
  });
  console.log(stdout.trim());
}

async function item(response, status) {
  const payload = await response.json();
  assert.equal(response.status, status, JSON.stringify(payload));
  return payload.item;
}

test('isolated MySQL handles invoice payment, scoped evidence and pending immutable financial adjustments', {
  skip: process.env.CONTRACT_FINANCE_MYSQL_TEST !== '1',
  timeout: 120000,
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const { database: mainSchema, ...connection } = config.connection;
  const schema = 'contract_finance_fixture_' + randomBytes(6).toString('hex');
  assert.notEqual(schema, mainSchema);
  const owner = knex({ ...config, connection });
  const tempRoot = path.resolve(os.tmpdir());
  let db;
  let storageDirectory;
  let created = false;
  try {
    await owner.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    const [[{ selected }]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(selected, schema);
    await migrate(db);
    storageDirectory = await mkdtemp(path.join(tempRoot, 'contract-finance-'));
    const { accounts, first, second, termId, originalPeriod, unrelatedPeriod } = await seed(db);
    const request = await serve(t, db, storageDirectory, accounts);
    const invoicePath = '/subscriptions/' + first + '/invoices';
    const adjustmentPath = '/subscriptions/' + first + '/financial-adjustments';
    const manager = { role: 'it_manager' };
    const admin = { role: 'admin' };
    assert.equal((await request(invoicePath)).status, 401);
    assert.equal((await request(invoicePath, { role: 'business_user' })).status, 403);
    assert.equal((await request(adjustmentPath, { role: 'business_user' })).status, 403);
    const managerAdjustments = await (await request(adjustmentPath, manager)).json();
    assert.equal(managerAdjustments.actions.record, false);
    assert.match(managerAdjustments.recordingBlocker, /authorized administrator/u);
    assert.match(managerAdjustments.postingBlocker, /Finance must approve the correction policy and posting authority/u);
    const { vendor_id, product_id } = await db('subscriptions').where('id', first).first('vendor_id', 'product_id');
    const [draftId] = await db('subscriptions').insert({ vendor_id, product_id, subscription_name: 'Readiness draft', status: 'draft' });
    const draftInvoices = await (await request('/subscriptions/' + draftId + '/invoices', admin)).json();
    assert.deepEqual(draftInvoices.actions, { record: false, pay: false });
    assert.match(draftInvoices.recordingBlocker, /opening purchase and any required approval/u);
    const [unpricedId] = await db('subscriptions').insert({ vendor_id, product_id, subscription_name: 'Readiness unpriced', status: 'active' });
    const unpricedAdjustments = await (await request('/subscriptions/' + unpricedId + '/financial-adjustments', admin)).json();
    assert.deepEqual(unpricedAdjustments.actions, { record: false, post: false });
    assert.match(unpricedAdjustments.recordingBlocker, /verified purchase or revision/u);
    const invoiceWrite = { ...manager, method: 'POST', json: invoiceBody };
    assert.equal((await request(invoicePath, { ...invoiceWrite, csrf: false })).status, 403);
    const attempts = await Promise.all([request(invoicePath, invoiceWrite), request(invoicePath, invoiceWrite)]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [201, 409]);
    const recorded = await item(attempts.find(response => response.status === 201), 201);
    assert.equal(recorded.paymentStatus, 'unpaid');
    assert.match(recorded.createdAt, /^\d{4}-\d{2}-\d{2}T/u);
    assert.match(recorded.updatedAt, /^\d{4}-\d{2}-\d{2}T/u);
    const pay = { ...manager, method: 'PATCH', json: { paidOn: '2025-02-07', paymentReference: 'FIXTURE-TRANSFER' } };
    assert.equal((await request('/subscriptions/' + second + '/invoices/' + recorded.id + '/payment', pay)).status, 404);
    const paymentPath = invoicePath + '/' + recorded.id + '/payment';
    assert.equal((await item(await request(paymentPath, pay), 200)).paymentStatus, 'paid');
    await item(await request(paymentPath, pay), 200);
    assert.equal((await request(paymentPath, { ...pay, json: { ...pay.json, paidOn: '2025-02-08' } })).status, 409);

    const bytes = Buffer.from('Item,Amount\nFixture,10\n');
    const attach = (id, documentType, relatedRecordId, role = admin) =>
      request('/subscriptions/' + id + '/documents?documentType=' + documentType + '&relatedRecordId=' + relatedRecordId,
        { ...role, method: 'POST', bytes });
    const evidence = await item(await attach(first, 'invoice', recorded.id, manager), 201);
    assert.equal(evidence.documentType, 'invoice');
    assert.equal((await attach(second, 'invoice', recorded.id, manager)).status, 404);
    const [renewalId] = await db('subscription_renewals').insert({
      subscription_term_id: termId, renewal_status: 'pending', renewal_date: '2025-03-01',
    });
    assert.equal((await item(await attach(first, 'renewal', renewalId), 201)).documentType, 'renewal');
    assert.equal((await attach(second, 'renewal', renewalId)).status, 404);
    const document = await item(await attach(first, 'financial_adjustment', originalPeriod), 201);
    const unrelatedDocument = await item(await attach(second, 'financial_adjustment', unrelatedPeriod), 201);
    const input = { originalPeriodId: originalPeriod, documentId: document.id, effectiveDate: invoiceDate,
      reason: 'Fixture invoice evidence confirms the corrected quantity.', quantity: 3, unitPrice: '20.00' };
    const adjustment = { ...admin, method: 'POST', json: input };
    assert.equal((await request(adjustmentPath, { ...adjustment, role: 'it_manager' })).status, 403);
    assert.equal((await request(adjustmentPath, {
      ...adjustment, json: { ...input, documentId: [document.id] },
    })).status, 400);
    assert.equal((await request(adjustmentPath, { ...adjustment,
      json: { ...input, documentId: unrelatedDocument.id } })).status, 404);
    const untouched = await db('subscription_financial_history').where('id', originalPeriod).first();
    const saved = await item(await request(adjustmentPath, adjustment), 201);
    assert.equal(saved.status, 'pending_policy');
    assert.equal(saved.originalValues.totalAmount, '38.50');
    assert.equal(saved.originalValues.exchangeRate, '82.250000000000');
    assert.equal(saved.correctedValues.exchangeRate, saved.originalValues.exchangeRate);
    assert.equal(saved.correctedValues.monthlyEquivalent, '55.00');
    assert.equal(saved.correctedValues.totalAmount, '60.50');
    assert.equal(String(saved.createdBy), String(accounts.admin.user.id));
    assert.equal(saved.createdByName, 'Fixture admin');
    assert.equal(saved.documentFilename, document.originalFilename);
    assert.match(saved.originalPeriodFrom, /^\d{4}-\d{2}-\d{2}$/u);
    const listed = await request(adjustmentPath, admin);
    assert.equal(listed.status, 200);
    const listedItem = (await listed.json()).items.find(row => row.id === saved.id);
    assert.equal(listedItem.createdByName, 'Fixture admin');
    assert.equal(listedItem.documentFilename, document.originalFilename);
    const managerHistory = await request(adjustmentPath, manager);
    assert.equal(managerHistory.status, 200);
    const managerEvidenceList = await managerHistory.json();
    assert.equal(managerEvidenceList.actions.record, false);
    assert.equal(managerEvidenceList.items[0].id, saved.id);
    const audit = await db('audit_logs').where({ action: 'financial_adjustment_created', record_id: saved.id }).first('new_values');
    const auditValues = typeof audit.new_values === 'string' ? JSON.parse(audit.new_values) : audit.new_values;
    assert.equal(auditValues.createdByName, undefined);
    assert.equal((await item(await request(adjustmentPath, adjustment), 201)).id, saved.id);
    const service = createSubscriptionFinancialOperations(() => db);
    await assert.rejects(() => service.recordAdjustment(String(first), { ...input, quantity: 4 }, { id: 4000000000 }),
      { code: 'ER_NO_REFERENCED_ROW_2' });
    const failingReason = 'Fixture rollback after rejected audit event.';
    await db.raw(`
      CREATE TRIGGER trg_fixture_reject_adjustment_audit BEFORE INSERT ON audit_logs FOR EACH ROW
      BEGIN
        IF NEW.action = 'financial_adjustment_created' AND NEW.remarks = 'Fixture rollback after rejected audit event.' THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Fixture audit write rejected';
        END IF;
      END
    `);
    await assert.rejects(() => service.recordAdjustment(String(first), { ...input, quantity: 4, reason: failingReason },
      accounts.admin.user), { code: 'ER_SIGNAL_EXCEPTION' });
    assert.equal((await db('subscription_financial_adjustments')).length, 1);
    await assert.rejects(() => db('subscription_financial_adjustments').where('id', saved.id).update({ reason: 'Change evidence' }),
      { code: 'ER_SIGNAL_EXCEPTION' });
    assert.deepEqual(await db('subscription_financial_history').where('id', originalPeriod).first(), untouched);
    assert.equal((await db('subscription_cost_allocations')).length, 0);
    const adjustments = await (await request(adjustmentPath, admin)).json();
    assert.deepEqual(adjustments.actions, { record: true, post: false });
    const logs = await db('audit_logs').whereIn('action', ['invoice_recorded', 'invoice_paid', 'financial_adjustment_created'])
      .select('action', 'new_values');
    assert.deepEqual(logs.map(row => row.action).sort(), ['financial_adjustment_created', 'invoice_paid', 'invoice_recorded']);
    assert.ok(!JSON.stringify(logs).includes('FIXTURE-TRANSFER'));
    if (process.env.CONTRACT_FINANCE_BROWSER_TEST === '1') {
      await runContractBrowser(request, accounts.admin.token, storageDirectory);
      const draft = await db('subscriptions').where('subscription_name', 'Browser financial draft').first();
      assert.equal(draft.status, 'draft');
      const term = await db('subscription_terms').where('subscription_id', draft.id).first();
      assert.equal(term.plan_name, 'Browser Standard');
      assert.equal(term.billing_cycle, 'monthly');
      const contract = await db('subscription_documents').where({
        subscription_id: draft.id, document_type: 'contract', original_filename: 'Browser contract.csv',
      });
      assert.equal(contract.length, 1);
      const supportingFile = await db('subscription_documents').where({
        subscription_id: first, document_type: 'financial_adjustment', original_filename: 'Browser rate evidence.csv',
      }).first();
      assert.equal(supportingFile.financial_history_id, originalPeriod);
      const browserAdjustment = await db('subscription_financial_adjustments').where({
        subscription_id: first, document_id: supportingFile.id,
      }).first();
      assert.equal(browserAdjustment.status, 'pending_policy');
      const corrected = typeof browserAdjustment.corrected_values === 'string'
        ? JSON.parse(browserAdjustment.corrected_values) : browserAdjustment.corrected_values;
      assert.equal(corrected.totalAmount, '47.30');
      assert.deepEqual(await db('subscription_financial_history').where('id', originalPeriod).first(), untouched);
      assert.equal((await db('subscription_cost_allocation_months')).length, 0);
      assert.equal((await db('subscription_cost_allocations')).length, 0);
    }
  } finally {
    if (db) await db.destroy();
    if (created) await owner.raw('DROP DATABASE ??', [schema]);
    await owner.destroy();
    if (storageDirectory) {
      assert.equal(path.dirname(path.resolve(storageDirectory)), tempRoot);
      await rm(storageDirectory, { recursive: true, force: true });
    }
  }
});
