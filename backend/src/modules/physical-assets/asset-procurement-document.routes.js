'use strict';

const { Router, raw } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { AuthError } = require('../auth/auth.service.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { MIME_TYPES } = require('../subscription-documents/document-content.js');
const { permissions } = require('./physical-asset.policy.js');
const { createAssetProcurementDocumentService } = require('./asset-procurement-document.service.js');

const base = '/physical-assets/procurements/:procurementId/documents';
const staff = ['admin', 'it_manager'];

function mediaType(request) {
  return request.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
}

// Procurement evidence follows the procurement write grant (register), like the drafts themselves.
function createAssetProcurementDocumentRoutes(auth, loadPermissions = listRolePermissions,
  service = createAssetProcurementDocumentService()) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const listOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token, X-Document-Filename, X-Document-Type');
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const hasPermission = async (id, role, permission, developmentLogin) =>
    (await loadPermissions(id, role, [permission], developmentLogin)).includes(permission);
  const view = [authenticate(auth), authorize(staff, { permission: permissions.view, scope: 'global' }, hasPermission)];
  const allowUpload = authorize(staff, { permission: permissions.register, scope: 'global' }, hasPermission);
  const readFile = raw({ type: MIME_TYPES, limit: service.maxBytes, inflate: false });

  function receiveUpload(request, response, next) {
    if (!MIME_TYPES.includes(mediaType(request))) {
      throw new AuthError(415, 'UNSUPPORTED_ASSET_PROCUREMENT_DOCUMENT', 'Choose a PDF, PNG, JPEG, XLSX or CSV document.');
    }
    return readFile(request, response, error => next(error?.status === 415
      ? new AuthError(415, 'UNSUPPORTED_ASSET_PROCUREMENT_DOCUMENT', 'Send an uncompressed document request body.') : error));
  }

  router.route(base).options(listOrigin)
    .get(listOrigin, ...view, async (request, response) => {
      response.set('Cache-Control', 'private, no-store').json({ items: await service.list(request.params.procurementId) });
    })
    .post(listOrigin, ...view, allowUpload, csrf, receiveUpload, async (request, response) => {
      const item = await service.upload(request.params.procurementId, {
        bytes: request.body, mimeType: mediaType(request), encodedFilename: request.get('X-Document-Filename'),
        documentType: request.get('X-Document-Type'),
      }, { actorUserId: Number(response.locals.auth.user.id), ipAddress: request.ip });
      response.set('Cache-Control', 'private, no-store').status(201).json({ item });
    });

  router.route(base + '/:documentId/download').options(readOrigin)
    .get(readOrigin, ...view, async (request, response) => {
      const { item, bytes } = await service.download(request.params.procurementId, request.params.documentId);
      response.set('Cache-Control', 'private, no-store')
        .set('X-Content-Type-Options', 'nosniff')
        .set('Content-Security-Policy', "sandbox; default-src 'none'")
        .attachment(item.originalFilename).type(item.mimeType).send(bytes);
    });

  return router;
}

module.exports = { createAssetProcurementDocumentRoutes };
