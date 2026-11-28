'use strict';

const ROLES = [
  { code: 'admin', name: 'IT Admin' },
  { code: 'it_manager', name: 'IT Manager' },
  { code: 'business_user', name: 'Business User' },
];

exports.seed = async function seed(knex) {
  await knex.transaction(async (transaction) => {
    const [[identity]] = await transaction.raw('SELECT DATABASE() AS database_name');
    if (identity.database_name !== 'it_asset_management') {
      throw new Error('The application role seed requires the it_asset_management database.');
    }

    const codes = ROLES.map(({ code }) => code);
    const existing = await transaction('roles').select('code', 'name')
      .whereIn('code', codes).orderBy('code').forUpdate();

    // A matching MySQL collation can return a differently spelled code.
    // Leave any existing row intact and surface a conflict before inserting.
    for (const row of existing) {
      if (!ROLES.some((role) => role.code === row.code && role.name === row.name)) {
        throw new Error('An existing application role conflicts with the requested code or name.');
      }
    }
    const existingCodes = new Set(existing.map(({ code }) => code));
    const missing = ROLES.filter(({ code }) => !existingCodes.has(code));
    if (missing.length) await transaction('roles').insert(missing);

    const verified = await transaction('roles').select('code', 'name').whereIn('code', codes);
    if (verified.length !== ROLES.length || !ROLES.every((role) =>
      verified.some((row) => row.code === role.code && row.name === role.name),
    )) {
      throw new Error('Application roles did not match the requested code and name pairs.');
    }
  }, { isolationLevel: 'repeatable read' });
};
