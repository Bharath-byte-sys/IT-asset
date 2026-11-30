'use strict';

const dashboardPolicy = require('../../src/modules/dashboard/dashboard.permissions.json');
const { ensureOrganizationPermission } = require('../../src/modules/organization/organization.permissions.js');
const { permissions: organizationAccessPermissions } = require('../../src/modules/organization-access/organization-access.policy.js');

const permissionsByRole = new Map(Object.entries(dashboardPolicy).map(([role, { permission, capabilities }]) =>
  [role, new Set([permission, ...capabilities])]));
const permissionCodes = new Set([...permissionsByRole.values()].flatMap((codes) => [...codes]));
const expectedGrantCount = [...permissionsByRole.values()].reduce((count, codes) => count + codes.size, 0);

exports.seed = async function seed(knex) {
  await knex.transaction(async (transaction) => {
    const [[identity]] = await transaction.raw('SELECT DATABASE() AS database_name');
    if (identity.database_name !== 'it_asset_management') {
      throw new Error('The dashboard permission seed requires the it_asset_management database.');
    }

    // Lock the existing roles in a consistent order so concurrent seed runs serialize.
    const roles = await transaction('roles').select('id', 'code')
      .whereIn('code', [...permissionsByRole.keys()]).orderBy('code').forUpdate();
    if (roles.length !== permissionsByRole.size || roles.some(({ code }) => !permissionsByRole.has(code))) {
      throw new Error('The application role codes must match before dashboard permissions can be seeded.');
    }

    const roleCodesById = new Map(roles.map(({ id, code }) => [id, code]));
    const missingCodesByRoleId = new Map(roles.map(({ id, code }) => [id, new Set(permissionsByRole.get(code))]));
    const readGrants = () => transaction('role_permissions as rp')
      .join('permissions as p', 'p.id', 'rp.permission_id')
      .whereIn('rp.role_id', [...roleCodesById.keys()]).select('rp.role_id', 'p.code')
      .orderBy('rp.role_id').orderBy('rp.permission_id').forUpdate();
    // Separately assigned permissions are not part of the baseline grant count.
    const readDashboardGrants = async () => (await readGrants()).filter(({ role_id, code }) => {
      const role = roleCodesById.get(role_id);
      return !(role === 'business_user' && code === organizationAccessPermissions.viewFinance)
        && !dashboardPolicy[role].optionalCapabilities?.includes(code);
    });
    for (const { role_id, code } of await readDashboardGrants()) {
      if (!missingCodesByRoleId.get(role_id).delete(code)) {
        throw new Error('An application role already has a grant outside the requested permission matrix.');
      }
    }

    const readPermissions = () => transaction('permissions').select('id', 'code')
      .whereIn('code', [...permissionCodes]).orderBy('code').forUpdate();
    const existing = await readPermissions();
    if (existing.some(({ code }) => !permissionCodes.has(code))) {
      throw new Error('An existing permission conflicts with a requested permission code.');
    }

    const existingCodes = new Set(existing.map(({ code }) => code));
    const missingPermissions = [...permissionCodes].filter((code) => !existingCodes.has(code));
    if (missingPermissions.length) {
      await transaction('permissions').insert(missingPermissions.map((code) => ({ code })));
    }
    const savedPermissions = await readPermissions();
    const permissionIdsByCode = new Map(savedPermissions.map(({ id, code }) => [code, id]));
    if ([...permissionCodes].some((code) => !permissionIdsByCode.has(code))) {
      throw new Error('The requested permission records could not be verified.');
    }

    const missingGrants = [...missingCodesByRoleId].flatMap(([role_id, codes]) =>
      [...codes].map((code) => ({ role_id, permission_id: permissionIdsByCode.get(code) })));
    if (missingGrants.length) await transaction('role_permissions').insert(missingGrants);
    await ensureOrganizationPermission(transaction);

    const savedGrants = await readDashboardGrants();
    if (savedGrants.length !== expectedGrantCount || savedGrants.some(({ role_id, code }) =>
      !permissionsByRole.get(roleCodesById.get(role_id)).has(code))) {
      throw new Error('The saved grants do not match the requested permission matrix.');
    }
  }, { isolationLevel: 'repeatable read' });
};
