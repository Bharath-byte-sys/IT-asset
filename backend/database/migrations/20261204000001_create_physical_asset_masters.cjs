'use strict';

// Phase 2 (Physical Asset Management) PRD §5.2–5.4, §5.14 and §6 "Asset Masters".
// Masters only: categories, manufacturers, models, configurable specifications, locations,
// accessory types, depreciation policies and the Asset ID sequence.
// Reuses Phase 1 `users` for actors. Does not touch the Phase 1 software catalog
// (`product_categories`, `products`): physical and subscription workflows stay separate (PRD §3).
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

const TABLE_OPTIONS = 'ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci';
const tables = [
  'asset_code_sequences',
  'depreciation_policies',
  'asset_accessories',
  'asset_locations',
  'model_specifications',
  'asset_models',
  'asset_specification_attributes',
  'manufacturers',
  'asset_categories',
];

exports.up = async function up(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table)) {
      throw new Error(table + ' already exists. Review its schema and migration history.');
    }
  }

  await knex.raw(`
    CREATE TABLE asset_categories (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      parent_category_id INT UNSIGNED NULL,
      category_code VARCHAR(30) NOT NULL,
      category_name VARCHAR(150) NOT NULL,
      description TEXT NULL,
      capitalization_applicable TINYINT(1) NOT NULL DEFAULT 1,
      depreciation_applicable TINYINT(1) NOT NULL DEFAULT 1,
      default_useful_life_months SMALLINT UNSIGNED NULL,
      asset_tracking_required TINYINT(1) NOT NULL DEFAULT 1,
      asset_code_prefix VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'IT',
      status VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_asset_categories_code ((TRIM(category_code))),
      UNIQUE KEY uq_asset_categories_name ((TRIM(category_name))),
      KEY idx_asset_categories_parent (parent_category_id),
      CONSTRAINT fk_asset_categories_parent FOREIGN KEY (parent_category_id) REFERENCES asset_categories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_categories_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_categories_nonblank CHECK (
        CHAR_LENGTH(TRIM(category_code)) > 0 AND CHAR_LENGTH(TRIM(category_name)) > 0
        AND REGEXP_LIKE(asset_code_prefix, '^[A-Z0-9]{1,10}$', 'c')
      ),
      CONSTRAINT chk_asset_categories_flags CHECK (
        capitalization_applicable IN (0, 1) AND depreciation_applicable IN (0, 1) AND asset_tracking_required IN (0, 1)
      ),
      CONSTRAINT chk_asset_categories_life CHECK (default_useful_life_months IS NULL OR default_useful_life_months BETWEEN 1 AND 600),
      CONSTRAINT chk_asset_categories_status CHECK (status IN ('active', 'inactive'))
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE manufacturers (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      manufacturer_code VARCHAR(30) NOT NULL,
      manufacturer_name VARCHAR(150) NOT NULL,
      website VARCHAR(255) NULL,
      contact_email VARCHAR(254) NULL,
      contact_phone VARCHAR(30) NULL,
      support_information TEXT NULL,
      status VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_manufacturers_code ((TRIM(manufacturer_code))),
      UNIQUE KEY uq_manufacturers_name ((TRIM(manufacturer_name))),
      CONSTRAINT chk_manufacturers_nonblank CHECK (
        CHAR_LENGTH(TRIM(manufacturer_code)) > 0 AND CHAR_LENGTH(TRIM(manufacturer_name)) > 0
      ),
      CONSTRAINT chk_manufacturers_status CHECK (status IN ('active', 'inactive'))
    ) ${TABLE_OPTIONS}
  `);

  // Configurable specification attributes per category (PRD §5.4): laptops get processor/RAM/storage,
  // monitors get screen size/resolution/panel type, network gear gets port count/throughput, without
  // fixed columns on the model or asset tables.
  await knex.raw(`
    CREATE TABLE asset_specification_attributes (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      category_id INT UNSIGNED NOT NULL,
      attribute_key VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      attribute_label VARCHAR(120) NOT NULL,
      data_type VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'text',
      unit VARCHAR(20) NULL,
      applies_to VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'both',
      is_required TINYINT(1) NOT NULL DEFAULT 0,
      sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
      status VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_asset_spec_attributes_key (category_id, attribute_key),
      CONSTRAINT fk_asset_spec_attributes_category FOREIGN KEY (category_id) REFERENCES asset_categories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_spec_attributes_key CHECK (REGEXP_LIKE(attribute_key, '^[a-z][a-z0-9_]{0,59}$', 'c')),
      CONSTRAINT chk_asset_spec_attributes_type CHECK (data_type IN ('text', 'number', 'boolean', 'date')),
      CONSTRAINT chk_asset_spec_attributes_applies CHECK (applies_to IN ('model', 'asset', 'both')),
      CONSTRAINT chk_asset_spec_attributes_flags CHECK (is_required IN (0, 1) AND status IN ('active', 'inactive'))
    ) ${TABLE_OPTIONS}
  `);

  // A model is not an asset (PRD §6): 50 Latitude 5450 laptops = 1 model row + 50 physical_assets rows.
  await knex.raw(`
    CREATE TABLE asset_models (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      manufacturer_id INT UNSIGNED NOT NULL,
      category_id INT UNSIGNED NOT NULL,
      model_name VARCHAR(150) NOT NULL,
      model_number VARCHAR(100) NULL,
      product_description TEXT NULL,
      default_warranty_months SMALLINT UNSIGNED NULL,
      lifecycle_status VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_asset_models_name (manufacturer_id, (TRIM(model_name))),
      UNIQUE KEY uq_asset_models_id_manufacturer (id, manufacturer_id),
      UNIQUE KEY uq_asset_models_id_category (id, category_id),
      KEY idx_asset_models_category (category_id),
      CONSTRAINT fk_asset_models_manufacturer FOREIGN KEY (manufacturer_id) REFERENCES manufacturers (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_models_category FOREIGN KEY (category_id) REFERENCES asset_categories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_models_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_models_name CHECK (CHAR_LENGTH(TRIM(model_name)) > 0),
      CONSTRAINT chk_asset_models_warranty CHECK (default_warranty_months IS NULL OR default_warranty_months <= 240),
      CONSTRAINT chk_asset_models_lifecycle CHECK (lifecycle_status IN ('active', 'end_of_sale', 'end_of_life', 'inactive'))
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE model_specifications (
      model_id INT UNSIGNED NOT NULL,
      attribute_id INT UNSIGNED NOT NULL,
      value_text VARCHAR(500) NOT NULL,
      PRIMARY KEY (model_id, attribute_id),
      KEY idx_model_specifications_attribute (attribute_id),
      CONSTRAINT fk_model_specifications_model FOREIGN KEY (model_id) REFERENCES asset_models (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_model_specifications_attribute FOREIGN KEY (attribute_id) REFERENCES asset_specification_attributes (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_locations (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      parent_location_id INT UNSIGNED NULL,
      location_code VARCHAR(30) NOT NULL,
      location_name VARCHAR(150) NOT NULL,
      location_type VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'site',
      address TEXT NULL,
      status VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_asset_locations_code ((TRIM(location_code))),
      KEY idx_asset_locations_parent (parent_location_id),
      CONSTRAINT fk_asset_locations_parent FOREIGN KEY (parent_location_id) REFERENCES asset_locations (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_locations_nonblank CHECK (CHAR_LENGTH(TRIM(location_code)) > 0 AND CHAR_LENGTH(TRIM(location_name)) > 0),
      CONSTRAINT chk_asset_locations_type CHECK (
        location_type IN ('site', 'building', 'floor', 'room', 'store', 'data_center', 'remote', 'other')
      ),
      CONSTRAINT chk_asset_locations_status CHECK (status IN ('active', 'inactive'))
    ) ${TABLE_OPTIONS}
  `);

  // Accessory types issued with an assignment (charger, docking station, mouse) that are not
  // individually tracked physical assets.
  await knex.raw(`
    CREATE TABLE asset_accessories (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      accessory_code VARCHAR(30) NOT NULL,
      accessory_name VARCHAR(150) NOT NULL,
      description TEXT NULL,
      status VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_asset_accessories_code ((TRIM(accessory_code))),
      UNIQUE KEY uq_asset_accessories_name ((TRIM(accessory_name))),
      CONSTRAINT chk_asset_accessories_nonblank CHECK (
        CHAR_LENGTH(TRIM(accessory_code)) > 0 AND CHAR_LENGTH(TRIM(accessory_name)) > 0
      ),
      CONSTRAINT chk_asset_accessories_status CHECK (status IN ('active', 'inactive'))
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE depreciation_policies (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      policy_name VARCHAR(150) NOT NULL,
      category_id INT UNSIGNED NULL,
      method VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'straight_line',
      useful_life_months SMALLINT UNSIGNED NOT NULL,
      residual_value_percent DECIMAL(5,2) NOT NULL DEFAULT 0.00,
      wdv_rate_percent DECIMAL(5,2) NULL,
      frequency VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'monthly',
      financial_year_start_month TINYINT UNSIGNED NOT NULL DEFAULT 4,
      status VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_depreciation_policies_name ((TRIM(policy_name))),
      KEY idx_depreciation_policies_category (category_id),
      CONSTRAINT fk_depreciation_policies_category FOREIGN KEY (category_id) REFERENCES asset_categories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_depreciation_policies_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_depreciation_policies_method CHECK (
        (method = 'straight_line' AND wdv_rate_percent IS NULL)
        OR (method = 'written_down_value' AND wdv_rate_percent > 0 AND wdv_rate_percent <= 100)
      ),
      CONSTRAINT chk_depreciation_policies_values CHECK (
        useful_life_months BETWEEN 1 AND 600 AND residual_value_percent BETWEEN 0 AND 100
        AND financial_year_start_month BETWEEN 1 AND 12
      ),
      CONSTRAINT chk_depreciation_policies_frequency CHECK (frequency IN ('monthly', 'quarterly', 'yearly')),
      CONSTRAINT chk_depreciation_policies_status CHECK (status IN ('active', 'inactive'))
    ) ${TABLE_OPTIONS}
  `);

  // Asset IDs (IT-000001) come from this counter, locked with SELECT ... FOR UPDATE in the
  // registration transaction. Counters only increase and assets cannot be deleted, so an
  // Asset ID is never reused, even after disposal (PRD §5.6, §5.15).
  await knex.raw(`
    CREATE TABLE asset_code_sequences (
      prefix VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
      last_number INT UNSIGNED NOT NULL DEFAULT 0,
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      CONSTRAINT chk_asset_code_sequences_prefix CHECK (REGEXP_LIKE(prefix, '^[A-Z0-9]{1,10}$', 'c'))
    ) ${TABLE_OPTIONS}
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_code_sequences_forward BEFORE UPDATE ON asset_code_sequences FOR EACH ROW
    BEGIN
      IF NEW.last_number < OLD.last_number OR NEW.prefix <> OLD.prefix THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Asset ID sequences can only move forward';
      END IF;
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_code_sequences_no_delete BEFORE DELETE ON asset_code_sequences FOR EACH ROW
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Asset ID sequences cannot be deleted'
  `);
};

exports.down = async function down(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table) && await knex(table).first()) {
      throw new Error('Cannot remove physical asset masters while ' + table + ' contains records.');
    }
  }
  for (const table of tables) await knex.schema.dropTableIfExists(table);
};
