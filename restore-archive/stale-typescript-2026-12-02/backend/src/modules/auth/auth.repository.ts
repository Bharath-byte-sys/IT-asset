import type { Knex } from 'knex';
import {
  isRole,
  type AuthAccount,
  type AuthRepository,
} from './auth.types';

interface AccountRow {
  id: number;
  work_email: string;
  full_name: string;
  role_code: string;
  employee_code: string;
  password_hash: string;
  status: string;
  employee_active: number | boolean;
  password_change_required: number | boolean;
  temporary_expires_ms: string | null;
}

interface SessionRow extends AccountRow {
  session_expires_ms: string;
  revoked_ms: string | null;
  password_change_only: number | boolean;
}

interface LockedUserRow {
  employee_id: number;
  password_hash: string;
  password_change_required: number | boolean;
}

function epochMilliseconds(db: Knex, column: string, alias: string) {
  return db.raw('UNIX_TIMESTAMP(??) * 1000 AS ??', [column, alias]);
}

function currentExpiry(db: Knex, column: string, now: Date) {
  return db.raw('?? > CURRENT_TIMESTAMP(3) AND UNIX_TIMESTAMP(??) * 1000 > ?', [
    column, column, now.getTime(),
  ]);
}

function accountQuery(db: Knex) {
  return db('users')
    .join('employees', 'employees.id', 'users.employee_id')
    .join('roles', 'roles.id', 'users.role_id')
    .select(
      'users.id',
      'employees.work_email',
      'employees.full_name',
      'roles.code as role_code',
      'employees.employee_code',
      'users.password_hash',
      'users.status',
      'employees.is_active as employee_active',
      'users.password_change_required',
      epochMilliseconds(db, 'users.temporary_password_expires_at', 'temporary_expires_ms'),
    );
}

function toAccount(row: AccountRow | undefined): AuthAccount | null {
  if (!row || !isRole(row.role_code)) return null;

  return {
    user: {
      id: String(row.id),
      email: row.work_email,
      displayName: row.full_name,
      role: row.role_code,
    },
    employeeCode: row.employee_code,
    passwordHash: row.password_hash,
    active: row.status === 'active' && Boolean(row.employee_active),
    mustChangePassword: Boolean(row.password_change_required),
    temporaryPasswordExpiresAt: row.temporary_expires_ms === null
      ? null
      : new Date(Number(row.temporary_expires_ms)),
  };
}

async function lockActiveAccount(transaction: Knex.Transaction, userId: string) {
  // Password and session writes lock the user before touching employee or session rows.
  const user = await transaction<LockedUserRow>('users')
    .where('id', userId)
    .where('status', 'active')
    .forUpdate()
    .first('employee_id', 'password_hash', 'password_change_required');

  if (!user) return null;

  const employee = await transaction<{ employee_code: string }>('employees')
    .where('id', user.employee_id)
    .where('is_active', true)
    .forUpdate()
    .first('employee_code');

  return employee ? { user, employeeCode: employee.employee_code } : null;
}

function replacementPassword(passwordHash: string) {
  return {
    password_hash: passwordHash,
    password_change_required: false,
    temporary_password_expires_at: null,
    password_reset_token_hash: null,
    password_reset_expires_at: null,
  };
}

async function revokeUserSessions(transaction: Knex.Transaction, userId: string) {
  await transaction('sessions')
    .where('user_id', userId)
    .whereNull('revoked_at')
    .update({ revoked_at: transaction.fn.now(3) });
}

export function createAuthRepository(database: () => Knex): AuthRepository {
  return {
    async findAccountByEmail(email) {
      const row = await accountQuery(database())
        .where('employees.work_email', email)
        .first<AccountRow>();
      return toAccount(row);
    },

    async findSession(tokenHash) {
      const db = database();
      const row = await accountQuery(db)
        .join('sessions', 'sessions.user_id', 'users.id')
        .where('sessions.session_token_hash', tokenHash)
        .select(
          epochMilliseconds(db, 'sessions.expires_at', 'session_expires_ms'),
          epochMilliseconds(db, 'sessions.revoked_at', 'revoked_ms'),
          'sessions.password_change_only',
        )
        .first<SessionRow>();

      const account = toAccount(row);
      if (!row || !account) return null;

      return {
        account,
        expiresAt: new Date(Number(row.session_expires_ms)),
        revokedAt: row.revoked_ms === null ? null : new Date(Number(row.revoked_ms)),
        passwordChangeOnly: Boolean(row.password_change_only),
      };
    },

    async createSession(session, expectedPasswordHash, expectedDevelopmentEmployeeCode) {
      const development = expectedDevelopmentEmployeeCode !== undefined;
      const temporary = session.passwordChangeOnly || development;
      return database().transaction(async (transaction) => {
        const account = await lockActiveAccount(transaction, session.userId);
        if (
          !account ||
          account.user.password_hash !== expectedPasswordHash ||
          Boolean(account.user.password_change_required) !== temporary ||
          (development && account.employeeCode !== expectedDevelopmentEmployeeCode)
        ) {
          return false;
        }

        let expiresAt = session.expiresAt.getTime();
        if (temporary) {
          const temporary = await transaction('users')
            .where('id', session.userId)
            .where('temporary_password_expires_at', '>', transaction.fn.now(3))
            .first<{ expires_ms: string }>(epochMilliseconds(
              transaction, 'temporary_password_expires_at', 'expires_ms',
            ));
          if (!temporary) return false;
          expiresAt = Math.min(expiresAt, Number(temporary.expires_ms));
        }

        await transaction('sessions').insert({
          user_id: session.userId,
          session_token_hash: session.tokenHash,
          expires_at: transaction.raw('FROM_UNIXTIME(? / 1000)', [expiresAt]),
          password_change_only: session.passwordChangeOnly,
        });

        return true;
      });
    },

    async revokeSession(tokenHash) {
      const db = database();
      await db('sessions')
        .where('session_token_hash', tokenHash)
        .whereNull('revoked_at')
        .update({ revoked_at: db.fn.now(3) });
    },

    async completePasswordChange(
      userId, sessionTokenHash, expectedPasswordHash, newPasswordHash, now, expectedEmployeeCode,
    ) {
      return database().transaction(async (transaction) => {
        const account = await lockActiveAccount(transaction, userId);
        if (
          !account ||
          account.user.password_hash !== expectedPasswordHash ||
          !account.user.password_change_required ||
          account.employeeCode !== expectedEmployeeCode
        ) {
          return false;
        }

        const session = await transaction('sessions')
          .where('session_token_hash', sessionTokenHash)
          .where('user_id', userId)
          .where('password_change_only', true)
          .whereNull('revoked_at')
          .forUpdate()
          .first<{ id: number }>('id');

        if (!session) return false;

        const currentSession = transaction('sessions')
          .where('id', session.id)
          .whereRaw(currentExpiry(transaction, 'expires_at', now));

        const updated = await transaction('users')
          .where('id', userId)
          .whereRaw(currentExpiry(transaction, 'temporary_password_expires_at', now))
          .whereExists(currentSession)
          .update(replacementPassword(newPasswordHash));

        if (updated !== 1) return false;
        await revokeUserSessions(transaction, userId);
        return true;
      });
    },

    async findPasswordResetAccount(tokenHash, now) {
      const db = database();
      const row = await accountQuery(db)
        .where('users.password_reset_token_hash', tokenHash)
        .where('users.status', 'active')
        .where('employees.is_active', true)
        .whereRaw(currentExpiry(db, 'users.password_reset_expires_at', now))
        .first<AccountRow>();
      return toAccount(row);
    },

    async consumePasswordReset(tokenHash, newPasswordHash, now, expectedUserId, expectedEmployeeCode) {
      return database().transaction(async (transaction) => {
        const account = await lockActiveAccount(transaction, expectedUserId);
        if (!account || account.employeeCode !== expectedEmployeeCode) return false;

        const updated = await transaction('users')
          .where('id', expectedUserId)
          .where('password_reset_token_hash', tokenHash)
          .whereRaw(currentExpiry(transaction, 'password_reset_expires_at', now))
          .update(replacementPassword(newPasswordHash));

        if (updated !== 1) return false;
        await revokeUserSessions(transaction, expectedUserId);
        return true;
      });
    },
  };
}
