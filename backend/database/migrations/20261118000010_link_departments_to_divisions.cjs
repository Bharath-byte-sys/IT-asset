'use strict';

// MySQL commits DDL implicitly. Apply the column and its constraints together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  ALTER TABLE departments
    ADD COLUMN division_id INT UNSIGNED NULL,
    ADD UNIQUE KEY uq_departments_division_name (division_id, department_name),
    ADD CONSTRAINT fk_departments_division FOREIGN KEY (division_id) REFERENCES divisions (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT
  `);
};

exports.down = async function down(knex) {
  const linkedDepartment = await knex('departments').whereNotNull('division_id').first('id');
  if (linkedDepartment) {
    throw new Error('Cannot remove departments.division_id while department division assignments exist.');
  }

  await knex.raw(`
  ALTER TABLE departments
    DROP FOREIGN KEY fk_departments_division,
    DROP INDEX uq_departments_division_name,
    DROP COLUMN division_id
  `);
};
