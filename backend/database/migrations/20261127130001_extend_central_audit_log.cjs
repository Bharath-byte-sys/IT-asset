'use strict';

exports.config = { transaction: false };

exports.up = async function up(db) {
  if (!await db.schema.hasTable('audit_logs')) throw new Error('The approval audit log must exist before it can be centralized.');
  await db.raw(`
    ALTER TABLE audit_logs
      MODIFY actor_user_id INT UNSIGNED NULL,
      ADD KEY idx_audit_occurred (occurred_at, id),
      ADD KEY idx_audit_actor_occurred (actor_user_id, occurred_at, id),
      ADD KEY idx_audit_module_action (module, action, occurred_at, id)
  `);
};

exports.down = async function down(db) {
  if (await db('audit_logs').whereNull('actor_user_id').first('id')) {
    throw new Error('Cannot require an actor after system-generated audit events have been recorded.');
  }
  await db.raw(`
    ALTER TABLE audit_logs
      DROP INDEX idx_audit_occurred,
      DROP INDEX idx_audit_actor_occurred,
      DROP INDEX idx_audit_module_action,
      MODIFY actor_user_id INT UNSIGNED NOT NULL
  `);
};
