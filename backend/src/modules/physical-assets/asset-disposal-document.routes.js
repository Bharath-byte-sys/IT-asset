'use strict';

const { Router, raw } = require('express');
const { listRolePermissions, authorize } = require('../../middleware/authorize.js');
const { authenticate } = require('../../middleware/authenticate.js');
const { AuthError } = require('../auth/auth.service.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { MIME_TYPES } = require('../subscription-documents/document-content.js');
const { permissions } = require('./physical-asset.policy.js');
const { createAssetDisposalDocumentService } = require('./asset-disposal-document.service.js');

const base = '/physical-assets/disposals/:disposalId/documents';
const staff = ['admin', 'it_manager'];

function mediaType(request) {
  return request.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
}

function createAssetDisposalDocumentRoutes(auth, loadPermissions = listRolePermissions, service = createAssetDisposalDocumentService()) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const listOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token, X-Document-Filename, X-Document-Type');
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const hasPermission = async (id, role, permission, developmentLogin) =>
    developmentLogin !== true && (await loadPermissions(id, role, [permission], false)).includes(permission);
  const allow = permission => authorize(staff, { permission, scope: 'global' }, hasPermission);
  const read = [authenticate(auth), allow(permissions.view)];
  const readFile = raw({ type: MIME_TYPES, limit: service.maxBytes, inflate: false });
  const unsupported = () => new AuthError(415, 'UNSUPPORTED_ASSET_DISPOSAL_DOCUMENT', 'Send an uncompressed PDF, PNG, JPEG, XLSX or CSV document.');

  function receiveUpload(request, response, next) {
    if (!MIME_TYPES.includes(mediaType(request))) throw unsupported();
    return readFile(request, response, error => next(error?.status === 415 ? unsupported() : error));
  }

  router.route(base).options(listOrigin)
    .get(listOrigin, ...read, async (request, response) => {
      const { user } = response.locals.auth;
      const canDispose = await hasPermission(user.id, user.role, permissions.dispose, false);
      const result = await service.list(request.params.disposalId, canDispose ? user : null);
      response.set('Cache-Control', 'private, no-store').json({ items: result.items, actions: { upload: result.canUpload } });
    })
    .post(listOrigin, ...read, allow(permissions.dispose), csrf, receiveUpload, async (request, response) => {
      const { user } = response.locals.auth;
      const item = await service.upload(request.params.disposalId, {
        bytes: request.body, mimeType: mediaType(request),
        encodedFilename: request.get('X-Document-Filename'), documentType: request.get('X-Document-Type'),
      }, { actorUserId: Number(user.id), role: user.role, ipAddress: request.ip });
      response.set('Cache-Control', 'private, no-store').status(201).json({ item });
    });

  router.route(base + '/:documentId/download').options(readOrigin)
    .get(readOrigin, ...read, async (request, response) => {
      const { item, bytes } = await service.download(request.params.disposalId, request.params.documentId);
      response.set('Cache-Control', 'private, no-store')
        .set('X-Content-Type-Options', 'nosniff')
        .set('Content-Security-Policy', "sandbox; default-src 'none'")
        .attachment(item.originalFilename).type(item.mimeType).send(bytes);
    });

  return router;
}

module.exports = { createAssetDisposalDocumentRoutes };
