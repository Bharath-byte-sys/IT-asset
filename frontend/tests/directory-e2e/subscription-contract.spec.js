import { expect, test } from '@playwright/test';
import { staffDashboardFixture, staffDashboardGrants } from '../staff-dashboard-fixture.js';

const contract = {
    id: 42, subscriptionName: 'Fixture Contract', vendorId: 21, vendorName: 'Fixture Publisher',
    productId: 31, productName: 'Fixture Application', billingCycle: 'monthly', status: 'active',
};
const period = {
    id: 59, currency: 'USD', effectiveFrom: '2024-01-01', effectiveTo: '2024-01-31',
    pricingModel: 'per_seat', quantity: 2, unitPrice: '20.00', totalAmount: '40.00',
    discountAmount: '0.00', taxPercentage: '0.00',
};
const cancellationDate = '2025-01-15';
const pdfFixture = Buffer.from('%PDF-1.4\n% Synthetic browser-download fixture.\n');
const name = 'Signed Contract.pdf';
const supportingDocument = {
    id: 5, subscriptionId: contract.id, mimeType: 'application/pdf', fileSize: pdfFixture.length, uploadedBy: 3,
    uploadedAt: '2025-01-10T10:00:00.000Z', sha256: 'a'.repeat(64),
    documentType: 'financial_adjustment', relatedRecordId: period.id, originalFilename: 'Correction Evidence.pdf',
};

async function useContractFixture(page, role) {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const admin = role === 'admin';
    const user = { id: 'fixture-user', role, email: 'contract@example.test', displayName: 'Contract User' };
    const state = {
        status: 'active', documents: [supportingDocument], invoices: [], adjustments: [], writes: [],
        allocations: [
            { id: 81, licensePoolId: 12, employeeName: 'Fixture Employee', employeeId: 783, status: 'allocated' },
            { id: 82, licensePoolId: 12, employeeName: 'Fixture Reservation', employeeId: 784, status: 'pending' },
        ],
    };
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
        if (path === '/subscriptions/42/approval-history') return route.fulfill({ json: { items: [] } });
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
            if (method === 'GET') return route.fulfill({ json: { actions: { record: admin, post: false }, items: state.adjustments } });
            const payload = request.postDataJSON();
            const item = { ...payload, id: 68, createdBy: 3, createdAt: '2025-01-15T12:00:00.000Z',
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

test('Admin reviews cancellation impact, preserves seats until revocation, and archives when eligible', async ({ page }) => {
    const state = await useContractFixture(page, 'admin');
    const details = page.getByRole('dialog', { name: 'Fixture Contract' });
    await details.getByRole('tab', { name: 'Lifecycle' }).click();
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
    await details.getByRole('tab', { name: 'Lifecycle' }).click();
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
    await details.getByRole('tab', { name: 'Adjustments' }).click();
    await expect(details.getByText('No financial adjustments recorded.')).toBeVisible();
    await expect(details.getByRole('button', { name: 'Record adjustment' })).toHaveCount(0);
});

test('Admin records a documented adjustment without posting official expenditure', async ({ page }) => {
    const state = await useContractFixture(page, 'admin');
    const details = page.getByRole('dialog', { name: 'Fixture Contract' });
    await details.getByRole('tab', { name: 'Adjustments' }).click();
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
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].payload).toMatchObject({
        originalPeriodId: period.id, documentId: String(supportingDocument.id), unitPrice: '22.00', quantity: 2,
    });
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
