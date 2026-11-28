'use strict';

// The monthly header holds posting evidence and closing state. Amounts stay in the existing ledger.
exports.config = { transaction: false };

const legacyScope =
  "((buh_id IS NULL AND division_id IS NULL AND department_id IS NULL " +
  "AND TRIM(allocation_basis) IN ('organization_wide', 'unallocated')) " +
  "OR ((buh_id IS NOT NULL OR division_id IS NOT NULL OR department_id IS NOT NULL) " +
  "AND TRIM(allocation_basis) NOT IN ('organization_wide', 'unallocated')))";

const triggers = [
  ['trg_sub_cost_month_insert', 'BEFORE INSERT ON subscription_cost_allocation_months', `
    DECLARE subscription_lock INT UNSIGNED;
    DECLARE existing_entry INT UNSIGNED;
    SELECT id INTO subscription_lock FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
    SELECT id INTO existing_entry FROM subscription_cost_allocations
      WHERE subscription_id = NEW.subscription_id AND period_month = NEW.period_month LIMIT 1 FOR UPDATE;
    IF NEW.posted_at IS NOT NULL OR NEW.closed_at IS NOT NULL OR existing_entry IS NOT NULL
      OR NEW.period_month >= DATE_FORMAT(UTC_DATE(), '%Y-%m-01') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The subscription month already has expenditure or an invalid initial state';
    END IF;`],
  ['trg_sub_cost_month_advance', 'BEFORE UPDATE ON subscription_cost_allocation_months', `
    IF NOT (NEW.id <=> OLD.id)
      OR NOT (NEW.subscription_id <=> OLD.subscription_id)
      OR NOT (NEW.period_month <=> OLD.period_month)
      OR NOT (NEW.posted_by <=> OLD.posted_by)
      OR NOT (CAST(NEW.approval_reference AS BINARY) <=> CAST(OLD.approval_reference AS BINARY))
      OR OLD.closed_at IS NOT NULL
      OR (OLD.posted_at IS NULL AND (NEW.posted_at IS NULL OR NEW.closed_at IS NOT NULL
        OR NOT EXISTS (SELECT id FROM subscription_cost_allocations WHERE posting_id = OLD.id)))
      OR (OLD.posted_at IS NOT NULL AND (NOT (NEW.posted_at <=> OLD.posted_at) OR NEW.closed_at IS NULL
        OR NEW.period_month >= DATE_FORMAT(UTC_DATE(), '%Y-%m-01')
        OR EXISTS (SELECT id FROM subscription_cost_allocations WHERE posting_id = OLD.id AND is_locked = FALSE)))
    THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A cost allocation month can only advance from posting to closing';
    END IF;`],
  ['trg_sub_cost_month_keep', 'BEFORE DELETE ON subscription_cost_allocation_months', `
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Cost allocation month controls cannot be deleted';`],
  ['trg_sub_cost_ledger_insert', 'BEFORE INSERT ON subscription_cost_allocations', `
    DECLARE subscription_lock INT UNSIGNED;
    DECLARE posting_lock INT UNSIGNED;
    DECLARE posted_time TIMESTAMP(3);
    SELECT id INTO subscription_lock FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
    SELECT id, posted_at INTO posting_lock, posted_time FROM subscription_cost_allocation_months
      WHERE subscription_id = NEW.subscription_id AND period_month = NEW.period_month FOR SHARE;
    IF posting_lock IS NOT NULL AND (NOT (NEW.posting_id <=> posting_lock) OR posted_time IS NOT NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The cost allocation month already has a protected posting';
    END IF;
    IF NEW.posting_id IS NOT NULL AND (NEW.is_locked = TRUE
      OR NOT EXISTS (SELECT f.id FROM subscription_financial_history f
        JOIN subscription_terms t ON t.id = f.subscription_term_id
        WHERE f.id = NEW.financial_period_id AND t.subscription_id = NEW.subscription_id
          AND f.effective_from <= LAST_DAY(NEW.period_month)
          AND (f.effective_to IS NULL OR f.effective_to >= NEW.period_month)
          AND CAST(UPPER(TRIM(f.currency)) AS BINARY) = CAST(NEW.currency AS BINARY))
      OR (NEW.cost_center_id IS NOT NULL AND NOT EXISTS (SELECT id FROM subscriptions
        WHERE id = NEW.subscription_id AND cost_center_id = NEW.cost_center_id AND department_id = NEW.department_id))
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The ledger entry requires a matching posted financial period and owning Cost Center';
    END IF;`],
  ['trg_sub_cost_ledger_protect_update',
    'BEFORE UPDATE ON subscription_cost_allocations FOR EACH ROW FOLLOWS trg_sub_cost_alloc_lock_update', `
    DECLARE subscription_lock INT UNSIGNED;
    DECLARE posting_lock INT UNSIGNED;
    IF OLD.posting_id IS NULL AND (
      NOT (NEW.subscription_id <=> OLD.subscription_id) OR NOT (NEW.period_month <=> OLD.period_month)
    ) THEN
      SELECT id INTO subscription_lock FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
      SELECT id INTO posting_lock FROM subscription_cost_allocation_months
        WHERE subscription_id = NEW.subscription_id AND period_month = NEW.period_month FOR SHARE;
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
    END IF;`],
  ['trg_sub_cost_ledger_protect_delete',
    'BEFORE DELETE ON subscription_cost_allocations FOR EACH ROW FOLLOWS trg_sub_cost_alloc_lock_delete', `
    IF OLD.posting_id IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Posted ledger entries cannot be deleted';
    END IF;`],
  ['trg_sub_cost_rules_protect_update', 'BEFORE UPDATE ON subscription_cost_allocation_rules', `
    IF NOT (NEW.rule_set_id <=> OLD.rule_set_id)
      OR (OLD.rule_set_id IS NOT NULL AND (
        OLD.effective_to IS NOT NULL OR NEW.effective_to IS NULL
        OR NOT (NEW.id <=> OLD.id)
        OR NOT (NEW.subscription_id <=> OLD.subscription_id)
        OR NOT (NEW.department_id <=> OLD.department_id)
        OR NOT (NEW.effective_from <=> OLD.effective_from)
        OR NOT (NEW.allocation_percentage <=> OLD.allocation_percentage)
        OR NOT (NEW.manual_amount <=> OLD.manual_amount)
        OR NOT (NEW.manual_currency <=> OLD.manual_currency)
        OR NOT (NEW.created_by <=> OLD.created_by)
        OR NOT (NEW.created_at <=> OLD.created_at)
        OR NOT (CAST(NEW.finance_classification AS BINARY) <=> CAST(OLD.finance_classification AS BINARY))
        OR NOT (CAST(NEW.allocation_method AS BINARY) <=> CAST(OLD.allocation_method AS BINARY))
        OR EXISTS (SELECT id FROM subscription_cost_allocations
          WHERE subscription_id = OLD.subscription_id AND LAST_DAY(period_month) > NEW.effective_to)
      ))
    THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Saved allocation rules can only close before unposted dates';
    END IF;`],
  ['trg_sub_cost_rules_protect_delete', 'BEFORE DELETE ON subscription_cost_allocation_rules', `
    IF OLD.rule_set_id IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Saved allocation rules cannot be deleted';
    END IF;`],
];

exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE subscription_cost_allocation_rules
      ADD COLUMN rule_set_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ADD COLUMN manual_amount DECIMAL(14,2) NULL,
      ADD COLUMN manual_currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ADD COLUMN created_by INT UNSIGNED NULL,
      ADD UNIQUE KEY uq_sub_cost_rules_target (rule_set_id, (COALESCE(department_id, 0))),
      ADD CONSTRAINT fk_sub_cost_rules_created_by FOREIGN KEY (created_by) REFERENCES users(id),
      ADD CONSTRAINT chk_sub_cost_rules_config CHECK (
        rule_set_id IS NULL OR (
          created_by IS NOT NULL
          AND (manual_currency IS NULL OR REGEXP_LIKE(manual_currency, '^[A-Z]{3}$', 'c'))
          AND (
            (allocation_method IN ('dedicated', 'seat_based') AND department_id IS NULL
              AND allocation_percentage IS NULL AND manual_amount IS NULL AND manual_currency IS NULL)
            OR (allocation_method IN ('equal', 'license_based') AND department_id IS NOT NULL
              AND allocation_percentage IS NULL AND manual_amount IS NULL AND manual_currency IS NULL)
            OR (allocation_method = 'percentage' AND department_id IS NOT NULL
              AND allocation_percentage IS NOT NULL AND allocation_percentage > 0
              AND manual_amount IS NULL AND manual_currency IS NULL)
            OR (allocation_method = 'manual' AND department_id IS NOT NULL
              AND allocation_percentage IS NULL AND manual_amount IS NOT NULL AND manual_amount >= 0
              AND manual_currency IS NOT NULL AND DAYOFMONTH(effective_from) = 1
              AND effective_to IS NOT NULL AND effective_to = LAST_DAY(effective_from))
          )
        )
      )
  `);
  await knex.raw(`
    CREATE TABLE subscription_cost_allocation_months (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      subscription_id INT UNSIGNED NOT NULL,
      period_month DATE NOT NULL,
      approval_reference VARCHAR(255) NOT NULL,
      posted_by INT UNSIGNED NOT NULL,
      posted_at TIMESTAMP(3) NULL,
      closed_by INT UNSIGNED NULL,
      closed_at TIMESTAMP(3) NULL,
      UNIQUE KEY uq_sub_cost_month (subscription_id, period_month),
      UNIQUE KEY uq_sub_cost_month_scope (id, subscription_id, period_month),
      CONSTRAINT fk_sub_cost_month_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id),
      CONSTRAINT fk_sub_cost_month_poster FOREIGN KEY (posted_by) REFERENCES users(id),
      CONSTRAINT fk_sub_cost_month_closer FOREIGN KEY (closed_by) REFERENCES users(id),
      CONSTRAINT chk_sub_cost_month_date CHECK (DAYOFMONTH(period_month) = 1),
      CONSTRAINT chk_sub_cost_month_approval CHECK (CHAR_LENGTH(TRIM(approval_reference)) > 0),
      CONSTRAINT chk_sub_cost_month_close CHECK (
        (closed_at IS NULL AND closed_by IS NULL)
        OR (closed_by IS NOT NULL AND posted_at IS NOT NULL AND closed_at IS NOT NULL AND closed_at >= posted_at)
      )
    ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
  await knex.raw(`
    ALTER TABLE subscription_cost_allocations
      ADD COLUMN posting_id INT UNSIGNED NULL,
      ADD COLUMN financial_period_id INT UNSIGNED NULL,
      ADD COLUMN cost_center_id INT UNSIGNED NULL,
      ADD COLUMN department_name VARCHAR(255) NULL,
      ADD COLUMN division_name VARCHAR(255) NULL,
      ADD COLUMN buh_name VARCHAR(255) NULL,
      ADD COLUMN currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ADD COLUMN bucket VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ADD KEY idx_sub_cost_ledger_posting (posting_id, subscription_id, period_month),
      ADD KEY idx_sub_cost_ledger_financial_period (financial_period_id),
      ADD KEY idx_sub_cost_ledger_cost_center (cost_center_id, department_id),
      ADD CONSTRAINT fk_sub_cost_ledger_posting FOREIGN KEY (posting_id, subscription_id, period_month)
        REFERENCES subscription_cost_allocation_months(id, subscription_id, period_month),
      ADD CONSTRAINT fk_sub_cost_ledger_financial_period FOREIGN KEY (financial_period_id)
        REFERENCES subscription_financial_history(id),
      ADD CONSTRAINT fk_sub_cost_ledger_cost_center FOREIGN KEY (cost_center_id, department_id)
        REFERENCES cost_centers(id, department_id),
      DROP CHECK chk_sub_cost_alloc_scope,
      ADD CONSTRAINT chk_sub_cost_alloc_scope CHECK (
        (posting_id IS NULL AND financial_period_id IS NULL AND cost_center_id IS NULL
          AND currency IS NULL AND bucket IS NULL AND ${legacyScope})
        OR (posting_id IS NOT NULL AND financial_period_id IS NOT NULL AND currency IS NOT NULL
          AND REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c') AND amount >= 0 AND bucket IS NOT NULL
          AND (
            (bucket = 'allocated' AND department_id IS NOT NULL)
            OR (bucket IN ('unused', 'pending', 'unattributed') AND department_id IS NULL
              AND division_id IS NULL AND buh_id IS NULL AND cost_center_id IS NULL)
          )
        )
      )
  `);
  for (const [name, clause, body] of triggers) {
    const target = clause.includes('FOR EACH ROW') ? clause : clause + ' FOR EACH ROW';
    await knex.raw('CREATE TRIGGER ' + name + ' ' + target + ' BEGIN ' + body + ' END');
  }
};

exports.down = async function down(knex) {
  if (await knex('subscription_cost_allocation_rules').whereNotNull('rule_set_id').first('id')
      || await knex('subscription_cost_allocation_months').first('id')) {
    throw new Error('Cannot remove cost allocation configuration or posting history.');
  }
  for (const [name] of triggers) await knex.raw('DROP TRIGGER IF EXISTS ??', [name]);
  await knex.raw(`
    ALTER TABLE subscription_cost_allocations
      DROP FOREIGN KEY fk_sub_cost_ledger_posting,
      DROP FOREIGN KEY fk_sub_cost_ledger_financial_period,
      DROP FOREIGN KEY fk_sub_cost_ledger_cost_center,
      DROP KEY idx_sub_cost_ledger_posting,
      DROP KEY idx_sub_cost_ledger_financial_period,
      DROP KEY idx_sub_cost_ledger_cost_center,
      DROP CHECK chk_sub_cost_alloc_scope,
      DROP COLUMN posting_id, DROP COLUMN financial_period_id, DROP COLUMN cost_center_id,
      DROP COLUMN currency, DROP COLUMN bucket,
      DROP COLUMN department_name, DROP COLUMN division_name, DROP COLUMN buh_name,
      ADD CONSTRAINT chk_sub_cost_alloc_scope CHECK (${legacyScope})
  `);
  await knex.schema.dropTable('subscription_cost_allocation_months');
  await knex.raw(`
    ALTER TABLE subscription_cost_allocation_rules
      DROP FOREIGN KEY fk_sub_cost_rules_created_by,
      DROP KEY uq_sub_cost_rules_target,
      DROP CHECK chk_sub_cost_rules_config,
      DROP COLUMN rule_set_id, DROP COLUMN manual_amount, DROP COLUMN manual_currency, DROP COLUMN created_by
  `);
};
