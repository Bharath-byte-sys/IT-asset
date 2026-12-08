'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { createCostAllocationService } = require('./cost-allocation.service.js');

function createCostAllocationRoutes(auth, loadPermissions, service = createCostAllocationService()) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const rulesOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const writeOrigin = authOrigin(auth.origin, 'POST, OPTIONS');
  const load = (user, codes) => loadPermissions(user.id, user.role, codes, false);
  const read = [authenticate(auth), authorize(['admin', 'it_manager'], { permission: 'subscriptions.view', scope: 'global' },
    async (id, role, required) => {
      const permission = role === 'admin' ? 'dashboard.admin.view' : required;
      return (await load({ id, role }, [permission])).includes(permission);
    })];
  const settings = 'settings.manage';
  const configurationAllowed = async user => user.role === 'admin' && (await load(user, [settings])).includes(settings);
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const write = [...read, authorize(['admin'], { permission: settings, scope: 'global' },
    (id, role) => configurationAllowed({ id, role })), csrf];
  const user = response => response.locals.auth.user;
  router.route('/catalog').options(readOrigin).get(readOrigin, ...read, async (_request, response) => {
    const catalog = await service.catalog();
    response.json({ ...catalog, actions: { configure: await configurationAllowed(user(response)), post: false, close: false } });
  });
  router.route('/overview').options(readOrigin).get(readOrigin, ...read, async (request, response) => {
    response.json(await service.overview(request.query));
  });
  router.route('/subscriptions/:id/rules').options(rulesOrigin)
    .get(rulesOrigin, ...read, async (request, response) => {
      response.json({ items: await service.rules(request.params.id) });
    })
    .post(rulesOrigin, ...write, async (request, response) => {
      response.status(201).json({ item: await service.addRule(request.params.id, request.body,
        user(response).id, { ipAddress: request.ip }) });
    });
  router.route('/subscriptions/:id/preview').options(readOrigin).get(readOrigin, ...read, async (request, response) => {
    response.json(await service.preview(request.params.id, request.query));
  });
  router.route('/subscriptions/:id/ledger').options(readOrigin).get(readOrigin, ...read, async (request, response) => {
    response.json(await service.ledger(request.params.id, request.query,
      { includeActions: true, canManage: await configurationAllowed(user(response)) }));
  });
  router.route('/subscriptions/:id/ledger/post').options(writeOrigin).post(writeOrigin, ...write, async (request, response) => {
    response.status(201).json(await service.post(request.params.id, request.body, user(response).id, { ipAddress: request.ip }));
  });
  router.route('/subscriptions/:id/ledger/sample-post').options(writeOrigin).post(writeOrigin, ...write, async (request, response) => {
    response.status(201).json(await service.postSample(request.params.id, request.body, user(response).id, { ipAddress: request.ip }));
  });
  router.route('/subscriptions/:id/ledger/close').options(writeOrigin).post(writeOrigin, ...write, async (request, response) => {
    response.json(await service.close(request.params.id, request.body, user(response).id, { ipAddress: request.ip }));
  });
  return router;
}

module.exports = { createCostAllocationRoutes };
