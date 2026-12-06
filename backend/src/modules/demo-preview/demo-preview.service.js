'use strict';

// Read-only Phase 1 Demo Preview. The simulated workflow is stored as ONE labelled app_settings record and is joined live
// to the existing main subscriptions and organization. It never enters official tables, reports, approval queues or
// license assignment, and nothing here can approve, post or allocate.
const { readDepartments } = require('../finance/cost-allocation-preview.repository.js');

const settingKey = 'phase1_demo_preview';

function cents(amount) {
  const [whole, fraction = ''] = String(amount).split('.');
  return BigInt(whole + fraction.padEnd(2, '0').slice(0, 2));
}
function money(value) {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(3, '0');
  return (negative ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2);
}
function totalsBy(rows, key) {
  const buckets = new Map();
  for (const row of rows) {
    const id = key(row);
    const entry = buckets.get(id) ?? { ...row.__group, amounts: new Map() };
    entry.amounts.set(row.currency, (entry.amounts.get(row.currency) ?? 0n) + cents(row.amount));
    buckets.set(id, entry);
  }
  return [...buckets.values()].map(({ amounts, ...group }) => ({
    ...group, totals: [...amounts].sort().map(([currency, amount]) => ({ currency, amount: money(amount) })),
  }));
}
function currencyTotals(rows) {
  const amounts = new Map();
  for (const row of rows) amounts.set(row.currency, (amounts.get(row.currency) ?? 0n) + cents(row.amount));
  return [...amounts].sort().map(([currency, amount]) => ({ currency, amount: money(amount) }));
}

// Grants use the same OR semantics as the BUH dashboard: any matching level makes a row visible.
function inScope(grants, { buhId, divisionId, departmentId }) {
  if (!grants) return true;
  return grants.some(grant => (grant.level === 'buh' && grant.id === buhId)
    || (grant.level === 'division' && grant.id === divisionId) || (grant.level === 'department' && grant.id === departmentId));
}

async function loadRecord(db) {
  const row = await db('app_settings').where('setting_key', settingKey).first('setting_value', 'revision', 'updated_at');
  if (!row) return null;
  const value = typeof row.setting_value === 'string' ? JSON.parse(row.setting_value) : row.setting_value;
  if (value?.dataClass !== 'DEMO' || !Array.isArray(value.scenarios)) return null;
  return { ...value, revision: Number(row.revision) };
}

async function organizationNames(db, scenarios) {
  const departmentIds = new Set();
  for (const scenario of scenarios) {
    if (scenario.allocationDepartmentId != null) departmentIds.add(Number(scenario.allocationDepartmentId));
    for (const rule of scenario.allocationRules) for (const target of rule.targets) departmentIds.add(Number(target.departmentId));
    for (const line of scenario.postedMonths.flatMap(month => month.lines)) departmentIds.add(Number(line.departmentId));
  }
  const subscriptions = await db('subscriptions as s')
    .join('vendors as v', 'v.id', 's.vendor_id').join('products as p', 'p.id', 's.product_id')
    .whereIn('s.id', scenarios.map(scenario => scenario.subscriptionId))
    .select('s.id', 's.subscription_name as subscriptionName', 's.subscription_reference_id as subscriptionReferenceId',
      's.status', 'v.vendor_name as vendorName', 'p.product_name as productName', 's.buh_id as buhId',
      's.division_id as divisionId', 's.department_id as departmentId');
  for (const row of subscriptions) if (row.departmentId != null) departmentIds.add(Number(row.departmentId));
  const departments = await readDepartments(db, [...departmentIds]);
  const department = id => id == null ? null : departments.get(Number(id)) ?? departments.get(String(id)) ?? null;
  return { subscriptions: new Map(subscriptions.map(row => [Number(row.id), row])), department };
}

function lineView(line, department, scenario, month) {
  const org = department(line.departmentId);
  return {
    key: line.key, periodMonth: month.periodMonth, monthStatus: month.status, isLocked: line.isLocked,
    subscriptionId: scenario.subscriptionId, scenarioRef: scenario.scenarioRef,
    departmentId: line.departmentId, departmentName: org?.departmentName ?? null,
    divisionId: line.divisionId, divisionName: org?.divisionName ?? null, buhId: line.buhId, buhName: org?.buhName ?? null,
    basis: line.basis, bucket: line.bucket, amount: line.amount, currency: line.currency, remapped: line.remapped,
  };
}

async function buildPreview(db, { grants = null, includeDetails = true } = {}) {
  const record = await loadRecord(db);
  if (!record) return { dataClass: 'DEMO', available: false, scenarios: [], lines: [] };
  const { subscriptions, department } = await organizationNames(db, record.scenarios);
  const issues = [];
  const scenarios = [];
  const lines = [];
  for (const scenario of record.scenarios) {
    const main = subscriptions.get(Number(scenario.subscriptionId));
    if (!main) { issues.push(scenario.scenarioRef + ': main subscription #' + scenario.subscriptionId + ' no longer exists.'); continue; }
    const ownerOrg = main.departmentId != null ? department(main.departmentId) : department(scenario.allocationDepartmentId);
    const organization = {
      source: scenario.organizationSource,
      departmentId: ownerOrg?.departmentId ?? null, departmentName: ownerOrg?.departmentName ?? null,
      divisionId: ownerOrg?.divisionId ?? null, divisionName: ownerOrg?.divisionName ?? null,
      buhId: ownerOrg?.buhId ?? null, buhName: ownerOrg?.buhName ?? null,
    };
    const scenarioLines = scenario.postedMonths.flatMap(month => month.lines.map(line => lineView(line, department, scenario, month)));
    for (const line of scenarioLines) if (!line.departmentName) issues.push(scenario.scenarioRef + ': department ' + line.departmentId + ' is missing.');
    const visibleLines = scenarioLines.filter(line => inScope(grants, line));
    const scenarioVisible = !grants || visibleLines.length > 0 || (organization.departmentId != null && inScope(grants, organization));
    if (!scenarioVisible) continue;
    lines.push(...visibleLines);
    const months = scenario.postedMonths.map(month => ({
      periodMonth: month.periodMonth, status: month.status, approvalReference: month.approvalReference,
      postedAt: month.postedAt, postedBy: month.postedBy, closedAt: month.closedAt, closedBy: month.closedBy,
      totals: currencyTotals(visibleLines.filter(line => line.periodMonth === month.periodMonth)),
    }));
    const latestApproval = scenario.approvals.at(-1);
    const base = {
      scenarioRef: scenario.scenarioRef, scenarioName: scenario.scenarioName, scenarioStatus: scenario.scenarioStatus,
      subscription: { id: main.id, name: main.subscriptionName, referenceId: main.subscriptionReferenceId, status: main.status,
        vendorName: main.vendorName, productName: main.productName },
      ownerSelectedMatch: scenario.ownerSelectedMatch, organization,
      term: scenario.terms[0] ?? null, months, lines: visibleLines, lineTotals: currencyTotals(visibleLines),
      approvalStatus: latestApproval ? { status: latestApproval.status, decidedAt: latestApproval.decidedAt, readOnly: true } : null,
      pendingAdjustments: scenario.adjustments.filter(row => row.status !== 'applied').length,
    };
    scenarios.push(includeDetails ? {
      ...base,
      licensePools: scenario.licensePools, financialHistory: scenario.financialHistory, invoices: scenario.invoices,
      approvals: scenario.approvals, adjustments: scenario.adjustments,
      documents: scenario.documents.map(({ storageKey, ...document }) => document),
      allocationRules: scenario.allocationRules.map(rule => ({ ...rule, targets: rule.targets.map(target => {
        const org = department(target.departmentId);
        return { ...target, departmentName: org?.departmentName ?? null, divisionName: org?.divisionName ?? null, buhName: org?.buhName ?? null };
      }) })),
    } : base);
  }
  const group = (line, level) => ({ ...line, __group: {
    id: line[level + 'Id'], name: line[level + 'Name'],
    ...(level === 'department' && { divisionName: line.divisionName, buhName: line.buhName }),
    ...(level === 'division' && { buhName: line.buhName }),
  } });
  return {
    dataClass: 'DEMO', available: true, label: record.label, officialReporting: 'excluded', importedAt: record.importedAt ?? null,
    revision: record.revision, scope: grants ? 'authorized_organization' : 'all',
    counts: grants ? undefined : record.counts,
    totals: { posted: currencyTotals(lines), ...(grants ? {} : { invoiced: record.totals?.invoiced ?? null }) },
    breakdown: {
      departments: totalsBy(lines.map(line => group(line, 'department')), line => line.departmentId),
      divisions: totalsBy(lines.map(line => group(line, 'division')), line => line.divisionId),
      buhs: totalsBy(lines.map(line => group(line, 'buh')), line => line.buhId),
    },
    scenarios, integrity: { issues },
  };
}

module.exports = { buildPreview, inScope };
