'use strict';

const { Router, raw } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { AuthError } = require('../auth/auth.service.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { CSV, XLSX, MAX_BYTES, MAX_ROWS } = require('./employee-import.file.js');
const { createEmployeeImportService } = require('./employee-import.service.js');
const { managePermission, canManageOrganization } = require('./organization.permissions.js');

function mediaType(request) {
  return request.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
}

const receiveUpload = raw({ type: [CSV, XLSX], limit: MAX_BYTES, inflate: false });
function employeeUpload(request, response, next) {
  if (![CSV, XLSX].includes(mediaType(request))) {
    throw new AuthError(415, 'UNSUPPORTED_EMPLOYEE_IMPORT_FILE', 'Choose a CSV or XLSX file.');
  }
  return receiveUpload(request, response, error => {
    next(error?.status === 415
      ? new AuthError(415, 'UNSUPPORTED_EMPLOYEE_IMPORT_FILE', 'Send an uncompressed CSV or XLSX request body.')
      : error);
  });
}

function readConfirmation(query) {
  const { sha256, rows } = query;
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256) || typeof rows !== 'string'
      || rows.length > MAX_ROWS * 8 || !/^[1-9]\d*(?:,[1-9]\d*)*$/u.test(rows)
      || Object.keys(query).length !== 2) {
    throw new AuthError(400, 'EMPLOYEE_IMPORT_PREVIEW_REQUIRED', 'Preview this file before confirming.');
  }
  const selected = rows.split(',').map(Number);
  const unique = new Set(selected);
  if (unique.size !== selected.length || selected.length > MAX_ROWS ||
      selected.some(row => row < 2 || row > 1048576)) {
    throw new AuthError(400, 'INVALID_EMPLOYEE_IMPORT_SELECTION', 'Preview the file again to select valid rows.');
  }
  return { sha256, selected: unique };
}

function createEmployeeImportRoutes(auth, loadPermissions = listRolePermissions, service = createEmployeeImportService()) {
  const router = Router();
  const cookie = cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf;
  const manage = authorize(['admin', 'it_manager'], { permission: managePermission, scope: 'global' },
    canManageOrganization(loadPermissions));
  router.use(authOrigin(auth.origin), authenticate(auth), manage);
  const upload = [requireCsrf(auth.origin, cookie), employeeUpload];

  router.get('/template', async (request, response) => {
    const format = request.query.format ?? 'xlsx';
    if (!['csv', 'xlsx'].includes(format) || Object.keys(request.query).some(key => key !== 'format')) {
      throw new AuthError(400, 'INVALID_EMPLOYEE_IMPORT_FORMAT', 'Choose a CSV or XLSX template.');
    }
    response.attachment('employee-import-template.' + format).set('Cache-Control', 'no-store')
      .type(format === 'csv' ? CSV : XLSX).send(await service.template(format));
  });
  router.post('/preview', ...upload, async (request, response) => {
    response.json(await service.preview(request.body, mediaType(request)));
  });
  router.post('/confirm', ...upload, async (request, response) => {
    const { sha256, selected } = readConfirmation(request.query);
    response.json(await service.confirm(request.body, mediaType(request), sha256, selected, response.locals.auth.user.id,
      { ipAddress: request.ip }));
  });
  return router;
}

module.exports = { createEmployeeImportRoutes };
