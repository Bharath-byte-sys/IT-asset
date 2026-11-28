'use strict';

const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const knex = require('knex');
const { createAuthRepository } = require('../src/modules/auth/auth.repository.js');
const { verifyPassword } = require('../src/modules/auth/auth.password.js');
const {
    readSelectedAccounts, generatePasswords, savePermanentPasswords, createTerminal,
} = require('../src/scripts/setup-permanent-logins.js');

const selected = [
    [1, 94, 'Kamalesh B', 'admin'],
    [2, 72, 'Keerthi Rajan Nagappan', 'it_manager'],
    [5, 9, 'Rahul Tholath Mathew', 'business_user'],
    [6, 64, 'Rathinavelrajan R', 'business_user'],
];
const preservedIds = [3, 4, 7, 8, 9];
const fixtureTime = new Date('2026-01-01T12:00:00.000Z');

function databaseFixture({ failUserId, changedAccountId } = {}) {
    const db = knex({ client: 'mysql2' });
    const accounts = new Map(selected.map(([id, employeeId, name, role]) => [id, {
        employeeId, name, role, email: 'employee' + id + '@example.test', employeeCode: 'SYNTHETIC-CODE-' + id,
    }]));
    let committed = {
        users: Array.from({ length: 9 }, (_, index) => {
            const id = index + 1;
            const account = accounts.get(id);
            return {
                id, employee_id: account?.employeeId ?? id + 100,
                role_id: id < 3 ? id : 3, status: 'active', password_hash: 'synthetic-prior-hash-' + id,
                password_change_required: 1, temporary_password_expires_at: fixtureTime,
                password_reset_token_hash: Buffer.alloc(32, id), password_reset_expires_at: fixtureTime,
                created_at: fixtureTime, updated_at: fixtureTime,
            };
        }),
        sessions: Array.from({ length: 9 }, (_, index) => index + 1).flatMap(id => [
            { user_id: id, password_change_only: 0, revoked_at: null },
            { user_id: id, password_change_only: 1, revoked_at: null },
        ]),
    };
    let transaction;
    const operations = [];
    const connection = {
        query({ sql }, bindings, callback) {
            try {
                const data = transaction ?? committed;
                if (sql === 'BEGIN;') {
                    assert.equal(transaction, undefined);
                    transaction = structuredClone(committed);
                    operations.push('begin');
                    return callback(null, []);
                }
                if (sql === 'COMMIT;') {
                    committed = transaction;
                    transaction = undefined;
                    operations.push('commit');
                    return callback(null, []);
                }
                if (/^ROLLBACK;?$/.test(sql)) {
                    transaction = undefined;
                    operations.push('rollback');
                    return callback(null, []);
                }
                if (sql.includes('inner join `employees`')) {
                    if (transaction) assert.match(sql, /(?:for share|lock in share mode)$/i);
                    return callback(null, data.users.filter(row => bindings.includes(row.id)).map(row => {
                        const account = accounts.get(row.id);
                        return {
                            id: row.id, employee_id: row.employee_id, role_id: row.role_id,
                            work_email: transaction && row.id === changedAccountId ? 'changed@example.test' : account.email,
                            full_name: account.name, role_code: account.role, employee_code: account.employeeCode,
                            password_hash: row.password_hash, status: row.status, employee_active: 1,
                            password_change_required: row.password_change_required,
                            temporary_expires_ms: String(row.temporary_password_expires_at.getTime()),
                        };
                    }));
                }
                assert.ok(transaction, 'all account and session writes should be inside the transaction');
                if (sql.startsWith('select * from `users`')) {
                    assert.deepEqual([...bindings].sort(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
                    operations.push(sql.endsWith('for update') ? 'lock users' : 'verify users');
                    return callback(null, structuredClone(data.users));
                }
                if (sql.startsWith('update `users`')) {
                    const id = bindings.at(-1);
                    const columns = [...sql.matchAll(/`([a-z_]+)` = \?/g)].map(([, column]) => column).slice(0, -1);
                    const changes = Object.fromEntries(columns.map((column, index) => [column, bindings[index]]));
                    assert.deepEqual(Object.keys(changes).sort(), [
                        'password_change_required', 'password_hash', 'password_reset_expires_at',
                        'password_reset_token_hash', 'temporary_password_expires_at',
                    ]);
                    Object.assign(data.users.find(user => user.id === id), changes, {
                        password_change_required: Number(changes.password_change_required),
                        updated_at: new Date(),
                    });
                    operations.push('update ' + id);
                    return callback(null, { affectedRows: 1 });
                }
                if (sql.startsWith('update `sessions`')) {
                    const [id] = bindings;
                    assert.match(sql, /where `user_id` = \? and `revoked_at` is null$/);
                    if (id === failUserId) throw new Error('Synthetic session update failure');
                    for (const session of data.sessions.filter(session => session.user_id === id)) session.revoked_at = fixtureTime;
                    operations.push('revoke ' + id);
                    return callback(null, { affectedRows: 2 });
                }
                throw new Error('Unexpected synthetic query');
            } catch (error) {
                callback(error);
            }
        },
    };
    db.client.acquireConnection = async () => connection;
    db.client.releaseConnection = async () => undefined;
    return { repository: createAuthRepository(() => db), data: () => structuredClone(committed), operations };
}

test('setup commits exactly four Argon2 password updates and preserves the other five rows', async () => {
    const { repository, data, operations } = databaseFixture();
    const before = data();
    const accounts = await readSelectedAccounts(repository);
    const passwords = generatePasswords(accounts);
    assert.equal(new Set(passwords).size, 4);
    assert.ok(passwords.every(password => /^[A-Za-z0-9_-]{32}$/.test(password)));

    assert.deepEqual(await savePermanentPasswords(repository, accounts, passwords), { updated: 4, preserved: 5 });
    assert.deepEqual(operations, [
        'begin', 'lock users', 'update 1', 'revoke 1', 'update 2', 'revoke 2',
        'update 5', 'revoke 5', 'update 6', 'revoke 6', 'verify users', 'commit',
    ]);
    const saved = data();
    for (const [index, account] of accounts.entries()) {
        const row = saved.users.find(({ id }) => id === account.id);
        assert.equal(await verifyPassword(row.password_hash, passwords[index]), true);
        assert.equal(row.employee_id, account.employee_id);
        assert.equal(row.role_id, account.role_id);
        assert.equal(row.password_change_required, 0);
        for (const field of ['temporary_password_expires_at', 'password_reset_token_hash', 'password_reset_expires_at']) {
            assert.equal(row[field], null);
        }
        assert.ok(saved.sessions.filter(session => session.user_id === account.id).every(session => session.revoked_at));
    }
    for (const key of ['users', 'sessions']) {
        const unselected = rows => rows.filter(row => preservedIds.includes(row.user_id ?? row.id));
        assert.deepEqual(unselected(saved[key]), unselected(before[key]));
    }
});

test('setup rolls back previous passwords and sessions when any account write fails', async () => {
    const { repository, data, operations } = databaseFixture({ failUserId: 5 });
    const before = data();
    const accounts = await readSelectedAccounts(repository);
    await assert.rejects(savePermanentPasswords(repository, accounts, generatePasswords(accounts)), /Synthetic session update failure/);
    assert.ok(operations.includes('update 5'));
    assert.equal(operations.at(-1), 'rollback');
    assert.deepEqual(data(), before);
});

test('setup rejects Employee Codes, incomplete selection, or concurrent changes without committing', async () => {
    const { repository, data, operations } = databaseFixture({ changedAccountId: 6 });
    const before = data();
    const accounts = await readSelectedAccounts(repository);
    const passwords = generatePasswords(accounts);
    await assert.rejects(savePermanentPasswords(repository, accounts.slice(1), passwords), /exactly the four/);
    await assert.rejects(savePermanentPasswords(repository, accounts, [accounts[0].employee_code, ...passwords.slice(1)]), /different from your employee code/);
    assert.deepEqual(operations, []);
    await assert.rejects(savePermanentPasswords(repository, accounts, passwords), /User ID 6 or its linked account changed/);
    assert.deepEqual(operations, ['begin', 'lock users', 'rollback']);
    assert.deepEqual(data(), before);
});

test('the private terminal prompt does not echo a typed password', async () => {
    const input = new PassThrough();
    input.setRawMode = () => undefined;
    const output = new PassThrough();
    let shown = '';
    output.on('data', chunk => { shown += chunk; });
    const terminal = createTerminal(input, output, new AbortController());
    try {
        const answer = terminal.ask('Private input: ');
        input.write('synthetic-terminal-password\r');
        assert.equal(await answer, 'synthetic-terminal-password');
        assert.equal(shown, 'Private input: \n');
    } finally {
        terminal.close();
    }
});
