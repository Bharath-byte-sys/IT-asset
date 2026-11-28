'use strict';

const assert = require("node:assert/strict");
const { readdirSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const knex = require("knex");
const directory = path.resolve(__dirname, '../database/migrations');
const expectedOrder = ['employees', 'roles', 'permissions', 'role_permissions', 'users', 'sessions'];
const filenamePattern = /^\d{14}_create_(employees|roles|permissions|role_permissions|users|sessions)\.cjs$/;
const migrations = readdirSync(directory).sort().flatMap((filename) => {
    const match = filenamePattern.exec(filename);
    return match ? [{ filename, table: match[1] }] : [];
});
function compileMigrations() {
    // This compiler has no connection configuration. Compile builders without executing them.
    const compiler = knex({ client: 'mysql2' });
    return migrations.map(({ filename, table }) => {
        const migration = require(path.join(directory, filename));
        const up = migration.up(compiler).toSQL();
        return {
            table,
            up,
            down: migration.down(compiler).toSQL(),
            transaction: migration.config.transaction,
        };
    });
}
test('RBAC migrations create only the six requested tables in dependency order', () => {
    const plans = compileMigrations();
    assert.deepEqual(plans.map(({ table }) => table), expectedOrder);
    const tablesCreated = new Set();
    for (const { table, up, transaction } of plans) {
        const sql = up.sql.trim();
        assert.match(sql, new RegExp('^CREATE TABLE ' + table + ' \\('));
        assert.match(sql, /ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4/);
        assert.doesNotMatch(sql, /;|\b(?:IF NOT EXISTS|INSERT INTO|CREATE DATABASE)\b/i);
        assert.deepEqual(up.bindings, []);
        assert.equal(transaction, false);
        for (const [, parent] of sql.matchAll(/REFERENCES (\w+) \(id\)/g)) {
            assert.ok(tablesCreated.has(parent), table + ' must follow ' + parent);
        }
        tablesCreated.add(table);
    }
});
test('employee identity, role, and permission columns enforce required fields and unique keys', () => {
    const up = Object.fromEntries(compileMigrations().map(({ table, up }) => [table, up.sql]));
    for (const table of ['employees', 'roles', 'permissions', 'users', 'sessions']) {
        assert.match(up[table], /\bid INT UNSIGNED NOT NULL AUTO_INCREMENT,/);
        assert.match(up[table], /PRIMARY KEY \(id\)/);
        assert.match(up[table], /created_at TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP\(3\)/);
    }
    for (const table of ['employees', 'roles', 'permissions', 'users']) {
        assert.match(up[table], /updated_at TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP\(3\) ON UPDATE CURRENT_TIMESTAMP\(3\)/);
    }
    assert.match(up.employees, /employee_code VARCHAR\(40\) NOT NULL/);
    assert.match(up.employees, /full_name VARCHAR\(200\) NOT NULL/);
    assert.match(up.employees, /work_email VARCHAR\(254\) NOT NULL/);
    assert.match(up.employees, /is_active BOOLEAN NOT NULL DEFAULT TRUE/);
    assert.match(up.employees, /UNIQUE KEY \w+ \(employee_code\)/);
    assert.match(up.employees, /UNIQUE KEY \w+ \(work_email\)/);
    assert.doesNotMatch(up.employees, /\bFOREIGN KEY\b/);
    assert.match(up.roles, /code VARCHAR\(50\) NOT NULL/);
    assert.match(up.roles, /name VARCHAR\(100\) NOT NULL/);
    assert.match(up.permissions, /code VARCHAR\(100\) NOT NULL/);
    for (const table of ['roles', 'permissions']) {
        assert.match(up[table], /description TEXT NULL/);
        assert.match(up[table], /UNIQUE KEY \w+ \(code\)/);
    }
});
test('RBAC foreign keys use matching types and protect or cascade the intended records', () => {
    const up = Object.fromEntries(compileMigrations().map(({ table, up }) => [table, up.sql]));
    const foreignKeys = [
        [up.role_permissions, 'role_id', 'roles', 'CASCADE'],
        [up.role_permissions, 'permission_id', 'permissions', 'CASCADE'],
        [up.users, 'employee_id', 'employees', 'RESTRICT'],
        [up.users, 'role_id', 'roles', 'RESTRICT'],
        [up.sessions, 'user_id', 'users', 'CASCADE'],
    ];
    for (const [sql, column, parent, action] of foreignKeys) {
        assert.match(sql, new RegExp(column + ' INT UNSIGNED NOT NULL'));
        assert.match(sql, new RegExp('FOREIGN KEY \\(' + column + '\\) REFERENCES ' + parent + ' \\(id\\) ON DELETE ' + action));
    }
    assert.match(up.role_permissions, /PRIMARY KEY \(role_id, permission_id\)/);
    assert.match(up.role_permissions, /KEY idx_\w+ \(permission_id\)/);
    assert.match(up.users, /UNIQUE KEY \w+ \(employee_id\)/);
    assert.match(up.users, /KEY idx_\w+ \(role_id\)/);
    assert.match(up.sessions, /KEY idx_\w+ \(user_id\)/);
});
test('users have constrained statuses and sessions have unique digests and expiration indexes', () => {
    const up = Object.fromEntries(compileMigrations().map(({ table, up }) => [table, up.sql]));
    assert.match(up.users, /password_hash VARCHAR\(255\) NOT NULL/);
    assert.match(up.users, /status VARCHAR\(20\) NOT NULL DEFAULT 'disabled'/);
    assert.match(up.users, /CHECK \(CAST\(status AS BINARY\) IN \('disabled', 'active'\)\)/);
    assert.match(up.sessions, /session_token_hash BINARY\(32\) NOT NULL/);
    assert.match(up.sessions, /UNIQUE KEY \w+ \(session_token_hash\)/);
    assert.match(up.sessions, /last_seen_at TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP\(3\)/);
    assert.match(up.sessions, /expires_at TIMESTAMP\(3\) NOT NULL,/);
    assert.match(up.sessions, /revoked_at TIMESTAMP\(3\) NULL DEFAULT NULL/);
    assert.match(up.sessions, /KEY idx_\w+ \(expires_at\)/);
});
test('rollback drops each migration-owned table in reverse dependency order', () => {
    const rollback = compileMigrations().reverse().flatMap(({ down }) => down.map(({ sql }) => sql));
    assert.deepEqual(rollback, [...expectedOrder].reverse().map((table) => 'drop table ' + '`' + table + '`'));
});
