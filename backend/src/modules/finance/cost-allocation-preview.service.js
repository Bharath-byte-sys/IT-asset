'use strict';

const {
  calendarMonth, calendarRecognitionSegments, calculateRecognitionPreview, dayIndex, decimalText, readMoney,
} = require('./cost-calculation.service.js');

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

// Give leftover cents to the largest remainders. The caller supplies a stable order for ties.
function splitCents(amount, weights) {
  const sum = weights.reduce((total, weight) => total + weight, 0n);
  if (sum === 0n) return weights.map(() => 0n);
  const shares = weights.map((weight, index) => {
    const product = amount * weight;
    return { index, amount: product / sum, remainder: product % sum };
  });
  const remaining = amount - shares.reduce((total, share) => total + share.amount, 0n);
  const ranked = [...shares].sort((a, b) => a.remainder === b.remainder ? a.index - b.index
    : a.remainder > b.remainder ? -1 : 1);
  for (let index = 0; index < Number(remaining); index++) ranked[index].amount++;
  return shares.map(share => share.amount);
}

function ruleSlices(segment, rules, issue) {
  const { from, to } = segment;
  const result = [];
  for (let day = from; day <= to; day++) {
    const matches = rules.filter(rule => rule.from <= day && day <= rule.to);
    if (matches.length > 1) issue('OVERLAPPING_RULES', 'Allocation rules overlap on one or more service days.');
    const rule = matches.length === 1 ? matches[0] : null;
    const previous = result.at(-1);
    if (previous && previous.rule === rule) previous.to = day;
    else result.push({ ...segment, rule, from: day, to: day });
  }
  return result;
}

function usageWeights(slice, readUsage, restrictDepartments, issue) {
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
    const { usage, attributionDay } = readUsage(day);
    if (!usage) {
      issue('SEAT_HISTORY_UNAVAILABLE', 'Verified usage is unavailable for one or more seat-based service days.');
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

function targetWeights(rule, organizations, subscription, issue) {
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

function compatible(rule, period) {
  if (!rule || rule.method === 'dedicated') return true;
  if (rule.method === 'seat_based') return period.pricingModel === 'per_seat';
  return fixedMethods.has(rule.method) && period.pricingModel === 'fixed';
}

function calculateCostAllocationPreview({
  subscription, month, periods, rules, organizations = new Map(), usageByDay, snapshotUsage, asOf,
}) {
  const source = periods.map(period => ({
    ...period, currency: period.currency.trim().toUpperCase(),
    monthlyEquivalent: period.billingCycle === 'one_time' || (period.monthlyEquivalent != null && readMoney(period.monthlyEquivalent) < 0n)
      ? null : period.monthlyEquivalent,
  }));
  const window = calendarMonth(month);
  const issues = new Map();
  const issue = (code, message) => issues.set(code, { code, message });
  const result = { month, subscriptionId: subscription.id, lines: [], totals: [], issues: [], financialPeriodIds: [] };
  let segments;
  try {
    segments = calendarRecognitionSegments(source, window);
  } catch (error) {
    if (error.message !== 'Overlapping financial periods require reconciliation.') throw error;
    return { ...result, issues: [{ code: 'OVERLAPPING_FINANCIAL_PERIODS', message: error.message }] };
  }
  const recognition = calculateRecognitionPreview(source, { month, method: 'calendar_days' });
  if (recognition.unrecognizedPeriodCount) {
    issue('UNRECOGNIZED_FINANCIAL_PERIOD', 'An overlapping financial period has no supported recurring monthly amount.');
  }
  if (!segments.length) issue('NO_FINANCIAL_PERIOD', 'No recorded financial period covers this month.');
  if (subscription.isDemo) issue('DEMO_SUBSCRIPTION', 'This subscription is designated as a demonstration purchase.');
  const datedRules = rules.map(rule => ({
    ...rule, targets: rule.targets ?? [],
    from: dayIndex(rule.effectiveFrom), to: rule.effectiveTo == null ? Infinity : dayIndex(rule.effectiveTo),
  }));
  const asOfDay = dayIndex(asOf);
  const readUsage = snapshotUsage
    ? () => ({ usage: snapshotUsage, attributionDay: asOfDay })
    : day => ({ usage: day <= asOfDay ? usageByDay?.get(day) : null, attributionDay: day });
  const aggregates = new Map();
  function append(slice, bucket, amount, org) {
    if (amount === 0n) return;
    const { period, rule } = slice;
    const method = rule?.method ?? null;
    const key = [period.id, method, bucket, org && organizationKey(org)].join('|');
    const previous = aggregates.get(key);
    const organization = org ?? {};
    aggregates.set(key, {
      bucket, method, financialPeriodId: period.id, currency: period.currency,
      departmentId: organization.departmentId ?? null, departmentName: organization.departmentName ?? null,
      divisionId: organization.divisionId ?? null, divisionName: organization.divisionName ?? null,
      buhId: organization.buhId ?? null, buhName: organization.buhName ?? null,
      costCenterId: organization.departmentId === subscription.owningDepartmentId ? subscription.costCenterId ?? null : null,
      amount: (previous?.amount ?? 0n) + amount,
    });
  }
  function distribute(slice, weights) {
    const validWeights = weights?.length ? weights : [{ bucket: 'unattributed', weight: 1n }];
    const amounts = splitCents(slice.amount, validWeights.map(row => row.weight));
    validWeights.forEach((weight, index) => append(slice, weight.bucket, amounts[index], weight.organization));
  }

  const manual = new Map();
  for (const recognized of recognition.amounts) {
    const matching = segments.filter(segment => segment.period.currency === recognized.currency && segment.period.monthlyEquivalent != null);
    const periodWeights = matching.map(segment => readMoney(segment.period.monthlyEquivalent) * BigInt(segment.to - segment.from + 1));
    const periodAmounts = splitCents(readMoney(recognized.amount), periodWeights);
    matching.forEach((segment, index) => {
      const slices = ruleSlices(segment, datedRules, issue);
      const sliceAmounts = splitCents(periodAmounts[index], slices.map(slice => BigInt(slice.to - slice.from + 1)));
      slices.forEach((slice, sliceIndex) => {
        slice.amount = sliceAmounts[sliceIndex];
        const { rule, period } = slice;
        if (!rule) {
          issue('ALLOCATION_RULE_UNAVAILABLE', 'One or more service days have no applicable allocation rule.');
          return distribute(slice);
        }
        if (!compatible(rule, period)) {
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
          return distribute(slice, usageWeights(slice, readUsage, targetSet, issue));
        }
        return distribute(slice, targetWeights(rule, organizations, subscription, issue));
      });
    });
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
    const remaining = targets.map(([, amount]) => amount);
    for (const slice of slices) {
      const amounts = splitCents(slice.amount, remaining);
      targets.forEach(([departmentId], index) => {
        remaining[index] -= amounts[index];
        append(slice, 'allocated', amounts[index], organizations.get(departmentId));
      });
    }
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
  return result;
}

module.exports = { calculateCostAllocationPreview };
