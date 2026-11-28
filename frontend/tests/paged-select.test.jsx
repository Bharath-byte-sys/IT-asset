import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { PagedSelect } from '../src/components/common/PagedSelect.jsx';

it('keeps an existing choice when a later search finishes before a superseded request', async () => {
    const pending = new Map();
    const response = items => ({ items, pagination: { page: 1, hasNext: false } });
    const load = vi.fn((signal, { q }) => {
        if (!q) return Promise.resolve(response([{ id: 2, name: 'First page' }]));
        return new Promise(resolve => { pending.set(q, { signal, resolve }); });
    });
    render(<PagedSelect label="Employee" selected={{ id: 1, name: 'Saved employee' }}
        load={load} onChange={vi.fn()}/>);

    await screen.findByRole('option', { name: 'First page' });
    const search = screen.getByRole('searchbox', { name: 'Search employee' });
    fireEvent.change(search, { target: { value: 'older' } });
    await waitFor(() => expect(pending.has('older')).toBe(true));
    fireEvent.change(search, { target: { value: 'newer' } });
    await waitFor(() => expect(pending.has('newer')).toBe(true));
    expect(pending.get('older').signal.aborted).toBe(true);
    await act(async () => {
        pending.get('newer').resolve(response([{ id: 3, name: 'Newest result' }]));
        pending.get('older').resolve(response([{ id: 4, name: 'Superseded result' }]));
    });

    expect(screen.getByRole('option', { name: 'Newest result' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Superseded result' })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Employee' })).toHaveValue('1');
});
