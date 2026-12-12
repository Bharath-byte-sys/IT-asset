'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readdirSync } = require('node:fs');
const { mkdtemp, readdir, rmdir, unlink } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { detectFinancialDataClass } = require('../src/modules/finance/financial-data-class.js');
const { prepareSubscriptionSubmission, activateSubmittedSubscription, markSubscriptionPending,
  returnSubmittedSubscription } = require('../src/modules/approvals/approval-subscription.service.js');
const { createSubscriptionRepository } = require('../src/modules/subscriptions/subscription.repository.js');
const { createSubscriptionService } = require('../src/modules/subscriptions/subscription.service.js');
const { createSubscriptionPurchaseService } = require('../src/modules/subscriptions/subscription-purchase.service.js');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service.js');
const { createRenewalService } = require('../src/modules/renewals/renewal.service.js');
const { createSubscriptionDocumentService } = require('../src/modules/subscription-documents/subscription-document.service.js');
const { createSubscriptionFinancialOperations } = require('../src/modules/subscriptions/subscription-financial-operations.service.js');

async function migrateSubscriptionFixture(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      // Subscription mutations now write the centralized audit log, so this
      // integration fixture must represent the current application schema.
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

test('isolated MySQL protects staged purchases and separately activates verified domains after approval', {
  skip: process.env.APPROVAL_SUBSCRIPTION_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for approval fixtures.');
  const { database: _main, ...connection } = config.connection;
  const schema = 'approval_subscription_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    const [[database]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(database.selected, schema);
    await migrateSubscriptionFixture(db);
    assert.equal(await detectFinancialDataClass(db), true);

    const [ownerId] = await db('employees').insert({ employee_code: 'APPROVAL-OWNER', full_name: 'Approval Fixture Owner',
      work_email: 'approval-owner@example.invalid' });
    const [operatorEmployee] = await db('employees').insert({ employee_code: 'APPROVAL-OPERATOR',
      full_name: 'Approval Fixture Admin', work_email: 'approval-admin@example.invalid' });
    const [managerRole] = await db('roles').insert({ code: 'it_manager', name: 'IT Manager Fixture' });
    const [adminRole] = await db('roles').insert({ code: 'admin', name: 'Admin Fixture' });
    const [viewPermissionId] = await db('permissions').insert({ code: 'subscriptions.view' });
    await db('role_permissions').insert({ role_id: managerRole, permission_id: viewPermissionId });
    const [manager] = await db('users').insert({ employee_id: ownerId, role_id: managerRole, status: 'active', password_hash: 'fixture-disabled' });
    const [approver] = await db('users').insert({ employee_id: operatorEmployee, role_id: adminRole, status: 'active', password_hash: 'fixture-disabled' });

    const [buhId] = await db('buh_master').insert({ buh_code: 'APPROVAL-FIXTURE-BUH' });
    const [divisionId] = await db('divisions').insert({ division_name: 'Approval Division', buh_id: buhId });
    const [departmentId] = await db('departments').insert({ department_name: 'Approval Department', division_id: divisionId });
    await db('employees').where({ id: ownerId }).update({ department_id: departmentId });
    const [vendorId] = await db('vendors').insert({ vendor_name: 'Approval Fixture Vendor' });
    const [categoryId] = await db('product_categories').insert({ category_name: 'Approval Fixture Software' });
    const [productId] = await db('products').insert({ vendor_id: vendorId, category_id: categoryId, product_name: 'Approval Product' });
    const [licenseTypeId] = await db('license_types').insert({ code: 'APPROVAL-TYPE',
      name: 'Approval Fixture License', is_exclusive: false });
    const [[dates]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today, " +
      "DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 3 MONTH), '%Y-%m-%d') AS renewalDate");
    const repository = createSubscriptionRepository(() => db);
    const subscriptions = createSubscriptionService(repository);
    const purchase = createSubscriptionPurchaseService(() => db);
    const txOptions = { isolationLevel: 'read committed' };
    const options = { userId: manager, nonDomainOnly: true };

    async function draft(name) {
      const fields = { subscriptionName: name, vendorId, productId, billingCycle: 'quarterly', scopeType: 'department',
        scopeId: departmentId, ownerEmployeeId: ownerId, responsibleManagerUserId: manager,
        startDate: dates.today, billingStartDate: dates.today, maximumAllowedUsers: 4, purchaseOrderNumber: 'APPROVED-PO' };
      const made = await subscriptions.createDraft(fields, options);
      const saved = await subscriptions.get(made.id, options);
      return { id: made.id, fields, payload: {
        revision: saved.revision, planName: 'Approval Fixture Plan', licenseTypeId, purchasedQuantity: 3,
        currency: 'USD', billingCycle: 'quarterly', effectiveFrom: dates.today, renewalDate: dates.renewalDate,
        unitPrice: '10.01', discountAmount: '0.01', taxPercentage: '18', verified: true, reason: 'Original purchase evidence',
      } };
    }

    async function stage(tx, saved) {
      const prepared = await prepareSubscriptionSubmission(tx, saved.id, saved.payload, manager);
      const request = { ...prepared, id: 17, subscriptionId: saved.id, renewalId: null, requesterId: manager, status: 'pending' };
      await markSubscriptionPending(tx, request);
      return request;
    }

    const first = await draft('Approval test draft');
    const concurrent = await Promise.allSettled([
      db.transaction(tx => stage(tx, first), txOptions),
      db.transaction(tx => stage(tx, first), txOptions),
    ]);
    const [pending] = concurrent.filter(item => item.status === 'fulfilled');
    const denied = concurrent.filter(item => item.status === 'rejected');
    assert.equal(denied.length, 1, denied.map(({ reason }) => reason.message).join(" | "));
    assert.equal(denied[0].reason.code, 'LICENSE_PURCHASE_CONFLICT');
    const request = JSON.parse(JSON.stringify(pending.value));
    const snapshot = request.snapshot;
    assert.equal(snapshot.departmentName, 'Approval Department');
    assert.equal(snapshot.buhId, buhId);
    assert.equal(snapshot.ownerName, 'Approval Fixture Owner');
    assert.equal(snapshot.responsibleManagerName, snapshot.ownerName);
    assert.equal(request.requestedAmount, '35.42');
    assert.equal(snapshot.monthlyEquivalent, '10.01');
    assert.equal(snapshot.purchaseOrderNumber, 'APPROVED-PO');
    assert.equal(snapshot.maximumAllowedUsers, 4);
    assert.equal((await db('subscriptions').where('id', first.id).first('status')).status, 'pending_approval');
    assert.equal(await db('subscription_financial_history').first('id'), undefined);
    assert.equal(await db('subscription_license_pools').first('id'), undefined);
    await assert.rejects(subscriptions.updateDraft(first.id, first.fields, options), { code: 'SUBSCRIPTION_NOT_DRAFT' });
    await assert.rejects(purchase.activate(first.id, first.payload, approver), { code: 'LICENSE_PURCHASE_CONFLICT' });

    const activated = await db.transaction(tx => activateSubmittedSubscription(tx, request, approver), txOptions);
    assert.equal(activated.status, 'active');
    assert.equal(activated.purchasedQuantity, 3);
    assert.equal((await db('subscription_financial_history').where('id', activated.financialPeriodId).first('total_amount')).total_amount, '35.42');
    assert.deepEqual(await db('subscription_license_pools').where('id', activated.poolId).first('purchased_quantity', 'status'),
      { purchased_quantity: 3, status: 'active' });
    assert.equal(await db('subscription_cost_allocations').first('id'), undefined);
    await assert.rejects(db.transaction(tx => activateSubmittedSubscription(tx, request, approver), txOptions),
      { code: 'LICENSE_PURCHASE_CONFLICT' });

    const returned = await draft('Returned approval test draft');
    const returningRequest = await db.transaction(tx => stage(tx, returned), txOptions);
    // An out-of-workflow saved contract edit must not become part of the submitted evidence.
    await db('subscription_terms').where('subscription_id', returned.id).update({ purchase_order_number: 'Amended out of workflow' });
    await assert.rejects(db.transaction(tx => activateSubmittedSubscription(tx, returningRequest, approver), txOptions),
      { code: 'SUBSCRIPTION_APPROVAL_CONFLICT' });
    await db.transaction(tx => returnSubmittedSubscription(tx, returningRequest), txOptions);
    assert.equal((await db('subscriptions').where('id', returned.id).first('status')).status, 'draft');

    const bypass = await draft('Policy-exempt approval test draft');
    const applyExemption = async tx => {
      const prepared = await prepareSubscriptionSubmission(tx, bypass.id, bypass.payload, manager);
      return activateSubmittedSubscription(tx, { ...prepared, id: null, subscriptionId: bypass.id, renewalId: null }, manager);
    };
    await assert.rejects(db.transaction(async tx => {
      await applyExemption(tx);
      throw new Error('Fixture failure late in the transaction');
    }, txOptions), /Fixture failure late/u);
    assert.equal((await db('subscriptions').where('id', bypass.id).first('status')).status, 'draft');
    assert.equal(await db('subscription_license_pools').where('subscription_id', bypass.id).first('id'), undefined);
    const exempted = await db.transaction(applyExemption, txOptions);
    assert.equal(exempted.status, 'active');
    assert.equal((await db('subscription_financial_history').where('id', exempted.financialPeriodId).first('changed_by')).changed_by, manager);

    const [domainCategory] = await db('product_categories').insert({ category_name: 'Domain Registration' });
    const [domainProduct] = await db('products').insert({ vendor_id: vendorId, category_id: domainCategory,
      product_name: 'Domain registration' });
    const domainOptions = { userId: manager, domainOnly: true, includeInternalNotes: true };
    const name = 'approval-fixture.example.test';
    const { id: domainId } = await subscriptions.createDraft({ subscriptionName: name, vendorId, productId: domainProduct },
      domainOptions);
    const refreshedDomain = () => subscriptions.get(domainId, domainOptions);
    const incomplete = await refreshedDomain();
    const [[{ expiry }]] = await db.raw("SELECT DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL 10 DAY), '%Y-%m-%d') AS expiry");
    const purchaseDraft = { pricingModel: 'fixed', fixedPrice: '120.00', currency: 'USD', verified: false };
    const fields = {
      subscriptionName: name, vendorId, productId: domainProduct, billingCycle: 'quarterly', scopeType: 'department',
      scopeId: departmentId, ownerEmployeeId: ownerId, responsibleManagerUserId: manager, purchaseDraft,
      startDate: dates.today, billingStartDate: dates.today, endDate: expiry, renewalDate: expiry, autoRenewal: true,
    };
    await subscriptions.updateDraft(domainId, { ...fields, revision: incomplete.revision }, domainOptions);
    const saved = await refreshedDomain();
    assert.equal(saved.status, 'draft');
    assert.equal(saved.purchaseDraft.fixedPrice, '120.00');
    assert.equal(saved.purchaseDraft.verified, false);

    const domainManager = { id: manager, role: 'it_manager' };
    const domainApprover = { id: approver, role: 'admin' };
    for (const [roleId, code] of [
      [managerRole, 'requests.submit'], [managerRole, 'subscriptions.update'],
      [adminRole, 'requests.monitor'], [adminRole, 'dashboard.admin.view'],
      [adminRole, 'settings.manage'], [adminRole, 'licenses.view'],
    ]) {
      const permission = await db('permissions').where({ code }).first('id');
      const permissionId = permission?.id ?? (await db('permissions').insert({ code }))[0];
      await db('role_permissions').insert({ role_id: roleId, permission_id: permissionId });
    }
    await db('users').whereIn('id', [manager, approver]).update({ password_change_required: false });
    const approvals = createApprovalsService({ database: () => db });
    await approvals.saveSettings(domainApprover, { mode: 'always_required', thresholdAmount: null, currency: null,
      approverUserIds: [approver], expectedRevision: null });
    const domainPurchase = {
      revision: saved.revision, currency: 'USD', billingCycle: 'quarterly', effectiveFrom: dates.today, renewalDate: expiry,
      pricingModel: 'fixed', fixedPrice: '120.00', verified: true, reason: 'Reviewed registrar invoice',
    };
    const submit = body => approvals.submitSubscription(domainManager, domainId, body);
    const financial = createSubscriptionFinancialOperations(() => db);
    const invoiceAccess = await financial.listInvoices(domainId, true);
    assert.equal(invoiceAccess.actions.record, true);
    assert.equal(invoiceAccess.actions.pay, false);

    const storageDirectory = await mkdtemp(path.join(tmpdir(), 'domain-invoice-fixture-'));
    t.after(async () => {
      for (const file of await readdir(storageDirectory)) await unlink(path.join(storageDirectory, file));
      await rmdir(storageDirectory);
    });
    const documents = createSubscriptionDocumentService({ database: () => db, settings: { storageDirectory, maxBytes: 5000 } });
    async function attach(invoice) {
      return documents.upload(domainId, { documentType: 'invoice', relatedRecordId: String(invoice.id) }, {
        bytes: Buffer.from('Invoice,Amount,Currency\r\n' + invoice.invoiceNumber + ',' + invoice.amount + ',USD\r\n'),
        mimeType: 'text/csv', encodedFilename: 'Registrar-invoice.csv',
      }, { actorUserId: manager, canUpload: true });
    }
    await assert.rejects(submit({ ...domainPurchase, verified: false }), { code: 'INVALID_LICENSE_PURCHASE' });
    const sampleTables = ['sub_invoices', 'sub_documents'];
    await db('app_settings').insert(sampleTables.map(table => ({
      setting_key: 'phase1_sample_cleanup_' + table, setting_value: JSON.stringify({ table }),
      updated_by: approver, updated_at: db.fn.now(3), revision: 1,
    })));
    const [sampleInvoiceId] = await db('subscription_invoices').insert({
      subscription_id: domainId, invoice_number: 'SAMPLE-REGISTRAR', invoice_date: dates.today,
      currency: 'USD', invoice_amount: '120.00', data_class: 'sample',
    });
    await db('subscription_documents').insert({
      subscription_id: domainId, document_type: 'invoice', invoice_id: sampleInvoiceId, data_class: 'sample',
      original_filename: 'sample-invoice.csv', storage_key: randomUUID(), mime_type: 'text/csv',
      file_size_bytes: 123, sha256: 'a'.repeat(64), uploaded_by: manager,
    });
    await assert.rejects(submit(domainPurchase), /invoice/iu, 'Matching SAMPLE evidence cannot qualify.');
    const incorrectInvoice = await financial.recordInvoice(domainId, {
      invoiceNumber: 'REGISTRAR-OLD', invoiceDate: dates.today, currency: 'USD', amount: '119.99',
    }, domainManager);
    await attach(incorrectInvoice);
    await assert.rejects(submit(domainPurchase), /invoice/iu, 'An attachment for the wrong amount cannot qualify.');
    const invoice = await financial.recordInvoice(domainId, {
      invoiceNumber: 'REGISTRAR-VERIFIED', invoiceDate: dates.today, currency: 'USD', amount: '120.00',
    }, domainManager);
    await assert.rejects(submit(domainPurchase), /invoice/iu, 'The matching invoice still needs an attachment.');
    await attach(invoice);
    await assert.rejects(financial.markPaid(domainId, invoice.id, {
      paidOn: dates.today, paymentReference: 'DRAFT-PAYMENT',
    }, domainManager), { code: 'SUBSCRIPTION_FINANCE_NOT_WRITABLE' });
    await assert.rejects(purchase.activate(domainId, domainPurchase, approver), /approval/iu);

    const submitted = await submit(domainPurchase);
    assert.equal(submitted.subscriptionStatus, 'pending_approval');
    const pendingDomain = await refreshedDomain();
    await assert.rejects(purchase.activate(domainId, { revision: pendingDomain.revision }, approver), /approval/iu);
    assert.throws(() => approvals.decide(domainManager, submitted.item.id, 'approve', {}), { status: 403 });
    const approved = await approvals.decide(domainApprover, submitted.item.id, 'approve', {});
    assert.equal(approved.item.status, 'approved');
    const approvedDomain = await refreshedDomain();
    assert.equal(approvedDomain.status, 'pending_approval');
    const activatedDomain = await purchase.activate(domainId, { revision: approvedDomain.revision }, approver);
    assert.equal(activatedDomain.status, 'active');
    assert.ok(activatedDomain.financialPeriodId);
    assert.equal(activatedDomain.poolId, null);
    await assert.rejects(purchase.activate(domainId, { revision: approvedDomain.revision }, approver), { status: 409 });

    const domainActive = await refreshedDomain();
    assert.equal(domainActive.status, 'active');
    assert.equal(domainActive.renewalDate, expiry);
    assert.equal(domainActive.verifiedDomainPurchase?.amount, '120.00');
    assert.equal(await db('subscription_license_pools').where('subscription_id', domainId).first('id'), undefined);
    assert.deepEqual(await db('subscription_financial_history').join('subscription_terms', 'subscription_terms.id',
      'subscription_financial_history.subscription_term_id').where('subscription_terms.subscription_id', domainId)
      .select('subscription_financial_history.id', 'subscription_financial_history.total_amount'),
    [{ id: activatedDomain.financialPeriodId, total_amount: '120.00' }]);
    const activeInvoices = await financial.listInvoices(domainId, true);
    assert.equal(activeInvoices.items.find(row => row.id === invoice.id)?.paymentStatus, 'unpaid');
    assert.equal((await financial.listAdjustments(domainId, true)).actions.post, false);

    const renewals = createRenewalService({ database: () => db });
    const calendar = await renewals.list({ q: name, days: '15', autoRenewal: 'true' }, domainApprover);
    assert.deepEqual(calendar.items.map(row => [row.subscriptionId, row.renewalDate, row.renewalStatus]),
      [[domainId, expiry, 'upcoming']]);
    assert.equal((await renewals.list({ q: name, days: '7' }, domainApprover)).items.length, 0);
  } finally {
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
