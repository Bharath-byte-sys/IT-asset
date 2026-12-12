'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { AuthError } = require('../auth/auth.service.js');
const { createRenewalService } = require('./renewal.service.js');

function createRenewalRoutes(auth, loadPermissions, service = createRenewalService()) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const writeOrigin = authOrigin(auth.origin, 'POST, OPTIONS');
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const allowed = async (id, role, permission) =>
    (await loadPermissions(id, role, [permission], false)).includes(permission);
  const staff = ['admin', 'it_manager'];
  const mayRead = authorize(staff, { permission: 'subscriptions.view', scope: 'global' },
    (id, role, permission) => allowed(id, role, role === 'admin' ? 'dashboard.admin.view' : permission));
  const mayReview = authorize(staff, { permission: 'subscriptions.update', scope: 'global' },
    (id, role, permission) => allowed(id, role, role === 'admin' ? 'settings.manage' : permission));
  const maySubmit = authorize(staff, { permission: 'requests.submit', scope: 'global' },
    (id, role, permission) => allowed(id, role, role === 'admin' ? 'settings.manage' : permission));
  const adminOnly = authorize(['admin'], { permission: 'settings.manage', scope: 'global' }, allowed);
  const read = [authenticate(auth), mayRead];
  const write = [...read, mayReview, csrf];
  const user = response => response.locals.auth.user;

  async function actions({ id, role }, item) {
    const review = await allowed(id, role, role === 'admin' ? 'settings.manage' : 'subscriptions.update');
    const submit = review && (role === 'admin' || await allowed(id, role, 'requests.submit'));
    const complete = Boolean(role === 'admin' && review && item?.canComplete && await service.canComplete(id));
    return { review, cancel: role === 'admin' && review, submit, approve: false, complete };
  }

  function permittedReview(item, actions) {
    return { ...item, canReview: actions.review && item.canReview,
      ...(item.canRestart !== undefined && { canRestart: actions.review && item.canRestart }), canCancel: actions.cancel && item.canCancel };
  }

  router.route('/').options(readOrigin).get(readOrigin, ...read, async (request, response) => {
    const principal = user(response);
    const result = await service.list(request.query, principal);
    const permitted = await actions(principal);
    response.json({ ...result, items: result.items.map(item => permittedReview(item, permitted)), actions: permitted });
  });
  router.route('/terms/:termId').options(readOrigin).get(readOrigin, ...read, async (request, response) => {
    const principal = user(response);
    const item = await service.detail(request.params.termId, principal);
    const permitted = await actions(principal, item);
    response.json({ item: { ...permittedReview(item, permitted), canSubmit: permitted.submit && item.canSubmit,
      canComplete: permitted.complete }, actions: permitted });
  });
  router.route('/terms/:termId/review').options(writeOrigin).post(writeOrigin, ...write, async (request, response) => {
    const principal = user(response);
    response.json({ item: await service.review(request.params.termId, request.body, principal.id, principal,
      { ipAddress: request.ip }) });
  });
  router.route('/terms/:termId/submit').options(writeOrigin).post(writeOrigin, ...write, maySubmit, async (request, response) => {
    const result = await service.submit(request.params.termId, request.body, user(response).id, { ipAddress: request.ip });
    response.status(201).json(result);
  });
  router.route('/terms/:termId/decision').options(writeOrigin)
    .post(writeOrigin, ...read, adminOnly, csrf, async (request, response) => {
      // Approval Requests owns approval and rejection. This endpoint handles cancellation.
      const principal = user(response);
      response.json({ item: await service.decide(request.params.termId, request.body, principal.id, principal,
        { ipAddress: request.ip }) });
    });
  router.route('/terms/:termId/complete').options(writeOrigin)
    .post(writeOrigin, ...read, adminOnly, csrf, async (request, response) => {
      const actor = user(response).id;
      if (!await service.canComplete(actor)) {
        throw new AuthError(403, 'FORBIDDEN', 'Only a configured IT Admin can complete this renewal.');
      }
      response.json(await service.complete(request.params.termId, request.body, actor,
        { ipAddress: request.ip }));
    });
  return router;
}

module.exports = { createRenewalRoutes };
