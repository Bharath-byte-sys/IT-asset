'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { getDashboardPolicy } = require('./dashboard.validation.js');
const {
  loadDashboardPermissions, hasOrganizationScope, loadManagerSummary,
  loadDashboardLicenseMetrics, loadDashboardFinancialMetrics,
} = require('./dashboard.repository.js');

const previewReadPermissions = new Set(['employees.view', 'subscriptions.view', 'licenses.view', 'reports.view']);

function createDashboardService(loadPermissions = loadDashboardPermissions, checkScope = hasOrganizationScope,
  loadSummary = loadManagerSummary, loadLicenseMetrics = loadDashboardLicenseMetrics,
  loadFinancialMetrics = loadDashboardFinancialMetrics) {
  return {
    async getDashboard(session, role, { accessOnly = false } = {}) {
      const { user, developmentEmployeeCodeLogin } = session;
      const { permission, allowedPermissions } = getDashboardPolicy(role, { includeOptional: !developmentEmployeeCodeLogin });
      const permissions = developmentEmployeeCodeLogin
        ? allowedPermissions.filter(code => code === permission || previewReadPermissions.has(code))
        : allowedPermissions;
      const grants = new Set(await loadPermissions(user.id, role, permissions, developmentEmployeeCodeLogin));
      if (!grants.has(permission)) throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
      const dashboard = { user, role, capabilities: permissions.filter(code => grants.has(code)) };
      if (role === 'business_user') {
        dashboard.organizationScopeConfigured = await checkScope(user.id);
      } else if (!accessOnly && !developmentEmployeeCodeLogin) {
        if (role === 'it_manager' && grants.has('subscriptions.view')) dashboard.summary = await loadSummary();
        if (grants.has('licenses.view')) dashboard.licenseMetrics = await loadLicenseMetrics();
        if (role === 'admin' || grants.has('subscriptions.view')) {
          dashboard.financialMetrics = await loadFinancialMetrics();
        }
      }
      return dashboard;
    },
  };
}

module.exports = { createDashboardService };
