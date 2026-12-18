import { staffDashboardGrants } from './staff-dashboard-fixture.js';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { ApiError, apiClient } from '../src/api/client.js';
import { SubscriptionEditor } from '../src/modules/admin/records/SubscriptionEditor.jsx';
import { openingPurchaseActions } from '../src/modules/admin/records/SubscriptionOpeningPurchase.jsx';
import { ApprovalPolicy } from '../src/modules/approvals/ApprovalPolicy.jsx';
import { approvalsApi } from '../src/api/approvals.api.js';

vi.mock('../src/services/auth.service', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, authMode: 'api', authService: actual.createAuthService('api') };
});

const draft = {
    id: 42, subscriptionName: 'Fixture subscription', vendorId: 3, vendorName: 'Fixture vendor', productId: 4,
    productName: 'Fixture product', status: 'draft', billingCycle: 'yearly', revision: 'a'.repeat(64),
    ownerEmployeeId: 7, ownerName: 'Subscription owner', responsibleManagerUserId: 8, responsibleManagerName: 'IT Manager',
    scopeType: 'organization', startDate: '2026-01-01', billingStartDate: '2026-01-01',
};
const savedRevision = 'b'.repeat(64);
const licenseTypes = [
    { id: 5, name: 'Named user', status: 'active' },
    { id: 6, name: 'Retired type', status: 'inactive' },
    { id: 7, name: 'Demo seat', code: 'demo-seat', status: 'active' },
];

function openRegister({ role = 'admin', types = licenseTypes, canActivate = true, detailAllowed = canActivate,
    item = draft, failure, domain, archived, approvalAvailable = false, preparePurchase = false, approvalPolicy,
    canReviewPurchase, noReview = false } = {}) {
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
            return { data: { items, actions: { create: true, activate: canActivate, submit: approvalAvailable, edit: true,
                preparePurchase: preparePurchase || Boolean(row.importedPurchase), approvalPolicy, canReviewPurchase },
                ...(params?.page && { pagination: { page: 1, pageSize: params.pageSize, total: items.length, totalPages: 1 } }),
            } };
        }
        if (path === '/subscriptions/42') return { data: { item: row, actions: {
            edit: row.status === 'draft', activate: detailAllowed && !row.importedPurchase,
            preparePurchase: preparePurchase || Boolean(row.importedPurchase), submit: approvalAvailable, approvalPolicy, canReviewPurchase,
        } } };
        if (path === '/licenses/types') return { data: { items: types } };
        if (path === '/subscriptions/lookups/buhs') return { data: { items: [{ id: 1, status: 'active', name: 'Fixture BUH' }] } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'purchase-csrf' } };
        throw new Error('Unexpected fixture GET ' + path);
    });
    const patch = vi.spyOn(apiClient, 'patch').mockImplementation(async (path, body) => {
        if (path !== '/subscriptions/42') throw new Error('Unexpected fixture PATCH ' + path);
        row = { ...row, ...body, id: 42, status: 'draft', revision: savedRevision };
        return { data: { item: row } };
    });
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async (path, purchase) => {
        if (path.endsWith('/opening-purchase/preview')) return {
            data: { currency: purchase.currency, totalAmount: purchase.fixedPrice ?? '25.25', taxAmount: '0.25', discountAmount: '0.00',
                monthlyEquivalent: purchase.currency === 'INR' ? '879.50' : '10.47' },
        };
        if (path.endsWith('/submit')) {
            if (noReview) {
                row = { ...row, status: 'active' };
                return { data: { subscriptionStatus: 'active' } };
            }
            row = { ...row, status: 'pending_approval' };
            return { data: { subscriptionStatus: 'pending_approval', item: { id: 10, subscriptionId: 42 } } };
        }
        if (failure) throw failure;
        row = { ...row, status: 'active', cost: { currency: 'USD', totalAmount: '25.25', monthlyEquivalent: null } };
        return { data: { item: { subscriptionId: 42, status: 'active', purchasedQuantity: 2, poolId: 12 } } };
    });
    render(<MemoryRouter initialEntries={['/dashboard/' + slug + '/subscriptions']}><App/></MemoryRouter>);
    return { get, patch, post };
}

async function openEditor(browser, section = 'Purchase and activation') {
    await browser.click(await screen.findByRole('button', { name: 'Edit Fixture subscription' }, { timeout: 5000 }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Subscription' }));
    expect(await dialog.findByRole('group', { name: 'Subscription configuration' })).toBeVisible();
    expect(await dialog.findByRole('group', { name: section })).toBeVisible();
    return dialog;
}

async function fillPurchase(browser, dialog, cycle) {
    await dialog.findByRole('option', { name: 'Named user' });
    fireEvent.change(dialog.getByLabelText('Plan name'), { target: { value: 'Verified plan' } });
    await browser.selectOptions(dialog.getByLabelText('Billing cycle'), cycle);
    await browser.selectOptions(dialog.getByLabelText('License type'), '5');
    fireEvent.change(dialog.getByLabelText('Purchased quantity'), { target: { value: '2' } });
    fireEvent.change(dialog.getByLabelText('Unit price'), { target: { value: '12.50' } });
    fireEvent.change(dialog.getByLabelText('Purchase currency'), { target: { value: 'usd' } });
    fireEvent.change(dialog.getByLabelText('Effective date (UTC)'), { target: { value: '2026-01-01' } });
    await browser.click(dialog.getByRole('checkbox', { name: /verified the purchase details/ }));
}

it('keeps the initial Add Subscription form draft-only even when later purchase actions are allowed', async () => {
    const browser = userEvent.setup();
    const { get, post } = openRegister({ approvalAvailable: true });
    const row = within((await screen.findByRole('cell', { name: draft.subscriptionName }, { timeout: 5000 })).closest('tr'));
    expect(row.getAllByRole('button').map(button => button.getAttribute('aria-label').split(' ')[0])).toEqual(['View', 'Edit']);
    expect(screen.queryByRole('button', { name: /Opening Purchase|Save & Activate|Submit .* for approval/ })).not.toBeInTheDocument();

    await browser.click(screen.getByRole('button', { name: 'Add Subscription' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add Subscription' }));
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    expect(save).toBeEnabled();
    await browser.click(save);
    expect(dialog.getByLabelText('Subscription name')).toHaveAccessibleDescription('Enter a subscription name.');
    expect(dialog.getByRole('combobox', { name: 'Vendor', exact: true })).not.toBeRequired();
    expect(dialog.getByRole('combobox', { name: 'Product', exact: true })).not.toBeRequired();
    expect(post).not.toHaveBeenCalled();
    expect(dialog.getByLabelText('Monthly amount')).toBeVisible();
    expect(dialog.queryByRole('button', { name: /Submit for Approval|Save & Activate|Confirm Purchase/u })).not.toBeInTheDocument();
    expect(dialog.getByRole('combobox', { name: 'Employee Name', exact: true })).toBeDisabled();
    expect(dialog.queryByLabelText(/Responsible IT manager|Plan name|License type|Purchase currency/u)).not.toBeInTheDocument();
    expect(dialog.queryByText(/Additional details|Purchase and activation|Subscription configuration/u)).not.toBeInTheDocument();
    expect(get.mock.calls.some(([path]) => path === '/licenses/types')).toBe(false);
});

it.each([
    ['admin', {}, 'Save', 'Complete the highlighted fields before activating.'],
    ['admin', { approvalAvailable: true, canActivate: false, approvalPolicy: { mode: 'always_required' }, canReviewPurchase: true },
        'Submit for Approval', 'Complete the highlighted purchase requirements before submitting for approval.'],
])('shows and requires every activation field when %s chooses Active in Add Subscription', async (role, options, action, message) => {
    const browser = userEvent.setup();
    const { post } = openRegister({ role, ...options });
    await browser.click(await screen.findByRole('button', { name: 'Add Subscription' }, { timeout: 5000 }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add Subscription' }));
    expect(dialog.getByRole('radio', { name: 'Draft' })).toBeChecked();
    expect(dialog.queryByLabelText('Plan name')).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Subscription name'), { target: { value: 'New tool' } });

    await browser.click(dialog.getByRole('radio', { name: 'Active' }));
    await dialog.findByRole('option', { name: 'Named user' });
    for (const label of ['Plan name', 'Subscription start date', 'Billing start date', 'Renewal date', 'License type',
        'Purchased quantity', 'Unit price', 'Purchase currency']) expect(dialog.getByLabelText(label)).toBeVisible();
    expect(dialog.getByLabelText('Subscription name')).toHaveValue('New tool');
    await browser.click(dialog.getByRole('button', { name: action }));
    const summary = within(dialog.getByRole('alert', { name: 'Subscription form validation' }));
    expect(summary.getByText(message)).toBeVisible();
    for (const text of ['Select the subscription owner.', 'Select the responsible IT manager.',
        'Enter the plan name.', 'Select an active license type.']) expect(summary.getByText(text)).toBeVisible();
    expect(post).not.toHaveBeenCalled();

    // Switching to Draft and back keeps what was entered.
    fireEvent.change(dialog.getByLabelText('Purchased quantity'), { target: { value: '9' } });
    fireEvent.change(dialog.getByLabelText('Plan name'), { target: { value: 'Team' } });
    await browser.click(dialog.getByRole('radio', { name: 'Draft' }));
    expect(dialog.queryByLabelText('Plan name')).not.toBeInTheDocument();
    await browser.click(dialog.getByRole('radio', { name: 'Active' }));
    expect(dialog.getByLabelText('Purchased quantity')).toHaveValue(9);
    expect(dialog.getByLabelText('Plan name')).toHaveValue('Team');
});

it('offers IT Managers only the Draft form in Add Subscription', async () => {
    const browser = userEvent.setup();
    openRegister({ role: 'it_manager', approvalAvailable: true, canActivate: false, preparePurchase: true,
        approvalPolicy: { mode: 'always_required' }, canReviewPurchase: true });
    await browser.click(await screen.findByRole('button', { name: 'Add Subscription' }, { timeout: 5000 }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add Subscription' }));
    expect(dialog.getByRole('button', { name: 'Save' })).toBeVisible();
    expect(dialog.queryByRole('radio')).not.toBeInTheDocument();
    expect(dialog.queryByLabelText('Plan name')).not.toBeInTheDocument();
});

it('explains in Add Subscription why Active cannot be completed without an eligible reviewer', async () => {
    const browser = userEvent.setup();
    openRegister({ canActivate: false, preparePurchase: true, approvalPolicy: { mode: 'always_required' }, canReviewPurchase: false });
    await browser.click(await screen.findByRole('button', { name: 'Add Subscription' }, { timeout: 5000 }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add Subscription' }));
    await browser.click(dialog.getByRole('radio', { name: 'Active' }));
    expect(dialog.getByText(/eligible reviewer is unavailable\. Save keeps all the details you enter/u)).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
    expect(dialog.queryByText(/Save as Draft/u)).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: /Activate|Submit for Approval/u })).not.toBeInTheDocument();
});

it('saves the draft and then activates the purchase with the saved revision and CSRF', async () => {
    const browser = userEvent.setup();
    const { get, patch, post } = openRegister();
    const dialog = await openEditor(browser);
    expect(dialog.queryByRole('option', { name: 'Retired type' })).not.toBeInTheDocument();
    expect(dialog.queryByRole('option', { name: 'Demo seat' })).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Submit for Approval' })).not.toBeInTheDocument();
    expect(dialog.getByLabelText('Plan name')).toBeVisible();
    expect(dialog.getByLabelText('Purchase currency')).toBeVisible();
    expect(dialog.getByLabelText('Discount amount (optional)')).not.toBeVisible();
    await fillPurchase(browser, dialog, 'yearly');
    fireEvent.change(dialog.getByLabelText('Renewal date'), { target: { value: '2099-01-01' } });
    await browser.click(dialog.getByText('Optional financial terms', { exact: true }));
    fireEvent.change(dialog.getByLabelText('Discount amount (optional)'), { target: { value: '1.00' } });
    fireEvent.change(dialog.getByLabelText('Tax percentage (optional)'), { target: { value: '5.2' } });
    expect(dialog.getByLabelText('Unit price')).toHaveAccessibleDescription('$12.50');
    expect(dialog.getByLabelText('Discount amount (optional)')).toHaveAccessibleDescription('$1.00');
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    expect(await screen.findByText('Subscription activated and license pool created.')).toBeVisible();
    expect(patch).toHaveBeenCalledOnce();
    expect(patch.mock.calls[0][1]).toMatchObject({ planName: 'Verified plan', renewalDate: '2099-01-01', revision: draft.revision });
    expect(post).toHaveBeenCalledExactlyOnceWith('/subscriptions/42/activate-license-purchase', {
        revision: savedRevision, planName: 'Verified plan', licenseTypeId: 5, purchasedQuantity: 2,
        unitPrice: '12.50', currency: 'USD', billingCycle: 'yearly', effectiveFrom: '2026-01-01',
        renewalDate: '2099-01-01', verified: true,
        discountAmount: '1.00', taxPercentage: '5.2',
    }, { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
    expect(patch.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[0]);
    expect(get.mock.calls.filter(([path]) => path === '/subscriptions')).toHaveLength(2);
    expect(await screen.findByRole('cell', { name: '$25.25 / year' })).toBeVisible();
});

it('saves a draft without purchase details and validates them only for activation', async () => {
    const browser = userEvent.setup();
    const { patch, post } = openRegister();
    const dialog = await openEditor(browser);
    await dialog.findByRole('option', { name: 'Named user' });
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Enter the plan, billing cycle and purchase details');
    expect(patch).not.toHaveBeenCalled();
    await browser.click(dialog.getByRole('button', { name: 'Save as Draft' }));
    expect(await screen.findByText('Subscription draft saved.')).toBeVisible();
    expect(patch).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
});

it('sends a fixed purchase with a custom billing duration and recorded exchange terms', async () => {
    const browser = userEvent.setup();
    const { post } = openRegister();
    const dialog = await openEditor(browser);
    await fillPurchase(browser, dialog, 'other_multi_year');
    await browser.selectOptions(dialog.getByLabelText('Pricing model'), 'fixed');
    fireEvent.change(dialog.getByLabelText('Fixed price for the billing cycle'), { target: { value: '120000.00' } });
    fireEvent.change(dialog.getByLabelText('Billing duration in months'), { target: { value: '18' } });
    fireEvent.change(dialog.getByLabelText('Renewal date'), { target: { value: '2099-01-01' } });
    await browser.click(dialog.getByText('Optional financial terms', { exact: true }));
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

it('omits a renewal for one-time purchases and keeps the saved draft when activation conflicts', async () => {
    const browser = userEvent.setup();
    const { patch, post } = openRegister({ failure: new ApiError('The saved Draft changed.', 409, 'SUBSCRIPTION_CONFLICT') });
    const dialog = await openEditor(browser);
    await fillPurchase(browser, dialog, 'one_time');
    expect(dialog.queryByLabelText('Renewal date')).not.toBeInTheDocument();
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The draft was saved but could not be activated. The saved Draft changed.');
    expect(post.mock.calls[0][1].renewalDate).toBeNull();
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1][1].revision).toBe(savedRevision);
});

it('provides license setup and blocks activation when no active license type exists', async () => {
    const browser = userEvent.setup();
    const { post } = openRegister({ types: [] });
    const dialog = await openEditor(browser);
    expect(await dialog.findByRole('link', { name: 'Manage License Types' })).toHaveAttribute('href', '/dashboard/admin/licenses/pools?section=types');
    expect(dialog.getByRole('button', { name: 'Save & Activate' })).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
});

it('follows the saved Draft actions and loads no type choices when purchase is not permitted', async () => {
    const browser = userEvent.setup();
    const { get } = openRegister({ detailAllowed: false });
    await browser.click(await screen.findByRole('button', { name: 'Edit Fixture subscription' }, { timeout: 5000 }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Subscription' }));
    expect(await dialog.findByRole('button', { name: 'Save as Draft' })).toBeVisible();
    expect(dialog.queryByRole('button', { name: 'Save & Activate' })).not.toBeInTheDocument();
    expect(dialog.queryByText('Purchase and activation')).not.toBeInTheDocument();
    expect(get.mock.calls.some(([path]) => path === '/licenses/types')).toBe(false);
});

it('explains missing purchase requirements individually without saving or submitting the Draft', async () => {
    const browser = userEvent.setup();
    const { patch, post } = openRegister({ role: 'it_manager', approvalAvailable: true, item: {
        ...draft, ownerEmployeeId: null, ownerName: null, responsibleManagerUserId: null, responsibleManagerName: null,
        scopeType: 'unassigned', startDate: null, billingStartDate: null, billingCycle: null,
        sourceCost: { currency: 'INR', monthlyAmount: '100' },
    } });
    const dialog = await openEditor(browser);
    await dialog.findByRole('option', { name: 'Named user' });
    await browser.click(dialog.getByRole('button', { name: 'Submit for Approval' }));
    expect(dialog.getByLabelText('Billing cycle')).toHaveFocus();
    const summary = within(dialog.getByRole('alert', { name: 'Subscription form validation' }));
    expect(summary.getByText('Select the responsible IT manager.')).toBeVisible();
    expect(dialog.getByRole('combobox', { name: 'Subscription owner' })).toHaveAccessibleDescription('Select the subscription owner.');
    expect(dialog.getByRole('combobox', { name: 'Responsible IT manager' })).toHaveAccessibleDescription('Select the responsible IT manager.');
    expect(dialog.getByLabelText('Organizational scope')).toHaveAccessibleDescription('Select the organizational scope.');
    expect(dialog.getByLabelText('Subscription start date')).toHaveAccessibleDescription('Enter the subscription start date.');
    expect(dialog.getByLabelText('Billing start date')).toHaveAccessibleDescription('Enter the billing start date.');
    expect(dialog.getByLabelText('Billing cycle')).toHaveAccessibleDescription('Select the contractual billing cycle.');
    expect(dialog.getByLabelText('Plan name')).toHaveAccessibleDescription('Enter the plan name.');
    expect(dialog.getByLabelText('License type')).toHaveAccessibleDescription('Select an active license type.');
    expect(dialog.getByLabelText('Purchased quantity')).toHaveAccessibleDescription(/Enter a whole purchased quantity/u);
    expect(dialog.getByLabelText('Unit price')).toHaveAccessibleDescription('Enter the verified unit price.');
    expect(dialog.getByLabelText('Effective date (UTC)')).toHaveAccessibleDescription(/Enter a purchase effective date/u);
    expect(dialog.getByRole('checkbox', { name: /verified the purchase details/u })).toHaveAccessibleDescription(/Confirm the price/u);
    await browser.selectOptions(dialog.getByLabelText('Organizational scope'), 'department');
    const submit = dialog.getByRole('button', { name: 'Submit for Approval' });
    expect(submit).toBeEnabled();
    await browser.click(submit);
    expect(dialog.getByLabelText('BUH', { exact: true })).toHaveAccessibleDescription('Select a BUH for this scope.');
    expect(dialog.getByLabelText('Division', { exact: true })).toHaveAccessibleDescription('Select a Division for this scope.');
    expect(dialog.getByLabelText('Department', { exact: true })).toHaveAccessibleDescription('Select a Department for this scope.');
    await browser.selectOptions(dialog.getByLabelText('Organizational scope'), 'unassigned');
    expect(patch).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    await browser.click(dialog.getByRole('button', { name: 'Save as Draft' }));
    expect(await screen.findByText('Subscription draft saved.')).toBeVisible();
    expect(patch).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
});

it('activates directly for an IT Admin when the saved policy allows it', async () => {
    const browser = userEvent.setup();
    const { post } = openRegister({ canReviewPurchase: false, item: { ...draft, purchaseReadiness: { complete: 0, total: 1, missing: 1,
        items: [{ key: 'plan', label: 'Plan name', done: false, stage: 'submission', owner: 'requester' }] } },
        approvalPolicy: { mode: 'always_required', currency: null, thresholdAmount: null, adminDirectActivation: true } });
    const dialog = await openEditor(browser);
    expect(dialog.getByRole('button', { name: 'Save as Draft' })).toBeEnabled();
    expect(dialog.queryByRole('button', { name: 'Submit for Approval' })).not.toBeInTheDocument();
    expect(dialog.queryByText(/eligible reviewer is unavailable/)).not.toBeInTheDocument();
    expect(dialog.getByRole('heading', { name: 'Before activating' })).toBeVisible();
    expect(dialog.getByText(/makes the subscription Active without an approval request/)).toBeVisible();
    await fillPurchase(browser, dialog, 'yearly');
    fireEvent.change(dialog.getByLabelText('Renewal date'), { target: { value: '2099-01-01' } });
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    expect(await screen.findByText('Subscription activated and license pool created.')).toBeVisible();
    expect(post.mock.calls.map(([path]) => path)).toEqual(['/subscriptions/42/activate-license-purchase']);
});

it('keeps approval for Managers, imported purchases and policies without direct activation', () => {
    const policy = { mode: 'always_required', currency: null, thresholdAmount: null };
    const actions = { activate: true, submit: true, canReviewPurchase: true, approvalPolicy: { ...policy, adminDirectActivation: true } };
    expect(openingPurchaseActions(actions, false, 'admin', {})).toMatchObject({ canActivate: true, canSubmit: false, blocker: null });
    expect(openingPurchaseActions(actions, false, 'manager', {})).toMatchObject({ canActivate: false, canSubmit: true });
    expect(openingPurchaseActions(actions, true, 'admin', {})).toMatchObject({ canActivate: false, canSubmit: true });
    expect(openingPurchaseActions({ ...actions, approvalPolicy: policy }, false, 'admin', {})).toMatchObject({ canActivate: false, canSubmit: true });
});

it('saves direct IT Admin activation as part of the approval policy', async () => {
    const browser = userEvent.setup();
    const approvers = [{ id: 1, displayName: 'Fixture Admin' }];
    vi.spyOn(approvalsApi, 'settings').mockResolvedValue({ canConfigure: true, approvers, candidates: approvers,
        policy: { mode: 'always_required', currency: null, thresholdAmount: null, revision: 1 } });
    const save = vi.spyOn(approvalsApi, 'saveSettings').mockResolvedValue({});
    render(<ApprovalPolicy onChange={() => {}} handleSessionError={() => false}/>);
    const option = await screen.findByRole('checkbox', { name: /activate new subscriptions directly/ });
    expect(option).not.toBeChecked();
    await browser.click(option);
    await browser.click(screen.getByRole('button', { name: 'Save approval policy' }));
    expect(save).toHaveBeenCalledExactlyOnceWith({ mode: 'always_required', adminDirectActivation: true, approverUserIds: [1], expectedRevision: 1 });
    await browser.selectOptions(await screen.findByLabelText('Approval rule for new subscriptions'), 'disabled');
    expect(screen.queryByRole('checkbox', { name: /activate new subscriptions directly/ })).not.toBeInTheDocument();
});

it('submits for approval from the IT Manager form without offering activation', async () => {
    const browser = userEvent.setup();
    const { post } = openRegister({ role: 'it_manager', approvalAvailable: true });
    const dialog = await openEditor(browser);
    expect(dialog.queryByRole('button', { name: 'Save & Activate' })).not.toBeInTheDocument();
    await fillPurchase(browser, dialog, 'yearly');
    fireEvent.change(dialog.getByLabelText('Renewal date'), { target: { value: '2099-01-01' } });
    await browser.click(dialog.getByRole('button', { name: 'Submit for Approval' }));
    expect(await screen.findByText('Subscription submitted for approval.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Request #10 — Pending Approval' })).toHaveAttribute('href',
        '/dashboard/it-manager/subscriptions/approval-requests?requestId=10');
    expect(post).toHaveBeenCalledExactlyOnceWith('/subscriptions/42/submit', expect.objectContaining({
        revision: savedRevision, licenseTypeId: 5, purchasedQuantity: 2, unitPrice: '12.50', currency: 'USD',
    }), { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
});

it('shows the API error when a draft saves and approval submission fails', async () => {
    const browser = userEvent.setup();
    const { patch, post } = openRegister({ role: 'it_manager', approvalAvailable: true });
    const dialog = await openEditor(browser);
    await fillPurchase(browser, dialog, 'yearly');
    fireEvent.change(dialog.getByLabelText('Renewal date'), { target: { value: '2099-01-01' } });
    post.mockRejectedValueOnce(new ApiError('The purchase revision changed.', 409, 'SUBSCRIPTION_CONFLICT'));
    const submit = dialog.getByRole('button', { name: 'Submit for Approval' });
    await browser.click(submit);
    const alert = await dialog.findByRole('alert', { name: 'Subscription form validation' });
    expect(alert).toHaveTextContent('Draft changes saved. Approval submission could not be confirmed. The purchase revision changed.');
    expect(alert).toHaveFocus();

    await browser.click(submit);
    expect(await screen.findByRole('link', { name: 'Request #10 — Pending Approval' })).toBeVisible();
    expect(patch.mock.calls[1][1].revision).toBe(savedRevision);
    expect(post).toHaveBeenCalledTimes(2);
});

it('locks a Pending Approval subscription against editing', async () => {
    openRegister({ item: { ...draft, status: 'pending_approval' }, approvalAvailable: true });
    const row = within((await screen.findByRole('cell', { name: draft.subscriptionName }, { timeout: 5000 })).closest('tr'));
    expect(row.queryByRole('button', { name: 'Edit Fixture subscription' })).not.toBeInTheDocument();
    expect(row.getAllByRole('button').map(button => button.getAttribute('aria-label').split(' ')[0])).toEqual(['View']);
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
    const firstPage = { page: 1, pageSize: 100, sort: 'subscriptionName', direction: 'asc' };
    expect(listRequests.map(([, options]) => options.params)).toEqual([firstPage, { ...firstPage, status: 'archived' }, firstPage]);
});

it('labels simulated procurement in the subscription register', async () => {
    openRegister({ item: {
        ...draft, status: 'active', isDemoLicense: true, cost: { currency: 'INR', totalAmount: '0.00', monthlyEquivalent: null },
    } });
    expect(await screen.findByRole('cell', { name: '₹0.00 / year' }, { timeout: 5000 })).toBeVisible();
});

const importedDraft = {
    ...draft, importedPurchase: true, seatlessPurchase: true, billingCycle: 'two_year',
    openingPurchase: {
        pricingModel: 'fixed', currency: 'INR', billingCycle: 'two_year', amount: '21107.92',
        monthlyEquivalent: '879.50', alternateAmounts: [{ currency: 'USD', amount: '251.28', billingCycle: 'two_year' }],
    },
};

it('prefills the recorded contract in the form and previews its monthly cost before approval is configured', async () => {
    const browser = userEvent.setup();
    const { get, post } = openRegister({ item: importedDraft, types: [] });
    const dialog = await openEditor(browser, 'Opening purchase');
    expect(await dialog.findByText('₹21,107.92 / 2 years')).toBeVisible();
    expect(dialog.getByText('$251.28 / 2 years')).toBeVisible();
    expect(dialog.getByLabelText('Effective date (UTC)')).toHaveValue('');
    expect(dialog.queryByLabelText('License type')).not.toBeInTheDocument();
    expect(dialog.queryByLabelText('Fixed price for the billing cycle')).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Submit for Approval' })).toBeDisabled();
    expect(dialog.getByText(/Finance approval configuration and submission access are required/)).toBeVisible();
    expect(dialog.queryByRole('button', { name: 'Save & Activate' })).not.toBeInTheDocument();
    await browser.click(dialog.getByRole('button', { name: 'Preview cost' }));
    const preview = within(await dialog.findByLabelText('Opening cost preview'));
    expect(preview.getByText('₹879.50 / month')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/subscriptions/42/opening-purchase/preview', {
        revision: draft.revision, pricingModel: 'fixed', billingCycle: 'two_year', currency: 'INR', fixedPrice: '21107.92',
    }, { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
    await browser.selectOptions(dialog.getByLabelText('Purchase currency'), 'USD');
    expect(dialog.queryByLabelText('Opening cost preview')).not.toBeInTheDocument();
    await browser.click(dialog.getByRole('button', { name: 'Preview cost' }));
    await dialog.findByLabelText('Opening cost preview');
    expect(post).toHaveBeenLastCalledWith('/subscriptions/42/opening-purchase/preview', {
        revision: draft.revision, pricingModel: 'fixed', billingCycle: 'two_year', currency: 'USD', fixedPrice: '251.28',
    }, { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
    expect(get.mock.calls.some(([path]) => path === '/licenses/types')).toBe(false);
});

it('submits a completed imported fixed purchase only through Finance approval', async () => {
    const browser = userEvent.setup();
    const { patch, post } = openRegister({ item: importedDraft, approvalAvailable: true });
    const dialog = await openEditor(browser, 'Opening purchase');
    fireEvent.change(dialog.getByLabelText('Plan name'), { target: { value: 'Verified plan' } });
    fireEvent.change(dialog.getByLabelText('Renewal date'), { target: { value: '2099-01-01' } });
    fireEvent.change(dialog.getByLabelText('Effective date (UTC)'), { target: { value: '2026-01-01' } });
    await browser.click(dialog.getByRole('checkbox', { name: /verified the fixed service purchase/i }));
    await browser.click(dialog.getByRole('button', { name: 'Submit for Approval' }));
    expect(await screen.findByText('Subscription submitted for approval.')).toBeVisible();
    expect(patch).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledExactlyOnceWith('/subscriptions/42/submit', {
        revision: savedRevision, planName: 'Verified plan', licenseTypeId: null, purchasedQuantity: 0,
        fixedPrice: '21107.92', currency: 'INR', pricingModel: 'fixed', billingCycle: 'two_year',
        effectiveFrom: '2026-01-01', renewalDate: '2099-01-01', verified: true,
    }, { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
});

it('keeps the contract total available while the pricing model and entitlements await confirmation', async () => {
    const browser = userEvent.setup();
    const { post } = openRegister({ item: { ...importedDraft, seatlessPurchase: false }, types: [], approvalAvailable: true });
    const dialog = await openEditor(browser, 'Opening purchase');
    expect(await dialog.findByLabelText('Pricing model')).toHaveValue('');
    expect(await dialog.findByText(/license type and purchased entitlement are still needed/i)).toBeVisible();
    expect(dialog.getByLabelText('License type')).toBeDisabled();
    expect(dialog.getByLabelText('Purchased quantity')).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Submit for Approval' })).toBeDisabled();
    await browser.click(dialog.getByRole('button', { name: 'Preview cost' }));
    expect(await dialog.findByLabelText('Opening cost preview')).toBeVisible();
    expect(post.mock.calls[0][1]).toHaveProperty('fixedPrice', '21107.92');
});

it('saves and restores opening purchase inputs even when approval policy is missing', async () => {
    const browser = userEvent.setup();
    const { patch, post } = openRegister({ canActivate: false, preparePurchase: true });
    const dialog = await openEditor(browser);
    await fillPurchase(browser, dialog, 'other_multi_year');
    fireEvent.change(dialog.getByLabelText('Billing duration in months'), { target: { value: '18' } });
    await browser.click(dialog.getByText('Optional financial terms', { exact: true }));
    fireEvent.change(dialog.getByLabelText('Discount amount (optional)'), { target: { value: '1.25' } });
    fireEvent.change(dialog.getByLabelText('Tax percentage (optional)'), { target: { value: '18' } });
    await browser.click(dialog.getByText('Recorded exchange rate (optional)'));
    await browser.type(dialog.getByLabelText('Exchange currency'), 'inr');
    await browser.type(dialog.getByLabelText('Exchange rate'), '83.33');
    expect(dialog.queryByRole('button', { name: 'Save & Activate' })).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Submit for Approval' })).not.toBeInTheDocument();
    await browser.click(dialog.getByRole('button', { name: 'Save as Draft' }));
    await screen.findByText('Subscription draft saved.');
    expect(patch).toHaveBeenCalledOnce();
    expect(patch.mock.calls[0][1]).toMatchObject({
        planName: 'Verified plan', billingCycle: 'other_multi_year', purchaseDraft: {
            licenseTypeId: '5', purchasedQuantity: '2', pricingModel: 'per_seat', unitPrice: '12.50', currency: 'USD',
            billingMonths: '18', discountAmount: '1.25', taxPercentage: '18', exchangeCurrency: 'INR', exchangeRate: '83.33',
            effectiveFrom: '2026-01-01', verified: true,
        },
    });
    expect(post).not.toHaveBeenCalled();
    const reopened = await openEditor(browser);
    await reopened.findByRole('option', { name: 'Named user' });
    expect(reopened.getByLabelText('License type')).toHaveValue('5');
    expect(reopened.getByLabelText('Purchased quantity')).toHaveValue(2);
    expect(reopened.getByLabelText('Unit price')).toHaveValue('12.50');
    expect(reopened.getByLabelText('Tax percentage (optional)')).not.toBeVisible();
    expect(reopened.getByLabelText('Billing duration in months')).toHaveValue(18);
    expect(reopened.getByLabelText('Exchange rate')).not.toBeVisible();
    expect(reopened.getByRole('checkbox', { name: /verified the purchase details/ })).toBeChecked();
    fireEvent.change(reopened.getByLabelText('Purchase currency'), { target: { value: 'US' } });
    await browser.click(reopened.getByRole('button', { name: 'Save as Draft' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1][1].purchaseDraft).toMatchObject({
        currency: 'US', discountAmount: '1.25', taxPercentage: '18', exchangeCurrency: 'INR', exchangeRate: '83.33',
    });
    expect(post).not.toHaveBeenCalled();
});

it('clears an opening cost preview when the form billing cycle changes', async () => {
    const browser = userEvent.setup();
    openRegister();
    const dialog = await openEditor(browser);
    await fillPurchase(browser, dialog, 'yearly');
    await browser.click(dialog.getByRole('button', { name: 'Preview cost' }));
    expect(await dialog.findByText('Preview monthly equivalent before tax')).toBeVisible();
    expect(dialog.getByText('Tax amount')).toBeVisible();
    expect(dialog.getByText('$25.25 / year')).toBeVisible();
    await browser.selectOptions(dialog.getByLabelText('Billing cycle'), 'quarterly');
    expect(dialog.queryByText('Preview monthly equivalent before tax')).not.toBeInTheDocument();
    await browser.selectOptions(dialog.getByLabelText('Billing cycle'), 'yearly');
    expect(dialog.queryByText('Preview monthly equivalent before tax')).not.toBeInTheDocument();
    expect(dialog.getByLabelText('Unit price')).toHaveValue('12.50');
});

it('uses gross rounded tax and the exact approval threshold to show the available action', async () => {
    const browser = userEvent.setup();
    openRegister({ approvalAvailable: true, canReviewPurchase: true,
        approvalPolicy: { mode: 'threshold', currency: 'USD', thresholdAmount: '25.19' } });
    const dialog = await openEditor(browser);
    await fillPurchase(browser, dialog, 'yearly');
    await browser.click(dialog.getByText('Optional financial terms', { exact: true }));
    fireEvent.change(dialog.getByLabelText('Discount amount (optional)'), { target: { value: '1.00' } });
    fireEvent.change(dialog.getByLabelText('Tax percentage (optional)'), { target: { value: '5' } });
    expect(dialog.getByRole('button', { name: 'Submit for Approval' })).toBeEnabled();
    expect(dialog.queryByRole('button', { name: 'Save & Activate' })).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Tax percentage (optional)'), { target: { value: '4.95' } });
    expect(dialog.getByRole('button', { name: 'Save & Activate' })).toBeEnabled();
    expect(dialog.queryByRole('button', { name: 'Submit for Approval' })).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Purchase currency'), { target: { value: 'INR' } });
    expect(dialog.getByText('Use USD for this approval threshold.')).toBeVisible();
    expect(dialog.queryByRole('button', { name: 'Save & Activate' })).not.toBeInTheDocument();
});

it('labels an authorized Manager no-review purchase as confirmation', async () => {
    const browser = userEvent.setup();
    const { post } = openRegister({ role: 'it_manager', canActivate: false, approvalAvailable: true,
        approvalPolicy: { mode: 'disabled' }, canReviewPurchase: false, noReview: true });
    const dialog = await openEditor(browser);
    await fillPurchase(browser, dialog, 'yearly');
    fireEvent.change(dialog.getByLabelText('Renewal date'), { target: { value: '2099-01-01' } });
    expect(dialog.queryByRole('button', { name: 'Submit for Approval' })).not.toBeInTheDocument();
    await browser.click(dialog.getByRole('button', { name: 'Confirm Purchase' }));
    expect(await screen.findByText('Subscription activated under the configured policy.')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/subscriptions/42/submit', expect.objectContaining({ currency: 'USD' }),
        { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
});

it('requires assignment and term fields for confirmation while allowing an incomplete Draft', async () => {
    const browser = userEvent.setup();
    const { patch, post } = openRegister({ item: { ...draft, ownerEmployeeId: null } });
    const dialog = await openEditor(browser);
    await fillPurchase(browser, dialog, 'yearly');
    fireEvent.change(dialog.getByLabelText('Renewal date'), { target: { value: '2099-01-01' } });
    await browser.click(dialog.getByRole('button', { name: 'Save & Activate' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Select a subscription owner and a responsible IT manager.');
    expect(patch).not.toHaveBeenCalled();
    await browser.click(dialog.getByRole('button', { name: 'Save as Draft' }));
    expect(await screen.findByText('Subscription draft saved.')).toBeVisible();
    expect(patch).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
});

it('saves an edited draft with server-assigned vendor and product placeholders', async () => {
    const browser = userEvent.setup();
    const { patch } = openRegister({ item: { ...draft, vendorUnspecified: true, productUnspecified: true } });
    const dialog = await openEditor(browser);
    const name = dialog.getByLabelText('Subscription name');
    await browser.clear(name);
    await browser.type(name, 'Renamed placeholder draft');
    await browser.click(dialog.getByRole('button', { name: 'Save as Draft' }));
    expect(await screen.findByText('Subscription draft saved.')).toBeVisible();
    expect(patch).toHaveBeenCalledOnce();
    expect(patch.mock.calls[0][1]).toMatchObject({ subscriptionName: 'Renamed placeholder draft', revision: draft.revision });
    expect(patch.mock.calls[0][1]).not.toHaveProperty('vendorId');
    expect(patch.mock.calls[0][1]).not.toHaveProperty('productId');
});

it('sets and clears an optional Cost Center on an active subscription using its saved department', async () => {
    const browser = userEvent.setup();
    let item = { ...draft, status: 'active', scopeType: 'department', scopeId: 11, departmentId: 11,
        departmentName: 'Operations', divisionName: 'Technology', costCenterId: null };
    const catalogs = vi.fn(async () => ({ data: { items: [
        { id: 51, costCenterName: 'Shared services', costCenterCode: 'OPS-01', status: 'active' },
    ], pagination: { page: 1, hasNext: false } } }));
    vi.spyOn(apiClient, 'get').mockImplementation(async (path, options) => {
        if (path === '/subscriptions/42') return { data: { item, actions: { edit: true } } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'purchase-csrf' } };
        if (path === '/subscriptions/catalog') return catalogs(options.params);
        throw new Error('Unexpected fixture GET ' + path);
    });
    const patch = vi.spyOn(apiClient, 'patch').mockImplementation(async (_path, body) => {
        item = { ...item, costCenterId: body.costCenterId, revision: savedRevision,
            costCenterName: body.costCenterId == null ? null : 'Shared services' };
        return { data: { item } };
    });
    const onSaved = vi.fn();
    const editor = () => render(<MemoryRouter><SubscriptionEditor record={item} workspace="admin"
        onClose={vi.fn()} onSaved={onSaved} handleSessionError={() => false}/></MemoryRouter>);
    const first = editor();
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Subscription' }));
    const center = await dialog.findByRole('combobox', { name: 'Cost Center' });
    expect(center).not.toBeRequired();
    await browser.click(center);
    await browser.click(await dialog.findByRole('option', { name: /Shared services/ }));
    expect(catalogs).toHaveBeenCalledWith(expect.objectContaining({ kind: 'costCenters', departmentId: '11' }));
    await browser.click(dialog.getByRole('button', { name: 'Save Changes' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(patch.mock.calls[0][1]).toEqual({ costCenterId: 51, revision: draft.revision });
    first.unmount();

    editor();
    const reopened = within(await screen.findByRole('dialog', { name: 'Edit Subscription' }));
    const savedCenter = await reopened.findByRole('combobox', { name: 'Cost Center' });
    expect(savedCenter).toHaveValue('Shared services');
    await browser.click(savedCenter);
    await browser.click(await reopened.findByRole('option', { name: 'No Cost Center' }));
    await browser.click(reopened.getByRole('button', { name: 'Save Changes' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1][1]).toEqual({ costCenterId: null, revision: savedRevision });
});

it('edits active subscription details without changing the saved contract terms', async () => {
    const browser = userEvent.setup();
    const item = { ...draft, status: 'active', planName: 'Saved plan', licenseTypeName: 'Named user',
        purchasedSeats: 4, cost: { currency: 'USD', totalAmount: '48.00' },
        purchaseOrderNumber: 'SAVED-PO', internalNotes: 'Existing record note' };
    vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/subscriptions/42') return { data: { item, actions: { edit: true } } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'purchase-csrf' } };
        throw new Error('Unexpected fixture GET ' + path);
    });
    const patch = vi.spyOn(apiClient, 'patch').mockImplementation(async (_path, body) => ({
        data: { item: { ...item, ...body } },
    }));
    const onSaved = vi.fn();
    render(<MemoryRouter><SubscriptionEditor record={item} workspace="admin"
        onClose={vi.fn()} onSaved={onSaved} handleSessionError={() => false}/></MemoryRouter>);
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Subscription' }));
    const name = await dialog.findByRole('textbox', { name: 'Subscription name' });
    expect(name).toHaveValue(item.subscriptionName);
    await browser.clear(name);
    await browser.type(name, 'Renamed active subscription');
    await browser.click(dialog.getByText('Current contract', { exact: true }));
    expect(dialog.getByText('Saved plan')).toBeVisible();
    expect(dialog.getByText('$48.00 / year', { exact: true })).toBeVisible();
    expect(dialog.getByText('Named user', { exact: true })).toBeVisible();
    expect(dialog.getByText('SAVED-PO', { exact: true })).toBeVisible();
    expect(dialog.queryByLabelText('Plan name')).not.toBeInTheDocument();
    expect(dialog.getByLabelText('Internal notes')).not.toBeVisible();
    await browser.click(dialog.getByText('References and notes', { exact: true }));
    expect(dialog.getByLabelText('Internal notes')).toHaveValue(item.internalNotes);
    await browser.type(dialog.getByLabelText('Vendor portal URL'), 'https://vendor.example.test');
    await browser.click(dialog.getByRole('button', { name: 'Save Changes' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(patch).toHaveBeenCalledExactlyOnceWith('/subscriptions/42', {
        vendorPortalUrl: 'https://vendor.example.test', revision: item.revision, editActive: true,
        subscriptionName: 'Renamed active subscription', scopeType: 'organization', scopeId: null,
    }, { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
});

it('prefills active terms and pricing and submits edits through the approval API', async () => {
    const browser = userEvent.setup();
    const item = { ...draft, status: 'active', planName: 'Saved plan', purchaseOrderNumber: 'SAVED-12',
        autoRenewal: true, renewalDate: '2099-12-28', endDate: '2099-12-31' };
    vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/subscriptions/42') return { data: { item, actions: { edit: true } } };
        if (path === '/subscriptions/42/amendment') return { data: { available: true, effectiveFrom: '2026-12-16',
            licenseTypeId: 5, pricingModel: 'per_seat', purchasedQuantity: 4, currency: 'USD', unitPrice: '12.00',
            occupiedQuantity: 2, minimumQuantity: 3 } };
        if (path === '/licenses/types') return { data: { items: licenseTypes } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'purchase-csrf' } };
        throw new Error('Unexpected fixture request ' + path);
    });
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { item: { id: '11', status: 'pending' } } });
    const patch = vi.spyOn(apiClient, 'patch');
    const onSaved = vi.fn();
    render(<MemoryRouter><SubscriptionEditor record={item} workspace="admin"
        onClose={vi.fn()} onSaved={onSaved} handleSessionError={() => false}/></MemoryRouter>);
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Subscription' }));
    await browser.click(await dialog.findByRole('button', { name: 'Edit contract and pricing' }));
    const plan = await dialog.findByLabelText('Plan name');
    expect(plan).toHaveValue('Saved plan');
    expect(dialog.getByLabelText('Purchase order number')).toHaveValue('SAVED-12');
    expect(dialog.getByLabelText('Purchase currency')).toHaveValue('USD');
    expect(dialog.getByLabelText('Unit price')).toHaveValue('12.00');
    expect(await dialog.findByRole('option', { name: 'Named user' })).toBeVisible();
    expect(dialog.getByLabelText('License type')).toHaveValue('5');
    const quantity = dialog.getByLabelText('Purchased quantity');
    expect(quantity).toHaveValue(4);
    await browser.type(dialog.getByLabelText('Amendment reason'), 'Updated contract and entitlement');
    await browser.click(dialog.getByRole('checkbox', { name: /I verified the purchase details/ }));
    fireEvent.change(quantity, { target: { value: '2' } });
    await browser.click(dialog.getByRole('button', { name: 'Submit contract changes for approval' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Release any seats');
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(quantity, { target: { value: '6' } });
    fireEvent.change(plan, { target: { value: 'Revised plan' } });
    await browser.click(dialog.getByRole('button', { name: 'Submit contract changes for approval' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith({ item: { id: '11', status: 'pending' } }, 'amendment'));
    expect(patch).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledExactlyOnceWith('/subscriptions/42/amendment', expect.objectContaining({
        revision: item.revision, licenseTypeId: 5, purchasedQuantity: 6, planName: 'Revised plan',
        billingCycle: 'yearly', currency: 'USD', unitPrice: '12.00', verified: true,
    }), { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
});

it('saves an incomplete Domain Draft from the compact form', async () => {
    const browser = userEvent.setup();
    const item = { ...draft, subscriptionName: 'example.test' };
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/subscriptions/domains/42') return { data: { item, actions: { edit: true, preparePurchase: true } } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'purchase-csrf' } };
        throw new Error('Unexpected fixture GET ' + path);
    });
    const patch = vi.spyOn(apiClient, 'patch').mockImplementation(async (_path, body) => ({
        data: { item: { ...item, ...body } },
    }));
    const post = vi.spyOn(apiClient, 'post').mockImplementation(async path => { throw new Error('Unexpected fixture POST ' + path); });
    const onSaved = vi.fn();
    render(<MemoryRouter><SubscriptionEditor domain record={item} workspace="admin"
        onClose={vi.fn()} onSaved={onSaved} handleSessionError={() => false}/></MemoryRouter>);
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Domain' }));
    expect(await dialog.findByLabelText('Registration date')).toHaveValue('2026-01-01');
    expect(dialog.getByLabelText('Expiry/Renewal date')).toHaveValue('');
    expect(dialog.getByLabelText('Purchase order number')).not.toBeVisible();
    for (const label of ['Maximum users', 'Plan name', 'License type', 'Purchased quantity', 'Exchange rate', 'Equivalent amount']) {
        expect(dialog.queryByLabelText(label)).not.toBeInTheDocument();
    }
    fireEvent.change(dialog.getByLabelText('Purchase amount'), { target: { value: '999.00' } });
    await browser.selectOptions(dialog.getByRole('combobox', { name: 'Purchase currency' }), 'INR');
    await browser.click(dialog.getByRole('button', { name: 'Save Changes' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(patch).toHaveBeenCalledExactlyOnceWith('/subscriptions/domains/42', expect.objectContaining({
        revision: item.revision, purchaseDraft: expect.objectContaining({
            pricingModel: 'fixed', fixedPrice: '999.00', currency: 'INR', verified: false,
        }),
    }), { headers: { 'X-CSRF-Token': 'purchase-csrf' } });
    expect(get.mock.calls.some(([path]) => path === '/licenses/types')).toBe(false);
    expect(post).not.toHaveBeenCalled();
});

it.each(['per_seat', 'fixed'])('edits %s pricing through approval and retains the saved quantity', async pricingModel => {
    const browser = userEvent.setup();
    const item = { ...draft, status: 'active', planName: 'Existing plan', endDate: '2099-12-31', renewalDate: '2099-12-28' };
    vi.spyOn(apiClient, 'get').mockImplementation(async path => {
        if (path === '/subscriptions/42') return { data: { item, actions: { edit: true } } };
        if (path === '/subscriptions/42/amendment') return { data: { available: true, effectiveFrom: '2026-12-16',
            licenseTypeId: 5, pricingModel, purchasedQuantity: 4, currency: 'INR',
            [pricingModel === 'fixed' ? 'fixedPrice' : 'unitPrice']: pricingModel === 'fixed' ? '10000.00' : '2500.00',
            occupiedQuantity: 2, minimumQuantity: 3 } };
        if (path === '/licenses/types') return { data: { items: [...licenseTypes, { id: 9, name: 'Device license', status: 'active' }] } };
        if (path === '/auth/csrf') return { data: { csrfToken: 'purchase-csrf' } };
        throw new Error('Unexpected request ' + path);
    });
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { item: { id: '11', status: 'pending' } } });
    render(<MemoryRouter><SubscriptionEditor record={item} workspace="admin"
        onClose={vi.fn()} onSaved={vi.fn()} handleSessionError={() => false}/></MemoryRouter>);
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Subscription' }));
    await browser.click(await dialog.findByRole('button', { name: 'Edit contract and pricing' }));
    await dialog.findByRole('option', { name: 'Device license' });
    expect(dialog.getByLabelText('Saved term start date (UTC)')).toHaveValue(item.startDate);
    expect(dialog.getByLabelText('Saved term start date (UTC)')).toHaveAttribute('readonly');
    const to = pricingModel === 'fixed' ? 'per_seat' : 'fixed';
    await browser.selectOptions(dialog.getByLabelText('Pricing model'), to);
    fireEvent.change(dialog.getByLabelText(to === 'fixed' ? 'Fixed price for the billing cycle' : 'Unit price'),
        { target: { value: to === 'fixed' ? '12000.00' : '3000.00' } });
    expect(dialog.getByLabelText('Purchased quantity')).toHaveValue(4);
    await browser.type(dialog.getByLabelText('Amendment reason'), 'Changed contract model');
    await browser.click(dialog.getByRole('checkbox', { name: /I verified the purchase details/ }));
    await browser.selectOptions(dialog.getByLabelText('License type'), '9');
    await browser.click(dialog.getByRole('button', { name: 'Submit contract changes for approval' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Release all assigned and reserved seats');
    expect(post).not.toHaveBeenCalled();
    await browser.selectOptions(dialog.getByLabelText('License type'), '5');
    await browser.click(dialog.getByRole('button', { name: 'Submit contract changes for approval' }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    expect(post.mock.calls[0][1]).toMatchObject({
        pricingModel: to, purchasedQuantity: 4, licenseTypeId: 5, currency: 'INR',
        [to === 'fixed' ? 'fixedPrice' : 'unitPrice']: to === 'fixed' ? '12000.00' : '3000.00',
    });
    expect(post.mock.calls[0][1]).not.toHaveProperty(to === 'fixed' ? 'unitPrice' : 'fixedPrice');
    expect(post.mock.calls[0][1]).not.toHaveProperty('startDate');
    expect(post.mock.calls[0][1]).not.toHaveProperty('autoRenewal');
});

it.each(['draft', 'active'])('uses scoped owner choices in the %s editor and keeps the saved owner initially', async status => {
    const browser = userEvent.setup();
    const item = { ...draft, status, scopeType: 'department', scopeId: 11, departmentId: 11, departmentName: 'Operations' };
    const catalogs = vi.fn(async () => ({ data: { items: [
        { id: 19, fullName: 'Scoped replacement', departmentId: 11 },
    ], pagination: { page: 1, hasNext: false } } }));
    vi.spyOn(apiClient, 'get').mockImplementation(async (path, options) => {
        if (path === '/subscriptions/42') return { data: { item, actions: { edit: true } } };
        if (path === '/subscriptions/catalog') return catalogs(options.params);
        throw new Error('Unexpected request ' + path);
    });
    render(<MemoryRouter><SubscriptionEditor record={item} workspace="admin"
        onClose={vi.fn()} onSaved={vi.fn()} handleSessionError={() => false}/></MemoryRouter>);
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Subscription' }));
    const owner = await dialog.findByRole('combobox', { name: 'Subscription owner' });
    expect(owner).toHaveValue('Subscription owner');
    await browser.click(owner);
    await browser.click(await dialog.findByRole('option', { name: 'Scoped replacement' }));
    expect(catalogs).toHaveBeenCalledWith(expect.objectContaining({ kind: 'owners', scopeType: 'department', scopeId: '11' }));
    await browser.selectOptions(dialog.getByLabelText('Organizational scope'), 'organization');
    expect(dialog.getByRole('combobox', { name: 'Subscription owner' })).toHaveValue('Scoped replacement');
    await browser.selectOptions(dialog.getByLabelText('Organizational scope'), 'unassigned');
    expect(dialog.getByRole('combobox', { name: 'Subscription owner' })).toHaveValue('');
});
