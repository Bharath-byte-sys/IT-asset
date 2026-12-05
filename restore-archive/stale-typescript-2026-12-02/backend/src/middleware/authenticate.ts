import type { RequestHandler } from 'express';
import { readSessionCookie, cookieSettings, type AuthHttpOptions } from '../modules/auth/auth.http';
import { AuthError } from '../modules/auth/auth.service';

export type AuthenticatedSession = NonNullable<Awaited<ReturnType<AuthHttpOptions['service']['getSession']>>>;

// This guard is for protected application routes. Auth recovery routes use their
// own restricted-session policy so a first-login user can change their password.
export function authenticate(auth: AuthHttpOptions): RequestHandler {
  const { session: cookieName } = cookieSettings(auth.secureCookies);
  return async (request, response, next) => {
    if (!auth.enabled) throw new AuthError(503, 'AUTH_UNAVAILABLE', 'Authentication is not enabled.');
    const session = await auth.service.getSession(readSessionCookie(request, cookieName));
    if (!session) throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
    if (session.passwordChangeRequired) {
      throw new AuthError(403, 'PASSWORD_CHANGE_REQUIRED', 'Set a new password before using this function.');
    }
    response.locals.auth = session;
    next();
  };
}
