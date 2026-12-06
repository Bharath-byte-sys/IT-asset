'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin } = require('../auth/auth.http.js');
const { ROLES } = require('../auth/auth.types.js');
const { createDashboardController } = require('./dashboard.controller.js');
const { createBusinessDashboardService } = require('./business-dashboard.service.js');
const { createItDashboardService } = require('./it-dashboard.service.js');
const { loadDashboardPermissions } = require('./dashboard.repository.js');
const { getDashboardPolicy } = require('./dashboard.validation.js');

function createDashboardRoutes(
  options,
  loadPermissions = loadDashboardPermissions,
  checkScope,
  loadSummary,
  businessDashboard = createBusinessDashboardService(),
  loadLicenseMetrics,
  loadFinancialMetrics,
  itDashboard = createItDashboardService({ loadPermissions }),
) {
  const router = Router();
  const controller = createDashboardController(loadPermissions, checkScope, loadSummary, loadLicenseMetrics, loadFinancialMetrics);
  router.use(authOrigin(options.origin));
  const authenticateRead = authenticate(options, { allowPreviewRead: true });

  for (const role of ROLES) {
    const { path, permission } = getDashboardPolicy(role);
    router.get(path, authenticateRead,
      authorize([role], { permission, scope: 'global' }, async (userId, currentRole, required, developmentLogin) =>
        (await loadPermissions(userId, currentRole, [required], developmentLogin)).includes(required)),
      controller.forRole(role));
  }
  const authenticateSession = authenticate(options);
  for (const role of ['admin', 'it_manager']) {
    const { path } = getDashboardPolicy(role);
    router.get(path + '/overview', authenticateSession, async (request, response) => {
      const overview = await itDashboard.getOverview(response.locals.auth, role, request.query);
      response.set('Cache-Control', 'no-store').json(overview);
    });
  }
  const { path: businessPath, permission: businessPermission } = getDashboardPolicy('business_user');
  const dashboardAccess = authorize(['business_user'], { permission: businessPermission, scope: 'global' },
    async (id, role, permission) => (await loadPermissions(id, role, [permission], false)).includes(permission));
  router.get(businessPath + '/scope', authenticateSession, dashboardAccess, async (request, response) => {
    response.json(await businessDashboard.getScope(response.locals.auth, request.query));
  });
  router.get(businessPath + '/report', authenticateSession, dashboardAccess, async (request, response) => {
    response.json(await businessDashboard.getReport(response.locals.auth, request.query));
  });
  router.get(businessPath + '/physical-assets', authenticateSession, dashboardAccess, async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await businessDashboard.getPhysicalAssets(response.locals.auth, request.query));
  });
  // Labelled DEMO figures restricted to the caller's grants; never part of the official report above.
  router.get(businessPath + '/demo-preview', authenticateSession, dashboardAccess, async (request, response) => {
    response.set({ 'Cache-Control': 'no-store', 'X-Data-Class': 'DEMO' })
      .json(await businessDashboard.getDemoPreview(response.locals.auth, request.query));
  });

  router.use(authenticateSession);
  return router;
}

module.exports = { createDashboardRoutes };
