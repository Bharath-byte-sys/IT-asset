'use strict';

// Phase 2 PRD §5.11–5.12 and §6 "Warranty & Maintenance".
// Links to Phase 1: vendors (warranty provider, AMC vendor, service provider), users (technician,
// actors) and employees (reporter).
// Warranty dates live only in asset_warranties (one or more per asset over its life), not on
// physical_assets, so expiry reports read one source of truth.
// Repair cost is SUM(maintenance_costs.amount); maintenance_parts records what was replaced,
// without a price, so parts are never counted twice.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

const TABLE_OPTIONS = 'ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci';
const tables = [
  'maintenance_costs',
  'maintenance_parts',
  'maintenance_history',
  'maintenance_requests',
  'asset_amc_contract_assets',
  'asset_amc_contracts',
  'asset_warranties',
];

const MAINTENANCE_STATUSES = `'reported', 'assigned', 'in_progress', 'awaiting_parts', 'awaiting_vendor',
  'resolved', 'closed', 'rejected'`;

exports.up = async function up(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table)) {
      throw new Error(table + ' already exists. Review its schema and migration history.');
    }
  }

  await knex.raw(`
    CREATE TABLE asset_warranties (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      asset_id INT UNSIGNED NOT NULL,
      warranty_type VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'manufacturer',
      provider_name VARCHAR(150) NOT NULL,
      provider_vendor_id INT UNSIGNED NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      warranty_reference VARCHAR(100) NULL,
      support_contact VARCHAR(255) NULL,
      coverage_notes VARCHAR(1000) NULL,
      status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_by INT UNSIGNED NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      KEY idx_asset_warranties_asset (asset_id, end_date),
      KEY idx_asset_warranties_expiry (status, end_date, asset_id),
      KEY idx_asset_warranties_vendor (provider_vendor_id),
      CONSTRAINT fk_asset_warranties_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_warranties_vendor FOREIGN KEY (provider_vendor_id) REFERENCES vendors (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_warranties_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_warranties_type CHECK (
        warranty_type IN ('manufacturer', 'extended', 'vendor', 'onsite', 'accidental', 'other')
      ),
      CONSTRAINT chk_asset_warranties_dates CHECK (end_date >= start_date),
      CONSTRAINT chk_asset_warranties_provider CHECK (CHAR_LENGTH(TRIM(provider_name)) > 0),
      -- Expiry is computed from end_date; status only marks records that no longer apply.
      CONSTRAINT chk_asset_warranties_status CHECK (status IN ('active', 'superseded', 'void'))
    ) ${TABLE_OPTIONS}
  `);

  // One AMC contract usually covers many assets, so coverage is a separate link table.
  await knex.raw(`
    CREATE TABLE asset_amc_contracts (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      vendor_id INT UNSIGNED NOT NULL,
      contract_reference VARCHAR(100) NOT NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      renewal_date DATE NULL,
      contract_value DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'INR',
      coverage_details TEXT NULL,
      service_frequency VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'quarterly',
      status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'draft',
      renewed_from_contract_id INT UNSIGNED NULL,
      created_by INT UNSIGNED NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_asset_amc_contracts_reference (vendor_id, (TRIM(contract_reference))),
      KEY idx_asset_amc_contracts_dates (status, end_date),
      KEY idx_asset_amc_contracts_renewal (renewal_date),
      KEY idx_asset_amc_contracts_renewed_from (renewed_from_contract_id),
      CONSTRAINT fk_asset_amc_contracts_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_amc_contracts_renewed_from FOREIGN KEY (renewed_from_contract_id) REFERENCES asset_amc_contracts (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_amc_contracts_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_amc_contracts_dates CHECK (end_date >= start_date),
      CONSTRAINT chk_asset_amc_contracts_value CHECK (contract_value >= 0 AND REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c')),
      CONSTRAINT chk_asset_amc_contracts_frequency CHECK (
        service_frequency IN ('monthly', 'quarterly', 'half_yearly', 'yearly', 'on_call')
      ),
      CONSTRAINT chk_asset_amc_contracts_status CHECK (
        status IN ('draft', 'active', 'expired', 'terminated', 'renewed')
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_amc_contract_assets (
      amc_contract_id INT UNSIGNED NOT NULL,
      asset_id INT UNSIGNED NOT NULL,
      covered_from DATE NOT NULL,
      covered_to DATE NOT NULL,
      allocated_value DECIMAL(18,2) NULL,
      PRIMARY KEY (amc_contract_id, asset_id),
      KEY idx_asset_amc_contract_assets_asset (asset_id, covered_to),
      CONSTRAINT fk_asset_amc_contract_assets_contract FOREIGN KEY (amc_contract_id) REFERENCES asset_amc_contracts (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_amc_contract_assets_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_amc_contract_assets_dates CHECK (covered_to >= covered_from),
      CONSTRAINT chk_asset_amc_contract_assets_value CHECK (allocated_value IS NULL OR allocated_value >= 0)
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE maintenance_requests (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      ticket_number VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      asset_id INT UNSIGNED NOT NULL,
      maintenance_type VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'repair',
      issue_category VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      issue_description TEXT NOT NULL,
      reported_by_employee_id INT UNSIGNED NULL,
      reported_by_user_id INT UNSIGNED NULL,
      reported_at DATETIME(3) NOT NULL,
      assigned_technician_user_id INT UNSIGNED NULL,
      service_provider_vendor_id INT UNSIGNED NULL,
      warranty_id INT UNSIGNED NULL,
      amc_contract_id INT UNSIGNED NULL,
      is_warranty_claim TINYINT(1) NOT NULL DEFAULT 0,
      asset_status_before VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
      repair_started_at DATETIME(3) NULL,
      repair_completed_at DATETIME(3) NULL,
      resolution_remarks TEXT NULL,
      status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'reported',
      created_by INT UNSIGNED NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      updated_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      open_asset_id INT UNSIGNED GENERATED ALWAYS AS (
        CASE WHEN status NOT IN ('resolved', 'closed', 'rejected') THEN asset_id END
      ) STORED,
      UNIQUE KEY uq_maintenance_requests_ticket (ticket_number),
      UNIQUE KEY uq_maintenance_requests_open (open_asset_id),
      KEY idx_maintenance_requests_asset (asset_id, reported_at, id),
      KEY idx_maintenance_requests_status (status, reported_at),
      KEY idx_maintenance_requests_technician (assigned_technician_user_id),
      KEY idx_maintenance_requests_vendor (service_provider_vendor_id),
      KEY idx_maintenance_requests_warranty (warranty_id),
      KEY idx_maintenance_requests_amc (amc_contract_id),
      CONSTRAINT fk_maintenance_requests_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_requests_reporter_employee FOREIGN KEY (reported_by_employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_requests_reporter_user FOREIGN KEY (reported_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_requests_technician FOREIGN KEY (assigned_technician_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_requests_vendor FOREIGN KEY (service_provider_vendor_id) REFERENCES vendors (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_requests_warranty FOREIGN KEY (warranty_id) REFERENCES asset_warranties (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_requests_amc FOREIGN KEY (amc_contract_id) REFERENCES asset_amc_contracts (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_requests_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_maintenance_requests_ticket CHECK (CHAR_LENGTH(TRIM(ticket_number)) > 0),
      CONSTRAINT chk_maintenance_requests_type CHECK (maintenance_type IN ('repair', 'preventive', 'inspection')),
      CONSTRAINT chk_maintenance_requests_category CHECK (
        issue_category IN ('hardware', 'software', 'physical_damage', 'performance', 'battery', 'display',
          'network', 'preventive', 'other')
      ),
      CONSTRAINT chk_maintenance_requests_reporter CHECK (
        reported_by_employee_id IS NOT NULL OR reported_by_user_id IS NOT NULL
      ),
      CONSTRAINT chk_maintenance_requests_claim CHECK (
        is_warranty_claim IN (0, 1) AND (is_warranty_claim = 0 OR warranty_id IS NOT NULL)
      ),
      CONSTRAINT chk_maintenance_requests_dates CHECK (
        (repair_completed_at IS NULL OR repair_started_at IS NOT NULL)
        AND (repair_completed_at IS NULL OR repair_completed_at >= repair_started_at)
      ),
      CONSTRAINT chk_maintenance_requests_status CHECK (status IN (${MAINTENANCE_STATUSES}))
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE maintenance_history (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      maintenance_request_id BIGINT UNSIGNED NOT NULL,
      from_status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
      to_status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      remarks VARCHAR(1000) NULL,
      actor_user_id INT UNSIGNED NULL,
      occurred_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      KEY idx_maintenance_history_request (maintenance_request_id, occurred_at, id),
      CONSTRAINT fk_maintenance_history_request FOREIGN KEY (maintenance_request_id) REFERENCES maintenance_requests (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_history_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE maintenance_parts (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      maintenance_request_id BIGINT UNSIGNED NOT NULL,
      part_name VARCHAR(150) NOT NULL,
      part_number VARCHAR(100) NULL,
      quantity SMALLINT UNSIGNED NOT NULL DEFAULT 1,
      old_serial_number VARCHAR(100) NULL,
      new_serial_number VARCHAR(100) NULL,
      covered_by_warranty TINYINT(1) NOT NULL DEFAULT 0,
      remarks VARCHAR(400) NULL,
      recorded_by_user_id INT UNSIGNED NOT NULL,
      recorded_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      KEY idx_maintenance_parts_request (maintenance_request_id),
      CONSTRAINT fk_maintenance_parts_request FOREIGN KEY (maintenance_request_id) REFERENCES maintenance_requests (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_parts_recorded_by FOREIGN KEY (recorded_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_maintenance_parts_values CHECK (
        CHAR_LENGTH(TRIM(part_name)) > 0 AND quantity > 0 AND covered_by_warranty IN (0, 1)
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE maintenance_costs (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      maintenance_request_id BIGINT UNSIGNED NOT NULL,
      asset_id INT UNSIGNED NOT NULL,
      cost_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      amount DECIMAL(18,2) NOT NULL,
      tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'INR',
      vendor_id INT UNSIGNED NULL,
      invoice_number VARCHAR(60) NULL,
      incurred_on DATE NOT NULL,
      recovered_from_warranty TINYINT(1) NOT NULL DEFAULT 0,
      recorded_by_user_id INT UNSIGNED NOT NULL,
      recorded_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      KEY idx_maintenance_costs_request (maintenance_request_id),
      KEY idx_maintenance_costs_asset (asset_id, incurred_on),
      KEY idx_maintenance_costs_period (incurred_on, asset_id),
      KEY idx_maintenance_costs_vendor (vendor_id),
      CONSTRAINT fk_maintenance_costs_request FOREIGN KEY (maintenance_request_id) REFERENCES maintenance_requests (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_costs_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_costs_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_maintenance_costs_recorded_by FOREIGN KEY (recorded_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_maintenance_costs_type CHECK (
        cost_type IN ('labour', 'parts', 'service_charge', 'logistics', 'other')
      ),
      CONSTRAINT chk_maintenance_costs_amount CHECK (
        amount >= 0 AND tax_amount >= 0 AND recovered_from_warranty IN (0, 1)
        AND REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c')
      )
    ) ${TABLE_OPTIONS}
  `);

  // maintenance_costs.asset_id must match the request's asset.
  await knex.raw(`
    CREATE TRIGGER trg_maintenance_costs_asset BEFORE INSERT ON maintenance_costs FOR EACH ROW
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM maintenance_requests WHERE id = NEW.maintenance_request_id AND asset_id = NEW.asset_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Maintenance cost asset must match its request';
      END IF;
    END
  `);

  await knex.raw(`
    CREATE TRIGGER trg_maintenance_requests_before_update BEFORE UPDATE ON maintenance_requests FOR EACH ROW
    BEGIN
      IF OLD.status IN ('closed', 'rejected') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Closed or rejected maintenance requests are immutable';
      END IF;
      IF NEW.asset_id <> OLD.asset_id OR NEW.ticket_number <> OLD.ticket_number THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Maintenance ticket and asset cannot change';
      END IF;
      IF OLD.status <> NEW.status AND NOT (
        (OLD.status = 'reported' AND NEW.status IN ('assigned', 'in_progress', 'rejected')) OR
        (OLD.status = 'assigned' AND NEW.status IN ('in_progress', 'awaiting_parts', 'awaiting_vendor', 'rejected')) OR
        (OLD.status = 'in_progress' AND NEW.status IN ('awaiting_parts', 'awaiting_vendor', 'resolved')) OR
        (OLD.status = 'awaiting_parts' AND NEW.status IN ('in_progress', 'awaiting_vendor', 'resolved')) OR
        (OLD.status = 'awaiting_vendor' AND NEW.status IN ('in_progress', 'awaiting_parts', 'resolved')) OR
        (OLD.status = 'resolved' AND NEW.status IN ('closed', 'in_progress'))
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid maintenance status transition';
      END IF;
      SET NEW.updated_at = UTC_TIMESTAMP(3);
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_maintenance_requests_history_insert AFTER INSERT ON maintenance_requests FOR EACH ROW
      INSERT INTO maintenance_history (maintenance_request_id, from_status, to_status, remarks, actor_user_id)
      VALUES (NEW.id, NULL, NEW.status, 'Reported', NEW.created_by)
  `);
  await knex.raw(`
    CREATE TRIGGER trg_maintenance_requests_history_update AFTER UPDATE ON maintenance_requests FOR EACH ROW
    BEGIN
      IF OLD.status <> NEW.status THEN
        INSERT INTO maintenance_history (maintenance_request_id, from_status, to_status, remarks, actor_user_id)
        VALUES (NEW.id, OLD.status, NEW.status, @maintenance_remarks, @app_user_id);
      END IF;
    END
  `);

  for (const [table, label, events] of [
    ['maintenance_requests', 'Maintenance requests', ['DELETE']],
    ['maintenance_history', 'Maintenance history', ['UPDATE', 'DELETE']],
    ['maintenance_costs', 'Maintenance costs', ['UPDATE', 'DELETE']],
    ['maintenance_parts', 'Maintenance parts', ['DELETE']],
    ['asset_warranties', 'Asset warranties', ['DELETE']],
    ['asset_amc_contracts', 'AMC contracts', ['DELETE']],
  ]) {
    for (const event of events) {
      await knex.raw('CREATE TRIGGER ?? BEFORE ' + event + ' ON ?? FOR EACH ROW ' +
        "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '" + label + " cannot be changed or deleted'",
      ['trg_' + table + '_no_' + event.toLowerCase(), table]);
    }
  }
};

exports.down = async function down(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table) && await knex(table).first()) {
      throw new Error('Cannot remove warranty and maintenance tables while ' + table + ' contains records.');
    }
  }
  for (const table of tables) await knex.schema.dropTableIfExists(table);
};
