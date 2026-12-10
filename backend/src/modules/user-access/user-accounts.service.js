'use strict';

const { getDatabase } = require('../../config/database.js');
const { AuthError, newAuthToken, hashAuthToken } = require('../auth/auth.service.js');
const { createAuthRepository, issueResetDigest } = require('../auth/auth.repository.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { createOrganizationRepository } = require('../organization/organization.repository.js');
const { editEmployeeRecord } = require('../organization/organization.service.js');
const { readEmployeeEdit } = require('../organization/organization.validation.js');
const {
  lockAccessWrite, requireAnotherAdmin, invalidateAccountAccess, revokeApprovalAuthority, accessWriteErrors,
} = require('./access-write-guard.js');
const { readScopeInput, assignScopeInTransaction } = require('./access-grants.service.js');
const { readAccount, listAccounts, availableEmployees, roleOptions } = require('./user-accounts.repository.js');
const { statuses, positiveId, readList, readLookup, readCreate, readEdit, readStatus, readReset } = require('./user-accounts.validation.js');

const unsetPassword = '!password-not-set';
const isolation = { isolationLevel: 'read committed' };

function conflict(code, message) {
  return new AuthError(409, code, message);
}

function notFound() {
  return new AuthError(404, 'USER_ACCOUNT_NOT_FOUND', 'The user account could not be found.');
}

async function requireRole(db, code) {
  const role = await db('roles').where('code', code).first('id');
  if (!role) throw new AuthError(400, 'INVALID_USER_ROLE', 'Select an existing application role.');
  return role;
}

async function lockAccount(db, id) {
  const user = await db('users').where('id', id).first('employee_id').forUpdate();
  if (!user) throw notFound();
  await db('employees').where('id', user.employee_id).first('id').forUpdate();
  const account = await readAccount(db, id);
  if (!account) throw notFound();
  return account;
}

function checkRevision(account, revision) {
  if (account.revision !== revision) throw conflict('USER_ACCOUNT_CHANGED', 'The user has changed. Reload before saving.');
}

function auditUser(db, actor, accountId, action, previousValues, newValues) {
  return writeAuditEvent(db, { actorUserId: actor.id, module: 'users', action, recordId: accountId,
    previousValues, newValues, remarks: actor.reason, ipAddress: actor.ipAddress });
}

async function configureAccess(db, actor, account) {
  if (account.role === 'admin') await lockAccessWrite(db, actor.id, 'roles.manage');
}

function requireActiveEmployee(account) {
  if (!account.employeeActive) throw conflict('EMPLOYEE_NOT_ELIGIBLE', 'Choose an account linked to an active employee.');
}

async function prepareRecovery(db, actor, item, setup = false) {
  const token = newAuthToken();
  const digest = hashAuthToken(token);
  if (await issueResetDigest(db, item.id, digest) !== 1) {
    throw conflict('PASSWORD_RESET_PENDING', 'An unexpired password reset already exists. Ask the account holder to use that link.');
  }
  await auditUser(db, actor, item.id, 'password_reset_initiated', null, { purpose: setup ? 'account_setup' : 'authorized_reset' });
  return { email: item.email, token, digest };
}

function createUserAccountService({ database = getDatabase, deliverPasswordReset } = {}) {
  const passwordReset = { configured: typeof deliverPasswordReset === 'function' };
  const read = work => accessWriteErrors(() => database().transaction(work, { readOnly: true }));
  const write = (id, reason, ipAddress, work) => accessWriteErrors(() => database().transaction(async db => {
    const actor = { id: positiveId(id, 'administrator ID'), reason, ipAddress };
    await lockAccessWrite(db, actor.id);
    return work(db, actor);
  }, isolation));

  async function deliver(recovery) {
    try {
      await deliverPasswordReset({ email: recovery.email, token: recovery.token });
      return true;
    } catch {
      await createAuthRepository(database).cancelPasswordReset(recovery.digest);
      return false;
    }
  }

  async function prepareSetup(db, actor, item) {
    if (item.status !== 'active') return { item, setupDelivery: 'inactive' };
    if (!item.credentialSetupPending) return { item, setupDelivery: null };
    if (!passwordReset.configured) return { item, setupDelivery: 'not_configured' };
    return { item, recovery: await prepareRecovery(db, actor, item, true) };
  }

  async function deliverSetup({ recovery, ...result }) {
    return recovery ? { ...result, setupDelivery: await deliver(recovery) ? 'sent' : 'failed' } : result;
  }

  return {
    list(query) {
      const filters = readList(query);
      return read(async db => ({ ...await listAccounts(db, filters),
        filterOptions: { statuses, roles: await roleOptions(db) }, passwordReset }));
    },

    get(value) {
      const id = positiveId(value, 'user ID');
      return read(async db => {
        const item = await readAccount(db, id);
        if (!item) throw notFound();
        return { item, passwordReset };
      });
    },

    lookups(query) {
      const { q, page } = readLookup(query);
      return read(async db => {
        const employees = await availableEmployees(db, q, page);
        return { employees: employees.items, pagination: { page, hasNext: employees.hasNext },
          roles: await roleOptions(db), passwordReset };
      });
    },

    async create(actorId, body, { ipAddress } = {}) {
      const input = readCreate(body);
      if (input.initialScope) readScopeInput(input.initialScope);
      const result = await write(actorId, input.reason, ipAddress, async (db, actor) => {
        await configureAccess(db, actor, input);
        const role = await requireRole(db, input.role);
        const employee = await db('employees').where({ id: input.employeeId, is_active: true })
          .whereNull('exit_date').first('id', 'work_email').forUpdate();
        if (!employee) throw conflict('EMPLOYEE_NOT_ELIGIBLE', 'Select an existing active employee.');
        readEmployeeEdit({ workEmail: employee.work_email });
        let id;
        try {
          [id] = await db('users').insert({
            employee_id: input.employeeId, role_id: role.id, status: input.status,
            password_hash: unsetPassword, password_change_required: true,
          });
        } catch (error) {
          if (error?.code === 'ER_DUP_ENTRY') {
            throw conflict('USER_ACCOUNT_EXISTS', 'An account already exists for this employee and official email.');
          }
          throw error;
        }
        await auditUser(db, actor, id, 'user_created', null,
          { employeeId: input.employeeId, role: input.role, status: input.status });
        await auditUser(db, actor, id, 'user_role_assigned', null, { role: input.role });
        if (input.initialScope) await assignScopeInTransaction(db, { actorUserId: actor.id, userId: id,
          scope: input.initialScope, reason: actor.reason, ipAddress });
        return prepareSetup(db, actor, await readAccount(db, id));
      });
      return deliverSetup(result);
    },

    edit(actorId, value, body, { ipAddress } = {}) {
      const id = positiveId(value, 'user ID');
      const input = readEdit(body);
      if (input.initialScope) readScopeInput(input.initialScope);
      return write(actorId, input.reason, ipAddress, async (db, actor) => {
        const current = await lockAccount(db, id);
        checkRevision(current, input.expectedRevision);
        await configureAccess(db, actor, current);
        if (input.role !== undefined && input.role !== current.role) {
          await configureAccess(db, actor, input);
          await requireAnotherAdmin(db, current);
          if (current.role === 'business_user' && current.scopes.length) {
            throw conflict('USER_SCOPES_MUST_BE_REVOKED', 'Revoke the existing organization scopes before changing this role.');
          }
          if (input.role === 'business_user' && !input.initialScope) {
            throw conflict('USER_SCOPE_REQUIRED', 'Select an initial organization scope for this Business User.');
          }
          const role = await requireRole(db, input.role);
          await db('users').where('id', id).update({ role_id: role.id });
          await invalidateAccountAccess(db, id);
          if (current.role === 'admin') {
            await revokeApprovalAuthority(db, { actorUserId: actor.id, userIds: [id], reason: actor.reason, ipAddress });
          }
          await auditUser(db, actor, id, 'user_role_changed', { role: current.role }, { role: input.role });
          if (input.initialScope) await assignScopeInTransaction(db, { actorUserId: actor.id, userId: id,
            scope: input.initialScope, reason: actor.reason, ipAddress });
        } else if (input.initialScope) {
          throw conflict('USER_ROLE_UNCHANGED', 'Use Organization Scopes to change grants for an existing Business User.');
        }
        if (Object.keys(input.profile).length) {
          const employees = createOrganizationRepository().withConnection(db);
          await editEmployeeRecord(employees, current.employeeId, input.profile, actor.id, { userId: id, ipAddress, reason: actor.reason });
        }
        return { item: await readAccount(db, id) };
      });
    },

    async setStatus(actorId, value, body, { ipAddress } = {}) {
      const id = positiveId(value, 'user ID');
      const input = readStatus(body);
      const result = await write(actorId, input.reason, ipAddress, async (db, actor) => {
        const current = await lockAccount(db, id);
        checkRevision(current, input.expectedRevision);
        await configureAccess(db, actor, current);
        if (input.status === current.status) return { item: current, setupDelivery: null };
        const activating = input.status === 'active';
        if (activating) {
          requireActiveEmployee(current);
          if (current.role === 'business_user' && !current.scopes.length) {
            throw conflict('USER_SCOPE_REQUIRED', 'Assign at least one organization scope before activating a Business User.');
          }
        } else {
          if (actor.id === id) throw conflict('SELF_DEACTIVATION_FORBIDDEN', 'You cannot deactivate your own account.');
          await requireAnotherAdmin(db, current);
        }
        await db('users').where('id', id).update({ status: input.status });
        await invalidateAccountAccess(db, id);
        if (!activating) {
          await revokeApprovalAuthority(db, { actorUserId: actor.id, userIds: [id], reason: actor.reason, ipAddress });
        }
        await auditUser(db, actor, id, activating ? 'user_activated' : 'user_deactivated',
          { status: current.status }, { status: input.status });
        return activating ? prepareSetup(db, actor, await readAccount(db, id)) : { item: await readAccount(db, id), setupDelivery: null };
      });
      return deliverSetup(result);
    },

    async reset(actorId, value, body, { ipAddress } = {}) {
      const id = positiveId(value, 'user ID');
      const reason = readReset(body);
      const recovery = await write(actorId, reason, ipAddress, async (db, actor) => {
        const account = await lockAccount(db, id);
        await configureAccess(db, actor, account);
        requireActiveEmployee(account);
        if (account.status !== 'active') throw conflict('USER_ACCOUNT_INACTIVE', 'Activate this account before sending a reset link.');
        if (!passwordReset.configured) {
          throw new AuthError(503, 'PASSWORD_RESET_DELIVERY_UNCONFIGURED', 'Password reset email delivery is unconfigured.');
        }
        return prepareRecovery(db, actor, account);
      });
      if (!await deliver(recovery)) {
        throw new AuthError(503, 'PASSWORD_RESET_DELIVERY_FAILED', 'The reset email could not be delivered. Try again later.');
      }
      return { status: 'initiated', delivery: 'email' };
    },
  };
}

module.exports = { createUserAccountService };
