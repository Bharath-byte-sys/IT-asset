import { expect, test } from '@playwright/test';
import { staffDashboardFixture, staffDashboardGrants } from '../staff-dashboard-fixture.js';

const asOf = '2026-11-27';
const upcoming = {
    termId: 21, subscriptionId: 41, subscriptionName: 'Saved Engineering Subscription', vendorName: 'Fixture Publisher',
    productName: 'Fixture Suite', planName: 'Professional', currency: 'INR', previousCost: '120000.00',
    renewalDate: '2026-12-02', renewalStatus: 'upcoming', renewalOwnerName: 'Fixture Renewal Owner',
    startDate: '2025-12-02', endDate: '2026-12-02', billingCycle: 'yearly',
    purchasedSeats: 30, assignedSeats: 18, pendingSeats: 2, reminderDue: true, autoRenewal: false,
    revision: 'a'.repeat(64), canReview: true, canCancel: false, canDecide: false, canComplete: false,
};
const expired = { ...upcoming, termId: 22, subscriptionId: 42, subscriptionName: 'Expired Fixture Subscription',
    renewalDate: '2026-11-20', expired: true, renewalStatus: 'review_required', reminderDue: false, canReview: false };
const demo = { ...upcoming, termId: 23, subscriptionId: 43, subscriptionName: 'Auto-renewing Demo Subscription',
    renewalDate: '2027-01-10', isDemo: true, autoRenewal: true, reminderDue: false, renewalStatus: 'renewal_rejected' };
const summary = { dueWithin7: 1, dueWithin15: 1, dueWithin30: 1, dueWithin60: 2, expired: 1, autoRenewal: 1,
    expectedByCurrency: [{ currency: 'USD', amount: '200.00' }] };

async function renewalFixture(page, { role = 'admin', allowed = true, write = false, conflict = false, approvable = false, approved = false, documents = false } = {}) {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const user = { id: 'renewal-reader', email: 'renewal-fixture@example.test', displayName: 'Renewal Fixture', role };
    const fixture = { list: [], actions: [], item: { ...upcoming }, unexpected: [] };
    if (documents) fixture.item.renewalId = 54;
    const actions = { review: write, cancel: write && role === 'admin', approve: false, submit: approvable, complete: approved };
    if (approvable || approved) {
        fixture.item = { ...fixture.item, renewalStatus: approved ? 'renewal_approved' : 'review_required',
            expectedRenewalCost: '150.00', expectedSeats: 30, renewalCurrency: 'USD',
            canSubmit: approvable, canComplete: approved,
            ...(approved && { approvalRequestId: 65, approvalRequestStatus: 'approved', canReview: false }) };
    }
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/dashboards/' + slug) return route.fulfill({ json: { user, role, capabilities: staffDashboardGrants[user.role] } });
        if (path === '/dashboards/' + slug + '/overview') return route.fulfill({ json: staffDashboardFixture() });
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'renewal-csrf' } });
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        if (path === '/renewals') {
            const params = Object.fromEntries(url.searchParams);
            fixture.list.push(params);
            if (!allowed) return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Renewal read denied' } } });
            const entries = [fixture.item, expired, demo];
            const items = entries.filter(row => {
                if (params.renewalStatus === 'expired') return row.expired;
                if (params.autoRenewal === 'true' && !row.autoRenewal) return false;
                if (params.days && (row.expired || row.isDemo && Number(params.days) < 60)) return false;
                return !params.renewalStatus || row.renewalStatus === params.renewalStatus;
            });
            return route.fulfill({ json: { asOf, items, summary, actions, pagination: {
                page: Number(params.page), pageSize: Number(params.pageSize), total: items.length, totalPages: 1,
            } } });
        }
        if (path === '/subscriptions/41/financial') return route.fulfill({ json: {
            subscriptionId: 41, isDemo: false, current: null, invoiceTotals: [], renewalForecast: null, seatUsage: null,
            history: [{ id: 2, termId: 21, currency: 'INR', totalAmount: '120000.00', pricingModel: 'fixed',
                billingCycle: 'yearly', effectiveFrom: '2025-12-02', effectiveTo: null, planName: 'Professional' }],
        } });
        if (documents && path === '/subscriptions/41/documents') {
            expect(Object.fromEntries(url.searchParams)).toEqual({ documentType: 'renewal', relatedRecordId: '54' });
            return route.fulfill({ json: { items: [{ id: 68, documentType: 'renewal', originalFilename: 'Confirmed renewal.pdf',
                uploadedAt: '2026-11-27T00:00:00.000Z' }], actions: { upload: false }, options: { allowedDocumentTypes: [] } } });
        }
        const match = /^\/renewals\/terms\/(21|22|23)(?:\/(review|decision|submit|complete))?$/.exec(path);
        if (match) {
            const [, id, action] = match;
            if (!action) return route.fulfill({ json: { actions, item: [fixture.item, expired, demo].find(row => row.termId === Number(id)) } });
            expect(request.method()).toBe('POST');
            expect(request.headers()['x-csrf-token']).toBe('renewal-csrf');
            const draft = request.postDataJSON();
            fixture.actions.push({ action, draft, id });
            if (conflict && fixture.actions.length === 1) {
                fixture.item = { ...fixture.item, revision: 'c'.repeat(64) };
                return route.fulfill({ status: 409, json: { error: { code: 'RENEWAL_CONFLICT', message: 'The renewal changed. Reload it.' } } });
            }
            if (action === 'submit') {
                fixture.item = { ...fixture.item, canSubmit: false, canReview: false, canCancel: false,
                    approvalRequestId: 65, approvalRequestStatus: 'pending' };
                return route.fulfill({ json: { item: fixture.item, approvalRequestId: 65 }, status: 201 });
            }
            if (action === 'complete') {
                fixture.item = { ...fixture.item, renewalStatus: 'renewed', canComplete: false };
                return route.fulfill({ json: { item: fixture.item, successorTermId: 99, financialPeriodId: 68 } });
            }
            fixture.item = action === 'review'
                ? { ...fixture.item, ...draft, revision: 'b'.repeat(64), renewalStatus: 'review_required', canCancel: true }
                : { ...fixture.item, renewalStatus: 'cancelled', canReview: false, canCancel: false,
                    decisionReason: draft.reason, revision: 'd'.repeat(64) };
            return route.fulfill({ json: { item: fixture.item } });
        }
        fixture.unexpected.push(path);
        return route.fulfill({ status: 500, json: { error: { code: 'UNEXPECTED_FIXTURE_REQUEST' } } });
    });
    await page.goto('/dashboard/' + slug);
    // The Admin sidebar keeps the Subscriptions group collapsed until it is opened.
    const group = page.getByRole('button', { name: 'Subscriptions', exact: true });
    const link = page.getByRole('link', { name: 'Renewals', exact: true });
    await expect(group.or(link).first()).toBeVisible();
    if (!await link.isVisible() && await group.getAttribute('aria-expanded') !== 'true') await group.click();
    await link.click();
    return fixture;
}

const schedule = page => page.getByRole('table', { name: 'Renewal schedule' });
const open = (page, name = upcoming.subscriptionName) => page.getByRole('button', { name: 'View renewal for ' + name });
const details = page => page.getByRole('dialog', { name: 'Renewal details' });

test('Admin views saved renewal dates, 7/15/30/60-day windows, expiry, auto-renewal, and read-only details', async ({ page }) => {
    const fixture = await renewalFixture(page);
    await expect(page).toHaveURL(/\/dashboard\/admin\/subscriptions\/renewals$/);
    await expect(schedule(page).getByRole('cell', { name: 'INR 1,20,000.00' }).first()).toBeVisible();
    await expect(schedule(page).getByText('Reminder due')).toBeVisible();
    await expect(page.getByText('USD 200.00')).toBeVisible();
    for (const days of ['7', '15', '30', '60']) {
        const button = page.getByRole('button', { name: 'Due in ' + days + ' days', exact: true });
        await button.click();
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        await expect(schedule(page).getByText(upcoming.subscriptionName)).toBeVisible();
        expect(fixture.list.at(-1)).toEqual({ days, page: '1', pageSize: '15' });
    }
    await page.getByRole('button', { name: 'Expired', exact: true }).click();
    await expect(schedule(page).getByText(expired.subscriptionName)).toBeVisible();
    await expect(schedule(page).getByText('Contract expired')).toBeVisible();
    expect(fixture.list.at(-1).renewalStatus).toBe('expired');
    await page.getByRole('button', { name: 'Auto-renewal enabled', exact: true }).click();
    await expect(schedule(page).getByText(demo.subscriptionName)).toBeVisible();
    expect(fixture.list.at(-1).autoRenewal).toBe('true');
    await open(page, demo.subscriptionName).click();
    await expect(details(page).getByText('Renewal Rejected', { exact: true })).toBeVisible();
    await expect(details(page).getByRole('button', { name: 'Start review' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(open(page, demo.subscriptionName)).toBeFocused();
    await page.getByRole('button', { name: 'All renewals' }).click();
    await open(page).click();
    await expect(details(page).getByText('Fixture Renewal Owner')).toBeVisible();
    await expect(details(page).getByRole('button', { name: 'Start review' })).toHaveCount(0);
    await details(page).getByRole('button', { name: 'Subscription financial history', exact: true }).click();
    await expect(details(page).getByRole('heading', { name: 'Subscription Financial History', exact: true })).toBeVisible();
    await expect(details(page).getByText('2025-12-02 onward')).toBeVisible();
    expect(fixture.actions).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
});

test('Manager reaches documents for the persisted renewal record from Renewal Details', async ({ page }) => {
    const fixture = await renewalFixture(page, { role: 'it_manager', documents: true });
    await open(page).click();
    await details(page).getByRole('button', { name: 'Renewal documents', exact: true }).click();
    await expect(details(page).getByRole('button', { name: 'Download Confirmed renewal.pdf' })).toBeVisible();
    await expect(details(page).getByRole('button', { name: 'Upload document' })).toHaveCount(0);
    expect(fixture.unexpected).toEqual([]);
});

test('authorized Manager saves a forecast without cancellation, approval, or completion controls', async ({ page }) => {
    const fixture = await renewalFixture(page, { role: 'it_manager', write: true });
    await expect(page).toHaveURL(/\/dashboard\/it-manager\/subscriptions\/renewals$/);
    await open(page).click();
    const dialog = details(page);
    await dialog.getByRole('button', { name: 'Start review' }).click();
    await dialog.getByLabel('Expected renewal cost').fill('1225.50');
    await dialog.getByLabel('Expected currency').fill('usd');
    await dialog.getByLabel('Expected seats').fill('34');
    await dialog.getByLabel('Review remarks').fill('Quote received');
    await dialog.getByRole('button', { name: 'Save renewal review' }).click();
    await expect(page.getByText('Renewal review saved.')).toBeVisible();
    await expect(schedule(page).getByText('USD 1,225.50')).toBeVisible();
    expect(fixture.actions[0]).toEqual({ id: '21', action: 'review', draft: {
        revision: 'a'.repeat(64), expectedRenewalCost: '1225.50', renewalCurrency: 'USD', expectedSeats: 34, remarks: 'Quote received',
    } });
    await open(page).click();
    await expect(dialog.getByText('Approval requires a configured renewal approver.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: /approve|reject|mark renewed/i })).toHaveCount(0);
    for (const name of ['Cancel renewal review', 'Complete renewal']) {
        await expect(dialog.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    expect(fixture.actions).toHaveLength(1);
    expect(fixture.unexpected).toEqual([]);
});

test('a stale renewal draft requires a fresh read before another submission', async ({ page }) => {
    const fixture = await renewalFixture(page, { role: 'it_manager', write: true, conflict: true });
    await open(page).click();
    const dialog = details(page);
    await dialog.getByRole('button', { name: 'Start review' }).click();
    await dialog.getByLabel('Expected renewal cost').fill('1000');
    await dialog.getByRole('button', { name: 'Save renewal review' }).click();
    await expect(dialog.getByRole('alert')).toContainText('The renewal changed.');
    await expect(dialog.getByRole('button', { name: 'Save renewal review' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Reload renewal' }).click();
    await dialog.getByRole('button', { name: 'Start review' }).click();
    await dialog.getByLabel('Expected renewal cost').fill('1120');
    await dialog.getByRole('button', { name: 'Save renewal review' }).click();
    await expect(page.getByText('Renewal review saved.')).toBeVisible();
    expect(fixture.actions.at(-1).draft.revision).toBe('c'.repeat(64));
});

test('Manager without renewal access sees the server denial', async ({ page }) => {
    const fixture = await renewalFixture(page, { role: 'it_manager', allowed: false });
    await expect(page.getByRole('alert')).toContainText('You do not have permission to view renewals.');
    await expect(page.getByRole('group', { name: 'Renewal windows' })).toHaveCount(0);
    expect(fixture.actions).toEqual([]);
});


test('Manager sends the saved quote to Approval Requests and cannot change it while pending', async ({ page }) => {
    const fixture = await renewalFixture(page, { role: 'it_manager', write: true, approvable: true });
    await open(page).click();
    const dialog = details(page);
    await dialog.getByRole('button', { name: 'Submit renewal for approval' }).click();
    await dialog.getByRole('button', { name: 'Confirm submission' }).click();
    await expect(page.getByText('Renewal submitted for approval.')).toBeVisible();
    expect(fixture.actions).toEqual([{ id: '21', action: 'submit', draft: { revision: 'a'.repeat(64) } }]);
    await open(page).click();
    await expect(dialog.getByRole('link', { name: 'View approval request #65' }))
        .toHaveAttribute('href', '/dashboard/it-manager/subscriptions/approval-requests?requestId=65');
    for (const name of ['Update review', 'Cancel renewal review', 'Complete renewal']) {
        await expect(dialog.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    expect(fixture.unexpected).toEqual([]);
});

test('authorized Admin completes the separately approved renewal with verified contract terms', async ({ page }) => {
    const fixture = await renewalFixture(page, { approved: true });
    await open(page).click();
    const dialog = details(page);
    await expect(dialog.getByRole('link', { name: 'View approval request #65' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Complete renewal', exact: true }).click();
    const today = new Date().toISOString().slice(0, 10);
    const following = new Date(Date.now() + 86_400_000 * 31).toISOString().slice(0, 10);
    await dialog.getByLabel('Effective date (UTC)', { exact: true }).fill(today);
    await dialog.getByLabel('Next renewal date (UTC)', { exact: true }).fill(following);
    await dialog.getByLabel('Unit price', { exact: true }).fill('5.00');
    await dialog.getByLabel('Completion reason', { exact: true }).fill('Signed renewal contract');
    await expect(dialog.getByLabel('Purchased seats', { exact: true })).toHaveValue('30');
    await expect(dialog.getByLabel('Currency', { exact: true })).toHaveValue('USD');
    await dialog.getByRole('checkbox', { name: 'I verified the renewed contract and approved quote.' }).check();
    await dialog.getByRole('button', { name: 'Confirm renewal completion', exact: true }).click();
    await expect(page.getByText('Renewal completed and financial period saved.')).toBeVisible();
    expect(fixture.actions).toEqual([{ id: '21', action: 'complete', draft: {
        revision: 'a'.repeat(64), verified: true, planName: 'Professional', effectiveFrom: today,
        endDate: null, renewalDate: following, billingCycle: 'yearly', currency: 'USD', pricingModel: 'per_seat',
        purchasedQuantity: 30, unitPrice: '5.00', autoRenewal: false, renewalNoticeDays: null, reason: 'Signed renewal contract',
    } }]);
    expect(fixture.unexpected).toEqual([]);
});

test('a fixed-price service without license pools is reviewed with 0 seats and completed at a fixed price', async ({ page }) => {
    const seatless = { purchasedSeats: null, assignedSeats: null, pendingSeats: null, pricingModel: 'fixed' };
    const review = await renewalFixture(page, { write: true });
    Object.assign(review.item, seatless);
    await open(page).click();
    const dialog = details(page);
    await dialog.getByRole('button', { name: 'Start review' }).click();
    await expect(dialog.getByLabel('Expected seats')).toHaveValue('0');
    await dialog.getByLabel('Expected renewal cost').fill('1534.00');
    await dialog.getByRole('button', { name: 'Save renewal review' }).click();
    await expect(page.getByText('Renewal review saved.')).toBeVisible();
    expect(review.actions[0].draft.expectedSeats).toBe(0);

    Object.assign(review.item, { renewalStatus: 'renewal_approved', canReview: false });
    await page.unrouteAll({ behavior: 'wait' });
    const completion = await renewalFixture(page, { approved: true });
    Object.assign(completion.item, seatless, { expectedSeats: 0 });
    await open(page).click();
    await dialog.getByRole('button', { name: 'Complete renewal', exact: true }).click();
    await expect(dialog.getByLabel('Pricing model')).toHaveValue('fixed');
    await expect(dialog.getByLabel('Purchased seats', { exact: true })).toHaveValue('0');
    await expect(dialog.getByLabel('Fixed price for the billing cycle')).toBeVisible();
});

test('a domain renewal uses one expiry date, no plan and no seats', async ({ page }) => {
    const fixture = await renewalFixture(page, { approved: true });
    Object.assign(fixture.item, { isDomain: true, planName: null, purchasedSeats: null, expectedSeats: 0, pricingModel: 'fixed', overdue: true });
    await page.getByRole('button', { name: 'Due in 7 days', exact: true }).click();
    await expect(schedule(page).getByText('Overdue', { exact: true })).toBeVisible();
    await open(page).click();
    const dialog = details(page);
    await expect(dialog.getByText('Overdue', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Complete renewal', exact: true }).click();
    const today = new Date().toISOString().slice(0, 10);
    const expiry = new Date(Date.now() + 86_400_000 * 365).toISOString().slice(0, 10);
    await expect(dialog.getByLabel('Maximum allowed users')).toHaveCount(0);
    await expect(dialog.getByLabel('Next renewal date (UTC)')).toHaveCount(0);
    await dialog.getByLabel('Effective date (UTC)', { exact: true }).fill(today);
    await dialog.getByLabel('New expiry/renewal date (UTC)').fill(expiry);
    await dialog.getByLabel('Fixed price for the billing cycle').fill('150.00');
    await dialog.getByLabel('Completion reason', { exact: true }).fill('Registrar renewal confirmed');
    await dialog.getByRole('checkbox', { name: 'I verified the renewed contract and approved quote.' }).check();
    await dialog.getByRole('button', { name: 'Confirm renewal completion', exact: true }).click();
    await expect(page.getByText('Renewal completed and financial period saved.')).toBeVisible();
    expect(fixture.actions[0].draft).toMatchObject({ planName: '', endDate: expiry, renewalDate: expiry,
        pricingModel: 'fixed', purchasedQuantity: 0, fixedPrice: '150.00' });
});

test('a finalized rejection stays visible while a new linked request is saved', async ({ page }) => {
    const fixture = await renewalFixture(page, { write: true });
    Object.assign(fixture.item, { renewalStatus: 'renewal_rejected', canReview: false, canRestart: true, expectedRenewalCost: '900.00',
        renewalCurrency: 'INR', expectedSeats: 30, remarks: 'Old remarks', previousRenewals: [{ renewalId: 4, renewalStatus: 'cancelled',
            expectedRenewalCost: '800.00', renewalCurrency: 'INR', expectedSeats: 30, decidedAt: '2026-11-20T00:00:00.000Z',
            decisionReason: 'Earlier quote withdrawn', cancellationReason: 'Vendor changed the offer', cancelledAt: '2026-11-21T00:00:00.000Z',
            approvalRequestId: '61' }] });
    await open(page).click();
    const dialog = details(page);
    await expect(dialog.getByText(/Earlier quote withdrawn/)).toBeVisible();
    await expect(dialog.getByText(/Cancelled 2026-11-21 . Vendor changed the offer/)).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'Approval request #61' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Start review' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Start new request' }).click();
    await expect(dialog.getByLabel('Review remarks')).toHaveValue('');
    await dialog.getByLabel('Expected renewal cost').fill('850.00');
    await dialog.getByRole('button', { name: 'Save new renewal request' }).click();
    await expect(page.getByText('New renewal request saved.')).toBeVisible();
    expect(fixture.actions[0]).toMatchObject({ action: 'review', draft: { expectedRenewalCost: '850.00', expectedSeats: 30 } });
});

test('an Admin can cancel an approved renewal before completion', async ({ page }) => {
    const fixture = await renewalFixture(page, { approved: true, write: true });
    fixture.item.canCancel = true;
    await open(page).click();
    const dialog = details(page);
    await expect(dialog.getByRole('button', { name: 'Complete renewal', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel approved renewal' }).click();
    await dialog.getByLabel('Cancellation reason').fill('Vendor contract ended');
    await dialog.getByRole('button', { name: 'Confirm review cancellation' }).click();
    await expect(page.getByText('Renewal review cancelled.')).toBeVisible();
    expect(fixture.actions[0]).toMatchObject({ action: 'decision', draft: { decision: 'cancelled', reason: 'Vendor contract ended' } });
});
