'use strict';

const { readSessionCookie, cookieSettings } = require("../modules/auth/auth.http.js");
const { AuthError } = require("../modules/auth/auth.service.js");
// This guard is for protected application routes. Auth recovery routes use their
// own restricted-session policy so a first-login user can change their password.
function authenticate(auth, { allowPreviewRead = false } = {}) {
    const { session: cookieName } = cookieSettings(auth.secureCookies, auth.cookieNamespace);
    return async (request, response, next) => {
        if (!auth.enabled)
            throw new AuthError(503, 'AUTH_UNAVAILABLE', 'Authentication is not enabled.');
        const session = await auth.service.getSession(readSessionCookie(request, cookieName), {
            preview: auth.allowDevelopmentPreview?.(request) === true,
        });
        if (!session)
            throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
        if (session.passwordChangeRequired) {
            throw new AuthError(403, 'PASSWORD_CHANGE_REQUIRED', 'Set a new password before using this function.');
        }
        if (session.developmentEmployeeCodeLogin && (!allowPreviewRead || request.method !== 'GET')) {
            throw new AuthError(403, 'DEVELOPMENT_PREVIEW_READ_ONLY', 'Development Preview access is read-only.');
        }
        response.locals.auth = { ...session, employeeCodesHidden: auth.employeeCodePasswordsEnabled === true };
        next();
    };
}

module.exports = {
  authenticate,
};
