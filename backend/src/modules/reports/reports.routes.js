'use strict';

const { codesAreProtected } = require('../organization/buh-display-label.js');

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin } = require('../auth/auth.http.js');
const { AuthError } = require('../auth/auth.service.js');
const { getReportDefinition, reports } = require('./reports.definition.js');
const { createReportsService } = require('./reports.service.js');
const { exportAttachment, writeReport } = require('./reports.export.js');

function createReportsRoutes(auth, loadPermissions, service = createReportsService()) {
  const router = Router();
  const origin = authOrigin(auth.origin, 'GET, OPTIONS');
  const authenticateRead = authenticate(auth);
  const staff = authorize(['admin', 'it_manager'], { permission: 'reports.view', scope: 'global' }, async (id, role, required) => {
    const permission = role === 'admin' ? 'dashboard.admin.view' : required;
    return (await loadPermissions(id, role, [permission], false)).includes(permission);
  });

  async function available(user) {
    const grants = await loadPermissions(user.id, user.role, ['licenses.view', 'subscriptions.view'], false);
    return reports.filter(report => report.source === 'license'
      ? grants.includes('licenses.view')
      : user.role === 'admin' || grants.includes('subscriptions.view'));
  }

  async function requireReport(type, response) {
    const definition = getReportDefinition(type);
    if (!(await available(response.locals.auth.user)).includes(definition)) {
      throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
    }
    return definition;
  }

  router.route('/catalog').options(origin).get(origin, authenticateRead, staff, async (_request, response) => {
    response.json(await service.catalog(await available(response.locals.auth.user),
      { hideEmployeeCodes: codesAreProtected(response.locals.auth) }));
  });
  router.route('/:type/export').options(origin).get(origin, authenticateRead, staff, async (request, response) => {
    const definition = await requireReport(request.params.type, response);
    const controller = new AbortController();
    const { signal } = controller;
    const stopOnDisconnect = () => {
      if (!response.writableFinished) controller.abort();
    };
    const send = report => {
      const { filename, mime } = exportAttachment(report);
      response.attachment(filename).type(mime);
      return writeReport(report, response, { signal });
    };
    response.once('close', stopOnDisconnect);
    try {
      if (service.withExportData) {
        await service.withExportData(definition, request.query, send, { signal });
      } else {
        await send(await service.exportData(definition, request.query));
      }
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.removeHeader('Content-Disposition');
      response.removeHeader('Content-Type');
      throw error;
    } finally {
      response.off('close', stopOnDisconnect);
    }
  });
  router.route('/:type').options(origin).get(origin, authenticateRead, staff, async (request, response) => {
    const definition = await requireReport(request.params.type, response);
    response.json(await service.report(definition, request.query));
  });
  return router;
}

module.exports = { createReportsRoutes };
