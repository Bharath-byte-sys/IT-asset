'use strict';

// MySQL commits DDL implicitly. Create the table and its constraints together.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('buh_master')) {
    throw new Error('buh_master already exists. Review its schema and migration history.');
  }

  return knex.raw(`
  CREATE TABLE buh_master (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    buh_code VARCHAR(50) NOT NULL,
    head_employee_id INT UNSIGNED NULL,
    status VARCHAR(8) NOT NULL DEFAULT 'Active',
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_buh_master_code (buh_code),
    KEY idx_buh_master_head_employee_id (head_employee_id),
    CONSTRAINT chk_buh_master_code_nonblank CHECK (CHAR_LENGTH(TRIM(buh_code)) > 0),
    CONSTRAINT chk_buh_master_status CHECK (CAST(status AS BINARY) IN ('Active', 'Inactive')),
    CONSTRAINT fk_buh_master_head_employee FOREIGN KEY (head_employee_id) REFERENCES employees (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('buh_master')) return;

  const existingBuh = await knex('buh_master').first('id');
  if (existingBuh) {
    throw new Error('Cannot drop buh_master while BUH records exist.');
  }

  return knex.schema.dropTable('buh_master');
};
