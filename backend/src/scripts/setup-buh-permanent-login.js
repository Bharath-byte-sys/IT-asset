'use strict';

// Keep database debug channels off while handling credentials.
if (require.main === module) delete process.env.DEBUG;

const { closeDatabase, getDatabase } = require('../config/database.js');
const { loadEnvironment, getServerConfig } = require('../config/env.js');
const { createAuthRepository, listRolePermissions } = require('../modules/auth/auth.repository.js');
const { hashPassword } = require('../modules/auth/auth.password.js');
const { AuthError, validatePermanentPassword } = require('../modules/auth/auth.service.js');
const { BuhRecoveryInputError, createBuhRecoveryTerminal } = require('./buh-recovery-terminal.js');

const mainOrigin = 'http://localhost:5173';
const targets = new Map([
    [5, { employeeId: 9, email: 'rahultholath.m@illuminei.com', buhId: 3 }],
    [6, { employeeId: 64, email: 'rathinavel.rr@illuminei.com', buhId: 5 }],
]);

class RecoverySetupError extends Error {}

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
    if (!targets.has(userId)) throw new RecoverySetupError('Select BUH user ID 5 or 6.');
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
        const scope = await response.json();
        if (scope?.buh?.id !== target.buhId) throw new RecoverySetupError('The verification session returned an unexpected BUH.');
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

async function main() {
    const { stdin, stdout } = process;
    const userId = Number(process.argv[2]);
    const verifyOnly = process.argv.length === 4 && process.argv[3] === '--verify';
    if ((!verifyOnly && process.argv.length !== 3) || !/^[56]$/u.test(process.argv[2]) || !stdin.isTTY || !stdout.isTTY) {
        throw new RecoverySetupError('Use a private interactive terminal with BUH user ID 5 or 6 and optional --verify.');
    }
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
            await verifyRecoveredLogin(fetch, account, password);
            stdout.write('Current password, session, and existing BUH scope verified. No password was changed.\n');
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
        const password = await terminal.ask('Account holder: choose a new permanent password (input hidden): ');
        const confirmation = await terminal.ask('Account holder: confirm the new password (input hidden): ');
        if (password !== confirmation) throw new RecoverySetupError('The passwords differ. No password was saved.');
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
        process.exitCode = 1;
        const safe = error instanceof RecoverySetupError || error instanceof AuthError || error instanceof BuhRecoveryInputError;
        const message = safe ? error.message : error.name === 'AbortError'
            ? 'Recovery cancelled.'
            : 'Recovery did not complete. Review the main app connection and account state before retrying.';
        process.stderr.write(message + '\n');
    });
}

module.exports = { authorizeMainAdmin, loadRecoveryTarget, saveRecoveryPassword, verifyRecoveredLogin };
