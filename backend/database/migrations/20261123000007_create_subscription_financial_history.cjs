'use strict';

// MySQL DDL commits implicitly.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('subscription_financial_history')) {
    throw new Error('subscription_financial_history already exists. Review its schema and migration history.');
  }

  await knex.raw(`
  CREATE TABLE subscription_financial_history (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    subscription_term_id INT UNSIGNED NOT NULL,
    currency VARCHAR(3) NOT NULL,
    unit_price DECIMAL(14,2) NULL,
    quantity INT NULL,
    discount_amount DECIMAL(14,2) NULL,
    tax_percentage DECIMAL(7,4) NULL,
    tax_amount DECIMAL(14,2) NULL,
    total_amount DECIMAL(14,2) NOT NULL,
    monthly_equivalent DECIMAL(14,2) NULL,
    effective_from DATE NOT NULL,
    effective_to DATE NULL,
    change_reason VARCHAR(255) NULL,
    changed_by INT UNSIGNED NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_sub_fin_history_term_start (subscription_term_id, effective_from),
    KEY idx_sub_fin_history_changed_by (changed_by),
    CONSTRAINT chk_sub_fin_history_currency CHECK (CHAR_LENGTH(TRIM(currency)) = 3),
    CONSTRAINT chk_sub_fin_history_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
    CONSTRAINT fk_sub_fin_history_term FOREIGN KEY (subscription_term_id)
      REFERENCES subscription_terms (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_sub_fin_history_changed_by FOREIGN KEY (changed_by)
      REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);

  // A current period can be closed once. Preserve all quoted amounts, currency and audit fields.
  await knex.raw(`
  CREATE TRIGGER trg_sub_fin_history_preserve_update
  BEFORE UPDATE ON subscription_financial_history
  FOR EACH ROW
  BEGIN
    IF NOT (NEW.id <=> OLD.id)
      OR NOT (NEW.subscription_term_id <=> OLD.subscription_term_id)
      OR NOT (CAST(NEW.currency AS BINARY) <=> CAST(OLD.currency AS BINARY))
      OR NOT (NEW.unit_price <=> OLD.unit_price)
      OR NOT (NEW.quantity <=> OLD.quantity)
      OR NOT (NEW.discount_amount <=> OLD.discount_amount)
      OR NOT (NEW.tax_percentage <=> OLD.tax_percentage)
      OR NOT (NEW.tax_amount <=> OLD.tax_amount)
      OR NOT (NEW.total_amount <=> OLD.total_amount)
      OR NOT (NEW.monthly_equivalent <=> OLD.monthly_equivalent)
      OR NOT (NEW.effective_from <=> OLD.effective_from)
      OR NOT (CAST(NEW.change_reason AS BINARY) <=> CAST(OLD.change_reason AS BINARY))
      OR NOT (NEW.changed_by <=> OLD.changed_by)
      OR NOT (NEW.created_at <=> OLD.created_at)
      OR (OLD.effective_to IS NOT NULL AND NOT (NEW.effective_to <=> OLD.effective_to))
    THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Financial history is immutable except for closing an open period';
    END IF;
  END
  `);
  await knex.raw(`
  CREATE TRIGGER trg_sub_fin_history_preserve_delete
  BEFORE DELETE ON subscription_financial_history
  FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Financial history records cannot be deleted'
  `);
};

exports.down = async function down(knex) {
  if (!await knex.schema.hasTable('subscription_financial_history')) return;
  if (await knex('subscription_financial_history').first('id')) {
    throw new Error('Cannot drop subscription_financial_history while records exist.');
  }

  return knex.schema.dropTable('subscription_financial_history');
};
