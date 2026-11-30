import { staffDashboardGrants } from './staff-dashboard-fixture.js';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { ApiError, apiClient } from '../src/api/client.js';
import { employeeDirectoryFixture } from './employee-directory-fixture.js';

vi.mock('../src/services/auth.service', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

const allocation = {
    id: 55, subscriptionName: 'Fixture Seat Subscription', licenseTypeName: 'Fixture Named User',
    status: 'allocated', employeeId: 7, employeeName: 'Fixture Exited Employee', pendingDeallocation: true,
    history: [{ id: 1, eventType: 'allocated', actorName: 'Fixture Manager' }],
};
const queueEmployee = {
    employeeId: 7, employeeCode: 'FIX-007', employeeName: allocation.employeeName,
    emailAddress: 'fixture@example.test', divisionName: 'Fixture Division', exitDate: '2026-11-12',
    outstandingCount: 2, totalOutstandingCount: 2, allocations: [allocation, { ...allocation, id: 56, status: 'pending' }],
};

function fixture({ url, role = 'admin', canWrite = true, failBatch = false }) {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const user = { id: '11', email: 'fixture.operator@example.test', displayName: 'Fixture Operator', role };
    let employee = { id: 7, employeeCode: 'FIX-007', fullName: queueEmployee.employeeName, isActive: false };
    let queue = [queueEmployee];
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (request, { params } = {}) => {
        if (request === '/auth/me') return { data: { user, passwordChangeRequired: false } };
        if (request === '/dashboards/' + slug) return { data: { user, capabilities: staffDashboardGrants[user.role] } };
        if (request === '/auth/csrf') return { data: { csrfToken: 'exit-csrf' } };
        if (['/org/buh', '/org/divisions', '/org/departments'].includes(request)) return { data: { items: [] } };
        if (request === '/employees') return { data: employeeDirectoryFixture([employee], { markExited: canWrite }, params) };
        if (request === '/licenses/exit-queue') {
            const outstanding = queue.flatMap(item => item.allocations);
            const pendingReservations = outstanding.filter(row => row.status === 'pending').length;
            const summary = { employeesAwaitingDeallocation: queue.length, outstandingLicenses: outstanding.length,
                assignedLicenses: outstanding.length - pendingReservations, pendingReservations };
            const items = queue.map(item => {
                const allocations = item.allocations.filter(row => !params.status || row.status === params.status);
                return { ...item, allocations, outstandingCount: allocations.length };
            }).filter(item => item.outstandingCount);
            return { data: { items, total: items.length, page: params.page, pageSize: params.pageSize,
                summary, actions: { revoke: canWrite } } };
        }
        if (request === '/licenses/allocations/55') return { data: { item: allocation } };
        throw new Error('Unexpected fixture GET ' + request);
    });
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async (request, body) => {
        if (request === '/employees/7/exit') {
            employee = { ...employee, exitDate: body.exitDate };
            return { data: { item: { employeeId: 7, exitDate: body.exitDate, flaggedAllocations: 2 } } };
        }
        if (request === '/licenses/exit-queue/7/revoke-all') {
            if (failBatch) throw new ApiError('The assignments changed. Reload and try again.', 409, 'LICENSE_EXIT_CONFLICT');
            queue = [];
            return { data: { reclaimedCount: 2 } };
        }
        throw new Error('Unexpected fixture POST ' + request);
    });
    render(<MemoryRouter initialEntries={[url]}><App /></MemoryRouter>);
    return { get, post };
}

it('marks an explicit employee exit in the Admin directory and reloads status', async () => {
    const browser = userEvent.setup();
    const { post } = fixture({ url: '/dashboard/admin/organization/employees' });
    expect(await screen.findByRole('cell', { name: 'Inactive', exact: true }, { timeout: 5000 })).toBeVisible();
    await browser.click(screen.getByRole('button', { name: 'Mark Fixture Exited Employee exited' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Mark Exited' }));
    fireEvent.change(dialog.getByLabelText('Exit date'), { target: { value: '2026-11-12' } });
    await browser.type(dialog.getByLabelText('Remarks'), 'Confirmed HR record.');
    await browser.click(dialog.getByRole('button', { name: 'Confirm exit' }));
    expect(await screen.findByText('Employee exit recorded. Outstanding licenses are in Exit Queue.')).toBeVisible();
    expect(await screen.findByRole('cell', { name: 'Exited', exact: true })).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/employees/7/exit', {
        exitDate: '2026-11-12', remarks: 'Confirmed HR record.',
    }, { headers: { 'X-CSRF-Token': 'exit-csrf' } });
});

it('views flagged assignments and refreshes the Manager queue after a confirmed batch reclaim', async () => {
    const browser = userEvent.setup();
    const { get, post } = fixture({ url: '/dashboard/it-manager/licenses/exit-queue', role: 'it_manager' });
    await browser.click(await screen.findByRole('button', { name: 'View outstanding licenses for Fixture Exited Employee' }, { timeout: 5000 }));
    const details = within(await screen.findByRole('dialog', { name: /Outstanding licenses for/ }));
    expect(details.getByRole('button', { name: 'Revoke allocation 55' })).toBeEnabled();
    await browser.click(details.getByRole('button', { name: 'View allocation 55' }));
    const allocationDetails = within(await screen.findByRole('dialog', { name: 'License allocation details' }));
    expect(await allocationDetails.findByText('Pending deallocation')).toBeVisible();
    await browser.click(allocationDetails.getByRole('button', { name: 'Close', exact: true }));

    await browser.selectOptions(screen.getByLabelText('Assignment status'), 'pending');
    expect(await screen.findByRole('columnheader', { name: 'Matching Licenses' })).toBeVisible();
    await browser.click(await screen.findByRole('button', { name: 'View outstanding licenses for Fixture Exited Employee' }));
    const filtered = within(await screen.findByRole('dialog', { name: /Outstanding licenses for/ }));
    expect(filtered.getByText('Showing 1 of 2 outstanding licenses.')).toBeVisible();
    expect(filtered.getByRole('button', { name: 'View allocation 56' })).toBeVisible();
    expect(filtered.queryByRole('button', { name: 'View allocation 55' })).not.toBeInTheDocument();
    await browser.click(filtered.getByRole('button', { name: 'Close outstanding licenses' }));
    await browser.selectOptions(screen.getByLabelText('Assignment status'), 'allocated');
    expect(get.mock.calls.some(([path, options]) => path === '/licenses/exit-queue' && options.params.status === 'allocated')).toBe(true);
    await browser.click(await screen.findByRole('button', { name: 'Revoke all licenses for Fixture Exited Employee' }));
    const batch = within(await screen.findByRole('dialog', { name: 'Revoke All Licenses' }));
    expect(batch.getByLabelText('Reason')).toHaveValue('Employee exit');
    expect(batch.getByText('All outstanding licenses').closest('dt').nextElementSibling).toHaveTextContent('2');
    const revocationDate = batch.getByLabelText('Revocation date').value;
    await browser.click(batch.getByRole('button', { name: 'Revoke All', exact: true }));
    expect(await screen.findByText('2 licenses reclaimed.')).toBeVisible();
    expect(await screen.findByText('No exited employees match these filters.')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/licenses/exit-queue/7/revoke-all', {
        revocationDate, reason: 'Employee exit',
    }, { headers: { 'X-CSRF-Token': 'exit-csrf' } });
});

it('keeps the queue selection and fields after a failed batch', async () => {
    const browser = userEvent.setup();
    const { get } = fixture({ url: '/dashboard/admin/licenses/exit-queue', failBatch: true });
    await browser.click(await screen.findByRole('button', { name: 'Revoke all licenses for Fixture Exited Employee' }, { timeout: 5000 }));
    const batch = within(await screen.findByRole('dialog', { name: 'Revoke All Licenses' }));
    await browser.click(batch.getByRole('button', { name: 'Revoke All', exact: true }));
    expect(await batch.findByRole('alert')).toHaveTextContent('The assignments changed.');
    expect(batch.getByLabelText('Reason')).toHaveValue('Employee exit');
    expect(get.mock.calls.filter(([path]) => path === '/licenses/exit-queue')).toHaveLength(1);
    expect(screen.queryByText('2 licenses reclaimed.')).not.toBeInTheDocument();
});
