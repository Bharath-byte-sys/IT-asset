'use strict';

const { officialOnly } = require('../finance/financial-data-class.js');
const { isDeepStrictEqual } = require('node:util');
const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { assertNoPendingStatusChange } = require('../approvals/approvals.repository.js');
const { readPortfolioMode } = require('../dashboard/portfolio-filters.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { calculatePurchaseAmounts, decimalText, periodInputs, readMoney, readPurchaseDate, validateRenewalDate,
} = require('../finance/cost-calculation.service.js');
const { dateColumn } = require('../finance/financial-read.service.js');
const { isBillingCycle, readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { appendFinancialPeriod, closeOpenFinancialPeriod } = require('../subscriptions/subscription-financial.repository.js');
const { readRenewalCalendar, readRenewalTerm, renewalDate, renewableSubscription } = require('./renewal.repository.js');
const { buildRenewalApprovalSnapshot, findRenewalApproval, hideRenewalDecision, previousRenewalView, readRenewalCancellation, renewalApprovalReference,
  renewalApprovalView,
} = require('./renewal-approval.integration.js');

const states = new Set(['upcoming', 'review_required', 'renewal_approved', 'renewed', 'renewal_rejected', 'cancelled', 'expired']);
const subscriptionStates = new Set(['draft', 'pending_approval', 'active', 'suspended', 'expired', 'cancelled', 'archived']);
const renewalActions = new Set(['renewal_approved', 'renewal_rejected', 'cancelled']);
const maxQuantity = 2147483647;

function invalid(message) {
  return new AuthError(400, 'INVALID_RENEWAL_INPUT', message);
}

function conflict(message, code = 'RENEWAL_CONFLICT') {
  return new AuthError(409, code, message);
}

function notFound() {
  return new AuthError(404, 'RENEWAL_NOT_FOUND', 'The renewal could not be found.');
}

function record(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => fields.includes(key));
}

function text(value, limit, label, optional = false) {
  if (optional && (value == null || value === '')) return null;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || [...trimmed].length > limit || /\x00/u.test(trimmed)) {
    throw invalid('Enter ' + label + ' with up to ' + limit + ' characters.');
  }
  return trimmed;
}

// Reasons are optional on the forms; the saved records need a value.
const optionalReason = (value, limit, label) =>
  value == null || (typeof value === 'string' && !value.trim()) ? 'No reason given' : text(value, limit, label);

function date(value, label) {
  try {
    return readPurchaseDate(value, label);
  } catch (error) {
    if (error.code !== 'INVALID_LICENSE_PURCHASE') throw error;
    throw invalid(error.message);
  }
}

function revision(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) throw invalid('Reload and review the current renewal.');
  return value;
}

function currency(value) {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/u.test(code)) throw invalid('Enter a three-letter currency code.');
  return code;
}

function quantity(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > maxQuantity) {
    throw invalid('Enter a nonnegative whole seat quantity.');
  }
  return value;
}

function readFilters(input) {
  const ids = ['buhId', 'divisionId', 'departmentId', 'vendorId', 'productId'];
  if (!record(input, [...ids, 'q', 'from', 'to', 'status', 'renewalStatus', 'days', 'autoRenewal', 'page', 'pageSize', 'portfolio'])) {
    throw invalid('Select supported renewal filters.');
  }
  const filters = {};
  if (readPortfolioMode(input.portfolio)) filters.portfolio = true;
  for (const field of ids) if (input[field] != null && input[field] !== '') filters[field] = readSubscriptionId(input[field]);
  for (const field of ['status', 'renewalStatus']) {
    if (input[field] == null || input[field] === '') continue;
    const allowed = field === 'status' ? subscriptionStates : states;
    if (!allowed.has(input[field])) throw invalid('Select a supported status.');
    filters[field] = input[field];
  }
  for (const field of ['from', 'to']) if (input[field]) filters[field] = date(input[field], field + ' date');
  if (filters.from && filters.to && filters.from > filters.to) throw invalid('Choose an end date on or after the start date.');
  if (input.q != null && input.q !== '') filters.q = text(input.q, 255, 'a search term');
  if (input.days != null && input.days !== '') {
    if (!['7', '15', '30', '60'].includes(input.days)) throw invalid('Choose a 7, 15, 30 or 60 day renewal window.');
    filters.days = Number(input.days);
  }
  if (input.autoRenewal != null && input.autoRenewal !== '') {
    if (!['true', 'false'].includes(input.autoRenewal)) throw invalid('Choose an auto-renewal filter.');
    filters.autoRenewal = input.autoRenewal === 'true';
  }
  const page = input.page === undefined ? 1 : readSubscriptionId(input.page);
  const pageSize = input.pageSize === undefined ? 20 : readSubscriptionId(input.pageSize);
  if (pageSize > 100) throw invalid('Choose a page size of at most 100.');
  return { filters, page, pageSize };
}

function readReview(body) {
  if (!record(body, ['revision', 'expectedRenewalCost', 'renewalCurrency', 'expectedSeats', 'remarks'])) {
    throw invalid('Send the supported renewal review information.');
  }
  if (typeof body.expectedRenewalCost !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/u.test(body.expectedRenewalCost)) {
    throw invalid('Enter the expected renewal cost with up to two decimal places.');
  }
  return { revision: revision(body.revision), expected_renewal_cost: decimalText(readMoney(body.expectedRenewalCost)),
    renewal_currency: currency(body.renewalCurrency), expected_seats: quantity(body.expectedSeats),
    remarks: text(body.remarks, 1000, 'review remarks', true) };
}

function readSubmission(body) {
  if (!record(body, ['revision'])) throw invalid('Review and confirm the saved renewal quote.');
  return revision(body.revision);
}

function readDecision(body) {
  if (!record(body, ['revision', 'decision', 'reason']) || !renewalActions.has(body.decision)) {
    throw invalid('Choose an available renewal decision.');
  }
  return { revision: revision(body.revision), decision: body.decision, reason: optionalReason(body.reason, 255, 'a decision reason') };
}

function readCompletion(body) {
  const fields = ['revision', 'planName', 'effectiveFrom', 'endDate', 'renewalDate', 'billingCycle', 'billingMonths',
    'currency', 'pricingModel', 'purchasedQuantity', 'fixedPrice', 'unitPrice', 'discountAmount', 'taxPercentage',
    'exchangeCurrency', 'exchangeRate', 'autoRenewal', 'renewalNoticeDays', 'maximumAllowedUsers', 'purchaseOrderNumber',
    'reason', 'verified'];
  if (!record(body, fields) || body.verified !== true || !isBillingCycle(body.billingCycle)) {
    throw invalid('Confirm the renewed contract and supply its verified terms.');
  }
  const { billingCycle } = body;
  const effectiveFrom = date(body.effectiveFrom, 'effective date');
  const endDate = body.endDate == null ? null : date(body.endDate, 'contract end date');
  const nextRenewal = body.renewalDate == null ? null : date(body.renewalDate, 'next renewal date');
  const purchasedQuantity = quantity(body.purchasedQuantity);
  const maximumAllowedUsers = body.maximumAllowedUsers ?? null;
  if (maximumAllowedUsers != null && (!Number.isInteger(maximumAllowedUsers) || maximumAllowedUsers <= 0
      || maximumAllowedUsers > 4294967295 || maximumAllowedUsers < purchasedQuantity)) {
    throw invalid('Maximum allowed users must be a positive whole number at least as large as the purchased quantity.');
  }
  const purchaseOrderNumber = text(body.purchaseOrderNumber, 100, 'the purchase order number', true);
  const autoRenewal = body.autoRenewal ?? false;
  const notice = body.renewalNoticeDays ?? null;
  if (typeof autoRenewal !== 'boolean' || (notice != null && (!Number.isSafeInteger(notice) || notice < 0 || notice > 365))
      || (billingCycle === 'one_time' && (autoRenewal || notice != null))) {
    throw invalid('Enter a valid auto-renewal and notice period for the new billing cycle.');
  }
  if (endDate != null && (endDate < effectiveFrom || (nextRenewal != null && nextRenewal > endDate))) {
    throw invalid('The new renewal date must fit within the contract dates.');
  }
  const code = currency(body.currency);
  const financial = { ...body, purchasedQuantity, currency: code };
  let amounts;
  let metadata;
  try {
    validateRenewalDate(billingCycle, effectiveFrom, nextRenewal);
    metadata = periodInputs(financial);
    amounts = calculatePurchaseAmounts(financial);
  } catch (error) {
    if (error.code !== 'INVALID_LICENSE_PURCHASE') throw error;
    throw invalid(error.message);
  }
  return { revision: revision(body.revision), effectiveFrom, endDate, nextRenewal, billingCycle, currency: code,
    purchasedQuantity, autoRenewal, notice, maximumAllowedUsers, purchaseOrderNumber,
    planName: text(body.planName, 255, 'the renewed plan', true),
    reason: optionalReason(body.reason, 246, 'a renewal reason'), amounts, metadata };
}

async function lockRenewal(trx, termId, revisionToken, lockPools = false) {
  const parent = await trx('subscription_terms').where({ id: termId }).first('subscription_id');
  if (!parent) throw notFound();
  // License operations take their parent pool lock before locking the subscription.
  const pools = lockPools ? await trx('subscription_license_pools').where(parent).select('id', 'status', 'purchased_quantity')
    .orderBy('id').forUpdate() : [];
  await trx('subscriptions').where('id', parent.subscription_id).first('id').forUpdate();
  const row = await readRenewalTerm(trx, termId);
  if (!row) throw notFound();
  if (row.renewalStatus === 'renewed') throw conflict('This renewal was already completed.', 'RENEWAL_ALREADY_COMPLETED');
  if (row.revision !== revisionToken) throw conflict('The renewal changed. Reload it and review the latest information.');
  if (!row.current || row.isDemo || !renewableSubscription(row.subscriptionStatus) || row.billingCycle === 'one_time') {
    throw conflict('Only verified regular active or expired subscriptions can change a current renewal.', 'RENEWAL_NOT_EDITABLE');
  }
  if (lockPools) {
    const currentPools = await trx('subscription_license_pools').where(parent).select('id').orderBy('id');
    if (pools.map(pool => pool.id).join(',') !== currentPools.map(pool => pool.id).join(',')) {
      throw conflict('The license pools changed. Reload the renewal.');
    }
  }
  return { row, pools };
}

async function previousFinancialPeriod(trx, row, effectiveFrom) {
  const periods = await trx('subscription_financial_history as f').where('f.subscription_term_id', row.termId)
    .select('f.id', 'f.quantity', dateColumn(trx, 'f.effective_from', 'effectiveFrom'),
      dateColumn(trx, 'f.effective_to', 'effectiveTo'))
    .orderBy('f.effective_from').orderBy('f.id').forUpdate();
  const sequence = periods.every((period, index) => index === 0
    || (periods[index - 1].effectiveTo != null && periods[index - 1].effectiveTo < period.effectiveFrom));
  const prior = periods.at(-1);
  if (!sequence || !prior || prior.effectiveFrom >= effectiveFrom || (prior.effectiveTo && prior.effectiveTo >= effectiveFrom)) {
    throw conflict('A distinct and verifiable preceding financial period is required.', 'RENEWAL_FINANCIAL_HISTORY_CONFLICT');
  }
  return prior;
}

async function checkLockedExpenditure(trx, row, input) {
  const month = input.effectiveFrom.slice(0, 7) + '-01';
  const scope = { subscription_id: row.subscriptionId };
  const saved = await officialOnly(trx('subscription_cost_allocation_months'), 'subscription_cost_allocation_months').where(scope).where('period_month', '>=', month).first('id');
  const older = await officialOnly(trx('subscription_cost_allocations'), 'subscription_cost_allocations').where({ ...scope, is_locked: true })
    .where('period_month', '>=', month).first('id');
  if (saved || older) throw conflict('The effective period includes posted expenditure.', 'RENEWAL_EXPENDITURE_LOCKED');
}

// An approved quote is permanent, so refuse seats that its completion could never map to the saved pools.
async function checkExpectedSeats(trx, row, expectedSeats) {
  const pools = await trx('subscription_license_pools').where({ subscription_id: row.subscriptionId, status: 'active' })
    .select('purchased_quantity');
  const total = pools.reduce((sum, pool) => sum + Number(pool.purchased_quantity), 0);
  if (!pools.length && expectedSeats !== 0) {
    throw invalid('This subscription has no license pool. Enter 0 expected seats.');
  }
  if (pools.length === 1 && expectedSeats === 0) throw invalid('Enter at least one expected seat for this license pool.');
  if (pools.length > 1 && expectedSeats !== total) {
    throw invalid('This subscription uses several license pools. Keep the expected seats at ' + total + '.');
  }
}

async function checkCapacity(trx, pools, prior, input) {
  const active = pools.filter(pool => pool.status === 'active');
  const total = active.reduce((sum, pool) => sum + Number(pool.purchased_quantity), 0);
  if ((total !== Number(prior.quantity) && (total !== 0 || prior.quantity != null))
      || (active.length !== 1 && input.purchasedQuantity !== total)
      || (active.length && input.purchasedQuantity === 0)) {
    throw conflict('Verify how the renewed quantity maps to the existing license pools.', 'RENEWAL_CAPACITY_REQUIRES_REVIEW');
  }
  if (total <= input.purchasedQuantity) return;
  const pool = active[0];
  const occupied = await trx('license_allocations').where('license_pool_id', pool.id)
    .where('seat_number', '>', input.purchasedQuantity).where(builder => builder.whereNotNull('active_seat_number')
      .orWhere(previous => previous.where(group => group.whereNull('revoked_at')
        .orWhere('revoked_at', '>', input.effectiveFrom + ' 23:59:59.999'))
        .where(group => group.whereNull('expiry_date').orWhere('expiry_date', '>=', input.effectiveFrom))))
    .first('id');
  if (occupied) {
    throw conflict('Resolve seats above the proposed capacity before reducing the pool.', 'RENEWAL_OCCUPIED_SEATS');
  }
}

function checkRenewedTerm(row, input) {
  if (!row.isDomain) {
    if (!input.planName) throw invalid('Enter the renewed plan with up to 255 characters.');
    return;
  }
  // A domain is a fixed-price registration without seats, and its expiry drives the existing lifecycle.
  if (input.metadata.pricing_model !== 'fixed' || input.purchasedQuantity !== 0 || input.maximumAllowedUsers != null) {
    throw invalid('Use a fixed price without seats for a domain renewal.');
  }
  if (input.billingCycle === 'one_time') throw invalid('Select a recurring billing cycle for the domain renewal.');
  if (input.endDate == null) throw invalid('Enter the new domain expiry date.');
}

async function postSuccessor(trx, row, pools, input, actor, today) {
  checkRenewedTerm(row, input);
  if (input.effectiveFrom > today || (row.startDate && input.effectiveFrom <= row.startDate)) {
    throw invalid('The effective date must follow the prior term start and be on or before today in UTC.');
  }
  if (input.purchasedQuantity !== row.expectedSeats || input.currency !== row.renewalCurrency
      || input.amounts.total_amount !== row.expectedRenewalCost) {
    throw conflict('The confirmed quantity, currency and total must match the approved quote.', 'RENEWAL_QUOTE_MISMATCH');
  }
  if (row.subscriptionStatus === 'expired' && input.endDate != null && input.endDate < today) {
    throw invalid('The successor term must cover the current date to return an expired subscription to active.');
  }
  const prior = await previousFinancialPeriod(trx, row, input.effectiveFrom);
  await checkLockedExpenditure(trx, row, input);
  await checkCapacity(trx, pools, prior, input);

  if (prior.effectiveTo == null) {
    const precedingDay = trx.raw('DATE_SUB(?, INTERVAL 1 DAY)', [input.effectiveFrom]);
    const throughDate = row.endDate ? trx.raw('LEAST(?, ?)', [row.endDate, precedingDay]) : precedingDay;
    const affected = await closeOpenFinancialPeriod(trx, prior.id, throughDate);
    if (affected !== 1) throw conflict('The preceding financial period changed.');
  }
  const previous = await trx('subscription_terms').where('id', row.termId)
    .whereRaw("TRIM(status) = 'current'").update({ status: 'superseded' });
  if (previous !== 1) throw conflict('The subscription term changed.');
  const [successorTermId] = await trx('subscription_terms').insert({
    subscription_id: row.subscriptionId, plan_name: input.planName, billing_cycle: input.billingCycle,
    billing_start_date: input.effectiveFrom, start_date: input.effectiveFrom, end_date: input.endDate,
    renewal_date: input.nextRenewal, auto_renewal: input.autoRenewal, renewal_notice_days: input.notice,
    maximum_allowed_users: input.maximumAllowedUsers, purchase_order_number: input.purchaseOrderNumber,
  });
  const [financialPeriodId] = await appendFinancialPeriod(trx, row.subscriptionId, {
    ...input.amounts, ...input.metadata, subscription_term_id: successorTermId, currency: input.currency,
    quantity: input.purchasedQuantity, effective_from: input.effectiveFrom,
    change_reason: 'Renewal: ' + input.reason, changed_by: actor,
  });
  const active = pools.filter(pool => pool.status === 'active');
  if (active.length === 1 && Number(active[0].purchased_quantity) !== input.purchasedQuantity) {
    await trx('subscription_license_pools').where('id', active[0].id).update({ purchased_quantity: input.purchasedQuantity });
  }
  const result = await trx('subscription_renewals').where({ id: row.renewalId, renewal_status: 'renewal_approved', workflow_version: 1 })
    .update({ renewal_status: 'renewed', successor_term_id: successorTermId, completed_by: actor, completed_at: trx.raw('UTC_TIMESTAMP(3)') });
  if (result !== 1) throw conflict('The approved renewal changed.');
  if (row.subscriptionStatus === 'expired') {
    const reactivated = await trx('subscriptions').where({ id: row.subscriptionId, status: 'expired' }).update({ status: 'active' });
    if (reactivated !== 1) throw conflict('The expired subscription changed.');
  }
  return { successorTermId, financialPeriodId };
}

async function applyRenewalDecision(trx, { request, outcome, actorUserId, remarks }) {
  if (request.status !== 'pending') throw conflict('The renewal request is no longer pending.');
  const link = await trx('subscription_renewals as r')
    .join('subscription_terms as t', 't.id', 'r.subscription_term_id')
    .where({ 'r.id': request.renewalId, 'r.subscription_term_id': request.termId,
      't.subscription_id': request.subscriptionId, 'r.workflow_version': 1 })
    .first('r.renewal_status as status').forUpdate();
  if (link?.status !== 'review_required') {
    throw conflict('The linked renewal is no longer in review.', 'RENEWAL_NOT_EDITABLE');
  }
  if (outcome === 'returned' || outcome === 'withdrawn') return;

  const approved = outcome === 'approved';
  if (!approved && (outcome !== 'rejected' || !remarks?.trim())) throw invalid('Choose a renewal decision and enter its reason.');
  if (approved) {
    const { row } = await lockRenewal(trx, request.termId, request.snapshot?.revision);
    const current = await buildRenewalApprovalSnapshot(trx, row);
    if (Number(row.renewalId) !== Number(request.renewalId) || !isDeepStrictEqual(current, request.snapshot)
        || readMoney(row.expectedRenewalCost) !== readMoney(request.requestedAmount) || row.renewalCurrency !== request.currency) {
      throw conflict('The renewal quote or subscription details changed. Return the request and recheck the quote.',
        'RENEWAL_QUOTE_MISMATCH');
    }
  }
  const reason = [...(remarks || 'Approved via request #' + request.id)].slice(0, 255).join('');
  const updated = await trx('subscription_renewals').where({ id: request.renewalId, workflow_version: 1,
    renewal_status: 'review_required' }).update({
    renewal_status: approved ? 'renewal_approved' : 'renewal_rejected', decision_by: actorUserId,
    decision_at: trx.raw('UTC_TIMESTAMP(3)'), decision_reason: reason,
    approval_reference: renewalApprovalReference(request.id),
  });
  if (updated !== 1) throw conflict('The renewal review changed.');
}

async function readApprovalView(db, row, principal) {
  return { ...renewalApprovalView({ ...row, ...await readRenewalCancellation(db, row) }, await findRenewalApproval(db, row), principal),
    previousRenewals: await previousRenewalView(db, row, principal) };
}

function createRenewalService({ database = getDatabase } = {}) {
  async function safe(work, readOnly = false) {
    try {
      return await database().transaction(work, readOnly ? { readOnly: true } : { isolationLevel: 'read committed' });
    } catch (error) {
      if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
        throw new AuthError(503, 'RENEWAL_UNAVAILABLE', 'Renewal records are unavailable.');
      }
      if (['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
        throw conflict('The renewal changed. Reload and try again.');
      }
      throw error;
    }
  }


  return {
    async list(query = {}, principal) {
      const { filters, page, pageSize } = readFilters(query);
      return safe(async db => {
        const { asOf, rows, summary } = await readRenewalCalendar(db, filters, undefined, { includeDomains: !filters.portfolio });
        const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
        const selected = Math.min(page, totalPages);
        const items = rows.slice((selected - 1) * pageSize, selected * pageSize).map(row =>
          principal?.role === 'it_manager' && row.approvalReference?.startsWith(renewalApprovalReference(''))
            ? hideRenewalDecision(row) : row);
        return { asOf, summary, items,
          pagination: { page: selected, pageSize, total: rows.length, totalPages } };
      }, true);
    },

    async detail(rawTermId, principal) {
      const termId = readSubscriptionId(rawTermId);
      return safe(async db => {
        const row = await readRenewalTerm(db, termId);
        if (!row) throw notFound();
        return readApprovalView(db, row, principal);
      }, true);
    },

    async canComplete(rawActor) {
      const actor = readSubscriptionId(rawActor);
      const { canDecideApproval } = require('../approvals/approvals.service.js');
      return safe(db => canDecideApproval(db, actor), true);
    },

    async review(rawTermId, body, rawActor, principal, audit = {}) {
      const termId = readSubscriptionId(rawTermId);
      const actor = readSubscriptionId(rawActor);
      const { revision: token, ...quote } = readReview(body);
      return safe(async trx => {
        const { row } = await lockRenewal(trx, termId, token);
        if (!row.canReview && !row.canRestart) throw conflict('This renewal cannot enter review.', 'RENEWAL_NOT_EDITABLE');
        if ((await findRenewalApproval(trx, row))?.status === 'pending') {
          throw conflict('This renewal quote is locked while its request is pending.', 'RENEWAL_APPROVAL_PENDING');
        }
        await checkExpectedSeats(trx, row, quote.expected_seats);
        const values = { ...quote, reviewed_by: actor, reviewed_at: trx.raw('UTC_TIMESTAMP(3)') };
        let renewalId = row.renewalId;
        // A finalized request stays unchanged. Its replacement is a new row for the same term.
        if (renewalId == null || row.canRestart) {
          [renewalId] = await trx('subscription_renewals').insert({ ...values, subscription_term_id: termId,
            renewal_date: row.renewalDate, renewal_status: 'review_required', workflow_version: 1 });
        } else {
          const updated = await trx('subscription_renewals').where({ id: row.renewalId, renewal_status: 'review_required',
            workflow_version: 1 }).update(values);
          if (updated !== 1) throw conflict('The renewal review changed.');
        }
        await writeAuditEvent(trx, { actorUserId: actor, module: 'renewals', action: row.canRestart ? 'renewal_request_replaced' : 'renewal_review_saved',
          recordId: renewalId,
          previousValues: row.renewalId == null ? null : { ...(row.canRestart && { renewalId: row.renewalId }), status: row.renewalStatus,
            expectedRenewalCost: row.expectedRenewalCost, renewalCurrency: row.renewalCurrency,
            expectedSeats: row.expectedSeats },
          newValues: { status: 'review_required', expectedRenewalCost: quote.expected_renewal_cost,
            renewalCurrency: quote.renewal_currency, expectedSeats: quote.expected_seats },
          remarks: quote.remarks, ipAddress: audit.ipAddress });
        return readApprovalView(trx, await readRenewalTerm(trx, termId), principal);
      });
    },

    async submit(rawTermId, body, rawActor, audit) {
      const termId = readSubscriptionId(rawTermId);
      const actor = readSubscriptionId(rawActor);
      const token = readSubmission(body);
      const { submitRenewalApproval } = require('../approvals/approvals.service.js');
      return safe(async trx => {
        const { row } = await lockRenewal(trx, termId, token);
        const latest = await findRenewalApproval(trx, row);
        if (latest?.status === 'pending') {
          throw conflict('This renewal already has a pending approval request.', 'RENEWAL_APPROVAL_PENDING');
        }
        if (!renewalApprovalView(row, latest).canSubmit) {
          throw conflict('Save a renewal quote for a verified financial period before submitting.', 'RENEWAL_NOT_EDITABLE');
        }
        await checkExpectedSeats(trx, row, row.expectedSeats);
        const request = await submitRenewalApproval(trx, {
          subscriptionId: row.subscriptionId, renewalId: row.renewalId, termId,
          snapshot: await buildRenewalApprovalSnapshot(trx, row),
          requestedAmount: row.expectedRenewalCost, currency: row.renewalCurrency,
        }, actor, audit);
        return { item: await readApprovalView(trx, row), approvalRequestId: request.id };
      });
    },

    async decide(rawTermId, body, rawActor, principal, audit = {}) {
      if (principal?.role !== 'admin') throw new AuthError(403, 'FORBIDDEN', 'Only IT Admins can cancel a renewal.');
      const termId = readSubscriptionId(rawTermId);
      const actor = readSubscriptionId(rawActor);
      const input = readDecision(body);
      if (input.decision !== 'cancelled') {
        throw conflict('Decide the linked renewal request in Approval Requests.', 'RENEWAL_APPROVAL_REQUIRED');
      }
      return safe(async trx => {
        const { row } = await lockRenewal(trx, termId, input.revision);
        if (!row.canCancel) {
          throw conflict('Only an open review or an approved renewal that is not yet completed can be cancelled.',
            'RENEWAL_NOT_EDITABLE');
        }
        if ((await findRenewalApproval(trx, row))?.status === 'pending') {
          throw conflict('Withdraw the request in Approval Requests to unlock this quote.', 'RENEWAL_APPROVAL_PENDING');
        }
        const approved = row.renewalStatus === 'renewal_approved';
        // The database accepts an approved cancellation only after this immutable event names the Admin and reason.
        await writeAuditEvent(trx, { actorUserId: actor, module: 'renewals', action: 'renewal_cancelled',
          recordId: row.renewalId, previousValues: { status: row.renewalStatus,
            ...(approved && { decidedBy: row.decidedBy, decidedAt: row.decidedAt,
              decisionReason: row.decisionReason, approvalReference: row.approvalReference }) },
          newValues: { status: input.decision }, remarks: input.reason, ipAddress: audit.ipAddress,
          occurredAt: trx.raw('UTC_TIMESTAMP(3)') });
        // An approved renewal keeps its original decision. Only its status changes.
        const updated = await trx('subscription_renewals').where({ id: row.renewalId, workflow_version: 1,
          renewal_status: row.renewalStatus }).update({ renewal_status: input.decision,
          ...(!approved && { decision_by: actor, decision_at: trx.raw('UTC_TIMESTAMP(3)'), decision_reason: input.reason }) });
        if (updated !== 1) throw conflict('The renewal review changed.');
        return readApprovalView(trx, await readRenewalTerm(trx, termId), principal);
      });
    },

    async complete(rawTermId, body, rawActor, audit = {}) {
      const termId = readSubscriptionId(rawTermId);
      const actor = readSubscriptionId(rawActor);
      const input = readCompletion(body);
      return safe(async trx => {
        const { row, pools } = await lockRenewal(trx, termId, input.revision, true);
        await assertNoPendingStatusChange(trx, row.subscriptionId);
        const linked = await findRenewalApproval(trx, row);
        const { canDecideApproval } = require('../approvals/approvals.service.js');
        if (!await canDecideApproval(trx, actor, { lock: true })) {
          throw new AuthError(403, 'FORBIDDEN', 'Only a configured IT Admin can complete this renewal.');
        }
        if (!renewalApprovalView(row, linked).canComplete) {
          throw conflict('Renewal completion requires a linked approved request and an authorized Admin.',
            'RENEWAL_APPROVAL_REQUIRED');
        }
        const result = await postSuccessor(trx, row, pools, input, actor, await renewalDate(trx));
        await writeAuditEvent(trx, { actorUserId: actor, module: 'renewals', action: 'subscription_renewed',
          recordId: row.renewalId, previousValues: { status: row.renewalStatus, termId: row.termId },
          newValues: { status: 'renewed', successorTermId: result.successorTermId,
            financialPeriodId: result.financialPeriodId, purchasedQuantity: input.purchasedQuantity,
            currency: input.currency, effectiveFrom: input.effectiveFrom, maximumAllowedUsers: input.maximumAllowedUsers,
            purchaseOrderNumber: input.purchaseOrderNumber },
          remarks: input.reason, ipAddress: audit.ipAddress });
        return { ...result, item: await readApprovalView(trx, await readRenewalTerm(trx, termId)) };
      });
    },
  };
}

module.exports = { applyRenewalDecision, createRenewalService };
