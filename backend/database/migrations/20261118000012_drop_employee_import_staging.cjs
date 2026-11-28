'use strict';

const { createHash } = require('node:crypto');

const TABLE = 'employee_import_staging';
const ARCHIVE_DIGEST_VAR = 'ITAM_VERIFIED_STAGING_ARCHIVE_SHA256';

// MySQL commits DROP TABLE implicitly. Use the same connection for the lock,
// the final comparison with the verified backup, and the drop.
exports.config = { transaction: false };

async function readStagingSnapshot(knex, connection) {
  const run = (query) => connection ? query.connection(connection) : query;
  const [[definition]] = await run(knex.raw('SHOW CREATE TABLE employee_import_staging'));
  const rows = await run(knex(TABLE).select(
    'id', 'source_file_hash', 'source_filename', 'excel_row_number',
    'employee_code', 'full_name', 'work_email', 'division_raw', 'department_raw',
    knex.raw('CAST(imported_at AS CHAR) AS imported_at'),
    knex.raw('CAST(UNIX_TIMESTAMP(imported_at) AS CHAR) AS imported_at_unix'),
  ).orderBy('id'));
  return { create_table_sql: definition['Create Table'], rows };
}

function snapshotSha256(snapshot) {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

exports.readStagingSnapshot = readStagingSnapshot;
exports.snapshotSha256 = snapshotSha256;

exports.up = async function up(knex) {
  const [[identity]] = await knex.raw('SELECT DATABASE() AS database_name');
  if (identity.database_name !== 'it_asset_management') {
    throw new Error('Staging retirement requires the it_asset_management database.');
  }
  const verifiedArchive = process.env[ARCHIVE_DIGEST_VAR];
  if (!await knex.schema.hasTable(TABLE)) {
    if (verifiedArchive) throw new Error('The staging table disappeared after backup verification.');
    return;
  }

  const connection = await knex.client.acquireConnection();
  let locked = false;
  try {
    await knex.raw('LOCK TABLES employee_import_staging WRITE').connection(connection);
    locked = true;
    const snapshot = await readStagingSnapshot(knex, connection);
    if ((snapshot.rows.length > 0 || verifiedArchive) && verifiedArchive !== snapshotSha256(snapshot)) {
      throw new Error('The staging data does not match a verified archive. Table retained.');
    }
    await knex.schema.dropTable(TABLE).connection(connection);
  } finally {
    try {
      if (locked) await knex.raw('UNLOCK TABLES').connection(connection);
    } finally {
      await knex.client.releaseConnection(connection);
    }
  }
};

exports.down = async function down() {
  throw new Error('Staging retirement cannot restore data by rollback. Use the verified archive for a separately reviewed restoration.');
};
