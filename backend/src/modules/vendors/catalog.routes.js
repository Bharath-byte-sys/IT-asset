'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { getDashboardPolicy } = require('../dashboard/dashboard.validation.js');
const { createCatalogService } = require('./catalog.service.js');

function createCatalogRoutes(auth, loadPermissions, service = createCatalogService()) {
  const router = Router();
  const detailOrigin = authOrigin(auth.origin, 'GET, PUT, OPTIONS');
  const createOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const updateOrigin = authOrigin(auth.origin, 'GET, PATCH, OPTIONS');
  const statusOrigin = authOrigin(auth.origin, 'PATCH, OPTIONS');
  const { permission } = getDashboardPolicy('admin');
  const managePermission = 'settings.manage';
  const hasPermission = async (userId, role, required, developmentLogin) =>
    (await loadPermissions(userId, role, [required], developmentLogin)).includes(required);
  const authorizeAdmin = required => authorize(['admin'], { permission: required, scope: 'global' }, hasPermission);
  const read = [authenticate(auth), authorize(['admin', 'it_manager'], { permission: 'subscriptions.view', scope: 'global' },
    (id, role, required, developmentLogin) => hasPermission(id, role, role === 'admin' ? permission : required, developmentLogin))];
  const write = [...read, authorizeAdmin(managePermission), requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf)];
  async function catalogActions(response) {
    const { id, role } = response.locals.auth.user;
    return { view: true, edit: role === 'admin' && await hasPermission(id, role, managePermission, false) };
  }
  const audit = (request, response) => ({ actorUserId: response.locals.auth.user.id, ipAddress: request.ip });

  router.route('/vendors')
    .options(createOrigin)
    .get(createOrigin, ...read, async (request, response) => {
      const actions = await catalogActions(response);
      if (Object.hasOwn(request.query, 'choices')) {
        response.set('Cache-Control', 'no-store').json(await service.vendorChoices(request.query));
      } else response.json({ items: await service.listVendors(request.query), actions });
    })
    .post(createOrigin, ...write, async (request, response) =>
      response.status(201).json({ item: await service.createVendor(request.body, audit(request, response)) }));
  router.route('/vendors/:id')
    .options(updateOrigin)
    .get(updateOrigin, ...read, async (request, response) => {
      const actions = await catalogActions(response);
      response.json({ item: await service.getVendor(request.params.id), actions });
    })
    .patch(updateOrigin, ...write, async (request, response) =>
      response.json({ item: await service.updateVendor(request.params.id, request.body, audit(request, response)) }));
  router.route('/vendors/:id/status')
    .options(statusOrigin)
    .patch(statusOrigin, ...write, async (request, response) =>
      response.json({ item: await service.updateVendorStatus(request.params.id, request.body, audit(request, response)) }));
  router.route('/products')
    .options(createOrigin)
    .get(createOrigin, ...read, async (request, response) => response.json({
      items: await service.listProducts(request.query.vendorId), actions: await catalogActions(response),
    }))
    .post(createOrigin, ...write, async (request, response) =>
      response.status(201).json({ item: await service.createProduct(request.body, audit(request, response)) }));
  router.route('/products/license-types')
    .options(createOrigin)
    .get(createOrigin, ...read, async (request, response) =>
      response.json({ items: await service.listProductLicenseTypes() }));
  router.route('/products/:id')
    .options(detailOrigin)
    .get(detailOrigin, ...read, async (request, response) => response.json({
      item: await service.getProduct(request.params.id), actions: await catalogActions(response),
    }))
    .put(detailOrigin, ...write, async (request, response) =>
      response.json({ item: await service.updateProduct(request.params.id, request.body, audit(request, response)) }));
  router.route('/product-categories')
    .options(createOrigin)
    .get(createOrigin, ...read, async (request, response) => response.json({
      items: await service.listProductCategories(request.query), actions: await catalogActions(response),
    }))
    .post(createOrigin, ...write, async (request, response) =>
      response.status(201).json({ item: await service.createProductCategory(request.body, audit(request, response)) }));
  router.route('/product-categories/:id')
    .options(detailOrigin)
    .get(detailOrigin, ...read, async (request, response) => response.json({
      item: await service.getProductCategory(request.params.id), actions: await catalogActions(response),
    }))
    .put(detailOrigin, ...write, async (request, response) =>
      response.json({ item: await service.updateProductCategory(request.params.id, request.body, audit(request, response)) }));
  router.route('/product-categories/:id/status')
    .options(statusOrigin)
    .patch(statusOrigin, ...write, async (request, response) =>
      response.json({ item: await service.updateProductCategoryStatus(request.params.id, request.body, audit(request, response)) }));
  return router;
}

module.exports = { createCatalogRoutes };

