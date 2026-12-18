'use strict';

exports.config = { transaction: false };

exports.up = async db => {
  await db.raw(`
    CREATE TABLE vendor_billing_periods (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      vendor_id INT UNSIGNED NOT NULL,
      billing_cycle VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      amount DECIMAL(14,2) NOT NULL,
      effective_from DATETIME(6) NOT NULL,
      effective_to DATETIME(6) NULL,
      changed_by INT UNSIGNED NULL,
      open_vendor_id INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN effective_to IS NULL THEN vendor_id END) STORED,
      PRIMARY KEY (id),
      UNIQUE KEY uq_vendor_billing_open (open_vendor_id),
      UNIQUE KEY uq_vendor_billing_effective (vendor_id, effective_from),
      CONSTRAINT fk_vendor_billing_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_vendor_billing_actor FOREIGN KEY (changed_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT chk_vendor_billing_cycle CHECK (billing_cycle IN ('monthly', 'every_two_months', 'quarterly', 'half_yearly', 'yearly')),
      CONSTRAINT chk_vendor_billing_currency CHECK (REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c')),
      CONSTRAINT chk_vendor_billing_amount CHECK (amount >= 0),
      CONSTRAINT chk_vendor_billing_dates CHECK (effective_to IS NULL OR effective_to > effective_from)
    ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
  try {
    await db.raw(`
      CREATE TRIGGER trg_vendor_billing_preserve_update BEFORE UPDATE ON vendor_billing_periods
      FOR EACH ROW
      BEGIN
        IF NOT (NEW.id <=> OLD.id) OR NOT (NEW.vendor_id <=> OLD.vendor_id)
          OR NOT (NEW.billing_cycle <=> OLD.billing_cycle) OR NOT (NEW.currency <=> OLD.currency)
          OR NOT (NEW.amount <=> OLD.amount) OR NOT (NEW.effective_from <=> OLD.effective_from)
          OR NOT (NEW.changed_by <=> OLD.changed_by)
          OR (OLD.effective_to IS NOT NULL AND NOT (NEW.effective_to <=> OLD.effective_to)) THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Vendor billing history is immutable except for closing an open period';
        END IF;
      END
    `);
    await db.raw(`
      CREATE TRIGGER trg_vendor_billing_preserve_delete BEFORE DELETE ON vendor_billing_periods
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Vendor billing history cannot be deleted'
    `);
  } catch (error) {
    await db.schema.dropTable('vendor_billing_periods');
    throw error;
  }
};

exports.down = async db => {
  if (await db('vendor_billing_periods').first('id')) throw new Error('Cannot drop saved vendor billing history.');
  await db.schema.dropTable('vendor_billing_periods');
};
