'use strict';

// Employee rows that only ever existed as sample data cannot be deleted: their
// organization and allocation history is immutable. Archived rows keep that
// history and every reference, but leave the normal Employee Master.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasColumn('employees', 'archived_at')) return;
  await knex.raw(`
    ALTER TABLE employees
      ADD COLUMN archived_at DATETIME(3) NULL AFTER exit_remarks,
      ADD KEY idx_employees_archived_at (archived_at),
      ADD CONSTRAINT chk_employees_archived_exited CHECK (archived_at IS NULL OR (is_active = 0 AND exit_date IS NOT NULL))
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasColumn('employees', 'archived_at')) return;
  if (await knex('employees').whereNotNull('archived_at').first('id')) {
    throw new Error('Cannot remove the archive marker while archived employees exist.');
  }
  await knex.raw(`
    ALTER TABLE employees
      DROP CHECK chk_employees_archived_exited,
      DROP INDEX idx_employees_archived_at,
      DROP COLUMN archived_at
  `);
};
