'use strict';

const { createHash, createHmac, randomBytes } = require("node:crypto");
const { hashPassword, isPasswordInput, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, verifyPassword } = require("./auth.password.js");

const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;
const PASSWORD_CHANGE_SESSION_LIFETIME_MS = 15 * 60 * 1000;
const LOCAL_SESSION_PREFIXES = Object.freeze({ recovery: 'local-recovery.', preview: 'dev-preview.' });
const AUTH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
// Verify a stand-in hash for an unknown email to keep the credential checks comparable.
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=19456,t=2,p=1$bssnIHjpK/dzyMWqc87J/Q$12kDDKy79mqgfd1MT0FdvfiSgtAJGLGlKUDkR/wUDAo';
class AuthError extends Error {
    status;
    code;
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
        this.name = 'AuthError';
    }
}
function newAuthToken() {
    return randomBytes(32).toString('base64url');
}
function hashAuthToken(token) {
    return createHash('sha256').update(token).digest();
}
function parseToken(token) {
    return token && AUTH_TOKEN_PATTERN.test(token) ? hashAuthToken(token) : null;
}
function invalidCredentials() {
    return new AuthError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
}
function invalidSession() {
    return new AuthError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
}
function invalidResetToken() {
    return new AuthError(400, 'INVALID_RESET_TOKEN', 'This password reset link is invalid or expired.');
}
function matchesEmployeeCode(password, employeeCode) {
    return password.normalize('NFC').trim().toLowerCase() === employeeCode.normalize('NFC').trim().toLowerCase();
}
function validateNewPassword(password) {
    if (!isPasswordInput(password)
        || !password.trim()
        || Array.from(password.normalize('NFC')).length < MIN_PASSWORD_LENGTH) {
        throw new AuthError(400, 'WEAK_PASSWORD', 'Choose a password with ' + MIN_PASSWORD_LENGTH + ' to ' + MAX_PASSWORD_LENGTH + ' characters.');
    }
}
function rejectEmployeeCode(password, employeeCode) {
    if (matchesEmployeeCode(password, employeeCode)) {
        throw new AuthError(400, 'WEAK_PASSWORD', 'Choose a password different from your employee code.');
    }
}
function validatePermanentPassword(password, employeeCode) {
    validateNewPassword(password);
    rejectEmployeeCode(password, employeeCode);
}
async function hashReplacementPassword(newPassword, { employeeCode, passwordHash }) {
    validatePermanentPassword(newPassword, employeeCode);
    if (await verifyPassword(passwordHash, newPassword)) {
        throw new AuthError(400, 'WEAK_PASSWORD', 'Choose a password different from your current password.');
    }
    return hashPassword(newPassword);
}
function createAuthService(repository, {
    allowLocalTemporaryCredentials, isApprovedLocalAccount, allowDevelopmentPreview = false,
    deliverPasswordReset, now = () => new Date(),
}) {
    // Local session digests become unusable when this backend process restarts.
    const localSessionKey = isApprovedLocalAccount ? randomBytes(32) : undefined;

    function sessionCredential(token, access) {
        if (!token)
            return null;
        const mode = Object.keys(LOCAL_SESSION_PREFIXES).find(key => token.startsWith(LOCAL_SESSION_PREFIXES[key]));
        if (mode && (!localSessionKey || access[mode] !== true || (mode === 'preview' && !allowDevelopmentPreview)))
            return null;
        const randomPart = mode ? token.slice(LOCAL_SESSION_PREFIXES[mode].length) : token;
        if (!AUTH_TOKEN_PATTERN.test(randomPart))
            return null;
        const tokenHash = mode ? createHmac('sha256', localSessionKey).update(token).digest() : hashAuthToken(token);
        return { tokenHash, mode };
    }
    function isUsableAccount(account, time) {
        if (!account.active)
            return false;
        if (!account.mustChangePassword)
            return account.temporaryPasswordExpiresAt === null;
        return allowLocalTemporaryCredentials
            && account.temporaryPasswordExpiresAt !== null
            && account.temporaryPasswordExpiresAt > time;
    }
    async function isApprovedTemporaryAccount(account, mode, time) {
        return account.active
            && account.mustChangePassword
            && account.temporaryPasswordExpiresAt !== null
            && (mode !== 'recovery' || account.temporaryPasswordExpiresAt <= time)
            && await isApprovedLocalAccount(account.employeeCode, account.user.role);
    }
    function localIdentity(account) {
        return { employeeCode: account.employeeCode, roleId: account.roleId, email: account.user.email };
    }
    function publicSession(account, passwordChangeOnly, mode) {
        return {
            user: account.user,
            passwordChangeRequired: passwordChangeOnly && mode !== 'preview',
            developmentEmployeeCodeLogin: mode === 'preview',
        };
    }
    async function findActiveSession(credential) {
        const session = await repository.findSession(credential.tokenHash);
        const time = now();
        if (!session
            || session.revokedAt !== null
            || !(session.expiresAt > time)
            || session.passwordChangeOnly !== session.account.mustChangePassword) {
            return null;
        }
        const usable = credential.mode
            ? session.passwordChangeOnly && await isApprovedTemporaryAccount(session.account, credential.mode, time)
            : isUsableAccount(session.account, time);
        return usable ? session : null;
    }
    return {
        async login(email, password, access = {}, traceStage) {
            const normalizedEmail = email.trim().toLowerCase();
            if (!normalizedEmail || normalizedEmail.length > 254 || !isPasswordInput(password)) {
                throw invalidCredentials();
            }
            traceStage?.('account_lookup');
            const account = await repository.findAccountByEmail(normalizedEmail);
            traceStage?.('password_verification');
            const matches = await verifyPassword(account?.passwordHash ?? DUMMY_PASSWORD_HASH, password);
            const time = now();
            if (!account || !matches) {
                traceStage?.(account ? 'password_mismatch' : 'account_lookup_rejected');
                throw invalidCredentials();
            }
            if (!account.mustChangePassword && matchesEmployeeCode(password, account.employeeCode)) {
                traceStage?.('password_policy_rejected');
                throw invalidCredentials();
            }
            let mode;
            if (localSessionKey && password.normalize('NFC') === account.employeeCode.normalize('NFC')) {
                if (allowDevelopmentPreview && access.preview && await isApprovedTemporaryAccount(account, 'preview', time)) {
                    mode = 'preview';
                }
                else if (access.recovery && await isApprovedTemporaryAccount(account, 'recovery', time)) {
                    mode = 'recovery';
                }
            }
            if (!mode && !isUsableAccount(account, time)) {
                traceStage?.(account.active ? 'credential_state_rejected' : 'account_inactive');
                throw invalidCredentials();
            }

            const token = (mode ? LOCAL_SESSION_PREFIXES[mode] : '') + newAuthToken();
            const { tokenHash } = sessionCredential(token, access);
            const passwordChangeOnly = account.mustChangePassword;
            const lifetime = passwordChangeOnly ? PASSWORD_CHANGE_SESSION_LIFETIME_MS : SESSION_LIFETIME_MS;
            const expiryLimit = mode ? Infinity : account.temporaryPasswordExpiresAt?.getTime() ?? Infinity;
            const expiresAt = new Date(Math.min(time.getTime() + lifetime, expiryLimit));
            const local = mode ? { ...localIdentity(account), mode, checkedAt: time } : undefined;
            traceStage?.('session_creation');
            const created = await repository.createSession({ userId: account.user.id, tokenHash, expiresAt, passwordChangeOnly },
                account.passwordHash, local, localIdentity(account));
            if (!created) {
                traceStage?.('session_state_rejected');
                throw invalidCredentials();
            }
            traceStage?.('session_created');
            return { ...publicSession(account, passwordChangeOnly, mode), token, expiresAt };
        },
        async getSession(token, access = {}) {
            const credential = sessionCredential(token, access);
            if (!credential)
                return null;
            const session = await findActiveSession(credential);
            return session ? publicSession(session.account, session.passwordChangeOnly, credential.mode) : null;
        },
        async logout(token, access = {}) {
            const credential = sessionCredential(token, access);
            if (credential)
                await repository.revokeSession(credential.tokenHash);
        },
        async changePassword(token, newPassword, { recovery = false } = {}) {
            const credential = sessionCredential(token, { recovery });
            if (!credential)
                throw invalidSession();
            const session = await findActiveSession(credential);
            if (!session)
                throw invalidSession();
            if (!session.passwordChangeOnly) {
                throw new AuthError(400, 'PASSWORD_CHANGE_NOT_REQUIRED', 'This session does not require a password change.');
            }
            const { user, employeeCode, passwordHash } = session.account;
            const newHash = await hashReplacementPassword(newPassword, session.account);
            const local = credential.mode === 'recovery' ? localIdentity(session.account) : undefined;
            const changed = await repository.completePasswordChange(user.id, credential.tokenHash, passwordHash, newHash, now(), employeeCode, local);
            if (!changed)
                throw invalidSession();
        },
        async changePasswordWithCredentials(email, oldPassword, newPassword) {
            if (!isPasswordInput(oldPassword)) throw invalidCredentials();
            const account = await repository.findAccountByEmail(email.trim().toLowerCase());
            const matches = await verifyPassword(account?.passwordHash ?? DUMMY_PASSWORD_HASH, oldPassword);
            if (!account || !matches || account.mustChangePassword || !isUsableAccount(account, now())
                || matchesEmployeeCode(oldPassword, account.employeeCode)) {
                throw invalidCredentials();
            }
            const newHash = await hashReplacementPassword(newPassword, account);
            const changed = await repository.replaceVerifiedPermanentPassword(account.user.id, account.passwordHash, newHash, localIdentity(account));
            if (!changed) throw invalidCredentials();
        },
        requestPasswordReset: deliverPasswordReset && (async (email) => {
            const token = newAuthToken();
            const tokenHash = hashAuthToken(token);
            const recipient = await repository.issuePasswordReset(email.trim().toLowerCase(), tokenHash);
            if (!recipient)
                return;
            try {
                await deliverPasswordReset({ email: recipient, token });
            }
            catch {
                // A failed delivery may be retried. Only clear this attempt's digest.
                await repository.cancelPasswordReset(tokenHash);
            }
        }),
        async resetPassword(token, newPassword) {
            const tokenHash = parseToken(token);
            if (!tokenHash)
                throw invalidResetToken();
            validateNewPassword(newPassword);
            const account = await repository.findPasswordResetAccount(tokenHash, now());
            if (!account?.active)
                throw invalidResetToken();
            rejectEmployeeCode(newPassword, account.employeeCode);
            const newHash = await hashPassword(newPassword);
            const changed = await repository.consumePasswordReset(tokenHash, newHash, now(), account.user.id, account.employeeCode);
            if (!changed)
                throw invalidResetToken();
        },
    };
}

module.exports = {
  hashPassword: require("./auth.password.js").hashPassword,
  verifyPassword: require("./auth.password.js").verifyPassword,
  LOCAL_SESSION_PREFIXES,
  AuthError,
  newAuthToken,
  hashAuthToken,
  createAuthService,
  validatePermanentPassword,
};
