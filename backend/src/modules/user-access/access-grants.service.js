'use strict';

const { grantableByRole: physicalAssetGrants } = require('../physical-assets/physical-asset.policy.js');
const { createHash } = require('node:crypto');
const { getDatabase } = require('../../config/database.js');
const { AuthError } = require('../auth/auth.service.js');
const { ROLES } = require('../auth/auth.types.js');
const { writeAuditEvent } = require('../audit/audit.service.js');
const { getDashboardPolicy } = require('../dashboard/dashboard.validation.js');
const { lockAccessWrite, revokeAccessSessions, revokeApprovalAuthority, accessWriteErrors } = require('./access-write-guard.js');

const permissionModules = {
  'dashboard.admin.view': ['Dashboard', 'Vendor Management', 'Product Management', 'Subscription Management',
    'Cost Allocation', 'Renewal Management', 'Reports and Exports', 'Audit Logs'],
  'dashboard.it_manager.view': ['Dashboard'],
  'dashboard.business_user.view': ['Dashboard'],
  'organization.finance.view': ['Dashboard'],
  'employees.view': ['Organization Master', 'Employees'],
  'org.manage': ['Organization Master', 'Employees'],
  'licenses.view': ['License Management', 'Reports and Exports'],
  'licenses.allocate': ['License Management'],
  'licenses.revoke': ['License Management'],
  'reports.view': ['Reports and Exports'],
  'requests.monitor': ['Approval Requests'],
  'requests.submit': ['Approval Requests', 'Renewal Management'],
  'requests.decide': ['Approval Requests'],
  'roles.manage': ['User Management'],
  'settings.manage': ['Application Settings', 'Vendor Management', 'Product Management', 'Subscription Management',
    'License Management', 'Cost Allocation', 'Approval Requests', 'Renewal Management', 'Notifications'],
  'subscriptions.create': ['Subscription Management'],
  'subscriptions.update': ['Subscription Management', 'Renewal Management'],
  'subscriptions.view': ['Subscription Management', 'Vendor Management', 'Product Management', 'Cost Allocation',
    'Renewal Management', 'Reports and Exports'],
  'users.manage': ['User Management', 'Organization Master', 'Employees'],
};
const supportedGrants = Object.fromEntries(ROLES.map(code => [code, new Set(getDashboardPolicy(code).allowedPermissions)]));
supportedGrants.business_user.add('organization.finance.view');
// Phase 2 physical asset permissions are granted per role outside the Phase 1 dashboard matrix.
for (const [role, codes] of Object.entries(physicalAssetGrants)) codes.forEach(code => supportedGrants[role]?.add(code));
const protectedAdminPermissions = new Set(['dashboard.admin.view', 'users.manage', 'roles.manage', 'settings.manage', 'employees.view']);
const scopeTargets = { buh: 'buh_id', division: 'division_id', department: 'department_id' };

function badInput(message) {
  return new AuthError(400, 'INVALID_ACCESS_INPUT', message);
}

function readId(input, label) {
  if ((typeof input !== 'number' && (typeof input !== 'string' || !/^[1-9]\d*$/u.test(input))) ||
      !Number.isInteger(Number(input)) || Number(input) <= 0 || Number(input) > 4294967295) {
    throw badInput('Select a valid ' + label + '.');
  }
  return Number(input);
}

function checkFields(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.includes(key))) throw badInput('Use the supported access fields.');
}

function readReason(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || [...value.trim()].length > 255 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw badInput('Enter a reason of up to 255 characters.');
  }
  return value.trim() || null;
}

function readPermissionInput(input) {
  checkFields(input, ['permissionIds', 'expectedRevision', 'reason']);
  if (!Array.isArray(input.permissionIds) || input.permissionIds.length > 250 ||
      typeof input.expectedRevision !== 'string' || !/^[a-f0-9]{64}$/u.test(input.expectedRevision)) {
    throw badInput('Reload the role and select the permissions to save.');
  }
  const permissionIds = input.permissionIds.map(value => readId(value, 'permission'));
  if (new Set(permissionIds).size !== permissionIds.length) throw badInput('Select each permission only once.');
  return { permissionIds, expectedRevision: input.expectedRevision, reason: readReason(input.reason) };
}

function readScopeInput(input) {
  checkFields(input, ['level', 'buhId', 'divisionId', 'departmentId', 'reason']);
  const { level } = input;
  if (typeof level !== 'string' || !Object.hasOwn(scopeTargets, level)) throw badInput('Select an organization scope level.');
  const buhId = level !== 'buh' && input.buhId == null ? null : readId(input.buhId, 'BUH');
  const divisionId = level === 'buh' ? null : readId(input.divisionId, 'division');
  const departmentId = level !== 'department' ? null : readId(input.departmentId, 'department');
  if ((level === 'buh' && input.divisionId != null) || (level !== 'department' && input.departmentId != null)) {
    throw badInput('Select the organization target for the chosen scope level.');
  }
  return { level, buhId, divisionId, departmentId, reason: readReason(input.reason) };
}

function permissionView({ id, code, description }) {
  const modules = Object.hasOwn(permissionModules, code) ? permissionModules[code] : ['Other'];
  return { id, code, name: description || code, description, module: modules[0], modules,
    allowedRoleCodes: ROLES.filter(role => supportedGrants[role].has(code)),
    requiredRoleCodes: protectedAdminPermissions.has(code) ? ['admin'] : [] };
}

function roleView(role, ids) {
  const permissionIds = [...ids].sort((a, b) => a - b);
  const revision = createHash('sha256').update(JSON.stringify([role.id, permissionIds])).digest('hex');
  return { id: role.id, code: role.code, name: role.name, permissionIds, revision };
}

function buhName(db) {
  return db.raw(`CASE WHEN b.id IS NULL THEN NULL ELSE COALESCE(
    NULLIF(TRIM(b.buh_name), ''),
    CASE WHEN b.head_employee_id IS NOT NULL AND (code_owner.id IS NULL OR LOCATE(b.buh_code, head.full_name) = 0)
      THEN NULLIF(TRIM(head.full_name), '') END,
    CASE WHEN code_owner.id IS NULL THEN NULLIF(TRIM(b.buh_code), '') END,
    CONCAT('BUH ', b.id)) END AS buhName`);
}

function scopeRows(db) {
  return db('user_organization_scopes as s')
    .leftJoin('departments as d', 'd.id', 's.department_id')
    .leftJoin('divisions as v', 'v.id', db.raw('COALESCE(s.division_id, d.division_id)'))
    .leftJoin('buh_master as b', 'b.id', db.raw('COALESCE(s.buh_id, v.buh_id)'))
    .leftJoin('employees as head', 'head.id', 'b.head_employee_id')
    .leftJoin('employees as code_owner', 'code_owner.employee_code', 'b.buh_code')
    .select('s.id', 's.created_at as createdAt', 'b.id as buhId', buhName(db),
      'v.id as divisionId', 'v.division_name as divisionName',
      'd.id as departmentId', 'd.department_name as departmentName',
      db.raw("CASE WHEN s.department_id IS NOT NULL THEN 'department' WHEN s.division_id IS NOT NULL THEN 'division' ELSE 'buh' END AS level"));
}

function scopeView(row) {
  return { ...row, createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt };
}

async function readUserScopes(db, userId) {
  return (await scopeRows(db).where('s.user_id', userId).orderBy('s.id')).map(scopeView);
}

async function readScopesForUsers(db, userIds) {
  if (!userIds.length) return new Map();
  const rows = await scopeRows(db).select('s.user_id as userId').whereIn('s.user_id', userIds).orderBy('s.id');
  const result = new Map(userIds.map(id => [Number(id), []]));
  for (const { userId, ...scope } of rows) result.get(Number(userId)).push(scopeView(scope));
  return result;
}

async function organizationOptions(db) {
  const activeParent = query => query.where(group => group.whereNull('v.buh_id').orWhere('b.status', 'Active'));
  const [buhs, divisions, departments] = await Promise.all([
    db('buh_master as b').leftJoin('employees as head', 'head.id', 'b.head_employee_id')
      .leftJoin('employees as code_owner', 'code_owner.employee_code', 'b.buh_code')
      .where('b.status', 'Active').select('b.id', buhName(db))
      .orderBy('buhName').orderBy('b.id'),
    activeParent(db('divisions as v').leftJoin('buh_master as b', 'b.id', 'v.buh_id'))
      .select('v.id', 'v.division_name as name', 'v.buh_id as buhId').orderBy('name').orderBy('v.id'),
    activeParent(db('departments as d').join('divisions as v', 'v.id', 'd.division_id')
      .leftJoin('buh_master as b', 'b.id', 'v.buh_id'))
      .where('d.status', 'active').select('d.id', 'd.department_name as name', 'd.division_id as divisionId')
      .orderBy('name').orderBy('d.id'),
  ]);
  return { buhs: buhs.map(({ buhName, ...rest }) => ({ ...rest, name: buhName })), divisions, departments };
}

async function validateScopeTarget(db, { buhId, divisionId, departmentId }) {
  const badHierarchy = () => badInput('Select an active target in the saved organization hierarchy.');
  if (divisionId !== null) {
    const division = await db('divisions').where('id', divisionId).first('buh_id').forShare();
    if (!division || division.buh_id !== buhId) throw badHierarchy();
  }
  if (departmentId !== null) {
    const department = await db('departments').where({ id: departmentId, status: 'active' }).first('division_id').forShare();
    if (!department || department.division_id !== divisionId) throw badHierarchy();
  }
  if (buhId === null) return;
  const buh = await db('buh_master').where({ id: buhId, status: 'Active' }).first('id').forShare();
  if (!buh) throw badHierarchy();
}

// Call within the same transaction and after lockAccessWrite so an account
// creation or role change and its initial organization grant commit together.
async function assignScopeInTransaction(db, { actorUserId, userId, scope, reason, ipAddress }) {
  const target = readScopeInput(scope);
  const user = await db('users as u').join('roles as r', 'r.id', 'u.role_id')
    .join('employees as e', 'e.id', 'u.employee_id').where('u.id', userId)
    .first('r.code as role', 'e.is_active as employeeActive', 'e.exit_date as exitedAt').forUpdate();
  if (!user) throw new AuthError(404, 'USER_NOT_FOUND', 'The user could not be found.');
  if (user.role !== 'business_user' || !user.employeeActive || user.exitedAt !== null) {
    throw new AuthError(409, 'SCOPE_USER_NOT_ELIGIBLE', 'Choose a Business User linked to an active employee.');
  }
  await validateScopeTarget(db, target);
  const { level, buhId, divisionId, departmentId } = target;
  const targetId = { buh: buhId, division: divisionId, department: departmentId }[level];
  const record = { user_id: userId, [scopeTargets[level]]: targetId };
  if (await db('user_organization_scopes').where(record).first('id')) {
    throw new AuthError(409, 'SCOPE_ALREADY_ASSIGNED', 'This organization scope is already assigned.');
  }
  const [scopeId] = await db('user_organization_scopes').insert(record);
  const item = scopeView(await scopeRows(db).where('s.id', scopeId).first());
  await writeAuditEvent(db, { actorUserId, module: 'users', action: 'organization_scope_assigned', recordId: userId,
    newValues: item, remarks: target.reason ?? readReason(reason), ipAddress });
  return item;
}

function createAccessGrantsService({ database = getDatabase } = {}) {
  const read = work => accessWriteErrors(() => database().transaction(work, { readOnly: true }));
  const write = work => accessWriteErrors(() => database().transaction(work, { isolationLevel: 'read committed' }));
  const roleMissing = () => new AuthError(404, 'ROLE_NOT_FOUND', 'The role could not be found.');
  const userMissing = () => new AuthError(404, 'USER_NOT_FOUND', 'The user could not be found.');

  return {
    roles() {
      return read(async db => {
        const [roles, permissions, grants] = await Promise.all([
          db('roles').select('id', 'code', 'name').orderBy('id'),
          db('permissions').select('id', 'code', 'description').orderBy('code'),
          db('role_permissions').select('role_id', 'permission_id'),
        ]);
        return {
          roles: roles.map(role => roleView(role, grants.filter(grant => grant.role_id === role.id)
            .map(grant => grant.permission_id))),
          permissions: permissions.map(permissionView),
        };
      });
    },
    updatePermissions(id, input, { actorUserId, ipAddress }) {
      const roleId = readId(id, 'role');
      const { permissionIds, expectedRevision, reason } = readPermissionInput(input);
      return write(async db => {
        await lockAccessWrite(db, actorUserId, 'roles.manage');
        const role = await db('roles').where('id', roleId).first('id', 'code', 'name');
        if (!role || !Object.hasOwn(supportedGrants, role.code)) throw roleMissing();
        const grants = await db('role_permissions').where('role_id', roleId).pluck('permission_id');
        const previous = roleView(role, grants);
        if (previous.revision !== expectedRevision) {
          throw new AuthError(409, 'ROLE_GRANTS_CHANGED', 'Role permissions changed. Reload before saving.');
        }
        const changed = [...new Set([...permissionIds, ...grants])]
          .filter(permissionId => permissionIds.includes(permissionId) !== grants.includes(permissionId));
        if (!changed.length) return previous;
        const catalog = await db('permissions').whereIn('id', changed).select('id', 'code');
        if (catalog.length !== changed.length) throw badInput('Select existing permissions.');
        const added = catalog.filter(({ id: key }) => permissionIds.includes(key));
        const removed = catalog.filter(({ id: key }) => !permissionIds.includes(key));
        if (added.some(({ code }) => !supportedGrants[role.code].has(code))) {
          throw new AuthError(409, 'PERMISSION_ROLE_RESTRICTED', 'One or more permissions cannot be changed for this role.');
        }
        if (role.code === 'admin' && removed.some(({ code }) => protectedAdminPermissions.has(code))) {
          throw new AuthError(409, 'ADMIN_PERMISSION_REQUIRED', 'Essential IT Admin permissions must stay enabled.');
        }
        if (added.length) await db('role_permissions').insert(added.map(({ id: key }) => ({ role_id: roleId, permission_id: key })));
        if (removed.length) {
          await db('role_permissions').where('role_id', roleId).whereIn('permission_id', removed.map(({ id: key }) => key)).del();
          const userIds = await db('users').where('role_id', roleId).pluck('id');
          await revokeAccessSessions(db, userIds);
          if (role.code === 'admin' && removed.some(({ code }) => code === 'requests.monitor')) {
            await revokeApprovalAuthority(db, { actorUserId, userIds, reason: reason ?? 'The role lost its approval monitoring grant.', ipAddress });
          }
        }
        const item = roleView(role, permissionIds);
        const snapshots = { previousValues: { permissionIds: previous.permissionIds }, newValues: { permissionIds: item.permissionIds } };
        if (added.length) await writeAuditEvent(db, {
          actorUserId, module: 'roles', action: 'permissions_granted', recordId: roleId,
          ...snapshots, newValues: { ...snapshots.newValues, grantedCodes: added.map(({ code }) => code).sort() },
          remarks: reason, ipAddress,
        });
        if (removed.length) await writeAuditEvent(db, {
          actorUserId, module: 'roles', action: 'permissions_revoked', recordId: roleId,
          ...snapshots, previousValues: { ...snapshots.previousValues, revokedCodes: removed.map(({ code }) => code).sort() },
          remarks: reason, ipAddress,
        });
        return item;
      });
    },
    scopeOptions() {
      return read(organizationOptions);
    },
    scopes(id) {
      const userId = readId(id, 'user');
      return read(async db => {
        if (!await db('users').where('id', userId).first('id')) throw userMissing();
        return readUserScopes(db, userId);
      });
    },
    assignScope(id, input, { actorUserId, ipAddress }) {
      const userId = readId(id, 'user');
      return write(async db => {
        await lockAccessWrite(db, actorUserId);
        return assignScopeInTransaction(db, { actorUserId, userId, scope: input, ipAddress });
      });
    },
    revokeScope(id, scopeIdInput, input, { actorUserId, ipAddress }) {
      const userId = readId(id, 'user');
      const scopeId = readId(scopeIdInput, 'scope');
      const body = input ?? {};
      checkFields(body, ['reason']);
      const reason = readReason(body.reason);
      return write(async db => {
        await lockAccessWrite(db, actorUserId);
        if (!await db('users').where('id', userId).first('id').forUpdate()) throw userMissing();
        const criteria = { id: scopeId, user_id: userId };
        const existing = await db('user_organization_scopes').where(criteria).first('id').forUpdate();
        if (!existing) throw new AuthError(404, 'SCOPE_NOT_FOUND', 'The organization scope could not be found.');
        const item = scopeView(await scopeRows(db).where('s.id', scopeId).first());
        await db('user_organization_scopes').where(criteria).del();
        await revokeAccessSessions(db, [userId]);
        await writeAuditEvent(db, { actorUserId, module: 'users', action: 'organization_scope_revoked', recordId: userId,
          previousValues: item, remarks: reason, ipAddress });
        return scopeId;
      });
    },
  };
}

module.exports = { createAccessGrantsService, readUserScopes, readScopesForUsers, readScopeInput, assignScopeInTransaction };
