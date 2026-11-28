import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { ApiError, apiClient } from '../src/api/client.js';

vi.mock('../src/services/auth.service', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

const user = { id: '15', email: 'head@example.test', displayName: 'Fixture Account', role: 'business_user' };
const dashboardPath = '/dashboards/business-user';
const scope = {
    headName: 'Fixture BUH Head',
    buh: { id: '28', name: 'Fixture Business Unit' },
    divisions: [{ id: '31', name: 'Design' }, { id: '32', name: 'Projects' }],
    departments: [
        { id: '41', name: 'Architecture', divisionId: '31' },
        { id: '42', name: 'Planning', divisionId: '32' },
    ],
};
const unavailableReport = {
    reporting: { currency: null, financialYearStartMonth: null },
    expenditure: { status: 'unavailable' },
    activeSubscriptions: { status: 'unavailable' },
};

function openDashboard({ configured = true, getReport = () => unavailableReport, getScope = () => scope } = {}) {
    const reports = [];
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/auth/me') return { data: { user, passwordChangeRequired: false } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'fixture-csrf' } };
        if (path === dashboardPath)
            return { data: { user, capabilities: ['dashboard.business_user.view'], organizationScopeConfigured: configured } };
        if (path === dashboardPath + '/scope') return { data: getScope() };
        const url = new URL(path, 'https://fixture.test');
        if (url.pathname === dashboardPath + '/report') {
            const filters = Object.fromEntries(url.searchParams);
            reports.push(filters);
            return { data: getReport(filters) };
        }
        throw new Error('Unexpected API request ' + path);
    });
    render(<MemoryRouter initialEntries={['/dashboard/business-user']}><App /></MemoryRouter>);
    return { reports, get };
}

it('applies and resets only server-provided scope choices', async () => {
    const browser = userEvent.setup();
    const { reports } = openDashboard();
    await screen.findByText('No verified expenditure data available.');
    const banner = screen.getByRole('region', { name: 'Authorized organization scope' });
    ['Fixture BUH Head', 'Fixture Business Unit', 'Design', 'Projects'].forEach(
        label => expect(within(banner).getByText(label)).toBeVisible());
    const division = screen.getByLabelText('Division', { exact: true });
    const department = screen.getByLabelText('Department', { exact: true });
    const month = screen.getByLabelText('Month', { exact: true });
    const apply = screen.getByRole('button', { name: 'Apply', exact: true });
    const reset = screen.getByRole('button', { name: 'Reset', exact: true });
    expect(screen.getByLabelText('Financial Year')).toBeDisabled();
    expect(apply).toBeDisabled();
    expect(reset).toBeDisabled();
    expect(within(department).getByRole('option', { name: 'Architecture' })).toBeInTheDocument();

    await browser.selectOptions(division, '31');
    expect(within(department).queryByRole('option', { name: 'Planning' })).not.toBeInTheDocument();
    await browser.selectOptions(department, '41');
    await browser.selectOptions(month, '11');
    expect(reports).toEqual([{}]);
    await browser.click(apply);
    await waitFor(() => expect(reports.at(-1)).toEqual({ divisionId: '31', departmentId: '41', month: '11' }));
    expect(apply).toBeDisabled();

    await browser.selectOptions(division, '32');
    expect(department).toHaveValue('');
    expect(reports).toHaveLength(2);
    await browser.click(apply);
    await waitFor(() => expect(reports.at(-1)).toEqual({ divisionId: '32', month: '11' }));

    await browser.click(reset);
    await waitFor(() => expect(reports.at(-1)).toEqual({}));
    expect(division).toHaveValue('');
    expect(department).toHaveValue('');
    expect(month).toHaveValue('');
    expect(apply).toBeDisabled();
    expect(reset).toBeDisabled();

    await browser.selectOptions(month, '1');
    await browser.click(reset);
    expect(month).toHaveValue('');
    expect(reports).toHaveLength(4);
});

it('shows every expenditure section and keeps unavailable values distinct from verified zero', async () => {
    const browser = userEvent.setup();
    openDashboard({ getReport: filters => !filters.month ? unavailableReport
        : { ...unavailableReport, activeSubscriptions: { status: 'available', count: 0 } } });
    await screen.findByText('No verified expenditure data available.');
    for (const name of [
        'Current Month Expenditure', 'Previous Month Expenditure', 'Year-to-Date Expenditure',
        'Monthly Expenditure Trend', 'Division-wise Expenditure', 'Department-wise Expenditure',
        'Subscription Category-wise Expenditure', 'Active Subscriptions',
    ]) {
        const heading = screen.getByRole('heading', { name });
        expect(within(heading.parentElement).getByText('Unavailable')).toBeVisible();
    }
    expect(screen.queryByText('0', { exact: true })).not.toBeInTheDocument();

    await browser.selectOptions(screen.getByLabelText('Month', { exact: true }), '1');
    expect(screen.queryByText('0', { exact: true })).not.toBeInTheDocument();
    await browser.click(screen.getByRole('button', { name: 'Apply', exact: true }));
    expect(await screen.findByText('0', { exact: true })).toBeVisible();
    expect(screen.getByText('No verified expenditure data available.')).toBeVisible();
});

it('shows a fixed department filter and no division chart for a department-only grant', async () => {
    const { reports } = openDashboard({ getScope: () => ({
        grants: [{ level: 'department', id: '41', name: 'Architecture' }],
        divisions: [], departments: [scope.departments[0]],
    }) });
    const banner = await screen.findByRole('region', { name: 'Authorized organization scope' });
    expect(within(banner).getByText('Department grants')).toBeVisible();
    expect(screen.getByLabelText('Department', { exact: true })).toBeDisabled();
    expect(screen.queryByLabelText('Division', { exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Architecture' })).toBeInTheDocument();
    await screen.findByRole('heading', { name: 'Department-wise Expenditure' });
    expect(screen.queryByRole('heading', { name: 'Division-wise Expenditure' })).not.toBeInTheDocument();
    expect(reports).toEqual([{}]);
});

it('offers the combined, server-provided options for mixed grants', async () => {
    const { reports } = openDashboard({ getScope: () => ({
        grants: [
            { level: 'division', id: '31', name: 'Design' },
            { level: 'department', id: '42', name: 'Planning' },
        ],
        divisions: [scope.divisions[0]], departments: scope.departments,
    }) });
    const browser = userEvent.setup();
    const division = await screen.findByLabelText('Division', { exact: true });
    const department = screen.getByLabelText('Department', { exact: true });
    expect(within(division).queryByRole('option', { name: 'Projects' })).not.toBeInTheDocument();
    expect(within(department).getByRole('option', { name: 'Planning' })).toBeInTheDocument();
    await browser.selectOptions(division, '31');
    expect(within(department).queryByRole('option', { name: 'Planning' })).not.toBeInTheDocument();
    await browser.click(screen.getByRole('button', { name: 'Apply', exact: true }));
    await waitFor(() => expect(reports.at(-1)).toEqual({ divisionId: '31' }));
});

it('keeps the dashboard shell when the account has no organization scope', async () => {
    const { get } = openDashboard({ configured: false });
    expect(await screen.findByText('Organization access is not configured. Contact your IT administrator.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Authorized organization scope' })).not.toBeInTheDocument();
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/auth/me', dashboardPath]);
});

it.each([
    [403, 'FORBIDDEN', 'Organization access was denied. Contact your IT administrator.'],
    [503, 'ORGANIZATION_ACCESS_UNAVAILABLE', 'Organization access could not be verified.'],
])('clears scoped content when report access returns %s', async (status, code, message) => {
    const browser = userEvent.setup();
    openDashboard({ getReport: filters => {
        if (filters.month) throw new ApiError('Fixture error', status, code);
        return unavailableReport;
    } });
    await screen.findByText('No verified expenditure data available.');
    await browser.selectOptions(screen.getByLabelText('Month', { exact: true }), '1');
    await browser.click(screen.getByRole('button', { name: 'Apply', exact: true }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('region', { name: 'Authorized organization scope' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Report filters' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Active Subscriptions' })).not.toBeInTheDocument();
});

it('removes scoped content on sign-out', async () => {
    const browser = userEvent.setup();
    openDashboard();
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { message: 'Signed out.' } });
    await screen.findByText('Fixture Business Unit');
    await browser.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
    expect(screen.queryByText('Fixture Business Unit')).not.toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/auth/logout', {}, { headers: { 'X-CSRF-Token': 'fixture-csrf' } });
});
