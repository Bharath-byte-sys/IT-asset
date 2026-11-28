'use strict';

// MySQL commits DDL implicitly. Create the table and its constraints together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  CREATE TABLE product_categories (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    category_name VARCHAR(150) NOT NULL,
    description TEXT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_product_categories_category_name (category_name),
    CONSTRAINT chk_product_categories_name_nonblank CHECK (CHAR_LENGTH(TRIM(category_name)) > 0)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (await knex('product_categories').first('id')) {
    throw new Error('Cannot drop product_categories while records exist.');
  }

  return knex.schema.dropTable('product_categories');
};
