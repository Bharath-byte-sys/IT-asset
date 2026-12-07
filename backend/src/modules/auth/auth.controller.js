'use strict';

const { AuthError, newAuthToken } = require("./auth.service.js");
const { cookieSettings, readSessionCookie } = require("./auth.http.js");
const { validateChangePassword, validateCredentialPasswordChange, validateForgotPassword, validateLoginInput, validateResetPassword } = require("./auth.validation.js");
function sessionResponse({ user, passwordChangeRequired, developmentEmployeeCodeLogin }, employeeCodePasswordsEnabled) {
    return { user, passwordChangeRequired, ...(developmentEmployeeCodeLogin ? { developmentPreview: true } : {}), ...(employeeCodePasswordsEnabled ? { employeeCodesHidden: true } : {}) };
}
function createAuthController({ service, secureCookies, cookieNamespace, allowLocalRecovery, allowDevelopmentPreview, employeeCodePasswordsEnabled = false }) {
    const cookies = cookieSettings(secureCookies, cookieNamespace);
    const tokenFrom = (request) => readSessionCookie(request, cookies.session);
    const localAccess = (request) => ({
        recovery: allowLocalRecovery?.(request) === true,
        preview: allowDevelopmentPreview?.(request) === true,
    });
    const csrf = (_request, response) => {
        const csrfToken = newAuthToken();
        response.cookie(cookies.csrf, csrfToken, { ...cookies.options, maxAge: 30 * 60_000 });
        response.json({ csrfToken });
    };
    const login = async (request, response) => {
        const { email, password, purpose } = validateLoginInput(request.body);
        const access = localAccess(request);
        // Explicit password setup skips Preview; the existing expiry, manifest,
        // stored-password, loopback and CSRF checks still govern recovery.
        if (purpose === 'password-change') access.preview = false;
        const session = await service.login(email, password, access, response.locals.traceLoginStage);
        response.cookie(cookies.session, session.token, { ...cookies.options, expires: session.expiresAt });
        response.json(sessionResponse(session, employeeCodePasswordsEnabled));
    };
    const me = async (request, response) => {
        const session = await service.getSession(tokenFrom(request), localAccess(request));
        if (!session)
            throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
        response.json(sessionResponse(session, employeeCodePasswordsEnabled));
    };
    const logout = async (request, response) => {
        await service.logout(tokenFrom(request), localAccess(request));
        response.clearCookie(cookies.session, cookies.options);
        response.json({ message: 'Signed out.' });
    };
    const changePassword = async (request, response) => {
        const token = tokenFrom(request);
        if (!token)
            throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
        await service.changePassword(token, validateChangePassword(request.body), { recovery: allowLocalRecovery?.(request) === true });
        response.clearCookie(cookies.session, cookies.options);
        response.json({ message: 'Password changed. Sign in with your new password.' });
    };
    const changePasswordWithCredentials = async (request, response) => {
        const { email, oldPassword, newPassword } = validateCredentialPasswordChange(request.body);
        await service.changePasswordWithCredentials(email, oldPassword, newPassword);
        response.clearCookie(cookies.session, cookies.options);
        response.json({ message: 'Password changed. Sign in with your new password.' });
    };
    const forgotPassword = (request, response) => {
        const email = validateForgotPassword(request.body);
        response.status(202).json({
            message: 'If your account is eligible and email recovery is available, you will receive a reset link. Otherwise, contact your IT operator.',
        });
        // Account lookup and transport failures must not change the public response.
        if (service.requestPasswordReset) {
            setImmediate(() => {
                void service.requestPasswordReset(email).catch(() => {
                    // Transport errors can contain the private message. Never log them here.
                });
            });
        }
    };
    const resetPassword = async (request, response) => {
        const { token, password } = validateResetPassword(request.body);
        await service.resetPassword(token, password);
        response.clearCookie(cookies.session, cookies.options);
        response.json({ message: 'Password reset. Sign in with your new password.' });
    };
    return { csrf, login, me, logout, changePassword, changePasswordWithCredentials, forgotPassword, resetPassword };
}

module.exports = {
  createAuthController,
};
