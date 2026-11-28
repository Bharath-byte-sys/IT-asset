'use strict';

// MySQL commits DDL implicitly. Apply these fields and their checks together.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  ALTER TABLE license_allocation_history
    DROP CHECK chk_license_allocation_history_event,
    DROP CHECK chk_license_allocation_history_actor,
    ADD CONSTRAINT chk_license_allocation_history_event CHECK (
      CAST(event_type AS BINARY) IN ('allocated', 'reserved', 'activated', 'revoked', 'reassigned', 'expired')
    ),
    ADD CONSTRAINT chk_license_allocation_history_actor CHECK (
      actor_user_id IS NOT NULL OR event_type IN ('activated', 'expired')
    )
  `);
};

exports.down = async function down(knex) {
  if (await knex('license_allocation_history').whereIn('event_type', ['reserved', 'activated']).first('id')) {
    throw new Error('Cannot remove lifecycle history event types while those records exist.');
  }
  await knex.raw(`
  ALTER TABLE license_allocation_history
    DROP CHECK chk_license_allocation_history_event,
    DROP CHECK chk_license_allocation_history_actor,
    ADD CONSTRAINT chk_license_allocation_history_event CHECK (
      CAST(event_type AS BINARY) IN ('allocated', 'revoked', 'reassigned', 'expired')
    ),
    ADD CONSTRAINT chk_license_allocation_history_actor CHECK (actor_user_id IS NOT NULL OR event_type = 'expired')
  `);
};
