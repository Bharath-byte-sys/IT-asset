'use strict';

// A subscription can already record who uses it (its imported source entries: a person, mailbox or SIM number with a
// division and department). Such a holder may have no employee record. This migration lets a license allocation name
// either an employee (unchanged behaviour) or a recorded holder:
// - employee_id becomes nullable and holder_label / source_entry_key are added; exactly one of employee_id and
//   holder_label is set.
// - The insert trigger keeps every existing employee rule. For a recorded holder it derives the organization snapshot
//   from the saved department (or division) instead of an employee.
// MySQL DDL commits implicitly. The new holder_label column is what the application detects.
exports.config = { transaction: false };

const trigger = 'trg_license_allocations_validate_insert';

const buhLabel = `CASE
        WHEN b.id IS NULL THEN NULL
        WHEN EXISTS (SELECT 1 FROM employees codes WHERE codes.employee_code = b.buh_code)
          THEN CONCAT('BUH ', b.id)
        ELSE b.buh_code
      END`;

const header = `CREATE TRIGGER ${trigger} BEFORE INSERT ON license_allocations FOR EACH ROW BEGIN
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
`;

const employeeBranch = `
    SELECT e.is_active, d.id, v.id, b.id, d.department_name, v.division_name,
      ${buhLabel}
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
`;

const footer = `
    SET NEW.subscription_id = subscription_ref, NEW.is_exclusive = type_is_exclusive,
      NEW.department_id = snapshot_department, NEW.division_id = snapshot_division, NEW.buh_id = snapshot_buh,
      NEW.department_name = snapshot_department_name, NEW.division_name = snapshot_division_name,
      NEW.buh_name = snapshot_buh_name;
  END`;

const holderTrigger = header + `
    IF NEW.employee_id IS NULL THEN
      IF NEW.holder_label IS NULL OR CHAR_LENGTH(TRIM(NEW.holder_label)) = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A license allocation needs an employee or a recorded holder';
      END IF;
      IF NEW.department_id IS NOT NULL THEN
        SELECT d.id, v.id, b.id, d.department_name, v.division_name, ${buhLabel}
        INTO snapshot_department, snapshot_division, snapshot_buh,
          snapshot_department_name, snapshot_division_name, snapshot_buh_name
        FROM departments d
        LEFT JOIN divisions v ON v.id = d.division_id
        LEFT JOIN buh_master b ON b.id = v.buh_id
        WHERE d.id = NEW.department_id FOR SHARE;
        IF snapshot_department IS NULL THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The recorded holder department does not exist';
        END IF;
      ELSEIF NEW.division_id IS NOT NULL THEN
        SELECT v.id, b.id, v.division_name, ${buhLabel}
        INTO snapshot_division, snapshot_buh, snapshot_division_name, snapshot_buh_name
        FROM divisions v
        LEFT JOIN buh_master b ON b.id = v.buh_id
        WHERE v.id = NEW.division_id FOR SHARE;
        IF snapshot_division IS NULL THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The recorded holder division does not exist';
        END IF;
      END IF;
    ELSE
      IF NEW.holder_label IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An employee allocation cannot also name a recorded holder';
      END IF;` + employeeBranch.replace(/\n {4}/gu, '\n      ') + `    END IF;
` + footer;

const originalTrigger = header + employeeBranch + footer;

exports.up = async knex => {
  if (await knex.schema.hasColumn('license_allocations', 'holder_label')) return;
  await knex.raw('ALTER TABLE license_allocations MODIFY employee_id INT UNSIGNED NULL, ' +
    'ADD COLUMN holder_label VARCHAR(150) NULL AFTER employee_id, ' +
    'ADD COLUMN source_entry_key VARCHAR(100) NULL AFTER holder_label, ' +
    'ADD KEY idx_license_allocations_source_entry (subscription_id, source_entry_key), ' +
    'ADD CONSTRAINT chk_license_allocations_holder CHECK (' +
      '(employee_id IS NOT NULL AND holder_label IS NULL) OR ' +
      '(employee_id IS NULL AND holder_label IS NOT NULL AND CHAR_LENGTH(TRIM(holder_label)) > 0))');
  await knex.raw('DROP TRIGGER IF EXISTS ' + trigger);
  await knex.raw(holderTrigger);
};

exports.down = async knex => {
  if (!await knex.schema.hasColumn('license_allocations', 'holder_label')) return;
  const holders = await knex('license_allocations').whereNull('employee_id').count('* as n').first();
  if (Number(holders.n)) throw new Error('Recorded holder allocations exist; close and archive them before rolling back.');
  await knex.raw('DROP TRIGGER IF EXISTS ' + trigger);
  await knex.raw(originalTrigger);
  await knex.raw('ALTER TABLE license_allocations DROP CHECK chk_license_allocations_holder, ' +
    'DROP KEY idx_license_allocations_source_entry, DROP COLUMN source_entry_key, DROP COLUMN holder_label');
  // MySQL cannot tighten a column that a foreign key uses; drop and restore the key around the change.
  await knex.raw('ALTER TABLE license_allocations DROP FOREIGN KEY fk_license_allocations_employee');
  await knex.raw('ALTER TABLE license_allocations MODIFY employee_id INT UNSIGNED NOT NULL, ' +
    'ADD CONSTRAINT fk_license_allocations_employee FOREIGN KEY (employee_id) REFERENCES employees (id)');
};

exports.triggers = { holderTrigger, originalTrigger };
