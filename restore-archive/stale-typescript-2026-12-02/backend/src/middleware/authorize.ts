import type { RequestHandler } from 'express';
import { getDatabase } from '../config/database';
import { AuthError } from '../modules/auth/auth.service';
import type { Role } from '../modules/auth/auth.types';
import type { AuthenticatedSession } from './authenticate';

export type { Role } from '../modules/auth/auth.types';
type Scope = 'global' | 'organization' | 'financial';
type CheckPermission = (
  userId: string, role: Role, permission: string, developmentEmployeeCodeLogin: boolean,
) => Promise<boolean>;

export async function listRolePermissions(
  userId: string, role: Role, permissions: readonly string[], developmentEmployeeCodeLogin = false,
) {
  const db = getDatabase();
  const query = db('users as u')
    .join('employees as e', 'e.id', 'u.employee_id')
    .join('roles as r', 'r.id', 'u.role_id')
    .join('role_permissions as rp', 'rp.role_id', 'r.id')
    .join('permissions as p', 'p.id', 'rp.permission_id')
    .where({ 'u.id': userId, 'u.status': 'active', 'e.is_active': true,
      'u.password_change_required': developmentEmployeeCodeLogin, 'r.code': role })
    .whereIn('p.code', permissions)
    .select<{ code: string }[]>('p.code');
  if (developmentEmployeeCodeLogin) {
    query.where('u.temporary_password_expires_at', '>', db.fn.now(3));
  }
  const granted = new Set((await query).map(({ code }) => code));
  return permissions.filter((permission) => granted.has(permission));
}

const hasRolePermission: CheckPermission = async (userId, role, permission, developmentEmployeeCodeLogin) => {
  return (await listRolePermissions(userId, role, [permission], developmentEmployeeCodeLogin)).includes(permission);
};

// Route owners declare a permission and its scope. Organization and financial
// access stay closed until ownership and employee scopes exist.
export function authorize(
  allowedRoles: readonly Role[],
  access: { permission: string; scope: Scope },
  checkPermission: CheckPermission = hasRolePermission,
): RequestHandler {
  return async (_request, response, next) => {
    const session = response.locals.auth as AuthenticatedSession | undefined;
    if (!session) throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in is required.');
    if (session.passwordChangeRequired) {
      throw new AuthError(403, 'PASSWORD_CHANGE_REQUIRED', 'Set a new password before using this function.');
    }
    if (access.scope !== 'global' || !allowedRoles.includes(session.user.role)
      || !await checkPermission(session.user.id, session.user.role, access.permission, session.developmentEmployeeCodeLogin)) {
      throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
    }
    next();
  };
}
