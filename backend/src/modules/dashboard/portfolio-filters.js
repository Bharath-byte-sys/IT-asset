'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { statuses } = require('../reports/reports.definition.js');

const portfolioIds = ['buhId', 'divisionId', 'departmentId', 'vendorId'];

function readPortfolioFilters(query, statusKey = 'status') {
  const filters = {};
  for (const key of portfolioIds) {
    if (query[key] === undefined) continue;
    if (typeof query[key] !== 'string' || !/^[1-9]\d*$/u.test(query[key]) || Number(query[key]) > 4294967295) {
      throw new AuthError(400, 'INVALID_PORTFOLIO_FILTER', 'Select a valid organization or vendor filter.');
    }
    filters[key] = Number(query[key]);
  }
  if (query[statusKey] !== undefined) {
    if (!statuses.includes(query[statusKey])) {
      throw new AuthError(400, 'INVALID_PORTFOLIO_FILTER', 'Select a supported subscription status.');
    }
    filters.status = query[statusKey];
  }
  return filters;
}

function readPortfolioMode(value) {
  if (value === undefined) return false;
  if (value === 'true') return true;
  throw new AuthError(400, 'INVALID_PORTFOLIO_FILTER', 'Select a supported dashboard cohort.');
}

module.exports = { portfolioIds, readPortfolioFilters, readPortfolioMode };
