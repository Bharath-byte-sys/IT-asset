'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const { advanceLicenseAllocationLifecycle } = require('../src/modules/licenses/license-allocation-lifecycle.js');
const { createLicenseExitService } = require('../src/modules/licenses/license-exit.service.js');

const today = '2026-11-26';

test('the lifecycle rechecks current eligibility, activates due reservations and expires occupied assignments once', async t => {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const db = table => compiler(table);
  db.raw = (...args) => compiler.raw(...args);
  db.transaction = async (work, options) => {
    assert.deepEqual(options, { isolationLevel: 'read committed' });
    return work(db);
  };

  const enrolled = new Map([
    [1, { status: 'pending', employee_id: 31, effectiveDate: today }],
    [2, { status: 'allocated', employee_id: 32, expiryDate: '2026-11-25' }],
    [3, { status: 'pending', employee_id: 33, effectiveDate: today, pending_deallocation: true }],
    [4, { status: 'allocated', employee_id: 34, expiryDate: today }],
    [5, { status: 'pending', employee_id: 35, effectiveDate: today }],
  ]);
  const events = [];
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    if (sql.startsWith('SELECT CAST(UTC_DATE()')) return [[{ today }]];
    if (sql.includes('from `license_allocations` as `a`')) {
      assert.match(sql, /`a`\.`pending_deallocation` = \?/u);
      assert.match(sql, /`e`\.`exit_date` is null/u);
      return [...enrolled].map(([id]) => ({ id, poolId: 9 }));
    }
    if (sql.includes('from `subscription_license_pools`')) {
      assert.match(sql, /for update/u);
      return { status: 'active', subscription_id: 8, license_type_id: 7 };
    }
    if (sql.includes('from `subscriptions`') || sql.includes('from `license_types`')) return { status: 'active' };
    if (sql.includes('from `employees`')) return { is_active: bindings[0] !== 35, exit_date: null };
    if (sql.includes('from `license_allocations`')) return enrolled.get(bindings[0]);
    if (sql.startsWith('update `license_allocations`')) {
      const row = enrolled.get(bindings.at(-2));
      assert.equal(query._single.update.pending_deallocation, false);
      row.pending_deallocation = false;
      row.status = query._single.update.status;
      return 1;
    }
    if (sql.startsWith('insert into `license_allocation_history`')) {
      assert.equal(bindings[0], null);
      events.push({ id: bindings[2], eventType: bindings[1], newStatus: bindings[3], previousStatus: bindings[4] });
      return [1];
    }
    assert.fail('Unexpected lifecycle query ' + sql);
  } });

  assert.deepEqual(await advanceLicenseAllocationLifecycle(db), { activated: 1, expired: 1 });
  assert.deepEqual(await advanceLicenseAllocationLifecycle(db), { activated: 0, expired: 0 });
  assert.deepEqual(events, [
    { id: 1, eventType: 'activated', previousStatus: 'pending', newStatus: 'allocated' },
    { id: 2, eventType: 'expired', previousStatus: 'allocated', newStatus: 'expired' },
  ]);
  assert.deepEqual([...enrolled.values()].map(row => row.status), ['allocated', 'expired', 'pending', 'allocated', 'pending']);
});

test('Exit Queue filters nested allocations and retains the full Revoke All count', async t => {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const db = table => compiler(table);
  db.raw = (...args) => compiler.raw(...args);
  db.transaction = async (work, options) => {
    assert.deepEqual(options, { readOnly: true });
    return work(db);
  };
  const entries = [
    { id: 1, employeeId: 88, status: 'pending', pendingDeallocation: true },
    { id: 2, employeeId: 88, status: 'allocated', pendingDeallocation: true },
  ];
  let filter;
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    if (sql.includes('as ' + quoted('employeesAwaitingDeallocation'))) {
      assert.match(sql, /count\(distinct `a`\.`employee_id`\)/iu);
      assert.match(sql, /\x60e\x60\.\x60exit_date\x60 is not null/u);
      assert.deepEqual(bindings, [true, 'pending', 'allocated', 1]);
      return { employeesAwaitingDeallocation: '1', outstandingLicenses: '2', assignedLicenses: '1', pendingReservations: '1' };
    }
    if (sql.includes('from ' + quoted('employees') + ' as ' + quoted('e'))) {
      assert.ok(sql.includes(quoted('flagged') + '.' + quoted('status') + (filter ? ' = ?' : ' in (?, ?)')));
      if (filter) assert.ok(bindings.includes(filter));
      if (sql.startsWith('select count(')) return { total: '1' };
      assert.ok(sql.includes(quoted('employee_open') + '.' + quoted('status') + ' in (?, ?)'));
      return [{ employeeId: 88, totalOutstandingCount: '2' }];
    }
    if (sql.includes('from ' + quoted('license_allocations') + ' as ' + quoted('a'))) {
      assert.ok(sql.includes(quoted('a') + '.' + quoted('status') + (filter ? ' = ?' : ' in (?, ?)')));
      if (filter) assert.deepEqual(bindings, [true, filter, 88]);
      return entries.filter(item => !filter || item.status === filter);
    }
    assert.fail('Unexpected exit queue query ' + sql);
  } });
  function quoted(name) {
    const delimiter = String.fromCharCode(96);
    return delimiter + name + delimiter;
  }

  const exit = createLicenseExitService(() => db);
  for (filter of [undefined, 'pending', 'allocated']) {
    const expected = entries.filter(item => !filter || item.status === filter);
    const result = await exit.list(filter ? { status: filter } : {});
    assert.deepEqual(result, {
      items: [{ employeeId: 88, totalOutstandingCount: 2, outstandingCount: expected.length, allocations: expected }],
      total: 1, page: 1, pageSize: 15,
      summary: { employeesAwaitingDeallocation: 1, outstandingLicenses: 2, assignedLicenses: 1, pendingReservations: 1 },
    });
  }
});

test('explicit employee exit flags open rows and bulk revocation rolls back on a late failure and is repeatable', async t => {
  const compiler = knex({ client: 'mysql2' });
  t.after(() => compiler.destroy());
  const db = table => compiler(table);
  db.raw = (...args) => compiler.raw(...args);
  db.ref = column => compiler.ref(column);
  let data = {
    employee: { exitDate: null, is_active: false, exit_remarks: null },
    allocations: [
      { id: 1, pool: 12, status: 'pending', pendingDeallocation: false },
      { id: 2, pool: 15, status: 'allocated', pendingDeallocation: false },
      { id: 3, pool: 12, status: 'revoked', pendingDeallocation: false },
    ],
    events: [],
  };
  let failHistory = false;
  let pendingClearance;
  let priorReturnFinding;
  let outstandingCustody = [];
  const poolLocks = [];
  db.transaction = async (work, options) => {
    assert.deepEqual(options, { isolationLevel: 'read committed' });
    const previous = structuredClone(data);
    try {
      return await work(db);
    } catch (error) {
      data = previous;
      throw error;
    }
  };
  compiler.client.runner = query => ({ async run() {
    const { sql, bindings } = query.toSQL();
    const open = data.allocations.filter(item => ['pending', 'allocated'].includes(item.status));
    const flagged = open.filter(item => item.pendingDeallocation);
    if (sql.startsWith('SELECT CAST(UTC_DATE()')) return [[{ today }]];
    if (sql.includes('from `roles`')) return [{ id: 1 }];
    if (sql.includes('from `users`')) return undefined;
    if (sql.includes('from `employees`')) return { ...data.employee, exit_date: data.employee.exitDate };
    if (sql.startsWith('select `r`.`id` from `asset_returns`')) {
      assert.match(sql, /not exists .*employee_asset_clearance_items/u);
      return priorReturnFinding;
    }
    if (sql.includes('from `employee_asset_clearances`')) {
      assert.match(sql, /for update/u);
      return pendingClearance;
    }
    if (sql.includes('from `asset_assignments`')) {
      assert.match(sql, /for update/u);
      return outstandingCustody;
    }
    if (sql.startsWith('update `employees`')) {
      const patch = query._single.update;
      data.employee = { ...patch, exitDate: patch.exit_date };
      return 1;
    }
    if (sql.startsWith('select distinct `license_pool_id`')) {
      assert.match(sql, /`employee_id` = \?.*pending_deallocation/u);
      return [...new Set(flagged.map(item => item.pool))].map(id => ({ license_pool_id: id }));
    }
    if (sql.includes('from `subscription_license_pools`')) {
      assert.match(sql, /for update/u);
      poolLocks.push(bindings[0]);
      return { id: bindings[0] };
    }
    if (sql.includes('from `license_allocations`')) {
      assert.match(sql, /for update/u);
      return flagged;
    }
    if (sql.startsWith('update `license_allocations`')) {
      const patch = query._single.update;
      if (patch.pending_deallocation && !patch.status) {
        for (const item of open) item.pendingDeallocation = true;
        return open.length;
      }
      const item = flagged.find(item => item.id === bindings.at(-4));
      assert.ok(item);
      assert.equal(patch.pending_deallocation, false);
      assert.equal(patch.status, 'revoked');
      item.pendingDeallocation = false;
      item.status = 'revoked';
      return 1;
    }
    if (sql.startsWith('insert into `license_allocation_history`')) {
      if (failHistory) throw new Error('Fixture history failure');
      data.events.push(...query._single.insert);
      return [9];
    }
    assert.fail('Unexpected exit query ' + sql);
  } });

  const exit = createLicenseExitService(() => db);
  const reclaim = { revocationDate: today, reason: 'Employee exit' };
  await assert.rejects(() => exit.revokeAll('88', { revocationDate: today }, '9'), { status: 400 });
  await assert.rejects(() => exit.revokeAll('88', { ...reclaim, reason: ' ' }, '9'), { status: 400 });
  await assert.rejects(() => exit.revokeAll('88', reclaim, '9'), { status: 409, code: 'LICENSE_EMPLOYEE_EXIT_REQUIRED' });
  await assert.rejects(() => exit.markExited('88', { exitDate: '2026-11-27', remarks: 'Fixture exit' }, '9'), { status: 400 });
  const exitDetails = { exitDate: today, remarks: 'Fixture exit' };
  outstandingCustody = [{ id: '100' }];
  await assert.rejects(() => exit.markExited('88', exitDetails, '9'), { status: 409, code: 'ASSET_CLEARANCE_OUTSTANDING' });
  assert.equal(data.employee.exitDate, null);
  assert.ok(data.allocations.every(row => !row.pendingDeallocation));
  outstandingCustody = [];
  pendingClearance = { id: 12 };
  await assert.rejects(() => exit.markExited('88', exitDetails, '9'), { status: 409, code: 'ASSET_CLEARANCE_PENDING' });
  assert.equal(data.employee.exitDate, null);
  pendingClearance = undefined;

  priorReturnFinding = { id: 21 };
  await assert.rejects(() => exit.markExited('88', exitDetails, '9'), {
    status: 409, code: 'ASSET_CLEARANCE_OUTSTANDING', message: /recorded missing or damaged/u,
  });
  assert.equal(data.employee.exitDate, null);
  priorReturnFinding = undefined;

  const result = await exit.markExited('88', exitDetails, '9');
  assert.deepEqual(result, { employeeId: 88, exitDate: today, flaggedAllocations: 2 });
  assert.equal(data.employee.exited_by_user_id, 9);
  assert.deepEqual(data.allocations.map(row => [row.status, row.pendingDeallocation]),
    [['pending', true], ['allocated', true], ['revoked', false]]);
  assert.deepEqual(data.events, []);
  pendingClearance = { id: 13 };
  assert.deepEqual(await exit.markExited('88', exitDetails, '9'), { employeeId: 88, exitDate: today, flaggedAllocations: 0 });

  failHistory = true;
  await assert.rejects(() => exit.revokeAll('88', reclaim, '9'), /Fixture history failure/u);
  assert.deepEqual(data.allocations.map(row => row.status), ['pending', 'allocated', 'revoked']);
  assert.deepEqual(data.events, []);
  failHistory = false;
  assert.deepEqual(await exit.revokeAll('88', reclaim, '9'), { reclaimedCount: 2 });
  assert.deepEqual(await exit.revokeAll('88', reclaim, '9'), { reclaimedCount: 0 });
  assert.deepEqual(poolLocks, [12, 15, 12, 15]);
  assert.deepEqual(data.allocations.map(row => row.status), ['revoked', 'revoked', 'revoked']);
  assert.deepEqual(data.events.map(event => [event.license_allocation_id, event.actor_user_id, event.event_type,
    event.previous_status, event.new_status, event.remarks]),
  [[1, 9, 'revoked', 'pending', 'revoked', 'Employee exit'], [2, 9, 'revoked', 'allocated', 'revoked', 'Employee exit']]);
});
