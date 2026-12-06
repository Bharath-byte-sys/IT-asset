import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { UnverifiedAllocationPreview } from '../src/modules/cost-allocation/CostAllocationResults.jsx';

const base = {
    label: 'UNVERIFIED / NOT POSTED', verified: false, posted: false, month: '2026-12', currency: 'INR',
    monthlyAmount: '590.00', basis: 'imported_workbook', billingCycle: 'yearly',
};

describe('UnverifiedAllocationPreview', () => {
    it('labels the estimated department split as unverified and not posted', () => {
        render(<UnverifiedAllocationPreview estimate={{ ...base, allocation: {
            basis: 'rule', method: 'dedicated', ruleId: 'r1', unattributedAmount: '0.00', issue: null,
            lines: [{ departmentId: 13, departmentName: 'Research & Development (S)', divisionName: 'Power Engineering (S)',
                buhName: 'BUH 3', percentage: '100.0000', amount: '590.00' }],
        } }}/>);
        const card = screen.getByTestId('unverified-allocation-preview');
        expect(within(card).getByText('UNVERIFIED / NOT POSTED')).toBeInTheDocument();
        expect(card).toHaveTextContent('excluded from official reports and the BUH Dashboard');
        expect(card).toHaveTextContent('Saved allocation rule (Dedicated subscription)');
        const row = within(card).getByRole('row', { name: /Research & Development/u });
        expect(row).toHaveTextContent('100.00%');
        expect(row).toHaveTextContent('590');
    });

    it('explains organization-wide estimates without inventing a department', () => {
        render(<UnverifiedAllocationPreview estimate={{ ...base, monthlyAmount: '107428.67', allocation: {
            basis: 'owning_department', method: null, ruleId: null, unattributedAmount: '107428.67',
            issue: 'NO_OWNING_DEPARTMENT', lines: [],
        } }}/>);
        const card = screen.getByTestId('unverified-allocation-preview');
        expect(within(card).queryByRole('table')).not.toBeInTheDocument();
        expect(card).toHaveTextContent('Organization-wide or unassigned');
    });
});
