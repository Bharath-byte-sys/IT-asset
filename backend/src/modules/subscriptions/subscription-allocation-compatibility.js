'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { createCostAllocationRepository } = require('../cost-allocation/cost-allocation.repository.js');
const { checkRuleTargets } = require('../cost-allocation/cost-allocation.validation.js');
const { periodRows } = require('../finance/financial-read.service.js');
const { readDepartments } = require('../finance/cost-allocation-preview.repository.js');
const { calculateCostAllocationPreview } = require('../finance/cost-allocation-preview.service.js');

// Check existing rules without changing their targets, percentages, amounts or dates.
async function checkSubscriptionAllocation(db, id, subscription, effectiveFrom, change) {
  const rules = await createCostAllocationRepository(() => db).listRules(id);
  const applicable = rules.filter(rule => !rule.effectiveTo || rule.effectiveTo >= effectiveFrom);
  for (const rule of applicable) await checkRuleTargets(db, subscription, rule);
  if (!change) return;
  const checked = applicable.filter(rule => rule.method === 'manual'
    || (rule.method === 'seat_based' && change.period.quantity === 0));
  if (!checked.length) return;
  const through = new Date(effectiveFrom + 'T00:00:00.000Z');
  through.setUTCDate(through.getUTCDate() - 1);
  const periods = (await periodRows(db, [id])).map(period => period.id === change.priorPeriodId && !period.effectiveTo
    ? { ...period, effectiveTo: through.toISOString().slice(0, 10) } : period);
  periods.push(change.period);
  const organizations = await readDepartments(db, [...new Set(rules.flatMap(rule => rule.targets.map(target => target.departmentId)))]);
  const months = new Set(checked.map(rule => (rule.effectiveFrom > effectiveFrom ? rule.effectiveFrom : effectiveFrom).slice(0, 7)));
  for (const month of months) {
    const preview = calculateCostAllocationPreview({
      subscription: { id, owningDepartmentId: subscription.departmentId },
      month, periods, rules, organizations, asOf: effectiveFrom,
    });
    const conflict = preview.issues.find(issue => ['INVALID_PRICED_QUANTITY', 'MANUAL_ALLOCATION_MISMATCH',
      'INVALID_MANUAL_TARGETS', 'INVALID_MANUAL_WINDOW'].includes(issue.code));
    const manualWithoutCost = checked.some(rule => rule.method === 'manual' && rule.effectiveFrom.startsWith(month))
      && preview.totals.length !== 1;
    if (conflict || manualWithoutCost) throw new AuthError(409, 'INCOMPATIBLE_COST_ALLOCATION_METHOD',
      'Review the saved cost allocation rule before changing the contract. '
      + (conflict?.message ?? 'Manual amounts require eligible cost in a single currency.'));
  }
}

module.exports = { checkSubscriptionAllocation };
