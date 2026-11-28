'use strict';

exports.config = { transaction: false };

exports.up = function up(knex) {
  return knex.raw(`
  ALTER TABLE sessions
    ADD COLUMN password_change_only BOOLEAN NOT NULL DEFAULT FALSE
  `);
};

exports.down = async function down(knex) {
  const connection = await knex.client.acquireConnection();

  try {
    await knex.raw('LOCK TABLES sessions WRITE').connection(connection);
    try {
      const restrictedSession = await knex('sessions')
        .where('password_change_only', true)
        .whereNull('revoked_at')
        .where('expires_at', '>', knex.fn.now(3))
        .first('id')
        .connection(connection);

      if (restrictedSession) {
        throw new Error('Cannot remove the password-change restriction while an active restricted session exists.');
      }

      await knex.raw('ALTER TABLE sessions DROP COLUMN password_change_only').connection(connection);
    } finally {
      await knex.raw('UNLOCK TABLES').connection(connection);
    }
  } finally {
    await knex.client.releaseConnection(connection);
  }
};
