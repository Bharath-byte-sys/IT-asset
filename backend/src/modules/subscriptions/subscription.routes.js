'use strict';

const { codesAreProtected } = require('../organization/buh-display-label.js');

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { AuthError } = require('../auth/auth.service.js');
const { getDashboardPolicy } = require('../dashboard/dashboard.validation.js');
const { readPortfolioFilters } = require('../dashboard/portfolio-filters.js');
const { readRegisterQuery } = require('./subscription-draft.validation.js');
const { createSubscriptionService } = require('./subscription.service.js');
const { createFinancialReadService } = require('../finance/financial-read.service.js');

const managerPermissions = { view: 'subscriptions.view', create: 'subscriptions.create', edit: 'subscriptions.update' };

function createSubscriptionRoutes(auth, loadPermissions, service = createSubscriptionService(),
  finance = createFinancialReadService()) {
  const router = Router();
  const listOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const itemOrigin = authOrigin(auth.origin, 'GET, PATCH, OPTIONS');
  const catalogOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const { permission: adminView } = getDashboardPolicy('admin');
  const adminWrite = 'settings.manage';
  const hasPermission = async (userId, role, required, developmentLogin) =>
    (await loadPermissions(userId, role, [required], developmentLogin)).includes(required);
  // Existing Admin accounts use their provisioned dashboard and settings grants.
  const sharedGate = (adminPermission, managerPermission) => authorize(
    ['admin', 'it_manager'], { permission: managerPermission, scope: 'global' },
    (id, role, required, developmentLogin) =>
      hasPermission(id, role, role === 'admin' ? adminPermission : required, developmentLogin),
  );
  const read = [authenticate(auth), sharedGate(adminView, managerPermissions.view)];
  const canActivate = async (id, developmentLogin) => {
    if (developmentLogin) return false;
    const required = [adminWrite, 'licenses.view'];
    const grants = await loadPermissions(id, 'admin', required, false);
    return required.every(permission => grants.includes(permission));
  };
  const activationGate = authorize(['admin'], { permission: adminWrite, scope: 'global' },
    (id, _role, _permission, developmentLogin) => canActivate(id, developmentLogin));
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const create = [...read, sharedGate(adminWrite, managerPermissions.create), csrf];
  const edit = [...read, sharedGate(adminWrite, managerPermissions.edit), csrf];
  const lookupGate = authorize(['it_manager'], { permission: managerPermissions.view, scope: 'global' },
    async (id, role, required, developmentLogin) => {
      const grants = await loadPermissions(id, role,
        [required, managerPermissions.create, managerPermissions.edit], developmentLogin);
      return grants.includes(required) && (grants.includes(managerPermissions.create) || grants.includes(managerPermissions.edit));
    });
  const options = response => ({ hideEmployeeBuhCodes: response.locals.auth.employeeCodesHidden });
  const nonDomainOptions = response => ({ ...options(response), nonDomainOnly: true });
  const domainOptions = response => ({ ...options(response), domainOnly: true });
  async function purchaseActions(userId, { direct = false, submit = false, confirm = false, imported = false }) {
    if (!direct && !submit) return {};
    const { policy, hasApprovers, canReview } = await service.purchaseApprovalOptions(userId);
    if (!policy || (policy.mode !== 'disabled' && !hasApprovers)) return {};

    const { mode, currency, thresholdAmount } = policy;
    const review = mode !== 'disabled' && canReview;
    const noReview = !imported && mode !== 'always_required';
    const adminDirect = direct && !imported && policy.adminDirectActivation === true;
    return {
      approvalPolicy: { mode, currency, thresholdAmount, ...(adminDirect && { adminDirectActivation: true }) },
      canReviewPurchase: review,
      ...(direct && (noReview || adminDirect) && { activate: true }),
      ...(submit && (review || (confirm && noReview)) && { submit: true }),
    };
  }

  async function actions(response, status = 'draft', showActivation = false, showActiveEdit = false,
    { importedDetail = false, domain = false } = {}) {
    const { user, developmentEmployeeCodeLogin } = response.locals.auth;
    if (user.role === 'admin') {
      const canWrite = await hasPermission(user.id, user.role, adminWrite, false);
      const canPrepare = showActivation && status === 'draft' && canWrite && !developmentEmployeeCodeLogin;
      const mayActivate = (canPrepare || (domain && showActivation && status === 'pending_approval'))
        && await canActivate(user.id, developmentEmployeeCodeLogin);
      const canPurchase = canPrepare && mayActivate;
      const canSubmit = canPurchase && await hasPermission(user.id, user.role, 'requests.monitor', false);
      return { create: canWrite, edit: canWrite && (status === 'draft' || (status === 'active' && showActiveEdit)),
        ...(canWrite && showActiveEdit && status === 'draft' && { editActive: true }),
        ...(canPrepare && { preparePurchase: true }),
        ...(domain && mayActivate && { activateDomain: true }),
        ...await purchaseActions(user.id, { direct: canPurchase, submit: canSubmit, imported: importedDetail }) };
    }
    const grants = await loadPermissions(user.id, user.role,
      [managerPermissions.create, managerPermissions.edit, 'requests.submit'], false);
    const canEdit = grants.includes(managerPermissions.edit);
    const canEditDraft = status === 'draft' && canEdit;
    const canPrepare = showActivation && canEditDraft;
    const canSubmit = canPrepare && grants.includes('requests.submit');
    return { create: grants.includes(managerPermissions.create), edit: canEditDraft || (status === 'active' && showActiveEdit && canEdit),
      ...(canEdit && showActiveEdit && status === 'draft' && { editActive: true }),
      ...(canPrepare && { preparePurchase: true }),
      ...await purchaseActions(user.id, { submit: canSubmit, confirm: !domain, imported: importedDetail }) };
  }

  async function update(request, response, queryOptions) {
    const options = { ...queryOptions, userId: response.locals.auth.user.id, ipAddress: request.ip };
    const input = request.body;
    const metadataOnly = input && (input.editActive === true
      || (Object.hasOwn(input, 'revision') && !Object.hasOwn(input, 'subscriptionName')));
    const item = metadataOnly
      ? await service.updateMetadata(request.params.id, input, options)
      : await service.updateDraft(request.params.id, input, options);
    response.json({ item });
  }

  router.route('/subscriptions/lookups/:kind').options(catalogOrigin)
    .get(catalogOrigin, authenticate(auth), lookupGate, async (request, response) => {
      const items = await service.lookups(request.params.kind, request.query,
        { hideEmployeeCodes: codesAreProtected(response.locals.auth) });
      response.set('Cache-Control', 'no-store').json({ items });
    });

  router.route('/subscriptions/catalog').options(catalogOrigin)
    .get(catalogOrigin, ...read, async (request, response) => {
      const { create: canCreate, edit: canEdit } = await actions(response);
      const options = { ...nonDomainOptions(response), includeContactChoices: canCreate || canEdit,
        hideEmployeeCodes: codesAreProtected(response.locals.auth) };
      if (Object.hasOwn(request.query, 'kind')) {
        response.set('Cache-Control', 'no-store').json(await service.catalogChoices(request.query, options));
      } else response.json(await service.catalog(options));
    });
  router.route('/subscriptions').options(listOrigin)
    .get(listOrigin, ...read, async (request, response) => {
      const filters = readPortfolioFilters(request.query);
      const page = readRegisterQuery(request.query);
      const listOptions = { ...options(response), ...(filters.status === 'archived' && { archivedOnly: true }),
        ...(Object.keys(filters).length && { filters }) };
      const result = page ? await service.listPage(page, listOptions) : { items: await service.list(listOptions) };
      const permitted = await actions(response, 'draft', true, true);
      if (permitted.edit && !response.locals.auth.developmentEmployeeCodeLogin
        && result.items.some(item => item.canCorrectSourceEntries === true)) permitted.editSourceEntries = true;
      response.json({ ...result, actions: permitted });
    })
    .post(listOrigin, ...create, async (request, response) => {
      const item = await service.createDraft(request.body, { ...nonDomainOptions(response),
        userId: response.locals.auth.user.id, ipAddress: request.ip });
      response.status(201).json({ item });
    });
  router.route('/subscriptions/domains/catalog').options(catalogOrigin)
    .get(catalogOrigin, ...read, async (request, response) => {
      const { create: canCreate, edit: canEdit } = await actions(response);
      const options = { ...domainOptions(response), includeContactChoices: canCreate || canEdit,
        hideEmployeeCodes: codesAreProtected(response.locals.auth) };
      if (Object.hasOwn(request.query, 'kind')) {
        response.set('Cache-Control', 'no-store').json(await service.catalogChoices(request.query, options));
      } else response.json(await service.domainCatalog(options));
    });
  router.route('/subscriptions/domains').options(listOrigin)
    .get(listOrigin, ...read, async (request, response) => {
      const page = await service.listDomains(request.query, domainOptions(response));
      response.json({ ...page, actions: await actions(response, 'draft', true, true, { domain: true }) });
    })
    .post(listOrigin, ...create, async (request, response) => {
      const item = await service.createDraft(request.body, { ...domainOptions(response),
        userId: response.locals.auth.user.id, ipAddress: request.ip });
      response.status(201).json({ item });
    });
  router.route('/subscriptions/domains/:id').options(itemOrigin)
    .get(itemOrigin, ...read, async (request, response) => {
      const canReadNotes = (await actions(response)).edit;
      const item = await service.get(request.params.id, { ...domainOptions(response),
        ...(canReadNotes && { includeInternalNotes: true }) });
      response.json({ item, actions: await actions(response, item.status, !item.isDemoLicense, !item.isDemoLicense,
        { importedDetail: item.importedPurchase === true, domain: true }) });
    })
    .patch(itemOrigin, ...edit, (request, response) => update(request, response, domainOptions(response)));
  router.route('/subscriptions/:id/source-entries').options(itemOrigin)
    .patch(itemOrigin, ...edit, async (request, response) => {
      const { user, developmentEmployeeCodeLogin } = response.locals.auth;
      if (developmentEmployeeCodeLogin) throw new AuthError(403, 'FORBIDDEN', 'Sign in to correct source entries.');
      const item = await service.updateSourceEntries(request.params.id, request.body,
        { ...nonDomainOptions(response), userId: user.id, ipAddress: request.ip });
      response.set('Cache-Control', 'no-store').json({ item });
    });
  router.route('/subscriptions/:id/opening-purchase/preview').options(listOrigin)
    .post(listOrigin, ...edit, async (request, response) => {
      const cost = await service.previewOpeningPurchase(request.params.id, request.body);
      response.set('Cache-Control', 'no-store').json(cost);
    });
  router.route('/subscriptions/:id/activate-license-purchase').options(listOrigin)
    .post(listOrigin, ...read, activationGate, csrf, async (request, response) => {
      const item = await service.activateLicensePurchase(request.params.id, request.body, response.locals.auth.user.id,
        { ipAddress: request.ip });
      response.json({ item });
    });
  router.route('/subscriptions/:id/financial').options(catalogOrigin)
    .get(catalogOrigin, ...read, async (request, response) => {
      response.set('Cache-Control', 'no-store').json(await finance.subscription(request.params.id, request.query));
    });
  router.route('/subscriptions/:id').options(itemOrigin)
    .get(itemOrigin, ...read, async (request, response) => {
      const canReadNotes = (await actions(response)).edit;
      const item = await service.get(request.params.id, { ...nonDomainOptions(response),
        ...(canReadNotes && { includeInternalNotes: true }) });
      response.json({ item, actions: await actions(response, item.status, !item.isDemoLicense, !item.isDemoLicense,
        { importedDetail: item.importedPurchase === true }) });
    })
    .patch(itemOrigin, ...edit, (request, response) => update(request, response, nonDomainOptions(response)));
  return router;
}

module.exports = { createSubscriptionRoutes };
