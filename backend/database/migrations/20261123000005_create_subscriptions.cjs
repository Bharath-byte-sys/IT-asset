'use strict';

// MySQL commits DDL implicitly. Each table, index, and foreign key is created together.
exports.config = { transaction: false };

const scopeDeclarations = `
    DECLARE resolved_division_id INT UNSIGNED DEFAULT NULL;
    DECLARE resolved_buh_id INT UNSIGNED DEFAULT NULL;`;

const deriveScope = `
    IF NEW.department_id IS NOT NULL THEN
      SELECT department.division_id, division.buh_id
      INTO resolved_division_id, resolved_buh_id
      FROM departments AS department
      LEFT JOIN divisions AS division ON division.id = department.division_id
      WHERE department.id = NEW.department_id
      FOR SHARE;
      SET NEW.division_id = resolved_division_id, NEW.buh_id = resolved_buh_id;
    ELSEIF NEW.division_id IS NOT NULL THEN
      SELECT division.buh_id
      INTO resolved_buh_id
      FROM divisions AS division
      WHERE division.id = NEW.division_id
      FOR SHARE;
      SET NEW.buh_id = resolved_buh_id;
    END IF;`;

exports.up = async function up(knex) {
  await knex.raw(`
  CREATE TABLE subscriptions (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    subscription_reference_id VARCHAR(100) NULL,
    subscription_name VARCHAR(255) NOT NULL,
    vendor_id INT UNSIGNED NOT NULL,
    product_id INT UNSIGNED NOT NULL,
    external_vendor_account_id VARCHAR(255) NULL,
    description TEXT NULL,
    owner_employee_id INT UNSIGNED NULL,
    responsible_it_manager_user_id INT UNSIGNED NULL,
    buh_id INT UNSIGNED NULL,
    division_id INT UNSIGNED NULL,
    department_id INT UNSIGNED NULL,
    pricing_model VARCHAR(30) NULL,
    cost_attribution_method VARCHAR(40) NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'draft',
    internal_notes TEXT NULL,
    created_by INT UNSIGNED NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_subscriptions_reference (subscription_reference_id),
    KEY idx_subscriptions_vendor_product (vendor_id, product_id),
    KEY idx_subscriptions_product (product_id),
    KEY idx_subscriptions_owner (owner_employee_id),
    KEY idx_subscriptions_it_manager (responsible_it_manager_user_id),
    KEY idx_subscriptions_buh (buh_id),
    KEY idx_subscriptions_division (division_id),
    KEY idx_subscriptions_department (department_id),
    KEY idx_subscriptions_created_by (created_by),
    KEY idx_subscriptions_status (status),
    CONSTRAINT chk_subscriptions_name_nonblank CHECK (CHAR_LENGTH(TRIM(subscription_name)) > 0),
    CONSTRAINT chk_subscriptions_status CHECK (
      CAST(status AS BINARY) IN ('draft', 'pending_approval', 'active', 'suspended', 'expired', 'cancelled', 'archived')
    ),
    CONSTRAINT fk_subscriptions_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_subscriptions_product FOREIGN KEY (product_id) REFERENCES products (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_subscriptions_vendor_product FOREIGN KEY (vendor_id, product_id) REFERENCES products (vendor_id, id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_subscriptions_owner FOREIGN KEY (owner_employee_id) REFERENCES employees (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_subscriptions_it_manager FOREIGN KEY (responsible_it_manager_user_id) REFERENCES users (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_subscriptions_buh FOREIGN KEY (buh_id) REFERENCES buh_master (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_subscriptions_division FOREIGN KEY (division_id) REFERENCES divisions (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_subscriptions_department FOREIGN KEY (department_id) REFERENCES departments (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_subscriptions_created_by FOREIGN KEY (created_by) REFERENCES users (id)
      ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);

  await knex.raw(`
  CREATE TRIGGER trg_subscriptions_derive_scope
  BEFORE INSERT ON subscriptions FOR EACH ROW
  BEGIN
    ${scopeDeclarations}
    ${deriveScope}
  END
  `);

  await knex.raw(`
  CREATE TRIGGER trg_subscriptions_validate_update
  BEFORE UPDATE ON subscriptions FOR EACH ROW
  BEGIN
    ${scopeDeclarations}
    IF OLD.status <> NEW.status AND NOT (
      (OLD.status = 'draft' AND NEW.status IN ('pending_approval', 'cancelled')) OR
      (OLD.status = 'pending_approval' AND NEW.status IN ('draft', 'active', 'cancelled')) OR
      (OLD.status = 'active' AND NEW.status IN ('suspended', 'expired', 'cancelled')) OR
      (OLD.status = 'suspended' AND NEW.status IN ('active', 'expired', 'cancelled')) OR
      (OLD.status = 'expired' AND NEW.status IN ('pending_approval', 'archived')) OR
      (OLD.status = 'cancelled' AND NEW.status = 'archived')
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid subscription status transition';
    END IF;

    IF NOT (OLD.department_id <=> NEW.department_id)
      OR NOT (OLD.division_id <=> NEW.division_id)
      OR NOT (OLD.buh_id <=> NEW.buh_id) THEN
      ${deriveScope}
    END IF;
  END
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('subscriptions')) return;
  if (await knex('subscriptions').first('id')) {
    throw new Error('Cannot drop subscriptions while records exist.');
  }
  return knex.schema.dropTable('subscriptions');
};
