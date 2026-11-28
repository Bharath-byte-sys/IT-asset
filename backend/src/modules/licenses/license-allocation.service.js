'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { createLicenseAllocationRepository } = require('./license-allocation.repository.js');
const { readAllocationChange } = require('./license-allocation.validation.js');
const { portfolioIds, readPortfolioFilters, readPortfolioMode } = require('../dashboard/portfolio-filters.js');

const fields = new Set(['q', 'status', 'licenseTypeId', 'poolId', 'page', 'pageSize']);
const portfolioFields = new Set([...fields, ...portfolioIds, 'portfolio', 'subscriptionStatus']);
const maxId = 4294967295;
const allocationStatuses = ['pending', 'allocated', 'revoked', 'expired'];

function invalid(message) {
  return new AuthError(400, 'INVALID_LICENSE_ALLOCATION_FILTER', message);
}

function positiveInteger(value, limit, label) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/u.test(value) || Number(value) > limit) {
    throw invalid('Select a valid ' + label + '.');
  }
  return Number(value);
}

function listFilters(query) {
  const portfolio = readPortfolioMode(query.portfolio);
  if (Object.keys(query).some(key => !(portfolio ? portfolioFields : fields).has(key))) {
    throw invalid('Use supported allocation filters.');
  }
  const { q = '', status, licenseTypeId, poolId, page, pageSize } = query;
  if (typeof q !== 'string' || [...q].length > 255 || /[\u0000-\u001f\u007f]/u.test(q)) {
    throw invalid('Enter up to 255 characters to search allocations.');
  }
  if (status !== undefined && !allocationStatuses.includes(status)) {
    throw invalid('Select a valid allocation status.');
  }
  return {
    q: q.trim(),
    status,
    ...(portfolio && { portfolio: readPortfolioFilters(query, 'subscriptionStatus') }),
    licenseTypeId: licenseTypeId === undefined ? undefined : positiveInteger(licenseTypeId, maxId, 'license type'),
    ...(poolId !== undefined && { poolId: positiveInteger(poolId, maxId, 'license pool') }),
    page: page === undefined ? 1 : positiveInteger(page, maxId, 'page'),
    pageSize: pageSize === undefined ? 15 : positiveInteger(pageSize, 100, 'page size'),
  };
}

async function withAllocationSchema(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error?.code === 'ER_NO_SUCH_TABLE' || error?.code === 'ER_BAD_FIELD_ERROR') {
      throw new AuthError(503, 'LICENSE_ALLOCATIONS_UNAVAILABLE', 'License allocation data is unavailable.');
    }
    throw error;
  }
}

async function mutateAllocation(operation) {
  try {
    return await withAllocationSchema(operation);
  } catch (error) {
    const duplicateEmployee = error?.code === 'ER_DUP_ENTRY' &&
      /uq_license_allocations_(?:pool_employee|exclusive_employee)/u.test(error.sqlMessage ?? '');
    if (duplicateEmployee) {
      throw new AuthError(409, 'LICENSE_ALLOCATION_DUPLICATE', 'The employee already holds or reserves a matching license.');
    }
    if (['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_SIGNAL_EXCEPTION',
      'ER_CHECK_CONSTRAINT_VIOLATED', 'ER_NO_REFERENCED_ROW_2'].includes(error?.code)) {
      throw new AuthError(409, 'LICENSE_ALLOCATION_CONFLICT',
        'The allocation could not be saved. Refresh the register and try again.');
    }
    throw error;
  }
}

function createLicenseAllocationService(repository = createLicenseAllocationRepository()) {
  return {
    async list(query) {
      const filters = listFilters(query);
      const { licenseTypes, ...page } = await withAllocationSchema(() => repository.list(filters));
      return { ...page, filterOptions: { licenseTypes, statuses: allocationStatuses } };
    },

    async get(value) {
      const id = positiveInteger(value, maxId, 'allocation ID');
      const item = await withAllocationSchema(() => repository.get(id));
      if (!item) throw new AuthError(404, 'LICENSE_ALLOCATION_NOT_FOUND', 'The allocation could not be found.');
      return item;
    },

    async allocate(body, actorUserId, audit = {}) {
      const input = readAllocationChange(body, actorUserId, 'allocate');
      return mutateAllocation(() => repository.allocate(input, audit));
    },

    async revoke(value, body, actorUserId, audit = {}) {
      const id = positiveInteger(value, maxId, 'allocation ID');
      const input = readAllocationChange(body, actorUserId, 'revoke');
      return mutateAllocation(() => repository.revoke({ ...input, id }, audit));
    },

    async reassign(value, body, actorUserId, audit = {}) {
      const id = positiveInteger(value, maxId, 'allocation ID');
      const input = readAllocationChange(body, actorUserId, 'reassign');
      return mutateAllocation(() => repository.reassign({ ...input, id }, audit));
    },
  };
}

module.exports = { createLicenseAllocationService };
