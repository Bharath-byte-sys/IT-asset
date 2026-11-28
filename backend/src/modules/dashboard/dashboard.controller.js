'use strict';

const { createDashboardService } = require('./dashboard.service.js');

function createDashboardController(loadPermissions, checkScope, loadSummary, loadLicenseMetrics, loadFinancialMetrics) {
  const service = createDashboardService(loadPermissions, checkScope, loadSummary, loadLicenseMetrics, loadFinancialMetrics);
  return { forRole: role => async (request, response) => {
    response.json(await service.getDashboard(response.locals.auth, role, { accessOnly: request.query.view === 'access' }));
  } };
}

module.exports = { createDashboardController };
