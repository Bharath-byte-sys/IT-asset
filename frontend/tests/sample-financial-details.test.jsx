import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { getFinancialDetails } from '../src/api/financial.api.js';
import { FinancialDetails } from '../src/modules/finance/FinancialDetails.jsx';

vi.mock('../src/api/financial.api.js', () => ({ getFinancialDetails: vi.fn() }));

test('shows SAMPLE term and renewal dates without a posted period or forecast', async () => {
    getFinancialDetails.mockResolvedValueOnce({
        current: null, history: [], invoiceTotals: [], renewalForecast: null,
        sample: {
            label: 'Fictional sample data', history: [], invoices: [],
            terms: [{ id: 84, planName: 'DEMO Development seats', billingCycle: 'monthly',
                startDate: '2026-10-15', billingStartDate: '2026-10-15', endDate: '2027-10-14',
                renewalDate: '2027-10-01', autoRenewal: false, renewalNoticeDays: 30 }],
        },
    });

    render(<FinancialDetails subscriptionId={47} subscriptionStatus="draft" hideSubscriptionFields/>);
    fireEvent.click(screen.getByRole('button', { name: 'Financial details' }));

    expect(await screen.findByText('No current posted financial period.')).toBeVisible();
    expect(screen.getByText('No renewal forecast recorded. Open Renewals to review the term.')).toBeVisible();
    const sample = within(screen.getByRole('region', { name: 'Sample financial records' }));
    expect(sample.getByRole('note')).toHaveTextContent('Fictional sample data');
    const summary = sample.getByText(/Term #84.*DEMO Development seats/u);
    fireEvent.click(summary);
    expect(sample.getByText('2027-10-01')).toBeVisible();
    expect(sample.getByText('2027-10-14')).toBeVisible();
    expect(sample.getByText('No', { exact: true })).toBeVisible();
    expect(sample.getByText('30', { exact: true })).toBeVisible();
});
