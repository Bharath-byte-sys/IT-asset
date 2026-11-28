'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { writeAuditEvent } = require('../audit/audit.service.js');

async function lockAccessRoles(db) {
  // Account and role mutations serialize on the same ordered role rows.
  await db('roles').select('id').orderBy('id').forUpdate();
}

async function requireAccessActor(db, actorUserId, permission) {
  const actor = await db('users as u')
    .join('employees as e', 'e.id', 'u.employee_id')
    .join('roles as r', 'r.id', 'u.role_id')
    .join('role_permissions as rp', 'rp.role_id', 'r.id')
    .join('permissions as p', 'p.id', 'rp.permission_id')
    .where({
      'u.id': actorUserId, 'u.status': 'active', 'u.password_change_required': false,
      'e.is_active': true, 'r.code': 'admin', 'p.code': permission,
    })
    .whereNull('u.temporary_password_expires_at')
    .whereNull('e.exit_date')
    .first('u.id').forUpdate();
  if (!actor) throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
}

async function lockAccessWrite(db, actorUserId, permission = 'users.manage') {
  await lockAccessRoles(db);
  await requireAccessActor(db, actorUserId, permission);
}

async function lockEmployeeAccount(db, employeeId, actorUserId) {
  await lockAccessRoles(db);
  const account = await db('users as u').join('roles as r', 'r.id', 'u.role_id')
    .where('u.employee_id', employeeId).first('u.id', 'u.status', 'r.code as role').forUpdate();
  if (account) await requireAccessActor(db, actorUserId, 'users.manage');
  return account;
}

async function requireAnotherAdmin(db, account) {
  if (account.role !== 'admin' || account.status !== 'active') return;
  const another = await db('users as u').join('roles as r', 'r.id', 'u.role_id')
    .join('employees as e', 'e.id', 'u.employee_id')
    .where({ 'r.code': 'admin', 'u.status': 'active', 'u.password_change_required': false, 'e.is_active': true })
    .whereNull('u.temporary_password_expires_at').whereNull('e.exit_date')
    .whereNot('u.id', account.id).where('u.password_hash', 'like', '$argon2id$%').first('u.id').forUpdate();
  if (!another) {
    throw new AuthError(409, 'LAST_ACTIVE_ADMIN', 'Keep at least one other active IT Admin with a permanent sign-in.');
  }
}

async function revokeAccessSessions(db, userIds) {
  if (userIds.length) {
    await db('sessions').whereIn('user_id', userIds).whereNull('revoked_at')
      .update({ revoked_at: db.fn.now(3) });
  }
}

async function invalidateAccountAccess(db, id) {
  await db('users').where('id', id).update({
    password_reset_token_hash: null, password_reset_expires_at: null,
  });
  await revokeAccessSessions(db, [id]);
}

async function revokeApprovalAuthority(db, { actorUserId, userIds, reason, ipAddress }) {
  if (!userIds.length) return;
  const assigned = await db('approval_decision_makers').whereIn('user_id', userIds)
    .select('user_id', 'configured_by', 'configured_at').orderBy('user_id').forUpdate();
  for (const entry of assigned) {
    await db('approval_decision_makers').where('user_id', entry.user_id).del();
    await writeAuditEvent(db, {
      actorUserId, module: 'approvals', action: 'approval_authority_revoked', recordId: entry.user_id,
      previousValues: { userId: entry.user_id, configuredBy: entry.configured_by,
        configuredAt: entry.configured_at instanceof Date ? entry.configured_at.toISOString() : entry.configured_at },
      newValues: null, remarks: reason, ipAddress,
    });
  }
}

async function suspendEmployeeAccount(db, account, { actorUserId, employeeWasActive, reason, ipAddress }) {
  if (!account) return;
  const affectsActiveAccount = account.status === 'active' && employeeWasActive;
  if (affectsActiveAccount) {
    if (Number(actorUserId) === Number(account.id)) {
      throw new AuthError(409, 'SELF_DEACTIVATION_FORBIDDEN', 'You cannot deactivate or exit your linked employee record.');
    }
    await requireAnotherAdmin(db, account);
  }
  await invalidateAccountAccess(db, account.id);
  await revokeApprovalAuthority(db, { actorUserId, userIds: [account.id], reason, ipAddress });
  if (affectsActiveAccount) {
    await writeAuditEvent(db, { actorUserId, module: 'users', action: 'user_access_suspended', recordId: account.id,
      previousValues: { employeeActive: true }, newValues: { employeeActive: false }, remarks: reason, ipAddress });
  }
}

async function accessWriteErrors(work) {
  try {
    return await work();
  } catch (error) {
    if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error?.code)) {
      throw new AuthError(409, 'ACCESS_WRITE_CONFLICT', 'Access changed concurrently. Reload before trying again.');
    }
    if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error?.code)) {
      throw new AuthError(503, 'ACCESS_SCHEMA_UNAVAILABLE', 'User access records are unavailable.');
    }
    throw error;
  }
}

module.exports = {
  lockAccessWrite, lockEmployeeAccount, requireAnotherAdmin, revokeAccessSessions, invalidateAccountAccess,
  revokeApprovalAuthority, suspendEmployeeAccount, accessWriteErrors,
};
