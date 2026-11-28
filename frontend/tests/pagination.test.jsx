import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { AdminDataTable } from '../src/modules/admin/records/AdminDataTable.jsx';

const columns = ['Name'];
function Listing({ count, filter, loading = false }) {
    return <AdminDataTable columns={columns} regionLabel="Records" paginationKey={filter} loading={loading}>
        {Array.from({ length: count }, (_, index) => <tr key={index}><td>Record {index + 1}</td></tr>)}
    </AdminDataTable>;
}

const pagination = () => within(screen.getByRole('navigation', { name: 'Pagination' }));
const visibleRecords = () => screen.queryAllByRole('cell').map(cell => cell.textContent);
const numberedPages = () => pagination().getAllByRole('button', { name: /^Page [0-9]+$/ })
    .map(button => Number(button.textContent));

it.each([0, 1, 7, 14, 15])('hides the entire footer for %i records', count => {
    const { container } = render(<Listing count={count}/>);
    expect(visibleRecords()).toHaveLength(count);
    expect(container.querySelector('.pagination')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument();
});

it.each([
    [16, [15, 1]],
    [30, [15, 15]],
    [31, [15, 15, 1]],
    [45, [15, 15, 15]],
    [46, [15, 15, 15, 1]],
    [126, [15, 15, 15, 15, 15, 15, 15, 15, 6]],
])('pages through all %i records with the correct remainder and button limits', async (count, pageSizes) => {
    const user = userEvent.setup();
    render(<Listing count={count}/>);
    const previous = pagination().getByRole('button', { name: 'Previous' });
    const next = pagination().getByRole('button', { name: 'Next' });
    const seen = [];

    for (const [index, size] of pageSizes.entries()) {
        const page = index + 1;
        const records = visibleRecords();
        const start = seen.length + 1;
        expect(records).toHaveLength(size);
        seen.push(...records);
        expect(screen.getByRole('status')).toHaveTextContent('Showing ' + start + '\u2013' + seen.length + ' of ' + count);
        expect(previous.disabled).toBe(page === 1);
        expect(next.disabled).toBe(page === pageSizes.length);
        expect(numberedPages()).toHaveLength(Math.min(3, pageSizes.length));
        expect(pagination().getByRole('button', { name: 'Page ' + page })).toHaveAttribute('aria-current', 'page');
        if (count === 126 && page === 1) expect(numberedPages()).toEqual([1, 2, 3]);
        if (count === 126 && page === 5) expect(numberedPages()).toEqual([4, 5, 6]);
        if (count === 126 && page === 9) expect(numberedPages()).toEqual([7, 8, 9]);
        if (!next.disabled) await user.click(next);
    }

    expect(seen).toEqual(Array.from({ length: count }, (_, index) => 'Record ' + (index + 1)));
    await user.click(previous);
    expect(pagination().getByRole('button', { name: 'Page ' + (pageSizes.length - 1) })).toHaveAttribute('aria-current', 'page');
});

it('retains the closest page after records are removed and resets on filter changes', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Listing count={46} filter="all"/>);
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1–15 of 46');
    expect(pagination().getByRole('button', { name: 'Previous' })).toBeDisabled();
    await user.click(pagination().getByRole('button', { name: 'Page 3' }));
    await user.click(pagination().getByRole('button', { name: 'Page 4' }));
    expect(screen.getAllByRole('cell')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Showing 46–46 of 46');
    expect(pagination().getByRole('button', { name: 'Next' })).toBeDisabled();

    rerender(<Listing count={31} filter="all"/>);
    expect(pagination().getByRole('button', { name: 'Page 3' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('cell', { name: 'Record 31' })).toBeVisible();

    rerender(<Listing count={46} filter="all"/>);
    expect(screen.getByRole('status')).toHaveTextContent('Showing 31–45 of 46');

    rerender(<Listing count={46} filter="changed"/>);
    expect(pagination().getByRole('button', { name: 'Page 1' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1–15 of 46');
});

it('recalculates the page count and resets the page when the result filter changes', async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(<Listing count={126} filter="all"/>);
    await user.click(pagination().getByRole('button', { name: 'Next' }));
    rerender(<Listing count={8} filter="narrow"/>);
    expect(visibleRecords()).toHaveLength(8);
    expect(container.querySelector('.pagination')).not.toBeInTheDocument();
    rerender(<Listing count={20} filter="broad"/>);
    expect(numberedPages()).toEqual([1, 2]);
    expect(pagination().getByRole('button', { name: 'Page 1' })).toHaveAttribute('aria-current', 'page');
    await user.click(pagination().getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('status')).toHaveTextContent('Showing 16\u201320 of 20');
    rerender(<Listing count={126} filter="all"/>);
    expect(pagination().getByRole('button', { name: 'Page 1' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1\u201315 of 126');
});

it('sets the table as busy and hides pagination while loading', () => {
    const { container, rerender } = render(<Listing count={16} loading/>);
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelector('.pagination')).not.toBeInTheDocument();
    rerender(<Listing count={16}/>);
    expect(screen.getByRole('table')).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1\u201315 of 16');
});
