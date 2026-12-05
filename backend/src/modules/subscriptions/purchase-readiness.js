'use strict';

// Read-only checklist for a Draft or Pending approval subscription. It reports saved records only and never
// changes the Draft: activation still requires the opening purchase workflow and any configured approval.
const readinessStatuses = new Set(['draft', 'pending_approval']);
const scopedTypes = new Set(['buh', 'division', 'department']);

function present(value) {
  return value != null && value !== '';
}

function check(key, label, done, detail, owner) {
  return { key, label, done: Boolean(done), detail: detail ?? null, owner };
}

function approvalCheck(approvalStatus, policyState, policyMode) {
  if (approvalStatus === 'approved') return check('approval', 'Purchase approved', true, 'Approval recorded.', 'admin');
  if (approvalStatus === 'pending') return check('approval', 'Purchase approved', false, 'Awaiting an authorized IT Admin decision.', 'admin');
  if (['rejected', 'returned'].includes(approvalStatus)) {
    return check('approval', 'Purchase approved', false, 'The last request was ' + approvalStatus + '; correct and resubmit it.', 'requester');
  }
  if (policyState === 'configured' && policyMode === 'disabled') {
    return check('approval', 'Purchase approval', true, 'The saved policy permits this purchase without review.', 'admin');
  }
  return check('approval', 'Purchase approval', false, policyState === 'configured'
    ? 'Not submitted for approval yet.' : 'Submission is blocked until purchase approval is configured.', 'requester');
}

/**
 * @param item subscription detail as returned by the API
 * @param evidence Saved invoice and document counts, purchase policy availability and latest approval status.
 */
function purchaseReadiness(item, { invoiceCount = 0, documentCount = 0, policyState = 'unconfigured',
  policyMode = null, approvalStatus = null } = {}) {
  if (!item || !readinessStatuses.has(item.status)) return null;
  const scoped = item.scopeType === 'organization' || (scopedTypes.has(item.scopeType) && item.scopeId != null);
  const purchase = item.purchaseDraft;
  const savedPrice = purchase?.unitPrice ?? purchase?.fixedPrice;
  const confirmedPrice = purchase?.verified === true && present(savedPrice);
  const oneTime = item.billingCycle === 'one_time';
  const seatless = item.seatlessPurchase === true;
  const quantity = Number(purchase?.purchasedQuantity);
  const currency = purchase?.currency;
  const estimate = item.sourceMonthlyEstimate;
  const policyDetails = {
    invalid: 'The saved policy is unavailable. Ask the configuration owner to review it.',
    missing_approvers: 'An IT Admin must configure an eligible purchase approver in Application Settings.',
    review_disabled: 'Imported purchases require review. An IT Admin must configure a policy that allows it.',
    unconfigured: 'An IT Admin must configure purchase approval in Application Settings.',
  };
  const priceDetail = confirmedPrice ? null
    : purchase?.sourceMode === 'workbook' ? 'The workbook price is saved but unverified; confirm it from the contract or invoice.'
      : present(savedPrice) ? 'The saved purchase price is unverified. Confirm it against the contract or invoice.'
        : estimate ? 'Only an unverified source estimate exists; confirm the price from the contract or invoice.' : 'No price recorded.';
  const items = [
    check('owner', 'Subscription owner', present(item.ownerEmployeeId),
      item.ownerName ?? (!present(item.ownerEmployeeId) ? 'Select the subscription owner in Edit Draft.' : null), 'requester'),
    check('itManager', 'Responsible IT Manager', present(item.responsibleManagerUserId),
      item.responsibleManagerName ?? (!present(item.responsibleManagerUserId) ? 'Select the IT Manager in Edit Draft.' : null), 'requester'),
    check('organization', 'BUH, Division or Department', scoped,
      item.scopeType === 'organization' ? 'Organization-wide'
        : item.departmentName ?? item.divisionName ?? (!scoped ? 'Select the applicable organization scope in Edit Draft.' : null), 'requester'),
    check('startDate', 'Subscription start date', present(item.startDate),
      item.startDate ?? 'Enter the actual subscription start date in Edit Draft.', 'requester'),
    check('billingStartDate', 'Billing start date', present(item.billingStartDate),
      item.billingStartDate ?? 'Enter the contractual billing start date in Edit Draft.', 'requester'),
    check('renewalDate', 'Renewal date', oneTime || present(item.renewalDate),
      oneTime ? 'One-time purchases do not renew.'
        : item.renewalDate ?? 'Enter the contractual renewal date in Edit Draft.', 'requester'),
    check('plan', 'Plan name', present(item.planName), item.planName ?? 'Enter the plan in Edit Draft.', 'requester'),
    check('billingCycle', 'Billing cycle', present(item.billingCycle),
      present(item.billingCycle) ? null : 'Choose the contractual billing cycle in Edit Draft.', 'requester'),
    check('quantity', 'Purchased quantity', seatless || (Number.isSafeInteger(quantity) && quantity > 0),
      seatless ? 'This purchase has no license seats.'
        : (Number.isSafeInteger(quantity) && quantity > 0 ? String(quantity) : 'Enter the verified purchased quantity in Edit Draft.'), 'requester'),
    ...(seatless ? [] : [check('licenseType', 'License type', present(purchase?.licenseTypeId),
      present(purchase?.licenseTypeId) ? null : 'Select the license type in Edit Draft.', 'requester')]),
    check('currency', 'Purchase currency', /^[A-Z]{3}$/u.test(currency ?? ''),
      currency ?? 'Select the currency from the contract or invoice.', 'finance'),
    check('price', 'Contract price confirmed', confirmedPrice, priceDetail, 'finance'),
    check('documents', 'Supporting documents saved', documentCount > 0,
      documentCount > 0 ? String(documentCount) + ' saved' : 'Attach the contract or linked invoice evidence in Documents.', 'finance'),
    check('invoice', 'Invoice recorded', invoiceCount > 0,
      invoiceCount > 0 ? String(invoiceCount) + ' recorded' : 'Record the actual invoice in Invoices once the contract is eligible.', 'finance'),
    check('approvalPolicy', 'Purchase approval configured', policyState === 'configured', policyDetails[policyState], 'admin'),
    approvalCheck(approvalStatus, policyState, policyMode),
  ];
  const missing = items.filter(entry => !entry.done).length;
  return { complete: items.length - missing, total: items.length, missing, items };
}

module.exports = { purchaseReadiness, readinessStatuses };
