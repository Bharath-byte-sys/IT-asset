'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('subscription_cost_allocation_rules')) {
    throw new Error('subscription_cost_allocation_rules already exists. Review its schema and migration history.');
  }

  return knex.raw(`
  CREATE TABLE subscription_cost_allocation_rules (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    subscription_id INT UNSIGNED NOT NULL,
    department_id INT UNSIGNED NULL,
    allocation_method VARCHAR(40) NOT NULL,
    allocation_percentage DECIMAL(7,4) NULL,
    finance_classification VARCHAR(20) NULL,
    effective_from DATE NOT NULL,
    effective_to DATE NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_sub_cost_rules_subscription_effective (subscription_id, effective_from, effective_to),
    KEY idx_sub_cost_rules_department (department_id),
    CONSTRAINT chk_sub_cost_rules_method CHECK (CHAR_LENGTH(TRIM(allocation_method)) > 0),
    CONSTRAINT chk_sub_cost_rules_percentage CHECK (
      (allocation_percentage IS NULL OR allocation_percentage BETWEEN 0 AND 100)
      AND (TRIM(allocation_method) <> 'percentage' OR allocation_percentage IS NOT NULL)
    ),
    CONSTRAINT chk_sub_cost_rules_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
    CONSTRAINT fk_sub_cost_rules_subscription FOREIGN KEY (subscription_id)
      REFERENCES subscriptions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_sub_cost_rules_department FOREIGN KEY (department_id)
      REFERENCES departments (id) ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('subscription_cost_allocation_rules')) return;
  if (await knex('subscription_cost_allocation_rules').first('id')) {
    throw new Error('Cannot drop subscription_cost_allocation_rules while records exist.');
  }

  return knex.schema.dropTable('subscription_cost_allocation_rules');
};
