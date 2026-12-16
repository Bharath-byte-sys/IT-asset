'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { readMoney } = require('../finance/cost-calculation.service.js');
const { writeNotifications } = require('../notifications/notification.repository.js');
const {
  policyKey, requestBy, eligibleUser, eligibleAdmins, readPolicy, readRequests, readRequestDetail,
  readSubscriptionHistory, readNotifications, isDemoRequest, statusChangeSupported,
  readStatusChangeSubject, assertNoPendingStatusChange,
} = require('./approvals.repository.js');
const {
  lockStatusChangeTarget, previewStatusChange, prepareStatusChange, applyApprovedStatusChange,
} = require('../subscription-lifecycle/subscription-lifecycle.service.js');
const {
  outcomes, readApprovalId, readUserId, readApprovalQuery, readPolicyInput, readDecision, approvalAmount, approvalCurrency,
} = require('./approvals.validation.js');

function forbidden() {
  return new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
}

function missing() {
  return new AuthError(404, 'APPROVAL_NOT_FOUND', 'The approval request was not found.');
}

function conflict(code, message) {
  return new AuthError(409, code, message);
}

function readActor(actor) {
  if (!['admin', 'it_manager'].includes(actor?.role)) throw forbidden();
  return { id: readUserId(actor.id, 'Operator'), role: actor.role };
}

async function requireGrant(db, actor, permission) {
  if (!await eligibleUser(db, actor.id, actor.role, permission, true)) throw forbidden();
}

const subscriptionSubmissionGrants = Object.freeze({
  admin: Object.freeze(['dashboard.admin.view', 'settings.manage', 'licenses.view', 'requests.monitor']),
  it_manager: Object.freeze(['requests.submit', 'subscriptions.update']),
});

const amendmentGrants = Object.freeze({
  admin: subscriptionSubmissionGrants.admin,
  it_manager: Object.freeze(['subscriptions.view', 'licenses.view', ...subscriptionSubmissionGrants.it_manager]),
});
const statusChangeSubmissionGrants = Object.freeze(['subscriptions.view', ...subscriptionSubmissionGrants.it_manager]);

async function requireStatusChangeAccess(db, actor, lock = false) {
  if (actor.role !== 'it_manager') throw forbidden();
  for (const permission of statusChangeSubmissionGrants) {
    if (!await eligibleUser(db, actor.id, actor.role, permission, lock)) throw forbidden();
  }
  if (!await statusChangeSupported(db)) {
    throw new AuthError(503, 'STATUS_CHANGE_SCHEMA_UNAVAILABLE', 'Subscription status requests are unavailable on this database.');
  }
}

async function requirePurchasePolicy(db, { requireEligibleApprover = false } = {}) {
  const policy = await readPolicy(db, true);
  if (!policy) throw conflict('APPROVAL_POLICY_UNCONFIGURED', 'An IT Admin must configure purchase approval before a purchase can be submitted or activated.');
  if (requireEligibleApprover && policy.mode !== 'disabled' &&
      !(await eligibleAdmins(db, { configured: true, lock: true })).length) {
    throw conflict('APPROVAL_AUTHORITY_UNCONFIGURED', 'An eligible IT Admin must be configured to review purchases.');
  }
  return policy;
}

function requiresApproval(policy, amount, currency, { importedPurchase = false } = {}) {
  if (importedPurchase) {
    if (policy.mode === 'disabled') {
      throw conflict('APPROVAL_POLICY_UNCONFIGURED', 'Enable purchase approval before submitting an imported purchase.');
    }
    return true;
  }
  if (policy.mode !== 'threshold') return policy.mode === 'always_required';
  if (currency !== policy.currency) {
    throw conflict('APPROVAL_CURRENCY_MISMATCH', 'The contract currency differs from the approved threshold currency. Ask the configuration owner to review the policy.');
  }
  return readMoney(amount) > readMoney(policy.thresholdAmount);
}

async function canDecideApproval(db, actorUserId, { lock = false } = {}) {
  if (!await readPolicy(db, lock)) return false;
  const candidates = await eligibleAdmins(db, { configured: true, lock });
  return candidates.some(candidate => Number(candidate.id) === Number(actorUserId));
}

async function canDecideFor(db, actor, options) {
  return actor.role === 'admin' && canDecideApproval(db, actor.id, options);
}

async function utcNow(db) {
  const row = await db.select(db.raw("DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%d %H:%i:%s.%f') AS value")).first();
  return row.value;
}

function writeAudit(db, {
  actorId, moduleName, action, recordId, previous, next, timestamp, remarks = null, ipAddress, historyId = null,
}) {
  return writeAuditEvent(db, {
    actorUserId: actorId, module: moduleName, action, recordId,
    previousValues: previous, newValues: next, occurredAt: timestamp,
    remarks, ipAddress, approvalHistoryId: historyId,
  });
}

function notificationMessage(event, name) {
  if (event === 'submitted' || event === 'resubmitted') return name + ' is ready for approval.';
  return name + ' was ' + event + '.';
}

function notificationTitle(event) {
  if (event === 'submitted' || event === 'resubmitted') return 'Approval requested';
  return 'Request ' + event;
}

async function appendEvent(db, request, {
  actorId, action, previousStatus, newStatus, timestamp, remarks = null, recipients, ipAddress,
}) {
  const [historyId] = await db('approval_history').insert({
    approval_request_id: request.id, actor_user_id: actorId, action, previous_status: previousStatus,
    new_status: newStatus, occurred_at: timestamp, remarks,
  });
  await writeAudit(db, {
    actorId, moduleName: 'approvals', action: 'request_' + action, recordId: request.id,
    previous: previousStatus == null ? null : { status: previousStatus }, next: {
      status: newStatus, requestType: request.requestType, subscriptionId: request.subscriptionId, renewalId: request.renewalId,
      ...(request.requestType === 'status_change' && { currentStatus: request.snapshot.currentStatus,
        requestedStatus: request.snapshot.requestedStatus, effectiveDate: request.snapshot.effectiveDate }),
    },
    timestamp, remarks, ipAddress, historyId,
  });
  // SAMPLE (SMP-) requests keep their history and audit rows but never notify anyone.
  const subscription = request.subscriptionId == null ? null
    : await db('subscriptions').where('id', request.subscriptionId).first('subscription_reference_id as reference');
  const sample = /^SMP-/u.test(subscription?.reference ?? '');
  if (recipients.length && !sample) {
    await writeNotifications(db, {
      recipientIds: recipients,
      type: action === 'submitted' || action === 'resubmitted' ? 'approval_requested' : action,
      title: notificationTitle(action), message: notificationMessage(action, request.snapshot.subscriptionName),
      sourceModule: 'approvals', sourceRecordId: request.id, dedupeKey: 'approval:' + historyId,
      target: 'approvals', createdAt: timestamp, approvalHistoryId: historyId,
      // Keep the legacy approval-only inbox readable while the central inbox
      // uses the structured title/message columns.
      payload: { requestId: String(request.id), action,
        message: notificationMessage(action, request.snapshot.subscriptionName), remarks },
    });
  }
}

async function insertPending(db, request, policy, ipAddress) {
  const approvers = await eligibleAdmins(db, { configured: true, excludeId: request.requesterId, lock: true });
  if (!approvers.length) {
    throw conflict('APPROVAL_AUTHORITY_UNCONFIGURED', 'No other eligible IT Admin is configured to decide this approval.');
  }
  const target = request.requestType === 'renewal' ? { renewal_id: request.renewalId } : { subscription_id: request.subscriptionId };
  const previous = await db('approval_requests').where({ request_type: request.requestType, ...target }).first('id', 'status').forShare();
  if (previous && await db('approval_requests').where({
    request_type: request.requestType, ...target, status: 'pending',
  }).first('id').forShare()) throw conflict('APPROVAL_ALREADY_PENDING', 'An approval is already pending for this item.');
  const timestamp = await utcNow(db);
  const [id] = await db('approval_requests').insert({
    request_type: request.requestType, subscription_id: request.subscriptionId,
    renewal_id: request.renewalId, subscription_term_id: request.termId, requester_user_id: request.requesterId,
    submitted_at: timestamp, status: 'pending', requested_amount: request.requestedAmount, currency: request.currency,
    policy_revision: policy.revision, snapshot: JSON.stringify(request.snapshot),
  });
  const pending = { ...request, id: String(id), status: 'pending' };
  await appendEvent(db, pending, {
    actorId: request.requesterId, action: previous ? 'resubmitted' : 'submitted',
    previousStatus: null, newStatus: 'pending', timestamp, recipients: approvers.map(row => row.id), ipAddress,
    ...(request.requestType === 'status_change' && { remarks: request.snapshot.reason }),
  });
  return pending;
}

async function submitRenewalApproval(db, prepared, actorUserId, { ipAddress } = {}) {
  const requesterId = readUserId(actorUserId, 'Operator');
  const canReview = await eligibleUser(db, requesterId, 'admin', 'settings.manage', true) ||
    (await eligibleUser(db, requesterId, 'it_manager', 'requests.submit', true) &&
      await eligibleUser(db, requesterId, 'it_manager', 'subscriptions.update', true));
  if (!canReview) throw forbidden();
  await assertNoPendingStatusChange(db, prepared.subscriptionId);
  const policy = await requirePurchasePolicy(db);
  const request = await insertPending(db, {
    requestType: 'renewal', subscriptionId: readUserId(prepared.subscriptionId, 'Subscription ID'),
    renewalId: readUserId(prepared.renewalId, 'Renewal ID'), termId: readUserId(prepared.termId, 'Term ID'),
    requesterId, snapshot: prepared.snapshot, requestedAmount: approvalAmount(String(prepared.requestedAmount)),
    currency: approvalCurrency(prepared.currency),
  }, policy, ipAddress);
  return { id: request.id, status: request.status };
}

async function withDataErrors(work) {
  try {
    return await work();
  } catch (error) {
    if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
      throw conflict('APPROVAL_WRITE_CONFLICT', 'Another change was in progress. Refresh the request and try again.');
    }
    if (error.code === 'ER_DUP_ENTRY' && /uq_approval_pending_target/u.test(error.sqlMessage ?? '')) {
      throw conflict('APPROVAL_ALREADY_PENDING', 'An approval is already pending for this item.');
    }
    if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
      throw new AuthError(503, 'APPROVAL_SCHEMA_UNAVAILABLE', 'Approval records are unavailable.');
    }
    throw error;
  }
}

function createApprovalsService({ database = getDatabase } = {}) {
  const transaction = (work, options) => withDataErrors(() => database().transaction(work, options));
  const read = work => withDataErrors(() => database().transaction(work, { readOnly: true }));

  async function applyDecision(db, actor, request, action, body, ipAddress, lifecycleContext) {
    const outcome = outcomes[action];
    if (!Object.hasOwn(outcomes, action)) throw missing();
    await requireGrant(db, actor, actor.role === 'admin' ? 'requests.monitor' : 'requests.submit');
    if (outcome === 'withdrawn') {
      if (request.requesterId !== actor.id) throw forbidden();
    } else {
      if (request.requesterId === actor.id) throw new AuthError(403, 'APPROVAL_SELF_DECISION', 'The submitter cannot decide their own request.');
      if (!await canDecideFor(db, actor, { lock: true })) throw forbidden();
    }
    if (request.status !== 'pending') throw conflict('APPROVAL_ALREADY_FINALIZED', 'This request is no longer pending.');
    if (await isDemoRequest(db, request.id)) {
      throw conflict('DEMO_APPROVAL_READ_ONLY', 'Demo approval history is read-only.');
    }
    const statusChange = request.requestType === 'status_change';
    if (statusChange && outcome === 'returned') {
      throw conflict('STATUS_CHANGE_DECISION_UNSUPPORTED', 'Approve or reject this status request.');
    }
    const remarks = readDecision(body, outcome, { requireRemarks: statusChange && outcome === 'approved' });

    if (statusChange) {
      if (outcome === 'approved') await applyApprovedStatusChange(db, lifecycleContext, request, { actorId: actor.id, ipAddress });
    } else if (request.requestType === 'subscription' && request.snapshot.amendment === true) {
      if (outcome === 'approved') {
        const { applyAmendment } = require('../subscriptions/subscription-amendment.js');
        await applyAmendment(db, request, actor.id, ipAddress);
      }
    } else if (request.requestType === 'renewal') {
      const { applyRenewalDecision } = require('../renewals/renewal.service.js');
      await applyRenewalDecision(db, { request, outcome, actorUserId: actor.id, remarks });
    } else {
      const { activateSubmittedSubscription, returnSubmittedSubscription } = require('./approval-subscription.service.js');
      if (outcome === 'approved') await activateSubmittedSubscription(db, request, actor.id);
      else await returnSubmittedSubscription(db, request);
    }
    const timestamp = await utcNow(db);
    const updated = await db('approval_requests').where({ id: request.id, status: 'pending' }).update({
      status: outcome, decision_actor_user_id: actor.id, decision_at: timestamp, remarks,
    });
    if (updated !== 1) throw conflict('APPROVAL_ALREADY_FINALIZED', 'This request is no longer pending.');
    const recipients = [request.requesterId];
    if (outcome === 'withdrawn') {
      const approvers = await eligibleAdmins(db, { configured: true, excludeId: actor.id });
      recipients.push(...approvers.map(row => row.id));
    }
    await appendEvent(db, request, {
      actorId: actor.id, action: outcome, previousStatus: 'pending', newStatus: outcome, timestamp, remarks,
      recipients, ipAddress,
    });
    return { item: await readRequestDetail(db, actor, request.id, false) };
  }

  async function readSettings(db) {
    const [policy, approvers, candidates] = await Promise.all([
      readPolicy(db), eligibleAdmins(db, { configured: true }), eligibleAdmins(db),
    ]);
    return { policy, approvers, candidates, canConfigure: true };
  }

  return {
    list(principal, query, { canConfigure = false } = {}) {
      const actor = readActor(principal);
      const filters = readApprovalQuery(query);
      return read(async db => {
        const [policy, authorized, statusChange] = await Promise.all([readPolicy(db), canDecideFor(db, actor), statusChangeSupported(db)]);
        return { ...(await readRequests(db, actor, filters, authorized)), actions: { configure: canConfigure, statusChange },
          policyConfigured: policy !== null };
      });
    },

    detail(principal, requestId) {
      const actor = readActor(principal);
      const id = readApprovalId(requestId);
      return read(async db => {
        const item = await readRequestDetail(db, actor, id, await canDecideFor(db, actor));
        if (!item) throw missing();
        return { item };
      });
    },

    subscriptionHistory(principal, subscriptionId) {
      const actor = readActor(principal);
      const id = readUserId(subscriptionId, 'Subscription ID');
      return read(async db => ({ items: await readSubscriptionHistory(db, actor, id, await canDecideFor(db, actor)) }));
    },

    statusChangeOptions(principal, subscriptionId) {
      const actor = readActor(principal);
      const id = readUserId(subscriptionId, 'Subscription ID');
      return read(async db => {
        await requireStatusChangeAccess(db, actor);
        const options = await previewStatusChange(db, id);
        const subject = await readStatusChangeSubject(db, id);
        let blockedReason = options.blockedReason;
        if (Number(subject?.isDemo)) blockedReason = 'Demo subscription history is read-only.';
        else if (!blockedReason && Object.values(options.actions).some(Boolean)) {
          const policy = await readPolicy(db);
          if (!policy || !(await eligibleAdmins(db, { configured: true, excludeId: actor.id })).length) {
            blockedReason = 'An eligible IT Admin must be configured before a status request can be submitted.';
          }
        }
        const { pendingRequestId, ...publicOptions } = options;
        const pending = pendingRequestId == null ? null : await requestBy(db, { id: pendingRequestId, requester_user_id: actor.id });
        return { ...publicOptions, blockedReason,
          actions: blockedReason ? { suspend: false, reactivate: false, cancel: false } : options.actions,
          ...(pending && { pendingRequestId: pending.id }) };
      });
    },

    submitStatusChange(principal, subscriptionId, body, { ipAddress } = {}) {
      const actor = readActor(principal);
      const id = readUserId(subscriptionId, 'Subscription ID');
      return transaction(async db => {
        await requireStatusChangeAccess(db, actor, true);
        const context = await lockStatusChangeTarget(db, id);
        const { isDemo, ...subject } = await readStatusChangeSubject(db, id);
        if (Number(isDemo)) throw conflict('DEMO_APPROVAL_READ_ONLY', 'Demo subscription history is read-only.');
        const snapshot = { ...subject, ...await prepareStatusChange(db, context, body) };
        const policy = await readPolicy(db, true);
        if (!policy) throw conflict('APPROVAL_POLICY_UNCONFIGURED', 'An IT Admin must configure approval before a status request can be submitted.');
        const pending = await insertPending(db, {
          requestType: 'status_change', subscriptionId: id, renewalId: null, termId: null, requesterId: actor.id,
          requestedAmount: null, currency: null, snapshot,
        }, policy, ipAddress);
        return { item: await readRequestDetail(db, actor, pending.id, false), subscriptionStatus: snapshot.currentStatus };
      }, { isolationLevel: 'read committed' });
    },

    submitSubscription(principal, subscriptionId, body, { ipAddress } = {}) {
      const actor = readActor(principal);
      const id = readUserId(subscriptionId, 'Subscription ID');
      return transaction(async db => {
        for (const permission of subscriptionSubmissionGrants[actor.role]) {
          await requireGrant(db, actor, permission);
        }
        const { prepareSubscriptionSubmission, markSubscriptionPending, activateSubmittedSubscription } = require('./approval-subscription.service.js');
        const { importedPurchase, ...prepared } = await prepareSubscriptionSubmission(db, id, body, actor.id);
        const policy = await requirePurchasePolicy(db, { requireEligibleApprover: true });
        const request = { id: null, requestType: 'subscription', subscriptionId: id, renewalId: null, termId: null,
          requesterId: actor.id, ...prepared };
        if (!requiresApproval(policy, request.requestedAmount, request.currency, { importedPurchase })) {
          if (request.snapshot.domainPurchase) {
            throw conflict('DOMAIN_ACTIVATION_REQUIRED', 'Use Verify & Activate for a domain purchase that does not require approval.');
          }
          await activateSubmittedSubscription(db, request, actor.id);
          await writeAudit(db, {
            actorId: actor.id, moduleName: 'subscriptions', action: 'activated_by_approval_policy', recordId: id,
            previous: { status: 'draft' }, next: { status: 'active', policyRevision: policy.revision, mode: policy.mode },
            timestamp: await utcNow(db), ipAddress,
          });
          return { item: null, subscriptionStatus: 'active' };
        }
        const pending = await insertPending(db, request, policy, ipAddress);
        await markSubscriptionPending(db, pending);
        return { item: await readRequestDetail(db, actor, pending.id, false), subscriptionStatus: 'pending_approval' };
      });
    },

    amendmentOptions(principal, subscriptionId) {
      const actor = readActor(principal);
      const id = readUserId(subscriptionId, 'Subscription ID');
      return read(async db => {
        for (const permission of amendmentGrants[actor.role]) await requireGrant(db, actor, permission);
        const { readAmendment } = require('../subscriptions/subscription-amendment.js');
        const options = await readAmendment(db, id);
        if (!options.available) return options;
        if (await db('approval_requests').where({ subscription_id: id, status: 'pending' }).first('id')) {
          return { ...options, available: false, blocker: 'Resolve the pending approval before requesting a contract amendment.' };
        }
        if (!await readPolicy(db) || !(await eligibleAdmins(db, { configured: true, excludeId: actor.id })).length) {
          return { ...options, available: false, blocker: 'An eligible IT Admin must be configured to review this contract amendment.' };
        }
        return options;
      });
    },

    submitAmendment(principal, subscriptionId, body, { ipAddress } = {}) {
      const actor = readActor(principal);
      const id = readUserId(subscriptionId, 'Subscription ID');
      return transaction(async db => {
        for (const permission of amendmentGrants[actor.role]) await requireGrant(db, actor, permission);
        const { lockAmendmentTarget, prepareAmendment } = require('../subscriptions/subscription-amendment.js');
        await lockAmendmentTarget(db, id);
        const prepared = await prepareAmendment(db, id, body);
        const policy = await requirePurchasePolicy(db);
        const pending = await insertPending(db, { requestType: 'subscription', subscriptionId: id,
          renewalId: null, termId: null, requesterId: actor.id, ...prepared }, policy, ipAddress);
        return { item: await readRequestDetail(db, actor, pending.id, false) };
      }, { isolationLevel: 'read committed' });
    },

    decide(principal, requestId, action, body, { ipAddress } = {}) {
      const actor = readActor(principal);
      const id = readApprovalId(requestId);
      if (actor.role === 'it_manager' && action !== 'withdraw') throw forbidden();
      return transaction(async db => {
        const criteria = { id, ...(actor.role === 'it_manager' && { requester_user_id: actor.id }) };
        const initial = await requestBy(db, criteria);
        if (!initial) throw missing();
        let lifecycleContext;
        if (initial.requestType === 'status_change' && action === 'approve') {
          lifecycleContext = await lockStatusChangeTarget(db, initial.subscriptionId);
        } else if (initial.requestType === 'subscription' && initial.snapshot.amendment === true && action === 'approve') {
          const { lockAmendmentTarget } = require('../subscriptions/subscription-amendment.js');
          await lockAmendmentTarget(db, initial.subscriptionId);
        } else {
          await db('subscriptions').where('id', initial.subscriptionId).first('id').forUpdate();
        }
        const request = await requestBy(db, criteria, true);
        if (!request) throw missing();
        return applyDecision(db, actor, request, action, body, ipAddress, lifecycleContext);
      }, { isolationLevel: 'read committed' });
    },

    withdrawSubscription(principal, subscriptionId, body, { ipAddress } = {}) {
      const actor = readActor(principal);
      const id = readUserId(subscriptionId, 'Subscription ID');
      return transaction(async db => {
        await db('subscriptions').where('id', id).first('id').forUpdate();
        const request = await requestBy(db, {
          subscription_id: id, request_type: 'subscription', status: 'pending', requester_user_id: actor.id,
        }, true);
        if (!request) throw missing();
        return applyDecision(db, actor, request, 'withdraw', body, ipAddress);
      });
    },

    settings(principal) {
      if (readActor(principal).role !== 'admin') throw forbidden();
      return read(readSettings);
    },

    saveSettings(principal, body, { ipAddress } = {}) {
      const actor = readActor(principal);
      if (actor.role !== 'admin') throw forbidden();
      const { policy, approverUserIds, expectedRevision } = readPolicyInput(body);
      return transaction(async db => {
        const previous = await readPolicy(db, true);
        await requireGrant(db, actor, 'settings.manage');
        if ((previous?.revision ?? null) !== expectedRevision) {
          throw conflict('APPROVAL_POLICY_CHANGED', 'The approval policy changed. Reload before saving.');
        }
        const candidates = await eligibleAdmins(db, { lock: true });
        if (!approverUserIds.every(id => candidates.some(row => row.id === id))) {
          throw conflict('APPROVER_NOT_ELIGIBLE', 'Choose active IT Admins with permanent sign-in and the monitoring grant.');
        }
        const currentIds = (await db('approval_decision_makers').orderBy('user_id').select('user_id').forUpdate()).map(row => row.user_id);
        const pending = db('approval_requests').where('status', 'pending');
        if (approverUserIds.length === 1) pending.where('requester_user_id', approverUserIds[0]);
        if ((!approverUserIds.length && policy.mode !== 'disabled') ||
            (approverUserIds.length < 2 && await pending.first('id'))) {
          throw conflict('APPROVAL_AUTHORITY_REQUIRED', 'Configure an eligible IT Admin other than each pending requester.');
        }
        const timestamp = await utcNow(db);
        const revision = (previous?.revision ?? 0) + 1;
        const values = { setting_value: JSON.stringify(policy), revision, updated_by: actor.id, updated_at: timestamp };
        if (previous) await db('app_settings').where('setting_key', policyKey).update(values);
        else await db('app_settings').insert({ setting_key: policyKey, ...values });
        const removed = currentIds.filter(id => !approverUserIds.includes(id));
        const added = approverUserIds.filter(id => !currentIds.includes(id));
        if (removed.length) await db('approval_decision_makers').whereIn('user_id', removed).del();
        if (added.length) await db('approval_decision_makers').insert(added.map(id => ({
          user_id: id, configured_by: actor.id, configured_at: timestamp,
        })));
        await writeAudit(db, {
          actorId: actor.id, moduleName: 'approvals', action: 'approval_policy_configured', recordId: null,
          previous: previous && { ...previous, approverUserIds: currentIds },
          next: { ...policy, revision, approverUserIds }, timestamp, ipAddress,
        });
        return readSettings(db);
      });
    },

    notifications(principal) {
      const actor = readActor(principal);
      return read(db => readNotifications(db, actor.id));
    },

    markNotificationRead(principal, notificationId) {
      const actor = readActor(principal);
      const id = readApprovalId(notificationId, 'Notification ID');
      return transaction(async db => {
        const scoped = db('notification_logs').where({ id, recipient_user_id: actor.id }).whereNotNull('approval_history_id');
        const notification = await scoped.clone().first('id', 'read_at').forUpdate();
        if (!notification) throw missing();
        if (notification.read_at == null) await scoped.update({ read_at: await utcNow(db) });
        return { read: true };
      });
    },
  };
}

module.exports = { statusChangeSubmissionGrants, amendmentGrants,
  createApprovalsService, submitRenewalApproval, canDecideApproval, requirePurchasePolicy, requiresApproval, subscriptionSubmissionGrants,
};
