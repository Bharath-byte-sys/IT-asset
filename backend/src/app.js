'use strict';

const express = require("express");
const { createApiRoutes } = require("./api/index.js");
const { errorHandler } = require("./middleware/errorHandler.js");
const { authOrigin } = require('./modules/auth/auth.http.js');
const { getAuthHttpOptions } = require("./modules/auth/auth.runtime.js");
// Creating the app does not connect to MySQL. Tests may inject an isolated service.
function createApp(auth = getAuthHttpOptions(), { checkHealth, healthService, ready } = {}) {
    const app = express();
    app.disable('x-powered-by');
    // Startup checks (such as the SAMPLE financial classification) finish before any request is served.
    if (ready) app.use((_request, _response, next) => { ready().then(() => next(), next); });
    app.use(express.json({ limit: '16kb' }));
    if (checkHealth) {
        const healthOrigin = authOrigin(auth.origin, 'GET, OPTIONS');
        app.route('/api/v1/health').options(healthOrigin).get(healthOrigin, async (_request, response) => {
            try {
                await checkHealth();
                if (healthService) response.set('X-ITAM-Service', healthService);
                response.json({ status: 'ok' });
            } catch {
                response.status(503).json({ status: 'unavailable' });
            }
        });
    }
    app.use('/api/v1', createApiRoutes(auth));
    app.use((_request, response) => {
        response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found.' } });
    });
    app.use(errorHandler);
    return app;
}

module.exports = {
  createApp,
};
