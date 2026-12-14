'use strict';

const { getDatabase } = require('../../config/database.js');
const { fixtureApprovalReference, fixtureMonth } = require('../../config/dashboard-finance-fixture.js');
const { AuthError } = require('../auth/auth.service.js');
const { calculateRecordedRecurringCosts, sumMoney } = require('../finance/cost-calculation.service.js');
const { loadCostAllocationPreview, readDepartments } = require('../finance/cost-allocation-preview.repository.js');
const { sourceMonthlyEstimate } = require('../finance/source-monthly-estimate.js');
const { SAMPLE, sampleDataEnabled } = require('../finance/financial-data-class.js');
const { splitUnverifiedEstimate } = require('../finance/unverified-estimate-allocation.js');
const { currentPeriod, dateColumn, demoCondition, periodRows, subscriptionScope } = require('../finance/financial-read.service.js');
const { hasDashboardFixturePrice } = require('../finance/dashboard-fixture-finance.js');
const { createOrganizationRepository } = require('../organization/organization.repository.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');
const { readDraftNotes, readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { isSeatlessPurchase, isWorkbookPurchase, openingPurchaseSource } = require('../subscriptions/subscription-opening-source.js');
const { currentFinancialRecord } = require('../subscriptions/subscription-financial.repository.js');
const { createCostAllocationRepository, requireCompletedMonth } = require('./cost-allocation.repository.js');
const { readMonthBody, readMonthQuery, readRule } = require('./cost-allocation.validation.js');
const { buildSamplePreview } = require('./cost-allocation-sample.js');
const { loadUserAllocations, publicUserAllocation } = require('./subscription-user-allocation.js');

const fixtureApprovalPrefix = 'DASHBOARD-FIXTURE-NOT-ACTUAL-';

const previewAssumptions = Object.freeze({
  recognitionMethod: 'calendar_days',
  taxBasis: 'discounted_pre_tax',
  oneTimeTreatment: 'excluded',
  reportingCurrency: 'original',
  exchangeRateTreatment: 'not_converted',
  pendingTreatment: 'separate',
});
const postingPolicy = Object.freeze({ ...previewAssumptions, closingMethod: 'completed_month' });

function subscriptionRows(db) {
  return operationalSubscriptions(subscriptionScope(db, { includeDomains: true })).where(query => query
    .where('s.status', '<>', 'archived').orWhereRaw('NOT ??', [demoCondition(db)]));
}

function planningRows(db) {
  return subscriptionRows(db)
    .leftJoin('subscription_terms as t', join => join.on('t.subscription_id', 's.id')
      .andOn(db.raw("TRIM(t.status) = 'current'")))
    .select('s.internal_notes as internalNotes', 'pc.category_name as category', 't.billing_cycle as billingCycle');
}

function purchaseEvidence({ internalNotes, category, billingCycle, ...row }, { includeEstimate = false } = {}) {
  const { metadata } = readDraftNotes(internalNotes);
  const { provenance } = metadata;
  const isDemo = Boolean(Number(row.isDemo));
  const importedPurchase = !isDemo && isWorkbookPurchase(provenance);
  const seatlessPurchase = !isDemo && isSeatlessPurchase(category, provenance);
  const estimate = includeEstimate && importedPurchase && ['draft', 'pending_approval'].includes(row.status)
    && openingPurchaseSource(provenance, billingCycle);
  const result = { ...row, isDemo, ...(importedPurchase && { importedPurchase }), ...(seatlessPurchase && { seatlessPurchase }) };
  if (!estimate) {
    // The subscription's own unverified monthly figure (saved draft price or entered source amount), planning only.
    const unverified = includeEstimate && !isDemo
      && sourceMonthlyEstimate({ status: row.status, billingCycle, metadata, isDemo }).estimate;
    return unverified ? { ...result, unverifiedEstimate: { ...unverified, billingCycle: billingCycle ?? null } } : result;
  }
  const { currency, amount, monthlyEquivalent, alternateAmounts, sourceCount } = estimate;
  return { ...result, importedEstimate: {
    source: 'imported_workbook', billingCycle, currency, amount, monthlyEquivalent, alternateAmounts, sourceCount,
  } };
}

// The displayed workbook amount takes priority over a saved draft or source price.
function displayedPlanningEstimate({ importedEstimate, unverifiedEstimate }) {
  const shown = importedEstimate
    ? { currency: importedEstimate.currency, amount: importedEstimate.monthlyEquivalent, basis: 'imported_workbook',
      verified: false, billingCycle: importedEstimate.billingCycle ?? null }
    : unverifiedEstimate;
  return /^\d+(?:\.\d{1,2})?$/u.test(shown?.amount ?? '') ? shown : null;
}

// Labelled planning preview: apply a saved rule to the unverified monthly estimate, when available.
// Read-only; posting and official reporting never use it.
async function unverifiedEstimatePreview(db, estimate, context) {
  const allocation = splitUnverifiedEstimate(estimate, context);
  const departments = await readDepartments(db, allocation.lines.map(line => line.departmentId));
  return {
    label: estimate.verified === true ? 'NOT POSTED' : 'UNVERIFIED / NOT POSTED', verified: estimate.verified === true,
    posted: false, month: context.month, currency: estimate.currency, monthlyAmount: estimate.amount, basis: estimate.basis,
    billingCycle: estimate.billingCycle,
    allocation: { ...allocation, lines: allocation.lines.map(line => {
      const organization = departments.get(line.departmentId) ?? departments.get(String(line.departmentId)) ?? {};
      return { ...line, departmentName: organization.departmentName ?? null, divisionId: organization.divisionId ?? null,
        divisionName: organization.divisionName ?? null, buhId: organization.buhId ?? null, buhName: organization.buhName ?? null };
    }) },
  };
}

async function readSubscription(db, id, options) {
  const subscription = await planningRows(db).where('s.id', id)
    .first('s.id', 's.department_id as departmentId', 's.pricing_model as pricingModel', 's.status',
      db.raw('?? AS isDemo', [demoCondition(db)]));
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  return purchaseEvidence(subscription, options);
}

async function readCatalog(db) {
  const rows = await planningRows(db)
    .leftJoin('subscription_financial_history as f', 'f.id', currentFinancialRecord(db))
    .leftJoin('vendors as v', 'v.id', 's.vendor_id')
    .leftJoin('departments as d', 'd.id', 's.department_id')
    .leftJoin('divisions as div', 'div.id',
      db.raw('CASE WHEN s.department_id IS NOT NULL THEN d.division_id ELSE s.division_id END'))
    .select('s.id', 's.subscription_name as subscriptionName', 's.subscription_reference_id as subscriptionReferenceId',
      's.vendor_id as vendorId', 'v.vendor_name as vendorName', 'p.product_name as productName', 'f.currency',
      's.department_id as departmentId', 'd.department_name as departmentName',
      'div.id as divisionId', 'div.division_name as divisionName', 's.status',
      db.raw('COALESCE(f.pricing_model, s.pricing_model) AS pricingModel'),
      db.raw('?? AS isDemo', [demoCondition(db)]))
    .orderBy(['s.subscription_name', 's.id']);
  const organization = createOrganizationRepository(() => db);
  const departments = (await organization.listDepartments({ hideEmployeeBuhCodes: true })).map(department => ({
    id: department.id, departmentName: department.departmentName,
    divisionId: department.division?.id ?? null, divisionName: department.division?.divisionName ?? null,
    buhId: department.buh?.id ?? null,
    buhName: department.buh?.displayLabel ?? department.buh?.buhName ?? department.buh?.buhCode
      ?? (department.buh ? 'BUH ' + department.buh.id : null),
  }));
  const [users, pools, seats] = await Promise.all([
    loadUserAllocations(db, rows.filter(row => !Number(row.isDemo))),
    db('subscription_license_pools').where('status', 'active').groupBy('subscription_id')
      .select('subscription_id as id').sum('purchased_quantity as purchased'),
    db('license_allocations').groupBy('subscription_id').select('subscription_id as id', db.raw('COUNT(*) AS everAssigned'),
      db.raw("SUM(status IN ('allocated', 'pending')) AS openSeats")),
  ]);
  const poolById = new Map(pools.map(row => [Number(row.id), Number(row.purchased)]));
  const seatsById = new Map(seats.map(row => [Number(row.id), row]));
  return { subscriptions: rows.map(row => {
    const id = Number(row.id);
    const demo = Boolean(Number(row.isDemo));
    const userAllocation = publicUserAllocation(users.get(id));
    const seat = seatsById.get(id);
    const hasSeats = Number(seat?.everAssigned ?? 0) > 0;
    // Without a saved rule: assigned seats, else the users recorded on the subscription, else the owning department.
    const allocationBasis = demo ? null : hasSeats ? 'seats' : userAllocation ? 'users'
      : row.departmentId != null ? 'owner' : poolById.has(id) ? 'seats' : null;
    return { ...purchaseEvidence(row), historical: row.status === 'archived', ...(userAllocation && { userAllocation }),
      allocationBasis, purchasedSeats: poolById.get(id) ?? null, assignedSeats: Number(seat?.openSeats ?? 0) };
  }), departments };
}

async function ensureConfigurable(db, subscription) {
  if (subscription.status === 'archived' ||
      (Number(subscription.isDemo) && !await hasDashboardFixturePrice(db, Number(subscription.id)))) {
    throw new AuthError(409, 'SUBSCRIPTION_CONFIGURATION_UNAVAILABLE', 'Cost allocation is read-only for demo or archived subscriptions.');
  }
}

async function checkRuleTargets(trx, subscription, rule) {
  const { method, targets, effectiveFrom, effectiveTo } = rule;
  if (method === 'dedicated') {
    if (subscription.departmentId == null) {
      throw new AuthError(409, 'ALLOCATION_DEPARTMENT_REQUIRED', 'Assign an owning department before configuring dedicated costs.');
    }
    return;
  }
  if (subscription.seatlessPurchase && ['seat_based', 'license_based'].includes(method)) {
    throw new AuthError(409, 'INCOMPATIBLE_COST_ALLOCATION_METHOD',
      'Choose an allocation method that fits a fixed-price service without seats.');
  }
  const wantedModel = method === 'seat_based' ? 'per_seat' : 'fixed';
  const periods = await periodRows(trx, [subscription.id])
    .where(group => group.whereNull('f.effective_to').orWhere('f.effective_to', '>=', effectiveFrom))
    .where(group => group.whereNull('t.end_date').orWhere('t.end_date', '>=', effectiveFrom))
    .modify(query => {
      if (effectiveTo) query.where('f.effective_from', '<=', effectiveTo)
        .where(group => group.whereNull('t.start_date').orWhere('t.start_date', '<=', effectiveTo));
    });
  const models = periods.length ? periods.map(period => period.pricingModel ?? subscription.pricingModel)
    : [subscription.pricingModel];
  if (models.some(model => ['fixed', 'per_seat'].includes(model) && model !== wantedModel)) {
    throw new AuthError(409, 'INCOMPATIBLE_COST_ALLOCATION_METHOD',
      'Choose an allocation method that matches the recorded pricing model for these dates.');
  }
  const unconfirmedFixedModel = wantedModel === 'fixed' && models.some(model => model !== 'fixed');
  if (!subscription.seatlessPurchase && (unconfirmedFixedModel || (subscription.importedPurchase && !models.some(Boolean)))) {
    throw new AuthError(409, 'ALLOCATION_PRICING_MODEL_UNCONFIRMED',
      'Confirm the subscription pricing model before configuring a shared cost allocation.');
  }
  if (targets.length) {
    const departments = await trx('departments').whereIn('id', targets.map(target => target.departmentId)).select('id');
    if (departments.length !== targets.length) {
      throw new AuthError(400, 'INVALID_ALLOCATION_DEPARTMENT', 'Select existing allocation departments.');
    }
  }
}

function attributionRollups(lines) {
  const allocated = lines.filter(line => line.bucket === 'allocated' && line.currency != null);
  const levels = [
    ['departments', 'departmentId', 'departmentName'],
    ['divisions', 'divisionId', 'divisionName'],
    ['buhs', 'buhId', 'buhName'],
    ['costCenters', 'costCenterId', 'costCenterName'],
  ];
  return Object.fromEntries(levels.map(([label, idKey, nameKey]) => {
    const groups = new Map();
    for (const line of allocated) {
      const id = line[idKey];
      if (id == null) continue;
      const { currency, amount } = line;
      const key = id + '|' + currency;
      if (!groups.has(key)) groups.set(key, { id, name: line[nameKey], currency, amounts: [] });
      const group = groups.get(key);
      group.name ??= line[nameKey];
      group.amounts.push(amount);
    }
    const totals = [...groups.values()].map(({ amounts, ...group }) => ({ ...group, amount: sumMoney(amounts) }));
    return [label, totals.sort((a, b) => a.id - b.id || a.currency.localeCompare(b.currency))];
  }));
}

function hasReconciledAmounts(preview) {
  return preview.totals.length > 0 && preview.totals.every(row => row.reconciled) && preview.issues.length === 0;
}

const lastDay = month => {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
};

function moneyTotals(entries) {
  const byCurrency = new Map();
  for (const { currency, amount } of entries) {
    if (currency == null || amount == null) continue;
    byCurrency.set(currency, [...(byCurrency.get(currency) ?? []), amount]);
  }
  return [...byCurrency.keys()].sort().map(currency => ({ currency, amount: sumMoney(byCurrency.get(currency)) }));
}

function sampleOverview(rows, month) {
  const available = new Set();
  const bySubscription = new Map();
  for (const { subscriptionId, month: recordedMonth, postingId, approvalReference, postedAt, closedAt, lineId, ...line } of rows) {
    available.add(recordedMonth);
    const id = Number(subscriptionId);
    if (!bySubscription.has(id)) bySubscription.set(id, { months: new Set(), posting: null, lines: [] });
    const item = bySubscription.get(id);
    item.months.add(recordedMonth);
    if (recordedMonth !== month) continue;
    item.posting ??= { dataClass: SAMPLE, month, status: closedAt ? 'closed' : 'posted',
      postingId, approvalReference, postedAt, closedAt };
    if (lineId != null) item.lines.push(line);
  }
  const selected = [...bySubscription.values()].filter(item => item.posting);
  const allLines = selected.flatMap(item => item.lines);
  const byId = new Map();
  for (const [id, { months, posting, lines }] of bySubscription) {
    const amounts = [...new Set(lines.map(line => line.bucket))].sort().flatMap(bucket =>
      moneyTotals(lines.filter(line => line.bucket === bucket)).map(amount => ({ ...amount, bucket })));
    byId.set(id, {
      sampleMonths: [...months].sort(),
      sample: posting && { ...posting, lineCount: lines.length, amounts, items: lines, departments: attributionRollups(lines).departments },
    });
  }
  return {
    byId, sampleMonths: [...available].sort(),
    sample: { dataClass: SAMPLE, month, subscriptionMonthCount: selected.length,
      lineCount: allLines.length, totals: moneyTotals(allLines) },
  };
}

function hasOfficialPosting(posting, isDemo, lines) {
  const reference = posting?.approvalReference?.trim();
  return Boolean(!isDemo && posting?.postedAt && reference && !reference.startsWith(fixtureApprovalPrefix)
    && lines.some(line => line.currency != null));
}

function groupFinancialPeriods(periods) {
  const bySubscription = new Map();
  for (const period of periods) {
    const id = Number(period.subscriptionId);
    if (!bySubscription.has(id)) bySubscription.set(id, []);
    bySubscription.get(id).push(period);
  }
  return bySubscription;
}

function recordedMonthlyEstimate(period) {
  const recurring = period && calculateRecordedRecurringCosts(period);
  const currency = period?.currency?.trim().toUpperCase();
  return recurring && /^[A-Z]{3}$/u.test(currency ?? '')
    ? { currency, amount: recurring.monthlyEquivalentCost } : null;
}

// Keep recorded monthly equivalents separate from amounts recognized in an approved posting.
async function readOverview(db, repository, month) {
  const subscriptions = await planningRows(db)
    .select('s.id', 's.status', 's.department_id as departmentId', db.raw('?? AS isDemo', [demoCondition(db)]));
  const ids = subscriptions.map(row => Number(row.id));
  const isDemo = new Map(subscriptions.map(row => [Number(row.id), Boolean(Number(row.isDemo))]));
  const officialPeriodSubscriptionIds = subscriptions
    .filter(row => !isDemo.get(Number(row.id)) && !['draft', 'pending_approval'].includes(row.status))
    .map(row => Number(row.id));
  const [[{ today }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
  const currentMonth = today.slice(0, 7);
  const asOf = month < currentMonth ? lastDay(month) : month === currentMonth ? today : month + '-01';
  const currentTermOnly = month >= currentMonth;
  const termStatuses = currentTermOnly ? ['current'] : ['current', 'superseded'];
  const pricedIds = subscriptions.filter(row => row.status === 'active'
    || (month < currentMonth && ['suspended', 'expired', 'cancelled', 'archived'].includes(row.status)))
    .map(row => Number(row.id));
  const estimatedIdSet = new Set(pricedIds.filter(id => !isDemo.get(id)));
  const monthStart = month + '-01';
  const monthEnd = lastDay(month);
  const [rules, months, periods, sampleRows, samplePeriods, monthlyPeriods] = await Promise.all([
    repository.listRuleSets(ids, db), repository.readMonthSummaries(ids, month, db),
    pricedIds.length ? periodRows(db, pricedIds).whereIn(db.raw('TRIM(t.status)'), termStatuses) : [],
    repository.readSampleOverview?.(ids, month, db) ?? [],
    sampleDataEnabled() && ids.length
      ? periodRows(db, ids, SAMPLE).where('t.data_class', SAMPLE).whereRaw("TRIM(t.status) = 'sample'") : [],
    // Use service and price dates for the selected month, including periods that ended before the estimate cutoff.
    officialPeriodSubscriptionIds.length ? periodRows(db, officialPeriodSubscriptionIds).clearSelect().clear('order')
      .select('f.id', 't.subscription_id as subscriptionId', dateColumn(db, 'f.effective_from', 'effectiveFrom'))
      .orderBy(['f.effective_from', 'f.id'])
      .whereRaw('GREATEST(f.effective_from, COALESCE(t.start_date, ?), ?) <= '
        + 'LEAST(COALESCE(f.effective_to, ?), COALESCE(t.end_date, ?), ?)',
      [monthStart, monthStart, monthEnd, monthEnd, monthEnd]) : [],
  ]);
  const monthlyPeriodsBySubscription = groupFinancialPeriods(monthlyPeriods);
  const { byId: samplesBySubscription, sample, sampleMonths } = sampleOverview(sampleRows, month);
  const periodsBySubscription = groupFinancialPeriods(periods);
  const samplePeriodsBySubscription = groupFinancialPeriods(samplePeriods);
  const monthById = new Map(months.map(row => [row.subscriptionId, row]));
  const items = await Promise.all(subscriptions.map(async subscription => {
    const id = Number(subscription.id);
    const subscriptionStatus = subscription.status;
    const isSample = isDemo.get(id);
    const planning = displayedPlanningEstimate(purchaseEvidence(subscription, { includeEstimate: true }));
    const unverifiedEstimate = planning && {
      currency: planning.currency, amount: planning.amount, basis: planning.basis, verified: planning.verified === true,
    };
    const monthRecord = monthById.get(id);
    const { status = 'unposted', approvalReference = null, postedAt = null, closedAt = null,
      legacy = false, amounts = [] } = monthRecord ?? {};
    const monthFinancialPeriods = monthlyPeriodsBySubscription.get(id) ?? [];
    const candidates = periodsBySubscription.get(id) ?? [];
    const applicable = subscriptionStatus === 'active' ? candidates
      : candidates.filter(period => period.serviceEnd != null || period.effectiveTo != null);
    const period = currentPeriod(applicable, asOf, { currentTermOnly });
    const estimate = isSample ? null : recordedMonthlyEstimate(period);
    // Legacy demo prices are tagged by their subscription or history marker. New SAMPLE periods are explicitly classified.
    const samplePeriod = (isSample ? period : null)
      ?? currentPeriod(samplePeriodsBySubscription.get(id) ?? [], asOf, { currentTermOnly: false });
    const sampleEstimate = recordedMonthlyEstimate(samplePeriod);
    const sampleEstimateIssue = samplePeriod?.billingCycle === 'one_time' ? 'ONE_TIME_PURCHASE' : null;
    const estimateIssue = estimate ? null : isSample ? 'SAMPLE_SUBSCRIPTION'
      : ['draft', 'pending_approval'].includes(subscriptionStatus) ? 'PURCHASE_UNVERIFIED'
        : !period ? 'NO_APPLICABLE_FINANCIAL_PERIOD' : period.billingCycle === 'one_time' ? 'ONE_TIME_PURCHASE'
          : 'INCOMPLETE_FINANCIAL_PERIOD';
    const isOfficial = hasOfficialPosting(monthRecord, isSample, amounts);
    const posted = isOfficial ? moneyTotals(amounts) : [];
    const unallocated = posted.map(({ currency }) => ({
      currency, amount: sumMoney(amounts.filter(row => row.currency === currency && row.bucket !== 'allocated').map(row => row.amount)),
    }));
    const sampleEntry = samplesBySubscription.get(id);
    const projected = sampleEntry?.sample ? null : await buildSamplePreview(db, { id, departmentId: subscription.departmentId, month, today,
      periods: samplePeriodsBySubscription.get(id) ?? [], rules: rules.filter(rule => rule.subscriptionId === id) });
    return {
      subscriptionId: id, isDemo: isSample, isOfficial, legacy, monthStatus: status, approvalReference, postedAt, closedAt,
      ...(projected && { samplePreview: { ...projected, rollups: attributionRollups(projected.items) } }),
      estimate, estimateIssue, posted, unallocated, unverifiedEstimate, sampleEstimate, sampleEstimateIssue,
      financialPeriods: monthFinancialPeriods.map(({ id, effectiveFrom }) => ({ id, effectiveFrom })),
      ...(subscriptionStatus === 'archived' && { hasApplicableFinancialPeriod: monthFinancialPeriods.length > 0 }),
      ...(isOfficial && { postedItems: amounts.map(({ postingId, ...line }) => line) }),
      ...(sampleEntry ?? { sampleMonths: [], sample: null }),
    };
  }));
  return {
    month, asOf, rules, items, sample, sampleMonths,
    totals: {
      estimatedMonthly: moneyTotals(items.flatMap(row => row.estimate ? [row.estimate] : [])),
      posted: moneyTotals(items.flatMap(row => row.posted)),
      unallocated: moneyTotals(items.flatMap(row => row.unallocated)),
    },
    excludedSampleCount: items.filter(row => row.isDemo).length,
    estimateMissingCount: items.filter(row => estimatedIdSet.has(row.subscriptionId) && !row.estimate).length,
    postingStatus: 'approval_required',
  };
}

function createDashboardFixtureApprovedPolicy(database) {
  return async (subscriptionId, month, transaction) => {
    if (month !== fixtureMonth || !await hasDashboardFixturePrice(transaction ?? database(), subscriptionId)) return null;
    return { ...postingPolicy, approvalReference: fixtureApprovalReference };
  };
}

// Monthly posting stays disabled until the organization records its accounting-policy approval reference
// (COST_ALLOCATION_POSTING_APPROVAL_REFERENCE). Fixture references are never accepted from configuration.
function createConfiguredApprovedPolicy(environment = process.env) {
  return async () => {
    const reference = environment.COST_ALLOCATION_POSTING_APPROVAL_REFERENCE?.trim();
    if (!reference || reference.length > 120 || reference.startsWith(fixtureApprovalPrefix)) return null;
    return { ...postingPolicy, approvalReference: reference };
  };
}

function createCostAllocationService({
  database = getDatabase, repository = createCostAllocationRepository, calculator = loadCostAllocationPreview,
  approvedPolicy = createConfiguredApprovedPolicy(),
} = {}) {
  async function safe(operation) {
    try {
      return await operation();
    } catch (error) {
      if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
        throw new AuthError(503, 'COST_ALLOCATION_UNAVAILABLE', 'Cost allocation records are unavailable.');
      }
      if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_DUP_ENTRY'].includes(error.code)) {
        throw new AuthError(409, 'COST_ALLOCATION_CONFLICT', 'Cost allocation changed. Reload and try again.');
      }
      throw error;
    }
  }

  function rulesFor(db, subscriptionId) {
    return repository(() => db).listRules(subscriptionId);
  }

  async function requirePolicy(subscriptionId, month, trx) {
    const policy = await approvedPolicy(subscriptionId, month, trx);
    const reference = policy?.approvalReference;
    if (typeof reference !== 'string' || !reference.trim() || reference.length > 120
        || !Object.entries(postingPolicy).every(([key, value]) => policy[key] === value)
        || (reference.trim().startsWith(fixtureApprovalPrefix) &&
          (reference.trim() !== fixtureApprovalReference || month !== fixtureMonth ||
            !await hasDashboardFixturePrice(trx ?? database(), subscriptionId)))) {
      throw new AuthError(409, 'ACCOUNTING_POLICY_APPROVAL_REQUIRED',
        'Monthly posting and closing require an approved accounting policy.');
    }
    return reference.trim();
  }

  async function previewSample(trx, subscription, month, posted) {
    if (!sampleDataEnabled() || posted?.postedAt) return null;
    const id = subscription.id;
    const [[{ today }]] = await trx.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
    const periods = await periodRows(trx, [id], SAMPLE).where('t.data_class', SAMPLE);
    if (!periods.length) return null;
    return buildSamplePreview(trx, { id, departmentId: subscription.departmentId, month, today, periods,
      rules: await rulesFor(trx, id), posted });
  }

  async function buildPosting(trx, id, month, approvalReference, subscription) {
    if (['draft', 'pending_approval'].includes(subscription.status)) {
      throw new AuthError(409, 'COST_ALLOCATION_SUBSCRIPTION_INELIGIBLE',
        'Complete the subscription purchase and any required approvals before posting this month.');
    }
    if (subscription.isDemo && !(approvalReference === fixtureApprovalReference &&
        await hasDashboardFixturePrice(trx, id))) {
      throw new AuthError(409, 'DEMO_EXPENDITURE_BLOCKED', 'Demo purchases are excluded from official expenditure.');
    }
    const preview = await calculator(trx, id, month, await rulesFor(trx, id));
    if (!hasReconciledAmounts(preview) || preview.lines.length === 0) {
      throw new AuthError(409, 'MONTH_COST_NOT_RECONCILED', 'Resolve the month preview issues before posting expense.');
    }
    return { approvalReference, lines: preview.lines };
  }

  async function monthActions(trx, id, month, subscription, ledger) {
    const unavailable = { post: false, close: false };
    if (ledger.status === 'closed' || ledger.legacy) return unavailable;
    try {
      const approvalReference = await requirePolicy(id, month, trx);
      await requireCompletedMonth(trx, month);
      if (ledger.status === 'posted') return { ...unavailable, close: true };
      await buildPosting(trx, id, month, approvalReference, subscription);
      return { ...unavailable, post: true };
    } catch (error) {
      if (!(error instanceof AuthError) || error.status !== 409) throw error;
      return { ...unavailable, reasonCode: error.code, reason: error.message };
    }
  }

  return {
    catalog: () => safe(() => database().transaction(readCatalog, { readOnly: true })),
    async overview(query) {
      const month = readMonthQuery(query);
      return safe(() => database().transaction(trx => readOverview(trx, repository(() => trx), month), { readOnly: true }));
    },
    async rules(rawId) {
      const id = readSubscriptionId(rawId);
      return safe(() => database().transaction(async trx => {
        await readSubscription(trx, id);
        return rulesFor(trx, id);
      }, { readOnly: true }));
    },
    async addRule(rawId, body, rawActorId, audit = {}) {
      const id = readSubscriptionId(rawId);
      const actorId = readSubscriptionId(rawActorId);
      const rule = readRule(body);
      return safe(async () => {
        await readSubscription(database(), id);
        return repository(database).addRule(id, rule, actorId, { ipAddress: audit.ipAddress, async validate(trx, proposedRules) {
          const subscription = await readSubscription(trx, id);
          await ensureConfigurable(trx, subscription);
          await checkRuleTargets(trx, subscription, rule);
          if (rule.method !== 'manual') return;
          const preview = await calculator(trx, id, rule.effectiveFrom.slice(0, 7), proposedRules);
          if (!hasReconciledAmounts(preview) || preview.totals.length !== 1
              || preview.totals[0].recognizedAmount !== sumMoney(rule.targets.map(target => target.amount))) {
            throw new AuthError(409, 'MANUAL_COST_NOT_RECONCILED',
              'Manual amounts must match the eligible cost for that month in a single recorded currency.');
          }
          return { currency: preview.totals[0].currency };
        } });
      });
    },
    async preview(rawId, query) {
      const id = readSubscriptionId(rawId);
      const month = readMonthQuery(query, true);
      return safe(() => database().transaction(async trx => {
        const { importedEstimate, unverifiedEstimate, isDemo, departmentId } = await readSubscription(trx, id, { includeEstimate: true });
        const rules = await rulesFor(trx, id);
        const preview = await calculator(trx, id, month, rules);
        // For the month in progress, a separate full-month view that assumes today's seats for the remaining days.
        // The recorded preview above, posting and reports never use it.
        const projected = await calculator(trx, id, month, rules, { projectRemainingDays: true });
        const projection = projected.issues?.some(issue => issue.code === 'PROJECTED_FROM_TODAY')
          ? { totals: projected.totals, rollups: attributionRollups(projected.lines), asOf: projected.seatSnapshot?.asOf ?? null }
          : null;
        const shown = displayedPlanningEstimate({ importedEstimate, unverifiedEstimate });
        const estimatePreview = shown && await unverifiedEstimatePreview(trx, shown, { month, rules, owningDepartmentId: departmentId });
        return { ...preview, isDemo, ...(projection && { projection }), ...(importedEstimate && { importedEstimate }),
          ...(estimatePreview && { unverifiedEstimate: estimatePreview }), assumptions: previewAssumptions,
          rollups: attributionRollups(preview.lines), postingStatus: 'approval_required' };
      }, { readOnly: true }));
    },
    async ledger(rawId, query, { includeActions = false, canManage = includeActions } = {}) {
      const id = readSubscriptionId(rawId);
      const month = readMonthQuery(query);
      return safe(() => database().transaction(async trx => {
        const subscription = await readSubscription(trx, id);
        const ledger = await repository(() => trx).readMonth(id, month, trx);
        const actions = includeActions ? await monthActions(trx, id, month, subscription, ledger) : null;
        const sample = await repository(() => trx).readSampleMonth?.(id, month, trx) ?? null;
        const projected = await previewSample(trx, subscription, month, sample);
        return { ...ledger, ...(projected && { samplePreview: { ...projected, canPost: canManage && projected.canPost,
          rollups: attributionRollups(projected.items) } }), sample: sample && { ...sample, rollups: attributionRollups(sample.items) }, isOfficial: hasOfficialPosting(ledger, subscription.isDemo, ledger.items), isDemo: subscription.isDemo,
          rollups: attributionRollups(ledger.items), ...(actions && {
          actions: canManage ? actions : { ...actions, post: false, close: false },
        }) };
      }, { readOnly: true }));
    },
    async post(rawId, body, rawActorId, audit) {
      const id = readSubscriptionId(rawId);
      const actorId = readSubscriptionId(rawActorId);
      const month = readMonthBody(body);
      const approvalReference = await requirePolicy(id, month);
      return safe(() => repository(database).postMonth(id, month, actorId, async trx =>
        buildPosting(trx, id, month, approvalReference, await readSubscription(trx, id)), audit));
    },
    async postSample(rawId, body, rawActorId, audit) {
      const id = readSubscriptionId(rawId);
      const actorId = readSubscriptionId(rawActorId);
      const month = readMonthBody(body);
      return safe(async () => {
        const posted = await repository(database).postSampleMonth(id, month, actorId, async trx =>
          previewSample(trx, await readSubscription(trx, id), month), audit);
        return { ...posted, rollups: attributionRollups(posted.items) };
      });
    },
    async close(rawId, body, rawActorId, audit) {
      const id = readSubscriptionId(rawId);
      const actorId = readSubscriptionId(rawActorId);
      const month = readMonthBody(body);
      await requirePolicy(id, month);
      return safe(() => repository(database).closeMonth(id, month, actorId, audit));
    },
  };
}

module.exports = { attributionRollups, createConfiguredApprovedPolicy, createCostAllocationService, createDashboardFixtureApprovedPolicy };
