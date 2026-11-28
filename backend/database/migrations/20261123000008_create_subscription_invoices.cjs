'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('subscription_invoices')) {
    throw new Error('subscription_invoices already exists. Review its schema and migration history.');
  }

  return knex.raw(`
  CREATE TABLE subscription_invoices (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    subscription_id INT UNSIGNED NOT NULL,
    invoice_number VARCHAR(100) NULL,
    invoice_date DATE NULL,
    currency VARCHAR(3) NOT NULL,
    invoice_amount DECIMAL(14,2) NOT NULL,
    payment_method VARCHAR(100) NULL,
    payment_reference VARCHAR(255) NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_sub_invoices_subscription_date (subscription_id, invoice_date),
    CONSTRAINT chk_sub_invoices_currency CHECK (CHAR_LENGTH(TRIM(currency)) = 3),
    CONSTRAINT fk_sub_invoices_subscription FOREIGN KEY (subscription_id)
      REFERENCES subscriptions (id) ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('subscription_invoices')) return;
  if (await knex('subscription_invoices').first('id')) {
    throw new Error('Cannot drop subscription_invoices while records exist.');
  }

  return knex.schema.dropTable('subscription_invoices');
};
