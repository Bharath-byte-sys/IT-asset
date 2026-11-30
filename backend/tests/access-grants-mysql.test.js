'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const knex = require('knex');
const { readDatabaseConfig } = require('../src/config/database.js');
const { loadEnvironment } = require('../src/config/env.js');
const { ensureOrganizationPermission } = require('../src/modules/organization/organization.permissions.js');
const { canDecideApproval } = require('../src/modules/approvals/approvals.service.js');
const { createAccessGrantsService, readScopesForUsers } = require('../src/modules/user-access/access-grants.service.js');

async function migrateFixture(db) {
  const directory = path.resolve(__dirname, '../database/migrations');
  await db.migrate.latest({
    migrationSource: {
      getMigrations: () => readdirSync(directory).filter(file => file.endsWith('.cjs')).sort(),
      getMigrationName: file => file,
      getMigration: file => file === '20261118000012_drop_employee_import_staging.cjs'
        ? { up: async () => {}, down: async () => {} } : require(path.join(directory, file)),
    },
  });
}

test('isolated MySQL persists verified scopes and permission edits, revokes sessions and authority, and audits each change', {
  skip: process.env.ACCESS_GRANTS_MYSQL_TEST !== '1',
}, async () => {
  const config = readDatabaseConfig(loadEnvironment());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.connection.host));
  const { database: _main, ...connection } = config.connection;
  const schema = 'access_grants_fixture_' + randomBytes(6).toString('hex');
  const admin = knex({ ...config, connection });
  const db = knex({ ...config, connection: { ...connection, database: schema } });
  let created = false;
  try {
    await admin.raw('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci', [schema]);
    created = true;
    assert.equal((await db.raw('SELECT DATABASE() AS selected'))[0][0].selected, schema);
    await migrateFixture(db);
    const roles = {};
    for (const code of ['admin', 'it_manager', 'business_user']) {
      [roles[code]] = await db('roles').insert({ code, name: code });
    }
    const perms = {};
    for (const [code, role] of [
      ['dashboard.admin.view', 'admin'], ['users.manage', 'admin'], ['roles.manage', 'admin'], ['settings.manage', 'admin'],
      ['requests.monitor', 'admin'], ['dashboard.it_manager.view', 'it_manager'], ['licenses.view', 'it_manager'],
      ['dashboard.business_user.view', 'business_user'], ['organization.finance.view', 'business_user'],
      ['licenses.allocate', null], ['licenses.revoke', null], ['requests.decide', null],
    ]) {
      [perms[code]] = await db('permissions').insert({ code, description: code });
      if (role) await db('role_permissions').insert({ role_id: roles[role], permission_id: perms[code] });
    }
    const orgPermission = await ensureOrganizationPermission(db);
    assert.deepEqual(await ensureOrganizationPermission(db), orgPermission);
    assert.equal(await db('role_permissions').where('permission_id', orgPermission.id).first('role_id'), undefined);
    async function user(label, role, status = 'active') {
      const [employeeId] = await db('employees').insert({ employee_code: 'FIX-' + label,
        full_name: 'Access Fixture ' + label, work_email: label + '@example.invalid' });
      const [id] = await db('users').insert({ employee_id: employeeId, role_id: roles[role],
        status, password_hash: 'isolated-fixture-unused-password' });
      return { id, employeeId };
    }
    const actor = await user('admin', 'admin');
    const business = await user('business', 'business_user');
    const disabledBusiness = await user('disabled-business', 'business_user', 'disabled');
    const manager = await user('manager', 'it_manager');
    const [home] = await db('buh_master').insert({ buh_code: 'North', head_employee_id: manager.employeeId });
    const [away] = await db('buh_master').insert({ buh_code: 'South' });
    const [inactive] = await db('buh_master').insert({ buh_code: 'Retired', status: 'Inactive' });
    const [division] = await db('divisions').insert({ buh_id: home, division_name: 'Engineering' });
    const [unassignedDivision] = await db('divisions').insert({ division_name: 'Unassigned' });
    const [department] = await db('departments').insert({ division_id: division, department_name: 'Development' });
    const [inactiveDepartment] = await db('departments').insert({
      division_id: division, department_name: 'Former Department', status: 'inactive',
    });
    const service = createAccessGrantsService({ database: () => db });
    const context = { actorUserId: actor.id, ipAddress: '127.0.0.1' };

    const { buhs, divisions, departments } = await service.scopeOptions();
    assert.deepEqual(buhs.map(item => item.id).sort((a, b) => a - b), [home, away]);
    assert.equal(divisions.find(item => item.id === unassignedDivision).buhId, null);
    assert.equal(departments.find(item => item.id === department).divisionId, division);
    assert.equal(departments.some(item => item.id === inactiveDepartment), false);
    const buh = await service.assignScope(business.id, { level: 'buh', buhId: home }, context);
    const branch = await service.assignScope(business.id, { level: 'division', buhId: home, divisionId: division }, context);
    const unit = await service.assignScope(business.id, { level: 'department', buhId: home, divisionId: division,
      departmentId: department, reason: 'Service owner approval.' }, context);
    const initial = await service.assignScope(disabledBusiness.id, { level: 'division', divisionId: unassignedDivision }, context);
    assert.equal(initial.buhId, null);
    assert.deepEqual((await service.scopes(business.id)).map(item => item.level), ['buh', 'division', 'department']);
    const batch = await readScopesForUsers(db, [business.id, disabledBusiness.id, manager.id]);
    assert.deepEqual(batch.get(business.id), [buh, branch, unit]);
    assert.deepEqual(batch.get(disabledBusiness.id), [initial]);
    assert.deepEqual(batch.get(manager.id), []);
    assert.deepEqual([buh.divisionId, branch.departmentId, unit.departmentId], [null, null, department]);
    await assert.rejects(service.assignScope(business.id, { level: 'buh', buhId: home }, context),
      { code: 'SCOPE_ALREADY_ASSIGNED' });
    await assert.rejects(service.assignScope(business.id, { level: 'buh', buhId: inactive }, context),
      { code: 'INVALID_ACCESS_INPUT' });
    await assert.rejects(service.assignScope(business.id, { level: 'department', buhId: away, divisionId: division,
      departmentId: department }, context), { code: 'INVALID_ACCESS_INPUT' });
    await assert.rejects(service.assignScope(business.id, { level: 'department', buhId: home, divisionId: division,
      departmentId: inactiveDepartment }, context), { code: 'INVALID_ACCESS_INPUT' });
    await assert.rejects(service.assignScope(manager.id, { level: 'buh', buhId: home }, context),
      { code: 'SCOPE_USER_NOT_ELIGIBLE' });
    await assert.rejects(service.revokeScope(disabledBusiness.id, unit.id, {}, context), { code: 'SCOPE_NOT_FOUND' });

    async function session(userId) {
      return (await db('sessions').insert({ user_id: userId, session_token_hash: randomBytes(32),
        expires_at: db.raw('TIMESTAMPADD(HOUR, 1, UTC_TIMESTAMP(3))') }))[0];
    }
    const businessSession = await session(business.id);
    await service.revokeScope(business.id, unit.id, { reason: 'The department assignment ended.' }, context);
    assert.ok((await db('sessions').where('id', businessSession).first('revoked_at')).revoked_at);
    assert.deepEqual((await service.scopes(business.id)).map(item => item.id), [buh.id, branch.id]);

    const matrix = await service.roles();
    const adminRole = matrix.roles.find(role => role.id === roles.admin);
    const managerRole = matrix.roles.find(role => role.id === roles.it_manager);
    const businessRole = matrix.roles.find(role => role.id === roles.business_user);
    assert.deepEqual(matrix.permissions.find(permission => permission.code === 'roles.manage').requiredRoleCodes, ['admin']);
    function update(role, permissionIds, options = context) {
      return service.updatePermissions(role.id, { permissionIds, expectedRevision: role.revision, reason: 'Verified grant change.' }, options);
    }
    await assert.rejects(update(adminRole, adminRole.permissionIds.filter(id => id !== perms['users.manage'])),
      { code: 'ADMIN_PERMISSION_REQUIRED' });
    await assert.rejects(update(businessRole, [...businessRole.permissionIds, perms['settings.manage']]),
      { code: 'PERMISSION_ROLE_RESTRICTED' });
    await assert.rejects(update(businessRole, [...businessRole.permissionIds, orgPermission.id]),
      { code: 'PERMISSION_ROLE_RESTRICTED' });
    await assert.rejects(update(businessRole, [...businessRole.permissionIds, perms['requests.decide']]),
      { code: 'PERMISSION_ROLE_RESTRICTED' });
    await assert.rejects(update(managerRole, [...managerRole.permissionIds, perms['settings.manage']]),
      { code: 'PERMISSION_ROLE_RESTRICTED' });
    await assert.rejects(update(managerRole, [...managerRole.permissionIds, perms['licenses.allocate']], { actorUserId: manager.id }),
      { code: 'FORBIDDEN' });
    const attempts = await Promise.allSettled([
      update(managerRole, [...managerRole.permissionIds, perms['licenses.allocate']]),
      update(managerRole, [...managerRole.permissionIds, perms['licenses.revoke']]),
    ]);
    const applied = attempts.find(item => item.status === 'fulfilled').value;
    assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(attempts.find(item => item.status === 'rejected').reason.code, 'ROLE_GRANTS_CHANGED');
    const managerSession = await session(manager.id);
    const baselineManager = await update(applied, managerRole.permissionIds);
    assert.ok((await db('sessions').where('id', managerSession).first('revoked_at')).revoked_at);
    const delegatedManager = await update(baselineManager, [...baselineManager.permissionIds, orgPermission.id]);
    assert.ok(await db('role_permissions').where({ role_id: managerRole.id, permission_id: orgPermission.id }).first('role_id'));
    const delegatedSession = await session(manager.id);
    await update(delegatedManager, baselineManager.permissionIds);
    assert.equal(await db('role_permissions').where('permission_id', orgPermission.id).first('role_id'), undefined);
    assert.ok((await db('sessions').where('id', delegatedSession).first('revoked_at')).revoked_at);

    await db('app_settings').insert({ setting_key: 'purchase_approval', revision: 1, updated_by: actor.id,
      updated_at: db.fn.now(3), setting_value: JSON.stringify({ mode: 'always_required', thresholdAmount: null,
        currency: null, basis: 'contract_total' }) });
    await db('approval_decision_makers').insert({ user_id: actor.id, configured_by: actor.id, configured_at: db.fn.now(3) });
    assert.equal(await canDecideApproval(db, actor.id), true);
    await update(adminRole, adminRole.permissionIds.filter(id => id !== perms['requests.monitor']));
    assert.equal(await canDecideApproval(db, actor.id), false);
    assert.equal(await db('approval_decision_makers').first('user_id'), undefined);
    const events = await db('audit_logs').orderBy('id');
    assert.deepEqual(events.map(event => event.action), [
      'organization_scope_assigned', 'organization_scope_assigned', 'organization_scope_assigned',
      'organization_scope_assigned', 'organization_scope_revoked', 'permissions_granted', 'permissions_revoked',
      'permissions_granted', 'permissions_revoked', 'approval_authority_revoked', 'permissions_revoked',
    ]);
    assert.ok(events.every(event => event.actor_user_id === actor.id && event.ip_address === '127.0.0.1'));
    const asJson = value => typeof value === 'string' ? JSON.parse(value) : value;
    assert.equal(asJson(events[4].previous_values).departmentId, department);
    assert.equal(events[4].new_values, null);
    assert.equal(asJson(events[9].previous_values).userId, actor.id);
    assert.ok(!JSON.stringify(events).includes('isolated-fixture-unused-password'));
    await assert.rejects(db('audit_logs').where('id', events[0].id).del(), /immutable/i);
  } finally {
    await db.destroy();
    if (created) await admin.raw('DROP DATABASE ??', [schema]);
    await admin.destroy();
  }
});
