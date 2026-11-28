'use strict';

exports.config = { transaction: false };

const trigger = 'trg_license_allocations_guard_pool_status';
const table = 'subscription_license_pools';
const constraint = 'chk_subscription_license_pools_status';

function dropStatus(knex) {
  return knex.raw('ALTER TABLE ?? DROP CHECK ??, DROP COLUMN status', [table, constraint]);
}

exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE subscription_license_pools
      ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'active',
      ADD CONSTRAINT chk_subscription_license_pools_status
        CHECK (CAST(status AS BINARY) IN ('active', 'inactive'))
  `);
  try {
    // The original insert trigger acquires the pool lock and validates its seat range.
    await knex.raw(`
      CREATE TRIGGER ${trigger}
      BEFORE INSERT ON license_allocations FOR EACH ROW
      FOLLOWS trg_license_allocations_validate_insert
      BEGIN
        DECLARE pool_status VARCHAR(20);
        SELECT status INTO pool_status FROM subscription_license_pools
          WHERE id = NEW.license_pool_id FOR SHARE;
        IF pool_status <> 'active' THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Allocation requires an active license pool';
        END IF;
      END
    `);
  } catch (error) {
    await dropStatus(knex);
    throw error;
  }
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasColumn(table, 'status')) return;
  if (await knex(table).whereNot('status', 'active').first('id')) {
    throw new Error('Review inactive license pools before removing their status column.');
  }
  await knex.raw('DROP TRIGGER IF EXISTS ??', [trigger]);
  await dropStatus(knex);
};
