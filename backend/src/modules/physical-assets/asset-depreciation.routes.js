'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { permissions } = require('./physical-asset.policy.js');
const { createAssetDepreciationService } = require('./asset-depreciation.service.js');

const base = '/physical-assets/depreciation';
const financePermission = 'settings.manage';

function createAssetDepreciationRoutes(auth, loadPermissions, service = createAssetDepreciationService()) {
  const router = Router();
  const cors = methods => authOrigin(auth.origin, methods + ', OPTIONS');
  const hasPermission = async (id, role, required, developmentLogin) =>
    (await loadPermissions(id, role, [required], developmentLogin)).includes(required);
  const allow = permission => authorize(['admin'], { permission, scope: 'global' }, hasPermission);
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const read = [authenticate(auth), allow(permissions.view)];
  const manage = [...read, allow(permissions.masters), csrf];
  const finance = [...read, allow(permissions.masters), allow(financePermission), csrf];
  const context = (request, response) => ({ actorUserId: Number(response.locals.auth.user.id), ipAddress: request.ip });

  router.route(base).options(cors('GET')).get(cors('GET'), ...read, async (_request, response) => {
    const { user, developmentEmployeeCodeLogin } = response.locals.auth;
    const grants = await loadPermissions(user.id, user.role, [permissions.masters, financePermission], developmentEmployeeCodeLogin);
    const manage = grants.includes(permissions.masters);
    const finance = manage && grants.includes(financePermission);
    response.json({ ...await service.overview(), actions: { manage, approve: finance, post: finance } });
  });

  router.route(base + '/policies').options(cors('POST')).post(cors('POST'), ...manage, async (request, response) => {
    response.status(201).json({ item: await service.addPolicy(request.body, context(request, response)) });
  });
  router.route(base + '/policies/:id').options(cors('PUT, DELETE'))
    .put(cors('PUT, DELETE'), ...manage, async (request, response) => {
      response.json({ item: await service.changePolicy(request.params.id, request.body, context(request, response)) });
    })
    .delete(cors('PUT, DELETE'), ...manage, async (request, response) => {
      await service.deletePolicy(request.params.id, context(request, response));
      response.json({ removed: true });
    });
  for (const action of ['approve', 'retire']) {
    router.route(base + '/policies/:id/' + action).options(cors('POST')).post(cors('POST'), ...finance, async (request, response) => {
      response.json({ item: await service.decidePolicy(request.params.id, action, request.body, context(request, response)) });
    });
  }

  router.route(base + '/assets/:id/capitalize').options(cors('POST')).post(cors('POST'), ...finance, async (request, response) => {
    response.json({ item: await service.capitalize(request.params.id, request.body, context(request, response)) });
  });
  router.route(base + '/preview').options(cors('POST')).post(cors('POST'), ...read, csrf, async (request, response) => {
    response.json({ item: await service.preview(request.body) });
  });
  router.route(base + '/schedules').options(cors('POST')).post(cors('POST'), ...manage, async (request, response) => {
    response.status(201).json({ item: await service.generate(request.body, context(request, response)) });
  });
  router.route(base + '/schedules/:id').options(cors('GET')).get(cors('GET'), ...read, async (request, response) => {
    response.json({ item: await service.getSchedule(request.params.id) });
  });
  router.route(base + '/schedules/:id/post').options(cors('POST')).post(cors('POST'), ...finance, async (request, response) => {
    response.json(await service.post(request.params.id, request.body, context(request, response)));
  });
  return router;
}

module.exports = { createAssetDepreciationRoutes };

