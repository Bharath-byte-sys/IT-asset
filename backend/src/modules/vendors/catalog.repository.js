'use strict';
const { officialSql } = require('../finance/financial-data-class.js');

const { getDatabase } = require('../../config/database.js');
const { filterDashboardSubscriptions } = require('../dashboard/it-dashboard-scope.js');
const { calculateRecordedRecurringCosts, sumMoney } = require('../finance/cost-calculation.service.js');
const { demoCondition, subscriptionScope } = require('../finance/financial-read.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { currentFinancialRecord } = require('../subscriptions/subscription-financial.repository.js');
const { operationalSubscriptions } = require('../subscriptions/subscription-demo.repository.js');
const { readDraftNotes } = require('../subscriptions/subscription-draft.validation.js');
const { sourceMonthlyEstimate, totalByCurrency } = require('../finance/source-monthly-estimate.js');
const { readPolicy } = require('../approvals/approvals.repository.js');
const { readCurrentVendorExpenses } = require('../finance/vendor-billing-expenses.repository.js');
const { currentVendorBilling, saveVendorBilling } = require('./vendor-billing.repository.js');

const DOMAIN_CATEGORY_NAME = 'Domain Registration';

function forVendor(query, column, vendorId) {
  if (vendorId !== undefined) query.where(column, vendorId);
  return query;
}

function products(db, vendorId) {
  return forVendor(db('products as p')
    .innerJoin('vendors as v', 'v.id', 'p.vendor_id')
    .leftJoin('product_categories as c', 'c.id', 'p.category_id')
    .leftJoin('license_types as lt', 'lt.id', 'p.default_license_type_id')
    .select('p.id', 'p.product_name as productName', 'p.vendor_id as vendorId',
      'v.vendor_name as vendorName', 'p.category_id as categoryId', 'c.category_name as categoryName',
      'p.description', 'p.product_website as productWebsite', 'p.default_billing_type as defaultBillingType',
      'p.default_license_type_id as defaultLicenseTypeId', 'lt.name as defaultLicenseTypeName', 'p.status')
    .orderBy('p.product_name').orderBy('p.id'), 'p.vendor_id', vendorId);
}

function selectBillingCycles(query, db) {
  const cycles = db('subscriptions as billing_subscription')
    .join('subscription_terms as billing_term', 'billing_term.subscription_id', 'billing_subscription.id')
    .whereColumn('billing_subscription.product_id', 'p.id')
    .whereRaw("TRIM(billing_term.status) = 'current'")
    .select(db.raw('GROUP_CONCAT(DISTINCT ?? ORDER BY ??)', ['billing_term.billing_cycle', 'billing_term.billing_cycle']));
  query.select(cycles.as('currentBillingCycles'));
}

function productWithBillingCycles({ currentBillingCycles, ...product }) {
  return { ...product, billingCycles: currentBillingCycles?.split(',') ?? [] };
}

async function productDetail(db, id) {
  const subscriptions = db('subscriptions as s').select('s.id').whereColumn('s.product_id', 'p.id');
  const item = await products(db).modify(selectBillingCycles, db)
    .select(db.raw('EXISTS (?) as ??', [subscriptions, 'hasSubscriptions']), 'v.status as vendorStatus')
    .where('p.id', id).first();
  return item ? { ...productWithBillingCycles(item), hasSubscriptions: Number(item.hasSubscriptions) === 1 } : null;
}

function categoryProtection(db, column = 'category_name') {
  return db.raw('?? = ? as ??', [column, DOMAIN_CATEGORY_NAME, 'isProtected']);
}

async function categoryRows(db, { id, status, search } = {}) {
  const productCount = db('products as p').whereColumn('p.category_id', 'c.id').count('*').as('productCount');
  const query = db('product_categories as c').select(
    'c.id', 'c.category_name as categoryName', 'c.description', 'c.status',
    productCount, categoryProtection(db, 'c.category_name'),
  ).orderBy('c.category_name').orderBy('c.id');
  if (id !== undefined) query.where('c.id', id);
  if (status !== undefined) query.where('c.status', status);
  if (search !== undefined) {
    const escaped = search.replace(/[!%_]/g, '!$&');
    query.whereRaw("?? LIKE ? ESCAPE '!'", ['c.category_name', '%' + escaped + '%']);
  }
  return (await query).map(item => ({
    ...item, productCount: Number(item.productCount), isProtected: Number(item.isProtected) === 1,
  }));
}

async function categoryDetail(db, id) {
  const [item] = await categoryRows(db, { id });
  return item ?? null;
}

function catalogError(code) {
  return Object.assign(new Error(code), { code });
}

async function checkCategoryName(trx, name, id) {
  if (name.toLowerCase() === DOMAIN_CATEGORY_NAME.toLowerCase()) {
    throw catalogError('DOMAIN_CATEGORY_PROTECTED');
  }
  const duplicate = trx('product_categories')
    .whereRaw("TRIM(REGEXP_REPLACE(??, '[[:space:]]+', ' ')) = ?", ['category_name', name]);
  if (id !== undefined) duplicate.whereNot('id', id);
  if (await duplicate.first('id')) throw catalogError('PRODUCT_CATEGORY_DUPLICATE');
}

async function changeCategory(trx, id, fields, audit) {
  const existing = await trx('product_categories').where({ id })
    .first('category_name as categoryName', 'description', 'status', categoryProtection(trx)).forUpdate();
  if (!existing) return null;
  const renamed = fields.category_name !== undefined && fields.category_name !== existing.categoryName;
  if (Number(existing.isProtected) === 1 && (renamed || fields.status === 'inactive')) {
    throw catalogError('DOMAIN_CATEGORY_PROTECTED');
  }
  if (renamed) await checkCategoryName(trx, fields.category_name, id);
  await trx('product_categories').where({ id }).update(fields);
  const item = await categoryDetail(trx, id);
  const changes = auditChanges(categoryAuditSnapshot(existing), categoryAuditSnapshot(item));
  if (changes.changed.length) {
    const action = { active: 'activated', inactive: 'deactivated' }[fields.status] ?? 'updated';
    await auditCatalog(trx, audit, {
      module: 'product_categories', action: 'product_category_' + action, recordId: id,
      previousValues: changes.previousValues, newValues: changes.newValues,
      remarks: 'Product category ' + action + '.',
    });
  }
  return item;
}

async function checkProductLinks(trx, fields, existing) {
  const currentCategoryId = existing?.category_id == null ? null : Number(existing.category_id);
  const categoryId = Object.hasOwn(fields, 'category_id') ? fields.category_id : currentCategoryId;
  let crossesDomainCategory = false;
  if (categoryId !== currentCategoryId) {
    const ids = [currentCategoryId, categoryId].filter(id => id !== null);
    // Hold the assignment through commit so a concurrent status change or rename cannot bypass it.
    const categories = await trx('product_categories').whereIn('id', ids)
      .select('id', 'status', categoryProtection(trx)).orderBy('id').forShare();
    const selected = categories.find(row => Number(row.id) === categoryId);
    if (categoryId !== null) {
      if (!selected) throw catalogError('PRODUCT_CATEGORY_NOT_FOUND');
      if (selected.status !== 'active') throw catalogError('INACTIVE_PRODUCT_CATEGORY');
    }
    const previous = categories.find(row => Number(row.id) === currentCategoryId);
    crossesDomainCategory = (Number(previous?.isProtected) === 1) !== (Number(selected?.isProtected) === 1);
  }

  const currentVendorId = existing ? Number(existing.vendor_id) : undefined;
  const vendorId = fields.vendor_id ?? currentVendorId;
  const vendorChanged = vendorId !== currentVendorId;
  if (vendorChanged) {
    const vendor = await trx('vendors').where({ id: vendorId }).first('status').forShare();
    if (!vendor) throw catalogError('PRODUCT_VENDOR_NOT_FOUND');
    if (vendor.status !== 'active') throw catalogError('INACTIVE_PRODUCT_VENDOR');
  }
  const licenseTypeId = fields.default_license_type_id;
  if (licenseTypeId != null && licenseTypeId !== Number(existing?.default_license_type_id)) {
    const type = await trx('license_types').where({ id: licenseTypeId }).first('code', 'status').forShare();
    if (!type) throw catalogError('PRODUCT_LICENSE_TYPE_NOT_FOUND');
    if (type.status !== 'active' || /^DEMO-/i.test(type.code)) throw catalogError('INACTIVE_PRODUCT_LICENSE_TYPE');
  }
  if (existing && (crossesDomainCategory || vendorChanged)) {
    // The product lock fences new subscription links while reading the committed records.
    const linked = await trx('subscriptions').where('product_id', existing.id).first('id');
    if (linked) throw catalogError(crossesDomainCategory ? 'DOMAIN_CATEGORY_PROTECTED' : 'PRODUCT_VENDOR_LINKED');
  }
}

function subscriptionPrices(db) {
  return db('subscriptions as s')
    .leftJoin('subscription_terms as t', join => join.on('t.subscription_id', '=', 's.id')
      .andOn(db.raw("TRIM(t.status) = 'current'")))
    .leftJoin('subscription_financial_history as f', 'f.id', currentFinancialRecord(db));
}

function selectRecurringPeriod(query) {
  query.select('t.billing_cycle as billingCycle', 'f.currency', 'f.total_amount as totalAmount',
    'f.monthly_equivalent as monthlyEquivalent', 'f.billing_months as billingMonths',
    'f.tax_amount as taxAmount', 'f.tax_percentage as taxPercentage');
}

function activeVendorPeriods(db, vendorId) {
  return forVendor(subscriptionPrices(db)
    .where('s.status', 'active')
    .select('s.vendor_id as vendorId', db.raw('?? AS isDemo', [demoCondition(db)]))
    .modify(selectRecurringPeriod), 's.vendor_id', vendorId);
}

function monthlyCostsByVendor(rows) {
  const byVendor = new Map();
  for (const period of rows) {
    const { vendorId, billingCycle } = period;
    if (billingCycle === 'one_time' || byVendor.get(vendorId) === null) continue;
    const currency = period.currency?.trim().toUpperCase() ?? '';
    const recurring = calculateRecordedRecurringCosts(period);
    if (!recurring || !/^[A-Z]{3}$/u.test(currency)) {
      byVendor.set(vendorId, null);
      continue;
    }
    const amountsByCurrency = byVendor.get(vendorId) ?? new Map();
    const amounts = amountsByCurrency.get(currency) ?? [];
    amounts.push(recurring.monthlyEquivalentCost);
    amountsByCurrency.set(currency, amounts);
    byVendor.set(vendorId, amountsByCurrency);
  }
  return new Map([...byVendor].map(([vendorId, costs]) => [vendorId,
    costs && [...costs.keys()].sort().map(currency => ({ currency, amount: sumMoney(costs.get(currency)) })),
  ]));
}

// Every Draft, Pending approval or Active subscription is counted once: verified, estimated, sample data or unavailable.
function vendorCostSources(db, vendorId) {
  return forVendor(subscriptionPrices(db)
    .whereIn('s.status', ['draft', 'pending_approval', 'active'])
    .select('s.id', 's.vendor_id as vendorId', 's.status', 's.internal_notes as internalNotes',
      't.billing_cycle as billingCycle', 'f.id as financialId', db.raw('?? AS isDemo', [demoCondition(db)]),
      // Readiness and evidence for the opening purchase workflow; read only to explain a missing verified cost.
      's.owner_employee_id as ownerId', 's.responsible_it_manager_user_id as itManagerId',
      db.raw('COALESCE(s.department_id, s.division_id, s.buh_id) AS scopeId'),
      't.start_date as startDate', 't.billing_start_date as billingStartDate',
      db.raw("(SELECT ar.status FROM approval_requests AS ar WHERE ar.subscription_id = s.id AND ar.request_type = 'subscription' " +
        'ORDER BY ar.id DESC LIMIT 1) AS approvalStatus'),
      db.raw('EXISTS (SELECT 1 FROM subscription_invoices AS si WHERE si.subscription_id = s.id AND ' + officialSql('si') + ') AS hasInvoice'))
    .orderBy('s.id'), 's.vendor_id', vendorId);
}

// Purchase approval must be configured before any opening purchase can be submitted or activated.
async function approvalPolicyState(db) {
  try {
    return (await readPolicy(db)) ? 'configured' : 'unconfigured';
  } catch {
    return 'invalid';
  }
}

const idList = ids => ids.map(id => '#' + id).join(', ');
const count = (ids, noun) => ids.length + ' ' + noun + (ids.length === 1 ? '' : 's') + ' (' + idList(ids) + ')';
const verb = (ids, one, many) => ids.length === 1 ? one : many;
const organizationWide = row => readDraftNotes(row.internalNotes).metadata?.organizationWide === true;

// Exact reasons a vendor has no Verified Monthly Cost, each naming the affected subscriptions.
function verifiedCostReasons(rows, subscriptionCount, policyState) {
  if (!subscriptionCount && !rows.length) return [{ code: 'no_subscriptions', message: 'No subscriptions are recorded for this vendor.', subscriptionIds: [] }];
  const pick = test => rows.filter(test).map(row => row.id);
  const real = row => !Number(row.isDemo);
  const drafts = row => real(row) && row.status === 'draft';
  const groups = [
    ['sample_only', pick(row => Number(row.isDemo)), ids => count(ids, 'sample subscription') + ' ' + verb(ids, 'is DEMO data and never counts', 'are DEMO data and never count') + ' as genuine expenditure.'],
    ['active_without_financial_history', pick(row => real(row) && row.status === 'active' && row.financialId == null),
      ids => count(ids, 'Active subscription') + ' ' + verb(ids, 'has', 'have') + ' no current verified financial history.'],
    ['pending_approval', pick(row => real(row) && row.status === 'pending_approval'),
      ids => count(ids, 'subscription') + ' ' + verb(ids, 'awaits', 'await') + ' a purchase approval decision.'],
    ['approved_not_activated', pick(row => drafts(row) && row.approvalStatus === 'approved'),
      ids => count(ids, 'Draft') + ' ' + verb(ids, 'has', 'have') + ' an approved purchase that has not been activated.'],
    ['approval_returned', pick(row => drafts(row) && ['rejected', 'returned', 'withdrawn'].includes(row.approvalStatus)),
      ids => count(ids, 'Draft') + ' had the purchase request rejected, returned or withdrawn.'],
    ['purchase_not_submitted', pick(row => drafts(row) && row.approvalStatus == null),
      ids => count(ids, 'Draft') + ' ' + verb(ids, 'has', 'have') + ' no submitted opening purchase, so no financial history is posted.'],
    ['missing_contract_dates', pick(row => drafts(row) && (row.startDate == null || row.billingStartDate == null)),
      ids => count(ids, 'Draft') + ' ' + verb(ids, 'lacks', 'lack') + ' a subscription start or billing start date.'],
    ['missing_responsible_it_manager', pick(row => drafts(row) && row.itManagerId == null),
      ids => count(ids, 'Draft') + ' ' + verb(ids, 'has', 'have') + ' no responsible IT manager.'],
    ['missing_owner', pick(row => drafts(row) && row.ownerId == null), ids => count(ids, 'Draft') + ' ' + verb(ids, 'has', 'have') + ' no subscription owner.'],
    ['missing_scope', pick(row => drafts(row) && row.scopeId == null && !organizationWide(row)), ids => count(ids, 'Draft') + ' ' + verb(ids, 'has', 'have') + ' no BUH, Division or Department.'],
    ['missing_invoice_evidence', pick(row => real(row) && !Number(row.hasInvoice) && row.status !== 'active'),
      ids => count(ids, 'subscription') + ' ' + verb(ids, 'has', 'have') + ' no recorded invoice.'],
  ];
  const reasons = groups.filter(([, ids]) => ids.length)
    .map(([code, ids, message]) => ({ code, message: message(ids), subscriptionIds: ids }));
  if (policyState !== 'configured' && rows.some(row => real(row) && row.status !== 'active')) {
    reasons.push({ code: policyState === 'invalid' ? 'approval_policy_invalid' : 'approval_policy_unconfigured', subscriptionIds: [],
      message: policyState === 'invalid' ? 'The saved purchase approval policy is unavailable; the configuration owner must review it.'
        : 'Purchase approval is not configured; an IT Admin must configure it before any purchase can be submitted or activated.' });
  }
  return reasons;
}

function classifyCost({ status, billingCycle, internalNotes, financialId, isDemo }) {
  if (Number(isDemo)) return { reason: 'demo', estimate: null };
  if (status === 'active') return { reason: financialId == null ? 'missing' : 'verified', estimate: null };
  return sourceMonthlyEstimate({ status, billingCycle, metadata: readDraftNotes(internalNotes).metadata,
    hasVerifiedCost: financialId != null });
}

function vendorCostCoverage(rows) {
  const byVendor = new Map();
  for (const row of rows) {
    const coverage = byVendor.get(row.vendorId) ?? { estimates: [], unavailable: [], demo: 0 };
    const { estimate, reason } = classifyCost(row);
    if (estimate) coverage.estimates.push(estimate);
    else if (reason === 'demo') coverage.demo += 1;
    else if (reason !== 'verified') coverage.unavailable.push(row.id);
    byVendor.set(row.vendorId, coverage);
  }
  return new Map([...byVendor].map(([vendorId, { estimates, unavailable, demo }]) => [vendorId, {
    sourceMonthlyEstimate: estimates.length ? totalByCurrency(estimates) : null,
    sourceEstimateSubscriptionCount: estimates.length,
    costUnavailableSubscriptionIds: unavailable,
    sampleSubscriptionCount: demo,
  }]));
}

const emptyCoverage = { sourceMonthlyEstimate: null, sourceEstimateSubscriptionCount: 0, costUnavailableSubscriptionIds: [], sampleSubscriptionCount: 0 };

async function vendorRows(db, vendorId, filters = {}, status) {
  const vendorQuery = forVendor(db('vendors').select('id', 'vendor_name as vendorName',
    'vendor_code as vendorCode', 'vendor_category as vendorCategory', 'website', 'status')
    .orderBy('vendor_name').orderBy('id'), 'id', vendorId);
  if (vendorId !== undefined) vendorQuery.select('address', 'gst_number as gstNumber', 'notes');
  if (filters.vendorId !== undefined) vendorQuery.where('id', filters.vendorId);
  if (status !== undefined) vendorQuery.where('status', status);
  const scopedToSubscriptions = ['buhId', 'divisionId', 'departmentId', 'status'].some(key => filters[key] !== undefined);
  if (scopedToSubscriptions) {
    const cohort = operationalSubscriptions(subscriptionScope(db)).whereColumn('s.vendor_id', 'vendors.id')
      .select(db.raw('1'));
    vendorQuery.whereExists(filterDashboardSubscriptions(db, cohort, filters, db.raw('UTC_DATE()')));
  }
  const billingVendorId = vendorId ?? filters.vendorId;
  const [vendors, contacts, counts, costRows, sourceRows, policyState, savedBilling] = await Promise.all([
    vendorQuery,
    forVendor(db('vendor_contacts').select('id', 'vendor_id as vendorId', 'contact_name as contactName',
      'contact_email as contactEmail', 'contact_phone as contactPhone', 'is_primary as isPrimary', 'status')
      .orderBy('is_primary', 'desc').orderBy('id'), 'vendor_id', vendorId),
    forVendor(operationalSubscriptions(db('subscriptions as s')).select('s.vendor_id as vendorId')
      .count('* as subscriptionCount')
      .select(db.raw("SUM(CASE WHEN TRIM(s.status) = 'draft' THEN 1 ELSE 0 END) as draftCount"))
      .groupBy('s.vendor_id'), 's.vendor_id', vendorId),
    activeVendorPeriods(db, vendorId),
    vendorCostSources(db, vendorId),
    approvalPolicyState(db),
    scopedToSubscriptions ? [] : currentVendorBilling(db, billingVendorId),
  ]);
  const eligibleBilling = savedBilling.length ? await readCurrentVendorExpenses(db, undefined, { vendorId: billingVendorId }) : [];

  const contactsByVendor = new Map();
  for (const { vendorId: ownerId, isPrimary, ...contact } of contacts) {
    if (!contactsByVendor.has(ownerId)) contactsByVendor.set(ownerId, []);
    contactsByVendor.get(ownerId).push({ ...contact, isPrimary: Boolean(isPrimary) });
  }
  const countsByVendor = new Map(counts.map(row => [row.vendorId, Number(row.subscriptionCount)]));
  const draftsByVendor = new Map(counts.map(row => [row.vendorId, Number(row.draftCount ?? 0)]));
  const costsByVendor = monthlyCostsByVendor(costRows.filter(row => !Number(row.isDemo)));
  const demoCostsByVendor = monthlyCostsByVendor(costRows.filter(row => Number(row.isDemo)));
  const coverageByVendor = vendorCostCoverage(sourceRows);
  const billingByVendor = new Map(savedBilling.map(({ vendorId, ...details }) => [Number(vendorId), details]));
  const eligibleVendorIds = new Set(eligibleBilling.map(row => Number(row.vendorId)));
  return vendors.map(vendor => {
    const billingDetails = billingByVendor.get(Number(vendor.id)) ?? null;
    return {
      ...vendor,
      contacts: contactsByVendor.get(vendor.id) ?? [],
      subscriptionCount: countsByVendor.get(vendor.id) ?? 0,
      draftSubscriptionCount: draftsByVendor.get(vendor.id) ?? 0,
      // Existing clients use these fields for verified subscription costs.
      monthlyCost: costsByVendor.get(vendor.id) ?? null,
      verifiedMonthlyCost: costsByVendor.get(vendor.id) ?? null,
      demoMonthlyCost: demoCostsByVendor.get(vendor.id) ?? null,
      ...(vendorId !== undefined && { billingDetails }),
      ...(billingDetails && {
        directMonthlyCost: { currency: billingDetails.currency, amount: billingDetails.monthlyEquivalentCost },
        directBillingExcluded: !eligibleVendorIds.has(Number(vendor.id)),
      }),
      ...(coverageByVendor.get(vendor.id) ?? emptyCoverage),
      verifiedCostReasons: costsByVendor.get(vendor.id)?.length ? []
        : verifiedCostReasons(sourceRows.filter(row => row.vendorId === vendor.id), countsByVendor.get(vendor.id) ?? 0, policyState),
    };
  });
}

async function vendorDetail(db, vendorId) {
  const [vendor] = await vendorRows(db, vendorId);
  if (!vendor) return null;
  const [relatedProducts, subscriptions] = await Promise.all([
    products(db, vendorId),
    operationalSubscriptions(subscriptionPrices(db))
      .innerJoin('products as p', join => join.on('p.id', '=', 's.product_id').andOn('p.vendor_id', '=', 's.vendor_id'))
      .where('s.vendor_id', vendorId)
      .select('s.id', 's.subscription_name as subscriptionName', 's.product_id as productId',
        'p.product_name as productName', 's.status', 's.internal_notes as internalNotes', 'f.id as financialId',
        db.raw('?? AS isDemo', [demoCondition(db)]))
      .modify(selectRecurringPeriod)
      .orderBy('s.subscription_name').orderBy('s.id'),
  ]);
  return {
    ...vendor,
    products: relatedProducts,
    subscriptions: subscriptions.map(period => {
      const { id, subscriptionName, productId, productName, billingCycle, status, currency, totalAmount, isDemo } = period;
      const cost = currency === null ? null : {
        currency, totalAmount,
        monthlyEquivalent: calculateRecordedRecurringCosts(period)?.monthlyEquivalentCost ?? null,
      };
      const { estimate, reason } = classifyCost(period);
      return { id, subscriptionName, productId, productName, billingCycle, status, cost,
        sourceEstimate: estimate, costStatus: estimate ? 'estimated' : reason === 'verified' && !cost ? 'missing' : reason,
        isSample: Boolean(Number(isDemo)) };
    }),
  };
}

async function saveContact(trx, vendorId, { id, ...fields }) {
  const contacts = () => trx('vendor_contacts').where('vendor_id', vendorId);
  if (id !== undefined && !await contacts().where('id', id).first('id')) {
    throw Object.assign(new Error('Vendor contact relationship changed.'), { code: 'VENDOR_CONTACT_MISMATCH' });
  }
  const duplicate = contacts().where('contact_email', fields.contact_email);
  if (id !== undefined) duplicate.whereNot('id', id);
  if (await duplicate.first('id')) {
    throw Object.assign(new Error('Duplicate contact for vendor.'), { code: 'VENDOR_CONTACT_DUPLICATE' });
  }

  if (id !== undefined) {
    await contacts().where('id', id).update(fields);
  } else {
    const primary = await contacts().where('is_primary', true).first('id');
    await trx('vendor_contacts').insert({
      ...fields, vendor_id: vendorId, status: 'active', is_primary: !primary,
    });
  }
}

function vendorAuditSnapshot(item) {
  return {
    vendorName: item.vendorName, vendorCode: item.vendorCode ?? null,
    vendorCategory: item.vendorCategory ?? null, website: item.website ?? null,
    address: item.address ?? null, gstNumber: item.gstNumber ?? null, notes: item.notes ?? null, status: item.status,
    ...(item.billingDetails && { billingDetails: {
      billingCycle: item.billingDetails.billingCycle, currency: item.billingDetails.currency, amount: item.billingDetails.amount,
    } }),
    contacts: (item.contacts ?? []).map(contact => ({
      id: contact.id, contactName: contact.contactName, contactEmail: contact.contactEmail,
      contactPhone: contact.contactPhone ?? null, isPrimary: Boolean(contact.isPrimary), status: contact.status,
    })),
  };
}

function productAuditSnapshot(item) {
  return {
    productName: item.productName, vendorId: item.vendorId, categoryId: item.categoryId,
    description: item.description ?? null, productWebsite: item.productWebsite ?? null,
    defaultBillingType: item.defaultBillingType ?? null, defaultLicenseTypeId: item.defaultLicenseTypeId ?? null,
    status: item.status,
  };
}

function categoryAuditSnapshot(item) {
  return { categoryName: item.categoryName, description: item.description ?? null, status: item.status };
}

function auditChanges(previous, next) {
  const keys = [...new Set([...Object.keys(previous), ...Object.keys(next)])];
  const changed = keys.filter(key => JSON.stringify(previous[key] ?? null) !== JSON.stringify(next[key] ?? null));
  return { keys,
    previousValues: Object.fromEntries(changed.map(key => [key, previous[key] ?? null])),
    newValues: Object.fromEntries(changed.map(key => [key, next[key] ?? null])),
    changed,
  };
}

async function auditCatalog(trx, audit, values) {
  if (audit?.actorUserId == null) return;
  await writeAuditEvent(trx, { actorUserId: audit.actorUserId, ipAddress: audit.ipAddress, ...values });
}

function createCatalogRepository(database = getDatabase) {
  return {
    listVendors(filters, status) {
      return database().transaction(trx => vendorRows(trx, undefined, filters, status), { readOnly: true });
    },
    async vendorChoices(q, page) {
      const size = 25;
      const records = database()('vendors').where('status', 'active').select('id', 'vendor_name as vendorName');
      if (q) {
        const pattern = '%' + q.replace(/[!%_]/gu, '!$&') + '%';
        records.where(function matchVendor() {
          this.whereRaw("vendor_name LIKE ? ESCAPE '!'", [pattern]).orWhereRaw("vendor_code LIKE ? ESCAPE '!'", [pattern]);
          if (/^[1-9]\d{0,9}$/u.test(q) && Number(q) <= 4294967295) this.orWhere('id', Number(q));
        });
      }
      const rows = await records.orderBy('vendor_name').orderBy('id').offset((page - 1) * size).limit(size + 1);
      return { items: rows.slice(0, size), pagination: { page, hasNext: rows.length > size } };
    },
    getVendor(id) {
      return database().transaction(trx => vendorDetail(trx, id), { readOnly: true });
    },
    createVendor({ vendor, contact, billingDetails }, audit) {
      return database().transaction(async trx => {
        const [id] = await trx('vendors').insert(vendor);
        if (contact) await saveContact(trx, id, contact);
        if (billingDetails) await saveVendorBilling(trx, id, billingDetails, audit?.actorUserId);
        const item = await vendorDetail(trx, id);
        await auditCatalog(trx, audit, { module: 'vendors', action: 'vendor_created', recordId: id,
          newValues: vendorAuditSnapshot(item), remarks: 'Vendor created.' });
        return item;
      });
    },
    updateVendor(id, { vendor, contact, reason, billingDetails }, audit) {
      return database().transaction(async trx => {
        const record = await trx('vendors').where({ id }).first('id').forUpdate();
        if (!record) return null;
        const previous = vendorAuditSnapshot(await vendorDetail(trx, id));
        if (Object.hasOwn(vendor, 'vendor_code') && vendor.vendor_code !== previous.vendorCode) {
          throw catalogError('VENDOR_CODE_IMMUTABLE');
        }
        if (vendor.status !== undefined && vendor.status !== previous.status && !reason) {
          throw catalogError('VENDOR_STATUS_REASON_REQUIRED');
        }
        if (Object.keys(vendor).length) await trx('vendors').where({ id }).update(vendor);
        if (contact) await saveContact(trx, id, contact);
        if (billingDetails !== undefined) await saveVendorBilling(trx, id, billingDetails, audit?.actorUserId);
        const item = await vendorDetail(trx, id);
        const changes = auditChanges(previous, vendorAuditSnapshot(item));
        if (changes.changed.length) await auditCatalog(trx, audit, { module: 'vendors',
          action: changes.changed.length === 1 && changes.changed[0] === 'status' ? 'vendor_status_changed' : 'vendor_updated',
          recordId: id, previousValues: changes.previousValues, newValues: changes.newValues,
          remarks: changes.changed.includes('status') ? reason : 'Vendor updated.' });
        return item;
      });
    },
    listProductLicenseTypes() {
      return database()('license_types').where('status', 'active').whereNot('code', 'like', 'DEMO-%')
        .select('id', 'name').orderBy('name').orderBy('id');
    },
    async listProducts(vendorId) {
      const db = database();
      const items = await products(db, vendorId).modify(selectBillingCycles, db);
      return items.map(productWithBillingCycles);
    },
    getProduct(id) {
      return productDetail(database(), id);
    },
    createProduct(fields, audit) {
      return database().transaction(async trx => {
        await checkProductLinks(trx, fields);
        const [id] = await trx('products').insert(fields);
        const item = await productDetail(trx, id);
        await auditCatalog(trx, audit, { module: 'products', action: 'product_created', recordId: id,
          newValues: productAuditSnapshot(item), remarks: 'Product created.' });
        return item;
      });
    },
    updateProduct(id, fields, audit) {
      return database().transaction(async trx => {
        const existing = await trx('products').where({ id }).first('id', 'vendor_id', 'category_id').forUpdate();
        if (!existing) return null;
        const previous = productAuditSnapshot(await productDetail(trx, id));
        await checkProductLinks(trx, fields, existing);
        await trx('products').where({ id }).update(fields);
        const item = await productDetail(trx, id);
        const changes = auditChanges(previous, productAuditSnapshot(item));
        if (changes.changed.length) await auditCatalog(trx, audit, { module: 'products',
          action: changes.changed.length === 1 && changes.changed[0] === 'status' ? 'product_status_changed' : 'product_updated',
          recordId: id, previousValues: changes.previousValues, newValues: changes.newValues,
          remarks: changes.changed.length === 1 && changes.changed[0] === 'status' ? 'Product status changed.' : 'Product updated.' });
        return item;
      }, { isolationLevel: 'read committed' });
    },
    listProductCategories(filters) {
      return categoryRows(database(), filters);
    },
    getProductCategory(id) {
      return database().transaction(async trx => {
        const item = await categoryDetail(trx, id);
        if (!item) return null;
        const products = await trx('products').where('category_id', id)
          .select('id', 'product_name as productName').orderBy('product_name').orderBy('id');
        return { ...item, products, productCount: products.length };
      }, { readOnly: true });
    },
    createProductCategory(fields, audit) {
      return database().transaction(async trx => {
        await checkCategoryName(trx, fields.category_name);
        const [id] = await trx('product_categories').insert(fields);
        const item = await categoryDetail(trx, id);
        await auditCatalog(trx, audit, {
          module: 'product_categories', action: 'product_category_created', recordId: id,
          newValues: categoryAuditSnapshot(item), remarks: 'Product category created.',
        });
        return item;
      });
    },
    updateProductCategory(id, fields, audit) {
      return database().transaction(trx => changeCategory(trx, id, fields, audit));
    },
    updateProductCategoryStatus(id, status, audit) {
      return database().transaction(trx => changeCategory(trx, id, { status }, audit));
    },
  };
}

module.exports = { DOMAIN_CATEGORY_NAME, createCatalogRepository };

