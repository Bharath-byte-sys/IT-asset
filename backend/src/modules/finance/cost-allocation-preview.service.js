'use strict';

const {
  calendarMonth, calendarRecognitionSegments, calculatePeriodMetrics, calculateRecognitionPreview, dayIndex, decimalText, readMoney, splitCents,
} = require('./cost-calculation.service.js');
const { combineSeatUsage } = require('./cost-allocation-seat-history.js');
const { calculateLicenseSeatMetrics } = require('../licenses/license-operational-metrics.js');

const organizationHistoryStart = dayIndex('2026-11-27');
const fixedMethods = new Set(['equal', 'license_based', 'percentage', 'manual']);
const amountKeys = {
  allocated: 'allocatedAmount', unused: 'unusedAmount', pending: 'pendingAmount', unattributed: 'unattributedAmount',
};

function compareText(left, right) {
  return left < right ? -1 : Number(left > right);
}

function organizationKey(org) {
  return [org.departmentId, org.divisionId, org.buhId].join(':');
}

// fallback: the subscription's recorded users, used only on days that no saved rule covers.
function ruleSlices(segment, rules, issue, fallback = null) {
  const { from, to } = segment;
  const result = [];
  for (let day = from; day <= to; day++) {
    const matches = rules.filter(rule => rule.from <= day && day <= rule.to);
    if (matches.length > 1) issue('OVERLAPPING_RULES', 'Allocation rules overlap on one or more service days.');
    const rule = matches.length === 1 ? matches[0] : matches.length === 0 ? fallback : null;
    const previous = result.at(-1);
    if (previous && previous.rule === rule) previous.to = day;
    else result.push({ ...segment, rule, from: day, to: day });
  }
  return result;
}

function usageWeights(slice, readUsage, restrictDepartments, issue, hasLicensePools) {
  const perSeat = slice.rule.method === 'seat_based';
  const quantity = Number(slice.period.quantity);
  if (perSeat && (!Number.isSafeInteger(quantity) || quantity <= 0)) {
    issue('INVALID_PRICED_QUANTITY', 'The financial period has no positive purchased seat quantity.');
    return [{ bucket: 'unattributed', weight: 1n }];
  }
  const weights = new Map();
  function add(bucket, count, organization) {
    if (!count) return;
    const key = organization ? organizationKey(organization) : bucket;
    const previous = weights.get(key);
    weights.set(key, { bucket, organization, weight: (previous?.weight ?? 0n) + BigInt(count) });
  }
  let missingDays = 0;
  let observedDays = 0;
  let observedWeight = 0;
  for (let day = slice.from; day <= slice.to; day++) {
    const { usage, attributionDay, scopeUnavailable } = readUsage(day, slice.period, perSeat);
    if (!usage) {
      if (scopeUnavailable) issue('PRICED_POOL_SCOPE_UNVERIFIED',
        'The priced quantity could not be matched to the applicable recorded license pools on one or more days.');
      else if (hasLicensePools === false) issue('LICENSE_POOL_REQUIRED', 'No saved license pool exists for this subscription.');
      else issue('SEAT_HISTORY_UNAVAILABLE', 'Verified usage is unavailable for one or more seat-based service days.');
      if (perSeat) add('unattributed', quantity);
      else missingDays++;
      continue;
    }
    const occupied = usage.allocated.reduce((sum, row) => sum + row.count, usage.pending + usage.unknown);
    if (perSeat && occupied > quantity) {
      issue('INVALID_SEAT_HISTORY', 'Recorded occupied seats exceed the financial period purchased quantity.');
      add('unattributed', quantity);
      continue;
    }
    if (usage.ambiguous) issue('INCOMPLETE_SEAT_HISTORY', 'Seat history contains an ambiguous state or overlapping assignment.');
    observedDays++;
    observedWeight += occupied;
    add('pending', usage.pending);
    add('unattributed', usage.unknown);
    if (perSeat) add('unused', quantity - occupied);
    for (const row of usage.allocated) {
      if (attributionDay < organizationHistoryStart || !row.organization?.departmentId) {
        issue('ORGANIZATION_HISTORY_UNAVAILABLE', 'Some recorded assignments lack effective-dated department attribution.');
        add('unattributed', row.count);
      } else if (restrictDepartments && !restrictDepartments.has(row.organization.departmentId)) {
        issue('SEAT_OUTSIDE_RULE_SCOPE', 'Some dated assignments are outside the configured department scope.');
        add('unattributed', row.count);
      } else {
        add('allocated', row.count, row.organization);
      }
    }
  }
  if (!perSeat) {
    if (!observedWeight) {
      issue('NO_RECORDED_SEAT_USAGE', 'The fixed license-based rule has no recorded seat usage in its service window.');
      return [{ bucket: 'unattributed', weight: 1n }];
    }
    // Reserve each unavailable day's portion of the fixed cost without projecting that day's seat usage.
    for (const row of weights.values()) row.weight *= BigInt(observedDays);
    add('unattributed', observedWeight * missingDays);
  }
  return [...weights.entries()].sort(([a], [b]) => compareText(a, b)).map(([, row]) => row);
}

function userWeights(allocation, organizations, issue) {
  const weights = allocation.departments.flatMap(row => {
    const organization = organizations.get(row.departmentId);
    return organization ? [{ bucket: 'allocated', organization, weight: BigInt(row.users) }] : [];
  });
  const missing = allocation.totalUsers - weights.reduce((sum, row) => sum + Number(row.weight), 0);
  if (missing > 0) {
    issue('SOURCE_USERS_UNATTRIBUTED', missing + ' of ' + allocation.totalUsers
      + ' recorded subscription users have no matching department.');
    weights.push({ bucket: 'unattributed', weight: BigInt(missing) });
  }
  return weights;
}

function targetWeights(rule, organizations, subscription, issue) {
  if (rule.method === 'source_users') return userWeights(rule.allocation, organizations, issue);
  if (rule.method === 'dedicated') {
    const org = organizations.get(subscription.owningDepartmentId);
    if (org && (!rule.targets.length || (rule.targets.length === 1 && rule.targets[0].departmentId === org.departmentId))) {
      return [{ bucket: 'allocated', organization: org, weight: 1n }];
    }
    issue('DEDICATED_DEPARTMENT_UNAVAILABLE', 'Dedicated cost requires the saved owning department.');
    return null;
  }
  const targets = [...rule.targets].sort((a, b) => a.departmentId - b.departmentId);
  const validTargets = targets.length > 0 && new Set(targets.map(target => target.departmentId)).size === targets.length
    && targets.every(target => organizations.has(target.departmentId));
  if (!validTargets) {
    issue('INVALID_RULE_DEPARTMENTS', 'Allocation targets must be distinct saved departments.');
    return null;
  }
  const weights = targets.map(target => ({
    bucket: 'allocated', organization: organizations.get(target.departmentId),
    weight: rule.method === 'equal' ? 1n : percentageWeight(target.percentage),
  }));
  if (rule.method === 'percentage' && (weights.some(row => row.weight < 0n)
      || weights.reduce((sum, row) => sum + row.weight, 0n) !== 1000000n)) {
    issue('INVALID_RULE_PERCENTAGES', 'Allocation percentages must total 100%.');
    return null;
  }
  return weights;
}

function percentageWeight(value) {
  if (typeof value !== 'string' || !/^\d{1,3}(?:\.\d{1,4})?$/u.test(value)) return -1000001n;
  const [whole, fraction = ''] = value.split('.');
  const weight = BigInt(whole + fraction.padEnd(4, '0'));
  return weight <= 1000000n ? weight : -1000001n;
}

function manualAmounts(rule, slices, organizations, issue) {
  const amounts = new Map();
  try {
    for (const target of rule.targets) {
      const value = readMoney(target.amount);
      if (value < 0n || amounts.has(target.departmentId) || !organizations.has(target.departmentId)) {
        throw new TypeError('Invalid manual target.');
      }
      amounts.set(target.departmentId, value);
    }
  } catch {
    issue('INVALID_MANUAL_TARGETS', 'Manual amounts require exact nonnegative amounts for distinct saved departments.');
    return null;
  }
  const currencies = new Set(slices.map(slice => slice.period.currency));
  const recognized = slices.reduce((sum, slice) => sum + slice.amount, 0n);
  const configured = [...amounts.values()].reduce((sum, amount) => sum + amount, 0n);
  if (!amounts.size || currencies.size !== 1 || (rule.currency && !currencies.has(rule.currency)) || configured !== recognized) {
    issue('MANUAL_ALLOCATION_MISMATCH', 'Manual allocations must reconcile to the recognized cost in a single source currency.');
    return null;
  }
  return [...amounts].sort(([left], [right]) => left - right);
}

function compatible(rule, period, subscription) {
  if (!rule || rule.method === 'dedicated' || rule.method === 'source_users') return true;
  if (rule.method === 'seat_based') return period.pricingModel === 'per_seat';
  return fixedMethods.has(rule.method) && (period.pricingModel ?? subscription.pricingModel) === 'fixed';
}

function metricsForPool(purchased, usage, verified) {
  const assigned = verified && usage && !usage.unknown ? usage.allocated.reduce((count, group) => count + group.count, 0) : null;
  const pending = assigned == null ? null : usage.pending;
  const occupied = assigned == null ? null : assigned + pending;
  const validCapacity = purchased != null && occupied != null && occupied <= purchased;
  const utilization = validCapacity ? calculateLicenseSeatMetrics(purchased, assigned).utilizationPercentage : null;
  return {
    purchased, assigned, pending, occupied, available: validCapacity ? purchased - occupied : null,
    utilizationPercentage: utilization,
  };
}

function pricedPoolScope(period, activePools, periodLinks) {
  if (!period || period.quantity == null) return null;
  const linked = periodLinks?.get(period.id);
  if (linked?.size) {
    if (linked.size !== 1) return null;
    const match = activePools.find(pool => linked.has(pool.poolId));
    return match?.purchased === Number(period.quantity) && match.status === 'active' ? [match] : null;
  }
  if (!activePools.length || activePools.some(pool => pool.status !== 'active' || pool.purchased == null)) return null;
  return activePools.reduce((sum, pool) => sum + pool.purchased, 0) === Number(period.quantity) ? activePools : null;
}

function financialInfo(period) {
  const { monthlyCostPerSeat } = calculatePeriodMetrics({ ...period, purchasedQuantity: period.quantity });
  return { periodId: period.id, currency: period.currency, pricedQuantity: period.quantity,
    monthlyCostPerSeat, monthlyEquivalent: period.monthlyEquivalent, pricingModel: period.pricingModel,
    effectiveFrom: period.effectiveFrom, effectiveTo: period.effectiveTo };
}

function poolFinancialDetails(period, pricedPools) {
  if (!period || !pricedPools.length) return new Map();
  const details = financialInfo(period);
  if (pricedPools.length === 1) return new Map([[pricedPools[0].poolId, details]]);
  if (period.pricingModel !== 'per_seat' || period.monthlyEquivalent == null) return new Map();

  // Only a verified common per-seat price can be apportioned across multiple pools.
  const amounts = splitCents(readMoney(period.monthlyEquivalent), pricedPools.map(pool => BigInt(pool.purchased)));
  return new Map(pricedPools.map((pool, index) => [pool.poolId, {
    ...details, pricedQuantity: pool.purchased, monthlyEquivalent: decimalText(amounts[index]),
  }]));
}

function createSeatSnapshot({ asOf, pools, dailyUsage, period, pricedPools = [], historyAvailable = true }) {
  const emptyUsage = combineSeatUsage([]);
  const financialByPool = poolFinancialDetails(period, pricedPools);
  const rows = pools.map(({ poolId, licenseType, purchased, status, capacitySource }) => {
    const usage = dailyUsage ? dailyUsage.byPool.get(poolId) ?? emptyUsage : null;
    return {
      poolId, licenseType, status, capacitySource,
      ...metricsForPool(purchased, usage, status === 'active'),
      financial: financialByPool.get(poolId) ?? null,
    };
  });
  const knownPools = asOf != null && historyAvailable && rows.every(pool => pool.status === 'active');
  const purchased = knownPools && rows.every(pool => pool.purchased != null)
    ? rows.reduce((sum, row) => sum + row.purchased, 0) : null;
  const usage = knownPools && (dailyUsage || rows.length === 0)
    ? combineSeatUsage(rows.map(row => dailyUsage?.byPool.get(row.poolId))) : null;
  const totals = metricsForPool(purchased, usage, knownPools);
  // A cohort total is only complete when each row is independently reconcilable.
  if (rows.some(row => row.available == null)) {
    totals.available = null;
    totals.utilizationPercentage = null;
  }
  const datedAttributionAvailable = asOf != null && dayIndex(asOf) >= organizationHistoryStart;
  const unattributed = usage?.allocated.reduce((sum, row) =>
    sum + (!datedAttributionAvailable || !row.organization?.departmentId ? row.count : 0), 0) ?? null;
  let message = null;
  if (!asOf) message = 'The selected month does not yet have a recorded UTC seat date.';
  else if (!historyAvailable) message = 'A later pool cannot establish capacity for this historical date.';
  else if (!rows.length) message = 'No active license pools are recorded for this date.';
  else if (!knownPools || purchased == null) message = 'Historical pool capacity or status is incomplete for this date. Unverified totals are unavailable.';
  else if (totals.available == null) message = 'Recorded assignment history is incomplete or does not reconcile with pool capacity for this date.';
  return {
    asOf, poolCount: knownPools ? rows.length : null,
    purchased: totals.purchased, allocated: totals.assigned, pending: totals.pending, occupied: totals.occupied,
    available: totals.available, utilizationPercentage: totals.utilizationPercentage, unattributed, unverified: usage?.unknown ?? null,
    currency: period?.currency ?? null, monthlyCostPerSeat: period ? financialInfo(period).monthlyCostPerSeat : null,
    pools: rows, message,
  };
}

function calculateCostAllocationPreview({
  subscription, month, periods, rules, organizations = new Map(), usageByDay, snapshotUsage, hasLicensePools, asOf,
  poolStatesByDay, periodLinks, userAllocation = null, defaultBasis = userAllocation ? 'users' : null, projectRemainingDays = false,
}) {
  const source = periods.map(period => ({
    ...period, currency: period.currency.trim().toUpperCase(),
    monthlyEquivalent: period.billingCycle === 'one_time' || (period.monthlyEquivalent != null && readMoney(period.monthlyEquivalent) < 0n)
      ? null : period.monthlyEquivalent,
  }));
  const window = calendarMonth(month);
  const issues = new Map();
  const issue = (code, message) => issues.set(code, { code, message });
  const result = { month, subscriptionId: subscription.id, lines: [], totals: [], issues: [], financialPeriodIds: [],
    ...(!snapshotUsage && { seatSnapshot: null }) };
  const asOfDay = dayIndex(asOf);
  const snapshotDay = Math.min(window.last, asOfDay);
  const snapshotDate = snapshotDay < window.first ? null : new Date(snapshotDay * 86400000).toISOString().slice(0, 10);
  const snapshotPools = poolStatesByDay?.get(snapshotDay) ?? [];
  function setSnapshot(period) {
    if (!snapshotUsage && poolStatesByDay) {
      const scope = pricedPoolScope(period, snapshotPools, periodLinks);
      result.seatSnapshot = createSeatSnapshot({
        asOf: snapshotDate, pools: snapshotPools, dailyUsage: usageByDay?.get(snapshotDay), period,
        historyAvailable: poolStatesByDay.has(snapshotDay),
        pricedPools: scope ?? [],
      });
    }
  }
  let segments;
  try {
    segments = calendarRecognitionSegments(source, window);
  } catch (error) {
    if (error.message !== 'Overlapping financial periods require reconciliation.') throw error;
    setSnapshot(null);
    return { ...result, issues: [{ code: 'OVERLAPPING_FINANCIAL_PERIODS', message: error.message }] };
  }
  const recognition = calculateRecognitionPreview(source, { month, method: 'calendar_days' });
  if (recognition.unrecognizedPeriodCount) {
    issue('UNRECOGNIZED_FINANCIAL_PERIOD',
      'A financial period covering this month is a one-time purchase or has no usable recurring monthly amount.');
  }
  if (!segments.length) issue('NO_FINANCIAL_PERIOD', 'No recorded financial period covers this month.');
  if (subscription.isDemo) issue('DEMO_SUBSCRIPTION', 'This subscription is designated as a demonstration purchase.');
  const datedRules = rules.map(rule => ({
    ...rule, targets: rule.targets ?? [],
    from: dayIndex(rule.effectiveFrom), to: rule.effectiveTo == null ? Infinity : dayIndex(rule.effectiveTo),
  }));
  const userRule = defaultBasis === 'users' && userAllocation?.departments?.length
    ? { id: 'subscription-users', method: 'source_users', targets: [], allocation: userAllocation, from: -Infinity, to: Infinity }
    : null;
  // Assigned seats: per-seat pricing charges each department for its seats and keeps unused seats visible;
  // fixed pricing divides the cost by assigned seats (license-based).
  const seatRules = defaultBasis === 'seats' ? {
    perSeat: { id: 'assigned-seats', method: 'seat_based', targets: [], automatic: true, from: -Infinity, to: Infinity },
    fixed: { id: 'assigned-seats', method: 'license_based', targets: [], automatic: true, from: -Infinity, to: Infinity },
  } : null;
  // No seat assigned and no recorded users yet: the owning department carries the whole cost.
  const ownerRule = defaultBasis === 'owner' && subscription.owningDepartmentId != null
    ? { id: 'owning-department', method: 'dedicated', targets: [], automatic: true, from: -Infinity, to: Infinity }
    : null;
  const fallbackFor = period => seatRules
    ? (period.pricingModel ?? subscription.pricingModel) === 'per_seat' ? seatRules.perSeat : seatRules.fixed
    : userRule ?? ownerRule;
  setSnapshot(segments.find(segment => segment.from <= snapshotDay && segment.to >= snapshotDay)?.period);
  function readUsage(day, period, perSeat) {
    if (snapshotUsage) return { usage: snapshotUsage, attributionDay: asOfDay };
    // In the month in progress, the remaining days assume today's assigned seats. A month is posted only after it
    // ends (from its full recorded history), so this projection is shown in the preview only.
    const projected = projectRemainingDays && day > asOfDay && asOfDay >= window.first && asOfDay <= window.last;
    const usageDay = projected ? asOfDay : day;
    const usage = day <= asOfDay || projected ? usageByDay?.get(usageDay) : null;
    if (usage && projected) issue('PROJECTED_FROM_TODAY', "Days after today assume today's assigned seats until the month ends.");
    if (!usage || !poolStatesByDay) return { usage, attributionDay: usageDay };

    const pools = poolStatesByDay.get(usageDay) ?? [];
    if (!pools.length) return { usage: null, attributionDay: usageDay };
    const scope = perSeat ? pricedPoolScope(period, pools, periodLinks) : pools;
    if (!scope) return { usage: null, attributionDay: usageDay, scopeUnavailable: true };
    if (scope.some(pool => pool.status !== 'active')) return { usage: null, attributionDay: usageDay };
    const selected = combineSeatUsage(scope.map(pool => usage.byPool.get(pool.poolId)));
    return { usage: selected, attributionDay: usageDay };
  }
  const aggregates = new Map();
  function append(slice, bucket, amount, org) {
    if (amount === 0n) return;
    const { period, rule } = slice;
    const method = rule?.method ?? null;
    const key = [period.id, method, bucket, org && organizationKey(org)].join('|');
    const previous = aggregates.get(key);
    const organization = org ?? {};
    const costCenterId = organization.departmentId === subscription.owningDepartmentId ? subscription.costCenterId ?? null : null;
    aggregates.set(key, {
      bucket, method, financialPeriodId: period.id, currency: period.currency,
      departmentId: organization.departmentId ?? null, departmentName: organization.departmentName ?? null,
      divisionId: organization.divisionId ?? null, divisionName: organization.divisionName ?? null,
      buhId: organization.buhId ?? null, buhName: organization.buhName ?? null,
      costCenterId,
      ...(costCenterId != null && subscription.costCenterName != null && {
        costCenterName: subscription.costCenterName, costCenterCode: subscription.costCenterCode,
      }),
      amount: (previous?.amount ?? 0n) + amount,
    });
  }
  function distribute(slice, weights) {
    const validWeights = weights?.length ? weights : [{ bucket: 'unattributed', weight: 1n }];
    const amounts = splitCents(slice.amount, validWeights.map(row => row.weight));
    validWeights.forEach((weight, index) => append(slice, weight.bucket, amounts[index], weight.organization));
  }

  function distributeSlices(slices, weights, remaining) {
    for (const slice of slices) {
      const amounts = splitCents(slice.amount, remaining);
      weights.forEach((weight, index) => {
        remaining[index] -= amounts[index];
        append(slice, weight.bucket, amounts[index], weight.organization);
      });
    }
  }

  const manual = new Map();
  for (const recognized of recognition.amounts) {
    const fixedShares = new Map();
    const matching = segments.filter(segment => segment.period.currency === recognized.currency && segment.period.monthlyEquivalent != null);
    const periodWeights = matching.map(segment => readMoney(segment.period.monthlyEquivalent) * BigInt(segment.to - segment.from + 1));
    const periodAmounts = splitCents(readMoney(recognized.amount), periodWeights);
    matching.forEach((segment, index) => {
      const slices = ruleSlices(segment, datedRules, issue, fallbackFor(segment.period));
      const sliceAmounts = splitCents(periodAmounts[index], slices.map(slice => BigInt(slice.to - slice.from + 1)));
      slices.forEach((slice, sliceIndex) => {
        slice.amount = sliceAmounts[sliceIndex];
        const { rule, period } = slice;
        if (!rule) {
          issue('ALLOCATION_RULE_UNAVAILABLE', 'One or more service days have no applicable allocation rule.');
          return distribute(slice);
        }
        if (!compatible(rule, period, subscription)) {
          issue('ALLOCATION_PRICING_MODEL_MISMATCH', 'An allocation rule is incompatible with the recorded pricing model.');
          return distribute(slice);
        }
        if (rule.method === 'manual') {
          const list = manual.get(rule) ?? [];
          list.push(slice);
          manual.set(rule, list);
          return;
        }
        if (rule.method === 'seat_based' || rule.method === 'license_based') {
          const targetSet = rule.targets.length ? new Set(rule.targets.map(target => target.departmentId)) : null;
          return distribute(slice, usageWeights(slice, readUsage, targetSet, issue, hasLicensePools));
        }
        if (rule.method === 'equal' || rule.method === 'percentage' || rule.method === 'source_users') {
          const list = fixedShares.get(rule) ?? [];
          list.push(slice);
          fixedShares.set(rule, list);
          return;
        }
        return distribute(slice, targetWeights(rule, organizations, subscription, issue));
      });
    });
    for (const [rule, slices] of fixedShares) {
      const weights = targetWeights(rule, organizations, subscription, issue);
      if (!weights) {
        slices.forEach(slice => distribute(slice));
        continue;
      }
      // Round the department totals once and preserve the amount of each financial slice.
      const total = slices.reduce((sum, slice) => sum + slice.amount, 0n);
      distributeSlices(slices, weights, splitCents(total, weights.map(row => row.weight)));
    }
  }
  for (const [rule, slices] of manual) {
    if (rule.from !== window.first || rule.to !== window.last) {
      issue('INVALID_MANUAL_WINDOW', 'Manual amounts require a rule covering one entire calendar month.');
      slices.forEach(slice => distribute(slice));
      continue;
    }
    const targets = manualAmounts(rule, slices, organizations, issue);
    if (!targets) {
      slices.forEach(slice => distribute(slice));
      continue;
    }
    const weights = targets.map(([departmentId]) => ({
      bucket: 'allocated', organization: organizations.get(departmentId),
    }));
    distributeSlices(slices, weights, targets.map(([, amount]) => amount));
  }
  const lines = [...aggregates.values()].sort((a, b) => a.financialPeriodId - b.financialPeriodId
    || compareText(a.bucket, b.bucket) || a.departmentId - b.departmentId || a.divisionId - b.divisionId || a.buhId - b.buhId);
  result.lines = lines.map(line => ({ ...line, amount: decimalText(line.amount) }));
  result.totals = recognition.amounts.map(({ currency, amount }) => {
    const totals = { allocatedAmount: 0n, unusedAmount: 0n, pendingAmount: 0n, unattributedAmount: 0n };
    for (const line of lines) if (line.currency === currency) totals[amountKeys[line.bucket]] += line.amount;
    const reconciled = Object.values(totals).reduce((sum, value) => sum + value, 0n) === readMoney(amount);
    return { currency, recognizedAmount: amount,
      ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, decimalText(value)])), reconciled };
  });
  result.financialPeriodIds = segments.map(segment => segment.period.id);
  result.issues = [...issues.values()];
  if (userRule) {
    const { unattributed, ...summary } = userAllocation;
    result.userAllocation = { ...summary, applied: lines.some(line => line.method === 'source_users') };
  }
  result.defaultBasis = defaultBasis;
  return result;
}

module.exports = { calculateCostAllocationPreview, createSeatSnapshot };
