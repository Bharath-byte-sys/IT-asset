import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BuhSampleSubscriptions, filterSample } from '../src/modules/dashboard/BuhSampleSubscriptions.jsx';

const line = (key, departmentId, divisionId, amount, currency = 'INR') => ({ key, periodMonth: '2026-11', scenarioRef: 'S1',
    departmentId, departmentName: 'Dept ' + departmentId, divisionId, divisionName: 'Div ' + divisionId, buhId: 3, buhName: 'BUH 3',
    basis: 'percentage', amount, currency, isLocked: key === 'L1' });
const data = { dataClass: 'DEMO', available: true, scenarios: [{
    scenarioRef: 'S1', scenarioStatus: 'active', subscription: { id: 45, name: 'Fixture Suite', status: 'draft' },
    organization: { departmentId: null, departmentName: null }, approvalStatus: { status: 'approved', readOnly: true },
    months: [{ periodMonth: '2026-11', status: 'closed' }],
    lines: [line('L1', 2, 20, '100.50'), line('L2', 3, 30, '50.00'), line('L3', 3, 30, '5.00', 'USD')],
}] };

describe('BUH Subscriptions tab SAMPLE scenarios', () => {
    it('labels every sample figure and never calls it approved expenditure', () => {
        render(<BuhSampleSubscriptions data={data} filters={{}} showDivisionBreakdown/>);
        const section = screen.getByTestId('buh-sample-subscriptions');
        expect(within(section).getAllByText('SAMPLE').length).toBeGreaterThan(2);
        expect(screen.getByTestId('buh-sample-total')).toHaveTextContent('150.50');
        expect(screen.getByTestId('buh-sample-total')).toHaveTextContent('5.00');
        expect(section).toHaveTextContent('Approved (sample, read-only)');
        expect(section).toHaveTextContent('2026-11 locked');
        expect(section).not.toHaveTextContent('Approved posted amount');
        expect(screen.getByRole('heading', { name: 'Sample cost by Division' })).toBeInTheDocument();
    });

    it('applies the tab filters to the authorized sample lines', () => {
        expect(filterSample(data, { departmentId: '3' }).lines.map(row => row.key)).toEqual(['L2', 'L3']);
        expect(filterSample(data, { divisionId: '20' }).lines.map(row => row.key)).toEqual(['L1']);
        expect(filterSample(data, { month: '11' }).lines).toHaveLength(3);
        expect(filterSample(data, { month: '12' }).scenarios).toHaveLength(0);
        render(<BuhSampleSubscriptions data={data} filters={{ month: '12' }}/>);
        expect(screen.getByText('No sample scenarios for this selection.')).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Sample cost by Division' })).not.toBeInTheDocument();
    });
});
