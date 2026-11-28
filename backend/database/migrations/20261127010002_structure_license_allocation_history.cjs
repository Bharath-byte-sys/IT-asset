'use strict';

// A single ALTER keeps existing append-only events intact and leaves legacy transitions unknown.
exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
    ALTER TABLE license_allocation_history
      ADD COLUMN previous_status VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ADD COLUMN new_status VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ADD COLUMN related_allocation_id INT UNSIGNED NULL,
      ADD INDEX idx_license_history_related (related_allocation_id),
      ADD CONSTRAINT fk_license_history_related FOREIGN KEY (related_allocation_id) REFERENCES license_allocations (id),
      ADD CONSTRAINT chk_license_history_transition CHECK (
        (previous_status IS NULL AND new_status IS NULL AND related_allocation_id IS NULL) OR
        (new_status IS NOT NULL AND CAST(new_status AS BINARY) IN ('pending', 'allocated', 'revoked', 'expired')
          AND (previous_status IS NULL OR CAST(previous_status AS BINARY) IN ('pending', 'allocated')) AND (
          (related_allocation_id IS NULL AND (
            (event_type = 'reserved' AND previous_status IS NULL AND new_status = 'pending') OR
            (event_type = 'allocated' AND previous_status IS NULL AND new_status = 'allocated') OR
            (event_type = 'activated' AND previous_status <=> 'pending' AND new_status = 'allocated') OR
            (event_type IN ('revoked', 'expired') AND previous_status IS NOT NULL
              AND previous_status IN ('pending', 'allocated') AND new_status = event_type)
          )) OR
          (event_type = 'reassigned' AND related_allocation_id IS NOT NULL
            AND related_allocation_id <> license_allocation_id AND (
              (previous_status <=> 'allocated' AND new_status = 'revoked') OR
              (previous_status IS NULL AND new_status IN ('pending', 'allocated'))
            ))
        ))
      )
  `);
};

exports.down = async function down(knex) {
  const structured = await knex('license_allocation_history').whereNotNull('previous_status')
    .orWhereNotNull('new_status').orWhereNotNull('related_allocation_id').first('id');
  if (structured) throw new Error('Cannot remove structured transitions while allocation history uses them.');
  await knex.raw(`
    ALTER TABLE license_allocation_history
      DROP CHECK chk_license_history_transition, DROP FOREIGN KEY fk_license_history_related,
      DROP INDEX idx_license_history_related, DROP COLUMN previous_status, DROP COLUMN new_status,
      DROP COLUMN related_allocation_id
  `);
};
