'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { createApprovalsService, subscriptionSubmissionGrants, statusChangeSubmissionGrants, amendmentGrants } = require('./approvals.service.js');
const { expectFields, outcomes } = require('./approvals.validation.js');

function createApprovalRoutes(auth, loadPermissions = listRolePermissions, service = createApprovalsService()) {
  const origin = authOrigin(auth.origin, 'GET, POST, PUT, OPTIONS');
  const authenticateSession = authenticate(auth);
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const check = async (id, role, permissions) => {
    const granted = await loadPermissions(id, role, permissions, false);
    return permissions.every(permission => granted.includes(permission));
  };
  const staff = authorize(['admin', 'it_manager'], { permission: 'requests.monitor', scope: 'global' },
    (id, role, permission) => check(id, role, [role === 'admin' ? permission : 'requests.submit']));
  const viewHistory = authorize(['admin', 'it_manager'], { permission: 'subscriptions.view', scope: 'global' },
    (id, role, permission) => check(id, role, [role === 'admin' ? 'requests.monitor' : permission]));
  const configure = authorize(['admin'], { permission: 'settings.manage', scope: 'global' },
    (id, role, permission) => check(id, role, [permission]));
  const submit = authorize(Object.keys(subscriptionSubmissionGrants), { permission: 'requests.submit', scope: 'global' },
    (id, role) => check(id, role, subscriptionSubmissionGrants[role]));
  const amend = authorize(Object.keys(amendmentGrants), { permission: 'requests.submit', scope: 'global' },
    (id, role) => check(id, role, amendmentGrants[role]));
  const requestStatusChange = authorize(['it_manager'], { permission: 'requests.submit', scope: 'global' },
    (id, role) => check(id, role, statusChangeSubmissionGrants));
  const decide = authorize(['admin'], { permission: 'requests.monitor', scope: 'global' },
    (id, role, permission) => check(id, role, [permission]));
  const user = response => response.locals.auth.user;
  const context = request => ({ ipAddress: request.ip });

  const approvals = Router();
  approvals.use(origin);
  approvals.get('/', authenticateSession, staff, async (request, response) => {
    const actor = user(response);
    const canConfigure = actor.role === 'admin' && await check(actor.id, actor.role, ['settings.manage']);
    response.json(await service.list(actor, request.query, { canConfigure }));
  });
  approvals.get('/settings', authenticateSession, configure, async (_request, response) => {
    response.json(await service.settings(user(response)));
  });
  approvals.put('/settings', authenticateSession, configure, csrf, async (request, response) => {
    response.json(await service.saveSettings(user(response), request.body, context(request)));
  });
  approvals.get('/notifications', authenticateSession, staff, async (_request, response) => {
    response.json(await service.notifications(user(response)));
  });
  approvals.post('/notifications/:id/read', authenticateSession, staff, csrf, async (request, response) => {
    expectFields(request.body ?? {}, []);
    response.json(await service.markNotificationRead(user(response), request.params.id));
  });
  approvals.get('/:id', authenticateSession, staff, async (request, response) => {
    response.json(await service.detail(user(response), request.params.id));
  });
  for (const action of Object.keys(outcomes)) {
    approvals.post('/:id/' + action, authenticateSession, action === 'withdraw' ? staff : decide, csrf,
      async (request, response) => {
        response.json(await service.decide(user(response), request.params.id, action, request.body, context(request)));
      });
  }

  const router = Router();
  router.use('/approvals', approvals);
  router.route('/subscriptions/:id/approval-history').options(origin)
    .get(origin, authenticateSession, viewHistory, async (request, response) => {
      response.json(await service.subscriptionHistory(user(response), request.params.id));
    });
  router.route('/subscriptions/:id/status-change-requests').options(origin)
    .get(origin, authenticateSession, requestStatusChange, async (request, response) => {
      response.set('Cache-Control', 'no-store');
      response.json(await service.statusChangeOptions(user(response), request.params.id));
    })
    .post(origin, authenticateSession, requestStatusChange, csrf, async (request, response) => {
      response.set('Cache-Control', 'no-store');
      response.status(201).json(await service.submitStatusChange(user(response), request.params.id, request.body, context(request)));
    });
  router.route('/subscriptions/:id/amendment').options(origin)
    .get(origin, authenticateSession, amend, async (request, response) => {
      response.set('Cache-Control', 'no-store').json(await service.amendmentOptions(user(response), request.params.id));
    })
    .post(origin, authenticateSession, amend, csrf, async (request, response) => {
      response.set('Cache-Control', 'no-store').status(201)
        .json(await service.submitAmendment(user(response), request.params.id, request.body, context(request)));
    });
  router.route('/subscriptions/:id/submit').options(origin)
    .post(origin, authenticateSession, submit, csrf, async (request, response) => {
      const result = await service.submitSubscription(user(response), request.params.id, request.body, context(request));
      response.status(result.item ? 201 : 200).json(result);
    });
  router.route('/subscriptions/:id/withdraw').options(origin)
    .post(origin, authenticateSession, staff, csrf, async (request, response) => {
      response.json(await service.withdrawSubscription(user(response), request.params.id, request.body, context(request)));
    });
  return router;
}

module.exports = { createApprovalRoutes };
