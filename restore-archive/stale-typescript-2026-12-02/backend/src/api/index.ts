import { Router } from 'express';
import { listRolePermissions } from '../middleware/authorize';
import { createAuthRoutes } from '../modules/auth/auth.routes';
import type { AuthHttpOptions } from '../modules/auth/auth.http';
import { createDashboardRoutes } from '../modules/dashboard/dashboard.routes';

export function createApiRoutes(auth: AuthHttpOptions, loadDashboardPermissions = listRolePermissions) {
  const router = Router();
  router.use('/auth', createAuthRoutes(auth));
  router.use('/dashboards', createDashboardRoutes(auth, loadDashboardPermissions));
  return router;
}
