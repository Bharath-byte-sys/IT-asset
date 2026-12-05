'use strict';

// Knex debug namespaces can include bound hashes. Keep them off in this CLI.
if (require.main === module) delete process.env.DEBUG;

const { randomBytes } = require('node:crypto');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { closeDatabase, getDatabase } = require('../config/database.js');
const { loadEnvironment } = require('../config/env.js');
const { hashPassword } = require('../modules/auth/auth.password.js');
const { createAuthRepository, PermanentLoginSetupError } = require('../modules/auth/auth.repository.js');
const { AuthError, validatePermanentPassword } = require('../modules/auth/auth.service.js');

// Each set names exact accounts; every other listed account must stay unchanged during the run.
const accountSets = Object.freeze({
    staff: {
        countWord: 'four',
        accounts: [
            { userId: 1, employeeId: 94, name: 'Kamalesh B', role: 'admin' },
            { userId: 2, employeeId: 72, name: 'Keerthi Rajan Nagappan', role: 'it_manager' },
            { userId: 5, employeeId: 9, name: 'Rahul Tholath Mathew', role: 'business_user' },
            { userId: 6, employeeId: 64, name: 'Rathinavelrajan R', role: 'business_user' },
        ],
        preservedUserIds: [3, 4, 7, 8, 9],
    },
    // BUH heads with Business User dashboard scopes (BUH 1, 2, 4, 6 and 7), authorized 2026-12-04.
    'buh-heads': {
        countWord: 'five',
        accounts: [
            { userId: 9, employeeId: 2, name: 'Sudarsan Krishnan', role: 'business_user' },
            { userId: 3, employeeId: 3, name: 'Nithish S Sairam', role: 'business_user' },
            { userId: 7, employeeId: 59, name: 'Sam Zegenbal', role: 'business_user' },
            { userId: 4, employeeId: 67, name: 'Pratistha Suhasini', role: 'business_user' },
            { userId: 8, employeeId: 87, name: 'SARAN KANNAN', role: 'business_user' },
        ],
        preservedUserIds: [1, 2, 5, 6],
    },
});
const selectedAccounts = accountSets.staff.accounts;

async function readSelectedAccounts(repository, set = accountSets.staff) {
    const selectedAccounts = set.accounts;
    const rows = await repository.readPermanentSetupAccounts(selectedAccounts.map(({ userId }) => userId));
    const byId = new Map(rows.map(account => [account.id, account]));
    return selectedAccounts.map(({ userId, employeeId, name, role }) => {
        const account = byId.get(userId);
        const label = 'User ID ' + userId + ' (' + name + ')';
        if (!account) throw new PermanentLoginSetupError(label + ' has no linked employee and role record.');
        if (account.employee_id !== employeeId) {
            throw new PermanentLoginSetupError(label + ' links to employee ID ' + account.employee_id + ', expected ' + employeeId + '.');
        }
        if (account.full_name !== name) throw new PermanentLoginSetupError(label + ' has a different linked employee name.');
        if (account.role_code !== role) {
            throw new PermanentLoginSetupError(label + ' does not have the expected role ' + role + '.');
        }
        if (account.status !== 'active' || !account.employee_active) {
            throw new PermanentLoginSetupError(label + ' or its linked employee is inactive.');
        }
        if (typeof account.work_email !== 'string' || account.work_email.length > 254
            || !/^[^\s\p{C}@]+@[^\s\p{C}@]+\.[^\s\p{C}@]+$/u.test(account.work_email)) {
            throw new PermanentLoginSetupError(label + ' has no usable official email.');
        }
        if (typeof account.employee_code !== 'string' || !account.employee_code.trim()) {
            throw new PermanentLoginSetupError(label + ' has no Employee Code for password validation.');
        }
        return account;
    });
}

function generatePasswords(accounts) {
    const passwords = new Set();
    for (const account of accounts) {
        while (true) {
            const password = randomBytes(24).toString('base64url');
            if (passwords.has(password)) continue;
            try {
                validatePermanentPassword(password, account.employee_code);
                passwords.add(password);
                break;
            } catch (error) {
                if (!(error instanceof AuthError)) throw error;
            }
        }
    }
    return [...passwords];
}

async function savePermanentPasswords(repository, accounts, passwords, signal, set = accountSets.staff) {
    const selectedAccounts = set.accounts;
    if (accounts.length !== selectedAccounts.length || passwords.length !== selectedAccounts.length
        || selectedAccounts.some(({ userId }, index) => accounts[index].id !== userId)) {
        throw new PermanentLoginSetupError('Password setup requires exactly the ' + set.countWord + ' selected accounts.');
    }
    for (const [index, account] of accounts.entries()) {
        validatePermanentPassword(passwords[index], account.employee_code);
    }
    const hashes = await Promise.all(passwords.map(hashPassword));
    signal?.throwIfAborted();
    const updates = accounts.map((account, index) => ({ account, passwordHash: hashes[index] }));
    return repository.setPermanentPasswords(updates, set.preservedUserIds);
}

function createTerminal(input, output, controller) {
    // Discard all readline output, including type-ahead and cursor redraws.
    const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
    const terminal = createInterface({ input, output: muted, terminal: true, historySize: 0 });
    const cancel = () => controller.abort();
    terminal.on('SIGINT', cancel);
    terminal.on('close', cancel);
    return {
        async ask(prompt) {
            controller.signal.throwIfAborted();
            output.write(prompt);
            try {
                return await terminal.question('', { signal: controller.signal });
            } finally {
                output.write('\n');
            }
        },
        close: () => terminal.close(),
    };
}

async function readManualPasswords(accounts, terminal, output) {
    const passwords = [];
    for (const account of accounts) {
        while (true) {
            const password = await terminal.ask('Password for ' + account.work_email + ' (input hidden): ');
            try {
                validatePermanentPassword(password, account.employee_code);
            } catch (error) {
                if (!(error instanceof AuthError)) throw error;
                output.write(error.message + '\n');
                continue;
            }
            const confirmation = await terminal.ask('Confirm password (input hidden): ');
            if (password !== confirmation) {
                output.write('Passwords differ. Enter the password again.\n');
                continue;
            }
            passwords.push(password);
            break;
        }
    }
    return passwords;
}

async function main() {
    const { stdin, stdout } = process;
    // Passwords are never accepted as arguments; the only argument selects the account set.
    const args = process.argv.slice(2);
    const set = args.length === 0 ? accountSets.staff : args.length === 1 && args[0] === '--buh-heads' ? accountSets['buh-heads'] : null;
    if (!set || !stdin.isTTY || !stdout.isTTY) {
        throw new PermanentLoginSetupError('Run npm run accounts:setup-permanent or npm run accounts:setup-buh-heads in a private interactive terminal.');
    }
    const environment = loadEnvironment();
    if (environment.NODE_ENV !== 'development' || environment.DB_NAME !== 'it_asset_management'
        || !['localhost', '127.0.0.1', '::1'].includes(environment.DB_HOST)) {
        throw new PermanentLoginSetupError('This setup requires the local development it_asset_management database.');
    }
    const repository = createAuthRepository(getDatabase);
    const accounts = await readSelectedAccounts(repository, set);
    stdout.write('This sets permanent passwords and signs out these ' + set.countWord + ' existing accounts.\n');
    for (const account of accounts) stdout.write('  ' + account.full_name + ' <' + account.work_email + '>\n');

    const controller = new AbortController();
    const terminal = createTerminal(stdin, stdout, controller);
    try {
        const choice = (await terminal.ask('Type M for manual entry, G to generate, or Q to cancel, then press Enter (input hidden): ')).trim().toUpperCase();
        if (choice === 'Q') {
            stdout.write('Cancelled. No passwords were changed.\n');
            return;
        }
        if (choice !== 'M' && choice !== 'G') {
            throw new PermanentLoginSetupError('No setup mode selected. No passwords were changed.');
        }
        const passwords = choice === 'G' ? generatePasswords(accounts) : await readManualPasswords(accounts, terminal, stdout);
        const result = await savePermanentPasswords(repository, accounts, passwords, controller.signal, set);
        stdout.write('Committed ' + result.updated + ' password updates and verified ' + result.preserved + ' unselected user rows.\n');
        if (choice === 'G') {
            const credentials = accounts.map((account, index) => '  ' + account.work_email + '  ' + passwords[index]);
            stdout.write('Save these passwords privately now. They are displayed once.\n' + credentials.join('\n') + '\n');
        }
    } finally {
        terminal.close();
    }
}

if (require.main === module) {
    main().finally(closeDatabase).catch(error => {
        process.exitCode = 1;
        const message = error instanceof PermanentLoginSetupError ? error.message : error.name === 'AbortError'
            ? 'Cancelled before setting passwords.'
            : 'Password setup failed. Check local database access and authentication migrations.';
        process.stderr.write(message + '\n');
    });
}

module.exports = { accountSets, selectedAccounts, readSelectedAccounts, generatePasswords, savePermanentPasswords, createTerminal };
