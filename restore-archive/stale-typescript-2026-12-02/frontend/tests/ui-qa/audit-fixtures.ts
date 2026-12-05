import { expect, type Page } from '@playwright/test';
import type { Role } from '../../src/types/auth';

const origin = 'http://127.0.0.1:5176';
const apiOrigin = 'http://127.0.0.1:5016';

export const sampleEmail = 'ui.audit@example.test';
export const samplePassword = 'synthetic audit passphrase';
export const displayName = 'Synthetic Frontend QA Employee';

const slugs: Record<Role, string> = { admin: 'admin', it_manager: 'it-manager', business_user: 'business-user' };
const permissions: Record<Role, string[]> = {
  admin: ['dashboard.admin.view'],
  it_manager: ['dashboard.it_manager.view', 'subscriptions.view', 'licenses.view', 'reports.view'],
  business_user: ['dashboard.business_user.view'],
};

export async function useSyntheticApi(page: Page) {
  const state = {
    role: null as Role | null,
    nextRole: 'admin' as Role,
    changeRequired: false,
    sessionFailure: null as 'network' | 'denied' | null,
    dashboardFailure: null as 401 | 403 | 503 | null,
    sessionDelay: null as Promise<void> | null,
  };
  const unexpected: string[] = [];
  const errors: string[] = [];
  const calls: string[] = [];
  page.on('pageerror', error => { errors.push(error.message); });
  page.on('console', message => {
    if (message.type() === 'error' && !/^Failed to load resource:.*(401|403|503|ERR_FAILED)/.test(message.text())) {
      errors.push(message.text());
    }
  });

  // Everything except the isolated Vite server and the synthetic target is blocked.
  await page.context().route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (url.origin !== apiOrigin || !url.pathname.startsWith('/api/v1/')) {
      unexpected.push(url.origin + url.pathname);
      return route.abort();
    }

    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type,x-csrf-token',
    };
    const method = request.method();
    if (method === 'OPTIONS') return route.fulfill({ headers, status: 204 });

    const path = url.pathname.slice('/api/v1'.length);
    calls.push(method + ' ' + path);
    const respond = (status: number, json: object) => route.fulfill({ status, headers, json });
    const failure = (status: number, code: string, message: string) => respond(status, { error: { code, message } });
    const user = (role: Role) => ({ id: 'synthetic-qa', email: sampleEmail, displayName, role });

    if (path === '/auth/me' && method === 'GET') {
      if (state.sessionDelay) await state.sessionDelay;
      if (state.sessionFailure === 'network') return route.abort('failed');
      if (state.sessionFailure === 'denied') return failure(403, 'FORBIDDEN', 'The test session is denied.');
      return state.role
        ? respond(200, { user: user(state.role), passwordChangeRequired: state.changeRequired })
        : failure(401, 'UNAUTHENTICATED', 'Sign in is required.');
    }
    if (path === '/auth/csrf' && method === 'GET') return respond(200, { csrfToken: 'ui-audit-csrf' });
    if (method === 'POST' && request.headers()['x-csrf-token'] !== 'ui-audit-csrf') {
      unexpected.push('Missing CSRF header on ' + path);
      return failure(403, 'CSRF_REJECTED', 'Request verification failed.');
    }
    if (path === '/auth/login' && method === 'POST') {
      const credentials = request.postDataJSON();
      if (credentials?.email !== sampleEmail || credentials?.password !== samplePassword) {
        return failure(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }
      state.role = state.nextRole;
      return respond(200, { user: user(state.role), passwordChangeRequired: state.changeRequired });
    }
    if (path === '/auth/logout' && method === 'POST') {
      state.role = null;
      state.changeRequired = false;
      return respond(200, { message: 'Signed out.' });
    }
    if (path === '/auth/change-password' && method === 'POST' && state.role && state.changeRequired) {
      expect(request.postDataJSON()).toEqual({ newPassword: samplePassword });
      state.role = null;
      state.changeRequired = false;
      return respond(200, { message: 'Password changed.' });
    }
    if (path === '/auth/forgot-password' && method === 'POST') {
      expect(request.postDataJSON()).toMatchObject({ email: sampleEmail });
      return respond(202, { message: 'Contact the local operator for password recovery.' });
    }
    if (path.startsWith('/dashboards/') && method === 'GET') {
      if (state.dashboardFailure === 401) {
        state.role = null;
        return failure(401, 'UNAUTHENTICATED', 'Sign in is required.');
      }
      if (state.dashboardFailure === 403) return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
      if (state.dashboardFailure === 503) return failure(503, 'UNAVAILABLE', 'The dashboard service is temporarily unavailable.');
      if (!state.role || state.changeRequired || path !== '/dashboards/' + slugs[state.role]) {
        return failure(403, 'FORBIDDEN', 'This operation is not permitted.');
      }
      return respond(200, { user: user(state.role), role: state.role, capabilities: permissions[state.role] });
    }
    unexpected.push(method + ' ' + path);
    return failure(404, 'NOT_FOUND', 'Unexpected synthetic request.');
  });

  return {
    state,
    calls,
    verify() {
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    },
  };
}
