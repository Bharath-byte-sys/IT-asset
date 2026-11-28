'use strict';

const assert = require("node:assert/strict");
const test = require("node:test");
const migration = require('../database/migrations/20261118000012_drop_employee_import_staging.cjs');
const archiveVariable = 'ITAM_VERIFIED_STAGING_ARCHIVE_SHA256';
function fakeMigrationDatabase(rows) {
    const connection = {};
    const actions = [];
    const createTable = 'CREATE TABLE employee_import_staging (...)';
    function bound(value, action) {
        return {
            connection(boundConnection) {
                assert.equal(boundConnection, connection);
                actions.push(action);
                return Promise.resolve(value);
            },
        };
    }
    return {
        actions,
        snapshot: { create_table_sql: createTable, rows },
        db: Object.assign((name) => {
            assert.equal(name, 'employee_import_staging');
            return { select: () => ({ orderBy: () => bound(rows, 'read snapshot') }) };
        }, {
            raw(sql) {
                if (sql === 'SELECT DATABASE() AS database_name') {
                    return Promise.resolve([[{ database_name: 'it_asset_management' }]]);
                }
                if (sql === 'SHOW CREATE TABLE employee_import_staging') {
                    return bound([[{ 'Create Table': createTable }]], 'read definition');
                }
                if (sql === 'LOCK TABLES employee_import_staging WRITE')
                    return bound(undefined, 'lock');
                if (sql === 'UNLOCK TABLES')
                    return bound(undefined, 'unlock');
                // These SQL fragments only produce timestamp columns when building the snapshot query.
                assert.match(sql, /^CAST\(/);
                return {};
            },
            schema: {
                hasTable(name) {
                    assert.equal(name, 'employee_import_staging');
                    return Promise.resolve(true);
                },
                dropTable(name) {
                    assert.equal(name, 'employee_import_staging');
                    return bound(undefined, 'drop staging');
                },
            },
            client: {
                acquireConnection: async () => connection,
                releaseConnection: async (value) => { assert.equal(value, connection); actions.push('release'); },
            },
        }),
    };
}
test('staging retirement refuses changed archived rows and releases its lock', async (context) => {
    const saved = process.env[archiveVariable];
    context.after(() => {
        if (saved === undefined)
            delete process.env[archiveVariable];
        else
            process.env[archiveVariable] = saved;
    });
    const live = fakeMigrationDatabase([{ id: 1, division_raw: null }]);
    process.env[archiveVariable] = migration.snapshotSha256({
        ...live.snapshot, rows: [{ id: 1, division_raw: 'different' }],
    });
    await assert.rejects(migration.up(live.db), /does not match a verified archive/);
    assert.deepEqual(live.actions, ['lock', 'read definition', 'read snapshot', 'unlock', 'release']);
});
test('staging retirement drops only the archived table on the verified connection', async (context) => {
    const saved = process.env[archiveVariable];
    context.after(() => {
        if (saved === undefined)
            delete process.env[archiveVariable];
        else
            process.env[archiveVariable] = saved;
    });
    const live = fakeMigrationDatabase([{ id: 1, division_raw: null }]);
    process.env[archiveVariable] = migration.snapshotSha256(live.snapshot);
    await migration.up(live.db);
    assert.deepEqual(live.actions, ['lock', 'read definition', 'read snapshot', 'drop staging', 'unlock', 'release']);
    await assert.rejects(migration.down(), /separately reviewed restoration/);
});
