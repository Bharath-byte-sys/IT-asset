'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { ruleForMonth, splitUnverifiedEstimate } = require('../src/modules/finance/unverified-estimate-allocation.js');

const estimate = { currency: 'INR', amount: '1000.00' };
const rule = (method, targets, effectiveFrom = '2026-01-01', effectiveTo = null, extra = {}) =>
  ({ id: method + effectiveFrom, method, targets, effectiveFrom, effectiveTo, ...extra });

test('an estimate without a rule stays unattributed even with an owning department', () => {
  for (const owningDepartmentId of ['13', null]) {
    const result = splitUnverifiedEstimate(estimate, { month: '2026-12', rules: [], owningDepartmentId });
    assert.deepEqual(result, { basis: 'none', method: null, ruleId: null, lines: [],
      unattributedAmount: '1000.00', issue: 'ALLOCATION_RULE_UNAVAILABLE' });
  }
  const dedicated = splitUnverifiedEstimate(estimate, { month: '2026-12', rules: [rule('dedicated', [])], owningDepartmentId: 13 });
  assert.deepEqual(dedicated.lines, [{ departmentId: 13, percentage: '100.0000', amount: '1000.00' }]);
});

test('equal and percentage rules add up exactly', () => {
  const equal = splitUnverifiedEstimate({ currency: 'INR', amount: '100.00' }, { month: '2026-12', owningDepartmentId: 1,
    rules: [rule('equal', [{ departmentId: 1 }, { departmentId: 2 }, { departmentId: 3 }])] });
  assert.deepEqual(equal.lines.map(line => line.amount), ['33.33', '33.33', '33.34']);
  assert.equal(equal.unattributedAmount, '0.00');
  const percent = splitUnverifiedEstimate(estimate, { month: '2026-12', owningDepartmentId: 1,
    rules: [rule('percentage', [{ departmentId: 57, percentage: '60.0000' }, { departmentId: 61, percentage: '40.0000' }])] });
  assert.deepEqual(percent.lines.map(line => line.amount), ['600.00', '400.00']);
  const partial = splitUnverifiedEstimate(estimate, { month: '2026-12', owningDepartmentId: 1,
    rules: [rule('percentage', [{ departmentId: 57, percentage: '25.0000' }])] });
  assert.equal(partial.unattributedAmount, '750.00');

  const lowValue = splitUnverifiedEstimate({ currency: 'INR', amount: '0.02' }, { month: '2026-12',
    rules: [rule('equal', [1, 2, 3, 4].map(departmentId => ({ departmentId })))] });
  assert.deepEqual(lowValue.lines.map(line => line.amount), ['0.01', '0.01', '0.00', '0.00']);
  assert.equal(lowValue.unattributedAmount, '0.00');
});

test('seat rules, manual mismatches and rules outside the month are not guessed', () => {
  const seats = splitUnverifiedEstimate(estimate, { month: '2026-12', owningDepartmentId: 1, rules: [rule('seat_based', [])] });
  assert.equal(seats.issue, 'SEAT_BASIS_UNAVAILABLE');
  assert.equal(seats.unattributedAmount, '1000.00');
  const manual = splitUnverifiedEstimate(estimate, { month: '2026-12', owningDepartmentId: 1,
    rules: [rule('manual', [{ departmentId: 2, amount: '1000.00' }], '2026-01-01', null, { currency: 'USD' })] });
  assert.equal(manual.issue, 'MANUAL_CURRENCY_MISMATCH');
  const ended = splitUnverifiedEstimate(estimate, { month: '2026-12', owningDepartmentId: 9,
    rules: [rule('equal', [{ departmentId: 1 }, { departmentId: 2 }], '2026-01-01', '2026-11-30')] });
  assert.equal(ended.basis, 'none');
  assert.equal(ended.issue, 'ALLOCATION_RULE_UNAVAILABLE');
  assert.equal(ruleForMonth([rule('dedicated', [], '2026-12-05', '2027-01-09')], '2026-12').method, 'dedicated');
});
