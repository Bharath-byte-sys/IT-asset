'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { permissions } = require('./physical-asset.policy.js');
const { createPhysicalAssetService } = require('./physical-asset.service.js');
const { createPhysicalAssetApprovalService } = require('./physical-asset-approval.js');
const { createAssetDisposalDocumentRoutes } = require('./asset-disposal-document.routes.js');

const staff = ['admin', 'it_manager'];

// Business users have dashboard-only access in PRD Document 2; their scoped dashboard API is a later milestone.
function createPhysicalAssetRoutes(auth, loadPermissions, service = createPhysicalAssetService(),
  approvals = createPhysicalAssetApprovalService(), disposalDocuments) {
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
  const manageWarranty = writeWith(['admin'], permissions.register);
  const assign = writeWith(staff, permissions.assign);
  const dispose = writeWith(staff, permissions.dispose);
  const completeDisposal = writeWith(['admin'], permissions.dispose);
  const context = (request, response) => ({ actorUserId: Number(response.locals.auth.user.id), role: response.locals.auth.user.role,
    ipAddress: request.ip });
  // Deciding a transfer or disposal needs only view access here; the service then requires a configured approver.
  const decide = [authenticate(auth), allow(staff, permissions.view), csrf];
  const settingsPermission = 'settings.manage';
  const configureApprovals = [authenticate(auth), allow(['admin'], settingsPermission)];

  async function actions(response) {
    const { id, role } = response.locals.auth.user;
    const granted = await loadPermissions(id, role,
      [permissions.masters, permissions.register, permissions.assign, permissions.dispose], false);
    return {
      masters: role === 'admin' && granted.includes(permissions.masters),
      register: granted.includes(permissions.register),
      assign: granted.includes(permissions.assign),
      dispose: granted.includes(permissions.dispose),
    };
  }

  router.route('/physical-assets/lookups').options(readOrigin)
    .get(readOrigin, ...read, async (_request, response) => {
      const actor = response.locals.auth.user;
      const granted = await actions(response);
      response.set('Cache-Control', 'no-store').json({ ...await service.lookups(), receiverName: actor.displayName ?? null,
        actions: { ...granted, warranty: actor.role === 'admin' && granted.register,
          maintenance: granted.assign, verification: granted.assign } });
    });
  router.route('/physical-assets/records').options(readOrigin)
    .get(readOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json(await service.records());
    });
  // Transfer and disposal approval workflow (PRD Document 2 §5.8, §5.15). Registered before /physical-assets/:id.
  router.route('/physical-assets/approval-overview').options(readOrigin)
    .get(readOrigin, ...read, async (_request, response) => {
      const { user: actor, developmentEmployeeCodeLogin } = response.locals.auth;
      const configureApprovers = actor.role === 'admin'
        && await hasPermission(actor.id, actor.role, settingsPermission, developmentEmployeeCodeLogin);
      const granted = await actions(response);
      response.set('Cache-Control', 'no-store').json({ ...await approvals.overview(actor),
        actions: { ...granted, configureApprovers, completeDisposal: actor.role === 'admin' && granted.dispose } });
    });
  router.route('/physical-assets/approval-settings').options(updateOrigin)
    .get(updateOrigin, ...configureApprovals, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json(await approvals.settings());
    })
    .put(updateOrigin, ...configureApprovals, csrf, async (request, response) => {
      response.json(await approvals.saveSettings(request.body, context(request, response)));
    });
  router.route('/physical-assets/transfers').options(createOrigin)
    .get(createOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await approvals.listTransfers() });
    })
    .post(createOrigin, ...assign, async (request, response) => {
      response.status(201).json({ item: await approvals.createTransfer(request.body, context(request, response)) });
    });
  for (const action of ['approve', 'reject', 'complete', 'cancel']) {
    const guard = action === 'approve' || action === 'reject' ? decide : assign;
    router.route('/physical-assets/transfers/:id/' + action).options(postOrigin)
      .post(postOrigin, ...guard, async (request, response) => {
        response.json({ item: await approvals.decideTransfer(request.params.id, action, request.body, context(request, response)) });
      });
  }
  router.route('/physical-assets/disposals').options(createOrigin)
    .get(createOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await approvals.listDisposals() });
    })
    .post(createOrigin, ...dispose, async (request, response) => {
      response.status(201).json({ item: await approvals.createDisposal(request.body, context(request, response)) });
    });
  for (const action of ['approve', 'reject', 'cancel']) {
    const guard = action === 'cancel' ? dispose : decide;
    router.route('/physical-assets/disposals/:id/' + action).options(postOrigin)
      .post(postOrigin, ...guard, async (request, response) => {
        response.json({ item: await approvals.decideDisposal(request.params.id, action, request.body, context(request, response)) });
      });
  }
  router.route('/physical-assets/disposals/:id/complete').options(postOrigin)
    .post(postOrigin, ...completeDisposal, async (request, response) => {
      response.json({ item: await approvals.completeDisposal(request.params.id, request.body, context(request, response)) });
    });
  router.use(createAssetDisposalDocumentRoutes(auth, loadPermissions, disposalDocuments));
  // Procurement drafts are part of registration (PRD §5.5 Section C), so they need the register grant.
  router.route('/physical-assets/procurements').options(createOrigin)
    .get(createOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await service.procurements() });
    })
    .post(createOrigin, ...register, async (request, response) => {
      response.status(201).json({ item: await service.createProcurement(request.body, context(request, response)) });
    });
  router.route('/physical-assets/procurements/:id').options(updateOrigin)
    .put(updateOrigin, ...register, async (request, response) => {
      response.json({ item: await service.updateProcurement(request.params.id, request.body, context(request, response)) });
    });
  for (const action of ['post', 'cancel']) {
    router.route('/physical-assets/procurements/:id/' + action).options(postOrigin)
      .post(postOrigin, ...register, async (request, response) => {
        response.json({ item: await service.decideProcurement(request.params.id, action, request.body, context(request, response)) });
      });
  }
  router.route('/physical-assets/verifications').options(createOrigin)
    .get(createOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await service.verifications() });
    })
    .post(createOrigin, ...assign, async (request, response) => {
      const actor = response.locals.auth.user;
      const item = await service.createVerification(request.body, { ...context(request, response), actorName: actor.displayName });
      response.status(201).json({ item });
    });
  router.route('/physical-assets/maintenance-requests').options(createOrigin)
    .get(createOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await service.maintenance() });
    })
    .post(createOrigin, ...assign, async (request, response) => {
      response.status(201).json({ item: await service.createMaintenance(request.body, context(request, response)) });
    });
  router.route('/physical-assets/maintenance-requests/:id').options(updateOrigin)
    .get(updateOrigin, ...read, async (request, response) => {
      response.set('Cache-Control', 'no-store').json({ item: await service.getMaintenance(request.params.id) });
    })
    .put(updateOrigin, ...assign, async (request, response) => {
      response.json({ item: await service.updateMaintenance(request.params.id, request.body, context(request, response)) });
    });
  router.route('/physical-assets/warranties').options(createOrigin)
    .get(createOrigin, ...read, async (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ items: await service.warranties() });
    })
    .post(createOrigin, ...manageWarranty, async (request, response) => {
      response.status(201).json({ item: await service.createWarranty(request.body, context(request, response)) });
    });
  router.route('/physical-assets/warranties/:id').options(updateOrigin)
    .get(updateOrigin, ...read, async (request, response) => {
      response.set('Cache-Control', 'no-store').json({ item: await service.getWarranty(request.params.id) });
    })
    .put(updateOrigin, ...manageWarranty, async (request, response) => {
      response.json({ item: await service.updateWarranty(request.params.id, request.body, context(request, response)) });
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
