import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../src/api/client.js';
import { OrganizationPage } from '../src/modules/admin/organization/OrganizationPage.jsx';
import { AuthProvider } from '../src/modules/auth/AuthContext.jsx';

const buh = { id: 10, buhCode: 'TEST-REVIEWED', headEmployee: null, status: 'Active', divisions: [] };
const owned = {
    id: 4, divisionName: 'Owned Division', buh: { id: 11, buhCode: 'TEST-OTHER' }, departmentCount: 3, employeeCount: 12,
};
const candidate = { id: 5, divisionName: 'Unassigned Division', buh: null, departmentCount: 2, employeeCount: 7 };
const unknown = { id: 6, divisionName: 'Unknown Impact', buh: null };
const options = [owned, candidate, unknown];

function stubDirectory({ buhRecord = buh, divisions = options } = {}) {
    const state = { buhRecord, divisions };
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        const actions = { view: true, edit: true };
        if (path === '/org/buh') return { data: { items: [state.buhRecord], actions } };
        if (path === '/org/buh/10') return { data: { item: state.buhRecord, actions } };
        if (path === '/org/divisions') return { data: { items: state.divisions } };
        if (path === '/employees') return { data: { items: [] } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'test-token' } };
        throw new Error('Unexpected route: ' + path);
    });
    return { state, get };
}

async function openBuh(user) {
    render(<MemoryRouter><AuthProvider><OrganizationPage page="buh"/></AuthProvider></MemoryRouter>);
    await user.click(await screen.findByRole('button', { name: 'View TEST-REVIEWED' }));
    const dialog = within(screen.getByRole('dialog', { name: 'BUH details' }));
    const division = await dialog.findByRole('combobox', { name: 'Division to assign' });
    return { dialog, division };
}

it('shows eligible and owned divisions, requires approval of counts, then reloads persisted links', async () => {
    const { state, get } = stubDirectory();
    const put = vi.spyOn(apiClient, 'put').mockImplementation(async () => {
        const item = { ...candidate, buh };
        state.divisions = [owned, item, unknown];
        state.buhRecord = { ...buh, divisions: [item] };
        return { data: { item } };
    });
    const user = userEvent.setup();
    const { dialog, division } = await openBuh(user);
    expect(within(division).getByRole('option', { name: 'Owned Division (Assigned to TEST-OTHER)' })).toBeDisabled();
    expect(within(division).getByRole('option', { name: 'Unknown Impact (Impact unavailable)' })).toBeDisabled();

    const submit = dialog.getByRole('button', { name: 'Assign division' });
    expect(submit).toBeDisabled();
    await user.selectOptions(division, '5');
    expect(dialog.getByText('Departments affected').nextElementSibling).toHaveTextContent(/^2$/);
    expect(dialog.getByText('Employees affected').nextElementSibling).toHaveTextContent(/^7$/);
    expect(submit).toBeDisabled();
    expect(put).not.toHaveBeenCalled();

    await user.click(dialog.getByRole('checkbox', { name: /I confirm assigning Unassigned Division to TEST-REVIEWED/ }));
    await user.click(submit);
    expect(await dialog.findByRole('link', { name: 'View departments in Unassigned Division' }))
        .toHaveAttribute('href', '/dashboard/admin/organization/departments?buhId=10&divisionId=5');
    expect(await dialog.findByText('Unassigned Division is now assigned to TEST-REVIEWED.')).toBeInTheDocument();
    expect(put).toHaveBeenCalledExactlyOnceWith('/org/divisions/5', {
        buhId: 10, expectedImpact: { departmentCount: 2, employeeCount: 7 },
    }, { headers: { 'X-CSRF-Token': 'test-token' } });
    await waitFor(() => expect(get.mock.calls.filter(([path]) => path === '/org/buh')).toHaveLength(2));
    expect(within(await dialog.findByRole('combobox', { name: 'Division to assign' }))
        .getByRole('option', { name: 'Unassigned Division (Assigned to TEST-REVIEWED)' })).toBeDisabled();
});

it('rechecks a changed impact and requires a new confirmation without showing success', async () => {
    const { state } = stubDirectory();
    const put = vi.spyOn(apiClient, 'put').mockImplementation(async () => {
        state.divisions = [{ ...candidate, employeeCount: 8 }];
        throw new ApiError('The division impact changed. Review the updated counts.', 409, 'DIVISION_IMPACT_CHANGED');
    });
    const user = userEvent.setup();
    const { dialog, division } = await openBuh(user);
    await user.selectOptions(division, '5');
    await user.click(dialog.getByRole('checkbox', { name: /I confirm assigning/ }));
    await user.click(dialog.getByRole('button', { name: 'Assign division' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent('The division impact changed.');
    await waitFor(() => expect(dialog.getByText('Employees affected').nextElementSibling).toHaveTextContent(/^8$/));
    expect(dialog.getByRole('checkbox', { name: /I confirm assigning/ })).not.toBeChecked();
    expect(dialog.getByRole('button', { name: 'Assign division' })).toBeDisabled();
    expect(dialog.queryByText('Unassigned Division is now assigned to TEST-REVIEWED.')).not.toBeInTheDocument();
    expect(put).toHaveBeenCalledTimes(1);
});

it('prevents assignment to an inactive BUH', async () => {
    stubDirectory({ buhRecord: { ...buh, status: 'Inactive' } });
    const user = userEvent.setup();
    const { dialog, division } = await openBuh(user);
    expect(dialog.getByText('Activate this BUH before assigning a division.')).toBeInTheDocument();
    expect(within(division).getByRole('option', { name: 'Unassigned Division (Unassigned)' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Assign division' })).toBeDisabled();
});
