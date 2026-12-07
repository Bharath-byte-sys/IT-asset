import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { employeeDirectoryFixture } from './employee-directory-fixture.js';
import { staffDashboardFixture } from './staff-dashboard-fixture.js';
import App from "../src/App.jsx";
import { ApiError, apiClient } from "../src/api/client.js";
vi.mock('../src/services/auth.service', async (importOriginal) => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});
function openApp(path) {
    return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}
const lazyRouteWait = { timeout: 5_000 };
function account(role) {
    return { id: '1', email: 'employee@example.test', displayName: 'Example Employee', role };
}
function emptyNotifications() {
    return { data: { items: [], unreadCount: 0, availableTypes: [],
        configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
        pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } };
}
function mockSessionErrors(...errors) {
    const get = apiClient.get.bind(apiClient);
    return vi.spyOn(apiClient, 'get').mockImplementation((path, config) => get(path, {
        ...config,
        adapter: async (requestConfig) => {
            if (path !== '/auth/me' || errors.length === 0)
                throw new Error('Unexpected request');
            const reply = errors.shift();
            if (!reply)
                throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, requestConfig);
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
function CurrentPath() {
    const { pathname, search, hash } = useLocation();
    return <span data-testid="current-path">{search || hash ? 'URL parameters present' : pathname}</span>;
}

const syntheticResetToken = 'A'.repeat(43);

describe('changing a known password from login', () => {
    it('validates the form, handles an incorrect old password, and returns to login after success', async () => {
        const browser = userEvent.setup();
        const email = 'staff@example.test';
        const oldPassword = 'Synthetic previous password';
        const newPassword = 'Synthetic replacement password';
        const message = 'Password changed. Sign in with your new password.';
        vi.spyOn(apiClient, 'get').mockImplementation(async path => {
            if (path === '/auth/me') throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
            if (path === '/auth/csrf') return { data: { csrfToken: 'credential-change-csrf' } };
            throw new Error('Unexpected request');
        });
        const post = vi.spyOn(apiClient, 'post')
            .mockRejectedValueOnce(new ApiError('Invalid email or password.', 401, 'INVALID_CREDENTIALS'))
            .mockResolvedValueOnce({ data: { message } });

        openApp('/login');
        const loginEmail = await screen.findByLabelText('Official Email');
        expect(screen.queryByText('Forgot password?')).not.toBeInTheDocument();
        await browser.type(loginEmail, email);
        await browser.click(screen.getByRole('button', { name: 'Change password' }));
        const dialog = within(screen.getByRole('dialog', { name: 'Change password' }));
        expect(dialog.getByLabelText('Official Email')).toHaveValue(email);
        const old = dialog.getByLabelText('Old Password', { exact: true });
        const next = dialog.getByLabelText('New Password', { exact: true });
        const confirm = dialog.getByLabelText('Confirm New Password', { exact: true });
        expect(old).toHaveAttribute('type', 'password');
        expect(next).toHaveAttribute('type', 'password');
        expect(confirm).toHaveAttribute('type', 'password');

        const save = dialog.getByRole('button', { name: 'Change password' });
        await browser.click(save);
        expect(dialog.getByText('Enter your old password.')).toBeVisible();
        await browser.type(old, 'Synthetic incorrect password');
        await browser.type(next, newPassword);
        await browser.type(confirm, 'Different password');
        await browser.click(save);
        expect(dialog.getByText('Passwords do not match.')).toBeVisible();
        expect(post).not.toHaveBeenCalled();

        await browser.clear(confirm);
        await browser.type(confirm, newPassword);
        await browser.click(save);
        expect(await dialog.findByRole('alert')).toHaveTextContent('Invalid email or password.');
        expect(old).toHaveValue('');
        expect(post).toHaveBeenNthCalledWith(1, '/auth/change-password-with-credentials', {
            email, oldPassword: 'Synthetic incorrect password', newPassword, confirmPassword: newPassword,
        }, { headers: { 'X-CSRF-Token': 'credential-change-csrf' } });

        await browser.type(old, oldPassword);
        await browser.type(next, newPassword);
        await browser.type(confirm, newPassword);
        await browser.click(save);
        expect(await screen.findByText(message)).toBeVisible();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(loginEmail).toHaveValue(email);
        expect(screen.getByLabelText('Password', { exact: true })).toHaveValue('');
        expect(post).toHaveBeenNthCalledWith(2, '/auth/change-password-with-credentials', {
            email, oldPassword, newPassword, confirmPassword: newPassword,
        }, { headers: { 'X-CSRF-Token': 'credential-change-csrf' } });
    });
});

describe('API password recovery', () => {
    it('scrubs the recovery fragment, validates both password fields, and signs in to the Admin Dashboard after reset', async () => {
        const browser = userEvent.setup();
        const admin = account('admin');
        const newPassword = 'Synthetic recovery passphrase';
        vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/me')
                return { data: { user: admin, passwordChangeRequired: false } };
            if (path === '/auth/csrf')
                return { data: { csrfToken: 'reset-csrf' } };
            if (path === '/dashboards/admin')
                return { data: { user: admin, role: 'admin', capabilities: ['dashboard.admin.view'] } };
            if (path === '/notifications') return emptyNotifications();
            throw new Error('Unexpected request');
        });
        const post = vi.spyOn(apiClient, 'post').mockImplementation(async (path) => {
            if (path === '/auth/reset-password')
                return { data: { message: 'Password reset.' } };
            if (path === '/auth/login')
                return { data: { user: admin, passwordChangeRequired: false } };
            throw new Error('Unexpected request');
        });
        render(<MemoryRouter initialEntries={['/reset-password#token=' + syntheticResetToken]}><App /><CurrentPath /></MemoryRouter>);
        expect(await screen.findByRole('heading', { name: 'Reset your password' })).toBeVisible();
        await waitFor(() => expect(screen.getByTestId('current-path')).toHaveTextContent(/^\/reset-password$/));
        const password = screen.getByLabelText('New password', { exact: true });
        const confirmation = screen.getByLabelText('Confirm password', { exact: true });
        const submit = screen.getByRole('button', { name: 'Reset password' });
        expect(password).toHaveAttribute('type', 'password');
        await browser.click(screen.getByRole('button', { name: 'Show new password' }));
        expect(password).toHaveAttribute('type', 'text');
        await browser.click(screen.getByRole('button', { name: 'Hide new password' }));
        expect(password).toHaveAttribute('type', 'password');
        await browser.click(screen.getByRole('button', { name: 'Show confirm password' }));
        expect(confirmation).toHaveAttribute('type', 'text');
        await browser.click(screen.getByRole('button', { name: 'Hide confirm password' }));
        await browser.type(password, 'short');
        await browser.click(submit);
        expect(screen.getAllByText('Use 15 to 256 characters.', { exact: true })).toHaveLength(1);
        expect(password).toHaveFocus();

        await browser.clear(password);
        await browser.type(password, newPassword);
        await browser.type(confirmation, 'different');
        await browser.click(submit);
        expect(screen.getByText('Passwords do not match.')).toBeVisible();
        expect(confirmation).toHaveFocus();
        expect(post).not.toHaveBeenCalled();

        await browser.clear(confirmation);
        await browser.type(confirmation, newPassword);
        await browser.click(submit);
        expect(await screen.findByRole('heading', { name: 'Password reset' })).toBeVisible();
        expect(screen.getByRole('status')).toHaveTextContent('Your password has been reset.');
        expect(post).toHaveBeenNthCalledWith(1, '/auth/reset-password', { token: syntheticResetToken, password: newPassword }, { headers: { 'X-CSRF-Token': 'reset-csrf' } });
        await browser.click(screen.getByRole('link', { name: 'Back to login' }));
        await browser.type(await screen.findByLabelText('Official Email'), admin.email);
        await browser.type(screen.getByLabelText('Password', { exact: true }), newPassword);
        await browser.click(screen.getByRole('button', { name: 'Login' }));
        expect(await screen.findByRole('heading', { name: 'IT Admin Dashboard' }, { timeout: 8_000 })).toBeVisible();
        expect(screen.getByTestId('current-path')).toHaveTextContent(/^\/dashboard\/admin$/);
    }, 12_000);

    it('explains an expired or invalid link and removes the form after rejection', async () => {
        const browser = userEvent.setup();
        vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/csrf')
                return { data: { csrfToken: 'expired-csrf' } };
            throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
        });
        vi.spyOn(apiClient, 'post').mockRejectedValue(new ApiError('Expired token', 400, 'INVALID_RESET_TOKEN'));
        openApp('/reset-password#token=' + syntheticResetToken);
        const password = 'Synthetic expired recovery test';
        await browser.type(screen.getByLabelText('New password', { exact: true }), password);
        await browser.type(screen.getByLabelText('Confirm password', { exact: true }), password);
        await browser.click(screen.getByRole('button', { name: 'Reset password' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('This password reset link is invalid or expired.');
        expect(screen.queryByLabelText('New password', { exact: true })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Back to login' })).toHaveAttribute('href', '/login');
    });

    it('rejects a malformed recovery link locally', async () => {
        vi.spyOn(apiClient, 'get').mockRejectedValue(new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED'));
        openApp('/reset-password#token=invalid');
        expect(await screen.findByRole('alert')).toHaveTextContent('This password reset link is invalid or expired.');
        expect(screen.queryByRole('button', { name: 'Reset password' })).not.toBeInTheDocument();
    });
});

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
        { role: 'it_manager', slug: 'it-manager', title: 'IT Manager Dashboard', capability: 'subscriptions.view', access: 'Dashboard summary' },
        { role: 'business_user', slug: 'business-user', title: 'Business User Dashboard', capability: 'dashboard.business_user.view', access: 'Open the Business User Dashboard' },
    ])('restores a $role session and only opens its dashboard', async ({ role, slug, title, capability, access }) => {
        const user = account(role);
        const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/me')
                return { data: { user, passwordChangeRequired: false } };
            if (path === '/dashboards/' + slug)
                return { data: {
                    user, role, capabilities: [capability], organizationScopeConfigured: false,
                    ...(role === 'it_manager' && { summary: {
                        subscriptions: { total: 48, draft: 48, active: 0 },
                        domains: { total: 31, draft: 31, active: 0 }, vendors: { total: 19 },
                    } }),
                } };
            if (path === '/notifications' && role === 'it_manager') return emptyNotifications();
            if (path === '/dashboards/it-manager/overview' && role === 'it_manager')
                return { data: staffDashboardFixture({ operational: { activeSubscriptions: 0 } }) };
            throw new Error('Unexpected request');
        });
        openApp('/dashboard/admin/administration/users');
        await screen.findByText(access);
        expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
        const scopeNotice = screen.queryByText('Organization access is not configured. Contact your IT administrator.');
        if (role === 'business_user')
            expect(scopeNotice).toBeVisible();
        else
            expect(scopeNotice).not.toBeInTheDocument();
        expect(screen.getByText(user.email)).toBeInTheDocument();
        const manager = role === 'it_manager';
        const nav = within(screen.getByRole('navigation', { name: manager ? 'IT Manager navigation' : 'Main navigation' }));
        expect(nav.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/dashboard/' + slug);
        if (manager) {
            expect(nav.getByRole('link', { name: 'All Subscriptions' })).toHaveAttribute('href', '/dashboard/it-manager/subscriptions');
            expect(nav.getByRole('link', { name: 'Domains' })).toHaveAttribute('href', '/dashboard/it-manager/subscriptions/domains');
            expect(nav.queryByRole('button', { name: 'Administration' })).not.toBeInTheDocument();
            expect(nav.queryByRole('button', { name: 'Organization Master' })).not.toBeInTheDocument();
            const summary = within(screen.getByRole('region', { name: 'Dashboard summary' }));
            expect((await summary.findByText('Total Active Subscriptions')).closest('dt').nextElementSibling).toHaveTextContent('0');
            expect(summary.getByText('Total Active Vendors').closest('dt').nextElementSibling).toHaveTextContent('19');
        } else {
            expect(nav.getAllByRole('link')).toHaveLength(1);
        }
        const calls = get.mock.calls.map(([path]) => path);
        expect(calls.slice(0, 2)).toEqual(['/auth/me', '/dashboards/' + slug]);
        expect(calls.slice(2).sort()).toEqual(role === 'it_manager' ? ['/dashboards/it-manager/overview', '/notifications'] : []);
    });
    it('opens the protected admin workspace after login and signs out through the API', async () => {
        const browser = userEvent.setup();
        const admin = account('admin');
        const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/me')
                throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
            if (path === '/auth/csrf')
                return { data: { csrfToken: 'admin-token' } };
            if (path === '/dashboards/admin')
                return { data: { user: admin, role: 'admin', capabilities: ['dashboard.admin.view', 'licenses.view'] } };
            if (path === '/dashboards/admin/overview')
                return { data: staffDashboardFixture({ financial: {
                    invoiceByCurrency: [{ currency: 'USD', amount: '80.00' }], missingPeriodCount: 1, excludedDemoCount: 2,
                } }) };
            if (path === '/notifications') return emptyNotifications();
            throw new Error('Unexpected request');
        });
        const post = vi.spyOn(apiClient, 'post').mockImplementation(async (path) => {
            if (path === '/auth/login')
                return { data: { user: admin, passwordChangeRequired: false } };
            if (path === '/auth/logout')
                return { data: { message: 'Signed out.' } };
            throw new Error('Unexpected request');
        });
        openApp('/login');
        await browser.type(await screen.findByLabelText('Official Email'), admin.email);
        await browser.type(screen.getByLabelText('Password', { exact: true }), 'a strong test password');
        await browser.click(screen.getByRole('button', { name: 'Login' }));
        const nav = await screen.findByRole('navigation', { name: 'Admin navigation' });
        expect(within(nav).getByRole('link', { name: 'Dashboard Overview' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('heading', { name: 'IT Admin Dashboard' })).toBeInTheDocument();
        const licensePanel = within(await screen.findByRole('region', { name: 'License utilization percentage' }));
        expect(licensePanel.getByText('Assigned utilization').nextElementSibling).toHaveTextContent('64.29%');
        expect(licensePanel.queryByText('Unallocated capacity')).not.toBeInTheDocument();
        expect(licensePanel.queryByText('Occupied seats')).not.toBeInTheDocument();
        expect(licensePanel.getByText('Pending reservations').nextElementSibling).toHaveTextContent('2');
        expect(screen.getByText('Unallocated License Percentage').closest('dt').nextElementSibling).toHaveTextContent('21.43%');
        expect(screen.queryByRole('region', { name: 'Subscription costs and expenditure' })).not.toBeInTheDocument();
        expect(screen.getByText('Total Monthly Recurring Cost').closest('dt').nextElementSibling).toHaveTextContent('INR 10,000.00');
        expect(screen.getByText('Total Annualized Cost').closest('dt').nextElementSibling).toHaveTextContent('INR 1,20,000.00');
        expect(screen.queryByText('Recorded invoice expenditure')).not.toBeInTheDocument();
        expect(screen.getByText('1 active subscription lacks a usable financial period')).toBeVisible();
        expect(screen.getByText('2 demo purchases excluded from cost totals')).toBeVisible();
        expect(screen.getByText('Total Purchased Seats').closest('dt').nextElementSibling).toHaveTextContent('14');
        expect(screen.getByText('Total Allocated Seats').closest('dt').nextElementSibling).toHaveTextContent('9');
        expect(screen.getByText('Total Available Seats').closest('dt').nextElementSibling).toHaveTextContent('3');
        const calls = get.mock.calls.map(([path]) => path);
        expect(calls.slice(0, 3)).toEqual(['/auth/me', '/auth/csrf', '/dashboards/admin']);
        expect(calls.slice(3).sort()).toEqual(['/dashboards/admin/overview', '/notifications']);
        await browser.click(screen.getByLabelText('Account menu'));
        expect(screen.getByText(admin.email)).toBeVisible();
        await browser.click(screen.getByRole('button', { name: 'Sign out' }));
        expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
        expect(post).toHaveBeenLastCalledWith('/auth/logout', {}, { headers: { 'X-CSRF-Token': 'admin-token' } });
    });
    it.each([
        ['admin', 'admin', 'IT Admin Dashboard'],
        ['it_manager', 'it-manager', 'IT Manager Dashboard'],
        ['business_user', 'business-user', 'Business User Dashboard'],
    ])('routes the %s employee-code preview to its dashboard and labels it', async (role, slug, title) => {
        const browser = userEvent.setup();
        const user = account(role);
        vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/me') throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
            if (path === '/auth/csrf') return { data: { csrfToken: 'preview-csrf' } };
            if (path === '/dashboards/' + slug) return { data: {
                user, role, capabilities: ['dashboard.' + role + '.view'], organizationScopeConfigured: false,
            } };
            throw new Error('Unexpected request');
        });
        const post = vi.spyOn(apiClient, 'post').mockResolvedValue({
            data: { user, passwordChangeRequired: false, developmentPreview: true },
        });
        render(<MemoryRouter initialEntries={['/login']}><App /><CurrentPath /></MemoryRouter>);
        await browser.type(await screen.findByLabelText('Official Email'), user.email);
        await browser.type(screen.getByLabelText('Password', { exact: true }), 'SYNTHETIC-PREVIEW-CODE');
        await browser.click(screen.getByRole('button', { name: 'Login' }));
        expect(await screen.findByRole('heading', { name: title })).toBeVisible();
        expect(screen.getByTestId('current-path')).toHaveTextContent('/dashboard/' + slug);
        expect(screen.getByText('Development Preview')).toBeVisible();
        expect(screen.getByText(/Read-only access/)).toBeVisible();
        expect(screen.queryByRole('region', { name: 'Subscription Expenses' })).not.toBeInTheDocument();
        if (role === 'business_user')
            expect(screen.getByText(/Organization access is not configured/)).toBeVisible();
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('lets preview Admins inspect organization records without offering writes', async () => {
        const admin = account('admin');
        const item = { id: 7, buhCode: null, buhName: 'Example Reference', headEmployee: null, headDivision: null, divisions: [], status: 'Active' };
        const assigned = {
            ...item, id: 8, buhName: 'Different Reference', headEmployee: { id: 20, fullName: 'Saved Head', employeeCode: 'SYNTHETIC-HEAD-CODE' },
            headDivision: { id: 3, divisionName: 'Preview Division' },
        };
        const separateBuh = { ...item, id: 9, buhCode: 'UNIT-REFERENCE' };
        const employee = { id: 20, fullName: 'Saved Head', employeeCode: null, buh: { id: 7 }, isActive: true };
        vi.spyOn(apiClient, 'get').mockImplementation(async (path, options) => {
            if (path === '/auth/me') return { data: { user: admin, passwordChangeRequired: false, developmentPreview: true } };
            if (path === '/dashboards/admin') return { data: { user: admin, role: 'admin', capabilities: ['dashboard.admin.view', 'employees.view'] } };
            const actions = { view: true, edit: false };
            if (path === '/org/buh') return { data: { items: [item, assigned, separateBuh], actions } };
            if (path === '/org/buh/7') return { data: { item, actions } };
            if (path === '/employees') return { data: employeeDirectoryFixture([employee], {}, options?.params) };
            if (['/org/divisions', '/org/departments'].includes(path)) return { data: { items: [] } };
            throw new Error('Unexpected request');
        });
        const browser = userEvent.setup();
        openApp('/dashboard/admin/organization/buh');
        expect(await screen.findByRole('button', { name: 'View BUH 7' }, lazyRouteWait)).toBeVisible();
        expect(screen.getByRole('button', { name: 'View UNIT-REFERENCE' })).toBeVisible();
        expect(screen.queryByRole('cell', { name: 'UNIT-REFERENCE', exact: true })).not.toBeInTheDocument();
        const search = screen.getByRole('searchbox', { name: 'Assigned BUH head' });
        await browser.type(search, 'synthetic-head-code');
        await browser.click(screen.getByRole('button', { name: 'Search' }));
        expect(screen.queryByRole('button', { name: 'View Head: Saved Head' })).not.toBeInTheDocument();
        await browser.clear(search);
        await browser.type(search, 'saved head');
        await browser.click(screen.getByRole('button', { name: 'Search' }));
        expect(screen.getByRole('button', { name: 'View Head: Saved Head' })).toBeVisible();
        expect(screen.queryByRole('button', { name: 'View BUH 7' })).not.toBeInTheDocument();
        const status = screen.getByRole('combobox', { name: 'Filter by status' });
        await browser.selectOptions(status, 'Inactive');
        expect(screen.queryByRole('button', { name: 'View Head: Saved Head' })).not.toBeInTheDocument();
        await browser.selectOptions(status, 'Active');
        expect(screen.getByRole('button', { name: 'View Head: Saved Head' })).toBeVisible();
        await browser.click(screen.getByRole('button', { name: 'Clear search and filters' }));
        const view = screen.getByRole('button', { name: 'View BUH 7' });
        const row = within(view.closest('tr'));
        expect(row.getAllByRole('cell').map(cell => cell.textContent)).toEqual([
            'Hidden in preview', '—', '—', 'Active', '',
        ]);
        expect(screen.getAllByRole('columnheader').map(heading => heading.textContent)).toEqual([
            'BUH Head Employee Code', 'Assigned BUH Head', 'Head’s Division', 'Status', 'Actions',
        ]);
        const assignedRow = within(screen.getByRole('button', { name: 'View Head: Saved Head' }).closest('tr'));
        expect(assignedRow.getByRole('cell', { name: 'Preview Division', exact: true })).toBeVisible();
        expect(assignedRow.queryByText('SYNTHETIC-HEAD-CODE')).not.toBeInTheDocument();
        expect(assignedRow.getByRole('cell', { name: 'Hidden in preview', exact: true })).toBeVisible();
        expect(screen.queryByText('Example Reference')).not.toBeInTheDocument();
        expect(screen.queryByText(/Reference employee names are shown/)).not.toBeInTheDocument();
        expect(screen.getByText('Development Preview')).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Add BUH' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Edit BUH 7' })).not.toBeInTheDocument();
        await browser.click(view);
        const detail = within(await screen.findByRole('dialog', { name: 'BUH details' }));
        expect(await detail.findByText('Example Reference')).toBeVisible();
        expect(detail.getByText('Hidden in preview')).toBeVisible();
        expect(detail.queryByText('BUH Head Employee Code', { selector: 'dt' })).not.toBeInTheDocument();
        expect(detail.getByText('Assigned BUH Head', { selector: 'dt' }).nextElementSibling).toHaveTextContent('—');
        expect(detail.getByText('Head’s Division', { selector: 'dt' }).nextElementSibling).toHaveTextContent('—');
        expect(detail.queryByRole('button', { name: /assign division/i })).not.toBeInTheDocument();

        await browser.click(detail.getByRole('link', { name: 'View all employees' }));
        const employeeRow = await screen.findByRole('row', { name: /Saved Head/ });
        expect(within(employeeRow).getByText('Hidden in preview', { selector: '.employee-identity__code' })).toBeVisible();
        expect(screen.queryByText('SYNTHETIC-EMPLOYEE')).not.toBeInTheDocument();
        expect(screen.getByText(/Viewing codes requires a permanent IT Admin sign-in/)).toBeVisible();
        const employeeSearch = screen.getByRole('searchbox', { name: 'Employee name', exact: true });
        await browser.type(employeeSearch, 'SYNTHETIC-EMPLOYEE');
        await browser.click(screen.getByRole('button', { name: 'Search' }));
        expect(screen.queryByRole('row', { name: /Saved Head/ })).not.toBeInTheDocument();
        await browser.clear(employeeSearch);
        await browser.type(employeeSearch, 'saved head');
        await browser.click(screen.getByRole('button', { name: 'Search' }));
        expect(await screen.findByRole('row', { name: /Saved Head/ })).toBeVisible();
    });

    it('labels missing organization codes for a normally authenticated Admin who cannot edit', async () => {
        const admin = account('admin');
        const item = { id: 7, buhCode: null, headEmployee: null, headDivision: null, divisions: [], status: 'Active' };
        const employee = { id: 20, fullName: 'Sample Employee', employeeCode: null, buh: { id: 7 }, isActive: false };
        const actions = { view: true, edit: false };
        vi.spyOn(apiClient, 'get').mockImplementation(async (path, options) => {
            if (path === '/auth/me') return { data: { user: admin, passwordChangeRequired: false, developmentPreview: false } };
            if (path === '/dashboards/admin') return { data: { user: admin, role: 'admin', capabilities: ['dashboard.admin.view', 'employees.view'] } };
            if (path === '/org/buh') return { data: { items: [item], actions } };
            if (path === '/org/buh/7') return { data: { item, actions } };
            if (path === '/employees') return { data: employeeDirectoryFixture([employee], {}, options?.params) };
            if (['/org/divisions', '/org/departments'].includes(path)) return { data: { items: [] } };
            throw new Error('Unexpected request');
        });
        const browser = userEvent.setup();
        openApp('/dashboard/admin/organization/buh');
        const view = await screen.findByRole('button', { name: 'View BUH 7' }, lazyRouteWait);
        expect(within(view.closest('tr')).getAllByRole('cell')[0]).toHaveTextContent(/^—$/);
        expect(screen.getByRole('searchbox', { name: 'BUH code, head name or employee code' })).toBeVisible();
        await browser.click(screen.getByRole('button', { name: 'View BUH 7' }));
        const detail = within(await screen.findByRole('dialog', { name: 'BUH details' }));
        expect(await detail.findByText('Code unavailable')).toBeVisible();
        await browser.click(detail.getByRole('link', { name: 'View all employees' }));
        const employeeRow = within(await screen.findByRole('row', { name: /Sample Employee/ }));
        expect(employeeRow.getByText('Not available', { selector: '.employee-identity__code' })).toBeVisible();
        expect(employeeRow.getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
        expect(screen.getByRole('searchbox', { name: 'Employee name, ID or email' })).toBeVisible();
    });

    it('opens an authorized admin subpage directly', async () => {
        const admin = account('admin');
        vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/me')
                return { data: { user: admin, passwordChangeRequired: false } };
            if (path === '/dashboards/admin')
                return { data: { user: admin, role: 'admin', capabilities: ['dashboard.admin.view', 'employees.view'] } };
            if (path === '/employees') return { data: employeeDirectoryFixture([]) };
            if (['/org/buh', '/org/divisions', '/org/departments'].includes(path))
                return { data: { items: [] } };
            throw new Error('Unexpected request');
        });
        openApp('/dashboard/admin/organization/employees');
        expect(await screen.findByRole('heading', { name: 'Employees', level: 1 }, lazyRouteWait)).toBeInTheDocument();
        expect(await screen.findByRole('columnheader', { name: 'Employee', exact: true }, lazyRouteWait)).toBeInTheDocument();
        expect(await screen.findByText('No employees found.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Employees' })).toHaveAttribute('aria-current', 'page');
    });
    it('uses CSRF for login and password change and returns to login after rotation', async () => {
        const user = userEvent.setup();
        const employee = account('it_manager');
        let csrfRequests = 0;
        const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/me')
                throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
            if (path === '/auth/csrf')
                return { data: { csrfToken: 'token-' + ++csrfRequests } };
            throw new Error('Unexpected request');
        });
        const post = vi.spyOn(apiClient, 'post').mockImplementation(async (path) => {
            if (path === '/auth/login')
                return { data: { user: employee, passwordChangeRequired: true } };
            if (path === '/auth/change-password')
                return { data: { message: 'Password changed.' } };
            throw new Error('Unexpected request');
        });
        openApp('/dashboard/it-manager');
        await user.type(await screen.findByLabelText('Official Email'), employee.email);
        await user.type(screen.getByLabelText('Password', { exact: true }), 'temporary password');
        await user.click(screen.getByRole('button', { name: 'Login' }));
        await screen.findByRole('heading', { name: 'Change your password' });
        expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
        expect(post).toHaveBeenNthCalledWith(1, '/auth/login', { email: employee.email, password: 'temporary password' }, { headers: { 'X-CSRF-Token': 'token-1' } });
        const newPassword = 'the replacement password';
        await user.type(screen.getByLabelText('New password', { exact: true }), newPassword);
        await user.type(screen.getByLabelText('Password confirmation', { exact: true }), newPassword);
        await user.click(screen.getByRole('button', { name: 'Change password' }));
        expect(await screen.findByText('Password changed. Sign in with your new password.')).toBeInTheDocument();
        expect(post).toHaveBeenNthCalledWith(2, '/auth/change-password', { newPassword }, { headers: { 'X-CSRF-Token': 'token-2' } });
        expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me', '/auth/csrf', '/auth/csrf']);
        expect(apiClient.defaults.withCredentials).toBe(true);
    });
    it('restores a password-change-only session without loading any dashboard', async () => {
        const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/me')
                return { data: { user: account('admin'), passwordChangeRequired: true } };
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
            if (path === '/auth/me')
                return { data: { user: employee, passwordChangeRequired: false } };
            if (path === '/dashboards/business-user')
                return { data: { user: employee, role: employee.role, capabilities: [] } };
            if (path === '/auth/csrf')
                return { data: { csrfToken: 'signout-token' } };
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
            if (path === '/auth/me')
                return { data: { user: account('admin'), passwordChangeRequired: false } };
            if (path === '/dashboards/admin')
                throw new ApiError('Sign in is required.', 401, 'UNAUTHENTICATED');
            throw new Error('Unexpected request');
        });
        openApp('/dashboard/admin');
        expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
        expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me', '/dashboards/admin']);
        expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    });
    it('keeps protected navigation hidden when dashboard permission is denied', async () => {
        vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
            if (path === '/auth/me')
                return { data: { user: account('admin'), passwordChangeRequired: false } };
            if (path === '/dashboards/admin')
                throw new ApiError('This operation is not permitted.', 403, 'FORBIDDEN');
            throw new Error('Unexpected request');
        });
        openApp('/dashboard/admin');
        expect(await screen.findByRole('alert')).toHaveTextContent('This operation is not permitted.');
        expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    });
});

it.each([
    ['it_manager', 'it-manager', 'IT Manager Dashboard', 'dashboard.it_manager.view'],
    ['business_user', 'business-user', 'Business User Dashboard', 'dashboard.business_user.view'],
])('routes normal %s sign-in to its dashboard', async (role, slug, title, capability) => {
    const browser = userEvent.setup();
    const user = account(role);
    const password = 'A synthetic permanent passphrase';
    vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/auth/me') throw new ApiError('Sign in required.', 401);
        if (path === '/auth/csrf') return { data: { csrfToken: 'login-csrf' } };
        if (path === '/dashboards/' + slug) {
            return { data: { user, role, capabilities: [capability], organizationScopeConfigured: false } };
        }
        throw new Error('Unexpected request: ' + path);
    });
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { user, passwordChangeRequired: false } });
    render(<MemoryRouter initialEntries={['/login']}><App /><CurrentPath /></MemoryRouter>);
    await browser.type(await screen.findByLabelText('Official Email'), user.email);
    expect(screen.queryByRole('checkbox', { name: 'Set my permanent password' })).not.toBeInTheDocument();
    await browser.type(screen.getByLabelText('Password', { exact: true }), password);
    await browser.click(screen.getByRole('button', { name: 'Login', exact: true }));
    expect(await screen.findByRole('heading', { name: title })).toBeVisible();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/dashboard/' + slug);
    expect(screen.queryByText('Development Preview')).not.toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/auth/login', { email: user.email, password }, { headers: { 'X-CSRF-Token': 'login-csrf' } });
});

it('explains protected codes for a permanent Admin while development passwords remain enabled', async () => {
    const admin = account('admin');
    const buh = { id: 1, buhCode: null, buhName: 'Synthetic Unit', headEmployee: { id: 1, fullName: 'Synthetic Head' }, headDivision: { id: 1, divisionName: 'Synthetic Division' }, divisions: [], status: 'Active' };
    const employee = { id: 1, employeeCode: null, fullName: 'Synthetic Head', buh, division: { id: 1, divisionName: 'Synthetic Division' }, department: { id: 1, departmentName: 'Synthetic Department' }, isActive: true };
    vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/auth/me') return { data: { user: admin, passwordChangeRequired: false, employeeCodesHidden: true } };
        if (path === '/dashboards/admin') return { data: { user: admin, role: 'admin', capabilities: ['dashboard.admin.view', 'employees.view'] } };
        if (path === '/org/buh') return { data: { items: [buh], actions: { view: true, edit: false } } };
        if (path === '/org/buh/1') return { data: { item: buh, actions: { view: true, edit: false } } };
        if (path === '/employees') return { data: employeeDirectoryFixture([employee]) };
        if (['/org/divisions', '/org/departments'].includes(path)) return { data: { items: [] } };
        throw new Error('Unexpected request: ' + path);
    });
    const browser = userEvent.setup();
    openApp('/dashboard/admin/organization/buh');
    expect(await screen.findByRole('cell', { name: 'Hidden while development passwords are enabled' })).toBeVisible();
    expect(screen.getByText(/Confirm your permanent Admin login/)).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Assigned BUH head' })).toBeVisible();
    await browser.click(screen.getByRole('button', { name: 'View Head: Synthetic Head' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'BUH details' }));
    expect(await dialog.findByText('Hidden while development passwords are enabled')).toBeVisible();
    await browser.click(dialog.getByRole('link', { name: 'View all employees' }));
    expect(await screen.findByText('Hidden while development passwords are enabled', { selector: '.employee-identity__code' })).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Employee name', exact: true })).toBeVisible();
    expect(screen.queryByText('Development Preview')).not.toBeInTheDocument();
});
