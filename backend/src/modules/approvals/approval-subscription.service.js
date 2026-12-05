'use strict';

const { createHash } = require('node:crypto');
const { AuthError } = require('../auth/auth.service.js');
const { readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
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
  const { subscription, catalog, term, type, purchase, organization, contacts } = opening;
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

async function activateSubmittedSubscription(trx, request, actorUserId) {
  const id = subscriptionTarget(request);
  const snapshot = request.snapshot;
  const expectedStatus = request.id == null ? 'draft' : 'pending_approval';
  if (!snapshot?.purchase || typeof snapshot.revision !== 'string') {
    throw workflowConflict('The submitted purchase evidence is unavailable.');
  }
  const opening = await prepareOpeningPurchase(trx, id, snapshot.purchase, { forApproval: true, expectedStatus });
  if (request.id == null && requiresImportedPurchaseApproval(opening.subscription)) {
    throw workflowConflict('An imported purchase requires a separate approval decision before it can be posted.');
  }
  if (snapshot.revision !== protectedRevision(opening, opening.organization) ||
      request.requestedAmount !== opening.purchase.amounts.total_amount || request.currency !== opening.purchase.currency) {
    throw workflowConflict('The purchase changed since submission. Return the request to the submitter for a new review.');
  }
  return postOpeningPurchase(trx, id, opening, readSubscriptionId(actorUserId));
}

module.exports = {
  prepareSubscriptionSubmission,
  activateSubmittedSubscription,
  markSubscriptionPending: (trx, request) => transitionSubscription(trx, request, 'draft', 'pending_approval'),
  returnSubmittedSubscription: (trx, request) => transitionSubscription(trx, request, 'pending_approval', 'draft'),
};
