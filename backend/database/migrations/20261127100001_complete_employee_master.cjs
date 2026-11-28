'use strict';

exports.config = { transaction: false };

const migrationTrigger = 'trg_employee_org_history_master_append';
const originalTrigger = 'trg_employee_org_history_append';
const migrationCheck = 'chk_employee_org_history_master_source';
const originalCheck = 'chk_employee_org_history_source';

async function hasTrigger(db, name) {
  return Boolean(await db('information_schema.TRIGGERS').where('TRIGGER_SCHEMA', db.raw('DATABASE()'))
    .where('TRIGGER_NAME', name).first('TRIGGER_NAME'));
}

async function hasCheck(db, name) {
  return Boolean(await db('information_schema.TABLE_CONSTRAINTS').where('CONSTRAINT_SCHEMA', db.raw('DATABASE()'))
    .where({ TABLE_NAME: 'employee_organization_history', CONSTRAINT_NAME: name, CONSTRAINT_TYPE: 'CHECK' })
    .first('CONSTRAINT_NAME'));
}

async function addCheck(db, name, initialSources) {
  if (await hasCheck(db, name)) return;
  await db.raw(
    'ALTER TABLE employee_organization_history ADD CONSTRAINT ?? CHECK (' +
    "(source = 'baseline' AND reason IS NULL AND actor_user_id IS NULL) OR " +
    '(source IN (' + ['assignment', 'transfer', ...initialSources].map(() => '?').join(', ') + ') ' +
    'AND reason IS NOT NULL AND CHAR_LENGTH(TRIM(reason)) > 0 AND actor_user_id IS NOT NULL AND department_id IS NOT NULL))',
    [name, 'assignment', 'transfer', ...initialSources],
  );
}

async function addAppendTrigger(db, name, approvedInitialHistory) {
  if (await hasTrigger(db, name)) return;
  const initialSources = approvedInitialHistory ? "('baseline', 'creation', 'import')" : "('baseline')";
  const initialAssignment = approvedInitialHistory
    ? "OR (NEW.source IN ('creation', 'import') AND (employee_department IS NULL OR employee_department <> NEW.department_id))"
    : '';
  await db.raw(
    'CREATE TRIGGER ?? BEFORE INSERT ON employee_organization_history FOR EACH ROW BEGIN ' +
    'DECLARE employee_lock INT UNSIGNED; DECLARE employee_department INT UNSIGNED; DECLARE previous_end DATE; ' +
    'SELECT id, department_id INTO employee_lock, employee_department FROM employees WHERE id = NEW.employee_id FOR UPDATE; ' +
    'SELECT effective_to INTO previous_end FROM employee_organization_history ' +
    'WHERE employee_id = NEW.employee_id AND effective_to IS NOT NULL ' +
    'ORDER BY effective_to DESC, id DESC LIMIT 1 FOR SHARE; ' +
    'IF NEW.effective_to IS NOT NULL OR NEW.effective_from > UTC_DATE() ' +
    'OR (NEW.source IN ' + initialSources + ' AND (previous_end IS NOT NULL OR NEW.effective_from <> UTC_DATE())) ' +
    'OR (NEW.source NOT IN ' + initialSources + ' AND (previous_end IS NULL OR NEW.effective_from <> previous_end)) ' +
    initialAssignment +
    " THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Organization periods must append after the previous end'; END IF; END",
    [name],
  );
}

async function addAuditTriggers(db) {
  for (const event of ['UPDATE', 'DELETE']) {
    const name = 'trg_employee_master_audit_' + event.toLowerCase();
    if (await hasTrigger(db, name)) continue;
    await db.raw(
      'CREATE TRIGGER ?? BEFORE ' + event + ' ON employee_master_audit_events FOR EACH ROW ' +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Employee master audit events are append-only'",
      [name],
    );
  }
}

exports.up = async function up(db) {
  const hasDesignation = await db.schema.hasColumn('employees', 'designation');
  const hasManager = await db.schema.hasColumn('employees', 'reporting_manager_employee_id');
  if (hasDesignation !== hasManager) throw new Error('Review the incomplete employee profile schema before migrating.');
  if (!hasDesignation) {
    await db.raw(
      'ALTER TABLE employees ADD COLUMN designation VARCHAR(150) NULL, ' +
      'ADD COLUMN reporting_manager_employee_id INT UNSIGNED NULL, ' +
      'ADD KEY idx_employees_reporting_manager (reporting_manager_employee_id), ' +
      'ADD CONSTRAINT fk_employees_reporting_manager FOREIGN KEY (reporting_manager_employee_id) REFERENCES employees(id)',
    );
  }
  if (!await db.schema.hasColumn('departments', 'status')) {
    await db.raw("ALTER TABLE departments ADD COLUMN status ENUM('active', 'inactive') NOT NULL DEFAULT 'active'");
  }
  if (!await db.schema.hasTable('employee_master_audit_events')) {
    await db.raw(
      'CREATE TABLE employee_master_audit_events (' +
      'id INT UNSIGNED NOT NULL AUTO_INCREMENT, employee_id INT UNSIGNED NOT NULL, actor_user_id INT UNSIGNED NOT NULL, ' +
      "event_type ENUM('created', 'imported', 'edited', 'deactivated', 'activated') NOT NULL, reason VARCHAR(400) NULL, " +
      'recorded_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (id), ' +
      'KEY idx_employee_master_audit_employee (employee_id, recorded_at, id), ' +
      'CONSTRAINT fk_employee_master_audit_employee FOREIGN KEY (employee_id) REFERENCES employees(id), ' +
      'CONSTRAINT fk_employee_master_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id), ' +
      "CONSTRAINT chk_employee_master_audit_reason CHECK (event_type <> 'deactivated' " +
      'OR (reason IS NOT NULL AND CHAR_LENGTH(TRIM(reason)) > 0))) ' +
      'ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci',
    );
  }
  await addAuditTriggers(db);

  // Leave the existing guard installed until its replacement is in place.
  await addCheck(db, migrationCheck, ['creation', 'import']);
  await addAppendTrigger(db, migrationTrigger, true);
  await db.raw('DROP TRIGGER IF EXISTS ??', [originalTrigger]);
  if (await hasCheck(db, originalCheck)) {
    await db.raw('ALTER TABLE employee_organization_history DROP CHECK ??', [originalCheck]);
  }
};

exports.down = async function down(db) {
  const auditPresent = await db.schema.hasTable('employee_master_audit_events');
  const profilePresent = await db.schema.hasColumn('employees', 'designation');
  const statusPresent = await db.schema.hasColumn('departments', 'status');
  if (await db('employee_organization_history').whereIn('source', ['creation', 'import']).first('id') ||
      (auditPresent && await db('employee_master_audit_events').first('id')) ||
      (profilePresent && await db('employees').whereNotNull('designation').orWhereNotNull('reporting_manager_employee_id').first('id')) ||
      (statusPresent && await db('departments').where('status', 'inactive').first('id'))) {
    throw new Error('Cannot remove saved employee profiles, department statuses, or employee audit history.');
  }

  await addCheck(db, originalCheck, []);
  await addAppendTrigger(db, originalTrigger, false);
  await db.raw('DROP TRIGGER IF EXISTS ??', [migrationTrigger]);
  if (await hasCheck(db, migrationCheck)) {
    await db.raw('ALTER TABLE employee_organization_history DROP CHECK ??', [migrationCheck]);
  }
  if (auditPresent) await db.schema.dropTable('employee_master_audit_events');
  if (statusPresent) await db.raw('ALTER TABLE departments DROP COLUMN status');
  if (profilePresent) {
    await db.raw(
      'ALTER TABLE employees DROP FOREIGN KEY fk_employees_reporting_manager, DROP INDEX idx_employees_reporting_manager, ' +
      'DROP COLUMN reporting_manager_employee_id, DROP COLUMN designation',
    );
  }
};
