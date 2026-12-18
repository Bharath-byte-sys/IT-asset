'use strict';

const { createHash } = require('node:crypto');
const { AuthError } = require('../auth/auth.service.js');
const { readId: readOrganizationId } = require('../organization/organization.validation.js');
const { readPurchaseDate } = require('../finance/cost-calculation.service.js');

const cycles = new Set(['monthly', 'quarterly', 'half_yearly', 'yearly', 'two_year', 'three_year', 'other_multi_year', 'one_time']);
const statuses = new Set(['draft', 'pending_approval', 'active', 'suspended', 'expired', 'cancelled', 'archived']);
const domainFilterFields = ['q', 'vendorId', 'billingCycle', 'status', 'page', 'pageSize'];
const scopes = new Set(['unassigned', 'organization', 'buh', 'division', 'department']);
const metadataColumns = {
  description: 'description',
  subscriptionReferenceId: 'subscription_reference_id',
  externalVendorAccountId: 'external_vendor_account_id',
  ownerEmployeeId: 'owner_employee_id',
  responsibleManagerUserId: 'responsible_it_manager_user_id',
  vendorPortalUrl: 'vendor_portal_url',
};
const termColumns = {
  billingCycle: 'billing_cycle',
  planName: 'plan_name',
  billingStartDate: 'billing_start_date',
  startDate: 'start_date',
  endDate: 'end_date',
  renewalDate: 'renewal_date',
  autoRenewal: 'auto_renewal',
  renewalNoticeDays: 'renewal_notice_days',
  maximumAllowedUsers: 'maximum_allowed_users',
  purchaseOrderNumber: 'purchase_order_number',
};
const metadataFields = [...Object.keys(metadataColumns), 'internalNotes'];
const draftFields = ['subscriptionName', 'vendorId', 'productId', 'billingCycle', 'scopeType', 'scopeId',
  'costCenterId', 'sourceCost', 'purchaseDraft', 'revision', ...metadataFields, ...Object.keys(termColumns).slice(1)];
const costFields = ['currency', 'monthlyAmount', 'equivalentCurrency', 'equivalentAmount'];
const noteMarker = '\n[AssetCentral subscription draft v1]\n';
const registerSorts = ['id', 'subscriptionName', 'vendorName', 'productName', 'renewalDate', 'status'];
const registerFilterFields = ['productId', 'planName', 'billingCycle', 'renewalFrom', 'renewalTo', 'minCost', 'maxCost', 'costCurrency'];

function readRegisterQuery(query) {
  if (!['q', 'page', 'pageSize', 'sort', 'direction', ...registerFilterFields].some(key => Object.hasOwn(query, key))) return null;
  function invalidRegister(message) {
    throw new AuthError(400, 'INVALID_SUBSCRIPTION_REGISTER_QUERY', message);
  }
  function integer(value, fallback, max, label) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value) || Number(value) > max) {
      invalidRegister('Select a valid ' + label + '.');
    }
    return Number(value);
  }
  const { q = '', page, pageSize, sort = 'subscriptionName', direction = 'asc' } = query;
  if (typeof q !== 'string' || [...q].length > 255 || /[\u0000-\u001f\u007f]/u.test(q)) {
    invalidRegister('Enter a search term of up to 255 characters.');
  }
  if (!registerSorts.includes(sort) || !['asc', 'desc'].includes(direction)) {
    invalidRegister('Select a supported subscription sort order.');
  }
  const filters = {};
  if (query.productId !== undefined) filters.productId = integer(query.productId, undefined, 4294967295, 'product');
  if (query.planName !== undefined) {
    if (typeof query.planName !== 'string' || [...query.planName].length > 255 || /[\u0000-\u001f\u007f]/u.test(query.planName)) {
      invalidRegister('Enter a valid plan name of up to 255 characters.');
    }
    if (query.planName.trim()) filters.planName = query.planName.trim();
  }
  if (query.billingCycle !== undefined) {
    if (!isBillingCycle(query.billingCycle)) invalidRegister('Select a supported billing cycle.');
    filters.billingCycle = query.billingCycle;
  }
  for (const key of ['renewalFrom', 'renewalTo']) {
    if (query[key] !== undefined) {
      try {
        filters[key] = readPurchaseDate(query[key], 'renewal date');
      } catch (error) {
        invalidRegister(error.message);
      }
    }
  }
  if (filters.renewalFrom && filters.renewalTo && filters.renewalFrom > filters.renewalTo) {
    invalidRegister('The end of the renewal range must be on or after its start.');
  }
  for (const key of ['minCost', 'maxCost']) {
    if (query[key] !== undefined) {
      if (typeof query[key] !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/u.test(query[key])) {
        invalidRegister('Enter a nonnegative contract cost with up to two decimal places.');
      }
      filters[key] = query[key];
    }
  }
  if (filters.minCost !== undefined && filters.maxCost !== undefined && Number(filters.minCost) > Number(filters.maxCost)) {
    invalidRegister('The maximum contract cost must be at least the minimum.');
  }
  if (query.costCurrency !== undefined || filters.minCost !== undefined || filters.maxCost !== undefined) {
    if (typeof query.costCurrency !== 'string' || !/^[A-Z]{3}$/u.test(query.costCurrency)) {
      invalidRegister('Select a three-letter currency for contract cost filtering.');
    }
    filters.costCurrency = query.costCurrency;
  }
  return { q: q.trim(), page: integer(page, 1, 4294967295, 'page'),
    pageSize: integer(pageSize, 15, 100, 'page size'), sort, direction,
    ...(Object.keys(filters).length && { filters }) };
}

const isBillingCycle = value => cycles.has(value);
const isDemoLicenseReference = value => typeof value === 'string' && value.startsWith('DEMO-LICENSE-');

function invalid(message) {
  throw new AuthError(400, 'INVALID_SUBSCRIPTION_DRAFT', message);
}

function readDomainFilters(query) {
  function invalidFilter(message) {
    throw new AuthError(400, 'INVALID_DOMAIN_FILTER', message);
  }
  if (Object.keys(query).some(key => !domainFilterFields.includes(key))) {
    invalidFilter('Use supported domain filters.');
  }
  function integer(value, fallback, max, label) {
    if (value === undefined || value === '') return fallback;
    if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || Number(value) > max) {
      invalidFilter('Select a valid ' + label + '.');
    }
    return Number(value);
  }
  function selection(value, choices, label) {
    if (value === undefined || value === '') return undefined;
    if (!choices.has(value)) invalidFilter('Select a valid ' + label + '.');
    return value;
  }
  const { q = '', vendorId, billingCycle, status, page, pageSize } = query;
  if (typeof q !== 'string' || [...q].length > 255 || /[\u0000-\u001f\u007f]/.test(q)) {
    invalidFilter('Enter a domain name of up to 255 characters.');
  }
  return {
    q: q.trim(), vendorId: integer(vendorId, undefined, 4294967295, 'vendor'),
    billingCycle: selection(billingCycle, cycles, 'billing cycle'),
    status: selection(status, statuses, 'status'),
    page: integer(page, 1, 4294967295, 'page'), pageSize: integer(pageSize, 15, 100, 'page size'),
  };
}

function readCatalogChoiceQuery(query, { domainOnly = false } = {}) {
  const { kind, q = '', page = '1', scopeType, scopeId } = query;
  const parent = { products: 'vendorId', costCenters: 'departmentId' };
  const kinds = ['vendors', 'products', 'owners', 'responsibleManagers', ...(!domainOnly ? ['costCenters'] : [])];
  const parentField = Object.hasOwn(parent, kind) ? parent[kind] : undefined;
  const parentId = parentField && query[parentField];
  const allowed = ['kind', 'q', 'page', ...(parentField ? [parentField] : [])];
  if (kind === 'owners') allowed.push('scopeType', 'scopeId');
  const id = value => typeof value === 'string' && /^[1-9]\d{0,9}$/u.test(value) && Number(value) <= 4294967295;
  const validScope = scopeType === undefined || scopeType === 'organization'
    ? scopeId === undefined
    : ['buh', 'division', 'department'].includes(scopeType) && id(scopeId);
  if (!validScope || !kinds.includes(kind) || Object.keys(query).some(key => !allowed.includes(key)) ||
      typeof q !== 'string' || [...q].length > 100 || /[\u0000-\u001f\u007f]/u.test(q) ||
      !id(page) || Number(page) > 10000 || ((kind === 'costCenters' || parentId !== undefined) && !id(parentId))) {
    throw new AuthError(400, 'INVALID_SUBSCRIPTION_CATALOG_CHOICE', 'Select a valid catalog choice, parent and page.');
  }
  return { kind, q: q.trim(), page: Number(page), ...(parentId !== undefined && { parentId: Number(parentId) }),
    ...(scopeType !== undefined && { scopeType }), ...(scopeId !== undefined && { scopeId: Number(scopeId) }) };
}

const lookupFilters = { buhs: [], divisions: ['buhId'], departments: ['buhId', 'divisionId'], employees: ['departmentId'] };

function readLookupFilters(kind, query) {
  if (!Object.hasOwn(lookupFilters, kind)) {
    throw new AuthError(404, 'SUBSCRIPTION_LOOKUP_NOT_FOUND', 'The subscription lookup could not be found.');
  }
  const allowed = lookupFilters[kind];
  if (Object.keys(query).some(key => !allowed.includes(key)) ||
      (kind === 'employees' && !Object.hasOwn(query, 'departmentId'))) {
    throw new AuthError(400, 'INVALID_SUBSCRIPTION_LOOKUP', 'Select supported lookup filters. Employee lookups require a department.');
  }
  return Object.fromEntries(Object.entries(query).map(([key, value]) => [key, readOrganizationId(value, key)]));
}

function readSubscriptionId(value) {
  const id = Number(value);
  if (!/^[1-9][0-9]*$/.test(value) || id > 4294967295) {
    throw new AuthError(400, 'INVALID_SUBSCRIPTION_ID', 'Select a valid subscription ID.');
  }
  return id;
}

function readId(value, label) {
  if (!Number.isInteger(value) || value < 1 || value > 4294967295) invalid('Select a valid ' + label + '.');
  return value;
}

function readText(value, label, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || [...text].length > max || /[\u0000-\u001f\u007f]/.test(text)) {
    invalid('Enter a valid ' + label + ' of up to ' + max + ' characters.');
  }
  return text;
}

function supportedFields(value, keys, message) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    invalid(message);
  }
}

function readCurrency(value) {
  const currency = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(currency)) invalid('Enter a three-letter currency code.');
  return currency;
}

function readAmount(value) {
  const amount = typeof value === 'string' ? value.trim() : '';
  if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(amount)) {
    invalid('Enter a nonnegative monthly amount with up to two decimal places.');
  }
  const [whole, fraction = ''] = amount.split('.');
  return whole + '.' + fraction.padEnd(2, '0');
}

function readSourceCost(value, { allowCurrencyOnly }) {
  if (value == null) return null;
  supportedFields(value, costFields, 'Enter a valid source amount.');
  const currency = readCurrency(value.currency);
  if (allowCurrencyOnly && value.monthlyAmount == null && value.equivalentCurrency == null && value.equivalentAmount == null) {
    return { currency };
  }
  const monthlyAmount = readAmount(value.monthlyAmount);
  if (value.equivalentCurrency == null && value.equivalentAmount == null) return { currency, monthlyAmount };
  const equivalentCurrency = readCurrency(value.equivalentCurrency);
  if (equivalentCurrency === currency) invalid('Choose a different currency for the equivalent amount.');
  return { currency, monthlyAmount, equivalentCurrency, equivalentAmount: readAmount(value.equivalentAmount) };
}

function optionalText(value, label, max, multiline = false) {
  if (value == null || value === '') return null;
  if (!multiline) return readText(value, label, max);
  const text = typeof value === 'string' ? value.trim() : '';
  if (typeof value !== 'string' || [...text].length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) {
    invalid('Enter a valid ' + label + ' of up to ' + max + ' characters.');
  }
  return text || null;
}

function portalUrl(value) {
  if (value == null || value === '') return null;
  const text = readText(value, 'vendor portal URL', 2048);
  let url;
  try {
    url = new URL(text);
  } catch {
    invalid('Enter a valid HTTP or HTTPS vendor portal URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !/^https?:\/\//iu.test(text) || url.username || url.password) {
    invalid('Enter a valid HTTP or HTTPS vendor portal URL without embedded credentials.');
  }
  return text;
}

function readMetadata(body) {
  const readers = {
    description: value => optionalText(value, 'description', 10000, true),
    subscriptionReferenceId: value => optionalText(value, 'subscription reference ID', 100),
    externalVendorAccountId: value => optionalText(value, 'external vendor account ID', 255),
    ownerEmployeeId: value => value === null ? null : readId(value, 'subscription owner'),
    responsibleManagerUserId: value => value === null ? null : readId(value, 'responsible IT Manager'),
    vendorPortalUrl: portalUrl,
    internalNotes: value => {
      const notes = optionalText(value, 'internal notes', 10000, true);
      if (notes?.includes(noteMarker.trim())) invalid('Remove the reserved import marker from internal notes.');
      return notes;
    },
  };
  return Object.fromEntries(metadataFields.filter(key => Object.hasOwn(body, key)).map(key => [key, readers[key](body[key])]));
}

function optionalTermDate(value, label) {
  if (value == null || value === '') return null;
  try {
    return readPurchaseDate(value, label);
  } catch (error) {
    invalid(error.message);
  }
}

function readTerm(body) {
  const fields = {};
  if (Object.hasOwn(body, 'planName')) fields.planName = optionalText(body.planName, 'plan name', 255);
  if (Object.hasOwn(body, 'purchaseOrderNumber')) {
    fields.purchaseOrderNumber = optionalText(body.purchaseOrderNumber, 'purchase order number', 100);
  }
  for (const [key, label] of Object.entries({
    billingStartDate: 'billing start date', startDate: 'subscription start date',
    endDate: 'subscription end date', renewalDate: 'renewal date',
  })) {
    if (Object.hasOwn(body, key)) fields[key] = optionalTermDate(body[key], label);
  }
  if (Object.hasOwn(body, 'autoRenewal')) {
    if (typeof body.autoRenewal !== 'boolean') invalid('Choose whether the subscription renews automatically.');
    fields.autoRenewal = body.autoRenewal;
  }
  if (Object.hasOwn(body, 'renewalNoticeDays')) {
    const days = body.renewalNoticeDays;
    if (days !== null && (!Number.isInteger(days) || days < 0 || days > 4294967295)) {
      invalid('Enter a whole, nonnegative number of renewal notice days.');
    }
    fields.renewalNoticeDays = days;
  }
  if (Object.hasOwn(body, 'maximumAllowedUsers')) {
    fields.maximumAllowedUsers = body.maximumAllowedUsers === null ? null : readId(body.maximumAllowedUsers, 'maximum allowed users');
  }
  return fields;
}

function validateDraftTerm(term, { validateNotice = true } = {}) {
  const { billingCycle, startDate, endDate, billingStartDate, renewalDate, autoRenewal, renewalNoticeDays } = term;
  if (validateNotice && renewalNoticeDays != null && renewalNoticeDays > 365) {
    invalid('Enter a renewal notice period from 0 to 365 days.');
  }
  if (startDate && endDate && endDate <= startDate) invalid('Subscription end date must follow the start date.');
  if (endDate && billingStartDate && billingStartDate > endDate) invalid('Billing cannot start after the subscription ends.');
  if (renewalDate && ((startDate && renewalDate <= startDate) || (endDate && renewalDate > endDate))) {
    invalid('Renewal must follow the subscription start and occur on or before the end date.');
  }
  if (billingCycle === 'one_time' && (renewalDate || autoRenewal || renewalNoticeDays != null)) {
    invalid('One-time purchases do not use renewal settings.');
  }
}

function readRevision(value, required = false) {
  if (!required && value == null) return null;
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) invalid('Reload the subscription and try saving again.');
  return value;
}

function readMetadataPatch(value, { domainOnly = false } = {}) {
  const editingDetails = !domainOnly && value?.editActive === true;
  const detailsFields = ['editActive', 'subscriptionName', 'vendorId', 'productId', 'scopeType', 'scopeId'];
  const fields = domainOnly ? metadataFields : [...metadataFields, 'costCenterId', ...(editingDetails ? detailsFields : [])];
  supportedFields(value, [...fields, 'revision'], 'Provide only editable subscription fields.');
  const metadata = readMetadata(value);
  if (editingDetails) {
    if (Object.hasOwn(value, 'subscriptionName')) metadata.subscriptionName = readText(value.subscriptionName, 'subscription name', 255);
    for (const key of ['vendorId', 'productId']) {
      if (Object.hasOwn(value, key)) metadata[key] = value[key] === null ? null : readId(value[key], key === 'vendorId' ? 'vendor' : 'product');
    }
    if (Object.hasOwn(value, 'scopeType') || Object.hasOwn(value, 'scopeId')) {
      const scopeType = value.scopeType;
      const scopeId = value.scopeId ?? null;
      if (!scopes.has(scopeType)) invalid('Select a supported organizational scope.');
      if (['organization', 'unassigned'].includes(scopeType)) {
        if (scopeId !== null) invalid('The selected scope does not accept a record ID.');
      } else readId(scopeId, scopeType.toUpperCase());
      Object.assign(metadata, { scopeType, scopeId });
    }
  }
  if (Object.hasOwn(value, 'costCenterId')) {
    metadata.costCenterId = value.costCenterId === null ? null : readId(value.costCenterId, 'Cost Center');
  }
  if (!Object.keys(metadata).length) invalid('Provide at least one subscription metadata field.');
  return { ...metadata, revision: readRevision(value.revision, true) };
}

function readProposedPurchase(value) {
  const fields = {
    pricingModel: /^(?:fixed|per_seat)$/u,
    licenseTypeId: /^\d{1,10}$/u, purchasedQuantity: /^\d{1,10}$/u, billingMonths: /^\d{1,5}$/u,
    currency: /^[A-Z]{1,3}$/u, exchangeCurrency: /^[A-Z]{1,3}$/u, sourceCurrency: /^[A-Z]{3}$/u,
    unitPrice: /^\d{1,12}(?:\.\d{0,2})?$/u, fixedPrice: /^\d{1,12}(?:\.\d{0,2})?$/u,
    discountAmount: /^\d{1,12}(?:\.\d{0,2})?$/u, taxPercentage: /^\d{1,3}(?:\.\d{0,4})?$/u,
    exchangeRate: /^\d{1,12}(?:\.\d{0,12})?$/u, sourceMode: /^(?:workbook|manual)$/u,
  };
  supportedFields(value, [...Object.keys(fields), 'effectiveFrom', 'reason', 'verified'], 'Use supported proposed purchase fields.');
  const draft = {};
  for (const [key, pattern] of Object.entries(fields)) {
    if (!Object.hasOwn(value, key)) continue;
    if (typeof value[key] !== 'string' || !pattern.test(value[key])) invalid('Enter a valid proposed purchase ' + key + '.');
    draft[key] = value[key];
  }
  if (Object.hasOwn(value, 'effectiveFrom')) draft.effectiveFrom = optionalTermDate(value.effectiveFrom, 'purchase effective date');
  if (Object.hasOwn(value, 'reason')) draft.reason = optionalText(value.reason, 'purchase reference or reason', 255);
  if (Object.hasOwn(value, 'verified')) {
    if (typeof value.verified !== 'boolean') invalid('Enter a valid purchase verification choice.');
    draft.verified = value.verified;
  }
  return draft;
}

function readDraft(value, { domainOnly = false, allowCurrencyOnly = true, allowMissingVendor = false, allowMissingProduct = false } = {}) {
  supportedFields(value, draftFields, 'Provide only supported draft fields.');
  const subscriptionName = readText(value.subscriptionName, domainOnly ? 'domain name' : 'subscription name', 255);
  const vendorId = allowMissingVendor && value.vendorId == null ? null : readId(value.vendorId, 'vendor');
  const productId = allowMissingProduct && value.productId == null ? null : readId(value.productId, 'product');
  const billingCycle = value.billingCycle ?? null;
  if (billingCycle !== null && !isBillingCycle(billingCycle)) invalid('Select a supported billing cycle.');
  const scopeType = value.scopeType ?? 'unassigned';
  const scopeId = value.scopeId ?? null;
  if (!scopes.has(scopeType)) invalid('Select a supported organizational scope.');
  if (scopeType === 'unassigned' || scopeType === 'organization') {
    if (scopeId !== null) invalid('The selected scope does not accept a record ID.');
  } else {
    readId(scopeId, scopeType.toUpperCase());
  }
  const costCenter = {};
  if (Object.hasOwn(value, 'costCenterId')) {
    if (domainOnly) invalid('Domain registrations do not support Cost Center assignments.');
    if (value.costCenterId !== null && scopeType !== 'department') {
      invalid('Select a department before assigning a Cost Center.');
    }
    costCenter.costCenterId = value.costCenterId === null ? null : readId(value.costCenterId, 'Cost Center');
  }
  const revision = readRevision(value.revision);
  const purchase = Object.hasOwn(value, 'purchaseDraft') ? { purchaseDraft: readProposedPurchase(value.purchaseDraft) } : {};
  return { subscriptionName, vendorId, productId, billingCycle, scopeType, scopeId, ...costCenter,
    sourceCost: readSourceCost(value.sourceCost, { allowCurrencyOnly }),
    revision, ...readMetadata(value), ...readTerm(value), ...purchase };
}

function readImportEntry(entry, options) {
  const draft = readDraft(entry.draft, { ...options, allowCurrencyOnly: !options?.domainOnly });
  const value = entry.provenance;
  const sourceKey = readText(value?.sourceKey, 'source reference', 80);
  if (!/^[A-Za-z0-9_-]+$/.test(sourceKey)) invalid('Enter a valid source reference.');
  const expectedDivisionId = value.expectedDivisionId == null ? null : readId(value.expectedDivisionId, 'expected Division');
  const expectedVendorName = value.expectedVendorName == null ? null : readText(value.expectedVendorName, 'expected vendor name', 255);
  const expectedProductName = value.expectedProductName == null ? null : readText(value.expectedProductName, 'expected product name', 255);
  const sourceCostAttribution = value.sourceCostAttribution == null ? null : readText(value.sourceCostAttribution, 'source cost attribution', 255);
  const sourceScope = value.sourceScope == null ? null : readText(value.sourceScope, 'source scope', 100);
  const expenseClassification = value.expenseClassification ?? null;
  if (expenseClassification !== null && !['COS', 'OPEX', 'G&A'].includes(expenseClassification)) {
    invalid('Enter a supported source expense classification.');
  }
  const provenance = { sourceKey, sourceCostAttribution, sourceScope, expenseClassification, originalSourceCost: draft.sourceCost };
  return { draft, provenance, expectedDivisionId, expectedVendorName, expectedProductName };
}

function readDraftNotes(notes) {
  const offset = notes?.lastIndexOf(noteMarker) ?? -1;
  if (offset < 0) return { original: notes, metadata: {} };
  try {
    const metadata = JSON.parse(notes.slice(offset + noteMarker.length));
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
      return { original: notes.slice(0, offset), metadata };
    }
  } catch {
    // Preserve a legacy note that happens to contain the marker.
  }
  return { original: notes, metadata: {} };
}

function packDraftNotes(draft, prior, provenance) {
  const { original: savedNotes, metadata } = readDraftNotes(prior);
  const original = Object.hasOwn(draft, 'internalNotes') ? draft.internalNotes : savedNotes;
  const purchaseDraft = Object.hasOwn(draft, 'purchaseDraft') ? draft.purchaseDraft : metadata.purchaseDraft;
  const next = {
    organizationWide: draft.scopeType === 'organization',
    sourceCost: draft.sourceCost,
    provenance: provenance ?? metadata.provenance ?? null,
    ...(purchaseDraft && Object.keys(purchaseDraft).length > 0 && { purchaseDraft }),
    ...(metadata.verifiedDomainPurchase && { verifiedDomainPurchase: metadata.verifiedDomainPurchase }),
  };
  if (!next.organizationWide && !next.sourceCost && !next.provenance && !next.purchaseDraft &&
    !next.verifiedDomainPurchase) return original || null;
  return serializeDraftNotes(original, next);
}

function serializeDraftNotes(original, metadata) {
  const notes = (original ?? '') + noteMarker + JSON.stringify(metadata);
  if (Buffer.byteLength(notes, 'utf8') > 65535) invalid('Shorten the internal notes before saving.');
  return notes;
}

function draftRevision(row) {
  const { id, updatedAt, internalNotes, vendorId, productId, savedBuhId, savedDivisionId, departmentId,
    costCenterId, billingCycle, subscriptionName } = row;
  return createHash('sha256').update(JSON.stringify([
    id, updatedAt, internalNotes, vendorId, productId, savedBuhId, savedDivisionId, departmentId,
    costCenterId ?? null, billingCycle, subscriptionName,
  ])).digest('hex');
}

module.exports = { draftRevision, isBillingCycle, isDemoLicenseReference, noteMarker, packDraftNotes, readDomainFilters, readDraft,
  metadataColumns, readCatalogChoiceQuery, readDraftNotes, readImportEntry, readLookupFilters, readMetadataPatch, readRegisterQuery,
  readSubscriptionId, serializeDraftNotes, termColumns, validateDraftTerm };
