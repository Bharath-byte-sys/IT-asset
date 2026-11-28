'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { createOrganizationAccessPolicy } = require('../organization-access/organization-access.policy.js');
const { readId } = require('../organization/organization.validation.js');
const { readBusinessExpenditure } = require('../reports/official-expenditure.repository.js');
const {
  loadBusinessDashboardScope, hasBusinessDashboardFilterScope, loadBusinessActiveSubscriptions,
} = require('./business-dashboard.repository.js');

const reportFields = new Set(['buhId', 'divisionId', 'departmentId', 'month', 'financialYear']);

function invalidFilter(message) {
  return new AuthError(400, 'INVALID_DASHBOARD_FILTER', message);
}

function readReportFilters(query) {
  if (Object.keys(query).some(key => !reportFields.has(key))) {
    throw invalidFilter('The request includes an unsupported dashboard filter.');
  }
  if (Object.hasOwn(query, 'financialYear')) {
    throw invalidFilter('The financial-year filter requires an approved financial calendar.');
  }
  if (Object.hasOwn(query, 'month') &&
      (typeof query.month !== 'string' || !/^(?:[1-9]|1[0-2]|[1-9]\d{3}-(?:0[1-9]|1[0-2]))$/u.test(query.month))) {
    throw invalidFilter('Choose a valid calendar month.');
  }

  const filters = query.month === undefined ? {} : { month: query.month };
  for (const [key, label] of [['buhId', 'BUH'], ['divisionId', 'Division'], ['departmentId', 'Department']]) {
    if (Object.hasOwn(query, key)) filters[key] = readId(query[key], label);
  }
  return filters;
}

function createBusinessDashboardService(
  access = createOrganizationAccessPolicy(),
  loadScope = loadBusinessDashboardScope,
  hasFilterScope = hasBusinessDashboardFilterScope,
  loadExpenditure = readBusinessExpenditure,
  loadActiveSubscriptions = loadBusinessActiveSubscriptions,
) {
  return {
    getScope(session, query) {
      return access.withBusinessDashboardAccess(session, (transaction, grants) => {
        if (Object.keys(query).length) throw invalidFilter('Scope lookups do not accept filters.');
        return loadScope(transaction, grants);
      });
    },

    getReport(session, query) {
      return access.withBusinessDashboardAccess(session, async (transaction, grants) => {
        const filters = readReportFilters(query);
        if (!await hasFilterScope(transaction, grants, filters)) {
          throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
        }
        const [expenditure, activeSubscriptions] = await Promise.all([
          loadExpenditure(transaction, grants, filters),
          loadActiveSubscriptions(transaction, grants, filters),
        ]);
        return { reporting: { currency: null, financialYearStartMonth: null, basis: 'calendar' }, expenditure, activeSubscriptions };
      });
    },
  };
}

module.exports = { createBusinessDashboardService };
