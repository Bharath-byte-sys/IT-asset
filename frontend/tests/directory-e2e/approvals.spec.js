import { staffDashboardGrants } from '../staff-dashboard-fixture.js';
import { expect, test } from '@playwright/test';

const managerHome = '/dashboard/it-manager';
const adminHome = '/dashboard/admin';
const section = '/subscriptions/approval-requests';
const snapshot = {
    planName: 'Professional', purchasedQuantity: 6, billingCycle: 'monthly', startDate: '2026-11-01',
    endDate: '2027-01-01', renewalDate: '2026-12-01', unitPrice: '10.00', discountAmount: '3.00',
    taxPercentage: '5.0000', taxAmount: '2.85', totalAmount: '59.85', monthlyEquivalent: '57.00',
    currency: 'USD', ownerName: 'Service Owner', responsibleManagerName: 'Fixture Manager',
};
const initialDraft = {
    id: 52, subscriptionName: 'Engineering Service', status: 'draft', billingCycle: 'monthly',
    vendorId: 2, vendorName: 'Publisher', productId: 3, productName: 'Engineering Suite',
    ownerEmployeeId: 43, ownerName: 'Service Owner', responsibleManagerUserId: 44, responsibleManagerName: 'Fixture Manager',
    scopeType: 'organization', revision: 'a'.repeat(64), currency: null,
};
const baseItem = {
    id: 101, requestType: 'subscription', subscriptionId: initialDraft.id, renewalId: null,
    subscriptionName: initialDraft.subscriptionName, vendorName: 'Publisher', productName: 'Engineering Suite',
    requesterName: 'Fixture Manager', buhName: 'Engineering BUH', divisionName: 'Engineering Division',
    departmentName: 'Design Department', requestedAmount: '59.85', currency: 'USD',
    submittedAt: '2026-11-27T08:00:00.000Z', status: 'pending', snapshot,
    history: [{ id: 201, action: 'submitted', actorName: 'Fixture Manager', newStatus: 'pending',
        previousStatus: null, occurredAt: '2026-11-27T08:00:00.000Z', remarks: null }],
};
const statuses = ['pending', 'approved', 'rejected', 'returned', 'withdrawn'];

async function fixture(page, { manager = false, unconfigured = false } = {}) {
    const home = manager ? managerHome : adminHome;
    const user = { id: manager ? '44' : '65', displayName: manager ? 'Fixture Manager' : 'Fixture Admin',
        email: 'fixture-user@example.test', role: manager ? 'it_manager' : 'admin' };
    const state = {
        queries: [], writes: [], draft: { ...initialDraft },
        requests: manager || unconfigured ? [] : [structuredClone(baseItem), ...Array.from({ length: 16 }, (_, index) => ({
            ...baseItem, id: 102 + index, subscriptionName: 'Renewal case ' + String(index + 1).padStart(2, '0'),
            status: 'approved', requestType: 'renewal', renewalId: 345 + index, currency: 'EUR', requestedAmount: '125.00',
            snapshot: { ...snapshot, expectedSeats: 8, renewalCurrency: 'EUR' },
        }))],
        policy: unconfigured ? null : { revision: 4, mode: 'always_required', thresholdAmount: null, currency: null },
        approvers: unconfigured ? [] : [{ id: 65, displayName: 'Fixture Admin' }],
        hasNotification: !manager && !unconfigured,
        read: false,
        unexpected: [],
    };
    const actions = item => item.status !== 'pending' ? {} : manager ? { withdraw: true }
        : { approve: true, reject: true, return: true };
    const view = item => ({ ...item, actions: actions(item) });
    const subscriptionActions = () => {
        const edit = manager && state.draft.status === 'draft';
        const policy = state.policy;
        return { edit, ...(edit && { preparePurchase: true }), ...(edit && policy && {
            submit: true, canReviewPurchase: true,
            approvalPolicy: { mode: policy.mode, thresholdAmount: policy.thresholdAmount, currency: policy.currency },
        }) };
    };
    const current = () => ({ policy: state.policy, approvers: state.approvers,
        candidates: [{ id: 65, displayName: 'Fixture Admin' }], canConfigure: !manager });

    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        const json = (body, status = 200) => route.fulfill({ json: body, status });
        if (path === '/auth/me') return json({ user, passwordChangeRequired: false });
        if (path === '/auth/csrf') return json({ csrfToken: 'approval-fixture-csrf' });
        if (path === '/notifications') return json({ items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } });
        if (path === '/dashboards/' + (manager ? 'it-manager' : 'admin')) return json({ user, role: user.role, capabilities: staffDashboardGrants[user.role] });
        if (path === '/subscriptions') return json({ items: [state.draft], actions: subscriptionActions() });
        if (path === '/subscriptions/52' && method === 'PATCH') {
            expect(request.headers()['x-csrf-token']).toBe('approval-fixture-csrf');
            const payload = request.postDataJSON();
            state.writes.push({ method, path, payload });
            state.draft = { ...state.draft, ...payload, revision: 'b'.repeat(64) };
            return json({ item: state.draft });
        }
        if (path === '/subscriptions/52') return json({ item: state.draft, actions: subscriptionActions() });
        if (path === '/licenses/types') return json({
            items: [{ id: 71, code: 'named', name: 'Named user', status: 'active' }],
        });
        if (path === '/subscriptions/52/status-change-requests' && method === 'GET') {
            return json({ error: { code: 'STATUS_CHANGE_SCHEMA_UNAVAILABLE', message: 'This fixture uses the purchase approval schema.' } }, 503);
        }
        if (path === '/subscriptions/52/approval-history') {
            return json({ items: state.requests.map(view) });
        }
        if (path === '/subscriptions/52/financial') return json({ subscriptionId: 52, isDemo: false,
            current: null, invoiceTotals: [], renewalForecast: null, seatUsage: null, history: [],
        });
        if (path === '/approvals') {
            const query = Object.fromEntries(url.searchParams);
            state.queries.push(query);
            const items = state.requests.filter(item =>
                (!query.q || item.subscriptionName.toLowerCase().includes(query.q.toLowerCase())) &&
                (!query.status || item.status === query.status) &&
                (!query.requestType || item.requestType === query.requestType));
            if (query.sort === 'subscriptionName') {
                items.sort((a, b) => (query.direction === 'asc' ? 1 : -1) * a.subscriptionName.localeCompare(b.subscriptionName));
            }
            const pageNumber = Number(query.page);
            const pageSize = Number(query.pageSize);
            return json({
                items: items.slice((pageNumber - 1) * pageSize, pageNumber * pageSize).map(view),
                summary: { total: state.requests.length,
                    ...Object.fromEntries(statuses.map(status => [status, state.requests.filter(item => item.status === status).length])) },
                pagination: { page: pageNumber, pageSize, total: items.length, totalPages: Math.max(1, Math.ceil(items.length / pageSize)) },
                actions: { configure: !manager }, policyConfigured: state.policy !== null,
            });
        }
        if (path === '/approvals/settings' && method === 'GET') return json(current());
        if (path === '/approvals/notifications') return json({ items: state.hasNotification ? [{
            id: 81, requestId: 101, action: 'submitted', message: 'Engineering Service needs a decision.',
            createdAt: baseItem.submittedAt, readAt: state.read ? baseItem.submittedAt : null,
        }] : [], unreadCount: state.hasNotification && !state.read ? 1 : 0 });
        const match = /^\/approvals\/(\d+)$/u.exec(path);
        if (match && method === 'GET') {
            const item = state.requests.find(request => String(request.id) === match[1]);
            return item ? json({ item: view(item) }) : json({ error: { code: 'NOT_FOUND', message: 'Request not found.' } }, 404);
        }
        if (path === '/subscriptions/52/submit' || path === '/approvals/settings' || path.startsWith('/approvals/101/')
                || path === '/approvals/notifications/81/read') {
            expect(request.headers()['x-csrf-token']).toBe('approval-fixture-csrf');
            const payload = request.postDataJSON();
            state.writes.push({ method, path, payload });
            if (path === '/subscriptions/52/submit') {
                state.draft.status = 'pending_approval';
                const item = { ...structuredClone(baseItem), requestedAmount: '72.00', snapshot: { ...snapshot, totalAmount: '72.00' } };
                state.requests.push(item);
                return json({ item: view(item), subscriptionStatus: state.draft.status }, 201);
            }
            if (path === '/approvals/notifications/81/read') {
                state.read = true;
                return json({ read: true });
            }
            if (path === '/approvals/settings') {
                const { mode, thresholdAmount, currency } = payload;
                state.policy = { revision: 1, mode, thresholdAmount, currency };
                state.approvers = current().candidates.filter(account => payload.approverUserIds.includes(account.id));
                return json(current());
            }
            const item = state.requests.find(request => request.id === 101);
            const operation = path.split('/').at(-1);
            expect(actions(item)[operation]).toBe(true);
            const status = { approve: 'approved', reject: 'rejected', return: 'returned', withdraw: 'withdrawn' }[operation];
            item.status = status;
            item.remarks = payload.remarks ?? null;
            item.decisionActorName = user.displayName;
            item.decisionAt = '2026-11-27T10:00:00.000Z';
            item.history.push({ id: 202, action: status, actorName: user.displayName, occurredAt: item.decisionAt,
                previousStatus: 'pending', newStatus: status, remarks: item.remarks });
            state.draft.status = status === 'approved' ? 'active' : 'draft';
            return json({ item: view(item) });
        }
        state.unexpected.push(path);
        return json({ error: { code: 'UNEXPECTED', message: 'Unexpected fixture API call.' } }, 500);
    });
    return { home, state };
}

const dialog = page => page.getByRole('dialog', { name: 'Approval request #101' });

test('Admin sees approver notifications and the immutable amount before returning a request with remarks', async ({ page }) => {
    const { home, state } = await fixture(page);
    await page.goto(home + section);
    await expect(page.getByRole('heading', { name: 'Approval Requests', exact: true })).toBeVisible();
    await expect(page.getByText('Total Requests', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Notifications (1 unread)' }).click();
    await expect(page.getByText('Engineering Service needs a decision.')).toBeVisible();
    await page.getByRole('button', { name: 'Open request #101' }).click();
    await expect(dialog(page).getByText('USD 59.85', { exact: true })).toBeVisible();
    await expect(dialog(page).getByText('USD 57.00', { exact: true })).toBeVisible();
    await expect(dialog(page).getByText('Service Owner', { exact: true })).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Reject', exact: true }).click();
    await dialog(page).getByLabel('Rejection reason').fill('short');
    await dialog(page).getByRole('button', { name: 'Confirm Reject' }).click();
    expect(state.writes).toHaveLength(1);
    await dialog(page).getByRole('button', { name: 'Back to request' }).click();
    await dialog(page).getByRole('button', { name: 'Send Back', exact: true }).click();
    await dialog(page).getByLabel('Correction remarks').fill('Confirm the corrected seat quantity.');
    await dialog(page).getByRole('button', { name: 'Confirm Send Back' }).click();
    await expect(dialog(page).getByText('Request returned for correction.')).toBeVisible();
    await expect(dialog(page).getByRole('listitem').filter({ hasText: 'Confirm the corrected seat quantity.' })).toBeVisible();
    await expect(dialog(page).getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
    expect(state.writes).toEqual([
        { method: 'POST', path: '/approvals/notifications/81/read', payload: {} },
        { method: 'POST', path: '/approvals/101/return', payload: { remarks: 'Confirm the corrected seat quantity.' } },
    ]);
    await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('combobox', { name: 'Request type', exact: true }).selectOption('renewal');
    await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('subscriptionName');
    await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption('asc');
    await expect(page.getByRole('cell', { name: 'Renewal case 01', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View request #102' }).click();
    const renewal = page.getByRole('dialog', { name: 'Approval request #102' });
    await expect(renewal.getByText('USD 59.85', { exact: true })).toBeVisible();
    await expect(renewal.getByText('EUR 125.00', { exact: true })).toBeVisible();
    await renewal.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('cell', { name: 'Renewal case 16', exact: true })).toBeVisible();
    expect(state.queries.at(-1)).toMatchObject({ requestType: 'renewal', sort: 'subscriptionName', direction: 'asc', page: '2' });
    await page.getByRole('searchbox', { name: 'Search approval requests' }).fill('case 08');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Renewal case 08', exact: true })).toBeVisible();
    expect(state.queries.at(-1)).toMatchObject({ q: 'case 08', page: '1' });
    expect(state.unexpected).toEqual([]);
});

test('Configuration starts unconfigured and persists the explicitly selected threshold and Admin account', async ({ page }) => {
    const { home, state } = await fixture(page, { unconfigured: true });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(home + section);
    await expect(page.getByText('Approval policy is awaiting configuration.', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Configure policy' }).click();
    await expect(page.getByText('No approval policy is configured.')).toBeVisible();
    await expect(page.getByText(/conservative implementation default is: an IT Manager submits, an authorized IT Admin decides/)).toBeVisible();
    await expect(page.getByText(/^Production authorization: this setting records the application rule only\./)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save approval policy' })).toBeDisabled();
    await page.getByLabel('Approval rule for new subscriptions').selectOption('threshold');
    await page.getByLabel('Threshold amount').fill('1250.25');
    await page.getByLabel('Threshold currency').fill('usd');
    await page.getByRole('checkbox', { name: 'Fixture Admin' }).check();
    await page.getByRole('button', { name: 'Save approval policy' }).click();
    await expect(page.getByText('Approval policy saved.')).toBeVisible();
    await expect(page.getByText('Approval required above a threshold of USD 1250.25.')).toBeVisible();
    await expect(page.getByText(/^Production authorization: this setting records the application rule only\./)).toBeVisible();
    expect(state.writes).toEqual([{ method: 'PUT', path: '/approvals/settings', payload: {
        expectedRevision: null, mode: 'threshold', thresholdAmount: '1250.25', currency: 'USD', approverUserIds: [65],
    } }]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('Manager submits their saved draft with purchase terms, sees the pending lock, and withdraws through Approval & History', async ({ page }) => {
    const { home, state } = await fixture(page, { manager: true });
    await page.goto(home + '/subscriptions');
    await page.getByRole('button', { name: 'Edit Engineering Service' }).click();
    const purchase = page.getByRole('dialog', { name: 'Edit Subscription' });
    await expect(purchase.getByRole('button', { name: 'Save & Activate' })).toHaveCount(0);
    const today = new Date().toISOString().slice(0, 10);
    const future = new Date(Date.now() + 86_400_000 * 30).toISOString().slice(0, 10);
    await expect(purchase.getByRole('group', { name: 'Subscription configuration' })).toBeVisible();
    await purchase.getByLabel('Plan name', { exact: true }).fill('Professional');
    await purchase.getByLabel('Subscription start date', { exact: true }).fill(today);
    await purchase.getByLabel('Billing start date', { exact: true }).fill(today);
    await purchase.getByLabel('Renewal date', { exact: true }).fill(future);
    await expect(purchase.getByRole('group', { name: 'Purchase and activation' })).toBeVisible();
    await purchase.getByRole('combobox', { name: 'License type', exact: true }).selectOption('71');
    await purchase.getByLabel('Purchased quantity').fill('6');
    await purchase.getByLabel('Unit price', { exact: true }).fill('12.00');
    await purchase.getByLabel('Purchase currency', { exact: true }).fill('USD');
    await purchase.getByLabel('Effective date (UTC)').fill(today);
    await purchase.getByLabel('Purchase reference or reason').fill('Verified invoice reference');
    await purchase.getByRole('checkbox', { name: /verified the purchase details/i }).check();
    await purchase.getByRole('button', { name: 'Submit for Approval' }).click();
    await expect(page.getByText('Subscription submitted for approval.', { exact: false })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Pending approval', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit Engineering Service' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Submit Engineering Service for approval' })).toHaveCount(0);
    await page.getByRole('button', { name: 'View Engineering Service' }).click();
    const view = page.getByRole('dialog', { name: 'Engineering Service' });
    await view.getByRole('tab', { name: 'Approval History', exact: true }).click();
    await expect(view.getByRole('heading', { name: 'Approval & History' })).toBeVisible();
    await view.getByRole('link', { name: 'Request #101' }).click();
    await expect(page).toHaveURL(new RegExp(section + '\\?requestId=101$'));
    await expect(dialog(page).getByText('USD 72.00', { exact: true })).toBeVisible();
    await expect(dialog(page).getByRole('button', { name: /^(Approve|Reject|Send Back)$/u })).toHaveCount(0);
    await dialog(page).getByRole('button', { name: 'Withdraw', exact: true }).click();
    await dialog(page).getByLabel('Remarks (optional)').fill('Vendor updated the quote.');
    await dialog(page).getByRole('button', { name: 'Confirm Withdraw' }).click();
    await expect(dialog(page).getByText('Request withdrawn.')).toBeVisible();
    await expect(dialog(page).getByRole('listitem').filter({ hasText: 'Vendor updated the quote.' })).toBeVisible();
    expect(state.writes[0]).toMatchObject({ path: '/subscriptions/52', method: 'PATCH', payload: {
        revision: initialDraft.revision, planName: 'Professional', startDate: today, billingStartDate: today, renewalDate: future,
    } });
    expect(state.writes[1]).toMatchObject({ path: '/subscriptions/52/submit', method: 'POST', payload: {
        revision: 'b'.repeat(64), planName: 'Professional', purchasedQuantity: 6, unitPrice: '12.00', currency: 'USD', verified: true,
    } });
    expect(state.writes[2]).toMatchObject({ path: '/approvals/101/withdraw', payload: { remarks: 'Vendor updated the quote.' } });
    await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('link', { name: 'All Subscriptions', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit Engineering Service' })).toBeEnabled();
    expect(state.unexpected).toEqual([]);
});


test('Authorized Admin approves only the pending request, and blank remarks remain optional', async ({ page }) => {
    const { home, state } = await fixture(page);
    await page.goto(home + section + '?requestId=101');
    const request = dialog(page);
    await expect(request.getByRole('button', { name: 'Approve', exact: true })).toBeInViewport();
    await expect(request.getByRole('button', { name: 'Reject', exact: true })).toBeInViewport();
    await request.getByRole('button', { name: 'Approve', exact: true }).click();
    await request.getByRole('button', { name: 'Confirm Approve', exact: true }).click();
    await expect(request.getByText('Request approved.', { exact: true })).toBeVisible();
    await expect(request.getByRole('listitem').filter({ hasText: 'Fixture Admin' })).toContainText('Pending → Approved');
    await expect(request.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
    expect(state.writes).toEqual([{ path: '/approvals/101/approve', method: 'POST', payload: {} }]);
});
