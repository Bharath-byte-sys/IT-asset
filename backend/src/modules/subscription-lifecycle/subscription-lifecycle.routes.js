'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { getDashboardPolicy } = require('../dashboard/dashboard.validation.js');
const { createSubscriptionLifecycleService } = require('./subscription-lifecycle.service.js');

function createSubscriptionLifecycleRoutes(auth, loadPermissions = listRolePermissions,
  service = createSubscriptionLifecycleService()) {
  const router = Router();
  const origin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const authenticateSession = authenticate(auth);
  const readGrant = role => role === 'admin' ? getDashboardPolicy('admin').permission : 'subscriptions.view';
  const read = authorize(['admin', 'it_manager'], { permission: 'subscriptions.view', scope: 'global' },
    async (id, role, _permission, developmentLogin) => {
      const permission = readGrant(role);
      return (await loadPermissions(id, role, [permission], developmentLogin)).includes(permission);
    });
  const manage = authorize(['admin'], { permission: 'settings.manage', scope: 'global' },
    async (id, role, permission, developmentLogin) => !developmentLogin &&
      (await loadPermissions(id, role, [permission], false)).includes(permission));
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);

  async function access(response) {
    const { user, developmentEmployeeCodeLogin } = response.locals.auth;
    const grants = await loadPermissions(user.id, user.role, ['settings.manage', 'licenses.view', 'licenses.revoke'],
      developmentEmployeeCodeLogin);
    const viewAllocations = grants.includes('licenses.view');
    return {
      actorId: user.id,
      manage: user.role === 'admin' && !developmentEmployeeCodeLogin && grants.includes('settings.manage'),
      viewAllocations,
      revokeAllocations: !developmentEmployeeCodeLogin && viewAllocations && grants.includes('licenses.revoke'),
    };
  }

  const path = '/subscriptions/:id/';
  router.route(path + 'lifecycle').options(origin)
    .get(origin, authenticateSession, read, async (request, response) => {
      response.set('Cache-Control', 'no-store');
      response.json(await service.get(request.params.id, await access(response)));
    });
  for (const action of ['suspend', 'reactivate', 'cancel', 'expire', 'archive']) {
    router.route(path + action).options(origin)
      .post(origin, authenticateSession, read, manage, csrf, async (request, response) => {
        response.set('Cache-Control', 'no-store');
        response.json(await service.change(request.params.id, action, request.body, await access(response), request.ip));
      });
  }
  return router;
}

module.exports = { createSubscriptionLifecycleRoutes };
