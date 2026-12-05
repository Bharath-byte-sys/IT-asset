import { staffDashboardGrants } from './staff-dashboard-fixture.js';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { ApiError, apiClient } from '../src/api/client.js';

vi.mock('../src/services/auth.service', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

const date = '2026-11-26';
const namedType = { id: 31, name: 'Fixture Named User', code: 'named', status: 'active', isExclusive: true };
const subscription = {
    id: 25, name: 'Fixture Subscription', vendorName: 'Saved Fixture Vendor', productName: 'Saved Fixture Product',
    status: 'draft', revision: 'a'.repeat(64), confirmedPurchasedQuantity: 8, existingLicenseTypeIds: [],
};
const pool = {
    id: 61, subscriptionId: 42, subscriptionName: 'Configured Subscription', vendorId: 11, vendorName: 'Saved Publisher',
    productId: 12, productName: 'Saved Product', licenseTypeId: 31, licenseTypeName: namedType.name, subscriptionStatus: 'active',
    poolStatus: 'active', purchasedQuantity: 6, assignedQuantity: 1, pendingQuantity: 1,
    reservedQuantity: 2, availableQuantity: 4, utilizationPercentage: 33.33,
    eligibility: { code: 'eligible', message: 'Eligible for allocation' }, canRevise: true,
    revision: 'c'.repeat(64), confirmedFinancialPeriod: { id: 22, quantity: 6, currency: 'INR',
        effectiveFrom: '2026-11-01', totalAmount: '600.00' },
};
const adminActions = { create: true, createType: true, revise: true };

function openPools({ role = 'admin', types = [namedType], pools = [pool], choices = [subscription],
    actions = adminActions, allocations = [], denyAllocations = false, financial, url } = {}) {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const user = { id: '11', email: 'fixture@example.test', displayName: 'Fixture Operator', role };
    let typeRows = types;
    let poolRows = pools;
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (request, { params } = {}) => {
        if (request === '/auth/me') return { data: { user, passwordChangeRequired: false } };
        if (request === '/dashboards/' + slug) return { data: { user, capabilities: staffDashboardGrants[user.role] } };
        if (request === '/auth/csrf') return { data: { csrfToken: 'pool-csrf' } };
        if (request === '/licenses/pools/subscription-options') {
            const matching = choices.filter(item => !params?.q || item.name.toLowerCase().includes(params.q.toLowerCase()));
            const page = params?.page || 1;
            return { data: { items: matching.slice((page - 1) * 25, page * 25),
                pagination: { page, hasNext: matching.length > page * 25 } } };
        }
        if (request === '/licenses/pools/filter-options') {
            const field = { vendors: 'vendor', products: 'product', subscriptions: 'subscription' }[params.kind];
            const byId = new Map(poolRows.map(row => [row[field + 'Id'], row[field + 'Name']]));
            return { data: { items: [...byId].map(([id, name]) => ({ id, name })), pagination: { page: 1, hasNext: false } } };
        }
        if (request === '/licenses/pools') {
            const matching = poolRows.filter(row => {
                const text = [row.id, row.subscriptionName, row.vendorName, row.productName, row.licenseTypeName].join(' ').toLowerCase();
                const filterKeys = ['vendorId', 'productId', 'subscriptionId', 'licenseTypeId', 'subscriptionStatus', 'poolStatus'];
                return (!params.q || text.includes(params.q.toLowerCase()))
                    && filterKeys.every(key => !params[key] || String(row[key]) === String(params[key]))
                    && (!params.eligibility || params.eligibility === 'operational'
                        || (row.eligibility.code === 'eligible') === (params.eligibility === 'eligible'));
            }).sort((a, b) => params.direction === 'desc' ? b.id - a.id : a.id - b.id);
            const total = matching.length;
            const totalPages = Math.max(1, Math.ceil(total / params.pageSize));
            const page = Math.min(params.page, totalPages);
            return { data: {
            types: typeRows, pools: matching.slice((page - 1) * params.pageSize, page * params.pageSize),
            pagination: { page, pageSize: params.pageSize, total, totalPages }, filterOptions: {
                subscriptionStatuses: ['draft', 'active', 'archived'], poolStatuses: ['active', 'inactive'],
            },
            hasSetupSubscriptions: actions.create && choices.length > 0,
            onlyDraftSubscriptions: actions.create && choices.length > 0 && choices.every(item => item.status === 'draft'),
            actions, revisionDate: date,
            summary: poolRows.length ? {
                activePools: 1, totalPurchased: poolRows[0].purchasedQuantity, totalAllocated: 2,
                totalAvailable: poolRows[0].availableQuantity, utilizationPercentage: poolRows[0].utilizationPercentage,
                unallocatedPercentage: poolRows[0].purchasedQuantity === 9 ? 77.78 : 66.67,
            } : {
                activePools: 0, totalPurchased: 0, totalAllocated: 0, totalAvailable: 0,
                utilizationPercentage: null, unallocatedPercentage: null,
            },
            } };
        }
        if (request === '/licenses/pools/61/financial' && financial) return { data: financial };
        if (request === '/licenses/allocations') {
            if (denyAllocations) throw new ApiError('Forbidden', 403, 'FORBIDDEN');
            const matching = allocations.filter(item => item.poolId === params.poolId);
            const start = (params.page - 1) * params.pageSize;
            return { data: {
                items: matching.slice(start, start + params.pageSize), total: matching.length,
                page: params.page, pageSize: params.pageSize,
                summary: { totalPurchased: 6, totalAllocated: 2, totalAvailable: 4 },
                filterOptions: { licenseTypes: [], statuses: [] },
            } };
        }
        if (request.startsWith('/licenses/allocations/')) {
            return { data: { item: allocations.find(item => String(item.id) === request.split('/').at(-1)) } };
        }
        throw new Error('Unexpected fixture GET ' + request);
    });
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async (request, body) => {
        if (request === '/licenses/types') {
            const item = { id: 32, ...body, status: 'active' };
            typeRows = [...typeRows, item];
            return { data: { item } };
        }
        if (request === '/licenses/pools') {
            const purchasedQuantity = body.purchasedQuantity ?? choices[0].confirmedPurchasedQuantity;
            const item = { ...pool, id: 62, subscriptionId: body.subscriptionId, subscriptionName: choices[0].name,
                vendorName: choices[0].vendorName, productName: choices[0].productName, subscriptionStatus: choices[0].status,
                licenseTypeId: body.licenseTypeId, licenseTypeName: typeRows.find(type => type.id === body.licenseTypeId).name,
                purchasedQuantity, assignedQuantity: 0, pendingQuantity: 0, reservedQuantity: 0,
                availableQuantity: purchasedQuantity, utilizationPercentage: 0, canRevise: false,
                eligibility: { code: 'subscription_draft', message: 'Allocation requires an Active subscription.' } };
            poolRows = [...poolRows, item];
            return { data: { item } };
        }
        if (request === '/licenses/pools/61/revise-capacity') {
            const item = { ...pool, purchasedQuantity: body.purchasedQuantity,
                availableQuantity: body.purchasedQuantity - pool.reservedQuantity, utilizationPercentage: 22.22, financialPeriodId: 23 };
            poolRows = [item];
            return { data: { item } };
        }
        throw new Error('Unexpected fixture POST ' + request);
    });
    const patch = vi.spyOn(apiClient, 'patch').mockImplementation(async (request, body) => {
        if (!actions.editType || request !== '/licenses/types/31') throw new Error('Unexpected fixture PATCH ' + request);
        const item = { ...typeRows.find(type => type.id === 31), ...body };
        typeRows = typeRows.map(type => type.id === item.id ? item : type);
        return { data: { item } };
    });
    render(<MemoryRouter initialEntries={[url ?? '/dashboard/' + slug + '/licenses/pools']}><App /></MemoryRouter>);
    return { get, post, patch };
}

async function poolRegister() {
    return within(await screen.findByRole('table', { name: 'License pool register' }, { timeout: 5000 }));
}

async function openPoolForm(browser) {
    await browser.click(await screen.findByRole('button', { name: 'Add License Pool' }, { timeout: 5000 }));
    const form = within(await screen.findByRole('dialog', { name: 'Add License Pool' }));
    await form.findByRole('option', { name: /Fixture Subscription/ });
    return form;
}

it('lists actual saved pools and filters them without making setup data editable for a viewer', async () => {
    const browser = userEvent.setup();
    openPools({ role: 'it_manager', actions: { create: false, createType: false, revise: false } });
    const register = await poolRegister();
    expect(await register.findByText('Saved Publisher')).toBeVisible();
    expect(register.getByRole('columnheader', { name: 'Pool ID' })).toBeVisible();
    expect(await register.findByRole('cell', { name: '61', exact: true })).toBeVisible();
    expect(register.getByText('Saved Product')).toBeVisible();
    expect(register.getByRole('cell', { name: '33.33%', exact: true })).toBeVisible();
    expect(register.getByText('Eligible for allocation')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add License Pool' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage License Types' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'License pool candidates' })).not.toBeInTheDocument();
    const field = screen.getByRole('searchbox', { name: 'Search license pools' });
    await browser.type(field, '61');
    await browser.click(screen.getByRole('button', { name: 'Search', exact: true }));
    expect(await register.findByRole('cell', { name: '61', exact: true })).toBeVisible();
    await browser.clear(field);
    await browser.type(field, 'other vendor');
    await browser.click(screen.getByRole('button', { name: 'Search', exact: true }));
    expect(await register.findByText('No license pools match these filters.')).toBeVisible();
    await browser.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    await browser.selectOptions(screen.getByLabelText('Allocation eligibility'), 'unavailable');
    expect(await register.findByText('No license pools match these filters.')).toBeVisible();
});

it('lets an authorized Admin edit a type without changing its code or assignment model', async () => {
    const browser = userEvent.setup();
    const { patch } = openPools({
        actions: { ...adminActions, editType: true },
        types: [{ ...namedType, editable: true, canRename: false, canDeactivate: false }],
    });
    await browser.click(await screen.findByRole('button', { name: 'Manage License Types' }, { timeout: 5000 }));
    await browser.click(screen.getByRole('button', { name: 'Edit Fixture Named User' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit License Type' }));
    expect(dialog.getByLabelText('License type code')).toHaveAttribute('readonly');
    expect(dialog.getByLabelText('License type name')).toHaveAttribute('readonly');
    expect(dialog.getByRole('combobox', { name: 'Assignment model' })).toBeDisabled();
    expect(dialog.getByRole('option', { name: 'Inactive' })).toBeDisabled();
    await browser.type(dialog.getByLabelText('Description'), 'Updated description');
    await browser.click(dialog.getByRole('button', { name: 'Save License Type' }));
    expect(await screen.findByText('License type updated.')).toBeVisible();
    expect(patch).toHaveBeenCalledWith('/licenses/types/31', {
        name: namedType.name, description: 'Updated description', status: 'active',
    }, { headers: { 'X-CSRF-Token': 'pool-csrf' } });
});

it('shows authoritative portfolio metrics when table filters change, and opens paginated read-only pool details', async () => {
    const browser = userEvent.setup();
    const allocations = Array.from({ length: 16 }, (_, index) => ({
        id: index + 1, poolId: pool.id, employeeName: 'Fixture Employee ' + (index + 1),
        status: index === 0 ? 'pending' : 'allocated', effectiveDate: '2026-11-12',
    }));
    allocations.push({ id: 99, poolId: 62, employeeName: 'Unrelated Employee', status: 'allocated' });
    const { get } = openPools({ role: 'it_manager', actions: { create: false, createType: false, revise: false }, allocations });
    const register = await poolRegister();
    await register.findByRole('button', { name: 'View license pool 61' });
    const summary = within(screen.getByLabelText('Operational license portfolio'));
    for (const [label, value] of [
        ['Active License Pools', '1'], ['Purchased Seats', '6'], ['Occupied Seats', '2'],
        ['Available Seats', '4'], ['License Utilization Percentage', '33.33%'], ['Unallocated License Percentage', '66.67%'],
    ]) {
        expect(summary.getByText(label, { exact: true }).closest('dt').nextElementSibling).toHaveTextContent(value);
    }
    await browser.selectOptions(screen.getByLabelText('Allocation eligibility'), 'unavailable');
    expect(await register.findByText('No license pools match these filters.')).toBeVisible();
    expect(summary.getByText('33.33%', { exact: true })).toBeVisible();
    await browser.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    const restoredView = await register.findByRole('button', { name: 'View license pool 61' });
    await browser.click(restoredView);
    const detail = within(await screen.findByRole('dialog', { name: 'License pool details' }));
    expect(detail.getByText('Configured Subscription (#42)')).toBeVisible();
    expect(detail.getByText('Saved Publisher')).toBeVisible();
    expect(detail.getByText('33.33%')).toBeVisible();
    const related = within(await detail.findByRole('table', { name: 'Related allocations' }));
    expect(related.getByRole('cell', { name: 'Fixture Employee 1', exact: true })).toBeVisible();
    expect(related.getByRole('cell', { name: 'Pending', exact: true })).toBeVisible();
    expect(related.queryByText('Unrelated Employee')).not.toBeInTheDocument();
    expect(detail.queryByRole('button', { name: /revoke|revise|allocate license/i })).not.toBeInTheDocument();
    await browser.click(detail.getByRole('button', { name: 'Next' }));
    expect(await detail.findByText('Fixture Employee 16', { exact: true })).toBeVisible();
    expect(get).toHaveBeenCalledWith('/licenses/allocations', expect.objectContaining({
        params: { poolId: pool.id, page: 2, pageSize: 15 },
    }));
    const allocationView = detail.getByRole('button', { name: 'View allocation 16' });
    await browser.click(allocationView);
    const allocation = within(await screen.findByRole('dialog', { name: 'License allocation details' }));
    expect(await allocation.findByText('Fixture Employee 16', { exact: true })).toBeVisible();
    await browser.click(allocation.getByRole('button', { name: 'Close', exact: true }));
    expect(allocationView).toHaveFocus();
    await browser.click(detail.getByRole('button', { name: 'Close', exact: true }));
    expect(restoredView).toHaveFocus();
});

it('keeps saved pool details visible if allocation access is not granted', async () => {
    const browser = userEvent.setup();
    openPools({ denyAllocations: true });
    await browser.click(await screen.findByRole('button', { name: 'View license pool 61' }));
    const detail = within(await screen.findByRole('dialog', { name: 'License pool details' }));
    expect(await detail.findByText('You do not have permission to view allocation records.')).toBeVisible();
    expect(detail.getByText('Saved Publisher')).toBeVisible();
    expect(detail.queryByRole('table', { name: 'Related allocations' })).not.toBeInTheDocument();
});

it('explains what is missing when an admin has no pools and only Draft subscriptions', async () => {
    openPools({ types: [], pools: [], choices: [{ ...subscription, confirmedPurchasedQuantity: null }] });
    const register = await poolRegister();
    expect(await register.findByText('No license pools found.')).toBeVisible();
    expect(register.getByText('Confirm the purchased seat quantity before adding a pool.')).toBeVisible();
    expect(register.getByText('All available subscriptions are Draft. Employee allocation requires an Active subscription.')).toBeVisible();
    const summary = within(screen.getByLabelText('Operational license portfolio'));
    expect(summary.getAllByText('0', { exact: true })).toHaveLength(4);
    expect(summary.getAllByText('N/A', { exact: true })).toHaveLength(2);
});

it('fills the saved vendor, product, and confirmed quantity, then saves the Draft pool', async () => {
    const browser = userEvent.setup();
    const { post } = openPools();
    const form = await openPoolForm(browser);
    await browser.selectOptions(form.getByLabelText('Subscription'), '25');
    expect(form.getByLabelText('Saved vendor')).toHaveValue(subscription.vendorName);
    expect(form.getByLabelText('Saved product')).toHaveValue(subscription.productName);
    expect(form.getByLabelText('Purchased quantity')).toHaveValue(8);
    expect(form.getByLabelText('Purchased quantity')).toHaveAttribute('readonly');
    await browser.selectOptions(form.getByLabelText('License type'), '31');
    await browser.click(form.getByRole('button', { name: 'Save License Pool' }));
    expect(await screen.findByText('License pool saved.')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/licenses/pools', {
        subscriptionId: 25, subscriptionRevision: subscription.revision, licenseTypeId: 31,
    }, { headers: { 'X-CSRF-Token': 'pool-csrf' } });
    const register = await poolRegister();
    expect(await register.findByText('Allocation requires an Active subscription.')).toBeVisible();
    expect(register.getAllByText('0', { exact: true }).length).toBeGreaterThan(0);
});

it('creates a reusable type inside Add Pool while preserving the selected subscription and manual quantity', async () => {
    const browser = userEvent.setup();
    const { post } = openPools({ types: [], choices: [{
        ...subscription, confirmedPurchasedQuantity: null, requiresEvidenceConfirmation: true,
        requiredEvidence: 'Confirm the boundaries of the combined entitlement.',
    }] });
    const form = await openPoolForm(browser);
    await browser.selectOptions(form.getByLabelText('Subscription'), '25');
    expect(form.getByLabelText('Confirmed purchased quantity')).toHaveValue(null);
    await browser.type(form.getByLabelText('Confirmed purchased quantity'), '7');
    await browser.click(form.getByRole('button', { name: 'Add License Type' }));
    const typeForm = within(await screen.findByRole('dialog', { name: 'Add License Type' }));
    await browser.type(typeForm.getByLabelText('License type code'), 'fixture');
    await browser.type(typeForm.getByLabelText('License type name'), 'Fixture Created Type');
    await browser.selectOptions(typeForm.getByLabelText('Assignment model'), 'yes');
    await browser.click(typeForm.getByRole('button', { name: 'Save License Type' }));
    const restored = within(await screen.findByRole('dialog', { name: 'Add License Pool' }));
    expect(restored.getByLabelText('Subscription')).toHaveValue('25');
    expect(restored.getByLabelText('License type')).toHaveValue('32');
    expect(restored.getByLabelText('Confirmed purchased quantity')).toHaveValue(7);
    await browser.click(restored.getByRole('button', { name: 'Save License Pool' }));
    expect(post).toHaveBeenCalledTimes(1);
    await browser.click(restored.getByRole('checkbox', { name: /I confirmed the seated entitlement/ }));
    await browser.click(restored.getByRole('button', { name: 'Save License Pool' }));
    expect(await screen.findByText('License pool saved.')).toBeVisible();
    expect(post).toHaveBeenLastCalledWith('/licenses/pools', {
        subscriptionId: 25, subscriptionRevision: subscription.revision, licenseTypeId: 32,
        purchasedQuantity: 7, verified: true, contractBoundaryVerified: true,
    }, { headers: { 'X-CSRF-Token': 'pool-csrf' } });
});

it('uses the versioned capacity API for a permitted Manager with confirmed financial context', async () => {
    const browser = userEvent.setup();
    const { post } = openPools({ role: 'it_manager', actions: { create: false, createType: false, revise: true } });
    await browser.click(await screen.findByRole('button', { name: 'Revise capacity for Configured Subscription' }, { timeout: 5000 }));
    const form = within(await screen.findByRole('dialog', { name: 'Revise License Pool Capacity' }));
    expect(form.getByText('600.00', { exact: true })).toBeVisible();
    expect(form.getByLabelText('Effective date (UTC)')).toHaveValue(date);
    expect(form.getByLabelText('Unit price', { exact: true })).toHaveValue('');
    expect(form.queryByLabelText('Total amount', { exact: true })).not.toBeInTheDocument();
    await browser.type(form.getByLabelText('New purchased quantity'), '9');
    await browser.type(form.getByLabelText('Unit price', { exact: true }), '250.00');
    await browser.type(form.getByLabelText('Discount amount', { exact: true }), '50.00');
    await browser.type(form.getByLabelText('Reason'), 'Confirmed purchase expansion.');
    await browser.click(form.getByRole('button', { name: 'Save Capacity Revision' }));
    expect(await screen.findByText('Capacity and its financial revision were saved.')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/licenses/pools/61/revise-capacity', {
        revision: pool.revision, effectiveFrom: date, purchasedQuantity: 9, reason: 'Confirmed purchase expansion.',
        unitPrice: '250.00', discountAmount: '50.00',
    }, { headers: { 'X-CSRF-Token': 'pool-csrf' } });
    const register = await poolRegister();
    expect(await register.findByText('9', { exact: true })).toBeVisible();
    const summary = within(screen.getByLabelText('Operational license portfolio'));
    expect(summary.getByText('Purchased Seats').closest('dt').nextElementSibling).toHaveTextContent('9');
    expect(summary.getByText('License Utilization Percentage').closest('dt').nextElementSibling).toHaveTextContent('22.22%');
    expect(summary.getByText('Unallocated License Percentage').closest('dt').nextElementSibling).toHaveTextContent('77.78%');
});

it('shows contract and posted history in the pool view while hiding seat costs for fixed demo pricing', async () => {
    const browser = userEvent.setup();
    const period = {
        id: 22, quantity: 6, currency: 'INR', billingCycle: 'monthly', pricingModel: 'fixed', effectiveFrom: '2026-11-01',
        contractualRecurringCost: '0.00', monthlyEquivalentCost: '0.00', annualizedRecurringCost: '0.00',
        totalAmount: '0.00', monthlyCostPerSeat: '100.00', allocatedLicenseCost: '200.00', unusedLicenseCost: '400.00',
    };
    const { get } = openPools({ financial: { subscriptionId: 42, poolId: 61, isDemo: true, current: period,
        history: [period], invoiceTotals: [], renewalForecast: null, seatUsage: null } });
    await browser.click(await screen.findByRole('button', { name: 'View license pool 61' }, { timeout: 5000 }));
    const detail = within(await screen.findByRole('dialog', { name: 'License pool details' }));
    expect(get.mock.calls.some(([path]) => path === '/licenses/pools/61/financial')).toBe(false);
    await browser.click(detail.getByRole('button', { name: 'Financial details' }));
    expect(await detail.findByText('Demo purchase')).toBeVisible();
    expect(detail.getByText(/^No invoices recorded\./u)).toBeVisible();
    expect(detail.getByText(/^No renewal forecast recorded\./u)).toBeVisible();
    const currentPeriod = within(detail.getByRole('region', { name: 'Current posted financial period' }));
    expect(currentPeriod.getByText('Contractual recurring cost').closest('dt').nextElementSibling).toHaveTextContent('INR 0.00');
    expect(detail.getByRole('heading', { name: 'Subscription Financial History' })).toBeVisible();
    expect(detail.queryByText('Monthly cost per purchased seat')).not.toBeInTheDocument();
    expect(detail.queryByText('Allocated license cost')).not.toBeInTheDocument();
    expect(detail.queryByText('Unused license cost')).not.toBeInTheDocument();
});

it('can submit a price and billing-term revision with unchanged seat capacity', async () => {
    const browser = userEvent.setup();
    const configured = { ...pool, confirmedFinancialPeriod: { ...pool.confirmedFinancialPeriod,
        pricingModel: 'per_seat', unitPrice: '100.00', discountAmount: '15.00', taxPercentage: '5.0000',
        billingCycle: 'monthly', renewalDate: '2026-12-15',
    } };
    const { post } = openPools({ pools: [configured] });
    await browser.click(await screen.findByRole('button', { name: 'Revise capacity for Configured Subscription' }));
    const form = within(await screen.findByRole('dialog', { name: 'Revise License Pool Capacity' }));
    expect(form.getByLabelText('Unit price', { exact: true })).toHaveValue('100.00');
    expect(form.getByLabelText('Discount amount', { exact: true })).toHaveValue('15.00');
    expect(form.getByLabelText('Tax percentage', { exact: true })).toHaveValue('5.0000');
    await browser.type(form.getByLabelText('New purchased quantity'), '6');
    await browser.selectOptions(form.getByLabelText('Pricing model'), 'fixed');
    await browser.type(form.getByLabelText('Fixed price for the billing cycle'), '1190.00');
    await browser.selectOptions(form.getByLabelText('Billing cycle'), 'one_time');
    expect(form.queryByLabelText('Renewal date (UTC)')).not.toBeInTheDocument();
    await browser.type(form.getByLabelText('Reason'), 'Updated contractual price.');
    await browser.click(form.getByRole('button', { name: 'Save Capacity Revision' }));
    expect(await screen.findByText('Capacity and its financial revision were saved.')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/licenses/pools/61/revise-capacity', {
        revision: pool.revision, effectiveFrom: date, purchasedQuantity: 6, reason: 'Updated contractual price.',
        fixedPrice: '1190.00', pricingModel: 'fixed', billingCycle: 'one_time', renewalDate: null,
        discountAmount: '15.00', taxPercentage: '5.0000',
    }, { headers: { 'X-CSRF-Token': 'pool-csrf' } });
});

it('redirects the retired License Types route to the inline admin catalog', async () => {
    openPools({ url: '/dashboard/admin/vendors-products/license-types' });
    const types = within(await screen.findByRole('table', { name: 'License types' }, { timeout: 5000 }));
    expect(types.getByRole('columnheader', { name: 'Type ID' })).toBeVisible();
    expect(types.getByRole('cell', { name: '31', exact: true })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Manage License Types' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('link', { name: 'License Types', exact: true })).not.toBeInTheDocument();
});

it('applies server paging, page size, order and catalog filters while retaining the full summary', async () => {
    const browser = userEvent.setup();
    const rows = Array.from({ length: 31 }, (_, index) => ({
        ...pool, id: 100 + index, subscriptionId: 200 + index, subscriptionName: 'Contract ' + (200 + index),
        ...(index >= 29 && { vendorId: 13, vendorName: 'Second Vendor', productId: 14, productName: 'Second Product',
            licenseTypeId: 32, licenseTypeName: 'Second Type', poolStatus: 'inactive' }),
    }));
    const { get } = openPools({ role: 'it_manager', pools: rows,
        types: [namedType, { ...namedType, id: 32, name: 'Second Type' }],
        actions: { create: false, createType: false, revise: false } });
    const register = await poolRegister();
    await register.findByRole('button', { name: 'View license pool 100' });
    expect(register.getAllByRole('row')).toHaveLength(16);
    expect(screen.getByText(/Showing 1.15 of 31/)).toBeVisible();
    await browser.click(screen.getByRole('button', { name: 'Next' }));
    expect(await register.findByRole('button', { name: 'View license pool 115' })).toBeVisible();
    expect(get).toHaveBeenLastCalledWith('/licenses/pools', expect.objectContaining({
        params: expect.objectContaining({ page: 2, pageSize: 15 }),
    }));
    await browser.selectOptions(screen.getByLabelText('Pools per page'), '25');
    expect(await register.findByRole('button', { name: 'View license pool 124' })).toBeVisible();
    expect(register.getAllByRole('row')).toHaveLength(26);
    await browser.selectOptions(screen.getByLabelText('Sort pools by'), 'id');
    await browser.selectOptions(screen.getByLabelText('Sort direction'), 'desc');
    expect(await register.findByRole('button', { name: 'View license pool 130' })).toBeVisible();
    await browser.click(screen.getByText('Vendor, product and subscription filters'));
    await screen.findByRole('option', { name: 'Second Vendor' });
    await browser.selectOptions(screen.getByRole('combobox', { name: 'Vendor', exact: true }), '13');
    await browser.selectOptions(screen.getByRole('combobox', { name: 'Product', exact: true }), '14');
    await browser.selectOptions(screen.getByLabelText('License type'), '32');
    await browser.selectOptions(screen.getByLabelText('Pool status'), 'inactive');
    expect(await screen.findByText('2 pools', { exact: true })).toBeVisible();
    await browser.selectOptions(screen.getByRole('combobox', { name: 'Subscription', exact: true }), '230');
    expect(await screen.findByText('1 pool', { exact: true })).toBeVisible();
    expect(register.getAllByRole('row')).toHaveLength(2);
    expect(get).toHaveBeenLastCalledWith('/licenses/pools', expect.objectContaining({
        params: expect.objectContaining({ page: 1, pageSize: 25, vendorId: 13, productId: 14,
            subscriptionId: 230, licenseTypeId: '32', poolStatus: 'inactive' }),
    }));
    expect(screen.getByText(/Totals cover all pages/)).toBeVisible();
});
