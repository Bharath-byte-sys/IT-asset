'use strict';

// Changes one unique key and one trigger on subscription_renewals. It adds no table or column and updates no row.
// - A finalized rejected or cancelled renewal no longer blocks a new linked request for the same term.
// - An approved renewal may be renewed or cancelled, and both keep the original decision unchanged. A cancellation needs
//   an immutable audit event recorded first by an active IT Admin. Rejected, cancelled and renewed rows stay immutable.
// MySQL DDL commits implicitly. The index changes last because the application reads it to detect this migration.
exports.config = { transaction: false };

const index = 'uq_sub_renewals_managed_term';
const originalTrigger = 'trg_sub_renewals_workflow_preserve';
const replacementTrigger = 'trg_sub_renewals_workflow_preserve_v2';

function preserveTrigger(name, approvedRule) {
  return 'CREATE TRIGGER IF NOT EXISTS ' + name + ' BEFORE UPDATE ON subscription_renewals FOR EACH ROW BEGIN ' +
    'IF OLD.workflow_version = 1 AND (NEW.workflow_version <> 1 OR NEW.id <> OLD.id ' +
      'OR NEW.subscription_term_id <> OLD.subscription_term_id OR NOT (NEW.renewal_date <=> OLD.renewal_date) ' +
      'OR NOT (NEW.created_at <=> OLD.created_at) ' +
      "OR (OLD.renewal_status = 'review_required' AND NEW.renewal_status NOT IN " +
        "('review_required', 'renewal_approved', 'renewal_rejected', 'cancelled')) " +
      "OR (OLD.renewal_status = 'renewal_approved' AND " + approvedRule + ') ' +
      "OR (OLD.renewal_status <> 'review_required' OR NEW.renewal_status <> 'review_required') AND (" +
        'NOT (NEW.expected_renewal_cost <=> OLD.expected_renewal_cost) OR NOT (NEW.expected_seats <=> OLD.expected_seats) ' +
        'OR NOT (CAST(NEW.renewal_currency AS BINARY) <=> CAST(OLD.renewal_currency AS BINARY)) ' +
        'OR NOT (CAST(NEW.remarks AS BINARY) <=> CAST(OLD.remarks AS BINARY)) ' +
        'OR NOT (NEW.reviewed_by <=> OLD.reviewed_by) OR NOT (NEW.reviewed_at <=> OLD.reviewed_at)) ' +
      "OR OLD.renewal_status IN ('renewed', 'renewal_rejected', 'cancelled')) THEN " +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Saved renewal workflow history is immutable'; " +
    'END IF; END';
}

const changedDecision = 'OR NOT (NEW.decision_by <=> OLD.decision_by) OR NOT (NEW.decision_at <=> OLD.decision_at) ' +
  'OR NOT (CAST(NEW.decision_reason AS BINARY) <=> CAST(OLD.decision_reason AS BINARY)) ' +
  'OR NOT (CAST(NEW.approval_reference AS BINARY) <=> CAST(OLD.approval_reference AS BINARY))';
// Rollback restores the rule exactly as 20261127090001 created it.
const renewOnly = "(NEW.renewal_status <> 'renewed' " +
  'OR NOT (NEW.decision_by <=> OLD.decision_by) OR NOT (NEW.decision_at <=> OLD.decision_at) ' +
  'OR NOT (NEW.decision_reason <=> OLD.decision_reason) OR NOT (NEW.approval_reference <=> OLD.approval_reference))';
const adminCancellation = 'EXISTS (SELECT 1 FROM audit_logs AS event JOIN users AS actor ON actor.id = event.actor_user_id ' +
  "JOIN roles AS actor_role ON actor_role.id = actor.role_id WHERE event.module = 'renewals' " +
  "AND event.action = 'renewal_cancelled' AND event.record_id = OLD.id AND CHAR_LENGTH(TRIM(event.remarks)) > 0 " +
  "AND actor.status = 'active' AND actor_role.code = 'admin')";
const renewOrCancel = "(NEW.renewal_status NOT IN ('renewed', 'cancelled') " + changedDecision +
  " OR (NEW.renewal_status = 'cancelled' AND NOT " + adminCancellation + '))';

function replaceIndex(db, expression) {
  return db.raw('ALTER TABLE subscription_renewals DROP INDEX ' + index + ', ADD UNIQUE KEY ' + index + ' ((CASE WHEN ' +
    expression + ' THEN subscription_term_id END))');
}

exports.up = async function up(db) {
  // Add the new guard before removing the old one, so saved history is never unprotected.
  await db.raw(preserveTrigger(replacementTrigger, renewOrCancel));
  await db.raw('DROP TRIGGER IF EXISTS ' + originalTrigger);
  await replaceIndex(db, "workflow_version = 1 AND renewal_status NOT IN ('renewal_rejected', 'cancelled')");
};

exports.down = async function down(db) {
  const replaced = await db('subscription_renewals').where('workflow_version', 1).select('subscription_term_id')
    .groupBy('subscription_term_id').havingRaw('COUNT(*) > 1').first();
  if (replaced) throw new Error('Cannot restore one renewal per term while replacement requests are saved.');
  await replaceIndex(db, 'workflow_version = 1');
  await db.raw(preserveTrigger(originalTrigger, renewOnly));
  await db.raw('DROP TRIGGER IF EXISTS ' + replacementTrigger);
};
