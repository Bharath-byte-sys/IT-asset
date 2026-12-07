'use strict';

const { Router } = require("express");
const { rateLimit } = require("express-rate-limit");
const { AuthError } = require("./auth.service.js");
const { createAuthController } = require("./auth.controller.js");
const { authOrigin, cookieSettings, requireCsrf } = require("./auth.http.js");
function limited(limit) {
    return rateLimit({
        windowMs: 60_000,
        limit,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        handler(_request, _response, next) {
            next(new AuthError(429, 'RATE_LIMITED', 'Too many requests. Try again later.'));
        },
    });
}
function createAuthRoutes(options) {
    const router = Router();
    const controller = createAuthController(options);
    const csrf = requireCsrf(options.origin, cookieSettings(options.secureCookies, options.cookieNamespace).csrf);
    if (options.loginDiagnostics) router.post('/login', options.loginDiagnostics.observe);
    router.use(authOrigin(options.origin));
    router.use((_request, _response, next) => {
        next(options.enabled ? undefined : new AuthError(503, 'AUTH_UNAVAILABLE', 'Authentication is not enabled.'));
    });
    router.use(limited(90));
    router.get('/csrf', controller.csrf);
    const verifyPasswordLimit = limited(8);
    router.post('/login', verifyPasswordLimit, csrf, controller.login);
    router.post('/change-password-with-credentials', verifyPasswordLimit, csrf, controller.changePasswordWithCredentials);
    router.get('/me', controller.me);
    router.post('/logout', csrf, controller.logout);
    router.post('/change-password', limited(8), csrf, controller.changePassword);
    router.post('/forgot-password', limited(5), csrf, controller.forgotPassword);
    router.post('/reset-password', limited(5), csrf, controller.resetPassword);
    if (options.loginDiagnostics) router.use(options.loginDiagnostics.captureError);
    return router;
}

module.exports = {
  createAuthRoutes,
};
