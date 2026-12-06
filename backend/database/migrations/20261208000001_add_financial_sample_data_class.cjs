'use strict';

// Phase 1: separates fictional SAMPLE financial records from genuine company transactions in the existing tables
// (no new tables). Every existing row stays 'official'. Database guards:
//  - data_class is 'official' or 'sample' and never changes after insert;
//  - a sample term never uses status 'current' (status 'sample'), so the one-current-term rule and every
//    current-term read stay official; an official term never uses status 'sample';
//  - child rows (financial history, documents, adjustments, ledger lines) must match their parent's class;
//  - official and sample postings for the same subscription month are independent, so a sample month never
//    blocks or merges with a genuine posting, and posting/ledger triggers only look at rows of their own class.
const TABLES = ['subscription_terms', 'subscription_financial_history', 'subscription_invoices', 'subscription_documents',
  'subscription_financial_adjustments', 'subscription_cost_allocation_months', 'subscription_cost_allocations'];
const short = {
  subscription_terms: 'sub_terms', subscription_financial_history: 'sub_fin_history', subscription_invoices: 'sub_invoices',
  subscription_documents: 'sub_documents', subscription_financial_adjustments: 'sub_adjustments',
  subscription_cost_allocation_months: 'sub_cost_month', subscription_cost_allocations: 'sub_cost_alloc',
};
const IMMUTABLE = new Set(['subscription_documents', 'subscription_financial_adjustments']);

const monthInsert = sampleAware => `
  CREATE TRIGGER trg_sub_cost_month_insert BEFORE INSERT ON subscription_cost_allocation_months FOR EACH ROW
  BEGIN
    DECLARE subscription_lock INT UNSIGNED;
    DECLARE existing_entry INT UNSIGNED;
    SELECT id INTO subscription_lock FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
    SELECT id INTO existing_entry FROM subscription_cost_allocations
      WHERE subscription_id = NEW.subscription_id AND period_month = NEW.period_month
      ${sampleAware ? 'AND data_class = NEW.data_class' : ''} LIMIT 1 FOR UPDATE;
    IF NEW.posted_at IS NOT NULL OR NEW.closed_at IS NOT NULL OR existing_entry IS NOT NULL
      OR NEW.period_month >= DATE_FORMAT(UTC_DATE(), '%Y-%m-01') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The subscription month already has expenditure or an invalid initial state';
    END IF;
  END`;

const ledgerInsert = sampleAware => `
  CREATE TRIGGER trg_sub_cost_ledger_insert BEFORE INSERT ON subscription_cost_allocations FOR EACH ROW
  BEGIN
    DECLARE subscription_lock INT UNSIGNED;
    DECLARE posting_lock INT UNSIGNED;
    DECLARE posted_time TIMESTAMP(3);
    SELECT id INTO subscription_lock FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
    SELECT id, posted_at INTO posting_lock, posted_time FROM subscription_cost_allocation_months
      WHERE subscription_id = NEW.subscription_id AND period_month = NEW.period_month
      ${sampleAware ? 'AND data_class = NEW.data_class' : ''} FOR SHARE;
    IF posting_lock IS NOT NULL AND (NOT (NEW.posting_id <=> posting_lock) OR posted_time IS NOT NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The cost allocation month already has a protected posting';
    END IF;
    ${sampleAware ? `IF NEW.posting_id IS NOT NULL AND posting_lock IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A ledger entry must match the data class of its posting';
    END IF;` : ''}
    IF NEW.posting_id IS NOT NULL AND (NEW.is_locked = TRUE
      OR NOT EXISTS (SELECT f.id FROM subscription_financial_history f
        JOIN subscription_terms t ON t.id = f.subscription_term_id
        WHERE f.id = NEW.financial_period_id AND t.subscription_id = NEW.subscription_id
          AND f.effective_from <= LAST_DAY(NEW.period_month)
          AND (f.effective_to IS NULL OR f.effective_to >= NEW.period_month)
          AND CAST(UPPER(TRIM(f.currency)) AS BINARY) = CAST(NEW.currency AS BINARY)
          ${sampleAware ? 'AND f.data_class = NEW.data_class' : ''})
      OR (NEW.cost_center_id IS NOT NULL AND NOT EXISTS (SELECT id FROM subscriptions
        WHERE id = NEW.subscription_id AND cost_center_id = NEW.cost_center_id AND department_id = NEW.department_id))
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The ledger entry requires a matching posted financial period and owning Cost Center';
    END IF;
  END`;

const ledgerProtectUpdate = sampleAware => `
  CREATE TRIGGER trg_sub_cost_ledger_protect_update BEFORE UPDATE ON subscription_cost_allocations FOR EACH ROW
  BEGIN
    DECLARE subscription_lock INT UNSIGNED;
    DECLARE posting_lock INT UNSIGNED;
    IF OLD.posting_id IS NULL AND (
      NOT (NEW.subscription_id <=> OLD.subscription_id) OR NOT (NEW.period_month <=> OLD.period_month)
    ) THEN
      SELECT id INTO subscription_lock FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
      SELECT id INTO posting_lock FROM subscription_cost_allocation_months
        WHERE subscription_id = NEW.subscription_id AND period_month = NEW.period_month
        ${sampleAware ? 'AND data_class = NEW.data_class' : ''} FOR SHARE;
      IF posting_lock IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The cost allocation month already has a protected posting';
      END IF;
    END IF;
    IF NOT (NEW.posting_id <=> OLD.posting_id)
      OR (OLD.posting_id IS NOT NULL AND (
        NEW.is_locked <> TRUE
        OR NOT (NEW.id <=> OLD.id)
        OR NOT (NEW.subscription_id <=> OLD.subscription_id)
        OR NOT (NEW.period_month <=> OLD.period_month)
        OR NOT (NEW.buh_id <=> OLD.buh_id)
        OR NOT (NEW.division_id <=> OLD.division_id)
        OR NOT (NEW.department_id <=> OLD.department_id)
        OR NOT (NEW.cost_center_id <=> OLD.cost_center_id)
        OR NOT (CAST(NEW.department_name AS BINARY) <=> CAST(OLD.department_name AS BINARY))
        OR NOT (CAST(NEW.division_name AS BINARY) <=> CAST(OLD.division_name AS BINARY))
        OR NOT (CAST(NEW.buh_name AS BINARY) <=> CAST(OLD.buh_name AS BINARY))
        OR NOT (NEW.financial_period_id <=> OLD.financial_period_id)
        OR NOT (NEW.bucket <=> OLD.bucket)
        OR NOT (NEW.currency <=> OLD.currency)
        OR NOT (NEW.amount <=> OLD.amount)
        OR NOT (NEW.calculated_at <=> OLD.calculated_at)
        OR NOT (CAST(NEW.allocation_basis AS BINARY) <=> CAST(OLD.allocation_basis AS BINARY))
        OR NOT (CAST(NEW.finance_classification AS BINARY) <=> CAST(OLD.finance_classification AS BINARY))
      ))
    THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Posted ledger entries can only be locked';
    END IF;
  END`;

const classGuards = [
  ['subscription_financial_history', `IF NOT EXISTS (SELECT 1 FROM subscription_terms WHERE id = NEW.subscription_term_id AND data_class = NEW.data_class) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A financial period must match the data class of its term'; END IF;`],
  ['subscription_documents', `IF (NEW.subscription_term_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM subscription_terms WHERE id = NEW.subscription_term_id AND data_class = NEW.data_class))
      OR (NEW.financial_history_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM subscription_financial_history WHERE id = NEW.financial_history_id AND data_class = NEW.data_class))
      OR (NEW.invoice_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM subscription_invoices WHERE id = NEW.invoice_id AND data_class = NEW.data_class))
      OR (NEW.data_class <> 'official' AND NEW.renewal_id IS NOT NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A document must match the data class of its linked records'; END IF;`],
  ['subscription_financial_adjustments', `IF NOT EXISTS (SELECT 1 FROM subscription_documents WHERE id = NEW.document_id AND data_class = NEW.data_class)
      OR NOT EXISTS (SELECT 1 FROM subscription_financial_history WHERE id = NEW.original_period_id AND data_class = NEW.data_class) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An adjustment must match the data class of its document and period'; END IF;`],
];

exports.up = async function up(knex) {
  for (const table of TABLES) {
    await knex.raw(`ALTER TABLE ?? ADD COLUMN data_class VARCHAR(20) NOT NULL DEFAULT 'official',
      ADD CONSTRAINT ?? CHECK (data_class IN ('official', 'sample'))`, [table, 'chk_' + short[table] + '_data_class']);
  }
  await knex.raw(`ALTER TABLE subscription_terms ADD CONSTRAINT chk_sub_terms_sample_status
    CHECK ((data_class = 'sample') = (TRIM(status) = 'sample'))`);
  await knex.raw(`ALTER TABLE subscription_cost_allocation_months DROP INDEX uq_sub_cost_month,
    ADD UNIQUE KEY uq_sub_cost_month (subscription_id, period_month, data_class)`);
  await knex.raw('ALTER TABLE subscription_cost_allocations ADD INDEX idx_sub_cost_alloc_class_month (data_class, period_month)');

  for (const [name, body] of [['trg_sub_cost_month_insert', monthInsert(true)], ['trg_sub_cost_ledger_insert', ledgerInsert(true)],
    ['trg_sub_cost_ledger_protect_update', ledgerProtectUpdate(true)]]) {
    await knex.raw('DROP TRIGGER IF EXISTS ' + name);
    await knex.raw(body);
  }
  for (const [table, body] of classGuards) {
    await knex.raw(`CREATE TRIGGER trg_${short[table]}_data_class_match BEFORE INSERT ON ${table} FOR EACH ROW BEGIN ${body} END`);
  }
  for (const table of TABLES.filter(name => !IMMUTABLE.has(name))) {
    await knex.raw(`CREATE TRIGGER trg_${short[table]}_data_class_fixed BEFORE UPDATE ON ${table} FOR EACH ROW BEGIN
      IF NEW.data_class <> OLD.data_class THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A financial data class cannot change'; END IF; END`);
  }
};

exports.down = async function down(knex) {
  const [[{ n }]] = await knex.raw("SELECT COUNT(*) AS n FROM subscription_terms WHERE data_class <> 'official'");
  if (Number(n)) throw new Error('Remove SAMPLE financial records before reverting the data class migration.');
  for (const table of TABLES.filter(name => !IMMUTABLE.has(name))) await knex.raw(`DROP TRIGGER IF EXISTS trg_${short[table]}_data_class_fixed`);
  for (const [table] of classGuards) await knex.raw(`DROP TRIGGER IF EXISTS trg_${short[table]}_data_class_match`);
  for (const [name, body] of [['trg_sub_cost_month_insert', monthInsert(false)], ['trg_sub_cost_ledger_insert', ledgerInsert(false)],
    ['trg_sub_cost_ledger_protect_update', ledgerProtectUpdate(false)]]) {
    await knex.raw('DROP TRIGGER IF EXISTS ' + name);
    await knex.raw(body);
  }
  await knex.raw('ALTER TABLE subscription_cost_allocations DROP INDEX idx_sub_cost_alloc_class_month');
  await knex.raw(`ALTER TABLE subscription_cost_allocation_months DROP INDEX uq_sub_cost_month,
    ADD UNIQUE KEY uq_sub_cost_month (subscription_id, period_month)`);
  await knex.raw('ALTER TABLE subscription_terms DROP CHECK chk_sub_terms_sample_status');
  for (const table of TABLES) {
    await knex.raw('ALTER TABLE ?? DROP CHECK ??, DROP COLUMN data_class', [table, 'chk_' + short[table] + '_data_class']);
  }
};
