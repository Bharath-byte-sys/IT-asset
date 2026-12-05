import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  createConnection,
  type Connection,
  type ConnectionOptions,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
import { readDatabaseConfig } from '../config/database';
import { getServerConfig, loadEnvironment, type Environment } from '../config/env';
import { hashPassword, isPasswordInput } from '../modules/auth/auth.password';
import { isLocalEmployeeCodeTesting } from '../modules/auth/auth.runtime';
import { hashAuthToken, newAuthToken } from '../modules/auth/auth.service';
import { isRole, ROLES, type Role } from '../modules/auth/auth.types';

const MANIFEST_PATH = path.resolve(__dirname, '../../private-imports/local-login-accounts.json');
const EXPECTED_ROLE_COUNTS: Record<Role, number> = { admin: 1, it_manager: 1, business_user: 7 };

export type LocalLoginSelection = { employeeCode: string; role: Role };
type PendingAccount = { employeeId: number; roleId: number; employeeCode: string };

interface RoleRow extends RowDataPacket {
  id: number;
  code: string;
}

interface EmployeeRow extends RowDataPacket {
  id: number;
  employee_code: string;
  is_active: number | boolean;
}

interface UserRow extends RowDataPacket {
  id: number;
  employee_id: number;
  role_id: number;
}

class LocalLoginAccountError extends Error {}

function isEmployeeCode(value: unknown): value is string {
  return typeof value === 'string'
    && value.trim().length > 0
    && [...value].length <= 40
    && isPasswordInput(value);
}

async function readManifest(): Promise<LocalLoginSelection[]> {
  let source: unknown;
  try {
    source = JSON.parse(await readFile(MANIFEST_PATH, 'utf8')) as unknown;
  } catch {
    throw new LocalLoginAccountError('Expected a readable JSON manifest at backend/private-imports/local-login-accounts.json.');
  }

  return parseLocalLoginSelections(source);
}

export function parseLocalLoginSelections(source: unknown): LocalLoginSelection[] {
  if (!Array.isArray(source) || source.length !== 9) {
    throw new LocalLoginAccountError('The private manifest must contain exactly nine assignments.');
  }

  const assignments: LocalLoginSelection[] = [];
  const codes = new Set<string>();
  const roleCounts: Record<Role, number> = { admin: 0, it_manager: 0, business_user: 0 };
  for (const entry of source as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2) {
      throw new LocalLoginAccountError('Each assignment must contain only employeeCode and role.');
    }
    const { employeeCode, role } = entry as Record<string, unknown>;
    if (!isEmployeeCode(employeeCode) || typeof role !== 'string' || !isRole(role)) {
      throw new LocalLoginAccountError('A manifest assignment contains an invalid employee code or role.');
    }
    if (codes.has(employeeCode)) {
      throw new LocalLoginAccountError('Employee codes must be unique in the private manifest.');
    }
    assignments.push({ employeeCode, role });
    codes.add(employeeCode);
    roleCounts[role] += 1;
  }

  if (ROLES.some((role) => roleCounts[role] !== EXPECTED_ROLE_COUNTS[role])) {
    throw new LocalLoginAccountError('Expected one admin, one IT manager, and seven business users.');
  }
  return assignments;
}

function requireLocalWriteOptIn(environment: Environment): void {
  if (!isLocalEmployeeCodeTesting(environment)) {
    throw new LocalLoginAccountError('Local account changes require development mode and explicit employee-code testing opt-in.');
  }
}

async function withLocalTransaction<T>(
  environment: Environment,
  readOnly: boolean,
  operation: (connection: Connection) => Promise<T>,
): Promise<T> {
  if (environment.DB_NAME !== 'it_asset_management') {
    throw new LocalLoginAccountError('Local accounts require the it_asset_management database.');
  }
  const configuredHost = environment.DB_HOST?.toLowerCase();
  const host = configuredHost === 'localhost' ? '127.0.0.1' : configuredHost;
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new LocalLoginAccountError('Local account processing requires a loopback database host.');
  }

  let connection: Connection | undefined;
  try {
    const config = readDatabaseConfig({ ...environment, DB_HOST: host }).connection as ConnectionOptions;
    connection = await createConnection({ ...config, debug: false });
    await connection.query("SET SESSION time_zone = '+00:00'");
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query(readOnly ? 'START TRANSACTION READ ONLY' : 'START TRANSACTION READ WRITE');
    const result = await operation(connection);
    await connection.commit();
    return result;
  } catch (error) {
    if (connection) await connection.rollback().catch(() => undefined);
    if (error instanceof LocalLoginAccountError) throw error;
    throw new LocalLoginAccountError('Local account processing failed. Check database access and the authentication migrations.');
  } finally {
    connection?.destroy();
  }
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(', ');
}

async function resolveRoleIds(connection: Connection, lock: boolean) {
  const statement = 'SELECT id, code FROM roles WHERE code IN (' + placeholders(ROLES) + ') ORDER BY id';
  const [rows] = await connection.execute<RoleRow[]>(statement + (lock ? ' FOR SHARE' : ''), [...ROLES]);
  const roleIds = new Map<Role, number>();
  for (const row of rows) {
    if (isRole(row.code)) roleIds.set(row.code, row.id);
  }
  return roleIds;
}

async function findEmployees(connection: Connection, codes: string[]) {
  const [employees] = await connection.execute<EmployeeRow[]>(
    'SELECT id, employee_code, is_active FROM employees WHERE employee_code IN (' + placeholders(codes) + ')',
    codes,
  );
  // MySQL's indexed collation may match different case. Only exact codes enter the plan.
  return employees.filter(({ employee_code }) => codes.includes(employee_code));
}

async function readPlan(connection: Connection, assignments: LocalLoginSelection[], lock: boolean) {
  const roleIds = await resolveRoleIds(connection, lock);
  const codes = assignments.map(({ employeeCode }) => employeeCode);
  let employees = await findEmployees(connection, codes);
  const employeeIds = employees.map(({ id }) => id);
  let users: UserRow[] = [];
  if (employeeIds.length) {
    const statement = 'SELECT id, employee_id, role_id FROM users WHERE employee_id IN ('
      + placeholders(employeeIds) + ') ORDER BY employee_id';
    [users] = await connection.execute<UserRow[]>(statement + (lock ? ' FOR UPDATE' : ''), employeeIds);
    if (lock) {
      // Match the auth repository's lock order and recheck identities before writing.
      [employees] = await connection.execute<EmployeeRow[]>(
        'SELECT id, employee_code, is_active FROM employees WHERE id IN ('
          + placeholders(employeeIds) + ') ORDER BY id FOR UPDATE',
        employeeIds,
      );
    }
  }

  const employeesByCode = new Map(employees.map((employee) => [employee.employee_code, employee]));
  const usersByEmployee = new Map(users.map((user) => [user.employee_id, user]));
  const unresolvedRoleCodes = ROLES.filter((role) => !roleIds.has(role));
  const pendingAccounts: PendingAccount[] = [];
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
    if (roleId === undefined) continue;

    const existing = usersByEmployee.get(employee.id);
    if (!existing) pendingAccounts.push({ employeeId: employee.id, roleId, employeeCode });
    else if (existing.role_id === roleId) existingRoleMatches += 1;
    else existingRoleConflicts += 1;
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
export function provisionDisabledLocalAccounts(environment = loadEnvironment()) {
  return provisionLocalAccounts(environment, 'disabled');
}

export function provisionActiveLocalAccounts(environment = loadEnvironment()) {
  const origin = new URL(getServerConfig(environment).frontendOrigin);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) {
    throw new LocalLoginAccountError('Active local accounts require a loopback frontend origin.');
  }
  return provisionLocalAccounts(environment, 'active');
}

async function provisionLocalAccounts(environment: Environment, status: 'active' | 'disabled') {
  requireLocalWriteOptIn(environment);
  const assignments = await readManifest();
  return withLocalTransaction(environment, false, async (connection) => {
    const { pendingAccounts, summary } = await readPlan(connection, assignments, true);
    if (!summary.validationPassed) {
      throw new LocalLoginAccountError('Local account assignments failed validation. Run the read-only preview.');
    }
    if (pendingAccounts.length === 0) return { accountsCreated: 0, existingRoleMatches: summary.existingRoleMatches };

    const values: (number | string)[] = [];
    for (const { employeeId, roleId, employeeCode } of pendingAccounts) {
      values.push(employeeId, roleId, await hashPassword(employeeCode), status);
    }

    const rows = pendingAccounts.map(() =>
      '(?, ?, ?, ?, TRUE, DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 24 HOUR))',
    );
    const [result] = await connection.execute<ResultSetHeader>(
      'INSERT INTO users (employee_id, role_id, password_hash, status, password_change_required, '
        + 'temporary_password_expires_at) VALUES ' + rows.join(', '),
      values,
    );
    if (result.affectedRows !== pendingAccounts.length) {
      throw new LocalLoginAccountError('Database did not confirm all local account inserts.');
    }
    return { accountsCreated: result.affectedRows, existingRoleMatches: summary.existingRoleMatches };
  });
}

// Return the token only to the trusted caller for out-of-band delivery.
export async function issueLocalAccountRecoveryToken(
  confirmedEmployeeCode: string,
  environment = loadEnvironment(),
): Promise<string> {
  requireLocalWriteOptIn(environment);
  const assignments = await readManifest();
  const assignment = assignments.find(({ employeeCode }) => employeeCode === confirmedEmployeeCode);
  const unavailable = () => new LocalLoginAccountError('No eligible local recovery account matched the confirmed employee code.');
  if (!assignment) throw unavailable();

  return withLocalTransaction(environment, false, async (connection) => {
    const roleIds = await resolveRoleIds(connection, true);
    const roleId = roleIds.get(assignment.role);
    const [employee] = await findEmployees(connection, [assignment.employeeCode]);
    if (roleId === undefined || !employee?.is_active) throw unavailable();

    const [[user]] = await connection.execute<UserRow[]>(
      "SELECT id FROM users WHERE employee_id = ? AND role_id = ? AND status = 'active' FOR UPDATE",
      [employee.id, roleId],
    );
    if (!user) throw unavailable();

    const [[verifiedEmployee]] = await connection.execute<EmployeeRow[]>(
      'SELECT employee_code, is_active FROM employees WHERE id = ? FOR UPDATE',
      [employee.id],
    );
    if (!verifiedEmployee?.is_active || verifiedEmployee.employee_code !== confirmedEmployeeCode) throw unavailable();

    const token = newAuthToken();
    const [result] = await connection.execute<ResultSetHeader>(
      'UPDATE users SET password_reset_token_hash = ?, '
        + 'password_reset_expires_at = DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 15 MINUTE) WHERE id = ?',
      [hashAuthToken(token), user.id],
    );
    if (result.affectedRows !== 1) throw unavailable();
    return token;
  });
}

async function main(): Promise<void> {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) {
      throw new LocalLoginAccountError('This command only supports a read-only preview. Use --dry-run.');
    }
    const assignments = await readManifest();
    const { summary } = await withLocalTransaction(loadEnvironment(), true, (connection) =>
      readPlan(connection, assignments, false),
    );
    console.info(JSON.stringify({ mode: 'dry-run', ...summary }, null, 2));
    if (!summary.validationPassed) process.exitCode = 1;
  } catch (error) {
    process.exitCode = 1;
    console.error(error instanceof LocalLoginAccountError ? error.message : 'Local account preview failed.');
  }
}

if (require.main === module) void main();
