'use strict';

// Approved 2026-12-05: separate disposal requesters from approvers. Adds the physical-assets.dispose permission row and
// grants it to Admin and IT Manager. Rows only; no table changes. Other physical-asset grants are left exactly as they
// are, so a grant an Admin removed on purpose is not restored. A fresh schema without roles is left to seed 002.
const CODE = 'physical-assets.dispose';
const DESCRIPTION = 'Request and complete physical asset disposals (approval by a configured approver)';

exports.up = async function up(knex) {
  await knex.transaction(async trx => {
    if (!await trx('roles').first('id')) return;
    await trx('permissions').insert({ code: CODE, description: DESCRIPTION }).onConflict('code').ignore();
    const permission = await trx('permissions').where('code', CODE).first('id');
    const roles = await trx('roles').whereIn('code', ['admin', 'it_manager']).select('id');
    if (roles.length) {
      await trx('role_permissions').insert(roles.map(role => ({ role_id: role.id, permission_id: permission.id })))
        .onConflict(['role_id', 'permission_id']).ignore();
    }
  });
};

exports.down = async function down(knex) {
  await knex.transaction(async trx => {
    const permission = await trx('permissions').where('code', CODE).first('id');
    if (!permission) return;
    await trx('role_permissions').where('permission_id', permission.id).del();
    await trx('permissions').where('id', permission.id).del();
  });
};
