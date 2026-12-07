'use strict';

const { isDeepStrictEqual } = require('node:util');
const { getDatabase } = require('../../config/database.js');

const { PASSWORD_RESET_LIFETIME_SECONDS } = require("./auth.recovery.js");
const { isRole, ROLES } = require("./auth.types.js");
function epochMilliseconds(db, column, alias) {
    return db.raw('UNIX_TIMESTAMP(??) * 1000 AS ??', [column, alias]);
}
function currentExpiry(db, column, now, expired = false) {
    const comparison = expired ? '<=' : '>';
    return db.raw(`?? ${comparison} CURRENT_TIMESTAMP(3) AND UNIX_TIMESTAMP(??) * 1000 ${comparison} ?`, [
        column, column, now.getTime(),
    ]);
}
function accountQuery(db) {
    return db('users')
        .join('employees', 'employees.id', 'users.employee_id')
        .join('roles', 'roles.id', 'users.role_id')
        .select('users.id', 'users.employee_id', 'users.role_id', 'employees.work_email', 'employees.full_name', 'roles.code as role_code', 'employees.employee_code', 'users.password_hash', 'users.status', 'employees.is_active as employee_active', 'users.password_change_required', epochMilliseconds(db, 'users.temporary_password_expires_at', 'temporary_expires_ms'));
}
function toAccount(row) {
    if (!row || !isRole(row.role_code))
        return null;
    return {
        user: {
            id: String(row.id),
            email: row.work_email,
            displayName: row.full_name,
            role: row.role_code,
        },
        roleId: String(row.role_id),
        employeeCode: row.employee_code,
        passwordHash: row.password_hash,
        active: row.status === 'active' && Boolean(row.employee_active),
        mustChangePassword: Boolean(row.password_change_required),
        temporaryPasswordExpiresAt: row.temporary_expires_ms === null
            ? null
            : new Date(Number(row.temporary_expires_ms)),
    };
}
async function lockActiveAccount(transaction, userId) {
    // Password and session writes lock the user before touching employee or session rows.
    const user = await transaction('users')
        .where('id', userId)
        .where('status', 'active')
        .forUpdate()
        .first('employee_id', 'role_id', 'password_hash', 'password_change_required');
    if (!user)
        return null;
    const employee = await transaction('employees')
        .where('id', user.employee_id)
        .where('is_active', true)
        .forUpdate()
        .first('employee_code', 'work_email');
    return employee ? { user, employeeCode: employee.employee_code, email: employee.work_email } : null;
}
function matchesLocalIdentity(account, recovery) {
    return account.employeeCode === recovery.employeeCode
        && String(account.user.role_id) === recovery.roleId
        && account.email === recovery.email;
}
function replacementPassword(passwordHash) {
    return {
        password_hash: passwordHash,
        password_change_required: false,
        temporary_password_expires_at: null,
        password_reset_token_hash: null,
        password_reset_expires_at: null,
    };
}
async function revokeUserSessions(transaction, userId) {
    await transaction('sessions')
        .where('user_id', userId)
        .whereNull('revoked_at')
        .update({ revoked_at: transaction.fn.now(3) });
}

function issueResetDigest(db, userId, tokenHash) {
    return db('users').where('id', userId)
        .where(query => query.whereNull('password_reset_expires_at')
            .orWhere('password_reset_expires_at', '<=', db.fn.now(3)))
        .update({
            password_reset_token_hash: tokenHash,
            password_reset_expires_at: db.raw('TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3))', [PASSWORD_RESET_LIFETIME_SECONDS]),
        });
}
class PermanentLoginSetupError extends Error {}

function permanentSetupAccounts(db, userIds) {
    return accountQuery(db).whereIn('users.id', userIds).orderBy('users.id');
}

function setupUserRows(db, userIds) {
    return db('users').whereIn('id', userIds).orderBy('id').select('*');
}

function createAuthRepository(database) {
    return {
        readPermanentSetupAccounts(userIds) {
            return permanentSetupAccounts(database(), userIds);
        },
        async setPermanentPasswords(updates, preservedUserIds) {
            const selectedIds = updates.map(({ account }) => account.id);
            const allIds = [...selectedIds, ...preservedUserIds];
            return database().transaction(async transaction => {
                // Lock users first, as in other password and session writes.
                const before = await setupUserRows(transaction, allIds).forUpdate();
                if (before.length !== allIds.length) {
                    throw new PermanentLoginSetupError('The expected user IDs could not all be locked. No passwords were changed.');
                }
                const locked = await permanentSetupAccounts(transaction, selectedIds).forShare();
                const accountsById = new Map(locked.map(account => [account.id, account]));
                for (const { account } of updates) {
                    if (!isDeepStrictEqual(accountsById.get(account.id), account)) {
                        throw new PermanentLoginSetupError('User ID ' + account.id + ' or its linked account changed during setup. Restart the command.');
                    }
                }
                for (const { account, passwordHash } of updates) {
                    const changed = await transaction('users').where('id', account.id).update(replacementPassword(passwordHash));
                    if (changed !== 1) {
                        throw new PermanentLoginSetupError('The password update for user ID ' + account.id + ' did not affect exactly one row.');
                    }
                    await revokeUserSessions(transaction, account.id);
                }
                const after = await setupUserRows(transaction, allIds);
                const afterById = new Map(after.map(user => [user.id, user]));
                for (const user of before) {
                    const actual = afterById.get(user.id);
                    const update = updates.find(({ account }) => account.id === user.id);
                    if (!update && !isDeepStrictEqual(actual, user)) {
                        throw new PermanentLoginSetupError('Unselected user ID ' + user.id + ' changed during setup.');
                    }
                    if (update) {
                        const { updated_at: _beforeTimestamp, ...expected } = { ...user, ...replacementPassword(update.passwordHash), password_change_required: 0 };
                        const { updated_at: _afterTimestamp, ...saved } = actual ?? {};
                        if (!isDeepStrictEqual(saved, expected)) {
                            throw new PermanentLoginSetupError('The saved credentials or account fields for user ID ' + user.id + ' did not match the setup request.');
                        }
                    }
                }
                return { updated: selectedIds.length, preserved: preservedUserIds.length };
            });
        },
        async findAccountByEmail(email) {
            const row = await accountQuery(database())
                .where('employees.work_email', email)
                .first();
            return toAccount(row);
        },
        async findSession(tokenHash) {
            const db = database();
            const row = await accountQuery(db)
                .join('sessions', 'sessions.user_id', 'users.id')
                .where('sessions.session_token_hash', tokenHash)
                .select(epochMilliseconds(db, 'sessions.expires_at', 'session_expires_ms'), epochMilliseconds(db, 'sessions.revoked_at', 'revoked_ms'), 'sessions.password_change_only')
                .first();
            const account = toAccount(row);
            if (!row || !account)
                return null;
            return {
                account,
                expiresAt: new Date(Number(row.session_expires_ms)),
                revokedAt: row.revoked_ms === null ? null : new Date(Number(row.revoked_ms)),
                passwordChangeOnly: Boolean(row.password_change_only),
            };
        },
        async createSession(session, expectedPasswordHash, local, expectedIdentity) {
            return database().transaction(async (transaction) => {
                const account = await lockActiveAccount(transaction, session.userId);
                if (!account ||
                    account.user.password_hash !== expectedPasswordHash ||
                    Boolean(account.user.password_change_required) !== session.passwordChangeOnly ||
                    (expectedIdentity && !matchesLocalIdentity(account, expectedIdentity)) ||
                    (local && (!session.passwordChangeOnly || !matchesLocalIdentity(account, local)))) {
                    return false;
                }
                let expiresAt = session.expiresAt.getTime();
                if (session.passwordChangeOnly) {
                    const temporary = transaction('users').where('id', session.userId);
                    if (local?.mode === 'recovery') {
                        temporary.whereRaw(currentExpiry(transaction, 'temporary_password_expires_at', local.checkedAt, true));
                    }
                    else if (local?.mode === 'preview') {
                        temporary.whereNotNull('temporary_password_expires_at');
                    }
                    else {
                        temporary.where('temporary_password_expires_at', '>', transaction.fn.now(3));
                    }
                    const credential = await temporary.first(epochMilliseconds(transaction, 'temporary_password_expires_at', 'expires_ms'));
                    if (!credential)
                        return false;
                    if (!local)
                        expiresAt = Math.min(expiresAt, Number(credential.expires_ms));
                }
                await transaction('sessions').insert({
                    user_id: session.userId,
                    session_token_hash: session.tokenHash,
                    expires_at: transaction.raw('FROM_UNIXTIME(? / 1000)', [expiresAt]),
                    password_change_only: session.passwordChangeOnly,
                });
                return true;
            });
        },
        async revokeSession(tokenHash) {
            const db = database();
            await db('sessions')
                .where('session_token_hash', tokenHash)
                .whereNull('revoked_at')
                .update({ revoked_at: db.fn.now(3) });
        },
        async completePasswordChange(userId, sessionTokenHash, expectedPasswordHash, newPasswordHash, now, expectedEmployeeCode, recovery) {
            return database().transaction(async (transaction) => {
                const account = await lockActiveAccount(transaction, userId);
                if (!account ||
                    account.user.password_hash !== expectedPasswordHash ||
                    !account.user.password_change_required ||
                    account.employeeCode !== expectedEmployeeCode ||
                    (recovery && !matchesLocalIdentity(account, recovery))) {
                    return false;
                }
                const session = await transaction('sessions')
                    .where('session_token_hash', sessionTokenHash)
                    .where('user_id', userId)
                    .where('password_change_only', true)
                    .whereNull('revoked_at')
                    .forUpdate()
                    .first('id');
                if (!session)
                    return false;
                const currentSession = transaction('sessions')
                    .where('id', session.id)
                    .whereRaw(currentExpiry(transaction, 'expires_at', now));
                const updated = await transaction('users')
                    .where('id', userId)
                    .whereRaw(currentExpiry(transaction, 'temporary_password_expires_at', now, Boolean(recovery)))
                    .whereExists(currentSession)
                    .update(replacementPassword(newPasswordHash));
                if (updated !== 1)
                    return false;
                await revokeUserSessions(transaction, userId);
                return true;
            });
        },
        async replaceVerifiedPermanentPassword(userId, expectedPasswordHash, newPasswordHash, identity) {
            return database().transaction(async (transaction) => {
                const account = await lockActiveAccount(transaction, userId);
                if (!account || account.user.password_hash !== expectedPasswordHash || account.user.password_change_required
                    || !matchesLocalIdentity(account, identity)) {
                    return false;
                }
                const updated = await transaction('users').where('id', userId)
                    .whereNull('temporary_password_expires_at').update(replacementPassword(newPasswordHash));
                if (updated !== 1) return false;
                await revokeUserSessions(transaction, userId);
                return true;
            });
        },
        async issuePasswordReset(email, tokenHash) {
            return database().transaction(async (transaction) => {
                const candidate = await transaction('users as u')
                    .join('employees as e', 'e.id', 'u.employee_id')
                    .join('roles as r', 'r.id', 'u.role_id')
                    .where('e.work_email', email)
                    .whereIn('r.code', ROLES)
                    .first('u.id', 'u.role_id');
                if (!candidate)
                    return null;
                const account = await lockActiveAccount(transaction, candidate.id);
                if (!account || account.user.role_id !== candidate.role_id || account.email.toLowerCase() !== email)
                    return null;
                const updated = await issueResetDigest(transaction, candidate.id, tokenHash);
                return updated === 1 ? account.email : null;
            });
        },
        async cancelPasswordReset(tokenHash) {
            await database()('users')
                .where('password_reset_token_hash', tokenHash)
                .update({ password_reset_token_hash: null, password_reset_expires_at: null });
        },
        async findPasswordResetAccount(tokenHash, now) {
            const db = database();
            const row = await accountQuery(db)
                .where('users.password_reset_token_hash', tokenHash)
                .where('users.status', 'active')
                .where('employees.is_active', true)
                .whereRaw(currentExpiry(db, 'users.password_reset_expires_at', now))
                .first();
            return toAccount(row);
        },
        async consumePasswordReset(tokenHash, newPasswordHash, now, expectedUserId, expectedEmployeeCode) {
            return database().transaction(async (transaction) => {
                const account = await lockActiveAccount(transaction, expectedUserId);
                if (!account || account.employeeCode !== expectedEmployeeCode)
                    return false;
                const updated = await transaction('users')
                    .where('id', expectedUserId)
                    .where('password_reset_token_hash', tokenHash)
                    .whereRaw(currentExpiry(transaction, 'password_reset_expires_at', now))
                    .update(replacementPassword(newPasswordHash));
                if (updated !== 1)
                    return false;
                await revokeUserSessions(transaction, expectedUserId);
                return true;
            });
        },
    };
}

async function listRolePermissions(userId, role, permissions, developmentEmployeeCodeLogin = false) {
    const db = getDatabase();
    const query = db('users as u')
        .join('employees as e', 'e.id', 'u.employee_id')
        .join('roles as r', 'r.id', 'u.role_id')
        .join('role_permissions as rp', 'rp.role_id', 'r.id')
        .join('permissions as p', 'p.id', 'rp.permission_id')
        .where({ 'u.id': userId, 'u.status': 'active', 'e.is_active': true,
        'u.password_change_required': developmentEmployeeCodeLogin === true, 'r.code': role })
        .whereIn('p.code', permissions)
        .select('p.code');
    if (developmentEmployeeCodeLogin === true)
        query.whereNotNull('u.temporary_password_expires_at');
    else
        query.whereNull('u.temporary_password_expires_at');
    const granted = new Set((await query).map(({ code }) => code));
    return permissions.filter((permission) => granted.has(permission));
}

module.exports = {
  listRolePermissions,
  createAuthRepository,
  issueResetDigest,
  revokeUserSessions,
  PermanentLoginSetupError,
};
