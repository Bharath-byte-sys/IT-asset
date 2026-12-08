'use strict';

const { calculateCostAllocationPreview } = require('../finance/cost-allocation-preview.service.js');
const { readDepartments } = require('../finance/cost-allocation-preview.repository.js');
const { sumMoney } = require('../finance/cost-calculation.service.js');
const { SAMPLE } = require('../finance/financial-data-class.js');

const rulesWithoutSeats = new Set(['dedicated', 'equal', 'percentage', 'manual']);

async function priorSampleSplits(db, subscriptionId, month, periodIds) {
  const rows = await db('subscription_cost_allocations as line')
    .join('subscription_cost_allocation_months as posting', 'posting.id', 'line.posting_id')
    .where({ 'line.subscription_id': subscriptionId, 'posting.subscription_id': subscriptionId,
      'line.data_class': SAMPLE, 'posting.data_class': SAMPLE }).whereNotNull('posting.posted_at')
    .where('posting.period_month', '<', month + '-01').whereIn('line.financial_period_id', periodIds)
    .select('posting.id as postingId', 'line.financial_period_id as financialPeriodId', 'line.currency', 'line.amount',
      'line.bucket', 'line.allocation_basis as method', 'line.finance_classification as financeClassification',
      'line.department_id as departmentId', 'line.department_name as departmentName',
      'line.division_id as divisionId', 'line.division_name as divisionName',
      'line.buh_id as buhId', 'line.buh_name as buhName', 'line.cost_center_id as costCenterId')
    .orderBy('posting.period_month', 'desc').orderBy('line.id');
  const latest = new Map();
  for (const { postingId, ...line } of rows) {
    const group = latest.get(line.financialPeriodId);
    if (!group) latest.set(line.financialPeriodId, { postingId, items: [line] });
    else if (group.postingId === postingId) group.items.push(line);
  }
  return latest;
}

async function buildSamplePreview(db, { id, departmentId, month, today, periods, rules, posted }) {
  if (!periods.length || posted?.postedAt) return null;
  const savedRules = rules.filter(rule => rulesWithoutSeats.has(rule.method));
  const departments = [departmentId, ...savedRules.flatMap(rule => rule.targets.map(target => target.departmentId))];
  const organizations = await readDepartments(db, [...new Set(departments.filter(value => value != null))]);
  const preview = calculateCostAllocationPreview({
    subscription: { id, owningDepartmentId: departmentId }, month, periods,
    rules: savedRules, organizations, asOf: today,
  });
  if (!preview.totals.length || !preview.lines.length || !preview.totals.every(total => total.reconciled)) return null;
  const byPeriod = new Map();
  for (const line of preview.lines) {
    if (!byPeriod.has(line.financialPeriodId)) byPeriod.set(line.financialPeriodId, []);
    byPeriod.get(line.financialPeriodId).push(line);
  }
  const latest = await priorSampleSplits(db, id, month, [...byPeriod.keys()]);
  const items = [...byPeriod].flatMap(([periodId, lines]) => {
    const carry = latest.get(periodId)?.items;
    // Retain classified department and unallocated snapshots when this exact cost repeats.
    const sameSplitBasis = carry?.every(line => line.currency === lines[0].currency)
      && sumMoney(carry.map(line => line.amount)) === sumMoney(lines.map(line => line.amount));
    return sameSplitBasis ? carry : lines;
  });
  const completed = month < today.slice(0, 7);
  const date = new Date(month + '-01T00:00:00.000Z');
  date.setUTCMonth(date.getUTCMonth() + 1);
  const reason = posted?.postingId != null ? 'An existing SAMPLE month record needs review before posting.'
    : completed ? null : 'SAMPLE posting opens on ' + date.toISOString().slice(0, 10) + ' UTC.';
  return { dataClass: SAMPLE, label: 'Fictional SAMPLE allocation preview', month, items,
    canPost: completed && posted?.postingId == null, reason };
}

module.exports = { buildSamplePreview };
