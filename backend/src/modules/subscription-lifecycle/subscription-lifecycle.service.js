'use strict';

const { createHash } = require('node:crypto');
const { officialOnly } = require('../finance/financial-data-class.js');
const { getDatabase } = require('../../config/database.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { AuthError } = require('../auth/auth.service.js');
const { dayIndex } = require('../finance/cost-calculation.service.js');
const { dateColumn } = require('../finance/financial-read.service.js');
const { currentLicenseDate, openStatuses } = require('../licenses/license-allocation-mutations.js');
const { eligibleRecipientIds, writeNotifications } = require('../notifications/notification.repository.js');
const { readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { closeOpenFinancialPeriod } = require('../subscriptions/subscription-financial.repository.js');

const transitions = {
  suspend: { from: ['active'], to: 'suspended' },
  reactivate: { from: ['suspended'], to: 'active' },
  cancel: { from: ['draft', 'active', 'suspended'], to: 'cancelled' },
  expire: { from: ['active', 'suspended'], to: 'expired' },
  archive: { from: ['expired', 'cancelled'], to: 'archived' },
};

const statusChangeActions = ['suspend', 'reactivate', 'cancel'];
const pendingStatusChange = { requestType: 'status_change' };

function invalid(message) {
  return new AuthError(400, 'INVALID_SUBSCRIPTION_LIFECYCLE', message);
}

function conflict(message, code = 'INVALID_SUBSCRIPTION_TRANSITION') {
  return new AuthError(409, code, message);
}

function readTransition(action, body) {
  if (!Object.hasOwn(transitions, action)) throw invalid('Choose a subscription lifecycle action.');
  const allowed = action === 'cancel' ? ['reason', 'cancellationDate', 'confirmed'] : ['reason'];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !allowed.includes(key))) throw invalid('Use supported lifecycle fields.');
  // A reason is optional; history and audit records need a value, so a blank one is recorded as such.
  const reason = body.reason == null || (typeof body.reason === 'string' && !body.reason.trim()) ? 'No reason given'
    : typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason || [...reason].length > 255 || /[\u0000-\u001f\u007f]/u.test(reason)) {
    throw invalid('Enter a reason of up to 255 characters.');
  }
  if (action !== 'cancel') return { reason };
  if (body.confirmed !== true) throw invalid('Review the impact and explicitly confirm the cancellation.');
  try {
    dayIndex(body.cancellationDate);
  } catch {
    throw invalid('Enter a valid cancellation date.');
  }
  return { reason, cancellationDate: body.cancellationDate };
}

async function subscriptionAndTerm(db, id, lock = false) {
  // Allocations and renewals take the pool lock before their subscription lock.
  const lockedPools = lock ? await db('subscription_license_pools').where('subscription_id', id)
    .select('id').orderBy('id').forUpdate() : null;
  const subscriptionQuery = db('subscriptions').where({ id }).first('id', 'status', 'subscription_name', 'subscription_reference_id',
    'responsible_it_manager_user_id', dateColumn(db, 'cancelled_on', 'cancelledOn'),
    db.raw("DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s.%f') AS revision"));
  const subscription = await (lock ? subscriptionQuery.forUpdate() : subscriptionQuery);
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  const termQuery = db('subscription_terms').where('subscription_id', id).whereRaw("TRIM(status) = 'current'")
    .first('id', dateColumn(db, 'start_date', 'startDate'), dateColumn(db, 'end_date', 'endDate'),
      dateColumn(db, 'renewal_date', 'renewalDate'), db.raw("DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s.%f') AS revision"));
  const term = await (lock ? termQuery.forUpdate() : termQuery);
  return { subscription, term, lockedPools };
}

function openAllocations(db, subscriptionId) {
  return db('license_allocations as allocation').where('allocation.subscription_id', subscriptionId)
    .whereIn('allocation.status', openStatuses);
}

async function allocationImpact(db, subscriptionId, viewAllocations) {
  const open = openAllocations(db, subscriptionId);
  const counts = await open.clone().select('allocation.status').count('* as total').groupBy('allocation.status');
  const seats = Object.fromEntries(counts.map(row => [row.status, Number(row.total)]));
  const rows = !viewAllocations ? [] : await open.join('employees as employee', 'employee.id', 'allocation.employee_id')
    .select('allocation.id', 'allocation.license_pool_id as licensePoolId', 'employee.id as employeeId',
      'employee.full_name as employeeName', 'allocation.status').orderBy('allocation.id');
  return { assignedSeats: seats.allocated ?? 0, pendingReservations: seats.pending ?? 0, openAllocations: rows };
}

function expiryEligible(db, term, today) {
  if (!term?.endDate || term.endDate >= today) return false;
  return db('subscription_renewals').where({ subscription_term_id: term.id, renewal_status: 'renewed' })
    .first('id').then(renewal => !renewal);
}

function usableTerm(term, today) {
  return term?.startDate != null && term.startDate <= today && (term.endDate == null || term.endDate >= today);
}

function cutoffDate(term, today) {
  return term?.endDate != null && term.endDate < today ? term.endDate : today;
}

function cancellationPeriods(db, term, today) {
  if (!term) return [];
  return db('subscription_financial_history').where('subscription_term_id', term.id)
    .where(period => period.whereNull('effective_to').orWhere('effective_to', '>', cutoffDate(term, today)))
    .select('id', 'currency', 'monthly_equivalent as monthlyEquivalent', 'total_amount as totalAmount',
      dateColumn(db, 'effective_from', 'effectiveFrom'), dateColumn(db, 'effective_to', 'effectiveTo'))
    .orderBy('effective_from').orderBy('id');
}

function pendingApproval(db, subscriptionId, { exceptId, requestType } = {}) {
  return db('approval_requests').where({ subscription_id: subscriptionId, status: 'pending' })
    .modify(query => {
      if (requestType != null) query.where('request_type', requestType);
      if (exceptId != null) query.whereNot('id', exceptId);
    }).first('id', 'request_type');
}

async function cancellationPlan(db, subscription, term, today, pending) {
  const periods = await cancellationPeriods(db, term, today);
  const throughDate = cutoffDate(term, today);
  if (pending === undefined ? await pendingApproval(db, subscription.id) : pending) {
    return { periods, throughDate, blocker: 'Withdraw the pending approval before cancelling this subscription.' };
  }
  if (periods.some(period => period.effectiveFrom > throughDate || period.effectiveTo != null) || periods.length > 1) {
    return { periods, throughDate, blocker: 'Resolve the existing or future financial periods before cancelling this subscription.' };
  }
  if (!periods.length) return { periods, throughDate, blocker: null };
  const month = throughDate.slice(0, 7) + '-01';
  const scope = { subscription_id: subscription.id };
  const posted = await officialOnly(db('subscription_cost_allocation_months'), 'subscription_cost_allocation_months').where(scope).where('period_month', '>=', month).first('id');
  const locked = await officialOnly(db('subscription_cost_allocations'), 'subscription_cost_allocations').where({ ...scope, is_locked: true })
    .where('period_month', '>=', month).first('id');
  return { periods, throughDate, blocker: posted || locked
    ? 'Cancellation would change dates covered by posted or closed expenditure. Ask Finance to review it.' : null };
}

async function snapshot(db, { subscription, term }, today, access) {
  const status = subscription.status;
  const seats = await allocationImpact(db, subscription.id, access.viewAllocations);
  const statusChangeApprovalPending = access.manage && Boolean(await pendingApproval(db, subscription.id, pendingStatusChange));
  const eligible = action => access.manage && !statusChangeApprovalPending && transitions[action].from.includes(status);
  const plan = transitions.cancel.from.includes(status)
    ? await cancellationPlan(db, subscription, term, today)
    : { periods: [], blocker: null, throughDate: null };
  const archiveApprovalPending = transitions.archive.from.includes(status) && Boolean(await pendingApproval(db, subscription.id));
  return {
    status,
    cancelledOn: subscription.cancelledOn,
    actions: {
      suspend: eligible('suspend'),
      reactivate: eligible('reactivate') && usableTerm(term, today),
      cancel: eligible('cancel') && plan.blocker == null,
      expire: eligible('expire') && await expiryEligible(db, term, today),
      archive: eligible('archive') && seats.assignedSeats + seats.pendingReservations === 0 && !archiveApprovalPending,
    },
    impact: {
      ...seats, cancellationDate: today, financialPeriods: plan.periods,
      financialThroughDate: plan.throughDate, cancellationBlockedReason: plan.blocker,
      canRevoke: access.revokeAllocations, archiveApprovalPending, statusChangeApprovalPending,
    },
  };
}

const eventNames = {
  suspend: 'subscription_suspended',
  reactivate: 'subscription_reactivated',
  cancel: 'subscription_cancelled',
  expire: 'subscription_expired',
  archive: 'subscription_archived',
};

async function notifyLifecycle(db, subscription, term, action, auditId, impact) {
  const type = eventNames[action];
  const label = action === 'reactivate' ? 'reactivated' : transitions[action].to;
  const manager = subscription.responsible_it_manager_user_id;
  if (/^SMP-/u.test(subscription.subscription_reference_id ?? '')) return; // SAMPLE actions never notify
  await writeNotifications(db, {
    recipientIds: await eligibleRecipientIds(db, { includeAdmins: true, userIds: manager == null ? [] : [manager] }),
    type, title: 'Subscription ' + label,
    message: action === 'expire'
      ? subscription.subscription_name + ' reached its recorded end date on ' + term.endDate + '.'
      : subscription.subscription_name + ' was ' + label + '.',
    sourceModule: 'subscriptions', sourceRecordId: subscription.id,
    dedupeKey: action === 'expire' ? 'subscription_expired:term:' + term.id : type + ':audit:' + auditId,
    target: action === 'expire' ? 'renewals' : 'subscriptions',
    payload: { action: type, ...(term && { termId: String(term.id) }), ...(action === 'expire' && { endDate: term.endDate }),
      ...(impact && { assignedSeats: impact.assignedSeats, pendingReservations: impact.pendingReservations }) },
  });
}

async function recordTransition(db, { subscription, term }, action, input, actor, ipAddress, impact) {
  const status = transitions[action].to;
  const cancellationDate = action === 'cancel' ? input.cancellationDate : subscription.cancelledOn;
  await db('subscriptions').where({ id: subscription.id }).update({
    status, ...(action === 'cancel' && { cancelled_on: cancellationDate }),
  });
  const auditId = await writeAuditEvent(db, {
    actorUserId: actor, module: 'subscriptions', action: eventNames[action], recordId: subscription.id,
    previousValues: { status: subscription.status, cancellationDate: subscription.cancelledOn },
    newValues: { status, cancellationDate, ...(term && { termId: term.id }),
      ...(action === 'expire' && { termEndDate: term.endDate }),
      ...(impact && { assignedSeats: impact.assignedSeats, pendingReservations: impact.pendingReservations }),
      ...(input.approvalRequestId && { approvalRequestId: input.approvalRequestId }),
      ...(input.closedFinancialPeriod && { closedFinancialPeriod: input.closedFinancialPeriod }) },
    remarks: input.reason, ipAddress,
  });
  await notifyLifecycle(db, subscription, term, action, auditId, impact);
  return { ...subscription, status, cancelledOn: cancellationDate };
}

async function validateTransition(db, { subscription, term }, action, input, today, impact, pending) {
  if (!transitions[action].from.includes(subscription.status)) {
    throw conflict('The ' + subscription.status + ' subscription cannot use this action.');
  }
  if (action === 'reactivate' && !usableTerm(term, today)) {
    throw conflict('Reactivation requires a current term within its recorded service dates.');
  }
  if (action === 'expire' && !await expiryEligible(db, term, today)) {
    throw conflict('The current term must end without a completed renewal before expiration.');
  }
  if (action === 'archive' && impact.assignedSeats + impact.pendingReservations > 0) {
    throw conflict('Revoke outstanding allocations and reservations before archiving.', 'SUBSCRIPTION_ALLOCATIONS_OUTSTANDING');
  }
  if (action === 'archive' && await pendingApproval(db, subscription.id)) {
    throw conflict('Resolve the pending approval before archiving this subscription.', 'SUBSCRIPTION_APPROVAL_PENDING');
  }
  if (action !== 'cancel') return null;
  if (input.cancellationDate !== today) throw invalid('Cancellation takes effect immediately. Use the current UTC date.');
  const plan = await cancellationPlan(db, subscription, term, today, pending);
  if (plan.blocker) throw conflict(plan.blocker, 'SUBSCRIPTION_CANCELLATION_BLOCKED');
  return plan;
}

async function applyTransition(db, context, action, input, impact, actor, ipAddress, plan) {
  if (plan?.periods.length) {
    const [period] = plan.periods;
    if (await closeOpenFinancialPeriod(db, period.id, plan.throughDate) !== 1) {
      throw conflict('The financial period changed. Reload the subscription.');
    }
    input = { ...input, closedFinancialPeriod: { id: period.id, effectiveFrom: period.effectiveFrom, effectiveTo: plan.throughDate } };
  }
  return recordTransition(db, context, action, input, actor, ipAddress, impact);
}

function readStatusChange(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !statusChangeActions.includes(body.action)) {
    throw invalid('Choose Suspend, Resume, or Cancel.');
  }
  const { action, reason, effectiveDate } = body;
  if (Object.keys(body).some(key => !['action', 'reason', 'effectiveDate'].includes(key))) {
    throw invalid('Use supported status request fields.');
  }
  if (action !== 'cancel' && Object.hasOwn(body, 'effectiveDate')) {
    throw invalid('A requested date is only supported for cancellation.');
  }
  return { action, input: readTransition(action, action === 'cancel'
    ? { reason, cancellationDate: effectiveDate, confirmed: true } : { reason }) };
}

function statusChangeBlocker(pending) {
  if (pending) return pending.request_type === 'status_change'
    ? 'A status change is already awaiting approval.' : 'Resolve the pending purchase or renewal approval first.';
  return null;
}

async function statusChangeImpact(db, { subscription, term }, plan) {
  const seats = await allocationImpact(db, subscription.id, false);
  const pools = await db('subscription_license_pools').where('subscription_id', subscription.id).count('* as total').first();
  return {
    assignedSeats: seats.assignedSeats, pendingReservations: seats.pendingReservations, licensePools: Number(pools.total),
    renewalDate: term?.renewalDate ?? null,
    financialPeriods: plan?.periods ?? [],
    financialThroughDate: plan?.throughDate ?? null,
  };
}

function reviewedImpactMatches(reviewed, current, action) {
  if (!reviewed || reviewed.licensePools !== current.licensePools || reviewed.assignedSeats !== current.assignedSeats ||
      reviewed.pendingReservations !== current.pendingReservations) return false;
  if (action !== 'cancel') return true;
  const periodValues = period => period && [String(period.id), period.currency, period.monthlyEquivalent,
    period.totalAmount, period.effectiveFrom, period.effectiveTo];
  return reviewed.financialThroughDate === current.financialThroughDate && Array.isArray(reviewed.financialPeriods) &&
    JSON.stringify(reviewed.financialPeriods.map(periodValues)) === JSON.stringify(current.financialPeriods.map(periodValues));
}

async function statusChangeRevision(db, { subscription, term }) {
  const last = await db('audit_logs').where({ module: 'subscriptions', record_id: subscription.id })
    .whereIn('action', Object.values(eventNames)).orderBy('id', 'desc').first('id');
  // The lifecycle audit detects intermediate transitions even when a transaction timestamp is reused.
  return createHash('sha256').update(JSON.stringify([
    subscription.status, subscription.revision, term?.id, term?.revision, last == null ? null : String(last.id),
  ])).digest('hex');
}

async function lockStatusChangeTarget(db, id) {
  const { lockedPools, subscription, term } = await subscriptionAndTerm(db, id, true);
  // Pool setup can finish while we wait for the subscription lock.
  const pools = await db('subscription_license_pools').where('subscription_id', id).select('id').orderBy('id');
  if (lockedPools.length !== pools.length || lockedPools.some((pool, index) => pool.id !== pools[index].id)) {
    throw conflict('The license pools changed. Refresh the subscription and try again.', 'SUBSCRIPTION_LIFECYCLE_CONFLICT');
  }
  return { subscription, term };
}

async function previewStatusChange(db, id) {
  const context = await subscriptionAndTerm(db, id);
  const { subscription, term } = context;
  const today = await currentLicenseDate(db);
  const pending = await pendingApproval(db, id) ?? null;
  const blockedReason = statusChangeBlocker(pending);
  const plan = transitions.cancel.from.includes(subscription.status)
    ? await cancellationPlan(db, subscription, term, today, pending) : null;
  const actions = Object.fromEntries(statusChangeActions.map(action => [
    action, !blockedReason && transitions[action].from.includes(subscription.status) &&
      (action !== 'reactivate' || usableTerm(term, today)) && (action !== 'cancel' || !plan?.blocker),
  ]));
  return {
    status: subscription.status, effectiveDate: today, actions, blockedReason,
    ...(pending?.request_type === 'status_change' && { pendingRequestId: String(pending.id) }),
    impact: { ...await statusChangeImpact(db, context, plan), cancellationBlockedReason: plan?.blocker ?? null },
  };
}

async function prepareStatusChange(db, context, body) {
  const { action, input } = readStatusChange(body);
  const { subscription } = context;
  const blocker = statusChangeBlocker(await pendingApproval(db, subscription.id));
  if (blocker) throw conflict(blocker, 'SUBSCRIPTION_STATUS_CHANGE_BLOCKED');
  const today = await currentLicenseDate(db);
  const plan = await validateTransition(db, context, action, input, today, null, null);
  return {
    action, currentStatus: subscription.status, requestedStatus: transitions[action].to,
    reason: input.reason, effectiveDate: input.cancellationDate ?? null,
    revision: await statusChangeRevision(db, context), impact: await statusChangeImpact(db, context, plan),
  };
}

async function applyApprovedStatusChange(db, context, request, { actorId, ipAddress }) {
  const { subscription } = context;
  const saved = request.snapshot;
  if (!saved || !statusChangeActions.includes(saved.action) || saved.currentStatus !== subscription.status ||
      saved.requestedStatus !== transitions[saved.action].to || saved.revision !== await statusChangeRevision(db, context)) {
    throw conflict('The subscription changed after submission. Reject this request and ask for a new review.', 'SUBSCRIPTION_STATUS_CHANGE_STALE');
  }
  const { action, input } = readStatusChange({
    action: saved.action, reason: saved.reason, ...(saved.action === 'cancel' && { effectiveDate: saved.effectiveDate }),
  });
  const today = await currentLicenseDate(db);
  if (action === 'cancel' && input.cancellationDate !== today) {
    throw conflict('The requested cancellation date has passed. Reject this request and ask for a new review.', 'SUBSCRIPTION_STATUS_CHANGE_STALE');
  }
  const blocker = statusChangeBlocker(await pendingApproval(db, subscription.id, { exceptId: request.id }));
  if (blocker) throw conflict(blocker, 'SUBSCRIPTION_STATUS_CHANGE_BLOCKED');
  const plan = await validateTransition(db, context, action, input, today, null, null);
  const impact = await statusChangeImpact(db, context, plan);
  if (!reviewedImpactMatches(saved.impact, impact, action)) {
    throw conflict('The license or financial impact changed after submission. Reject this request and ask for a new review.',
      'SUBSCRIPTION_STATUS_CHANGE_STALE');
  }
  return applyTransition(db, context, action, { ...input, approvalRequestId: request.id }, impact, actorId, ipAddress, plan);
}

function createSubscriptionLifecycleService(database = getDatabase) {
  async function safe(work, readOnly) {
    try {
      return await database().transaction(work, readOnly ? { readOnly: true } : { isolationLevel: 'read committed' });
    } catch (error) {
      if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
        throw new AuthError(503, 'SUBSCRIPTION_LIFECYCLE_UNAVAILABLE', 'Subscription lifecycle changes are unavailable.');
      }
      if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
        throw conflict('The subscription changed. Refresh its details and try again.', 'SUBSCRIPTION_LIFECYCLE_CONFLICT');
      }
      throw error;
    }
  }

  return {
    async get(rawId, access) {
      const id = readSubscriptionId(rawId);
      return safe(async db => snapshot(db, await subscriptionAndTerm(db, id), await currentLicenseDate(db), access), true);
    },
    async change(rawId, action, body, access, ipAddress) {
      if (!access.manage) throw new AuthError(403, 'FORBIDDEN', 'Only authorized IT Admins can change subscription status.');
      const id = readSubscriptionId(rawId);
      const actor = readSubscriptionId(access.actorId);
      const input = readTransition(action, body);
      return safe(async db => {
        const context = await subscriptionAndTerm(db, id, true);
        const { subscription, term } = context;
        const today = await currentLicenseDate(db);
        if (await pendingApproval(db, subscription.id, pendingStatusChange)) {
          throw conflict('Decide the pending status change before changing this subscription.', 'SUBSCRIPTION_APPROVAL_PENDING');
        }
        const impact = await allocationImpact(db, id, false);
        const plan = await validateTransition(db, context, action, input, today, impact);
        const changed = await applyTransition(db, context, action, input, impact, actor, ipAddress, plan);
        return snapshot(db, { subscription: changed, term }, today, access);
      });
    },
    async expireDue(subscriptionId, termId, asOf) {
      return safe(async db => {
        const context = await subscriptionAndTerm(db, subscriptionId, true);
        const { subscription, term } = context;
        if (term?.id !== termId || !await expiryEligible(db, term, asOf)) return false;
        if (subscription.status === 'expired') {
          await notifyLifecycle(db, subscription, term, 'expire');
          return false;
        }
        if (!transitions.expire.from.includes(subscription.status)) return false;
        await recordTransition(db, context, 'expire', { reason: 'The recorded term end date passed without a completed renewal.' },
          null, null, await allocationImpact(db, subscriptionId, false));
        return true;
      });
    },
  };
}

module.exports = {
  createSubscriptionLifecycleService, lockStatusChangeTarget, previewStatusChange, prepareStatusChange, applyApprovedStatusChange,
};
