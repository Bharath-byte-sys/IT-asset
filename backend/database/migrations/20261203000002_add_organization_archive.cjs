'use strict';

// Organization units created only for sample data cannot be deleted: immutable
// organization history and license snapshots still reference them. Archived
// units are deactivated first and leave the normal organization lists and choices.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

const tables = ['buh_master', 'divisions', 'departments', 'cost_centers'];

exports.up = async function up(knex) {
  for (const table of tables) {
    if (await knex.schema.hasColumn(table, 'archived_at')) continue;
    await knex.raw('ALTER TABLE ?? ADD COLUMN archived_at DATETIME(3) NULL, ADD KEY ?? (archived_at)',
      [table, 'idx_' + table + '_archived_at']);
  }
};

exports.down = async function down(knex) {
  for (const table of [...tables].reverse()) {
    if (!await knex.schema.hasColumn(table, 'archived_at')) continue;
    if (await knex(table).whereNotNull('archived_at').first('id')) {
      throw new Error('Cannot remove the archive marker while archived ' + table + ' rows exist.');
    }
    await knex.raw('ALTER TABLE ?? DROP INDEX ??, DROP COLUMN archived_at', [table, 'idx_' + table + '_archived_at']);
  }
};
