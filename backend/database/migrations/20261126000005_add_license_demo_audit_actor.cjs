'use strict';

// Install the guards before widening the nullable actor checks. MySQL DDL commits implicitly.
exports.config = { transaction: false };

const allocationMarker = "CAST(COALESCE(NEW.notes, '') AS BINARY) LIKE 'DEMO / NOT REAL PROCUREMENT%'";
const historyMarker = "CAST(COALESCE(NEW.remarks, '') AS BINARY) LIKE 'DEMO / NOT REAL PROCUREMENT%'";
const subscriptionMarker = "CAST(s.subscription_reference_id AS BINARY) LIKE 'DEMO-LICENSE-%'";

const demoAllocation = `${allocationMarker} AND EXISTS (
  SELECT 1 FROM subscriptions s WHERE s.id = NEW.subscription_id AND ${subscriptionMarker}
)`;

function updateAllocationChecks(knex, allowDemo) {
  const revokedBy = allowDemo ? '(revoked_by_user_id IS NOT NULL OR allocated_by_user_id IS NULL)'
    : 'revoked_by_user_id IS NOT NULL';
  return knex.raw(`
    ALTER TABLE license_allocations
      MODIFY COLUMN allocated_by_user_id INT UNSIGNED ${allowDemo ? 'NULL' : 'NOT NULL'},
      DROP CHECK chk_license_allocations_revocation,
      ADD CONSTRAINT chk_license_allocations_revocation CHECK (
        (status = 'revoked' AND revoked_at IS NOT NULL AND ${revokedBy}) OR
        (status <> 'revoked' AND revoked_at IS NULL AND revoked_by_user_id IS NULL)
      )
  `);
}

function updateHistoryCheck(knex, allowDemo) {
  const demoEvents = allowDemo ? ", 'allocated', 'reserved', 'revoked'" : '';
  return knex.raw(`
    ALTER TABLE license_allocation_history
      DROP CHECK chk_license_allocation_history_actor,
      ADD CONSTRAINT chk_license_allocation_history_actor CHECK (
        actor_user_id IS NOT NULL OR event_type IN ('activated', 'expired'${demoEvents})
      )
  `);
}

exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TRIGGER IF NOT EXISTS trg_license_allocations_demo_actor_insert
    BEFORE INSERT ON license_allocations FOR EACH ROW
    FOLLOWS trg_license_allocations_validate_insert
    BEGIN
      IF NEW.allocated_by_user_id IS NULL AND NOT (${demoAllocation}) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An allocation actor is required outside marked demo assignments';
      END IF;
    END
  `);
  await knex.raw(`
    CREATE TRIGGER IF NOT EXISTS trg_license_allocations_demo_actor_update
    BEFORE UPDATE ON license_allocations FOR EACH ROW
    FOLLOWS trg_license_allocations_preserve_assignment
    BEGIN
      IF (NEW.allocated_by_user_id IS NULL AND NOT (${demoAllocation}))
        OR (NEW.status = 'revoked' AND NEW.revoked_by_user_id IS NULL AND NEW.allocated_by_user_id IS NOT NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A revocation actor is required outside marked demo assignments';
      END IF;
    END
  `);
  await knex.raw(`
    CREATE TRIGGER IF NOT EXISTS trg_license_allocation_history_demo_actor
    BEFORE INSERT ON license_allocation_history FOR EACH ROW
    BEGIN
      IF NEW.actor_user_id IS NULL AND NEW.event_type NOT IN ('activated', 'expired') AND NOT (
        ${historyMarker} AND EXISTS (
          SELECT 1 FROM license_allocations a
          JOIN subscriptions s ON s.id = a.subscription_id
          WHERE a.id = NEW.license_allocation_id AND ${subscriptionMarker}
            AND a.allocated_by_user_id IS NULL
            AND (
              (NEW.event_type = 'allocated' AND a.status = 'allocated') OR
              (NEW.event_type = 'reserved' AND a.status = 'pending') OR
              (NEW.event_type = 'revoked' AND a.status = 'revoked' AND a.revoked_by_user_id IS NULL)
            )
        )
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A history actor is required outside marked demo assignment events';
      END IF;
    END
  `);
  await updateAllocationChecks(knex, true);
  await updateHistoryCheck(knex, true);
};

exports.down = async function down(knex) {
  const demoAllocation = await knex('license_allocations').whereNull('allocated_by_user_id').first('id');
  const demoHistory = await knex('license_allocation_history').whereNull('actor_user_id')
    .whereNotIn('event_type', ['activated', 'expired']).first('id');
  if (demoAllocation || demoHistory) {
    throw new Error('Cannot remove demo actor support while demo assignments or history exist.');
  }

  await updateHistoryCheck(knex, false);
  await updateAllocationChecks(knex, false);
  for (const name of ['trg_license_allocation_history_demo_actor', 'trg_license_allocations_demo_actor_update',
    'trg_license_allocations_demo_actor_insert']) {
    await knex.raw('DROP TRIGGER IF EXISTS ??', [name]);
  }
};
