'use strict';

const { getDatabase } = require("../../config/database.js");
const { getServerConfig, loadEnvironment } = require("../../config/env.js");
const { readManifest } = require("./auth.local-accounts.js");
const { localLoginDiagnostics } = require('./auth.login-diagnostics.js');
const { isDirectLoopbackRequest } = require("./auth.local-http.js");
const { createPasswordResetLinkBuilder } = require("./auth.recovery.js");
const { createAuthRepository } = require("./auth.repository.js");
const { createAuthService } = require("./auth.service.js");
function isLocalEmployeeCodeTesting(environment) {
    return environment.NODE_ENV === 'development'
        && environment.AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS === 'true'
        && ['localhost', '127.0.0.1', '::1'].includes(environment.DB_HOST ?? '');
}
const LOOPBACK_ORIGIN_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
function supportsLocalEmployeeCodeSessions(environment, bindHost, frontendHostname) {
    const frontendHost = bindHost === '::1' ? '[::1]' : bindHost;
    return (bindHost === '127.0.0.1' || bindHost === '::1')
        && frontendHostname === frontendHost
        && environment.AUTH_ENABLED === 'true'
        && environment.DB_NAME === 'it_asset_management'
        && isLocalEmployeeCodeTesting(environment);
}
function isLocalExpiredPasswordRecovery(environment, bindHost, frontendHostname) {
    return environment.AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY === 'true'
        && supportsLocalEmployeeCodeSessions(environment, bindHost, frontendHostname);
}
function isDevelopmentPreviewEnabled(environment, bindHost, frontendHostname) {
    return environment.AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN === 'true'
        && supportsLocalEmployeeCodeSessions(environment, bindHost, frontendHostname);
}
async function isApprovedLocalAccount(employeeCode, role) {
    try {
        return (await readManifest()).some(assignment =>
            assignment.employeeCode === employeeCode && assignment.role === role);
    }
    catch {
        // A missing or invalid private manifest cannot authorize local employee-code sessions.
        return false;
    }
}
function getAuthHttpOptions(environment = loadEnvironment(), bindHost, { sendRecoveryEmail, cookieNamespace } = {}) {
    const config = getServerConfig(environment);
    const origin = new URL(config.frontendOrigin);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
        || origin.pathname !== '/' || origin.search || origin.hash) {
        throw new Error('FRONTEND_ORIGIN must be an HTTP or HTTPS origin.');
    }
    const loopback = LOOPBACK_ORIGIN_HOSTS.includes(origin.hostname);
    const localRecovery = isLocalExpiredPasswordRecovery(environment, bindHost, origin.hostname);
    const developmentPreview = isDevelopmentPreviewEnabled(environment, bindHost, origin.hostname);
    const directRequest = request => isDirectLoopbackRequest(request, bindHost, origin.origin);
    let deliverPasswordReset;
    if (sendRecoveryEmail !== undefined) {
        if (typeof sendRecoveryEmail !== 'function') {
            throw new TypeError('Password recovery requires a configured email transport function.');
        }
        // A trusted application host supplies the approved email transport.
        const buildResetLink = createPasswordResetLinkBuilder(origin.origin);
        deliverPasswordReset = ({ email, token }) => sendRecoveryEmail({
            to: email, resetUrl: buildResetLink(token),
        });
    }
    return {
        enabled: environment.AUTH_ENABLED === 'true',
        cookieNamespace,
        loginDiagnostics: localLoginDiagnostics(environment, bindHost, origin.origin, cookieNamespace),
        employeeCodePasswordsEnabled: loopback && isLocalEmployeeCodeTesting(environment),
        origin: origin.origin,
        allowLocalRecovery: localRecovery ? directRequest : undefined,
        allowDevelopmentPreview: developmentPreview ? directRequest : undefined,
        deliverPasswordReset,
        secureCookies: environment.NODE_ENV !== 'development' || origin.protocol === 'https:',
        service: createAuthService(createAuthRepository(getDatabase), {
            allowLocalTemporaryCredentials: loopback && isLocalEmployeeCodeTesting(environment),
            isApprovedLocalAccount: localRecovery || developmentPreview ? isApprovedLocalAccount : undefined,
            allowDevelopmentPreview: developmentPreview,
            deliverPasswordReset,
        }),
    };
}

module.exports = {
  isLocalEmployeeCodeTesting,
  isLocalExpiredPasswordRecovery,
  isDevelopmentPreviewEnabled,
  getAuthHttpOptions,
};
