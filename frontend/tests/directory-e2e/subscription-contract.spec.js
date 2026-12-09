import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { staffDashboardFixture, staffDashboardGrants } from '../staff-dashboard-fixture.js';

const contract = {
    id: 42, subscriptionName: 'Fixture Contract', vendorId: 21, vendorName: 'Fixture Publisher',
    productId: 31, productName: 'Fixture Application', billingCycle: 'monthly', status: 'active',
};
const period = {
    id: 59, currency: 'USD', effectiveFrom: '2024-01-01', effectiveTo: '2024-01-31',
    pricingModel: 'per_seat', quantity: 2, unitPrice: '20.00', totalAmount: '40.00',
    discountAmount: '0.00', taxPercentage: '0.00', exchangeCurrency: 'INR', exchangeRate: '83.1250',
};
const cancellationDate = '2025-01-15';
const pdfFixture = Buffer.from('%PDF-1.4\n% Synthetic browser-download fixture.\n');
const name = 'Signed Contract.pdf';
const supportingDocument = {
    id: 5, subscriptionId: contract.id, mimeType: 'application/pdf', fileSize: pdfFixture.length, uploadedBy: 3,
    uploadedAt: '2025-01-10T10:00:00.000Z', sha256: 'a'.repeat(64),
    documentType: 'financial_adjustment', relatedRecordId: period.id, originalFilename: 'Correction Evidence.pdf',
};

function replyStatusChange(route, { path, method, url, admin, state, requests }) {
    const json = (value, status = 200) => route.fulfill({ status, json: value });
    const pending = requests.find(item => item.status === 'pending');
    const impact = { licensePools: 1, assignedSeats: 1, pendingReservations: 1,
        renewalDate: '2025-01-31', financialPeriods: [{ ...period, monthlyEquivalent: period.totalAmount }],
        financialThroughDate: cancellationDate };
    const view = item => ({ ...item, actions: item.status === 'pending'
        ? admin ? { approve: true, reject: true } : { withdraw: true } : {} });
    if (path === '/subscriptions/42/status-change-requests' && method === 'GET') {
        return json({ status: state.status, impact, effectiveDate: cancellationDate,
            actions: { suspend: !pending && state.status === 'active', reactivate: !pending && state.status === 'suspended',
                cancel: !pending && ['active', 'suspended'].includes(state.status) },
            pendingRequestId: pending?.id, blockedReason: pending ? 'A status change is already pending.' : null });
    }
    if (path === '/subscriptions/42/status-change-requests') {
        expect(admin).toBe(false);
        expect(route.request().headers()['x-csrf-token']).toBe('contract-test-csrf');
        const { action, reason, effectiveDate } = route.request().postDataJSON();
        const id = String(requests.length + 13);
        const requestedStatus = { suspend: 'suspended', reactivate: 'active', cancel: 'cancelled' }[action];
        const submittedAt = cancellationDate + 'T09:00:00Z';
        const item = { ...contract, id, subscriptionId: contract.id, requestType: 'status_change', status: 'pending',
            requestedAmount: null, currency: null, requesterName: 'Contract Manager', submittedAt,
            snapshot: { currentStatus: state.status, requestedStatus, action, reason, effectiveDate, impact },
            history: [{ id: id + '1', actorName: 'Contract Manager', action: 'submitted', newStatus: 'pending', occurredAt: submittedAt }] };
        requests.push(item);
        return json({ item: view(item), subscriptionStatus: state.status }, 201);
    }
    if (path === '/approvals/notifications') return json({ items: [], unreadCount: 0 });
    if (path === '/approvals') {
        const items = requests.filter(item => !url.searchParams.get('requestType') ||
            item.requestType === url.searchParams.get('requestType'));
        return json({ items: items.map(view), actions: { statusChange: true },
            summary: { total: requests.length, pending: pending ? 1 : 0 },
            pagination: { page: 1, pageSize: 10, total: items.length, totalPages: 1 } });
    }
    const match = /^\/approvals\/(\d+)(?:\/(approve|reject))?$/u.exec(path);
    if (!match) return null;
    const item = requests.find(request => request.id === match[1]);
    if (!item) return json({ error: { message: 'Request not found.' } }, 404);
    if (method === 'GET') return json({ item: view(item) });
    expect(admin).toBe(true);
    const { remarks } = route.request().postDataJSON();
    expect(remarks.length).toBeGreaterThanOrEqual(10);
    const approved = match[2] === 'approve';
    item.status = approved ? 'approved' : 'rejected';
    item.decisionAt = cancellationDate + 'T10:00:00Z';
    item.decisionActorName = 'Contract Admin';
    item.remarks = remarks;
    item.history.push({ id: item.id + '2', actorName: 'Contract Admin', action: item.status,
        previousStatus: 'pending', newStatus: item.status, occurredAt: item.decisionAt, remarks });
    if (approved) state.status = item.snapshot.requestedStatus;
    return json({ item: view(item) });
}

async function useContractFixture(page, role, workflow = null) {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const admin = role === 'admin';
    const user = { id: 'fixture-user', role, email: 'contract@example.test', displayName: 'Contract User' };
    const state = workflow?.state ?? {
        status: 'active', documents: [supportingDocument], invoices: [], adjustments: [], writes: [],
        allocations: [
            { id: 81, licensePoolId: 12, employeeName: 'Fixture Employee', employeeId: 783, status: 'allocated' },
            { id: 82, licensePoolId: 12, employeeName: 'Fixture Reservation', employeeId: 784, status: 'pending' },
        ],
    };
    if (workflow) workflow.state = state;
    const current = () => ({ ...contract, status: state.status });
    const lifecycle = () => ({
        status: state.status,
        actions: {
            suspend: admin && state.status === 'active', reactivate: admin && state.status === 'suspended',
            cancel: admin && ['active', 'suspended'].includes(state.status), expire: false,
            archive: admin && state.status === 'cancelled' && state.allocations.length === 0,
        },
        impact: {
            assignedSeats: state.allocations.filter(item => item.status === 'allocated').length,
            pendingReservations: state.allocations.filter(item => item.status === 'pending').length,
            cancellationDate, canRevoke: true, openAllocations: state.allocations,
            financialPeriods: state.status === 'active' ? [{ ...period, monthlyEquivalent: period.totalAmount }] : [],
        },
    });
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/dashboards/' + slug) return route.fulfill({ json: { user, role, capabilities: staffDashboardGrants[role] } });
        if (path === '/dashboards/' + slug + '/overview') return route.fulfill({ json: staffDashboardFixture() });
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'contract-test-csrf' } });
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        if (path === '/subscriptions') return route.fulfill({ json: { actions: {}, items:
            (url.searchParams.get('status') === 'archived') === (state.status === 'archived') ? [current()] : [],
        } });
        if (path === '/subscriptions/42') return route.fulfill({ json: { item: current(), actions: {} } });
        if (workflow && (path.startsWith('/approvals') || path.endsWith('/status-change-requests'))) {
            const response = replyStatusChange(route, { path, method, url, admin, state, requests: workflow.requests });
            if (response) return response;
        }
        if (workflow && path === '/subscriptions/42/approval-history') {
            return route.fulfill({ json: { items: workflow.requests } });
        }
        if (path === '/subscriptions/42/approval-history') return route.fulfill({ json: { items: admin ? [{
            id: 4, requestType: 'subscription', status: 'approved', requesterName: 'Finance requester',
            requestedAmount: '40.00', currency: 'USD', submittedAt: '2024-01-01T10:00:00Z',
            decisionAt: '2024-01-02T10:00:00Z', decisionActorName: 'Finance approver', policyRevision: 1, history: [],
        }] : [] } });
        if (path === '/subscriptions/42/financial') return route.fulfill({ json: {
            subscriptionId: 42, history: [period], current: null, invoiceTotals: [], renewalForecast: null,
        } });
        if (method !== 'GET') {
            expect(request.headers()['x-csrf-token']).toBe('contract-test-csrf');
            state.writes.push({ method, path, payload: path.endsWith('/documents') ? null : request.postDataJSON() });
        }
        if (path === '/subscriptions/42/lifecycle') return route.fulfill({ json: lifecycle() });
        const transition = /^\/subscriptions\/42\/(suspend|reactivate|cancel|archive)$/u.exec(path);
        if (transition) {
            state.status = { suspend: 'suspended', reactivate: 'active', cancel: 'cancelled', archive: 'archived' }[transition[1]];
            return route.fulfill({ json: lifecycle() });
        }
        const revoke = /^\/licenses\/allocations\/(81|82)\/revoke$/u.exec(path);
        if (revoke) {
            state.allocations = state.allocations.filter(item => item.id !== Number(revoke[1]));
            return route.fulfill({ json: { item: { id: Number(revoke[1]), status: 'revoked' } } });
        }
        if (path === '/subscriptions/42/documents') {
            if (method === 'GET') {
                const allowedDocumentTypes = ['contract', 'invoice', 'price_revision', 'renewal', ...(admin ? ['financial_adjustment'] : [])];
                const items = state.documents.filter(item => {
                    const type = url.searchParams.get('documentType');
                    const relation = url.searchParams.get('relatedRecordId');
                    return (!type || item.documentType === type) && (!relation || String(item.relatedRecordId) === relation);
                });
                return route.fulfill({ json: { actions: { upload: true }, items, options: {
                    allowedDocumentTypes, mimeTypes: ['application/pdf'], maxBytes: 1048576, targets: {
                        invoice: state.invoices.map(invoice => ({ id: invoice.id, label: invoice.invoiceNumber })),
                        financial_adjustment: [{ id: period.id, label: 'January financial period' }],
                    },
                } } });
            }
            expect(request.postDataBuffer()).toEqual(pdfFixture);
            expect(request.headers()['content-type']).toBe('application/pdf');
            const relation = url.searchParams.get('relatedRecordId');
            const item = { ...supportingDocument, id: state.documents.length + 100,
                documentType: url.searchParams.get('documentType'), relatedRecordId: relation ? Number(relation) : null,
                originalFilename: decodeURIComponent(request.headers()['x-document-filename']),
            };
            state.documents.push(item);
            return route.fulfill({ status: 201, json: { item } });
        }
        const documentRequest = /^\/subscriptions\/42\/documents\/(\d+)(\/download)?$/u.exec(path);
        if (documentRequest) {
            const item = state.documents.find(row => row.id === Number(documentRequest[1]));
            return documentRequest[2] ? route.fulfill({ contentType: 'application/pdf', body: pdfFixture })
                : route.fulfill({ json: { item } });
        }
        if (path === '/subscriptions/42/invoices') {
            if (method === 'GET') return route.fulfill({ json: { actions: { record: true, pay: admin }, items: state.invoices } });
            const item = { ...request.postDataJSON(), id: 912, paymentStatus: 'unpaid' };
            state.invoices.push(item);
            return route.fulfill({ status: 201, json: { item } });
        }
        if (path === '/subscriptions/42/invoices/912/payment' && method === 'PATCH') {
            const { paidOn, paymentReference } = request.postDataJSON();
            const item = { ...state.invoices[0], paymentStatus: 'paid', paymentReference, paidAt: paidOn + 'T00:00:00.000Z' };
            state.invoices[0] = item;
            return route.fulfill({ json: { item } });
        }
        if (path === '/subscriptions/42/financial-adjustments') {
            if (method === 'GET') return route.fulfill({ json: { actions: { record: admin, post: false }, items: state.adjustments,
                recordingBlocker: admin ? null : 'An authorized administrator can record a pending financial adjustment.' } });
            const payload = request.postDataJSON();
            const item = { ...payload, id: 68, createdBy: 3, createdByName: 'Fixture Finance Admin', createdAt: '2025-01-15T12:00:00.000Z',
                documentFilename: supportingDocument.originalFilename, originalPeriodFrom: '2025-01-01',
                status: 'pending_policy', originalValues: period,
                correctedValues: { ...period, unitPrice: payload.unitPrice, totalAmount: '44.00' } };
            state.adjustments.push(item);
            return route.fulfill({ status: 201, json: { item } });
        }
        return route.fulfill({ status: 404, json: { error: { message: 'Unexpected contract fixture request.' } } });
    });
    await page.goto('/dashboard/' + slug + '/subscriptions');
    await page.getByRole('button', { name: 'View Fixture Contract' }).click();
    return state;
}

test('Manager submits status changes and Admin decisions persist through refresh', async ({ page, context }) => {
    const workflow = { requests: [] };
    const state = await useContractFixture(page, 'it_manager', workflow);
    const adminPage = await context.newPage();
    await useContractFixture(adminPage, 'admin', workflow);
    await adminPage.goto('/dashboard/admin/subscriptions/approval-requests');

    const details = () => page.getByRole('dialog', { name: 'Fixture Contract' });
    async function submit(action, reason) {
        await details().getByRole('tab', { name: 'Renewals & Lifecycle' }).click();
        await details().getByRole('button', { name: 'Request Status Change', exact: true }).click();
        await details().getByLabel('Requested status').selectOption(action);
        if (action === 'cancel') {
            await expect(details().getByLabel('Effective date (UTC)')).toHaveValue(cancellationDate);
        }
        await details().getByLabel('Reason', { exact: true }).fill(reason);
        const impact = details().getByRole('region', { name: 'Status change impact' });
        await expect(impact.getByText('License pools')).toBeVisible();
        await expect(impact.getByText('2025-01-31')).toBeVisible();
        await details().getByRole('button', { name: 'Submit status change request', exact: true }).click();
        await expect(details().getByText('Status change submitted for approval. The current status remains in effect.')).toBeVisible();
    }

    await submit('suspend', 'Review technical access before proceeding');
    expect(state.status).toBe('active');
    await expect(details().getByRole('link', { name: 'View request #13' })).toBeVisible();
    await details().getByRole('tab', { name: 'Approval History' }).click();
    await expect(details().getByRole('link', { name: 'Request #13' })).toBeVisible();
    await expect(details().getByText('Suspended', { exact: true })).toBeVisible();
    await details().getByRole('link', { name: 'Request #13' }).click();
    const managerHistory = page.getByRole('dialog', { name: 'Approval request #13' });
    await expect(managerHistory.getByText('Pending', { exact: true })).toBeVisible();
    await expect(managerHistory.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);

    await adminPage.reload();
    const requestType = adminPage.getByRole('combobox', { name: 'Request type', exact: true });
    await requestType.selectOption('status_change');
    await adminPage.getByRole('button', { name: 'View request #13' }).click();
    const approval = adminPage.getByRole('dialog', { name: 'Approval request #13' });
    await expect(approval.getByText('Subscription status change', { exact: true })).toBeVisible();
    await expect(approval.getByText('Review technical access before proceeding')).toBeVisible();
    await expect(approval.getByText('Contract Manager', { exact: true })).toBeVisible();
    await expect(approval.getByRole('button', { name: 'Send Back', exact: true })).toHaveCount(0);
    await approval.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(approval.getByLabel('Approval remarks')).toHaveAttribute('required', '');
    await approval.getByLabel('Approval remarks').fill('Approved for access review');
    await approval.getByRole('button', { name: 'Confirm Approve' }).click();
    await expect(approval.getByText('Request approved.')).toBeVisible();
    expect(state.status).toBe('suspended');
    expect(state.allocations).toHaveLength(2);

    await page.reload();
    await expect(managerHistory.getByText('Approved for access review').first()).toBeVisible();
    await page.goto('/dashboard/it-manager/subscriptions');
    await page.getByRole('button', { name: 'View Fixture Contract' }).click();
    await submit('cancel', 'The contract has reached the offboarding review');
    expect(state.status).toBe('suspended');

    await approval.getByRole('button', { name: 'Close request details' }).click();
    await adminPage.reload();
    await adminPage.getByRole('button', { name: 'View request #14' }).click();
    const rejection = adminPage.getByRole('dialog', { name: 'Approval request #14' });
    await rejection.getByRole('button', { name: 'Reject', exact: true }).click();
    await rejection.getByLabel('Rejection reason').fill('Keep suspended until the compliance review');
    await rejection.getByRole('button', { name: 'Confirm Reject' }).click();
    await expect(rejection.getByText('Request rejected.')).toBeVisible();
    expect(state.status).toBe('suspended');
    await details().getByRole('tab', { name: 'Approval History' }).click();
    await expect(details().getByText('Rejected', { exact: true }).first()).toBeVisible();
});

test('Admin reviews cancellation impact, preserves seats until revocation, and archives when eligible', async ({ page }) => {
    const state = await useContractFixture(page, 'admin');
    const details = page.getByRole('dialog', { name: 'Fixture Contract' });
    await expect(details.getByRole('tab')).toHaveText([
        'Overview', 'Renewals & Lifecycle', 'Financial History', 'Invoices', 'Documents', 'Approval History',
    ]);
    await details.getByRole('tab', { name: 'Renewals & Lifecycle', exact: true }).click();
    await expect(details.getByRole('link', { name: 'Open renewal history', exact: true }))
        .toHaveAttribute('href', '/dashboard/admin/subscriptions/renewals?q=Fixture%20Contract');
    await details.getByRole('button', { name: 'Suspend', exact: true }).click();
    await details.getByLabel('Reason', { exact: true }).fill('Service access paused for review');
    await details.getByRole('button', { name: 'Confirm suspend' }).click();
    await expect(details.getByText('Subscription status saved as Suspended.')).toBeVisible();
    expect(state.allocations).toHaveLength(2);
    await details.getByRole('button', { name: 'Reactivate', exact: true }).click();
    await details.getByLabel('Reason', { exact: true }).fill('Service access restored after review');
    await details.getByRole('button', { name: 'Confirm reactivate' }).click();
    await details.getByRole('button', { name: 'Cancel subscription', exact: true }).click();
    await expect(details.getByLabel('Cancellation date (UTC)')).toHaveValue(cancellationDate);
    await expect(details.getByText('$40.00 / month', { exact: true })).toBeVisible();
    await details.getByLabel('Reason', { exact: true }).fill('Contract ended by mutual agreement');
    await details.getByRole('button', { name: 'Confirm cancel subscription' }).click();
    expect(state.status).toBe('active');
    await details.getByLabel('I reviewed the financial impact and outstanding licenses.').check();
    await details.getByRole('button', { name: 'Confirm cancel subscription' }).click();
    await expect(details.getByText('Subscription status saved as Cancelled.')).toBeVisible();
    expect(state.writes.at(-1)).toMatchObject({ payload: {
        cancellationDate, confirmed: true, reason: 'Contract ended by mutual agreement',
    } });
    await expect(details.getByRole('button', { name: 'Archive', exact: true })).toHaveCount(0);
    for (const id of [81, 82]) {
        await details.getByRole('button', { name: 'Revoke allocation ' + id }).click();
        const reclaim = page.getByRole('dialog', { name: 'Revoke License', exact: false });
        await reclaim.getByLabel('Reason', { exact: false }).fill('Reclaimed after contract cancellation');
        await reclaim.getByRole('button', { name: 'Revoke License', exact: true }).click();
        await expect(reclaim).toHaveCount(0);
    }
    await details.getByRole('button', { name: 'Archive', exact: true }).click();
    await details.getByLabel('Reason', { exact: true }).fill('All licenses reclaimed');
    await details.getByRole('button', { name: 'Confirm archive' }).click();
    await expect(details.getByText('Subscription status saved as Archived.')).toBeVisible();
    await details.getByRole('button', { name: 'Close details', exact: true }).click();
    await expect(page.getByRole('button', { name: 'View Fixture Contract' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('Archived');
    await expect(page.getByRole('button', { name: 'View Fixture Contract' })).toBeVisible();
});

test('Manager can upload, view and download contract and invoice documents without lifecycle or posting rights', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.addInitScript(() => window.localStorage.setItem('it_asset_internal_theme', 'dark'));
    const state = await useContractFixture(page, 'it_manager');
    const details = page.getByRole('dialog', { name: 'Fixture Contract' });
    await details.getByRole('tab', { name: 'Renewals & Lifecycle', exact: true }).click();
    await expect(details.getByText('Assigned licenses')).toBeVisible();
    await expect(details.getByRole('button', { name: 'Suspend' })).toHaveCount(0);
    await details.getByRole('tab', { name: 'Documents' }).click();
    await expect(page.locator('.internal-theme')).toHaveAttribute('data-theme', 'dark');
    expect(await details.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
    await details.getByRole('button', { name: 'Upload document', exact: true }).click();
    await expect(details.getByRole('option', { name: 'Financial adjustment supporting document' })).toHaveCount(0);
    await details.getByLabel('Document file').setInputFiles({ name, mimeType: 'application/pdf', buffer: pdfFixture });
    await details.getByRole('button', { name: 'Upload file', exact: true }).click();
    await details.getByRole('button', { name: 'View ' + name }).click();
    await expect(details.getByRole('region', { name: 'Document details' }).getByText('SHA-256')).toBeVisible();
    await expect(details.getByRole('region', { name: 'Document details' }).locator('time')).toHaveText('2025-01-10 10:00 UTC');
    const downloadPromise = page.waitForEvent('download');
    await details.getByRole('button', { name: 'Download ' + name }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(name);

    await details.getByRole('tab', { name: 'Invoices' }).click();
    await details.getByRole('button', { name: 'Record invoice' }).click();
    await details.getByLabel('Invoice number').fill('INV-FIXTURE');
    await details.getByLabel('Invoice date').fill('2025-01-10');
    await details.getByLabel('Currency').fill('usd');
    await details.getByLabel('Invoice amount').fill('40.00');
    await details.getByRole('button', { name: 'Save invoice' }).click();
    await details.getByRole('button', { name: 'Invoice documents' }).click();
    await details.getByRole('button', { name: 'Upload document', exact: true }).click();
    await details.getByLabel('Document file').setInputFiles({ name: 'Invoice.pdf', mimeType: 'application/pdf', buffer: pdfFixture });
    await details.getByRole('button', { name: 'Upload file', exact: true }).click();
    await expect(details.getByRole('button', { name: 'Download Invoice.pdf' })).toBeVisible();
    expect(state.documents.at(-1)).toMatchObject({ documentType: 'invoice', relatedRecordId: 912 });
    await expect(details.getByRole('button', { name: 'Mark invoice paid' })).toHaveCount(0);
    await details.getByRole('tab', { name: 'Financial History', exact: true }).click();
    await expect(details.getByText('No financial adjustments recorded.')).toBeVisible();
    await expect(details.getByText('An authorized administrator can record a pending financial adjustment.')).toBeVisible();
    await expect(details.getByRole('button', { name: 'Record adjustment' })).toHaveCount(0);
});

test('Admin records a documented adjustment without posting official expenditure', async ({ page }) => {
    const state = await useContractFixture(page, 'admin');
    const details = page.getByRole('dialog', { name: 'Fixture Contract' });
    const approval = details.getByRole('region', { name: 'Approval & History' });
    await expect(approval).toBeHidden();
    await details.getByRole('tab', { name: 'Approval History', exact: true }).click();
    await expect(approval.getByText('USD 40.00', { exact: true })).toBeVisible();
    await expect(approval.getByText('Finance approver', { exact: true })).toBeVisible();
    await expect(approval.getByRole('link', { name: 'Request #4', exact: true }))
        .toHaveAttribute('href', '/dashboard/admin/subscriptions/approval-requests?requestId=4');
    await details.getByRole('tab', { name: 'Financial History', exact: true }).click();
    await expect(details.getByText(/Official correction approval and posting are unavailable/u)).toBeVisible();
    await details.getByRole('button', { name: 'Record adjustment' }).click();
    await details.getByRole('combobox', { name: 'Original financial period', exact: true }).selectOption(String(period.id));
    await details.getByRole('combobox', { name: 'Supporting document', exact: true }).selectOption(String(supportingDocument.id));
    await details.getByLabel('Corrected unit price (USD)').fill('22.00');
    await details.getByLabel('Reason', { exact: true }).fill('Corrected unit rate per supplier evidence');
    await details.getByRole('button', { name: 'Save pending adjustment' }).click();
    await expect(details.getByText('Financial adjustment recorded pending accounting policy.')).toBeVisible();
    await details.getByText(/Adjustment #68/).click();
    await expect(details.getByText('Original values', { exact: true })).toBeVisible();
    await expect(details.getByText('Corrected values', { exact: true })).toBeVisible();
    await expect(details.getByText('Fixture Finance Admin', { exact: true })).toBeVisible();
    await expect(details.getByText('Correction Evidence.pdf (#5)', { exact: true })).toBeVisible();
    await expect(details.getByText('83.1250', { exact: true })).toHaveCount(2);
    await expect(details.getByText('2025-01-15 12:00 UTC', { exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].payload).toMatchObject({
        originalPeriodId: period.id, documentId: String(supportingDocument.id), unitPrice: '22.00', quantity: 2,
    });
    await details.getByRole('button', { name: 'Open supporting document', exact: true }).click();
    await expect(details.getByRole('tab', { name: 'Documents', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(details.getByRole('button', { name: 'Download Correction Evidence.pdf', exact: true })).toBeVisible();
});

async function useContractDatabase(page) {
    const target = new URL(process.env.CONTRACT_FINANCE_BROWSER_API);
    const session = process.env.CONTRACT_FINANCE_BROWSER_SESSION;
    const proof = process.env.CONTRACT_FINANCE_BROWSER_PROOF;
    expect(target.protocol).toBe('http:');
    expect(target.hostname).toBe('127.0.0.1');
    expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const check = await fetch(new URL('/contract-finance-fixture', target), { redirect: 'error' });
    expect(check.ok).toBe(true);
    expect((await check.json()).proof).toBe(proof);
    const csrf = randomBytes(32).toString('base64url');
    const user = { id: '1', role: 'admin', displayName: 'Fixture admin', email: 'admin@example.invalid' };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: csrf } });
        if (path === '/dashboards/admin') return route.fulfill({ json: { user, capabilities: staffDashboardGrants.admin } });
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        if (/^\/subscriptions\/\d+\/approval-history$/u.test(path) && method === 'GET') {
            return route.fulfill({ json: { items: [] } });
        }
        const read = /^\/subscriptions(?:\/catalog|\/\d+(?:\/(?:financial|financial-adjustments|documents(?:\/\d+(?:\/download)?)?))?)?$/u.test(path);
        const write = /^\/subscriptions(?:\/\d+\/(?:documents|financial-adjustments))?$/u.test(path);
        const editDraft = method === 'PATCH' && /^\/subscriptions\/\d+$/u.test(path);
        if (!(method === 'GET' && read) && !(method === 'POST' && write) && !editDraft) return route.fulfill({ status: 404, json: {} });
        const headers = { Origin: process.env.CONTRACT_FINANCE_BROWSER_ORIGIN, Cookie: 'iam_session=' + session };
        if (method !== 'GET') {
            const incoming = request.headers();
            expect(incoming['x-csrf-token']).toBe(csrf);
            headers.Cookie += '; iam_csrf=' + csrf;
            headers['X-CSRF-Token'] = csrf;
            headers['Content-Type'] = incoming['content-type'];
            if (incoming['x-document-filename']) headers['X-Document-Filename'] = incoming['x-document-filename'];
        }
        const result = await fetch(new URL(url.pathname + url.search, target), {
            method, headers, body: method === 'GET' ? undefined : request.postDataBuffer(), redirect: 'error',
        });
        return route.fulfill({ status: result.status, contentType: result.headers.get('content-type') ?? 'application/json',
            body: Buffer.from(await result.arrayBuffer()) });
    });
    await page.goto('/dashboard/admin/subscriptions');
}

test('Financial input persists through isolated MySQL and appears after reload', async ({ page }) => {
    test.skip(!process.env.CONTRACT_FINANCE_BROWSER_API, 'Requires the disposable contract finance MySQL fixture.');
    await useContractDatabase(page);
    await page.getByRole('button', { name: 'Add Subscription', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add Subscription' });
    await add.getByLabel('Subscription name').fill('Browser financial draft');
    for (const [label, choice] of [['Vendor', 'Fixture supplier'], ['Product', 'Fixture software']]) {
        await add.getByRole('combobox', { name: label, exact: true }).click();
        await add.getByRole('listbox', { name: label, exact: true }).getByRole('option', { name: choice, exact: true }).click();
    }
    await add.getByRole('combobox', { name: 'Billing cycle', exact: true }).selectOption('monthly');
    await add.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('USD');
    await add.getByLabel('Monthly amount', { exact: true }).fill('39.00');
    await add.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(add).toHaveCount(0);

    const bytes = Buffer.from('Item,Amount\nFixture software,39.00\n');
    await page.getByRole('button', { name: 'View Browser financial draft', exact: true }).click();
    const draft = page.getByRole('dialog', { name: 'Browser financial draft' });
    await expect(draft.getByText('Draft', { exact: true })).toBeVisible();
    await draft.getByRole('button', { name: 'Edit Draft', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Subscription' });
    await edit.getByLabel('Plan name').fill('Browser Standard');
    await edit.getByLabel('Subscription start date').fill('2025-01-01');
    await edit.getByLabel('Billing start date').fill('2025-01-01');
    await edit.getByRole('button', { name: 'Save as Draft' }).click();
    await expect(edit).toHaveCount(0);
    await page.getByRole('button', { name: 'View Browser financial draft', exact: true }).click();
    const readiness = draft.locator('summary', { hasText: /^Purchase readiness \u00b7 \d+ of \d+ complete$/u });
    await expect(readiness.locator('..')).toHaveJSProperty('open', false);
    await readiness.click();
    const supportingDocuments = draft.getByRole('region', { name: 'Purchase readiness' }).locator('li', { hasText: 'Supporting documents saved' });
    await expect(supportingDocuments).toHaveAttribute('data-done', 'false');
    await draft.getByRole('tab', { name: 'Documents' }).click();
    await draft.getByRole('button', { name: 'Upload document', exact: true }).click();
    await draft.getByLabel('Document file').setInputFiles({ name: 'Browser contract.csv', mimeType: 'text/csv', buffer: bytes });
    await draft.getByRole('button', { name: 'Upload file', exact: true }).click();
    await expect(draft.getByText('Uploaded Browser contract.csv.')).toBeVisible();
    await draft.getByRole('button', { name: 'View Browser contract.csv', exact: true }).click();
    await expect(draft.getByRole('region', { name: 'Document details' })).toContainText('Browser contract.csv');
    const download = page.waitForEvent('download');
    await draft.getByRole('button', { name: 'Download Browser contract.csv', exact: true }).click();
    const file = await download;
    expect(await readFile(await file.path())).toEqual(bytes);
    await draft.getByRole('tab', { name: 'Overview', exact: true }).click();
    await expect(supportingDocuments).toHaveAttribute('data-done', 'true');
    await draft.getByRole('button', { name: 'Close details', exact: true }).click();

    const active = 'Fixture commercial subscription';
    await page.getByRole('button', { name: 'View ' + active, exact: true }).click();
    const details = page.getByRole('dialog', { name: active });
    await details.getByRole('tab', { name: 'Financial History', exact: true }).click();
    await details.getByRole('button', { name: 'Record adjustment', exact: true }).click();
    await details.getByRole('combobox', { name: 'Original financial period', exact: true }).selectOption({ index: 1 });
    await details.getByRole('button', { name: 'Manage supporting documents' }).click();
    await details.getByRole('button', { name: 'Upload document', exact: true }).click();
    await details.getByLabel('Document file').setInputFiles({ name: 'Browser rate evidence.csv', mimeType: 'text/csv', buffer: bytes });
    await details.getByRole('button', { name: 'Upload file', exact: true }).click();
    await expect(details.getByRole('combobox', { name: 'Supporting document', exact: true }).locator('option:checked'))
        .toHaveText('Browser rate evidence.csv');
    await details.getByLabel('Effective date', { exact: true }).fill('2025-01-15');
    await details.getByLabel('Corrected unit price (USD)').fill('24.00');
    const reason = 'Browser recorded a corrected rate with supplier evidence.';
    await details.getByLabel('Reason', { exact: true }).fill(reason);
    await details.getByRole('button', { name: 'Save pending adjustment' }).click();
    await expect(details.getByText('Financial adjustment recorded pending accounting policy.')).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'View ' + active, exact: true }).click();
    await details.getByRole('tab', { name: 'Financial History', exact: true }).click();
    const saved = details.locator('details', { hasText: reason });
    await saved.getByText(/Adjustment #\d+.*2025-01-15.*Pending accounting policy/u).click();
    await expect(saved.getByText(reason, { exact: true })).toBeVisible();
    await expect(saved.getByText('Original values', { exact: true })).toBeVisible();
    await expect(saved.getByText('Corrected values', { exact: true })).toBeVisible();
    await expect(saved.getByText('Fixture admin', { exact: true })).toBeVisible();
    await expect(saved.getByText(/Browser rate evidence.csv \(#\d+\)/u)).toBeVisible();
    await saved.getByRole('button', { name: 'Open supporting document' }).click();
    await expect(details.getByRole('button', { name: 'Download Browser rate evidence.csv', exact: true })).toBeVisible();
    await expect(details.getByRole('button', { name: 'Download fixture-evidence.csv', exact: true })).toHaveCount(0);
    await details.getByRole('button', { name: 'Close details', exact: true }).click();
    await page.getByRole('button', { name: 'View Browser financial draft', exact: true }).click();
    await draft.getByRole('tab', { name: 'Documents' }).click();
    await expect(draft.getByRole('button', { name: 'Download Browser contract.csv', exact: true })).toBeVisible();
});

test('Admin records an invoice payment through the invoice tab', async ({ page }) => {
    const state = await useContractFixture(page, 'admin');
    const details = page.getByRole('dialog', { name: 'Fixture Contract' });
    await details.getByRole('tab', { name: 'Invoices' }).click();
    await details.getByRole('button', { name: 'Record invoice' }).click();
    await details.getByLabel('Invoice number').fill('INV-PAYMENT');
    await details.getByLabel('Invoice date').fill('2025-01-10');
    await details.getByLabel('Currency').fill('USD');
    await details.getByLabel('Invoice amount').fill('60.00');
    await details.getByRole('button', { name: 'Save invoice' }).click();
    await details.getByRole('button', { name: 'Mark invoice paid' }).click();
    await details.getByLabel('Paid on').fill('2025-01-15');
    await details.getByLabel('Payment reference').fill('PAYMENT-FIXTURE');
    await details.getByRole('button', { name: 'Save payment' }).click();
    await expect(details.getByText('Invoice payment recorded.')).toBeVisible();
    await expect(details.getByText('PAYMENT-FIXTURE', { exact: true })).toBeVisible();
    await expect(details.getByRole('button', { name: 'Mark invoice paid' })).toHaveCount(0);
    expect(state.writes.at(-1)).toEqual({
        method: 'PATCH', path: '/subscriptions/42/invoices/912/payment',
        payload: { paidOn: '2025-01-15', paymentReference: 'PAYMENT-FIXTURE' },
    });
});
