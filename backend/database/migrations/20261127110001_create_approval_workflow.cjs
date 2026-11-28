'use strict';

exports.config = { transaction: false };

const engine = ' ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci';
const termIndex = 'uq_approval_term_subscription';
const renewalIndex = 'uq_approval_renewal_term';
const tables = ['app_settings', 'approval_decision_makers', 'approval_requests', 'approval_history', 'audit_logs', 'notification_logs'];

const definitions = {
  app_settings: [
    'setting_key VARCHAR(80) NOT NULL PRIMARY KEY, setting_value JSON NOT NULL, revision INT UNSIGNED NOT NULL,',
    'updated_by INT UNSIGNED NOT NULL, updated_at DATETIME(3) NOT NULL,',
    'CONSTRAINT fk_app_settings_actor FOREIGN KEY (updated_by) REFERENCES users(id)',
  ],
  approval_decision_makers: [
    'user_id INT UNSIGNED NOT NULL PRIMARY KEY, configured_by INT UNSIGNED NOT NULL, configured_at DATETIME(3) NOT NULL,',
    'CONSTRAINT fk_approval_maker_user FOREIGN KEY (user_id) REFERENCES users(id),',
    'CONSTRAINT fk_approval_maker_configurer FOREIGN KEY (configured_by) REFERENCES users(id)',
  ],
  approval_requests: [
    'id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,',
    "request_type ENUM('subscription','renewal') NOT NULL,",
    'subscription_id INT UNSIGNED NOT NULL, renewal_id INT UNSIGNED NULL, subscription_term_id INT UNSIGNED NULL,',
    'requester_user_id INT UNSIGNED NOT NULL, submitted_at DATETIME(3) NOT NULL,',
    "status ENUM('pending','approved','rejected','returned','withdrawn') NOT NULL DEFAULT 'pending',",
    'decision_actor_user_id INT UNSIGNED NULL, decision_at DATETIME(3) NULL, remarks VARCHAR(255) NULL,',
    'requested_amount DECIMAL(18,2) NOT NULL, currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,',
    'policy_revision INT UNSIGNED NOT NULL, snapshot JSON NOT NULL,',
    "pending_target INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status = 'pending' THEN COALESCE(renewal_id, subscription_id) ELSE NULL END) STORED,",
    'UNIQUE KEY uq_approval_pending_target (request_type, pending_target),',
    'KEY idx_approval_request_subscription (subscription_id, request_type, status, id),',
    'KEY idx_approval_request_renewal (renewal_id, request_type, status, id),',
    'KEY idx_approval_request_requester (requester_user_id, submitted_at, id),',
    'KEY idx_approval_request_queue (status, submitted_at, id),',
    'CONSTRAINT fk_approval_request_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id),',
    'CONSTRAINT fk_approval_request_term_subscription FOREIGN KEY (subscription_term_id, subscription_id) REFERENCES subscription_terms(id, subscription_id),',
    'CONSTRAINT fk_approval_request_renewal_term FOREIGN KEY (renewal_id, subscription_term_id) REFERENCES subscription_renewals(id, subscription_term_id),',
    'CONSTRAINT fk_approval_request_requester FOREIGN KEY (requester_user_id) REFERENCES users(id),',
    'CONSTRAINT fk_approval_request_decision_actor FOREIGN KEY (decision_actor_user_id) REFERENCES users(id),',
    "CONSTRAINT chk_approval_request_target CHECK ((request_type = 'subscription' AND renewal_id IS NULL AND subscription_term_id IS NULL) OR",
    "(request_type = 'renewal' AND renewal_id IS NOT NULL AND subscription_term_id IS NOT NULL)),",
    "CONSTRAINT chk_approval_request_amount CHECK (requested_amount >= 0 AND policy_revision > 0 AND REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c')),",
    "CONSTRAINT chk_approval_request_state CHECK ((status = 'pending' AND decision_actor_user_id IS NULL AND decision_at IS NULL AND remarks IS NULL) OR",
    "(status <> 'pending' AND decision_actor_user_id IS NOT NULL AND decision_at IS NOT NULL AND decision_at >= submitted_at",
    "AND ((status = 'withdrawn') = (decision_actor_user_id = requester_user_id))",
    "AND (status NOT IN ('rejected','returned') OR (remarks IS NOT NULL AND CHAR_LENGTH(TRIM(remarks)) >= 10))))",
  ],
  approval_history: [
    'id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, approval_request_id BIGINT UNSIGNED NOT NULL,',
    'actor_user_id INT UNSIGNED NOT NULL, occurred_at DATETIME(3) NOT NULL, remarks VARCHAR(255) NULL,',
    "action ENUM('submitted','resubmitted','approved','rejected','returned','withdrawn') NOT NULL,",
    "previous_status ENUM('pending','approved','rejected','returned','withdrawn') NULL,",
    "new_status ENUM('pending','approved','rejected','returned','withdrawn') NOT NULL,",
    'UNIQUE KEY uq_approval_history_state (approval_request_id, new_status),',
    'CONSTRAINT fk_approval_history_request FOREIGN KEY (approval_request_id) REFERENCES approval_requests(id),',
    'CONSTRAINT fk_approval_history_actor FOREIGN KEY (actor_user_id) REFERENCES users(id),',
    "CONSTRAINT chk_approval_history_action CHECK ((action IN ('submitted','resubmitted') AND previous_status IS NULL AND new_status = 'pending') OR",
    "(action NOT IN ('submitted','resubmitted') AND previous_status IS NOT NULL AND previous_status = 'pending' AND action = new_status))",
  ],
  audit_logs: [
    'id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, actor_user_id INT UNSIGNED NOT NULL,',
    'module VARCHAR(80) NOT NULL, action VARCHAR(80) NOT NULL, record_id BIGINT UNSIGNED NULL,',
    'previous_values JSON NULL, new_values JSON NULL, occurred_at DATETIME(3) NOT NULL, ip_address VARCHAR(45) NULL, remarks VARCHAR(255) NULL,',
    'approval_history_id BIGINT UNSIGNED NULL, UNIQUE KEY uq_audit_approval_event (approval_history_id),',
    'KEY idx_audit_record (module, record_id, occurred_at, id),',
    'CONSTRAINT fk_audit_logs_actor FOREIGN KEY (actor_user_id) REFERENCES users(id),',
    'CONSTRAINT fk_audit_logs_approval_event FOREIGN KEY (approval_history_id) REFERENCES approval_history(id)',
  ],
  notification_logs: [
    'id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, recipient_user_id INT UNSIGNED NOT NULL,',
    'event_type VARCHAR(80) NOT NULL, record_id BIGINT UNSIGNED NULL, payload JSON NOT NULL,',
    'created_at DATETIME(3) NOT NULL, read_at DATETIME(3) NULL, approval_history_id BIGINT UNSIGNED NULL,',
    'UNIQUE KEY uq_notification_approval_recipient (approval_history_id, recipient_user_id),',
    'KEY idx_notification_inbox (recipient_user_id, read_at, id),',
    'CONSTRAINT fk_notification_recipient FOREIGN KEY (recipient_user_id) REFERENCES users(id),',
    'CONSTRAINT fk_notification_approval_event FOREIGN KEY (approval_history_id) REFERENCES approval_history(id)',
  ],
};

async function addImmutability(db, table) {
  for (const event of ['UPDATE', 'DELETE']) {
    await db.raw('CREATE TRIGGER ?? BEFORE ' + event + ' ON ?? FOR EACH ROW ' +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approval audit events are immutable'",
    ['trg_' + table + '_' + event.toLowerCase(), table]);
  }
}

async function addWorkflowTriggers(db) {
  await db.raw(
    "CREATE TRIGGER trg_approval_request_insert BEFORE INSERT ON approval_requests FOR EACH ROW BEGIN " +
    "IF NEW.status <> 'pending' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approval requests must start pending'; END IF; END"
  );
  await db.raw(
    'CREATE TRIGGER trg_approval_request_transition BEFORE UPDATE ON approval_requests FOR EACH ROW BEGIN ' +
    "IF OLD.status <> 'pending' OR NEW.status = 'pending' OR NEW.id <> OLD.id OR NEW.request_type <> OLD.request_type " +
    'OR NEW.subscription_id <> OLD.subscription_id OR NOT (NEW.renewal_id <=> OLD.renewal_id) ' +
    'OR NOT (NEW.subscription_term_id <=> OLD.subscription_term_id) OR NEW.requester_user_id <> OLD.requester_user_id ' +
    'OR NEW.submitted_at <> OLD.submitted_at OR NEW.requested_amount <> OLD.requested_amount OR NEW.currency <> OLD.currency ' +
    'OR NEW.policy_revision <> OLD.policy_revision OR NOT (CAST(NEW.snapshot AS BINARY) <=> CAST(OLD.snapshot AS BINARY)) ' +
    "THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Submitted approval details and finalized requests are immutable'; END IF; END"
  );
  await db.raw(
    'CREATE TRIGGER trg_approval_request_delete BEFORE DELETE ON approval_requests FOR EACH ROW ' +
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approval requests cannot be deleted'"
  );
  await db.raw(
    'CREATE TRIGGER trg_approval_history_match BEFORE INSERT ON approval_history FOR EACH ROW BEGIN ' +
    'DECLARE saved_status VARCHAR(12); DECLARE saved_actor INT UNSIGNED; DECLARE saved_time DATETIME(3); ' +
    "SELECT status, CASE WHEN NEW.new_status = 'pending' THEN requester_user_id ELSE decision_actor_user_id END, " +
    "CASE WHEN NEW.new_status = 'pending' THEN submitted_at ELSE decision_at END " +
    'INTO saved_status, saved_actor, saved_time FROM approval_requests WHERE id = NEW.approval_request_id FOR SHARE; ' +
    'IF NOT (saved_status <=> NEW.new_status) OR NOT (saved_actor <=> NEW.actor_user_id) OR NOT (saved_time <=> NEW.occurred_at) ' +
    "THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approval history must match the recorded transition'; END IF; END"
  );
  await addImmutability(db, 'approval_history');
  await addImmutability(db, 'audit_logs');
}

exports.up = async function up(db) {
  for (const table of tables) {
    if (await db.schema.hasTable(table)) throw new Error('Review the pre-existing approval schema before migration: ' + table);
  }
  const created = [];
  const indexes = [];
  try {
    await db.raw('ALTER TABLE subscription_terms ADD UNIQUE KEY ?? (id, subscription_id)', [termIndex]);
    indexes.push(['subscription_terms', termIndex]);
    await db.raw('ALTER TABLE subscription_renewals ADD UNIQUE KEY ?? (id, subscription_term_id)', [renewalIndex]);
    indexes.push(['subscription_renewals', renewalIndex]);
    for (const table of tables) {
      await db.raw('CREATE TABLE ?? (' + definitions[table].join(' ') + ')' + engine, [table]);
      created.push(table);
    }
    await addWorkflowTriggers(db);
  } catch (error) {
    for (const table of created.reverse()) await db.schema.dropTable(table);
    for (const [table, index] of indexes.reverse()) await db.raw('ALTER TABLE ?? DROP INDEX ??', [table, index]);
    throw error;
  }
};

exports.down = async function down(db) {
  for (const table of tables) {
    if (await db(table).first()) throw new Error('Cannot roll back saved approval policies, audit, notifications or requests.');
  }
  for (const table of [...tables].reverse()) await db.schema.dropTable(table);
  await db.raw('ALTER TABLE subscription_renewals DROP INDEX ??', [renewalIndex]);
  await db.raw('ALTER TABLE subscription_terms DROP INDEX ??', [termIndex]);
};
