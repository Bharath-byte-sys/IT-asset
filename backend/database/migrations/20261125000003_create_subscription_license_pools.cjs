'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('subscription_license_pools')) {
    throw new Error('subscription_license_pools already exists. Review its definition and migration history.');
  }
  await knex.raw(`
  CREATE TABLE subscription_license_pools (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    subscription_id INT UNSIGNED NOT NULL,
    license_type_id INT UNSIGNED NOT NULL,
    purchased_quantity INT UNSIGNED NOT NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_license_pools_subscription_type (subscription_id, license_type_id),
    UNIQUE KEY uq_license_pools_id_subscription (id, subscription_id),
    KEY idx_license_pools_type (license_type_id),
    CONSTRAINT fk_license_pools_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions (id),
    CONSTRAINT fk_license_pools_type FOREIGN KEY (license_type_id) REFERENCES license_types (id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('subscription_license_pools')) return;
  if (await knex('subscription_license_pools').first('id')) {
    throw new Error('Cannot drop subscription_license_pools while records exist.');
  }
  await knex.schema.dropTable('subscription_license_pools');
};
