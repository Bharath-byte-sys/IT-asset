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
    const officialCounts = counts(official.length, 0, official.length, 0);
    return {
        status: official.length ? 'ready' : 'empty', asOf: '2026-12-04', warrantyWarningDays: 30,
        official: {
            kpis: {
                ...officialCounts,
                warrantyExpiringSoon: official.filter(asset => asset.warrantyStatus === 'expiring').length,
                warrantyNotRecorded: official.filter(asset => !asset.warrantyEndDate).length,
                procurementCost: official.length ? [{ currency: 'INR', amount: '15000.00' }] : [],
                netBookValue: { status: 'not_available', amounts: [], assetsWithDepreciation: 0, assetsInScope: official.length },
            },
            charts: {
                categories: official.length ? [{ id: 5, name: 'Monitor', count: 1 }] : [],
                departments: official.length ? [{ id: 42, name: 'Planning', count: 1 }] : [],
                divisions: official.length ? [{ id: 32, name: 'Projects', count: 1 }] : [],
                monthlyProcurement: official.length ? [{ month: '2026-10', currency: 'INR', amount: '15000.00' }] : [],
                acquisitionTrend: official.length ? [{ month: '2026-10', count: 1 }] : [],
                warrantyExpiryTrend: official.length ? [{ month: '2026-12', count: 1 }] : [],
                maintenanceExpenditure: [],
            },
            reports: {
                employeeAllocation: [], departmentInventory: [], divisionInventory: [], buhInventory: [],
                procurement: official.map(asset => ({ ...asset, purchaseDate: '2026-10-01' })), assets: official,
            },
        },
        sample: { label: 'SAMPLE / TEST', counts: counts(sample.length, sample.length, 0, 0), assets: sample },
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

const section = (panel, name) => within(panel).getByRole('heading', { name }).closest('section');

async function openAssetsTab(browser) {
    const tab = await screen.findByRole('tab', { name: 'Physical Assets' });
    expect(screen.getByRole('tab', { name: 'Subscriptions' })).toHaveAttribute('aria-selected', 'true');
    await browser.click(tab);
    expect(tab).toHaveAttribute('aria-selected', 'true');
    await screen.findByRole('heading', { name: 'Official asset summary' });
    return screen.getByRole('tabpanel', { name: 'Physical Assets' });
}

it('loads physical assets only when the tab opens and keeps SAMPLE hardware out of official figures', async () => {
    const browser = userEvent.setup();
    const { assetRequests } = openDashboard();
    await screen.findByText('No verified expenditure data available.');
    expect(assetRequests).toEqual([]);
    const panel = await openAssetsTab(browser);
    expect(assetRequests).toEqual([{}]);

    const metric = title => within(panel).getByRole('heading', { name: title, level: 3 }).closest('.buh-metric');
    expect(within(metric('Total Assets')).getByText('0')).toBeVisible();
    expect(within(metric('Assigned Assets')).getByText('0')).toBeVisible();
    expect(within(metric('Total Procurement Cost')).getByText('No official procurement cost recorded.')).toBeVisible();
    expect(within(metric('Current Net Book Value')).getByText('Not available')).toBeVisible();
    expect(within(metric('Assets Nearing Warranty Expiry')).getByText(/Within 30 days/u)).toBeVisible();

    // No official rows: one notice instead of seven empty charts and five empty reports.
    expect(within(panel).getAllByText(/No official assets, procurement, warranty or maintenance records/u)).toHaveLength(1);
    expect(within(panel).queryByRole('heading', { name: 'Asset Category Distribution' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('heading', { name: 'Employee-wise Asset Allocation' })).not.toBeInTheDocument();
    expect(within(panel).queryByText('No official assets are recorded for this selection.')).not.toBeInTheDocument();

    // Without an illustrative summary from the API, SAMPLE / TEST hardware is never shown.
    expect(within(panel).queryByText(/sample/iu)).not.toBeInTheDocument();
    expect(within(panel).queryByText(/LAP-0001/u)).not.toBeInTheDocument();
    expect(within(panel).queryByText(/68,000/u)).not.toBeInTheDocument();
});

const illustrativeSummary = {
    kpis: { ...counts(1, 1, 0, 0), warrantyExpiringSoon: 0, warrantyNotRecorded: 1, procurementCost: [{ currency: 'INR', amount: '68000.00' }],
        netBookValue: { status: 'not_available', amounts: [], assetsWithDepreciation: 0, assetsInScope: 1 } },
    charts: { categories: [{ id: 1, name: 'Laptop', count: 1 }], departments: [{ id: 42, name: 'Architecture', count: 1 }],
        divisions: [{ id: 32, name: 'Projects', count: 1 }], monthlyProcurement: [], acquisitionTrend: [], warrantyExpiryTrend: [],
        maintenanceExpenditure: [] },
    reports: { employeeAllocation: [{ employeeName: 'Fixture Holder', assetCode: 'LAP-0001', modelName: 'Model S' }],
        departmentInventory: [], divisionInventory: [], buhInventory: [], procurement: [], assets: [sampleAsset] },
};

it('shows illustrative hardware in the same cards and charts with one notice when no official assets exist', async () => {
    const browser = userEvent.setup();
    openDashboard(() => { const report = assetReport(); report.sample.summary = illustrativeSummary; return report; });
    await browser.click(await screen.findByRole('tab', { name: 'Physical Assets' }));
    const panel = screen.getByRole('tabpanel', { name: 'Physical Assets' });
    await within(panel).findByRole('heading', { name: 'Asset summary' });
    expect(within(panel).getByRole('note')).toHaveTextContent('Illustrative data — not officially posted.');
    expect(within(panel).queryByRole('heading', { name: 'Official asset summary' })).not.toBeInTheDocument();
    expect(within(panel).queryByText(/sample|demo/iu)).not.toBeInTheDocument();
    const metric = title => within(panel).getByRole('heading', { name: title, level: 3 }).closest('.buh-metric');
    expect(within(metric('Total Assets')).getByText('1')).toBeVisible();
    expect(within(metric('Assigned Assets')).getByText('1')).toBeVisible();
    expect(metric('Total Procurement Cost')).toHaveTextContent('68,000.00');
    expect(within(panel).getByRole('heading', { name: 'Asset Category Distribution' })).toBeVisible();
    expect(within(panel).getByRole('heading', { name: 'Employee-wise Asset Allocation' })).toBeVisible();
});

it('shows official assets instead of illustrative hardware when official assets exist', async () => {
    const browser = userEvent.setup();
    openDashboard(() => { const report = assetReport({ official: [officialAsset] }); report.sample.summary = illustrativeSummary; return report; });
    const panel = await openAssetsTab(browser);
    expect(within(panel).queryByText(/Illustrative data/u)).not.toBeInTheDocument();
    expect(within(panel).queryByText(/68,000/u)).not.toBeInTheDocument();
});

it('shows official warranty warnings, Not recorded and Not available values from the API', async () => {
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
    const actions = within(panel).getAllByRole('button').map(button => button.textContent);
    expect(actions.every(label => ['Reset', 'Apply'].includes(label))).toBe(true);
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

it('refuses a response that mixes SAMPLE hardware into official rows', async () => {
    const browser = userEvent.setup();
    openDashboard(() => {
        const report = assetReport();
        report.official.reports.assets = [sampleAsset];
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
    await screen.findByRole('heading', { name: 'Official asset summary' });
    expect(assetRequests).toEqual([{}]);
    expect(screen.queryByText(/later milestone/iu)).not.toBeInTheDocument();
    // The header no longer carries a second Physical Assets link to the retired preview page.
    expect(screen.queryByRole('link', { name: 'Physical Assets' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your access' })).not.toBeInTheDocument();
});
