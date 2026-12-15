'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { confirmEmployeeAllocation, readEmployeeAllocation, readEmployeeQuery } = require('../src/modules/licenses/license-bulk-employee-allocation.js');

test('bulk department lookups read a pool and a list of departments', () => {
  assert.deepEqual(readEmployeeQuery({ poolId: '7', departmentIds: '3,4' }), { poolId: 7, departmentIds: [3, 4] });
  assert.deepEqual(readEmployeeQuery({ departmentIds: ['5'] }), { poolId: null, departmentIds: [5] });
  for (const query of [{ departmentIds: '' }, { departmentIds: '3,3' }, { departmentIds: 'x' }, { departmentIds: '1', other: '1' }]) {
    assert.throws(() => readEmployeeQuery(query), { status: 400 });
  }
});

test('bulk allocation needs distinct employees, a reason and valid dates', () => {
  const input = readEmployeeAllocation({ poolId: 9, employeeIds: [1, '2'], effectiveDate: '2026-12-15', reason: ' Rollout ' }, '4');
  assert.deepEqual(input, { poolId: 9, employeeIds: [1, 2], effectiveDate: '2026-12-15', expiryDate: null,
    reason: 'Rollout', notes: null, actorUserId: 4 });
  const base = { poolId: 9, employeeIds: [1], effectiveDate: '2026-12-15', reason: 'Rollout' };
  for (const body of [{ ...base, employeeIds: [] }, { ...base, employeeIds: [1, 1] }, { ...base, reason: '' },
    { ...base, expiryDate: '2026-12-01' }, { ...base, seatNumber: 1 }]) {
    assert.throws(() => readEmployeeAllocation(body, 4), { status: 400 });
  }
});

test('bulk allocation refuses more employees than free seats before saving any', async () => {
  let saved = 0;
  await assert.rejects(confirmEmployeeAllocation({}, { poolId: 9, employeeIds: [1, 2, 3] }, {}, {
    lockPool: async () => ({ id: 9, purchased_quantity: 4 }),
    occupiedSeats: async () => 2,
    allocateOne: async () => { saved += 1; },
  }), { status: 409, code: 'LICENSE_POOL_FULL' });
  assert.equal(saved, 0);
});
