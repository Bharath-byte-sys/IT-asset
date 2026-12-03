'use strict';

const { permissions, descriptions, defaultGrants, allPermissionCodes } = require('./physical-asset.policy.js');

// Idempotent: inserts the Phase 2 permission rows and the default role grants that are missing.
async function ensurePhysicalAssetPermissions(trx) {
  for (const code of Object.values(permissions)) {
    await trx('permissions').insert({ code, description: descriptions[code] }).onConflict('code').ignore();
  }
  const rows = await trx('permissions').whereIn('code', allPermissionCodes).select('id', 'code');
  const ids = new Map(rows.map(row => [row.code, row.id]));
  const roles = await trx('roles').whereIn('code', Object.keys(defaultGrants)).select('id', 'code');
  for (const role of roles) {
    const grants = defaultGrants[role.code].map(code => ({ role_id: role.id, permission_id: ids.get(code) }));
    if (grants.length) await trx('role_permissions').insert(grants).onConflict(['role_id', 'permission_id']).ignore();
  }
}

module.exports = { ensurePhysicalAssetPermissions };
