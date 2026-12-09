import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { apiClient } from '../src/api/client.js';

vi.mock('../src/services/auth.service', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

const user = { id: '15', email: 'head@example.test', displayName: 'Fixture Account', role: 'business_user' };
const dashboardPath = '/dashboards/business-user';
const scope = {
    grants: [{ level: 'buh', id: 28, name: 'Fixture Business Unit' }],
    divisions: [{ id: 31, name: 'Design' }, { id: 32, name: 'Projects' }],
    departments: [{ id: 41, name: 'Architecture', divisionId: 31 }, { id: 42, name: 'Planning', divisionId: 32 }],
};
const subscriptionReport = {
    reporting: { currency: null, financialYearStartMonth: null },
    expenditure: { status: 'unavailable' },
    activeSubscriptions: { status: 'unavailable' },
};
const counts = (total, assigned, available, repair) =>
    ({ totalAssets: total, assignedAssets: assigned, availableAssets: available, underRepairAssets: repair });
const sampleAsset = {
    id: 1, assetCode: 'LAP-0001', assetName: 'Fixture Laptop', serialNumber: 'DEMO-LAP-1', status: 'assigned', isSample: true,
    categoryName: 'Laptop', manufacturerName: 'Fixture Make', modelName: 'Model S', departmentName: 'Architecture',
    warrantyEndDate: null, warrantyStatus: 'not_recorded', currency: 'INR', purchaseCost: '68000.00', netBookValue: null,
    assignment: { employeeName: 'Fixture Holder', isTest: true },
};
const officialAsset = {
    id: 2, assetCode: 'IT-000001', assetName: 'Office Monitor', serialNumber: 'SN-1', status: 'available', isSample: false,
    categoryName: 'Monitor', manufacturerName: 'Fixture Make', modelName: 'View 24', departmentName: 'Planning',
    warrantyEndDate: '2026-12-20', warrantyStatus: 'expiring', currency: 'INR', purchaseCost: '15000.00', netBookValue: null,
    assignment: null,
};

function assetReport({ official = [], sample = [sampleAsset] } = {}) {
    function totals(assets, field) {
        const currencies = [...new Set(assets.map(asset => asset.currency))];
        return currencies.map(currency => ({
            currency, amount: assets.filter(asset => asset.currency === currency)
                .reduce((amount, asset) => amount + Number(asset[field]), 0).toFixed(2),
        }));
    }

    function summarize(assets) {
        const amountAssets = assets.filter(asset => asset.netBookValue != null);
        const hasValues = assets.length > 0 && amountAssets.length === assets.length;
        const expiring = assets.filter(asset => asset.warrantyStatus === 'expiring');
        return {
            kpis: {
                ...counts(assets.length, assets.filter(asset => asset.status === 'assigned').length,
                    assets.filter(asset => asset.status === 'available').length, 0),
                warrantyExpiringSoon: expiring.length,
                warrantyNotRecorded: assets.filter(asset => !asset.warrantyEndDate).length,
                procurementCost: totals(assets, 'purchaseCost'),
                netBookValue: { status: hasValues ? 'available' : 'not_available', amounts: hasValues ? totals(assets, 'netBookValue') : [],
                    assetsWithDepreciation: amountAssets.length, assetsInScope: assets.length },
            },
            charts: {
                categories: assets.length ? [{ id: 5, name: assets[0].categoryName, count: assets.length }] : [],
                departments: assets.length ? [{ id: 42, name: assets[0].departmentName, count: assets.length }] : [],
                divisions: assets.length ? [{ id: 32, name: 'Projects', count: assets.length }] : [],
                monthlyProcurement: totals(assets, 'purchaseCost').map(value => ({ ...value, month: '2026-10' })),
                acquisitionTrend: assets.length ? [{ month: '2026-10', count: assets.length }] : [],
                warrantyExpiryTrend: expiring.length ? [{ month: '2026-12', count: expiring.length }] : [],
                maintenanceExpenditure: [],
            },
            reports: {
                employeeAllocation: assets.filter(asset => asset.assignment).map(asset => ({ ...asset, ...asset.assignment })),
                departmentInventory: [], divisionInventory: [], buhInventory: [],
                procurement: assets.map(asset => ({ ...asset, purchaseDate: '2026-10-01' })), assets,
            },
        };
    }

    return {
        status: official.length ? 'ready' : 'empty', asOf: '2026-12-04', warrantyWarningDays: 30,
        operational: summarize([...official, ...sample]), official: summarize(official),
        sample: { label: 'SAMPLE / TEST', counts: counts(sample.length, sample.length, 0, 0), assets: sample, summary: summarize(sample) },
    };
}

function openDashboard(getAssets = () => assetReport(), path = '/dashboard/business-user') {
    const assetRequests = [];
    vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/auth/me') return { data: { user, passwordChangeRequired: false } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'fixture-csrf' } };
        if (path === dashboardPath)
            return { data: { user, capabilities: ['dashboard.business_user.view'], organizationScopeConfigured: true } };
        if (path === dashboardPath + '/scope') return { data: scope };
        const url = new URL(path, 'https://fixture.test');
        if (url.pathname === dashboardPath + '/report') return { data: subscriptionReport };
        if (url.pathname === dashboardPath + '/physical-assets') {
            const filters = Object.fromEntries(url.searchParams);
            assetRequests.push(filters);
            return { data: getAssets(filters) };
        }
        throw new Error('Unexpected API request ' + path);
    });
    vi.spyOn(apiClient, 'post').mockImplementation(async path => {
        throw new Error('The business dashboard must not write: ' + path);
    });
    render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    return { assetRequests };
}

async function openAssetsTab(browser) {
    const tab = await screen.findByRole('tab', { name: 'Physical Assets' });
    expect(screen.getByRole('tab', { name: 'Subscriptions' })).toHaveAttribute('aria-selected', 'true');
    await browser.click(tab);
    expect(tab).toHaveAttribute('aria-selected', 'true');
    await screen.findByRole('heading', { name: 'Asset summary' });
    return screen.getByRole('tabpanel', { name: 'Physical Assets' });
}

it('loads physical assets only when the tab opens and shows one inventory summary', async () => {
    const browser = userEvent.setup();
    const { assetRequests } = openDashboard();
    await screen.findByText('No verified expenditure data available.');
    expect(assetRequests).toEqual([]);
    const panel = await openAssetsTab(browser);
    expect(assetRequests).toEqual([{}]);

    const metric = title => within(panel).getByRole('heading', { name: title, level: 3 }).closest('.buh-metric');
    expect(within(metric('Total Assets')).getByText('1')).toBeVisible();
    expect(within(metric('Assigned Assets')).getByText('1')).toBeVisible();
    expect(metric('Total Procurement Cost')).toHaveTextContent('68,000.00');
    expect(within(metric('Current Net Book Value')).getByText(/^(?:N\/A|Not available)$/u)).toBeVisible();
    expect(within(metric('Assets Nearing Warranty Expiry')).getByText(/Within 30 days/u)).toBeVisible();
    expect(within(panel).getByRole('heading', { name: 'Asset Category Distribution' })).toBeVisible();
    expect(within(panel).getByRole('heading', { name: 'Employee-wise Asset Allocation' })).toBeVisible();
    const inventory = within(panel).getByRole('table', { name: 'Asset Inventory', exact: true });
    const asset = within(inventory).getByRole('row', { name: /LAP-0001/u });
    expect(within(asset).getByRole('cell', { name: 'N/A', exact: true })).toBeVisible();
    expect(within(panel).queryByText(/Illustrative data|Sample \/ test assets in scope|Official asset summary/iu)).toBeNull();
});

it('uses the operational scope for both asset classifications and keeps book values by currency', async () => {
    const browser = userEvent.setup();
    openDashboard(() => assetReport({
        official: [{ ...officialAsset, currency: 'USD', netBookValue: '750.25' }],
        sample: [{ ...sampleAsset, netBookValue: '0.00' }],
    }));
    const panel = await openAssetsTab(browser);
    const metric = title => within(panel).getByRole('heading', { name: title, level: 3 }).closest('.buh-metric');
    expect(within(metric('Total Assets')).getByText('2')).toBeVisible();
    expect(within(metric('Assigned Assets')).getByText('1')).toBeVisible();
    expect(within(metric('Available Assets')).getByText('1')).toBeVisible();
    expect(metric('Total Procurement Cost')).toHaveTextContent('15,000.00');
    expect(metric('Total Procurement Cost')).toHaveTextContent('68,000.00');
    expect(metric('Current Net Book Value')).toHaveTextContent('750.25');
    expect(metric('Current Net Book Value')).toHaveTextContent(/(?:INR|\u20b9)\s*0\.00/u);
    const procurement = within(panel).getByRole('table', { name: 'Hardware Procurement Expenditure' });
    expect(within(procurement).getByText('LAP-0001', { exact: true })).toBeVisible();
    expect(within(procurement).getByText('IT-000001', { exact: true })).toBeVisible();
    expect(within(panel).queryByRole('combobox', { name: 'Data scope' })).toBeNull();
    expect(within(panel).queryByText(/Illustrative data|SAMPLE \/ TEST/u)).toBeNull();
});

it('preserves the empty state when the authorized scope contains no assets', async () => {
    const browser = userEvent.setup();
    openDashboard(() => assetReport({ official: [], sample: [] }));
    const panel = await openAssetsTab(browser);
    const total = within(panel).getByRole('heading', { name: 'Total Assets', level: 3 }).closest('.buh-metric');
    expect(within(total).getByText('0')).toBeVisible();
    expect(within(panel).queryByRole('heading', { name: 'Asset Category Distribution' })).toBeNull();
});

it('shows warranty warnings and missing book values from the API', async () => {
    const browser = userEvent.setup();
    const noWarranty = { ...officialAsset, id: 3, assetCode: 'IT-000002', warrantyEndDate: null, warrantyStatus: 'not_recorded' };
    openDashboard(() => assetReport({ official: [officialAsset, noWarranty], sample: [] }));
    const panel = await openAssetsTab(browser);
    expect(within(panel).queryByRole('heading', { name: 'Sample / test assets in scope' })).not.toBeInTheDocument();
    const warranty = within(panel).getByRole('heading', { name: 'Assets Nearing Warranty Expiry' }).closest('.buh-metric');
    expect(warranty).toHaveTextContent('1');
    expect(warranty).toHaveTextContent('Warranty not recorded for 1 asset.');
    // The PRD lists five reports; the extra per-asset warranty list is gone (warranty is covered by the KPI and trend).
    expect(within(panel).queryByRole('heading', { name: 'Assets and warranty' })).not.toBeInTheDocument();
    expect(within(within(panel).getByRole('group', { name: 'Warranty Expiry Trend chart' })).getByText('Dec 2026')).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Current Net Book Value' }).closest('.buh-metric'))
        .toHaveTextContent('0 of 2 recorded');
    for (const title of ['Asset Category Distribution', 'Department-wise Asset Count', 'Division-wise Asset Count',
        'Monthly Procurement Cost', 'Asset Acquisition Trend', 'Warranty Expiry Trend', 'Maintenance Expenditure',
        'Employee-wise Asset Allocation', 'Department-wise Asset Inventory', 'Division-wise Asset Inventory',
        'BUH-wise Asset Inventory', 'Hardware Procurement Expenditure']) {
        expect(within(panel).getByRole('heading', { name: title })).toBeVisible();
    }
});

it('is read-only and sends only server-provided scope filters', async () => {
    const browser = userEvent.setup();
    const { assetRequests } = openDashboard();
    const panel = await openAssetsTab(browser);
    expect(within(panel).getByRole('button', { name: 'Reset', exact: true })).toBeVisible();
    expect(within(panel).getByRole('button', { name: 'Apply', exact: true })).toBeVisible();
    expect(within(panel).queryByRole('button', { name: /add|edit|assign|transfer|register|return|delete/iu })).not.toBeInTheDocument();
    expect(within(panel).getByText(/View only/u)).toBeVisible();

    await browser.selectOptions(within(panel).getByLabelText('Division'), '32');
    expect(within(within(panel).getByLabelText('Department')).queryByRole('option', { name: 'Architecture' })).not.toBeInTheDocument();
    await browser.selectOptions(within(panel).getByLabelText('Department'), '42');
    await browser.click(within(panel).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(assetRequests.at(-1)).toEqual({ divisionId: '32', departmentId: '42' }));

    // Filters survive switching tabs; the panel is not refetched.
    await browser.click(screen.getByRole('tab', { name: 'Subscriptions' }));
    await browser.click(screen.getByRole('tab', { name: 'Physical Assets' }));
    expect(within(panel).getByLabelText('Department')).toHaveValue('42');
    expect(assetRequests).toHaveLength(2);
});

it('supports keyboard navigation between the two tabs only', async () => {
    const browser = userEvent.setup();
    openDashboard();
    const subscriptions = await screen.findByRole('tab', { name: 'Subscriptions' });
    subscriptions.focus();
    await browser.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Physical Assets' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Physical Assets' })).toHaveAttribute('aria-selected', 'true');
    await browser.keyboard('{ArrowRight}');
    expect(subscriptions).toHaveFocus();
});

it('refuses a response without the operational scope', async () => {
    const browser = userEvent.setup();
    openDashboard(() => {
        const report = assetReport();
        delete report.operational;
        return report;
    });
    await browser.click(await screen.findByRole('tab', { name: 'Physical Assets' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The physical asset report could not be loaded.');
    expect(screen.queryByText('LAP-0001')).not.toBeInTheDocument();
});

it('opens the MySQL-backed Physical Assets tab from its own URL, not the old preview page', async () => {
    const { assetRequests } = openDashboard(() => assetReport(), '/dashboard/business-user/physical-assets/dashboard');
    const tab = await screen.findByRole('tab', { name: 'Physical Assets' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    await screen.findByRole('heading', { name: 'Asset summary' });
    expect(assetRequests).toEqual([{}]);
    expect(screen.queryByText(/later milestone/iu)).not.toBeInTheDocument();
    // The header no longer carries a second Physical Assets link to the retired preview page.
    expect(screen.queryByRole('link', { name: 'Physical Assets' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your access' })).not.toBeInTheDocument();
});
