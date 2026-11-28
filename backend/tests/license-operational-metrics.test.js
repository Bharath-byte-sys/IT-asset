'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calculateLicenseSeatMetrics } = require('../src/modules/licenses/license-operational-metrics.js');

test('portfolio seat percentages are weighted by purchased quantities', () => {
  const poolQuantities = [[30, 18], [20, 12], [12, 7], [10, 6], [15, 8], [25, 15]];
  const [purchased, occupied] = poolQuantities.reduce(
    ([capacity, occupied], [poolPurchased, poolOccupied]) => [capacity + poolPurchased, occupied + poolOccupied],
    [0, 0],
  );
  assert.deepEqual(calculateLicenseSeatMetrics(purchased, occupied), {
    totalPurchased: 112, totalAllocated: 66, totalAvailable: 46,
    utilizationPercentage: 58.93, unallocatedPercentage: 41.07,
  });
  assert.equal(calculateLicenseSeatMetrics('32', '1').utilizationPercentage, 3.13);
});

test('zero-capacity ratios are undefined while seat quantities remain zero', () => {
  assert.deepEqual(calculateLicenseSeatMetrics('0', '0'), {
    totalPurchased: 0, totalAllocated: 0, totalAvailable: 0,
    utilizationPercentage: null, unallocatedPercentage: null,
  });
});
