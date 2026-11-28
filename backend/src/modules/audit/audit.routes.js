'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin } = require('../auth/auth.http.js');
const { createAuditService } = require('./audit.service.js');
const { exportAuditWorkbook } = require('./audit.export.js');

function createAuditRoutes(auth, loadPermissions = listRolePermissions, service = createAuditService()) {
  const router = Router();
  const origin = authOrigin(auth.origin, 'GET, OPTIONS');
  const session = authenticate(auth, { allowPreviewRead: true });
  const admin = authorize(['admin'], { permission: 'dashboard.admin.view', scope: 'global' },
    async (id, role, permission) => (await loadPermissions(id, role, [permission], false)).includes(permission));
  router.use(origin, session, admin);
  router.get('/', async (request, response) => response.json(await service.list(request.query)));
  router.get('/export', async (request, response) => {
    const buffer = await exportAuditWorkbook(await service.exportRows(request.query));
    response.attachment('audit-logs.xlsx')
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(buffer);
  });
  return router;
}

module.exports = { createAuditRoutes };
