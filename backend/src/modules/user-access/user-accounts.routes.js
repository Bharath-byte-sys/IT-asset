'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { createUserAccountService } = require('./user-accounts.service.js');

function createUserAccountRoutes(auth, loadPermissions = listRolePermissions,
  service = createUserAccountService({ deliverPasswordReset: auth.deliverPasswordReset })) {
  const router = Router();
  const readSession = authenticate(auth, { allowPreviewRead: true });
  const writeSession = authenticate(auth);
  const allowed = authorize(['admin'], { permission: 'users.manage', scope: 'global' }, async (id, role, permission, preview) =>
    (await loadPermissions(id, role, [permission], preview)).includes(permission));
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const options = methods => authOrigin(auth.origin, methods);
  const actorId = response => response.locals.auth.user.id;
  const audit = request => ({ ipAddress: request.ip });
  const actions = response => ({ manage: !response.locals.auth.developmentEmployeeCodeLogin });
  const listing = options('GET, POST, OPTIONS');
  const lookup = options('GET, OPTIONS');
  const item = options('GET, PATCH, OPTIONS');
  const status = options('PATCH, OPTIONS');
  const reset = options('POST, OPTIONS');

  router.route('/users').options(listing)
    .get(listing, readSession, allowed, async (request, response) => {
      response.json({ ...await service.list(request.query), actions: actions(response) });
    })
    .post(listing, writeSession, allowed, csrf, async (request, response) => {
      response.status(201).json(await service.create(actorId(response), request.body, audit(request)));
    });
  router.route('/users/lookups').options(lookup)
    .get(lookup, writeSession, allowed, async (request, response) => {
      // Always fresh: newly added employees appear in the Add User dropdown at once.
      response.set('Cache-Control', 'no-store').json({ ...await service.lookups(request.query), actions: actions(response) });
    });
  router.route('/users/:id').options(item)
    .get(item, readSession, allowed, async (request, response) => {
      response.json({ ...await service.get(request.params.id), actions: actions(response) });
    })
    .patch(item, writeSession, allowed, csrf, async (request, response) => {
      response.json(await service.edit(actorId(response), request.params.id, request.body, audit(request)));
    });
  router.route('/users/:id/status').options(status)
    .patch(status, writeSession, allowed, csrf, async (request, response) => {
      response.json(await service.setStatus(actorId(response), request.params.id, request.body, audit(request)));
    });
  router.route('/users/:id/password-reset').options(reset)
    .post(reset, writeSession, allowed, csrf, async (request, response) => {
      response.json(await service.reset(actorId(response), request.params.id, request.body, audit(request)));
    });
  return router;
}

module.exports = { createUserAccountRoutes };
