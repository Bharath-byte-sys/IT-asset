import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { apiClient } from '../src/api/client.js';
import { AuthProvider } from '../src/modules/auth/AuthContext.jsx';
import { ReportsPage } from '../src/modules/reports/ReportsPage.jsx';

const columns = [{ key: 'subscriptionName', label: 'Subscription', format: 'text' },
    { key: 'purchasedSeats', label: 'Purchased Seats', format: 'integer' }];
const catalog = {
    asOf: '2026-11-30',
    filters: { buhs: [], divisions: [], departments: [], vendors: [], products: [], statuses: [] },
    reports: [{ type: 'license-utilization', label: 'License Utilization Report', dateMode: 'snapshot', columns,
        defaultSort: 'subscriptionName', direction: 'asc' }],
};

it('sends one "as of" date for capacity reports and shows the snapshot coverage note', async () => {
    const requests = [];
    vi.spyOn(apiClient, 'get').mockImplementation(async (path, options) => {
        if (path === '/auth/csrf') return { data: { csrfToken: 'synthetic-token' } };
        if (path === '/reports/catalog') return { data: catalog };
        if (path === '/reports/license-utilization') {
            const params = { ...options.params };
            requests.push(params);
            const historical = Boolean(params.to);
            return { data: {
                type: 'license-utilization', label: 'License Utilization Report', columns,
                rows: [{ subscriptionName: 'Fixture Suite', purchasedSeats: historical ? 20 : 30 }],
                pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1 },
                summary: historical ? { snapshotNote: '1 pool has no recorded capacity for this date and is excluded.' } : {},
            } };
        }
        throw new Error('Unexpected route: ' + path);
    });
    const user = userEvent.setup();
    render(<MemoryRouter><AuthProvider><ReportsPage/></AuthProvider></MemoryRouter>);

    expect(await screen.findByText(/Current inventory as of 2026-11-30 UTC/)).toBeVisible();
    expect(await screen.findByRole('cell', { name: '30' })).toBeVisible();
    expect(requests[0].to).toBeUndefined();

    const asOf = screen.getByLabelText('As of date');
    expect(asOf).toHaveAttribute('max', '2026-11-30');
    await user.type(asOf, '2026-11-27');
    expect(screen.getByText('Seats and capacity at the end of 2026-11-27 UTC.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: /Apply/ }));

    expect(await screen.findByRole('cell', { name: '20' })).toBeVisible();
    expect(requests.at(-1)).toMatchObject({ to: '2026-11-27' });
    expect(requests.at(-1)).not.toHaveProperty('from');
    expect(screen.getByRole('note')).toHaveTextContent('1 pool has no recorded capacity for this date and is excluded.');
});

it('shows expense labels from the report API without changing report identifiers', async () => {
    const apiColumns = [{ key: 'amount', label: 'Approved expenditure', format: 'money' }];
    vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/auth/csrf') return { data: { csrfToken: 'synthetic-token' } };
        if (path === '/reports/catalog') return { data: {
            ...catalog, reports: [{ type: 'department-expenditure', label: 'Department-wise Expenditure',
                dateMode: 'periods', columns: apiColumns }],
        } };
        if (path === '/reports/department-expenditure') return { data: {
            type: 'department-expenditure', label: 'Department-wise Expenditure', columns: apiColumns, rows: [],
            pagination: { page: 1, pageSize: 15, total: 0, totalPages: 0 },
            emptyMessage: 'No approved expenditure has been posted for the selected filters.',
        } };
        throw new Error('Unexpected route: ' + path);
    });
    render(<MemoryRouter><AuthProvider><ReportsPage/></AuthProvider></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Department-wise Expenses' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Report type' })).toHaveValue('department-expenditure');
    expect(screen.getByRole('option', { name: 'Department-wise Expenses' })).toHaveValue('department-expenditure');
    expect(screen.getByRole('columnheader', { name: 'Approved expenses' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'Approved expenses' })).toHaveValue('amount');
    expect(await screen.findByText('No approved expenses have been posted for the selected filters.')).toBeVisible();
});
