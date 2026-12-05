export const ROLES = ['admin', 'it_manager', 'business_user'] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: string): value is Role {
  return ROLES.some((role) => role === value);
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
}

export interface AuthAccount {
  user: PublicUser;
  employeeCode: string;
  passwordHash: string;
  active: boolean;
  mustChangePassword: boolean;
  temporaryPasswordExpiresAt: Date | null;
}

export interface AuthSession {
  account: AuthAccount;
  expiresAt: Date;
  revokedAt: Date | null;
  passwordChangeOnly: boolean;
}

export interface NewSession {
  userId: string;
  tokenHash: Buffer;
  expiresAt: Date;
  passwordChangeOnly: boolean;
}

export interface AuthRepository {
  findAccountByEmail(email: string): Promise<AuthAccount | null>;
  findSession(tokenHash: Buffer): Promise<AuthSession | null>;
  createSession(session: NewSession, expectedPasswordHash: string, expectedDevelopmentEmployeeCode?: string): Promise<boolean>;
  revokeSession(tokenHash: Buffer): Promise<void>;
  completePasswordChange(
    userId: string,
    sessionTokenHash: Buffer,
    expectedPasswordHash: string,
    newPasswordHash: string,
    now: Date,
    expectedEmployeeCode: string,
  ): Promise<boolean>;
  findPasswordResetAccount(tokenHash: Buffer, now: Date): Promise<AuthAccount | null>;
  consumePasswordReset(
    tokenHash: Buffer,
    newPasswordHash: string,
    now: Date,
    expectedUserId: string,
    expectedEmployeeCode: string,
  ): Promise<boolean>;
}
