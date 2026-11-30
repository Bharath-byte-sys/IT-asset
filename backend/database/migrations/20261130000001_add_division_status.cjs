'use strict';

// PRD §5.9: organizational records are deactivated instead of deleted when history references them.
// Departments and Cost Centers already carry a status. Give Divisions the same active/inactive lifecycle.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasColumn('divisions', 'status')) return;
  await knex.raw("ALTER TABLE divisions ADD COLUMN status ENUM('active', 'inactive') NOT NULL DEFAULT 'active'");
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasColumn('divisions', 'status')) return;
  if (await knex('divisions').where('status', 'inactive').first('id')) {
    throw new Error('Cannot remove division status while inactive divisions exist.');
  }
  await knex.raw('ALTER TABLE divisions DROP COLUMN status');
};
