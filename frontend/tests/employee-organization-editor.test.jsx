import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { employeesApi } from '../src/api/employees.api.js';
import { organizationApi } from '../src/api/organization.api.js';
import { EmployeeEditorDialog } from '../src/modules/admin/organization/EmployeeEditorDialog.jsx';

const east = { id: 1, buhName: 'East' };
const west = { id: 2, buhName: 'West' };
const products = { id: 11, divisionName: 'Products', buh: east };
const services = { id: 12, divisionName: 'Services', buh: east };
const studio = { id: 13, divisionName: 'Studio', buh: west };
const engineering = { id: 21, departmentName: 'Engineering', buh: east, division: products };
const support = { id: 22, departmentName: 'Support', buh: east, division: services };
const design = { id: 23, departmentName: 'Design', buh: west, division: studio };
const organization = { buhs: [east, west], divisions: [products, services, studio], departments: [engineering, support, design] };
const employee = { id: 91, employeeCode: 'FIX-91', fullName: 'Fixture Employee', workEmail: 'fixture@example.test',
    buh: east, division: products, department: engineering, reportingManager: { id: 10, fullName: 'Fixture manager' }, isActive: true };

function open(record, defaults = {}) {
    const onSaved = vi.fn();
    render(<EmployeeEditorDialog employee={record} organization={organization} organizationReady defaults={defaults}
        handleSessionError={() => false} onClose={() => {}} onSaved={onSaved}/>);
    const dialog = within(screen.getByRole('dialog'));
    return { dialog, onSaved, user: userEvent.setup(), select: name => dialog.getByRole('combobox', { name, exact: true }) };
}

beforeEach(() => {
    vi.spyOn(employeesApi, 'managers').mockResolvedValue({ items: [] });
});

it('derives parents for a department selected first and clears incompatible children on BUH or Division change', async () => {
    const { dialog, select, user } = open();
    await user.selectOptions(select('Department'), '21');
    expect(select('BUH')).toHaveValue('1');
    expect(select('Division')).toHaveValue('11');
    await user.selectOptions(select('Division'), '12');
    expect(select('Department')).toHaveValue('');
    expect(within(select('Department')).queryByRole('option', { name: /Engineering/u })).toBeNull();
    await user.selectOptions(select('Department'), '22');
    await user.selectOptions(select('BUH'), '2');
    expect(select('Division')).toHaveValue('');
    expect(select('Department')).toHaveValue('');
    expect(within(select('Division')).queryByRole('option', { name: 'Products' })).toBeNull();
    expect(within(select('Department')).queryByRole('option', { name: /Support/u })).toBeNull();
    await user.selectOptions(select('Division'), '13');
    await user.selectOptions(select('Department'), '23');
    await user.type(dialog.getByLabelText('Employee ID'), 'FIX-92');
    await user.type(dialog.getByLabelText('Employee Name'), 'New Fixture');
    await user.type(dialog.getByLabelText('Official Email'), 'new-fixture@example.test');
    const add = vi.spyOn(employeesApi, 'add').mockResolvedValue({ id: 92 });
    await user.click(dialog.getByRole('button', { name: 'Save employee' }));
    expect(add).toHaveBeenCalledWith(expect.objectContaining({
        employeeCode: 'FIX-92', buhId: 2, divisionId: 13, departmentId: 23,
    }));
});

it('loads saved organization and manager, reviews a changed path, and retains both on Previous', async () => {
    vi.spyOn(organizationApi, 'getEmployeeOrganizationHistory').mockResolvedValue({
        items: [], currentDate: '2026-12-09', earliestEffectiveDate: '2026-12-01',
    });
    const edit = vi.spyOn(employeesApi, 'edit').mockResolvedValue({ id: 91 });
    const { dialog, select, user, onSaved } = open(employee);
    expect(select('BUH')).toHaveValue('1');
    expect(select('Division')).toHaveValue('11');
    expect(select('Department')).toHaveValue('21');
    expect(select('Reporting Manager')).toHaveValue('Fixture manager');
    await user.selectOptions(select('BUH'), '2');
    await user.selectOptions(select('Division'), '13');
    await user.selectOptions(select('Department'), '23');
    const date = await dialog.findByLabelText('Effective date');
    expect(date).toHaveValue('2026-12-09');
    fireEvent.change(date, { target: { value: '2026-12-07' } });
    await user.type(dialog.getByLabelText('Transfer reason'), 'Cover the design team');
    await user.click(dialog.getByRole('button', { name: 'Review organization change' }));
    expect(edit).not.toHaveBeenCalled();
    expect(dialog.getByRole('heading', { name: 'Review organization change' })).toHaveFocus();
    expect(dialog.getByText('Design', { exact: true })).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Previous' }));
    expect(select('Department')).toHaveValue('23');
    expect(select('Reporting Manager')).toHaveValue('Fixture manager');
    expect(dialog.getByLabelText('Effective date')).toHaveValue('2026-12-07');
    await user.click(dialog.getByRole('button', { name: 'Review organization change' }));
    await user.click(dialog.getByRole('button', { name: 'Confirm transfer and save' }));
    expect(edit).toHaveBeenCalledWith(91, expect.objectContaining({
        fullName: 'Fixture Employee', reportingManagerId: 10, buhId: 2, divisionId: 13,
        departmentId: 23, expectedDepartmentId: 21, effectiveDate: '2026-12-07', reason: 'Cover the design team',
    }));
    expect(onSaved).toHaveBeenCalled();
});

it('uses the normal profile save when the organization is unchanged', async () => {
    const edit = vi.spyOn(employeesApi, 'edit').mockResolvedValue({ id: 91 });
    const history = vi.spyOn(organizationApi, 'getEmployeeOrganizationHistory');
    const { dialog, user } = open(employee);
    await user.type(dialog.getByLabelText('Designation'), 'Engineer');
    await user.click(dialog.getByRole('button', { name: 'Save employee' }));
    expect(edit).toHaveBeenCalledWith(91, {
        fullName: 'Fixture Employee', workEmail: 'fixture@example.test', designation: 'Engineer', reportingManagerId: 10,
    });
    expect(history).not.toHaveBeenCalled();
});
