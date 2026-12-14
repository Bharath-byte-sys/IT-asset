'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { calculatePeriodMetrics, sumMoney } = require('../finance/cost-calculation.service.js');
const { dateColumn, demoCondition } = require('../finance/financial-read.service.js');
const { readHistoryRelation } = require('../licenses/license-allocation-mutations.js');
const { linkedAllocations } = require('../licenses/license-allocation.repository.js');
const { calculateLicenseSeatMetrics, occupiedLicenseSeats } = require('../licenses/license-operational-metrics.js');
const { assignedOrganizations, assignmentScope } = require('../licenses/license-seat-organization.repository.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');
const { currentFinancialRecord } = require('../subscriptions/subscription-financial.repository.js');
const { sortReportRows } = require('./report-sort.js');
const { labelCollation } = require('../organization/buh-name.js');
const { endOfDay, historicalPoolQuery, withPricingOn } = require('./license-report-history.js');
const { holderNameSql } = require('../licenses/license-holder-schema.js');

const commonFields = [
  's.id as subscriptionId', 's.subscription_name as subscriptionName', 's.status as subscriptionStatus',
  's.vendor_id as vendorId', 'v.vendor_name as vendorName', 's.product_id as productId', 'p.product_name as productName',
  'lt.name as licenseTypeName',
];
const searchFields = ['s.subscription_name', 'v.vendor_name', 'p.product_name', 'lt.name'];
const organizationFields = [['buhId', 'buh_id'], ['divisionId', 'division_id'], ['departmentId', 'department_id']];
const utilizationOrganizationNote = 'Organization filters match subscription ownership or assigned employee organizations. '
  + 'The breakdown uses effective employee organization history, with recorded allocation snapshots where history is unavailable. '
  + 'Seat totals cover each full license pool.';

function protectedBuhLabels(db, source) {
  // DISTINCT prevents the optimizer from merging saved labels back into the allocation scan.
  // Keep an exact-byte join key but use the original text collation for employee-code detection.
  const labels = db.from(source.as('candidates')).whereNotNull('candidates.label')
    .distinct('candidates.label', db.raw('CAST(?? AS BINARY) AS labelKey', ['candidates.label']));
  return db.select('labels.labelKey').from(labels.as('labels')).distinct()
    .whereExists(db('employees as code_owner').select(db.raw('1'))
      .whereRaw('LOCATE(??, ??) > 0', ['code_owner.employee_code', 'labels.label']));
}

function savedBuhLabels(db) {
  return db('license_allocations').select('buh_name as label');
}

async function readBuhPrivacy(db, source) {
  const keys = (await protectedBuhLabels(db, source)).map(row => row.labelKey);
  return (id, label) => {
    // Only matched labels need exact-byte comparison. Keep the membership scan free of a privacy join.
    const fallback = keys.length
      ? db.raw('CASE WHEN CAST(?? AS BINARY) IN (' + keys.map(() => '?').join(', ') + ") THEN CONCAT('BUH ', ??) ELSE ?? END",
        [label, ...keys, id, label])
      : label;
    // A configured BUH Name, read from the current master by the recorded BUH id, is the preferred label.
    return db.raw("COALESCE((SELECT NULLIF(TRIM(configured_buh.buh_name), '') FROM buh_master AS configured_buh " +
      'WHERE configured_buh.id = ??) COLLATE ' + labelCollation + ', CONVERT(?? USING utf8mb4) COLLATE ' + labelCollation + ')',
    [id, fallback]);
  };
}

function applyOrganizationFilters(query, filters, columnName) {
  for (const [key, column] of organizationFields) {
    if (filters[key] != null) query.where(columnName(column), filters[key]);
  }
  return query;
}

function applyFilters(query, filters, scopeAlias, extraSearchFields, assignedOrganizationInPool) {
  const scopeColumn = column => scopeAlias + '.' + column;
  if (assignedOrganizationInPool && organizationFields.some(([key]) => filters[key] != null)) {
    query.where(scope => scope
      .where(owner => applyOrganizationFilters(owner, filters, scopeColumn))
      .orWhereExists(assignedOrganizationInPool(filters)));
  } else {
    applyOrganizationFilters(query, filters, scopeColumn);
  }
  for (const [key, column] of [['vendorId', 's.vendor_id'], ['productId', 's.product_id'], ['status', 's.status']]) {
    if (filters[key] != null) query.where(column, filters[key]);
  }
  if (filters.q) {
    const term = '%' + filters.q.replace(/[!%_]/gu, '!$&') + '%';
    query.where(matches => {
      for (const column of [...searchFields, ...extraSearchFields]) {
        matches.orWhereRaw("?? LIKE ? ESCAPE '!'", [column, term]);
      }
      if (assignedOrganizationInPool) matches.orWhereExists(assignedOrganizationInPool({}, term));
    });
  }
  return query;
}

function organizationInCurrentPool(db, asOf, filters, search, safeBuh, at) {
  const query = assignedOrganizations(db, asOf, at).whereColumn('assigned.license_pool_id', 'pool.id').select(db.raw('1'));
  applyOrganizationFilters(query, filters, column => assignmentScope(db, column));
  if (search) {
    const buh = safeBuh(assignmentScope(db, 'buh_id'), assignmentScope(db, 'buh_label', 'buh_name'));
    query.where(matches => {
      for (const column of [buh, assignmentScope(db, 'division_name'), assignmentScope(db, 'department_name')]) {
        matches.orWhereRaw("?? LIKE ? ESCAPE '!'", [column, search]);
      }
    });
  }
  return query;
}

async function readPoolOrganizations(db, poolIds, asOf, safeBuh, at) {
  if (!poolIds.length) return new Map();
  const buhId = assignmentScope(db, 'buh_id');
  const buhLabel = assignmentScope(db, 'buh_label', 'buh_name');
  const rows = await assignedOrganizations(db, asOf, at).whereIn('assigned.license_pool_id', poolIds)
    .select('assigned.license_pool_id as poolId',
      db.raw('?? AS buhId', [buhId]),
      db.raw('MAX(??) AS buhName', [safeBuh(buhId, buhLabel)]),
      ...['division', 'department'].flatMap(level => [
        db.raw('?? AS ??', [assignmentScope(db, level + '_id'), level + 'Id']),
        db.raw('MAX(??) AS ??', [assignmentScope(db, level + '_name'), level + 'Name']),
      ]))
    .count('* as assignedSeats')
    .groupBy('assigned.license_pool_id', 'buhId', 'divisionId', 'departmentId')
    .orderBy(['assigned.license_pool_id', 'buhName', 'divisionName', 'departmentName', 'buhId', 'divisionId', 'departmentId']);
  const byPool = new Map();
  for (const { poolId, assignedSeats, ...scope } of rows) {
    const organizations = byPool.get(poolId) ?? [];
    organizations.push({
      ...scope,
      buhId: scope.buhId == null ? null : Number(scope.buhId),
      divisionId: scope.divisionId == null ? null : Number(scope.divisionId),
      departmentId: scope.departmentId == null ? null : Number(scope.departmentId),
      assignedSeats: Number(assignedSeats),
    });
    byPool.set(poolId, organizations);
  }
  return byPool;
}

function showPoolOrganizations(row, organizations) {
  const distribution = organizations.map(scope => {
    const hierarchy = [scope.buhName ?? 'No BUH', scope.divisionName ?? 'No division',
      scope.departmentName ?? 'No department'];
    return hierarchy.join(' / ') + ' (' + scope.assignedSeats + (scope.assignedSeats === 1 ? ' seat)' : ' seats)');
  });
  return { ...row, allocationOrganizations: organizations, allocationOrganizationSummary: distribution.join('\n') || null };
}

function currentPoolQuery(db) {
  return db('subscription_license_pools as pool')
    .join('subscriptions as s', 's.id', 'pool.subscription_id')
    .join('vendors as v', 'v.id', 's.vendor_id')
    .join('products as p', join => join.on('p.id', 's.product_id').andOn('p.vendor_id', 's.vendor_id'))
    .join('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin(occupiedLicenseSeats(db), 'occupied.license_pool_id', 'pool.id')
    .leftJoin('departments as d', 'd.id', 's.department_id')
    .leftJoin('divisions as dv', 'dv.id', 's.division_id')
    .leftJoin('buh_master as b', 'b.id', 's.buh_id')
    .where({ 'pool.status': 'active', 's.status': 'active', 'lt.status': 'active' });
}

// `at` selects a historical end-of-day snapshot; without it the report reads the current pools.
function poolRows(db, filters, assignedOrganizationInPool, safeBuh, at) {
  const query = at ? historicalPoolQuery(db, at) : currentPoolQuery(db);
  const capacity = at ? 'cap.purchased_quantity' : 'pool.purchased_quantity';
  const safeLabel = safeBuh('b.id', 'b.buh_code');
  query.select(...commonFields, 'pool.id as poolId', capacity + ' as purchasedSeats', 'occupied.seats as occupiedSeats',
      'occupied.assigned as assignedSeats', 's.buh_id as buhId', 's.division_id as divisionId', 's.department_id as departmentId',
      'dv.division_name as divisionName', 'd.department_name as departmentName', db.raw('?? AS buhName', [safeLabel]),
      db.raw('?? AS isDemo', [demoCondition(db, { indexBySubscription: true })]));
  const organizationSearch = ['d.department_name', 'dv.division_name'];
  if (assignedOrganizationInPool) organizationSearch.push(safeLabel);
  return applyFilters(query, filters, 's', organizationSearch, assignedOrganizationInPool);
}

function withCurrentPricing(db, query) {
  // A subscription quote is usable only when its financial quantity matches all eligible pools.
  const capacity = db('subscription_license_pools as priced_pool')
    .join('license_types as priced_type', 'priced_type.id', 'priced_pool.license_type_id')
    .where({ 'priced_pool.status': 'active', 'priced_type.status': 'active' })
    .select('priced_pool.subscription_id').sum('priced_pool.purchased_quantity as quantity')
    .groupBy('priced_pool.subscription_id').as('capacity');

  return query
    .join(capacity, 'capacity.subscription_id', 's.id')
    .leftJoin('subscription_terms as t', join => join.on('t.subscription_id', 's.id')
      .andOn(db.raw("TRIM(t.status) = 'current'")))
    .leftJoin('subscription_financial_history as f', 'f.id', currentFinancialRecord(db))
    .select('capacity.quantity as subscriptionPurchasedSeats', 't.billing_cycle as billingCycle',
      db.raw('COALESCE(f.pricing_model, s.pricing_model) AS pricingModel'),
      'f.currency as quoteCurrency', 'f.quantity as pricedQuantity', 'f.monthly_equivalent as monthlyEquivalent');
}

function normalizePool(row, includeCost) {
  const { billingCycle, pricingModel, quoteCurrency, pricedQuantity, monthlyEquivalent, subscriptionPurchasedSeats,
    purchasedSeats, occupiedSeats, assignedSeats, isDemo: marker, ...scope } = row;
  const metrics = calculateLicenseSeatMetrics(purchasedSeats, occupiedSeats ?? 0);
  const assigned = Number(assignedSeats ?? 0);
  if (assigned > metrics.totalAllocated || metrics.totalAvailable < 0) {
    throw new AuthError(409, 'LICENSE_REPORT_INCONSISTENT', 'Recorded seat counts need reconciliation before this report can be used.');
  }
  const isDemo = Boolean(Number(marker));
  const assignedUtilizationPercentage = calculateLicenseSeatMetrics(metrics.totalPurchased, assigned).utilizationPercentage;
  const result = {
    ...scope, isDemo,
    purchasedSeats: metrics.totalPurchased, occupiedSeats: metrics.totalAllocated, assignedSeats: assigned,
    pendingSeats: metrics.totalAllocated - assigned, unusedSeats: metrics.totalAvailable,
    utilizationPercentage: assignedUtilizationPercentage, assignedUtilizationPercentage,
    occupancyPercentage: metrics.utilizationPercentage, unusedPercentage: metrics.unallocatedPercentage,
  };
  if (!includeCost) return result;

  const currency = quoteCurrency?.trim().toUpperCase();
  const hasQuote = !isDemo && currency != null && /^[A-Z]{3}$/u.test(currency) && pricedQuantity != null
    && Number(pricedQuantity) === Number(subscriptionPurchasedSeats);
  const monthlyUnusedCost = hasQuote ? calculatePeriodMetrics({
    monthlyEquivalent, pricingModel, billingCycle, purchasedQuantity: pricedQuantity, availableQuantity: result.unusedSeats,
  }).unusedLicenseCost : null;
  return { ...result, currency: monthlyUnusedCost === null ? null : currency, monthlyUnusedCost };
}

function poolSummary(rows, includeCost) {
  const metrics = calculateLicenseSeatMetrics(
    rows.reduce((seats, row) => seats + BigInt(row.purchasedSeats), 0n),
    rows.reduce((seats, row) => seats + BigInt(row.occupiedSeats), 0n),
  );
  const assignedSeats = rows.reduce((seats, row) => seats + row.assignedSeats, 0);
  const assignedUtilizationPercentage = calculateLicenseSeatMetrics(metrics.totalPurchased, assignedSeats).utilizationPercentage;
  const summary = {
    pools: rows.length, purchasedSeats: metrics.totalPurchased, occupiedSeats: metrics.totalAllocated, assignedSeats,
    pendingSeats: metrics.totalAllocated - assignedSeats, unusedSeats: metrics.totalAvailable,
    utilizationPercentage: assignedUtilizationPercentage, assignedUtilizationPercentage,
    occupancyPercentage: metrics.utilizationPercentage, unusedPercentage: metrics.unallocatedPercentage,
  };
  if (!includeCost) return summary;

  const byCurrency = new Map();
  for (const row of rows) {
    if (row.monthlyUnusedCost === null) continue;
    const costs = byCurrency.get(row.currency) ?? [];
    costs.push(row.monthlyUnusedCost);
    byCurrency.set(row.currency, costs);
  }
  const monthlyUnusedByCurrency = [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, costs]) => ({ currency, amount: sumMoney(costs) }));
  return {
    ...summary, monthlyUnusedByCurrency,
    poolsWithoutEligiblePrice: rows.filter(row => row.monthlyUnusedCost === null).length,
  };
}

function matchingAllocations(db, filters, event) {
  const query = operationalSubscriptions(linkedAllocations(db, { includeActor: false }));
  if (event) query.join('license_allocation_history as h', 'h.license_allocation_id', 'a.id');
  const search = ['e.full_name', 'a.department_name', 'a.division_name', ...(event ? ['h.event_type'] : ['a.status'])];
  applyFilters(query, filters, 'a', search);
  if (!event) return intersectAllocationDays(query, filters);
  if (filters.from) query.where('h.occurred_at', '>=', filters.from + ' 00:00:00.000');
  if (filters.to) query.where('h.occurred_at', '<=', filters.to + ' 23:59:59.999');
  return query;
}

function allocationRows(db, query, event, safeBuh) {
  const rows = query.select(...commonFields, 'a.id as allocationId', 'pool.id as poolId', 'a.seat_number as seatNumber',
    'e.id as employeeId', db.raw(holderNameSql() + ' AS employeeName'), 'a.buh_id as buhId', 'a.division_id as divisionId',
    'a.department_id as departmentId', 'a.division_name as divisionName', 'a.department_name as departmentName',
    db.raw('?? AS buhName', [safeBuh('a.buh_id', 'a.buh_name')]),
    db.raw('?? AS isDemo', [demoCondition(db, { indexBySubscription: true })]));
  return event ? rows.select('h.id as eventId', 'h.event_type as eventType', 'h.previous_status as previousStatus',
    'h.new_status as newStatus', 'h.related_allocation_id as relatedAllocationId', 'h.remarks',
    db.raw("DATE_FORMAT(h.occurred_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS occurredAt"))
    : rows.select('a.status as allocationStatus', 'a.pending_deallocation as pendingDeallocation',
      dateColumn(db, 'a.allocated_at', 'allocatedDate'), dateColumn(db, 'a.effective_date', 'effectiveDate'),
      dateColumn(db, 'a.expiry_date', 'expiryDate'), dateColumn(db, 'a.revoked_at', 'revokedDate'));
}

function stableAllocationOrder(query, event) {
  return event ? query.orderBy('h.occurred_at', 'desc').orderBy('h.id', 'desc')
    : query.orderBy('a.allocated_at', 'desc').orderBy('a.id', 'desc');
}

function normalizeAllocation(row, event) {
  if (event) {
    const { remarks: _remarks, ...history } = readHistoryRelation(row);
    return { ...history, isDemo: Boolean(Number(history.isDemo)) };
  }
  return { ...row, pendingDeallocation: Boolean(Number(row.pendingDeallocation)), isDemo: Boolean(Number(row.isDemo)) };
}

function intersectAllocationDays(query, { from, to }) {
  // These storage timestamps are UTC DATETIME and the saved expiry date is inclusive.
  if (from) query.where(group => group.whereNull('a.expiry_date').orWhere('a.expiry_date', '>=', from))
    .where(group => group.whereNull('a.revoked_at').orWhere('a.revoked_at', '>', from + ' 00:00:00.000'));
  if (to) query.where('a.allocated_at', '<=', to + ' 23:59:59.999');
  return query;
}

async function readAllocationRows(db, filters, event) {
  const safeBuh = await readBuhPrivacy(db, savedBuhLabels(db));
  const records = await stableAllocationOrder(allocationRows(db, matchingAllocations(db, filters, event), event, safeBuh), event);
  return records.map(row => normalizeAllocation(row, event));
}

const allocationSortColumns = {
  employeeId: 'e.id', employeeName: 'e.full_name', vendorName: 'v.vendor_name', productName: 'p.product_name',
  subscriptionName: 's.subscription_name', subscriptionStatus: 's.status', licenseTypeName: 'lt.name',
  divisionName: 'a.division_name', departmentName: 'a.department_name', seatNumber: 'a.seat_number',
  allocationStatus: 'a.status', effectiveDate: 'a.effective_date', expiryDate: 'a.expiry_date',
  pendingDeallocation: 'a.pending_deallocation', occurredAt: 'h.occurred_at', eventType: 'h.event_type',
  previousStatus: 'h.previous_status', newStatus: 'h.new_status',
};

function allocationSortExpression(db, key, safeBuh) {
  switch (key) {
    case 'buhName': return safeBuh('a.buh_id', 'a.buh_name');
    case 'isDemo': return demoCondition(db, { indexBySubscription: true });
    case 'allocatedDate': return db.raw('DATE(a.allocated_at)');
    case 'revokedDate': return db.raw('DATE(a.revoked_at)');
    default: return allocationSortColumns[key];
  }
}

async function orderedReportIds(db, matches, idColumn, event, column, direction, safeBuh) {
  const keys = stableAllocationOrder(matches.clone().select(db.raw('?? AS rowId', [idColumn])), event);
  let values;
  if (column.key === 'relatedAllocationId') {
    // Historical related IDs can be encoded in private remarks. Sort the value shown on the report.
    const history = await keys.select('h.event_type as eventType', 'h.new_status as newStatus',
      'h.related_allocation_id as relatedAllocationId', 'h.remarks');
    values = history.map(readHistoryRelation);
  } else {
    // A narrow projection preserves numeric-aware text order without a join against every sort label.
    values = await keys.select(db.raw('?? AS ??', [allocationSortExpression(db, column.key, safeBuh), column.key]));
  }
  return sortReportRows(values, column, direction).map(row => row.rowId);
}

async function prepareAllocationReport(db, type, { filters, column, direction }) {
  const event = type === 'license-movements';
  const matches = matchingAllocations(db, filters, event);
  const asOf = await reportAsOf(db);
  const safeBuh = await readBuhPrivacy(db, savedBuhLabels(db));
  const rows = allocationRows(db, matches.clone(), event, safeBuh);
  const idColumn = event ? 'h.id' : 'a.id';
  let total;
  let readIds;
  if (column.format === 'text' || column.key === 'relatedAllocationId') {
    const ids = await orderedReportIds(db, matches, idColumn, event, column, direction, safeBuh);
    total = ids.length;
    readIds = (start, limit) => ids.slice(start, start + limit);
  } else {
    const count = await matches.clone().count('* as total').first();
    total = Number(count.total);
    const expression = allocationSortExpression(db, column.key, safeBuh);
    const ordered = matches.clone().select(db.raw('?? AS rowId', [idColumn]));
    if (column.key === 'occurredAt') ordered.orderBy(expression, direction).orderBy('h.id', 'desc');
    else stableAllocationOrder(ordered.orderByRaw('?? IS NULL', [expression]).orderBy(expression, direction), event);
    readIds = async (start, limit) => (await ordered.clone().limit(limit).offset(start)).map(row => row.rowId);
  }
  async function range(start, limit) {
    if (start >= total) return [];
    // Sort and page primary IDs before selecting the wide rows or computing display-only fields.
    const ids = await readIds(start, limit);
    if (!ids.length) return [];
    const selected = await rows.clone().whereIn(idColumn, ids).limit(ids.length)
      .orderByRaw('FIELD(??, ' + ids.map(() => '?').join(', ') + ')', [idColumn, ...ids]);
    return selected.map(row => normalizeAllocation(row, event));
  }
  return { asOf, total, range, async *batches(signal) {
    const size = 1000;
    for (let start = 0; start < total; start += size) {
      if (signal?.aborted) return;
      yield* await range(start, size);
    }
  } };
}

async function reportAsOf(db) {
  const { asOf } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first();
  return asOf;
}

async function readLicenseReport(db, type, filters = {}, selectUtilizationRows) {
  const asOf = await reportAsOf(db);
  if (type === 'employee-allocations' || type === 'license-movements') {
    return { rows: await readAllocationRows(db, filters, type === 'license-movements'), asOf };
  }
  if (type !== 'license-utilization' && type !== 'unused-licenses') throw new TypeError('Unsupported license report.');
  // These reports are point-in-time snapshots. A date range reports its closing date.
  const snapshotDate = filters.to ?? filters.from ?? asOf;
  if (snapshotDate > asOf) {
    throw new AuthError(400, 'LICENSE_SNAPSHOT_IN_FUTURE', 'Choose today or an earlier date for this report.');
  }
  const at = snapshotDate === asOf ? null : endOfDay(snapshotDate);

  const unused = type === 'unused-licenses';
  // Master labels and assignment snapshots can use different collations in older schemas.
  const safeOwner = await readBuhPrivacy(db, db('buh_master').select('buh_code as label'));
  const safeAssignment = unused ? null : await readBuhPrivacy(db,
    savedBuhLabels(db).unionAll([db('employee_organization_history').select('buh_label as label')]));
  const assignedOrganizationInPool = unused ? null
    : (scope, search) => organizationInCurrentPool(db, snapshotDate, scope, search, safeAssignment, at);
  const query = poolRows(db, filters, assignedOrganizationInPool, safeOwner, at);
  if (unused) (at ? withPricingOn(db, query, snapshotDate, at) : withCurrentPricing(db, query));
  const records = await query.orderBy('s.subscription_name').orderBy('pool.id');
  const rows = records.map(row => normalizePool(row, unused)).filter(row => !unused || row.unusedSeats > 0);
  const snapshot = await snapshotContext(db, filters, snapshotDate, at);
  const summary = { ...poolSummary(rows, unused), ...snapshot };
  if (unused) return { rows, summary, asOf: snapshotDate };

  const selected = selectUtilizationRows ? selectUtilizationRows(rows) : rows;
  const organizations = await readPoolOrganizations(db, selected.map(row => row.poolId), snapshotDate, safeAssignment, at);
  return {
    rows: selected.map(row => showPoolOrganizations(row, organizations.get(row.poolId) ?? [])),
    summary: { ...summary, organizationNote: utilizationOrganizationNote },
    ...(selectUtilizationRows && { total: rows.length }),
    asOf: snapshotDate,
  };
}

// Describes the snapshot basis and how many matching pools lack capacity evidence for a past date.
async function snapshotContext(db, filters, snapshotDate, at) {
  if (!at) return { snapshotDate, snapshotBasis: 'current' };
  const missing = applyFilters(historicalPoolQuery(db, at, { missingEvidence: true }), filters, 's',
    ['d.department_name', 'dv.division_name']);
  const { total } = await missing.countDistinct('pool.id as total').first();
  const poolsWithoutCapacityEvidence = Number(total);
  return {
    snapshotDate, snapshotBasis: 'end of day UTC', poolsWithoutCapacityEvidence,
    ...(poolsWithoutCapacityEvidence > 0 && { snapshotNote: poolsWithoutCapacityEvidence +
      (poolsWithoutCapacityEvidence === 1 ? ' pool has' : ' pools have') +
      ' no recorded capacity for this date and ' + (poolsWithoutCapacityEvidence === 1 ? 'is' : 'are') +
      ' excluded. Capacity history starts when it was first recorded.' }),
  };
}

module.exports = { prepareAllocationReport, readLicenseReport };
