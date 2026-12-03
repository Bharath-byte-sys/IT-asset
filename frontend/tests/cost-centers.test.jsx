import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../src/api/client.js';
import { CostCenterPage } from '../src/modules/admin/organization/CostCenterPage.jsx';
import { AuthProvider } from '../src/modules/auth/AuthContext.jsx';

const eastBuh = { id: 1, buhName: 'East unit', status: 'Active' };
const westBuh = { id: 2, buhName: 'West unit', status: 'Active' };
const eastDivision = { id: 3, divisionName: 'East division', buh: eastBuh, status: 'active' };
const westDivision = { id: 4, divisionName: 'West division', buh: westBuh, status: 'active' };
const eastDepartment = { id: 7, departmentName: 'Design', division: eastDivision, buh: eastBuh, status: 'active' };
const westDepartment = { id: 8, departmentName: 'Operations', division: westDivision, buh: westBuh, status: 'active' };
const inactiveBuh = { id: 9, buhName: 'Inactive unit', status: 'Inactive' };
const inactiveDivision = { ...eastDivision, id: 10, divisionName: 'Inactive division', status: 'inactive' };
const inactiveDepartment = { ...eastDepartment, id: 11, departmentName: 'Inactive department', status: 'inactive' };
const initialCenter = {
    id: 1, costCenterCode: 'DES-001', costCenterName: 'Design center', status: 'active',
    department: eastDepartment, division: eastDivision, buh: eastBuh, departmentLocked: true,
    subscriptions: [{ id: 10, subscriptionName: 'Fixture subscription', status: 'active' }],
};
const endpoint = '/org/cost-centers';
const headers = { 'X-CSRF-Token': 'fixture-csrf' };

function setup({ canEdit = true, centers = [initialCenter] } = {}) {
    const items = [...centers];
    const actions = { view: true, edit: canEdit };
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (url, { params } = {}) => {
        if (url === '/org/buh') return { data: { items: [eastBuh, westBuh, inactiveBuh] } };
        if (url === '/org/divisions') return { data: { items: [eastDivision, westDivision, inactiveDivision] } };
        if (url === '/org/departments') return { data: { items: [eastDepartment, westDepartment, inactiveDepartment] } };
        if (url === '/auth/csrf') return { data: { csrfToken: 'fixture-csrf' } };
        if (url === endpoint) {
            const { q, status, buhId, divisionId, departmentId, page, pageSize } = params;
            const filtered = items.filter(item =>
                (!q || [item.costCenterName, item.costCenterCode].some(value => value.toLowerCase().includes(q.toLowerCase())))
                && (!status || item.status === status)
                && (!buhId || String(item.buh.id) === String(buhId))
                && (!divisionId || String(item.division.id) === String(divisionId))
                && (!departmentId || String(item.department.id) === String(departmentId)));
            const active = items.filter(item => item.status === 'active').length;
            const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
            const currentPage = Math.min(page, totalPages);
            return { data: { actions, summary: { total: items.length, active, inactive: items.length - active },
                items: filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize),
                pagination: { page: currentPage, pageSize, total: filtered.length, totalPages } } };
        }
        const item = items.find(center => url === endpoint + '/' + center.id);
        if (item) return { data: { item, actions } };
        throw new Error('Unexpected route: ' + url);
    });
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async (url, fields) => {
        if (url !== endpoint) throw new Error('Unexpected create: ' + url);
        if (items.some(item => item.costCenterCode.toLowerCase() === fields.costCenterCode.toLowerCase())) {
            throw new ApiError('That cost center code is already in use.', 409, 'DUPLICATE_COST_CENTER');
        }
        const department = [eastDepartment, westDepartment].find(row => row.id === fields.departmentId);
        const item = { id: 99, ...fields, department, division: department.division, buh: department.buh, subscriptions: [] };
        items.push(item);
        return { data: { item } };
    });
    const put = vi.spyOn(apiClient, 'put').mockImplementation(async (url, fields) => {
        const index = items.findIndex(item => url === endpoint + '/' + item.id);
        items[index] = { ...items[index], ...fields };
        return { data: { item: items[index] } };
    });
    const patch = vi.spyOn(apiClient, 'patch').mockImplementation(async (url, { status }) => {
        const index = items.findIndex(item => url === endpoint + '/' + item.id + '/status');
        items[index] = { ...items[index], status };
        return { data: { item: items[index] } };
    });
    render(<MemoryRouter><AuthProvider><CostCenterPage/></AuthProvider></MemoryRouter>);
    return { get, post, put, patch };
}

it('creates a cost center with the selected hierarchy and keeps input after a duplicate code error', async () => {
    const user = userEvent.setup();
    const { post } = setup();
    await user.click(await screen.findByRole('button', { name: 'Add Cost Center' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add Cost Center' }));
    await user.type(dialog.getByRole('textbox', { name: 'Cost Center Name' }), 'Shared operations');
    const code = dialog.getByRole('textbox', { name: 'Cost Center Code' });
    await user.type(code, 'DES-001');
    const buh = dialog.getByRole('combobox', { name: 'BUH', exact: true });
    const division = dialog.getByRole('combobox', { name: 'Division', exact: true });
    const department = dialog.getByRole('combobox', { name: 'Department', exact: true });
    expect(division).toBeDisabled();
    expect(department).toBeDisabled();
    expect(within(buh).queryByRole('option', { name: 'Inactive unit' })).not.toBeInTheDocument();
    await user.selectOptions(buh, '1');
    expect(within(division).queryByRole('option', { name: 'Inactive division' })).not.toBeInTheDocument();
    await user.selectOptions(division, '3');
    expect(within(department).queryByRole('option', { name: 'Inactive department' })).not.toBeInTheDocument();
    await user.selectOptions(department, '7');
    await user.selectOptions(buh, '2');
    expect(division).toHaveValue('');
    expect(department).toHaveValue('');
    expect(within(division).queryByRole('option', { name: 'East division' })).not.toBeInTheDocument();
    await user.selectOptions(division, '4');
    expect(within(department).queryByRole('option', { name: 'Design' })).not.toBeInTheDocument();
    await user.selectOptions(department, '8');
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Status', exact: true }), 'inactive');
    await user.click(dialog.getByRole('button', { name: 'Save Cost Center' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('already in use');
    expect(dialog.getByRole('textbox', { name: 'Cost Center Name' })).toHaveValue('Shared operations');
    await user.clear(code);
    await user.type(code, 'OPS-002');
    await user.click(dialog.getByRole('button', { name: 'Save Cost Center' }));
    expect(post).toHaveBeenLastCalledWith(endpoint, { costCenterName: 'Shared operations', costCenterCode: 'OPS-002',
        buhId: 2, divisionId: 4, departmentId: 8, status: 'inactive' }, { headers });
    const row = await screen.findByRole('row', { name: /OPS-002/ });
    expect(within(row).getByRole('cell', { name: 'West unit' })).toBeVisible();
    expect(within(row).getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
    expect(screen.getByText('Total Cost Centers').closest('dt').nextElementSibling).toHaveTextContent('2');
});

it('shows linked subscriptions, protects a linked department during edit, and confirms deactivation and activation', async () => {
    const user = userEvent.setup();
    const { put, patch } = setup();
    const view = await screen.findByRole('button', { name: 'View Design center' });
    await user.click(view);
    const detail = within(screen.getByRole('dialog', { name: 'View Cost Center' }));
    expect(await detail.findByText(/Fixture subscription/)).toBeVisible();
    expect(detail.getByText('Design', { exact: true })).toBeVisible();
    await user.click(detail.getByRole('button', { name: 'Close', exact: true }));
    expect(view).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Edit Design center' }));
    const edit = within(screen.getByRole('dialog', { name: 'Edit Cost Center' }));
    const name = await edit.findByRole('textbox', { name: 'Cost Center Name' });
    expect(edit.getByRole('combobox', { name: 'Department' })).toBeDisabled();
    await user.clear(name);
    await user.type(name, 'Updated design center');
    await user.click(edit.getByRole('button', { name: 'Save Cost Center' }));
    expect(put).toHaveBeenLastCalledWith(endpoint + '/1', { costCenterName: 'Updated design center', costCenterCode: 'DES-001',
        buhId: 1, divisionId: 3, departmentId: 7, status: 'active' }, { headers });
    await user.click(await screen.findByRole('button', { name: 'Deactivate Updated design center' }));
    const deactivate = within(screen.getByRole('dialog', { name: 'Deactivate Cost Center' }));
    expect(patch).not.toHaveBeenCalled();
    await user.click(deactivate.getByRole('button', { name: 'Deactivate Cost Center' }));
    expect(patch).toHaveBeenLastCalledWith(endpoint + '/1/status', { status: 'inactive' }, { headers });
    const activateButton = await screen.findByRole('button', { name: 'Activate Updated design center' });
    expect(screen.getByText('Inactive Cost Centers').closest('dt').nextElementSibling).toHaveTextContent('1');
    await user.click(activateButton);
    const activate = within(screen.getByRole('dialog', { name: 'Activate Cost Center' }));
    await user.click(activate.getByRole('button', { name: 'Activate Cost Center' }));
    expect(patch).toHaveBeenLastCalledWith(endpoint + '/1/status', { status: 'active' }, { headers });
    expect(await screen.findByRole('button', { name: 'Deactivate Updated design center' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'View Updated design center' }));
    expect(await within(screen.getByRole('dialog', { name: 'View Cost Center' })).findByText(/Fixture subscription/)).toBeVisible();
});

it('shows a saved hierarchy in Edit when its organization records are outside the current directory', async () => {
    const user = userEvent.setup();
    const buh = { id: 14, buhName: 'Historical unit' };
    const division = { id: 15, divisionName: 'Historical division', buh };
    const department = { id: 16, departmentName: 'Historical department', division, buh };
    const { put } = setup({ centers: [{ ...initialCenter, buh, division, department }] });

    await user.click(await screen.findByRole('button', { name: 'Edit Design center' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Cost Center' }));
    expect(await dialog.findByRole('combobox', { name: 'BUH' })).toHaveDisplayValue('Historical unit');
    expect(dialog.getByRole('combobox', { name: 'Division' })).toHaveDisplayValue('Historical division');
    expect(dialog.getByRole('combobox', { name: 'Department' })).toHaveDisplayValue('Historical department');
    await user.click(dialog.getByRole('button', { name: 'Save Cost Center' }));
    expect(put).toHaveBeenCalledWith(endpoint + '/1', expect.objectContaining({
        buhId: 14, divisionId: 15, departmentId: 16,
    }), { headers });
});

it('uses server pagination, search and filters with read-only actions and stable master totals', async () => {
    const user = userEvent.setup();
    const centers = Array.from({ length: 16 }, (_, index) => ({
        ...initialCenter, id: index + 1, costCenterName: 'Center ' + (index + 1), costCenterCode: 'FC-' + (index + 1),
        status: index === 15 ? 'inactive' : 'active',
    }));
    const { get } = setup({ canEdit: false, centers });
    expect(await screen.findByRole('button', { name: 'View Center 1', exact: true })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add Cost Center' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Center 1' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deactivate Center 1' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('row', { name: /FC-16/ })).toBeVisible();
    expect(get).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({ params: { page: 2, pageSize: 15 } }));
    await user.type(screen.getByRole('searchbox', { name: 'Search cost centers' }), 'FC-16');
    await user.click(screen.getByRole('button', { name: 'Search', exact: true }));
    expect(await screen.findByRole('row', { name: /FC-16/ })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Filter', exact: true }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status', exact: true }), 'Active');
    expect(await screen.findByText('No records match your search or filters.')).toBeVisible();
    expect(get).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({
        params: { q: 'FC-16', status: 'active', page: 1, pageSize: 15 },
    }));
    expect(screen.getByText('Total Cost Centers').closest('dt').nextElementSibling).toHaveTextContent('16');
});

it('explains an empty company list and offers Add Cost Center only to editors', async () => {
    const user = userEvent.setup();
    setup({ centers: [] });
    const empty = await screen.findByText('No company cost centers added yet');
    const state = within(empty.closest('[role="status"]'));
    expect(state.getByText(/Archived sample centers are hidden/)).toBeVisible();
    await user.click(state.getByRole('button', { name: 'Add Cost Center' }));
    expect(screen.getByRole('dialog', { name: 'Add Cost Center' })).toBeVisible();
});

it('shows the empty company list without an add action for read-only users', async () => {
    setup({ centers: [], canEdit: false });
    const empty = await screen.findByText('No company cost centers added yet');
    expect(within(empty.closest('[role="status"]')).queryByRole('button', { name: 'Add Cost Center' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Cost Center' })).not.toBeInTheDocument();
});
