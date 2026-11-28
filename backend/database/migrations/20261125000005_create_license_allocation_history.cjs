'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('license_allocation_history')) {
    throw new Error('license_allocation_history already exists. Review its definition and migration history.');
  }
  await knex.raw(`
  CREATE TABLE license_allocation_history (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    license_allocation_id INT UNSIGNED NOT NULL,
    event_type VARCHAR(20) NOT NULL,
    actor_user_id INT UNSIGNED NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    remarks VARCHAR(500) NULL,
    PRIMARY KEY (id),
    KEY idx_license_allocation_history_timeline (license_allocation_id, occurred_at, id),
    KEY idx_license_allocation_history_actor (actor_user_id),
    CONSTRAINT chk_license_allocation_history_event CHECK (
      CAST(event_type AS BINARY) IN ('allocated', 'revoked', 'reassigned', 'expired')
    ),
    CONSTRAINT chk_license_allocation_history_actor CHECK (actor_user_id IS NOT NULL OR event_type = 'expired'),
    CONSTRAINT fk_license_allocation_history_allocation FOREIGN KEY (license_allocation_id) REFERENCES license_allocations (id),
    CONSTRAINT fk_license_allocation_history_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
  try {
    await knex.raw(`
  CREATE TRIGGER trg_license_allocation_history_no_update
  BEFORE UPDATE ON license_allocation_history FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'License allocation history is append-only'
    `);
    await knex.raw(`
  CREATE TRIGGER trg_license_allocation_history_no_delete
  BEFORE DELETE ON license_allocation_history FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'License allocation history is append-only'
    `);
  } catch (error) {
    // The DDL above committed. Clean up only the empty table this migration just created.
    if (!await knex('license_allocation_history').first('id')) {
      await knex.schema.dropTable('license_allocation_history');
    }
    throw error;
  }
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('license_allocation_history')) return;
  if (await knex('license_allocation_history').first('id')) {
    throw new Error('Cannot drop license_allocation_history while records exist.');
  }
  await knex.schema.dropTable('license_allocation_history');
};
