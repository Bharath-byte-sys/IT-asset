'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { createAccessGrantsService } = require('./access-grants.service.js');

function createAccessGrantRoutes(auth, loadPermissions = listRolePermissions, service = createAccessGrantsService()) {
  const router = Router();
  const read = authenticate(auth, { allowPreviewRead: true });
  const fullSession = authenticate(auth);
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const method = methods => authOrigin(auth.origin, methods);
  const allow = permission => authorize(['admin'], { permission, scope: 'global' },
    async (id, role, required, preview) => (await loadPermissions(id, role, [required], preview)).includes(required));
  const readRoles = allow('dashboard.admin.view');
  const editRoles = allow('roles.manage');
  const manageScopes = allow('users.manage');
  const audit = (request, response) => ({ actorUserId: response.locals.auth.user.id, ipAddress: request.ip });
  const readOrigin = method('GET, OPTIONS');
  const putOrigin = method('PUT, OPTIONS');
  const scopeOrigin = method('GET, POST, OPTIONS');
  const deleteOrigin = method('DELETE, OPTIONS');

  router.route('/roles').options(readOrigin).get(readOrigin, read, readRoles, async (_request, response) => {
    const { user, developmentEmployeeCodeLogin } = response.locals.auth;
    const edit = !developmentEmployeeCodeLogin &&
      (await loadPermissions(user.id, user.role, ['roles.manage'], false)).includes('roles.manage');
    response.json({ ...await service.roles(), actions: { edit } });
  });
  router.route('/roles/:id/permissions').options(putOrigin).put(putOrigin, fullSession, editRoles, csrf,
    async (request, response) => {
      const item = await service.updatePermissions(request.params.id, request.body, audit(request, response));
      response.json({ item });
    });
  router.route('/organization-scope-options').options(readOrigin)
    .get(readOrigin, fullSession, manageScopes, async (_request, response) => {
      response.json(await service.scopeOptions());
    });
  router.route('/users/:id/scopes').options(scopeOrigin)
    .get(scopeOrigin, fullSession, manageScopes, async (request, response) => {
      response.json({ items: await service.scopes(request.params.id) });
    })
    .post(scopeOrigin, fullSession, manageScopes, csrf, async (request, response) => {
      const item = await service.assignScope(request.params.id, request.body, audit(request, response));
      response.status(201).json({ item });
    });
  router.route('/users/:id/scopes/:scopeId').options(deleteOrigin)
    .delete(deleteOrigin, fullSession, manageScopes, csrf, async (request, response) => {
      const id = await service.revokeScope(request.params.id, request.params.scopeId, request.body, audit(request, response));
      response.json({ id });
    });
  return router;
}

module.exports = { createAccessGrantRoutes };
