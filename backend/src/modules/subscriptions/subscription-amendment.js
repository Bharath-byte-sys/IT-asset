'use strict';

const { checkSubscriptionAllocation } = require('./subscription-allocation-compatibility.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { officialOnly } = require('../finance/financial-data-class.js');
const { dateColumn, demoWorkflowCondition } = require('../finance/financial-read.service.js');
const { calculatePurchaseAmounts, periodInputs, readPurchaseDate } = require('../finance/cost-calculation.service.js');
const { appendFinancialPeriod, closeOpenFinancialPeriod } = require('./subscription-financial.repository.js');
const { draftRevision, readDraft, termColumns, validateDraftTerm } = require('./subscription-draft.validation.js');

const dateFields = ['billingStartDate', 'startDate', 'endDate', 'renewalDate'];
const termFields = Object.keys(termColumns).filter(key => key !== 'billingCycle');
const quoteFields = ['pricingModel', 'currency', 'purchasedQuantity', 'licenseTypeId', 'billingMonths',
  'unitPrice', 'fixedPrice', 'discountAmount', 'taxPercentage', 'exchangeCurrency', 'exchangeRate'];
const accepted = ['revision', 'effectiveFrom', 'reason', 'verified', 'billingCycle', ...quoteFields, ...termFields.filter(key => key !== 'startDate')];

function invalid(message) {
  return new AuthError(400, 'INVALID_SUBSCRIPTION_AMENDMENT', message);
}

function blocked(message) {
  return new AuthError(409, 'SUBSCRIPTION_AMENDMENT_BLOCKED', message);
}

async function lockAmendmentTarget(db, id) {
  // License allocation and capacity changes acquire the pool locks before the subscription.
  const pools = db('subscription_license_pools').where('subscription_id', id);
  const before = await pools.clone().orderBy('id').select('id').forUpdate();
  await db('subscriptions').where({ id }).first('id').forUpdate();
  const after = await pools.clone().orderBy('id').pluck('id');
  if (String(before.map(pool => pool.id)) !== String(after)) throw blocked('The license pools changed. Reopen the subscription.');
}

async function stateForAmendment(db, id) {
  const record = await db('subscriptions as s').join('vendors as v', 'v.id', 's.vendor_id')
    .join('products as p', 'p.id', 's.product_id')
    .leftJoin('product_categories as c', 'c.id', 'p.category_id')
    .where('s.id', id)
    .first('s.id', 's.status', 's.subscription_reference_id as reference', 's.updated_at as updatedAt',
      's.subscription_name as subscriptionName', 's.internal_notes as internalNotes', 's.vendor_id as vendorId',
      's.product_id as productId', 's.buh_id as savedBuhId', 's.division_id as savedDivisionId', 's.department_id as departmentId',
      's.cost_center_id as costCenterId', 'v.vendor_name as vendorName', 'p.product_name as productName',
      'c.category_name as categoryName', db.raw('?? AS isDemo', [demoWorkflowCondition(db)]));
  if (!record || record.categoryName?.trim().toLowerCase() === 'domain registration') {
    throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  }
  const term = await officialOnly(db('subscription_terms as t'), 't').where('t.subscription_id', id)
    .whereRaw("TRIM(t.status) = 'current'")
    .first('t.id', 't.billing_cycle as billingCycle',
      ...termFields.map(key => dateFields.includes(key) ? dateColumn(db, 't.' + termColumns[key], key)
        : 't.' + termColumns[key] + ' as ' + key));
  const prior = await officialOnly(db('subscription_financial_history as f'), 'f')
    .join('subscription_terms as t', 't.id', 'f.subscription_term_id').where('t.subscription_id', id)
    .orderBy('f.effective_from', 'desc').orderBy('f.id', 'desc').first('f.id', 'f.subscription_term_id as termId',
      't.billing_cycle as billingCycle', 'f.currency', 'f.quantity', 'f.pricing_model as pricingModel',
      'f.unit_price as unitPrice', 'f.billing_months as billingMonths', 'f.discount_amount as discountAmount',
      'f.tax_percentage as taxPercentage', 'f.exchange_currency as exchangeCurrency', 'f.exchange_rate as exchangeRate',
      'f.total_amount as totalAmount', dateColumn(db, 'f.effective_from', 'effectiveFrom'), dateColumn(db, 'f.effective_to', 'effectiveTo'));
  const pools = await db('subscription_license_pools').where('subscription_id', id)
    .select('id', 'license_type_id as typeId', 'purchased_quantity as quantity', 'status').orderBy('id');
  const activePools = pools.filter(pool => pool.status === 'active');
  const pool = activePools.length === 1 ? activePools[0] : null;
  const [clock] = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today"));
  const occupied = activePools.length ? await db('license_allocations').whereIn('license_pool_id', activePools.map(entry => entry.id))
    .count('active_seat_number as count').max('active_seat_number as highest').first() : null;
  const purchasedQuantity = activePools.reduce((sum, entry) => sum + Number(entry.quantity), 0);
  const multiplePools = activePools.length > 1;
  const poolSnapshot = pools.map(({ id, typeId, quantity, status }) => [id, typeId, quantity, status]);
  const blocker = record.status !== 'active' || Number(record.isDemo) || /^SMP-/u.test(record.reference ?? '')
    ? 'Only regular active subscriptions can receive a contract amendment.'
    : prior?.billingCycle === 'one_time' ? 'Use a financial adjustment to correct a recorded one-time charge.'
        : prior && prior.effectiveFrom >= clock.today ? 'A new financial period must start after the latest recorded period starts.'
          : null;
  return { record, term, prior, pools, pool, occupied, purchasedQuantity, multiplePools, poolSnapshot, today: clock.today, blocker };
}

async function readAmendment(db, id) {
  const { term, prior, pool, occupied, today, blocker, purchasedQuantity, multiplePools } = await stateForAmendment(db, id);
  const pricingModel = prior?.pricingModel ?? (purchasedQuantity ? 'per_seat' : 'fixed');
  return {
    effectiveFrom: today, available: !blocker, blocker,
    currency: prior?.currency ?? null, pricingModel, billingMonths: prior?.billingMonths,
    [pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice']: prior?.unitPrice,
    discountAmount: prior?.discountAmount, taxPercentage: prior?.taxPercentage,
    exchangeCurrency: prior?.exchangeCurrency, exchangeRate: prior?.exchangeRate,
    licenseTypeId: pool?.typeId ?? null, purchasedQuantity, multiplePools, occupiedQuantity: Number(occupied?.count ?? 0),
    minimumQuantity: Number(occupied?.highest ?? 0), startDate: term?.startDate ?? null,
  };
}

async function checkPosting(db, id, effectiveFrom) {
  const month = effectiveFrom.slice(0, 7) + '-01';
  const posting = await officialOnly(db('subscription_cost_allocation_months as m'), 'm')
    .where('m.subscription_id', id).where('m.period_month', '>=', month).first('m.id');
  const legacy = await officialOnly(db('subscription_cost_allocations as l'), 'l')
    .where({ 'l.subscription_id': id, 'l.is_locked': true }).where('l.period_month', '>=', month).first('l.id');
  if (posting || legacy) throw blocked('Choose a date after the last posted expense month.');
}

async function checkPool(db, state, licenseTypeId, quantity) {
  const { pool, occupied } = state;
  if (quantity < Number(occupied?.highest ?? 0)) {
    throw blocked('Release allocated or reserved seats above the proposed capacity before reducing the pool.');
  }
  if (pool && pool.typeId !== licenseTypeId && Number(occupied?.count) > 0) {
    throw blocked('Release all assigned and reserved seats before changing the license type.');
  }
  if (licenseTypeId == null) return null;
  const type = await db('license_types').where({ id: licenseTypeId, status: 'active' }).first('name', 'code').forShare();
  if (!type || /^DEMO-/iu.test(type.code ?? '')) throw invalid('Select an active license type.');
  const nextPool = state.pools.find(entry => entry.typeId === licenseTypeId);
  if (nextPool && nextPool.id !== pool?.id && await db('license_allocations').where('license_pool_id', nextPool.id)
    .whereNotNull('active_seat_number').first('id')) {
    throw blocked('Resolve occupied seats in the inactive license pool first.');
  }
  return type.name;
}

async function prepareAmendment(db, id, body, { applying = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !accepted.includes(key))
      || body.verified !== true) throw invalid('Confirm the revised contract and supply its verified terms.');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason || [...reason].length > 255 || /\x00/u.test(reason)) throw invalid('Enter a revision reason of up to 255 characters.');
  const state = await stateForAmendment(db, id);
  const { record, term, prior, pool, today, blocker } = state;
  if (blocker) throw blocked(blocker);
  // Omitted fields retain saved values. Switching pricing models still requires the corresponding price.
  const pricingModel = prior?.pricingModel ?? (state.purchasedQuantity ? 'per_seat' : 'fixed');
  body = {
    ...Object.fromEntries(['billingCycle', ...termFields.filter(key => key !== 'startDate')]
      .filter(key => term?.[key] != null).map(key => [key, key === 'autoRenewal' ? Boolean(term[key]) : term[key]])),
    pricingModel, currency: prior?.currency, purchasedQuantity: state.purchasedQuantity,
    licenseTypeId: pool?.typeId ?? null, billingMonths: prior?.billingMonths,
    [pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice']: prior?.unitPrice,
    discountAmount: prior?.discountAmount, taxPercentage: prior?.taxPercentage,
    exchangeCurrency: prior?.exchangeCurrency, exchangeRate: prior?.exchangeRate,
    ...body,
  };
  delete body[body.pricingModel === 'fixed' ? 'unitPrice' : 'fixedPrice'];
  const revision = draftRevision({ ...record, billingCycle: term?.billingCycle ?? null });
  if (revision !== body.revision) throw blocked('The subscription changed. Reopen it to request a fresh review.');
  if (await db('approval_requests').where({ subscription_id: id, status: 'pending' })
    .whereIn('request_type', ['renewal', 'status_change']).first('id')
      || (term && await db('subscription_renewals').where({ subscription_term_id: term.id, renewal_status: 'renewal_approved' }).first('id'))) {
    throw blocked('Resolve the pending subscription or approved renewal request first.');
  }
  const earliestDate = readPurchaseDate(body.effectiveFrom, 'amendment effective date');
  if (earliestDate > today) throw invalid('Choose a contract effective date on or before today in UTC.');
  const quantity = body.purchasedQuantity;
  const licenseTypeId = body.licenseTypeId ?? null;
  if (state.multiplePools && (quantity !== state.purchasedQuantity || licenseTypeId !== null)) {
    throw blocked('This contract has multiple pools. Confirm the entitlement by pool before changing license type or quantity.');
  }
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 2147483647
    || (quantity === 0 && (licenseTypeId != null || body.pricingModel !== 'fixed'))
    || (quantity > 0 && !state.multiplePools && (!Number.isSafeInteger(licenseTypeId) || licenseTypeId < 1 || licenseTypeId > 4294967295))) {
    throw invalid('Choose a license type and positive purchased quantity, or use fixed pricing with no seats.');
  }
  const poolChanges = !state.multiplePools && (quantity !== state.purchasedQuantity || licenseTypeId !== (pool?.typeId ?? null));
  // The capacity history trigger records a change on its actual UTC day.
  const effectiveFrom = poolChanges ? today : earliestDate;
  if ((prior && (effectiveFrom <= prior.effectiveFrom || (prior.effectiveTo && effectiveFrom <= prior.effectiveTo)))
      || (term?.startDate && effectiveFrom <= term.startDate)) {
    throw blocked('Choose a date after the start of the saved term and latest financial period, and after any closed financial period.');
  }
  await checkPosting(db, id, effectiveFrom);
  const licenseTypeName = state.multiplePools ? 'Multiple license pools' : await checkPool(db, state, licenseTypeId, quantity);
  const draft = readDraft({ subscriptionName: record.subscriptionName, revision: body.revision,
    ...Object.fromEntries(['billingCycle', ...termFields].filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]])),
    startDate: effectiveFrom,
  }, { allowMissingVendor: true, allowMissingProduct: true });
  if (!draft.billingCycle) throw invalid('Select a billing cycle.');
  validateDraftTerm(draft);
  if (draft.endDate && draft.endDate < today) throw invalid('The amended term must cover today.');
  if (draft.maximumAllowedUsers != null && quantity > draft.maximumAllowedUsers) {
    throw invalid('Purchased quantity cannot exceed maximum allowed users.');
  }
  const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/u.test(currency)) throw invalid('Enter a three-letter currency.');
  const finance = { ...body, currency, pricingModel: body.pricingModel, billingCycle: draft.billingCycle };
  const amounts = calculatePurchaseAmounts(finance);
  const terms = periodInputs(finance);
  await checkSubscriptionAllocation(db, id, { departmentId: record.departmentId, seatlessPurchase: quantity === 0 },
    effectiveFrom, { priorPeriodId: prior?.id, period: {
      id: -1, currency, quantity, pricingModel: terms.pricing_model, billingCycle: draft.billingCycle,
      billingMonths: terms.billing_months, monthlyEquivalent: amounts.monthly_equivalent,
      totalAmount: amounts.total_amount, effectiveFrom, serviceStart: effectiveFrom, serviceEnd: draft.endDate,
    } });
  const termValues = Object.fromEntries(Object.entries(termColumns).map(([key, column]) => [column, draft[key] ?? null]));
  termValues.auto_renewal = draft.autoRenewal === true;
  const snapshot = {
    amendment: true, amendmentInput: body, reason, effectiveFrom: earliestDate, effectiveOnApproval: poolChanges,
    revision, termId: term?.id ?? null, priorPeriodId: prior?.id ?? null,
    poolSnapshot: state.poolSnapshot,
    subscriptionName: record.subscriptionName, subscriptionReferenceId: record.reference,
    vendorId: record.vendorId, vendorName: record.vendorName, productId: record.productId, productName: record.productName,
    buhId: record.savedBuhId, divisionId: record.savedDivisionId, departmentId: record.departmentId,
    planName: draft.planName, billingCycle: draft.billingCycle, billingMonths: terms.billing_months,
    billingStartDate: draft.billingStartDate, endDate: draft.endDate, renewalDate: draft.renewalDate,
    autoRenewal: termValues.auto_renewal, renewalNoticeDays: draft.renewalNoticeDays,
    maximumAllowedUsers: draft.maximumAllowedUsers, purchaseOrderNumber: draft.purchaseOrderNumber,
    currency, pricingModel: terms.pricing_model, unitPrice: amounts.unit_price,
    discountAmount: amounts.discount_amount, taxPercentage: amounts.tax_percentage, taxAmount: amounts.tax_amount,
    exchangeCurrency: terms.exchange_currency, exchangeRate: terms.exchange_rate,
    totalAmount: amounts.total_amount, monthlyEquivalent: amounts.monthly_equivalent,
    purchasedQuantity: quantity, licenseTypeId, licenseTypeName,
  };
  return { snapshot, requestedAmount: amounts.total_amount, currency,
    ...(applying && { termValues, amounts, terms, state, effectiveFrom, licenseTypeId, quantity }) };
}

async function applyAmendment(db, request, actorId, ipAddress) {
  const approved = request.snapshot;
  const revision = await prepareAmendment(db, request.subscriptionId, approved.amendmentInput, { applying: true });
  const { snapshot, termValues, amounts, terms, state, effectiveFrom, licenseTypeId, quantity } = revision;
  if (snapshot.termId !== approved.termId || snapshot.priorPeriodId !== approved.priorPeriodId
      || JSON.stringify(snapshot.poolSnapshot) !== JSON.stringify(approved.poolSnapshot)) {
    throw blocked('Financial history or license capacity changed. Submit a new amendment.');
  }
  if (revision.requestedAmount !== String(request.requestedAmount) || revision.currency !== request.currency) {
    throw blocked('The new terms no longer match the approved quote.');
  }
  const { record, term, prior, pool } = state;
  if (prior && prior.effectiveTo == null) {
    const through = db.raw('DATE_SUB(?, INTERVAL 1 DAY)', [effectiveFrom]);
    if (await closeOpenFinancialPeriod(db, prior.id, through) !== 1) throw blocked('The previous financial period changed.');
  }
  if (term) await db('subscription_terms').where({ id: term.id }).update({ status: 'superseded' });
  const [termId] = await db('subscription_terms').insert({ ...termValues, subscription_id: record.id });
  const [periodId] = await appendFinancialPeriod(db, record.id, {
    ...amounts, ...terms, subscription_term_id: termId, currency: revision.currency, quantity,
    effective_from: effectiveFrom, changed_by: actorId, change_reason: snapshot.reason,
  });
  if (pool && pool.typeId !== licenseTypeId) {
    await db('subscription_license_pools').where({ id: pool.id }).update({ status: 'inactive' });
  }
  if (licenseTypeId != null) {
    const target = state.pools.find(entry => entry.typeId === licenseTypeId);
    const data = { purchased_quantity: quantity, status: 'active' };
    if (!target) await db('subscription_license_pools').insert({ ...data, subscription_id: record.id, license_type_id: licenseTypeId });
    else if (Number(target.quantity) !== quantity || target.status !== 'active') {
      await db('subscription_license_pools').where({ id: target.id }).update(data);
    }
  }
  await db('subscriptions').where({ id: record.id }).update({ pricing_model: terms.pricing_model,
    updated_at: db.raw('GREATEST(UTC_TIMESTAMP(3), DATE_ADD(updated_at, INTERVAL 1000 MICROSECOND))') });
  await writeAuditEvent(db, { actorUserId: actorId, module: 'subscriptions', action: 'contract_amendment_applied',
    recordId: record.id, previousValues: { termId: term?.id ?? null, financialPeriodId: prior?.id ?? null,
      licenseTypeId: pool?.typeId ?? null, purchasedQuantity: pool?.quantity ?? null, totalAmount: prior?.totalAmount ?? null },
    newValues: { approvalRequestId: request.id, termId, financialPeriodId: periodId, licenseTypeId,
      purchasedQuantity: quantity, effectiveFrom, currency: revision.currency, totalAmount: revision.requestedAmount },
    remarks: snapshot.reason, ipAddress });
}

module.exports = { readAmendment, lockAmendmentTarget, prepareAmendment, applyAmendment };
