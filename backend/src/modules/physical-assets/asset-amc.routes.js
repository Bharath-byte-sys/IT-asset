'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { permissions } = require('./physical-asset.policy.js');
const { createAssetAmcService } = require('./asset-amc.service.js');

const base = '/physical-assets/amc';
const staff = ['admin', 'it_manager'];

function createAssetAmcRoutes(auth, loadPermissions = listRolePermissions, service = createAssetAmcService()) {
  const router = Router();
  const createOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const updateOrigin = authOrigin(auth.origin, 'GET, PUT, OPTIONS');
  const actionOrigin = authOrigin(auth.origin, 'POST, OPTIONS');
  const hasPermission = async (id, role, permission, developmentLogin) =>
    (await loadPermissions(id, role, [permission], developmentLogin)).includes(permission);
  const allow = (roles, permission) => authorize(roles, { permission, scope: 'global' }, hasPermission);
  const read = [authenticate(auth), allow(staff, permissions.view)];
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const manage = [...read, allow(['admin'], permissions.register), csrf];
  const context = (request, response) => ({ actorUserId: Number(response.locals.auth.user.id), ipAddress: request.ip });

  router.route(base).options(createOrigin)
    .get(createOrigin, ...read, async (request, response) => {
      const { user, developmentEmployeeCodeLogin } = response.locals.auth;
      const canManage = user.role === 'admin' && await hasPermission(user.id, user.role, permissions.register, developmentEmployeeCodeLogin);
      response.set('Cache-Control', 'no-store').json({ ...await service.list(request.query), actions: { manage: canManage } });
    })
    .post(createOrigin, ...manage, async (request, response) => {
      response.status(201).json({ item: await service.create(request.body, context(request, response)) });
    });

  router.route(base + '/:id').options(updateOrigin)
    .get(updateOrigin, ...read, async (request, response) => {
      response.set('Cache-Control', 'no-store').json({ item: await service.get(request.params.id) });
    })
    .put(updateOrigin, ...manage, async (request, response) => {
      response.json({ item: await service.update(request.params.id, request.body, context(request, response)) });
    });

  router.route(base + '/:id/status').options(actionOrigin)
    .post(actionOrigin, ...manage, async (request, response) => {
      response.json({ item: await service.setStatus(request.params.id, request.body, context(request, response)) });
    });

  return router;
}

module.exports = { createAssetAmcRoutes };
