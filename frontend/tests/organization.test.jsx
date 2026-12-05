import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../src/api/client.js';
import { OrganizationPage } from '../src/modules/admin/organization/OrganizationPage.jsx';
import { AuthProvider } from '../src/modules/auth/AuthContext.jsx';
import { employeeDirectoryFixture } from './employee-directory-fixture.js';

const eastBuh = { id: 1, buhCode: 'TEST-EAST', buhName: 'East Unit', status: 'Active' };
const westBuh = { id: 2, buhCode: 'TEST-WEST', buhName: 'Coast Unit', status: 'Active' };
const eastDivision = { id: 3, divisionName: 'East Division', buh: eastBuh, departmentCount: 2, employeeCount: 2 };
const coastDivision = { id: 4, divisionName: 'Coast Division', buh: westBuh, departmentCount: 1, employeeCount: 1 };
const design = { id: 7, departmentName: 'Design (S)', division: eastDivision, buh: eastBuh, employeeEligible: true };
const review = { id: 8, departmentName: 'Review (S)', division: eastDivision, buh: eastBuh, employeeEligible: true };
const support = { id: 9, departmentName: 'Support (L)', division: coastDivision, buh: westBuh, employeeEligible: true };
const people = [
    { id: 10, employeeCode: '00123', fullName: 'Ari Sample', isActive: true, department: design, division: eastDivision, buh: eastBuh },
    { id: 11, employeeCode: 'SYN-002', fullName: 'Bill Sample', isActive: true, department: review, division: eastDivision, buh: eastBuh },
    { id: 12, employeeCode: 'SYN-003', fullName: 'Casey Sample', isActive: true, department: support, division: coastDivision, buh: westBuh },
    { id: 13, employeeCode: '   ', fullName: 'Dana Sample', isActive: false, department: null, division: null, buh: null },
];

function stubReads(responses) {
    return vi.spyOn(apiClient, 'get').mockImplementation(async (path, options) => {
        if (path === '/auth/csrf') return { data: { csrfToken: 'synthetic-token' } };
        if (!Object.hasOwn(responses, path)) throw new Error('Unexpected route: ' + path);
        if (responses[path] instanceof Error) throw responses[path];
        const response = responses[path];
        const data = Array.isArray(response) ? { items: response }
            : Array.isArray(response?.items) ? { ...response } : { item: response };
        if (path.startsWith('/org/')) data.actions ??= { view: true, edit: true };
        return { data: path === '/employees' ? employeeDirectoryFixture(data.items, data.actions, options?.params) : data };
    });
}

function open(page) {
    return render(<MemoryRouter><AuthProvider><OrganizationPage page={page}/></AuthProvider></MemoryRouter>);
}

it('cascades the employee filters through API records and searches names and codes', async () => {
    stubReads({
        '/org/buh': [eastBuh, westBuh],
        '/org/divisions': [eastDivision, coastDivision],
        '/org/departments': [design, review, support],
        '/employees': people,
        '/employees/10': { ...people[0], employmentStatus: 'active' },
    });
    const user = userEvent.setup();
    open('employees');
    const unassigned = await screen.findByRole('row', { name: /Dana Sample/ });
    expect(screen.getAllByRole('columnheader').map(heading => heading.textContent)).toEqual([
        'Employee', 'BUH', 'Division', 'Department', 'Status', 'Actions',
    ]);
    expect(screen.queryByRole('columnheader', { name: 'Designation' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Reporting Manager' })).not.toBeInTheDocument();
    const assignedEmployee = within(screen.getByRole('row', { name: /Ari Sample/ }));
    expect(assignedEmployee.getByText('00123', { selector: '.employee-identity__code' })).toBeVisible();
    expect(assignedEmployee.getByRole('cell', { name: 'East Unit', exact: true })).toBeVisible();
    expect(within(unassigned).getAllByText('—')).toHaveLength(4);
    expect(within(unassigned).getByText('Not available', { selector: '.employee-identity__code' })).toBeVisible();
    const view = assignedEmployee.getByRole('button', { name: 'View Ari Sample' });
    await user.click(view);
    const details = within(screen.getByRole('dialog', { name: 'Employee details' }));
    expect(await details.findByText('00123', { exact: true })).toBeVisible();
    expect(details.getByText('Ari Sample', { exact: true })).toBeVisible();
    await user.click(details.getByRole('button', { name: 'Close employee details' }));
    expect(view).toHaveFocus();

    const buh = screen.getByRole('combobox', { name: 'Filter by BUH' });
    const division = screen.getByRole('combobox', { name: 'Filter by division' });
    const department = screen.getByRole('combobox', { name: 'Filter by department' });
    await user.selectOptions(buh, '1');
    expect(within(division).queryByRole('option', { name: 'Coast Division' })).not.toBeInTheDocument();
    await user.selectOptions(division, '3');
    expect(within(department).queryByRole('option', { name: 'Support (L)' })).not.toBeInTheDocument();
    await user.selectOptions(department, '7');
    expect(await screen.findByRole('row', { name: /Ari Sample.*Design \(S\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Bill Sample/ })).not.toBeInTheDocument();

    await user.selectOptions(buh, '2');
    expect(division).toHaveValue('');
    expect(department).toHaveValue('');
    expect(await screen.findByRole('row', { name: /Casey Sample.*Support \(L\)/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    const search = screen.getByRole('searchbox', { name: 'Employee name, ID or email' });
    await user.type(search, '  syn-002  ');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('row', { name: /Bill Sample/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Ari Sample/ })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, '00123');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('row', { name: /Ari Sample/ })).toBeInTheDocument();
});

const historyCalendar = { currentDate: '2026-11-27', earliestEffectiveDate: '2026-11-25' };
const baselineHistory = {
    id: 1, buh: eastBuh, division: eastDivision, department: design, effectiveFrom: '2026-11-25',
    effectiveTo: null, reason: null, source: 'baseline', status: 'current',
};

it('derives the transfer destination from a department and renders the saved history', async () => {
    const inactiveBuh = { id: 8, buhName: 'Inactive unit', status: 'Inactive' };
    const replies = {
        '/org/buh': [eastBuh, westBuh, inactiveBuh],
        '/org/divisions': [eastDivision, coastDivision],
        '/org/departments': [design, review, support],
        '/employees': { items: people, actions: { transfer: true, viewOrganizationHistory: true } },
        '/employees/10/organization-history': { ...historyCalendar, items: [baselineHistory] },
    };
    const get = stubReads(replies);
    const updatedEmployee = { ...people[0], buh: westBuh, division: coastDivision, department: support };
    const post = vi.spyOn(apiClient, 'post')
        .mockRejectedValueOnce(new ApiError('The transfer could not be saved. Try again.', 503))
        .mockImplementationOnce(async () => {
            replies['/employees'].items = [updatedEmployee, ...people.slice(1)];
            replies['/employees/10/organization-history'] = {
                ...historyCalendar, earliestEffectiveDate: historyCalendar.currentDate,
                items: [
                    { ...baselineHistory, id: 2, buh: westBuh, division: coastDivision, department: support,
                        effectiveFrom: historyCalendar.currentDate, source: 'transfer', reason: 'Support rotation' },
                    { ...baselineHistory, effectiveTo: historyCalendar.currentDate, status: 'closed' },
                ],
            };
            replies['/employees/10'] = {
                ...updatedEmployee, employmentStatus: 'active', organizationHistory: replies['/employees/10/organization-history'],
            };
            return { data: { item: updatedEmployee } };
        });
    const user = userEvent.setup();
    open('employees');
    await user.click(await screen.findByRole('button', { name: 'Transfer Ari Sample' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Transfer employee' }));
    expect(dialog.getByText('Current BUH').nextElementSibling).toHaveTextContent('East Unit');
    expect(dialog.getByText('Current division').nextElementSibling).toHaveTextContent('East Division');
    expect(dialog.getByText('Current department').nextElementSibling).toHaveTextContent('Design (S)');
    const department = await dialog.findByRole('combobox', { name: 'New department' });
    expect(within(department).queryByRole('option', { name: /Design/ })).not.toBeInTheDocument();
    await user.selectOptions(department, '8');
    expect(dialog.getByText('New BUH').nextElementSibling).toHaveTextContent('East Unit');
    await user.selectOptions(department, '9');
    expect(dialog.getByText('New BUH').nextElementSibling).toHaveTextContent('Coast Unit');
    expect(dialog.getByText('New division').nextElementSibling).toHaveTextContent('Coast Division');
    const date = dialog.getByLabelText('Effective date');
    expect(date).toHaveValue('2026-11-27');
    expect(date).toHaveAttribute('min', '2026-11-25');
    expect(date).toHaveAttribute('max', '2026-11-27');
    await user.type(dialog.getByLabelText('Transfer reason'), '  Support rotation  ');
    await user.click(dialog.getByRole('button', { name: 'Review transfer' }));
    expect(post).not.toHaveBeenCalled();
    expect(dialog.getByText('Confirm destination and effective date')).toHaveFocus();
    expect(dialog.getByText('Destination department').nextElementSibling).toHaveTextContent('Support (L)');
    await user.click(dialog.getByRole('button', { name: 'Confirm transfer' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The transfer could not be saved.');
    await user.click(dialog.getByRole('button', { name: 'Edit transfer' }));
    expect(dialog.getByLabelText('Transfer reason')).toHaveValue('  Support rotation  ');
    await user.click(dialog.getByRole('button', { name: 'Review transfer' }));
    await user.click(dialog.getByRole('button', { name: 'Confirm transfer' }));

    expect(await screen.findByText('Employee transfer recorded.')).toBeVisible();
    expect(post).toHaveBeenLastCalledWith('/employees/10/transfer', {
        buhId: 2, divisionId: 4, departmentId: 9, expectedDepartmentId: 7,
        effectiveDate: '2026-11-27', reason: 'Support rotation',
    }, { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    expect(get.mock.calls.filter(([path]) => path === '/employees')).toHaveLength(2);
    await screen.findByRole('row', { name: /Ari Sample.*Coast Unit.*Support/ });
    await user.click(screen.getByRole('button', { name: 'View Ari Sample' }));
    const details = within(screen.getByRole('dialog', { name: 'Employee details' }));
    const history = within(await details.findByRole('region', { name: 'Organization History' }));
    expect(await history.findByText('Support rotation')).toBeVisible();
    expect(history.getByText('Recorded baseline')).toBeVisible();
    expect(history.getByText('Current', { exact: true })).toBeVisible();
    expect(history.getByText('Closed', { exact: true })).toBeVisible();
    expect(history.getByText('Organization history before the recorded baseline is unknown.')).toBeVisible();
});

it('provides read-only employee history when transfer permission is absent', async () => {
    const replies = {
        '/org/buh': [eastBuh, westBuh],
        '/org/divisions': [eastDivision, coastDivision],
        '/org/departments': [design, review, support],
        '/employees': { items: people, actions: { transfer: false, viewOrganizationHistory: true } },
        '/employees/10': new ApiError('Employee details are temporarily unavailable.', 503),
    };
    stubReads(replies);
    const user = userEvent.setup();
    open('employees');
    await user.click(await screen.findByRole('button', { name: 'View Ari Sample' }));
    const details = within(screen.getByRole('dialog', { name: 'Employee details' }));
    expect(await details.findByRole('alert')).toHaveTextContent('Employee details are temporarily unavailable.');
    replies['/employees/10'] = { ...people[0], employmentStatus: 'active',
        organizationHistory: { ...historyCalendar, items: [baselineHistory] } };
    await user.click(details.getByRole('button', { name: 'Retry details' }));
    expect(await details.findByText('Recorded baseline')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Transfer Ari Sample' })).not.toBeInTheDocument();
});

it('fills a read-only BUH code from the searched head employee and reloads the list', async () => {
    const noCode = { id: 14, employeeCode: null, fullName: 'Eli Sample', isActive: true };
    const replies = { '/org/buh': [], '/employees': [...people, noCode] };
    const get = stubReads(replies);
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async () => {
        const item = { id: 5, buhCode: '00123', headEmployee: people[0], status: 'Active', divisions: [] };
        replies['/org/buh'] = [item];
        return { data: { item } };
    });
    const user = userEvent.setup();
    open('buh');
    expect(await screen.findByText('No BUHs configured yet.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add BUH' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add BUH' }));
    const head = dialog.getByRole('combobox', { name: 'Head employee' });
    const code = dialog.getByRole('textbox', { name: 'Official BUH code' });
    // Head employee is the first field and receives focus.
    expect(dialog.getAllByRole('combobox')[0]).toBe(head);
    expect(head).toHaveFocus();
    expect(head.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(code).not.toHaveAttribute('readonly');
    expect(dialog.getByRole('combobox', { name: 'Status' })).toHaveValue('Active');
    const nameField = dialog.getByRole('textbox', { name: 'BUH name (optional)' });
    expect(nameField.closest('details')).not.toHaveAttribute('open');
    expect(nameField).not.toBeVisible();
    expect(head).toHaveValue('');
    await user.click(head);
    const choices = within(await dialog.findByRole('listbox', { name: 'Head employee' }));
    expect(choices.queryByRole('option', { name: 'Dana Sample' })).not.toBeInTheDocument();
    expect(choices.getByRole('option', { name: 'Eli Sample' })).toBeVisible();
    expect(choices.getByRole('option', { name: '00123 — Ari Sample' })).toBeVisible();
    expect(choices.getByRole('option', { name: 'SYN-002 — Bill Sample' })).toBeVisible();

    await user.type(head, 'bill');
    await vi.waitFor(() => expect(choices.getAllByRole('option').map(option => option.textContent))
        .toEqual(['SYN-002 — Bill Sample']));

    await user.clear(head);
    await user.type(head, '0012');
    await vi.waitFor(() => expect(choices.getAllByRole('option').map(option => option.textContent))
        .toEqual(['00123 — Ari Sample']));
    await user.click(choices.getByRole('option', { name: '00123 — Ari Sample' }));
    expect(head).toHaveValue('00123 — Ari Sample');
    expect(code).toHaveValue('00123');
    expect(code).toHaveAttribute('readonly');
    expect(code).toHaveAccessibleDescription('Filled from the head employee’s employee code.');
    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));

    const inserted = await screen.findByRole('row', { name: /00123.*Ari Sample/ });
    expect(within(inserted).getByRole('cell', { name: '—' })).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/org/buh', { buhCode: '00123', buhName: null, headEmployeeId: 10, status: 'Active' },
        { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    expect(get.mock.calls.filter(([path]) => path === '/org/buh')).toHaveLength(2);
});

it('blocks duplicate BUH heads and codes in Add BUH and releases a filled code for manual entry', async () => {
    const noCode = { id: 14, employeeCode: null, fullName: 'Eli Sample', isActive: true };
    const existing = [{ ...eastBuh, headEmployee: people[0] }, { ...westBuh, buhCode: 'SYN-002', headEmployee: null }];
    const replies = { '/org/buh': existing, '/employees': [...people, noCode] };
    stubReads(replies);
    const post = vi.spyOn(apiClient, 'post')
        .mockRejectedValueOnce(new ApiError('The selected employee is already the head of another BUH.', 409))
        .mockImplementationOnce(async () => {
            const item = { id: 6, buhCode: 'NEW-CODE', headEmployee: noCode, status: 'Active', divisions: [] };
            replies['/org/buh'] = [...existing, item];
            return { data: { item } };
        });
    const user = userEvent.setup();
    open('buh');

    await user.click(await screen.findByRole('button', { name: 'Add BUH' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add BUH' }));
    const head = dialog.getByRole('combobox', { name: 'Head employee' });
    const code = dialog.getByRole('textbox', { name: 'Official BUH code' });
    const pick = async name => {
        await user.click(head);
        const choices = within(await dialog.findByRole('listbox', { name: 'Head employee' }));
        await user.click(await choices.findByRole('option', { name }));
    };

    await user.click(head);
    const choices = within(await dialog.findByRole('listbox', { name: 'Head employee' }));
    const appointed = choices.getByRole('option', { name: '00123 — Ari Sample (already heads a BUH)' });
    expect(appointed).toHaveAttribute('aria-disabled', 'true');
    await user.click(appointed);
    expect(head).toHaveValue('');
    expect(code).toHaveValue('');

    await user.click(choices.getByRole('option', { name: 'SYN-002 — Bill Sample' }));
    expect(code).toHaveValue('SYN-002');
    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('That BUH code is already in use.');
    expect(post).not.toHaveBeenCalled();

    await pick('Search name or employee code');
    expect(head).toHaveValue('');
    expect(code).toHaveValue('');
    expect(code).not.toHaveAttribute('readonly');

    await pick('Eli Sample');
    expect(code).not.toHaveAttribute('readonly');
    await user.type(code, 'NEW-CODE');
    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The selected employee is already the head of another BUH.');
    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));
    expect(await screen.findByRole('button', { name: 'View NEW-CODE — Head: Eli Sample' })).toBeVisible();
    expect(post).toHaveBeenLastCalledWith('/org/buh', { buhCode: 'NEW-CODE', buhName: null, headEmployeeId: 14, status: 'Active' },
        { headers: { 'X-CSRF-Token': 'synthetic-token' } });
});

it('assigns from an unowned row and keeps the selected BUH on rejected or unconfirmed saves', async () => {
    const division = { ...eastDivision, buh: null, headEmployee: null };
    stubReads({ '/org/buh': [{ ...eastBuh, headEmployee: people[0] }], '/org/divisions': [division] });
    const put = vi.spyOn(apiClient, 'put')
        .mockRejectedValueOnce(new ApiError('This division is assigned to another BUH.', 409))
        .mockResolvedValueOnce({ data: { item: { ...division, buh: westBuh } } });
    const user = userEvent.setup();
    open('divisions');

    const assign = await screen.findByRole('button', { name: 'Assign BUH to East Division' });
    const row = within(assign.closest('tr'));
    expect(assign.getAttribute('aria-label')).toMatch(/^Assign BUH/);
    expect(row.getAllByRole('cell', { name: '—', exact: true })).toHaveLength(2);
    expect(row.getByRole('link', { name: 'View departments in East Division' })).toBeVisible();
    expect(screen.getByText(/Select a Parent BUH for unassigned Divisions/)).toBeVisible();
    await user.click(assign);
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Division' }));
    const parentBuh = dialog.getByLabelText('Parent BUH');
    expect(parentBuh).toHaveValue('');
    const option = within(parentBuh).getByRole('option', { name: 'TEST-EAST — Head: Ari Sample' });
    expect(option).toHaveValue('1');
    await user.selectOptions(parentBuh, option);
    expect(dialog.getByText('East Division')).toBeInTheDocument();
    expect(dialog.getByText('2 departments and 2 employees in this division.')).toBeInTheDocument();
    const save = dialog.getByRole('button', { name: 'Save Division' });
    expect(save).toBeDisabled();
    await user.click(dialog.getByRole('checkbox', { name: /I have verified this division/ }));
    await user.click(save);

    expect(await dialog.findByRole('alert')).toHaveTextContent('This division is assigned to another BUH.');
    expect(parentBuh).toHaveValue('1');
    expect(save).toBeEnabled();
    await user.click(save);
    expect(await dialog.findByRole('alert')).toHaveTextContent('The API did not confirm the division ownership.');
    expect(parentBuh).toHaveValue('1');
    expect(put).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenLastCalledWith('/org/divisions/3', {
        buhId: 1, expectedImpact: { departmentCount: 2, employeeCount: 2 },
    }, { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    expect(screen.queryByText('Division saved.')).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(assign).toHaveFocus();
    expect(row.getAllByRole('cell', { name: '—', exact: true })).toHaveLength(2);
});

it('disables Organization writes when required data cannot load', async () => {
    stubReads({
        '/org/buh': new ApiError('Organization relationships are not configured.', 503),
        '/employees': [],
    });
    open('buh');

    expect(await screen.findByRole('alert')).toHaveTextContent('Organization relationships are not configured.');
    expect(screen.queryByRole('button', { name: 'Add BUH' })).not.toBeInTheDocument();
    expect(screen.queryByText('No BUHs configured yet.')).not.toBeInTheDocument();
});

it('shows the employee API error until a retry loads records', async () => {
    const responses = {
        '/org/buh': [],
        '/org/divisions': [],
        '/org/departments': [],
        '/employees': new ApiError('Employee directory is temporarily unavailable.', 503),
    };
    stubReads(responses);
    const user = userEvent.setup();
    open('employees');

    expect(await screen.findByRole('alert')).toHaveTextContent('Employee directory is temporarily unavailable.');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('No employees found.')).not.toBeInTheDocument();

    responses['/employees'] = [people[0]];
    await user.click(screen.getByRole('button', { name: 'Retry loading records' }));
    expect(await screen.findByText(people[0].employeeCode, { selector: '.employee-identity__code' })).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('finds BUHs by BUH code, assigned head, or head employee code and drills into details from the API', async () => {
    const east = {
        ...eastBuh, headEmployee: people[0], headDivision: { id: 12, divisionName: 'Employment Division' },
        divisions: [{ ...eastDivision, employeeCount: 17 }, { id: 19, divisionName: 'Central Division' }],
    };
    const west = { ...westBuh, name: 'Coast Official', status: 'Inactive', headEmployee: people[2], headDivision: null, divisions: [coastDivision] };
    const responses = {
        '/org/buh': [east, west],
        '/org/buh/1': new ApiError('Details are temporarily unavailable.', 503),
        '/org/departments?buhId=1&divisionId=3': [design, review],
        '/employees?buhId=1&divisionId=3&departmentId=7': [people[0], ...Array.from({ length: 15 }, (_, index) => ({
            id: index + 50, fullName: 'Department sample ' + (index + 1),
        }))],
        '/employees': people,
    };
    const get = stubReads(responses);
    const user = userEvent.setup();
    open('buh');
    const active = await screen.findByRole('row', { name: /00123.*Ari Sample/ });
    expect(screen.getAllByRole('columnheader').map(heading => heading.textContent)).toEqual([
        'BUH Head Employee Code', 'Assigned BUH Head', 'Head’s Division', 'Status', 'Actions',
    ]);
    expect(screen.getByText('View BUH heads and their employment divisions.')).toBeVisible();
    expect(screen.getByText('Head’s Division shows the employee’s department-linked division.')).toBeVisible();
    expect(within(active).queryByRole('cell', { name: 'TEST-EAST', exact: true })).not.toBeInTheDocument();
    const activeCells = within(active).getAllByRole('cell');
    expect(activeCells).toHaveLength(5);
    expect(activeCells[0]).toHaveTextContent(/^00123$/);
    expect(within(active).queryByRole('cell', { name: 'East Unit', exact: true })).not.toBeInTheDocument();
    expect(within(active).getByRole('cell', { name: 'Ari Sample', exact: true })).toBeVisible();
    expect(within(active).getByRole('cell', { name: 'Employment Division', exact: true })).toBeVisible();
    expect(within(active).queryByText('East Division')).not.toBeInTheDocument();
    expect(within(active).queryByText('Central Division')).not.toBeInTheDocument();
    const inactive = screen.getByRole('row', { name: /Casey Sample.*Inactive/ });
    expect(within(inactive).getByRole('cell', { name: '—', exact: true })).toBeVisible();
    expect(within(inactive).queryByText('Coast Division')).not.toBeInTheDocument();
    const status = screen.getByRole('combobox', { name: 'Filter by status' });
    const search = screen.getByRole('searchbox', { name: 'BUH code, head name or employee code' });

    await user.selectOptions(status, 'Inactive');
    expect(active).not.toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Casey Sample.*Inactive/ })).toBeInTheDocument();
    await user.selectOptions(status, '');
    await user.type(search, 'coast official');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.queryByRole('row', { name: /Ari Sample|Casey Sample/ })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, '  test-east  ');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('row', { name: /Ari Sample/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Casey Sample/ })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, '  ari sample  ');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('row', { name: /Ari Sample/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Casey Sample/ })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, '00123');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('row', { name: /Ari Sample/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Casey Sample/ })).not.toBeInTheDocument();

    const view = screen.getByRole('button', { name: 'View TEST-EAST — Head: Ari Sample' });
    await user.click(view);
    const dialog = within(screen.getByRole('dialog', { name: 'BUH details' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Details are temporarily unavailable.');
    responses['/org/buh/1'] = east;
    await user.click(dialog.getByRole('button', { name: 'Retry' }));
    expect(await dialog.findByText('Ari Sample', { exact: true })).toBeInTheDocument();
    expect(dialog.getByText('BUH Code', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^TEST-EAST$/);
    expect(dialog.getByText('BUH Head Employee Code', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^00123$/);
    expect(dialog.getByText('Head’s Division', { selector: 'dt' }).nextElementSibling).toHaveTextContent('Employment Division');
    const assigned = within(dialog.getByRole('heading', { name: 'Assigned Divisions' }).nextElementSibling);
    expect(dialog.getByText('Owned Divisions', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^2$/);
    expect(assigned.getByText('East Division', { exact: true })).toBeVisible();
    expect(assigned.getByText('2 departments, 17 employees', { exact: true })).toBeVisible();
    expect(assigned.getByText('Central Division', { exact: true })).toBeVisible();
    expect(assigned.queryByText('Employment Division')).not.toBeInTheDocument();
    expect(dialog.getByRole('link', { name: 'View departments in East Division' }))
        .toHaveAttribute('href', '/dashboard/admin/organization/departments?buhId=1&divisionId=3');
    expect(dialog.getByRole('link', { name: 'View all departments' }))
        .toHaveAttribute('href', '/dashboard/admin/organization/departments?buhId=1');
    expect(dialog.getByRole('link', { name: 'View all employees' }))
        .toHaveAttribute('href', '/dashboard/admin/organization/employees?buhId=1');
    expect(get.mock.calls.filter(([path]) => path === '/org/buh/1')).toHaveLength(2);
    expect(dialog.getByText('East Unit', { exact: true })).toBeInTheDocument();
    expect(get.mock.calls.some(([path]) => path.startsWith('/org/departments?'))).toBe(false);
    await user.click(dialog.getByText('East Division', { exact: true }));
    const designSummary = await dialog.findByText('Design (S)', { exact: true });
    expect(dialog.queryByText('Support (L)')).not.toBeInTheDocument();
    await user.click(designSummary);
    const designBranch = within(designSummary.closest('details'));
    expect(await designBranch.findByText('Ari Sample')).toBeVisible();
    expect(designBranch.getByText('16 employees', { exact: true })).toBeVisible();
    expect(designBranch.queryByText('Bill Sample')).not.toBeInTheDocument();
    const departmentPagination = within(designBranch.getByRole('navigation', { name: 'Design (S) pagination' }));
    const previous = departmentPagination.getByRole('button', { name: /previous/i });
    const next = departmentPagination.getByRole('button', { name: /next/i });
    expect(previous).toBeDisabled();
    expect(designBranch.getByText('Department sample 14', { exact: true })).toBeVisible();
    expect(designBranch.queryByText('Department sample 15', { exact: true })).not.toBeInTheDocument();
    await user.click(next);
    expect(designBranch.getByText('Department sample 15', { exact: true })).toBeVisible();
    expect(designBranch.queryByText('Ari Sample')).not.toBeInTheDocument();
    expect(next).toBeDisabled();
    await user.click(previous);
    expect(designBranch.getByText('Ari Sample')).toBeVisible();
    await user.click(designSummary);
    expect(designBranch.queryByText('Ari Sample')).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Close BUH details' }));
    expect(view).toHaveFocus();
});

it('edits a BUH head and deactivates it through the API, then reloads the saved record', async () => {
    const east = { ...eastBuh, headEmployee: people[0], divisions: [eastDivision] };
    const responses = { '/org/buh': [east], '/employees': people.slice(1) };
    const get = stubReads(responses);
    const put = vi.spyOn(apiClient, 'put').mockImplementation(async () => {
        const item = { ...east, headEmployee: people[1], status: 'Inactive' };
        responses['/org/buh'] = [item];
        return { data: { item } };
    });
    const user = userEvent.setup();
    open('buh');

    await user.click(await screen.findByRole('button', { name: 'Edit TEST-EAST — Head: Ari Sample' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit BUH' }));
    const code = dialog.getByRole('textbox', { name: 'Official BUH code' });
    const head = dialog.getByRole('combobox', { name: 'Head employee' });
    expect(head).toHaveValue('00123 — Ari Sample');
    // An existing BUH keeps its saved code, even when its head changes.
    expect(code).toHaveValue('TEST-EAST');
    expect(code).toHaveAttribute('readonly');
    expect(code).toHaveAccessibleDescription('Existing BUH codes are kept to protect organization references.');
    await user.type(code, '-CHANGED');
    expect(code).toHaveValue('TEST-EAST');
    await user.click(head);
    const choices = within(await dialog.findByRole('listbox', { name: 'Head employee' }));
    // The current head stays selectable even though the employee list no longer includes it.
    expect(choices.getByRole('option', { name: '00123 — Ari Sample' })).toHaveAttribute('aria-selected', 'true');
    await user.click(choices.getByRole('option', { name: 'SYN-002 — Bill Sample' }));
    expect(head).toHaveValue('SYN-002 — Bill Sample');
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Status' }), 'Inactive');
    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));

    expect(await screen.findByRole('row', { name: /SYN-002.*Bill Sample.*Inactive/ })).toBeInTheDocument();
    expect(put).toHaveBeenCalledWith('/org/buh/1',
        { buhCode: 'TEST-EAST', buhName: null, headEmployeeId: 11, status: 'Inactive' },
        { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    expect(get.mock.calls.filter(([path]) => path === '/org/buh')).toHaveLength(2);
});

it('creates a division under an active BUH and refreshes the directory', async () => {
    const inactive = { id: 15, buhCode: 'INACTIVE-TEST', status: 'Inactive' };
    const responses = { '/org/buh': [eastBuh, inactive], '/org/divisions': [] };
    stubReads(responses);
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async () => {
        const item = { id: 51, divisionName: 'New Fixture Division', buh: eastBuh, departmentCount: 0, employeeCount: 0 };
        responses['/org/divisions'] = [item];
        return { data: { item } };
    });
    const user = userEvent.setup();
    open('divisions');
    await user.click(await screen.findByRole('button', { name: 'Add Division' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add Division' }));
    const parent = dialog.getByRole('combobox', { name: 'Parent BUH' });
    expect(within(parent).queryByRole('option', { name: /INACTIVE-TEST/ })).not.toBeInTheDocument();
    await user.type(dialog.getByRole('textbox', { name: 'Division name' }), 'New Fixture Division');
    await user.selectOptions(parent, '1');
    await user.click(dialog.getByRole('button', { name: 'Save Division' }));
    expect(post).toHaveBeenCalledWith('/org/divisions', { buhId: 1, divisionName: 'New Fixture Division' },
        { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    expect(await screen.findByRole('row', { name: /New Fixture Division/ })).toBeVisible();
});

it('edits a Division name without changing its existing BUH ownership', async () => {
    const replies = { '/org/buh': [eastBuh, westBuh], '/org/divisions': [eastDivision] };
    stubReads(replies);
    const put = vi.spyOn(apiClient, 'put').mockImplementation(async () => {
        const item = { ...eastDivision, divisionName: 'Updated East Division' };
        replies['/org/divisions'] = [item];
        return { data: { item } };
    });
    const user = userEvent.setup();
    open('divisions');

    await user.click(await screen.findByRole('button', { name: 'Edit East Division' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Division' }));
    expect(dialog.queryByRole('combobox', { name: 'Parent BUH' })).not.toBeInTheDocument();
    const name = dialog.getByRole('textbox', { name: 'Division name' });
    await user.clear(name);
    await user.type(name, 'Updated East Division');
    await user.click(dialog.getByRole('button', { name: 'Save Division' }));
    expect(put).toHaveBeenCalledWith('/org/divisions/3', { divisionName: 'Updated East Division' },
        { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    expect(await screen.findByRole('cell', { name: 'Updated East Division' })).toBeVisible();
});

it('deactivates a Division with a required reason and shows its saved status', async () => {
    const active = { ...eastDivision, status: 'active' };
    const replies = { '/org/buh': [eastBuh], '/org/divisions': [active] };
    stubReads(replies);
    const patch = vi.spyOn(apiClient, 'patch').mockImplementation(async (_path, body) => {
        const item = { ...active, status: body.status };
        replies['/org/divisions'] = [item];
        return { data: { item } };
    });
    const user = userEvent.setup();
    open('divisions');

    const row = await screen.findByRole('row', { name: /East Division/ });
    expect(within(row).getByText('Active')).toBeVisible();
    await user.click(within(row).getByRole('button', { name: 'Deactivate East Division' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Deactivate division' }));
    await user.click(dialog.getByRole('button', { name: 'Deactivate' }));
    expect(patch).not.toHaveBeenCalled();
    await user.type(dialog.getByRole('textbox', { name: /Reason/ }), 'Merged into Coast Division.');
    await user.click(dialog.getByRole('button', { name: 'Deactivate' }));
    expect(patch).toHaveBeenCalledWith('/org/divisions/3/status', { status: 'inactive', reason: 'Merged into Coast Division.' },
        { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    expect(await screen.findByText('Division deactivated.')).toBeVisible();
    const saved = await screen.findByRole('row', { name: /East Division/ });
    expect(within(saved).getByText('Inactive')).toBeVisible();
    expect(within(saved).getByRole('button', { name: 'Activate East Division' })).toBeVisible();
});

it('saves a BUH name and shows it in details outside the directory listing', async () => {
    const east = { ...eastBuh, name: null, headEmployee: people[0], divisions: [] };
    const replies = { '/org/buh': [east], '/employees': people };
    stubReads(replies);
    const put = vi.spyOn(apiClient, 'put').mockImplementation(async (_path, body) => {
        const item = { ...east, name: body.buhName };
        replies['/org/buh'] = [item];
        replies['/org/buh/1'] = item;
        return { data: { item } };
    });
    const user = userEvent.setup();
    open('buh');

    const row = await screen.findByRole('row', { name: /00123.*Ari Sample/ });
    await user.click(within(row).getByRole('button', { name: 'Edit TEST-EAST — Head: Ari Sample' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit BUH' }));
    await user.click(dialog.getByText('Additional Details'));
    await user.type(dialog.getByRole('textbox', { name: 'BUH name (optional)' }), '  Power Engineering ');
    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));
    expect(put).toHaveBeenCalledWith('/org/buh/1',
        { buhCode: 'TEST-EAST', buhName: 'Power Engineering', headEmployeeId: 10, status: 'Active' },
        { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    const view = await screen.findByRole('button', { name: 'View Power Engineering' });
    const saved = within(view.closest('tr'));
    expect(saved.queryByRole('cell', { name: 'Power Engineering', exact: true })).not.toBeInTheDocument();
    expect(saved.getByRole('button', { name: 'Edit Power Engineering' })).toBeVisible();
    await user.click(view);
    const details = within(await screen.findByRole('dialog', { name: 'BUH details' }));
    expect((await details.findByText('BUH Name', { selector: 'dt' })).nextElementSibling).toHaveTextContent(/^Power Engineering$/);
});

it('shows the inherited BUH and head for each department even when names match', async () => {
    const east = { ...eastBuh, name: 'East Unit' };
    const west = { ...westBuh, name: 'Coast Unit' };
    const unowned = { id: 5, divisionName: 'Unowned Division', buh: null };
    stubReads({
        '/org/buh': [east, west],
        '/org/divisions': [eastDivision, coastDivision, unowned],
        '/org/departments': [
            { ...design, departmentName: 'Shared Department', buh: east, headEmployee: people[0] },
            { ...support, departmentName: 'Shared Department', buh: west, headEmployee: { id: 12, fullName: 'Casey Sample' } },
            { ...review, division: unowned, buh: null, headEmployee: null },
        ],
    });
    open('departments');

    const eastRow = within(await screen.findByRole('row', { name: /Shared Department East Division/ }));
    const coastRow = within(screen.getByRole('row', { name: /Shared Department Coast Division/ }));
    const unownedRow = within(screen.getByRole('row', { name: /Unowned Division/ }));
    expect(screen.getByRole('columnheader', { name: 'BUH Head' })).toBeVisible();
    expect(eastRow.getByRole('cell', { name: 'East Unit' })).toBeVisible();
    expect(eastRow.getByRole('cell', { name: 'Ari Sample (00123)' })).toBeVisible();
    expect(coastRow.getByRole('cell', { name: 'Coast Unit' })).toBeVisible();
    expect(coastRow.getByRole('cell', { name: 'Casey Sample' })).toBeVisible();
    expect(unownedRow.getAllByRole('cell', { name: '—', exact: true })).toHaveLength(2);
});

it('offers only active divisions when adding a department', async () => {
    const retired = { id: 5, divisionName: 'Retired Division', buh: eastBuh, status: 'inactive' };
    stubReads({ '/org/buh': [eastBuh], '/org/divisions': [{ ...eastDivision, status: 'active' }, retired], '/org/departments': [] });
    const user = userEvent.setup();
    open('departments');
    await user.click(await screen.findByRole('button', { name: 'Add Department' }));
    const division = within(screen.getByRole('dialog', { name: 'Add Department' })).getByRole('combobox', { name: 'Division' });
    expect(within(division).getByRole('option', { name: 'East Division' })).toBeInTheDocument();
    expect(within(division).queryByRole('option', { name: 'Retired Division' })).not.toBeInTheDocument();
});


it('can save a BUH without a head and keeps an unconfirmed API response in the editor', async () => {
    const replies = { '/org/buh': [], '/employees': people };
    const get = stubReads(replies);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({ data: {} }).mockImplementationOnce(async () => {
        const item = { id: 8, buhCode: 'SYN-HEAD-PENDING', headEmployee: null, status: 'Active', divisions: [] };
        replies['/org/buh'] = [item];
        return { data: { item } };
    });
    const user = userEvent.setup();
    open('buh');

    await user.click(await screen.findByRole('button', { name: 'Add BUH' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add BUH' }));
    const code = dialog.getByRole('textbox', { name: 'Official BUH code' });
    await user.type(code, '   ');
    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Enter the official BUH code.');
    expect(post).not.toHaveBeenCalled();

    await user.clear(code);
    await user.type(code, 'SYN-HEAD-PENDING');
    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The API did not confirm the saved organization record.');
    expect(get.mock.calls.filter(([path]) => path === '/org/buh')).toHaveLength(1);
    expect(screen.queryByText('BUH saved.')).not.toBeInTheDocument();

    await user.click(dialog.getByRole('button', { name: 'Save BUH' }));
    const view = await screen.findByRole('button', { name: 'View SYN-HEAD-PENDING' });
    expect(within(view.closest('tr')).getAllByRole('cell')[0]).toHaveTextContent(/^—$/);
    expect(post).toHaveBeenLastCalledWith('/org/buh', {
        buhCode: 'SYN-HEAD-PENDING', buhName: null, headEmployeeId: null, status: 'Active',
    }, { headers: { 'X-CSRF-Token': 'synthetic-token' } });
    expect(get.mock.calls.filter(([path]) => path === '/org/buh')).toHaveLength(2);
});
