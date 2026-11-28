import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../src/api/client.js';
import { AuthProvider } from '../src/modules/auth/AuthContext.jsx';
import { StaffDashboardOverview } from '../src/modules/dashboard/StaffDashboardOverview.jsx';
import { staffDashboardFixture } from './staff-dashboard-fixture.js';

function renderOverview() {
    render(<MemoryRouter><AuthProvider>
        <StaffDashboardOverview role="it_manager" capabilities={['subscriptions.view', 'licenses.view', 'reports.view']}/>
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
    expect(utilization.getByText('Unallocated capacity').nextElementSibling).toHaveTextContent('N/A');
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
