'use strict';

// MySQL commits DDL implicitly. Apply the column and its constraints together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  ALTER TABLE employees
    ADD COLUMN department_id INT UNSIGNED NULL,
    ADD KEY idx_employees_department_id (department_id),
    ADD CONSTRAINT fk_employees_department FOREIGN KEY (department_id) REFERENCES departments (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT
  `);
};

exports.down = async function down(knex) {
  const linkedEmployee = await knex('employees').whereNotNull('department_id').first('id');
  if (linkedEmployee) {
    throw new Error('Cannot remove employees.department_id while employee department assignments exist.');
  }

  await knex.raw(`
  ALTER TABLE employees
    DROP FOREIGN KEY fk_employees_department,
    DROP INDEX idx_employees_department_id,
    DROP COLUMN department_id
  `);
};
