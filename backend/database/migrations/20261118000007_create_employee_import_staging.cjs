'use strict';

// MySQL commits DDL implicitly. Define the table and its constraints in one statement.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  CREATE TABLE employee_import_staging (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    source_file_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    source_filename VARCHAR(255) NOT NULL,
    excel_row_number INT UNSIGNED NOT NULL,
    employee_code VARCHAR(40) NOT NULL,
    full_name VARCHAR(200) NOT NULL,
    work_email VARCHAR(254) NOT NULL,
    division_raw LONGTEXT NULL,
    department_raw LONGTEXT NULL,
    imported_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_employee_import_staging_source_row (source_file_hash, excel_row_number)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = function down(knex) {
  return knex.schema.dropTable('employee_import_staging');
};
