import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { ApiError, apiClient } from '../src/api/client.js';
import { licenseApi } from '../src/api/license.api.js';
import { staffDashboardGrants } from './staff-dashboard-fixture.js';

vi.mock('../src/services/auth.service', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

const month = '2026-12';
const root = '/cost-allocation';
const user = { id: '8', email: 'operator@example.test', displayName: 'Fixture Operator', role: 'admin' };
const department = { id: 11, departmentName: 'Engineering', divisionId: 21, divisionName: 'Technology', buhId: 31, buhName: 'BUH 1' };
const samplePreview = { dataClass: 'sample', month, canPost: false, reason: null,
    items: [{ bucket: 'allocated', currency: 'INR', amount: '7500.00', departmentId: 11, departmentName: 'Engineering' }],
    rollups: { departments: [{ id: 11, name: 'Engineering', currency: 'INR', amount: '7500.00' }] } };
let assigned;
let previews;

// #50 has a recorded price for the month; #51 has only SAMPLE records.
beforeEach(() => {
    assigned = 0;
    previews = 0;
    const subscription = id => ({ id, subscriptionName: 'Fixture contract ' + id, pricingModel: 'fixed', departmentId: 11,
        status: 'active', isDemo: false });
    vi.spyOn(apiClient, 'get').mockImplementation(async request => {
        if (request === '/auth/me') return { data: { user, passwordChangeRequired: false } };
        if (request === '/auth/csrf') return { data: { csrfToken: 'fixture' } };
        if (request === '/dashboards/admin') return { data: { user, capabilities: staffDashboardGrants.admin, organizationScopeConfigured: false } };
        if (request === root + '/catalog') return { data: { subscriptions: [subscription(50), subscription(51)],
            departments: [department], actions: { configure: false } } };
        if (request === root + '/overview') return { data: { month, asOf: month + '-11',
            rules: [{ id: 'r1', subscriptionId: 50, method: 'license_based', effectiveFrom: month + '-01', effectiveTo: null,
                targets: [{ departmentId: 11 }] }],
            items: [50, 51].map(id => ({ subscriptionId: id, isDemo: false, isOfficial: false, monthStatus: 'unposted', posted: [],
                unallocated: [], sampleMonths: [], sample: null, samplePreview,
                estimate: id === 50 ? { currency: 'INR', amount: '3100.00' } : null,
                financialPeriods: id === 50 ? [{ id: 1, effectiveFrom: month + '-01' }] : [] })),
            totals: { estimatedMonthly: [], posted: [], unallocated: [] } } };
        const match = /subscriptions\/(\d+)\/(ledger|preview)$/u.exec(request);
        if (match?.[2] === 'ledger') return { data: { subscriptionId: Number(match[1]), month, status: 'unposted', items: [], samplePreview } };
        if (match?.[2] === 'preview') {
            previews++;
            const allocated = assigned ? '1100.00' : '0.00';
            return { data: { subscriptionId: Number(match[1]), month, lines: [], issues: [],
                totals: [{ currency: 'INR', recognizedAmount: '3100.00', allocatedAmount: allocated, unusedAmount: '0.00',
                    pendingAmount: '0.00', unattributedAmount: assigned ? '2000.00' : '3100.00', reconciled: true }],
                rollups: { departments: assigned ? [{ id: 11, name: 'Engineering', currency: 'INR', amount: allocated }] : [] } } };
        }
        throw new ApiError('Not mocked: ' + request, 404);
    });
});
afterEach(() => vi.restoreAllMocks());

async function openPage(id) {
    render(<MemoryRouter initialEntries={['/dashboard/admin/subscriptions/cost-allocation?month=' + month + '&subscriptionId=' + id]}>
        <App/>
    </MemoryRouter>);
    return screen.findByRole('complementary', { name: 'Department Cost Breakdown' }, { timeout: 5000 });
}

it('keeps SAMPLE splits out of the breakdown when the subscription has a recorded cost', async () => {
    const panel = await openPage(50);
    await within(panel).findByText(/Choose Preview Calculation/u);
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith(root + '/subscriptions/50/ledger', expect.anything()));
    expect(panel).not.toHaveTextContent('7,500.00');
});

it('still shows SAMPLE records for a subscription that has no recorded cost', async () => {
    const panel = await openPage(51);
    await waitFor(() => expect(panel).toHaveTextContent('7,500.00'));
});

it('recalculates after a confirmed license change in this tab or another tab, and not after a failed one', async () => {
    const panel = await openPage(50);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Preview Calculation' }));
    await within(panel).findByText('No department allocation for this month.');
    const expenditure = () => screen.getByRole('region', { name: 'Department Expenditure' });
    expect(expenditure()).toHaveTextContent('No allocated expenditure for this level.');
    expect(previews).toBe(1);

    const post = vi.spyOn(apiClient, 'post').mockRejectedValueOnce(new ApiError('Pool is full.', 409, 'LICENSE_POOL_FULL'));
    await expect(licenseApi.allocate({})).rejects.toThrow('Pool is full.');
    expect(previews).toBe(1);

    post.mockResolvedValue({ data: { item: { id: 7 } } });
    assigned = 1;
    await act(() => licenseApi.allocate({}));
    await waitFor(() => expect(expenditure()).toHaveTextContent('1,100.00'));
    expect(previews).toBe(2);

    assigned = 0;
    await act(() => licenseApi.revoke(7, {}));
    await waitFor(() => expect(expenditure()).toHaveTextContent('No allocated expenditure for this level.'));
    expect(previews).toBe(3);

    assigned = 1;
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'assetcentral.license-allocations-changed' })); });
    await waitFor(() => expect(expenditure()).toHaveTextContent('1,100.00'));
    expect(previews).toBe(4);
});
