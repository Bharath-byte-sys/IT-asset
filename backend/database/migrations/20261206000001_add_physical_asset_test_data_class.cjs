'use strict';

// Phase 2: isolates fictional SAMPLE / TEST hardware and its test assignments from genuine custody.
// Adds a data_class column to physical_assets and asset_assignments (no new tables) and database guards:
//  - an asset is sample_test only when it carries both sample markers ([SAMPLE DATA] notes and a DEMO- serial);
//  - an asset's data class never changes after registration;
//  - an assignment always inherits its asset's data class (a client cannot choose it) and keeps it for life;
//  - test custody can never be listed on an official employee exit clearance.
// Existing rows: assets with both sample markers become sample_test; every other row stays official.
const SAMPLE_CONDITION = "notes LIKE '[SAMPLE DATA]%' AND serial_number LIKE 'DEMO-%'";

exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE physical_assets
      ADD COLUMN data_class VARCHAR(20) NOT NULL DEFAULT 'official' AFTER notes
  `);
  await knex.raw(`
    ALTER TABLE asset_assignments
      ADD COLUMN data_class VARCHAR(20) NOT NULL DEFAULT 'official' AFTER status
  `);
  await knex.raw(`UPDATE physical_assets SET data_class = 'sample_test' WHERE ${SAMPLE_CONDITION}`);
  await knex.raw(`
    ALTER TABLE physical_assets
      ADD CONSTRAINT chk_physical_assets_data_class CHECK (
        data_class = 'official' OR (data_class = 'sample_test' AND ${SAMPLE_CONDITION})
      ),
      ADD INDEX idx_physical_assets_data_class (data_class)
  `);
  await knex.raw(`
    ALTER TABLE asset_assignments
      ADD CONSTRAINT chk_asset_assignments_data_class CHECK (data_class IN ('official', 'sample_test')),
      ADD INDEX idx_asset_assignments_data_class (data_class, employee_id)
  `);

  await knex.raw(`
    CREATE TRIGGER trg_physical_assets_data_class_guard BEFORE UPDATE ON physical_assets FOR EACH ROW
    FOLLOWS trg_physical_assets_before_update
    BEGIN
      IF NEW.data_class <> OLD.data_class THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An asset data class cannot change after registration';
      END IF;
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_assignments_data_class BEFORE INSERT ON asset_assignments FOR EACH ROW
    FOLLOWS trg_asset_assignments_before_insert
    BEGIN
      DECLARE v_class VARCHAR(20) DEFAULT NULL;
      SELECT data_class INTO v_class FROM physical_assets WHERE id = NEW.asset_id;
      SET NEW.data_class = COALESCE(v_class, 'official');
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_assignments_data_class_guard BEFORE UPDATE ON asset_assignments FOR EACH ROW
    FOLLOWS trg_asset_assignments_before_update
    BEGIN
      IF NEW.data_class <> OLD.data_class THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An assignment data class cannot change';
      END IF;
    END
  `);
  for (const event of ['INSERT', 'UPDATE']) {
    await knex.raw(`
      CREATE TRIGGER trg_employee_asset_clearance_items_official_${event.toLowerCase()} BEFORE ${event} ON employee_asset_clearance_items
      FOR EACH ROW
      BEGIN
        IF EXISTS (SELECT 1 FROM physical_assets WHERE id = NEW.asset_id AND data_class <> 'official')
          OR EXISTS (SELECT 1 FROM asset_assignments WHERE id = NEW.assignment_id AND data_class <> 'official') THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Sample or test custody cannot appear on an employee exit clearance';
        END IF;
      END
    `);
  }
};

exports.down = async function down(knex) {
  for (const name of ['trg_employee_asset_clearance_items_official_update', 'trg_employee_asset_clearance_items_official_insert',
    'trg_asset_assignments_data_class_guard', 'trg_asset_assignments_data_class', 'trg_physical_assets_data_class_guard']) {
    await knex.raw('DROP TRIGGER IF EXISTS ' + name);
  }
  await knex.raw(`ALTER TABLE asset_assignments DROP CHECK chk_asset_assignments_data_class,
    DROP INDEX idx_asset_assignments_data_class, DROP COLUMN data_class`);
  await knex.raw(`ALTER TABLE physical_assets DROP CHECK chk_physical_assets_data_class,
    DROP INDEX idx_physical_assets_data_class, DROP COLUMN data_class`);
};
