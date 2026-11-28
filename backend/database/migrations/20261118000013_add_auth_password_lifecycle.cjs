'use strict';

exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  ALTER TABLE users
    ADD COLUMN password_change_required BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN temporary_password_expires_at TIMESTAMP(3) NULL DEFAULT NULL,
    ADD COLUMN password_reset_token_hash BINARY(32) NULL DEFAULT NULL,
    ADD COLUMN password_reset_expires_at TIMESTAMP(3) NULL DEFAULT NULL,
    ADD UNIQUE KEY uq_users_password_reset_token_hash (password_reset_token_hash)
  `);
};

exports.down = async function down(knex) {
  const connection = await knex.client.acquireConnection();

  try {
    await knex.raw('LOCK TABLES users WRITE').connection(connection);
    try {
      const pending = await knex('users')
        .where('password_change_required', true)
        .orWhereNotNull('temporary_password_expires_at')
        .orWhereNotNull('password_reset_token_hash')
        .orWhereNotNull('password_reset_expires_at')
        .first('id')
        .connection(connection);

      if (pending) {
        throw new Error('Cannot remove password lifecycle columns while temporary or reset credentials are recorded.');
      }

      await knex.raw(`
      ALTER TABLE users
        DROP INDEX uq_users_password_reset_token_hash,
        DROP COLUMN password_reset_expires_at,
        DROP COLUMN password_reset_token_hash,
        DROP COLUMN temporary_password_expires_at,
        DROP COLUMN password_change_required
      `).connection(connection);
    } finally {
      await knex.raw('UNLOCK TABLES').connection(connection);
    }
  } finally {
    await knex.client.releaseConnection(connection);
  }
};
