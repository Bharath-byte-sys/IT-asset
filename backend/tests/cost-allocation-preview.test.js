'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { calendarMonth } = require('../src/modules/finance/cost-calculation.service.js');
const { calculateCostAllocationPreview } = require('../src/modules/finance/cost-allocation-preview.service.js');
const { buildDailySeatUsage } = require('../src/modules/finance/cost-allocation-seat-history.js');

const month = '2026-12';
const starts = month + '-01';
const ends = month + '-31';
const organization = (departmentId, departmentName) => ({
  departmentId, departmentName, divisionId: departmentId + 10, divisionName: 'Division ' + departmentId,
  buhId: departmentId + 20, buhName: 'BUH ' + departmentId,
});
const engineering = organization(1, 'Engineering');
const it = organization(2, 'IT');
const operations = organization(3, 'Operations');
const organizations = new Map([engineering, it, operations].map(item => [item.departmentId, item]));
const subscription = { id: 1, owningDepartmentId: 1, costCenterId: 9 };
const period = { id: 1, currency: 'INR', quantity: 100, billingCycle: 'monthly', pricingModel: 'per_seat',
  monthlyEquivalent: '10000.00', effectiveFrom: starts };
const allDays = calendarMonth(month);
const book = (method, options = {}) => ({ id: 1, method, effectiveFrom: starts, effectiveTo: null, targets: [], ...options });
const targets = [{ departmentId: 1 }, { departmentId: 2 }, { departmentId: 3 }];
const rows = (items, pending = 0, unknown = 0) => ({ allocated: items.map(([org, count]) => ({ organization: org, count })), pending, unknown });
const usageByDay = (make, window = allDays) => new Map(Array.from({ length: window.calendarDays }, (_, offset) =>
  [window.first + offset, typeof make === 'function' ? make(offset) : make]));

function preview(method, options = {}) {
  return calculateCostAllocationPreview({
    subscription, month, periods: [period], rules: [book(method)], organizations, asOf: '2027-01-01', ...options,
  });
}

function datedPool(purchased, usage, window = allDays) {
  const pool = { poolId: 3, licenseType: 'Named seats', status: 'active', purchased, capacitySource: 'saved_pool' };
  return {
    poolStatesByDay: usageByDay([pool], window),
    usageByDay: usageByDay({ ...usage, byPool: new Map([[pool.poolId, usage]]) }, window),
  };
}

function allocated(result) {
  return result.lines.filter(line => line.bucket === 'allocated').map(line => [line.departmentName, line.amount]);
}

test('dedicated attribution assigns the complete recognized cost and retains only the owning Cost Center', () => {
  const detail = preview('dedicated');
  assert.deepEqual(allocated(detail), [['Engineering', '10000.00']]);
  assert.equal(detail.lines[0].costCenterId, 9);
  assert.equal(detail.seatSnapshot, null);
  assert.equal(detail.lines[0].buhId, 21);
  assert.equal(detail.lines[0].divisionId, 11);
  assert.equal(detail.totals[0].reconciled, true);
  assert.deepEqual(detail.issues, []);
});

test('shared per-seat allocates using purchased seats and keeps unused and pending costs separate', () => {
  const verified = rows([[engineering, 40], [it, 25], [operations, 20]]);
  const detail = preview('seat_based', { usageByDay: usageByDay(verified) });
  assert.deepEqual(allocated(detail), [['Engineering', '4000.00'], ['IT', '2500.00'], ['Operations', '2000.00']]);
  assert.deepEqual(detail.totals, [{
    currency: 'INR', recognizedAmount: '10000.00', allocatedAmount: '8500.00', unusedAmount: '1500.00',
    pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true,
  }]);
  const pending = preview('seat_based', datedPool(100, { ...verified, pending: 5 }));
  assert.equal(pending.totals[0].pendingAmount, '500.00');
  assert.equal(pending.totals[0].unusedAmount, '1000.00');
  const { asOf, currency, purchased, allocated: assigned, pending: reserved, occupied, available, monthlyCostPerSeat,
    pools, utilizationPercentage } = pending.seatSnapshot;
  assert.deepEqual([asOf, currency, purchased, assigned, reserved, occupied, available, monthlyCostPerSeat, utilizationPercentage],
    [ends, 'INR', 100, 85, 5, 90, 10, '100.00', 85]);
  assert.deepEqual(pools.map(row => [row.poolId, row.assigned, row.pending, row.available]), [[3, 85, 5, 10]]);
  assert.ok(pending.lines.filter(line => line.bucket === 'pending').every(line => !line.departmentId));
});

test('an opening price for one seat does not shrink recorded capacity across two empty pools', () => {
  const usage = rows([]);
  const dated = datedPool(1, usage);
  const additionalPool = { poolId: 4, licenseType: 'Additional seats', status: 'active', purchased: 2,
    capacitySource: 'saved_pool' };
  for (const pools of dated.poolStatesByDay.values()) {
    if (!pools.includes(additionalPool)) pools.push(additionalPool);
  }
  const result = preview('seat_based', {
    ...dated, periods: [{ ...period, quantity: 1, currency: 'USD', monthlyEquivalent: '10.00' }],
    periodLinks: new Map([[period.id, new Set([3])]]),
  });
  const { purchased, allocated: assigned, pending, occupied, available, pools } = result.seatSnapshot;
  assert.deepEqual([purchased, assigned, pending, occupied, available], [3, 0, 0, 0, 3]);
  assert.deepEqual(pools.map(pool => [pool.available, pool.financial?.monthlyEquivalent]), [[1, '10.00'], [2, undefined]]);
  assert.deepEqual(result.totals, [{
    currency: 'USD', recognizedAmount: '10.00', allocatedAmount: '0.00', unusedAmount: '10.00',
    pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true,
  }]);
});

test('fixed equal, percentage and license-based methods distribute according to their recorded weights', () => {
  const fixed = { ...period, pricingModel: 'fixed' };
  const equal = preview('equal', { periods: [fixed], rules: [book('equal', { targets })] });
  assert.deepEqual(allocated(equal), [['Engineering', '3333.34'], ['IT', '3333.33'], ['Operations', '3333.33']]);
  const percentage = preview('percentage', { periods: [fixed], rules: [book('percentage', { targets: [
    { departmentId: 1, percentage: '55.5555' }, { departmentId: 2, percentage: '44.4445' },
  ] })] });
  assert.deepEqual(allocated(percentage), [['Engineering', '5555.55'], ['IT', '4444.45']]);
  const license = preview('license_based', { periods: [fixed], rules: [book('license_based', { targets })],
    ...datedPool(100, rows([[engineering, 40], [it, 30]], 10)) });
  assert.deepEqual(allocated(license), [['Engineering', '5000.00'], ['IT', '3750.00']]);
  assert.equal(license.totals[0].pendingAmount, '1250.00');
  assert.equal(license.totals[0].unusedAmount, '0.00');
  assert.equal(license.totals[0].reconciled, true);
  assert.equal(license.seatSnapshot.allocated, 70);
  assert.equal(license.seatSnapshot.purchased, 100);
  assert.equal(license.seatSnapshot.available, 20);
  assert.equal(license.seatSnapshot.monthlyCostPerSeat, null);
  assert.equal(equal.seatSnapshot, null);
});

test('fixed equal and percentage rounding preserve monthly department totals and each financial period', () => {
  const fixed = { ...period, pricingModel: 'fixed', monthlyEquivalent: '0.02' };
  const periods = [{ ...fixed, effectiveTo: '2026-12-15' },
    { ...fixed, id: 2, effectiveFrom: '2026-12-16' }];
  for (const method of ['equal', 'percentage']) {
    const departments = targets.slice(0, 2).map(target => method === 'equal' ? target : { ...target, percentage: '50.0000' });
    const result = preview(method, { periods, rules: [book(method, { targets: departments })] });
    assert.deepEqual(result.lines.map(line => [line.financialPeriodId, line.departmentId, line.amount]), [
      [1, 1, '0.01'], [2, 2, '0.01'],
    ], method);
    assert.equal(result.totals[0].recognizedAmount, '0.02');
    assert.equal(result.totals[0].allocatedAmount, '0.02');
    assert.equal(result.totals[0].reconciled, true);
  }
});

test('fixed shared preview uses saved subscription pricing only when the period has no pricing model', () => {
  const options = {
    periods: [{ ...period, pricingModel: null }],
    rules: [book('equal', { targets: targets.slice(0, 2) })],
  };
  const confirmed = { ...subscription, pricingModel: 'fixed' };
  assert.deepEqual(allocated(preview('equal', { ...options, subscription: confirmed })), [
    ['Engineering', '5000.00'], ['IT', '5000.00'],
  ]);
  const unconfirmed = preview('equal', options);
  const perSeat = preview('equal', { ...options, subscription: confirmed, periods: [period] });
  for (const result of [unconfirmed, perSeat]) {
    assert.equal(result.totals[0].unattributedAmount, '10000.00');
    assert.ok(result.issues.some(issue => issue.code === 'ALLOCATION_PRICING_MODEL_MISMATCH'));
  }
});

test('fixed license-based cost follows dated usage and leaves zero usage unattributed', () => {
  const periods = [{ ...period, pricingModel: 'fixed' }];
  const rules = [book('license_based', { targets })];
  const transfer = preview('license_based', { periods, rules,
    usageByDay: usageByDay(offset => rows([[offset < 15 ? engineering : it, 1]])) });
  assert.deepEqual(allocated(transfer), [['Engineering', '4838.71'], ['IT', '5161.29']]);
  assert.equal(transfer.totals[0].allocatedAmount, '10000.00');
  assert.equal(transfer.totals[0].unusedAmount, '0.00');
  assert.equal(transfer.totals[0].reconciled, true);
  const empty = preview('license_based', { periods, rules, ...datedPool(100, rows([])) });
  assert.deepEqual(allocated(empty), []);
  assert.equal(empty.totals[0].unattributedAmount, '10000.00');
  assert.equal(empty.totals[0].unusedAmount, '0.00');
  assert.equal(empty.totals[0].reconciled, true);
  assert.ok(empty.issues.some(issue => issue.code === 'NO_RECORDED_SEAT_USAGE'));
});

test('manual amounts reconcile exactly across financial periods with mid-month price changes', () => {
  const fixed = { ...period, pricingModel: 'fixed', monthlyEquivalent: '3100.00' };
  const rules = [book('manual', { effectiveTo: ends, targets: [
    { departmentId: 1, amount: '3333.33' }, { departmentId: 2, amount: '1366.67' },
  ] })];
  const periods = [{ ...fixed, effectiveTo: '2026-12-15' },
    { ...fixed, id: 2, effectiveFrom: '2026-12-16', monthlyEquivalent: '6200.00' }];
  const manual = preview('manual', { periods, rules });
  assert.deepEqual(manual.financialPeriodIds, [1, 2]);
  assert.deepEqual(manual.lines.map(line => [line.financialPeriodId, line.departmentId, line.amount]), [
    [1, 1, '1063.83'], [1, 2, '436.17'], [2, 1, '2269.50'], [2, 2, '930.50'],
  ]);
  assert.equal(manual.totals[0].recognizedAmount, '4700.00');
  assert.equal(manual.totals[0].reconciled, true);
  const mismatch = preview('manual', { periods, rules: [{ ...rules[0], targets: [{ departmentId: 1, amount: '4699.99' }] }] });
  assert.equal(mismatch.totals[0].unattributedAmount, '4700.00');
  assert.ok(mismatch.issues.some(issue => issue.code === 'MANUAL_ALLOCATION_MISMATCH'));
});

test('historic organization transfer and actual pending activation divide a partial service window', () => {
  const activeMembership = (employeeId, org, from, to) => ({ employeeId, ...org, effectiveFrom: from, effectiveTo: to });
  const daily = buildDailySeatUsage({
    ...allDays,
    allocations: [
      { id: 1, poolId: 3, seatNumber: 1, employeeId: 1, allocatedDate: starts, effectiveDate: starts },
      { id: 2, poolId: 3, seatNumber: 2, employeeId: 2, allocatedDate: '2026-12-10', effectiveDate: '2026-12-11' },
    ],
    events: [
      { allocationId: 1, eventType: 'allocated', newStatus: 'allocated', occurredDate: starts },
      { allocationId: 2, eventType: 'reserved', newStatus: 'pending', occurredDate: '2026-12-10' },
      { allocationId: 2, eventType: 'activated', previousStatus: 'pending', newStatus: 'allocated', occurredDate: '2026-12-13' },
    ],
    memberships: [
      activeMembership(1, engineering, starts, '2026-12-13'), activeMembership(1, operations, '2026-12-13', null),
      activeMembership(2, it, starts, null),
    ],
  });
  const result = preview('seat_based', { periods: [{ ...period, monthlyEquivalent: '6200.00', quantity: 2,
    serviceStart: '2026-12-10', serviceEnd: '2026-12-15' }], usageByDay: daily });
  assert.deepEqual(allocated(result), [['Engineering', '300.00'], ['IT', '300.00'], ['Operations', '300.00']]);
  assert.deepEqual(result.totals, [{
    currency: 'INR', recognizedAmount: '1200.00', allocatedAmount: '900.00', unusedAmount: '0.00',
    pendingAmount: '300.00', unattributedAmount: '0.00', reconciled: true,
  }]);
});

test('the preview preserves organization-history gaps and future seat days without attributing to current staff', () => {
  const previousMonth = '2026-11';
  const window = calendarMonth(previousMonth);
  const result = preview('seat_based', {
    month: previousMonth, asOf: '2026-11-27',
    periods: [{ ...period, monthlyEquivalent: '3000.00', quantity: 1, effectiveFrom: '2026-11-26' }],
    rules: [{ ...book('seat_based'), effectiveFrom: '2026-11-01' }],
    ...datedPool(1, rows([[engineering, 1]]), window),
  });
  assert.deepEqual(allocated(result), [['Engineering', '100.00']]);
  assert.equal(result.totals[0].unattributedAmount, '400.00');
  assert.equal(result.totals[0].recognizedAmount, '500.00');
  assert.equal(result.seatSnapshot.asOf, '2026-11-27');
  assert.equal(result.seatSnapshot.available, 0);
  assert.deepEqual(result.issues.map(issue => issue.code), ['ORGANIZATION_HISTORY_UNAVAILABLE', 'SEAT_HISTORY_UNAVAILABLE']);
});

test('without a saved rule, assigned seats allocate the cost; only the live preview projects today\'s seats to month end', () => {
  const fixed = { ...period, pricingModel: 'fixed', quantity: 5 };
  const options = { periods: [fixed], rules: [], defaultBasis: 'seats', asOf: '2026-12-10',
    ...datedPool(5, rows([[engineering, 2], [it, 1]])) };
  const recorded = calculateCostAllocationPreview({ subscription, month, organizations, ...options });
  assert.deepEqual(recorded.lines.filter(line => line.bucket === 'allocated').map(line => line.method), ['license_based', 'license_based']);
  assert.equal(recorded.totals[0].allocatedAmount, '3225.81');
  assert.equal(recorded.totals[0].unattributedAmount, '6774.19');
  assert.ok(!recorded.issues.some(issue => issue.code === 'PROJECTED_FROM_TODAY'));

  const live = calculateCostAllocationPreview({ subscription, month, organizations, ...options, projectRemainingDays: true });
  assert.deepEqual(allocated(live), [['Engineering', '6666.67'], ['IT', '3333.33']]);
  assert.equal(live.totals[0].unattributedAmount, '0.00');
  assert.ok(live.totals[0].reconciled);
  assert.deepEqual(live.issues.map(issue => issue.code), ['PROJECTED_FROM_TODAY']);
});

test('without a rule, seats or recorded users, the owning department carries the whole cost', () => {
  const result = calculateCostAllocationPreview({ subscription, month, organizations, periods: [period], rules: [],
    defaultBasis: 'owner', asOf: '2026-12-10', ...datedPool(100, rows([])) });
  assert.deepEqual(allocated(result), [['Engineering', '10000.00']]);
  assert.equal(result.lines[0].method, 'dedicated');
  assert.equal(result.totals[0].unusedAmount, '0.00');
  assert.ok(result.totals[0].reconciled);
  assert.deepEqual(result.issues, []);
});

test('overlapping rules and missing or invalid configurations flag issues while keeping recognized cost reconciled', () => {
  const fixed = { ...period, pricingModel: 'fixed' };
  const rule = book('percentage', { targets: [{ departmentId: 1, percentage: '99' }] });
  const invalid = preview('percentage', { periods: [fixed], rules: [rule] });
  assert.equal(invalid.issues[0].code, 'INVALID_RULE_PERCENTAGES');
  const overlap = preview('percentage', { periods: [fixed], rules: [rule, { ...rule, id: 2 }] });
  assert.equal(overlap.issues[0].code, 'OVERLAPPING_RULES');
  assert.equal(overlap.totals[0].unattributedAmount, '10000.00');
  assert.ok(overlap.totals[0].reconciled);
  const noRule = preview('dedicated', { rules: [] });
  assert.equal(noRule.issues[0].code, 'ALLOCATION_RULE_UNAVAILABLE');
});
