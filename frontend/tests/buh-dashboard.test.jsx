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
    // The compact scope bar shows the BUH name; the full grant list opens on demand.
    const banner = screen.getByRole('region', { name: 'Authorized organization scope' });
    expect(within(banner).getByText('Fixture Business Unit', { selector: 'strong' })).toBeVisible();
    await browser.click(within(banner).getByText('Full scope details'));
    const details = within(banner).getByText('Full scope details').closest('details');
    ['Fixture BUH Head', 'Fixture Business Unit', 'Design', 'Projects'].forEach(
        label => expect(within(details).getByText(label)).toBeVisible());
    const division = screen.getByLabelText('Division', { exact: true });
    const department = screen.getByLabelText('Department', { exact: true });
    const month = screen.getByLabelText('Month', { exact: true });
    const apply = screen.getByRole('button', { name: 'Apply', exact: true });
    const reset = screen.getByRole('button', { name: 'Reset', exact: true });
    expect(screen.queryByLabelText('Financial Year')).not.toBeInTheDocument();
    expect(within(month).getByRole('option', { name: 'Latest posted month' })).toBeInTheDocument();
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
        'Current Month Expenditure', 'Previous Month Expenditure', 'Year-to-Date Expenditure', 'Monthly Cost Change',
        'Active Subscriptions',
    ]) {
        const heading = screen.getByRole('heading', { name });
        expect(within(heading.parentElement).getByText('Unavailable')).toBeVisible();
    }
    // One unavailable line replaces the charts and the comparison table instead of repeating it in each.
    expect(screen.getByText('Unavailable until verified expenditure data can be loaded.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Monthly Expenditure Trend' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Current vs Previous Month by Category' })).not.toBeInTheDocument();
    expect(screen.queryByText('0', { exact: true })).not.toBeInTheDocument();

    await browser.selectOptions(screen.getByLabelText('Month', { exact: true }), '1');
    expect(screen.queryByText('0', { exact: true })).not.toBeInTheDocument();
    await browser.click(screen.getByRole('button', { name: 'Apply', exact: true }));
    expect(await screen.findByText('0', { exact: true })).toBeVisible();
    expect(screen.getByText('No verified expenditure data available.')).toBeVisible();
});

it('shows a fixed department filter and no division chart for a department-only grant', async () => {
    const { reports } = openDashboard({ getReport: () => readyReport, getScope: () => ({
        grants: [{ level: 'department', id: '41', name: 'Architecture' }],
        divisions: [], departments: [scope.departments[0]],
    }) });
    const banner = await screen.findByRole('region', { name: 'Authorized organization scope' });
    expect(within(banner).getByText('Department', { selector: '.buh-scope-name span' })).toBeVisible();
    expect(within(banner).getByText('Architecture', { selector: 'strong' })).toBeVisible();
    expect(within(banner).getByText('Department grants')).toBeInTheDocument();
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
    await screen.findByText('Fixture Business Unit', { selector: 'strong' });
    await browser.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
    expect(screen.queryByText('Fixture Business Unit')).not.toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/auth/logout', {}, { headers: { 'X-CSRF-Token': 'fixture-csrf' } });
});

it('explains missing posted expenditure once, without estimates, Draft cards or repeated chart messages', async () => {
    openDashboard({ getReport: () => ({
        reporting: { currency: null, financialYearStartMonth: null, basis: 'calendar' },
        expenditure: { status: 'empty', periods: { currentMonth: '2026-12', previousMonth: '2026-11', yearStart: '2026-01' },
            currentMonth: [], previousMonth: [], yearToDate: [], monthChange: [], monthly: [], divisions: [], departments: [],
            categories: [], vendors: [], subscriptions: [], categoryComparison: [], postedActiveSubscriptions: { count: 0, month: '2026-12' } },
        activeSubscriptions: { status: 'empty', items: [], draftCount: 3 },
    }) });
    const notice = await screen.findByText('No approved expenditure posted');
    const state = notice.closest('.buh-empty-state');
    expect(state).toHaveTextContent('Finance-approved accounting policy and posted cost allocations');
    expect(state).toHaveTextContent('Unverified source prices are excluded.');
    const card = name => screen.getByRole('heading', { name, exact: true }).closest('.buh-metric');
    for (const name of ['Current Month Expenditure', 'Previous Month Expenditure', 'Year-to-Date Expenditure'])
        expect(card(name)).toHaveTextContent('Not posted');
    expect(card('Monthly Cost Change')).toHaveTextContent('No comparable posted months');
    expect(within(card('Active Subscriptions')).getByText('0', { exact: true })).toBeVisible();
    expect(screen.queryByText(/INR|USD|0\.00/u)).not.toBeInTheDocument();
    for (const removed of ['Draft Subscriptions', 'Active Subscriptions With Posted Cost', 'Monthly Expenditure Trend',
        'Subscription-wise Expenditure', 'Current vs Previous Month by Category', 'Active subscriptions in scope'])
        expect(screen.queryByRole('heading', { name: removed })).not.toBeInTheDocument();
    expect(screen.getAllByText(/appear once\s+approved expenditure is posted/u)).toHaveLength(1);
    expect(screen.queryByText('No approved expenditure for this selection.')).not.toBeInTheDocument();
});

const readyReport = {
    reporting: { currency: null, financialYearStartMonth: null, basis: 'calendar' },
    expenditure: {
        status: 'ready', periods: { currentMonth: '2026-11', previousMonth: '2026-10', yearStart: '2026-01' },
        currentMonth: [{ currency: 'INR', amount: '1200.00' }, { currency: 'USD', amount: '50.00' }],
        previousMonth: [{ currency: 'INR', amount: '1000.00' }], yearToDate: [{ currency: 'INR', amount: '2200.00' }, { currency: 'USD', amount: '50.00' }],
        monthChange: [{ currency: 'INR', amount: '200.00', percentage: '20.00' }],
        monthly: [{ month: '2026-10', currency: 'INR', amount: '1000.00' }, { month: '2026-11', currency: 'INR', amount: '1200.00' },
            { month: '2026-11', currency: 'USD', amount: '50.00' }],
        buhs: [], departments: [{ id: '41', name: 'Architecture', currency: 'INR', amount: '1200.00' }],
        divisions: [{ id: '31', name: 'Design', currency: 'INR', amount: '1200.00' }],
        categories: [{ id: '15', name: 'Engineering software', currency: 'INR', amount: '1200.00' }],
        vendors: [{ id: '91', name: 'Fixture Publisher', currency: 'USD', amount: '50.00' }],
        subscriptions: [{ id: '20', name: 'Fixture subscription', currency: 'INR', amount: '1200.00' }],
        categoryComparison: [{ id: '15', name: 'Engineering software', currency: 'INR', currentAmount: '1200.00',
            previousAmount: '1000.00', varianceAmount: '200.00', variancePercentage: '20.00' },
        { id: '15', name: 'Engineering software', currency: 'USD', currentAmount: '50.00',
            previousAmount: null, varianceAmount: null, variancePercentage: null }],
        postedActiveSubscriptions: { count: 1, month: '2026-11' },
    },
    activeSubscriptions: { status: 'ready', count: 1, draftCount: 4, items: [{ id: '21', subscriptionName: 'Fixture subscription',
        productName: 'Fixture product', vendorName: 'Fixture Publisher', categoryName: 'Engineering software',
        divisionName: 'Design', departmentName: 'Architecture' }] },
};

it('renders the PRD KPIs, five charts and the category comparison from posted amounts, per currency', async () => {
    openDashboard({ getReport: () => readyReport });
    const card = name => screen.getByRole('heading', { name, exact: true }).closest('.buh-metric');
    expect(await screen.findByRole('heading', { name: 'Current Month Expenditure' })).toBeVisible();
    expect(card('Current Month Expenditure')).toHaveTextContent('2026-11');
    expect(within(card('Current Month Expenditure')).getByText(/INR\s?1,200\.00/u)).toBeVisible();
    expect(within(card('Current Month Expenditure')).getByText(/USD\s?50\.00/u)).toBeVisible();
    expect(card('Previous Month Expenditure')).toHaveTextContent('2026-10');
    expect(card('Year-to-Date Expenditure')).toHaveTextContent('2026-01 to 2026-11');
    expect(card('Monthly Cost Change')).toHaveTextContent('20.00%');
    expect(within(card('Active Subscriptions')).getByText('1', { exact: true })).toBeVisible();
    for (const [chart, label] of [['Monthly Expenditure Trend', '2026-10'], ['Division-wise Expenditure', 'Design'],
        ['Department-wise Expenditure', 'Architecture'], ['Subscription Category-wise Expenditure', 'Engineering software'],
        ['Vendor-wise Expenditure', 'Fixture Publisher']])
        expect(within(screen.getByRole('group', { name: chart + ' chart' })).getByText(label)).toBeInTheDocument();
    // Currencies are never summed: the monthly trend keeps an INR and a USD series.
    const monthly = screen.getByRole('group', { name: 'Monthly Expenditure Trend chart' });
    expect(within(monthly).getByRole('heading', { name: 'INR' })).toBeInTheDocument();
    expect(within(monthly).getByRole('heading', { name: 'USD' })).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Current vs Previous Month by Category' });
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent))
        .toEqual(['Category', 'Currency', 'Current Month Cost', 'Previous Month Cost', 'Variance']);
    const categoryCells = currency => within(within(table).getByRole('row', { name: new RegExp('Engineering software ' + currency) }))
        .getAllByRole('cell').map(cell => cell.textContent);
    expect(categoryCells('INR')).toEqual(['Engineering software', 'INR', '1,200.00', '1,000.00', '200.00']);
    expect(categoryCells('USD')).toEqual(['Engineering software', 'USD', '50.00', 'Not available', 'Not available']);
    expect(screen.queryByRole('heading', { name: 'Subscription-wise Expenditure' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Draft Subscriptions' })).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Active subscriptions in scope' })).toHaveTextContent('Fixture subscription');
    expect(screen.queryByRole('button', { name: /add|edit|approve|reject|delete|create|post/iu })).not.toBeInTheDocument();
});

it('shows a division-head scope with only its division and departments', async () => {
    const { reports } = openDashboard({ getReport: () => readyReport, getScope: () => ({
        grants: [{ level: 'division', id: '31', name: 'Design' }],
        divisions: [scope.divisions[0]], departments: [scope.departments[0]],
    }) });
    const division = await screen.findByLabelText('Division', { exact: true });
    expect(within(division).getByRole('option', { name: 'Design' })).toBeInTheDocument();
    expect(within(division).queryByRole('option', { name: 'Projects' })).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('Department', { exact: true })).queryByRole('option', { name: 'Planning' }))
        .not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Division-wise Expenditure' })).toBeVisible();
    expect(reports).toEqual([{}]);
});

const emptyOfficial = {
    status: 'empty', periods: { currentMonth: '2026-12', previousMonth: '2026-11', yearStart: '2026-01' },
    currentMonth: [], previousMonth: [], yearToDate: [], monthChange: [], monthly: [], buhs: [], divisions: [], departments: [],
    categories: [], vendors: [], subscriptions: [], categoryComparison: [], postedActiveSubscriptions: { count: 0, month: '2026-12' },
};

const illustrative = {
    ...emptyOfficial, status: 'ready', source: 'sample', label: 'SAMPLE',
    notice: 'Fictional sample figures — not approved, invoiced or actual company expenditure, and excluded from official totals.',
    periods: { currentMonth: '2026-11', previousMonth: '2026-10', yearStart: '2026-01' },
    currentMonth: [{ currency: 'INR', amount: '39033.33' }], yearToDate: [{ currency: 'INR', amount: '39033.33' }],
    monthly: [{ currency: 'INR', month: '2026-11', amount: '39033.33' }],
    departments: [{ id: 8, name: 'Fixture Department', currency: 'INR', amount: '39033.33' }],
    vendors: [{ id: 7, name: 'Fixture Vendor', currency: 'INR', amount: '39033.33' }],
    categories: [{ id: 2, name: 'Fixture Category', currency: 'INR', amount: '39033.33' }],
    subscriptions: [{ id: 40, name: 'Fixture Subscription', currency: 'INR', amount: '39033.33' }],
};
const reportWith = (expenditure, demoExpenditure) => () => ({
    reporting: { currency: null, financialYearStartMonth: null, basis: 'calendar' },
    expenditure, activeSubscriptions: { status: 'empty', items: [] }, ...(demoExpenditure && { demoExpenditure }),
});

it('shows illustrative figures in the existing cards with one notice and their actual period', async () => {
    openDashboard({ getReport: reportWith(emptyOfficial, illustrative) });
    const note = await screen.findByRole('note');
    expect(note).toHaveTextContent('Illustrative data — not officially posted. Figures for November 2026.');
    expect(screen.queryByRole('combobox', { name: 'Data' })).not.toBeInTheDocument();
    expect(screen.queryByText('No approved expenditure posted')).not.toBeInTheDocument();
    expect(screen.queryByText(/sample|demo/iu)).not.toBeInTheDocument();
    // November amounts are labelled with their own month, never as the current (December) month.
    const month = screen.getByRole('heading', { name: 'Month Expenditure' }).closest('.buh-metric');
    expect(month).toHaveTextContent('2026-11');
    expect(month).toHaveTextContent('39,033.33');
    expect(screen.queryByRole('heading', { name: 'Current Month Expenditure' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Year-to-Date Expenditure' }).closest('.buh-metric')).toHaveTextContent('39,033.33');
    expect(screen.getByRole('heading', { name: 'Active Subscriptions' }).closest('.buh-metric')).toHaveTextContent('1');
    expect(screen.getByRole('heading', { name: 'Department-wise Expenditure' })).toBeVisible();
});

it('shows genuine official postings instead of illustrative figures, never both', async () => {
    const official = { ...emptyOfficial, status: 'ready', currentMonth: [{ currency: 'USD', amount: '120.00' }],
        yearToDate: [{ currency: 'USD', amount: '120.00' }], monthly: [{ currency: 'USD', month: '2026-12', amount: '120.00' }] };
    openDashboard({ getReport: reportWith(official, illustrative) });
    const card = (await screen.findByRole('heading', { name: 'Current Month Expenditure' })).closest('.buh-metric');
    expect(card).toHaveTextContent('120.00');
    expect(screen.queryByText(/39,033/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/Illustrative data/u)).not.toBeInTheDocument();
});

it('keeps the official empty state when no illustrative figures exist for the selection', async () => {
    openDashboard({ getReport: reportWith(emptyOfficial) });
    expect(await screen.findByText('No approved expenditure posted')).toBeVisible();
    expect(screen.queryByText(/Illustrative data/u)).not.toBeInTheDocument();
});

it('rejects a demonstration payload that is not labelled as demo data', async () => {
    openDashboard({ getReport: () => ({
        reporting: { currency: null, financialYearStartMonth: null, basis: 'calendar' },
        expenditure: emptyOfficial, activeSubscriptions: { status: 'empty', items: [] },
        demoExpenditure: { ...emptyOfficial, status: 'ready' },
    }) });
    expect(await screen.findByText('The report could not be loaded.')).toBeVisible();
    expect(screen.queryByText('No approved expenditure posted')).not.toBeInTheDocument();
});

it('opens on the latest posted month when the current calendar month is not posted yet, and says so', async () => {
    const latest = { ...emptyOfficial, status: 'ready',
        periods: { currentMonth: '2026-11', previousMonth: '2026-10', yearStart: '2026-01', calendarMonth: '2026-12', latestPosted: true },
        currentMonth: [{ currency: 'INR', amount: '26617.60' }], previousMonth: [{ currency: 'INR', amount: '22485.73' }],
        yearToDate: [{ currency: 'INR', amount: '182017.71' }], monthChange: [{ currency: 'INR', amount: '4131.87', percentage: '18.38' }],
        monthly: [{ currency: 'INR', month: '2026-10', amount: '22485.73' }, { currency: 'INR', month: '2026-11', amount: '26617.60' }],
        departments: [{ id: 26, name: 'Fixture Department', currency: 'INR', amount: '26617.60' }] };
    openDashboard({ getReport: reportWith(latest, illustrative) });
    const note = await screen.findByRole('note');
    expect(note).toHaveTextContent('December 2026 is not posted yet; a month is posted after it closes. Showing November 2026, the latest posted month.');
    const month = screen.getByRole('heading', { name: 'Month Expenditure' }).closest('.buh-metric');
    expect(month).toHaveTextContent('2026-11');
    expect(month).toHaveTextContent('26,617.60');
    expect(screen.getByRole('heading', { name: 'Monthly Cost Change' }).closest('.buh-metric')).toHaveTextContent('18.38%');
    expect(screen.queryByText(/Illustrative data/u)).not.toBeInTheDocument();
});

it('lists shared organization-wide subscriptions charged to the scope', async () => {
    openDashboard({ getReport: () => ({ ...reportWith(emptyOfficial)(), activeSubscriptions: { status: 'ready', draftCount: 0, items: [
        { id: 45, subscriptionName: 'Shared Suite', productName: 'Suite', vendorName: 'Vendor', categoryName: 'Productivity',
            divisionName: null, departmentName: null },
    ] } }) });
    const table = (await screen.findByRole('heading', { name: 'Active subscriptions in scope' })).closest('section');
    expect(within(table).getByText('Shared (organization-wide)')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Active Subscriptions' }).closest('.buh-metric')).toHaveTextContent('1');
});
