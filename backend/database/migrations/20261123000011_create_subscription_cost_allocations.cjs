'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('subscription_cost_allocations')) {
    throw new Error('subscription_cost_allocations already exists. Review its schema and migration history.');
  }

  // Organization FKs use InnoDB's default immediate restriction so their columns can participate in the scope CHECK.
  await knex.raw(`
  CREATE TABLE subscription_cost_allocations (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    subscription_id INT UNSIGNED NOT NULL,
    period_month DATE NOT NULL,
    buh_id INT UNSIGNED NULL,
    division_id INT UNSIGNED NULL,
    department_id INT UNSIGNED NULL,
    finance_classification VARCHAR(20) NULL,
    allocation_basis VARCHAR(40) NOT NULL,
    amount DECIMAL(14,2) NOT NULL,
    is_locked BOOLEAN NOT NULL DEFAULT FALSE,
    calculated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_sub_cost_alloc_subscription_month (subscription_id, period_month),
    KEY idx_sub_cost_alloc_buh_month (buh_id, period_month),
    KEY idx_sub_cost_alloc_division (division_id),
    KEY idx_sub_cost_alloc_department (department_id),
    KEY idx_sub_cost_alloc_period_month (period_month),
    CONSTRAINT chk_sub_cost_alloc_period CHECK (DAYOFMONTH(period_month) = 1),
    CONSTRAINT chk_sub_cost_alloc_basis CHECK (CHAR_LENGTH(TRIM(allocation_basis)) > 0),
    CONSTRAINT chk_sub_cost_alloc_locked CHECK (is_locked IN (0, 1)),
    CONSTRAINT chk_sub_cost_alloc_scope CHECK (
      (buh_id IS NULL AND division_id IS NULL AND department_id IS NULL
        AND TRIM(allocation_basis) IN ('organization_wide', 'unallocated'))
      OR ((buh_id IS NOT NULL OR division_id IS NOT NULL OR department_id IS NOT NULL)
        AND TRIM(allocation_basis) NOT IN ('organization_wide', 'unallocated'))
    ),
    CONSTRAINT fk_sub_cost_alloc_subscription FOREIGN KEY (subscription_id)
      REFERENCES subscriptions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_sub_cost_alloc_buh FOREIGN KEY (buh_id) REFERENCES buh_master (id),
    CONSTRAINT fk_sub_cost_alloc_division FOREIGN KEY (division_id) REFERENCES divisions (id),
    CONSTRAINT fk_sub_cost_alloc_department FOREIGN KEY (department_id) REFERENCES departments (id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);

  // Locking freezes the recorded amount and organizational attribution, even if assignments change later.
  await knex.raw(`
  CREATE TRIGGER trg_sub_cost_alloc_lock_update
  BEFORE UPDATE ON subscription_cost_allocations
  FOR EACH ROW
  BEGIN
    IF OLD.is_locked = TRUE THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Locked subscription cost allocations cannot be updated';
    END IF;
  END
  `);
  await knex.raw(`
  CREATE TRIGGER trg_sub_cost_alloc_lock_delete
  BEFORE DELETE ON subscription_cost_allocations
  FOR EACH ROW
  BEGIN
    IF OLD.is_locked = TRUE THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Locked subscription cost allocations cannot be deleted';
    END IF;
  END
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('subscription_cost_allocations')) return;
  if (await knex('subscription_cost_allocations').first('id')) {
    throw new Error('Cannot drop subscription_cost_allocations while records exist.');
  }

  return knex.schema.dropTable('subscription_cost_allocations');
};
