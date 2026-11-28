'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { createNotificationService } = require('./notification.service.js');

function createNotificationRoutes(auth, loadPermissions = listRolePermissions, service = createNotificationService()) {
  const router = Router();
  const origin = authOrigin(auth.origin, 'GET, POST, PUT, OPTIONS');
  const session = authenticate(auth, { allowPreviewRead: true });
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const configure = authorize(['admin'], { permission: 'settings.manage', scope: 'global' },
    async (userId, role, permission) => (await loadPermissions(userId, role, [permission], false)).includes(permission));
  const principal = response => response.locals.auth.user;
  router.use(origin, session);
  router.get('/', async (request, response) => response.json(await service.list(principal(response), request.query)));
  router.get('/settings', configure, async (_request, response) => response.json(await service.settings(principal(response))));
  router.put('/settings', configure, csrf, async (request, response) => {
    response.json(await service.saveSettings(principal(response), request.body, { ipAddress: request.ip }));
  });
  router.post('/mark-all-read', csrf, async (_request, response) => {
    response.json(await service.markAllRead(principal(response)));
  });
  router.post('/:id/read', csrf, async (request, response) => {
    response.json(await service.markRead(principal(response), request.params.id));
  });
  return router;
}

module.exports = { createNotificationRoutes };
