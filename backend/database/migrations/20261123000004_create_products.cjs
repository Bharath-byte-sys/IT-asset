'use strict';

// MySQL commits DDL implicitly. Create the table and its constraints together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  CREATE TABLE products (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    vendor_id INT UNSIGNED NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    product_name VARCHAR(255) NOT NULL,
    description TEXT NULL,
    product_website VARCHAR(255) NULL,
    default_billing_type VARCHAR(30) NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_products_vendor_normalized_name (vendor_id, (TRIM(product_name))),
    UNIQUE KEY uq_products_vendor_id (vendor_id, id),
    KEY idx_products_category_id (category_id),
    CONSTRAINT chk_products_name_nonblank CHECK (CHAR_LENGTH(TRIM(product_name)) > 0),
    CONSTRAINT fk_products_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_products_category FOREIGN KEY (category_id) REFERENCES product_categories (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (await knex('products').first('id')) {
    throw new Error('Cannot drop products while records exist.');
  }

  return knex.schema.dropTable('products');
};
