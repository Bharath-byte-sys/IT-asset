'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { errorHandler } = require('../src/middleware/errorHandler.js');
const { newAuthToken } = require('../src/modules/auth/auth.service.js');
const { createEmployeeAssetClearanceRoutes } = require('../src/modules/physical-assets/employee-asset-clearance.routes.js');
const { assertExitClearanceReady, clearanceOutcomeForReturn } = require('../src/modules/physical-assets/employee-asset-clearance.js');

function guardDatabase({ pending, custody = [], returnFinding, exception, approvedAssignments = [] } = {}) {
  const db = table => {
    let pendingQuery = false;
    let requestedAssignments;
    return {
      join() { return this; },
      orderBy() { return this; },
      whereNotNull() { return this; },
      whereNotExists() { return this; },
      forUpdate() { return this; },
      where(column) {
        if (column === 'open_employee_id') pendingQuery = true;
        return this;
      },
      whereIn(_column, values) { requestedAssignments = values; return this; },
      first() {
        if (table === 'asset_returns as r') return returnFinding;
        assert.equal(table, 'employee_asset_clearances');
        return pendingQuery ? pending : exception;
      },
      select() {
        if (table !== 'asset_assignments as aa') return this;
        return { forUpdate: async () => custody.map(id => ({ id })) };
      },
      pluck() {
        assert.equal(table, 'employee_asset_clearance_items');
        return approvedAssignments.filter(id => requestedAssignments.includes(id));
      },
    };
  };
  db.raw = expression => expression;
  db.ref = column => column;
  return db;
}

test('HR finalization checks pending clearances and requires a documented exception for each open assignment', async () => {
  const employee = 17;
  await assertExitClearanceReady(guardDatabase(), employee);
  await assert.rejects(assertExitClearanceReady(guardDatabase({ pending: { id: 2 } }), employee),
    { status: 409, code: 'ASSET_CLEARANCE_PENDING' });
  await assert.rejects(assertExitClearanceReady(guardDatabase({ custody: ['15'] }), employee),
    { status: 409, code: 'ASSET_CLEARANCE_OUTSTANDING' });
  const exception = { id: 3, exception_reason: 'Recorded exception', exception_approved_by_user_id: 2,
    exception_approved_at: '2026-12-09T12:00:00.000Z' };
  const approved = { custody: ['15'], exception, approvedAssignments: ['15'] };
  await assertExitClearanceReady(guardDatabase(approved), employee);
  await assert.rejects(assertExitClearanceReady(guardDatabase({ ...approved, exception: { ...exception, exception_reason: '' } }), employee),
    { status: 409, code: 'ASSET_CLEARANCE_OUTSTANDING' });
  await assert.rejects(assertExitClearanceReady(guardDatabase({ ...approved, custody: ['15', '16'] }), employee),
    { status: 409, code: 'ASSET_CLEARANCE_OUTSTANDING' });
});

test('direct HR exit cannot bypass a pre-clearance return finding after custody has ended', async () => {
  await assert.rejects(assertExitClearanceReady(guardDatabase({ custody: [], returnFinding: { id: '18' } }), 17),
    { status: 409, code: 'ASSET_CLEARANCE_OUTSTANDING', message: /recorded missing or damaged/u });
});

test('physical return evidence distinguishes complete returns, missing items, and damage', () => {
  assert.equal(clearanceOutcomeForReturn({ return_status: 'complete', physical_condition: 'good' }), 'returned');
  assert.equal(clearanceOutcomeForReturn({ return_status: 'partial', physical_condition: 'good' }), 'missing');
  assert.equal(clearanceOutcomeForReturn({ return_status: 'complete', missing_quantity: '2', physical_condition: 'good' }), 'missing');
  assert.equal(clearanceOutcomeForReturn({ return_status: 'complete', physical_condition: 'damaged' }), 'damaged');
  assert.equal(clearanceOutcomeForReturn({ outcome_status: 'under_repair', damage_details: 'Damaged display' }), 'damaged');
  assert.equal(clearanceOutcomeForReturn({ physical_condition: 'good', outcome_status: 'available', damage_details: 'Cracked casing' }), 'damaged');
  assert.equal(clearanceOutcomeForReturn({ physical_condition: 'good', outcome_status: 'available', damage_details: '  \t\n' }), 'returned');
});

test('only authorized operational staff can save clearances, and only Admin can approve a documented exception', async () => {
  const origin = 'http://127.0.0.1:5173';
  const actors = new Map([['admin', 'admin'], ['manager', 'it_manager'], ['business', 'business_user'], ['reader', 'it_manager']]
    .map(([name, role], index) => [name, { token: newAuthToken(), user: { role, id: String(index + 1) } }]));
  const changeCalls = [];
  const service = {
    list: async () => [],
    employee: async id => ({ employee: { id }, pending: null, assignments: [] }),
    create: async (body, actor) => {
      changeCalls.push(['create', actor.actorUserId, body.employeeId]);
      return { id: 19, status: 'pending' };
    },
    exception: async (id, body, actor) => {
      changeCalls.push(['exception', actor.actorUserId, id, body.reason]);
      return { id: Number(id), status: 'cleared_with_exception' };
    },
  };
  const auth = { enabled: true, secureCookies: false, origin,
    service: { getSession: async token => [...actors.values()].find(actor => actor.token === token) } };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createEmployeeAssetClearanceRoutes(auth, async (id, _role, requested) =>
    id === '4' ? requested.filter(permission => permission === 'physical-assets.view') : requested, service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const csrf = newAuthToken();
  async function call(path, name, { body, csrfValid = true } = {}) {
    const cookie = actors.get(name) ? 'iam_session=' + actors.get(name).token + '; iam_csrf=' + csrf : '';
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/physical-assets/clearances' + path, {
      method: body ? 'POST' : 'GET', headers: { Origin: origin, ...(cookie && { Cookie: cookie }),
        ...(body && { 'Content-Type': 'application/json' }), ...(csrfValid && { 'X-CSRF-Token': csrf }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return [response.status, await response.json()];
  }
  try {
    assert.deepEqual((await call('', 'manager'))[1].actions, { manage: true, approveException: false });
    assert.deepEqual((await call('', 'admin'))[1].actions, { manage: true, approveException: true });
    assert.deepEqual((await call('', 'reader'))[1].actions, { manage: false, approveException: false });
    assert.equal((await call('', 'business'))[0], 403);
    assert.equal((await call('', null))[0], 401);
    assert.deepEqual((await call('/employees/12', 'manager'))[1], { employee: { id: '12' }, pending: null, assignments: [] });
    const body = { employeeId: 12, exitDate: '2026-12-09' };
    assert.equal((await call('', 'reader', { body }))[0], 403);
    assert.equal((await call('', 'manager', { body, csrfValid: false }))[0], 403);
    assert.equal((await call('', 'manager', { body }))[0], 201);
    const reason = { reason: 'Finance recorded the unrecovered item' };
    assert.equal((await call('/19/exception', 'manager', { body: reason }))[0], 403);
    assert.equal((await call('/19/exception', 'admin', { body: reason, csrfValid: false }))[0], 403);
    assert.equal((await call('/19/exception', 'admin', { body: reason }))[0], 200);
    assert.deepEqual(changeCalls, [['create', 2, 12], ['exception', 1, '19', reason.reason]]);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
