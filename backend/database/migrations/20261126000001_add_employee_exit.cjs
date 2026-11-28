'use strict';

// MySQL commits DDL implicitly. Apply these fields and their checks together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  ALTER TABLE employees
    ADD COLUMN exit_date DATE NULL,
    ADD COLUMN exit_remarks VARCHAR(400) NULL,
    ADD COLUMN exited_by_user_id INT UNSIGNED NULL,
    ADD INDEX idx_employees_exit_date (exit_date, id),
    ADD INDEX idx_employees_exited_by (exited_by_user_id),
    ADD CONSTRAINT fk_employees_exited_by FOREIGN KEY (exited_by_user_id) REFERENCES users (id),
    ADD CONSTRAINT chk_employees_exit_details CHECK (
      (exit_date IS NULL AND exit_remarks IS NULL AND exited_by_user_id IS NULL) OR
      (exit_date IS NOT NULL AND is_active = FALSE AND exited_by_user_id IS NOT NULL AND
        exit_remarks IS NOT NULL AND CHAR_LENGTH(TRIM(exit_remarks)) > 0)
    )
  `);
};

exports.down = async function down(knex) {
  if (await knex('employees').whereNotNull('exit_date').first('id')) {
    throw new Error('Cannot remove employee exit details while exit records exist.');
  }
  await knex.raw(`
  ALTER TABLE employees
    DROP CHECK chk_employees_exit_details, DROP FOREIGN KEY fk_employees_exited_by,
    DROP INDEX idx_employees_exit_date, DROP INDEX idx_employees_exited_by,
    DROP COLUMN exit_date, DROP COLUMN exit_remarks, DROP COLUMN exited_by_user_id
  `);
};
