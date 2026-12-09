'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const knex = require('knex');
const {
  lockStatusChangeTarget, previewStatusChange, prepareStatusChange, applyApprovedStatusChange,
} = require('../src/modules/subscription-lifecycle/subscription-lifecycle.service.js');

const today = '2026-12-09';
const subscriptionId = 41;
const approverId = 7;
const requestId = '84';
const reason = 'Review contracted service coverage.';

function fixture(t) {
  const db = knex({ client: 'mysql2' });
  t.after(() => db.destroy());
  const state = {
    status: 'active', pending: null, today, assignedSeats: 2, pendingReservations: 1, pools: 1, latestAuditId: 10,
    posted: false, period: { id: '15', effectiveFrom: '2026-12-01', effectiveTo: null, currency: 'INR',
      monthlyEquivalent: '100.00', totalAmount: '100.00' },
  };
  const queries = [];
  db.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    queries.push({ sql, bindings });
    const references = name => sql.includes('from `' + name + '`');
    if (sql.includes('UTC_DATE() AS CHAR')) return [[{ today: state.today }]];
    if (references('approval_requests')) {
      return bindings.includes(state.pending?.id) ? undefined : state.pending;
    }
    if (references('subscription_license_pools')) {
      if (sql.includes('count(')) return { total: state.pools };
      return state.concurrentPool && !sql.includes('for update') ? [{ id: 6 }, { id: 7 }] : [{ id: 6 }];
    }
    if (references('subscriptions')) return { id: subscriptionId, status: state.status, cancelledOn: null,
      revision: 'same subscription timestamp', subscription_reference_id: 'SMP-STATUS-FIXTURE' };
    if (references('subscription_terms')) return { id: 5, startDate: '2026-12-01', endDate: '2026-12-31',
      renewalDate: '2026-12-20', revision: 'same term timestamp' };
    if (references('license_allocations')) return [
      { status: 'allocated', total: state.assignedSeats }, { status: 'pending', total: state.pendingReservations },
    ];
    if (references('subscription_financial_history')) return [state.period];
    if (references('subscription_cost_allocation_months')) return state.posted ? { id: 9 } : undefined;
    if (references('subscription_cost_allocations')) return undefined;
    if (references('audit_logs')) return { id: state.latestAuditId };
    if (sql.startsWith('update')) return 1;
    if (sql.startsWith('insert into')) return [11];
    assert.fail('Unexpected fixture query: ' + sql);
  } });
  const writes = () => queries.filter(row => /^(update|insert)/u.test(row.sql));
  const lock = () => lockStatusChangeTarget(db, subscriptionId);
  async function submit(body) {
    const snapshot = await prepareStatusChange(db, await lock(), body);
    state.pending = { id: requestId, request_type: 'status_change' };
    return { id: requestId, snapshot };
  }
  async function approve(request) {
    return applyApprovedStatusChange(db, await lock(), request, { actorId: approverId });
  }
  return { db, state, queries, submit, approve, writes };
}

test('status preview offers only valid requests, and preparing suspension only locks and reads', async t => {
  const { db, state, queries, submit, approve, writes } = fixture(t);
  const preview = await previewStatusChange(db, subscriptionId);
  assert.deepEqual(preview.actions, { suspend: true, reactivate: false, cancel: true });
  assert.equal(preview.impact.licensePools, 1);
  assert.equal(preview.impact.renewalDate, '2026-12-20');
  assert.equal(queries.filter(row => row.sql.includes('from `subscription_financial_history`')).length, 1);
  await assert.rejects(() => submit({ action: 'archive', reason }), { status: 400 });
  await assert.rejects(() => submit({ action: 'reactivate', reason }), { status: 409 });
  const request = await submit({ action: 'suspend', reason });
  assert.equal(request.snapshot.currentStatus, 'active');
  assert.equal(request.snapshot.requestedStatus, 'suspended');
  assert.equal(request.snapshot.effectiveDate, null);
  assert.equal(state.status, 'active');
  assert.equal(writes().length, 0);
  assert.equal((await previewStatusChange(db, subscriptionId)).pendingRequestId, requestId);
  await assert.rejects(() => submit({ action: 'suspend', reason }), { status: 409, code: 'SUBSCRIPTION_STATUS_CHANGE_BLOCKED' });
  assert.equal((await approve(request)).status, 'suspended');
  assert.deepEqual(writes().map(row => row.sql.split(' ').slice(0, 3).join(' ')),
    ['update `subscriptions` set', 'insert into `audit_logs`']);
  assert.ok(writes()[1].bindings.some(value => typeof value === 'string' && value.includes('"approvalRequestId":"84"')));
});

test('status approval rejects a changed lifecycle audit or changed review seat counts before any write', async t => {
  const { state, submit, approve, writes } = fixture(t);
  const request = await submit({ action: 'suspend', reason });
  state.latestAuditId++;
  await assert.rejects(() => approve(request), { status: 409, code: 'SUBSCRIPTION_STATUS_CHANGE_STALE' });
  state.latestAuditId--;
  state.assignedSeats++;
  await assert.rejects(() => approve(request), { status: 409, code: 'SUBSCRIPTION_STATUS_CHANGE_STALE' });
  assert.equal(writes().length, 0);
});

test('cancellation checks the current UTC date, posted finance and any change to reviewed periods', async t => {
  const { state, submit, approve, writes } = fixture(t);
  const request = await submit({ action: 'cancel', reason, effectiveDate: today });
  assert.equal(request.snapshot.impact.financialThroughDate, today);
  state.today = '2026-12-10';
  await assert.rejects(() => approve(request), { status: 409, code: 'SUBSCRIPTION_STATUS_CHANGE_STALE' });
  state.today = today;
  state.posted = true;
  await assert.rejects(() => approve(request), { status: 409, code: 'SUBSCRIPTION_CANCELLATION_BLOCKED' });
  state.posted = false;
  state.period = { ...state.period, totalAmount: '200.00' };
  await assert.rejects(() => approve(request), { status: 409, code: 'SUBSCRIPTION_STATUS_CHANGE_STALE' });
  assert.equal(writes().length, 0);
});

test('status request retries when the locked license pool set changed', async t => {
  const { state, submit, writes } = fixture(t);
  state.concurrentPool = true;
  await assert.rejects(() => submit({ action: 'suspend', reason }), { status: 409, code: 'SUBSCRIPTION_LIFECYCLE_CONFLICT' });
  assert.equal(writes().length, 0);
});
