'use strict';

// MySQL commits DDL implicitly. Create the table and its constraints together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  CREATE TABLE vendors (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    vendor_code VARCHAR(50) NULL,
    vendor_name VARCHAR(255) NOT NULL,
    vendor_category VARCHAR(100) NULL,
    website VARCHAR(255) NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    notes TEXT NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_vendors_vendor_code (vendor_code),
    UNIQUE KEY uq_vendors_normalized_name ((TRIM(vendor_name))),
    CONSTRAINT chk_vendors_name_nonblank CHECK (CHAR_LENGTH(TRIM(vendor_name)) > 0)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (await knex('vendors').first('id')) {
    throw new Error('Cannot drop vendors while records exist.');
  }

  return knex.schema.dropTable('vendors');
};
