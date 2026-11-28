'use strict';

const { createConnection } = require("mysql2/promise");
const { readDatabaseConfig } = require("../config/database.js");
const { getServerConfig, loadEnvironment } = require("../config/env.js");
const { EXPECTED_ROLE_COUNTS, LocalLoginAccountError, parseLocalLoginSelections, readManifest } = require("../modules/auth/auth.local-accounts.js");
const { hashPassword } = require("../modules/auth/auth.password.js");
const { PASSWORD_RESET_LIFETIME_SECONDS } = require("../modules/auth/auth.recovery.js");
const { isLocalEmployeeCodeTesting } = require("../modules/auth/auth.runtime.js");
const { hashAuthToken, newAuthToken } = require("../modules/auth/auth.service.js");
const { isRole, ROLES } = require("../modules/auth/auth.types.js");
function requireLocalWriteOptIn(environment) {
    if (!isLocalEmployeeCodeTesting(environment)) {
        throw new LocalLoginAccountError('Local account changes require development mode and explicit employee-code testing opt-in.');
    }
}
async function withLocalTransaction(environment, readOnly, operation) {
    if (environment.DB_NAME !== 'it_asset_management') {
        throw new LocalLoginAccountError('Local accounts require the it_asset_management database.');
    }
    const configuredHost = environment.DB_HOST?.toLowerCase();
    const host = configuredHost === 'localhost' ? '127.0.0.1' : configuredHost;
    if (host !== '127.0.0.1' && host !== '::1') {
        throw new LocalLoginAccountError('Local account processing requires a loopback database host.');
    }
    let connection;
    try {
        const config = readDatabaseConfig({ ...environment, DB_HOST: host }).connection;
        connection = await createConnection({ ...config, debug: false });
        await connection.query("SET SESSION time_zone = '+00:00'");
        await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await connection.query(readOnly ? 'START TRANSACTION READ ONLY' : 'START TRANSACTION READ WRITE');
        const result = await operation(connection);
        await connection.commit();
        return result;
    }
    catch (error) {
        if (connection)
            await connection.rollback().catch(() => undefined);
        if (error instanceof LocalLoginAccountError)
            throw error;
        throw new LocalLoginAccountError('Local account processing failed. Check database access and the authentication migrations.');
    }
    finally {
        connection?.destroy();
    }
}
function placeholders(values) {
    return values.map(() => '?').join(', ');
}
async function resolveRoleIds(connection, lock) {
    const statement = 'SELECT id, code FROM roles WHERE code IN (' + placeholders(ROLES) + ') ORDER BY id';
    const [rows] = await connection.execute(statement + (lock ? ' FOR SHARE' : ''), [...ROLES]);
    const roleIds = new Map();
    for (const row of rows) {
        if (isRole(row.code))
            roleIds.set(row.code, row.id);
    }
    return roleIds;
}
async function findEmployees(connection, codes) {
    const [employees] = await connection.execute('SELECT id, employee_code, is_active FROM employees WHERE employee_code IN (' + placeholders(codes) + ')', codes);
    // MySQL's indexed collation may match different case. Only exact codes enter the plan.
    return employees.filter(({ employee_code }) => codes.includes(employee_code));
}
async function readPlan(connection, assignments, lock) {
    const roleIds = await resolveRoleIds(connection, lock);
    const codes = assignments.map(({ employeeCode }) => employeeCode);
    let employees = await findEmployees(connection, codes);
    const employeeIds = employees.map(({ id }) => id);
    let users = [];
    if (employeeIds.length) {
        const statement = 'SELECT id, employee_id, role_id FROM users WHERE employee_id IN ('
            + placeholders(employeeIds) + ') ORDER BY employee_id';
        [users] = await connection.execute(statement + (lock ? ' FOR UPDATE' : ''), employeeIds);
        if (lock) {
            // Match the auth repository's lock order and recheck identities before writing.
            [employees] = await connection.execute('SELECT id, employee_code, is_active FROM employees WHERE id IN ('
                + placeholders(employeeIds) + ') ORDER BY id FOR UPDATE', employeeIds);
        }
    }
    const employeesByCode = new Map(employees.map((employee) => [employee.employee_code, employee]));
    const usersByEmployee = new Map(users.map((user) => [user.employee_id, user]));
    const unresolvedRoleCodes = ROLES.filter((role) => !roleIds.has(role));
    const pendingAccounts = [];
    let unresolvedEmployees = 0;
    let inactiveEmployees = 0;
    let existingRoleConflicts = 0;
    let existingRoleMatches = 0;
    for (const { employeeCode, role } of assignments) {
        const employee = employeesByCode.get(employeeCode);
        if (!employee) {
            unresolvedEmployees += 1;
            continue;
        }
        if (!employee.is_active) {
            inactiveEmployees += 1;
            continue;
        }
        const roleId = roleIds.get(role);
        if (roleId === undefined)
            continue;
        const existing = usersByEmployee.get(employee.id);
        if (!existing)
            pendingAccounts.push({ employeeId: employee.id, roleId, employeeCode });
        else if (existing.role_id === roleId)
            existingRoleMatches += 1;
        else
            existingRoleConflicts += 1;
    }
    return {
        pendingAccounts,
        summary: {
            validationPassed: !unresolvedRoleCodes.length && !unresolvedEmployees && !inactiveEmployees && !existingRoleConflicts,
            requestedAccounts: assignments.length,
            requestedByRole: EXPECTED_ROLE_COUNTS,
            unresolvedRoleCodes,
            unresolvedEmployees,
            inactiveEmployees,
            existingRoleConflicts,
            existingRoleMatches,
            accountsToCreate: pendingAccounts.length,
        },
    };
}
// Intended for an approved local operator tool. The command below only previews.
function provisionDisabledLocalAccounts(environment = loadEnvironment()) {
    return provisionLocalAccounts(environment, 'disabled');
}
function provisionActiveLocalAccounts(environment = loadEnvironment()) {
    const origin = new URL(getServerConfig(environment).frontendOrigin);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) {
        throw new LocalLoginAccountError('Active local accounts require a loopback frontend origin.');
    }
    return provisionLocalAccounts(environment, 'active');
}
async function provisionLocalAccounts(environment, status) {
    requireLocalWriteOptIn(environment);
    const assignments = await readManifest();
    return withLocalTransaction(environment, false, async (connection) => {
        const { pendingAccounts, summary } = await readPlan(connection, assignments, true);
        if (!summary.validationPassed) {
            throw new LocalLoginAccountError('Local account assignments failed validation. Run the read-only preview.');
        }
        if (pendingAccounts.length === 0)
            return { accountsCreated: 0, existingRoleMatches: summary.existingRoleMatches };
        const values = [];
        for (const { employeeId, roleId, employeeCode } of pendingAccounts) {
            values.push(employeeId, roleId, await hashPassword(employeeCode), status);
        }
        const rows = pendingAccounts.map(() => '(?, ?, ?, ?, TRUE, DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 24 HOUR))');
        const [result] = await connection.execute('INSERT INTO users (employee_id, role_id, password_hash, status, password_change_required, '
            + 'temporary_password_expires_at) VALUES ' + rows.join(', '), values);
        if (result.affectedRows !== pendingAccounts.length) {
            throw new LocalLoginAccountError('Database did not confirm all local account inserts.');
        }
        return { accountsCreated: result.affectedRows, existingRoleMatches: summary.existingRoleMatches };
    });
}
// Return the token only to the trusted caller for out-of-band delivery.
async function issueLocalAccountRecoveryToken(confirmedEmployeeCode, environment = loadEnvironment()) {
    requireLocalWriteOptIn(environment);
    const assignments = await readManifest();
    const assignment = assignments.find(({ employeeCode }) => employeeCode === confirmedEmployeeCode);
    const unavailable = () => new LocalLoginAccountError('No eligible local recovery account matched the confirmed employee code.');
    if (!assignment)
        throw unavailable();
    return withLocalTransaction(environment, false, async (connection) => {
        const roleIds = await resolveRoleIds(connection, true);
        const roleId = roleIds.get(assignment.role);
        const [employee] = await findEmployees(connection, [assignment.employeeCode]);
        if (roleId === undefined || !employee?.is_active)
            throw unavailable();
        const [[user]] = await connection.execute("SELECT id FROM users WHERE employee_id = ? AND role_id = ? AND status = 'active' FOR UPDATE", [employee.id, roleId]);
        if (!user)
            throw unavailable();
        const [[verifiedEmployee]] = await connection.execute('SELECT employee_code, is_active FROM employees WHERE id = ? FOR UPDATE', [employee.id]);
        if (!verifiedEmployee?.is_active || verifiedEmployee.employee_code !== confirmedEmployeeCode)
            throw unavailable();
        const token = newAuthToken();
        const [result] = await connection.execute('UPDATE users SET password_reset_token_hash = ?, '
            + 'password_reset_expires_at = TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3)) WHERE id = ?',
        [hashAuthToken(token), PASSWORD_RESET_LIFETIME_SECONDS, user.id]);
        if (result.affectedRows !== 1)
            throw unavailable();
        return token;
    });
}
async function main() {
    try {
        const args = process.argv.slice(2);
        if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) {
            throw new LocalLoginAccountError('This command only supports a read-only preview. Use --dry-run.');
        }
        const assignments = await readManifest();
        const { summary } = await withLocalTransaction(loadEnvironment(), true, (connection) => readPlan(connection, assignments, false));
        console.info(JSON.stringify({ mode: 'dry-run', ...summary }, null, 2));
        if (!summary.validationPassed)
            process.exitCode = 1;
    }
    catch (error) {
        process.exitCode = 1;
        console.error(error instanceof LocalLoginAccountError ? error.message : 'Local account preview failed.');
    }
}
if (require.main === module)
    void main();

module.exports = {
  parseLocalLoginSelections,
  provisionDisabledLocalAccounts,
  provisionActiveLocalAccounts,
  issueLocalAccountRecoveryToken,
};
