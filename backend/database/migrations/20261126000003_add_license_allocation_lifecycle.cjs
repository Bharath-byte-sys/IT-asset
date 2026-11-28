'use strict';

// MySQL commits DDL implicitly. Apply these fields and their checks together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  ALTER TABLE license_allocations
    ADD COLUMN notes VARCHAR(500) NULL,
    ADD COLUMN pending_deallocation BOOLEAN NOT NULL DEFAULT FALSE,
    ADD INDEX idx_license_allocations_deallocation (pending_deallocation, employee_id, license_pool_id, id),
    ADD INDEX idx_license_allocations_effective (status, effective_date, id),
    ADD INDEX idx_license_allocations_expiry (status, expiry_date, id),
    ADD CONSTRAINT chk_license_allocations_deallocation CHECK (
      pending_deallocation IN (0, 1) AND
      (pending_deallocation = FALSE OR status IN ('pending', 'allocated'))
    )
  `);
};

exports.down = async function down(knex) {
  const existing = await knex('license_allocations').where('pending_deallocation', true).orWhereNotNull('notes').first('id');
  if (existing) throw new Error('Cannot remove allocation notes or pending deallocation records.');
  await knex.raw(`
  ALTER TABLE license_allocations
    DROP CHECK chk_license_allocations_deallocation,
    DROP INDEX idx_license_allocations_deallocation, DROP INDEX idx_license_allocations_effective,
    DROP INDEX idx_license_allocations_expiry, DROP COLUMN notes, DROP COLUMN pending_deallocation
  `);
};
