'use strict';

const { getDatabase } = require('../../config/database.js');
const { dashboardFinanceFixtureEnabled, fixtureFinancialReason, fixtureNotice } = require('../../config/dashboard-finance-fixture.js');
const { verifiedDashboardFixturePeriods } = require('./dashboard-fixture-finance.js');
const { OFFICIAL, SAMPLE, officialOnly, officialSql, sampleDataEnabled } = require('./financial-data-class.js');
const { AuthError } = require('../auth/auth.service.js');
const { readId: readPoolId } = require('../licenses/license-allocation.validation.js');
const { occupiedLicenseSeats } = require('../licenses/license-operational-metrics.js');
const { readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const {
  calculatePeriodMetrics, calculateRecognitionPreview, calculateRecordedRecurringCosts, convertMoney, sumMoney,
} = require('./cost-calculation.service.js');

const demoReferencePrefix = 'DEMO-LICENSE-';
const demoReasonPrefix = 'DEMO / NOT REAL PROCUREMENT';
const sampleReferencePrefix = 'SMP-';
const pricingModels = new Set(['fixed', 'per_seat']);
const currentTermCondition = "TRIM(t.status) = 'current'";

function subscriptionScope(db, { includeDomains = false } = {}) {
  return db('subscriptions as s')
    .innerJoin('products as p', 'p.id', 's.product_id')
    .leftJoin('product_categories as pc', 'pc.id', 'p.category_id')
    .modify(query => {
      if (!includeDomains) {
        query.where(category => category.whereNull('p.category_id').orWhere('pc.category_name', '<>', 'Domain Registration'));
      }
    });
}

function demoCondition(db, { indexBySubscription = false } = {}) {
  // Report row projections can repeat this lookup for every result. Start from the matched subscription.
  const history = indexBySubscription
    ? 'STRAIGHT_JOIN subscription_financial_history AS df FORCE INDEX (idx_sub_fin_history_term_start)'
    : 'INNER JOIN subscription_financial_history AS df';
  // The activated original demo subscriptions kept their existing references. SAMPLE (SMP-) subscriptions are
  // always outside official figures, whatever reason text their purchase used.
  return db.raw(
    "(COALESCE(CAST(s.subscription_reference_id AS BINARY) LIKE ?, FALSE) OR " +
    "COALESCE(CAST(s.subscription_reference_id AS BINARY) LIKE ?, FALSE) OR EXISTS (" +
    "SELECT 1 FROM subscription_terms AS dt " + history + " " +
    "ON df.subscription_term_id = dt.id WHERE dt.subscription_id = s.id AND " + officialSql('df') + " " +
    "AND (CAST(df.change_reason AS BINARY) LIKE ? OR CAST(df.change_reason AS BINARY) LIKE ?)))",
    [demoReferencePrefix + '%', sampleReferencePrefix + '%', demoReasonPrefix + '%', fixtureFinancialReason + '%'],
  );
}

// Labelled SAMPLE subscriptions (reference SMP-...). They run the normal approval, renewal and license workflows
// for demonstration, but every official read excludes them through demoCondition.
function sampleCondition(db) {
  return db.raw('COALESCE(CAST(s.subscription_reference_id AS BINARY) LIKE ?, FALSE)', [sampleReferencePrefix + '%']);
}

// Read-only demo records: demo, but not a SAMPLE workflow record.
function demoWorkflowCondition(db, options) {
  return db.raw('(?? AND NOT ??)', [demoCondition(db, options), sampleCondition(db)]);
}

function dateColumn(db, column, alias) {
  return db.raw("DATE_FORMAT(??, '%Y-%m-%d') AS ??", [column, alias]);
}

async function readAsOf(db) {
  const [[{ asOf }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf");
  return asOf;
}

// Official by default; the labelled SAMPLE history passes SAMPLE (its terms are never current).
function periodRows(db, subscriptionIds, dataClass = OFFICIAL) {
  const rows = db('subscription_financial_history as f')
    .innerJoin('subscription_terms as t', 't.id', 'f.subscription_term_id');
  if (sampleDataEnabled()) rows.where({ 'f.data_class': dataClass, 't.data_class': dataClass });
  else if (dataClass !== OFFICIAL) rows.whereRaw('FALSE');
  return rows
    .whereIn('t.subscription_id', subscriptionIds)
    .select('f.id', 't.subscription_id as subscriptionId', 't.id as termId',
      db.raw(currentTermCondition + ' AS isCurrentTerm'), 't.plan_name as planName', 't.billing_cycle as billingCycle',
      'f.billing_months as billingMonths', 'f.pricing_model as pricingModel',
      'f.quantity', 'f.unit_price as unitPrice', 'f.discount_amount as discountAmount',
      'f.tax_percentage as taxPercentage', 'f.tax_amount as taxAmount', 'f.total_amount as totalAmount',
      'f.currency', 'f.monthly_equivalent as monthlyEquivalent', 'f.change_reason as reason',
      'f.exchange_currency as exchangeCurrency', 'f.exchange_rate as exchangeRate',
      dateColumn(db, 'f.effective_from', 'effectiveFrom'), dateColumn(db, 'f.effective_to', 'effectiveTo'),
      dateColumn(db, 't.start_date', 'serviceStart'), dateColumn(db, 't.end_date', 'serviceEnd'))
    .orderBy('f.effective_from', 'desc').orderBy('f.id', 'desc');
}

function inForce(period, asOf, currentTermOnly = true) {
  return (!currentTermOnly || Number(period.isCurrentTerm) === 1) && period.effectiveFrom <= asOf &&
    (period.effectiveTo == null || period.effectiveTo >= asOf) &&
    (period.serviceStart == null || period.serviceStart <= asOf) &&
    (period.serviceEnd == null || period.serviceEnd >= asOf);
}

function currentPeriod(periods, asOf, { currentTermOnly = true } = {}) {
  const inForcePeriods = periods.filter(period => inForce(period, asOf, currentTermOnly));
  return inForcePeriods.length === 1 ? inForcePeriods[0] : null;
}

async function seatCounts(db, subscriptionId, poolId, pricedQuantity) {
  const pools = await db('subscription_license_pools as pool')
    .innerJoin('subscriptions as s', 's.id', 'pool.subscription_id')
    .innerJoin('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin(occupiedLicenseSeats(db), 'occupied.license_pool_id', 'pool.id')
    .where({
      'pool.subscription_id': subscriptionId, 'pool.status': 'active', 'lt.status': 'active', 's.status': 'active',
    })
    .select('pool.id', 'pool.purchased_quantity as purchased', 'occupied.seats as occupied', 'occupied.assigned');
  if (!pools.length) return null;
  const totals = { purchasedSeats: 0, allocatedSeats: 0, availableSeats: 0, pendingSeats: 0 };
  for (const pool of pools) {
    const purchasedSeats = Number(pool.purchased);
    const occupied = Number(pool.occupied ?? 0);
    const allocatedSeats = Number(pool.assigned ?? 0);
    if (allocatedSeats > occupied || occupied > purchasedSeats) return null;
    totals.purchasedSeats += purchasedSeats;
    if (poolId != null && Number(pool.id) !== poolId) continue;
    totals.allocatedSeats += allocatedSeats;
    totals.availableSeats += purchasedSeats - occupied;
    totals.pendingSeats += occupied - allocatedSeats;
  }
  // Do not apply a live seat denominator to a different priced quantity.
  if (pricedQuantity == null || totals.purchasedSeats !== Number(pricedQuantity)) return null;
  if (poolId == null) return totals;
  const pool = pools.find(item => Number(item.id) === poolId);
  return pool ? { ...totals, purchasedSeats: Number(pool.purchased) } : null;
}

function periodView(period, pricingModel, usage) {
  const { subscriptionId: _id, isCurrentTerm: _current, monthlyEquivalent, ...details } = period;
  const metrics = calculatePeriodMetrics({
    monthlyEquivalent, totalAmount: details.totalAmount, pricingModel,
    billingCycle: details.billingCycle, purchasedQuantity: details.quantity,
    allocatedQuantity: usage?.allocatedSeats, availableQuantity: usage?.availableSeats,
  });
  const { exchangeCurrency, exchangeRate } = details;
  const converted = exchangeCurrency && exchangeRate ? {
    currency: exchangeCurrency,
    ...Object.fromEntries(Object.entries(metrics).map(([key, amount]) => [key, convertMoney(amount, exchangeRate)])),
  } : null;
  return { ...details, pricingModel, fixedPrice: pricingModel === 'fixed' ? details.unitPrice : null, ...metrics, converted };
}

function invoiceTotals(query, db) {
  const currency = db.raw('UPPER(TRIM(i.currency))');
  return query.select({ currency }).sum('i.invoice_amount as amount')
    .groupBy(currency).orderBy('currency');
}

async function nextRenewal(db, subscriptionId, asOf) {
  return await db('subscription_renewals as r')
    .innerJoin('subscription_terms as t', 't.id', 'r.subscription_term_id')
    .where('t.subscription_id', subscriptionId).whereRaw(currentTermCondition)
    .where('r.renewal_date', '>=', asOf)
    .whereNotNull('r.expected_renewal_cost').whereNotNull('r.renewal_currency')
    .whereNotIn('r.renewal_status', ['cancelled', 'canceled', 'renewed', 'declined', 'rejected', 'renewal_rejected', 'expired'])
    .first('r.expected_renewal_cost as amount', db.raw('UPPER(TRIM(r.renewal_currency)) AS currency'),
      dateColumn(db, 'r.renewal_date', 'renewalDate'))
    .orderBy('r.renewal_date').orderBy('r.id', 'desc') ?? null;
}

function readPreviewOptions(query) {
  const fields = Object.keys(query);
  if (!fields.length) return null;
  const { month, recognitionMethod } = query;
  if (fields.length !== 2 || typeof month !== 'string' || !/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/u.test(month) ||
      recognitionMethod !== 'calendar_days') {
    throw new AuthError(400, 'INVALID_FINANCIAL_PREVIEW', 'Select a month and the calendar-days preview method.');
  }
  return { month, method: recognitionMethod };
}

function previewView(periods, options) {
  try {
    return calculateRecognitionPreview(periods.map(period => ({
      ...period, currency: period.currency.trim().toUpperCase(), monthlyEquivalent: period.billingCycle === 'one_time' ? null : period.monthlyEquivalent,
    })), options);
  } catch (error) {
    if (error.message !== 'Overlapping financial periods require reconciliation.') throw error;
    throw new AuthError(409, 'OVERLAPPING_FINANCIAL_PERIODS', 'Overlapping financial periods require reconciliation.');
  }
}

function auditValues(period) {
  const { planName, billingCycle, billingMonths, pricingModel, currency, quantity, unitPrice,
    discountAmount, taxPercentage, taxAmount, totalAmount, monthlyEquivalent, exchangeCurrency, exchangeRate } = period;
  return { planName, billingCycle, billingMonths, pricingModel, currency, quantity, unitPrice,
    discountAmount, taxPercentage, taxAmount, totalAmount, monthlyEquivalent, exchangeCurrency, exchangeRate };
}

function financialHistory(periods) {
  const dateCounts = new Map();
  for (const { effectiveFrom } of periods) {
    dateCounts.set(effectiveFrom, (dateCounts.get(effectiveFrom) ?? 0) + 1);
  }
  return periods.map(({ changedAtMillis, ...period }, index) => {
    const previous = periods[index + 1];
    const previousEnd = previous?.effectiveTo ?? previous?.serviceEnd;
    const comparable = previous && dateCounts.get(period.effectiveFrom) === 1
      && dateCounts.get(previous.effectiveFrom) === 1 && previousEnd != null && previousEnd < period.effectiveFrom;
    return {
      ...periodView(period, period.pricingModel, null),
      changedAt: changedAtMillis == null ? null : new Date(Number(changedAtMillis)).toISOString(),
      previousValues: comparable ? auditValues(previous) : null,
      newValues: auditValues(period),
    };
  });
}

async function financialDetails(db, subscriptionId, poolId, preview) {
  const asOf = await readAsOf(db);
  const subscription = await subscriptionScope(db, { includeDomains: poolId == null }).where('s.id', subscriptionId)
    .first('s.pricing_model as pricingModel', db.raw('?? AS isDemo', [demoCondition(db)]));
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');

  const periods = await periodRows(db, [subscriptionId])
    .leftJoin('users as actor', 'actor.id', 'f.changed_by')
    .leftJoin('employees as person', 'person.id', 'actor.employee_id')
    .select('t.purchase_order_number as purchaseOrderNumber', 't.maximum_allowed_users as maximumAllowedUsers',
      'f.changed_by as changedById', 'person.full_name as changedBy',
      db.raw('CAST(UNIX_TIMESTAMP(??) * 1000 AS UNSIGNED) AS ??', ['f.created_at', 'changedAtMillis']));
  const period = currentPeriod(periods, asOf);
  const currentPeriodIssue = period ? null : !periods.length ? 'missing_history'
    : periods.some(candidate => inForce(candidate, asOf)) ? 'overlapping_periods' : 'no_effective_period';
  const { changedAtMillis: _changedAtMillis, ...current } = period ?? {};
  const pricingModel = pricingModels.has(subscription.pricingModel) ? subscription.pricingModel : null;
  const seatUsage = period ? await seatCounts(db, subscriptionId, poolId, period.quantity) : null;
  const invoices = officialOnly(db('subscription_invoices as i'), 'i').where('i.subscription_id', subscriptionId)
    .where(builder => builder.whereNull('i.invoice_date').orWhere('i.invoice_date', '<=', asOf));
  return {
    sample: await sampleFinancials(db, subscriptionId),
    subscriptionId, ...(poolId != null && { poolId }), isDemo: Boolean(Number(subscription.isDemo)), asOf, currentPeriodIssue,
    current: period ? periodView(current, period.pricingModel ?? pricingModel, seatUsage) : null,
    history: financialHistory(periods),
    invoiceTotals: await invoiceTotals(invoices, db),
    renewalForecast: await nextRenewal(db, subscriptionId, asOf),
    seatUsage,
    ...(preview && { recognitionPreview: previewView(periods, preview) }),
  };
}

// Labelled SAMPLE terms, history and invoices are separate from operating renewals and official values.
async function sampleFinancials(db, subscriptionId) {
  if (!sampleDataEnabled()) return null;
  const invoices = db('subscription_invoices as i').where({ 'i.subscription_id': subscriptionId, 'i.data_class': SAMPLE });
  const [terms, periods, invoiceRows, totals] = await Promise.all([
    db('subscription_terms as t').where({ 't.subscription_id': subscriptionId, 't.data_class': SAMPLE })
      .select('t.id', 't.plan_name as planName', 't.billing_cycle as billingCycle',
        dateColumn(db, 't.start_date', 'startDate'), dateColumn(db, 't.billing_start_date', 'billingStartDate'),
        dateColumn(db, 't.end_date', 'endDate'), dateColumn(db, 't.renewal_date', 'renewalDate'),
        't.auto_renewal as autoRenewal', 't.renewal_notice_days as renewalNoticeDays').orderBy('t.id'),
    periodRows(db, [subscriptionId], SAMPLE),
    invoices.clone().orderBy('i.invoice_date').orderBy('i.id').select('i.id', 'i.invoice_number as invoiceNumber',
      dateColumn(db, 'i.invoice_date', 'invoiceDate'), 'i.currency', 'i.invoice_amount as amount', 'i.payment_status as paymentStatus'),
    invoiceTotals(invoices, db),
  ]);
  if (!terms.length && !periods.length && !invoiceRows.length) return null;
  return {
    dataClass: SAMPLE, label: 'SAMPLE — fictional data, not company expenditure',
    terms: terms.map(term => ({ ...term, autoRenewal: term.autoRenewal == null ? null : Boolean(Number(term.autoRenewal)) })),
    history: financialHistory(periods), invoices: invoiceRows, invoiceTotals: totals,
  };
}

function createFinancialReadService(database = getDatabase) {
  async function read(scope, rawId, query) {
    const preview = readPreviewOptions(query);
    const id = scope === 'pool' ? readPoolId(rawId, 'license pool') : readSubscriptionId(rawId);
    try {
      return await database().transaction(async db => {
        if (scope === 'subscription') return financialDetails(db, id, null, preview);
        const pool = await db('subscription_license_pools').where({ id }).first('subscription_id as subscriptionId');
        if (!pool) throw new AuthError(404, 'LICENSE_POOL_NOT_FOUND', 'The license pool could not be found.');
        return financialDetails(db, Number(pool.subscriptionId), id, preview);
      }, { readOnly: true });
    } catch (error) {
      if (error.code !== 'ER_BAD_FIELD_ERROR' && error.code !== 'ER_NO_SUCH_TABLE') throw error;
      throw new AuthError(503, 'FINANCIAL_SCHEMA_UNAVAILABLE', 'Subscription financial records are unavailable.');
    }
  }
  return {
    subscription: (id, query = {}) => read('subscription', id, query),
    pool: (id, query = {}) => read('pool', id, query),
  };
}

async function readDashboardRecurringCosts(db, { asOf, subscriptionIds, fixtureFinance = false }) {
  const active = await subscriptionScope(db).where('s.status', 'active')
    .modify(query => { if (subscriptionIds) query.whereIn('s.id', subscriptionIds); })
    .select('s.id', db.raw('?? AS isDemo', [demoCondition(db)]));
  const fixturePeriods = fixtureFinance ? await verifiedDashboardFixturePeriods(db)
    .select('fp.id', 'fs.id as subscriptionId') : [];
  const fixtureIds = new Set(fixturePeriods.map(row => Number(row.id)));
  const fixtureSubscriptions = new Set(fixturePeriods.map(row => Number(row.subscriptionId)));
  const candidates = active.filter(row => !Number(row.isDemo) || fixtureSubscriptions.has(Number(row.id)));
  const periods = await periodRows(db, candidates.map(row => row.id)).whereRaw(currentTermCondition);
  const bySubscription = new Map(candidates.map(row => [Number(row.id), []]));
  for (const period of periods) bySubscription.get(Number(period.subscriptionId)).push(period);

  const byCurrency = new Map();
  let excludedDemoCount = active.length - candidates.length;
  let includedFixtureCount = 0;
  let missingPeriodCount = 0;
  let oneTimeCount = 0;
  for (const contract of candidates) {
    const period = currentPeriod(bySubscription.get(Number(contract.id)), asOf);
    if (Number(contract.isDemo)) {
      if (!fixtureIds.has(Number(period?.id))) {
        excludedDemoCount += 1;
        continue;
      }
      includedFixtureCount += 1;
    }
    if (period?.billingCycle === 'one_time') {
      oneTimeCount += 1;
      continue;
    }
    const currency = period?.currency.trim().toUpperCase() ?? '';
    const recurring = period && calculateRecordedRecurringCosts(period);
    if (!recurring || !/^[A-Z]{3}$/u.test(currency)) {
      missingPeriodCount += 1;
      continue;
    }
    const { monthlyEquivalentCost, annualizedRecurringCost } = recurring;
    const amounts = byCurrency.get(currency) ?? { monthly: [], annual: [] };
    amounts.monthly.push(monthlyEquivalentCost);
    amounts.annual.push(annualizedRecurringCost);
    byCurrency.set(currency, amounts);
  }
  const recurringByCurrency = [...byCurrency.keys()].sort().map(currency => {
    const { monthly, annual } = byCurrency.get(currency);
    return { currency, monthlyEquivalentCost: sumMoney(monthly), annualizedRecurringCost: sumMoney(annual) };
  });
  return { recurringByCurrency, missingPeriodCount, oneTimeCount, eligibleActiveCount: active.length - excludedDemoCount,
    excludedDemoCount, ...(fixtureFinance && { includedFixtureCount }) };
}

async function readDashboardFinancialSummary(database) {
  return database.transaction(async db => {
    const asOf = await readAsOf(db);
    const fixtureFinance = await dashboardFinanceFixtureEnabled(db);
    const invoices = subscriptionScope(db).innerJoin('subscription_invoices as i', 'i.subscription_id', 's.id')
      .whereRaw(officialSql('i')).whereRaw('NOT ??', [demoCondition(db)]).whereBetween('i.invoice_date', [asOf.slice(0, 7) + '-01', asOf]);
    const [{ recurringByCurrency, missingPeriodCount, excludedDemoCount }, invoiceByCurrency] = await Promise.all([
      readDashboardRecurringCosts(db, { asOf, fixtureFinance }), invoiceTotals(invoices, db),
    ]);
    return { asOf, invoiceByCurrency, recurringByCurrency, missingPeriodCount, excludedDemoCount,
      ...(fixtureFinance && { environmentNotice: fixtureNotice }) };
  }, { readOnly: true });
}

module.exports = {
  createFinancialReadService, currentPeriod, dateColumn, demoCondition, demoWorkflowCondition, periodRows, readDashboardFinancialSummary, sampleCondition,
  readDashboardRecurringCosts, subscriptionScope,
};
