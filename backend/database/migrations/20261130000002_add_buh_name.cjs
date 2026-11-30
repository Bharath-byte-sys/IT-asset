'use strict';

// PRD §3 and §5.11: BUHs are configurable and appear by name on dashboards and reports.
// A BUH previously had only a code, which is hidden when it doubles as an employee sign-in code,
// so screens fell back to "BUH <id>". Add an optional display name that is unique once entered.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasColumn('buh_master', 'buh_name')) return;
  await knex.raw(`
    ALTER TABLE buh_master
      ADD COLUMN buh_name VARCHAR(150) NULL AFTER buh_code,
      ADD UNIQUE KEY uq_buh_master_normalized_name ((NULLIF(TRIM(buh_name), ''))),
      ADD CONSTRAINT chk_buh_master_name_nonblank CHECK (buh_name IS NULL OR CHAR_LENGTH(TRIM(buh_name)) > 0)
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasColumn('buh_master', 'buh_name')) return;
  if (await knex('buh_master').whereNotNull('buh_name').first('id')) {
    throw new Error('Cannot remove BUH names while named BUHs exist.');
  }
  await knex.raw(`
    ALTER TABLE buh_master
      DROP CHECK chk_buh_master_name_nonblank,
      DROP INDEX uq_buh_master_normalized_name,
      DROP COLUMN buh_name
  `);
};
