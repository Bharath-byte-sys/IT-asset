import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { apiClient } from '../src/api/client.js';
import { ManagerSelect } from '../src/modules/admin/organization/EmployeeEditorDialog.jsx';

const response = items => ({ data: { items } });
const candidate = { id: 142, fullName: 'Avery Manager', employeeCode: 'EMP-142' };
const candidateLabel = 'Avery Manager (EMP-142)';
const label = 'Reporting Manager';

it('opens the complete eligible list and searches within the same field by name, employee ID and email', async () => {
    const queries = ['Avery', 'EMP-142', 'avery@example.test'];
    const employees = Array.from({ length: 125 }, (_, index) => ({ id: index + 10, fullName: 'Employee ' + index }));
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (_path, { params }) => {
        if (!params.q) return response([...employees, candidate]);
        return response(queries.includes(params.q) ? [candidate] : []);
    });
    const handleSessionError = () => false;
    const onChange = vi.fn();
    const browser = userEvent.setup();
    function ManagerField({ initial = null }) {
        const [selected, setSelected] = useState(initial);
        return <ManagerSelect employeeId={9} selected={selected} onChange={choice => {
            onChange(choice);
            setSelected(choice);
        }} handleSessionError={handleSessionError}/>;
    }
    const first = render(<ManagerField/>);
    const field = screen.getByRole('combobox', { name: label });
    expect(screen.queryByLabelText(/Search reporting managers/i)).not.toBeInTheDocument();
    expect(field).toHaveAttribute('placeholder', 'Name, employee ID, or official email');
    await browser.click(field);
    await screen.findByRole('option', { name: candidateLabel });
    expect(screen.getAllByRole('option')).toHaveLength(126);
    expect(screen.queryByRole('button', { name: 'Show more choices' })).not.toBeInTheDocument();
    expect(get).toHaveBeenLastCalledWith('/employees/managers', {
        params: { q: undefined, page: undefined, excludeId: 9 }, signal: expect.any(AbortSignal),
    });

    for (const q of queries) {
        fireEvent.change(field, { target: { value: q } });
        await waitFor(() => expect(get).toHaveBeenLastCalledWith('/employees/managers', {
            params: { q, page: undefined, excludeId: 9 }, signal: expect.any(AbortSignal),
        }));
        await screen.findByRole('option', { name: candidateLabel });
        expect(screen.getAllByRole('option')).toHaveLength(1);
    }
    await browser.click(screen.getByRole('option', { name: candidateLabel }));
    expect(onChange).toHaveBeenLastCalledWith(candidate);
    expect(field).toHaveValue(candidateLabel);

    await browser.click(field);
    fireEvent.change(field, { target: { value: 'unmatched' } });
    expect(await screen.findByText('No matching reporting managers.')).toBeVisible();
    await browser.tab();
    expect(field).toHaveValue(candidateLabel);
    first.unmount();
    render(<ManagerField initial={onChange.mock.lastCall[0]}/>);
    const reopened = screen.getByRole('combobox', { name: label });
    expect(reopened).toHaveValue(candidateLabel);
    await browser.click(reopened);
    await browser.click(screen.getByRole('option', { name: 'Clear reporting manager' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(reopened).toHaveValue('');
});

it('shows loading and retry feedback and omits protected employee codes', async () => {
    const browser = userEvent.setup();
    let fail;
    const get = vi.spyOn(apiClient, 'get').mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
        .mockResolvedValueOnce(response([candidate]));
    render(<ManagerSelect employeeId={9} selected={null} onChange={vi.fn()} handleSessionError={() => false}
        employeeCodesHidden/>);
    const field = screen.getByRole('combobox', { name: label });
    expect(field).toHaveAttribute('placeholder', 'Name or official email');
    await browser.click(field);
    expect(screen.getByText('Loading choices...')).toBeVisible();
    await waitFor(() => expect(fail).toBeTypeOf('function'));
    fail(new Error('Reporting managers could not be loaded.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Reporting managers could not be loaded.');
    await browser.tab();
    expect(screen.getByRole('button', { name: 'Retry reporting manager' })).toHaveFocus();
    await browser.keyboard('{Enter}');
    expect(field).toHaveFocus();
    expect(await screen.findByRole('option', { name: 'Avery Manager', exact: true })).toBeVisible();
    expect(screen.queryByRole('option', { name: /EMP-142/ })).not.toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
});
