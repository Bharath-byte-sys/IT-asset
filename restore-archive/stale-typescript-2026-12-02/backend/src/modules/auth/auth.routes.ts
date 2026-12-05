import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { AuthError } from './auth.service';
import { createAuthController } from './auth.controller';
import { authOrigin, cookieSettings, requireCsrf, type AuthHttpOptions } from './auth.http';

function limited(limit: number) {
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

export function createAuthRoutes(options: AuthHttpOptions) {
  const router = Router();
  const controller = createAuthController(options);
  const csrf = requireCsrf(options.origin, cookieSettings(options.secureCookies).csrf);
  router.use(authOrigin(options.origin));
  router.use((_request, _response, next) => {
    next(options.enabled ? undefined : new AuthError(503, 'AUTH_UNAVAILABLE', 'Authentication is not enabled.'));
  });
  router.use(limited(90));
  router.get('/csrf', controller.csrf);
  router.post('/login', limited(8), csrf, controller.login);
  router.get('/me', controller.me);
  router.post('/logout', csrf, controller.logout);
  router.post('/change-password', limited(8), csrf, controller.changePassword);
  router.post('/forgot-password', limited(5), csrf, controller.forgotPassword);
  router.post('/reset-password', limited(5), csrf, controller.resetPassword);
  return router;
}
