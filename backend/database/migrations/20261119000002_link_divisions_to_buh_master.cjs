'use strict';

// MySQL commits DDL implicitly. Apply the column, index, and foreign key together.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (!await knex.schema.hasTable('buh_master')) {
    throw new Error('Apply the BUH Master migration before linking divisions.');
  }
  if (await knex.schema.hasColumn('divisions', 'buh_id')) {
    throw new Error('divisions.buh_id already exists. Review its schema and migration history.');
  }

  return knex.raw(`
  ALTER TABLE divisions
    ADD COLUMN buh_id INT UNSIGNED NULL,
    ADD KEY idx_divisions_buh_id (buh_id),
    ADD CONSTRAINT fk_divisions_buh FOREIGN KEY (buh_id) REFERENCES buh_master (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasColumn('divisions', 'buh_id')) return;

  const linkedDivision = await knex('divisions').whereNotNull('buh_id').first('id');
  if (linkedDivision) {
    throw new Error('Cannot remove divisions.buh_id while BUH assignments exist.');
  }

  return knex.raw(`
  ALTER TABLE divisions
    DROP FOREIGN KEY fk_divisions_buh,
    DROP INDEX idx_divisions_buh_id,
    DROP COLUMN buh_id
  `);
};
