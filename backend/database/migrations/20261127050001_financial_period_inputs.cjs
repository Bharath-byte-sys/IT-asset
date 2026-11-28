'use strict';

// MySQL DDL commits implicitly. Existing periods keep null for newly introduced inputs.
exports.config = { transaction: false };

exports.up = async function up(knex) {
  await knex.raw(
    "ALTER TABLE subscription_financial_history " +
    "ADD COLUMN pricing_model VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NULL, " +
    "ADD COLUMN billing_months SMALLINT UNSIGNED NULL, " +
    "ADD COLUMN exchange_currency VARCHAR(3) CHARACTER SET ascii COLLATE ascii_bin NULL, " +
    "ADD COLUMN exchange_rate DECIMAL(24,12) NULL, " +
    "ADD CONSTRAINT chk_sub_fin_history_pricing_model CHECK (pricing_model IN ('per_seat', 'fixed')), " +
    "ADD CONSTRAINT chk_sub_fin_history_duration CHECK (billing_months >= 13), " +
    "ADD CONSTRAINT chk_sub_fin_history_exchange CHECK (" +
      "(exchange_currency IS NULL AND exchange_rate IS NULL) OR " +
      "(exchange_currency IS NOT NULL AND exchange_rate IS NOT NULL AND exchange_rate > 0 " +
        "AND REGEXP_LIKE(exchange_currency, '^[A-Z]{3}$', 'c') " +
        "AND UPPER(TRIM(currency)) <> exchange_currency)" +
    ")"
  );
  await knex.raw(
    "CREATE TRIGGER trg_sub_fin_history_inputs_immutable " +
    "BEFORE UPDATE ON subscription_financial_history FOR EACH ROW " +
    "FOLLOWS trg_sub_fin_history_preserve_update " +
    "BEGIN " +
      "IF NOT (NEW.pricing_model <=> OLD.pricing_model) " +
        "OR NOT (NEW.billing_months <=> OLD.billing_months) " +
        "OR NOT (NEW.exchange_currency <=> OLD.exchange_currency) " +
        "OR NOT (NEW.exchange_rate <=> OLD.exchange_rate) THEN " +
        "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Posted financial calculation inputs are immutable'; " +
      "END IF; " +
    "END"
  );
};

exports.down = async function down(knex) {
  const used = await knex('subscription_financial_history').whereNotNull('pricing_model')
    .orWhereNotNull('billing_months').orWhereNotNull('exchange_currency').orWhereNotNull('exchange_rate').first('id');
  if (used) throw new Error('Cannot remove recorded financial calculation inputs.');
  await knex.raw('DROP TRIGGER IF EXISTS trg_sub_fin_history_inputs_immutable');
  await knex.raw(
    'ALTER TABLE subscription_financial_history ' +
    'DROP CHECK chk_sub_fin_history_pricing_model, DROP CHECK chk_sub_fin_history_duration, ' +
    'DROP CHECK chk_sub_fin_history_exchange, DROP COLUMN pricing_model, DROP COLUMN billing_months, ' +
    'DROP COLUMN exchange_currency, DROP COLUMN exchange_rate'
  );
};
