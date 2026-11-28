'use strict';

exports.config = { transaction: false };

const trigger = 'trg_license_allocations_guard_pending_activation';

exports.up = function up(knex) {
  return knex.raw(`
  CREATE TRIGGER ${trigger}
  BEFORE UPDATE ON license_allocations FOR EACH ROW
  FOLLOWS trg_license_allocations_preserve_assignment
  BEGIN
    DECLARE pool_capacity INT UNSIGNED;
    DECLARE pool_status VARCHAR(20);
    DECLARE type_ref INT UNSIGNED;
    DECLARE subscription_status VARCHAR(30);
    DECLARE type_status VARCHAR(20);
    DECLARE type_is_exclusive BOOLEAN;
    DECLARE employee_active BOOLEAN;
    DECLARE employee_exit DATE;

    IF OLD.status = 'pending' AND NEW.status = 'allocated' THEN
      IF OLD.pending_deallocation OR NEW.pending_deallocation OR OLD.effective_date > UTC_DATE()
        OR (OLD.expiry_date IS NOT NULL AND OLD.expiry_date < UTC_DATE()) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The pending reservation cannot be activated on this date';
      END IF;

      -- The reservation retains its immutable seat and employee. The existing
      -- generated unique keys cover both pending and allocated reservations.
      SELECT p.purchased_quantity, p.status, p.license_type_id
        INTO pool_capacity, pool_status, type_ref
        FROM subscription_license_pools p
        WHERE p.id = OLD.license_pool_id AND p.subscription_id = OLD.subscription_id FOR SHARE;
      IF pool_status IS NULL OR pool_status <> 'active'
        OR OLD.seat_number NOT BETWEEN 1 AND pool_capacity THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Activation requires an active pool and a reserved seat within its capacity';
      END IF;

      SELECT s.status INTO subscription_status FROM subscriptions s
        WHERE s.id = OLD.subscription_id FOR SHARE;
      SELECT t.status, t.is_exclusive INTO type_status, type_is_exclusive FROM license_types t
        WHERE t.id = type_ref FOR SHARE;
      IF subscription_status IS NULL OR subscription_status <> 'active'
        OR type_status IS NULL OR type_status <> 'active' OR NOT (OLD.is_exclusive <=> type_is_exclusive) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Activation requires an active subscription and license type';
      END IF;

      SELECT e.is_active, e.exit_date INTO employee_active, employee_exit FROM employees e
        WHERE e.id = OLD.employee_id FOR SHARE;
      IF employee_active IS NULL OR employee_active <> TRUE OR employee_exit IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Activation requires an active employee who has not exited';
      END IF;
    END IF;
  END
  `);
};

exports.down = function down(knex) {
  return knex.raw('DROP TRIGGER IF EXISTS ??', [trigger]);
};
