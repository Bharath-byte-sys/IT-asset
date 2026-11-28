'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  calculatePeriodMetrics, calculatePurchaseAmounts, calendarMonth, sumMoney,
} = require('../src/modules/finance/cost-calculation.service.js');
const { calculateCostAllocationPreview } = require('../src/modules/finance/cost-allocation-preview.service.js');

const month = '2026-12';
const effectiveFrom = `${month}-01`;
const organizations = new Map([1, 2, 3, 4].map(departmentId => [departmentId, {
  departmentId,
  departmentName: `Fixture department ${departmentId}`,
  divisionId: 1,
  buhId: 1,
}]));

function monthlyPreview(method, pricingModel, dailySeatCounts) {
  const calendar = calendarMonth(month);
  const usage = {
    allocated: dailySeatCounts.map((count, index) => ({ organization: organizations.get(index + 1), count })),
    pending: 0,
    unknown: 0,
  };
  const usageByDay = new Map(Array.from({ length: calendar.calendarDays }, (_, offset) => [calendar.first + offset, usage]));
  return calculateCostAllocationPreview({
    subscription: { id: 1 },
    month,
    asOf: '2027-01-01',
    periods: [{ id: 1, effectiveFrom, currency: 'INR', billingCycle: 'monthly',
      pricingModel, quantity: 100, monthlyEquivalent: '10000.00' }],
    rules: [{ id: 1, method, effectiveFrom, targets: method === 'equal'
      ? [1, 2, 3].map(departmentId => ({ departmentId })) : [] }],
    organizations,
    usageByDay,
  });
}

test('PRD price sequence and annual and quarterly examples use the purchase calculator', () => {
  const revisions = [[20, '500.00'], [25, '550.00'], [30, '600.00']];
  assert.deepEqual(revisions.map(([purchasedQuantity, unitPrice]) => calculatePurchaseAmounts({
    purchasedQuantity, unitPrice, billingCycle: 'monthly',
  }).monthly_equivalent), ['10000.00', '13750.00', '18000.00']);

  const fixedCycles = [['yearly', '120000.00'], ['quarterly', '30000.00']];
  assert.deepEqual(fixedCycles.map(([billingCycle, fixedPrice]) => calculatePurchaseAmounts({
    purchasedQuantity: 1, pricingModel: 'fixed', billingCycle, fixedPrice,
  }).monthly_equivalent), ['10000.00', '10000.00']);
});

test('PRD seat shares of 20/40/30/10 produce exact department amounts and reconcile', () => {
  const preview = monthlyPreview('seat_based', 'per_seat', [20, 40, 30, 10]);
  assert.deepEqual(preview.issues, []);
  assert.deepEqual(preview.lines.map(({ departmentId, amount }) => [departmentId, amount]), [
    [1, '2000.00'], [2, '4000.00'], [3, '3000.00'], [4, '1000.00'],
  ]);
  assert.equal(preview.totals[0].reconciled, true);
});

test('PRD usage of 75 of 100 seats separates 7500 assigned and 2500 unused', () => {
  const preview = monthlyPreview('seat_based', 'per_seat', [75]);
  assert.deepEqual(preview.issues, []);
  assert.deepEqual(preview.lines.map(({ bucket, amount }) => [bucket, amount]), [
    ['allocated', '7500.00'], ['unused', '2500.00'],
  ]);
  const metrics = calculatePeriodMetrics({
    billingCycle: 'monthly', pricingModel: 'per_seat', monthlyEquivalent: '10000.00',
    purchasedQuantity: 100, allocatedQuantity: 75, availableQuantity: 25,
  });
  assert.equal(metrics.allocatedLicenseCost, '7500.00');
  assert.equal(metrics.unusedLicenseCost, '2500.00');
});

test('PRD equal three-department split preserves the last paisa', () => {
  const preview = monthlyPreview('equal', 'fixed', []);
  assert.deepEqual(preview.issues, []);
  const amounts = preview.lines.map(({ amount }) => amount);
  assert.deepEqual(amounts, ['3333.34', '3333.33', '3333.33']);
  assert.equal(sumMoney(amounts), '10000.00');
  assert.equal(preview.totals[0].reconciled, true);
});
