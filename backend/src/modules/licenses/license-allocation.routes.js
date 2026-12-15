'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { createLicenseAllocationService } = require('./license-allocation.service.js');
const { createLicenseSetupService } = require('./license-setup.service.js');
const { createLicenseExitService } = require('./license-exit.service.js');
const { getDashboardPolicy } = require('../dashboard/dashboard.validation.js');
const { readPortfolioFilters } = require('../dashboard/portfolio-filters.js');
const { hasPoolPage, readPoolPage, readPoolOptions, readSubscriptionOptions } = require('./license-pool-register.validation.js');
const { createFinancialReadService } = require('../finance/financial-read.service.js');
const { codesAreProtected } = require('../organization/buh-display-label.js');

const viewPermission = 'licenses.view';
const allocatePermission = 'licenses.allocate';
const revokePermission = 'licenses.revoke';
const setupPermission = 'settings.manage';
const managerRevisionPermissions = ['subscriptions.view', 'subscriptions.update'];
const licenseRoles = ['admin', 'it_manager'];

function createLicenseAllocationRoutes(auth, loadPermissions = listRolePermissions,
  service = createLicenseAllocationService(), setup = createLicenseSetupService(), exit = createLicenseExitService(),
  finance = createFinancialReadService()) {
  const router = Router();
  const path = '/licenses/allocations';
  const origin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const authenticateSession = authenticate(auth);
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const roleGate = (roles, required) => authorize(roles, { permission: required[0], scope: 'global' },
    async (id, role) => {
      const grants = await loadPermissions(id, role, required, false);
      return required.every(permission => grants.includes(permission));
    });
  const read = [authenticateSession, roleGate(licenseRoles, [viewPermission])];
  const readFinancial = authorize(licenseRoles, { permission: 'subscriptions.view', scope: 'global' },
    async (id, role, required, developmentLogin) => {
      const permission = role === 'admin' ? getDashboardPolicy('admin').permission : required;
      return (await loadPermissions(id, role, [permission], developmentLogin)).includes(permission);
    });
  const allocation = roleGate(licenseRoles, [viewPermission, allocatePermission]);
  const subscriptionView = role => role === 'admin' ? getDashboardPolicy('admin').permission : 'subscriptions.view';
  const bulkAllocation = authorize(licenseRoles, { permission: allocatePermission, scope: 'global' },
    async (id, role, _permission, developmentLogin) => {
      if (developmentLogin) return false;
      const required = [viewPermission, allocatePermission, subscriptionView(role)];
      const grants = await loadPermissions(id, role, required, false);
      return required.every(permission => grants.includes(permission));
    });
  const revocation = roleGate(licenseRoles, [viewPermission, revokePermission]);
  const reassignment = roleGate(licenseRoles, [viewPermission, allocatePermission, revokePermission]);
  const writeSetup = roleGate(['admin'], [viewPermission, setupPermission]);
  const reviseCapacity = authorize(licenseRoles, { permission: viewPermission, scope: 'global' }, async (id, role) => {
    const required = [viewPermission, ...(role === 'admin' ? [setupPermission] : managerRevisionPermissions)];
    const grants = await loadPermissions(id, role, required, false);
    return required.every(permission => grants.includes(permission));
  });
  const actor = response => response.locals.auth.user;
  const getPermissions = (user, permissions) => loadPermissions(user.id, user.role, permissions, false);

  router.route(path).options(origin)
    .get(origin, ...read, async (request, response) => {
      const user = actor(response);
      const browse = subscriptionView(user.role);
      const grants = await getPermissions(user, [allocatePermission, revokePermission, browse]);
      const allocate = grants.includes(allocatePermission);
      const revoke = grants.includes(revokePermission);
      const bulkAllocate = allocate && !response.locals.auth.developmentEmployeeCodeLogin && grants.includes(browse);
      response.json({ ...await service.list(request.query),
        actions: { allocate, revoke, reassign: allocate && revoke, ...(bulkAllocate && { bulkAllocate: true }) } });
    })
    .post(origin, authenticateSession, allocation, csrf, async (request, response) => {
      response.status(201).json({ item: await service.allocate(request.body, actor(response).id,
        { ipAddress: request.ip }) });
    });

  router.route(path + '/lookups').options(origin)
    .get(origin, authenticateSession, allocation, async (request, response) => {
      const result = await setup.lookups(request.query, {
        hideEmployeeCodes: response.locals.auth.employeeCodesHidden,
      });
      // Always read fresh from the database so newly added employees and pools appear at once.
      response.set('Cache-Control', 'no-store').json(Array.isArray(result) ? { items: result } : result);
    });

  router.route(path + '/bulk/sources').options(origin)
    .get(origin, authenticateSession, bulkAllocation, async (request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await service.bulkSources(request.query) });
    });
  router.route(path + '/bulk/preview').options(origin)
    .get(origin, authenticateSession, bulkAllocation, async (request, response) => {
      const preview = await service.bulkPreview(request.query, { hideEmployeeCodes: codesAreProtected(response.locals.auth) });
      response.set('Cache-Control', 'no-store').json(preview);
    });
  router.route(path + '/bulk/confirm').options(origin)
    .post(origin, authenticateSession, bulkAllocation, csrf, async (request, response) => {
      const items = await service.bulkConfirm(request.body, actor(response).id, {
        ipAddress: request.ip, hideEmployeeCodes: codesAreProtected(response.locals.auth),
      });
      response.set('Cache-Control', 'no-store').status(201).json({ items });
    });

  // Bulk allocation by department: choose departments, then tick employees.
  router.route(path + '/bulk/departments').options(origin)
    .get(origin, authenticateSession, allocation, async (request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await service.bulkDepartments(request.query) });
    });
  router.route(path + '/bulk/employees').options(origin)
    .get(origin, authenticateSession, allocation, async (request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await service.bulkEmployees(request.query) });
    })
    .post(origin, authenticateSession, allocation, csrf, async (request, response) => {
      const items = await service.bulkAllocateEmployees(request.body, actor(response).id, { ipAddress: request.ip });
      response.set('Cache-Control', 'no-store').status(201).json({ items });
    });

  router.route(path + '/:id').options(origin).get(origin, ...read, async (request, response) => {
    response.json({ item: await service.get(request.params.id) });
  });
  router.route(path + '/:id/revoke').options(origin)
    .post(origin, authenticateSession, revocation, csrf, async (request, response) => {
      response.json({ item: await service.revoke(request.params.id, request.body, actor(response).id,
        { ipAddress: request.ip }) });
    });
  router.route(path + '/:id/reassign').options(origin)
    .post(origin, authenticateSession, reassignment, csrf, async (request, response) => {
      response.status(201).json({ item: await service.reassign(request.params.id, request.body, actor(response).id,
        { ipAddress: request.ip }) });
    });

  const queuePath = '/licenses/exit-queue';
  router.route(queuePath).options(origin).get(origin, ...read, async (request, response) => {
    const grants = await getPermissions(actor(response), [revokePermission]);
    const queue = await exit.list(request.query, { hideEmployeeCode: response.locals.auth.employeeCodesHidden });
    response.json({ ...queue, actions: { revoke: grants.includes(revokePermission) } });
  });
  router.route(queuePath + '/:employeeId/revoke-all').options(origin)
    .post(origin, authenticateSession, revocation, csrf, async (request, response) => {
      response.json(await exit.revokeAll(request.params.employeeId, request.body, actor(response).id,
        { ipAddress: request.ip }));
    });

  async function listPools(request, response) {
    const user = actor(response);
    const permissions = user.role === 'admin' ? [setupPermission] : managerRevisionPermissions;
    const grants = await getPermissions(user, permissions);
    const canCreate = user.role === 'admin' && grants.includes(setupPermission);
    const canRevise = permissions.every(permission => grants.includes(permission));
    if (hasPoolPage(request.query)) {
      response.json(await setup.poolPage(readPoolPage(request.query), { canCreate, canRevise }));
      return;
    }
    const filters = readPortfolioFilters(request.query, 'subscriptionStatus');
    const operationalOnly = request.query.eligibility === 'operational';
    response.json(await setup.list({ canCreate, canRevise, ...(Object.keys(filters).length && { filters }),
      ...(operationalOnly && { operationalOnly }) }));
  }

  router.route('/licenses/setup').options(origin).get(origin, ...read, listPools);
  router.route('/licenses/types').options(origin)
    .get(origin, ...read, async (_request, response) => {
      response.json({ items: await setup.listTypes() });
    })
    .post(origin, authenticateSession, writeSetup, csrf, async (request, response) => {
      response.status(201).json({ item: await setup.createType(request.body, actor(response).id,
        { ipAddress: request.ip }) });
    });
  const editTypeOrigin = authOrigin(auth.origin, 'PATCH, OPTIONS');
  router.route('/licenses/types/:id').options(editTypeOrigin)
    .patch(editTypeOrigin, authenticateSession, writeSetup, csrf, async (request, response) => {
      response.json({ item: await setup.updateType(request.params.id, request.body, actor(response).id,
        { ipAddress: request.ip }) });
    });
  router.route('/licenses/pools').options(origin)
    .get(origin, ...read, listPools)
    .post(origin, authenticateSession, writeSetup, csrf, async (request, response) => {
      response.status(201).json({ item: await setup.createPool(request.body, actor(response).id,
        { ipAddress: request.ip }) });
    });
  router.route('/licenses/pools/filter-options').options(origin).get(origin, ...read, async (request, response) => {
    response.json(await setup.poolOptions(readPoolOptions(request.query)));
  });
  router.route('/licenses/pools/subscription-options').options(origin)
    .get(origin, authenticateSession, writeSetup, async (request, response) => {
      response.json(await setup.subscriptionOptions(readSubscriptionOptions(request.query)));
    });
  const financialOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  router.route('/licenses/pools/:id/financial').options(financialOrigin)
    .get(financialOrigin, ...read, readFinancial, async (request, response) => {
      response.set('Cache-Control', 'no-store').json(await finance.pool(request.params.id, request.query));
    });
  router.route('/licenses/pools/:id/revise-capacity').options(origin)
    .post(origin, authenticateSession, reviseCapacity, csrf, async (request, response) => {
      response.json({ item: await setup.reviseCapacity(request.params.id, request.body, actor(response).id,
        { ipAddress: request.ip }) });
    });
  return router;
}

module.exports = { createLicenseAllocationRoutes };
