'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const {
  calculatePeriodMetrics, calculatePurchaseAmounts, decimalText, readMoney, roundDivide, sumMoney,
} = require('../finance/cost-calculation.service.js');
const { readDepartments } = require('../finance/cost-allocation-preview.repository.js');
const { calculateCostAllocationPreview, createSeatSnapshot } = require('../finance/cost-allocation-preview.service.js');
const { dateColumn, subscriptionScope } = require('../finance/financial-read.service.js');
const { readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { currentFinancialRecord } = require('../subscriptions/subscription-financial.repository.js');
const { attributionRollups } = require('./cost-allocation.service.js');
const { readMonthBody, readRule } = require('./cost-allocation.validation.js');

const methods = Object.freeze(['dedicated', 'seat_based', 'equal', 'license_based', 'percentage', 'manual']);
const notice = 'DEMO \u2014 Not Actual Company Expenditure';
const currency = 'INR';
const defaultRule = Object.freeze({ method: 'seat_based', targets: Object.freeze([]) });
const manifest = [
  [48, 3, 15, 'Microsoft 365', '12000.00'],
  [41, 11, 2, 'Slack', '6000.00'],
  [49, 8, 16, 'Cursor', '12000.00'],
  [40, 4, 7, 'Claude Code', '10000.00'],
  [44, 17, 11, 'DocuSign', '7500.00'],
  [46, 19, 13, 'Keka', '5000.00'],
].map(([id, vendorId, productId, productName, defaultMonthlyCost]) => ({
  id, vendorId, productId, productName, defaultMonthlyCost,
}));

function invalid(message) {
  return new AuthError(400, 'INVALID_COST_ALLOCATION_DEMO', message);
}

function snapshotRows(db, sourceIds) {
  return subscriptionScope(db)
    .innerJoin('subscription_license_pools as pool', 'pool.subscription_id', 's.id')
    .innerJoin('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin('subscription_terms as t', join => join.on('t.subscription_id', 's.id')
      .andOn(db.raw("TRIM(t.status) = 'current'")))
    .leftJoin('subscription_financial_history as f', 'f.id', currentFinancialRecord(db))
    .leftJoin('cost_centers as cc', join => join.on('cc.id', 's.cost_center_id').andOn('cc.department_id', 's.department_id'))
    .whereIn('s.id', sourceIds).where({ 's.status': 'active', 'pool.status': 'active' })
    .select('s.id', 's.subscription_name as subscriptionName', 's.vendor_id as vendorId', 's.product_id as productId',
      'p.product_name as productName', 's.department_id as owningDepartmentId',
      'cc.id as costCenterId', 'cc.cost_center_name as costCenterName', 'cc.cost_center_code as costCenterCode',
      'pool.id as poolId', 'pool.purchased_quantity as purchasedSeats', 'lt.code as licenseType', 'lt.name as licenseTypeName',
      'lt.status as licenseTypeStatus',
      'f.quantity as financialQuantity', 'f.currency', 'f.total_amount as totalAmount', 'f.monthly_equivalent as monthlyEquivalent',
      'f.unit_price as unitPrice', 'f.discount_amount as discountAmount', 'f.tax_amount as taxAmount', 'f.change_reason as reason');
}

function isOriginalDemo(source, row) {
  return row && Number(row.vendorId) === source.vendorId && Number(row.productId) === source.productId
    && row.productName === source.productName && row.licenseType === 'DEMO-NAMED-SEAT' && row.licenseTypeStatus === 'active'
    && row.currency === currency && row.reason?.startsWith('DEMO / NOT REAL PROCUREMENT')
    && [row.totalAmount, row.unitPrice, row.discountAmount, row.taxAmount].every(value => value === '0.00')
    && (row.monthlyEquivalent === null || row.monthlyEquivalent === '0.00')
    && Number(row.financialQuantity) === Number(row.purchasedSeats) && Number(row.purchasedSeats) > 0;
}

function readCurrentSeats(db, poolIds, asOf) {
  if (!poolIds.length) return [];
  return db('license_allocations as a').whereIn('a.license_pool_id', poolIds)
    .whereIn('a.status', ['allocated', 'pending'])
    .leftJoin('employee_organization_history as h', join => join.on('h.employee_id', 'a.employee_id')
      .andOn(db.raw('h.effective_from <= ? AND (h.effective_to IS NULL OR h.effective_to > ?)', [asOf, asOf])))
    .select('a.id as allocationId', 'a.license_pool_id as poolId', 'a.status', 'h.id as organizationPeriodId',
      dateColumn(db, 'a.effective_date', 'effectiveDate'), dateColumn(db, 'a.expiry_date', 'expiryDate'),
      'h.department_id as departmentId', 'h.department_name as departmentName', 'h.division_id as divisionId',
      'h.division_name as divisionName', 'h.buh_id as buhId',
      db.raw("CASE WHEN EXISTS (SELECT 1 FROM employees AS code_owner WHERE LOCATE(code_owner.employee_code, h.buh_label) > 0) " +
        "THEN CONCAT('BUH ', h.buh_id) ELSE h.buh_label END AS buhName"));
}

function completeScope(row) {
  return row?.departmentId != null && row.divisionId != null && row.buhId != null;
}

function scopeKey(org) {
  return [org.departmentId, org.divisionId, org.buhId].join(':');
}

function summarizeSeats(rows, purchased, asOf) {
  const assignments = new Map();
  for (const row of rows) {
    const matches = assignments.get(row.allocationId) ?? [];
    matches.push(row);
    assignments.set(row.allocationId, matches);
  }
  if (assignments.size > purchased) return null;
  const groups = new Map();
  const usage = { allocated: [], pending: 0, unknown: 0, ambiguous: false };
  const seats = { purchased, allocated: 0, pending: 0, available: purchased - assignments.size, unattributed: 0 };
  for (const matches of assignments.values()) {
    const [row] = matches;
    if (row.status === 'pending') {
      usage.pending++;
      seats.pending++;
    } else if (row.effectiveDate > asOf || (row.expiryDate && row.expiryDate < asOf)) {
      usage.unknown++;
      usage.ambiguous = true;
      seats.unattributed++;
    } else {
      seats.allocated++;
      const organization = matches.length === 1 && completeScope(row) && asOf >= '2026-11-27' ? {
        departmentId: row.departmentId, departmentName: row.departmentName,
        divisionId: row.divisionId, divisionName: row.divisionName, buhId: row.buhId, buhName: row.buhName,
      } : null;
      if (!organization) seats.unattributed++;
      const key = organization ? scopeKey(organization) : '';
      const count = (groups.get(key)?.count ?? 0) + 1;
      groups.set(key, { organization, count });
    }
  }
  usage.allocated = [...groups.values()];
  return { seats, usage };
}

async function loadSnapshots(db, sources) {
  const [{ asOf }, rows] = await Promise.all([
    db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf")).first(),
    snapshotRows(db, sources.map(source => source.id)),
  ]);
  const verified = sources.flatMap(source => {
    const matches = rows.filter(row => Number(row.id) === source.id);
    return matches.length === 1 && isOriginalDemo(source, matches[0]) ? [{ ...source, ...matches[0], asOf }] : [];
  });
  const [seats, owners] = await Promise.all([
    readCurrentSeats(db, verified.map(row => row.poolId), asOf),
    readDepartments(db, [...new Set(verified.map(row => row.owningDepartmentId).filter(id => id != null))]),
  ]);
  return verified.flatMap(row => {
    const usage = summarizeSeats(seats.filter(seat => seat.poolId === row.poolId), Number(row.purchasedSeats), asOf);
    if (!usage) return [];
    const organizations = new Map();
    const owner = owners.get(row.owningDepartmentId);
    if (completeScope(owner)) organizations.set(owner.departmentId, owner);
    for (const { organization } of usage.usage.allocated) {
      if (organization) organizations.set(organization.departmentId, organization);
    }
    return [{ ...row, ...usage, organizations }];
  });
}

function catalogEntry(snapshot) {
  const { id, subscriptionName, productName, defaultMonthlyCost, asOf, owningDepartmentId, seats, usage, organizations } = snapshot;
  const departmentCounts = new Map();
  for (const { organization, count } of usage.allocated) {
    if (!organization) continue;
    const id = organization.departmentId;
    departmentCounts.set(id, (departmentCounts.get(id) ?? 0) + count);
  }
  const departments = [...organizations.values()].map(({ departmentId, ...org }) => ({
    id: departmentId, ...org, allocatedSeats: departmentCounts.get(departmentId) ?? 0,
  })).sort((a, b) => a.departmentName.localeCompare(b.departmentName) || a.id - b.id);
  return { id, subscriptionName, productName, defaultMonthlyCost, defaultRule, currency, asOf, owningDepartmentId,
    purchasedSeats: seats.purchased, allocatedSeats: seats.allocated, pendingSeats: seats.pending,
    availableSeats: seats.available, unattributedSeats: seats.unattributed, departments };
}

function readScenario(snapshot, body) {
  const fields = ['month', 'method', 'monthlyCost', 'targets', 'dedicatedDepartmentId'];
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !fields.includes(key))) {
    throw invalid('Send only temporary demonstration calculation settings.');
  }
  const { method = defaultRule.method, monthlyCost = snapshot.defaultMonthlyCost,
    targets = defaultRule.targets, dedicatedDepartmentId } = body;
  if (typeof monthlyCost !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/u.test(monthlyCost)) {
    throw invalid('Enter a simulated monthly amount with up to two decimal places.');
  }
  const month = readMonthBody({ month: body.month === undefined ? snapshot.asOf.slice(0, 7) : body.month });
  const [year, monthNumber] = month.split('-').map(Number);
  const effectiveTo = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  const rule = readRule({ method, effectiveFrom: month + '-01', effectiveTo, targets });
  const owner = snapshot.owningDepartmentId;
  if ((method !== 'dedicated' && dedicatedDepartmentId != null)
      || (method === 'dedicated' && owner != null && dedicatedDepartmentId != null && dedicatedDepartmentId !== owner)) {
    throw invalid('Dedicated allocation uses the saved owner when one exists.');
  }
  const dedicatedId = method === 'dedicated' ? owner ?? dedicatedDepartmentId : null;
  if (method === 'dedicated' && !snapshot.organizations.has(dedicatedId)) {
    throw invalid('Choose a verified current department for this dedicated scenario.');
  }
  if (!rule.targets.every(target => snapshot.organizations.has(target.departmentId))) {
    throw invalid('Choose only departments verified for the current subscription snapshot.');
  }
  const { monthly_equivalent: monthlyEquivalent } = calculatePurchaseAmounts({
    purchasedQuantity: snapshot.seats.purchased, billingCycle: 'monthly', pricingModel: 'fixed', fixedPrice: monthlyCost,
  });
  if (method === 'manual' && sumMoney(rule.targets.map(target => target.amount)) !== monthlyEquivalent) {
    throw invalid('Manual amounts must add up to the simulated monthly cost.');
  }
  return { rule, month, dedicatedId, monthlyEquivalent,
    pricingModel: method === 'seat_based' ? 'per_seat' : 'fixed' };
}

function lineSeatCount(line, method, snapshot) {
  if (method !== 'seat_based' && method !== 'license_based') return null;
  if (line.bucket === 'allocated') {
    return snapshot.usage.allocated.find(({ organization }) =>
      organization && scopeKey(organization) === scopeKey(line))?.count ?? null;
  }
  if (line.bucket === 'pending') return snapshot.seats.pending;
  if (line.bucket === 'unused') return snapshot.seats.available;
  if (line.bucket === 'unattributed') {
    if (method === 'seat_based') return snapshot.seats.unattributed;
    const outsideTargets = snapshot.usage.allocated
      .filter(({ organization }) => organization && !snapshot.targetDepartments.has(organization.departmentId))
      .reduce((sum, row) => sum + row.count, 0);
    return snapshot.seats.unattributed + outsideTargets;
  }
  return null;
}

function calculateDemoSnapshot(snapshot, body = {}) {
  const { rule, month, dedicatedId, monthlyEquivalent, pricingModel } = readScenario(snapshot, body);
  const { method } = rule;
  const { seats, asOf } = snapshot;
  const { costCenterId, costCenterName, costCenterCode, owningDepartmentId } = snapshot;
  const subscription = {
    id: snapshot.id, owningDepartmentId: dedicatedId ?? owningDepartmentId,
    costCenterId: dedicatedId != null && dedicatedId !== owningDepartmentId ? null : costCenterId,
  };
  const period = { id: null, currency, quantity: seats.purchased, billingCycle: 'monthly', pricingModel, monthlyEquivalent,
    effectiveFrom: rule.effectiveFrom, effectiveTo: rule.effectiveTo };
  const preview = calculateCostAllocationPreview({ subscription, month, periods: [period], rules: [rule],
    organizations: snapshot.organizations, snapshotUsage: snapshot.usage, asOf });
  const recognized = readMoney(monthlyEquivalent);
  const targetDepartments = new Set(rule.targets.map(target => target.departmentId));
  const lines = preview.lines.map(line => ({
    ...line,
    costCenterName: line.costCenterId != null ? costCenterName : null,
    costCenterCode: line.costCenterId != null ? costCenterCode : null,
    seatCount: lineSeatCount(line, method, { ...snapshot, targetDepartments }),
    allocationPercentage: recognized === 0n ? null : decimalText(roundDivide(readMoney(line.amount) * 1000000n, recognized), 4),
  }));
  const metrics = calculatePeriodMetrics({
    monthlyEquivalent, totalAmount: monthlyEquivalent, pricingModel, billingCycle: 'monthly',
    purchasedQuantity: seats.purchased, allocatedQuantity: seats.allocated, availableQuantity: seats.available,
  });
  const { poolId, licenseTypeName } = snapshot;
  const pools = poolId == null ? [] : [{ poolId, licenseType: licenseTypeName, purchased: seats.purchased,
    status: 'active', capacitySource: 'saved_pool' }];
  const seatSnapshot = pools.length ? createSeatSnapshot({
    asOf, pools, dailyUsage: { byPool: new Map([[poolId, snapshot.usage]]) }, period, pricedPools: pools,
  }) : null;
  return { ...preview, lines, seatSnapshot, financialPeriodIds: [], mode: 'demo_snapshot', isDemo: true, notice,
    asOf, method, monthlyCost: monthlyEquivalent, currency, seats, metrics, rule: { method, targets: rule.targets,
      ...(dedicatedId != null && { dedicatedDepartmentId: dedicatedId, dedicatedDepartmentIsSaved: dedicatedId === owningDepartmentId }) },
    subscriptionName: snapshot.subscriptionName, rollups: attributionRollups(lines),
    posted: false, postingStatus: 'demo_only', assumptions: { recognitionMethod: 'full_month_snapshot', pendingTreatment: 'separate' },
  };
}

function createCostAllocationDemoService({ database = getDatabase } = {}) {
  return {
    catalog: () => database().transaction(async db => {
      const snapshots = await loadSnapshots(db, manifest);
      return { methods, notice, subscriptions: snapshots.map(catalogEntry),
        unavailableIds: manifest.filter(source => !snapshots.some(row => row.id === source.id)).map(source => source.id) };
    }, { readOnly: true }),

    async preview(rawId, body = {}) {
      const id = readSubscriptionId(rawId);
      const source = manifest.find(row => row.id === id);
      if (!source) throw new AuthError(404, 'COST_ALLOCATION_DEMO_NOT_FOUND', 'The subscription is outside the approved demonstration set.');
      return database().transaction(async db => {
        const [snapshot] = await loadSnapshots(db, [source]);
        if (!snapshot) throw new AuthError(409, 'COST_ALLOCATION_DEMO_UNAVAILABLE',
          'The current subscription, verified demo purchase, or active pool could not be confirmed.');
        return calculateDemoSnapshot(snapshot, body);
      }, { readOnly: true });
    },
  };
}

module.exports = { calculateDemoSnapshot, createCostAllocationDemoService, summarizeSeats };
