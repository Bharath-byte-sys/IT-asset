'use strict';

const { createHash } = require('node:crypto');
const { appendFile, readFile } = require('node:fs/promises');
const { isAbsolute, join } = require('node:path');

const maxTraceDuration = 10 * 60_000;
const statuses = new Map([
    ['ORIGIN_REJECTED', 'origin_rejected'],
    ['CSRF_REJECTED', 'csrf_rejected'],
    ['RATE_LIMITED', 'rate_limited'],
    ['AUTH_UNAVAILABLE', 'auth_unavailable'],
    ['INVALID_REQUEST', 'request_validation_rejected'],
]);
const loginStages = new Set([
    'account_lookup', 'account_lookup_rejected', 'password_verification', 'password_mismatch',
    'password_policy_rejected', 'account_inactive', 'credential_state_rejected', 'session_creation',
    'session_state_rejected', 'session_created',
]);

function matchTrace(config, email, now) {
    if (typeof config?.run !== 'string' || !/^[a-f0-9]{32}$/u.test(config.run)
        || !Number.isSafeInteger(config.expiresAt) || config.expiresAt <= now
        || config.expiresAt - now > maxTraceDuration || !Array.isArray(config.accounts)
        || config.accounts.length > 4) return undefined;
    const digest = createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
    const match = config.accounts.find(account => account?.emailDigest === digest);
    if (Number.isSafeInteger(match?.userId) && match.userId > 0) return match.userId;
}

function createLoginDiagnostics(directory) {
    return {
        async observe(request, response, next) {
            const email = request.body?.email;
            if (typeof email !== 'string' || email.length > 254) {
                next();
                return;
            }
            try {
                // The opt-in file is local to the Windows user and served by neither application.
                const config = JSON.parse(await readFile(join(directory, 'request.json'), 'utf8'));
                const userId = matchTrace(config, email, Date.now());
                if (userId !== undefined) {
                    let stage = 'request_received';
                    response.locals.traceLoginStage = value => {
                        if (loginStages.has(value)) stage = value;
                    };
                    response.locals.traceLoginError = error => {
                        stage = statuses.get(error?.code) ?? stage;
                    };
                    response.once('finish', () => {
                        if (Date.now() >= config.expiresAt) return;
                        const record = { userId, status: response.statusCode, stage };
                        void appendFile(join(directory, config.run + '.jsonl'), JSON.stringify(record) + '\n', {
                            mode: 0o600,
                        }).catch(() => {});
                    });
                }
            } catch {
                // Missing, expired, unreadable or malformed diagnostic state must not affect authentication.
            }
            next();
        },
        captureError(error, _request, response, next) {
            response.locals.traceLoginError?.(error);
            next(error);
        },
    };
}

function localLoginDiagnostics(environment, host, origin, cookieNamespace) {
    const local = environment.LOCALAPPDATA;
    if (environment.NODE_ENV !== 'development' || environment.DB_NAME !== 'it_asset_management'
        || !['127.0.0.1', 'localhost', '::1'].includes(environment.DB_HOST)
        || host !== '127.0.0.1' || origin !== 'http://localhost:5173' || cookieNamespace !== undefined
        || !isAbsolute(local ?? '')) return undefined;
    return createLoginDiagnostics(join(local, 'ITAssetManagement', 'AuthDiagnostics'));
}

module.exports = { createLoginDiagnostics, localLoginDiagnostics };
