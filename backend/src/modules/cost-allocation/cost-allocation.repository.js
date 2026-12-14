'use strict';

const { randomUUID } = require('node:crypto');
const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { officialOnly, sampleDataEnabled, SAMPLE } = require('../finance/financial-data-class.js');

const rulesTable = 'subscription_cost_allocation_rules';
const ledgerTable = 'subscription_cost_allocations';
const monthsTable = 'subscription_cost_allocation_months';
const ledgerScope = [
  ['department_id', 'departmentId'], ['division_id', 'divisionId'], ['buh_id', 'buhId'],
  ['department_name', 'departmentName'], ['division_name', 'divisionName'], ['buh_name', 'buhName'],
];
const ledgerScopeFields = (prefix = '') => ledgerScope.map(([column, alias]) => prefix + column + ' as ' + alias);

function isoDay(db, column, alias) {
  return db.raw("DATE_FORMAT(??, '%Y-%m-%d') AS ??", [column, alias]);
}

function monthStart(date) {
  return date.slice(0, 7) + '-01';
}

function previousDay(date) {
  const day = new Date(date + 'T00:00:00.000Z');
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

async function lockSubscription(db, id) {
  if (!await db('subscriptions').where({ id }).first('id').forUpdate()) {
    throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  }
}

function postingConflict() {
  return new AuthError(409, 'COST_ALLOCATION_MONTH_EXISTS', 'This subscription month already has ledger entries.');
}

function rulesConflict() {
  return new AuthError(409, 'COST_ALLOCATION_RULE_OVERLAP', 'The rule overlaps an existing allocation configuration.');
}

function postedRuleConflict() {
  return new AuthError(409, 'COST_ALLOCATION_RULE_POSTED', 'A rule cannot change a month that already has cost allocation entries.');
}

async function hasPostedMonths(db, subscriptionId, from, to) {
  for (const table of [monthsTable, ledgerTable]) {
    const query = officialOnly(db(table), table).where('subscription_id', subscriptionId).where('period_month', '>=', monthStart(from));
    if (to) query.where('period_month', '<=', monthStart(to));
    if (await query.first('id').forUpdate()) return true;
  }
  return false;
}

function groupRuleSets(rows) {
  const bySet = new Map();
  for (const { departmentId, percentage, amount, financeClassification, ...rule } of rows) {
    const classification = financeClassification == null ? {} : { financeClassification };
    if (!bySet.has(rule.id)) {
      bySet.set(rule.id, { ...rule, ...(departmentId == null && classification), targets: [] });
    }
    if (departmentId != null) bySet.get(rule.id).targets.push({ departmentId, percentage, amount, ...classification });
  }
  return [...bySet.values()];
}

// Rule sets withdrawn so the cost follows assigned seats. Saved rules cannot be deleted and can be closed only once,
// so a withdrawn rule keeps its first day; the audited withdrawal (cost_allocation / rule_closed with
// nextBasis assigned_seats) removes it from every calculation and list.
function withdrawnRuleSets(db) {
  return db('audit_logs').where({ module: 'cost_allocation', action: 'rule_closed' })
    .whereRaw("JSON_UNQUOTE(JSON_EXTRACT(new_values, '$.nextBasis')) = 'assigned_seats'")
    .whereRaw("JSON_EXTRACT(new_values, '$.ruleSetId') IS NOT NULL")
    .select(db.raw("JSON_UNQUOTE(JSON_EXTRACT(new_values, '$.ruleSetId'))"));
}

function ruleRows(db) {
  return db(rulesTable).whereNotNull('rule_set_id').whereNotIn('rule_set_id', withdrawnRuleSets(db))
    .select('rule_set_id as id', 'allocation_method as method', 'department_id as departmentId',
      'allocation_percentage as percentage', 'manual_amount as amount', 'manual_currency as currency',
      'finance_classification as financeClassification', 'created_by as createdBy', 'created_at as createdAt',
      'updated_at as updatedAt', isoDay(db, 'effective_from', 'effectiveFrom'), isoDay(db, 'effective_to', 'effectiveTo'))
    .orderBy('effective_from', 'desc').orderBy('department_id').orderBy('id');
}

async function listRules(db, subscriptionId) {
  return groupRuleSets(await ruleRows(db).where('subscription_id', subscriptionId));
}

// Saved rule sets for many subscriptions, each tagged with its subscription (read-only overview).
async function listRuleSets(db, subscriptionIds) {
  if (!subscriptionIds.length) return [];
  const rows = await ruleRows(db).whereIn('subscription_id', subscriptionIds).select('subscription_id as subscriptionId');
  return groupRuleSets(rows);
}

// Month posting state and posted amounts for many subscriptions (read-only overview).
async function readMonthSummaries(db, subscriptionIds, month) {
  if (!subscriptionIds.length) return [];
  const periodMonth = monthStart(month);
  const [controls, ledger] = await Promise.all([
    officialOnly(db(monthsTable), monthsTable).whereIn('subscription_id', subscriptionIds).where('period_month', periodMonth)
      .select('id as postingId', 'subscription_id as subscriptionId', 'approval_reference as approvalReference',
        'posted_at as postedAt', 'closed_at as closedAt'),
    officialOnly(db(ledgerTable), ledgerTable).whereIn('subscription_id', subscriptionIds).where('period_month', periodMonth)
      .groupBy('subscription_id', 'posting_id', 'currency', 'bucket', ...ledgerScope.map(([column]) => column))
      .select('subscription_id as subscriptionId', 'posting_id as postingId', 'currency', 'bucket', ...ledgerScopeFields(),
        db.raw('SUM(amount) AS amount'),
        db.raw('MIN(is_locked) AS locked')),
  ]);
  const summaries = new Map();
  const summary = id => {
    if (!summaries.has(id)) summaries.set(id, { subscriptionId: id, control: null, amounts: [], locked: true });
    return summaries.get(id);
  };
  for (const control of controls) summary(Number(control.subscriptionId)).control = control;
  for (const { subscriptionId, locked, ...amount } of ledger) {
    const item = summary(Number(subscriptionId));
    item.amounts.push(amount);
    item.locked &&= Number(locked) === 1;
  }
  return [...summaries.values()].map(({ subscriptionId, control, amounts, locked }) => {
    const legacy = !control && amounts.length > 0;
    const closed = control?.closedAt || (legacy && locked);
    return {
      subscriptionId, month, status: closed ? 'closed' : (control?.postedAt || legacy ? 'posted' : 'unposted'),
      approvalReference: control?.approvalReference ?? null, postedAt: control?.postedAt ?? null,
      closedAt: control?.closedAt ?? null, legacy,
      amounts: control ? amounts.filter(row => row.postingId === control.postingId) : [],
    };
  });
}

// All posted sample months for the portfolio, with saved lines for the requested month only.
async function readSampleOverview(db, subscriptionIds, month) {
  if (!sampleDataEnabled() || !subscriptionIds.length) return [];
  return db(monthsTable + ' as m')
    .leftJoin(ledgerTable + ' as l', join => join.on('l.posting_id', 'm.id')
      .andOn('l.subscription_id', 'm.subscription_id').andOn('l.period_month', 'm.period_month')
      .andOnVal('l.data_class', SAMPLE).andOnVal('m.period_month', monthStart(month)))
    .where('m.data_class', SAMPLE).whereIn('m.subscription_id', subscriptionIds).whereNotNull('m.posted_at')
    .select('m.subscription_id as subscriptionId', 'm.id as postingId', 'm.approval_reference as approvalReference',
      'm.posted_at as postedAt', 'm.closed_at as closedAt', db.raw("DATE_FORMAT(m.period_month, '%Y-%m') AS month"),
      'l.id as lineId', 'l.currency', 'l.bucket', 'l.amount', ...ledgerScopeFields('l.'))
    .orderBy('m.period_month').orderBy('m.subscription_id').orderBy('l.id');
}

async function prepareRule(db, subscriptionId, input) {
  const { effectiveFrom, effectiveTo, supersedeCurrent } = input;
  const overlaps = db(rulesTable).where('subscription_id', subscriptionId)
    .where(builder => builder.whereNull('rule_set_id').orWhereNotIn('rule_set_id', withdrawnRuleSets(db)))
    .where(builder => builder.whereNull('effective_to').orWhere('effective_to', '>=', effectiveFrom));
  if (effectiveTo) overlaps.where('effective_from', '<=', effectiveTo);

  const current = await overlaps.select('rule_set_id as id', isoDay(db, 'effective_from', 'effectiveFrom'),
    isoDay(db, 'effective_to', 'effectiveTo')).forUpdate();
  const predecessor = current[0];
  if (predecessor && (!supersedeCurrent || predecessor.id == null || predecessor.effectiveTo != null
    || predecessor.effectiveFrom >= effectiveFrom || current.some(row => row.id !== predecessor.id))) {
    throw rulesConflict();
  }
  if (await hasPostedMonths(db, subscriptionId, effectiveFrom, predecessor ? null : effectiveTo)) {
    throw postedRuleConflict();
  }
  return predecessor ? { id: predecessor.id, effectiveTo: previousDay(effectiveFrom) } : null;
}

async function addRule(db, subscriptionId, input, actorId, validate, ipAddress) {
  await lockSubscription(db, subscriptionId);
  const predecessor = await prepareRule(db, subscriptionId, input);
  const rule = {
    id: randomUUID(), method: input.method, effectiveFrom: input.effectiveFrom,
    effectiveTo: input.effectiveTo ?? null, currency: null,
    targets: input.targets.map(target => ({
      departmentId: target.departmentId, percentage: target.percentage ?? null, amount: target.amount ?? null,
    })),
  };
  const existing = await listRules(db, subscriptionId);
  const proposed = existing.map(row => row.id === predecessor?.id ? { ...row, effectiveTo: predecessor.effectiveTo } : row);
  const validated = await validate?.(db, [...proposed, rule]);
  rule.currency = validated?.currency ?? null;

  if (predecessor) await db(rulesTable).where({ subscription_id: subscriptionId, rule_set_id: predecessor.id })
    .update({ effective_to: predecessor.effectiveTo });

  const targets = rule.targets.length ? rule.targets : [{ departmentId: null, percentage: null, amount: null }];
  await db(rulesTable).insert(targets.map(target => ({
    subscription_id: subscriptionId, rule_set_id: rule.id, allocation_method: rule.method,
    department_id: target.departmentId, allocation_percentage: target.percentage, manual_amount: target.amount,
    manual_currency: rule.currency, effective_from: rule.effectiveFrom, effective_to: rule.effectiveTo, created_by: actorId,
  })));
  const saved = (await listRules(db, subscriptionId)).find(row => row.id === rule.id);
  const prior = predecessor ? existing.find(row => row.id === predecessor.id) : null;
  await writeAuditEvent(db, {
    actorUserId: actorId, module: 'cost_allocation',
    action: predecessor ? 'rule_superseded' : 'rule_created', recordId: subscriptionId,
    previousValues: prior ? { rule: prior } : null,
    newValues: { rule: saved, ...(prior && { supersededRule: { ...prior, effectiveTo: predecessor.effectiveTo } }) },
    ipAddress,
    remarks: predecessor ? 'Cost allocation rule superseded.' : 'Cost allocation rule created.',
  });
  return saved;
}

function monthControl(db, subscriptionId, periodMonth) {
  return officialOnly(db(monthsTable), monthsTable).where({ subscription_id: subscriptionId, period_month: periodMonth });
}

function ledgerMonth(db, subscriptionId, periodMonth) {
  return officialOnly(db(ledgerTable), ledgerTable).where({ subscription_id: subscriptionId, period_month: periodMonth });
}

const ledgerColumns = [
  'id', ...ledgerScopeFields(),
  'financial_period_id as financialPeriodId', 'cost_center_id as costCenterId', 'allocation_basis as method',
  'amount', 'currency', 'bucket', 'is_locked as isLocked', 'finance_classification as financeClassification',
  'calculated_at as calculatedAt',
];

// SAMPLE (fictional) month for display only: never part of the official ledger, postings or actions.
async function readSampleMonth(db, subscriptionId, month) {
  if (!sampleDataEnabled()) return null;
  const sample = db(monthsTable).where({ subscription_id: subscriptionId, data_class: SAMPLE });
  const months = (await sample.clone().whereNotNull('posted_at').orderBy('period_month').select(db.raw("DATE_FORMAT(period_month, '%Y-%m') AS month")))
    .map(row => row.month);
  const control = await sample.clone().where('period_month', monthStart(month)).first(
    'id as postingId', 'approval_reference as approvalReference', 'posted_at as postedAt', 'closed_at as closedAt');
  if (!control && !months.length) return null;
  const rows = control?.postedAt ? await db(ledgerTable).where({ posting_id: control.postingId,
    subscription_id: subscriptionId, period_month: monthStart(month), data_class: SAMPLE }).select(ledgerColumns)
    .orderBy('bucket').orderBy('department_id').orderBy('id') : [];
  return {
    dataClass: SAMPLE, label: 'SAMPLE — fictional data, not company expenditure', months, month,
    status: !control?.postedAt ? 'unposted' : control.closedAt ? 'closed' : 'posted', ...(control ?? {}),
    items: rows.map(row => ({ ...row, isLocked: Number(row.isLocked) === 1 })),
  };
}

async function readMonth(db, subscriptionId, month) {
  const periodMonth = monthStart(month);
  const control = await monthControl(db, subscriptionId, periodMonth).first(
    'id as postingId', 'approval_reference as approvalReference', 'posted_by as postedBy', 'posted_at as postedAt',
    'closed_by as closedBy', 'closed_at as closedAt',
  );
  const ledger = ledgerMonth(db, subscriptionId, periodMonth);
  if (control) ledger.where('posting_id', control.postingId);
  else ledger.whereNull('posting_id');
  const rows = await ledger.select(ledgerColumns)
    .orderBy('financial_period_id').orderBy('bucket').orderBy('department_id').orderBy('id');
  const items = rows.map(row => ({ ...row, isLocked: Number(row.isLocked) === 1 }));
  const legacy = !control && items.length > 0;
  const closed = control?.closedAt || (legacy && items.every(row => row.isLocked));
  return {
    subscriptionId, month, status: closed ? 'closed' : (control?.postedAt || legacy ? 'posted' : 'unposted'),
    ...(control ?? {}), ...(legacy && { legacy: true }), items,
  };
}

async function requireCompletedMonth(db, month) {
  const { currentMonth } = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m') AS currentMonth")).first();
  if (month >= currentMonth) {
    throw new AuthError(409, 'COST_ALLOCATION_MONTH_IN_PROGRESS', 'The subscription month must end before it can be posted or closed.');
  }
}

async function postMonth(db, subscriptionId, month, actorId, buildPosting, ipAddress) {
  await lockSubscription(db, subscriptionId);
  const periodMonth = monthStart(month);
  if (await monthControl(db, subscriptionId, periodMonth).first('id').forUpdate()
    || await ledgerMonth(db, subscriptionId, periodMonth).first('id').forUpdate()) {
    throw postingConflict();
  }
  await requireCompletedMonth(db, month);
  const posting = await buildPosting(db);
  if (typeof posting.approvalReference !== 'string' || !posting.approvalReference.trim()
    || posting.approvalReference.length > 255 || !Array.isArray(posting.lines) || posting.lines.length === 0) {
    throw new AuthError(409, 'COST_ALLOCATION_POSTING_UNAVAILABLE', 'Posting requires approved policy evidence and reconciled ledger lines.');
  }

  const [postingId] = await db(monthsTable).insert({
    subscription_id: subscriptionId, period_month: periodMonth, posted_by: actorId,
    approval_reference: posting.approvalReference.trim(),
  });
  await db(ledgerTable).insert(posting.lines.map(line => ({
    posting_id: postingId, subscription_id: subscriptionId, period_month: periodMonth,
    financial_period_id: line.financialPeriodId, allocation_basis: line.method, bucket: line.bucket,
    currency: line.currency, amount: line.amount, department_id: line.departmentId ?? null,
    division_id: line.divisionId ?? null, buh_id: line.buhId ?? null, cost_center_id: line.costCenterId ?? null,
    department_name: line.departmentName ?? null, division_name: line.divisionName ?? null, buh_name: line.buhName ?? null,
  })));
  await db(monthsTable).where({ id: postingId }).update({ posted_at: db.fn.now(3) });
  await writeAuditEvent(db, {
    actorUserId: actorId, module: 'cost_allocation', action: 'month_posted', recordId: subscriptionId,
    previousValues: { month, status: 'unposted' },
    newValues: { month, postingId, status: 'posted', lineCount: posting.lines.length }, ipAddress,
  });
  return readMonth(db, subscriptionId, month);
}

async function postSampleMonth(db, subscriptionId, month, actorId, buildSample, ipAddress) {
  if (!sampleDataEnabled()) {
    throw new AuthError(409, 'SAMPLE_ALLOCATION_UNAVAILABLE', 'SAMPLE financial classification is unavailable.');
  }
  await lockSubscription(db, subscriptionId);
  const periodMonth = monthStart(month);
  const scope = { subscription_id: subscriptionId, period_month: periodMonth, data_class: SAMPLE };
  if (await db(monthsTable).where(scope).first('id').forUpdate()
    || await db(ledgerTable).where(scope).first('id').forUpdate()) throw postingConflict();
  await requireCompletedMonth(db, month);
  const preview = await buildSample(db);
  if (!preview?.canPost || !preview.items.length) {
    throw new AuthError(409, 'SAMPLE_ALLOCATION_UNAVAILABLE', preview?.reason ?? 'No reconciled SAMPLE cost covers this month.');
  }
  const [postingId] = await db(monthsTable).insert({ ...scope, posted_by: actorId,
    approval_reference: 'SAMPLE demonstration allocation' });
  await db(ledgerTable).insert(preview.items.map(line => ({
    ...scope, posting_id: postingId, financial_period_id: line.financialPeriodId,
    allocation_basis: line.method ?? 'unattributed', bucket: line.bucket, currency: line.currency, amount: line.amount,
    department_id: line.departmentId ?? null, division_id: line.divisionId ?? null, buh_id: line.buhId ?? null,
    department_name: line.departmentName ?? null, division_name: line.divisionName ?? null, buh_name: line.buhName ?? null,
    cost_center_id: line.costCenterId ?? null, finance_classification: line.financeClassification ?? null,
  })));
  await db(monthsTable).where({ id: postingId, data_class: SAMPLE }).update({ posted_at: db.fn.now(3) });
  await writeAuditEvent(db, {
    actorUserId: actorId, module: 'cost_allocation', action: 'sample_month_posted', recordId: subscriptionId,
    previousValues: { month, status: 'unposted', dataClass: SAMPLE },
    newValues: { month, postingId, status: 'posted', dataClass: SAMPLE, lineCount: preview.items.length }, ipAddress,
  });
  return { subscriptionId, ...await readSampleMonth(db, subscriptionId, month) };
}

async function closeMonth(db, subscriptionId, month, actorId, ipAddress) {
  await lockSubscription(db, subscriptionId);
  const periodMonth = monthStart(month);
  const control = await monthControl(db, subscriptionId, periodMonth).first('id', 'posted_at', 'closed_at').forUpdate();
  if (!control?.posted_at || control.closed_at) {
    throw new AuthError(409, 'COST_ALLOCATION_MONTH_NOT_CLOSABLE', 'Only a posted, open subscription month can be closed.');
  }
  await requireCompletedMonth(db, month);
  await db(ledgerTable).where({ posting_id: control.id, is_locked: false }).update({ is_locked: true });
  await db(monthsTable).where({ id: control.id }).update({ closed_at: db.fn.now(3), closed_by: actorId });
  await writeAuditEvent(db, {
    actorUserId: actorId, module: 'cost_allocation', action: 'month_closed', recordId: subscriptionId,
    previousValues: { month, postingId: control.id, status: 'posted' },
    newValues: { month, postingId: control.id, status: 'closed' }, ipAddress,
  });
  return readMonth(db, subscriptionId, month);
}

function createCostAllocationRepository(database = getDatabase) {
  return {
    listRules: (id, db = database()) => listRules(db, id),
    listRuleSets: (ids, db = database()) => listRuleSets(db, ids),
    readMonthSummaries: (ids, month, db = database()) => readMonthSummaries(db, ids, month),
    readSampleOverview: (ids, month, db = database()) => readSampleOverview(db, ids, month),
    addRule: (id, input, actor, { validate, ipAddress } = {}) =>
      database().transaction(db => addRule(db, id, input, actor, validate, ipAddress)),
    readMonth: (id, month, db) => db ? readMonth(db, id, month)
      : database().transaction(connection => readMonth(connection, id, month), { readOnly: true }),
    readSampleMonth: (id, month, db = database()) => readSampleMonth(db, id, month),
    postMonth: (id, month, actor, buildPosting, { ipAddress } = {}) =>
      database().transaction(db => postMonth(db, id, month, actor, buildPosting, ipAddress)),
    postSampleMonth: (id, month, actor, buildSample, { ipAddress } = {}) =>
      database().transaction(db => postSampleMonth(db, id, month, actor, buildSample, ipAddress)),
    closeMonth: (id, month, actor, { ipAddress } = {}) =>
      database().transaction(db => closeMonth(db, id, month, actor, ipAddress)),
  };
}

module.exports = { createCostAllocationRepository, requireCompletedMonth };
