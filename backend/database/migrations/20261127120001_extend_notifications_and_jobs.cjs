'use strict';

exports.config = { transaction: false };

const notificationColumns = [
  'notification_type', 'title', 'message', 'source_module', 'source_record_id', 'dedupe_key', 'navigation_path',
];

const addedColumns = {
  notification_logs: [
    ['notification_type', 'varchar(80)', 'VARCHAR(80) NULL AFTER recipient_user_id'],
    ['title', 'varchar(160)', 'VARCHAR(160) NULL AFTER notification_type'],
    ['message', 'varchar(500)', 'VARCHAR(500) NULL AFTER title'],
    ['source_module', 'varchar(80)', 'VARCHAR(80) NULL AFTER message'],
    ['source_record_id', 'bigint unsigned', 'BIGINT UNSIGNED NULL AFTER source_module'],
    ['dedupe_key', 'varchar(191)', 'VARCHAR(191) NULL AFTER source_record_id'],
    ['navigation_path', 'varchar(255)', 'VARCHAR(255) NULL AFTER dedupe_key'],
  ],
  subscription_invoices: [
    ['payment_status', 'varchar(20)', 'VARCHAR(20) NULL AFTER payment_reference'],
    ['payment_due_date', 'date', 'DATE NULL AFTER payment_status'],
    ['paid_at', 'datetime(3)', 'DATETIME(3) NULL AFTER payment_due_date'],
  ],
};

const scheduledColumns = [
  ['job_key', 'varchar(80)', 'NO'], ['last_started_for', 'date', 'YES'],
  ['last_succeeded_for', 'date', 'YES'], ['last_started_at', 'datetime(3)', 'YES'],
  ['last_succeeded_at', 'datetime(3)', 'YES'], ['last_failed_at', 'datetime(3)', 'YES'],
  ['last_error', 'varchar(500)', 'YES'], ['lease_owner', 'char(36)', 'YES'],
  ['lease_expires_at', 'datetime(3)', 'YES'], ['updated_at', 'datetime(3)', 'NO'],
];

function schemaRows(db, source, table) {
  return db('information_schema.' + source).whereRaw('TABLE_SCHEMA = DATABASE()').where('TABLE_NAME', table);
}

async function columnMetadata(db, table, name) {
  return schemaRows(db, 'COLUMNS', table).where('COLUMN_NAME', name)
    .first({ type: 'COLUMN_TYPE', nullable: 'IS_NULLABLE' });
}

async function ensureColumns(db, table, definitions, created) {
  for (const [name, type, sql] of definitions) {
    const present = await columnMetadata(db, table, name);
    if (present) {
      if (String(present.type).toLowerCase() !== type) {
        throw new Error('Review the unexpected ' + table + '.' + name + ' column before migration.');
      }
      continue;
    }
    await db.raw('ALTER TABLE ?? ADD COLUMN ?? ' + sql, [table, name]);
    created.columns.push([table, name]);
  }
}

async function indexRows(db, table, name) {
  return schemaRows(db, 'STATISTICS', table).where('INDEX_NAME', name)
    .select({ column: 'COLUMN_NAME', nonUnique: 'NON_UNIQUE' }).orderBy('SEQ_IN_INDEX');
}

async function ensureIndex(db, table, name, columns, unique, created) {
  const present = await indexRows(db, table, name);
  if (present.length) {
    const matches = present.length === columns.length && present.every((row, index) =>
      row.column === columns[index] && Number(row.nonUnique) === (unique ? 0 : 1));
    if (!matches) throw new Error('Review the unexpected ' + table + '.' + name + ' index before migration.');
    return;
  }
  const identifiers = columns.map(() => '??').join(', ');
  await db.raw('ALTER TABLE ?? ADD ' + (unique ? 'UNIQUE ' : '') + 'KEY ?? (' + identifiers + ')',
    [table, name, ...columns]);
  created.indexes.push([table, name]);
}

async function hasCheck(db, table, name) {
  return Boolean(await db('information_schema.TABLE_CONSTRAINTS')
    .whereRaw('CONSTRAINT_SCHEMA = DATABASE()').where({ TABLE_NAME: table, CONSTRAINT_NAME: name, CONSTRAINT_TYPE: 'CHECK' })
    .first('CONSTRAINT_NAME'));
}

async function ensureCheck(db, table, name, expression, created) {
  if (await hasCheck(db, table, name)) return;
  // Knex treats bare question marks in raw SQL as value placeholders. Escape
  // the literal one used by the allow-listed navigation-path regular expression.
  await db.raw('ALTER TABLE ?? ADD CONSTRAINT ?? CHECK (' + expression.replace(/\?/gu, '\\?') + ')', [table, name]);
  created.checks.push([table, name]);
}

async function hasTrigger(db, name) {
  return Boolean(await db('information_schema.TRIGGERS').whereRaw('TRIGGER_SCHEMA = DATABASE()')
    .where('TRIGGER_NAME', name).first('TRIGGER_NAME'));
}

async function ensureTrigger(db, name, sql, created) {
  if (await hasTrigger(db, name)) return;
  await db.raw(sql);
  created.triggers.push(name);
}

async function validateScheduledTable(db) {
  const columns = await schemaRows(db, 'COLUMNS', 'scheduled_job_state')
    .select({ name: 'COLUMN_NAME', type: 'COLUMN_TYPE', nullable: 'IS_NULLABLE' }).orderBy('ORDINAL_POSITION');
  const definitionMatches = columns.length === scheduledColumns.length && columns.every((column, index) =>
    column.name === scheduledColumns[index][0] && String(column.type).toLowerCase() === scheduledColumns[index][1] &&
    column.nullable === scheduledColumns[index][2]);
  const primary = await indexRows(db, 'scheduled_job_state', 'PRIMARY');
  if (!definitionMatches || primary.length !== 1 || primary[0].column !== 'job_key' || Number(primary[0].nonUnique) !== 0 ||
      !await hasCheck(db, 'scheduled_job_state', 'chk_scheduled_job_order') ||
      !await hasCheck(db, 'scheduled_job_state', 'chk_scheduled_job_lease')) {
    throw new Error('Review the unexpected scheduled_job_state table before migration.');
  }
}

async function compensate(db, created) {
  const failures = [];
  async function attempt(operation) {
    try { await operation(); } catch (error) { failures.push(String(error.message ?? error)); }
  }
  for (const table of [...created.tables].reverse()) {
    await attempt(async () => {
      if (await db.schema.hasTable(table) && !await db(table).first()) await db.schema.dropTable(table);
    });
  }
  for (const name of [...created.triggers].reverse()) {
    await attempt(() => db.raw('DROP TRIGGER IF EXISTS ??', [name]));
  }
  for (const [table, name] of [...created.checks].reverse()) {
    await attempt(async () => {
      if (await hasCheck(db, table, name)) await db.raw('ALTER TABLE ?? DROP CHECK ??', [table, name]);
    });
  }
  for (const [table, name] of [...created.indexes].reverse()) {
    await attempt(async () => {
      if ((await indexRows(db, table, name)).length) await db.raw('ALTER TABLE ?? DROP INDEX ??', [table, name]);
    });
  }
  for (const [table, name] of [...created.columns].reverse()) {
    await attempt(async () => {
      if (await db.schema.hasColumn(table, name)) await db.raw('ALTER TABLE ?? DROP COLUMN ??', [table, name]);
    });
  }
  return failures;
}

exports.up = async function up(db) {
  const created = { columns: [], indexes: [], checks: [], triggers: [], tables: [] };
  try {
    await ensureColumns(db, 'notification_logs', addedColumns.notification_logs, created);

    // Preserve approval notification IDs and relationships while making their
    // previously JSON-only presentation fields available to the central inbox.
    await db.raw(`
    UPDATE notification_logs AS n
    JOIN users AS u ON u.id = n.recipient_user_id
    JOIN roles AS role ON role.id = u.role_id
    SET n.notification_type = CASE
          WHEN n.event_type IN ('approval_submitted', 'approval_resubmitted') THEN 'approval_requested'
          WHEN n.event_type = 'approval_approved' THEN 'approved'
          WHEN n.event_type = 'approval_rejected' THEN 'rejected'
          WHEN n.event_type = 'approval_returned' THEN 'returned'
          WHEN n.event_type = 'approval_withdrawn' THEN 'withdrawn'
          ELSE n.event_type
        END,
        n.title = CASE
          WHEN n.event_type IN ('approval_submitted', 'approval_resubmitted') THEN 'Approval requested'
          WHEN n.event_type = 'approval_approved' THEN 'Request approved'
          WHEN n.event_type = 'approval_rejected' THEN 'Request rejected'
          WHEN n.event_type = 'approval_returned' THEN 'Request returned'
          WHEN n.event_type = 'approval_withdrawn' THEN 'Request withdrawn'
          ELSE 'Approval update'
        END,
        n.message = LEFT(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(n.payload, '$.message')), 'An approval request changed.'), 500),
        n.source_module = 'approvals',
        n.source_record_id = n.record_id,
        n.dedupe_key = CONCAT('approval:', n.approval_history_id),
        n.navigation_path = CASE
          WHEN role.code = 'admin' THEN '/dashboard/admin/subscriptions/approval-requests'
          WHEN role.code = 'it_manager' THEN '/dashboard/it-manager/subscriptions/approval-requests'
          ELSE '/dashboard/business-user'
        END
    WHERE n.approval_history_id IS NOT NULL
      AND (n.notification_type IS NULL OR n.title IS NULL OR n.message IS NULL OR
        n.source_module IS NULL OR n.dedupe_key IS NULL OR n.navigation_path IS NULL)
  `);

    const incomplete = await db('notification_logs').where(function requiredCentralFields() {
      this.whereNull('notification_type').orWhereNull('title').orWhereNull('message')
        .orWhereNull('source_module').orWhereNull('dedupe_key');
    }).first('id');
    if (incomplete) throw new Error('Review notification ' + incomplete.id + ' before requiring centralized fields.');

    await db.raw(`
    ALTER TABLE notification_logs
      MODIFY notification_type VARCHAR(80) NOT NULL,
      MODIFY title VARCHAR(160) NOT NULL,
      MODIFY message VARCHAR(500) NOT NULL,
      MODIFY source_module VARCHAR(80) NOT NULL,
      MODIFY dedupe_key VARCHAR(191) NOT NULL
  `);
    await ensureIndex(db, 'notification_logs', 'uq_notification_recipient_dedupe',
      ['recipient_user_id', 'dedupe_key'], true, created);
    await ensureIndex(db, 'notification_logs', 'idx_notification_type_inbox',
      ['recipient_user_id', 'notification_type', 'read_at', 'id'], false, created);
    await ensureIndex(db, 'notification_logs', 'idx_notification_source',
      ['source_module', 'source_record_id', 'id'], false, created);
    await ensureCheck(db, 'notification_logs', 'chk_notification_navigation',
      "navigation_path IS NULL OR navigation_path REGEXP '^/dashboard/[A-Za-z0-9/_?=&.-]*$'", created);

    await ensureTrigger(db, 'trg_notification_logs_read_only', `
    CREATE TRIGGER trg_notification_logs_read_only
    BEFORE UPDATE ON notification_logs FOR EACH ROW
    BEGIN
      IF NOT (
        NEW.id <=> OLD.id AND NEW.recipient_user_id <=> OLD.recipient_user_id AND
        CAST(NEW.notification_type AS BINARY) <=> CAST(OLD.notification_type AS BINARY) AND
        CAST(NEW.title AS BINARY) <=> CAST(OLD.title AS BINARY) AND
        CAST(NEW.message AS BINARY) <=> CAST(OLD.message AS BINARY) AND
        CAST(NEW.source_module AS BINARY) <=> CAST(OLD.source_module AS BINARY) AND
        NEW.source_record_id <=> OLD.source_record_id AND
        CAST(NEW.dedupe_key AS BINARY) <=> CAST(OLD.dedupe_key AS BINARY) AND
        CAST(NEW.navigation_path AS BINARY) <=> CAST(OLD.navigation_path AS BINARY) AND
        CAST(NEW.event_type AS BINARY) <=> CAST(OLD.event_type AS BINARY) AND
        NEW.record_id <=> OLD.record_id AND CAST(NEW.payload AS BINARY) <=> CAST(OLD.payload AS BINARY) AND
        NEW.created_at <=> OLD.created_at AND NEW.approval_history_id <=> OLD.approval_history_id
      ) OR (OLD.read_at IS NOT NULL AND NOT (NEW.read_at <=> OLD.read_at)) OR
        (OLD.read_at IS NULL AND NEW.read_at IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Notification content is immutable and unread state cannot be restored';
      END IF;
    END
  `, created);
    await ensureTrigger(db, 'trg_notification_logs_no_delete', `
    CREATE TRIGGER trg_notification_logs_no_delete
    BEFORE DELETE ON notification_logs FOR EACH ROW
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Notification delivery records cannot be deleted'
  `, created);

    // NULL means an existing invoice has not been classified. It is deliberately
    // not treated as unpaid by the reminder job.
    await ensureColumns(db, 'subscription_invoices', addedColumns.subscription_invoices, created);
    await ensureIndex(db, 'subscription_invoices', 'idx_sub_invoices_payment',
      ['payment_status', 'payment_due_date', 'invoice_date', 'id'], false, created);
    await ensureCheck(db, 'subscription_invoices', 'chk_sub_invoices_payment_state', `
        (payment_status IS NULL AND payment_due_date IS NULL AND paid_at IS NULL) OR
        (payment_status = 'unpaid' AND paid_at IS NULL) OR
        (payment_status = 'paid' AND paid_at IS NOT NULL) OR
        (payment_status = 'void' AND paid_at IS NULL)
      `, created);

    if (!await db.schema.hasTable('scheduled_job_state')) {
      await db.raw(`
    CREATE TABLE scheduled_job_state (
      job_key VARCHAR(80) NOT NULL PRIMARY KEY,
      last_started_for DATE NULL,
      last_succeeded_for DATE NULL,
      last_started_at DATETIME(3) NULL,
      last_succeeded_at DATETIME(3) NULL,
      last_failed_at DATETIME(3) NULL,
      last_error VARCHAR(500) NULL,
      lease_owner CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
      lease_expires_at DATETIME(3) NULL,
      updated_at DATETIME(3) NOT NULL,
      CONSTRAINT chk_scheduled_job_order CHECK (
        last_succeeded_for IS NULL OR last_started_for IS NULL OR last_succeeded_for <= last_started_for
      ),
      CONSTRAINT chk_scheduled_job_lease CHECK (
        (lease_owner IS NULL AND lease_expires_at IS NULL) OR
        (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
      )
    ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
      created.tables.push('scheduled_job_state');
    }
    await validateScheduledTable(db);
  } catch (error) {
    const cleanupFailures = await compensate(db, created);
    if (cleanupFailures.length) error.migrationCleanupFailures = cleanupFailures;
    throw error;
  }
};

exports.down = async function down(db) {
  const operationalNotice = await db('notification_logs').whereNull('approval_history_id').first('id');
  if (operationalNotice) throw new Error('Cannot remove centralized notification fields while operational notifications exist.');
  if (await db('scheduled_job_state').first('job_key')) {
    throw new Error('Cannot remove scheduled-job recovery state after jobs have run.');
  }
  if (await db('subscription_invoices').whereNotNull('payment_status').first('id')) {
    throw new Error('Cannot remove recorded invoice payment states.');
  }

  await db.raw('DROP TRIGGER IF EXISTS trg_notification_logs_no_delete');
  await db.raw('DROP TRIGGER IF EXISTS trg_notification_logs_read_only');
  await db.schema.dropTable('scheduled_job_state');
  await db.raw(`
    ALTER TABLE subscription_invoices
      DROP CHECK chk_sub_invoices_payment_state,
      DROP INDEX idx_sub_invoices_payment,
      DROP COLUMN paid_at, DROP COLUMN payment_due_date, DROP COLUMN payment_status
  `);
  await db.raw(`
    ALTER TABLE notification_logs
      DROP CHECK chk_notification_navigation,
      DROP INDEX uq_notification_recipient_dedupe,
      DROP INDEX idx_notification_type_inbox,
      DROP INDEX idx_notification_source,
      DROP COLUMN navigation_path, DROP COLUMN dedupe_key, DROP COLUMN source_record_id,
      DROP COLUMN source_module, DROP COLUMN message, DROP COLUMN title, DROP COLUMN notification_type
  `);
};
