'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('subscription_renewals')) {
    throw new Error('subscription_renewals already exists. Review its schema and migration history.');
  }

  return knex.raw(`
  CREATE TABLE subscription_renewals (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    subscription_term_id INT UNSIGNED NOT NULL,
    renewal_date DATE NULL,
    renewal_status VARCHAR(30) NOT NULL,
    expected_renewal_cost DECIMAL(14,2) NULL,
    renewal_currency VARCHAR(3) NULL,
    remarks TEXT NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_sub_renewals_term (subscription_term_id),
    KEY idx_sub_renewals_status_date (renewal_status, renewal_date),
    CONSTRAINT chk_sub_renewals_status CHECK (CHAR_LENGTH(TRIM(renewal_status)) > 0),
    CONSTRAINT chk_sub_renewals_currency CHECK (
      renewal_currency IS NULL OR CHAR_LENGTH(TRIM(renewal_currency)) = 3
    ),
    CONSTRAINT fk_sub_renewals_term FOREIGN KEY (subscription_term_id)
      REFERENCES subscription_terms (id) ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('subscription_renewals')) return;
  if (await knex('subscription_renewals').first('id')) {
    throw new Error('Cannot drop subscription_renewals while records exist.');
  }

  return knex.schema.dropTable('subscription_renewals');
};
