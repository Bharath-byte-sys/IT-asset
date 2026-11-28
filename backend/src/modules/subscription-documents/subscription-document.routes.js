'use strict';

const { Router, raw } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { AuthError } = require('../auth/auth.service.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { MIME_TYPES } = require('./document-content.js');
const { createSubscriptionDocumentService } = require('./subscription-document.service.js');

const base = '/subscriptions/:subscriptionId/documents';

function mediaType(request) {
  return request.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
}

function createSubscriptionDocumentRoutes(auth, loadPermissions = listRolePermissions, service = createSubscriptionDocumentService()) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const listOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token, X-Document-Filename');
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const staff = ['admin', 'it_manager'];
  const mayRead = authorize(staff, { permission: 'subscriptions.view', scope: 'global' },
    async (id, role, permission, development) => {
      if (development) return false;
      const required = role === 'admin' ? 'dashboard.admin.view' : permission;
      return (await loadPermissions(id, role, [required], false)).includes(required);
    });
  async function getAccess(request, response) {
    const { user } = response.locals.auth;
    const permission = user.role === 'admin' ? 'settings.manage' : 'subscriptions.update';
    const canUpload = (await loadPermissions(user.id, user.role, [permission], false)).includes(permission);
    return { canUpload, canUploadAdjustment: canUpload && user.role === 'admin',
      actorUserId: user.id, ipAddress: request.ip };
  }
  const read = [authenticate(auth), mayRead];
  const readFile = raw({ type: MIME_TYPES, limit: service.maxBytes, inflate: false });
  async function allowUpload(request, response, next) {
    const access = await getAccess(request, response);
    if (!access.canUpload) throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
    response.locals.documentAccess = access;
    next();
  }
  function receiveUpload(request, response, next) {
    if (!MIME_TYPES.includes(mediaType(request))) {
      throw new AuthError(415, 'UNSUPPORTED_SUBSCRIPTION_DOCUMENT', 'Choose a PDF, PNG, JPEG, XLSX or CSV document.');
    }
    return readFile(request, response, error => next(error?.status === 415
      ? new AuthError(415, 'UNSUPPORTED_SUBSCRIPTION_DOCUMENT', 'Send an uncompressed document request body.')
      : error));
  }

  router.route(base).options(listOrigin)
    .get(listOrigin, ...read, async (request, response) => {
      response.json(await service.list(request.params.subscriptionId, request.query, await getAccess(request, response)));
    })
    .post(listOrigin, ...read, csrf, allowUpload, receiveUpload, async (request, response) => {
      const item = await service.upload(request.params.subscriptionId, request.query, {
        bytes: request.body, mimeType: mediaType(request), encodedFilename: request.get('X-Document-Filename'),
      }, response.locals.documentAccess);
      response.status(201).json({ item });
    });

  router.route(base + '/:documentId').options(readOrigin)
    .get(readOrigin, ...read, async (request, response) => {
      response.json({ item: await service.read(request.params.subscriptionId, request.params.documentId) });
    });

  router.route(base + '/:documentId/download').options(readOrigin)
    .get(readOrigin, ...read, async (request, response) => {
      const { item, bytes } = await service.download(request.params.subscriptionId, request.params.documentId);
      response.set('Cache-Control', 'private, no-store')
        .set('X-Content-Type-Options', 'nosniff')
        .set('Content-Security-Policy', "sandbox; default-src 'none'")
        .attachment(item.originalFilename).type(item.mimeType).send(bytes);
    });

  return router;
}

module.exports = { createSubscriptionDocumentRoutes };
