'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('license_allocations')) {
    throw new Error('license_allocations already exists. Review its definition and migration history.');
  }
  await knex.raw(`
  CREATE TABLE license_allocations (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    license_pool_id INT UNSIGNED NOT NULL,
    subscription_id INT UNSIGNED NOT NULL,
    employee_id INT UNSIGNED NOT NULL,
    seat_number INT UNSIGNED NOT NULL,
    is_exclusive BOOLEAN NOT NULL,
    buh_id INT UNSIGNED NULL,
    division_id INT UNSIGNED NULL,
    department_id INT UNSIGNED NULL,
    buh_name VARCHAR(50) NULL,
    division_name VARCHAR(150) NULL,
    department_name VARCHAR(150) NULL,
    allocated_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    effective_date DATE NOT NULL,
    expiry_date DATE NULL,
    revoked_at DATETIME(3) NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'allocated',
    allocated_by_user_id INT UNSIGNED NOT NULL,
    revoked_by_user_id INT UNSIGNED NULL,
    active_seat_number INT UNSIGNED GENERATED ALWAYS AS (
      CASE WHEN status IN ('pending', 'allocated') THEN seat_number ELSE NULL END
    ) STORED,
    active_employee_id INT UNSIGNED GENERATED ALWAYS AS (
      CASE WHEN status IN ('pending', 'allocated') THEN employee_id ELSE NULL END
    ) STORED,
    exclusive_employee_id INT UNSIGNED GENERATED ALWAYS AS (
      CASE WHEN is_exclusive = 1 AND status IN ('pending', 'allocated') THEN employee_id ELSE NULL END
    ) STORED,
    PRIMARY KEY (id),
    UNIQUE KEY uq_license_allocations_active_seat (license_pool_id, active_seat_number),
    UNIQUE KEY uq_license_allocations_pool_employee (license_pool_id, active_employee_id),
    UNIQUE KEY uq_license_allocations_exclusive_employee (subscription_id, exclusive_employee_id),
    KEY idx_license_allocations_pool_subscription (license_pool_id, subscription_id),
    KEY idx_license_allocations_employee (employee_id),
    KEY idx_license_allocations_buh (buh_id),
    KEY idx_license_allocations_division (division_id),
    KEY idx_license_allocations_department (department_id),
    KEY idx_license_allocations_allocated_by (allocated_by_user_id),
    KEY idx_license_allocations_revoked_by (revoked_by_user_id),
    KEY idx_license_allocations_status_date (status, allocated_at, id),
    CONSTRAINT chk_license_allocations_seat CHECK (seat_number > 0),
    CONSTRAINT chk_license_allocations_exclusive CHECK (is_exclusive IN (0, 1)),
    CONSTRAINT chk_license_allocations_status CHECK (
      CAST(status AS BINARY) IN ('pending', 'allocated', 'revoked', 'expired')
    ),
    CONSTRAINT chk_license_allocations_dates CHECK (
      (expiry_date IS NULL OR expiry_date >= effective_date) AND
      (status <> 'expired' OR expiry_date IS NOT NULL) AND
      (revoked_at IS NULL OR revoked_at >= allocated_at)
    ),
    CONSTRAINT chk_license_allocations_revocation CHECK (
      (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by_user_id IS NOT NULL) OR
      (status <> 'revoked' AND revoked_at IS NULL AND revoked_by_user_id IS NULL)
    ),
    CONSTRAINT chk_license_allocations_snapshot CHECK (
      (buh_id IS NULL) = (buh_name IS NULL) AND
      (division_id IS NULL) = (division_name IS NULL) AND
      (department_id IS NULL) = (department_name IS NULL)
    ),
    CONSTRAINT fk_license_allocations_pool FOREIGN KEY (license_pool_id, subscription_id)
      REFERENCES subscription_license_pools (id, subscription_id),
    CONSTRAINT fk_license_allocations_employee FOREIGN KEY (employee_id) REFERENCES employees (id),
    CONSTRAINT fk_license_allocations_buh FOREIGN KEY (buh_id) REFERENCES buh_master (id),
    CONSTRAINT fk_license_allocations_division FOREIGN KEY (division_id) REFERENCES divisions (id),
    CONSTRAINT fk_license_allocations_department FOREIGN KEY (department_id) REFERENCES departments (id),
    CONSTRAINT fk_license_allocations_allocated_by FOREIGN KEY (allocated_by_user_id) REFERENCES users (id),
    CONSTRAINT fk_license_allocations_revoked_by FOREIGN KEY (revoked_by_user_id) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
  try {
    await knex.raw(`
  CREATE TRIGGER trg_license_allocations_validate_insert
  BEFORE INSERT ON license_allocations FOR EACH ROW
  BEGIN
    DECLARE capacity INT UNSIGNED;
    DECLARE subscription_ref INT UNSIGNED;
    DECLARE type_ref INT UNSIGNED;
    DECLARE subscription_status VARCHAR(30);
    DECLARE type_status VARCHAR(20);
    DECLARE type_is_exclusive BOOLEAN;
    DECLARE employee_active BOOLEAN;
    DECLARE snapshot_department INT UNSIGNED;
    DECLARE snapshot_division INT UNSIGNED;
    DECLARE snapshot_buh INT UNSIGNED;
    DECLARE snapshot_department_name VARCHAR(150);
    DECLARE snapshot_division_name VARCHAR(150);
    DECLARE snapshot_buh_name VARCHAR(50);

    -- Take the same parent lock as a quantity change. Each open seat then
    -- occupies one unique slot in the locked pool's purchased range.
    SELECT p.purchased_quantity, p.subscription_id, p.license_type_id
      INTO capacity, subscription_ref, type_ref
      FROM subscription_license_pools p WHERE p.id = NEW.license_pool_id FOR UPDATE;
    IF capacity IS NULL OR NEW.seat_number > capacity THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Seat is outside the purchased pool capacity';
    END IF;

    SELECT s.status INTO subscription_status FROM subscriptions s WHERE s.id = subscription_ref FOR SHARE;
    SELECT t.status, t.is_exclusive INTO type_status, type_is_exclusive
      FROM license_types t WHERE t.id = type_ref FOR SHARE;
    IF subscription_status <> 'active' OR type_status <> 'active' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Allocation requires an active subscription and license type';
    END IF;
    IF NEW.status NOT IN ('pending', 'allocated') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'New allocation must be pending or allocated';
    END IF;

    SELECT e.is_active, d.id, v.id, b.id, d.department_name, v.division_name,
      CASE
        WHEN b.id IS NULL THEN NULL
        WHEN EXISTS (SELECT 1 FROM employees codes WHERE codes.employee_code = b.buh_code)
          THEN CONCAT('BUH ', b.id)
        ELSE b.buh_code
      END
    INTO employee_active, snapshot_department, snapshot_division, snapshot_buh,
      snapshot_department_name, snapshot_division_name, snapshot_buh_name
    FROM employees e
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN divisions v ON v.id = d.division_id
    LEFT JOIN buh_master b ON b.id = v.buh_id
    WHERE e.id = NEW.employee_id FOR SHARE;

    IF employee_active IS NULL OR employee_active = FALSE THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'New allocation requires an active employee';
    END IF;

    SET NEW.subscription_id = subscription_ref, NEW.is_exclusive = type_is_exclusive,
      NEW.department_id = snapshot_department, NEW.division_id = snapshot_division, NEW.buh_id = snapshot_buh,
      NEW.department_name = snapshot_department_name, NEW.division_name = snapshot_division_name,
      NEW.buh_name = snapshot_buh_name;
  END
    `);
    await knex.raw(`
  CREATE TRIGGER trg_license_allocations_preserve_assignment
  BEFORE UPDATE ON license_allocations FOR EACH ROW
  BEGIN
    IF NOT (
      (NEW.id, NEW.license_pool_id, NEW.subscription_id, NEW.employee_id, NEW.seat_number, NEW.is_exclusive,
        NEW.buh_id, NEW.division_id, NEW.department_id, NEW.allocated_at,
        NEW.effective_date, NEW.expiry_date, NEW.allocated_by_user_id)
      <=>
      (OLD.id, OLD.license_pool_id, OLD.subscription_id, OLD.employee_id, OLD.seat_number, OLD.is_exclusive,
        OLD.buh_id, OLD.division_id, OLD.department_id, OLD.allocated_at,
        OLD.effective_date, OLD.expiry_date, OLD.allocated_by_user_id)
    ) OR NOT (
      (CAST(NEW.buh_name AS BINARY), CAST(NEW.division_name AS BINARY), CAST(NEW.department_name AS BINARY))
      <=>
      (CAST(OLD.buh_name AS BINARY), CAST(OLD.division_name AS BINARY), CAST(OLD.department_name AS BINARY))
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Allocation assignment and organization snapshot are immutable';
    END IF;

    IF OLD.status IN ('revoked', 'expired') AND NOT (
      (CAST(NEW.status AS BINARY), NEW.revoked_at, NEW.revoked_by_user_id)
      <=>
      (CAST(OLD.status AS BINARY), OLD.revoked_at, OLD.revoked_by_user_id)
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Closed allocations cannot be changed or reopened';
    END IF;
    IF OLD.status = 'allocated' AND NEW.status = 'pending' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Allocated seats cannot return to pending';
    END IF;
  END
    `);
    await knex.raw(`
  CREATE TRIGGER trg_license_allocations_preserve_delete
  BEFORE DELETE ON license_allocations FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'License assignments must be closed and retained'
    `);
    await knex.raw(`
  CREATE TRIGGER trg_license_pools_preserve_capacity
  BEFORE UPDATE ON subscription_license_pools FOR EACH ROW
  BEGIN
    DECLARE existing_allocation INT UNSIGNED;
    DECLARE out_of_range_seat INT UNSIGNED;

    IF NEW.subscription_id <> OLD.subscription_id OR NEW.license_type_id <> OLD.license_type_id THEN
      SELECT a.id INTO existing_allocation
        FROM license_allocations a WHERE a.license_pool_id = OLD.id LIMIT 1 FOR UPDATE;
      IF existing_allocation IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Pool ownership and type are fixed after its first assignment';
      END IF;
    END IF;
    IF NEW.purchased_quantity < OLD.purchased_quantity THEN
      SELECT a.active_seat_number INTO out_of_range_seat
        FROM license_allocations a
        WHERE a.license_pool_id = OLD.id AND a.active_seat_number > NEW.purchased_quantity LIMIT 1 FOR UPDATE;
      IF out_of_range_seat IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Purchased quantity cannot exclude an occupied seat';
      END IF;
    END IF;
  END
    `);
  } catch (error) {
    // The DDL above committed. Clean up only the empty table this migration just created.
    if (!await knex('license_allocations').first('id')) {
      await knex.schema.dropTable('license_allocations');
    }
    throw error;
  }
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('license_allocations')) return;
  if (await knex('license_allocations').first('id')) {
    throw new Error('Cannot drop license_allocations while records exist.');
  }
  await knex.raw('DROP TRIGGER IF EXISTS trg_license_pools_preserve_capacity');
  await knex.schema.dropTable('license_allocations');
};
