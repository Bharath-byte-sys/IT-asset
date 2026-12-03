'use strict';

// Phase 2 PRD §5.5–5.6, §7 and §6 "Asset Registration".
// physical_assets is the register: one row per individually identifiable item.
// Links to Phase 1: vendors (supplier), users (actors), buh_master / divisions / departments /
// cost_centers (organizational ownership) and employees (custodian).
// The current assigned employee is NOT stored here: it is the open row in asset_assignments
// (next migration), so ownership history can never drift from the register.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

const TABLE_OPTIONS = 'ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci';
const tables = [
  'asset_status_history',
  'asset_cost_history',
  'asset_specifications',
  'physical_assets',
  'asset_purchase_lines',
  'asset_procurements',
];

const ASSET_STATUSES = `'ordered', 'received', 'in_stock', 'available', 'assigned', 'under_inspection',
  'under_maintenance', 'under_repair', 'lost', 'damaged', 'retired', 'disposed'`;

// Same derivation as Phase 1 subscriptions: a department fixes its division and BUH.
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

async function immutable(knex, table, label, events = ['UPDATE', 'DELETE']) {
  for (const event of events) {
    await knex.raw('CREATE TRIGGER ?? BEFORE ' + event + ' ON ?? FOR EACH ROW ' +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '" + label + " cannot be changed or deleted'",
    ['trg_' + table + '_no_' + event.toLowerCase(), table]);
  }
}

exports.up = async function up(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table)) {
      throw new Error(table + ' already exists. Review its schema and migration history.');
    }
  }

  await knex.raw(`
    CREATE TABLE asset_procurements (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      procurement_reference VARCHAR(60) NULL,
      vendor_id INT UNSIGNED NOT NULL,
      purchase_order_number VARCHAR(60) NULL,
      invoice_number VARCHAR(60) NULL,
      invoice_date DATE NULL,
      purchase_date DATE NOT NULL,
      currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'INR',
      subtotal_amount DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      total_amount DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      purchased_by_user_id INT UNSIGNED NULL,
      status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'draft',
      posted_at DATETIME(3) NULL,
      notes TEXT NULL,
      created_by INT UNSIGNED NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_asset_procurements_reference (procurement_reference),
      UNIQUE KEY uq_asset_procurements_vendor_invoice (vendor_id, (TRIM(invoice_number))),
      KEY idx_asset_procurements_purchase_date (purchase_date, id),
      CONSTRAINT fk_asset_procurements_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_procurements_purchased_by FOREIGN KEY (purchased_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_procurements_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_procurements_amounts CHECK (
        subtotal_amount >= 0 AND tax_amount >= 0 AND total_amount = subtotal_amount + tax_amount
      ),
      CONSTRAINT chk_asset_procurements_currency CHECK (REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c')),
      CONSTRAINT chk_asset_procurements_status CHECK (
        (status = 'draft' AND posted_at IS NULL) OR (status = 'posted' AND posted_at IS NOT NULL) OR status = 'cancelled'
      ),
      CONSTRAINT chk_asset_procurements_status_value CHECK (status IN ('draft', 'posted', 'cancelled'))
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_purchase_lines (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      procurement_id INT UNSIGNED NOT NULL,
      line_number SMALLINT UNSIGNED NOT NULL,
      category_id INT UNSIGNED NOT NULL,
      model_id INT UNSIGNED NULL,
      description VARCHAR(255) NULL,
      quantity INT UNSIGNED NOT NULL,
      unit_cost DECIMAL(18,2) NOT NULL,
      tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      line_total DECIMAL(18,2) NOT NULL,
      UNIQUE KEY uq_asset_purchase_lines_number (procurement_id, line_number),
      UNIQUE KEY uq_asset_purchase_lines_id_procurement (id, procurement_id),
      KEY idx_asset_purchase_lines_category (category_id),
      KEY idx_asset_purchase_lines_model (model_id, category_id),
      CONSTRAINT fk_asset_purchase_lines_procurement FOREIGN KEY (procurement_id) REFERENCES asset_procurements (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_purchase_lines_category FOREIGN KEY (category_id) REFERENCES asset_categories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_purchase_lines_model FOREIGN KEY (model_id, category_id) REFERENCES asset_models (id, category_id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_purchase_lines_amounts CHECK (
        quantity > 0 AND unit_cost >= 0 AND tax_amount >= 0 AND line_total = quantity * unit_cost + tax_amount
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE physical_assets (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      -- Section A: identification
      asset_code VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      asset_name VARCHAR(200) NOT NULL,
      category_id INT UNSIGNED NOT NULL,
      manufacturer_id INT UNSIGNED NOT NULL,
      model_id INT UNSIGNED NOT NULL,
      serial_number VARCHAR(100) NULL,
      service_tag VARCHAR(100) NULL,
      internal_tag_number VARCHAR(60) NULL,
      barcode_value VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NULL,
      description TEXT NULL,
      -- Section B: technical (category-specific values live in asset_specifications)
      mac_address VARCHAR(17) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ip_address VARCHAR(45) CHARACTER SET ascii COLLATE ascii_bin NULL,
      configuration TEXT NULL,
      -- Section C: procurement and money (PRD §7 keeps purchase cost apart from book value)
      procurement_id INT UNSIGNED NULL,
      purchase_line_id INT UNSIGNED NULL,
      vendor_id INT UNSIGNED NULL,
      purchase_order_number VARCHAR(60) NULL,
      invoice_number VARCHAR(60) NULL,
      purchase_date DATE NULL,
      currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'INR',
      purchase_cost DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      capitalized_cost DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      purchased_by_user_id INT UNSIGNED NULL,
      -- Section D: organizational ownership (Phase 1 masters)
      buh_id INT UNSIGNED NULL,
      division_id INT UNSIGNED NULL,
      department_id INT UNSIGNED NULL,
      cost_center_id INT UNSIGNED NULL,
      custodian_employee_id INT UNSIGNED NULL,
      location_id INT UNSIGNED NULL,
      -- Section E: lifecycle
      status VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'in_stock',
      asset_condition VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'new',
      capitalization_status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
      depreciation_policy_id INT UNSIGNED NULL,
      depreciation_method VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
      useful_life_months SMALLINT UNSIGNED NULL,
      residual_value DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      depreciation_start_date DATE NULL,
      disposal_date DATE NULL,
      notes TEXT NULL,
      created_by INT UNSIGNED NOT NULL,
      updated_by INT UNSIGNED NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_physical_assets_code (asset_code),
      UNIQUE KEY uq_physical_assets_serial (manufacturer_id, (UPPER(TRIM(serial_number)))),
      UNIQUE KEY uq_physical_assets_internal_tag ((TRIM(internal_tag_number))),
      UNIQUE KEY uq_physical_assets_barcode (barcode_value),
      KEY idx_physical_assets_serial_search (serial_number),
      KEY idx_physical_assets_service_tag (service_tag),
      KEY idx_physical_assets_status (status, id),
      KEY idx_physical_assets_category (category_id, status),
      KEY idx_physical_assets_model (model_id, manufacturer_id),
      KEY idx_physical_assets_model_category (model_id, category_id),
      KEY idx_physical_assets_scope (buh_id, division_id, department_id),
      KEY idx_physical_assets_division (division_id),
      KEY idx_physical_assets_department (department_id),
      KEY idx_physical_assets_cost_center (cost_center_id, department_id),
      KEY idx_physical_assets_location (location_id),
      KEY idx_physical_assets_custodian (custodian_employee_id),
      KEY idx_physical_assets_purchase_date (purchase_date, id),
      KEY idx_physical_assets_purchase_line (purchase_line_id, procurement_id),
      CONSTRAINT fk_physical_assets_category FOREIGN KEY (category_id) REFERENCES asset_categories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_manufacturer FOREIGN KEY (manufacturer_id) REFERENCES manufacturers (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_model_manufacturer FOREIGN KEY (model_id, manufacturer_id)
        REFERENCES asset_models (id, manufacturer_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_model_category FOREIGN KEY (model_id, category_id)
        REFERENCES asset_models (id, category_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_procurement FOREIGN KEY (procurement_id) REFERENCES asset_procurements (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_purchase_line FOREIGN KEY (purchase_line_id, procurement_id)
        REFERENCES asset_purchase_lines (id, procurement_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_purchased_by FOREIGN KEY (purchased_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_buh FOREIGN KEY (buh_id) REFERENCES buh_master (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_division FOREIGN KEY (division_id) REFERENCES divisions (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_department FOREIGN KEY (department_id) REFERENCES departments (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_cost_center FOREIGN KEY (cost_center_id, department_id)
        REFERENCES cost_centers (id, department_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_custodian FOREIGN KEY (custodian_employee_id) REFERENCES employees (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_location FOREIGN KEY (location_id) REFERENCES asset_locations (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_depreciation_policy FOREIGN KEY (depreciation_policy_id)
        REFERENCES depreciation_policies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_physical_assets_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_physical_assets_identity CHECK (
        CHAR_LENGTH(TRIM(asset_name)) > 0
        AND REGEXP_LIKE(asset_code, '^[A-Z0-9]{1,10}-[0-9]{4,10}$', 'c')
        AND (serial_number IS NULL OR CHAR_LENGTH(TRIM(serial_number)) > 0)
      ),
      CONSTRAINT chk_physical_assets_mac CHECK (
        mac_address IS NULL OR REGEXP_LIKE(mac_address, '^([0-9A-F]{2}[:-]){5}[0-9A-F]{2}$', 'c')
      ),
      CONSTRAINT chk_physical_assets_money CHECK (
        purchase_cost >= 0 AND tax_amount >= 0 AND capitalized_cost >= 0
        AND residual_value >= 0 AND residual_value <= capitalized_cost
        AND REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c')
      ),
      CONSTRAINT chk_physical_assets_links CHECK (
        (purchase_line_id IS NULL OR procurement_id IS NOT NULL)
        AND (cost_center_id IS NULL OR department_id IS NOT NULL)
      ),
      CONSTRAINT chk_physical_assets_status CHECK (status IN (${ASSET_STATUSES})),
      CONSTRAINT chk_physical_assets_condition CHECK (asset_condition IN ('new', 'good', 'fair', 'poor', 'damaged')),
      CONSTRAINT chk_physical_assets_capitalization CHECK (
        capitalization_status IN ('pending', 'capitalized', 'not_capitalized')
      ),
      CONSTRAINT chk_physical_assets_depreciation CHECK (
        (depreciation_method IS NULL OR depreciation_method IN ('straight_line', 'written_down_value'))
        AND (useful_life_months IS NULL OR useful_life_months BETWEEN 1 AND 600)
      ),
      CONSTRAINT chk_physical_assets_disposal CHECK (
        (status = 'disposed' AND disposal_date IS NOT NULL) OR (status <> 'disposed' AND disposal_date IS NULL)
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_specifications (
      asset_id INT UNSIGNED NOT NULL,
      attribute_id INT UNSIGNED NOT NULL,
      value_text VARCHAR(500) NOT NULL,
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      PRIMARY KEY (asset_id, attribute_id),
      KEY idx_asset_specifications_attribute (attribute_id),
      CONSTRAINT fk_asset_specifications_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_specifications_attribute FOREIGN KEY (attribute_id) REFERENCES asset_specification_attributes (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT
    ) ${TABLE_OPTIONS}
  `);

  // Append-only history of the capitalized cost (initial registration, upgrades, corrections).
  // Posted purchase history is never edited; adjustments are new rows (PRD §4.2 restrictions).
  await knex.raw(`
    CREATE TABLE asset_cost_history (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      asset_id INT UNSIGNED NOT NULL,
      change_type VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      amount_delta DECIMAL(18,2) NOT NULL,
      capitalized_cost_after DECIMAL(18,2) NOT NULL,
      currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      effective_date DATE NOT NULL,
      reason VARCHAR(400) NULL,
      actor_user_id INT UNSIGNED NOT NULL,
      recorded_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      KEY idx_asset_cost_history_asset (asset_id, effective_date, id),
      CONSTRAINT fk_asset_cost_history_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_cost_history_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_cost_history_type CHECK (
        change_type IN ('initial', 'upgrade', 'capitalization', 'impairment', 'correction')
      ),
      CONSTRAINT chk_asset_cost_history_after CHECK (capitalized_cost_after >= 0)
    ) ${TABLE_OPTIONS}
  `);

  // Every status change, written by triggers so the lifecycle history is complete (PRD §5.13).
  // The application sets @app_user_id and @asset_status_reason on the connection before a change.
  await knex.raw(`
    CREATE TABLE asset_status_history (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      asset_id INT UNSIGNED NOT NULL,
      from_status VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
      to_status VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      reason VARCHAR(400) NULL,
      actor_user_id INT UNSIGNED NULL,
      changed_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      KEY idx_asset_status_history_asset (asset_id, changed_at, id),
      KEY idx_asset_status_history_status (to_status, changed_at),
      CONSTRAINT fk_asset_status_history_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_status_history_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TRIGGER trg_physical_assets_before_insert BEFORE INSERT ON physical_assets FOR EACH ROW
    BEGIN
      ${scopeDeclarations}
      IF NEW.status NOT IN ('ordered', 'received', 'in_stock', 'available') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A new asset must start as ordered, received, in_stock or available';
      END IF;
      ${deriveScope}
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_physical_assets_status_history_insert AFTER INSERT ON physical_assets FOR EACH ROW
      INSERT INTO asset_status_history (asset_id, from_status, to_status, reason, actor_user_id)
      VALUES (NEW.id, NULL, NEW.status, COALESCE(@asset_status_reason, 'Registered'), NEW.created_by)
  `);
  await knex.raw(`
    CREATE TRIGGER trg_physical_assets_status_history_update AFTER UPDATE ON physical_assets FOR EACH ROW
    BEGIN
      IF NOT (OLD.status <=> NEW.status) THEN
        INSERT INTO asset_status_history (asset_id, from_status, to_status, reason, actor_user_id)
        VALUES (NEW.id, OLD.status, NEW.status, @asset_status_reason, COALESCE(@app_user_id, NEW.updated_by));
      END IF;
    END
  `);
  // Physical assets are never deleted: Asset IDs are not reused and history stays intact.
  await immutable(knex, 'physical_assets', 'Physical assets', ['DELETE']);
  await immutable(knex, 'asset_cost_history', 'Asset cost history');
  await immutable(knex, 'asset_status_history', 'Asset status history');

  // Posted procurement is locked; corrections go to asset_cost_history.
  await knex.raw(`
    CREATE TRIGGER trg_asset_procurements_posted_lock BEFORE UPDATE ON asset_procurements FOR EACH ROW
    BEGIN
      IF OLD.status IN ('posted', 'cancelled') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Posted or cancelled procurement cannot be changed';
      END IF;
    END
  `);
  await immutable(knex, 'asset_procurements', 'Procurement records', ['DELETE']);
  for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    const row = event === 'DELETE' ? 'OLD' : 'NEW';
    await knex.raw(`
      CREATE TRIGGER trg_asset_purchase_lines_posted_${event.toLowerCase()} BEFORE ${event} ON asset_purchase_lines FOR EACH ROW
      BEGIN
        IF EXISTS (SELECT 1 FROM asset_procurements WHERE id = ${row}.procurement_id AND status <> 'draft') THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Lines of posted or cancelled procurement cannot be changed';
        END IF;
      END
    `);
  }
};

exports.down = async function down(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table) && await knex(table).first()) {
      throw new Error('Cannot remove the physical asset register while ' + table + ' contains records.');
    }
  }
  for (const table of tables) await knex.schema.dropTableIfExists(table);
};
