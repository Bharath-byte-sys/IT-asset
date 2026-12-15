'use strict';
const { officialOnly } = require('../finance/financial-data-class.js');

const { getDatabase } = require('../../config/database.js');
const { loadEnvironment } = require('../../config/env.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { eligibleUser, assertNoPendingStatusChange } = require('../approvals/approvals.repository.js');
const { calculatePurchaseAmounts, periodInputs, readPurchaseDate, validateRenewalDate } = require('../finance/cost-calculation.service.js');
const { demoCondition, demoWorkflowCondition } = require('../finance/financial-read.service.js');
const { revisionDate } = require('../licenses/license-capacity-revision.js');
const { preferBuhNameSql } = require('../organization/buh-name.js');
const { eligibleCostCenter } = require('../organization/organization-eligibility.js');
const { draftRevision, isBillingCycle, isDemoLicenseReference, readDraftNotes, readSubscriptionId, serializeDraftNotes } = require('./subscription-draft.validation.js');
const { appendFinancialPeriod, domainInvoiceEvidence } = require('./subscription-financial.repository.js');
const { currentSubscriptionTerm, subscriptionRevisionFields } = require('./subscription.repository.js');
const { requiresImportedPurchaseApproval, isSeatlessPurchase } = require('./subscription-opening-source.js');

const purchaseFields = ['planName', 'licenseTypeId', 'purchasedQuantity', 'currency', 'billingCycle', 'effectiveFrom', 'renewalDate'];
const publicFields = [...purchaseFields, 'revision', 'unitPrice', 'fixedPrice', 'pricingModel', 'billingMonths',
  'exchangeCurrency', 'exchangeRate', 'discountAmount', 'taxPercentage', 'reason', 'verified'];
const previewFields = ['revision', 'pricingModel', 'currency', 'billingCycle', 'billingMonths',
  'purchasedQuantity', 'unitPrice', 'fixedPrice', 'discountAmount', 'taxPercentage'];
const maxId = 4294967295;
const maxFinancialQuantity = 2147483647;
const originalDemoReference = 'DEMO-LICENSE-ORIGINAL-';
const originalDemoLinks = new Map([
  [48, [3, 15]], [41, [11, 2]], [49, [8, 16]],
  [40, [4, 7]], [44, [17, 11]], [46, [19, 13]],
]);

function invalid(message) {
  return new AuthError(400, 'INVALID_LICENSE_PURCHASE', message);
}

function conflict(message) {
  return new AuthError(409, 'LICENSE_PURCHASE_CONFLICT', message);
}

function requiredText(value, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || [...text].length > 255 || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw invalid('Enter a ' + label + ' of up to 255 characters.');
  }
  return text;
}

function positiveInteger(value, max, label) {
  if (!Number.isInteger(value) || value < 1 || value > max) throw invalid('Enter a valid ' + label + '.');
  return value;
}

function readPurchase(body, demo) {
  const supported = demo ? purchaseFields : publicFields;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(field => !supported.includes(field))) {
    throw invalid('Use the supported license purchase fields.');
  }
  const isFixedWithoutSeats = !demo && body.licenseTypeId == null &&
    (body.purchasedQuantity == null || body.purchasedQuantity === 0) && body.pricingModel === 'fixed';
  const planName = isFixedWithoutSeats && (body.planName == null || body.planName === '')
    ? null : requiredText(body.planName, 'plan name');
  const licenseTypeId = isFixedWithoutSeats ? null : positiveInteger(body.licenseTypeId, maxId, 'license type');
  const purchasedQuantity = isFixedWithoutSeats ? 0 : positiveInteger(body.purchasedQuantity, maxFinancialQuantity, 'purchased quantity');
  const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/u.test(currency)) throw invalid('Enter a three-letter currency code.');
  const { billingCycle } = body;
  if (!isBillingCycle(billingCycle)) throw invalid('Select a supported billing cycle.');
  const effectiveFrom = readPurchaseDate(body.effectiveFrom, 'effective date');
  const renewalDate = body.renewalDate == null || body.renewalDate === '' ? null : readPurchaseDate(body.renewalDate, 'renewal date');
  validateRenewalDate(billingCycle, effectiveFrom, renewalDate);
  if (!demo) {
    if (typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(body.revision)) {
      throw invalid('Reload the Draft and use its current revision.');
    }
    if (body.verified !== true) throw invalid('Confirm the contract details against the purchase records.');
  }
  const reason = demo ? 'DEMO / NOT REAL PROCUREMENT - license entitlement activation (zero cost)' 
    // The form no longer asks for a reason; history and audit rows still record one.
    : body.reason == null || body.reason === '' ? 'Opening purchase' : requiredText(body.reason, 'purchase reason');
  const inputs = demo ? {} : periodInputs({ ...body, currency, billingCycle });
  const amounts = calculatePurchaseAmounts({
    ...body, purchasedQuantity, billingCycle, unitPrice: demo ? '0' : body.unitPrice,
  });
  return { planName, licenseTypeId, purchasedQuantity, currency, billingCycle, effectiveFrom, renewalDate,
    revision: body.revision, reason, amounts, inputs };
}

function readPurchasePreview(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(field => !previewFields.includes(field))) {
    throw invalid('Use the supported purchase preview fields.');
  }
  const { revision, billingCycle, pricingModel } = body;
  const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/u.test(currency)) throw invalid('Enter a three-letter currency code.');
  if (!isBillingCycle(billingCycle)) throw invalid('Select a supported billing cycle.');
  if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/u.test(revision)) {
    throw invalid('Reload the Draft and use its current revision.');
  }
  periodInputs({ ...body, currency, billingCycle });
  const purchasedQuantity = pricingModel === 'fixed' && (body.purchasedQuantity == null || body.purchasedQuantity === 0)
    ? 0 : positiveInteger(body.purchasedQuantity, maxFinancialQuantity, 'purchased quantity');
  const amounts = calculatePurchaseAmounts({ ...body, pricingModel, purchasedQuantity });
  return { revision, currency, totalAmount: amounts.total_amount, monthlyEquivalent: amounts.monthly_equivalent,
    discountAmount: amounts.discount_amount, taxAmount: amounts.tax_amount };
}

async function knownFinancialRecords(db, id, { allowInvoices = false } = {}) {
  const [financial, invoices, renewals, allocations] = await Promise.all([
    officialOnly(db('subscription_financial_history as f'), 'f').join('subscription_terms as t', 't.id', 'f.subscription_term_id')
      .where('t.subscription_id', id).first('f.id'),
    allowInvoices ? null : officialOnly(db('subscription_invoices'), 'subscription_invoices').where({ subscription_id: id }).first('id'),
    db('subscription_renewals as r').join('subscription_terms as t', 't.id', 'r.subscription_term_id')
      .where('t.subscription_id', id).first('r.id'),
    officialOnly(db('subscription_cost_allocations'), 'subscription_cost_allocations').where({ subscription_id: id }).first('id'),
  ]);
  return Boolean(financial || invoices || renewals || allocations);
}

function demoPurchaseForSavedTerm(purchase, term) {
  if (!term) return purchase;
  const billingCycle = term.billing_cycle ?? purchase.billingCycle;
  const renewalDate = term.renewalDate ?? (billingCycle === 'one_time' ? null : purchase.renewalDate);
  validateRenewalDate(billingCycle, purchase.effectiveFrom, renewalDate);
  return {
    ...purchase,
    planName: term.plan_name ?? purchase.planName,
    billingCycle,
    renewalDate,
    amounts: calculatePurchaseAmounts({ purchasedQuantity: purchase.purchasedQuantity, billingCycle, unitPrice: '0' }),
  };
}

async function purchaseOrganization(trx, subscription) {
  const invalid = () => conflict('Select an active organizational scope and verify its BUH, division, department and Cost Center before posting this purchase.');
  const { departmentId, savedDivisionId, savedBuhId, costCenterId } = subscription;
  const department = departmentId == null ? null : await trx('departments').where({ id: departmentId, status: 'active' })
    .whereNull('archived_at').first('id', 'department_name', 'division_id').forShare();
  if ((departmentId != null && (!department || department.division_id == null)) ||
      (department && savedDivisionId != null && savedDivisionId !== department.division_id)) throw invalid();

  const divisionId = department?.division_id ?? savedDivisionId ?? null;
  const division = divisionId == null ? null : await trx('divisions').where({ id: divisionId, status: 'active' })
    .whereNull('archived_at').first('id', 'division_name', 'buh_id').forShare();
  if ((divisionId != null && (!division || division.buh_id == null)) ||
      (division && savedBuhId != null && savedBuhId !== division.buh_id)) throw invalid();

  const buhId = division?.buh_id ?? savedBuhId ?? null;
  // Some saved BUH codes are employee login identifiers. Use a stable public label for those codes.
  const buh = buhId == null ? null : await trx('buh_master as b').where({ 'b.id': buhId, 'b.status': 'Active' })
    .whereNull('b.archived_at')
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
  if (!buh && !organizationWide) throw invalid();
  return {
    departmentId: department?.id ?? null, departmentName: department?.department_name ?? null,
    divisionId: division?.id ?? null, divisionName: division?.division_name ?? null,
    buhId: buh?.id ?? null, buhName: buh?.buhName ?? null,
    scopeType: department ? 'department' : division ? 'division' : buh ? 'buh' : 'organization',
  };
}

async function purchaseContacts(db, { ownerId, responsibleManagerId }) {
  if (ownerId == null) throw invalid('Select an active subscription owner before posting this purchase.');
  if (responsibleManagerId == null) throw invalid('Select an active responsible IT Manager before posting this purchase.');
  const owner = await db('employees').where({ id: ownerId, is_active: true })
    .whereNull('exit_date').whereNull('archived_at').first('full_name').forShare();
  if (!owner) throw invalid('Select an active subscription owner before posting this purchase.');
  const manager = await eligibleUser(db, responsibleManagerId, 'it_manager', 'subscriptions.view', true);
  if (!manager) throw invalid('Select an active responsible IT Manager with subscription access before posting this purchase.');
  return { ownerId, ownerName: owner.full_name, responsibleManagerId, responsibleManagerName: manager.displayName };
}

async function prepareOpeningPurchase(db, id, purchase, { demo = false, originalDemo = false, forApproval = false,
  expectedStatus = 'draft', approvedInvoice = null, allowInvoiceWithoutFile = false } = {}) {
  const subscription = await db('subscriptions as s').where('s.id', id)
    .first(...subscriptionRevisionFields, 's.subscription_reference_id as subscriptionReferenceId',
      's.cost_attribution_method as costAttributionMethod', ...(forApproval ? [
        's.external_vendor_account_id as externalVendorAccountId', 's.description', 's.pricing_model as pricingModel',
      ] : []), ...(!demo ? [
        's.owner_employee_id as ownerId', 's.responsible_it_manager_user_id as responsibleManagerId',
      ] : []), ...(forApproval ? ['s.created_by as createdBy', 's.vendor_portal_url as vendorPortalUrl'] : [])).forUpdate();
  if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
  if (originalDemo) {
    const [vendorId, productId] = originalDemoLinks.get(id);
    if (subscription.subscriptionReferenceId !== originalDemoReference + id
        || subscription.vendorId !== vendorId || subscription.productId !== productId) {
      throw conflict('This original subscription does not match its approved demo purchase.');
    }
  } else if (demo !== isDemoLicenseReference(subscription.subscriptionReferenceId)
      || (demo && subscription.subscriptionReferenceId.startsWith(originalDemoReference))) {
    throw conflict('Use the appropriate purchase workflow for this subscription.');
  }
  if (subscription.status !== expectedStatus) {
    throw conflict(expectedStatus === 'draft'
      ? 'Only a Draft subscription can post its opening purchase. Leave existing activation and approval records in their current workflow.'
      : 'Only a subscription pending this approval can post its opening purchase.');
  }
  if (expectedStatus === 'draft') await assertNoPendingStatusChange(db, id);

  const catalog = await db('products as p').leftJoin('product_categories as category', 'category.id', 'p.category_id')
    .join('vendors as v', 'v.id', 'p.vendor_id')
    .where({ 'p.id': subscription.productId, 'v.id': subscription.vendorId, 'p.status': 'active', 'v.status': 'active' })
    .first('category.category_name as name', ...(forApproval ? ['v.vendor_name as vendorName', 'p.product_name as productName'] : [])).forShare();
  if (!catalog) throw conflict('Choose a subscription with an active vendor and active product.');
  const isDomain = catalog.name === 'Domain Registration';
  const { metadata } = readDraftNotes(subscription.internalNotes);
  const isSeatless = isSeatlessPurchase(catalog.name, metadata.provenance);
  if (isDomain) {
    // Labelled SAMPLE domains (SMP-) run the normal demo workflow; every official read still excludes them.
    const record = await db('subscriptions as s').where('s.id', id)
      .first(db.raw('?? AS isDemo', [demoWorkflowCondition(db)]));
    if (demo || Number(record?.isDemo) || /^(?:SAMPLE|DEMO)(?:[-_ ]|$)/iu.test(subscription.subscriptionReferenceId ?? '')
        || metadata.provenance?.dataClass === 'sample') {
      throw conflict('Sample and demo domains cannot be activated as verified purchases.');
    }
  }
  if (isSeatless !== (purchase.licenseTypeId === null)) {
    throw conflict(isSeatless ? (isDomain ? 'Use a fixed-price purchase without seats for domain registration.'
      : 'Use a fixed-price purchase without seats for this service.')
      : 'Confirm the purchased seat entitlement for this subscription.');
  }
  if (!isDomain && !purchase.planName) throw invalid('Enter a plan name.');
  const currentTerm = currentSubscriptionTerm(db, id);
  if (isDomain) officialOnly(currentTerm, 'subscription_terms');
  const term = await currentTerm.first('id', 'billing_cycle', 'plan_name',
    db.raw("DATE_FORMAT(start_date, '%Y-%m-%d') as startDate"),
    db.raw("DATE_FORMAT(end_date, '%Y-%m-%d') as endDate"),
    db.raw("DATE_FORMAT(billing_start_date, '%Y-%m-%d') as billingStartDate"),
    db.raw("DATE_FORMAT(renewal_date, '%Y-%m-%d') as renewalDate"),
    'maximum_allowed_users as maximumAllowedUsers', 'purchase_order_number as purchaseOrderNumber',
    ...(forApproval ? ['updated_at as updatedAt', 'auto_renewal as autoRenewal', 'renewal_notice_days as renewalNoticeDays'] : [])).forUpdate();
  if (isDomain && !term) {
    throw invalid('Save the actual registration date and expiry or renewal date in an official domain term.');
  }
  if (originalDemo) purchase = demoPurchaseForSavedTerm(purchase, term);
  if (!demo && expectedStatus === 'draft' && purchase.revision !== draftRevision({ ...subscription, billingCycle: term?.billing_cycle ?? null })) {
    throw conflict('The Draft changed. Reload it and review the purchase details.');
  }
  if (!demo && !isDomain && (!term?.startDate || !term.billingStartDate)) {
    throw invalid('Save the subscription start date and billing start date before posting this purchase.');
  }
  if (!demo && term?.endDate && (term.endDate <= term.startDate || term.billingStartDate > term.endDate)) {
    throw invalid('Review the subscription start, end and billing start dates.');
  }
  const today = await revisionDate(db);
  if (isDomain) {
    const expiry = purchase.billingCycle === 'one_time' ? term?.endDate : term?.renewalDate;
    if (!term?.startDate || !expiry) {
      throw invalid('Save the actual registration date and expiry or renewal date for this domain.');
    }
    if (expiry <= term.startDate || expiry < today) {
      throw invalid('Enter a domain expiry or renewal date after registration that has not passed.');
    }
    if (term.startDate !== purchase.effectiveFrom || term.billing_cycle !== purchase.billingCycle ||
      (term.renewalDate ?? null) !== purchase.renewalDate) {
      throw conflict('Verify the purchase against the saved registration date, renewal date and billing cycle.');
    }
  }
  if (purchase.effectiveFrom > today) throw invalid('The purchase must already be effective to activate it.');
  if (purchase.renewalDate !== null && purchase.renewalDate < today) {
    throw invalid('Enter a renewal date on or after the current UTC date.');
  }
  if ((term?.startDate && purchase.effectiveFrom < term.startDate) || (term?.endDate && (
    purchase.effectiveFrom >= term.endDate || today > term.endDate
      || (purchase.renewalDate !== null && purchase.renewalDate > term.endDate)))) {
    throw conflict('The purchase and renewal dates must fit the saved current term.');
  }
  if (term?.maximumAllowedUsers != null && purchase.purchasedQuantity > term.maximumAllowedUsers) {
    throw invalid('Purchased quantity must not exceed the saved maximum allowed users.');
  }
  if (await knownFinancialRecords(db, id, { allowInvoices: isDomain }) || (originalDemo && await db('subscription_cost_allocation_rules')
    .where({ subscription_id: id }).first('id'))) {
    throw conflict('This subscription already has financial or renewal records. Review its opening purchase separately.');
  }

  let type = null;
  if (!isSeatless) {
    type = await db('license_types').where({ id: purchase.licenseTypeId, status: 'active' })
      .first('code', ...(forApproval ? ['name'] : [])).forShare();
    if (!type) throw conflict('Select an active license type.');
    const typeCode = type.code.toUpperCase();
    if (demo ? typeCode !== 'DEMO-NAMED-SEAT' : typeCode.startsWith('DEMO-')) {
      throw conflict('Select a license type for this purchase workflow.');
    }
  }
  // Pool creation locks the subscription first. While it remains Draft, neither
  // capacity revisions nor allocation can proceed, so an existing matching pool is read-only here.
  const pools = await db('subscription_license_pools').where({ subscription_id: id })
    .select('id', 'license_type_id', 'purchased_quantity', 'status');
  const existingPool = pools[0];
  if (isSeatless && existingPool) throw conflict('Review the existing license pools before activating this fixed-price service.');
  if (pools.length > 1 || (existingPool && (Number(existingPool.license_type_id) !== purchase.licenseTypeId
      || Number(existingPool.purchased_quantity) !== purchase.purchasedQuantity || existingPool.status !== 'active'))) {
    throw conflict('The opening purchase must match the existing single active pool and its purchased quantity.');
  }

  const organization = demo ? null : await purchaseOrganization(db, subscription);
  const contacts = demo ? null : await purchaseContacts(db, subscription);
  const invoice = isDomain ? await domainInvoiceEvidence(db, id, {
    amount: purchase.amounts.total_amount, currency: purchase.currency,
    invoiceId: approvedInvoice?.id, documentId: approvedInvoice?.documentId, lock: true, requireDocument: !allowInvoiceWithoutFile,
  }) : null;
  if (isDomain && !invoice) {
    throw conflict(approvedInvoice ? 'The approved invoice evidence is unavailable or no longer matches the approved purchase.'
      : 'Record the actual invoice and attach it in Documents. The invoice total and currency must match the verified purchase.');
  }
  return { subscription, catalog, term, type, purchase, existingPool, isDomain, isSeatless, organization, contacts, invoice };
}

async function postOpeningPurchase(db, id, opening, actorUserId, { originalDemo = false } = {}) {
  const { subscription, term, purchase, existingPool, isSeatless } = opening;
  const termValues = {
    plan_name: purchase.planName, billing_cycle: purchase.billingCycle,
    start_date: term?.startDate ?? purchase.effectiveFrom, billing_start_date: term?.billingStartDate ?? purchase.effectiveFrom,
    renewal_date: purchase.renewalDate,
    ...(!originalDemo && purchase.billingCycle === 'one_time' && { auto_renewal: false, renewal_notice_days: null }),
  };
  let termId = term?.id;
  if (termId != null) {
    const saved = originalDemo && {
      plan_name: term.plan_name, billing_cycle: term.billing_cycle, start_date: term.startDate,
      billing_start_date: term.billingStartDate, renewal_date: term.renewalDate,
    };
    const updates = saved
      ? Object.fromEntries(Object.entries(termValues).filter(([key, value]) => saved[key] == null && value != null))
      : termValues;
    if (Object.keys(updates).length) await db('subscription_terms').where({ id: termId }).update(updates);
  } else {
    [termId] = await db('subscription_terms').insert({ ...termValues, subscription_id: id });
  }
  const [financialPeriodId] = await appendFinancialPeriod(db, id, {
    ...purchase.amounts, ...purchase.inputs, subscription_term_id: termId, currency: purchase.currency,
    quantity: purchase.purchasedQuantity, effective_from: purchase.effectiveFrom,
    change_reason: purchase.reason, changed_by: actorUserId,
  });
  let poolId = existingPool?.id ?? null;
  if (!isSeatless && poolId == null) {
    [poolId] = await db('subscription_license_pools').insert({
      subscription_id: id, license_type_id: purchase.licenseTypeId, purchased_quantity: purchase.purchasedQuantity,
    });
  }

  if (subscription.status === 'draft') {
    // Compatibility with the lifecycle trigger for direct or policy-exempt activation.
    const pending = await db('subscriptions').where({ id, status: 'draft' }).update({ status: 'pending_approval' });
    if (pending !== 1) throw conflict('The Draft changed before activation. Reload and review it again.');
  }
  const organizationWide = subscription.departmentId == null && subscription.savedDivisionId == null && subscription.savedBuhId == null
    && readDraftNotes(subscription.internalNotes).metadata.organizationWide === true;
  const active = await db('subscriptions').where({ id, status: 'pending_approval' }).update({
    status: 'active',
    ...(!originalDemo && purchase.inputs.pricing_model !== 'fixed' && subscription.costAttributionMethod == null
      && organizationWide && { cost_attribution_method: 'seat_based' }),
  });
  if (active !== 1) throw conflict('The purchase could not activate the subscription. Reload and review it again.');
  return { subscriptionId: id, status: 'active', termId, financialPeriodId, poolId, purchasedQuantity: purchase.purchasedQuantity };
}

async function activateDomain(db, id, opening, actorUserId, { ipAddress, approvalRequestId = null, directActivation } = {}) {
  const { subscription, term, invoice, purchase } = opening;
  const { original, metadata } = readDraftNotes(subscription.internalNotes);
  const verifiedDomainPurchase = {
    amount: String(invoice.amount), currency: invoice.currency, invoiceId: invoice.id, invoiceNumber: invoice.number,
    invoiceDate: invoice.date, documentId: invoice.documentId == null ? null : String(invoice.documentId), approvalRequestId, registrationDate: term.startDate,
  };
  if (subscription.status === 'draft') {
    const pending = await db('subscriptions').where({ id, status: 'draft' }).update({ status: 'pending_approval' });
    if (pending !== 1) throw conflict('The Draft changed before activation. Reload and review it again.');
  }
  const activated = await db('subscriptions').where({ id, status: 'pending_approval' }).update({
    status: 'active', internal_notes: serializeDraftNotes(original, { ...metadata, verifiedDomainPurchase }),
  });
  if (activated !== 1) throw conflict('The domain changed before activation. Reload and review it again.');
  // Post the verified invoice as the opening financial period so vendor, BUH and allocation totals include the domain.
  const [financialPeriodId] = await appendFinancialPeriod(db, id, {
    ...purchase.amounts, ...purchase.inputs, subscription_term_id: term.id, currency: purchase.currency,
    quantity: purchase.purchasedQuantity, effective_from: purchase.effectiveFrom,
    change_reason: purchase.reason, changed_by: actorUserId,
  });
  await writeAuditEvent(db, {
    actorUserId, module: 'subscriptions', action: 'domain_purchase_verified_and_activated', recordId: id,
    previousValues: { status: subscription.status },
    newValues: { status: 'active', termId: term.id, financialPeriodId, ...verifiedDomainPurchase,
      expiryDate: term.endDate, renewalDate: term.renewalDate, ...directActivation },
    remarks: purchase.reason, ipAddress,
  });
  return { subscriptionId: id, status: 'active', termId: term.id, financialPeriodId, poolId: null, purchasedQuantity: 0 };
}

async function activatePurchase(db, id, purchase, actorUserId, demo, originalDemo = false, audit = null) {
  const opening = await prepareOpeningPurchase(db, id, purchase, { demo, originalDemo, allowInvoiceWithoutFile: !demo });
  let directActivation;
  if (!demo) {
    if (requiresImportedPurchaseApproval(opening.subscription)) {
      throw new AuthError(409, 'PURCHASE_APPROVAL_REQUIRED', 'Submit this imported purchase for Finance approval before activating it.');
    }
    const { requirePurchasePolicy, requiresApproval } = require('../approvals/approvals.service.js');
    const policy = await requirePurchasePolicy(db, { requireEligibleApprover: true });
    // The saved policy can let an IT Admin activate without a request. No approval decision is recorded for it.
    const direct = policy.adminDirectActivation && await eligibleUser(db, actorUserId, 'admin', 'settings.manage', true);
    // A directly activated domain needs its invoice recorded; only then is attaching the invoice file optional.
    if (opening.isDomain && opening.invoice.documentId == null && !direct) {
      throw conflict('Record the actual invoice and attach it in Documents. The invoice total and currency must match the verified purchase.');
    }
    if (direct) {
      directActivation = { activationMethod: 'admin_direct', policyMode: policy.mode, policyRevision: policy.revision };
    } else if (requiresApproval(policy, opening.purchase.amounts.total_amount, opening.purchase.currency)) {
      throw new AuthError(409, 'PURCHASE_APPROVAL_REQUIRED', 'Submit this purchase for approval before activating it.');
    }
  }
  if (opening.isDomain) return activateDomain(db, id, opening, actorUserId, { ...audit, directActivation });
  const result = await postOpeningPurchase(db, id, opening, actorUserId, { originalDemo });
  if (audit) await writeAuditEvent(db, {
    actorUserId, module: 'subscriptions', action: 'opening_purchase_activated', recordId: id,
    previousValues: {
      status: opening.subscription.status, termId: opening.term?.id ?? null,
      financialPeriodId: null, licensePoolId: opening.existingPool?.id ?? null,
    },
    newValues: {
      status: result.status, termId: result.termId, financialPeriodId: result.financialPeriodId,
      licensePoolId: result.poolId, licenseTypeId: purchase.licenseTypeId,
      purchasedQuantity: purchase.purchasedQuantity, currency: purchase.currency,
      billingCycle: purchase.billingCycle, effectiveFrom: purchase.effectiveFrom,
      renewalDate: purchase.renewalDate, purchaseOrderNumber: opening.term?.purchaseOrderNumber ?? null,
      maximumAllowedUsers: opening.term?.maximumAllowedUsers ?? null, unitPrice: purchase.amounts.unit_price,
      discountAmount: purchase.amounts.discount_amount, taxPercentage: purchase.amounts.tax_percentage,
      taxAmount: purchase.amounts.tax_amount, totalAmount: purchase.amounts.total_amount,
      monthlyEquivalent: purchase.amounts.monthly_equivalent, ...directActivation,
    },
    remarks: purchase.reason, ipAddress: audit.ipAddress,
  });
  return result;
}

function createSubscriptionPurchaseService(database = getDatabase) {
  return {
    preview(id, body) {
      const subscriptionId = readSubscriptionId(id);
      const { revision, ...cost } = readPurchasePreview(body);
      return database().transaction(async db => {
        const subscription = await db('subscriptions as s').where('s.id', subscriptionId)
          .first(...subscriptionRevisionFields, 's.subscription_reference_id as subscriptionReferenceId');
        if (!subscription) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
        if (subscription.status !== 'draft' || isDemoLicenseReference(subscription.subscriptionReferenceId)) {
          throw conflict('Only a Draft subscription can preview an opening purchase.');
        }
        const term = await currentSubscriptionTerm(db, subscriptionId).first('billing_cycle as billingCycle');
        if (revision !== draftRevision({ ...subscription, billingCycle: term?.billingCycle ?? null })) {
          throw conflict('The Draft changed. Reload it and review the purchase details.');
        }
        return cost;
      }, { readOnly: true });
    },
    async activate(id, body, actorUserId, audit = {}) {
      const subscriptionId = readSubscriptionId(id);
      const operator = readSubscriptionId(actorUserId);
      const approved = body != null && Object.keys(body).length === 1 && Object.hasOwn(body, 'revision');
      if (approved && (typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(body.revision))) {
        throw invalid('Reload the domain and use its current revision.');
      }
      const purchase = approved ? null : readPurchase(body, false);
      try {
        return await database().transaction(async db => {
          if (!approved) return activatePurchase(db, subscriptionId, purchase, operator, false, false, audit);
          const { prepareApprovedDomainPurchase } = require('../approvals/approval-subscription.service.js');
          const { opening, approvalRequestId } = await prepareApprovedDomainPurchase(db, subscriptionId, body.revision);
          return activateDomain(db, subscriptionId, opening, operator, { ...audit, approvalRequestId });
        }, { isolationLevel: 'read committed' });
      } catch (error) {
        if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_DUP_ENTRY', 'ER_NO_REFERENCED_ROW_2'].includes(error?.code)) {
          throw conflict('The purchase or its related records changed. Reload and review it again.');
        }
        if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error?.code)) {
          throw new AuthError(503, 'LICENSE_PURCHASE_UNAVAILABLE', 'The license purchase tables are unavailable.');
        }
        throw error;
      }
    },
  };
}

function activateDemoLicensePurchase(transaction, id, body) {
  if (transaction?.isTransaction !== true) throw new TypeError('Demo license activation requires a database transaction.');
  return activatePurchase(transaction, readSubscriptionId(id), readPurchase(body, true), null, true);
}

async function activateOriginalDemoLicensePurchase(transaction, id, body, environment = loadEnvironment()) {
  if (transaction?.isTransaction !== true) throw new TypeError('Original demo activation requires a database transaction.');
  const subscriptionId = readSubscriptionId(id);
  if (environment.NODE_ENV !== 'development' || environment.DB_NAME !== 'it_asset_management'
      || !['127.0.0.1', 'localhost', '::1'].includes(environment.DB_HOST)) {
    throw conflict('Original demo purchases require the main loopback development database.');
  }
  const [[{ name }]] = await transaction.raw('SELECT DATABASE() AS name');
  if (name !== 'it_asset_management' || !originalDemoLinks.has(subscriptionId)) {
    throw conflict('This subscription is outside the approved original demo purchase set.');
  }
  return activatePurchase(transaction, subscriptionId, readPurchase(body, true), null, true, true);
}

module.exports = { activateDemoLicensePurchase, activateOriginalDemoLicensePurchase, createSubscriptionPurchaseService,
  prepareOpeningPurchase, postOpeningPurchase, readPurchase };
