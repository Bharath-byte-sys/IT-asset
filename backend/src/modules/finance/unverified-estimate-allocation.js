'use strict';

const { decimalText, readMoney, splitCents } = require('./cost-calculation.service.js');

// Planning-only department split of an unverified monthly estimate (Draft / Pending approval subscriptions).
// It never writes, never feeds official reporting and never stands in for a posted month.
const percentScale = 10000n; // allocation_percentage is DECIMAL(7,4)
const seatMethods = new Set(['seat_based', 'license_based']);

function monthBounds(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { first: month + '-01', last: month + '-' + String(last).padStart(2, '0') };
}

// The saved rule set in effect during the month; the latest start wins when several overlap.
function ruleForMonth(rules, month) {
  const { first, last } = monthBounds(month);
  return [...(rules ?? [])]
    .filter(rule => rule.effectiveFrom <= last && (rule.effectiveTo == null || rule.effectiveTo >= first))
    .sort((left, right) => (right.effectiveFrom > left.effectiveFrom ? 1 : right.effectiveFrom < left.effectiveFrom ? -1 : 0))[0]
    ?? null;
}

function percentUnits(value) {
  if (value == null || !/^\d{1,3}(?:\.\d{1,4})?$/u.test(String(value))) return null;
  const [whole, fraction = ''] = String(value).split('.');
  return BigInt(whole + fraction.padEnd(4, '0'));
}

function percentText(units) {
  return decimalText(units, 4);
}

// Include the unattributed share in rounding so the budget is conserved.
function weighted(total, targets, totalUnits) {
  const weights = [...targets.map(target => target.units), 100n * percentScale - totalUnits];
  const amounts = splitCents(total, weights);
  return targets.map(({ departmentId, units }, index) => ({
    departmentId, percentage: percentText(units), amount: amounts[index],
  }));
}

/**
 * Returns { basis, method, ruleId, lines: [{ departmentId, percentage, amount }], unattributedAmount, issue }.
 * Amounts are decimal strings in the estimate currency.
 */
function splitUnverifiedEstimate(estimate, { month, rules, owningDepartmentId }) {
  const total = readMoney(estimate.amount);
  const rule = ruleForMonth(rules, month);
  const result = (basis, lines, issue = null) => {
    const allocated = lines.reduce((sum, line) => sum + line.amount, 0n);
    return {
      basis, ruleId: rule?.id ?? null,
      // A single 100% share is how "Dedicated" to a non-owning department is saved.
      method: rule?.method === 'percentage' && rule.targets?.length === 1 && Number(rule.targets[0].percentage) === 100
        ? 'dedicated' : rule?.method ?? null,
      lines: lines.map(line => ({ ...line, amount: decimalText(line.amount) })),
      unattributedAmount: decimalText(total - allocated), issue,
    };
  };
  const owner = owningDepartmentId == null ? null : Number(owningDepartmentId);
  const toOwner = basis => owner == null
    ? result(basis, [], 'NO_OWNING_DEPARTMENT')
    : result(basis, [{ departmentId: owner, percentage: percentText(100n * percentScale), amount: total }]);

  if (!rule) return result('none', [], 'ALLOCATION_RULE_UNAVAILABLE');
  if (rule.method === 'dedicated') return toOwner('rule');
  if (seatMethods.has(rule.method)) return result('rule', [], 'SEAT_BASIS_UNAVAILABLE');
  const targets = (rule.targets ?? []).filter(target => target.departmentId != null);
  if (!targets.length) return result('rule', [], 'RULE_TARGETS_MISSING');
  if (rule.method === 'equal') {
    const count = BigInt(targets.length);
    const base = 100n * percentScale / count;
    const units = targets.map((target, index) => ({
      departmentId: Number(target.departmentId),
      units: index === targets.length - 1 ? 100n * percentScale - base * (count - 1n) : base,
    }));
    return result('rule', weighted(total, units, 100n * percentScale));
  }
  if (rule.method === 'percentage') {
    const units = targets.map(target => ({ departmentId: Number(target.departmentId), units: percentUnits(target.percentage) }));
    if (units.some(target => target.units == null)) return result('rule', [], 'RULE_PERCENTAGE_INVALID');
    const totalUnits = units.reduce((sum, target) => sum + target.units, 0n);
    if (totalUnits > 100n * percentScale) return result('rule', [], 'RULE_PERCENTAGE_INVALID');
    return result('rule', weighted(total, units, totalUnits));
  }
  if (rule.method === 'manual') {
    if (rule.currency !== estimate.currency) return result('rule', [], 'MANUAL_CURRENCY_MISMATCH');
    const lines = targets.map(target => ({ departmentId: Number(target.departmentId), percentage: null, amount: readMoney(String(target.amount)) }));
    const allocated = lines.reduce((sum, line) => sum + line.amount, 0n);
    return result('rule', lines, allocated === total ? null : 'MANUAL_AMOUNT_UNRECONCILED');
  }
  return result('rule', [], 'RULE_METHOD_UNSUPPORTED');
}

module.exports = { ruleForMonth, splitUnverifiedEstimate };
