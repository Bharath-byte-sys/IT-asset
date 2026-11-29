'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  calculateDemoSnapshot, createCostAllocationDemoService, summarizeSeats,
} = require('../src/modules/cost-allocation/cost-allocation-demo.service.js');

const engineering = {
  departmentId: 7, departmentName: 'Engineering', divisionId: 2, divisionName: 'Engineering', buhId: 4, buhName: 'BUH 4',
};
const it = {
  departmentId: 8, departmentName: 'IT', divisionId: 3, divisionName: 'Technology', buhId: 5, buhName: 'BUH 5',
};
const snapshot = {
  id: 48, subscriptionName: 'Sample original subscription', owningDepartmentId: null, asOf: '2026-11-27',
  defaultMonthlyCost: '12000.00', costCenterId: null, costCenterName: null, costCenterCode: null,
  seats: { purchased: 30, allocated: 18, pending: 0, available: 12, unattributed: 0 },
  usage: { allocated: [{ organization: engineering, count: 10 }, { organization: it, count: 8 }], pending: 0, unknown: 0 },
  organizations: new Map([[7, engineering], [8, it]]),
};

test('default shared snapshot repeats current evidence for a full hypothetical month on the November history baseline', () => {
  const result = calculateDemoSnapshot(snapshot);
  assert.equal(result.mode, 'demo_snapshot');
  assert.equal(result.month, '2026-11');
  assert.match(result.notice, /Not Actual Company Expenditure/u);
  assert.equal(result.posted, false);
  assert.equal(result.postingStatus, 'demo_only');
  assert.deepEqual(result.financialPeriodIds, []);
  assert.equal(result.metrics.monthlyCostPerSeat, '400.00');
  assert.equal(result.metrics.annualizedRecurringCost, '144000.00');
  assert.deepEqual(result.totals, [{
    currency: 'INR', recognizedAmount: '12000.00', allocatedAmount: '7200.00', unusedAmount: '4800.00',
    pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true,
  }]);
  assert.deepEqual(result.lines.map(line => [
    line.departmentId, line.amount, line.seatCount, line.allocationPercentage, line.costCenterId, line.financialPeriodId,
  ]), [
    [7, '4000.00', 10, '33.3333', null, null],
    [8, '3200.00', 8, '26.6667', null, null],
    [null, '4800.00', 12, '40.0000', null, null],
  ]);
  assert.deepEqual(result.rollups.costCenters, []);
  for (const level of ['departments', 'divisions', 'buhs']) {
    const group = result.rollups[level];
    assert.deepEqual(group.map(entry => entry.amount), ['4000.00', '3200.00']);
  }
});

test('a selected hypothetical month uses the same current seat snapshot and simulated price', () => {
  const defaultPreview = calculateDemoSnapshot(snapshot);
  const result = calculateDemoSnapshot(snapshot, { month: '2028-02' });
  assert.equal(result.month, '2028-02');
  assert.equal(result.asOf, defaultPreview.asOf);
  assert.deepEqual(result.seats, defaultPreview.seats);
  assert.deepEqual(result.totals, defaultPreview.totals);
  assert.equal(result.posted, false);
  assert.deepEqual(result.financialPeriodIds, []);
  for (const month of ['2028-13', '2028-2', null]) {
    assert.throws(() => calculateDemoSnapshot(snapshot, { month }), { code: 'INVALID_COST_ALLOCATION' });
  }
});

test('temporary dedicated and each fixed method reuse the reconciled allocation engine', () => {
  const targets = [{ departmentId: 7 }, { departmentId: 8 }];
  const allocated = result => result.lines.filter(line => line.bucket === 'allocated').map(line => line.amount);
  const methods = [
    [{ method: 'dedicated', dedicatedDepartmentId: 8 }, ['12000.00']],
    [{ method: 'equal', targets }, ['6000.00', '6000.00']],
    [{ method: 'license_based', targets }, ['6666.67', '5333.33']],
    [{ method: 'percentage', targets: [{ departmentId: 7, percentage: '25' }, { departmentId: 8, percentage: '75' }] },
      ['3000.00', '9000.00']],
    [{ method: 'manual', targets: [{ departmentId: 7, amount: '2333.33' }, { departmentId: 8, amount: '9666.67' }] },
      ['2333.33', '9666.67']],
  ];
  for (const [body, expected] of methods) {
    const result = calculateDemoSnapshot(snapshot, body);
    assert.equal(result.metrics.monthlyCostPerSeat, null);
    assert.equal(result.totals[0].reconciled, true);
    assert.deepEqual(allocated(result), expected);
    assert.deepEqual(result.issues, []);
  }
  const dedicated = calculateDemoSnapshot(snapshot, methods[0][0]);
  assert.equal(dedicated.rule.dedicatedDepartmentId, 8);
  assert.equal(dedicated.rule.dedicatedDepartmentIsSaved, false);
  assert.equal(dedicated.lines[0].costCenterId, null);
});

test('a valid saved Cost Center appears only on its real owning department allocation', () => {
  const real = { ...snapshot, owningDepartmentId: 7, costCenterId: 11, costCenterName: 'Engineering tools',
    costCenterCode: 'EXISTING-CENTER' };
  const shared = calculateDemoSnapshot(real);
  assert.deepEqual(shared.lines.map(line => [line.departmentId, line.costCenterId, line.costCenterName, line.costCenterCode]), [
    [7, 11, 'Engineering tools', 'EXISTING-CENTER'], [8, null, null, null], [null, null, null, null],
  ]);
  const dedicated = calculateDemoSnapshot(real, { method: 'dedicated' });
  assert.equal(dedicated.rule.dedicatedDepartmentIsSaved, true);
  assert.throws(() => calculateDemoSnapshot(real, { method: 'dedicated', dedicatedDepartmentId: 8 }),
    { code: 'INVALID_COST_ALLOCATION_DEMO' });
});

test('pending reservations, missing or ambiguous organization periods and unused seats stay visible and reconcile', () => {
  const assignment = { status: 'allocated', effectiveDate: '2026-11-26', expiryDate: null };
  const results = summarizeSeats([
    { ...assignment, ...engineering, allocationId: 1 },
    { ...assignment, allocationId: 2 },
    { ...assignment, ...engineering, allocationId: 3 },
    { ...assignment, ...it, allocationId: 3 },
    { allocationId: 4, status: 'pending', effectiveDate: '2026-12-01' },
  ], 5, '2026-11-27');
  assert.deepEqual(results.seats, { purchased: 5, allocated: 3, pending: 1, available: 1, unattributed: 2 });
  const preview = calculateDemoSnapshot({ ...snapshot, ...results }, { monthlyCost: '500' });
  assert.deepEqual(preview.totals, [{
    currency: 'INR', recognizedAmount: '500.00', allocatedAmount: '100.00', unusedAmount: '100.00',
    pendingAmount: '100.00', unattributedAmount: '200.00', reconciled: true,
  }]);
  assert.ok(preview.issues.some(issue => issue.code === 'ORGANIZATION_HISTORY_UNAVAILABLE'));
  assert.deepEqual(preview.lines.map(line => [line.bucket, line.seatCount]), [
    ['allocated', 1], ['pending', 1], ['unattributed', 2], ['unused', 1],
  ]);
  const beforeHistory = summarizeSeats([{ ...assignment, ...engineering, allocationId: 1 }], 1, '2026-11-26');
  assert.equal(beforeHistory.seats.unattributed, 1);
});

test('temporary inputs reject arbitrary departments, financial history fields, and non-reconciling rules', async () => {
  for (const body of [{ isPosted: true }, { monthlyCost: '5.001' }, { monthlyCost: 5 }, { method: 'dedicated', dedicatedDepartmentId: 20 },
    { method: 'equal', targets: [{ departmentId: 100 }] }, { method: 'manual', targets: [{ departmentId: 7, amount: '10' }] }]) {
    assert.throws(() => calculateDemoSnapshot(snapshot, body), { code: 'INVALID_COST_ALLOCATION_DEMO' });
  }
  assert.throws(() => calculateDemoSnapshot(snapshot, { method: 'percentage',
    targets: [{ departmentId: 7, percentage: '99' }] }), { code: 'INVALID_COST_ALLOCATION' });
  const service = createCostAllocationDemoService({ database() { assert.fail('Must not connect for an unsupported ID'); } });
  await assert.rejects(service.preview('47'), { code: 'COST_ALLOCATION_DEMO_NOT_FOUND' });
});
