'use strict';

// MySQL commits DDL implicitly. Define the table and its constraints in one statement.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  CREATE TABLE employees (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    employee_code VARCHAR(40) NOT NULL,
    full_name VARCHAR(200) NOT NULL,
    work_email VARCHAR(254) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_employees_employee_code (employee_code),
    UNIQUE KEY uq_employees_work_email (work_email)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = function down(knex) {
  return knex.schema.dropTable('employees');
};
