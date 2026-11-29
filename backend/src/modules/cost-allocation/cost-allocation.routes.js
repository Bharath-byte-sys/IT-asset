'use strict';

const { Router } = require('express');
const { loadEnvironment } = require('../../config/env.js');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { AuthError } = require('../auth/auth.service.js');
const { createCostAllocationDemoService } = require('./cost-allocation-demo.service.js');
const { createCostAllocationService } = require('./cost-allocation.service.js');

const loopback = new Set(['localhost', '127.0.0.1', '::1']);
const mainOrigins = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);

function developmentDemoAvailable(request, environment, origin) {
  if (environment.NODE_ENV !== 'development' || environment.DB_NAME !== 'it_asset_management'
      || !loopback.has(environment.DB_HOST) || !mainOrigins.has(origin)
      || (environment.FRONTEND_ORIGIN ?? 'http://localhost:5173') !== origin
      || request.app.enabled('trust proxy')) return false;
  const { localAddress, localPort, remoteAddress } = request.socket;
  if (!['127.0.0.1', '::1'].includes(localAddress) || remoteAddress !== localAddress) return false;
  const localHost = localAddress === '::1' ? '[::1]' : localAddress;
  const host = request.get('Host');
  if (![new URL(origin).host, 'localhost:' + localPort, localHost + ':' + localPort].includes(host)) return false;
  return !Object.keys(request.headers).some(name =>
    /^(?:forwarded$|via$|x-forwarded(?:-|$)|x-real-ip$|x-original(?:-|$)|x-proxy(?:-|$)|cf-connecting-ip$|true-client-ip$|x-client-ip$|proxy-connection$)/u.test(name));
}

function requireDemoBody(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    throw new AuthError(400, 'INVALID_COST_ALLOCATION_DEMO', 'Send a JSON object for the demo preview.');
  }
  return body;
}

function createCostAllocationRoutes(auth, loadPermissions, service = createCostAllocationService(),
  { demo = createCostAllocationDemoService(), environment = loadEnvironment } = {}) {
  const router = Router();
  const readOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
  const rulesOrigin = authOrigin(auth.origin, 'GET, POST, OPTIONS');
  const writeOrigin = authOrigin(auth.origin, 'POST, OPTIONS');
  const load = (user, codes) => loadPermissions(user.id, user.role, codes, false);
  const read = [authenticate(auth), authorize(['admin', 'it_manager'], { permission: 'subscriptions.view', scope: 'global' },
    async (id, role, required) => {
      const permission = role === 'admin' ? 'dashboard.admin.view' : required;
      return (await load({ id, role }, [permission])).includes(permission);
    })];
  const settings = 'settings.manage';
  const configurationAllowed = async user => user.role === 'admin' && (await load(user, [settings])).includes(settings);
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const write = [...read, authorize(['admin'], { permission: settings, scope: 'global' },
    (id, role) => configurationAllowed({ id, role })), csrf];
  const user = response => response.locals.auth.user;
  const demoAvailable = request => developmentDemoAvailable(request, environment(), auth.origin);
  const requireDemo = (request, _response, next) => {
    if (!demoAvailable(request)) {
      throw new AuthError(404, 'COST_ALLOCATION_DEMO_UNAVAILABLE', 'Cost allocation demo preview is unavailable.');
    }
    next();
  };

  router.route('/catalog').options(readOrigin).get(readOrigin, ...read, async (request, response) => {
    const catalog = await service.catalog();
    response.json({ ...catalog, actions: { configure: await configurationAllowed(user(response)),
      post: false, close: false, ...(demoAvailable(request) && { demoPreview: true }) } });
  });
  router.route('/demo/catalog').options(readOrigin).get(readOrigin, requireDemo, ...read, async (_request, response) => {
    response.json(await demo.catalog());
  });
  router.route('/subscriptions/:id/demo-preview').options(writeOrigin)
    .post(writeOrigin, requireDemo, ...read, csrf, async (request, response) => {
      const body = requireDemoBody(request.body);
      if (Object.keys(body).some(key => key !== 'month') && !await configurationAllowed(user(response))) {
        throw new AuthError(403, 'FORBIDDEN', 'Only an authorized IT Admin can change temporary demo inputs.');
      }
      response.json(await demo.preview(request.params.id, body));
    });
  router.route('/subscriptions/:id/rules').options(rulesOrigin)
    .get(rulesOrigin, ...read, async (request, response) => {
      response.json({ items: await service.rules(request.params.id) });
    })
    .post(rulesOrigin, ...write, async (request, response) => {
      response.status(201).json({ item: await service.addRule(request.params.id, request.body,
        user(response).id, { ipAddress: request.ip }) });
    });
  router.route('/subscriptions/:id/preview').options(readOrigin).get(readOrigin, ...read, async (request, response) => {
    response.json(await service.preview(request.params.id, request.query));
  });
  router.route('/subscriptions/:id/ledger').options(readOrigin).get(readOrigin, ...read, async (request, response) => {
    response.json(await service.ledger(request.params.id, request.query));
  });
  router.route('/subscriptions/:id/ledger/post').options(writeOrigin).post(writeOrigin, ...write, async (request, response) => {
    response.status(201).json(await service.post(request.params.id, request.body, user(response).id));
  });
  router.route('/subscriptions/:id/ledger/close').options(writeOrigin).post(writeOrigin, ...write, async (request, response) => {
    response.json(await service.close(request.params.id, request.body, user(response).id));
  });
  return router;
}

module.exports = { createCostAllocationRoutes };
