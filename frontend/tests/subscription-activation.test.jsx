import { staffDashboardGrants } from './staff-dashboard-fixture.js';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { ApiError, apiClient } from '../src/api/client.js';

vi.mock('../src/services/auth.service', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

const draft = {
    id: 42, subscriptionName: 'Fixture subscription', vendorName: 'Fixture vendor', productName: 'Fixture product',
    status: 'draft', billingCycle: 'yearly', revision: 'a'.repeat(64),
};
const licenseTypes = [
    { id: 5, name: 'Named user', status: 'active' },
    { id: 6, name: 'Retired type', status: 'inactive' },
    { id: 7, name: 'Demo seat', code: 'demo-seat', status: 'active' },
];

function openRegister({ role = 'admin', types = licenseTypes, canActivate = true, detailAllowed = canActivate,
    item = draft, failure, domain, archived } = {}) {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const user = { id: '7', email: 'fixture-admin@example.test', displayName: 'Fixture Admin', role };
    let row = item;
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path, options) => {
        if (path === '/auth/me') return { data: { user, passwordChangeRequired: false } };
        if (path === '/dashboards/' + slug) return { data: { user, capabilities: staffDashboardGrants[user.role] } };
        if (path === '/subscriptions') {
            const params = options?.params;
            const items = params?.status === 'archived' ? (archived ? [archived] : [])
                : [row, ...(domain && params?.includeDomains === 'true' ? [domain] : [])];
            return { data: { items, actions: { activate: canActivate, edit: true },
                ...(params?.page && { pagination: { page: 1, pageSize: params.pageSize, total: items.length, totalPages: 1 } }),
            } };
        }
        if (path === '/subscriptions/42') return { data: { item: row, actions: { activate: detailAllowed } } };
        if (path === '/licenses/types') return { data: { items: types } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'purchase-csrf' } };
        throw new Error('Unexpected fixture GET ' + path);
    });
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async () => {
        if (failure) throw failure;
        row = { ...row, status: 'active', cost: { currency: 'USD', totalAmount: '25.25', monthlyEquivalent: null } };
        return { data: { item: { subscriptionId: 42, status: 'active', purchasedQuantity: 2, poolId: 12 } } };
    });
    render(<MemoryRouter initialEntries={['/dashboard/' + slug + '/subscriptions']}><App/></MemoryRouter>);
    return { get, post };
}

async function openPurchase(browser) {
    await browser.click(await screen.findByRole('button', { name: 'Save & Activate Fixture subscription' }, { timeout: 5000 }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Save & Activate Subscription' }));
    await dialog.findByRole('option', { name: 'Named user' });
    return dialog;
}

async function fillPurchase(browser, dialog, cycle) {
    fireEvent.change(dialog.getByLabelText('Plan'), { target: { value: 'Verified plan' } });
    await browser.selectOptions(dialog.getByLabelText('License type'), '5');
    fireEvent.change(dialog.getByLabelText('Purchased quantity'), { target: { value: '2' } });
    fireEvent.change(dialog.getByLabelText('Unit price'), { target: { value: '12.50' } });
    fireEvent.change(dialog.getByLabelText('Currency'), { target: { value: 'usd' } });
    await browser.selectOptions(dialog.getByLabelText('Billing cycle'), cycle);
    fireEvent.change(dialog.getByLabelText('Effective date (UTC)'), { target: { value: '2026-01-01' } });
    fireEvent.change(dialog.getByLabelText('Purchase reference or reason'), { target: { value: 'Approved purchase reference' } });
    await browser.click(dialog.getByRole('checkbox', { name: /verified the purchase details/ }));
}

it('submits an Admin purchase with CSRF and reloads the committed subscription and calculated cost', async () => {
    const browser = userEvent.setup();
    const { get, post } = openRegister();
    const dialog = await openPurchase(browser);
    expect(dialog.queryByRole('option', { name: 'Retired type' })).not.toBeInTheDocument();
    expect(dialog.queryByRole('option', { name: 'Demo seat' })).not.toBeInTheDocument();
    await fillPurchase(browser, dialog, 'yearly');
    fireEvent.change(dialog.getByLabelText('Renewal date (UTC)'), { target: { value: '2099-01-01' } });
    fireEvent.change(dialog.getByLabelText('Discount amount (optional)'), { target: { value: '1.00' } });
    fireEvent.change(dialog.getByLabelText('Tax percentage (optional)'), { target: { value: '5.2' } });
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    expect(await screen.findByText('Subscription activated and license pool created.')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/subscriptions/42/activate-license-purchase', {
        revision: draft.revision, planName: 'Verified plan', licenseTypeId: 5, purchasedQuantity: 2,
        unitPrice: '12.50', currency: 'USD', billingCycle: 'yearly', effectiveFrom: '2026-01-01',
        renewalDate: '2099-01-01', verified: true, reason: 'Approved purchase reference',
        discountAmount: '1.00', taxPercentage: '5.2',
    }, { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
    expect(get.mock.calls.filter(([path]) => path === '/subscriptions')).toHaveLength(2);
    expect(await screen.findByRole('cell', { name: 'USD 25.25' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Save & Activate/ })).not.toBeInTheDocument();
});

it('submits a fixed purchase with the explicit custom billing duration and recorded exchange terms', async () => {
    const browser = userEvent.setup();
    const { post } = openRegister();
    const dialog = await openPurchase(browser);
    await fillPurchase(browser, dialog, 'other_multi_year');
    await browser.selectOptions(dialog.getByLabelText('Pricing model'), 'fixed');
    fireEvent.change(dialog.getByLabelText('Fixed price for the billing cycle'), { target: { value: '120000.00' } });
    fireEvent.change(dialog.getByLabelText('Billing duration in months'), { target: { value: '18' } });
    fireEvent.change(dialog.getByLabelText('Renewal date (UTC)'), { target: { value: '2099-01-01' } });
    await browser.click(dialog.getByText('Recorded exchange rate (optional)'));
    await browser.type(dialog.getByLabelText('Exchange currency'), 'inr');
    await browser.type(dialog.getByLabelText('Exchange rate'), '83.330000000001');
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    expect(await screen.findByText('Subscription activated and license pool created.')).toBeVisible();
    expect(post.mock.calls[0][1]).toMatchObject({
        billingCycle: 'other_multi_year', billingMonths: 18, pricingModel: 'fixed', fixedPrice: '120000.00',
        currency: 'USD', exchangeCurrency: 'INR', exchangeRate: '83.330000000001',
    });
    expect(post.mock.calls[0][1]).not.toHaveProperty('unitPrice');
});

it('omits a renewal for one-time purchases and offers a fresh read after a conflicting save', async () => {
    const browser = userEvent.setup();
    const { get, post } = openRegister({ failure: new ApiError('The saved Draft changed.', 409, 'SUBSCRIPTION_CONFLICT') });
    const dialog = await openPurchase(browser);
    await fillPurchase(browser, dialog, 'one_time');
    expect(dialog.queryByLabelText('Renewal date (UTC)')).not.toBeInTheDocument();
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The saved Draft changed.');
    expect(post.mock.calls[0][1].renewalDate).toBeNull();
    expect(dialog.getByRole('button', { name: 'Save & Activate' })).toBeDisabled();
    await browser.click(dialog.getByRole('button', { name: 'Reload subscription' }));
    await dialog.findByRole('option', { name: 'Named user' });
    expect(get.mock.calls.filter(([path]) => path === '/subscriptions/42')).toHaveLength(2);
});

it('preserves the Admin gate and provides license setup when no active license type exists', async () => {
    const browser = userEvent.setup();
    const { post } = openRegister({ types: [] });
    await browser.click(await screen.findByRole('button', { name: 'Save & Activate Fixture subscription' }, { timeout: 5000 }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Save & Activate Subscription' }));
    expect(await dialog.findByRole('link', { name: 'Manage License Types' })).toHaveAttribute('href', '/dashboard/admin/licenses/pools?section=types');
    expect(dialog.getByRole('button', { name: 'Save & Activate' })).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
});

it('checks the saved Draft eligibility before loading type choices', async () => {
    const browser = userEvent.setup();
    const { get, post } = openRegister({ detailAllowed: false });
    await browser.click(await screen.findByRole('button', { name: 'Save & Activate Fixture subscription' }, { timeout: 5000 }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Save & Activate Subscription' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('This subscription is not eligible for activation.');
    expect(get.mock.calls.some(([path]) => path === '/licenses/types')).toBe(false);
    expect(post).not.toHaveBeenCalled();
});

it('hides activation in the IT Manager workspace', async () => {
    openRegister({ role: 'it_manager' });
    expect(await screen.findByRole('cell', { name: draft.subscriptionName }, { timeout: 5000 })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Save & Activate/ })).not.toBeInTheDocument();
});

it('keeps Domains out of the Admin register and shows past duplicates through the Archived filter', async () => {
    const browser = userEvent.setup();
    const domain = { ...draft, id: 7, subscriptionName: 'fixture.example.test', productName: 'Domain Registration' };
    const archived = { ...draft, id: 100, status: 'archived', subscriptionName: 'Archived demo purchase' };
    const { get } = openRegister({ domain, archived });
    expect(await screen.findByRole('cell', { name: draft.subscriptionName })).toBeVisible();
    expect(screen.queryByText(domain.subscriptionName)).not.toBeInTheDocument();
    expect(screen.queryByText(archived.subscriptionName)).not.toBeInTheDocument();

    await browser.click(screen.getByRole('button', { name: 'Filter' }));
    await browser.selectOptions(screen.getByLabelText('Status'), 'Archived');
    expect(await screen.findByRole('cell', { name: archived.subscriptionName })).toBeVisible();
    expect(screen.queryByText(draft.subscriptionName)).not.toBeInTheDocument();
    expect(screen.queryByText(domain.subscriptionName)).not.toBeInTheDocument();
    await browser.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(await screen.findByRole('cell', { name: draft.subscriptionName })).toBeVisible();
    expect(screen.queryByText(archived.subscriptionName)).not.toBeInTheDocument();

    const listRequests = get.mock.calls.filter(([path]) => path === '/subscriptions');
    const firstPage = { page: 1, pageSize: 15, sort: 'subscriptionName', direction: 'asc' };
    expect(listRequests.map(([, options]) => options.params)).toEqual([firstPage, { ...firstPage, status: 'archived' }, firstPage]);
});

it('labels simulated procurement in the subscription register', async () => {
    openRegister({ item: {
        ...draft, status: 'active', isDemoLicense: true, cost: { currency: 'INR', totalAmount: '0.00', monthlyEquivalent: null },
    } });
    expect(await screen.findByRole('cell', { name: 'INR 0.00 \u00b7 DEMO / NOT REAL PROCUREMENT' }, { timeout: 5000 })).toBeVisible();
});
