'use strict';

const { Router, raw } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { AuthError } = require('../auth/auth.service.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { MIME_TYPES } = require('../subscription-documents/document-content.js');
const { permissions } = require('./physical-asset.policy.js');
const { createAssetWarrantyDocumentService } = require('./asset-warranty-document.service.js');

const base = '/physical-assets/warranties/:warrantyId/documents';
const staff = ['admin', 'it_manager'];

function mediaType(request) {
  return request.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
}

function createAssetWarrantyDocumentRoutes(auth, loadPermissions = listRolePermissions, service = createAssetWarrantyDocumentService()) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const listOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token, X-Document-Filename');
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const hasPermission = async (id, role, permission, developmentLogin) =>
    developmentLogin !== true && (await loadPermissions(id, role, [permission], false)).includes(permission);
  const view = [authenticate(auth), authorize(staff, { permission: permissions.view, scope: 'global' }, hasPermission)];
  const allowUpload = authorize(['admin'], { permission: permissions.register, scope: 'global' }, hasPermission);
  const readFile = raw({ type: MIME_TYPES, limit: service.maxBytes, inflate: false });

  function receiveUpload(request, response, next) {
    if (!MIME_TYPES.includes(mediaType(request))) {
      throw new AuthError(415, 'UNSUPPORTED_ASSET_WARRANTY_DOCUMENT', 'Choose a PDF, PNG, JPEG, XLSX or CSV document.');
    }
    return readFile(request, response, error => next(error?.status === 415
      ? new AuthError(415, 'UNSUPPORTED_ASSET_WARRANTY_DOCUMENT', 'Send an uncompressed document request body.') : error));
  }

  router.route(base).options(listOrigin)
    .get(listOrigin, ...view, async (request, response) => {
      const { id, role } = response.locals.auth.user;
      const upload = role === 'admin' && await hasPermission(id, role, permissions.register, false);
      response.set('Cache-Control', 'private, no-store')
        .json({ items: await service.list(request.params.warrantyId), actions: { upload } });
    })
    .post(listOrigin, ...view, allowUpload, csrf, receiveUpload, async (request, response) => {
      const item = await service.upload(request.params.warrantyId, {
        bytes: request.body, mimeType: mediaType(request), encodedFilename: request.get('X-Document-Filename'),
      }, { actorUserId: Number(response.locals.auth.user.id), ipAddress: request.ip });
      response.set('Cache-Control', 'private, no-store').status(201).json({ item });
    });

  router.route(base + '/:documentId/download').options(readOrigin)
    .get(readOrigin, ...view, async (request, response) => {
      const { item, bytes } = await service.download(request.params.warrantyId, request.params.documentId);
      response.set('Cache-Control', 'private, no-store')
        .set('X-Content-Type-Options', 'nosniff')
        .set('Content-Security-Policy', "sandbox; default-src 'none'")
        .attachment(item.originalFilename).type(item.mimeType).send(bytes);
    });

  return router;
}

module.exports = { createAssetWarrantyDocumentRoutes };
