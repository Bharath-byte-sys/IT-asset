'use strict';

const { readPreviousRenewals, renewableSubscription } = require('./renewal.repository.js');
const { configuredBuhNameSql, preferBuhNameSql } = require('../organization/buh-name.js');

async function findRenewalApproval(db, row) {
  if (row.renewalId == null) return null;
  return await db('approval_requests')
    .where({
      request_type: 'renewal', subscription_id: row.subscriptionId,
      subscription_term_id: row.termId, renewal_id: row.renewalId,
    })
    .orderBy('id', 'desc')
    .first('id', 'status', 'requester_user_id as requesterId',
      'decision_actor_user_id as decisionActorId', 'decision_at as decisionAt') ?? null;
}

function renewalApprovalReference(id) {
  return 'approval-request:' + id;
}

function hideRenewalDecision(row) {
  return { ...row, approvalReference: null, decisionReason: null, ...(row.cancellationReason && { cancellationReason: null }) };
}

// Cancelling an approved renewal keeps the original decision, so its own reason and time come from the audit event.
async function readRenewalCancellation(db, { renewalId, renewalStatus }) {
  if (renewalId == null || renewalStatus !== 'cancelled') return {};
  const event = await db('audit_logs').where({ module: 'renewals', action: 'renewal_cancelled', record_id: renewalId })
    .whereRaw("JSON_UNQUOTE(JSON_EXTRACT(previous_values, '$.status')) = 'renewal_approved'").orderBy('id', 'desc')
    .first('remarks as cancellationReason', db.raw("DATE_FORMAT(occurred_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS cancelledAt"));
  return event ?? {};
}

function renewalApprovalView(row, request, principal) {
  const pending = request?.status === 'pending';
  const canReview = row.canReview && !pending;
  const canViewRequest = principal?.role !== 'it_manager' || Number(principal.id) === Number(request?.requesterId);
  const linkedApproval = request?.status === 'approved' && row.approvalReference === renewalApprovalReference(request.id);
  return {
    ...(request && !canViewRequest ? hideRenewalDecision(row) : row),
    canReview, canCancel: row.canCancel && !pending && principal?.role !== 'it_manager',
    approvalRequestId: canViewRequest ? request?.id ?? null : null, approvalRequestStatus: request?.status ?? null,
    canSubmit: canReview && Number(row.workflowVersion) === 1 && row.renewalStatus === 'review_required'
      && row.previousFinancialPeriodId != null,
    canComplete: row.current && !row.isDemo && renewableSubscription(row.subscriptionStatus)
      && row.renewalStatus === 'renewal_approved'
      && Number(row.workflowVersion) === 1 && request?.decisionActorId != null && request.decisionAt != null
      && Number(request.decisionActorId) === Number(row.decidedBy) && linkedApproval,
  };
}

async function previousRenewalView(db, row, principal) {
  const renewals = [];
  for (const { requesterId, ...previous } of await readPreviousRenewals(db, row)) {
    const visible = previous.approvalRequestId == null || principal?.role !== 'it_manager'
      || Number(principal.id) === Number(requesterId);
    const cancellation = await readRenewalCancellation(db, previous);
    renewals.push({ ...previous, ...cancellation, ...(cancellation.cancellationReason && !visible && { cancellationReason: null }),
      approvalRequestId: visible && previous.approvalRequestId != null ? String(previous.approvalRequestId) : null,
      decisionReason: visible ? previous.decisionReason : null });
  }
  return renewals;
}

async function buildRenewalApprovalSnapshot(db, row) {
  const [replaced] = await readPreviousRenewals(db, row);
  const details = await db('subscriptions as s').where('s.id', row.subscriptionId)
    .innerJoin('subscription_terms as term', join => {
      join.on('term.subscription_id', '=', 's.id').andOn('term.id', '=', db.raw('?', [row.termId]));
    })
    .leftJoin('employees as owner', 'owner.id', 's.owner_employee_id')
    .leftJoin('users as manager', 'manager.id', 's.responsible_it_manager_user_id')
    .leftJoin('employees as manager_employee', 'manager_employee.id', 'manager.employee_id')
    .leftJoin('departments as d', 'd.id', 's.department_id')
    .leftJoin('divisions as v', 'v.id', 's.division_id')
    .leftJoin('buh_master as b', 'b.id', 's.buh_id')
    .leftJoin('employees as code_owner', 'code_owner.employee_code', 'b.buh_code')
    .leftJoin('employees as head', 'head.id', 'b.head_employee_id')
    .leftJoin('subscription_financial_history as financial', join => {
      join.on('financial.id', '=', db.raw('?', [row.previousFinancialPeriodId]));
    })
    .first('owner.full_name as ownerName', 's.owner_employee_id as ownerId',
      'manager_employee.full_name as responsibleManagerName', 's.responsible_it_manager_user_id as responsibleManagerId',
      db.raw("DATE_FORMAT(term.billing_start_date, '%Y-%m-%d') AS billingStartDate"),
      'd.department_name as departmentName', 'v.division_name as divisionName',
      db.raw(preferBuhNameSql('b.id', "CASE WHEN code_owner.id IS NULL THEN b.buh_code " +
        "WHEN LOCATE(b.buh_code, head.full_name) = 0 THEN head.full_name ELSE CONCAT('BUH ', b.id) END") + ' AS buhName'),
      'financial.unit_price as unitPrice', 'financial.discount_amount as discountAmount',
      'financial.pricing_model as pricingModel', 'financial.tax_percentage as taxPercentage',
      'financial.tax_amount as taxAmount', 'financial.monthly_equivalent as monthlyEquivalent');
  return {
    ...details,
    subscriptionId: row.subscriptionId, subscriptionName: row.subscriptionName,
    vendorId: row.vendorId, vendorName: row.vendorName, productId: row.productId, productName: row.productName,
    renewalId: row.renewalId, termId: row.termId, revision: row.revision, planName: row.planName,
    buhId: row.buhId, divisionId: row.divisionId, departmentId: row.departmentId,
    purchasedQuantity: row.purchasedSeats, startDate: row.startDate, endDate: row.endDate,
    billingCycle: row.billingCycle, renewalDate: row.renewalDate,
    totalAmount: row.previousCost, currency: row.currency, reviewedBy: row.reviewedBy, reviewRemarks: row.remarks,
    expectedRenewalCost: row.expectedRenewalCost, renewalCurrency: row.renewalCurrency, expectedSeats: row.expectedSeats,
    ...(row.isDomain && { domainRenewal: true }),
    // Link a replacement to the finalized request it follows.
    ...(replaced && { previousRenewalId: replaced.renewalId,
      previousApprovalRequestId: replaced.approvalRequestId == null ? null : String(replaced.approvalRequestId) }),
  };
}

module.exports = { buildRenewalApprovalSnapshot, findRenewalApproval, hideRenewalDecision, previousRenewalView, readRenewalCancellation, renewalApprovalReference,
  renewalApprovalView };
