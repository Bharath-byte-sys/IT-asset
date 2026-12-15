'use strict';

// Preserve the category foreign key and index while allowing products to have no category.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw('ALTER TABLE products MODIFY COLUMN category_id INT UNSIGNED NULL');
};

exports.down = async function down(knex) {
  if (await knex('products').whereNull('category_id').first('id')) {
    throw new Error('Assign a category to each uncategorized product before reverting the optional product category migration.');
  }
  await knex.raw('ALTER TABLE products MODIFY COLUMN category_id INT UNSIGNED NOT NULL');
};
