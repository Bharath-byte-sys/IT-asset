'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { permissions } = require('./physical-asset.policy.js');
const { createPhysicalAssetService } = require('./physical-asset.service.js');

const staff = ['admin', 'it_manager'];

// Business users have dashboard-only access in PRD Document 2; their scoped dashboard API is a later milestone.
function createPhysicalAssetRoutes(auth, loadPermissions, service = createPhysicalAssetService()) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const createOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const updateOrigin = authOrigin(auth.origin, 'GET, PUT, OPTIONS');
  const postOrigin = authOrigin(auth.origin, 'POST, OPTIONS');
  const hasPermission = async (userId, role, required, developmentLogin) =>
    (await loadPermissions(userId, role, [required], developmentLogin)).includes(required);
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const allow = (roles, permission) => authorize(roles, { permission, scope: 'global' }, hasPermission);
  const read = [authenticate(auth), allow(staff, permissions.view)];
  const writeWith = (roles, permission) => [authenticate(auth), allow(staff, permissions.view), allow(roles, permission), csrf];
  const manageMasters = writeWith(['admin'], permissions.masters);
  const register = writeWith(staff, permissions.register);
  const assign = writeWith(staff, permissions.assign);
  const context = (request, response) => ({ actorUserId: Number(response.locals.auth.user.id), ipAddress: request.ip });

  async function actions(response) {
    const { id, role } = response.locals.auth.user;
    const granted = await loadPermissions(id, role, [permissions.masters, permissions.register, permissions.assign], false);
    return {
      masters: role === 'admin' && granted.includes(permissions.masters),
      register: granted.includes(permissions.register),
      assign: granted.includes(permissions.assign),
    };
  }

  router.route('/physical-assets/lookups').options(readOrigin)
    .get(readOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ ...await service.lookups(), actions: await actions(response) });
    });
  router.route('/physical-assets/records').options(readOrigin)
    .get(readOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json(await service.records());
    });
  router.route('/physical-assets/masters/:group').options(createOrigin)
    .post(createOrigin, ...manageMasters, async (request, response) => {
      response.status(201).json({ item: await service.createMaster(request.params.group, request.body, context(request, response)) });
    });
  router.route('/physical-assets/masters/:group/:id').options(updateOrigin)
    .put(updateOrigin, ...manageMasters, async (request, response) => {
      response.json({ item: await service.updateMaster(request.params.group, request.params.id, request.body, context(request, response)) });
    });
  router.route('/physical-assets').options(createOrigin)
    .get(createOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await service.listAssets() });
    })
    .post(createOrigin, ...register, async (request, response) => {
      response.status(201).json({ item: await service.createAsset(request.body, context(request, response)) });
    });
  router.route('/physical-assets/:id').options(updateOrigin)
    .get(updateOrigin, ...read, async (request, response) => {
      response.set('Cache-Control', 'no-store').json({ item: await service.getAsset(request.params.id) });
    })
    .put(updateOrigin, ...register, async (request, response) => {
      response.json({ item: await service.updateAsset(request.params.id, request.body, context(request, response)) });
    });
  router.route('/physical-assets/:id/assignments').options(postOrigin)
    .post(postOrigin, ...assign, async (request, response) => {
      response.status(201).json(await service.assignAsset(request.params.id, request.body, context(request, response)));
    });
  router.route('/physical-assets/:id/returns').options(postOrigin)
    .post(postOrigin, ...assign, async (request, response) => {
      response.status(201).json(await service.returnAsset(request.params.id, request.body, context(request, response)));
    });
  return router;
}

module.exports = { createPhysicalAssetRoutes };
