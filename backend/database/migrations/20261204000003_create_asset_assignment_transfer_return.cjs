'use strict';

// Phase 2 PRD §5.7–5.10 and §6 "Assignment & Transfer".
// Links to Phase 1: employees (holder), buh_master / divisions / departments (snapshot at assignment
// time, same pattern as employee_organization_history) and users (actors).
// Database guarantees:
// - One active assignment per asset (unique generated column open_asset_id).
// - Only an available asset can be assigned; an assigned asset only through a transfer.
// - Exited or inactive employees cannot receive assets.
// - Closed assignments, completed transfers and their history are immutable and never deleted.
// - An exit clearance cannot be marked cleared while checklist items are unresolved.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

const TABLE_OPTIONS = 'ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci';
const tables = [
  'employee_asset_clearance_items',
  'asset_return_items',
  'asset_returns',
  'employee_asset_clearances',
  'asset_transfer_history',
  'asset_transfers',
  'asset_assignment_items',
  'asset_assignments',
];

async function noDelete(knex, table, label) {
  await knex.raw('CREATE TRIGGER ?? BEFORE DELETE ON ?? FOR EACH ROW ' +
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '" + label + " cannot be deleted'",
  ['trg_' + table + '_no_delete', table]);
}

exports.up = async function up(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table)) {
      throw new Error(table + ' already exists. Review its schema and migration history.');
    }
  }

  await knex.raw(`
    CREATE TABLE asset_assignments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      asset_id INT UNSIGNED NOT NULL,
      employee_id INT UNSIGNED NOT NULL,
      assignment_type VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'permanent',
      assigned_at DATETIME(3) NOT NULL,
      expected_return_date DATE NULL,
      ended_at DATETIME(3) NULL,
      status VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      condition_at_handover VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'good',
      handover_remarks VARCHAR(500) NULL,
      acknowledged_at DATETIME(3) NULL,
      acknowledgement_method VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NULL,
      -- Snapshot of the holder and their organization at assignment time (PRD §5.7)
      employee_code_snapshot VARCHAR(40) NULL,
      employee_name_snapshot VARCHAR(200) NULL,
      buh_id INT UNSIGNED NULL,
      division_id INT UNSIGNED NULL,
      department_id INT UNSIGNED NULL,
      buh_label VARCHAR(200) NULL,
      division_name VARCHAR(150) NULL,
      department_name VARCHAR(150) NULL,
      location_id INT UNSIGNED NULL,
      source_transfer_id BIGINT UNSIGNED NULL,
      assigned_by_user_id INT UNSIGNED NOT NULL,
      ended_by_user_id INT UNSIGNED NULL,
      end_reason VARCHAR(400) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      open_asset_id INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status = 'active' THEN asset_id END) STORED,
      UNIQUE KEY uq_asset_assignments_open (open_asset_id),
      UNIQUE KEY uq_asset_assignments_identity (id, asset_id, employee_id),
      KEY idx_asset_assignments_asset (asset_id, assigned_at, id),
      KEY idx_asset_assignments_employee (employee_id, status, assigned_at),
      KEY idx_asset_assignments_scope (buh_id, division_id, department_id),
      KEY idx_asset_assignments_division (division_id),
      KEY idx_asset_assignments_department (department_id),
      KEY idx_asset_assignments_location (location_id),
      KEY idx_asset_assignments_transfer (source_transfer_id),
      CONSTRAINT fk_asset_assignments_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignments_employee FOREIGN KEY (employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignments_buh FOREIGN KEY (buh_id) REFERENCES buh_master (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignments_division FOREIGN KEY (division_id) REFERENCES divisions (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignments_department FOREIGN KEY (department_id) REFERENCES departments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignments_location FOREIGN KEY (location_id) REFERENCES asset_locations (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignments_assigned_by FOREIGN KEY (assigned_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignments_ended_by FOREIGN KEY (ended_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_assignments_type CHECK (assignment_type IN ('permanent', 'temporary', 'loan')),
      CONSTRAINT chk_asset_assignments_status CHECK (status IN ('active', 'returned', 'transferred', 'cancelled')),
      CONSTRAINT chk_asset_assignments_window CHECK (
        (status = 'active' AND ended_at IS NULL AND ended_by_user_id IS NULL)
        OR (status <> 'active' AND ended_at IS NOT NULL AND ended_at >= assigned_at)
      ),
      CONSTRAINT chk_asset_assignments_return_date CHECK (
        expected_return_date IS NULL OR expected_return_date >= CAST(assigned_at AS DATE)
      ),
      CONSTRAINT chk_asset_assignments_condition CHECK (
        condition_at_handover IN ('new', 'good', 'fair', 'poor', 'damaged')
      ),
      CONSTRAINT chk_asset_assignments_ack CHECK (
        acknowledgement_method IS NULL OR acknowledgement_method IN ('digital', 'signed_form', 'email')
      )
    ) ${TABLE_OPTIONS}
  `);

  // Accessories and linked items issued with one assignment (laptop + charger + dock + mouse).
  await knex.raw(`
    CREATE TABLE asset_assignment_items (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      assignment_id BIGINT UNSIGNED NOT NULL,
      item_type VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      accessory_id INT UNSIGNED NULL,
      linked_asset_id INT UNSIGNED NULL,
      quantity SMALLINT UNSIGNED NOT NULL DEFAULT 1,
      serial_number VARCHAR(100) NULL,
      condition_at_handover VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'good',
      remarks VARCHAR(400) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      UNIQUE KEY uq_asset_assignment_items_id_assignment (id, assignment_id),
      KEY idx_asset_assignment_items_assignment (assignment_id),
      KEY idx_asset_assignment_items_accessory (accessory_id),
      KEY idx_asset_assignment_items_linked (linked_asset_id),
      CONSTRAINT fk_asset_assignment_items_assignment FOREIGN KEY (assignment_id) REFERENCES asset_assignments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignment_items_accessory FOREIGN KEY (accessory_id) REFERENCES asset_accessories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_assignment_items_linked FOREIGN KEY (linked_asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_assignment_items_target CHECK (
        (item_type = 'accessory' AND accessory_id IS NOT NULL AND linked_asset_id IS NULL AND quantity > 0)
        OR (item_type = 'asset' AND linked_asset_id IS NOT NULL AND accessory_id IS NULL AND quantity = 1)
      ),
      CONSTRAINT chk_asset_assignment_items_condition CHECK (
        condition_at_handover IN ('new', 'good', 'fair', 'poor', 'damaged')
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_transfers (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      asset_id INT UNSIGNED NOT NULL,
      transfer_type VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      from_assignment_id BIGINT UNSIGNED NULL,
      to_assignment_id BIGINT UNSIGNED NULL,
      from_employee_id INT UNSIGNED NULL,
      to_employee_id INT UNSIGNED NULL,
      from_buh_id INT UNSIGNED NULL,
      to_buh_id INT UNSIGNED NULL,
      from_division_id INT UNSIGNED NULL,
      to_division_id INT UNSIGNED NULL,
      from_department_id INT UNSIGNED NULL,
      to_department_id INT UNSIGNED NULL,
      from_cost_center_id INT UNSIGNED NULL,
      to_cost_center_id INT UNSIGNED NULL,
      from_location_id INT UNSIGNED NULL,
      to_location_id INT UNSIGNED NULL,
      transfer_date DATE NOT NULL,
      transfer_reason VARCHAR(500) NOT NULL,
      status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'requested',
      requested_by_user_id INT UNSIGNED NOT NULL,
      approved_by_user_id INT UNSIGNED NULL,
      approved_at DATETIME(3) NULL,
      completed_at DATETIME(3) NULL,
      remarks VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      updated_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      open_asset_id INT UNSIGNED GENERATED ALWAYS AS (
        CASE WHEN status IN ('requested', 'approved') THEN asset_id END
      ) STORED,
      UNIQUE KEY uq_asset_transfers_open (open_asset_id),
      KEY idx_asset_transfers_asset (asset_id, transfer_date, id),
      KEY idx_asset_transfers_date (transfer_date, id),
      KEY idx_asset_transfers_from_employee (from_employee_id),
      KEY idx_asset_transfers_to_employee (to_employee_id),
      KEY idx_asset_transfers_from_department (from_department_id),
      KEY idx_asset_transfers_to_department (to_department_id),
      CONSTRAINT fk_asset_transfers_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_from_assignment FOREIGN KEY (from_assignment_id) REFERENCES asset_assignments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_to_assignment FOREIGN KEY (to_assignment_id) REFERENCES asset_assignments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_from_employee FOREIGN KEY (from_employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_to_employee FOREIGN KEY (to_employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_from_buh FOREIGN KEY (from_buh_id) REFERENCES buh_master (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_to_buh FOREIGN KEY (to_buh_id) REFERENCES buh_master (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_from_division FOREIGN KEY (from_division_id) REFERENCES divisions (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_to_division FOREIGN KEY (to_division_id) REFERENCES divisions (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_from_department FOREIGN KEY (from_department_id) REFERENCES departments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_to_department FOREIGN KEY (to_department_id) REFERENCES departments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_from_cost_center FOREIGN KEY (from_cost_center_id) REFERENCES cost_centers (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_to_cost_center FOREIGN KEY (to_cost_center_id) REFERENCES cost_centers (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_from_location FOREIGN KEY (from_location_id) REFERENCES asset_locations (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_to_location FOREIGN KEY (to_location_id) REFERENCES asset_locations (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_requested_by FOREIGN KEY (requested_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfers_approved_by FOREIGN KEY (approved_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_transfers_type CHECK (
        transfer_type IN ('employee', 'department', 'division', 'buh', 'location', 'mixed')
      ),
      CONSTRAINT chk_asset_transfers_status CHECK (
        status IN ('requested', 'approved', 'rejected', 'completed', 'cancelled')
      ),
      CONSTRAINT chk_asset_transfers_reason CHECK (CHAR_LENGTH(TRIM(transfer_reason)) > 0),
      CONSTRAINT chk_asset_transfers_workflow CHECK (
        (status IN ('requested', 'cancelled') OR approved_by_user_id IS NOT NULL)
        AND (status <> 'completed' OR completed_at IS NOT NULL)
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    ALTER TABLE asset_assignments
      ADD CONSTRAINT fk_asset_assignments_source_transfer FOREIGN KEY (source_transfer_id) REFERENCES asset_transfers (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT
  `);

  await knex.raw(`
    CREATE TABLE asset_transfer_history (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      transfer_id BIGINT UNSIGNED NOT NULL,
      from_status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NULL,
      to_status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      remarks VARCHAR(500) NULL,
      actor_user_id INT UNSIGNED NULL,
      occurred_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      KEY idx_asset_transfer_history_transfer (transfer_id, occurred_at, id),
      CONSTRAINT fk_asset_transfer_history_transfer FOREIGN KEY (transfer_id) REFERENCES asset_transfers (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_transfer_history_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE employee_asset_clearances (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      employee_id INT UNSIGNED NOT NULL,
      exit_date DATE NOT NULL,
      status VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
      initiated_by_user_id INT UNSIGNED NOT NULL,
      initiated_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      cleared_by_user_id INT UNSIGNED NULL,
      cleared_at DATETIME(3) NULL,
      exception_reason VARCHAR(500) NULL,
      exception_approved_by_user_id INT UNSIGNED NULL,
      exception_approved_at DATETIME(3) NULL,
      remarks VARCHAR(500) NULL,
      open_employee_id INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status = 'pending' THEN employee_id END) STORED,
      UNIQUE KEY uq_employee_asset_clearances_open (open_employee_id),
      KEY idx_employee_asset_clearances_employee (employee_id, initiated_at),
      KEY idx_employee_asset_clearances_status (status, exit_date),
      CONSTRAINT fk_employee_asset_clearances_employee FOREIGN KEY (employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_employee_asset_clearances_initiated_by FOREIGN KEY (initiated_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_employee_asset_clearances_cleared_by FOREIGN KEY (cleared_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_employee_asset_clearances_exception_by FOREIGN KEY (exception_approved_by_user_id)
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_employee_asset_clearances_status CHECK (
        status IN ('pending', 'cleared', 'cleared_with_exception', 'cancelled')
      ),
      CONSTRAINT chk_employee_asset_clearances_completion CHECK (
        (status IN ('pending', 'cancelled') AND cleared_at IS NULL)
        OR (status = 'cleared' AND cleared_at IS NOT NULL AND cleared_by_user_id IS NOT NULL)
        OR (status = 'cleared_with_exception' AND cleared_at IS NOT NULL AND cleared_by_user_id IS NOT NULL
          AND CHAR_LENGTH(TRIM(exception_reason)) > 0 AND exception_approved_by_user_id IS NOT NULL
          AND exception_approved_at IS NOT NULL)
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_returns (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      assignment_id BIGINT UNSIGNED NOT NULL,
      asset_id INT UNSIGNED NOT NULL,
      employee_id INT UNSIGNED NOT NULL,
      clearance_id INT UNSIGNED NULL,
      return_date DATE NOT NULL,
      physical_condition VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      damage_details VARCHAR(1000) NULL,
      inspection_remarks VARCHAR(1000) NULL,
      outcome_status VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      return_status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'complete',
      received_by_user_id INT UNSIGNED NOT NULL,
      recorded_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      KEY idx_asset_returns_assignment (assignment_id, asset_id, employee_id),
      KEY idx_asset_returns_asset (asset_id, return_date),
      KEY idx_asset_returns_employee (employee_id, return_date),
      KEY idx_asset_returns_clearance (clearance_id),
      CONSTRAINT fk_asset_returns_assignment FOREIGN KEY (assignment_id, asset_id, employee_id)
        REFERENCES asset_assignments (id, asset_id, employee_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_returns_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_returns_employee FOREIGN KEY (employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_returns_clearance FOREIGN KEY (clearance_id) REFERENCES employee_asset_clearances (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_returns_received_by FOREIGN KEY (received_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_returns_condition CHECK (physical_condition IN ('new', 'good', 'fair', 'poor', 'damaged')),
      CONSTRAINT chk_asset_returns_outcome CHECK (
        outcome_status IN ('available', 'under_inspection', 'under_repair', 'damaged', 'retired')
      ),
      CONSTRAINT chk_asset_returns_status CHECK (return_status IN ('complete', 'partial'))
    ) ${TABLE_OPTIONS}
  `);

  // Per-accessory result of a return: partial returns and missing items are flagged here (PRD §5.9).
  await knex.raw(`
    CREATE TABLE asset_return_items (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      return_id BIGINT UNSIGNED NOT NULL,
      assignment_item_id BIGINT UNSIGNED NOT NULL,
      quantity_returned SMALLINT UNSIGNED NOT NULL DEFAULT 0,
      quantity_missing SMALLINT UNSIGNED NOT NULL DEFAULT 0,
      item_condition VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NULL,
      remarks VARCHAR(400) NULL,
      UNIQUE KEY uq_asset_return_items_item (return_id, assignment_item_id),
      KEY idx_asset_return_items_assignment_item (assignment_item_id),
      CONSTRAINT fk_asset_return_items_return FOREIGN KEY (return_id) REFERENCES asset_returns (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_return_items_assignment_item FOREIGN KEY (assignment_item_id) REFERENCES asset_assignment_items (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_return_items_quantity CHECK (quantity_returned + quantity_missing > 0),
      CONSTRAINT chk_asset_return_items_condition CHECK (
        item_condition IS NULL OR item_condition IN ('new', 'good', 'fair', 'poor', 'damaged')
      )
    ) ${TABLE_OPTIONS}
  `);

  // Exit checklist: one row per assignment that was open when the exit started (PRD §5.10).
  await knex.raw(`
    CREATE TABLE employee_asset_clearance_items (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      clearance_id INT UNSIGNED NOT NULL,
      assignment_id BIGINT UNSIGNED NOT NULL,
      asset_id INT UNSIGNED NOT NULL,
      outcome VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
      return_id BIGINT UNSIGNED NULL,
      remarks VARCHAR(500) NULL,
      resolved_by_user_id INT UNSIGNED NULL,
      resolved_at DATETIME(3) NULL,
      UNIQUE KEY uq_employee_asset_clearance_items_assignment (clearance_id, assignment_id),
      KEY idx_employee_asset_clearance_items_assignment (assignment_id),
      KEY idx_employee_asset_clearance_items_asset (asset_id),
      KEY idx_employee_asset_clearance_items_return (return_id),
      CONSTRAINT fk_employee_asset_clearance_items_clearance FOREIGN KEY (clearance_id)
        REFERENCES employee_asset_clearances (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_employee_asset_clearance_items_assignment FOREIGN KEY (assignment_id)
        REFERENCES asset_assignments (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_employee_asset_clearance_items_asset FOREIGN KEY (asset_id)
        REFERENCES physical_assets (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_employee_asset_clearance_items_return FOREIGN KEY (return_id)
        REFERENCES asset_returns (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_employee_asset_clearance_items_resolved_by FOREIGN KEY (resolved_by_user_id)
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_employee_asset_clearance_items_outcome CHECK (
        outcome IN ('pending', 'returned', 'missing', 'damaged', 'written_off', 'exception')
      ),
      CONSTRAINT chk_employee_asset_clearance_items_resolution CHECK (
        (outcome = 'pending' AND resolved_at IS NULL)
        OR (outcome <> 'pending' AND resolved_at IS NOT NULL AND resolved_by_user_id IS NOT NULL)
      ),
      CONSTRAINT chk_employee_asset_clearance_items_return CHECK (outcome <> 'returned' OR return_id IS NOT NULL)
    ) ${TABLE_OPTIONS}
  `);

  // --- Assignment guards -------------------------------------------------------------------
  await knex.raw(`
    CREATE TRIGGER trg_asset_assignments_before_insert BEFORE INSERT ON asset_assignments FOR EACH ROW
    BEGIN
      DECLARE current_status VARCHAR(20) DEFAULT NULL;
      DECLARE employee_active TINYINT DEFAULT NULL;
      DECLARE employee_exit DATE DEFAULT NULL;
      DECLARE v_code VARCHAR(40) DEFAULT NULL;
      DECLARE v_name VARCHAR(200) DEFAULT NULL;
      DECLARE v_department_id INT UNSIGNED DEFAULT NULL;
      DECLARE v_division_id INT UNSIGNED DEFAULT NULL;
      DECLARE v_buh_id INT UNSIGNED DEFAULT NULL;
      DECLARE v_department_name VARCHAR(150) DEFAULT NULL;
      DECLARE v_division_name VARCHAR(150) DEFAULT NULL;
      DECLARE v_buh_label VARCHAR(200) DEFAULT NULL;
      IF NEW.status <> 'active' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A new assignment must be active';
      END IF;
      SELECT status INTO current_status FROM physical_assets WHERE id = NEW.asset_id FOR UPDATE;
      IF NOT (current_status = 'available' OR (current_status = 'assigned' AND NEW.source_transfer_id IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only an available asset can be assigned';
      END IF;
      SELECT employee.is_active, employee.exit_date, employee.employee_code, employee.full_name,
        employee.department_id, department.division_id, division.buh_id,
        department.department_name, division.division_name, COALESCE(buh.buh_name, buh.buh_code)
      INTO employee_active, employee_exit, v_code, v_name,
        v_department_id, v_division_id, v_buh_id,
        v_department_name, v_division_name, v_buh_label
      FROM employees AS employee
      LEFT JOIN departments AS department ON department.id = employee.department_id
      LEFT JOIN divisions AS division ON division.id = department.division_id
      LEFT JOIN buh_master AS buh ON buh.id = division.buh_id
      WHERE employee.id = NEW.employee_id
      FOR SHARE;
      IF employee_active IS NULL OR employee_active <> 1 OR employee_exit IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Assets can only be assigned to active employees who have not exited';
      END IF;
      SET NEW.employee_code_snapshot = v_code, NEW.employee_name_snapshot = v_name,
        NEW.department_id = v_department_id, NEW.division_id = v_division_id, NEW.buh_id = v_buh_id,
        NEW.department_name = v_department_name, NEW.division_name = v_division_name, NEW.buh_label = v_buh_label;
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_assignments_before_update BEFORE UPDATE ON asset_assignments FOR EACH ROW
    BEGIN
      IF OLD.status <> 'active' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Closed assignments are immutable';
      END IF;
      IF NEW.asset_id <> OLD.asset_id OR NEW.employee_id <> OLD.employee_id OR NEW.assigned_at <> OLD.assigned_at
        OR NOT (NEW.department_id <=> OLD.department_id) OR NOT (NEW.division_id <=> OLD.division_id)
        OR NOT (NEW.buh_id <=> OLD.buh_id) OR NOT (NEW.source_transfer_id <=> OLD.source_transfer_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Assignment holder, date and organization snapshot cannot change';
      END IF;
    END
  `);
  await noDelete(knex, 'asset_assignments', 'Asset assignments');
  await noDelete(knex, 'asset_assignment_items', 'Assignment items');

  // --- Transfer guards and automatic history --------------------------------------------------
  await knex.raw(`
    CREATE TRIGGER trg_asset_transfers_before_update BEFORE UPDATE ON asset_transfers FOR EACH ROW
    BEGIN
      IF OLD.status IN ('completed', 'rejected', 'cancelled') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Finished transfers are immutable';
      END IF;
      IF OLD.status <> NEW.status AND NOT (
        (OLD.status = 'requested' AND NEW.status IN ('approved', 'rejected', 'cancelled')) OR
        (OLD.status = 'approved' AND NEW.status IN ('completed', 'cancelled'))
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid asset transfer status transition';
      END IF;
      SET NEW.updated_at = UTC_TIMESTAMP(3);
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_transfers_history_insert AFTER INSERT ON asset_transfers FOR EACH ROW
      INSERT INTO asset_transfer_history (transfer_id, from_status, to_status, remarks, actor_user_id)
      VALUES (NEW.id, NULL, NEW.status, NEW.transfer_reason, NEW.requested_by_user_id)
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_transfers_history_update AFTER UPDATE ON asset_transfers FOR EACH ROW
    BEGIN
      IF OLD.status <> NEW.status THEN
        INSERT INTO asset_transfer_history (transfer_id, from_status, to_status, remarks, actor_user_id)
        VALUES (NEW.id, OLD.status, NEW.status, NEW.remarks, COALESCE(@app_user_id, NEW.approved_by_user_id));
      END IF;
    END
  `);
  await noDelete(knex, 'asset_transfers', 'Asset transfers');
  for (const event of ['UPDATE', 'DELETE']) {
    await knex.raw('CREATE TRIGGER ?? BEFORE ' + event + ' ON asset_transfer_history FOR EACH ROW ' +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Asset transfer history is immutable'",
    ['trg_asset_transfer_history_no_' + event.toLowerCase()]);
  }

  // --- Returns and exit clearance ----------------------------------------------------------
  await noDelete(knex, 'asset_returns', 'Asset returns');
  await noDelete(knex, 'asset_return_items', 'Asset return items');
  await noDelete(knex, 'employee_asset_clearances', 'Employee asset clearances');
  await noDelete(knex, 'employee_asset_clearance_items', 'Employee asset clearance items');
  await knex.raw(`
    CREATE TRIGGER trg_employee_asset_clearances_before_update BEFORE UPDATE ON employee_asset_clearances FOR EACH ROW
    BEGIN
      IF OLD.status <> 'pending' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Completed clearances are immutable';
      END IF;
      IF NEW.status = 'cleared' AND EXISTS (
        SELECT 1 FROM employee_asset_clearance_items WHERE clearance_id = NEW.id AND outcome = 'pending'
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Employee cannot be cleared while IT assets are outstanding';
      END IF;
    END
  `);
};

exports.down = async function down(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table) && await knex(table).first()) {
      throw new Error('Cannot remove asset assignment tables while ' + table + ' contains records.');
    }
  }
  if (await knex.schema.hasTable('asset_assignments')) {
    await knex.raw('ALTER TABLE asset_assignments DROP FOREIGN KEY fk_asset_assignments_source_transfer');
  }
  for (const table of tables) await knex.schema.dropTableIfExists(table);
};
