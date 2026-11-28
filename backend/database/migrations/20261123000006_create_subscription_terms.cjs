'use strict';

// MySQL commits DDL implicitly. Define the one-current-term key with the table.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  CREATE TABLE subscription_terms (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    subscription_id INT UNSIGNED NOT NULL,
    plan_name VARCHAR(255) NULL,
    billing_cycle VARCHAR(30) NOT NULL,
    billing_start_date DATE NULL,
    start_date DATE NULL,
    end_date DATE NULL,
    renewal_date DATE NULL,
    auto_renewal BOOLEAN NOT NULL DEFAULT FALSE,
    renewal_notice_days INT UNSIGNED NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'current',
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_subscription_terms_current ((CASE WHEN TRIM(status) = 'current' THEN subscription_id END)),
    KEY idx_subscription_terms_subscription (subscription_id),
    KEY idx_subscription_terms_renewal_date (renewal_date),
    CONSTRAINT chk_subscription_terms_billing_cycle CHECK (
      CAST(billing_cycle AS BINARY) IN (
        'monthly', 'quarterly', 'half_yearly', 'yearly', 'two_year', 'three_year', 'other_multi_year', 'one_time'
      )
    ),
    CONSTRAINT chk_subscription_terms_auto_renewal CHECK (auto_renewal IN (0, 1)),
    CONSTRAINT chk_subscription_terms_date_order CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date),
    CONSTRAINT chk_subscription_terms_status_nonblank CHECK (CHAR_LENGTH(TRIM(status)) > 0),
    CONSTRAINT fk_subscription_terms_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('subscription_terms')) return;
  if (await knex('subscription_terms').first('id')) {
    throw new Error('Cannot drop subscription_terms while records exist.');
  }
  return knex.schema.dropTable('subscription_terms');
};
