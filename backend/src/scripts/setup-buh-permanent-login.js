'use strict';

// Keep database debug channels off while handling credentials.
if (require.main === module) delete process.env.DEBUG;

const { appendFileSync } = require('node:fs');
const path = require('node:path');
const { closeDatabase, getDatabase } = require('../config/database.js');
const { loadEnvironment, getServerConfig } = require('../config/env.js');
const { createAuthRepository, listRolePermissions } = require('../modules/auth/auth.repository.js');
const { hashPassword, verifyPassword } = require('../modules/auth/auth.password.js');
const { AuthError, validatePermanentPassword } = require('../modules/auth/auth.service.js');
const { BuhRecoveryInputError, createBuhRecoveryTerminal } = require('./buh-recovery-terminal.js');

const mainOrigin = 'http://localhost:5173';
const targets = new Map([
    [3, { employeeId: 3, email: 'nithish.s@illuminei.com', buhId: 2 }],
    [4, { employeeId: 67, email: 'pratistha.s@illuminei.com', buhId: 6 }],
    [7, { employeeId: 59, email: 'sam.z@illuminei.com', buhId: 4 }],
    [8, { employeeId: 87, email: 'saran.kannan@illuminei.com', buhId: 7 }],
    [5, { employeeId: 9, email: 'rahultholath.m@illuminei.com', buhId: 3 }],
    [6, { employeeId: 64, email: 'rathinavel.rr@illuminei.com', buhId: 5 }],
    [9, { employeeId: 2, email: 'techteam@illuminei.com', buhId: 1 }],
]);
const localRecoveryIds = new Set([3, 4, 7, 8, 9]);
const targetIds = [...targets.keys()].sort((a, b) => a - b).join(', ');

class RecoverySetupError extends Error {}
class RecoveryCredentialMismatch extends RecoverySetupError {}

function recordRecoveryFailure(userId, error) {
    const run = process.env.ASSETCENTRAL_BUH_RECOVERY_RUN;
    if (!targets.has(userId) || !/^buh-recovery-[0-9]{13}$/u.test(run ?? '') || !process.env.LOCALAPPDATA) return;
    const login = /^(IT Admin|BUH verification) sign-in failed with HTTP ([0-9]{3})\.$/u.exec(error.message);
    const statuses = [
        [/^Use a private interactive terminal/u, 'terminal_required'],
        [/^The IT Admin does not have settings management/u, 'admin_permission_missing'],
        [/^Recovery cancelled/u, 'cancelled'],
        [/^The passwords differ/u, 'password_confirmation_mismatch'],
        [/^The main application is not reachable/u, 'main_api_unavailable'],
        [/^Could not start CSRF|^Missing main-app CSRF/u, 'csrf_unavailable'],
        [/^The selected .*BUH/u, 'target_identity_or_scope_mismatch'],
        [/^Password saved for BUH user/u, 'saved_verification_failed'],
    ];
    const stage = error instanceof RecoveryCredentialMismatch ? 'password_mismatch'
        : login ? login[1] === 'IT Admin' ? 'admin_sign_in_failed' : 'buh_sign_in_failed'
            : error instanceof BuhRecoveryInputError ? 'invalid_local_input'
                : statuses.find(([pattern]) => pattern.test(error.message))?.[1] ?? 'recovery_failed';
    const result = { userId, stage, ...(login && { status: Number(login[2]) }) };
    try {
        appendFileSync(path.join(process.env.LOCALAPPDATA, 'ITAssetManagement', 'AuthDiagnostics', run + '.events.jsonl'),
            JSON.stringify(result) + '\n', { mode: 0o600 });
    } catch { /* The private terminal still reports the result if the local diagnostics file is unavailable. */ }
}

function requireTarget(userId, account) {
    const target = targets.get(userId);
    if (!target || account?.id !== userId || account.employee_id !== target.employeeId
        || account.work_email !== target.email || account.role_code !== 'business_user'
        || account.status !== 'active' || !account.employee_active || account.password_change_required
        || account.temporary_expires_ms !== null) {
        throw new RecoverySetupError('The selected permanent BUH account did not match its verified identity.');
    }
    return target;
}

async function loadRecoveryTarget(database, repository, userId) {
    if (!targets.has(userId)) throw new RecoverySetupError('Select one of these BUH user IDs: ' + targetIds + '.');
    const [account] = await repository.readPermanentSetupAccounts([userId]);
    const target = requireTarget(userId, account);
    await database.transaction(async trx => {
        const head = await trx('buh_master')
            .where({ id: target.buhId, head_employee_id: target.employeeId, status: 'Active' }).first('id');
        const scopes = await trx('user_organization_scopes').where('user_id', userId)
            .select('buh_id', 'division_id', 'department_id');
        if (!head || scopes.length !== 1 || scopes[0].buh_id !== target.buhId
            || scopes[0].division_id !== null || scopes[0].department_id !== null) {
            throw new RecoverySetupError('The selected account did not match its existing BUH head assignment and grant.');
        }
    }, { readOnly: true });
    return account;
}

function responseCookie(response, name) {
    const prefix = name + '=';
    const header = response.headers.getSetCookie().find(value => value.startsWith(prefix));
    return header?.split(';', 1)[0];
}

async function openMainSession(fetchRequest, email, password, { role, label, expectedUserId }) {
    const api = mainOrigin + '/api/v1';
    const request = (path, options) => fetchRequest(api + path, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    const health = await request('/health');
    if (!health.ok || health.headers.get('x-itam-service') !== 'main') {
        throw new RecoverySetupError('The main application is not reachable on port 5173.');
    }
    async function newCsrf(cookie) {
        const response = await request('/auth/csrf', { headers: { Origin: mainOrigin, ...(cookie && { Cookie: cookie }) } });
        if (!response.ok) throw new RecoverySetupError('Could not start CSRF-protected authorization.');
        const csrfCookie = responseCookie(response, 'iam_csrf');
        const { csrfToken } = await response.json();
        if (!csrfCookie || typeof csrfToken !== 'string') throw new RecoverySetupError('Missing main-app CSRF credentials.');
        return { csrfCookie, csrfToken };
    }
    const { csrfCookie, csrfToken } = await newCsrf();
    const login = await request('/auth/login', {
        method: 'POST',
        headers: { Origin: mainOrigin, Cookie: csrfCookie, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
    });
    if (!login.ok) {
        throw new RecoverySetupError(label + ' sign-in failed with HTTP ' + login.status + '.');
    }

    const sessionCookie = responseCookie(login, 'iam_session');
    if (!sessionCookie) throw new RecoverySetupError('The main application did not return a session cookie.');
    const logout = async () => {
        const current = await newCsrf(sessionCookie);
        const response = await request('/auth/logout', {
            method: 'POST',
            headers: { Origin: mainOrigin, Cookie: sessionCookie + '; ' + current.csrfCookie,
                'X-CSRF-Token': current.csrfToken, 'Content-Type': 'application/json' },
            body: '{}',
        });
        if (!response.ok) throw new RecoverySetupError('The temporary authorization session could not be closed.');
    };
    try {
        const recorded = await login.json();
        const userId = recorded?.user?.id;
        const isFullSession = result => result?.user?.role === role && result.user.id === userId
            && result.passwordChangeRequired === false && !result.developmentPreview;
        if (typeof userId !== 'string' || !/^[1-9]\d*$/u.test(userId) || (expectedUserId && userId !== expectedUserId)
            || !isFullSession(recorded)) {
            throw new RecoverySetupError('A full ' + label + ' session for the expected account is required.');
        }
        const read = path => request(path, { headers: { Origin: mainOrigin, Cookie: sessionCookie } });
        async function verify() {
            const me = await read('/auth/me');
            if (!me.ok || !isFullSession(await me.json())) {
                throw new RecoverySetupError('The ' + label + ' session is no longer active.');
            }
        }
        return { userId, verify, read, logout };
    } catch (error) {
        await logout();
        throw error;
    }
}

function authorizeMainAdmin(fetchRequest, email, password) {
    return openMainSession(fetchRequest, email, password, { role: 'admin', label: 'IT Admin' });
}

async function verifyRecoveredLogin(fetchRequest, account, password) {
    const target = requireTarget(account?.id, account);
    const session = await openMainSession(fetchRequest, target.email, password, {
        role: 'business_user', label: 'BUH verification', expectedUserId: String(account.id),
    });
    try {
        await session.verify();
        const response = await session.read('/dashboards/business-user/scope');
        if (!response.ok) throw new RecoverySetupError('BUH scope verification failed with HTTP ' + response.status + '.');
        const { grants } = await response.json();
        if (!Array.isArray(grants) || grants.length !== 1 || grants[0]?.level !== 'buh' || grants[0].id !== target.buhId) {
            throw new RecoverySetupError('The verification session returned an unexpected BUH.');
        }
        const report = await session.read('/dashboards/business-user/report');
        if (!report.ok) throw new RecoverySetupError('BUH dashboard verification failed with HTTP ' + report.status + '.');
    } finally {
        await session.logout();
    }
}

async function saveRecoveryPassword(repository, account, password, preservedUserIds, authorize, signal) {
    requireTarget(account?.id, account);
    // Chrome password fields remove line breaks from entered or pasted values.
    if (/[\r\n]/u.test(password)) {
        throw new RecoverySetupError('Choose a password without line breaks so it can be entered in the browser.');
    }
    validatePermanentPassword(password, account.employee_code);
    const passwordHash = await hashPassword(password);
    signal?.throwIfAborted();
    await authorize();
    signal?.throwIfAborted();
    return repository.setPermanentPasswords([{ account, passwordHash }], preservedUserIds);
}

function recoveryArguments(args) {
    const local = args[0] === '--local-recovery';
    const [selected, mode, ...extra] = local ? args.slice(1) : args;
    const userId = Number(selected);
    const allowed = local ? localRecoveryIds : targets;
    if (!allowed.has(userId) || String(userId) !== selected || extra.length || (mode !== undefined && mode !== '--verify')) {
        const choices = local ? [...localRecoveryIds].join(', ') : targetIds;
        throw new RecoverySetupError('Select one BUH user ID: ' + choices + '. Optional: --verify.');
    }
    return { userId, verifyOnly: mode === '--verify' };
}

async function readReplacementPassword(terminal) {
    for (;;) {
        const password = await terminal.ask('Account holder: new password (input hidden): ');
        const confirmation = await terminal.ask('Account holder: confirm password (input hidden): ');
        if (password === confirmation) return password;
        process.stdout.write('Passwords differ. Try again, or press Ctrl+C to cancel.\n');
    }
}

async function main() {
    const { stdin, stdout } = process;
    if (!stdin.isTTY || !stdout.isTTY) throw new RecoverySetupError('Use a private interactive terminal.');
    const { userId, verifyOnly } = recoveryArguments(process.argv.slice(2));
    const environment = loadEnvironment();
    if (environment.NODE_ENV !== 'development' || environment.DB_NAME !== 'it_asset_management'
        || !['localhost', '127.0.0.1', '::1'].includes(environment.DB_HOST)
        || getServerConfig(environment).frontendOrigin !== mainOrigin) {
        throw new RecoverySetupError('This recovery requires the main local development application and database.');
    }
    const database = getDatabase();
    const [[{ name }]] = await database.raw('SELECT DATABASE() AS name');
    if (name !== 'it_asset_management') throw new RecoverySetupError('The configured database is not the main database.');

    const repository = createAuthRepository(getDatabase);
    const account = await loadRecoveryTarget(database, repository, userId);
    const controller = new AbortController();
    const terminal = createBuhRecoveryTerminal(stdin, stdout, controller);
    let admin;
    try {
        if (verifyOnly) {
            const password = await terminal.ask('Account holder: current password for BUH user ' + userId + ' (input hidden): ');
            if (!await verifyPassword(account.password_hash, password)) {
                throw new RecoveryCredentialMismatch('The entered password does not match the saved credential.');
            }
            await verifyRecoveredLogin(fetch, account, password);
            stdout.write('Current password, session, BUH scope, and dashboard access verified. No password was changed.\n');
            return;
        }
        const preserved = (await database('users').whereNot('id', userId).select('id')).map(row => row.id);
        stdout.write('Target user ' + userId + ' <' + account.work_email + '>. Verify the account holder in person.\n');
        const email = (await terminal.ask('IT Admin official email (input hidden): ')).trim();
        admin = await authorizeMainAdmin(fetch, email, await terminal.ask('IT Admin current password (input hidden): '));
        const authorize = async () => {
            await admin.verify();
            const grants = await listRolePermissions(admin.userId, 'admin', ['dashboard.admin.view', 'settings.manage']);
            if (grants.length !== 2) throw new RecoverySetupError('The IT Admin does not have settings management authorization.');
        };
        await authorize();
        const approval = await terminal.ask('IT Admin: type the verified target user ID to authorize replacing only that account’s password: ');
        if (approval.trim() !== String(userId)) throw new RecoverySetupError('Recovery cancelled before saving.');
        const password = await readReplacementPassword(terminal);
        await loadRecoveryTarget(database, repository, userId);
        const result = await saveRecoveryPassword(repository, account, password, preserved, authorize, controller.signal);
        try {
            await verifyRecoveredLogin(fetch, account, password);
        } catch (error) {
            const detail = error instanceof RecoverySetupError ? ' ' + error.message : '';
            throw new RecoverySetupError('Password saved for BUH user ' + userId + ' but live verification failed.' + detail);
        }
        stdout.write('Updated only BUH user ' + userId + ' and verified ' + result.preserved + ' other accounts.\n');
        stdout.write('Sign-in, session, and BUH scope verified through the main application. Sign in at the main login page.\n');
    } finally {
        try {
            if (admin) await admin.logout();
        } finally {
            terminal.close();
        }
    }
}

if (require.main === module) {
    main().finally(closeDatabase).catch(error => {
        process.exitCode = error instanceof RecoveryCredentialMismatch ? 2 : 1;
        const idIndex = process.argv[2] === '--local-recovery' ? 3 : 2;
        recordRecoveryFailure(Number(process.argv[idIndex]), error);
        const safe = error instanceof RecoverySetupError || error instanceof AuthError || error instanceof BuhRecoveryInputError;
        const message = safe ? error.message : error.name === 'AbortError'
            ? 'Recovery cancelled.'
            : 'Recovery did not complete. Review the main app connection and account state before retrying.';
        process.stderr.write(message + '\n');
    });
}

module.exports = { authorizeMainAdmin, loadRecoveryTarget, recoveryArguments, saveRecoveryPassword, verifyRecoveredLogin };
