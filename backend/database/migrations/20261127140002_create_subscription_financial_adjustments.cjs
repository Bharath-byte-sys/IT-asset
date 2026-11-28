'use strict';

exports.config = { transaction: false };

exports.up = async function up(db) {
  await db.raw(`
    CREATE TABLE subscription_financial_adjustments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      subscription_id INT UNSIGNED NOT NULL,
      original_period_id INT UNSIGNED NOT NULL,
      document_id BIGINT UNSIGNED NOT NULL,
      effective_date DATE NOT NULL,
      reason VARCHAR(255) NOT NULL,
      original_values JSON NOT NULL,
      corrected_values JSON NOT NULL,
      request_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending_policy',
      created_by INT UNSIGNED NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_sub_adjustments_request (subscription_id, request_fingerprint),
      KEY idx_sub_adjustments_subscription_date (subscription_id, effective_date, id),
      CONSTRAINT chk_sub_adjustment_pending CHECK (status = 'pending_policy'),
      CONSTRAINT fk_sub_adjustment_subscription FOREIGN KEY (subscription_id)
        REFERENCES subscriptions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_sub_adjustment_period FOREIGN KEY (original_period_id)
        REFERENCES subscription_financial_history (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_sub_adjustment_document FOREIGN KEY (document_id, subscription_id)
        REFERENCES subscription_documents (id, subscription_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
      CONSTRAINT fk_sub_adjustment_actor FOREIGN KEY (created_by)
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);

  try {
    await db.raw(`
      CREATE TRIGGER trg_sub_adjustment_document BEFORE INSERT ON subscription_financial_adjustments FOR EACH ROW
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM subscription_documents d
          JOIN subscription_financial_history f ON f.id = d.financial_history_id
          JOIN subscription_terms t ON t.id = f.subscription_term_id
          WHERE d.id = NEW.document_id AND d.document_type = 'financial_adjustment'
            AND d.subscription_id = NEW.subscription_id AND t.subscription_id = NEW.subscription_id
            AND f.id = NEW.original_period_id AND NEW.effective_date >= f.effective_from
        ) THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Adjustment document and financial period must match';
        END IF;
      END
    `);
    for (const event of ['UPDATE', 'DELETE']) {
      await db.raw(`
        CREATE TRIGGER trg_sub_adjustment_no_${event.toLowerCase()}
        BEFORE ${event} ON subscription_financial_adjustments FOR EACH ROW
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Recorded financial adjustments are immutable'
      `);
    }
  } catch (error) {
    await db.schema.dropTable('subscription_financial_adjustments');
    throw error;
  }
};

exports.down = async function down(db) {
  if (await db('subscription_financial_adjustments').first('id')) {
    throw new Error('Cannot remove recorded subscription financial adjustments.');
  }
  await db.schema.dropTable('subscription_financial_adjustments');
};
