'use strict';
const { checkSubscriptionAllocation } = require('./subscription-allocation-compatibility.js');
const { FINANCIAL_TABLES, officialOnly } = require('../finance/financial-data-class.js');

const { buhDisplayLabelSql } = require('../organization/buh-display-label.js');

const { getDatabase } = require('../../config/database.js');
const { filterDashboardSubscriptions } = require('../dashboard/it-dashboard-scope.js');
const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { activeUsers, eligibleAdmins, readPolicy } = require('../approvals/approvals.repository.js');
const { eligibleBuh, eligibleDivision, eligibleDepartment, eligibleCostCenter } = require('../organization/organization-eligibility.js');
const { currentFinancialRecord, domainInvoiceEvidence } = require('./subscription-financial.repository.js');
const { demoCondition } = require('../finance/financial-read.service.js');
const { calculateRecordedRecurringCosts } = require('../finance/cost-calculation.service.js');
const { sourceMonthlyEstimate } = require('../finance/source-monthly-estimate.js');
const { purchaseReadiness, readinessStatuses } = require('./purchase-readiness.js');
const { readLookups } = require('./subscription-lookups.repository.js');
const { isWorkbookPurchase, isSeatlessPurchase, openingPurchaseSource } = require('./subscription-opening-source.js');
const { occupiedLicenseSeats } = require('../licenses/license-operational-metrics.js');
const { catalogFlags, hidePlaceholderProducts, hidePlaceholderVendors, withPlaceholderCatalog } = require('./catalog-placeholder.js');
const { canCorrectSourceEntries, correctSourceEntries, readSourceEntries,
  searchableCorrectionFields, sourceEntryFields } = require('./subscription-source-entries.js');
const {
  draftRevision, isDemoLicenseReference, metadataColumns, noteMarker, packDraftNotes,
  readDraftNotes, serializeDraftNotes, termColumns, validateDraftTerm,
} = require('./subscription-draft.validation.js');

const scopeLinks = {
  buh: ['buh_master', 'buh_id', eligibleBuh],
  division: ['divisions', 'division_id', eligibleDivision],
  department: ['departments', 'department_id', eligibleDepartment],
};

const savedFields = [
  's.id', 's.updated_at as updatedAt', 's.internal_notes as internalNotes',
  's.subscription_name as subscriptionName', 's.vendor_id as vendorId', 's.product_id as productId',
  's.buh_id as savedBuhId', 's.division_id as savedDivisionId', 's.department_id as departmentId',
  's.cost_center_id as costCenterId', 's.status',
];

const commercialFields = Object.entries(metadataColumns).map(([key, column]) => 's.' + column + ' as ' + key);
const dateTermFields = new Set(['billingStartDate', 'startDate', 'endDate', 'renewalDate']);

function termSelections(db, alias) {
  return Object.entries(termColumns).map(([key, column]) => dateTermFields.has(key)
    ? db.raw("DATE_FORMAT(" + alias + column + ", '%Y-%m-%d') as " + key)
    : alias + column + ' as ' + key);
}

function resolvedScope(row, metadata) {
  if (row.departmentId != null) return { scopeType: 'department', scopeId: row.departmentId };
  if (row.savedDivisionId != null) return { scopeType: 'division', scopeId: row.savedDivisionId };
  if (row.savedBuhId != null) return { scopeType: 'buh', scopeId: row.savedBuhId };
  return { scopeType: metadata.organizationWide === true ? 'organization' : 'unassigned', scopeId: null };
}

// Verified Monthly Cost comes only from the current financial history; the Source Monthly Estimate is the
// unverified workbook or entered amount for subscriptions not yet activated. A subscription never has both.
function monthlyCostFields(row, metadata, isSample) {
  if (row.currency != null) {
    let recurring = null;
    try {
      recurring = calculateRecordedRecurringCosts({ billingCycle: row.billingCycle, monthlyEquivalent: row.monthlyEquivalent,
        totalAmount: row.totalAmount, billingMonths: row.financialBillingMonths });
    } catch { recurring = null; }
    return {
      verifiedMonthlyCost: recurring ? { currency: row.currency, amount: recurring.monthlyEquivalentCost } : null,
      sourceMonthlyEstimate: null,
      costStatus: isSample ? 'sample' : recurring ? 'verified' : row.billingCycle === 'one_time' ? 'one_time' : 'missing',
    };
  }
  const { estimate, reason } = sourceMonthlyEstimate({ status: row.status, billingCycle: row.billingCycle, metadata, isDemo: isSample });
  return { verifiedMonthlyCost: null, sourceMonthlyEstimate: estimate, costStatus: estimate ? 'estimated' : reason };
}

const isSampleReference = value => typeof value === 'string' && /^SMP-/u.test(value);

// An activated domain keeps its verified invoice amount in verifiedDomainPurchase, not in financial history.
// SAMPLE (SMP-) domains show it labelled as sample; official reports never read this field.
function verifiedDomainCostFields(row, purchase, isSample) {
  let recurring = null;
  try {
    recurring = calculateRecordedRecurringCosts({ billingCycle: row.billingCycle, totalAmount: purchase.amount, billingMonths: null });
  } catch { recurring = null; }
  return {
    verifiedMonthlyCost: recurring ? { currency: purchase.currency, amount: recurring.monthlyEquivalentCost } : null,
    sourceMonthlyEstimate: null,
    costStatus: isSample ? 'sample' : recurring ? 'verified' : row.billingCycle === 'one_time' ? 'one_time' : 'missing',
  };
}

function toSubscription(row, { includeSourceIdentifier = false, includeInternalNotes = false, includePurchaseDraft = false,
  domainOnly = false, nonDomainOnly = false } = {}) {
  const { currency, totalAmount, monthlyEquivalent, financialBillingMonths, isSampleFinancial, internalNotes, updatedAt, savedBuhId, savedDivisionId, purchaseCategory,
    costCenterId, costCenterCode, costCenterName, costCenterStatus, costCenterArchived, ...subscription } = row;
  const { original, metadata } = readDraftNotes(internalNotes);
  const sourceIdentifier = metadata.provenance?.workbookSource?.values?.['Domain ID'];
  const sourceRecordType = metadata.provenance?.recordType;
  const provenance = metadata.provenance;
  const sourceEntries = nonDomainOnly || (domainOnly && includeSourceIdentifier) ? readSourceEntries(provenance) : [];
  const importedPurchase = row.status === 'draft' && isWorkbookPurchase(provenance);
  return {
    ...subscription,
    ...catalogFlags(subscription),
    ...(Object.hasOwn(subscription, 'autoRenewal') && {
      autoRenewal: subscription.autoRenewal == null ? null : Boolean(subscription.autoRenewal),
    }),
    ...(includeInternalNotes && { internalNotes: original ?? null }),
    ...((includePurchaseDraft || includeInternalNotes) && row.status === 'draft' && metadata.purchaseDraft
      && { purchaseDraft: metadata.purchaseDraft }),
    ...(!domainOnly && {
      costCenterId: costCenterId ?? null, costCenterCode: costCenterCode ?? null,
      costCenterName: costCenterName ?? null, costCenterStatus: costCenterStatus ?? null,
      ...(costCenterArchived && { costCenterArchived: true }),
    }),
    ...(isDemoLicenseReference(subscription.subscriptionReferenceId) && { isDemoLicense: true }),
    ...resolvedScope(row, metadata),
    cost: currency == null ? null : { currency, totalAmount, monthlyEquivalent,
      ...(financialBillingMonths != null && { billingMonths: financialBillingMonths }) },
    sourceCost: metadata.sourceCost ?? null,
    ...(domainOnly && metadata.verifiedDomainPurchase && { verifiedDomainPurchase: metadata.verifiedDomainPurchase }),
    ...(domainOnly && row.status === 'active' && currency == null && metadata.verifiedDomainPurchase
      ? verifiedDomainCostFields(row, metadata.verifiedDomainPurchase, isSampleReference(subscription.subscriptionReferenceId))
      : monthlyCostFields(row, metadata, Boolean(Number(isSampleFinancial)) || isDemoLicenseReference(subscription.subscriptionReferenceId))),
    ...(isSampleReference(subscription.subscriptionReferenceId) && { isSample: true }),
    sourceCostAttribution: metadata.provenance?.sourceCostAttribution ?? null,
    sourceScope: metadata.provenance?.sourceScope ?? null,
    expenseClassification: metadata.provenance?.expenseClassification ?? null,
    ...(sourceEntries.length > 0 && { sourceEntries }),
    ...(nonDomainOnly && !isDemoLicenseReference(subscription.subscriptionReferenceId)
      && canCorrectSourceEntries(provenance, row.status) && { canCorrectSourceEntries: true }),
    ...(importedPurchase && { importedPurchase: true }),
    ...(importedPurchase && includeSourceIdentifier && {
      openingPurchase: openingPurchaseSource(provenance, subscription.billingCycle),
    }),
    ...(includeSourceIdentifier && isSeatlessPurchase(purchaseCategory, provenance) && { seatlessPurchase: true }),
    ...(includeSourceIdentifier && purchaseCategory && { productCategoryName: purchaseCategory }),
    ...(includeSourceIdentifier && {
      sourceIdentifier: typeof sourceIdentifier === 'string' && sourceIdentifier.trim() ? sourceIdentifier : null,
      ...(['domain_tracking', 'website_tracking'].includes(sourceRecordType) && { sourceRecordType }),
    }),
    revision: draftRevision(row),
    ...(domainOnly && { domainId: row.id, domainName: row.subscriptionName }),
  };
}

function linkedCatalog(db) {
  return db('subscriptions as s')
    .innerJoin('vendors as v', 'v.id', 's.vendor_id')
    .innerJoin('products as p', join => join.on('p.id', '=', 's.product_id').andOn('p.vendor_id', '=', 's.vendor_id'));
}

function scopeCategory(query, { domainOnly, nonDomainOnly } = {}, categoryColumn = 'p.category_id') {
  if (!domainOnly && !nonDomainOnly) return query;
  if (domainOnly) {
    return query.innerJoin('product_categories as pc', 'pc.id', categoryColumn)
      .where('pc.category_name', 'Domain Registration');
  }
  return query.leftJoin('product_categories as pc', 'pc.id', categoryColumn)
    .where(category => category.whereNull(categoryColumn).orWhere('pc.category_name', '<>', 'Domain Registration'));
}

// Subscription-row variant. Retired SAMPLE domains stay archived for their immutable approval history but never
// appear in Domains (list, counts, filters, view, edit or workflow actions).
function scopeSubscriptions(query, options) {
  scopeCategory(query, options);
  if (options?.domainOnly) {
    query.whereRaw("NOT (s.status = 'archived' AND COALESCE(CAST(s.subscription_reference_id AS BINARY) LIKE 'SMP-%', FALSE))");
  }
  return query;
}

function currentTerms(query, db) {
  return query.leftJoin('subscription_terms as t', join => join.on('t.subscription_id', '=', 's.id')
    .andOn(db.raw("TRIM(t.status) = 'current'")));
}

function filterDomains(query, { q, vendorId, billingCycle, status }) {
  if (q) query.whereRaw("?? LIKE ? ESCAPE '!'", ['s.subscription_name', '%' + q.replace(/[!%_]/g, '!$&') + '%']);
  if (vendorId !== undefined) query.where('s.vendor_id', vendorId);
  if (billingCycle !== undefined) query.where('t.billing_cycle', billingCycle);
  if (status !== undefined) query.where('s.status', status);
  return query;
}

async function readDomainPage(db, filters, { hideEmployeeBuhCodes } = {}) {
  // Read totals and rows from the same snapshot when a draft changes concurrently.
  return db.transaction(async tx => {
    const scope = { domainOnly: true };
    const domains = currentTerms(scopeSubscriptions(linkedCatalog(tx), scope), tx);
    const { total: count } = await filterDomains(domains.clone(), filters).count({ total: 's.id' }).first();
    const total = Number(count);
    const { pageSize } = filters;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(filters.page, totalPages);
    const rows = await filterDomains(scopeSubscriptions(subscriptions(tx, hideEmployeeBuhCodes, false), scope), filters)
      .orderBy('s.subscription_name').orderBy('s.id').limit(pageSize).offset((page - 1) * pageSize);
    const vendors = await domains.select('v.id', 'v.vendor_name as name').count({ count: 's.id' })
      .count({ upcomingRenewals: tx.raw(
        "CASE WHEN t.renewal_date BETWEEN CURRENT_DATE AND DATE_ADD(CURRENT_DATE, INTERVAL 30 DAY) " +
        "AND s.status NOT IN ('cancelled', 'archived') THEN 1 END",
      ) })
      .groupBy('v.id', 'v.vendor_name').orderBy('v.vendor_name').orderBy('v.id');
    return {
      items: rows.map(row => toSubscription(row, { domainOnly: true })),
      pagination: { page, pageSize, total, totalPages },
      summary: {
        total: vendors.reduce((sum, row) => sum + Number(row.count), 0),
        upcomingRenewals: vendors.reduce((sum, row) => sum + Number(row.upcomingRenewals), 0),
        byVendor: vendors.map(row => ({ id: row.id, name: row.name, count: Number(row.count) })),
      },
    };
  }, { isolationLevel: 'repeatable read' });
}

async function readCatalog(db, options) {
  const rows = await scopeCategory(db('products as p'), options)
    .innerJoin('vendors as v', 'v.id', 'p.vendor_id')
    .select('v.id as vendorId', 'v.vendor_name as vendorName', 'v.status as vendorStatus',
      'p.id as productId', 'p.product_name as productName', 'p.status as productStatus',
      ...(!options?.domainOnly ? ['p.default_billing_type as defaultBillingType',
        'p.default_license_type_id as defaultLicenseTypeId', 'lt.name as defaultLicenseTypeName'] : []))
    .modify(query => {
      if (!options?.domainOnly) query.leftJoin('license_types as lt', 'lt.id', 'p.default_license_type_id');
    })
    .orderBy('v.vendor_name').orderBy('v.id').orderBy('p.product_name').orderBy('p.id');
  const vendors = new Map();
  const products = rows.map(row => {
    vendors.set(row.vendorId, { id: row.vendorId, vendorName: row.vendorName, status: row.vendorStatus });
    const { defaultBillingType, defaultLicenseTypeId, defaultLicenseTypeName } = row;
    return { id: row.productId, vendorId: row.vendorId, productName: row.productName, status: row.productStatus,
      ...(!options?.domainOnly && { defaultBillingType, defaultLicenseTypeId, defaultLicenseTypeName }) };
  });
  const catalog = { vendors: [...vendors.values()], products };
  if (options?.domainOnly && !options.includeContactChoices) return catalog;
  const [costCenters, owners, responsibleManagers, buhs, divisions, departments] = await Promise.all([
    options?.domainOnly ? [] : db('cost_centers as c').modify(eligibleCostCenter, 'c')
      .select('c.id', 'c.department_id as departmentId', 'c.cost_center_code as costCenterCode',
        'c.cost_center_name as costCenterName', 'c.status').orderBy(['c.department_id', 'c.cost_center_name', 'c.id']),
    options?.includeContactChoices ? db('employees').where({ is_active: true }).whereNull('exit_date')
      .select('id', 'full_name as fullName').orderBy(['full_name', 'id']) : [],
    options?.includeContactChoices ? managerAccounts(db).select('u.id', 'e.full_name as fullName')
      .orderBy(['e.full_name', 'u.id']) : [],
    db('buh_master as b').whereNull('b.archived_at')
      .select('b.id', db.raw(buhDisplayLabelSql(db, { hideEmployeeCodes: options?.hideEmployeeCodes === true }) + ' as buhName'))
      .orderBy(['buhName', 'b.id']),
    db('divisions').whereNull('archived_at').select('id', 'division_name as divisionName', 'buh_id as buhId').orderBy(['division_name', 'id']),
    db('departments as d').leftJoin('divisions as v', 'v.id', 'd.division_id').whereNull('d.archived_at')
      .select('d.id', 'd.department_name as departmentName', 'd.division_id as divisionId', 'v.buh_id as buhId')
      .orderBy(['d.department_name', 'd.id']),
  ]);
  return { ...catalog, costCenters, owners, responsibleManagers, registerFilters: { buhs, divisions, departments } };
}

const ownerScopeColumns = { buh: 'eligible_division.buh_id', division: 'd.division_id', department: 'e.department_id' };

function activeOwners(db, scopeType, scopeId) {
  const query = db('employees as e').where('e.is_active', true).whereNull('e.exit_date');
  if (Object.hasOwn(ownerScopeColumns, scopeType)) {
    query.join('departments as d', 'd.id', 'e.department_id').modify(eligibleDepartment, 'd')
      .where(ownerScopeColumns[scopeType], scopeId);
  }
  return query;
}

function ownerChoices(db, scopeType, scopeId, hideEmployeeCodes) {
  const query = activeOwners(db, scopeType, scopeId).select('e.id', 'e.full_name as fullName');
  if (scopeType === undefined) return query;
  if (scopeType === 'organization') {
    const eligiblePaths = db('departments as d').modify(eligibleDepartment, 'd')
      .select('d.id', 'd.division_id', 'eligible_division.buh_id').as('owner_scope');
    query.leftJoin(eligiblePaths, 'owner_scope.id', 'e.department_id')
      .select('owner_scope.id as departmentId', 'owner_scope.division_id as divisionId', 'owner_scope.buh_id as buhId');
  } else {
    query.select('e.department_id as departmentId', 'd.division_id as divisionId', 'eligible_division.buh_id as buhId');
  }
  if (!hideEmployeeCodes) query.select('e.employee_code as employeeCode');
  return query;
}

function activeCatalogProducts(db, options) {
  return scopeCategory(db('products as p'), options).innerJoin('vendors as v', 'v.id', 'p.vendor_id')
    .where({ 'p.status': 'active', 'v.status': 'active' });
}

async function readCatalogChoices(db, { kind, q, page, parentId, scopeType, scopeId }, options) {
  const pagination = { page, hasNext: false };
  if (['owners', 'responsibleManagers'].includes(kind) && !options.includeContactChoices) {
    return { items: [], pagination };
  }

  const hideEmployeeCodes = options.hideEmployeeBuhCodes || Boolean(scopeType && options.hideEmployeeCodes);
  const sources = {
    vendors: () => ({
      query: db('vendors as v').where('v.status', 'active').modify(query => {
        hidePlaceholderVendors(query);
        if (options.domainOnly) {
          query.whereExists(scopeCategory(db('products as p').select('p.id'), options)
            .whereColumn('p.vendor_id', 'v.id').where('p.status', 'active'));
        }
      }).select('v.id', 'v.vendor_name as vendorName'),
      id: 'v.id', name: 'v.vendor_name', code: 'v.vendor_code',
    }),
    products: () => ({
      query: activeCatalogProducts(db, options).modify(query => {
        hidePlaceholderVendors(hidePlaceholderProducts(query));
        if (parentId !== undefined) query.where('p.vendor_id', parentId);
      }).select('p.id', 'p.product_name as productName', 'p.vendor_id as vendorId',
          ...(parentId === undefined ? ['v.vendor_name as vendorName'] : []),
          ...(!options.domainOnly ? ['p.default_billing_type as defaultBillingType'] : [])),
      id: 'p.id', name: 'p.product_name',
    }),
    owners: () => ({
      query: ownerChoices(db, scopeType, scopeId, hideEmployeeCodes),
      id: 'e.id', name: 'e.full_name', code: 'e.employee_code', email: 'e.work_email',
    }),
    responsibleManagers: () => ({
      query: managerAccounts(db).select('u.id', 'e.full_name as fullName'),
      id: 'u.id', name: 'e.full_name', code: 'e.employee_code',
    }),
    costCenters: () => ({
      query: db('cost_centers as c').where('c.department_id', parentId).modify(eligibleCostCenter, 'c')
        .select('c.id', 'c.cost_center_code as costCenterCode', 'c.cost_center_name as costCenterName', 'c.status'),
      id: 'c.id', name: 'c.cost_center_name', code: 'c.cost_center_code',
    }),
  };
  const source = sources[kind]();
  if (q) {
    const pattern = '%' + q.replace(/[!%_]/gu, '!$&') + '%';
    const hideCode = hideEmployeeCodes && source.code === 'e.employee_code';
    source.query.where(function matchChoice() {
      this.whereRaw("?? LIKE ? ESCAPE '!'", [source.name, pattern]);
      if (source.code && !hideCode) this.orWhereRaw("?? LIKE ? ESCAPE '!'", [source.code, pattern]);
      if (source.email) this.orWhereRaw("?? LIKE ? ESCAPE '!'", [source.email, pattern]);
      if (/^[1-9]\d{0,9}$/u.test(q) && Number(q) <= 4294967295) this.orWhere(source.id, Number(q));
    });
  }
  const size = 25;
  const rows = await source.query.orderBy(source.name).orderBy(source.id).limit(size + 1).offset((page - 1) * size);
  return { items: rows.slice(0, size), pagination: { page, hasNext: rows.length > size } };
}

function managerAccounts(db) {
  return activeUsers(db, 'it_manager', 'subscriptions.view');
}

function subscriptions(db, hideEmployeeBuhCodes, includeCostCenters = true) {
  const query = currentTerms(linkedCatalog(db), db)
    .leftJoin('departments as d', 'd.id', 's.department_id')
    // Resolve inherited ownership at read time, including later Division assignments.
    .leftJoin('divisions as div', 'div.id',
      db.raw('CASE WHEN s.department_id IS NOT NULL THEN d.division_id ELSE s.division_id END'))
    .leftJoin('buh_master as b', 'b.id',
      db.raw('CASE WHEN s.department_id IS NOT NULL OR s.division_id IS NOT NULL THEN div.buh_id ELSE s.buh_id END'))
    .leftJoin('employees as h', 'h.id', 'b.head_employee_id')
    .leftJoin('subscription_financial_history as f', 'f.id', currentFinancialRecord(db))
    .select(
      ...savedFields, 's.subscription_reference_id as subscriptionReferenceId', 'v.vendor_name as vendorName',
      'p.product_name as productName', 't.billing_cycle as billingCycle', 't.plan_name as planName',
      'f.currency', 'f.total_amount as totalAmount',
      'f.billing_months as financialBillingMonths',
      'f.monthly_equivalent as monthlyEquivalent', db.raw('?? AS isSampleFinancial', [demoCondition(db)]),
      'b.id as buhId', 'h.full_name as buhHeadName',
      'div.id as divisionId', 'div.division_name as divisionName', 'd.department_name as departmentName',
      db.raw("DATE_FORMAT(t.renewal_date, '%Y-%m-%d') as renewalDate"),
    );
  if (includeCostCenters) {
    query.leftJoin('cost_centers as cc', 'cc.id', 's.cost_center_id')
      .leftJoin('employees as owner', 'owner.id', 's.owner_employee_id')
      .select('cc.cost_center_code as costCenterCode', 'cc.cost_center_name as costCenterName',
        'cc.status as costCenterStatus', 'owner.full_name as ownerName');
  }
  if (hideEmployeeBuhCodes) {
    return query.leftJoin('employees as buh_reference', 'buh_reference.employee_code', 'b.buh_code')
      .select(db.raw('CASE WHEN buh_reference.id IS NULL THEN b.buh_code ELSE NULL END AS buhCode'));
  }
  return query.select('b.buh_code as buhCode');
}

function regularSubscriptions(db, query, { archivedOnly, filters }) {
  scopeCategory(query, { nonDomainOnly: true });
  if (archivedOnly) query.where('s.status', 'archived');
  else query.where('s.status', '<>', 'archived');
  if (filters) {
    const { status, ...scope } = filters;
    filterDashboardSubscriptions(db, query, { ...scope, ...(archivedOnly ? {} : { status }) }, db.raw('UTC_DATE()'));
  }
  return query;
}

function registerMetadata(db) {
  // The marker can appear in a prior note. Only the validated JSON after its final occurrence is searchable.
  const body = db.raw('RIGHT(??, NULLIF(LOCATE(REVERSE(?), REVERSE(??)), 0) - 1)',
    ['s.internal_notes', noteMarker, 's.internal_notes']);
  return db.raw('IF(JSON_VALID(??), ??, JSON_OBJECT())', [body, body]);
}

function filterRegisterSearch(query, db, q, hideEmployeeBuhCodes) {
  const term = '%' + q.replace(/[!%_]/g, '!$&') + '%';
  const match = "CONVERT(?? USING utf8mb4) COLLATE utf8mb4_0900_as_ci LIKE ? ESCAPE '!'";
  const metadata = registerMetadata(db);
  const jsonText = (record, key) => db.raw('JSON_UNQUOTE(JSON_EXTRACT(??, ?))', [record, key]);
  const buhCode = hideEmployeeBuhCodes
    ? db.raw('CASE WHEN buh_reference.id IS NULL THEN b.buh_code END') : db.ref('b.buh_code');
  const buhLabel = db.raw("CASE WHEN b.id IS NOT NULL THEN COALESCE(NULLIF(CONCAT_WS(' — ', h.full_name, ??), ''), 'Head unavailable') " +
    "WHEN div.id IS NOT NULL OR d.id IS NOT NULL THEN 'Pending ownership' WHEN ?? = 'true' THEN 'Organization-wide' ELSE 'Not scoped' END",
  [buhCode, jsonText(metadata, '$.organizationWide')]);
  const cost = db.raw("CASE WHEN f.currency IS NOT NULL THEN CONCAT_WS(' ', f.currency, FORMAT(f.total_amount, 2, 'en_IN')) " +
    "WHEN ?? IS NOT NULL AND ?? IS NOT NULL THEN CONCAT_WS(' ', ??, FORMAT(??, 2, 'en_IN')) ELSE 'Not available' END", [
    jsonText(metadata, '$.sourceCost.currency'), jsonText(metadata, '$.sourceCost.monthlyAmount'),
    jsonText(metadata, '$.sourceCost.currency'), jsonText(metadata, '$.sourceCost.monthlyAmount'),
  ]);
  const fields = [
    's.id', 's.subscription_reference_id', 's.subscription_name', 'v.vendor_name', 'p.product_name', buhLabel,
    db.raw("COALESCE(div.division_name, 'Not scoped')"), db.raw("COALESCE(d.department_name, 'Not scoped')"),
    db.raw("COALESCE(REPLACE(t.billing_cycle, '_', ' '), 'Not available')"),
    db.raw("COALESCE(DATE_FORMAT(t.renewal_date, '%Y-%m-%d'), 'Not set')"), db.raw("REPLACE(s.status, '_', ' ')"),
    db.raw("COALESCE(NULLIF(??, 'null'), 'Not provided')", [jsonText(metadata, '$.provenance.expenseClassification')]),
    cost, 'f.monthly_equivalent', jsonText(metadata, '$.sourceCost.equivalentCurrency'), jsonText(metadata, '$.sourceCost.equivalentAmount'),
  ];

  const entries = db.select(db.raw('1')).from(db.raw("JSON_TABLE(??, '$.provenance.workbookSources[*]' " +
    "COLUMNS (entry JSON PATH '$')) AS source_rows", [metadata]))
    .whereRaw("JSON_TYPE(JSON_EXTRACT(source_rows.entry, '$.sourceKey')) = 'STRING'")
    .whereRaw("JSON_UNQUOTE(JSON_EXTRACT(source_rows.entry, '$.sourceKey')) <> ''")
    .whereRaw("JSON_TYPE(JSON_EXTRACT(source_rows.entry, '$.values')) = 'OBJECT'");
  const paths = ['$.sourceKey', ...Object.values(sourceEntryFields).map(label => '$.values.' + JSON.stringify(label))];
  entries.where(group => {
    for (const path of paths) {
      group.orWhere(entry => entry.whereRaw("JSON_TYPE(JSON_EXTRACT(source_rows.entry, ?)) IN ('STRING', 'INTEGER', 'DOUBLE', 'DECIMAL')", [path])
        .whereRaw(match, [jsonText('source_rows.entry', path), term]));
    }
  });
  const corrections = db.select(db.raw('1')).from(db.raw("JSON_TABLE(??, '$.provenance.sourceEntryCorrections[*]' " +
    "COLUMNS (entry JSON PATH '$')) AS corrected_rows", [metadata])).where(group => {
    for (const field of searchableCorrectionFields) {
      const path = '$.' + field;
      group.orWhere(row => row.whereRaw("JSON_TYPE(JSON_EXTRACT(corrected_rows.entry, ?)) = 'STRING'", [path])
        .whereRaw(match, [jsonText('corrected_rows.entry', path), term]));
    }
  });
  return query.where(group => {
    for (const field of fields) group.orWhereRaw(match, [field, term]);
    group.orWhereExists(entries).orWhereExists(corrections);
  });
}

const registerColumns = {
  id: 's.id', subscriptionName: 's.subscription_name', vendorName: 'v.vendor_name',
  productName: 'p.product_name', renewalDate: 't.renewal_date', status: 's.status',
};

function filterRegister(query, filters) {
  if (filters.productId !== undefined) query.where('s.product_id', filters.productId);
  if (filters.planName) {
    query.whereRaw("?? LIKE ? ESCAPE '!'", ['t.plan_name', '%' + filters.planName.replace(/[!%_]/g, '!$&') + '%']);
  }
  if (filters.billingCycle) query.where('t.billing_cycle', filters.billingCycle);
  if (filters.renewalFrom) query.where('t.renewal_date', '>=', filters.renewalFrom);
  if (filters.renewalTo) query.where('t.renewal_date', '<=', filters.renewalTo);
  if (filters.costCurrency) query.where('f.currency', filters.costCurrency);
  if (filters.minCost !== undefined) query.where('f.total_amount', '>=', filters.minCost);
  if (filters.maxCost !== undefined) query.where('f.total_amount', '<=', filters.maxCost);
}

async function registerSeatCounts(db, ids) {
  const occupied = occupiedLicenseSeats(db).whereIn('license_pool_id',
    db('subscription_license_pools').select('id').whereIn('subscription_id', ids));
  const rows = await db('subscription_license_pools as pool')
    .join('license_types as lt', 'lt.id', 'pool.license_type_id')
    .leftJoin(occupied, 'occupied.license_pool_id', 'pool.id')
    .whereIn('pool.subscription_id', ids).where({ 'pool.status': 'active', 'lt.status': 'active' })
    .groupBy('pool.subscription_id').select('pool.subscription_id as subscriptionId',
      db.raw('SUM(pool.purchased_quantity) AS purchasedSeats'),
      db.raw('COALESCE(SUM(occupied.assigned), 0) AS allocatedSeats'),
      db.raw('SUM(pool.purchased_quantity) - COALESCE(SUM(occupied.seats), 0) AS availableSeats'));
  return new Map(rows.map(({ subscriptionId, purchasedSeats, allocatedSeats, availableSeats }) =>
    [subscriptionId, { purchasedSeats: Number(purchasedSeats), allocatedSeats: Number(allocatedSeats),
      availableSeats: Number(availableSeats) }]));
}

async function readRegisterPage(db, { q, page: requested, pageSize, sort, direction, filters = {} }, options) {
  return db.transaction(async tx => {
    const needsAmounts = Boolean(q || filters.costCurrency);
    const candidates = regularSubscriptions(tx, needsAmounts
      ? subscriptions(tx, options.hideEmployeeBuhCodes, false).clearSelect() : linkedCatalog(tx), options);
    if (!needsAmounts && (sort === 'renewalDate' || filters.planName || filters.billingCycle || filters.renewalFrom || filters.renewalTo)) {
      currentTerms(candidates, tx);
    }
    if (q) filterRegisterSearch(candidates, tx, q, options.hideEmployeeBuhCodes);
    filterRegister(candidates, filters);
    const { total: count } = await candidates.clone().count({ total: 's.id' }).first();
    const total = Number(count);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requested, totalPages);
    const pagination = { page, pageSize, total, totalPages };
    if (!total) return { items: [], pagination };

    candidates.select('s.id').orderBy(registerColumns[sort], direction);
    if (sort !== 'id') candidates.orderBy('s.id');
    const keys = await candidates.limit(pageSize).offset((page - 1) * pageSize);
    // Apply LIMIT to the key set before resolving prices and source entries for the ordinary register view.
    const ids = keys.map(key => key.id);
    const rows = await subscriptions(tx, options.hideEmployeeBuhCodes).whereIn('s.id', ids);
    const seats = await registerSeatCounts(tx, ids);
    const byId = new Map(rows.map(row => [row.id, {
      ...toSubscription(row, { nonDomainOnly: true }), ...seats.get(row.id),
    }]));
    return { items: keys.map(({ id }) => byId.get(id)), pagination };
  }, { isolationLevel: 'repeatable read' });
}

async function readItem(db, id, options) {
  const query = scopeSubscriptions(subscriptions(db, options?.hideEmployeeBuhCodes, !options?.domainOnly), options)
    .select(...commercialFields, ...termSelections(db, 't.'));
  if (options?.domainOnly || options?.nonDomainOnly) query.select('pc.category_name as purchaseCategory');
  query.leftJoin('users as manager', 'manager.id', 's.responsible_it_manager_user_id')
    .leftJoin('employees as manager_employee', 'manager_employee.id', 'manager.employee_id')
    .leftJoin('users as creator', 'creator.id', 's.created_by')
    .leftJoin('employees as creator_employee', 'creator_employee.id', 'creator.employee_id')
    .select('manager_employee.full_name as responsibleManagerName', 's.created_by as createdBy',
      'creator_employee.full_name as createdByName', 's.created_at as createdAt');
  if (options?.domainOnly) {
    query.leftJoin('employees as owner', 'owner.id', 's.owner_employee_id').select('owner.full_name as ownerName');
  } else {
    const singleType = db('subscription_license_pools as pool')
      .leftJoin('license_types as lt', 'lt.id', 'pool.license_type_id')
      .whereColumn('pool.subscription_id', 's.id').where('pool.status', 'active').havingRaw('COUNT(*) = 1');
    query.select(db.raw('cc.archived_at IS NOT NULL AS costCenterArchived'),
      'p.default_license_type_id as defaultLicenseTypeId',
      singleType.clone().min('pool.license_type_id').as('licenseTypeId'),
      singleType.clone().min('lt.name').as('licenseTypeName'));
  }
  const row = await query.where('s.id', id).first();
  return row ? toSubscription(row, options) : null;
}

async function lockVendors(transaction, ids) {
  const vendors = await transaction('vendors').whereIn('id', [...new Set(ids)])
    .select('id', 'status', 'vendor_name').orderBy('id').forUpdate();
  return new Map(vendors.map(vendor => [vendor.id, vendor]));
}

async function checkCatalog(transaction, vendors, draft, previous, options = {}) {
  const { importEntry, domainOnly, nonDomainOnly } = options;
  const vendor = vendors.get(draft.vendorId);
  if (!vendor || (previous?.vendorId !== draft.vendorId && vendor.status !== 'active')) {
    throw new AuthError(400, 'INVALID_SUBSCRIPTION_VENDOR', 'Select an active vendor.');
  }
  const products = scopeCategory(transaction('products'), options, 'products.category_id')
    .where({ 'products.id': draft.productId, 'products.vendor_id': draft.vendorId });
  const product = await products.first('products.id', 'products.status', 'products.product_name').forShare();
  if (!product || (previous?.productId !== draft.productId && product.status !== 'active')) {
    const category = domainOnly ? 'Domain Registration ' : nonDomainOnly ? 'non-domain ' : '';
    throw new AuthError(400, 'INVALID_SUBSCRIPTION_PRODUCT',
      'Select an active ' + category + 'product belonging to the selected vendor.');
  }
  if ((importEntry?.expectedVendorName && vendor.vendor_name !== importEntry.expectedVendorName)
    || (importEntry?.expectedProductName && product.product_name !== importEntry.expectedProductName)) {
    throw new AuthError(409, 'SUBSCRIPTION_IMPORT_CATALOG_CHANGED', 'The approved vendor or product identity no longer matches.');
  }
}

async function checkScope(transaction, draft, previousScope, expectedDivisionId) {
  const link = scopeLinks[draft.scopeType];
  const fields = { buh_id: null, division_id: null, department_id: null };
  if (link) {
    const [table, column, eligibleScope] = link;
    const query = transaction(table).where(table + '.id', draft.scopeId);
    const sameScope = previousScope?.scopeType === draft.scopeType && previousScope.scopeId === draft.scopeId;
    if (!sameScope) query.modify(eligibleScope, table);
    const scope = await query.first(table + '.*').forShare();
    if (!scope) {
      throw new AuthError(400, 'INVALID_SUBSCRIPTION_SCOPE', 'Select an available ' + draft.scopeType + '.');
    }
    const matchedDivisionId = draft.scopeType === 'division' ? scope.id : scope.division_id;
    if (expectedDivisionId != null && expectedDivisionId !== matchedDivisionId) {
      throw new AuthError(409, 'SUBSCRIPTION_IMPORT_SCOPE_CHANGED', 'The selected department is no longer in the expected Division.');
    }
    fields[column] = draft.scopeId;
  } else if (expectedDivisionId != null) {
    throw new AuthError(409, 'SUBSCRIPTION_IMPORT_SCOPE_CHANGED', 'The approved draft requires a Division link.');
  }
  return fields;
}

async function resolveCostCenter(transaction, draft, departmentId, previous) {
  const previousId = previous?.costCenterId ?? null;
  const id = Object.hasOwn(draft, 'costCenterId') ? draft.costCenterId : previousId;
  if (id === null) return null;

  const invalid = () => new AuthError(400, 'INVALID_SUBSCRIPTION_COST_CENTER',
    'Select an active Cost Center in the selected department, or clear the Cost Center.');
  if (departmentId === null) throw invalid();
  if (id === previousId && departmentId === previous.departmentId) return id;

  // A new assignment holds a shared lock so it cannot race with deactivation
  // or moving the Cost Center to another department.
  const center = await transaction('cost_centers')
    .where({ 'cost_centers.id': id, 'cost_centers.department_id': departmentId })
    .modify(eligibleCostCenter, 'cost_centers').first('cost_centers.id').forShare();
  if (!center) throw invalid();
  return id;
}

async function rejectDuplicate(transaction, draft, existingId, allScopes = false) {
  const matches = await transaction('subscriptions as s').select(savedFields)
    .where({ 's.vendor_id': draft.vendorId, 's.product_id': draft.productId })
    .whereRaw('TRIM(??) = ?', ['s.subscription_name', draft.subscriptionName]);
  const duplicate = matches.some(row => {
    if (row.id === existingId) return false;
    const scope = resolvedScope(row, readDraftNotes(row.internalNotes).metadata);
    return allScopes || (scope.scopeType === draft.scopeType && scope.scopeId === draft.scopeId);
  });
  if (duplicate) {
    throw new AuthError(409, 'SUBSCRIPTION_ALREADY_EXISTS', 'A subscription with this name and catalog selection already exists. Open the existing record.');
  }
}

function storedFields(values, columns) {
  return Object.fromEntries(Object.entries(columns).filter(([key]) => Object.hasOwn(values, key))
    .map(([key, column]) => [column, values[key]]));
}

async function subscriptionMetadata(db, input, previous, validateOwnerScope = false, scopeChanged = false) {
  const { responsibleManagerUserId, subscriptionReferenceId } = input;
  const ownerEmployeeId = Object.hasOwn(input, 'ownerEmployeeId') ? input.ownerEmployeeId
    : scopeChanged ? previous?.ownerEmployeeId : undefined;
  if (ownerEmployeeId != null && (ownerEmployeeId !== previous?.ownerEmployeeId || scopeChanged)) {
    const ownerScope = validateOwnerScope && Object.hasOwn(ownerScopeColumns, input.scopeType) ? input.scopeType : undefined;
    const owner = await activeOwners(db, ownerScope, input.scopeId).where('e.id', ownerEmployeeId).first('e.id').forShare();
    if (!owner) {
      if (ownerScope) {
        throw new AuthError(400, 'INVALID_SUBSCRIPTION_OWNER_SCOPE', 'Select an active subscription owner in the chosen organization scope.');
      }
      throw new AuthError(400, 'INVALID_SUBSCRIPTION_OWNER', 'Select an active subscription owner.');
    }
  }
  if (responsibleManagerUserId != null && responsibleManagerUserId !== previous?.responsibleManagerUserId &&
    !await managerAccounts(db).where('u.id', responsibleManagerUserId).first('u.id').forShare()) {
    throw new AuthError(400, 'INVALID_SUBSCRIPTION_MANAGER', 'Select an active IT Manager account.');
  }
  if (subscriptionReferenceId !== undefined && subscriptionReferenceId !== previous?.subscriptionReferenceId &&
    (isDemoLicenseReference(subscriptionReferenceId?.toUpperCase()) || isDemoLicenseReference(previous?.subscriptionReferenceId))) {
    throw new AuthError(400, 'INVALID_SUBSCRIPTION_REFERENCE', 'Use a subscription reference outside the reserved demo prefix.');
  }
  return storedFields(input, metadataColumns);
}

function configuredTerm(term) {
  return Object.keys(termColumns).some(key => key === 'autoRenewal' ? Boolean(term[key]) : term[key] != null);
}

function changedTerm(input, previous) {
  const changed = {};
  for (const key of Object.keys(termColumns)) {
    if (!Object.hasOwn(input, key)) continue;
    const saved = key === 'autoRenewal' ? Boolean(previous?.[key]) : previous?.[key] ?? null;
    if (input[key] !== saved) changed[key] = input[key];
  }
  return changed;
}

function metadataAuditSnapshot(item, notes = item.internalNotes) {
  return { ...Object.fromEntries(Object.keys(metadataColumns).map(key => [key, item[key] ?? null])),
    internalNotes: notes ?? null };
}

function privateAuditSnapshot(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) =>
    [key, value != null && ['externalVendorAccountId', 'internalNotes', 'vendorPortalUrl'].includes(key) ? '[REDACTED]' : value]));
}

function draftAuditSnapshot(item) {
  return {
    subscriptionName: item.subscriptionName, vendorId: item.vendorId, productId: item.productId,
    billingCycle: item.billingCycle ?? null, scopeType: item.scopeType, scopeId: item.scopeId ?? null,
    costCenterId: item.costCenterId ?? null, status: item.status, sourceCost: item.sourceCost ?? null,
    purchaseDraft: item.purchaseDraft ?? null, ...metadataAuditSnapshot(item),
    ...Object.fromEntries(Object.keys(termColumns).slice(1).map(key => [key, item[key] ?? null])),
  };
}

function changedAuditValues(previous, next) {
  const keys = [...new Set([...Object.keys(previous), ...Object.keys(next)])];
  const changed = keys.filter(key => JSON.stringify(previous[key] ?? null) !== JSON.stringify(next[key] ?? null));
  return {
    previousValues: privateAuditSnapshot(Object.fromEntries(changed.map(key => [key, previous[key] ?? null]))),
    newValues: privateAuditSnapshot(Object.fromEntries(changed.map(key => [key, next[key] ?? null]))),
  };
}

async function insertDraft(transaction, draft, vendors, options, importEntry) {
  validateDraftTerm(draft);
  await checkCatalog(transaction, vendors, draft, undefined, { ...options, importEntry });
  const scope = await checkScope(transaction, draft, undefined, importEntry?.expectedDivisionId);
  const costCenterId = await resolveCostCenter(transaction, draft, scope.department_id);
  await rejectDuplicate(transaction, draft, null, Boolean(importEntry));
  const metadata = await subscriptionMetadata(transaction, draft, undefined, !importEntry && (options?.nonDomainOnly || options?.domainOnly));
  const [id] = await transaction('subscriptions').insert({
    subscription_name: draft.subscriptionName, vendor_id: draft.vendorId, product_id: draft.productId,
    ...scope, ...metadata, ...(costCenterId !== null && { cost_center_id: costCenterId }),
    status: 'draft', internal_notes: packDraftNotes(draft, null, importEntry?.provenance),
    created_by: options?.userId ?? null,
  });
  if (configuredTerm(draft) || (!importEntry && (options?.nonDomainOnly || options?.domainOnly))) {
    await transaction('subscription_terms').insert({ subscription_id: id, ...storedFields(draft, termColumns) });
  }
  const item = await readItem(transaction, id, { ...options, includePurchaseDraft: true, includeInternalNotes: Object.hasOwn(draft, 'internalNotes') });
  if (!item || item.status !== 'draft' || item.vendorId !== draft.vendorId || item.productId !== draft.productId
      || item.scopeType !== draft.scopeType || item.scopeId !== draft.scopeId || item.billingCycle !== draft.billingCycle
      || (item.costCenterId ?? null) !== costCenterId
      || (draft.ownerEmployeeId != null && item.ownerEmployeeId !== draft.ownerEmployeeId)
      || (importEntry?.expectedDivisionId && item.divisionId !== importEntry.expectedDivisionId)) {
    throw new AuthError(409, 'SUBSCRIPTION_SAVE_CONFLICT', 'The saved draft did not match the confirmed selection.');
  }
  if (options?.userId != null) await writeAuditEvent(transaction, {
    actorUserId: options.userId, module: 'subscriptions', action: 'draft_created', recordId: id,
    newValues: privateAuditSnapshot(draftAuditSnapshot(item)), ipAddress: options.ipAddress,
    remarks: importEntry ? 'Subscription draft created from an approved import source.' : 'Subscription draft created.',
  });
  return item;
}

async function hasDownstreamRecords(transaction, id, includeInvoices = true) {
  function relatedRows(table) {
    const rows = transaction(table + ' as child').select('child.id');
    return FINANCIAL_TABLES.includes(table) ? officialOnly(rows, 'child') : rows;
  }
  const termRecord = table => relatedRows(table)
    .join('subscription_terms as term', 'term.id', 'child.subscription_term_id')
    .whereColumn('term.subscription_id', 's.id');
  const subscriptionRecord = table => relatedRows(table).whereColumn('child.subscription_id', 's.id');
  return Boolean(await transaction('subscriptions as s').where('s.id', id).where(function () {
    this.whereExists(termRecord('subscription_financial_history'))
      .orWhereExists(termRecord('subscription_renewals'))
      .orWhereExists(subscriptionRecord('subscription_cost_allocation_rules'))
      .orWhereExists(subscriptionRecord('subscription_cost_allocations'))
      .orWhereExists(subscriptionRecord('subscription_license_pools'));
    if (includeInvoices) this.orWhereExists(subscriptionRecord('subscription_invoices'));
  }).first('s.id'));
}

function currentTerm(transaction, id) {
  return transaction('subscription_terms').where('subscription_id', id)
    .whereRaw("TRIM(status) = 'current'");
}

async function updateTerm(transaction, id, current, amendedTerm, changes) {
  if (!Object.keys(changes).length) return;
  const fields = storedFields(changes, termColumns);
  if (!current) {
    await transaction('subscription_terms').insert({ subscription_id: id, ...fields });
  } else {
    // Keep a cleared draft term for reference when no current configuration is left.
    await transaction('subscription_terms').where('id', current.id)
      .update(configuredTerm(amendedTerm) ? fields : { status: 'superseded' });
  }
}

function bumpRevision(db) {
  return db.raw('GREATEST(UTC_TIMESTAMP(3), DATE_ADD(updated_at, INTERVAL 1000 MICROSECOND))');
}

async function purchasePolicyReadiness(db, imported) {
  try {
    const policy = await readPolicy(db);
    if (!policy) return { policyState: 'unconfigured' };
    if (policy.mode === 'disabled') {
      return { policyState: imported ? 'review_disabled' : 'configured', policyMode: policy.mode };
    }
    const approvers = await eligibleAdmins(db, { configured: true });
    return { policyState: approvers.length ? 'configured' : 'missing_approvers', policyMode: policy.mode,
      adminDirectActivation: !imported && policy.adminDirectActivation === true };
  } catch (error) {
    if (error.code !== 'APPROVAL_POLICY_INVALID') throw error;
    return { policyState: 'invalid' };
  }
}

function createSubscriptionRepository(database = getDatabase) {
  const isolation = { isolationLevel: 'read committed' };
  return {
    async list(options = {}) {
      const db = database();
      const query = regularSubscriptions(db, subscriptions(db, options.hideEmployeeBuhCodes), options);
      return (await query.orderBy('s.subscription_name').orderBy('s.id'))
        .map(row => toSubscription(row, { nonDomainOnly: true }));
    },
    listPage: (page, options) => readRegisterPage(database(), page, options),
    listDomains: (filters, options) => readDomainPage(database(), filters, options),
    catalog: options => readCatalog(database(), options),
    catalogChoices: (criteria, options) => readCatalogChoices(database(), criteria, options),
    domainCatalog: options => readCatalog(database(), { ...options, domainOnly: true }),
    async purchaseApprovalOptions(requesterId) {
      const db = database();
      try {
        const policy = await readPolicy(db);
        const approvers = policy && policy.mode !== 'disabled' ? await eligibleAdmins(db, { configured: true }) : [];
        return { policy, hasApprovers: approvers.length > 0,
          canReview: approvers.some(({ id }) => String(id) !== String(requesterId)) };
      } catch (error) {
        // Keep Draft editing available if the saved policy cannot be read.
        if (error.code === 'APPROVAL_POLICY_INVALID') return { policy: null, hasApprovers: false, canReview: false };
        throw error;
      }
    },
    lookups: (kind, filters, options) => readLookups(database(), kind, filters, options),
    async get(id, options) {
      const db = database();
      let item = await readItem(db, id, { ...options, includeSourceIdentifier: true });
      if (!item) return null;
      if (options?.nonDomainOnly) {
        const seats = await registerSeatCounts(db, [item.id]);
        item = { ...item, ...seats.get(item.id) };
      }
      if (!readinessStatuses.has(item.status)) return item;
      // Evidence is read only; the checklist never changes the Draft. The proposed price itself stays private to editors.
      const domain = options?.domainOnly === true;
      const [invoices, documents, approval, policy, notes] = await Promise.all([
        officialOnly(db('subscription_invoices'), 'subscription_invoices').where('subscription_id', item.id).count('* as n').first(),
        officialOnly(db('subscription_documents'), 'subscription_documents').where('subscription_id', item.id)
          .whereIn('document_type', ['contract', 'invoice']).count('* as n').first(),
        db('approval_requests').where({ subscription_id: item.id, request_type: 'subscription' }).orderBy('id', 'desc')
          .first('status', 'requested_amount as amount', 'currency', 'snapshot'),
        purchasePolicyReadiness(db, item.importedPurchase === true),
        db('subscriptions').where('id', item.id).first('internal_notes as internalNotes'),
      ]);
      const { purchaseDraft } = readDraftNotes(notes?.internalNotes).metadata;
      const proposedType = item.purchaseDraft?.licenseTypeId != null
        ? await db('license_types').where('id', item.purchaseDraft.licenseTypeId).first('name') : null;
      const snapshot = typeof approval?.snapshot === 'string' ? JSON.parse(approval.snapshot) : approval?.snapshot;
      const purchaseSubmitted = item.status === 'pending_approval' && approval?.status === 'pending' &&
        snapshot?.purchase?.amounts && snapshot.purchase.inputs;
      const pendingDomain = domain && item.status === 'pending_approval';
      const savedInvoice = pendingDomain && snapshot?.domainPurchase === true ? snapshot.invoiceEvidence : null;
      const evidence = domain && (!pendingDomain || savedInvoice) ? await domainInvoiceEvidence(db, item.id,
        savedInvoice ? { amount: approval.amount, currency: approval.currency, invoiceId: savedInvoice.id,
          documentId: savedInvoice.documentId } : {}) : null;
      return { ...item, ...(proposedType && { purchaseLicenseTypeName: proposedType.name }),
        ...(domain && { purchaseApprovalStatus: approval?.status ?? null }),
        purchaseReadiness: purchaseReadiness({ ...item, purchaseDraft }, {
          invoiceCount: Number(invoices?.n ?? 0), documentCount: Number(documents?.n ?? 0),
          ...policy, approvalStatus: approval?.status ?? null, domain,
          invoiceEvidence: savedInvoice && evidence?.sha256 !== savedInvoice.sha256 ? null : evidence,
          submittedPurchase: savedInvoice || purchaseSubmitted ? { currency: approval.currency, snapshot } : null,
        }) };
    },
    createDraft(value, options) {
      return database().transaction(async transaction => {
        const draft = value.productId == null && value.vendorId != null
          ? await withPlaceholderCatalog(transaction, value, options) : value;
        let vendorId = draft.vendorId;
        if (draft.productId == null) {
          const filled = await withPlaceholderCatalog(transaction, draft, options);
          const vendors = await lockVendors(transaction, [filled.vendorId]);
          return insertDraft(transaction, filled, vendors, options);
        }
        if (vendorId == null) {
          const product = await activeCatalogProducts(transaction, options).where('p.id', draft.productId).first('p.vendor_id');
          if (!product) throw new AuthError(400, 'INVALID_SUBSCRIPTION_PRODUCT', 'Select an available product.');
          vendorId = product.vendor_id;
        }
        // Recheck the product link after locking the vendor to preserve duplicate protection and lock order.
        const vendors = await lockVendors(transaction, [vendorId]);
        return insertDraft(transaction, { ...draft, vendorId }, vendors, options);
      }, isolation);
    },
    updateDraft(id, value, options) {
      return database().transaction(async transaction => {
        const lookup = await transaction('subscriptions').where({ id }).first('vendor_id');
        if (!lookup) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
        let draft = value;
        if (draft.vendorId == null && draft.productId != null) {
          const product = await transaction('products').where('id', draft.productId).first('vendor_id');
          if (!product) throw new AuthError(400, 'INVALID_SUBSCRIPTION_PRODUCT', 'Select an available product.');
          draft = { ...draft, vendorId: product.vendor_id };
        }
        draft = await withPlaceholderCatalog(transaction, draft, options);
        const vendors = await lockVendors(transaction, [lookup.vendor_id, draft.vendorId]);
        const scoped = options?.domainOnly || options?.nonDomainOnly;
        const records = scoped ? scopeSubscriptions(linkedCatalog(transaction), options) : transaction('subscriptions as s');
        const previous = await records.where('s.id', id)
          .select(...savedFields, ...commercialFields).first().forUpdate();
        if (!previous && scoped) {
          const record = options.domainOnly ? 'domain' : 'subscription';
          throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The ' + record + ' could not be found.');
        }
        if (!previous || previous.vendorId !== lookup.vendor_id) {
          throw new AuthError(409, 'SUBSCRIPTION_SAVE_CONFLICT', 'The draft changed. Reload and try again.');
        }
        if (previous.status !== 'draft') {
          throw new AuthError(409, 'SUBSCRIPTION_NOT_DRAFT', 'Only draft subscriptions can be edited here.');
        }
        const term = await currentTerm(transaction, id)
          .first('id', 'billing_cycle', ...termSelections(transaction, '')).forUpdate();
        const billingCycle = term?.billingCycle ?? term?.billing_cycle ?? null;
        if (draft.revision && draft.revision !== draftRevision({ ...previous, billingCycle })) {
          throw new AuthError(409, 'SUBSCRIPTION_SAVE_CONFLICT', 'The draft changed. Reload and try again.');
        }
        await checkCatalog(transaction, vendors, draft, previous, options);
        const { original: previousNotes, metadata: previousIntake } = readDraftNotes(previous.internalNotes);
        const previousScope = resolvedScope(previous, previousIntake);
        const contractMetadata = await subscriptionMetadata(transaction, draft, previous, Boolean(options?.nonDomainOnly),
          Boolean(options?.nonDomainOnly && (draft.scopeType !== previousScope.scopeType || draft.scopeId !== previousScope.scopeId)));
        const priorTerm = { ...term, billingCycle };
        const termChanges = changedTerm(draft, priorTerm);
        const amendedTerm = { ...priorTerm, ...termChanges };
        if (Object.keys(termChanges).length) {
          validateDraftTerm(amendedTerm, { validateNotice: Object.hasOwn(termChanges, 'renewalNoticeDays') });
        }
        const scope = await checkScope(transaction, draft, previousScope);
        const costCenterId = await resolveCostCenter(transaction, draft, scope.department_id, previous);
        const centerChanged = (previous.costCenterId ?? null) !== costCenterId;
        const catalogChanged = previous.vendorId !== draft.vendorId || previous.productId !== draft.productId;
        const linksChanged = catalogChanged || previousScope.scopeType !== draft.scopeType || previousScope.scopeId !== draft.scopeId;
        const sourceChanged = JSON.stringify(previousIntake.sourceCost ?? null) !== JSON.stringify(draft.sourceCost);
        if ((linksChanged || centerChanged || sourceChanged || Object.keys(termChanges).length) &&
          await hasDownstreamRecords(transaction, id, !options?.domainOnly || catalogChanged)) {
          throw new AuthError(409, 'SUBSCRIPTION_HAS_POSTED_RECORDS', 'The related billing or scope is locked by existing subscription records.');
        }
        await rejectDuplicate(transaction, draft, id);
        const notes = packDraftNotes(draft, previous.internalNotes);
        const before = draftAuditSnapshot({ ...previous, ...priorTerm, ...previousScope,
          internalNotes: previousNotes, sourceCost: previousIntake.sourceCost ?? null,
          purchaseDraft: previousIntake.purchaseDraft ?? null,
          autoRenewal: priorTerm.autoRenewal == null ? null : Boolean(priorTerm.autoRenewal) });
        await transaction('subscriptions').where({ id }).update({
          subscription_name: draft.subscriptionName, vendor_id: draft.vendorId, product_id: draft.productId,
          ...(linksChanged ? scope : {}), ...(centerChanged && { cost_center_id: costCenterId }),
          ...contractMetadata, internal_notes: notes, updated_at: bumpRevision(transaction),
        });
        await updateTerm(transaction, id, term, amendedTerm, termChanges);
        const item = await readItem(transaction, id, { ...options, includeInternalNotes: true });
        const changes = changedAuditValues(before, draftAuditSnapshot(item));
        if (options?.userId != null && Object.keys(changes.newValues).length) await writeAuditEvent(transaction, {
          actorUserId: options.userId, module: 'subscriptions', action: 'draft_updated', recordId: id,
          ...changes, ipAddress: options.ipAddress, remarks: 'Subscription draft updated.',
        });
        return item;
      }, isolation);
    },
    updateSourceEntries(id, input, options) {
      return database().transaction(async db => {
        const category = { ...options, nonDomainOnly: true };
        const record = await scopeSubscriptions(linkedCatalog(db), category).where('s.id', id)
          .first(...savedFields, ...commercialFields).forUpdate();
        if (!record) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
        const { original, metadata } = readDraftNotes(record.internalNotes);
        if (isDemoLicenseReference(record.subscriptionReferenceId) || !canCorrectSourceEntries(metadata.provenance, record.status)) {
          throw new AuthError(409, 'SUBSCRIPTION_SOURCE_ENTRIES_LOCKED', 'Only eligible grouped source entries can be corrected.');
        }
        const term = await currentTerm(db, id).first('billing_cycle').forUpdate();
        if (input.revision !== draftRevision({ ...record, billingCycle: term?.billing_cycle ?? null })) {
          throw new AuthError(409, 'SUBSCRIPTION_SAVE_CONFLICT', 'The subscription changed. Reload and try again.');
        }

        const { provenance, previousValues, newValues } = await correctSourceEntries(db, metadata.provenance, input.entries);
        if (newValues.length) {
          // Downstream purchase and financial calculations continue reading the original workbook evidence.
          const notes = serializeDraftNotes(original, { ...metadata, provenance });
          await db('subscriptions').where({ id }).update({ internal_notes: notes, updated_at: bumpRevision(db) });
          await writeAuditEvent(db, { actorUserId: options.userId, module: 'subscriptions', action: 'source_entries_corrected',
            recordId: id, previousValues, newValues, ipAddress: options.ipAddress });
        }
        const item = await readItem(db, id, category);
        const seats = await registerSeatCounts(db, [id]);
        return { ...item, ...seats.get(id) };
      }, isolation);
    },
    updateMetadata(id, input, options = {}) {
      return database().transaction(async db => {
        const category = options.domainOnly ? { domainOnly: true } : { nonDomainOnly: true };
        let catalog;
        let vendors;
        if (Object.hasOwn(input, 'vendorId') || Object.hasOwn(input, 'productId')) {
          const current = await db('subscriptions').where({ id }).first('vendor_id', 'product_id');
          if (!current) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
          let { vendorId = current.vendor_id, productId = current.product_id } = input;
          if (vendorId !== current.vendor_id && !Object.hasOwn(input, 'productId')) productId = null;
          if (productId != null && vendorId == null) {
            const product = await db('products').where({ id: productId }).first('vendor_id');
            if (!product) throw new AuthError(400, 'INVALID_SUBSCRIPTION_PRODUCT', 'Select an available product.');
            vendorId = product.vendor_id;
          }
          catalog = await withPlaceholderCatalog(db, { vendorId, productId }, category);
          vendors = await lockVendors(db, [current.vendor_id, catalog.vendorId]);
        }
        const record = await scopeSubscriptions(linkedCatalog(db), category).where('s.id', id)
          .first(...savedFields, ...commercialFields).forUpdate();
        if (!record) throw new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The subscription could not be found.');
        if (record.status !== 'active' || isDemoLicenseReference(record.subscriptionReferenceId)) {
          throw new AuthError(409, 'SUBSCRIPTION_METADATA_LOCKED', 'This subscription cannot be edited as an active contract.');
        }
        const term = await currentTerm(db, id).first('billing_cycle').forUpdate();
        if (input.revision !== draftRevision({ ...record, billingCycle: term?.billing_cycle ?? null })) {
          throw new AuthError(409, 'SUBSCRIPTION_SAVE_CONFLICT', 'The subscription changed. Reload and try again.');
        }
        const { original, metadata: intake } = readDraftNotes(record.internalNotes);
        const priorScope = resolvedScope(record, intake);
        const nextScope = input.scopeType == null ? priorScope : { scopeType: input.scopeType, scopeId: input.scopeId };
        const moved = nextScope.scopeType !== priorScope.scopeType || nextScope.scopeId !== priorScope.scopeId;
        const scope = moved ? await checkScope(db, nextScope, priorScope) : {};
        const metadata = await subscriptionMetadata(db, { ...input, ...nextScope }, record, !options.domainOnly, moved && !options.domainOnly);
        if (moved && !options.domainOnly) {
          const [clock] = await db.select(db.raw("DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today"));
          await checkSubscriptionAllocation(db, id, { departmentId: scope.department_id }, clock.today);
        }
        const departmentId = moved ? scope.department_id : record.departmentId;
        const centerInput = moved && !Object.hasOwn(input, 'costCenterId') ? { costCenterId: null } : input;
        const costCenterId = await resolveCostCenter(db, centerInput, departmentId, record);
        const nextCatalog = catalog ?? { vendorId: record.vendorId, productId: record.productId };
        const catalogChanged = nextCatalog.vendorId !== record.vendorId || nextCatalog.productId !== record.productId;
        if (catalogChanged) {
          await checkCatalog(db, vendors, nextCatalog, record, category);
          // Posted vendor/product reports refer to the subscription's saved catalogue IDs.
          const posted = await officialOnly(db('subscription_cost_allocations as l'), 'l')
            .where('l.subscription_id', id).where(q => q.whereNotNull('l.posting_id').orWhere('l.is_locked', true)).first('l.id');
          if (posted) throw new AuthError(409, 'SUBSCRIPTION_CATALOG_POSTED', 'The vendor and product are locked by posted expenses.');
        }
        const subscriptionName = input.subscriptionName ?? record.subscriptionName;
        if (catalogChanged || moved || subscriptionName !== record.subscriptionName) {
          await rejectDuplicate(db, { subscriptionName, ...nextCatalog, ...nextScope }, id);
        }
        const notes = moved || Object.hasOwn(input, 'internalNotes') ? packDraftNotes({
          ...nextScope, sourceCost: intake.sourceCost ?? null,
          ...(Object.hasOwn(input, 'internalNotes') && { internalNotes: input.internalNotes }),
        }, record.internalNotes) : record.internalNotes;
        const before = { ...metadataAuditSnapshot(record, original), ...priorScope, costCenterId: record.costCenterId,
          subscriptionName: record.subscriptionName, vendorId: record.vendorId, productId: record.productId };
        const after = { ...metadataAuditSnapshot({ ...before, ...input }), ...nextScope, costCenterId, subscriptionName, ...nextCatalog };
        const changes = changedAuditValues(before, after);
        if (Object.keys(changes.newValues).length) {
          await db('subscriptions').where({ id }).update({ ...metadata, ...scope,
            ...(catalogChanged && { vendor_id: nextCatalog.vendorId, product_id: nextCatalog.productId }),
            ...(subscriptionName !== record.subscriptionName && { subscription_name: subscriptionName }),
            ...(Object.hasOwn(changes.newValues, 'costCenterId') && { cost_center_id: costCenterId }),
            internal_notes: notes, updated_at: bumpRevision(db) });
          await writeAuditEvent(db, { actorUserId: options.userId, module: 'subscriptions', action: 'commercial_metadata_updated',
            recordId: id, ...changes, ipAddress: options.ipAddress });
        }
        return readItem(db, id, { ...options, includeInternalNotes: true });
      }, isolation);
    },
    createImportedDrafts(entries, options) {
      return database().transaction(async transaction => {
        // All catalog writers serialize on the vendor IDs before checking for duplicates.
        const vendors = await lockVendors(transaction, entries.map(({ draft }) => draft.vendorId));
        const results = [];
        for (const entry of entries) {
          const { sourceKey } = entry.provenance;
          const possible = await transaction('subscriptions').select('id', 'internal_notes')
            .whereRaw('LOCATE(?, ??) > 0', [JSON.stringify(sourceKey), 'internal_notes']);
          const imported = possible.filter(row => readDraftNotes(row.internal_notes).metadata.provenance?.sourceKey === sourceKey);
          if (imported.length > 1) {
            throw new AuthError(409, 'SUBSCRIPTION_DUPLICATE_SOURCE', 'More than one saved draft has the same source reference.');
          }
          if (imported.length) {
            results.push({ item: await readItem(transaction, imported[0].id, options), inserted: false });
          } else {
            results.push({ item: await insertDraft(transaction, entry.draft, vendors, options, entry), inserted: true });
          }
        }
        return results;
      }, isolation);
    },
  };
}

module.exports = { createSubscriptionRepository, subscriptionRevisionFields: savedFields, currentSubscriptionTerm: currentTerm };
