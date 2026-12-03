'use strict';

// Phase 2 M4-M5: permission rows and default role grants for the physical asset APIs.
// Adds rows only; no tables change. A fresh schema without roles is left untouched: seed 002 provisions
// the same rows after it creates the roles.
const { allPermissionCodes } = require('../../src/modules/physical-assets/physical-asset.policy.js');
const { ensurePhysicalAssetPermissions } = require('../../src/modules/physical-assets/physical-asset.provision.js');

exports.up = async function up(knex) {
  await knex.transaction(async trx => {
    if (!await trx('roles').first('id')) return;
    await ensurePhysicalAssetPermissions(trx);
  });
};

exports.down = async function down(knex) {
  await knex.transaction(async trx => {
    const ids = await trx('permissions').whereIn('code', allPermissionCodes).pluck('id');
    if (ids.length) {
      await trx('role_permissions').whereIn('permission_id', ids).del();
      await trx('permissions').whereIn('id', ids).del();
    }
  });
};
