'use strict';

const viewPermission = 'employees.view';
const managePermission = 'org.manage';

function canViewOrganization(loadPermissions) {
  return async (userId, role, _required, preview) => {
    if (role === 'it_manager' && preview) return false;
    const requested = role === 'it_manager' ? [viewPermission, managePermission] : [viewPermission];
    return (await loadPermissions(userId, role, requested, preview)).some(code => requested.includes(code));
  };
}

function canManageOrganization(loadPermissions) {
  return async (userId, role, _required, preview) => {
    if (preview) return false;
    const permission = role === 'admin' ? 'users.manage' : managePermission;
    return (await loadPermissions(userId, role, [permission], false)).includes(permission);
  };
}

async function ensureOrganizationPermission(db) {
  const code = managePermission;
  if (!await db('permissions').where({ code }).first('id')) {
    await db('permissions')
      .insert({ code, description: 'Manage organization and employee masters' }).onConflict('code').ignore();
  }
  const permission = await db('permissions').where({ code }).first('id', 'code');
  if (!permission) throw new Error('Organization permission could not be provisioned.');
  return permission;
}

module.exports = { viewPermission, managePermission, canViewOrganization, canManageOrganization, ensureOrganizationPermission };
