'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service.js');
const { createRenewalService } = require('../src/modules/renewals/renewal.service.js');
const { createSubscriptionLifecycleService } = require('../src/modules/subscription-lifecycle/subscription-lifecycle.service.js');

const directory = path.resolve(__dirname, '../database/migrations');
const replacementMigration = '20261211000001_allow_renewal_replacement_requests.cjs';
const prior = '2026-11-01';
const today = '2026-12-11';

test('domain renewals, replacement requests, approved cancellation, overdue labels and Admin independence in isolated MySQL', {
  skip: process.env.RENEWAL_MYSQL_TEST !== '1',
}, async t => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host), 'Use local MySQL for fixtures.');
  const { database: _schema, ...connection } = config.connection;
  const schema = 'renewal_improvement_fixture_' + randomBytes(6).toString('hex');
  const server = knex({ ...config, connection });
  let db;
  let created = false;
  try {
    await server.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    // One connection keeps the fixture clock across service transactions.
    db = knex({ ...config, connection: { ...connection, database: schema }, pool: { min: 1, max: 1 } });
    const files = readdirSync(directory).filter(file => file.endsWith('.cjs') && file !== replacementMigration).sort();
    await db.migrate.latest({ migrationSource: {
      getMigrations: () => files, getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    } });
    const replacement = require(path.join(directory, replacementMigration));
    const tables = async () => (await db('information_schema.tables').whereRaw('table_schema = DATABASE()')
      .orderBy('table_name').select('table_name as name')).map(row => row.name);
    const setClock = day => db.raw('SET timestamp = ?', [Date.parse(day + 'T13:00:00.000Z') / 1000]);
    await setClock(prior);

    const insert = async (table, values) => (await db(table).insert(values))[0];
    const employee = code => insert('employees', { employee_code: code, full_name: 'Fixture ' + code,
      work_email: code.toLowerCase() + '@example.invalid' });
    const managerRole = await insert('roles', { code: 'it_manager', name: 'IT Manager' });
    const adminRole = await insert('roles', { code: 'admin', name: 'IT Admin' });
    for (const [role, codes] of [[managerRole, ['requests.submit', 'subscriptions.update', 'subscriptions.view']],
      [adminRole, ['settings.manage', 'requests.monitor']]]) {
      for (const code of codes) {
        await insert('role_permissions', { role_id: role, permission_id: await insert('permissions', { code }) });
      }
    }
    const owner = await employee('MANAGER');
    const account = (employeeId, role) => insert('users', { employee_id: employeeId, role_id: role, password_hash: 'fixture',
      status: 'active', password_change_required: false });
    const manager = { id: await account(owner, managerRole), role: 'it_manager' };
    const otherManager = { id: await account(await employee('MANAGER-2'), managerRole), role: 'it_manager' };
    const first = { id: await account(await employee('ADMIN-1'), adminRole), role: 'admin' };
    const second = { id: await account(await employee('ADMIN-2'), adminRole), role: 'admin' };

    const vendor = await insert('vendors', { vendor_name: 'Fixture Registrar' });
    const product = async category => insert('products', { vendor_id: vendor, product_name: category + ' product',
      category_id: (await db('product_categories').where({ category_name: category }).first('id'))?.id
        ?? await insert('product_categories', { category_name: category }) });
    const software = await product('Fixture Software');
    const registration = await product('Domain Registration');
    // Matches saved active records: a fixed price, no seats and no license pool.
    async function contract(name, { productId = software, term = {}, total = '1200.00' } = {}) {
      const id = await insert('subscriptions', { subscription_name: name, vendor_id: vendor, product_id: productId, status: 'active',
        owner_employee_id: owner, responsible_it_manager_user_id: manager.id });
      const termId = await insert('subscription_terms', { subscription_id: id, billing_cycle: 'yearly', start_date: prior,
        billing_start_date: prior, plan_name: productId === software ? 'Original plan' : null, renewal_date: today, ...term });
      const periodId = await insert('subscription_financial_history', { subscription_term_id: termId, currency: 'INR',
        pricing_model: 'fixed', quantity: 0, total_amount: total, monthly_equivalent: '100.00', effective_from: prior });
      return { id, termId, periodId };
    }

    const renewals = createRenewalService({ database: () => db });
    const approvals = createApprovalsService({ database: () => db });
    const roster = (ids, expectedRevision) => approvals.saveSettings(first, { mode: 'always_required', thresholdAmount: null,
      currency: null, approverUserIds: ids, expectedRevision });
    await roster([first.id, second.id], null);

    const quote = async (termId, actor = manager, expectedRenewalCost = '1500.00') => {
      const { revision } = await renewals.detail(termId, actor);
      return renewals.review(termId, { revision, expectedRenewalCost, renewalCurrency: 'INR', expectedSeats: 0 }, actor.id, actor);
    };
    const request = async (termId, actor = manager, cost) => {
      const saved = await quote(termId, actor, cost);
      return renewals.submit(termId, { revision: saved.revision }, actor.id);
    };
    const decide = (approver, submitted, action, remarks = null) =>
      approvals.decide(approver, submitted.approvalRequestId, action, { remarks });
    const cancel = async (termId, actor = first) => renewals.decide(termId, { decision: 'cancelled', reason: 'Fixture cancellation',
      revision: (await renewals.detail(termId, actor)).revision }, actor.id, actor);
    const complete = async (termId, changes = {}, actor = first) => renewals.complete(termId, {
      revision: (await renewals.detail(termId)).revision, verified: true, planName: 'Renewed plan', billingCycle: 'yearly',
      effectiveFrom: today, endDate: '2027-12-11', renewalDate: '2027-12-11', currency: 'INR', pricingModel: 'fixed',
      purchasedQuantity: 0, fixedPrice: '1500.00', reason: 'Verified fixture renewal', ...changes }, actor.id);

    const rejecting = await contract('Rejected Fixture');
    const cancelling = await contract('Approved Cancellation Fixture');
    const domain = await contract('fixture-domain.example', { productId: registration, term: { end_date: today } });
    const overdue = await contract('Overdue Fixture', { term: { renewal_date: '2026-12-05' } });
    const undated = await contract('Undated Fixture', { term: { renewal_date: null, auto_renewal: true } });
    const ended = await contract('Ended Fixture', { term: { renewal_date: null, end_date: '2026-12-08' } });
    const adminOwned = await contract('Admin Request Fixture');
    await setClock(today);

    await t.test('without the migration, replacement and approved cancellation are not offered and existing rules stay', async () => {
      await decide(first, await request(rejecting.termId), 'reject', 'The fixture quote is too high');
      const rejected = await renewals.detail(rejecting.termId, manager);
      assert.deepEqual([rejected.renewalStatus, rejected.canRestart, rejected.canReview], ['renewal_rejected', false, false]);
      await assert.rejects(quote(rejecting.termId), { code: 'RENEWAL_NOT_EDITABLE' });
      await decide(first, await request(cancelling.termId), 'approve');
      const approved = await renewals.detail(cancelling.termId, first);
      assert.deepEqual([approved.renewalStatus, approved.canCancel, approved.canComplete], ['renewal_approved', false, true]);
      await assert.rejects(cancel(cancelling.termId), { code: 'RENEWAL_NOT_EDITABLE' });
    });

    await t.test('the migration adds no table, changes no saved row and can be reversed before it is used', async () => {
      const before = await tables();
      const saved = await db('subscription_renewals').orderBy('id').select();
      const guards = async () => (await db('information_schema.triggers').whereRaw('trigger_schema = DATABASE()')
        .where('event_object_table', 'subscription_renewals').orderBy('trigger_name').select('trigger_name as name')).map(row => row.name);
      const original = await guards();
      const rule = async () => (await db('information_schema.triggers').whereRaw('trigger_schema = DATABASE()')
        .where('trigger_name', 'trg_sub_renewals_workflow_preserve').first('action_statement as body')).body;
      const originalRule = await rule();
      await replacement.up(db);
      assert.equal((await guards()).length, original.length);
      await replacement.down(db);
      assert.deepEqual(await guards(), original);
      assert.equal(await rule(), originalRule, 'Rollback restores the original trigger text.');
      await replacement.up(db);
      assert.deepEqual(await tables(), before);
      assert.deepEqual(await db('subscription_renewals').orderBy('id').select(), saved);
    });

    await t.test('a rejected request stays immutable and a new linked request completes the renewal', async () => {
      const rejected = await renewals.detail(rejecting.termId, manager);
      assert.equal(rejected.canRestart, true);
      const original = await db('subscription_renewals').where('id', rejected.renewalId).first();
      const replaced = await request(rejecting.termId, manager, '1400.00');
      assert.notEqual(replaced.item.renewalId, rejected.renewalId);
      assert.deepEqual(await db('subscription_renewals').where('id', rejected.renewalId).first(), original);
      await assert.rejects(renewals.review(rejecting.termId, { revision: rejected.revision, expectedRenewalCost: '1.00',
        renewalCurrency: 'INR', expectedSeats: 0 }, manager.id, manager), { code: 'RENEWAL_CONFLICT' });
      await assert.rejects(db('subscription_renewals').where('id', rejected.renewalId).update({ renewal_status: 'review_required' }),
        /Saved renewal workflow history is immutable/u);
      await assert.rejects(db('approval_requests').where('id', rejected.approvalRequestId).update({ status: 'approved' }), /immutable/u);

      const detail = await approvals.detail(first, replaced.approvalRequestId);
      assert.equal(detail.item.snapshot.previousRenewalId, rejected.renewalId);
      assert.equal(detail.item.snapshot.previousApprovalRequestId, String(rejected.approvalRequestId));
      const mine = await renewals.detail(rejecting.termId, manager);
      assert.deepEqual(mine.previousRenewals.map(row => [row.renewalId, row.renewalStatus, row.expectedRenewalCost, row.decisionReason]),
        [[rejected.renewalId, 'renewal_rejected', '1500.00', 'The fixture quote is too high']]);
      const [hidden] = (await renewals.detail(rejecting.termId, otherManager)).previousRenewals;
      assert.deepEqual([hidden.approvalRequestId, hidden.decisionReason], [null, null]);

      // Corrections before a final decision use Send Back on the same renewal.
      await decide(second, replaced, 'return', 'Please confirm the corrected quote');
      const corrected = await request(rejecting.termId, manager, '1500.00');
      assert.equal(corrected.item.renewalId, replaced.item.renewalId);
      await decide(second, corrected, 'approve');
      const renewed = await complete(rejecting.termId);
      assert.equal(renewed.item.renewalStatus, 'renewed');
      assert.equal(renewed.item.canRestart, false);
      await assert.rejects(db('subscription_renewals').where('id', corrected.item.renewalId).update({ renewal_status: 'cancelled' }),
        /immutable/u);
      const audit = await db('audit_logs').where({ module: 'renewals', record_id: replaced.item.renewalId }).orderBy('id').pluck('action');
      assert.deepEqual(audit, ['renewal_request_replaced', 'renewal_review_saved', 'subscription_renewed']);
    });

    await t.test('only an Admin cancels an approved renewal, its approval history stays, and completion is then refused', async () => {
      const approved = await renewals.detail(cancelling.termId, first);
      assert.equal(approved.canCancel, true);
      assert.equal((await renewals.detail(cancelling.termId, manager)).canCancel, false);
      await assert.rejects(cancel(cancelling.termId, manager), { code: 'FORBIDDEN' });
      await assert.rejects(db('subscription_renewals').where('id', approved.renewalId).update({ expected_renewal_cost: '1.00' }), /immutable/u);
      await assert.rejects(db('subscription_renewals').where('id', approved.renewalId).update({ renewal_status: 'review_required' }));
      // Direct SQL cannot cancel without an Admin audit event, and can never replace the original decision.
      const row = () => db('subscription_renewals').where('id', approved.renewalId).first();
      const original = await row();
      const directly = values => db('subscription_renewals').where('id', approved.renewalId).update({ renewal_status: 'cancelled', ...values });
      const event = (actor, remarks = 'Direct change') => ({ actor_user_id: actor, module: 'renewals', action: 'renewal_cancelled',
        record_id: approved.renewalId, occurred_at: db.raw('UTC_TIMESTAMP(3)'), remarks });
      await assert.rejects(directly(), /immutable/u);
      const undo = new Error('Undo the fixture attempt');
      for (const [audit, values, allowed] of [[event(manager.id), {}, false], [event(null), {}, false], [event(first.id, ' '), {}, false],
        [{ ...event(first.id), record_id: 999999 }, {}, false], [event(first.id), { decision_by: second.id }, false],
        [event(first.id), { decision_at: '2026-12-01 00:00:00.000' }, false], [event(first.id), { decision_reason: 'Replaced' }, false],
        [event(first.id), { approval_reference: 'approval-request:0' }, false], [event(first.id), {}, true]]) {
        await assert.rejects(db.transaction(async trx => {
          await trx('audit_logs').insert(audit);
          const change = trx('subscription_renewals').where('id', approved.renewalId).update({ renewal_status: 'cancelled', ...values });
          if (allowed) assert.equal(await change, 1);
          else await assert.rejects(change, /immutable/u);
          throw undo;
        }), undo);
      }
      assert.deepEqual(await row(), original);
      const cancelled = await cancel(cancelling.termId);
      const decision = ({ decision_by, decision_at, decision_reason, approval_reference }) =>
        ({ decision_by, decision_at, decision_reason, approval_reference });
      assert.deepEqual(decision(await row()), decision(original));
      assert.equal(cancelled.cancellationReason, 'Fixture cancellation');
      assert.ok(cancelled.cancelledAt >= cancelled.decidedAt);
      assert.deepEqual([cancelled.renewalStatus, cancelled.canComplete, cancelled.canRestart], ['cancelled', false, true]);
      assert.equal(cancelled.approvalReference, 'approval-request:' + approved.approvalRequestId);
      assert.equal((await db('approval_requests').where('id', approved.approvalRequestId).first('status')).status, 'approved');
      assert.deepEqual(await db('approval_history').where('approval_request_id', approved.approvalRequestId).orderBy('id').pluck('action'),
        ['submitted', 'approved']);
      await assert.rejects(complete(cancelling.termId), { code: 'RENEWAL_APPROVAL_REQUIRED' });
      assert.equal((await db('subscription_terms').where('subscription_id', cancelling.id)).length, 1);
      const saved = await db('audit_logs').where({ module: 'renewals', action: 'renewal_cancelled', record_id: approved.renewalId }).first();
      const previous = typeof saved.previous_values === 'string' ? JSON.parse(saved.previous_values) : saved.previous_values;
      assert.deepEqual([previous.status, previous.decidedBy], ['renewal_approved', first.id]);
      const next = await quote(cancelling.termId);
      assert.equal(next.renewalStatus, 'review_required');
      assert.equal(next.previousRenewals[0].cancellationReason, 'Fixture cancellation');
    });

    await t.test('a domain renews without seats through a new term and financial period', async () => {
      const saved = await renewals.detail(domain.termId, manager);
      assert.deepEqual([saved.isDomain, saved.canReview, saved.purchasedSeats, saved.planName], [true, true, null, null]);
      await assert.rejects(renewals.review(domain.termId, { revision: saved.revision, expectedRenewalCost: '1500.00',
        renewalCurrency: 'INR', expectedSeats: 1 }, manager.id, manager), { code: 'INVALID_RENEWAL_INPUT' });
      const submitted = await request(domain.termId);
      assert.equal((await approvals.detail(first, submitted.approvalRequestId)).item.snapshot.domainRenewal, true);
      const notified = await db('notification_logs').where('record_id', submitted.approvalRequestId).pluck('recipient_user_id');
      assert.deepEqual(notified.sort(), [first.id, second.id].sort());

      // Expiry is processed while the request is pending, as the daily job does.
      await setClock('2026-12-12');
      await createSubscriptionLifecycleService(() => db).expireDue(domain.id, domain.termId, '2026-12-12');
      assert.equal((await db('subscriptions').where('id', domain.id).first('status')).status, 'expired');
      await decide(second, submitted, 'approve');
      const domainTerms = { planName: null, endDate: '2027-12-12', renewalDate: '2027-12-12', effectiveFrom: '2026-12-12' };
      for (const invalid of [{ endDate: null }, { purchasedQuantity: 1 }, { maximumAllowedUsers: 5 },
        { pricingModel: 'per_seat', fixedPrice: undefined, unitPrice: '0' }, { billingCycle: 'one_time', renewalDate: null }]) {
        await assert.rejects(complete(domain.termId, { ...domainTerms, ...invalid }), { code: 'INVALID_RENEWAL_INPUT' });
      }
      const renewed = await complete(domain.termId, domainTerms);
      assert.equal(renewed.item.renewalStatus, 'renewed');
      assert.equal((await db('subscriptions').where('id', domain.id).first('status')).status, 'active');
      const date = (column, alias) => db.raw("DATE_FORMAT(??, '%Y-%m-%d') AS ??", [column, alias]);
      assert.deepEqual(await db('subscription_terms').where('subscription_id', domain.id).orderBy('id')
        .select('status', date('start_date', 'starts'), date('renewal_date', 'renews'), date('end_date', 'ends')), [
        { status: 'superseded', starts: prior, renews: today, ends: today },
        { status: 'current', starts: '2026-12-12', renews: '2027-12-12', ends: '2027-12-12' },
      ]);
      assert.deepEqual(await db('subscription_financial_history').whereIn('id', [domain.periodId, renewed.financialPeriodId]).orderBy('id')
        .select('quantity', 'total_amount as total', date('effective_from', 'starts'), date('effective_to', 'ends')), [
        { quantity: 0, total: '1200.00', starts: prior, ends: today },
        { quantity: 0, total: '1500.00', starts: '2026-12-12', ends: null },
      ]);
      assert.equal(await db('subscription_license_pools').where('subscription_id', domain.id).first('id'), undefined);
      const next = await renewals.detail(renewed.successorTermId, manager);
      assert.deepEqual([next.renewalStatus, next.isDomain, next.canReview, next.overdue], ['upcoming', true, true, false]);
      await setClock(today);
    });

    await t.test('Overdue is calculated only from a saved renewal date and never changes the contract status', async () => {
      const items = new Map((await renewals.list({ pageSize: '100' }, first)).items.map(item => [item.termId, item]));
      const view = ({ termId }) => [items.get(termId).overdue, items.get(termId).expired, items.get(termId).renewalDate];
      assert.deepEqual(view(overdue), [true, false, '2026-12-05']);
      assert.deepEqual(view(undated), [false, false, null]);
      assert.deepEqual(view(ended), [false, true, '2026-12-08']);
      assert.equal((await db('subscriptions').where('id', overdue.id).first('status')).status, 'active');
      const submitted = await request(overdue.termId);
      assert.equal((await renewals.detail(overdue.termId, manager)).overdue, true, 'A pending request is still incomplete.');
      await decide(first, submitted, 'approve');
      assert.equal((await renewals.detail(overdue.termId, first)).overdue, true, 'Approval alone does not complete the renewal.');
      const renewed = await complete(overdue.termId);
      assert.equal((await renewals.detail(overdue.termId, first)).overdue, false);
      assert.equal((await renewals.detail(renewed.successorTermId, first)).overdue, false);
    });

    await t.test('an Admin request needs a different Admin, and one approver cannot approve their own request', async () => {
      const submitted = await request(adminOwned.termId, first);
      assert.deepEqual(await db('notification_logs').where('record_id', submitted.approvalRequestId).pluck('recipient_user_id'), [second.id]);
      assert.equal((await approvals.detail(first, submitted.approvalRequestId)).item.actions.approve, false);
      await assert.rejects(decide(first, submitted, 'approve'), { code: 'APPROVAL_SELF_DECISION' });
      await decide(first, submitted, 'withdraw');
      const { policy } = await approvals.settings(first);
      await roster([first.id], policy.revision);
      const before = [await db('users').count('* as n').first(), await db('role_permissions').count('* as n').first()];
      const { revision } = await renewals.detail(adminOwned.termId, first);
      await assert.rejects(renewals.submit(adminOwned.termId, { revision }, first.id), { code: 'APPROVAL_AUTHORITY_UNCONFIGURED' });
      assert.deepEqual([await db('users').count('* as n').first(), await db('role_permissions').count('* as n').first()], before);
      // The same single approver can still decide a Manager's request.
      await decide(first, await renewals.submit(adminOwned.termId, { revision }, manager.id), 'approve');
      assert.equal((await renewals.detail(adminOwned.termId, first)).canComplete, true);
    });

    await t.test('the migration cannot be reversed once replacement requests are saved', async () => {
      await assert.rejects(replacement.down(db), /replacement requests are saved/u);
      await assert.rejects(db('subscription_renewals').insert({ subscription_term_id: adminOwned.termId, renewal_date: today,
        renewal_status: 'review_required', workflow_version: 1, expected_renewal_cost: '1.00', renewal_currency: 'INR',
        expected_seats: 0, reviewed_by: first.id, reviewed_at: db.raw('UTC_TIMESTAMP(3)') }), { code: 'ER_DUP_ENTRY' });
    });
  } finally {
    if (db) await db.destroy();
    if (created) await server.raw('DROP DATABASE ??', [schema]);
    await server.destroy();
  }
});
