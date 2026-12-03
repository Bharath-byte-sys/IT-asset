'use strict';

// Phase 2 PRD §5.14–5.15, §7 and §6 "Depreciation & Disposal".
// Net book value = the latest posted closing_book_value in asset_depreciation_entries
// (or capitalized_cost when nothing is posted yet). It is never typed in by hand.
// Disposal approvals are kept in their own table: the Phase 1 approval_requests table only accepts
// request_type 'subscription' | 'renewal' and is tied to subscriptions, so reusing it would mean
// changing a Phase 1 table. See docs/phase2-physical-asset-database.md for the alternative.
// MySQL commits DDL implicitly, so this migration runs outside a transaction.
exports.config = { transaction: false };

const TABLE_OPTIONS = 'ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci';
const tables = [
  'asset_disposal_approvals',
  'asset_disposals',
  'asset_depreciation_entries',
  'asset_depreciation_schedules',
];

exports.up = async function up(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table)) {
      throw new Error(table + ' already exists. Review its schema and migration history.');
    }
  }

  // The policy values are copied onto the schedule so a later policy change never rewrites history.
  await knex.raw(`
    CREATE TABLE asset_depreciation_schedules (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      asset_id INT UNSIGNED NOT NULL,
      policy_id INT UNSIGNED NULL,
      method VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      depreciable_cost DECIMAL(18,2) NOT NULL,
      residual_value DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      useful_life_months SMALLINT UNSIGNED NOT NULL,
      wdv_rate_percent DECIMAL(5,2) NULL,
      frequency VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'monthly',
      start_date DATE NOT NULL,
      end_date DATE NULL,
      status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
      reason VARCHAR(400) NULL,
      created_by INT UNSIGNED NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      open_asset_id INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status = 'active' THEN asset_id END) STORED,
      UNIQUE KEY uq_asset_depreciation_schedules_active (open_asset_id),
      UNIQUE KEY uq_asset_depreciation_schedules_id_asset (id, asset_id),
      KEY idx_asset_depreciation_schedules_asset (asset_id, start_date),
      KEY idx_asset_depreciation_schedules_policy (policy_id),
      CONSTRAINT fk_asset_depreciation_schedules_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_depreciation_schedules_policy FOREIGN KEY (policy_id) REFERENCES depreciation_policies (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_depreciation_schedules_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_depreciation_schedules_method CHECK (
        (method = 'straight_line' AND wdv_rate_percent IS NULL)
        OR (method = 'written_down_value' AND wdv_rate_percent > 0 AND wdv_rate_percent <= 100)
      ),
      CONSTRAINT chk_asset_depreciation_schedules_values CHECK (
        depreciable_cost >= 0 AND residual_value >= 0 AND residual_value <= depreciable_cost
        AND useful_life_months BETWEEN 1 AND 600
      ),
      CONSTRAINT chk_asset_depreciation_schedules_frequency CHECK (frequency IN ('monthly', 'quarterly', 'yearly')),
      CONSTRAINT chk_asset_depreciation_schedules_status CHECK (status IN ('active', 'superseded', 'stopped')),
      CONSTRAINT chk_asset_depreciation_schedules_dates CHECK (end_date IS NULL OR end_date >= start_date)
    ) ${TABLE_OPTIONS}
  `);

  // One row per asset per period. Straight line example (PRD §5.14):
  // (100,000 - 10,000) / 60 months = 1,500 per month.
  await knex.raw(`
    CREATE TABLE asset_depreciation_entries (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      schedule_id INT UNSIGNED NOT NULL,
      asset_id INT UNSIGNED NOT NULL,
      period_start DATE NOT NULL,
      period_end DATE NOT NULL,
      financial_year CHAR(7) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      opening_book_value DECIMAL(18,2) NOT NULL,
      depreciation_amount DECIMAL(18,2) NOT NULL,
      accumulated_depreciation DECIMAL(18,2) NOT NULL,
      closing_book_value DECIMAL(18,2) NOT NULL,
      status VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'calculated',
      posted_by_user_id INT UNSIGNED NULL,
      posted_at DATETIME(3) NULL,
      reversal_of_entry_id BIGINT UNSIGNED NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      UNIQUE KEY uq_asset_depreciation_entries_period (schedule_id, period_start, status),
      KEY idx_asset_depreciation_entries_asset (asset_id, period_end, id),
      KEY idx_asset_depreciation_entries_fy (financial_year, asset_id),
      KEY idx_asset_depreciation_entries_schedule (schedule_id, asset_id),
      KEY idx_asset_depreciation_entries_reversal (reversal_of_entry_id),
      CONSTRAINT fk_asset_depreciation_entries_schedule FOREIGN KEY (schedule_id, asset_id)
        REFERENCES asset_depreciation_schedules (id, asset_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_depreciation_entries_posted_by FOREIGN KEY (posted_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_depreciation_entries_reversal FOREIGN KEY (reversal_of_entry_id)
        REFERENCES asset_depreciation_entries (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_depreciation_entries_period CHECK (period_end >= period_start),
      CONSTRAINT chk_asset_depreciation_entries_fy CHECK (REGEXP_LIKE(financial_year, '^[0-9]{4}-[0-9]{2}$', 'c')),
      CONSTRAINT chk_asset_depreciation_entries_math CHECK (
        opening_book_value >= 0 AND accumulated_depreciation >= 0 AND closing_book_value >= 0
        AND closing_book_value = opening_book_value - depreciation_amount
      ),
      CONSTRAINT chk_asset_depreciation_entries_status CHECK (
        (status = 'calculated' AND posted_at IS NULL)
        OR (status IN ('posted', 'reversed') AND posted_at IS NOT NULL AND posted_by_user_id IS NOT NULL)
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_disposals (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      asset_id INT UNSIGNED NOT NULL,
      disposal_reason VARCHAR(500) NOT NULL,
      disposal_method VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      asset_condition VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      requested_date DATE NOT NULL,
      disposal_date DATE NULL,
      currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'INR',
      purchase_cost_at_disposal DECIMAL(18,2) NULL,
      accumulated_depreciation_at_disposal DECIMAL(18,2) NULL,
      book_value_at_disposal DECIMAL(18,2) NULL,
      sale_value DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      disposal_charges DECIMAL(18,2) NOT NULL DEFAULT 0.00,
      gain_loss DECIMAL(18,2) GENERATED ALWAYS AS (sale_value - disposal_charges - COALESCE(book_value_at_disposal, 0)) STORED,
      buyer_or_recipient VARCHAR(200) NULL,
      data_sanitization_required TINYINT(1) NOT NULL DEFAULT 0,
      data_sanitized_at DATETIME(3) NULL,
      sanitization_method VARCHAR(100) NULL,
      sanitization_certificate_ref VARCHAR(100) NULL,
      sanitized_by_user_id INT UNSIGNED NULL,
      status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'requested',
      requested_by_user_id INT UNSIGNED NOT NULL,
      completed_by_user_id INT UNSIGNED NULL,
      completed_at DATETIME(3) NULL,
      remarks VARCHAR(1000) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      updated_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      -- Zero or one live disposal per asset; rejected or cancelled requests stay as history.
      live_asset_id INT UNSIGNED GENERATED ALWAYS AS (
        CASE WHEN status NOT IN ('rejected', 'cancelled') THEN asset_id END
      ) STORED,
      UNIQUE KEY uq_asset_disposals_live (live_asset_id),
      KEY idx_asset_disposals_asset (asset_id),
      KEY idx_asset_disposals_date (disposal_date, id),
      KEY idx_asset_disposals_status (status),
      CONSTRAINT fk_asset_disposals_asset FOREIGN KEY (asset_id) REFERENCES physical_assets (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_disposals_sanitized_by FOREIGN KEY (sanitized_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_disposals_requested_by FOREIGN KEY (requested_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_disposals_completed_by FOREIGN KEY (completed_by_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_disposals_reason CHECK (CHAR_LENGTH(TRIM(disposal_reason)) > 0),
      CONSTRAINT chk_asset_disposals_method CHECK (
        disposal_method IN ('sale', 'scrap', 'donation', 'e_waste', 'vendor_return', 'other')
      ),
      CONSTRAINT chk_asset_disposals_condition CHECK (asset_condition IN ('new', 'good', 'fair', 'poor', 'damaged')),
      CONSTRAINT chk_asset_disposals_money CHECK (
        sale_value >= 0 AND disposal_charges >= 0
        AND (book_value_at_disposal IS NULL OR book_value_at_disposal >= 0)
        AND REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c')
      ),
      CONSTRAINT chk_asset_disposals_status CHECK (
        status IN ('requested', 'pending_approval', 'approved', 'rejected', 'completed', 'cancelled')
      ),
      -- Completion needs the final values and, for storage devices, a sanitization record (PRD §5.15).
      CONSTRAINT chk_asset_disposals_completion CHECK (
        status <> 'completed' OR (
          disposal_date IS NOT NULL AND completed_at IS NOT NULL AND completed_by_user_id IS NOT NULL
          AND book_value_at_disposal IS NOT NULL
          AND (data_sanitization_required = 0 OR (data_sanitized_at IS NOT NULL AND sanitized_by_user_id IS NOT NULL))
        )
      )
    ) ${TABLE_OPTIONS}
  `);

  await knex.raw(`
    CREATE TABLE asset_disposal_approvals (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      disposal_id INT UNSIGNED NOT NULL,
      approval_level TINYINT UNSIGNED NOT NULL DEFAULT 1,
      approver_user_id INT UNSIGNED NOT NULL,
      decision VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
      decided_at DATETIME(3) NULL,
      remarks VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
      UNIQUE KEY uq_asset_disposal_approvals_level (disposal_id, approval_level),
      KEY idx_asset_disposal_approvals_approver (approver_user_id, decision),
      CONSTRAINT fk_asset_disposal_approvals_disposal FOREIGN KEY (disposal_id) REFERENCES asset_disposals (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_asset_disposal_approvals_approver FOREIGN KEY (approver_user_id) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_asset_disposal_approvals_decision CHECK (
        (decision = 'pending' AND decided_at IS NULL)
        OR (decision IN ('approved', 'rejected', 'returned') AND decided_at IS NOT NULL)
      ),
      CONSTRAINT chk_asset_disposal_approvals_level CHECK (approval_level BETWEEN 1 AND 9)
    ) ${TABLE_OPTIONS}
  `);

  // --- Guards ----------------------------------------------------------------------------
  await knex.raw(`
    CREATE TRIGGER trg_asset_depreciation_entries_before_update BEFORE UPDATE ON asset_depreciation_entries FOR EACH ROW
    BEGIN
      IF OLD.status IN ('posted', 'reversed') AND NOT (OLD.status = 'posted' AND NEW.status = 'reversed') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Posted depreciation entries can only be reversed';
      END IF;
      IF OLD.status <> 'calculated' AND (NEW.depreciation_amount <> OLD.depreciation_amount
        OR NEW.closing_book_value <> OLD.closing_book_value OR NEW.period_start <> OLD.period_start) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Posted depreciation amounts are immutable';
      END IF;
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_disposals_before_update BEFORE UPDATE ON asset_disposals FOR EACH ROW
    BEGIN
      IF OLD.status IN ('completed', 'rejected', 'cancelled') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Finished disposals are immutable';
      END IF;
      IF NEW.asset_id <> OLD.asset_id THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Disposal asset cannot change';
      END IF;
      IF OLD.status <> NEW.status AND NOT (
        (OLD.status = 'requested' AND NEW.status IN ('pending_approval', 'cancelled')) OR
        (OLD.status = 'pending_approval' AND NEW.status IN ('approved', 'rejected', 'requested', 'cancelled')) OR
        (OLD.status = 'approved' AND NEW.status IN ('completed', 'cancelled'))
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid disposal status transition';
      END IF;
      -- Approval cannot be bypassed: every configured level must be approved first (PRD §4.2).
      IF NEW.status = 'approved' AND OLD.status <> 'approved' AND (
        NOT EXISTS (SELECT 1 FROM asset_disposal_approvals WHERE disposal_id = NEW.id)
        OR EXISTS (SELECT 1 FROM asset_disposal_approvals WHERE disposal_id = NEW.id AND decision <> 'approved')
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Every disposal approval level must be approved first';
      END IF;
      SET NEW.updated_at = UTC_TIMESTAMP(3);
    END
  `);
  await knex.raw(`
    CREATE TRIGGER trg_asset_disposal_approvals_before_update BEFORE UPDATE ON asset_disposal_approvals FOR EACH ROW
    BEGIN
      IF OLD.decision <> 'pending' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Recorded disposal decisions are immutable';
      END IF;
    END
  `);
  for (const table of tables) {
    await knex.raw('CREATE TRIGGER ?? BEFORE DELETE ON ?? FOR EACH ROW ' +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Depreciation and disposal records cannot be deleted'",
    ['trg_' + table + '_no_delete', table]);
  }
};

exports.down = async function down(knex) {
  for (const table of tables) {
    if (await knex.schema.hasTable(table) && await knex(table).first()) {
      throw new Error('Cannot remove depreciation and disposal tables while ' + table + ' contains records.');
    }
  }
  for (const table of tables) await knex.schema.dropTableIfExists(table);
};
