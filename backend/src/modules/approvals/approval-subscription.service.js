'use strict';

const { createHash } = require('node:crypto');
const { AuthError } = require('../auth/auth.service.js');
const { draftRevision, readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { requiresImportedPurchaseApproval } = require('../subscriptions/subscription-opening-source.js');
const { prepareOpeningPurchase, postOpeningPurchase, readPurchase } = require('../subscriptions/subscription-purchase.service.js');

function workflowConflict(message) {
  return new AuthError(409, 'SUBSCRIPTION_APPROVAL_CONFLICT', message);
}

function protectedRevision(opening, organization) {
  // Moving Draft to Pending updates the subscription timestamp without amending any submitted field.
  const { status, updatedAt, vendorPortalUrl, ...protectedFields } = opening.subscription;
  const { maximumAllowedUsers, purchaseOrderNumber, ...priorTerm } = opening.term ?? {};
  const term = opening.term == null ? null : {
    ...priorTerm, ...(maximumAllowedUsers != null && { maximumAllowedUsers }),
    ...(purchaseOrderNumber != null && { purchaseOrderNumber }),
  };
  const { departmentId, divisionId, buhId } = organization;
  // Empty new fields keep the fingerprint of requests submitted before the migration.
  return createHash('sha256').update(JSON.stringify([
    { ...protectedFields, ...(vendorPortalUrl != null && { vendorPortalUrl }) },
    term, opening.existingPool ?? null, departmentId, divisionId, buhId,
  ])).digest('hex');
}

async function prepareSubscriptionSubmission(trx, subscriptionId, body, actorUserId) {
  const id = readSubscriptionId(subscriptionId);
  readSubscriptionId(actorUserId);
  const opening = await prepareOpeningPurchase(trx, id, readPurchase(body, false), { forApproval: true });
  const { subscription, catalog, term, type, purchase, organization, contacts, invoice } = opening;
  const { amounts, inputs } = purchase;
  const snapshot = {
    subscriptionName: subscription.subscriptionName, subscriptionReferenceId: subscription.subscriptionReferenceId ?? null,
    vendorId: subscription.vendorId, vendorName: catalog.vendorName, productId: subscription.productId, productName: catalog.productName,
    description: subscription.description ?? null, planName: purchase.planName, licenseTypeId: purchase.licenseTypeId,
    licenseTypeName: type?.name ?? null, purchasedQuantity: purchase.purchasedQuantity, billingCycle: purchase.billingCycle,
    effectiveFrom: purchase.effectiveFrom, startDate: term?.startDate ?? purchase.effectiveFrom,
    billingStartDate: term?.billingStartDate ?? purchase.effectiveFrom, endDate: term?.endDate ?? null,
    renewalDate: purchase.renewalDate, autoRenewal: purchase.billingCycle !== 'one_time' && Boolean(term?.autoRenewal),
    renewalNoticeDays: purchase.billingCycle === 'one_time' ? null : term?.renewalNoticeDays ?? null,
    maximumAllowedUsers: term?.maximumAllowedUsers ?? null, purchaseOrderNumber: term?.purchaseOrderNumber ?? null,
    pricingModel: inputs.pricing_model, unitPrice: amounts.unit_price,
    discountAmount: amounts.discount_amount, taxPercentage: amounts.tax_percentage, taxAmount: amounts.tax_amount,
    totalAmount: amounts.total_amount, monthlyEquivalent: amounts.monthly_equivalent, currency: purchase.currency,
    ...contacts, ...organization,
    ...(invoice && { domainPurchase: true, invoiceId: invoice.id, invoiceNumber: invoice.number,
      invoiceDate: invoice.date, invoiceDocumentId: String(invoice.documentId), invoiceEvidence: invoice }),
    purchase, revision: protectedRevision(opening, organization),
  };
  return { snapshot, requestedAmount: amounts.total_amount, currency: purchase.currency,
    importedPurchase: requiresImportedPurchaseApproval(subscription) };
}

function subscriptionTarget(request) {
  if (request.renewalId != null) throw new TypeError('Use the renewal approval workflow for a renewal.');
  return readSubscriptionId(request.subscriptionId);
}

async function transitionSubscription(trx, request, from, to) {
  const id = subscriptionTarget(request);
  const changed = await trx('subscriptions').where({ id, status: from }).update({ status: to });
  if (changed !== 1) throw workflowConflict('The subscription is no longer in the expected state for this request.');
}

async function reviewSubmittedPurchase(trx, request) {
  const id = subscriptionTarget(request);
  const { snapshot } = request;
  const expectedStatus = request.id == null ? 'draft' : 'pending_approval';
  if (!snapshot?.purchase?.amounts || !snapshot.purchase.inputs || typeof snapshot.revision !== 'string') {
    throw workflowConflict('The submitted purchase evidence is unavailable.');
  }
  const approvedInvoice = snapshot.invoiceEvidence;
  const opening = await prepareOpeningPurchase(trx, id, snapshot.purchase, { forApproval: true, expectedStatus, approvedInvoice });
  if (request.id == null && requiresImportedPurchaseApproval(opening.subscription)) {
    throw workflowConflict('An imported purchase requires a separate approval decision before it can be posted.');
  }
  if (snapshot.revision !== protectedRevision(opening, opening.organization) ||
      request.requestedAmount !== opening.purchase.amounts.total_amount || request.currency !== opening.purchase.currency) {
    throw workflowConflict('The purchase changed since submission. Return the request to the submitter for a new review.');
  }
  if (opening.isDomain) {
    const fields = ['id', 'number', 'date', 'currency', 'amount', 'documentId', 'sha256'];
    if (!approvedInvoice || fields.some(field => String(approvedInvoice[field]) !== String(opening.invoice[field]))) {
      throw workflowConflict('The domain invoice evidence differs from the submission. Review and resubmit the purchase.');
    }
  }
  return opening;
}

async function activateSubmittedSubscription(trx, request, actorUserId) {
  const opening = await reviewSubmittedPurchase(trx, request);
  if (opening.isDomain) {
    // The approval decision is recorded independently of Domain activation.
    if (request.id == null) throw workflowConflict('Use Verify & Activate for a domain purchase that does not require approval.');
    return { subscriptionId: request.subscriptionId, status: 'pending_approval' };
  }
  return postOpeningPurchase(trx, request.subscriptionId, opening, readSubscriptionId(actorUserId));
}

async function prepareApprovedDomainPurchase(trx, id, revision) {
  const subscription = await trx('subscriptions').where({ id }).first('status').forUpdate();
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  if (subscription.status !== 'pending_approval') {
    throw workflowConflict('Only a domain with a recorded approval can be activated from Pending Approval.');
  }
  const saved = await trx('approval_requests').where({ request_type: 'subscription', subscription_id: id })
    .orderBy('id', 'desc').first().forUpdate();
  if (saved?.status !== 'approved' || saved.decision_actor_user_id == null ||
    String(saved.decision_actor_user_id) === String(saved.requester_user_id)) {
    throw workflowConflict('Wait for an authorized approval decision before activating this domain.');
  }
  let snapshot = saved.snapshot;
  if (typeof snapshot === 'string') {
    try {
      snapshot = JSON.parse(snapshot);
    } catch {
      throw workflowConflict('The approved request does not contain readable domain invoice evidence.');
    }
  }
  if (snapshot?.domainPurchase !== true) {
    throw workflowConflict('The approved request does not contain verified domain invoice evidence.');
  }
  const approvalRequestId = String(saved.id);
  const opening = await reviewSubmittedPurchase(trx, {
    id: approvalRequestId, subscriptionId: id, snapshot, requestedAmount: saved.requested_amount, currency: saved.currency,
  });
  if (!opening.isDomain || revision !== draftRevision({ ...opening.subscription, billingCycle: opening.term.billing_cycle })) {
    throw workflowConflict('The domain changed. Reload and review it again.');
  }
  return { opening, approvalRequestId };
}

module.exports = {
  prepareSubscriptionSubmission,
  activateSubmittedSubscription,
  prepareApprovedDomainPurchase,
  markSubscriptionPending: (trx, request) => transitionSubscription(trx, request, 'draft', 'pending_approval'),
  returnSubmittedSubscription: (trx, request) => transitionSubscription(trx, request, 'pending_approval', 'draft'),
};
