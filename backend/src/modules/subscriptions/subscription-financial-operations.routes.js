'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { AuthError } = require('../auth/auth.service.js');
const { createSubscriptionFinancialOperations } = require('./subscription-financial-operations.service.js');

function createSubscriptionFinancialOperationsRoutes(auth, loadPermissions, service = createSubscriptionFinancialOperations()) {
  const router = Router();
  const staff = ['admin', 'it_manager'];
  const readOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const payOrigin = authOrigin(auth.origin, 'PATCH, OPTIONS');
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const granted = async (id, role, permission, development) => !development
    && (await loadPermissions(id, role, [permission], false)).includes(permission);
  const forStaff = (admin, manager) => (id, role, _permission, development) =>
    granted(id, role, role === 'admin' ? admin : manager, development);
  const mayRead = authorize(staff, { permission: 'subscriptions.view', scope: 'global' },
    forStaff('dashboard.admin.view', 'subscriptions.view'));
  const mayWrite = authorize(staff, { permission: 'subscriptions.update', scope: 'global' },
    forStaff('settings.manage', 'subscriptions.update'));
  const mayAdjust = authorize(['admin'], { permission: 'settings.manage', scope: 'global' }, granted);
  const read = [authenticate(auth), mayRead];
  const session = response => response.locals.auth;
  const canWrite = ({ user, developmentEmployeeCodeLogin }) =>
    forStaff('settings.manage', 'subscriptions.update')(user.id, user.role, null, developmentEmployeeCodeLogin);
  const canAdjust = ({ user, developmentEmployeeCodeLogin }) => user.role === 'admin'
    && granted(user.id, user.role, 'settings.manage', developmentEmployeeCodeLogin);

  function financialRoute(handler) {
    return async (request, response) => {
      try {
        await handler(request, response);
      } catch (error) {
        if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
          throw new AuthError(503, 'SUBSCRIPTION_FINANCE_SCHEMA_UNAVAILABLE', 'The subscription finance schema is not available.');
        }
        throw error;
      }
    };
  }

  router.route('/subscriptions/:id/invoices').options(readOrigin)
    .get(readOrigin, ...read, financialRoute(async (request, response) => {
      response.json(await service.listInvoices(request.params.id, await canWrite(session(response))));
    }))
    .post(readOrigin, ...read, mayWrite, csrf, financialRoute(async (request, response) => {
      const item = await service.recordInvoice(request.params.id, request.body, session(response).user, request.ip);
      response.status(201).json({ item });
    }));
  router.route('/subscriptions/:id/invoices/:invoiceId/payment').options(payOrigin)
    .patch(payOrigin, ...read, mayWrite, csrf, financialRoute(async (request, response) => {
      const item = await service.markPaid(request.params.id, request.params.invoiceId,
        request.body, session(response).user, request.ip);
      response.json({ item });
    }));
  router.route('/subscriptions/:id/financial-adjustments').options(readOrigin)
    .get(readOrigin, ...read, financialRoute(async (request, response) => {
      response.json(await service.listAdjustments(request.params.id, await canAdjust(session(response))));
    }))
    .post(readOrigin, ...read, mayAdjust, csrf, financialRoute(async (request, response) => {
      const item = await service.recordAdjustment(request.params.id, request.body, session(response).user, request.ip);
      response.status(201).json({ item });
    }));
  return router;
}

module.exports = { createSubscriptionFinancialOperationsRoutes };
