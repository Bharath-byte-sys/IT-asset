import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { PurchaseReadiness } from '../src/modules/admin/records/PurchaseReadiness.jsx';

const readiness = {
    complete: 1, total: 3, missing: 2,
    items: [
        { key: 'owner', label: 'Subscription owner', done: true, detail: 'Owner Name', owner: 'requester' },
        { key: 'price', label: 'Contract price confirmed', done: false, detail: 'No price recorded.', owner: 'finance' },
        { key: 'approvalPolicy', label: 'Purchase approval configured', done: false,
            detail: 'An IT Admin must configure purchase approval in Application Settings.', owner: 'admin' },
    ],
};

it('lists only missing items, with their owner, in the submission form', () => {
    render(<PurchaseReadiness readiness={readiness} missingOnly/>);
    const section = screen.getByRole('region', { name: 'Missing information and evidence' });
    const rows = within(section).getAllByRole('listitem');
    expect(rows.map(row => row.querySelector('.purchase-readiness__label').textContent))
        .toEqual(['Contract price confirmed', 'Purchase approval configured']);
    expect(within(section).getByText('Finance')).toBeVisible();
    expect(within(section).getByText('IT Admin')).toBeVisible();
    expect(within(section).getByText(/2 of 3 saved items are still missing/u)).toBeVisible();
});

it('shows nothing in the submission form when the saved checklist is complete', () => {
    const { container } = render(<PurchaseReadiness readiness={{ ...readiness, missing: 0, complete: 3 }} missingOnly/>);
    expect(container).toBeEmptyDOMElement();
});

it('keeps the full checklist in the detail view', () => {
    render(<PurchaseReadiness readiness={readiness}/>);
    expect(within(screen.getByRole('region', { name: 'Purchase readiness' })).getAllByRole('listitem')).toHaveLength(3);
});

it('starts the detail checklist collapsed with its saved completion count', () => {
    render(<PurchaseReadiness readiness={readiness} collapsible/>);
    const summary = screen.getByText('Purchase readiness \u00b7 1 of 3 complete', { exact: true });
    const disclosure = summary.closest('details');
    expect(disclosure).not.toHaveAttribute('open');
    expect(screen.getByText('Contract price confirmed')).not.toBeVisible();

    fireEvent.click(summary);
    expect(disclosure).toHaveAttribute('open');
    expect(within(screen.getByRole('region', { name: 'Purchase readiness' })).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('Contract price confirmed')).toBeVisible();
});
