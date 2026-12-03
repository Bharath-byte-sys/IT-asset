'use strict';

// Phase 2 PRD §5.13, §5.17 (Report 12), §6 "Physical Verification & Audit" and file attachments.
// Also adds the physical_assets lifecycle guard. It is created last because it checks
// asset_assignments and asset_disposals, which the earlier Phase 2 migrations create.
// Audit: Phase 2 writes to the existing Phase 1 audit_logs table (module = 'physical_assets', ...);
// no second audit table is created.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

const TABLE_OPTIONS = 'ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci';
const tables = [
  'asset_documents',
  'asset_reconciliation_results',
  'asset_stocktake_items',
  'asset_stocktakes',
];

const scopeDeclarations = `
      DECLARE resolved_division_id INT UNSIGNED DEFAULT NULL;
      DECLARE resolved_buh_id INT UNSIGNED DEFAULT NULL;`;
const deriveScope = `
        IF NEW.department_id IS NOT NULL THEN
          SELECT department.division_id, division.buh_id INTO resolved_division_id, resolved_buh_id
          FROM departments AS department
          LEFT JOIN divisions AS division ON division.id = department.division_id
          WHERE department.id = NEW.department_id
          FOR SHARE;
          SET NEW.division_id = resolved_division_id, NEW.buh_id = resolved_buh_id;
        ELSEIF NEW.division_id IS NOT NULL THEN
          SELECT division.buh_id INTO resolved_buh_id FROM divisions AS division WHERE division.id = NEW.division_id FOR SHARE;
          SET NEW.buh_id = resolved_buh_id;
        END IF;`;

exports.up = async function up(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table)) {
      throw new Error(table + ' already exists. Review its schema and migration history.');
    }
  }

  await knex.raw(`
    CREATE TABLE asset_stocktakes (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      stocktake_code VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      title VARCHAR(200) NOT NULL,
      scope_location_id INT UNSIGNED NULL,
      scope_buh_id INT UNSIGNED NULL,
      scope_division_id INT UNSIGNED NULL,
      scope_department_id INT UNSIGNED NULL,
      scope_category_id INT UNSIGNED NULL,
      planned_date DATE NOT NULL,
      started_at DATETIME(3) NULL,
      completed_at DATETIME(3) NULL,
      status VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'planned',
      conducted_by_user_id INT UNSIGNED NULL,
      created_by INT UNSIGNED NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      UNIQUE KEY uq_asset_stocktakes_code (stocktake_code),
      KEY idx_asset_stocktakes_status (status, planned_date),
      KEY idx_asset_stocktakes_location (scope_location_id),
      KEY idx_asset_stocktakes_buh (scope_buh_id),
      KEY idx_asset_stocktakes_division (scope_division_id),
      KEY idx_asset_stocktakes_department (scope_department_id),
      KEY idx_asset_stocktakes_category (scope_category_id),
      CONSTRAINT fk_asset_stocktakes_location FOREIGN KEY (scope_location_id) REFERENCES asset_locations (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktakes_buh FOREIGN KEY (scope_buh_id) REFERENCES buh_master (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktakes_division FOREIGN KEY (scope_division_id) REFERENCES divisions (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktakes_department FOREIGN KEY (scope_department_id) REFERENCES departments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktakes_category FOREIGN KEY (scope_category_id) REFERENCES asset_categories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktakes_conducted_by FOREIGN KEY (conducted_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktakes_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_stocktakes_title CHECK (CHAR_LENGTH(TRIM(title)) > 0),
      CONSTRAINT chk_asset_stocktakes_status CHECK (status IN ('planned', 'in_progress', 'completed', 'cancelled')),
      CONSTRAINT chk_asset_stocktakes_dates CHECK (
        (status = 'planned' AND started_at IS NULL AND completed_at IS NULL)
        OR (status = 'in_progress' AND started_at IS NOT NULL AND completed_at IS NULL)
        OR (status = 'completed' AND started_at IS NOT NULL AND completed_at >= started_at)
        OR status = 'cancelled'
      )
    ) ${TABLE_OPTIONS}
  `);

  // asset_id is NULL for an item found on the floor that is not in the register.
  await knex.raw(`
    CREATE TABLE asset_stocktake_items (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      stocktake_id INT UNSIGNED NOT NULL,
      asset_id INT UNSIGNED NULL,
      was_expected TINYINT(1) NOT NULL DEFAULT 1,
      expected_location_id INT UNSIGNED NULL,
      expected_employee_id INT UNSIGNED NULL,
      expected_status VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
      scanned_code VARCHAR(120) NULL,
      scanned_serial_number VARCHAR(100) NULL,
      found_location_id INT UNSIGNED NULL,
      found_employee_id INT UNSIGNED NULL,
      observed_condition VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NULL,
      verification_status VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
      verified_by_user_id INT UNSIGNED NULL,
      verified_at DATETIME(3) NULL,
      remarks VARCHAR(500) NULL,
      UNIQUE KEY uq_asset_stocktake_items_asset (stocktake_id, asset_id),
      KEY idx_asset_stocktake_items_asset (asset_id),
      KEY idx_asset_stocktake_items_status (stocktake_id, verification_status),
      KEY idx_asset_stocktake_items_expected_location (expected_location_id),
      KEY idx_asset_stocktake_items_found_location (found_location_id),
      KEY idx_asset_stocktake_items_expected_employee (expected_employee_id),
      KEY idx_asset_stocktake_items_found_employee (found_employee_id),
      CONSTRAINT fk_asset_stocktake_items_stocktake FOREIGN KEY (stocktake_id) REFERENCES asset_stocktakes (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktake_items_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktake_items_expected_location FOREIGN KEY (expected_location_id) REFERENCES asset_locations (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktake_items_found_location FOREIGN KEY (found_location_id) REFERENCES asset_locations (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktake_items_expected_employee FOREIGN KEY (expected_employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktake_items_found_employee FOREIGN KEY (found_employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_stocktake_items_verified_by FOREIGN KEY (verified_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_stocktake_items_identity CHECK (
        asset_id IS NOT NULL OR scanned_code IS NOT NULL OR scanned_serial_number IS NOT NULL
      ),
      CONSTRAINT chk_asset_stocktake_items_expected CHECK (was_expected IN (0, 1) AND (was_expected = 0 OR asset_id IS NOT NULL)),
      CONSTRAINT chk_asset_stocktake_items_verification CHECK (
        verification_status IN ('pending', 'found', 'not_found', 'unregistered')
        AND (verification_status = 'pending' OR verified_at IS NOT NULL)
      ),
      CONSTRAINT chk_asset_stocktake_items_condition CHECK (
        observed_condition IS NULL OR observed_condition IN ('new', 'good', 'fair', 'poor', 'damaged')
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_reconciliation_results (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      stocktake_id INT UNSIGNED NOT NULL,
      stocktake_item_id BIGINT UNSIGNED NOT NULL,
      asset_id INT UNSIGNED NULL,
      discrepancy_type VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      expected_value VARCHAR(255) NULL,
      found_value VARCHAR(255) NULL,
      resolution VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
      resolved_by_user_id INT UNSIGNED NULL,
      resolved_at DATETIME(3) NULL,
      remarks VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      UNIQUE KEY uq_asset_reconciliation_results_item (stocktake_item_id, discrepancy_type),
      KEY idx_asset_reconciliation_results_stocktake (stocktake_id, discrepancy_type),
      KEY idx_asset_reconciliation_results_asset (asset_id),
      CONSTRAINT fk_asset_reconciliation_results_stocktake FOREIGN KEY (stocktake_id) REFERENCES asset_stocktakes (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_reconciliation_results_item FOREIGN KEY (stocktake_item_id) REFERENCES asset_stocktake_items (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_reconciliation_results_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_reconciliation_results_resolved_by FOREIGN KEY (resolved_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_reconciliation_results_type CHECK (
        discrepancy_type IN ('matched', 'missing', 'unregistered', 'location_mismatch', 'custodian_mismatch',
          'condition_mismatch', 'status_mismatch')
      ),
      CONSTRAINT chk_asset_reconciliation_results_resolution CHECK (
        resolution IN ('pending', 'resolved', 'register_updated', 'written_off', 'not_required')
        AND (resolution = 'pending' OR (resolved_at IS NOT NULL AND resolved_by_user_id IS NOT NULL))
      )
    ) ${TABLE_OPTIONS}
  `);

  // Same file rules as the Phase 1 subscription_documents table (UUID storage key, SHA-256, 25 MB, safe types).
  await knex.raw(`
    CREATE TABLE asset_documents (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      document_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      asset_id INT UNSIGNED NULL,
      procurement_id INT UNSIGNED NULL,
      warranty_id INT UNSIGNED NULL,
      amc_contract_id INT UNSIGNED NULL,
      maintenance_request_id BIGINT UNSIGNED NULL,
      assignment_id BIGINT UNSIGNED NULL,
      return_id BIGINT UNSIGNED NULL,
      disposal_id INT UNSIGNED NULL,
      original_filename VARCHAR(180) NOT NULL,
      storage_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      mime_type VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      file_size_bytes INT UNSIGNED NOT NULL,
      sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      uploaded_by INT UNSIGNED NOT NULL,
      uploaded_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      UNIQUE KEY uq_asset_documents_storage (storage_key),
      KEY idx_asset_documents_asset (asset_id, document_type, uploaded_at),
      KEY idx_asset_documents_procurement (procurement_id),
      KEY idx_asset_documents_warranty (warranty_id),
      KEY idx_asset_documents_amc (amc_contract_id),
      KEY idx_asset_documents_maintenance (maintenance_request_id),
      KEY idx_asset_documents_assignment (assignment_id),
      KEY idx_asset_documents_return (return_id),
      KEY idx_asset_documents_disposal (disposal_id),
      CONSTRAINT fk_asset_documents_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_documents_procurement FOREIGN KEY (procurement_id) REFERENCES asset_procurements (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_documents_warranty FOREIGN KEY (warranty_id) REFERENCES asset_warranties (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_documents_amc FOREIGN KEY (amc_contract_id) REFERENCES asset_amc_contracts (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_documents_maintenance FOREIGN KEY (maintenance_request_id) REFERENCES maintenance_requests (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_documents_assignment FOREIGN KEY (assignment_id) REFERENCES asset_assignments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_documents_return FOREIGN KEY (return_id) REFERENCES asset_returns (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_documents_disposal FOREIGN KEY (disposal_id) REFERENCES asset_disposals (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_documents_uploader FOREIGN KEY (uploaded_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_documents_type CHECK (
        document_type IN ('invoice', 'purchase_order', 'warranty', 'amc', 'maintenance', 'handover',
          'return', 'disposal', 'sanitization', 'photo', 'other')
      ),
      CONSTRAINT chk_asset_documents_target CHECK (
        asset_id IS NOT NULL OR procurement_id IS NOT NULL OR warranty_id IS NOT NULL OR amc_contract_id IS NOT NULL
        OR maintenance_request_id IS NOT NULL OR assignment_id IS NOT NULL OR return_id IS NOT NULL
        OR disposal_id IS NOT NULL
      ),
      CONSTRAINT chk_asset_documents_file CHECK (
        file_size_bytes BETWEEN 1 AND 26214400
        AND CHAR_LENGTH(TRIM(original_filename)) > 0
        AND REGEXP_LIKE(storage_key, '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$', 'c')
        AND REGEXP_LIKE(sha256, '^[a-f0-9]{64}$', 'c')
        AND mime_type IN ('application/pdf', 'image/png', 'image/jpeg',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv')
      )
    ) ${TABLE_OPTIONS}
  `);
  for (const event of ['UPDATE', 'DELETE']) {
    await knex.raw('CREATE TRIGGER ?? BEFORE ' + event + ' ON asset_documents FOR EACH ROW ' +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Asset documents are immutable'",
    ['trg_asset_documents_' + event.toLowerCase()]);
  }
  for (const table of ['asset_stocktakes', 'asset_stocktake_items', 'asset_reconciliation_results']) {
    await knex.raw('CREATE TRIGGER ?? BEFORE DELETE ON ?? FOR EACH ROW ' +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Physical verification records cannot be deleted'",
    ['trg_' + table + '_no_delete', table]);
  }

  // --- physical_assets lifecycle guard (PRD §5.7, §5.13, §5.15) --------------------------------
  await knex.raw(`
    CREATE TRIGGER trg_physical_assets_before_update BEFORE UPDATE ON physical_assets FOR EACH ROW
    BEGIN
      ${scopeDeclarations}
      DECLARE has_open_assignment TINYINT DEFAULT 0;
      IF OLD.status = 'disposed' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Disposed assets are read-only';
      END IF;
      IF NEW.asset_code <> OLD.asset_code THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Asset ID cannot change';
      END IF;

      IF OLD.status <> NEW.status AND NOT (
        (OLD.status = 'ordered' AND NEW.status IN ('received', 'in_stock')) OR
        (OLD.status = 'received' AND NEW.status IN ('in_stock', 'available', 'under_inspection')) OR
        (OLD.status = 'in_stock' AND NEW.status IN ('available', 'under_inspection', 'lost', 'retired')) OR
        (OLD.status = 'available' AND NEW.status IN ('assigned', 'in_stock', 'under_inspection', 'under_maintenance',
          'under_repair', 'lost', 'damaged', 'retired')) OR
        (OLD.status = 'assigned' AND NEW.status IN ('available', 'under_inspection', 'under_maintenance',
          'under_repair', 'lost', 'damaged', 'retired')) OR
        (OLD.status = 'under_inspection' AND NEW.status IN ('available', 'in_stock', 'under_maintenance',
          'under_repair', 'damaged', 'retired')) OR
        (OLD.status = 'under_maintenance' AND NEW.status IN ('available', 'assigned', 'under_inspection',
          'under_repair', 'damaged', 'retired')) OR
        (OLD.status = 'under_repair' AND NEW.status IN ('available', 'assigned', 'under_inspection',
          'under_maintenance', 'damaged', 'retired')) OR
        (OLD.status = 'damaged' AND NEW.status IN ('under_inspection', 'under_repair', 'retired')) OR
        (OLD.status = 'lost' AND NEW.status IN ('available', 'under_inspection', 'retired')) OR
        (OLD.status = 'retired' AND NEW.status IN ('in_stock', 'disposed'))
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid physical asset status transition';
      END IF;

      IF OLD.status <> NEW.status THEN
        SELECT COUNT(*) INTO has_open_assignment FROM asset_assignments WHERE open_asset_id = NEW.id;
        IF NEW.status = 'assigned' AND has_open_assignment = 0 THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Record an active assignment before marking an asset assigned';
        END IF;
        IF has_open_assignment > 0 AND NEW.status NOT IN ('assigned', 'under_maintenance', 'under_repair', 'damaged') THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Record a return before changing the status of an assigned asset';
        END IF;
        IF NEW.status = 'disposed' AND NOT EXISTS (
          SELECT 1 FROM asset_disposals WHERE asset_id = NEW.id AND status IN ('approved', 'completed')
        ) THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An approved disposal is required before an asset is disposed';
        END IF;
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
  for (const table of tables) {
    if (await knex.schema.hasTable(table) && await knex(table).first()) {
      throw new Error('Cannot remove verification and document tables while ' + table + ' contains records.');
    }
  }
  await knex.raw('DROP TRIGGER IF EXISTS trg_physical_assets_before_update');
  for (const table of tables) await knex.schema.dropTableIfExists(table);
};
