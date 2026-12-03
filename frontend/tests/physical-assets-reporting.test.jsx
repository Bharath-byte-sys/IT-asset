import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { AssetReporting } from '../src/modules/physical-assets/AssetReporting.jsx';
import { assetReports } from '../src/modules/physical-assets/AssetReportingData.js';
import { fixtureAssetData } from './physical-asset.fixture.js';

it('offers all twelve reports and lets staff search, sort, filter and page sample results', async () => {
    const user = userEvent.setup();
    const data = fixtureAssetData();
    render(<AssetReporting page="reports" assets={data.assets} data={data} role="admin"/>);
    const report = screen.getByLabelText('Report', { exact: true });
    expect(within(report).getAllByRole('option').map(option => option.textContent)).toEqual([
        'Complete Asset Register', 'Employee-wise Asset Allocation', 'Department-wise Asset Report',
        'Division-wise Asset Report', 'BUH-wise Asset Report', 'Warranty Expiry Report',
        'Maintenance History', 'Asset Transfer History', 'Asset Disposal Report', 'Procurement Report',
        'Asset Aging Report', 'Asset Reconciliation Report',
    ]);
    expect(screen.getByText('AST-0001')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByText('AST-0001')).not.toBeInTheDocument();
    expect(screen.getByText('AST-0007')).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox'), 'SAMPLE-101');
    expect(screen.getByText('AST-0001')).toBeInTheDocument();
    expect(screen.queryByText('AST-0007')).not.toBeInTheDocument();
    await user.clear(screen.getByRole('searchbox'));
    await user.selectOptions(screen.getByLabelText('Sort direction'), 'desc');
    expect(screen.getByText('AST-0012')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Category', { exact: true }), 'Server');
    expect(screen.getByText('AST-0006')).toBeInTheDocument();
    expect(screen.queryByText('AST-0012')).not.toBeInTheDocument();
    await user.selectOptions(report, 'procurement');
    await user.type(screen.getByRole('searchbox'), 'replacement equipment');
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Excel CSV' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Print / PDF' })).toBeEnabled();
});

it('reconciles recorded results while preserving unverified inventory and scoped history', () => {
    const data = fixtureAssetData();
    const assets = data.assets.slice(0, 2);
    const verification = assetReports.find(report => report.id === 'reconciliation');
    const rows = verification.rows(assets, {
        stocktake: [{ assetId: assets[0].id, date: '2026-11-02', status: 'Discrepancy', observedLocation: 'Central Store' },
            { assetId: data.assets[4].id, date: '2026-11-03', status: 'Matched' }],
    });
    expect(rows.map(row => [row.id, row.verificationStatus])).toEqual([
        [assets[0].id, 'Discrepancy'], [assets[1].id, 'Not verified'],
    ]);
});

it('renders dashboard-only reporting for business users and uses the supplied scope', () => {
    const data = fixtureAssetData();
    data.assets = data.assets.map((asset, index) => ({ ...asset, department: index < 2 ? 'Fixture Engineering' : 'Fixture Support' }));
    render(<AssetReporting page="reports" assets={data.assets.slice(0, 2)} data={data} role="business_user"/>);
    expect(screen.queryByRole('combobox', { name: 'Report', exact: true })).not.toBeInTheDocument();
    expect(screen.getByText('Total Registered Assets').closest('dt').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByRole('heading', { name: 'Assets by Department' }).parentElement)
        .toHaveTextContent(data.assets[0].department);
    expect(screen.queryByText(data.assets[4].department)).not.toBeInTheDocument();
});


it('keeps mixed-currency dashboard and report values separate', async () => {
    const user = userEvent.setup();
    const data = fixtureAssetData();
    const original = data.assets[0];
    const assets = [
        { ...original, purchaseValue: 100000, currency: 'INR' },
        { ...original, id: 'USD-ASSET', purchaseValue: 500, currency: 'USD' },
    ];
    const { rerender } = render(<AssetReporting page="dashboard" assets={assets} data={data} role="admin"/>);
    const total = screen.getByText('Total Purchase Value').closest('dt').nextElementSibling;
    expect(total).toHaveTextContent('INR 1,00,000');
    expect(total).toHaveTextContent('USD 500');
    expect(screen.getByRole('heading', { name: 'Monthly Procurement Cost (INR)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Monthly Procurement Cost (USD)' })).toBeInTheDocument();

    rerender(<AssetReporting page="reports" assets={assets} data={data} role="admin"/>);
    await user.selectOptions(screen.getByLabelText('Report', { exact: true }), 'department');
    expect(screen.getByRole('columnheader', { name: 'Currency' })).toBeInTheDocument();
    expect(screen.getByText('USD 500')).toBeInTheDocument();
    expect(screen.getByText('INR 1,00,000')).toBeInTheDocument();
    expect(screen.getByRole('table').querySelectorAll('tbody tr')).toHaveLength(2);
});
