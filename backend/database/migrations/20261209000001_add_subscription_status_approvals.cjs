'use strict';

// MySQL ALTER TABLE commits implicitly. Each direction is one atomic DDL statement.
exports.config = { transaction: false };

exports.up = async function up(db) {
  await db.raw(`ALTER TABLE approval_requests
    DROP CHECK chk_approval_request_target,
    DROP CHECK chk_approval_request_amount,
    MODIFY COLUMN request_type ENUM('subscription','renewal','status_change')
      CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL,
    MODIFY COLUMN requested_amount DECIMAL(18,2) NULL,
    MODIFY COLUMN currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD CONSTRAINT chk_approval_request_target CHECK (
      (request_type IN ('subscription','status_change') AND renewal_id IS NULL AND subscription_term_id IS NULL)
      OR (request_type = 'renewal' AND renewal_id IS NOT NULL AND subscription_term_id IS NOT NULL)
    ),
    ADD CONSTRAINT chk_approval_request_amount CHECK (
      policy_revision > 0 AND (
        (request_type = 'status_change' AND requested_amount IS NULL AND currency IS NULL)
        OR (request_type IN ('subscription','renewal') AND requested_amount IS NOT NULL AND requested_amount >= 0
          AND currency IS NOT NULL AND REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c'))
      )
    )`);
};

exports.down = async function down(db) {
  if (await db('approval_requests').where({ request_type: 'status_change' }).first('id')) {
    throw new Error('Cannot roll back the status-change approval schema after requests have been saved.');
  }
  await db.raw(`ALTER TABLE approval_requests
    DROP CHECK chk_approval_request_target,
    DROP CHECK chk_approval_request_amount,
    MODIFY COLUMN request_type ENUM('subscription','renewal')
      CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL,
    MODIFY COLUMN requested_amount DECIMAL(18,2) NOT NULL,
    MODIFY COLUMN currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    ADD CONSTRAINT chk_approval_request_target CHECK (
      (request_type = 'subscription' AND renewal_id IS NULL AND subscription_term_id IS NULL)
      OR (request_type = 'renewal' AND renewal_id IS NOT NULL AND subscription_term_id IS NOT NULL)
    ),
    ADD CONSTRAINT chk_approval_request_amount
      CHECK (requested_amount >= 0 AND policy_revision > 0 AND REGEXP_LIKE(currency, '^[A-Z]{3}$', 'c'))`);
};
