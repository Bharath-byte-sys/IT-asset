import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { AssetReporting } from '../src/modules/physical-assets/AssetReporting.jsx';
import { assetReports } from '../src/modules/physical-assets/AssetReportingData.js';
import { fixtureAssetData } from './physical-asset.fixture.js';

it('offers all fourteen reports and lets staff search, sort, filter and page sample results', async () => {
    const user = userEvent.setup();
    const data = fixtureAssetData();
    render(<AssetReporting page="reports" assets={data.assets} data={data} role="admin"/>);
    const report = screen.getByLabelText('Report', { exact: true });
    expect(within(report).getAllByRole('option').map(option => option.textContent)).toEqual([
        'Complete Asset Register', 'Employee-wise Asset Allocation', 'Department-wise Asset Report',
        'Division-wise Asset Report', 'BUH-wise Asset Report', 'Warranty Expiry Report',
        'Active AMC Contracts', 'AMC Renewals Due', 'Maintenance History', 'Asset Transfer History', 'Asset Disposal Report', 'Procurement Report',
        'Asset Aging Report', 'Asset Reconciliation Report',
    ]);
    expect(screen.getByText('AST-0001')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Data Class', exact: true })).toBeNull();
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
        stocktake: [
            { id: '102', assetId: assets[0].id, date: '2026-11-02', verifiedAt: '2026-11-02T08:01:00.000Z',
                status: 'Mismatch', serialNumber: 'FINDING-SNAPSHOT', location: 'Original Registered Store',
                observedLocation: 'Central Store', verifiedBy: 'Fixture Account' },
            { id: '101', assetId: assets[0].id, date: '2026-11-02', verifiedAt: '2026-11-02T08:01:00.000Z', status: 'Missing' },
            { id: '100', assetId: assets[0].id, date: '2026-11-02', verifiedAt: '2026-11-02T08:00:00.000Z', status: 'Matched' },
            { assetId: data.assets[4].id, date: '2026-11-03', status: 'Matched' },
        ],
    });
    expect(rows.map(row => [row.id, row.verificationStatus])).toEqual([
        [assets[0].id, 'Mismatch'], [assets[1].id, 'Not verified'],
    ]);
    expect(rows[0]).toMatchObject({ serialNumber: 'FINDING-SNAPSHOT', location: 'Original Registered Store',
        observedLocation: 'Central Store', verifiedBy: 'Fixture Account' });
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
        { ...original, purchaseValue: 100000, bookValue: '1250.25', currency: 'INR' },
        { ...original, id: 'USD-ASSET', purchaseValue: 500, bookValue: '0.00', currency: 'USD', isSample: true },
    ];
    const { rerender } = render(<AssetReporting page="dashboard" assets={assets} data={data} role="admin"/>);
    const total = screen.getByText('Total Purchase Value').closest('dt').nextElementSibling;
    expect(total).toHaveTextContent('INR 1,00,000');
    expect(total).toHaveTextContent('USD 500');
    const metrics = within(screen.getByLabelText('Physical asset key performance indicators'));
    const book = metrics.getByText('Current Book Value', { exact: true }).closest('dt').nextElementSibling;
    expect(book).toHaveTextContent('INR 1,250.25');
    expect(book).toHaveTextContent('USD 0');
    expect(screen.getByRole('heading', { name: 'Monthly Procurement Cost (INR)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Monthly Procurement Cost (USD)' })).toBeInTheDocument();

    rerender(<AssetReporting page="reports" assets={assets} data={data} role="admin"/>);
    await user.selectOptions(screen.getByLabelText('Report', { exact: true }), 'department');
    expect(screen.getByRole('columnheader', { name: 'Currency' })).toBeInTheDocument();
    expect(screen.getByText('USD 500')).toBeInTheDocument();
    expect(screen.getByText('INR 1,00,000')).toBeInTheDocument();
    expect(screen.getByRole('table').querySelectorAll('tbody tr')).toHaveLength(2);
    expect(screen.getByText('INR 1,250.25')).toBeInTheDocument();
    expect(screen.getByText('USD 0')).toBeInTheDocument();

    const unknown = { ...assets[0], id: 'INR-UNPOSTED', purchaseValue: 200, bookValue: null };
    rerender(<AssetReporting page="reports" assets={[...assets, unknown]} data={data} role="admin"/>);
    const inr = screen.getByRole('row', { name: /INR\s*1,00,200/u });
    expect(within(inr).getByRole('cell', { name: 'N/A', exact: true })).toBeVisible();
    expect(screen.queryByText('INR 1,250.25', { exact: true })).toBeNull();
    expect(screen.getByText('USD 0', { exact: true })).toBeVisible();
});

it('reports saved cost-center transfer history without borrowing the current assignment', async () => {
    const data = fixtureAssetData();
    const asset = { ...data.assets[0], employee: 'Current Assignee', department: 'Current Department', status: 'Assigned' };
    data.records.transfers = [{ id: 'preview', assetId: asset.id, previousEmployee: 'Preview Custodian' }];
    const transfer = {
        id: 1, reference: 'TRF-000001', assetId: asset.recordId, assetCode: asset.id, transferType: 'department',
        previousEmployee: 'Original Custodian', previousDepartment: 'Original Department',
        newEmployee: null, newDepartment: null, transferDate: '2026-12-08', status: 'completed',
        history: [{ id: 10, fromStatus: 'approved', toStatus: 'completed', actorName: 'Fixture Approver', occurredAt: '2026-12-08T12:00:00Z' }],
    };
    render(<AssetReporting page="reports" assets={[asset]} data={data} role="it_manager"
        actions={{ listTransfers: async () => [transfer] }}/>);
    await userEvent.setup().selectOptions(screen.getByLabelText('Report', { exact: true }), 'transfer');
    const table = await screen.findByRole('table', { name: 'Asset Transfer History', exact: true });
    const row = within(table).getByRole('row', { name: /TRF-000001/u });
    expect(within(row).getAllByRole('cell', { name: 'Original Custodian', exact: true })).toHaveLength(2);
    expect(row).toHaveTextContent('Original Department');
    expect(row).toHaveTextContent('Fixture Approver');
    expect(row).not.toHaveTextContent(/Current Assignee|Current Department|Preview Custodian/u);
});

it('reports saved disposal values without substituting depreciation previews', async () => {
    const user = userEvent.setup();
    const data = fixtureAssetData();
    const [first, second, third, fourth] = data.assets;
    const assets = [
        { ...first, purchaseValue: '1000.00', bookValue: '612.50', accumulatedDepreciation: '387.50', currency: 'INR' },
        { ...second, purchaseValue: '500.00', bookValue: null, accumulatedDepreciation: null, currency: 'USD', isSample: true },
        { ...third, purchaseValue: '900.00', bookValue: '900.00', accumulatedDepreciation: '0.00', currency: 'EUR' },
        { ...fourth, purchaseValue: '700.00', bookValue: '550.00', accumulatedDepreciation: '150.00', currency: 'USD' },
    ];
    data.records.depreciation = [{ assetId: second.id, netBookValue: '9999.00', accumulated: '100.00', currency: 'USD' }];
    data.records.disposal = [{ assetId: 'UNSAVED-DISPOSAL', status: 'Draft' }];
    const disposals = [
        { id: 8, assetCode: first.id, currency: 'INR', registeredCurrency: 'INR', registeredPurchaseCost: '1000.00',
            postedAccumulatedDepreciation: '274.75', postedBookValue: '725.25',
            bookValue: '640.00', saleValue: '50.00', status: 'completed', disposalDate: '2026-12-07' },
        { id: 9, assetCode: second.id, currency: 'USD', registeredCurrency: 'USD', registeredPurchaseCost: '500.00',
            bookValue: '0.00', saleValue: '0.00', status: 'completed', disposalDate: '2026-12-08' },
        { id: 10, assetCode: third.id, currency: 'EUR', registeredCurrency: 'EUR', registeredPurchaseCost: '900.00',
            postedAccumulatedDepreciation: '0.00', postedBookValue: '900.00', status: 'completed', disposalDate: '2026-12-09' },
        { id: 11, assetCode: fourth.id, currency: 'GBP', registeredCurrency: 'USD', registeredPurchaseCost: '700.00',
            bookValue: '25.00', saleValue: '50.00', status: 'completed', disposalDate: '2026-12-09' },
        { id: 12, assetCode: 'OUTSIDE-FILTER', currency: 'INR', status: 'requested' },
    ];
    render(<AssetReporting page="reports" assets={assets} data={data} role="admin" actions={{ listDisposals: async () => disposals }}/>);
    await user.selectOptions(screen.getByLabelText('Report', { exact: true }), 'disposal');
    const report = within(await screen.findByRole('table', { name: 'Asset Disposal Report', exact: true }));
    const posted = within(report.getByRole('row', { name: new RegExp(first.id, 'u') }));
    expect(posted.getByRole('cell', { name: /INR\s*1,000/u })).toBeVisible();
    expect(posted.getByRole('cell', { name: /INR\s*725\.25/u })).toBeVisible();
    expect(posted.getByRole('cell', { name: /INR\s*274\.75/u })).toBeVisible();
    expect(posted.getByRole('cell', { name: /INR\s*640/u })).toBeVisible();
    const noLedger = within(report.getByRole('row', { name: new RegExp(second.id, 'u') }));
    expect(noLedger.getAllByRole('cell', { name: 'N/A', exact: true })).toHaveLength(2);
    expect(noLedger.getAllByRole('cell', { name: /^USD\s*0$/u })).toHaveLength(2);
    const zeroDepreciation = within(report.getByRole('row', { name: new RegExp(third.id, 'u') }));
    expect(zeroDepreciation.getByRole('cell', { name: /^EUR\s*0$/u })).toBeVisible();
    expect(zeroDepreciation.getAllByRole('cell', { name: /^EUR\s*900$/u })).toHaveLength(2);
    const mismatchedCurrency = within(report.getByRole('row', { name: new RegExp(fourth.id, 'u') }));
    expect(mismatchedCurrency.getAllByRole('cell', { name: 'N/A', exact: true })).toHaveLength(3);
    expect(mismatchedCurrency.getByRole('cell', { name: /^GBP\s*25$/u })).toBeVisible();
    expect(mismatchedCurrency.queryByRole('cell', { name: /700/u })).toBeNull();
    expect(report.queryByText('UNSAVED-DISPOSAL', { exact: true })).toBeNull();
    expect(report.queryByText('OUTSIDE-FILTER', { exact: true })).toBeNull();
    expect(report.queryByText(/9,999/u)).toBeNull();
});
