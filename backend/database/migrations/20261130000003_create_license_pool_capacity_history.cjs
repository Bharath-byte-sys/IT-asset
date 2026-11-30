'use strict';

// PRD §5.12: License Utilization and Unused License reports must support a date filter.
// subscription_license_pools only holds the current capacity, so record an effective-dated
// capacity and status history. Triggers capture every pool insert and every capacity or status
// change in the same transaction, which covers setup, capacity revision and renewal.
//
// Baseline evidence: a pool whose row was never updated (created_at = updated_at) provably held its
// current capacity and status since creation. Any other pool is recorded from this migration onward,
// and earlier dates are reported as having no capacity evidence rather than an invented value.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

const table = 'license_pool_capacity_history';
const triggers = {
  poolInsert: 'trg_license_pools_capacity_history_insert',
  poolUpdate: 'trg_license_pools_capacity_history_update',
  historyUpdate: 'trg_license_pool_capacity_history_close_only',
  historyDelete: 'trg_license_pool_capacity_history_no_delete',
};

exports.up = async function up(knex) {
  if (await knex.schema.hasTable(table)) {
    throw new Error(table + ' already exists. Review its schema and migration history.');
  }
  await knex.raw(`
    CREATE TABLE ${table} (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      license_pool_id INT UNSIGNED NOT NULL,
      purchased_quantity INT UNSIGNED NOT NULL,
      status VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      effective_from DATETIME(3) NOT NULL,
      effective_to DATETIME(3) NULL,
      source VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      recorded_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      open_pool_id INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN effective_to IS NULL THEN license_pool_id END) STORED,
      PRIMARY KEY (id),
      UNIQUE KEY uq_pool_capacity_history_open (open_pool_id),
      KEY idx_pool_capacity_history_effective (license_pool_id, effective_from, effective_to),
      CONSTRAINT fk_pool_capacity_history_pool FOREIGN KEY (license_pool_id) REFERENCES subscription_license_pools (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_pool_capacity_history_status CHECK (status IN ('active', 'inactive')),
      CONSTRAINT chk_pool_capacity_history_source CHECK (source IN ('baseline', 'created', 'changed')),
      CONSTRAINT chk_pool_capacity_history_window CHECK (effective_to IS NULL OR effective_to >= effective_from)
    ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);

  try {
    await knex.raw(`
      INSERT INTO ${table} (license_pool_id, purchased_quantity, status, effective_from, source)
      SELECT p.id, p.purchased_quantity, p.status,
        CASE WHEN p.created_at = p.updated_at THEN p.created_at ELSE UTC_TIMESTAMP(3) END, 'baseline'
      FROM subscription_license_pools p
    `);

    await knex.raw(`
      CREATE TRIGGER ${triggers.poolInsert} AFTER INSERT ON subscription_license_pools FOR EACH ROW
      BEGIN
        INSERT INTO ${table} (license_pool_id, purchased_quantity, status, effective_from, source)
        VALUES (NEW.id, NEW.purchased_quantity, NEW.status, UTC_TIMESTAMP(3), 'created');
      END
    `);

    await knex.raw(`
      CREATE TRIGGER ${triggers.poolUpdate} AFTER UPDATE ON subscription_license_pools FOR EACH ROW
      BEGIN
        IF NEW.purchased_quantity <> OLD.purchased_quantity OR NOT (CAST(NEW.status AS BINARY) <=> CAST(OLD.status AS BINARY)) THEN
          UPDATE ${table} SET effective_to = UTC_TIMESTAMP(3)
            WHERE open_pool_id = NEW.id;
          INSERT INTO ${table} (license_pool_id, purchased_quantity, status, effective_from, source)
          VALUES (NEW.id, NEW.purchased_quantity, NEW.status, UTC_TIMESTAMP(3), 'changed');
        END IF;
      END
    `);

    // Posted history is append-only: a period may only be closed once, and rows are never deleted.
    await knex.raw(`
      CREATE TRIGGER ${triggers.historyUpdate} BEFORE UPDATE ON ${table} FOR EACH ROW
      BEGIN
        IF OLD.effective_to IS NOT NULL OR NEW.effective_to IS NULL
          OR NEW.license_pool_id <> OLD.license_pool_id OR NEW.purchased_quantity <> OLD.purchased_quantity
          OR NOT (NEW.status <=> OLD.status) OR NEW.effective_from <> OLD.effective_from
          OR NOT (NEW.source <=> OLD.source) OR NEW.recorded_at <> OLD.recorded_at THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'License pool capacity history is append-only';
        END IF;
      END
    `);
    await knex.raw(`
      CREATE TRIGGER ${triggers.historyDelete} BEFORE DELETE ON ${table} FOR EACH ROW
      BEGIN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'License pool capacity history is append-only';
      END
    `);
  } catch (error) {
    for (const name of Object.values(triggers)) await knex.raw('DROP TRIGGER IF EXISTS ??', [name]);
    await knex.schema.dropTableIfExists(table);
    throw error;
  }
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable(table)) return;
  if (await knex(table).whereNot('source', 'baseline').first('id')) {
    throw new Error('Cannot remove license pool capacity history after pool changes were recorded.');
  }
  for (const name of Object.values(triggers)) await knex.raw('DROP TRIGGER IF EXISTS ??', [name]);
  await knex.schema.dropTable(table);
};
