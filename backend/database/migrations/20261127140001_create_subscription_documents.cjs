'use strict';

exports.config = { transaction: false };

const invoiceIndex = 'uq_sub_invoice_id_subscription';
const historyIndex = 'uq_sub_fin_history_id_term';

async function hasIndex(db, table, name) {
  const [rows] = await db.raw(
    'SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1',
    [table, name],
  );
  return rows.length > 0;
}

exports.up = async function up(db) {
  if (!await hasIndex(db, 'subscription_invoices', invoiceIndex)) {
    await db.raw('ALTER TABLE subscription_invoices ADD UNIQUE KEY ?? (id, subscription_id)', [invoiceIndex]);
  }
  if (!await hasIndex(db, 'subscription_financial_history', historyIndex)) {
    await db.raw('ALTER TABLE subscription_financial_history ADD UNIQUE KEY ?? (id, subscription_term_id)', [historyIndex]);
  }
  await db.raw(`
    CREATE TABLE IF NOT EXISTS subscription_documents (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      subscription_id INT UNSIGNED NOT NULL,
      subscription_term_id INT UNSIGNED NULL,
      invoice_id INT UNSIGNED NULL,
      financial_history_id INT UNSIGNED NULL,
      renewal_id INT UNSIGNED NULL,
      document_type ENUM('contract','invoice','price_revision','financial_adjustment','renewal') NOT NULL,
      original_filename VARCHAR(180) NOT NULL,
      storage_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      mime_type VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      file_size_bytes INT UNSIGNED NOT NULL,
      sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      uploaded_by INT UNSIGNED NOT NULL,
      uploaded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_sub_documents_id_subscription (id, subscription_id),
      UNIQUE KEY uq_sub_documents_storage (storage_key),
      KEY idx_sub_documents_history (subscription_id, document_type, uploaded_at, id),
      CONSTRAINT fk_sub_documents_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id),
      CONSTRAINT fk_sub_documents_term FOREIGN KEY (subscription_term_id, subscription_id)
        REFERENCES subscription_terms(id, subscription_id),
      CONSTRAINT fk_sub_documents_invoice FOREIGN KEY (invoice_id, subscription_id)
        REFERENCES subscription_invoices(id, subscription_id),
      CONSTRAINT fk_sub_documents_financial FOREIGN KEY (financial_history_id, subscription_term_id)
        REFERENCES subscription_financial_history(id, subscription_term_id),
      CONSTRAINT fk_sub_documents_renewal FOREIGN KEY (renewal_id, subscription_term_id)
        REFERENCES subscription_renewals(id, subscription_term_id),
      CONSTRAINT fk_sub_documents_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id),
      CONSTRAINT chk_sub_documents_file CHECK (
        file_size_bytes BETWEEN 1 AND 26214400
        AND CHAR_LENGTH(TRIM(original_filename)) > 0
        AND REGEXP_LIKE(storage_key, '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$', 'c')
        AND REGEXP_LIKE(sha256, '^[a-f0-9]{64}$', 'c')
        AND mime_type IN ('application/pdf', 'image/png', 'image/jpeg',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv')
      ),
      CONSTRAINT chk_sub_documents_target CHECK (
        (document_type = 'contract' AND invoice_id IS NULL AND financial_history_id IS NULL AND renewal_id IS NULL)
        OR (document_type = 'invoice' AND subscription_term_id IS NULL AND invoice_id IS NOT NULL
          AND financial_history_id IS NULL AND renewal_id IS NULL)
        OR (document_type IN ('price_revision', 'financial_adjustment') AND subscription_term_id IS NOT NULL
          AND invoice_id IS NULL AND financial_history_id IS NOT NULL AND renewal_id IS NULL)
        OR (document_type = 'renewal' AND subscription_term_id IS NOT NULL AND invoice_id IS NULL
          AND financial_history_id IS NULL AND renewal_id IS NOT NULL)
      )
    ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_0900_as_ci
  `);
  for (const event of ['UPDATE', 'DELETE']) {
    await db.raw('CREATE TRIGGER IF NOT EXISTS ?? BEFORE ' + event + ' ON subscription_documents FOR EACH ROW ' +
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Subscription documents are immutable'",
    ['trg_sub_documents_' + event.toLowerCase()]);
  }
};

exports.down = async function down(db) {
  if (await db('subscription_documents').first('id')) {
    throw new Error('Cannot remove a schema that contains recorded subscription documents.');
  }
  await db.schema.dropTable('subscription_documents');
  await db.raw('ALTER TABLE subscription_financial_history DROP INDEX ??', [historyIndex]);
  await db.raw('ALTER TABLE subscription_invoices DROP INDEX ??', [invoiceIndex]);
};
