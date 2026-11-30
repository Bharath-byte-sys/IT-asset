'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const knex = require('knex');
const { readLicenseReport } = require('../src/modules/reports/license-reports.repository.js');
const { getReportDefinition } = require('../src/modules/reports/reports.definition.js');
const { createReportsService } = require('../src/modules/reports/reports.service.js');

const asOf = '2026-11-27';
const basePool = { subscriptionId: 1, poolId: 1, subscriptionName: 'Fixture', purchasedSeats: 10, occupiedSeats: '5',
  assignedSeats: '4', isDemo: 0, subscriptionPurchasedSeats: '10', pricedQuantity: 10, quoteCurrency: 'usd',
  monthlyEquivalent: '125.00', billingCycle: 'monthly', pricingModel: 'per_seat' };
const shorthand = { pools: 1, purchasedSeats: 10, assignedSeats: 4, pendingSeats: 1,
  occupiedSeats: 5, unusedSeats: 5, utilizationPercentage: 40, assignedUtilizationPercentage: 40,
  occupancyPercentage: 50, unusedPercentage: 50 };

function fixture(t, rows, organizations = [], missingEvidence = 0) {
  const db = knex({ client: 'mysql2' });
  const queries = [];
  t.after(() => db.destroy());
  db.client.runner = query => ({ async run() {
    const compiled = query.toSQL();
    queries.push(compiled);
    if (compiled.sql.startsWith('select DATE_FORMAT(UTC_DATE()')) return { asOf };
    if (compiled.sql.startsWith('select distinct `labels`.`labelKey`')) return [];
    if (compiled.sql.includes('count(*) as `assignedSeats`')) return organizations;
    if (compiled.sql.includes('count(distinct `pool`.`id`) as `total`')) return { total: missingEvidence };
    return rows;
  } });
  return { db, queries };
}

test('license utilization counts a shared pool once and separates ownership from assigned organizations', async t => {
  const { db, queries } = fixture(t, [basePool], [
    { poolId: 1, buhId: 4, buhName: 'BUH 4', divisionId: 9, divisionName: 'Delivery', departmentId: 22,
      departmentName: 'Design', assignedSeats: '3' },
    { poolId: 1, buhId: 5, buhName: 'BUH 5', divisionId: 10, divisionName: 'Operations', departmentId: 23,
      departmentName: 'Support', assignedSeats: '1' },
  ]);
  const result = await readLicenseReport(db, 'license-utilization', { buhId: 4, divisionId: 9, departmentId: 22,
    vendorId: 18, productId: 16, q: '50%_!', status: 'active' });
  assert.equal(result.asOf, asOf);
  const { organizationNote, snapshotDate, snapshotBasis, ...metrics } = result.summary;
  assert.deepEqual(metrics, shorthand);
  assert.deepEqual([snapshotDate, snapshotBasis], [asOf, 'current']);
  assert.match(organizationNote, /full license pool/u);
  assert.equal(result.rows[0].monthlyUnusedCost, undefined);
  assert.deepEqual(result.rows[0].allocationOrganizations.map(scope => [scope.departmentId, scope.assignedSeats]),
    [[22, 3], [23, 1]]);
  assert.equal(result.rows[0].allocationOrganizationSummary, 'BUH 4 / Delivery / Design (3 seats)\nBUH 5 / Operations / Support (1 seat)');
  const { sql, bindings } = queries[3];
  assert.match(sql, /\x60s\x60\.\x60buh_id\x60 = \?/u);
  assert.match(sql, /\x60s\x60\.\x60department_id\x60 = \?/u);
  assert.match(sql, /or exists \(select 1 from \x60license_allocations\x60 as \x60assigned\x60/u);
  assert.match(sql, /\x60assigned\x60\.\x60license_pool_id\x60 = \x60pool\x60\.\x60id\x60/u);
  assert.ok(bindings.includes('%50!%!_!!%'));
  assert.match(queries[1].sql, /LOCATE\(/u);
  assert.match(queries[2].sql, /LOCATE\(/u);
  assert.match(queries[4].sql, /\x60assigned\x60\.\x60status\x60 = \?.*\x60assigned\x60\.\x60active_seat_number\x60 is not null/u);
  assert.doesNotMatch(queries[4].sql, /LOCATE\(|hidden_buh/u);
  assert.ok(queries[4].bindings.includes('allocated'));
  await assert.rejects(readLicenseReport(db, 'license-utilization', { from: '2026-11-28' }),
    { code: 'LICENSE_SNAPSHOT_IN_FUTURE' });
  assert.equal(queries.length, 6);
});

test('utilization pages hydrate only selected pools while maintaining complete summaries and export order', async t => {
  const { db, queries } = fixture(t, [
    { ...basePool, poolId: 2, subscriptionId: 2, subscriptionName: 'Fixture 10', purchasedSeats: 12 },
    { ...basePool, subscriptionName: 'Fixture 2' },
  ], [
    { poolId: 1, buhId: 8, buhName: 'Zone 9', assignedSeats: 4 },
    { poolId: 2, buhId: 9, buhName: 'Zone 1', assignedSeats: 4 },
  ]);
  const reports = createReportsService({ database: () => ({ transaction: work => work(db) }) });
  const definition = getReportDefinition('license-utilization');
  const sorted = { sort: 'subscriptionName', direction: 'asc' };
  const full = await reports.exportData(definition, { ...sorted, format: 'xlsx' });
  assert.deepEqual(full.rows.map(row => row.poolId), [1, 2]);
  const finalPage = await reports.report(definition, { ...sorted, page: '20', pageSize: '1' });
  assert.deepEqual(finalPage.rows, full.rows.slice(1));
  assert.deepEqual(finalPage.summary, full.summary);
  assert.deepEqual(finalPage.pagination, { page: 2, pageSize: 1, total: 2, totalPages: 2 });
  assert.equal(finalPage.summary.purchasedSeats, 22);
  assert.match(queries.at(-1).sql, /license_pool_id` in \(\?\)/u);
  assert.equal(queries.at(-1).bindings.at(-1), 2);

  const organizationSort = { sort: 'allocationOrganizationSummary', direction: 'asc' };
  const organizationPage = await reports.report(definition, { ...organizationSort, pageSize: '1' });
  assert.equal(organizationPage.rows[0].poolId, 2);
  assert.match(queries.at(-1).sql, /license_pool_id` in \(\?, \?\)/u);
  assert.deepEqual(organizationPage.summary, full.summary);
});

test('unused monthly cost uses compatible genuine quoted seats and excludes demo, fixed or mismatched prices', async t => {
  const { db, queries } = fixture(t, [
    basePool,
    { ...basePool, poolId: 2, subscriptionId: 2, isDemo: 1 },
    { ...basePool, poolId: 3, subscriptionId: 3, pricingModel: 'fixed' },
    { ...basePool, poolId: 4, subscriptionId: 4, pricedQuantity: 11 },
    { ...basePool, poolId: 5, subscriptionId: 5, occupiedSeats: 10, assignedSeats: 10 },
    { ...basePool, poolId: 6, subscriptionId: 6, quoteCurrency: 'USD', monthlyEquivalent: '10.01' },
    { ...basePool, poolId: 7, subscriptionId: 7, quoteCurrency: 'EUR', monthlyEquivalent: '9.00' },
  ]);
  const result = await readLicenseReport(db, 'unused-licenses', { from: asOf, to: asOf });
  assert.deepEqual(result.rows.map(row => [row.poolId, row.currency, row.monthlyUnusedCost]), [
    [1, 'USD', '62.50'], [2, null, null], [3, null, null], [4, null, null], [6, 'USD', '5.01'], [7, 'EUR', '4.50'],
  ]);
  assert.equal(result.summary.poolsWithoutEligiblePrice, 3);
  assert.deepEqual(result.summary.monthlyUnusedByCurrency, [
    { currency: 'EUR', amount: '4.50' }, { currency: 'USD', amount: '67.51' },
  ]);
  assert.match(queries[2].sql, /sum\(\x60priced_pool\x60\.\x60purchased_quantity\x60\)/u);
});

test('past-date license reports read recorded capacity, event-timeline seats and the period price at end of day UTC', async t => {
  const { db, queries } = fixture(t, [basePool], [], 2);
  const result = await readLicenseReport(db, 'unused-licenses', { from: '2026-11-01', to: '2026-11-26' });
  assert.equal(result.asOf, '2026-11-26');
  assert.deepEqual(result.rows.map(row => [row.poolId, row.currency, row.monthlyUnusedCost]), [[1, 'USD', '62.50']]);
  assert.equal(result.summary.snapshotBasis, 'end of day UTC');
  assert.equal(result.summary.poolsWithoutCapacityEvidence, 2);
  assert.match(result.summary.snapshotNote, /^2 pools have no recorded capacity for this date and are excluded\./u);
  const at = '2026-11-26 23:59:59.999';
  const pools = queries.find(query => query.sql.includes('as `purchasedSeats`'));
  assert.match(pools.sql, /\x60cap\x60\.\x60purchased_quantity\x60 as \x60purchasedSeats\x60/u);
  assert.match(pools.sql, /join \x60license_pool_capacity_history\x60 as \x60cap\x60/u);
  assert.match(pools.sql, /license_allocation_history AS h WHERE h\.license_allocation_id = \x60seat\x60\.\x60id\x60 AND h\.occurred_at <= \?/u);
  assert.match(pools.sql, /sum\(\x60priced_cap\x60\.\x60purchased_quantity\x60\)/u);
  assert.doesNotMatch(pools.sql, /\x60pool\x60\.\x60status\x60 = \?/u);
  assert.ok(pools.bindings.includes(at));
  assert.ok(pools.bindings.includes('2026-11-26'));
  const missing = queries.find(query => query.sql.includes('count(distinct `pool`.`id`)'));
  assert.match(missing.sql, /\x60cap\x60\.\x60id\x60 is null/u);

  await assert.rejects(readLicenseReport(db, 'unused-licenses', { to: '2026-11-28' }), { code: 'LICENSE_SNAPSHOT_IN_FUTURE' });
});

test('employee report intersects recorded UTC allocation occupancy and filters using assignment snapshots', async t => {
  const { db, queries } = fixture(t, [{
    employeeId: 37, employeeName: 'Fixture Employee', departmentId: 9, pendingDeallocation: '0',
    allocationStatus: 'revoked', isDemo: '1',
  }]);
  const result = await readLicenseReport(db, 'employee-allocations',
    { from: '2026-11-26', to: '2026-11-26', departmentId: 9, status: 'archived' });
  assert.deepEqual(result.rows[0], {
    employeeId: 37, employeeName: 'Fixture Employee', departmentId: 9, pendingDeallocation: false,
    allocationStatus: 'revoked', isDemo: true,
  });
  const { sql, bindings } = queries[2];
  assert.match(sql, /\x60a\x60\.\x60department_id\x60 = \?/u);
  assert.match(sql, /\x60a\x60\.\x60allocated_at\x60 <= \?/u);
  assert.ok(bindings.includes('2026-11-26 00:00:00.000'));
  assert.ok(bindings.includes('DEMO-LICENSE-MS365'));
  assert.doesNotMatch(sql, /employee_organization_history/u);
});

test('movement report retains structured and legacy reassignment relationships without exposing event remarks', async t => {
  const { db, queries } = fixture(t, [
    { eventId: 2, eventType: 'reassigned', newStatus: 'revoked', relatedAllocationId: 15, remarks: 'Private reason', isDemo: 0 },
    { eventId: 1, eventType: 'reassigned', previousStatus: null, newStatus: null,
      relatedAllocationId: null, remarks: '[allocation:from:14]\nPrivate reason', isDemo: 1 },
  ]);
  const result = await readLicenseReport(db, 'license-movements',
    { from: '2026-11-26', to: '2026-11-27', buhId: 4 });
  assert.deepEqual(result.rows.map(row => [row.eventId, row.reassignmentDirection, row.relatedAllocationId, row.newStatus]), [
    [2, 'to', 15, 'revoked'], [1, 'from', 14, null],
  ]);
  assert.ok(result.rows.every(row => !Object.hasOwn(row, 'remarks')));
  const { sql, bindings } = queries[2];
  assert.match(sql, /\x60a\x60\.\x60buh_id\x60 = \?/u);
  assert.match(sql, /\x60h\x60\.\x60occurred_at\x60 <= \?/u);
  assert.ok(bindings.includes('2026-11-26 00:00:00.000'));
});
