'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { readId: readPoolId } = require('../licenses/license-allocation.validation.js');
const { occupiedLicenseSeats } = require('../licenses/license-operational-metrics.js');
const { readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const {
  calculatePeriodMetrics, calculateRecognitionPreview, convertMoney, sumMoney,
} = require('./cost-calculation.service.js');

const demoReferencePrefix = 'DEMO-LICENSE-';
const demoReasonPrefix = 'DEMO / NOT REAL PROCUREMENT';
const pricingModels = new Set(['fixed', 'per_seat']);
const currentTermCondition = "TRIM(t.status) = 'current'";

function subscriptionScope(db) {
  return db('subscriptions as s')
    .innerJoin('products as p', 'p.id', 's.product_id')
    .innerJoin('product_categories as pc', 'pc.id', 'p.category_id')
    .where('pc.category_name', '<>', 'Domain Registration');
}

function demoCondition(db, { indexBySubscription = false } = {}) {
  // Report row projections can repeat this lookup for every result. Start from the matched subscription.
  const history = indexBySubscription
    ? 'STRAIGHT_JOIN subscription_financial_history AS df FORCE INDEX (idx_sub_fin_history_term_start)'
    : 'INNER JOIN subscription_financial_history AS df';
  // The activated original demo subscriptions kept their existing references.
  return db.raw(
    "(COALESCE(CAST(s.subscription_reference_id AS BINARY) LIKE ?, FALSE) OR EXISTS (" +
    "SELECT 1 FROM subscription_terms AS dt " + history + " " +
    "ON df.subscription_term_id = dt.id WHERE dt.subscription_id = s.id " +
    "AND CAST(df.change_reason AS BINARY) LIKE ?))",
    [demoReferencePrefix + '%', demoReasonPrefix + '%'],
  );
}

function dateColumn(db, column, alias) {
  return db.raw("DATE_FORMAT(??, '%Y-%m-%d') AS ??", [column, alias]);
}

async function readAsOf(db) {
  const [[{ asOf }]] = await db.raw("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS asOf");
  return asOf;
}

function periodRows(db, subscriptionIds) {
  return db('subscription_financial_history as f')
    .innerJoin('subscription_terms as t', 't.id', 'f.subscription_term_id')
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

function inForce(period, asOf) {
  return Number(period.isCurrentTerm) === 1 && period.effectiveFrom <= asOf &&
    (period.effectiveTo == null || period.effectiveTo >= asOf) &&
    (period.serviceStart == null || period.serviceStart <= asOf) &&
    (period.serviceEnd == null || period.serviceEnd >= asOf);
}

function currentPeriod(periods, asOf) {
  const inForcePeriods = periods.filter(period => inForce(period, asOf));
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

async function financialDetails(db, subscriptionId, poolId, preview) {
  const asOf = await readAsOf(db);
  const subscription = await subscriptionScope(db).where('s.id', subscriptionId)
    .first('s.pricing_model as pricingModel', db.raw('?? AS isDemo', [demoCondition(db)]));
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');

  const periods = await periodRows(db, [subscriptionId]).select(
    't.purchase_order_number as purchaseOrderNumber', 't.maximum_allowed_users as maximumAllowedUsers',
  );
  const period = currentPeriod(periods, asOf);
  const pricingModel = pricingModels.has(subscription.pricingModel) ? subscription.pricingModel : null;
  const seatUsage = period ? await seatCounts(db, subscriptionId, poolId, period.quantity) : null;
  const invoices = db('subscription_invoices as i').where('i.subscription_id', subscriptionId)
    .where(builder => builder.whereNull('i.invoice_date').orWhere('i.invoice_date', '<=', asOf));
  return {
    subscriptionId, ...(poolId != null && { poolId }), isDemo: Boolean(Number(subscription.isDemo)), asOf,
    current: period ? periodView(period, period.pricingModel ?? pricingModel, seatUsage) : null,
    history: periods.map(row => periodView(row, row.pricingModel, null)),
    invoiceTotals: await invoiceTotals(invoices, db),
    renewalForecast: await nextRenewal(db, subscriptionId, asOf),
    seatUsage,
    ...(preview && { recognitionPreview: previewView(periods, preview) }),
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

function groupAmounts(lines, key) {
  const currencies = new Map();
  for (const row of lines) {
    if (row[key] == null) continue;
    if (!currencies.has(row.currency)) currencies.set(row.currency, []);
    currencies.get(row.currency).push(row[key]);
  }
  return [...currencies.keys()].sort().map(currency => ({ currency, amount: sumMoney(currencies.get(currency)) }));
}

async function readDashboardPortfolioFinancials(db, { asOf, subscriptionIds, invoicePeriod, licenseItems = [] }) {
  const restrictPortfolio = query => {
    if (subscriptionIds) query.whereIn('s.id', subscriptionIds);
  };
  const active = await subscriptionScope(db).where('s.status', 'active').modify(restrictPortfolio)
    .select('s.id', 's.pricing_model as pricingModel', db.raw('?? AS isDemo', [demoCondition(db)]));
  const genuine = active.filter(row => !Number(row.isDemo));
  const periods = await periodRows(db, genuine.map(row => row.id)).whereRaw(currentTermCondition);
  const bySubscription = new Map(genuine.map(row => [Number(row.id), []]));
  for (const period of periods) bySubscription.get(Number(period.subscriptionId)).push(period);
  const usage = new Map(licenseItems.map(item => [item.subscriptionId, item]));

  const lines = [];
  let missingPeriodCount = 0;
  for (const contract of genuine) {
    const id = Number(contract.id);
    const period = currentPeriod(bySubscription.get(id), asOf);
    if (!period || (period.billingCycle !== 'one_time' && period.monthlyEquivalent == null)) missingPeriodCount += 1;
    if (!period) continue;
    const seats = usage.get(id);
    // Match the financial quote to the entire set of eligible pools for this contract.
    const compatible = seats != null && period.quantity != null && seats.purchased === Number(period.quantity);
    lines.push({
      currency: period.currency.trim().toUpperCase(),
      ...calculatePeriodMetrics({
        ...period, pricingModel: period.pricingModel ?? contract.pricingModel,
        purchasedQuantity: period.quantity, allocatedQuantity: compatible ? seats.assigned : null,
        availableQuantity: compatible ? seats.available : null,
      }),
    });
  }

  const invoices = subscriptionScope(db).innerJoin('subscription_invoices as i', 'i.subscription_id', 's.id')
    .modify(restrictPortfolio).whereRaw('NOT ??', [demoCondition(db)])
    .whereBetween('i.invoice_date', [invoicePeriod.from, invoicePeriod.to]).where('i.invoice_date', '<=', asOf);
  const recurring = ['monthlyEquivalentCost', 'annualizedRecurringCost', 'contractualRecurringCost'];
  const metrics = new Map();
  for (const key of recurring) {
    for (const { currency, amount } of groupAmounts(lines, key)) {
      const record = metrics.get(currency) ?? { currency, monthlyEquivalentCost: null, annualizedRecurringCost: null,
        contractualRecurringCost: null };
      record[key] = amount;
      metrics.set(currency, record);
    }
  }
  return {
    asOf, recurringByCurrency: [...metrics.keys()].sort().map(currency => metrics.get(currency)),
    invoiceByCurrency: await invoiceTotals(invoices, db), invoicePeriod,
    oneTimeByCurrency: groupAmounts(lines, 'oneTimeAmount'),
    unusedLicenseByCurrency: groupAmounts(lines, 'unusedLicenseCost'),
    missingPeriodCount, excludedDemoCount: active.length - genuine.length,
  };
}

async function readDashboardFinancialSummary(database) {
  return database.transaction(async db => {
    const asOf = await readAsOf(db);
    const { recurringByCurrency, invoiceByCurrency, missingPeriodCount, excludedDemoCount } =
      await readDashboardPortfolioFinancials(db, { asOf, invoicePeriod: { from: asOf.slice(0, 7) + '-01', to: asOf } });
    return {
      asOf, invoiceByCurrency, missingPeriodCount, excludedDemoCount,
      recurringByCurrency: recurringByCurrency.filter(row => row.monthlyEquivalentCost != null)
        .map(({ contractualRecurringCost: _contractCost, ...row }) => row),
    };
  }, { readOnly: true });
}

module.exports = {
  createFinancialReadService, dateColumn, demoCondition, periodRows, readDashboardFinancialSummary,
  readDashboardPortfolioFinancials, subscriptionScope,
};
