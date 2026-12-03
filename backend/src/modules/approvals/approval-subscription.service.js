'use strict';

const { createHash } = require('node:crypto');
const { AuthError } = require('../auth/auth.service.js');
const { readDraftNotes, readSubscriptionId } = require('../subscriptions/subscription-draft.validation.js');
const { requiresImportedPurchaseApproval } = require('../subscriptions/subscription-opening-source.js');
const { prepareOpeningPurchase, postOpeningPurchase, readPurchase } = require('../subscriptions/subscription-purchase.service.js');
const { preferBuhNameSql } = require('../organization/buh-name.js');
const { eligibleCostCenter } = require('../organization/organization-eligibility.js');

function workflowConflict(message) {
  return new AuthError(409, 'SUBSCRIPTION_APPROVAL_CONFLICT', message);
}

async function approvalOrganization(trx, subscription) {
  const invalid = () => workflowConflict('Review the department, division, BUH and Cost Center before submitting this purchase.');
  const { departmentId, savedDivisionId, savedBuhId, costCenterId } = subscription;
  const department = departmentId == null ? null : await trx('departments').where({ id: departmentId, status: 'active' })
    .first('id', 'department_name', 'division_id').forShare();
  if ((departmentId != null && (!department || department.division_id == null)) ||
      (department && savedDivisionId != null && savedDivisionId !== department.division_id)) throw invalid();

  const divisionId = department?.division_id ?? savedDivisionId ?? null;
  const division = divisionId == null ? null : await trx('divisions').where({ id: divisionId })
    .first('id', 'division_name', 'buh_id').forShare();
  if ((divisionId != null && !division) ||
      (division && savedBuhId != null && savedBuhId !== division.buh_id)) throw invalid();

  const buhId = division?.buh_id ?? savedBuhId ?? null;
  // Some saved BUH codes are employee login identifiers. Use a stable public label for those codes.
  const buh = buhId == null ? null : await trx('buh_master as b').where({ 'b.id': buhId, 'b.status': 'Active' })
    .leftJoin('employees as code_owner', 'code_owner.employee_code', 'b.buh_code')
    .leftJoin('employees as head', 'head.id', 'b.head_employee_id')
    .first('b.id', trx.raw(preferBuhNameSql('b.id', "CASE WHEN code_owner.id IS NULL THEN b.buh_code " +
      "WHEN LOCATE(b.buh_code, head.full_name) = 0 THEN head.full_name ELSE CONCAT('BUH ', b.id) END") + ' AS buhName'))
    .forShare();
  if (buhId != null && !buh) throw invalid();
  if (costCenterId != null && (!department || !await trx('cost_centers as c')
    .where({ 'c.id': costCenterId, 'c.department_id': departmentId })
    .modify(eligibleCostCenter, 'c').first('c.id').forShare())) throw invalid();

  const { organizationWide } = readDraftNotes(subscription.internalNotes).metadata;
  return {
    departmentId: department?.id ?? null, departmentName: department?.department_name ?? null,
    divisionId: division?.id ?? null, divisionName: division?.division_name ?? null,
    buhId: buh?.id ?? null, buhName: buh?.buhName ?? null,
    scopeType: department ? 'department' : division ? 'division' : buh ? 'buh' : organizationWide ? 'organization' : 'unassigned',
  };
}

async function approvalContacts(trx, { ownerId, responsibleManagerId }) {
  const owner = ownerId == null ? null : await trx('employees').where({ id: ownerId, is_active: true })
    .whereNull('exit_date').first('full_name').forShare();
  if (ownerId != null && !owner) throw workflowConflict('Select a current subscription owner before submitting this purchase.');
  const manager = responsibleManagerId == null ? null : await trx('users as u')
    .join('employees as e', 'e.id', 'u.employee_id')
    .where({ 'u.id': responsibleManagerId, 'u.status': 'active', 'e.is_active': true }).whereNull('e.exit_date')
    .first('e.full_name').forShare();
  if (responsibleManagerId != null && !manager) {
    throw workflowConflict('Review the responsible IT Manager before submitting this purchase.');
  }
  return { ownerId, ownerName: owner?.full_name ?? null, responsibleManagerId, responsibleManagerName: manager?.full_name ?? null };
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
  const { subscription, catalog, term, type, purchase } = opening;
  const organization = await approvalOrganization(trx, subscription);
  const contacts = await approvalContacts(trx, subscription);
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
  const organization = await approvalOrganization(trx, opening.subscription);
  await approvalContacts(trx, opening.subscription);
  if (snapshot.revision !== protectedRevision(opening, organization) ||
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
