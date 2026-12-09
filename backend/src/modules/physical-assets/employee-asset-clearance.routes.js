'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { permissions } = require('./physical-asset.policy.js');
const { createEmployeeAssetClearanceService } = require('./employee-asset-clearance.js');

const base = '/physical-assets/clearances';
const staff = ['admin', 'it_manager'];

function createEmployeeAssetClearanceRoutes(auth, loadPermissions, service = createEmployeeAssetClearanceService()) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const createOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const updateOrigin = authOrigin(auth.origin, 'GET, PUT, OPTIONS');
  const actionOrigin = authOrigin(auth.origin, 'POST, OPTIONS');
  const hasPermission = async (id, role, permission, developmentLogin) =>
    (await loadPermissions(id, role, [permission], developmentLogin)).includes(permission);
  const allow = (roles, permission) => authorize(roles, { permission, scope: 'global' }, hasPermission);
  const read = [authenticate(auth), allow(staff, permissions.view)];
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const manage = [...read, allow(staff, permissions.assign), csrf];
  const approveException = [...read, allow(['admin'], permissions.assign), csrf];
  const context = (request, response) => ({ actorUserId: Number(response.locals.auth.user.id), ipAddress: request.ip });

  router.route(base).options(createOrigin)
    .get(createOrigin, ...read, async (_request, response) => {
      const { user, developmentEmployeeCodeLogin } = response.locals.auth;
      const staffCanManage = await hasPermission(user.id, user.role, permissions.assign, developmentEmployeeCodeLogin);
      response.json({ items: await service.list(), actions: { manage: staffCanManage, approveException: staffCanManage && user.role === 'admin' } });
    })
    .post(createOrigin, ...manage, async (request, response) => {
      response.status(201).json({ item: await service.create(request.body, context(request, response)) });
    });

  router.route(base + '/employees').options(readOrigin)
    .get(readOrigin, ...read, async (_request, response) => {
      response.json({ items: await service.employees() });
    });

  router.route(base + '/employees/:employeeId').options(readOrigin)
    .get(readOrigin, ...read, async (request, response) => {
      response.json(await service.employee(request.params.employeeId));
    });

  router.route(base + '/:id').options(updateOrigin)
    .get(updateOrigin, ...read, async (request, response) => {
      response.json({ item: await service.get(request.params.id) });
    })
    .put(updateOrigin, ...manage, async (request, response) => {
      response.json({ item: await service.update(request.params.id, request.body, context(request, response)) });
    });

  for (const action of ['finalize', 'cancel', 'exception']) {
    const guard = action === 'exception' ? approveException : manage;
    router.route(base + '/:id/' + action).options(actionOrigin)
      .post(actionOrigin, ...guard, async (request, response) => {
        response.json({ item: await service[action](request.params.id, request.body, context(request, response)) });
      });
  }

  for (const action of ['missing', 'resolve']) {
    const guard = action === 'resolve' ? approveException : manage;
    router.route(base + '/:id/items/:itemId/' + action).options(actionOrigin)
      .post(actionOrigin, ...guard, async (request, response) => {
        response.json({ item: await service.changeItem(request.params.id, request.params.itemId, request.body, context(request, response), action) });
      });
  }
  return router;
}

module.exports = { createEmployeeAssetClearanceRoutes };
