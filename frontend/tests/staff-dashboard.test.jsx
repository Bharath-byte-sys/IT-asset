import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../src/api/client.js';
import { AuthProvider } from '../src/modules/auth/AuthContext.jsx';
import { StaffDashboardOverview } from '../src/modules/dashboard/StaffDashboardOverview.jsx';
import { staffDashboardFixture } from './staff-dashboard-fixture.js';

function renderOverview(role = 'it_manager', path = '/') {
    render(<MemoryRouter initialEntries={[path]}><AuthProvider>
        <StaffDashboardOverview role={role} capabilities={['subscriptions.view', 'licenses.view', 'reports.view']}/>
    </AuthProvider></MemoryRouter>);
}

it('shows zero capacity and keeps each recorded currency separate', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({
        license: { status: 'empty', purchased: 0, assigned: 0, pending: 0, occupied: 0, available: 0,
            utilization: null, unallocatedPercentage: null },
        financial: { recurringByCurrency: [
            { currency: 'INR', monthlyEquivalentCost: '450.00', annualizedRecurringCost: '5400.00' },
            { currency: 'USD', monthlyEquivalentCost: '20.00', annualizedRecurringCost: '240.00' },
        ] },
    }) });
    renderOverview();
    const utilization = within(await screen.findByRole('region', { name: 'License utilization percentage' }));
    expect(utilization.getByText('No eligible purchased capacity matches this selection.')).toBeVisible();
    expect(utilization.getByText('Assigned utilization').nextElementSibling).toHaveTextContent('N/A');
    expect(utilization.queryByText('Pending reservations')).not.toBeInTheDocument();
    expect(utilization.queryByText('Unallocated capacity')).not.toBeInTheDocument();
    expect(screen.getByText('Unallocated License Percentage').closest('dt').nextElementSibling).toHaveTextContent('N/A');
    const monthly = screen.getByText('Total Monthly Recurring Cost').closest('dt').nextElementSibling;
    expect(within(monthly).getByText('INR 450.00')).toBeVisible();
    expect(within(monthly).getByText('USD 20.00')).toBeVisible();
});

it('hides previous figures when an overview request is denied after Apply', async () => {
    const browser = userEvent.setup();
    const get = vi.spyOn(apiClient, 'get').mockResolvedValueOnce({ data: staffDashboardFixture() })
        .mockRejectedValue(new ApiError('Your dashboard permission has changed.', 403, 'FORBIDDEN'));
    renderOverview();
    expect(await screen.findByText('Total Purchased Seats')).toBeVisible();
    await browser.selectOptions(screen.getByLabelText('Month', { exact: true }), '11');
    await browser.click(screen.getByRole('button', { name: 'Apply', exact: true }));
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Your dashboard permission has changed.');
    expect(screen.queryByText('Total Purchased Seats')).not.toBeInTheDocument();
    expect(get.mock.calls.map(([path]) => path)).toEqual([
        '/dashboards/it-manager/overview', '/dashboards/it-manager/overview?month=11',
    ]);
});

it.each(['admin', 'it_manager'])('explains the unpriced draft and excluded demo cohort for %s', async role => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({
        financial: { status: 'empty', recurringByCurrency: [], eligibleActiveCount: 0, oneTimeCount: 0,
            draftCount: 11, excludedDemoCount: 6 },
    }) });
    renderOverview(role);
    expect(await screen.findAllByText('No genuine pricing recorded')).toHaveLength(2);
    const notes = within(screen.getByRole('list', { name: 'Recurring cost data notes' }));
    expect(notes.getByText('6 demo purchases excluded from cost totals')).toBeVisible();
    if (role === 'admin') {
        expect(notes.getByRole('link', { name: 'All Subscriptions' })).toHaveAttribute('href', '/dashboard/admin/subscriptions?status=draft');
        expect(notes.getByText(/open Edit to review verified pricing in the Opening purchase section and confirm the required approval before activation/)).toBeVisible();
    } else {
        expect(notes.getByText(/Coordinate verified pricing with an IT Admin before submitting the opening purchase for approval from Edit Subscription/)).toBeVisible();
        expect(notes.queryByRole('link')).not.toBeInTheDocument();
    }
});

it('shows a genuine recorded zero in both recurring cost cards', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({
        financial: { eligibleActiveCount: 1, oneTimeCount: 0, draftCount: 0, excludedDemoCount: 6,
            recurringByCurrency: [{ currency: 'INR', monthlyEquivalentCost: '0.00', annualizedRecurringCost: '0.00' }] },
    }) });
    renderOverview();
    expect(await screen.findAllByText('INR 0.00')).toHaveLength(2);
    expect(screen.queryByText('No genuine pricing recorded')).not.toBeInTheDocument();
    expect(screen.getByText('6 demo purchases excluded from cost totals')).toBeVisible();
});

it('explains a one-time-only cohort separately from missing recurring pricing', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({
        financial: { status: 'empty', eligibleActiveCount: 1, oneTimeCount: 1, draftCount: 0, excludedDemoCount: 6,
            recurringByCurrency: [] },
    }) });
    renderOverview();
    expect(await screen.findAllByText('No recurring contracts')).toHaveLength(2);
    expect(screen.getByText('Recorded one-time charges are excluded from recurring costs.')).toBeVisible();
});

it.each([
    ['no_financial_history', 'No genuine financial history for this portfolio and date range.'],
    ['no_approved_postings', 'No approved ledger postings for this selection.'],
])('shows the ledger empty reason %s for all six charts', async (emptyReason, message) => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({ expenditure: { emptyReason } }) });
    renderOverview();
    expect(await screen.findAllByText(message)).toHaveLength(6);
    const chart = within(screen.getByRole('region', { name: 'Monthly subscription expenses' }));
    expect(chart.getByRole('link', { name: 'View report' })).toHaveAttribute(
        'href', '/dashboard/it-manager/reports?report=monthly-cost-trends&from=2026-01-01&to=2026-11-27',
    );
});

it('shows approved totals even when the selected posting has no organizational attribution', async () => {
    const total = { currency: 'INR', amount: '400.00' };
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({ expenditure: {
        status: 'ready', monthly: [{ month: '2026-10', ...total }],
        vendors: [{ id: 1, name: 'Fixture Supplier', ...total }],
        categories: [{ id: 1, name: 'Fixture Category', ...total }],
    } }) });
    renderOverview();
    const monthly = within(await screen.findByRole('region', { name: 'Monthly subscription expenses' }));
    expect(monthly.getByText('INR 400.00')).toBeVisible();
    const department = within(screen.getByRole('region', { name: 'Department-wise expenses' }));
    expect(department.getByText('Approved postings have no recorded attribution for this chart.')).toBeVisible();
});

it('offers retry for malformed expenditure data instead of treating it as an empty ledger', async () => {
    const browser = userEvent.setup();
    vi.spyOn(apiClient, 'get')
        .mockResolvedValueOnce({ data: staffDashboardFixture({ expenditure: { monthly: null } }) })
        .mockResolvedValue({ data: staffDashboardFixture({ expenditure: { emptyReason: 'no_approved_postings' } }) });
    renderOverview();
    expect(await screen.findByRole('alert')).toHaveTextContent('The API returned invalid approved expenses data.');
    expect(screen.queryByText('No approved expenses.')).not.toBeInTheDocument();
    await browser.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findAllByText('No approved ledger postings for this selection.')).toHaveLength(6);
});

it.each([['admin', 'admin'], ['it_manager', 'it-manager']])(
    'labels the six illustrative charts and retains report links and filters for %s', async (role, slug) => {
        const amounts = [{ currency: 'INR', amount: '63333.33' }, { currency: 'USD', amount: '490.00' }];
        const rows = (id, name) => amounts.map(amount => ({ id, name, ...amount }));
        const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({ expenditure: {
            status: 'ready', source: 'sample', monthly: amounts.map(amount => ({ month: '2026-11', ...amount })),
            buhs: rows(7, 'Fixture BUH'), divisions: rows(8, 'Fixture Division'),
            departments: rows(null, 'Department not recorded'), vendors: rows(1, 'Fixture Vendor'),
            categories: rows(2, 'Fixture Category'),
        } }) });
        renderOverview(role, '/?month=11');
        expect(await screen.findByRole('note')).toHaveTextContent('Ledger postings');
        expect(screen.queryByText(/^Approved ledger postings/u)).not.toBeInTheDocument();
        for (const title of ['Monthly subscription expenses', 'BUH-wise expenses', 'Division-wise expenses',
            'Department-wise expenses', 'Vendor-wise expenses', 'Subscription category-wise expenses']) {
            const chart = within(screen.getByRole('region', { name: title }));
            expect(chart.getByText('INR 63,333.33')).toBeVisible();
            expect(chart.getByText('USD 490.00')).toBeVisible();
            expect(chart.getByRole('link', { name: 'View report' })).toBeVisible();
        }
        expect(screen.queryByRole('link', { name: 'Department not recorded' })).not.toBeInTheDocument();
        expect(get.mock.calls.map(([url]) => url)).toEqual(['/dashboards/' + slug + '/overview?month=11']);
        expect(screen.getByRole('region', { name: 'License utilization percentage' })).toHaveTextContent('64.29%');
        expect(screen.getByRole('region', { name: 'Upcoming renewal schedule' })).toHaveTextContent('Fixture Software');
    },
);

it('keeps approved expenditure with a missing recorded parent visible without a false drill-down', async () => {
    const total = { currency: 'INR', amount: '400.00' };
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({ expenditure: {
        status: 'ready', monthly: [{ month: '2026-10', ...total }],
        departments: [{ id: 9, name: 'Fixture Department', ...total }],
        divisions: [{ id: null, name: 'Division not recorded', ...total }],
        buhs: [{ id: null, name: 'BUH not recorded', ...total }],
        vendors: [{ id: 1, name: 'Fixture Supplier', ...total }],
        categories: [{ id: 1, name: 'Fixture Category', ...total }],
    } }) });
    renderOverview();
    const division = within(await screen.findByRole('region', { name: 'Division-wise expenses' }));
    expect(division.getByText('Division not recorded')).toBeVisible();
    expect(division.getByText('INR 400.00')).toBeVisible();
    expect(division.queryByRole('link', { name: 'Division not recorded' })).not.toBeInTheDocument();
    expect(division.getByRole('link', { name: 'View report' })).toBeVisible();
});

it.each([['admin', 'admin'], ['it_manager', 'it-manager']])(
    'shows persisted fixture financial data through the normal %s dashboard', async (role, slug) => {
        const amount = { currency: 'INR', amount: '500.00' };
        const allocation = { currency: 'INR', amount: '300.00' };
        const data = staffDashboardFixture({
            financial: { recurringByCurrency: [
                { currency: 'INR', monthlyEquivalentCost: '500.00', annualizedRecurringCost: '6000.00' },
            ] },
            expenditure: {
                status: 'ready', monthly: [{ month: '2027-01', ...amount }],
                buhs: [{ id: 7, name: 'Fixture BUH', ...allocation }],
                divisions: [{ id: 8, name: 'Fixture Division', ...allocation }],
                departments: [{ id: 9, name: 'Fixture Department', ...allocation }],
                vendors: [{ id: 1, name: 'Fixture Supplier', ...amount }],
                categories: [{ id: 2, name: 'Fixture Category', ...amount }],
            },
        });
        data.environmentNotice = 'DEVELOPMENT FIXTURE — NOT ACTUAL COMPANY EXPENDITURE';
        const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ data });
        renderOverview(role, '/?mode=demo&demo.month=11');
        expect(await screen.findByRole('note')).toHaveTextContent(data.environmentNotice.replace('EXPENDITURE', 'EXPENSES'));
        expect(screen.queryByRole('button', { name: 'Demo Preview' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Recorded Data' })).not.toBeInTheDocument();
        expect(screen.getByText('INR 6,000.00')).toBeVisible();
        expect(within(screen.getByRole('group', { name: 'Dashboard filters' })).getAllByRole('combobox')).toHaveLength(8);
        expect(within(screen.getByLabelText('Key performance indicators')).getAllByRole('term')).toHaveLength(10);
        expect(screen.getAllByRole('link', { name: 'View report' })).toHaveLength(6);
        const chart = within(screen.getByRole('region', { name: 'Department-wise expenses' }));
        expect(chart.getByText('INR 300.00')).toBeVisible();
        expect(chart.getByRole('link', { name: 'Fixture Department' })).toHaveAttribute(
            'href', '/dashboard/' + slug + '/reports?report=department-expenditure&from=2026-01-01&to=2026-11-27&departmentId=9',
        );
        expect(get.mock.calls.map(([path]) => path)).toEqual(['/dashboards/' + slug + '/overview']);
    },
);

it('shows direct vendor billing by currency in the vendor panel and recurring cards', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: staffDashboardFixture({
        financial: { directVendorCount: 2, recurringByCurrency: [
            { currency: 'GBP', monthlyEquivalentCost: '120.00', annualizedRecurringCost: '1440.00' },
            { currency: 'USD', monthlyEquivalentCost: '100.00', annualizedRecurringCost: '1200.00' },
        ] },
        expenditure: { directVendors: [
            { id: 11, name: 'Annual Provider', currency: 'GBP', amount: '120.00' },
            { id: 12, name: 'Quarterly Provider', currency: 'USD', amount: '100.00' },
        ] },
    }) });
    renderOverview();
    const vendorChart = within(await screen.findByRole('region', { name: 'Vendor-wise expenses' }));
    expect(vendorChart.getByText('Recorded vendor billing (monthly equivalents)')).toBeVisible();
    expect(vendorChart.getByText('Annual Provider')).toBeVisible();
    expect(vendorChart.getByText('Quarterly Provider')).toBeVisible();
    expect(vendorChart.getByText('GBP 120.00')).toBeVisible();
    expect(vendorChart.getByText('USD 100.00')).toBeVisible();
    expect(vendorChart.queryByRole('link')).not.toBeInTheDocument();
    const monthly = screen.getByText('Total Monthly Recurring Cost').closest('dt').nextElementSibling;
    expect(monthly).toHaveTextContent('GBP 120.00');
    expect(monthly).toHaveTextContent('USD 100.00');
    expect(screen.getByText('Recurring totals include recorded vendor billing.')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Monthly subscription expenses' })).not.toHaveTextContent('Annual Provider');
});
