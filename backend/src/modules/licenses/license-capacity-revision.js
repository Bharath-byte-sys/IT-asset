'use strict';
const { officialOnly } = require('../finance/financial-data-class.js');

const { createHash } = require('node:crypto');
const { assertDashboardFinanceFixtureDatabase, fixtureFinancialReason, fixtureMonth, fixturePresets } =
  require('../../config/dashboard-finance-fixture.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { isBillingCycle, isDemoLicenseReference, readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { appendFinancialPeriod } = require('../subscriptions/subscription-financial.repository.js');
const { calculatePurchaseAmounts, periodInputs, readPurchaseDate, validateRenewalDate } = require('../finance/cost-calculation.service.js');

const financialFields = [
  'f.id', 't.subscription_id as subscriptionId', 'f.subscription_term_id as termId', 't.billing_cycle as billingCycle',
  'f.currency', 'f.unit_price as unitPrice', 'f.quantity', 'f.discount_amount as discountAmount',
  'f.tax_percentage as taxPercentage', 'f.tax_amount as taxAmount', 'f.total_amount as totalAmount',
  'f.monthly_equivalent as monthlyEquivalent', 'f.pricing_model as pricingModel',
  'f.billing_months as billingMonths', 'f.exchange_currency as exchangeCurrency', 'f.exchange_rate as exchangeRate',
  'f.change_reason as changeReason', 't.maximum_allowed_users as maximumAllowedUsers',
];
const calculatedFields = {
  taxAmount: 'tax_amount',
  totalAmount: 'total_amount',
  monthlyEquivalent: 'monthly_equivalent',
};

async function revisionDate(db) {
  const row = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS value")).first();
  return row.value;
}

async function readPoolFinancial(db, subscriptionIds, date, lock = false) {
  const result = new Map();
  if (!subscriptionIds.length) return result;
  const query = db('subscription_terms as t')
    .join('subscription_financial_history as f', 'f.subscription_term_id', 't.id')
    .whereRaw("TRIM(t.status) = 'current'").whereIn('t.subscription_id', subscriptionIds)
    .where(period => period.whereNull('f.effective_to').orWhere('f.effective_to', '>=', date))
    .select(...financialFields,
      db.raw("DATE_FORMAT(t.start_date, '%Y-%m-%d') AS serviceStart"),
      db.raw("DATE_FORMAT(t.end_date, '%Y-%m-%d') AS serviceEnd"),
      db.raw("DATE_FORMAT(t.renewal_date, '%Y-%m-%d') AS renewalDate"),
      db.raw("DATE_FORMAT(f.effective_from, '%Y-%m-%d') AS effectiveFrom"),
      db.raw("DATE_FORMAT(f.effective_to, '%Y-%m-%d') AS effectiveTo"));
  for (const row of await (lock ? query.forUpdate() : query)) {
    const records = result.get(row.subscriptionId) ?? [];
    records.push(row);
    result.set(row.subscriptionId, records);
  }
  return result;
}

function currentPoolFinancial(records, date) {
  const current = (records ?? []).filter(row => row.effectiveFrom <= date);
  return current.length === 1 ? current[0] : null;
}

function confirmedQuantity(records, date) {
  const current = currentPoolFinancial(records, date);
  const quantity = Number(current?.quantity);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

function revisionState(pool, records, poolCount, date) {
  if (pool.subscriptionStatus !== 'active') {
    return { reason: 'An Active subscription is required to revise purchased seats.' };
  }
  if (poolCount !== 1) {
    return { reason: 'Verify how the financial quantity maps to each pool before changing purchased seats.' };
  }
  const period = currentPoolFinancial(records, date);
  if (!period || records.length !== 1 || period.effectiveTo !== null) {
    return { reason: 'A single open financial period with no scheduled successor is required.' };
  }
  if ((period.serviceStart && date < period.serviceStart) || (period.serviceEnd && date > period.serviceEnd)) {
    return { reason: 'The revision date must fall within the saved subscription service period.' };
  }
  if (Number(period.quantity) !== Number(pool.purchasedQuantity)) {
    return { reason: 'The posted financial quantity must match this pool before revising it.' };
  }
  if (period.effectiveFrom >= date) {
    return { reason: 'The effective day must follow the start of the current financial period.' };
  }
  const revision = createHash('sha256').update(JSON.stringify([pool.id, pool.purchasedQuantity, period.id])).digest('hex');
  return { period, revision };
}

function invalid(message) {
  return new AuthError(400, 'INVALID_LICENSE_CAPACITY_REVISION', message);
}

function blocked(message) {
  return new AuthError(409, 'LICENSE_CAPACITY_REVISION_BLOCKED', message);
}

function readCalculatedAmount(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/u.test(value)) {
    throw invalid('Enter a valid ' + label + '.');
  }
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) + '.' + fraction.padEnd(2, '0');
}

function readRevision(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['revision', 'purchasedQuantity', 'effectiveFrom', 'reason',
        'unitPrice', 'fixedPrice', 'pricingModel', 'billingCycle', 'billingMonths', 'renewalDate',
        'exchangeCurrency', 'exchangeRate', 'discountAmount', 'taxPercentage', ...Object.keys(calculatedFields)].includes(key))) {
    throw invalid('Use the supported capacity revision fields.');
  }
  const { revision, purchasedQuantity, effectiveFrom } = body;
  if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/u.test(revision)) {
    throw invalid('Reload the pool and select its current revision.');
  }
  if (!Number.isSafeInteger(purchasedQuantity) || purchasedQuantity < 1 || purchasedQuantity > 2147483647) {
    throw invalid('Enter a positive purchased quantity within the financial record range.');
  }
  if (typeof effectiveFrom !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(effectiveFrom)) {
    throw invalid('Enter the effective date.');
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason || [...reason].length > 255 || /\x00/u.test(reason)) {
    throw invalid('Enter a revision reason with up to 255 characters.');
  }
  const assertions = Object.entries(calculatedFields).map(([key, column]) => {
    const label = key.replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase());
    return { column, label, amount: readCalculatedAmount(body[key], label) };
  });
  return { ...body, reason, assertions };
}

function revisedTermsAndAmounts(input, current, demo) {
  const billingCycle = Object.hasOwn(input, 'billingCycle') ? input.billingCycle : current.billingCycle;
  if (!isBillingCycle(billingCycle)) throw invalid('Select a supported billing cycle.');
  const sameCycle = billingCycle === current.billingCycle;
  const billingMonths = Object.hasOwn(input, 'billingMonths') ? input.billingMonths
    : sameCycle ? current.billingMonths ?? null : null;
  const pricingModel = Object.hasOwn(input, 'pricingModel') ? input.pricingModel : current.pricingModel ?? 'per_seat';
  let renewalDate = current.renewalDate ?? null;
  let amounts;
  let metadata;
  const renewalSupplied = Object.hasOwn(input, 'renewalDate');
  const billingChanged = !sameCycle || billingMonths !== (current.billingMonths ?? null);
  if (billingChanged && !renewalSupplied) throw invalid('Confirm the renewal date for the revised billing cycle.');
  try {
    if (renewalSupplied) {
      renewalDate = input.renewalDate === null ? null : readPurchaseDate(input.renewalDate, 'renewal date');
      validateRenewalDate(billingCycle, input.effectiveFrom, renewalDate);
    }
    amounts = calculatePurchaseAmounts({ ...input, pricingModel, billingCycle, billingMonths });
    metadata = periodInputs({ ...input, pricingModel, billingCycle, billingMonths, currency: current.currency });
  } catch (error) {
    if (error.code !== 'INVALID_LICENSE_PURCHASE') throw error;
    throw invalid(error.message);
  }
  if (demo && (amounts.unit_price !== '0.00' || amounts.tax_percentage !== '0.0000'
      || metadata.exchange_rate !== null || pricingModel !== 'per_seat')) {
    throw invalid('Demo license revisions require zero pricing and do not record exchange rates.');
  }
  for (const { column, label, amount } of input.assertions) {
    if (amount !== null && amount !== amounts[column]) {
      throw invalid('The supplied ' + label + ' does not match the calculated capacity revision.');
    }
  }
  const termChanged = billingChanged || renewalDate !== (current.renewalDate ?? null);
  const pricingChanged = pricingModel !== (current.pricingModel ?? 'per_seat')
    || amounts.unit_price !== current.unitPrice || amounts.discount_amount !== current.discountAmount
    || amounts.tax_percentage !== current.taxPercentage;
  const exchangeSupplied = Object.hasOwn(input, 'exchangeCurrency') || Object.hasOwn(input, 'exchangeRate');
  const exchangeChanged = exchangeSupplied && (metadata.exchange_currency !== (current.exchangeCurrency ?? null)
    || metadata.exchange_rate !== (current.exchangeRate ?? null));
  if (input.purchasedQuantity === Number(current.quantity) && !termChanged && !pricingChanged && !exchangeChanged) {
    throw invalid('Change purchased quantity, pricing, billing, or the recorded exchange quote.');
  }
  return {
    amounts, metadata: demo ? {} : metadata, billingCycle, renewalDate, termChanged, pricingChanged, exchangeChanged,
  };
}

function financialAuditSnapshot(period, { poolId, purchasedQuantity, financialPeriodId, termId } = {}) {
  return {
    poolId, subscriptionId: period.subscriptionId, financialPeriodId: financialPeriodId ?? period.id,
    termId: termId ?? period.termId, purchasedQuantity,
    currency: period.currency, unitPrice: period.unitPrice, discountAmount: period.discountAmount,
    taxPercentage: period.taxPercentage, taxAmount: period.taxAmount, totalAmount: period.totalAmount,
    monthlyEquivalent: period.monthlyEquivalent, pricingModel: period.pricingModel,
    billingMonths: period.billingMonths ?? null, exchangeCurrency: period.exchangeCurrency ?? null,
    exchangeRate: period.exchangeRate ?? null, billingCycle: period.billingCycle,
    renewalDate: period.renewalDate ?? null, effectiveFrom: period.effectiveFrom,
    effectiveTo: period.effectiveTo ?? null, changeReason: period.changeReason ?? null,
  };
}

async function successorTerm(db, period, revision, date) {
  if (!revision.termChanged) return period.termId;
  const current = await db('subscription_terms').where({ id: period.termId })
    .first('subscription_id', 'plan_name', 'auto_renewal', 'renewal_notice_days', 'maximum_allowed_users', 'purchase_order_number',
      db.raw("DATE_FORMAT(end_date, '%Y-%m-%d') AS endDate")).forUpdate();
  if (current.endDate && (date >= current.endDate
      || (revision.renewalDate !== null && revision.renewalDate > current.endDate))) {
    throw invalid('The revised billing and renewal dates must fit the saved term end date.');
  }
  const closed = await db('subscription_terms').where({ id: period.termId })
    .whereRaw("TRIM(status) = 'current'").update({ status: 'superseded' });
  if (closed !== 1) throw blocked('The subscription term changed. Reload and try again.');
  const oneTime = revision.billingCycle === 'one_time';
  const [termId] = await db('subscription_terms').insert({
    subscription_id: current.subscription_id, plan_name: current.plan_name, billing_cycle: revision.billingCycle,
    billing_start_date: date, start_date: date, end_date: current.endDate, renewal_date: revision.renewalDate,
    auto_renewal: oneTime ? false : current.auto_renewal,
    renewal_notice_days: oneTime ? null : current.renewal_notice_days,
    maximum_allowed_users: current.maximum_allowed_users ?? null, purchase_order_number: current.purchase_order_number ?? null,
  });
  return termId;
}

async function revisePoolCapacity(db, id, body, actorUserId, audit = {}) {
  const poolId = readSubscriptionId(id);
  const input = readRevision(body);
  if (audit.dashboardFinanceFixture === true) await assertDashboardFinanceFixtureDatabase(db);
  // Like license allocation, take the parent pool lock before the subscription lock.
  const pool = await db('subscription_license_pools').where({ id: poolId })
    .first('id', 'subscription_id as subscriptionId', 'purchased_quantity as purchasedQuantity').forUpdate();
  if (!pool) throw new AuthError(404, 'LICENSE_POOL_NOT_FOUND', 'The license pool could not be found.');
  const previousPurchasedQuantity = Number(pool.purchasedQuantity);
  const subscription = await db('subscriptions').where({ id: pool.subscriptionId }).first('status', 'subscription_reference_id').forUpdate();
  const date = await revisionDate(db);
  if (input.effectiveFrom !== date) throw invalid('Seat revisions take effect on the current UTC date.');
  const { total: poolCount } = await db('subscription_license_pools').where({ subscription_id: pool.subscriptionId })
    .count('* as total').first();
  const records = (await readPoolFinancial(db, [pool.subscriptionId], date, true)).get(pool.subscriptionId);
  const state = revisionState({ ...pool, subscriptionStatus: subscription.status }, records, Number(poolCount), date);
  if (state.reason) throw blocked(state.reason);
  if (state.revision !== input.revision) {
    throw new AuthError(409, 'LICENSE_CAPACITY_REVISION_CONFLICT', 'The pool changed. Reload the latest revision and try again.');
  }
  const demo = isDemoLicenseReference(subscription.subscription_reference_id)
    || /^DEMO\s*\//iu.test(state.period.changeReason ?? '');
  if (state.period.maximumAllowedUsers != null && input.purchasedQuantity > state.period.maximumAllowedUsers) {
    throw invalid('Purchased quantity must not exceed the saved maximum allowed users.');
  }
  let fixturePreset;
  if (audit.dashboardFinanceFixture === true) {
    fixturePreset = fixturePresets.find(item => item.id === Number(pool.subscriptionId));
    if (!fixturePreset || !demo
        || subscription.subscription_reference_id !== 'DEMO-LICENSE-ORIGINAL-' + fixturePreset.id
        || !state.period.changeReason?.startsWith('DEMO / NOT REAL PROCUREMENT')
        || state.period.currency !== 'INR' || state.period.unitPrice !== '0.00' || state.period.totalAmount !== '0.00'
        || input.reason !== fixtureFinancialReason || input.effectiveFrom !== fixtureMonth + '-01'
        || input.purchasedQuantity !== fixturePreset.purchasedQuantity
        || input.purchasedQuantity !== previousPurchasedQuantity) {
      throw blocked('The dashboard finance fixture revision does not match its original demo purchase.');
    }
  }
  const financial = revisedTermsAndAmounts(input, state.period, demo && !fixturePreset);
  if (fixturePreset && (financial.termChanged || financial.metadata.pricing_model !== 'per_seat'
      || financial.metadata.exchange_rate !== null || financial.amounts.discount_amount !== '0.00'
      || financial.amounts.tax_amount !== '0.00' || financial.amounts.monthly_equivalent !== fixturePreset.defaultMonthlyCost)) {
    throw blocked('The dashboard finance fixture revision must preserve terms and match its preset price.');
  }
  const { highestSeat } = await db('license_allocations').where({ license_pool_id: poolId })
    .max('active_seat_number as highestSeat').first();
  if (Number(highestSeat) > input.purchasedQuantity) {
    throw blocked('Release any reserved seat numbered above the proposed capacity before reducing the pool.');
  }
  if (await officialOnly(db('subscription_cost_allocations'), 'subscription_cost_allocations')
    .where({ subscription_id: pool.subscriptionId, is_locked: true, period_month: date.slice(0, 7) + '-01' }).first('id')) {
    throw blocked('The financial allocation period for this subscription is locked.');
  }

  const closed = await db('subscription_financial_history').where({ id: state.period.id }).whereNull('effective_to')
    .update({ effective_to: db.raw('DATE_SUB(?, INTERVAL 1 DAY)', [date]) });
  if (closed !== 1) throw blocked('The financial period changed. Reload and try again.');
  const termId = await successorTerm(db, state.period, financial, date);
  const changeReason = demo && !fixturePreset
    ? 'DEMO / NOT REAL PROCUREMENT - ' + [...input.reason].slice(0, 223).join('') : input.reason;
  const [financialPeriodId] = await appendFinancialPeriod(db, pool.subscriptionId, {
    ...financial.amounts, ...financial.metadata, subscription_term_id: termId, currency: state.period.currency,
    quantity: input.purchasedQuantity, effective_from: date,
    change_reason: changeReason,
    changed_by: actorUserId,
  });
  if (input.purchasedQuantity !== previousPurchasedQuantity) {
    await db('subscription_license_pools').where({ id: poolId }).update({ purchased_quantity: input.purchasedQuantity });
  }
  const capacityChanged = input.purchasedQuantity !== previousPurchasedQuantity;
  const priceChanged = financial.pricingChanged || financial.exchangeChanged;
  const newPeriod = {
    ...state.period,
    unitPrice: financial.amounts.unit_price, discountAmount: financial.amounts.discount_amount,
    taxPercentage: financial.amounts.tax_percentage, taxAmount: financial.amounts.tax_amount,
    totalAmount: financial.amounts.total_amount, monthlyEquivalent: financial.amounts.monthly_equivalent,
    pricingModel: financial.metadata.pricing_model ?? state.period.pricingModel,
    billingMonths: financial.metadata.billing_months ?? null,
    exchangeCurrency: financial.metadata.exchange_currency ?? null,
    exchangeRate: financial.metadata.exchange_rate ?? null,
    billingCycle: financial.billingCycle, renewalDate: financial.renewalDate, effectiveFrom: date,
    effectiveTo: null, changeReason,
  };
  await writeAuditEvent(db, {
    actorUserId, module: 'licenses',
    action: capacityChanged && priceChanged ? 'price_and_capacity_revised'
      : capacityChanged ? 'seat_capacity_revised' : priceChanged ? 'price_revised' : 'financial_terms_revised',
    recordId: poolId,
    previousValues: financialAuditSnapshot(state.period, {
      poolId, purchasedQuantity: previousPurchasedQuantity,
    }),
    newValues: financialAuditSnapshot(newPeriod, {
      poolId, purchasedQuantity: input.purchasedQuantity, financialPeriodId, termId,
    }),
    remarks: input.reason, ipAddress: audit.ipAddress,
  });
  return { poolId, financialPeriodId };
}

module.exports = { confirmedQuantity, readPoolFinancial, revisePoolCapacity, revisionDate, revisionState };
