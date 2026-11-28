'use strict';

exports.config = { transaction: false };

const table = 'subscription_renewals';

exports.up = async function up(knex) {
  await knex.raw(
    "ALTER TABLE subscription_renewals " +
    "ADD COLUMN workflow_version TINYINT UNSIGNED NOT NULL DEFAULT 0, " +
    "ADD COLUMN expected_seats INT UNSIGNED NULL, " +
    "ADD COLUMN reviewed_by INT UNSIGNED NULL, ADD COLUMN reviewed_at DATETIME(3) NULL, " +
    "ADD COLUMN decision_by INT UNSIGNED NULL, ADD COLUMN decision_at DATETIME(3) NULL, " +
    "ADD COLUMN decision_reason VARCHAR(255) NULL, ADD COLUMN approval_reference VARCHAR(120) NULL, " +
    "ADD COLUMN completed_by INT UNSIGNED NULL, ADD COLUMN completed_at DATETIME(3) NULL, " +
    "ADD COLUMN successor_term_id INT UNSIGNED NULL, " +
    "ADD UNIQUE KEY uq_sub_renewals_managed_term ((CASE WHEN workflow_version = 1 THEN subscription_term_id END)), " +
    "ADD UNIQUE KEY uq_sub_renewals_successor (successor_term_id), " +
    "ADD CONSTRAINT fk_sub_renewals_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id), " +
    "ADD CONSTRAINT fk_sub_renewals_decision FOREIGN KEY (decision_by) REFERENCES users(id), " +
    "ADD CONSTRAINT fk_sub_renewals_completed FOREIGN KEY (completed_by) REFERENCES users(id), " +
    "ADD CONSTRAINT fk_sub_renewals_successor FOREIGN KEY (successor_term_id) REFERENCES subscription_terms(id), " +
    "ADD CONSTRAINT chk_sub_renewals_workflow CHECK (workflow_version = 0 OR (workflow_version = 1 " +
      "AND renewal_date IS NOT NULL AND expected_renewal_cost IS NOT NULL AND expected_renewal_cost >= 0 " +
      "AND renewal_currency IS NOT NULL AND expected_seats IS NOT NULL AND expected_seats <= 2147483647 " +
      "AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL " +
      "AND ( (renewal_status = 'review_required' AND decision_by IS NULL AND decision_at IS NULL " +
        "AND decision_reason IS NULL AND approval_reference IS NULL) OR " +
        "(renewal_status IN ('renewal_approved', 'renewal_rejected', 'renewed', 'cancelled') " +
        "AND decision_by IS NOT NULL AND decision_at IS NOT NULL AND decision_reason IS NOT NULL " +
        "AND CHAR_LENGTH(TRIM(decision_reason)) > 0 " +
        "AND (renewal_status = 'cancelled' OR (approval_reference IS NOT NULL AND CHAR_LENGTH(TRIM(approval_reference)) > 0))) ) " +
      "AND ( (renewal_status = 'renewed' AND successor_term_id IS NOT NULL AND successor_term_id <> subscription_term_id " +
        "AND completed_by IS NOT NULL AND completed_at IS NOT NULL) OR " +
        "(renewal_status <> 'renewed' AND successor_term_id IS NULL AND completed_by IS NULL AND completed_at IS NULL) )" +
    "))"
  );

  await knex.raw(
    "CREATE TRIGGER trg_sub_renewals_workflow_preserve BEFORE UPDATE ON subscription_renewals FOR EACH ROW BEGIN " +
    "IF OLD.workflow_version = 1 AND (NEW.workflow_version <> 1 OR NEW.id <> OLD.id " +
      "OR NEW.subscription_term_id <> OLD.subscription_term_id OR NOT (NEW.renewal_date <=> OLD.renewal_date) " +
      "OR NOT (NEW.created_at <=> OLD.created_at) " +
      "OR (OLD.renewal_status = 'review_required' AND NEW.renewal_status NOT IN " +
        "('review_required', 'renewal_approved', 'renewal_rejected', 'cancelled')) " +
      "OR (OLD.renewal_status = 'renewal_approved' AND (NEW.renewal_status <> 'renewed' " +
        "OR NOT (NEW.decision_by <=> OLD.decision_by) OR NOT (NEW.decision_at <=> OLD.decision_at) " +
        "OR NOT (NEW.decision_reason <=> OLD.decision_reason) OR NOT (NEW.approval_reference <=> OLD.approval_reference))) " +
      "OR (OLD.renewal_status <> 'review_required' OR NEW.renewal_status <> 'review_required') AND (" +
        "NOT (NEW.expected_renewal_cost <=> OLD.expected_renewal_cost) OR NOT (NEW.expected_seats <=> OLD.expected_seats) " +
        "OR NOT (CAST(NEW.renewal_currency AS BINARY) <=> CAST(OLD.renewal_currency AS BINARY)) " +
        "OR NOT (CAST(NEW.remarks AS BINARY) <=> CAST(OLD.remarks AS BINARY)) " +
        "OR NOT (NEW.reviewed_by <=> OLD.reviewed_by) OR NOT (NEW.reviewed_at <=> OLD.reviewed_at)) " +
      "OR OLD.renewal_status IN ('renewed', 'renewal_rejected', 'cancelled')) THEN " +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Saved renewal workflow history is immutable'; " +
    "END IF; END"
  );

  await knex.raw(
    "CREATE TRIGGER trg_sub_renewals_workflow_delete BEFORE DELETE ON subscription_renewals FOR EACH ROW BEGIN " +
    "IF OLD.workflow_version = 1 THEN " +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Saved renewal workflows cannot be deleted'; " +
    "END IF; END"
  );
};

exports.down = async function down(knex) {
  if (await knex(table).where('workflow_version', 1).first('id')) {
    throw new Error('Cannot remove saved renewal workflows or their audit information.');
  }
  await knex.raw('DROP TRIGGER IF EXISTS trg_sub_renewals_workflow_delete');
  await knex.raw('DROP TRIGGER IF EXISTS trg_sub_renewals_workflow_preserve');
  await knex.raw(
    'ALTER TABLE subscription_renewals DROP CHECK chk_sub_renewals_workflow, ' +
    'DROP FOREIGN KEY fk_sub_renewals_reviewer, DROP FOREIGN KEY fk_sub_renewals_decision, ' +
    'DROP FOREIGN KEY fk_sub_renewals_completed, DROP FOREIGN KEY fk_sub_renewals_successor, ' +
    'DROP INDEX uq_sub_renewals_managed_term, DROP INDEX uq_sub_renewals_successor, ' +
    'DROP COLUMN workflow_version, DROP COLUMN expected_seats, DROP COLUMN reviewed_by, DROP COLUMN reviewed_at, ' +
    'DROP COLUMN decision_by, DROP COLUMN decision_at, DROP COLUMN decision_reason, DROP COLUMN approval_reference, ' +
    'DROP COLUMN completed_by, DROP COLUMN completed_at, DROP COLUMN successor_term_id'
  );
};
