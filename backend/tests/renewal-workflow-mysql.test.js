'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { allocate, revoke } = require('../src/modules/licenses/license-allocation-mutations.js');
const { createRenewalService } = require('../src/modules/renewals/renewal.service.js');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service.js');
const { createSubscriptionLifecycleService } = require('../src/modules/subscription-lifecycle/subscription-lifecycle.service.js');
const { draftRevision, packDraftNotes } = require('../src/modules/subscriptions/subscription-draft.validation.js');
const { createSubscriptionPurchaseService } = require('../src/modules/subscriptions/subscription-purchase.service.js');
const { subscriptionRevisionFields } = require('../src/modules/subscriptions/subscription.repository.js');
const migration = require('../database/migrations/20261127090001_expand_subscription_renewal_workflow.cjs');

const prior = '2026-11-01';
const today = '2026-11-27';

test('invalid renewal filters and amounts are rejected before acquiring a database connection', async () => {
  const service = createRenewalService({ database() { assert.fail('Must not acquire a database connection.'); } });
  await assert.rejects(service.list({ days: '25' }), { code: 'INVALID_RENEWAL_INPUT' });
  await assert.rejects(service.list({ from: '2026-11-30', to: today }), { code: 'INVALID_RENEWAL_INPUT' });
  await assert.rejects(service.list({ pageSize: '101' }), { code: 'INVALID_RENEWAL_INPUT' });
  await assert.rejects(service.review(1, { revision: 'a'.repeat(64), expectedSeats: 3,
    expectedRenewalCost: '1.500', renewalCurrency: 'USD' }, 1), { code: 'INVALID_RENEWAL_INPUT' });
  await assert.rejects(service.complete(1, { verified: false }, 1), { code: 'INVALID_RENEWAL_INPUT' });
});

async function setClock(db, day) {
  await db.raw('SET timestamp = ?', [Date.parse(day + 'T13:00:00.000Z') / 1000]);
  const [[{ actual }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS actual");
  assert.equal(actual, day);
}

async function migrateFixture(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  const migrationSource = {
    getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
    getMigrationName: file => file,
    // The staging retirement migration is deliberately restricted to the named main schema.
    getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
      ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
  };
  await db.migrate.latest({ migrationSource });
}

test('isolated renewal workflows preserve previous finance, protect occupied capacity and reject duplicates', {
  skip: process.env.RENEWAL_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: _schema, ...connection } = config.connection;
  const schema = 'renewal_workflow_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  let db;
  let created = false;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    db = knex({ ...config, connection: { ...connection, database: schema } });
    const [[{ selected }]] = await db.raw('SELECT DATABASE() AS selected');
    assert.equal(selected, schema);
    await migrateFixture(db);
    await db.transaction(async trx => {
      try {
        await setClock(trx, prior);
        const [owner] = await trx('employees').insert({ employee_code: 'RENEWAL-OWNER',
          full_name: 'Renewal Fixture Manager', work_email: 'renewal-fixture-manager@example.invalid' });
        const [adminEmployee] = await trx('employees').insert({ employee_code: 'RENEWAL-ADMIN',
          full_name: 'Renewal Fixture Admin', work_email: 'renewal-fixture-admin@example.invalid' });
        const [managerRole] = await trx('roles').insert({ code: 'it_manager', name: 'IT Manager' });
        const [adminRole] = await trx('roles').insert({ code: 'admin', name: 'IT Admin' });
        for (const [roleId, codes] of [
          [managerRole, ['requests.submit', 'subscriptions.update', 'subscriptions.view']],
          [adminRole, ['settings.manage', 'requests.monitor']],
        ]) {
          for (const code of codes) {
            const [permissionId] = await trx('permissions').insert({ code });
            await trx('role_permissions').insert({ role_id: roleId, permission_id: permissionId });
          }
        }
        const [actor] = await trx('users').insert({ employee_id: owner, role_id: managerRole, password_hash: 'fixture-manager',
          status: 'active', password_change_required: false });
        const [approver] = await trx('users').insert({ employee_id: adminEmployee, role_id: adminRole, password_hash: 'fixture-admin',
          status: 'active', password_change_required: false });
        const requester = { id: actor, role: 'it_manager' };
        const adminUser = { id: approver, role: 'admin' };
        const [vendor] = await trx('vendors').insert({ vendor_name: 'Renewal Fixture Vendor' });
        const [category] = await trx('product_categories').insert({ category_name: 'Renewal Fixture Software' });
        const [product] = await trx('products').insert({ vendor_id: vendor, category_id: category, product_name: 'Renewal Fixture Product' });
        const [licenseTypeId] = await trx('license_types').insert({ code: 'RENEWAL-FIXTURE', name: 'Renewal Fixture Seats', is_exclusive: false });
        const approvals = createApprovalsService({ database: () => trx });
        await approvals.saveSettings(adminUser, {
          mode: 'disabled', thresholdAmount: null, currency: null, approverUserIds: [approver], expectedRevision: null,
        });
        const purchase = createSubscriptionPurchaseService(() => trx);
        async function open(name, renewalDate, extra = {}) {
          const [id] = await trx('subscriptions').insert({
            subscription_name: name, vendor_id: vendor, product_id: product, owner_employee_id: owner,
            responsible_it_manager_user_id: actor, internal_notes: packDraftNotes({ scopeType: 'organization', sourceCost: null }),
          });
          await trx('subscription_terms').insert({ subscription_id: id, billing_cycle: 'monthly',
            start_date: prior, billing_start_date: prior });
          const saved = await trx('subscriptions as s').where('s.id', id).first(...subscriptionRevisionFields);
          const created = await purchase.activate(id, {
            revision: draftRevision({ ...saved, billingCycle: 'monthly' }), planName: 'Original contract', licenseTypeId,
            purchasedQuantity: 6, currency: 'USD', billingCycle: 'monthly', effectiveFrom: prior, renewalDate,
            unitPrice: '10.00', reason: 'Hypothetical source record', verified: true,
          }, approver);
          if (Object.keys(extra).length) await trx('subscription_terms').where('id', created.termId).update(extra);
          return created;
        }
        const main = await open('Today Fixture', today);
        const rejecting = await open('Seven-day Fixture', '2026-12-03');
        const fifteen = await open('Fifteen-day Fixture', '2026-12-11');
        const automatic = await open('Thirty-day Fixture', '2026-12-26', { auto_renewal: true, renewal_notice_days: 30 });
        const sixty = await open('Sixty-day Fixture', '2027-01-25');
        const expired = await open('Expired Fixture', '2026-11-26', { end_date: '2026-11-26' });
        await setClock(trx, today);

        const operator = createRenewalService({ database: () => trx });
        const calendar = await operator.list();
        assert.equal(calendar.asOf, today);
        assert.deepEqual(calendar.summary, {
          dueWithin7: 2, dueWithin15: 3, dueWithin30: 4, dueWithin60: 5, expired: 1, autoRenewal: 1, expectedByCurrency: [],
        });
        assert.deepEqual((await operator.list({ days: '7' })).items.map(item => item.termId), [main.termId, rejecting.termId]);
        const auto = (await operator.list({ autoRenewal: 'true' })).items;
        assert.deepEqual(auto.map(item => item.termId), [automatic.termId]);
        assert.equal(auto[0].reminderDue, true);
        assert.equal(auto[0].renewalOwnerName, 'Renewal Fixture Manager');
        assert.deepEqual((await operator.list({ renewalStatus: 'expired' })).items.map(item => item.termId), [expired.termId]);
        assert.deepEqual((await operator.list({ from: '2027-01-01', to: '2027-02-01', vendorId: String(vendor) }))
          .items.map(item => item.termId), [sixty.termId]);

        const original = await operator.detail(main.termId);
        const reviewed = await operator.review(main.termId, {
          revision: original.revision, expectedRenewalCost: '51.84', renewalCurrency: 'usd', expectedSeats: 4,
          remarks: 'Hypothetical supplier quote received',
        }, actor);
        assert.equal(reviewed.renewalStatus, 'review_required');
        assert.equal(reviewed.expectedSeats, 4);
        await assert.rejects(operator.review(main.termId, {
          revision: original.revision, expectedRenewalCost: '51.84', renewalCurrency: 'USD', expectedSeats: 4,
        }, actor), { code: 'RENEWAL_CONFLICT' });
        await assert.rejects(operator.decide(main.termId, {
          revision: reviewed.revision, decision: 'renewal_approved', reason: 'Unauthorized attempt',
        }, approver, adminUser), { code: 'RENEWAL_APPROVAL_REQUIRED' });
        assert.equal((await operator.detail(main.termId)).renewalStatus, 'review_required');
        const rollback = new Error('Fixture rollback');
        await assert.rejects(trx.transaction(async branch => {
          await branch('app_settings').where({ setting_key: 'purchase_approval' }).delete();
          const unconfigured = createRenewalService({ database: () => branch });
          await assert.rejects(unconfigured.submit(main.termId, { revision: reviewed.revision }, actor),
            error => error.status === 409 && /configur/i.test(error.message));
          assert.equal(Number((await branch('approval_requests').count('* as total').first()).total), 0);
          throw rollback;
        }), error => error === rollback);
        const queued = await operator.submit(main.termId, { revision: reviewed.revision }, actor);
        assert.equal(queued.item.approvalRequestStatus, 'pending');
        assert.equal(queued.item.canReview, false);
        assert.equal(queued.item.canSubmit, false);
        assert.equal(queued.item.canCancel, false);
        assert.equal(queued.item.canComplete, false);
        assert.equal((await operator.detail(main.termId, requester)).approvalRequestId, queued.approvalRequestId);
        const otherManagerView = await operator.detail(main.termId, { id: approver, role: 'it_manager' });
        assert.equal(otherManagerView.approvalRequestId, null);
        assert.equal(otherManagerView.approvalRequestStatus, 'pending');
        assert.equal(otherManagerView.canReview, false);
        await assert.rejects(operator.submit(main.termId, { revision: reviewed.revision }, actor),
          { code: 'RENEWAL_APPROVAL_PENDING' });
        await assert.rejects(operator.review(main.termId, {
          revision: reviewed.revision, expectedRenewalCost: '50.00', renewalCurrency: 'USD', expectedSeats: 4,
        }, actor), { code: 'RENEWAL_APPROVAL_PENDING' });
        await assert.rejects(operator.decide(main.termId, {
          revision: reviewed.revision, decision: 'cancelled', reason: 'Try cancel through legacy route',
        }, approver, adminUser), { code: 'RENEWAL_APPROVAL_PENDING' });
        await assert.rejects(operator.decide(main.termId, {
          revision: reviewed.revision, decision: 'cancelled', reason: 'Manager cannot cancel',
        }, actor, requester), { code: 'FORBIDDEN' });
        assert.throws(() => approvals.decide(requester, queued.approvalRequestId, 'approve', { remarks: null }),
          error => error.status === 403);

        const second = await operator.detail(rejecting.termId);
        const pending = await operator.review(rejecting.termId, {
          revision: second.revision, expectedRenewalCost: '75', renewalCurrency: 'USD', expectedSeats: 6,
        }, actor);
        const rejectingRequest = await operator.submit(rejecting.termId, { revision: pending.revision }, actor);
        await approvals.decide(adminUser, rejectingRequest.approvalRequestId, 'reject', { remarks: 'Hypothetical quote rejected' });
        const rejected = await operator.detail(rejecting.termId);
        assert.equal(rejected.renewalStatus, 'renewal_rejected');
        assert.equal(rejected.successorTermId, null);
        assert.equal(rejected.approvalRequestStatus, 'rejected');
        assert.equal(rejected.approvalReference, 'approval-request:' + rejectingRequest.approvalRequestId);
        assert.equal((await trx('subscriptions').where('id', rejecting.subscriptionId).first('status')).status, 'active');
        await assert.rejects(trx('subscription_renewals').where('id', rejected.renewalId).update({ remarks: 'Changed later' }),
          /Saved renewal workflow history is immutable/u);
        await assert.rejects(trx('subscription_renewals').where('id', rejected.renewalId).delete(),
          /Saved renewal workflows cannot be deleted/u);

        const extra = await operator.detail(fifteen.termId);
        const extraQuote = await operator.review(fifteen.termId, {
          revision: extra.revision, expectedRenewalCost: '42', renewalCurrency: 'EUR', expectedSeats: 6,
        }, actor);
        const correction = await operator.submit(fifteen.termId, { revision: extraQuote.revision }, actor);
        await approvals.decide(adminUser, correction.approvalRequestId, 'return', { remarks: 'Please confirm the revised quote' });
        const returned = await operator.detail(fifteen.termId);
        assert.equal(returned.renewalStatus, 'review_required');
        assert.equal(returned.approvalRequestStatus, 'returned');
        assert.equal(returned.canReview, true);
        const revised = await operator.review(fifteen.termId, {
          revision: returned.revision, expectedRenewalCost: '42', renewalCurrency: 'EUR', expectedSeats: 6,
          remarks: 'Confirmed the revised quote',
        }, actor);
        const resubmitted = await operator.submit(fifteen.termId, { revision: revised.revision }, actor);
        assert.notEqual(resubmitted.approvalRequestId, correction.approvalRequestId);
        await approvals.decide(requester, resubmitted.approvalRequestId, 'withdraw', { remarks: null });
        const withdrawn = await operator.detail(fifteen.termId);
        assert.equal(withdrawn.approvalRequestStatus, 'withdrawn');
        assert.equal(withdrawn.renewalStatus, 'review_required');
        assert.equal((await trx('subscriptions').where('id', fifteen.subscriptionId).first('status')).status, 'active');
        assert.deepEqual((await operator.list()).summary.expectedByCurrency, [
          { currency: 'EUR', amount: '42.00' }, { currency: 'USD', amount: '51.84' },
        ]);

        assert.deepEqual((await operator.list({ days: '7' })).summary.expectedByCurrency, [{ currency: 'USD', amount: '51.84' }]);

        const rollbackStaleProbe = new Error('Restore submitted subscription identity after stale check');
        await assert.rejects(trx.transaction(async branch => {
          await branch('subscriptions').where('id', main.subscriptionId).update({ subscription_name: 'Changed outside approval' });
          const staleApproval = createApprovalsService({ database: () => branch });
          await assert.rejects(staleApproval.decide(adminUser, queued.approvalRequestId, 'approve', { remarks: null }),
            { code: 'RENEWAL_QUOTE_MISMATCH' });
          assert.equal((await branch('approval_requests').where('id', queued.approvalRequestId).first('status')).status, 'pending');
          const saved = await branch('subscription_renewals').where('id', queued.item.renewalId).first('renewal_status');
          assert.equal(saved.renewal_status, 'review_required');
          throw rollbackStaleProbe;
        }), error => error === rollbackStaleProbe);

        await approvals.decide(adminUser, queued.approvalRequestId, 'approve', { remarks: null });
        const approved = await operator.detail(main.termId);
        assert.equal(approved.renewalStatus, 'renewal_approved');
        assert.equal(approved.approvalRequestStatus, 'approved');
        assert.equal(approved.canComplete, true);
        const otherManagerDecision = await operator.detail(main.termId, { id: approver, role: 'it_manager' });
        assert.equal(otherManagerDecision.approvalReference, null);
        assert.equal(otherManagerDecision.decisionReason, null);
        const managerCalendar = await operator.list({}, requester);
        assert.equal(managerCalendar.items.find(item => item.termId === main.termId).approvalReference, null);
        assert.equal(approved.successorTermId, null);
        assert.equal(Number((await trx('subscription_terms').where('subscription_id', main.subscriptionId).count('* as total').first()).total), 1);
        assert.deepEqual((await trx('approval_history').where('approval_request_id', queued.approvalRequestId)
          .orderBy('id').select('action', 'actor_user_id')).map(event => [event.action, event.actor_user_id]),
        [['submitted', actor], ['approved', approver]]);
        assert.deepEqual((await trx('notification_logs').where('record_id', queued.approvalRequestId).orderBy('id')
          .select('recipient_user_id')).map(event => event.recipient_user_id), [approver, actor]);
        await trx('subscription_terms').where('id', main.termId).update({
          purchase_order_number: 'ORIGINAL-PO', maximum_allowed_users: 8,
        });
        const request = {
          revision: approved.revision, verified: true, planName: 'Confirmed renewed plan', billingCycle: 'monthly',
          effectiveFrom: today, endDate: '2027-11-27', renewalDate: '2026-12-27', currency: 'USD', pricingModel: 'per_seat',
          purchasedQuantity: 4, unitPrice: '12.50', discountAmount: '2', taxPercentage: '8',
          reason: 'Verified hypothetical renewal', autoRenewal: true, renewalNoticeDays: 20,
          purchaseOrderNumber: 'SUCCESSOR-PO', maximumAllowedUsers: 5,
        };
        await assert.rejects(operator.complete(main.termId, request, actor), { code: 'FORBIDDEN' });
        await assert.rejects(operator.complete(main.termId, { ...request, maximumAllowedUsers: 3 }, approver),
          { code: 'INVALID_RENEWAL_INPUT' });
        await assert.rejects(operator.complete(main.termId, { ...request, unitPrice: '13.00' }, approver),
          { code: 'RENEWAL_QUOTE_MISMATCH' });
        await assert.rejects(operator.complete(main.termId, { ...request, effectiveFrom: '2026-11-28' }, approver),
          { code: 'INVALID_RENEWAL_INPUT' });

        let reserved;
        for (let seat = 1; seat <= 5; seat++) {
          const [employeeId] = await trx('employees').insert({ employee_code: 'RENEWAL-SEAT-' + seat,
            full_name: 'Renewal Fixture Seat ' + seat, work_email: 'renewal-fixture-seat-' + seat + '@example.invalid' });
          reserved = await allocate(trx, { poolId: main.poolId, employeeId, actorUserId: actor,
            effectiveDate: seat === 5 ? '2026-11-28' : today, reason: 'Hypothetical seat assignment' });
        }
        const current = await operator.detail(main.termId);
        assert.equal(current.pendingSeats, 1);
        await assert.rejects(operator.complete(main.termId, { ...request, revision: current.revision }, approver),
          { code: 'RENEWAL_OCCUPIED_SEATS' });
        assert.equal((await trx('subscription_financial_history').where('id', main.financialPeriodId).first()).effective_to, null);
        await revoke(trx, { id: reserved, actorUserId: actor, reason: 'Authorized release of hypothetical reservation', revocationDate: today });

        await assert.rejects(trx.transaction(async branch => {
          await branch('subscription_cost_allocations').insert({ subscription_id: main.subscriptionId, period_month: '2026-11-01',
            allocation_basis: 'organization_wide', amount: '1.00', is_locked: true });
          const withLedger = createRenewalService({ database: () => branch });
          await assert.rejects(withLedger.complete(main.termId, { ...request, revision: (await withLedger.detail(main.termId)).revision }, approver),
            { code: 'RENEWAL_EXPENDITURE_LOCKED' });
          throw rollback;
        }), error => error === rollback);

        await assert.rejects(trx.transaction(async branch => {
          const [conflictingTermId] = await branch('subscription_terms').insert({
            subscription_id: main.subscriptionId, billing_cycle: 'monthly', status: 'superseded',
            start_date: today, end_date: today,
          });
          await branch('subscription_financial_history').insert({
            subscription_term_id: conflictingTermId, currency: 'USD', total_amount: '10.00',
            effective_from: today, effective_to: today,
          });
          const withOverlap = createRenewalService({ database: () => branch });
          const revision = (await withOverlap.detail(main.termId)).revision;
          await assert.rejects(withOverlap.complete(main.termId, { ...request, revision }, approver),
            { code: 'FINANCIAL_PERIOD_OVERLAP' });
          const retained = await branch('subscription_financial_history').where({ id: main.financialPeriodId }).first('effective_to');
          assert.equal(retained.effective_to, null);
          assert.equal((await branch('subscription_terms').where({ id: main.termId }).first('status')).status, 'current');
          throw rollback;
        }), error => error === rollback);

        const completed = await operator.complete(main.termId,
          { ...request, revision: (await operator.detail(main.termId)).revision }, approver);
        assert.equal(completed.item.renewalStatus, 'renewed');
        assert.equal(completed.item.successorTermId, completed.successorTermId);
        const old = await trx('subscription_terms').where('id', main.termId).first('plan_name', 'status');
        assert.deepEqual(old, { plan_name: 'Original contract', status: 'superseded' });
        const commercial = await trx('subscription_terms').whereIn('id', [main.termId, completed.successorTermId])
          .select('purchase_order_number', 'maximum_allowed_users').orderBy('id');
        assert.deepEqual(commercial, [{ purchase_order_number: 'ORIGINAL-PO', maximum_allowed_users: 8 },
          { purchase_order_number: 'SUCCESSOR-PO', maximum_allowed_users: 5 }]);
        const oldFinancial = await trx('subscription_financial_history').where('id', main.financialPeriodId)
          .first('total_amount', 'quantity', trx.raw("DATE_FORMAT(effective_to, '%Y-%m-%d') AS effectiveTo"));
        assert.deepEqual(oldFinancial, { total_amount: '60.00', quantity: 6, effectiveTo: '2026-11-26' });
        const successor = await trx('subscription_financial_history').where('id', completed.financialPeriodId)
          .first('total_amount', 'quantity', 'monthly_equivalent', 'discount_amount', 'tax_amount', 'changed_by', 'change_reason');
        assert.deepEqual(successor, { total_amount: '51.84', quantity: 4, monthly_equivalent: '48.00', discount_amount: '2.00',
          tax_amount: '3.84', changed_by: approver, change_reason: 'Renewal: Verified hypothetical renewal' });
        assert.equal((await trx('subscription_license_pools').where('id', main.poolId).first()).purchased_quantity, 4);
        assert.equal((await trx('license_allocations').where({ license_pool_id: main.poolId, status: 'allocated' })
          .count('* as total').first()).total.toString(), '4');
        await assert.rejects(operator.complete(main.termId, request, approver), { code: 'RENEWAL_ALREADY_COMPLETED' });
        assert.equal(Number((await trx('subscription_terms').where('subscription_id', main.subscriptionId).count('* as total').first()).total), 2);

        const expiredContract = await operator.detail(expired.termId);
        assert.equal(expiredContract.canReview, true);
        const expiredQuote = await operator.review(expired.termId, {
          revision: expiredContract.revision, expectedRenewalCost: '60.00', renewalCurrency: 'USD', expectedSeats: 6,
          remarks: 'Fixture quote for the expired contract',
        }, actor);
        const expiredApproval = await operator.submit(expired.termId, { revision: expiredQuote.revision }, actor);
        const lifecycle = createSubscriptionLifecycleService(() => trx);
        assert.equal(await lifecycle.expireDue(expired.subscriptionId, expired.termId, today), true);
        await assert.rejects(trx('subscriptions').where({ id: expired.subscriptionId }).update({ status: 'active' }),
          { code: 'ER_SIGNAL_EXCEPTION' });
        await assert.rejects(lifecycle.change(expired.subscriptionId, 'archive', { reason: 'Fixture archive attempt' },
          { manage: true, actorId: approver }), { code: 'SUBSCRIPTION_APPROVAL_PENDING' });
        await approvals.decide(adminUser, expiredApproval.approvalRequestId, 'approve', { remarks: null });
        const expiredApproved = await operator.detail(expired.termId);
        const renewed = await operator.complete(expired.termId, {
          ...request, revision: expiredApproved.revision, purchasedQuantity: 6, maximumAllowedUsers: 6, unitPrice: '10.00',
          discountAmount: '0', taxPercentage: '0',
        }, approver);
        assert.equal((await trx('subscriptions').where({ id: expired.subscriptionId }).first('status')).status, 'active');
        assert.equal(renewed.item.renewalStatus, 'renewed');
        assert.equal((await trx('subscription_financial_history').where({ id: renewed.financialPeriodId }).first('total_amount')).total_amount,
          '60.00');

        // A fixed-price service without license pools can only be renewed with 0 seats; an approved quote cannot be edited.
        const [seatlessId] = await trx('subscriptions').insert({ subscription_name: 'Seatless Fixture', vendor_id: vendor,
          product_id: product, status: 'active', owner_employee_id: owner, responsible_it_manager_user_id: actor });
        const [seatlessTermId] = await trx('subscription_terms').insert({ subscription_id: seatlessId, billing_cycle: 'monthly',
          start_date: prior, billing_start_date: prior, renewal_date: today });
        const [seatlessPeriodId] = await trx('subscription_financial_history').insert({ subscription_term_id: seatlessTermId,
          currency: 'INR', pricing_model: 'fixed', quantity: 0, total_amount: '1416.00', monthly_equivalent: '1200.00',
          effective_from: prior });
        const seatless = await operator.detail(seatlessTermId);
        assert.deepEqual([seatless.purchasedSeats, seatless.pricingModel, seatless.canReview], [null, 'fixed', true]);
        const seatlessQuote = { revision: seatless.revision, expectedRenewalCost: '1534.00', renewalCurrency: 'INR' };
        await assert.rejects(operator.review(seatlessTermId, { ...seatlessQuote, expectedSeats: 1 }, actor),
          { code: 'INVALID_RENEWAL_INPUT', message: /Enter 0 expected seats/u });
        const pooled = await operator.detail(sixty.termId);
        await assert.rejects(operator.review(sixty.termId, { ...seatlessQuote, revision: pooled.revision, expectedSeats: 0 }, actor),
          { code: 'INVALID_RENEWAL_INPUT' });
        const seatlessReview = await operator.review(seatlessTermId, { ...seatlessQuote, expectedSeats: 0 }, actor);
        const seatlessRequest = await operator.submit(seatlessTermId, { revision: seatlessReview.revision }, actor);
        await approvals.decide(adminUser, seatlessRequest.approvalRequestId, 'approve', { remarks: null });
        const seatlessRenewed = await operator.complete(seatlessTermId, {
          revision: (await operator.detail(seatlessTermId)).revision, verified: true, planName: 'Seatless renewal',
          billingCycle: 'monthly', effectiveFrom: today, endDate: null, renewalDate: '2026-12-27', currency: 'INR',
          pricingModel: 'fixed', purchasedQuantity: 0, fixedPrice: '1300.00', taxPercentage: '18', reason: 'Verified seatless renewal',
        }, approver);
        const seatlessPeriods = await trx('subscription_financial_history').whereIn('id', [seatlessPeriodId, seatlessRenewed.financialPeriodId])
          .orderBy('id').select('total_amount', 'pricing_model', trx.raw("DATE_FORMAT(effective_from, '%Y-%m-%d') AS startsOn"),
            trx.raw("DATE_FORMAT(effective_to, '%Y-%m-%d') AS endsOn"));
        assert.deepEqual(seatlessPeriods, [
          { total_amount: '1416.00', pricing_model: 'fixed', startsOn: prior, endsOn: '2026-11-26' },
          { total_amount: '1534.00', pricing_model: 'fixed', startsOn: today, endsOn: null },
        ]);
        await assert.rejects(migration.down(trx), /Cannot remove saved renewal workflows/u);
        assert.equal(Number((await trx('subscription_invoices').count('* as total').first()).total), 0);
      } finally {
        await trx.raw('SET timestamp = DEFAULT');
      }
    });
  } finally {
    if (db) await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
