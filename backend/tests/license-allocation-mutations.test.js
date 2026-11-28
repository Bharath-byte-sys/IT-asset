'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const { createLicenseAllocationService } = require('../src/modules/licenses/license-allocation.service.js');
const { createLicenseAllocationRepository } = require('../src/modules/licenses/license-allocation.repository.js');
const { readHistoryRelation } = require('../src/modules/licenses/license-allocation-mutations.js');

const today = '2026-11-26';

test('allocation writes accept only action fields, valid dates, and a bounded reason', async () => {
  let writes = 0;
  const service = createLicenseAllocationService({
    async allocate(input) {
      writes++;
      assert.deepEqual(input, { poolId: 4, employeeId: 7, actorUserId: 2, reason: 'Approved\nassignment',
        allocationDate: null, effectiveDate: today, expiryDate: null, notes: null });
    },
    async revoke() { writes++; },
    async reassign() { writes++; },
  });
  const base = { poolId: 4, employeeId: '7', effectiveDate: today, reason: ' Approved\r\nassignment  ' };
  await service.allocate(base, '2');
  const invalid = { status: 400, code: 'INVALID_LICENSE_ALLOCATION' };
  for (const body of [null, [], { ...base, actorUserId: 5 }, { ...base, effectiveDate: '2026-02-30' },
    { ...base, reason: ' ' }, { ...base, reason: 'a'.repeat(401) }, { ...base, poolId: -1 }, { ...base, employeeId: '3e2' }]) {
    await assert.rejects(() => service.allocate(body, 2), invalid);
  }
  await assert.rejects(() => service.revoke('17', { reason: 'Reason', status: 'revoked' }, 2), invalid);
  await assert.rejects(() => service.reassign('17', { employeeId: 8, reason: 'Reason', poolId: 4 }, 2), invalid);
  assert.equal(writes, 1);
});

test('allocation SQL failures yield retryable conflict or explicit unavailable errors', async () => {
  const cases = [
    [{ code: 'ER_LOCK_DEADLOCK' }, 409, 'LICENSE_ALLOCATION_CONFLICT'],
    [{ code: 'ER_LOCK_WAIT_TIMEOUT' }, 409, 'LICENSE_ALLOCATION_CONFLICT'],
    [{ code: 'ER_DUP_ENTRY', sqlMessage: 'key uq_license_allocations_exclusive_employee' }, 409, 'LICENSE_ALLOCATION_DUPLICATE'],
    [{ code: 'ER_NO_SUCH_TABLE' }, 503, 'LICENSE_ALLOCATIONS_UNAVAILABLE'],
  ];
  for (const [error, status, code] of cases) {
    const service = createLicenseAllocationService({ async allocate() { throw error; } });
    await assert.rejects(() => service.allocate({ poolId: 4, employeeId: 7, effectiveDate: today, reason: 'Fixture assignment' }, 2), { status, code });
  }
});

function fixture(t) {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const db = name => compiler(name);
  db.raw = (...args) => compiler.raw(...args);
  const controls = { sourceStatus: 'allocated', employeeActive: true, duplicate: false, freeSeat: 3, historyFailure: false };
  const queries = [];
  const events = [];
  let transaction = false;
  db.transaction = async (work, options) => {
    assert.deepEqual(options, { isolationLevel: 'read committed' });
    transaction = true;
    try {
      const result = await work(db);
      events.push('commit');
      return result;
    } catch (error) {
      events.push('rollback');
      throw error;
    } finally {
      transaction = false;
    }
  };

  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    queries.push({ sql, bindings });
    assert.equal(transaction, true);
    if (sql.includes('UTC_DATE() AS CHAR')) return [[{ today }]];
    if (sql.includes('from `subscription_license_pools`')) return { id: 4, subscription_id: 40, license_type_id: 6, purchased_quantity: 3, status: 'active' };
    if (sql.includes('from `subscriptions`')) return { status: 'active' };
    if (sql.includes('from `license_types`')) return { status: 'active', is_exclusive: 1 };
    if (sql.includes('from `employees`')) return { is_active: controls.employeeActive };
    if (sql.includes('select `license_pool_id` from `license_allocations`')) return { license_pool_id: 4 };
    if (sql.includes('select `id`, `status`, `employee_id`, `seat_number`')) {
      return { id: 17, status: controls.sourceStatus, seat_number: 2, employee_id: 9 };
    }
    if (sql.includes('`active_employee_id`')) return controls.duplicate ? { id: 18 } : undefined;
    if (sql.includes('SELECT CASE WHEN NOT EXISTS')) return [[{ seatNumber: controls.freeSeat }]];
    if (sql.startsWith('update `license_allocations`')) return 1;
    if (sql.startsWith('insert into `license_allocations`')) return [19];
    if (sql.startsWith('insert into `license_allocation_history`')) {
      if (controls.historyFailure) throw new Error('Fixture history failure');
      return [20];
    }
    if (sql.includes('from `license_allocations` as `a`')) return { id: bindings[0] };
    if (sql.includes('from `license_allocation_history` as `h`')) {
      return bindings[0] === 19 && queries.some(entry => entry.bindings.includes('reassigned'))
        ? [{ eventType: 'reassigned', remarks: 'Fixture move', previousStatus: null,
          newStatus: 'allocated', relatedAllocationId: 17, actorUserId: 2 }]
        : [];
    }
    assert.fail('Unexpected allocation query: ' + sql);
  } });
  return { service: createLicenseAllocationService(createLicenseAllocationRepository(() => db)), queries, controls, events };
}

test('a new allocation locks its pool, checks eligibility and duplicates, and saves history in the same transaction', async t => {
  const { service, controls, queries, events } = fixture(t);
  const input = { poolId: 4, employeeId: 7, effectiveDate: today, reason: 'Fixture assignment' };
  assert.deepEqual(await service.allocate(input, 2), { id: 19, history: [] });
  const [clock, pool, subscription, type, employee, existing, seat, allocation, history] = queries;
  assert.match(clock.sql, /UTC_DATE/u);
  assert.match(pool.sql, /for update/u);
  assert.ok([subscription, type, employee].every(query => /(?:for share|lock in share mode)/u.test(query.sql)));
  assert.match(existing.sql, /`exclusive_employee_id` = \?/u);
  assert.deepEqual(seat.bindings, [4, 4, 3]);
  assert.match(allocation.sql, /UTC_TIMESTAMP\(3\)/u);
  assert.ok(allocation.bindings.includes(today));
  assert.ok(allocation.bindings.includes(3));
  assert.deepEqual(history.bindings, [2, 'allocated', 19, 'allocated', null, null, 'Fixture assignment']);
  assert.deepEqual(events, ['commit']);

  for (const [field, value, code] of [
    ['freeSeat', null, 'LICENSE_POOL_FULL'],
    ['employeeActive', false, 'LICENSE_ALLOCATION_INELIGIBLE'],
    ['duplicate', true, 'LICENSE_ALLOCATION_DUPLICATE'],
  ]) {
    const initial = controls[field];
    controls[field] = value;
    queries.length = 0;
    await assert.rejects(() => service.allocate(input, 2), { status: 409, code });
    assert.ok(queries.every(query => !query.sql.startsWith('insert')));
    controls[field] = initial;
  }
});

test('scheduled allocations reserve seats and preserve the selected dates and optional notes', async t => {
  const { service, queries } = fixture(t);
  const input = { poolId: 4, employeeId: 7, allocationDate: '2026-11-25', effectiveDate: '2026-11-27',
    expiryDate: '2026-11-29', notes: 'Fixture notes', reason: 'Fixture reservation' };
  const invalid = { status: 400, code: 'INVALID_LICENSE_ALLOCATION' };
  for (const changes of [{ allocationDate: '2026-11-27' }, { effectiveDate: '2026-11-24' }, { expiryDate: today }]) {
    await assert.rejects(() => service.allocate({ ...input, ...changes }, 2), invalid);
  }
  assert.ok(queries.every(query => !query.sql.startsWith('insert')));
  await service.allocate(input, 2);
  const [allocation, history] = queries.filter(query => query.sql.startsWith('insert'));
  for (const value of ['2026-11-25 00:00:00.000', '2026-11-27', '2026-11-29', 'pending', 'Fixture notes']) {
    assert.ok(allocation.bindings.includes(value));
  }
  assert.deepEqual(history.bindings, [2, 'reserved', 19, 'pending', null, null, 'Fixture reservation']);
});

test('revoke uses the original current seat and supports pending; reassignment closes and reuses an allocated seat', async t => {
  const { service, controls, queries, events } = fixture(t);
  controls.sourceStatus = 'pending';
  assert.deepEqual(await service.revoke('17', { revocationDate: today, reason: 'Fixture revoke' }, 2), { id: 17, history: [] });
  assert.match(queries[1].sql, /from `subscription_license_pools`.*for update/u);
  assert.match(queries[2].sql, /from `license_allocations`.*for update/u);
  assert.match(queries[4].sql, /UTC_TIMESTAMP\(3\)/u);
  assert.deepEqual(queries[5].bindings, [2, 'revoked', 17, 'revoked', 'pending', null, 'Fixture revoke']);
  const move = { employeeId: 7, effectiveDate: today, reason: 'Fixture move' };

  queries.length = 0;
  await assert.rejects(() => service.reassign('17', move, 2), { status: 409, code: 'LICENSE_ALLOCATION_CLOSED' });
  assert.ok(queries.every(query => !/^(update|insert)/u.test(query.sql)));
  controls.sourceStatus = 'allocated';

  queries.length = 0;
  assert.deepEqual(await service.reassign('17', move, 2), {
    id: 19,
    history: [{ eventType: 'reassigned', remarks: 'Fixture move', previousStatus: null, newStatus: 'allocated',
      actorUserId: 2, reassignmentDirection: 'from', relatedAllocationId: 17 }],
  });
  const writes = queries.filter(query => /^(update|insert)/u.test(query.sql));
  assert.equal(writes.length, 3);
  assert.match(writes[0].sql, /^update `license_allocations`/u);
  assert.match(writes[1].sql, /^insert into `license_allocations`/u);
  assert.ok(writes[1].bindings.includes(2));
  assert.deepEqual(writes[2].bindings,
    [2, 'reassigned', 17, 'revoked', 'allocated', 19, 'Fixture move',
      2, 'reassigned', 19, 'allocated', null, 17, 'Fixture move']);
  assert.ok(queries.every(query => !query.sql.includes('SELECT CASE WHEN NOT EXISTS')));
  assert.deepEqual(events, ['commit', 'rollback', 'commit']);

  controls.historyFailure = true;
  await assert.rejects(() => service.reassign('17', move, 2), /Fixture history failure/u);
  assert.equal(events.at(-1), 'rollback');
});

test('legacy reassignment references remain readable without inventing statuses or an actor', () => {
  const event = {
    eventType: 'reassigned', remarks: '[allocation:to:19]\nLegacy move',
    previousStatus: null, newStatus: null, relatedAllocationId: null, actorUserId: null,
  };
  assert.deepEqual(readHistoryRelation(event), {
    ...event, remarks: 'Legacy move', reassignmentDirection: 'to', relatedAllocationId: 19,
  });
  assert.equal(event.remarks, '[allocation:to:19]\nLegacy move');
});
