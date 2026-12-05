import { Router } from 'express';
import { authenticate, type AuthenticatedSession } from '../../middleware/authenticate';
import { authorize, listRolePermissions } from '../../middleware/authorize';
import { authOrigin, type AuthHttpOptions } from '../auth/auth.http';
import { AuthError } from '../auth/auth.service';
import { ROLES } from '../auth/auth.types';
import policy from './dashboard.permissions.json';

export function createDashboardRoutes(options: AuthHttpOptions, loadPermissions = listRolePermissions) {
  const router = Router();
  router.use(authOrigin(options.origin));
  router.use(authenticate(options));

  for (const role of ROLES) {
    const { path, permission, capabilities } = policy[role];
    const allowed = [permission, ...capabilities];
    router.get(
      path,
      authorize([role], { permission, scope: 'global' }, async (userId, currentRole, required, developmentEmployeeCodeLogin) =>
        (await loadPermissions(userId, currentRole, [required], developmentEmployeeCodeLogin)).includes(required)),
      async (_request, response) => {
        const { user, developmentEmployeeCodeLogin } = response.locals.auth as AuthenticatedSession;
        const grants = new Set(await loadPermissions(user.id, role, allowed, developmentEmployeeCodeLogin));
        if (!grants.has(permission)) throw new AuthError(403, 'FORBIDDEN', 'This operation is not permitted.');
        response.json({ user, role, capabilities: allowed.filter((code) => grants.has(code)) });
      },
    );
  }
  return router;
}
