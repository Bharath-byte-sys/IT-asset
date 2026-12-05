import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { ApiError, apiClient } from '../src/api/client';
import type { AuthUser, Role } from '../src/types/auth';

vi.mock('../src/services/auth.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/auth.service')>();
  return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

function openApp(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}

function account(role: Role): AuthUser {
  return { id: '1', email: 'employee@example.test', displayName: 'Example Employee', role };
}

interface SessionRejection {
  status: number;
  code: string;
  message: string;
}

function mockSessionErrors(...errors: (SessionRejection | null)[]) {
  const get = apiClient.get.bind(apiClient);
  return vi.spyOn(apiClient, 'get').mockImplementation((path, config) => get(path, {
    ...config,
    adapter: async (requestConfig) => {
      if (path !== '/auth/me' || errors.length === 0) throw new Error('Unexpected request');
      const reply = errors.shift();
      if (!reply) throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, requestConfig);
      const { status, code, message } = reply;
      throw new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, requestConfig, undefined, {
        config: requestConfig,
        status,
        statusText: String(status),
        headers: { 'content-type': 'application/json' },
        data: { error: { code, message } },
      });
    },
  }));
}

describe('API authentication routes', () => {
  it('renders the normal login page when the session endpoint returns HTTP 401', async () => {
    const get = mockSessionErrors({ status: 401, code: 'UNAUTHENTICATED', message: 'Sign in is required.' });
    openApp('/dashboard/admin');

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me']);
  });

  it('displays the backend reason for a denied session check', async () => {
    const message = 'The request origin is not allowed.';
    mockSessionErrors({ status: 403, code: 'ORIGIN_REJECTED', message });
    openApp('/login');

    expect(await screen.findByRole('heading', { name: 'Session check denied' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('button', { name: 'Login' })).not.toBeInTheDocument();
  });

  it('shows a connection error and opens login after a successful retry', async () => {
    const user = userEvent.setup();
    const get = mockSessionErrors(null, { status: 401, code: 'UNAUTHENTICATED', message: 'Sign in is required.' });
    openApp('/login');

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the API. Check your connection and that the server is running, then try again.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me', '/auth/me']);
  });

  it.each([
    { role: 'it_manager', slug: 'it-manager', title: 'IT Manager Dashboard', capability: 'reports.view', access: 'View operational reports' },
    { role: 'business_user', slug: 'business-user', title: 'Business User Dashboard', capability: 'dashboard.business_user.view', access: 'Open the Business User Dashboard' },
  ] as const)('restores a $role session and only opens its dashboard', async ({ role, slug, title, capability, access }) => {
    const user = account(role);
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/auth/me') return { data: { user, passwordChangeRequired: false } };
      if (path === '/dashboards/' + slug) return { data: { user, role, capabilities: [capability] } };
      throw new Error('Unexpected request');
    });
    openApp('/dashboard/admin/administration/users');
    await screen.findByText(access);
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.getByText(user.email)).toBeInTheDocument();
    const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
    expect(nav.getAllByRole('link')).toHaveLength(1);
    expect(nav.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/dashboard/' + slug);
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me', '/dashboards/' + slug]);
  });

  it('opens the protected admin workspace after login and signs out through the API', async () => {
    const browser = userEvent.setup();
    const admin = account('admin');
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/auth/me') throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
      if (path === '/auth/csrf') return { data: { csrfToken: 'admin-token' } };
      if (path === '/dashboards/admin') return { data: { user: admin, role: 'admin', capabilities: ['dashboard.admin.view'] } };
      throw new Error('Unexpected request');
    });
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async (path) => {
      if (path === '/auth/login') return { data: { user: admin, passwordChangeRequired: false } };
      if (path === '/auth/logout') return { data: { message: 'Signed out.' } };
      throw new Error('Unexpected request');
    });
    openApp('/login');
    await browser.type(await screen.findByLabelText('Official Email'), admin.email);
    await browser.type(screen.getByLabelText('Password', { exact: true }), 'a strong test password');
    await browser.click(screen.getByRole('button', { name: 'Login' }));

    const nav = await screen.findByRole('navigation', { name: 'Admin navigation' });
    expect(within(nav).getByRole('link', { name: 'Dashboard Overview' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: 'IT Admin Dashboard' })).toBeInTheDocument();
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me', '/auth/csrf', '/dashboards/admin']);
    await browser.click(screen.getByLabelText('Account menu'));
    expect(screen.getByText(admin.email)).toBeVisible();
    await browser.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(post).toHaveBeenLastCalledWith('/auth/logout', {}, { headers: { 'X-CSRF-Token': 'admin-token' } });
  });

  it('opens an authorized admin subpage directly', async () => {
    const admin = account('admin');
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/auth/me') return { data: { user: admin, passwordChangeRequired: false } };
      if (path === '/dashboards/admin') return { data: { user: admin, role: 'admin', capabilities: [] } };
      throw new Error('Unexpected request');
    });
    openApp('/dashboard/admin/organization/employees');
    expect(await screen.findByRole('heading', { name: 'Employees', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Work Email' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Employees' })).toHaveAttribute('aria-current', 'page');
  });

  it('uses CSRF for login and password change and returns to login after rotation', async () => {
    const user = userEvent.setup();
    const employee = account('it_manager');
    let csrfRequests = 0;
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/auth/me') throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
      if (path === '/auth/csrf') return { data: { csrfToken: 'token-' + ++csrfRequests } };
      throw new Error('Unexpected request');
    });
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async (path) => {
      if (path === '/auth/login') return { data: { user: employee, passwordChangeRequired: true } };
      if (path === '/auth/change-password') return { data: { message: 'Password changed.' } };
      throw new Error('Unexpected request');
    });

    openApp('/dashboard/it-manager');
    await user.type(await screen.findByLabelText('Official Email'), employee.email);
    await user.type(screen.getByLabelText('Password', { exact: true }), 'temporary password');
    await user.click(screen.getByRole('button', { name: 'Login' }));

    await screen.findByRole('heading', { name: 'Change your password' });
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(post).toHaveBeenNthCalledWith(1, '/auth/login',
      { email: employee.email, password: 'temporary password' }, { headers: { 'X-CSRF-Token': 'token-1' } });
    const newPassword = 'the replacement password';
    await user.type(screen.getByLabelText('New password', { exact: true }), newPassword);
    await user.type(screen.getByLabelText('Password confirmation', { exact: true }), newPassword);
    await user.click(screen.getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText('Password changed. Sign in with your new password.')).toBeInTheDocument();
    expect(post).toHaveBeenNthCalledWith(2, '/auth/change-password',
      { newPassword }, { headers: { 'X-CSRF-Token': 'token-2' } });
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me', '/auth/csrf', '/auth/csrf']);
    expect(apiClient.defaults.withCredentials).toBe(true);
  });

  it('restores a password-change-only session without loading any dashboard', async () => {
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/auth/me') return { data: { user: account('admin'), passwordChangeRequired: true } };
      throw new Error('Unexpected request');
    });
    openApp('/dashboard/admin/licenses/allocations');
    expect(await screen.findByRole('heading', { name: 'Change your password' })).toBeInTheDocument();
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me']);
  });

  it('signs out via the API and then opens the login page', async () => {
    const user = userEvent.setup();
    const employee = account('business_user');
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/auth/me') return { data: { user: employee, passwordChangeRequired: false } };
      if (path === '/dashboards/business-user') return { data: { user: employee, role: employee.role, capabilities: [] } };
      if (path === '/auth/csrf') return { data: { csrfToken: 'signout-token' } };
      throw new Error('Unexpected request');
    });
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { message: 'Signed out.' } });
    openApp('/');
    await screen.findByText(employee.email);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/auth/logout', {}, { headers: { 'X-CSRF-Token': 'signout-token' } });
  });

  it('returns to login when the dashboard request reports an expired session', async () => {
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/auth/me') return { data: { user: account('admin'), passwordChangeRequired: false } };
      if (path === '/dashboards/admin') throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
      throw new Error('Unexpected request');
    });
    openApp('/dashboard/admin');
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me', '/dashboards/admin']);
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('keeps protected navigation hidden when dashboard permission is denied', async () => {
    vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
      if (path === '/auth/me') return { data: { user: account('admin'), passwordChangeRequired: false } };
      if (path === '/dashboards/admin') throw new ApiError('This operation is not permitted.', 403, 'FORBIDDEN');
      throw new Error('Unexpected request');
    });
    openApp('/dashboard/admin');
    expect(await screen.findByRole('alert')).toHaveTextContent('This operation is not permitted.');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });
});
