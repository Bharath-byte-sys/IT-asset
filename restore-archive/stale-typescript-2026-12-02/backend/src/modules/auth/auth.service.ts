import { createHash, randomBytes } from 'node:crypto';
import { hashPassword, isPasswordInput, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, verifyPassword } from './auth.password';
import type { AuthAccount, AuthRepository, AuthSession, PublicUser } from './auth.types';

export { hashPassword, verifyPassword } from './auth.password';

const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;
const PASSWORD_CHANGE_SESSION_LIFETIME_MS = 15 * 60 * 1000;
export const DEVELOPMENT_SESSION_PREFIX = 'dev.';
const AUTH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
// Verify a stand-in hash for an unknown email to keep the credential checks comparable.
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=19456,t=2,p=1$bssnIHjpK/dzyMWqc87J/Q$12kDDKy79mqgfd1MT0FdvfiSgtAJGLGlKUDkR/wUDAo';

export class AuthError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

interface AuthOptions {
  allowLocalTemporaryCredentials: boolean;
  allowDevelopmentEmployeeCodeLogin?: boolean;
  now?: () => Date;
}

interface PublicSession {
  user: PublicUser;
  passwordChangeRequired: boolean;
}

interface SessionIdentity extends PublicSession {
  developmentEmployeeCodeLogin: boolean;
}

interface LoginResult extends PublicSession {
  token: string;
  expiresAt: Date;
}

export function newAuthToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashAuthToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function parseToken(token: string | undefined): Buffer | null {
  return token && AUTH_TOKEN_PATTERN.test(token) ? hashAuthToken(token) : null;
}

function parseSessionToken(token: string | undefined) {
  if (!token) return null;
  const development = token.startsWith(DEVELOPMENT_SESSION_PREFIX);
  const randomPart = development ? token.slice(DEVELOPMENT_SESSION_PREFIX.length) : token;
  // Hash the entire token so changing the prefix cannot change a session's access.
  return AUTH_TOKEN_PATTERN.test(randomPart) ? { tokenHash: hashAuthToken(token), development } : null;
}

function invalidCredentials(): AuthError {
  return new AuthError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
}

function invalidSession(): AuthError {
  return new AuthError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
}

function invalidResetToken(): AuthError {
  return new AuthError(400, 'INVALID_RESET_TOKEN', 'This password reset link is invalid or expired.');
}

function matchesEmployeeCode(password: string, employeeCode: string): boolean {
  return password.normalize('NFC').trim().toLowerCase() === employeeCode.normalize('NFC').trim().toLowerCase();
}

function validateNewPassword(password: string): void {
  if (
    !isPasswordInput(password)
    || !password.trim()
    || Array.from(password.normalize('NFC')).length < MIN_PASSWORD_LENGTH
  ) {
    throw new AuthError(
      400,
      'WEAK_PASSWORD',
      'Choose a password with ' + MIN_PASSWORD_LENGTH + ' to ' + MAX_PASSWORD_LENGTH + ' characters.',
    );
  }
}

function rejectEmployeeCode(password: string, employeeCode: string): void {
  if (matchesEmployeeCode(password, employeeCode)) {
    throw new AuthError(400, 'WEAK_PASSWORD', 'Choose a password different from your employee code.');
  }
}

export function createAuthService(
  repository: AuthRepository,
  { allowLocalTemporaryCredentials, allowDevelopmentEmployeeCodeLogin = false, now = () => new Date() }: AuthOptions,
) {
  function isUsableAccount(account: AuthAccount, time: Date): boolean {
    if (!account.active) return false;
    if (!account.mustChangePassword) return account.temporaryPasswordExpiresAt === null;
    return allowLocalTemporaryCredentials
      && account.temporaryPasswordExpiresAt !== null
      && account.temporaryPasswordExpiresAt > time;
  }

  async function findActiveSession(credential: NonNullable<ReturnType<typeof parseSessionToken>>): Promise<AuthSession | null> {
    if (credential.development && !allowDevelopmentEmployeeCodeLogin) return null;
    const session = await repository.findSession(credential.tokenHash);
    const time = now();
    if (
      !session
      || session.revokedAt !== null
      || !(session.expiresAt > time)
      || (credential.development && !session.account.mustChangePassword)
      || session.passwordChangeOnly !== (session.account.mustChangePassword && !credential.development)
      || !isUsableAccount(session.account, time)
    ) {
      return null;
    }
    return session;
  }

  return {
    async login(email: string, password: string): Promise<LoginResult> {
      const normalizedEmail = email.trim().toLowerCase();
      if (!normalizedEmail || normalizedEmail.length > 254 || !isPasswordInput(password)) {
        throw invalidCredentials();
      }
      const account = await repository.findAccountByEmail(normalizedEmail);
      const matches = await verifyPassword(account?.passwordHash ?? DUMMY_PASSWORD_HASH, password);
      const time = now();
      if (
        !account
        || !matches
        || !isUsableAccount(account, time)
        || (!account.mustChangePassword && matchesEmployeeCode(password, account.employeeCode))
      ) {
        throw invalidCredentials();
      }

      const development = allowDevelopmentEmployeeCodeLogin && account.mustChangePassword
        && password.normalize('NFC') === account.employeeCode.normalize('NFC');
      const token = (development ? DEVELOPMENT_SESSION_PREFIX : '') + newAuthToken();
      const passwordChangeOnly = account.mustChangePassword && !development;
      const lifetime = passwordChangeOnly ? PASSWORD_CHANGE_SESSION_LIFETIME_MS : SESSION_LIFETIME_MS;
      const expiresAt = new Date(Math.min(
        time.getTime() + lifetime,
        account.temporaryPasswordExpiresAt?.getTime() ?? Infinity,
      ));
      const created = await repository.createSession(
        { userId: account.user.id, tokenHash: hashAuthToken(token), expiresAt, passwordChangeOnly },
        account.passwordHash,
        development ? account.employeeCode : undefined,
      );
      if (!created) throw invalidCredentials();

      return { user: account.user, passwordChangeRequired: passwordChangeOnly, token, expiresAt };
    },

    async getSession(token: string | undefined): Promise<SessionIdentity | null> {
      const credential = parseSessionToken(token);
      if (!credential) return null;
      const session = await findActiveSession(credential);
      if (!session) return null;

      return {
        user: session.account.user,
        passwordChangeRequired: session.passwordChangeOnly,
        developmentEmployeeCodeLogin: credential.development,
      };
    },

    async logout(token: string | undefined): Promise<void> {
      const credential = parseSessionToken(token);
      if (credential) await repository.revokeSession(credential.tokenHash);
    },

    async changePassword(token: string | undefined, newPassword: string): Promise<void> {
      const credential = parseSessionToken(token);
      if (!credential) throw invalidSession();
      const session = await findActiveSession(credential);
      if (!session) throw invalidSession();
      if (!session.passwordChangeOnly) {
        throw new AuthError(400, 'PASSWORD_CHANGE_NOT_REQUIRED', 'This session does not require a password change.');
      }

      validateNewPassword(newPassword);
      const { user, employeeCode, passwordHash } = session.account;
      rejectEmployeeCode(newPassword, employeeCode);
      if (await verifyPassword(passwordHash, newPassword)) {
        throw new AuthError(400, 'WEAK_PASSWORD', 'Choose a password different from your current password.');
      }

      const newHash = await hashPassword(newPassword);
      const changed = await repository.completePasswordChange(
        user.id, credential.tokenHash, passwordHash, newHash, now(), employeeCode,
      );
      if (!changed) throw invalidSession();
    },

    async resetPassword(token: string, newPassword: string): Promise<void> {
      const tokenHash = parseToken(token);
      if (!tokenHash) throw invalidResetToken();
      validateNewPassword(newPassword);

      const account = await repository.findPasswordResetAccount(tokenHash, now());
      if (!account?.active) throw invalidResetToken();
      rejectEmployeeCode(newPassword, account.employeeCode);

      const newHash = await hashPassword(newPassword);
      const changed = await repository.consumePasswordReset(
        tokenHash, newHash, now(), account.user.id, account.employeeCode,
      );
      if (!changed) throw invalidResetToken();
    },
  };
}
