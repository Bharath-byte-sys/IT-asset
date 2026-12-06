'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { createOrganizationAccessPolicy } = require('../organization-access/organization-access.policy.js');
const { readId } = require('../organization/organization.validation.js');
const { readBusinessExpenditure, readBusinessDemoExpenditure } = require('../reports/official-expenditure.repository.js');
const { codesAreProtected } = require('../organization/buh-display-label.js');
const { loadBusinessPhysicalAssets } = require('./business-asset-dashboard.repository.js');
const { buildPreview } = require('../demo-preview/demo-preview.service.js');
const {
  loadBusinessDashboardScope, hasBusinessDashboardFilterScope, loadBusinessActiveSubscriptions,
} = require('./business-dashboard.repository.js');

const reportFields = new Set(['buhId', 'divisionId', 'departmentId', 'month', 'financialYear']);
const assetFields = new Set(['buhId', 'divisionId', 'departmentId']);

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

function readAssetFilters(query) {
  if (Object.keys(query).some(key => !assetFields.has(key))) {
    throw invalidFilter('The request includes an unsupported dashboard filter.');
  }
  const filters = {};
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
  loadPhysicalAssets = loadBusinessPhysicalAssets,
  loadDemoExpenditure = readBusinessDemoExpenditure,
  loadDemoPreview = (transaction, grants) => buildPreview(transaction, { grants, includeDetails: false }),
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
        const [expenditure, activeSubscriptions, demoExpenditure] = await Promise.all([
          loadExpenditure(transaction, grants, filters),
          loadActiveSubscriptions(transaction, grants, filters),
          loadDemoExpenditure(transaction, grants, filters),
        ]);
        // The demonstration ledger exists only in the dedicated fixture database and stays a separate, labelled field.
        return {
          reporting: { currency: null, financialYearStartMonth: null, basis: 'calendar' }, expenditure, activeSubscriptions,
          ...(demoExpenditure && { demoExpenditure }),
        };
      });
    },

    // Labelled Phase 1 Demo Preview, restricted to the caller's grants inside the same read-only access transaction.
    getDemoPreview(session, query) {
      return access.withBusinessDashboardAccess(session, (transaction, grants) => {
        if (Object.keys(query).length) throw invalidFilter('The Demo Preview does not accept filters.');
        return loadDemoPreview(transaction, grants);
      });
    },

    // Read-only: runs in the policy's read-only transaction, and every asset row is restricted to the caller's grants.
    getPhysicalAssets(session, query) {
      return access.withBusinessDashboardAccess(session, async (transaction, grants) => {
        const filters = readAssetFilters(query);
        if (!await hasFilterScope(transaction, grants, filters)) {
          throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
        }
        return loadPhysicalAssets(transaction, grants, filters, { hideEmployeeCodes: codesAreProtected(session) });
      });
    },
  };
}

module.exports = { createBusinessDashboardService };
