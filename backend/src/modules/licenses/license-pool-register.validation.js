'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { readPortfolioFilters } = require('../dashboard/portfolio-filters.js');
const { statuses } = require('../reports/reports.definition.js');

const poolStatuses = ['active', 'inactive'];
const eligibilities = ['operational', 'eligible', 'unavailable', 'ineligible'];
const poolSorts = ['id', 'subscriptionName', 'vendorName', 'productName', 'licenseTypeName', 'purchased',
  'assigned', 'pending', 'occupied', 'available', 'subscriptionStatus', 'poolStatus'];
const poolOptionKinds = ['vendors', 'products', 'subscriptions'];

function invalid(message) {
  return new AuthError(400, 'INVALID_LICENSE_POOL_QUERY', message);
}

function integer(value, label, max = 4294967295) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/u.test(value) || Number(value) > max) {
    throw invalid('Select a valid ' + label + '.');
  }
  return Number(value);
}

function search(value = '') {
  if (typeof value !== 'string' || [...value].length > 100 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw invalid('Search with up to 100 characters.');
  }
  return value.trim();
}

const hasPoolPage = query => ['page', 'pageSize', 'q', 'sort', 'direction', 'productId', 'subscriptionId',
  'licenseTypeId', 'poolStatus', 'scopeVendorId', 'scopeSubscriptionStatus', 'scopeOperational']
  .some(field => Object.hasOwn(query, field));

function readScope(query) {
  if (query.scopeOperational !== undefined && query.scopeOperational !== 'true') {
    throw invalid('Select a supported dashboard pool scope.');
  }
  return readPortfolioFilters({
    buhId: query.buhId, divisionId: query.divisionId, departmentId: query.departmentId,
    vendorId: query.scopeVendorId, subscriptionStatus: query.scopeSubscriptionStatus,
  }, 'subscriptionStatus');
}

const filterKeys = ['vendorId', 'productId', 'subscriptionId', 'licenseTypeId'];
const scopeKeys = ['buhId', 'divisionId', 'departmentId', 'scopeVendorId', 'scopeSubscriptionStatus', 'scopeOperational'];

function readPoolPage(query) {
  const { q, page = '1', pageSize = '15', sort = 'subscriptionName', direction = 'asc',
    eligibility, subscriptionStatus, poolStatus } = query;
  if (Object.keys(query).some(key => ![...filterKeys, ...scopeKeys, 'page', 'pageSize', 'q', 'sort', 'direction',
      'eligibility', 'subscriptionStatus', 'poolStatus'].includes(key)) ||
      !poolSorts.includes(sort) || !['asc', 'desc'].includes(direction) ||
      (eligibility !== undefined && !eligibilities.includes(eligibility)) ||
      (subscriptionStatus !== undefined && !statuses.includes(subscriptionStatus)) ||
      (poolStatus !== undefined && !poolStatuses.includes(poolStatus))) {
    throw invalid('Use supported license pool filters and sort options.');
  }
  const filters = Object.fromEntries(filterKeys.filter(key => query[key] !== undefined)
    .map(key => [key, integer(query[key], key.replace(/Id$/, ' ID'))]));
  return { ...filters, q: search(q), page: integer(page, 'page'),
    pageSize: integer(pageSize, 'page size', 100), sort, direction, eligibility,
    subscriptionStatus, poolStatus, scope: readScope(query), scopeOperational: query.scopeOperational === 'true' };
}

function readPoolOptions(query) {
  if (!poolOptionKinds.includes(query.kind) ||
      Object.keys(query).some(key => !['kind', 'q', 'page', ...scopeKeys].includes(key))) {
    throw invalid('Select a supported license pool filter.');
  }
  return { kind: query.kind, q: search(query.q), page: integer(query.page ?? '1', 'page'),
    scope: readScope(query), scopeOperational: query.scopeOperational === 'true' };
}

function readSubscriptionOptions(query) {
  if (Object.keys(query).some(key => !['q', 'page'].includes(key))) {
    throw invalid('Use supported subscription lookup parameters.');
  }
  return { q: search(query.q), page: integer(query.page ?? '1', 'page') };
}

module.exports = { hasPoolPage, readPoolPage, readPoolOptions, readSubscriptionOptions, poolStatuses };
