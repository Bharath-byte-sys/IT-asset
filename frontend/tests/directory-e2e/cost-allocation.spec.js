import { expect, test } from '@playwright/test';
import { staffDashboardFixture, staffDashboardGrants } from '../staff-dashboard-fixture.js';

const engineering = { id: 11, departmentName: 'Engineering', divisionId: 21, divisionName: 'Technology',
    buhId: 31, buhName: 'Business Services' };
const it = { ...engineering, id: 12, departmentName: 'IT' };
const operations = { ...engineering, id: 13, departmentName: 'Operations' };
const subscriptions = [
    { id: 41, subscriptionName: 'Fixture Fixed Subscription', pricingModel: 'fixed', departmentId: 11, status: 'active', isDemo: false,
        vendorId: 7, vendorName: 'Fixture Vendor A', productName: 'Fixture Suite', currency: 'INR' },
    { id: 42, subscriptionName: 'Fixture Seat Subscription', pricingModel: 'per_seat', departmentId: 11, status: 'active', isDemo: false,
        departmentName: 'Engineering', divisionId: 21, divisionName: 'Technology',
        vendorId: 8, vendorName: 'Fixture Vendor B', productName: 'Fixture Seats', currency: 'INR' },
    { id: 43, subscriptionName: 'Fixture Demo Subscription', pricingModel: 'per_seat', departmentId: 11, status: 'active', isDemo: true },
    { id: 44, subscriptionName: 'Fixture Imported Domain', pricingModel: null, departmentId: null,
        status: 'draft', isDemo: false, importedPurchase: true, seatlessPurchase: true },
    { id: 45, subscriptionName: 'Fixture Unconfirmed Contract', pricingModel: null, departmentId: null,
        status: 'draft', isDemo: false, importedPurchase: true },
];
const amount = (department, amount, bucket = 'allocated') => ({
    bucket, method: 'seat_based', departmentId: department?.id, departmentName: department?.departmentName,
    divisionId: department?.divisionId, divisionName: department?.divisionName, buhId: department?.buhId,
    buhName: department?.buhName, currency: 'INR', amount, financialPeriodId: 92, costCenterId: null,
});

const recordedSeatSnapshot = {
    asOf: '2026-12-10', poolCount: 2, purchased: 7, allocated: 4, pending: 0, occupied: 4,
    available: 3, unattributed: 0, unverified: 0, utilizationPercentage: 57.14,
    currency: 'INR', monthlyCostPerSeat: '1000.00',
    pools: [
        { poolId: 501, licenseType: 'Fixture Named User', purchased: 3, assigned: 2, pending: 0,
            occupied: 2, available: 1, utilizationPercentage: 66.67, financial: null },
        { poolId: 502, licenseType: 'Fixture Shared Seat', purchased: 4, assigned: 2, pending: 0,
            occupied: 2, available: 2, utilizationPercentage: 50, financial: null },
    ],
};

const recordedPicker = page => page.getByRole('combobox', { name: 'Subscription', exact: true });
const calculateButton = page => page.getByRole('button', { name: /^Preview Calculation$/i });
const allocationSummary = page => page.locator('dl[aria-label="Cost allocation summary"]');
const summaryCard = (page, label) => allocationSummary(page).getByText(label, { exact: true }).locator('..');
const organizationCharts = ['Department Expenditure', 'Division Expenditure', 'BUH Expenditure'];

const officialLedger = page => page.getByRole('region', { name: 'Official Ledger', exact: true });
const ledgerSummary = page => officialLedger(page).locator('details > summary').first();
const advancedFilters = page => page.locator('summary').filter({ hasText: /^Advanced Filters(?: \(\d+ applied\))?$/ });
const accountingApprovalReason = 'Monthly posting and closing require an approved accounting policy.';

async function openSelectedLedger(page) {
    await ledgerSummary(page).click();
    const detail = officialLedger(page).getByRole('region', { name: 'Selected subscription', exact: true });
    await expect(detail).toBeVisible();
    return detail;
}

async function chooseRecordedSubscription(page, label) {
    await recordedPicker(page).fill(label);
    await page.getByRole('option', { name: label, exact: true }).click();
}

const allocationCategory = dialog => dialog.getByRole('combobox', { name: 'Allocation category', exact: true });
const fixedSharedMethod = dialog => dialog.getByRole('combobox', { name: 'Fixed shared method', exact: true });

async function chooseFixedSharedMethod(dialog, method) {
    await allocationCategory(dialog).selectOption('fixed_shared');
    await fixedSharedMethod(dialog).selectOption(method);
}

async function allocationFixture(page, { role = 'admin', deny = false,
    seatSnapshot = recordedSeatSnapshot, includeSavedSeatRule = false, includePlanningAndSample = false,
    includeRuleVersions = false, enableSamplePosting = false, includeArchivedHistory = false } = {}) {
    const slug = { admin: 'admin', it_manager: 'it-manager', business_user: 'business-user' }[role];
    const user = { id: 'fixture-user', email: 'fixture@example.test', displayName: 'Fixture Operator', role };
    const requests = { catalogReads: 0, writes: [], preview: [], ledger: [], overview: [] };
    const catalogSubscriptions = includeArchivedHistory ? [...subscriptions, {
        id: 46, subscriptionName: 'Fixture Archived Subscription', status: 'archived', historical: true, isDemo: false,
    }] : subscriptions;
    let samplePosted = false;
    const sampleLedgerItems = [{ id: 1, ...amount(engineering, '70.00') }, { id: 2, ...amount(null, '30.00', 'unused') }];
    const sampleDepartments = [{ id: 11, name: 'Engineering', currency: 'INR', amount: '70.00' }];
    const rules = { 41: [{ id: 401, method: 'equal', effectiveFrom: '2026-09-01', effectiveTo: null,
        targets: [{ departmentId: 11, percentage: null, amount: null }] }] };
    if (includeSavedSeatRule) rules[42] = [{ id: 403, method: 'seat_based', effectiveFrom: '2026-11-01',
        effectiveTo: null, targets: [] }];
    if (includeRuleVersions) {
        rules[42] = [
            { id: 403, method: 'seat_based', effectiveFrom: '2026-11-01', effectiveTo: '2026-11-19', targets: [] },
            { id: 404, method: 'seat_based', effectiveFrom: '2026-11-20', effectiveTo: null, targets: [] },
        ];
        rules[43] = [{ id: 405, method: 'seat_based', effectiveFrom: '2026-11-01', effectiveTo: null, targets: [] }];
        rules[45] = [{ id: 406, method: 'equal', effectiveFrom: '2026-12-05', effectiveTo: null,
            targets: [{ departmentId: 11 }] }];
    }
    const planning = { currency: 'INR', amount: '879.50', basis: 'imported_workbook', verified: false };
    const sample = {
        dataClass: 'sample', lineCount: 3, status: 'posted', month: '2026-11',
        amounts: [
            { currency: 'INR', amount: '70.00', bucket: 'allocated' },
            { currency: 'INR', amount: '30.00', bucket: 'unused' },
            { currency: 'USD', amount: '5.00', bucket: 'allocated' },
        ],
        departments: [{ id: 11, name: 'Engineering', currency: 'INR', amount: '70.00' },
            { id: 13, name: 'Operations', currency: 'USD', amount: '5.00' }],
    };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/dashboards/' + slug) return route.fulfill({ json: { user, role, capabilities: staffDashboardGrants[user.role] } });
        if (path === '/dashboards/' + slug + '/overview' && role !== 'business_user') {
            return route.fulfill({ json: staffDashboardFixture() });
        }
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'cost-allocation-csrf' } });
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        if (path === '/cost-allocation/catalog') {
            requests.catalogReads++;
            if (deny) return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Access denied.' } } });
            return route.fulfill({ json: { subscriptions: catalogSubscriptions, departments: [engineering, it, operations],
                actions: { configure: role === 'admin', post: false, close: false } } });
        }
        if (path === '/cost-allocation/overview') {
            const month = url.searchParams.get('month');
            requests.overview.push(month);
            return route.fulfill({ json: {
                month, asOf: month + '-01', postingStatus: 'approval_required', excludedSampleCount: 1, estimateMissingCount: 0,
                rules: Object.entries(rules).flatMap(([id, items]) => items.map(rule => ({ ...rule, subscriptionId: Number(id) }))),
                items: catalogSubscriptions.map(item => ({ subscriptionId: item.id, isDemo: item.isDemo,
                    financialPeriods: item.id !== 42 ? [] : month === '2026-12' ? [
                        { id: 92, effectiveFrom: '2026-12-10' }, { id: 93, effectiveFrom: '2026-12-20' },
                    ] : month === '2026-11' ? [{ id: 91, effectiveFrom: '2026-11-03' }] : [],
                    monthStatus: role !== 'admin' && item.id === 42 ? 'closed' : 'unposted',
                    isOfficial: role !== 'admin' && item.id === 42,
                    approvalReference: role !== 'admin' && item.id === 42 ? 'FIXTURE-APPROVED-01' : null,
                    postedAt: role !== 'admin' && item.id === 42 ? '2026-12-02T12:00:00.000Z' : null,
                    closedAt: role !== 'admin' && item.id === 42 ? '2026-12-03T12:00:00.000Z' : null,
                    estimate: item.id === 41 ? { currency: 'INR', amount: '10000.00' } : null,
                    ...(enableSamplePosting && item.id === 41 && month === '2026-12' && { samplePreview: {
                        dataClass: 'sample', month, items: sampleLedgerItems,
                        reason: 'December SAMPLE posting opens January 1, 2027 UTC.', rollups: { departments: sampleDepartments },
                    } }),
                    ...(enableSamplePosting && item.id === 41 && samplePosted && { sampleMonths: ['2026-11'],
                        sample: month === '2026-11' ? { dataClass: 'sample', status: 'posted', month, lineCount: 2,
                            amounts: sampleLedgerItems, departments: sampleDepartments } : null }),
                    ...(includePlanningAndSample && item.id === 44 && { unverifiedEstimate: planning,
                        sampleMonths: ['2026-11'], sample: month === '2026-11' ? sample : null }),
                    posted: role !== 'admin' && item.id === 42 ? [{ currency: 'INR', amount: '3920.00' }] : [],
                    ...(includeRuleVersions && item.id === 42 && { estimate: { currency: 'INR', amount: '4000.00' },
                        sample: month === '2026-11' ? { ...sample, lineCount: 1,
                            amounts: [{ currency: 'USD', bucket: 'allocated', amount: '14.00' }], departments: [] } : null }),
                    ...(includeRuleVersions && item.id === 43 && { sampleEstimate: { currency: 'INR', amount: '2500.00' },
                        monthStatus: 'posted', legacy: true, posted: [{ currency: 'INR', amount: '9999.00' }] }),
                    ...(includeRuleVersions && item.id === 45 && month === '2026-12' && { sample: {
                        ...sample, month, lineCount: 0, amounts: [], departments: [],
                    } }),
                    ...(item.id === 46 && {
                        estimateIssue: 'NO_APPLICABLE_FINANCIAL_PERIOD', hasApplicableFinancialPeriod: month === '2026-11',
                        ...(month === '2026-10' && { isOfficial: true, monthStatus: 'posted',
                            postedAt: '2026-11-01T00:00:00.000Z', posted: [{ currency: 'INR', amount: '12.34' }] }),
                    }),
                    unallocated: [] })),
                totals: { estimatedMonthly: [{ currency: 'INR', amount: '10000.00' }], posted: [], unallocated: [] },
            } });
        }
        if (enableSamplePosting && path === '/cost-allocation/subscriptions/41/ledger/sample-post') {
            expect(role).toBe('admin');
            expect(request.method()).toBe('POST');
            expect(request.headers()['x-csrf-token']).toBe('cost-allocation-csrf');
            expect(samplePosted).toBe(false);
            const payload = request.postDataJSON();
            expect(payload).toEqual({ month: '2026-11' });
            requests.writes.push({ action: 'sample-post', payload });
            samplePosted = true;
            return route.fulfill({ status: 201, json: { subscriptionId: 41, dataClass: 'sample', status: 'posted',
                month: payload.month, items: sampleLedgerItems } });
        }
        const match = /^\/cost-allocation\/subscriptions\/(\d+)\/(rules|preview|ledger)$/.exec(path);
        expect(match).not.toBeNull();
        const id = Number(match[1]);
        const action = match[2];
        if (action === 'rules') {
            if (request.method() === 'GET') return route.fulfill({ json: { items: rules[id] ?? [] } });
            expect(request.method()).toBe('POST');
            expect(request.headers()['x-csrf-token']).toBe('cost-allocation-csrf');
            const payload = request.postDataJSON();
            requests.writes.push({ id, payload });
            const item = { id: 402, ...payload };
            rules[id] = [item, ...(rules[id] ?? []).map(rule => ({ ...rule, effectiveTo: '2026-10-31' }))];
            return route.fulfill({ status: 201, json: { item } });
        }
        expect(request.method()).toBe('GET');
        const month = url.searchParams.get('month');
        requests[action].push({ id, month });
        if (action === 'ledger') {
            const ledger = role === 'admin' || id !== 42 ? { status: 'unposted', items: [], actions: {
                post: false, close: false, reasonCode: 'ACCOUNTING_POLICY_APPROVAL_REQUIRED',
                reason: accountingApprovalReason,
            } } : { status: 'closed', isOfficial: true, postingId: 70, approvalReference: 'FIXTURE-APPROVED-01',
                postedBy: 5, postedAt: '2026-12-02T12:00:00.000Z', closedBy: 9, closedAt: '2026-12-03T12:00:00.000Z',
                items: [{ id: 500, ...amount(engineering, '3920.00'), isLocked: true, calculatedAt: '2026-12-02T11:55:00.000Z' }] };
            const sampleState = enableSamplePosting && id === 41 && month === '2026-11'
                ? samplePosted ? { sample: { dataClass: 'sample', status: 'posted', month, months: ['2026-11'],
                    items: sampleLedgerItems, rollups: { departments: sampleDepartments } } }
                    : { samplePreview: { dataClass: 'sample', label: 'SAMPLE preview for completed month', month,
                        canPost: role === 'admin', items: sampleLedgerItems, rollups: { departments: sampleDepartments } } }
                : enableSamplePosting && id === 41 && month === '2026-12' ? { samplePreview: {
                    dataClass: 'sample', label: 'SAMPLE preview for open month', month, canPost: false,
                    reason: 'December SAMPLE posting opens January 1, 2027 UTC.', items: sampleLedgerItems,
                    rollups: { departments: sampleDepartments },
                } } : {};
            return route.fulfill({ json: { subscriptionId: id, month, ...ledger, ...sampleState } });
        }
        expect(url.searchParams.get('recognitionMethod')).toBe('calendar_days');
        if (id === 44 || id === 45) return route.fulfill({ json: {
            month, subscriptionId: id, postingStatus: 'approval_required', lines: [], totals: [], issues: [
                { code: 'NO_FINANCIAL_PERIOD', message: 'No recorded financial period covers this month.' },
            ],
            ...(id === 44 && { importedEstimate: {
                source: 'imported_workbook', currency: 'INR', amount: '21107.92', billingCycle: 'two_year',
                monthlyEquivalent: '879.50', alternateAmounts: [{ currency: 'USD', amount: '9.15', billingCycle: 'monthly' }],
                sourceCount: 1,
            } }),
            ...(includePlanningAndSample && id === 44 && { unverifiedEstimate: {
                ...planning, label: 'UNVERIFIED / NOT POSTED', monthlyAmount: planning.amount,
                allocation: { basis: 'rule', method: 'percentage', unattributedAmount: '79.50', lines: [
                    { departmentId: engineering.id, departmentName: engineering.departmentName, divisionName: engineering.divisionName,
                        buhName: engineering.buhName, amount: '800.00', percentage: '90.9607' },
                ] },
            } }),
        } });
        return route.fulfill({ json: {
            month, subscriptionId: id, postingStatus: 'approval_required',
            ...(id === 42 && { seatSnapshot }),
            totals: [{ currency: 'INR', recognizedAmount: '7000.00', allocatedAmount: '4000.00',
                unusedAmount: '3000.00', pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true }],
            lines: [{ ...amount(engineering, '2000.00'), costCenterId: 71,
                costCenterName: 'Fixture Cloud Services', costCenterCode: 'FIXTURE-CC-01' },
            amount(it, '1000.00'), amount(operations, '1000.00'), amount(null, '3000.00', 'unused')],
            issues: [], financialPeriodIds: [92], rollups: {
                departments: [{ id: 11, name: 'Engineering', currency: 'INR', amount: '2000.00' },
                    { id: 12, name: 'IT', currency: 'INR', amount: '1000.00' },
                    { id: 13, name: 'Operations', currency: 'INR', amount: '1000.00' }],
                divisions: [{ id: 21, name: 'Technology', currency: 'INR', amount: '4000.00' }],
                buhs: [{ id: 31, name: 'Business Services', currency: 'INR', amount: '4000.00' }],
            },
        } });
    });
    const home = '/dashboard/' + slug;
    return { requests, home, url: home + '/subscriptions/cost-allocation' };
}

for (const [role, navigationName] of [['admin', 'Admin navigation'], ['it_manager', 'IT Manager navigation']]) {
    test(role + ' can open Cost Allocation from the sidebar, refresh, and open its direct URL', async ({ page }) => {
        const fixture = await allocationFixture(page, { role });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(fixture.home);
        await expect(page.getByText('Total Active Vendors', { exact: true })).toBeVisible();
        const sidebar = page.getByRole('navigation', { name: navigationName });
        if (role === 'admin') {
            const subscriptions = sidebar.getByRole('button', { name: 'Subscriptions', exact: true });
            if (await subscriptions.getAttribute('aria-expanded') === 'false') await subscriptions.click();
        }
        const link = sidebar.getByRole('link', { name: 'Cost Allocation', exact: true });
        await expect(link).toHaveAttribute('href', fixture.url);
        await link.click();

        async function verifyCostAllocation() {
            await expect(page).toHaveURL(fixture.url);
            await expect(page).toHaveTitle('Cost Allocation \u00b7 IT Asset Management System');
            await expect(link).toHaveAttribute('aria-current', 'page');
            await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem'))
                .toHaveText(['Dashboard', 'Subscriptions', 'Cost Allocation']);
            await expect(page.getByRole('heading', { name: 'Cost Allocation', level: 1 })).toBeVisible();
            await expect(page.getByRole('combobox', { name: 'Subscription', exact: true })).toBeEnabled();
            await expect(page.getByRole('heading', { name: 'Page not found' })).toHaveCount(0);
        }

        await verifyCostAllocation();
        const sidebarHeader = page.locator('.admin-desktop-sidebar .admin-sidebar-header');
        const collapse = sidebarHeader.getByRole('button', { name: 'Collapse sidebar', exact: true });
        await expect(sidebarHeader.locator('.admin-sidebar-toggle')).toHaveCount(0);
        await collapse.locator('.admin-brand-label').click();
        await expect(page.locator('.admin-desktop-sidebar .admin-sidebar-footer')).toHaveCount(0);
        const expanded = sidebarHeader.getByRole('button', { name: 'Expand sidebar', exact: true });
        await expect(expanded).toHaveAttribute('aria-expanded', 'false');
        const activeGroup = sidebar.getByRole('button', { name: 'Subscriptions', exact: true });
        await expect(activeGroup).toHaveClass(/admin-nav-item--group-active/);
        await expect(activeGroup).toHaveAttribute('title', 'Subscriptions');
        await expect(link).toBeHidden();
        await expanded.locator('.admin-brand-mark').click();
        await expect(collapse).toHaveAttribute('aria-expanded', 'true');
        await verifyCostAllocation();
        await page.reload();
        await verifyCostAllocation();
        await page.goto(fixture.url);
        await verifyCostAllocation();
        expect(fixture.requests.catalogReads).toBeGreaterThanOrEqual(3);
        expect(errors).toEqual([]);
    });
}

test('explains an unselected preview and retains the selected contract while searching and reloading', async ({ page }) => {
    const fixture = await allocationFixture(page);
    const pending = Promise.withResolvers();
    let catalogAttempts = 0;
    await page.route(url => url.pathname === '/api/v1/cost-allocation/catalog', async route => {
        catalogAttempts++;
        if (catalogAttempts > 1) return route.fallback();
        await pending.promise;
        return route.fulfill({ status: 503, json: { error: {
            code: 'UNAVAILABLE', message: 'The allocation catalog is temporarily unavailable.',
        } } });
    });

    try {
        await page.goto(fixture.url);
        await expect(page.getByRole('status').filter({ hasText: 'Loading eligible subscriptions' })).toBeVisible();
        pending.resolve();
        await expect(page.getByRole('alert')).toHaveText(/The allocation catalog is temporarily unavailable/);
        await page.getByRole('button', { name: 'Retry', exact: true }).click();
        const subscription = recordedPicker(page);
        const preview = calculateButton(page);
        await expect(subscription).toHaveValue('');
        await expect(preview).toBeDisabled();
        await expect(page.getByText(/Choose a subscription to enable Preview calculation/i)).toBeVisible();
        await subscription.fill('seat');
        await expect(page.getByRole('option', { name: 'Fixture Fixed Subscription' })).toHaveCount(0);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await expect(subscription).toHaveValue('Fixture Seat Subscription');
        await subscription.fill('fixed');
        await expect(page.getByRole('option', { name: 'Fixture Fixed Subscription' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(subscription).toHaveValue('Fixture Seat Subscription');
        await expect(preview).toBeEnabled();
        const month = page.getByLabel('Allocation month');
        await month.fill('');
        await expect(preview).toBeDisabled();
        await month.fill('2026-11');
        await expect(preview).toBeEnabled();
        await expect(page).toHaveURL(/subscriptionId=42/);
        await page.reload();
        await expect(subscription).toHaveValue('Fixture Seat Subscription');
        await page.goto(fixture.url + '?subscriptionId=999');
        await expect(subscription).toHaveValue('');
        await expect(preview).toBeDisabled();
        await expect(page.getByText(/saved subscription is unavailable/i)).toBeVisible();
        expect(fixture.requests.preview).toEqual([]);
    } finally {
        pending.resolve();
    }
});

test('retries a failed recorded preview and drops stale results when the month changes', async ({ page }) => {
    const fixture = await allocationFixture(page);
    const pending = Promise.withResolvers();
    const finished = Promise.withResolvers();
    let previewAttempts = 0;
    await page.route(url => url.pathname === '/api/v1/cost-allocation/subscriptions/42/preview', async route => {
        previewAttempts++;
        if (previewAttempts === 1) {
            return route.fulfill({ status: 503, json: { error: {
                code: 'UNAVAILABLE', message: 'The financial preview is temporarily unavailable.',
            } } });
        }
        if (previewAttempts !== 3) return route.fallback();
        await pending.promise;
        try {
            await route.fallback();
        } finally {
            finished.resolve();
        }
    });

    try {
        await page.goto(fixture.url + '?subscriptionId=42');
        const month = page.getByLabel('Allocation month');
        await month.fill('2026-11');
        const calculate = calculateButton(page);
        await calculate.click();
        const result = page.getByRole('region', { name: 'Monthly allocation preview' });
        await expect(result.getByRole('alert')).toHaveText(/The financial preview is temporarily unavailable/);
        await result.getByRole('button', { name: 'Retry', exact: true }).click();
        await expect(result.getByText('INR 7,000.00', { exact: true })).toBeVisible();
        await month.fill('2026-10');
        await expect(result).toHaveCount(0);
        await calculate.click();
        await expect(result.getByText('Calculating allocation', { exact: false })).toBeVisible();
        await expect(page.getByRole('button', { name: /Calculating/ })).toBeDisabled();
        await expect.poll(() => previewAttempts).toBe(3);
        await month.fill('2026-09');
        await expect(result).toHaveCount(0);
        pending.resolve();
        await finished.promise;
        await expect(page.getByRole('combobox', { name: 'Subscription', exact: true })).toHaveValue('Fixture Seat Subscription');
        await expect(month).toHaveValue('2026-09');
        await expect(result).toHaveCount(0);
        await calculate.click();
        await expect(result.getByText('INR 7,000.00', { exact: true })).toBeVisible();
        await expect(result.getByText(/Fixture Seat Subscription.*2026-09/)).toBeVisible();
        await chooseRecordedSubscription(page, 'Fixture Fixed Subscription');
        await expect(result).toHaveCount(0);
    } finally {
        pending.resolve();
    }
});


test('keeps imported estimates separate from the ledger and leaves unconfirmed pricing pending', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.goto(fixture.url);
    await expect(page.getByRole('button', { name: 'Demo Preview', exact: true })).toHaveCount(0);
    await chooseRecordedSubscription(page, 'Fixture Imported Domain (Draft)');
    const month = page.getByLabel('Allocation month');
    await month.fill('2026-11');
    await calculateButton(page).click();

    const estimate = page.getByRole('region', { name: 'Imported cost estimate' });
    await expect(estimate.getByText('Unverified planning data')).toBeVisible();
    await expect(estimate.getByText('\u20b921,107.92 / 2 years', { exact: true })).toBeVisible();
    await expect(estimate.getByText('\u20b9879.50 / month', { exact: true })).toBeVisible();
    await expect(estimate.getByText('$9.15 / month', { exact: true })).toBeVisible();
    const recorded = page.getByRole('region', { name: 'Monthly allocation preview' });
    await expect(recorded.getByText('No recognized cost is available for this month.')).toBeVisible();
    await expect(recorded.getByText(/879\.50/)).toHaveCount(0);
    const ledger = await openSelectedLedger(page);
    await expect(ledger.getByText('Unposted', { exact: true })).toBeVisible();
    await expect(ledger.getByText(/879\.50/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Post allocation|Close month/ })).toHaveCount(0);
    expect(fixture.requests.writes).toEqual([]);

    await page.getByRole('button', { name: 'Configure Allocation' }).click();
    const rule = page.getByRole('dialog', { name: 'Add allocation rule' });
    await expect(allocationCategory(rule).locator('option[value="seat_based"]')).toBeDisabled();
    await allocationCategory(rule).selectOption('fixed_shared');
    await expect(fixedSharedMethod(rule).locator('option[value="equal"]')).toBeEnabled();
    await expect(fixedSharedMethod(rule).locator('option[value="percentage"]')).toBeEnabled();
    await expect(fixedSharedMethod(rule).locator('option[value="license_based"]')).toBeDisabled();
    await expect(fixedSharedMethod(rule).locator('option[value="manual"]')).toBeDisabled();
    await rule.getByRole('button', { name: 'Cancel' }).click();

    await chooseRecordedSubscription(page, 'Fixture Unconfirmed Contract (Draft)');
    await expect(estimate).toHaveCount(0);
    await expect(page.getByText(/Confirm the pricing model before configuring shared allocation rules/)).toBeVisible();
    await page.getByRole('button', { name: 'Configure Allocation' }).click();
    await expect(allocationCategory(rule)).toBeDisabled();
    await expect(rule.getByLabel('Subscription').getByRole('option', { name: /^Fixture Unconfirmed Contract/ })).toBeDisabled();
    await rule.getByRole('button', { name: 'Cancel' }).click();
    await calculateButton(page).click();
    await expect(recorded.getByText('No recognized cost is available for this month.')).toBeVisible();
    await expect(estimate).toHaveCount(0);
    await expect(page.getByText('No imported cost estimate is available. Confirm the billing cycle and matching contract amount.')).toBeVisible();
    expect(fixture.requests.writes).toEqual([]);
});

test('shows where to resolve missing recorded financial periods and allocation rules', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.route(url => url.pathname === '/api/v1/cost-allocation/subscriptions/41/preview', route => {
        const month = new URL(route.request().url()).searchParams.get('month');
        const missingFinancialPeriod = month === '2026-10';
        return route.fulfill({ json: {
            month, subscriptionId: 41, postingStatus: 'approval_required',
            issues: [missingFinancialPeriod
                ? { code: 'NO_FINANCIAL_PERIOD', message: 'No recorded financial period covers this month.' }
                : { code: 'ALLOCATION_RULE_UNAVAILABLE', message: 'One or more service days have no applicable allocation rule.' }],
            totals: missingFinancialPeriod ? [] : [{ currency: 'INR', recognizedAmount: '10000.00',
                allocatedAmount: '0.00', unusedAmount: '0.00', pendingAmount: '0.00',
                unattributedAmount: '10000.00', reconciled: true }],
            lines: missingFinancialPeriod ? [] : [amount(null, '10000.00', 'unattributed')],
        } });
    });
    await page.goto(fixture.url + '?subscriptionId=41');
    const month = page.getByLabel('Allocation month');
    const preview = calculateButton(page);
    const results = page.getByRole('region', { name: 'Monthly allocation preview' });
    await month.fill('2026-10');
    await preview.click();
    await expect(results.getByText('No recognized cost is available for this month.')).toBeVisible();
    await expect(results.getByText(/No recorded financial period covers this month.*All Subscriptions/)).toBeVisible();
    await expect(results.getByRole('region', { name: 'INR totals' })).toHaveCount(0);
    await month.fill('2026-11');
    await preview.click();
    await expect(results.getByText(/no applicable allocation rule.*Saved allocation rules/)).toBeVisible();
    await expect(results.getByText('Reconciled with unattributed cost')).toBeVisible();
    await expect(page.getByRole('button', { name: /Post allocation|Close month/ })).toHaveCount(0);
});


test('business users cannot open the admin or manager Cost Allocation route', async ({ page }) => {
    const fixture = await allocationFixture(page, { role: 'business_user' });
    for (const slug of ['admin', 'it-manager']) {
        await page.goto('/dashboard/' + slug + '/subscriptions/cost-allocation');
        await expect(page).toHaveURL(fixture.home);
        await expect(page.getByRole('heading', { name: 'Business User Dashboard' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Cost Allocation', exact: true })).toHaveCount(0);
    }
    expect(fixture.requests.catalogReads).toBe(0);
});

test('approved allocation posts and closes in isolated MySQL', async ({ page }) => {
    test.skip(!process.env.COST_ALLOCATION_FIXTURE_API, 'Set COST_ALLOCATION_BROWSER_TEST=1 in the isolated backend test.');
    const api = new URL(process.env.COST_ALLOCATION_FIXTURE_API);
    expect(api.origin).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/);
    const { nonce, schema } = await fetch(new URL('/fixture-identity', api), { redirect: 'error' }).then(response => response.json());
    expect(schema).toMatch(/^cost_allocation_fixture_[a-f0-9]{12}$/);
    expect(nonce).toBe(process.env.COST_ALLOCATION_FIXTURE_NONCE);
    const csrf = process.env.COST_ALLOCATION_FIXTURE_CSRF;
    const session = process.env.COST_ALLOCATION_FIXTURE_SESSION;
    const origin = process.env.COST_ALLOCATION_FIXTURE_ORIGIN;
    const user = { id: '1', email: 'fixture@example.test', displayName: 'Fixture Admin', role: 'admin' };
    const writes = [];
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const pathname = url.pathname;
        const method = request.method();
        if (pathname === '/api/v1/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (pathname === '/api/v1/dashboards/admin') {
            return route.fulfill({ json: { user, role: 'admin', capabilities: staffDashboardGrants.admin } });
        }
        if (pathname === '/api/v1/auth/csrf') return route.fulfill({ json: { csrfToken: csrf } });
        if (pathname === '/api/v1/notifications') return route.fulfill({ json: { items: [], unreadCount: 0 } });
        if (!pathname.startsWith('/api/v1/cost-allocation/')) return route.fulfill({ status: 404, json: {} });
        const headers = { Origin: origin, Cookie: 'iam_session=' + session + '; iam_csrf=' + csrf };
        let body;
        if (method === 'POST') {
            expect(pathname).toMatch(/^\/api\/v1\/cost-allocation\/subscriptions\/4\/(rules|ledger\/(post|close))$/);
            expect(request.headers()['x-csrf-token']).toBe(csrf);
            headers['X-CSRF-Token'] = csrf;
            headers['Content-Type'] = 'application/json';
            const payload = request.postDataJSON();
            body = JSON.stringify(payload);
            writes.push([pathname.split('/').at(-1), payload]);
        } else {
            expect(method).toBe('GET');
        }
        const response = await fetch(new URL(pathname + url.search, api), { method, headers, body, redirect: 'error' });
        await route.fulfill({ status: response.status, json: await response.json() });
    });

    await page.goto('/dashboard/admin/subscriptions/cost-allocation?subscriptionId=4');
    await page.getByLabel('Allocation month').fill('2025-05');
    const ledger = await openSelectedLedger(page);
    await expect(ledger.getByText('Resolve the month preview issues before posting expense.')).toBeVisible();
    await expect(ledger.getByRole('button', { name: 'Post Month', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Configure Allocation' }).click();
    const editor = page.getByRole('dialog', { name: 'Add allocation rule' });
    await chooseFixedSharedMethod(editor, 'percentage');
    await editor.getByLabel('Effective from').fill('2025-05-01');
    await editor.getByRole('combobox', { name: 'Department 1', exact: true }).selectOption('1');
    await editor.getByLabel('Percentage for department 1').fill('60');
    await editor.getByRole('button', { name: 'Add department' }).click();
    await editor.getByRole('combobox', { name: 'Department 2', exact: true }).selectOption('2');
    await editor.getByLabel('Percentage for department 2').fill('40');
    await editor.getByRole('button', { name: 'Save allocation rule' }).click();
    await expect(page.getByText('Allocation rule saved.')).toBeVisible();
    await calculateButton(page).click();
    const breakdown = page.getByRole('complementary', { name: 'Department Cost Breakdown' });
    await expect(breakdown.getByRole('list', { name: 'Department split in INR' }).getByRole('listitem')).toHaveText([
        /Fixture department renamed.*INR 6,000\.00/, /IT.*INR 4,000\.00/,
    ]);
    await ledger.getByRole('button', { name: 'Post Month', exact: true }).click();
    expect(writes.map(([action]) => action)).toEqual(['rules']);
    await ledger.getByRole('button', { name: 'Confirm posting' }).click();
    await expect(ledger.getByText('Month posted.', { exact: true })).toBeVisible();
    await expect(ledger.getByText('isolated browser policy')).toBeVisible();
    await expect(ledger.getByRole('row', { name: /Fixture department renamed.*INR 6,000.00/ })).toBeVisible();
    await expect(ledger.getByRole('row', { name: /IT.*INR 4,000.00/ })).toBeVisible();
    await ledger.getByRole('button', { name: 'Close Month', exact: true }).click();
    await ledger.getByRole('button', { name: 'Confirm closing' }).click();
    await expect(ledger.getByText('Closed and locked', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Allocation month')).toHaveValue('2025-05');
    await openSelectedLedger(page);
    await expect(ledger.getByText('Closed and locked', { exact: true })).toBeVisible();
    await expect(ledger.getByText('Posting ID', { exact: true })).toBeVisible();
    await expect(ledger.getByText('Posted by', { exact: true }).locator('..')).toContainText('User #1');
    await expect(ledger.getByText('Closed by', { exact: true }).locator('..')).toContainText('User #1');
    await expect(ledger.getByText('Posted at', { exact: true }).locator('..').locator('time')).toHaveAttribute('datetime', /T/);
    await expect(ledger.getByText('Closed at', { exact: true }).locator('..').locator('time')).toHaveAttribute('datetime', /T/);
    const summary = page.locator('dl[aria-label="Cost allocation summary"]');
    for (const [label, value] of [
        ['Estimated Monthly Cost', 'INR 10,000.00'], ['Unallocated Cost', 'INR 0.00'],
    ]) {
        await expect(summaryCard(page, label).locator('.allocation-money-line')).toHaveText(value);
    }
    await expect(summaryCard(page, 'Unallocated Cost').getByText('OFFICIAL', { exact: true })).toBeVisible();
    await expect(summary.getByText('Posted Cost', { exact: true })).toHaveCount(0);
    const rules = page.getByRole('table', { name: 'Allocation Rules', exact: true });
    const newRule = rules.getByRole('row', { name: /Fixed shared percentage.*2025-05-01/ });
    await expect(rules.getByRole('columnheader', { name: 'Posted', exact: true })).toHaveCount(0);
    await expect(newRule.locator('td')).toHaveCount(8);
    await expect(newRule.getByRole('group', { name: 'Official posted', exact: true })).toHaveCount(0);
    await newRule.getByText('Rule record', { exact: true }).click();
    const creator = newRule.getByText('Created by', { exact: true }).locator('..');
    await expect(creator).toBeVisible();
    await expect(creator).toContainText('User #1');
    await expect(ledger.getByRole('row', { name: /Fixture department renamed.*INR 6,000.00/ })).toBeVisible();
    await expect(ledger.getByRole('button', { name: /Post Month|Close Month/i })).toHaveCount(0);
    expect(writes.slice(1)).toEqual([['post', { month: '2025-05' }], ['close', { month: '2025-05' }]]);
});

test('admin versions a percentage rule and reads a reconciled preview without posting', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.setViewportSize({ width: 430, height: 850 });
    await page.goto(fixture.url);
    await expect(page.getByRole('heading', { name: 'Cost Allocation', exact: true })).toBeVisible();
    await chooseRecordedSubscription(page, 'Fixture Fixed Subscription');
    await expect(page).toHaveURL(/\?subscriptionId=41$/);
    const open = page.getByRole('button', { name: /Configure Allocation/i });
    await open.click();
    const dialog = page.getByRole('dialog', { name: /Add Allocation Rule/i });
    await expect(allocationCategory(dialog).getByRole('option')).toHaveText([
        'Select a category', 'Dedicated Subscription', 'Shared Per Seat — only for per-seat pricing', 'Fixed Shared Subscription',
    ]);
    await expect(allocationCategory(dialog).locator('option[value="seat_based"]')).toBeDisabled();
    await chooseFixedSharedMethod(dialog, 'percentage');
    await expect(fixedSharedMethod(dialog).getByRole('option')).toHaveText([
        'Select a fixed shared method', 'Equal Distribution', 'License Based', 'Percentage Based', 'Manual Allocation',
    ]);
    await dialog.getByLabel('Effective from').fill('2026-11-01');
    await dialog.getByRole('combobox', { name: 'Department 1', exact: true }).selectOption('11');
    await dialog.getByLabel('Percentage for department 1').fill('62.5000');
    await dialog.getByRole('button', { name: 'Add department' }).click();
    await expect(dialog.getByRole('combobox', { name: 'Department 2', exact: true }).getByRole('option', { name: /Engineering/ }))
        .toBeDisabled();
    await dialog.getByRole('combobox', { name: 'Department 2', exact: true }).selectOption('12');
    await dialog.getByLabel('Percentage for department 2').fill('37.5000');
    await dialog.getByRole('checkbox', { name: /End the previous open rule/ }).check();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await dialog.getByRole('button', { name: 'Save allocation rule' }).click();
    await expect(page.getByText('Allocation rule saved.')).toBeVisible();
    await expect(open).toBeFocused();
    await expect(page.getByRole('table', { name: /^Allocation Rules$/i }).getByText('2026-10-31')).toBeVisible();
    expect(fixture.requests.writes).toEqual([{ id: 41, payload: {
        method: 'percentage', effectiveFrom: '2026-11-01', effectiveTo: null,
        targets: [{ departmentId: 11, percentage: '62.5000' }, { departmentId: 12, percentage: '37.5000' }],
        supersedeCurrent: true,
    } }]);
    expect(fixture.requests.preview).toHaveLength(0);
    await chooseRecordedSubscription(page, 'Fixture Seat Subscription');
    await expect(page).toHaveURL(/\?subscriptionId=42$/);
    await expect(page.getByText('Allocation rule not configured')).toBeVisible();
    await page.getByLabel('Allocation month').fill('2026-12');
    await calculateButton(page).click();
    const preview = page.getByRole('region', { name: 'Monthly allocation preview' });
    const totals = preview.getByRole('region', { name: 'INR totals' });
    for (const [label, value] of [
        ['Monthly Recognized Cost', 'INR 7,000.00'], ['Allocated Cost', 'INR 4,000.00'],
        ['Unused License Cost', 'INR 3,000.00'], ['Pending Reservation Cost', 'INR 0.00'],
        ['Reconciliation Status', 'Reconciled'],
    ]) await expect(totals.getByText(label, { exact: true }).locator('xpath=ancestor-or-self::dt/following-sibling::dd')).toHaveText(value);
    await expect(preview.getByText(/2026-12-10/).first()).toBeVisible();
    for (const [label, value] of [
        ['Purchased Seats', '7'], ['Assigned Seats', '4'],
        ['Pending Reservations', '0'], ['Occupied Seats', '4'], ['Available Seats', '3'],
    ]) await expect(preview.getByText(label, { exact: true }).locator('xpath=ancestor-or-self::dt/following-sibling::dd')).toHaveText(value);

    const pools = preview.getByRole('table', { name: 'License Pool Breakdown' });
    const seatColumns = (row) => row.locator('th, td').allTextContents().then(values => values.slice(2, 7));
    await expect.poll(() => seatColumns(pools.getByRole('row', { name: /Fixture Named User/ }))).toEqual(['3', '2', '0', '2', '1']);
    await expect.poll(() => seatColumns(pools.getByRole('row', { name: /Fixture Shared Seat/ }))).toEqual(['4', '2', '0', '2', '2']);
    const poolTotal = pools.getByRole('row', { name: /^Total\b/ });
    await expect(poolTotal.getByRole('cell').filter({ hasText: /^7$/ })).toBeVisible();
    await expect(poolTotal.getByRole('cell').filter({ hasText: /^3$/ })).toBeVisible();
    await expect(poolTotal.getByRole('cell', { name: '2 pools' })).toBeVisible();
    await expect(poolTotal.getByRole('cell', { name: 'Reconciled' })).toBeVisible();
    await preview.getByText('Allocation breakdown', { exact: true }).click();
    const breakdown = preview.getByRole('table', { name: 'Allocation breakdown' });
    const engineeringRow = breakdown.getByRole('row').filter({ hasText: 'Engineering' });
    await expect(engineeringRow).toContainText('FIXTURE-CC-01');
    await expect(engineeringRow).toContainText('INR 2,000.00');
    for (const [level, organization, expectedAmount] of [
        ['Department', 'Engineering', 'INR 2,000.00'],
        ['Division', 'Technology', 'INR 4,000.00'],
        ['BUH', 'Business Services', 'INR 4,000.00'],
    ]) {
        const chart = preview.getByRole('region', { name: level + ' Expenditure' });
        await expect(chart.getByText(organization, { exact: true })).toBeVisible();
        await expect(chart.getByText(expectedAmount, { exact: true })).toBeVisible();
    }
    const ledger = await openSelectedLedger(page);
    await expect(ledger.getByText('Unposted')).toBeVisible();
    const reason = ledger.getByText(accountingApprovalReason, { exact: true });
    await expect(reason).toHaveCount(1);
    await expect(reason).toBeVisible();
    await expect(ledger.getByRole('button', { name: /Post Month|Close Month/ })).toHaveCount(0);
    expect(fixture.requests.preview).toEqual([{ id: 42, month: '2026-12' }]);
    expect(fixture.requests.ledger).toContainEqual({ id: 42, month: '2026-12' });
    expect(fixture.requests.writes).toHaveLength(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await chooseRecordedSubscription(page, 'Fixture Demo Subscription (Demo)');
    await expect(page).toHaveURL(/subscriptionId=43/);
    await expect(page.getByLabel('Allocation month')).toHaveValue('2026-12');
    await expect(open).toHaveCount(0);
    await calculateButton(page).click();
    await expect(preview.getByText('Demo purchase', { exact: true })).toBeVisible();
});

test('admin configures a whole leap-month manual rule and sees per-seat methods on seated contracts', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.goto(fixture.url + '?subscriptionId=41');
    const add = page.getByRole('button', { name: /Configure Allocation/i });
    const dialog = page.getByRole('dialog', { name: /Add Allocation Rule/i });
    await add.click();
    await chooseFixedSharedMethod(dialog, 'manual');
    await dialog.getByLabel('Rule month').fill('2028-02');
    await dialog.getByRole('combobox', { name: 'Department 1', exact: true }).selectOption('13');
    await dialog.getByLabel('Manual amount for department 1').fill('10000.00');
    await dialog.getByRole('checkbox', { name: /End the previous open rule/ }).check();
    await dialog.getByRole('button', { name: 'Save allocation rule' }).click();
    await expect(page.getByText('Allocation rule saved.')).toBeVisible();
    expect(fixture.requests.writes[0]).toEqual({ id: 41, payload: {
        method: 'manual', effectiveFrom: '2028-02-01', effectiveTo: '2028-02-29',
        targets: [{ departmentId: 13, amount: '10000.00' }], supersedeCurrent: true,
    } });
    await chooseRecordedSubscription(page, 'Fixture Seat Subscription');
    await expect(page.getByText('Allocation rule not configured')).toBeVisible();
    await add.click();
    await expect(allocationCategory(dialog).locator('option[value="fixed_shared"]')).toBeDisabled();
    await expect(fixedSharedMethod(dialog)).toHaveCount(0);
    await allocationCategory(dialog).selectOption('seat_based');
    await expect(dialog.getByRole('group', { name: 'Target departments' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(add).toBeFocused();
});

test('preserves the fixed shared draft across method switches and restores the saved rule', async ({ page }) => {
    const fixture = await allocationFixture(page);
    let rejectOnce = true;
    const invalid = 'Department percentages must add up to exactly 100%.';
    await page.route('**/cost-allocation/subscriptions/41/rules', async route => {
        if (route.request().method() === 'POST' && rejectOnce) {
            rejectOnce = false;
            return route.fulfill({ status: 400, json: { error: { code: 'INVALID_COST_ALLOCATION', message: invalid } } });
        }
        return route.fallback();
    });
    await page.goto(fixture.url);
    await page.getByLabel('Allocation month').fill('2026-11');
    await page.getByRole('button', { name: 'Configure Allocation', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add allocation rule' });
    const subscription = dialog.getByLabel('Subscription', { exact: true });
    const department = dialog.getByRole('combobox', { name: 'Department 1', exact: true });
    const percentage = dialog.getByLabel('Percentage for department 1');
    const amount = dialog.getByLabel('Manual amount for department 1');
    const start = dialog.getByLabel('Effective from', { exact: true });
    const through = dialog.getByLabel('Effective through (optional)', { exact: true });
    const month = dialog.getByLabel('Rule month');
    const supersede = dialog.getByRole('checkbox', { name: /End the previous open rule/ });
    await subscription.selectOption('41');
    await chooseFixedSharedMethod(dialog, 'percentage');
    await department.selectOption('11');
    await percentage.fill('90');
    await start.fill('2026-11-01');
    await through.fill('2026-12-31');
    await supersede.check();
    await fixedSharedMethod(dialog).selectOption('manual');
    await amount.fill('10000.00');
    await month.fill('2026-11');
    await expect(start).toHaveValue('2026-11-01');
    await expect(dialog.getByLabel('Effective through', { exact: true })).toHaveValue('2026-11-30');
    await allocationCategory(dialog).selectOption('dedicated');
    await chooseFixedSharedMethod(dialog, 'percentage');
    await expect(department).toHaveValue('11');
    await expect(percentage).toHaveValue('90');
    await expect(start).toHaveValue('2026-11-01');
    await expect(through).toHaveValue('2026-12-31');
    await fixedSharedMethod(dialog).selectOption('manual');
    await expect(amount).toHaveValue('10000.00');
    await expect(month).toHaveValue('2026-11');
    await subscription.selectOption('42');
    await expect(allocationCategory(dialog).locator('option[value="fixed_shared"]')).toBeDisabled();
    await subscription.selectOption('41');
    await expect(allocationCategory(dialog)).toHaveValue('');
    await expect(start).toHaveValue('');
    await expect(through).toHaveValue('');
    await expect(supersede).not.toBeChecked();
    await chooseFixedSharedMethod(dialog, 'percentage');
    await expect(department).toHaveValue('');
    await expect(percentage).toHaveValue('');
    await department.selectOption('11');
    await percentage.fill('90');
    await start.fill('2026-11-01');
    await supersede.check();
    const save = dialog.getByRole('button', { name: 'Save allocation rule' });
    await save.click();
    await expect(dialog.getByRole('alert')).toHaveText(invalid);
    await percentage.fill('100');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await save.click();
    await expect(page.getByText('Allocation rule saved.')).toBeVisible();
    expect(fixture.requests.writes).toEqual([{ id: 41, payload: {
        method: 'percentage', effectiveFrom: '2026-11-01', effectiveTo: null,
        targets: [{ departmentId: 11, percentage: '100' }], supersedeCurrent: true,
    } }]);
    await page.reload();
    const row = page.getByRole('table', { name: 'Allocation Rules', exact: true })
        .getByRole('row', { name: /Fixture Fixed Subscription.*Fixed shared percentage/i });
    await row.getByRole('button', { name: 'Edit rule for Fixture Fixed Subscription' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit allocation rule' });
    await expect(edit.getByText(/Saved rule dates/)).toHaveText(/2026-11-01 to Open-ended/);
    await expect(edit.getByLabel('Effective from')).toHaveValue('');
    await expect(allocationCategory(edit)).toHaveValue('fixed_shared');
    await expect(fixedSharedMethod(edit)).toHaveValue('percentage');
    await expect(edit.getByRole('combobox', { name: 'Department 1', exact: true })).toHaveValue('11');
    await expect(edit.getByLabel('Percentage for department 1')).toHaveValue('100');
});

test('manager can read the locked ledger while configuration stays unavailable', async ({ page }) => {
    const fixture = await allocationFixture(page, { role: 'it_manager' });
    await page.goto(fixture.url + '?subscriptionId=42');
    await page.getByLabel('Allocation month').fill('2026-11');
    await calculateButton(page).click();
    const ledger = await openSelectedLedger(page);
    await expect(ledger.getByText('Closed and locked')).toBeVisible();
    await expect(ledger.getByText('FIXTURE-APPROVED-01')).toBeVisible();
    await expect(ledger.getByText('2026-12-03')).toBeVisible();
    await expect(ledger.getByText('INR 3,920.00', { exact: true })).toBeVisible();
    await expect(ledger.getByText('Financial period #92', { exact: true })).toBeVisible();
    await expect(ledger.getByText('Entry #500', { exact: true })).toBeVisible();
    await expect(ledger.getByText('Closed by', { exact: true }).locator('..')).toContainText('User #9');
    await expect(page.getByRole('button', { name: /Configure Allocation/i })).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel('Allocation month')).toHaveValue('2026-11');
    await openSelectedLedger(page);
    await expect(ledger.getByText('FIXTURE-APPROVED-01')).toBeVisible();
    await chooseRecordedSubscription(page, 'Fixture Fixed Subscription');
    await expect(ledger.getByText(accountingApprovalReason, { exact: true })).toBeVisible();
    await expect(ledger.getByRole('button', { name: /Post Month|Close Month/ })).toHaveCount(0);
    expect(fixture.requests.writes).toHaveLength(0);
});

test('Manager sees why past pool capacity is unavailable without changing the ledger', async ({ page }) => {
    await page.setViewportSize({ width: 430, height: 850 });
    const message = 'Historical pool capacity could not be verified for the selected date.';
    const uncertainPool = { ...recordedSeatSnapshot.pools[0], purchased: null, available: null, utilizationPercentage: null };
    const fixture = await allocationFixture(page, { role: 'it_manager', seatSnapshot: {
        ...recordedSeatSnapshot, asOf: '2026-10-31', purchased: null, available: null, utilizationPercentage: null,
        message, pools: [uncertainPool, recordedSeatSnapshot.pools[1]],
    } });
    await page.goto(fixture.url + '?subscriptionId=42');
    await page.getByLabel('Allocation month').fill('2026-10');
    await calculateButton(page).click();
    const preview = page.getByRole('region', { name: 'Monthly allocation preview' });
    await expect(preview.getByText(message, { exact: false })).toBeVisible();
    const total = preview.getByRole('table', { name: 'License Pool Breakdown' }).getByRole('row', { name: /^Total\b/ });
    await expect(total.getByRole('cell', { name: String.fromCodePoint(0x2014), exact: true }).first()).toBeVisible();
    const ledger = await openSelectedLedger(page);
    await expect(ledger.getByText('Closed and locked')).toBeVisible();
    expect(fixture.requests.writes).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('manager without the required permission sees access denied', async ({ page }) => {
    const fixture = await allocationFixture(page, { role: 'it_manager', deny: true });
    await page.goto(fixture.url);
    await expect(page.getByRole('alert')).toContainText('You do not have permission to access cost allocation.');
    await expect(page.getByRole('combobox', { name: 'Subscription', exact: true })).toHaveCount(0);
    expect(fixture.requests.preview).toHaveLength(0);
    expect(fixture.requests.writes).toHaveLength(0);
});

for (const width of [430, 1440]) {
    test('financial disclosures support keyboard interaction at width ' + width, async ({ page }) => {
        const fixture = await allocationFixture(page);
        await page.setViewportSize({ width, height: 850 });
        await page.goto(fixture.url + '?month=2026-11');
        const filterSummary = advancedFilters(page);
        const ledgerToggle = ledgerSummary(page);
        const vendorFilter = page.getByRole('combobox', { name: 'Vendor', exact: true });
        const selectNotice = officialLedger(page).getByText(/Choose a subscription and allocation month/i);
        await expect(recordedPicker(page)).toBeVisible();
        await expect(page.getByLabel('Allocation month')).toHaveValue('2026-11');
        await expect(calculateButton(page)).toBeDisabled();
        await expect(filterSummary.locator('..')).toHaveJSProperty('open', false);
        await expect(vendorFilter).toBeHidden();
        await expect(ledgerToggle).toHaveAccessibleName('Official Ledger');
        await expect(ledgerToggle.locator('..')).toHaveJSProperty('open', false);
        await expect(selectNotice).toBeHidden();
        await filterSummary.press('Enter');
        await expect(vendorFilter).toBeVisible();
        await filterSummary.press('Space');
        await expect(vendorFilter).toBeHidden();
        await ledgerToggle.press('Enter');
        await expect(selectNotice).toBeVisible();
        await ledgerToggle.press('Space');
        await expect(selectNotice).toBeHidden();
        await expect(page).toHaveURL(/month=2026-11/);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(fixture.requests.writes).toEqual([]);
    });
}

test('shows rule overview, filters, department preview panel, rule versioning, and the ledger', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.goto(fixture.url);
    await page.getByLabel('Allocation month').fill('2026-11');
    const summary = page.locator('dl[aria-label="Cost allocation summary"]');
    const card = label => page.locator('dl[aria-label="Cost allocation summary"] dt', { hasText: label })
        .locator('xpath=following-sibling::dd[1]');
    await expect(summary.getByText('Active Rules', { exact: true })).toHaveCount(0);
    await expect(card('Estimated Monthly Cost')).toHaveText('INR 10,000.00');
    await expect(summary.getByText('Posted Cost', { exact: true })).toHaveCount(0);
    await expect(summaryCard(page, 'Unallocated Cost')).toContainText('Not available');

    const table = page.getByRole('table', { name: /^Allocation Rules$/i });
    const expectedHeaders = ['Subscription', 'Owning Department', 'Owning Division', 'Financial Period Effective Date',
        'Estimated Monthly', 'Method', 'Rule effective dates', 'Actions'];
    await expect(table.getByRole('columnheader')).toHaveText(expectedHeaders);
    await expect(table.getByRole('columnheader', { name: 'Posted', exact: true })).toHaveCount(0);
    const ruleRows = table.locator('tbody tr');
    expect(await ruleRows.count()).toBeGreaterThan(1);
    const row = table.getByRole('row', { name: /Fixture Fixed Subscription/ });
    const seatRow = table.getByRole('row', { name: /Fixture Seat Subscription/ });
    expect(await row.locator('td').count()).toBe(expectedHeaders.length);
    expect(await seatRow.locator('td').count()).toBe(expectedHeaders.length);
    await expect(table.locator('tbody')).not.toContainText(/posted/i);
    await expect(table.getByText('No posting', { exact: true })).toHaveCount(0);
    const actionCell = row.locator('td').last();
    await expect(actionCell.getByRole('button', { name: 'Preview calculation for Fixture Fixed Subscription' })).toBeVisible();
    const [actionsHeaderBounds, actionCellBounds] = await Promise.all([
        table.getByRole('columnheader', { name: 'Actions', exact: true }).boundingBox(), actionCell.boundingBox(),
    ]);
    expect(Math.abs(actionsHeaderBounds.x - actionCellBounds.x)).toBeLessThan(1);
    for (const text of ['Fixed shared equal', '2026-09-01', 'INR 10,000.00']) {
        await expect(row).toContainText(text);
    }
    await expect(page.getByRole('group', { name: 'Allocation configuration status' }).getByText('Active', { exact: true })).toBeVisible();
    await advancedFilters(page).click();
    const methodFilter = page.getByRole('combobox', { name: 'Method', exact: true });
    await expect(methodFilter.getByRole('option')).toHaveText([
        'All methods', 'Dedicated subscription', 'Shared per-seat', 'Fixed shared equal',
        'Fixed shared license-based', 'Fixed shared percentage', 'Fixed shared manual',
    ]);
    await methodFilter.selectOption('manual');
    await expect(card('Estimated Monthly Cost')).toHaveText('Not available');
    await expect(row).toHaveCount(0);
    await methodFilter.selectOption('equal');
    await expect(card('Estimated Monthly Cost')).toHaveText('INR 10,000.00');
    await expect(row).toBeVisible();
    await methodFilter.selectOption('');
    await page.getByLabel('Vendor').selectOption({ label: 'Fixture Vendor B' });
    await expect(page.getByText('No allocation rules match the selected filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await page.getByLabel('Rule status').selectOption('scheduled');
    await expect(card('Estimated Monthly Cost')).toHaveText('Not available');
    await page.getByLabel('Rule status').selectOption('');
    await expect(page.getByLabel('Division').getByRole('option', { name: 'Technology' })).toHaveCount(1);
    await page.getByRole('combobox', { name: 'Department', exact: true }).selectOption({ label: 'IT' });
    await expect(row).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Department', exact: true }).selectOption({ label: 'Engineering' });
    await expect(row).toBeVisible();

    await row.getByRole('button', { name: 'Preview calculation for Fixture Fixed Subscription' }).click();
    await expect(page).toHaveURL(/subscriptionId=41/);
    const panel = page.getByRole('complementary', { name: 'Department Cost Breakdown' });
    await expect(panel.getByText('Preview \u00b7 not posted')).toBeVisible();
    await expect(panel.getByRole('list', { name: 'Department split in INR' }).getByRole('listitem')).toHaveText([
        /Engineering.*INR 2,000\.00/, /IT.*INR 1,000\.00/, /Operations.*INR 1,000\.00/]);
    await expect(panel.getByText('Unallocated', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('INR 3,000.00');
    expect(fixture.requests.preview).toEqual([{ id: 41, month: '2026-11' }]);

    await row.getByRole('button', { name: 'Edit rule for Fixture Fixed Subscription' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit allocation rule' });
    await expect(allocationCategory(dialog)).toHaveValue('fixed_shared');
    await expect(fixedSharedMethod(dialog)).toHaveValue('equal');
    await expect(dialog.getByRole('combobox', { name: 'Department 1', exact: true })).toHaveValue('11');
    await expect(dialog.getByRole('checkbox', { name: /End the previous open rule/ })).toHaveCount(0);
    await dialog.getByLabel('Effective from').fill('2026-12-01');
    await dialog.getByRole('button', { name: 'Save new rule version' }).click();
    await expect(page.getByText('A new allocation rule version was saved.')).toBeVisible();
    expect(fixture.requests.writes).toEqual([{ id: 41, payload: {
        method: 'equal', effectiveFrom: '2026-12-01', effectiveTo: null, targets: [{ departmentId: 11 }], supersedeCurrent: true,
    } }]);

    await page.setViewportSize({ width: 390, height: 850 });
    const tableScroll = table.locator('xpath=..');
    const scrollMetrics = await tableScroll.evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
    expect(scrollMetrics.scrollWidth).toBeGreaterThan(scrollMetrics.clientWidth);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await tableScroll.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    const actionsHeader = table.getByRole('columnheader', { name: 'Actions', exact: true });
    await actionsHeader.scrollIntoViewIfNeeded();
    await expect(actionsHeader).toBeInViewport();
    const ledger = await openSelectedLedger(page);
    await expect(ledger.getByText(accountingApprovalReason, { exact: true })).toBeVisible();
    await expect(ledger.getByRole('button', { name: /Post Month|Close Month/ })).toHaveCount(0);
});

test('Configure Allocation lets an admin choose an eligible subscription first', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.goto(fixture.url);
    await page.getByRole('button', { name: 'Configure Allocation' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add allocation rule' });
    await expect(dialog.getByLabel('Subscription', { exact: true }).getByRole('option'))
        .toHaveText(['Select a subscription', 'Fixture Fixed Subscription', 'Fixture Seat Subscription', 'Fixture Imported Domain',
            'Fixture Unconfirmed Contract — set pricing model or owning department']);
    // A live subscription with no applicable method stays listed but cannot be chosen.
    await expect(dialog.getByRole('option', { name: /^Fixture Unconfirmed Contract/ })).toBeDisabled();
    await expect(dialog.getByText('1 subscription needs a pricing model or owning department')).toBeVisible();
    await expect(allocationCategory(dialog)).toBeDisabled();
    await dialog.getByLabel('Subscription', { exact: true }).selectOption({ label: 'Fixture Seat Subscription' });
    await allocationCategory(dialog).selectOption('seat_based');
    await dialog.getByLabel('Effective from').fill('2026-12-01');
    await dialog.getByRole('button', { name: 'Save allocation rule' }).click();
    await expect(page.getByText('Allocation rule saved.')).toBeVisible();
    await expect(page).toHaveURL(/subscriptionId=42/);
    expect(fixture.requests.writes).toEqual([{ id: 42, payload: {
        method: 'seat_based', effectiveFrom: '2026-12-01', effectiveTo: null, targets: [] } }]);
});

test('manager sees posted and locked month states without configuration', async ({ page }) => {
    const fixture = await allocationFixture(page, { role: 'it_manager' });
    await page.goto(fixture.url);
    await page.getByLabel('Allocation month').fill('2026-11');
    const control = officialLedger(page);
    const summary = ledgerSummary(page);
    await expect(summary.locator('[data-month-status]')).toHaveText(['Open 4', 'Posted 0', 'Locked 1']);
    await summary.click();
    await expect(control.getByText(/Choose a subscription and allocation month/i)).toBeVisible();
    await expect(control.getByRole('row', { name: /Fixture Fixed Subscription/ })).toHaveCount(0);
    await expect(control.getByRole('row', { name: /Fixture Seat Subscription/ })).toContainText('Locked');
    await expect(control.getByRole('row', { name: /Fixture Seat Subscription/ })).toContainText('FIXTURE-APPROVED-01');
    await expect(page.getByRole('button', { name: /Configure Allocation|Edit rule/i })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Allocation configuration status' })
        .getByText('Not configured', { exact: true })).toBeVisible();
    expect(fixture.requests.writes).toHaveLength(0);
});


test('captures the desktop Cost Allocation workspace with isolated browser fixtures', async ({ page }, testInfo) => {
    test.skip(process.env.COST_ALLOCATION_CAPTURE !== '1', 'Desktop screenshot capture is opt-in');
    testInfo.annotations.push({ type: 'data source', description: 'Isolated browser fixture; API responses are intercepted' });
    const fixture = await allocationFixture(page, { includeSavedSeatRule: true });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(fixture.url + '?subscriptionId=42');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(recordedPicker(page)).toHaveValue('Fixture Seat Subscription');
    await page.getByLabel('Allocation month').fill('2026-12');
    await expect(calculateButton(page)).toBeEnabled();
    await expect(page.getByRole('table', { name: /^Allocation Rules$/i }).getByText('Shared per-seat')).toBeVisible();
    await expect(ledgerSummary(page).locator('..')).toHaveJSProperty('open', false);
    await page.screenshot({ path: testInfo.outputPath('updated-cost-allocation.png'), animations: 'disabled' });
    await calculateButton(page).click();
    const preview = page.getByRole('region', { name: 'Monthly allocation preview' });
    const poolBreakdown = preview.getByRole('region', { name: 'License Pool Breakdown', exact: true });
    const charts = preview.getByRole('group', { name: 'Organizational Expenditure' });
    const ledger = await openSelectedLedger(page);
    await expect(ledger.getByText(accountingApprovalReason, { exact: true })).toBeVisible();
    await expect(poolBreakdown.getByRole('row', { name: /^Total\b/ })).toContainText('3');
    for (const title of organizationCharts) await expect(charts.getByRole('region', { name: title })).toBeVisible();
    await page.mouse.move(0, 0);
    await page.screenshot({ path: testInfo.outputPath('recorded-preview.png'), fullPage: true, animations: 'disabled' });
    await poolBreakdown.screenshot({ path: testInfo.outputPath('license-pool-breakdown.png'), animations: 'disabled' });
    await charts.screenshot({ path: testInfo.outputPath('organizational-expenditure.png'), animations: 'disabled' });
    expect(fixture.requests.writes).toEqual([]);
});

test('shows saved illustrative amounts by currency and automatically loads Draft planning splits', async ({ page }) => {
    const fixture = await allocationFixture(page, { includePlanningAndSample: true });
    await page.goto(fixture.url + '?month=2026-12');
    const panel = page.getByRole('complementary', { name: 'Department Cost Breakdown' });
    const sample = panel.getByRole('region', { name: 'Illustrative allocation' });
    const summary = page.locator('dl[aria-label="Cost allocation summary"]');
    const unallocatedCost = summaryCard(page, 'Unallocated Cost');
    await expect(unallocatedCost).toContainText('Not available');
    await expect(unallocatedCost.getByText('DEMO', { exact: true })).toHaveCount(0);
    await expect(sample).toHaveCount(0);
    await panel.getByRole('button', { name: 'View 2026-11 illustrative allocations' }).click();
    await expect(page.getByLabel('Allocation month')).toHaveValue('2026-11');
    await expect(sample.getByRole('note')).toHaveText('Illustrative \u2014 not officially posted');
    const total = sample.getByText('Illustrative total', { exact: true }).locator('xpath=following-sibling::dd[1]');
    await expect(total.locator('.allocation-money-line')).toHaveText(['INR 100.00', 'USD 5.00']);
    const unallocated = sample.getByText('Unallocated', { exact: true }).locator('xpath=following-sibling::dd[1]');
    await expect(unallocated.locator('.allocation-money-line')).toHaveText(['INR 30.00', 'USD 0.00']);
    await expect(sample.getByRole('list', { name: 'Illustrative department split in INR' })).toContainText('INR 70.00');
    await expect(sample.getByRole('list', { name: 'Illustrative department split in USD' })).toContainText('USD 5.00');
    await expect(unallocatedCost.getByText('DEMO', { exact: true })).toBeVisible();
    await expect(unallocatedCost.locator('.allocation-money-line')).toHaveText(['INR 30.00', 'USD 0.00']);
    await expect(summary.getByText('Posted Cost', { exact: true })).toHaveCount(0);

    await chooseRecordedSubscription(page, 'Fixture Imported Domain (Draft)');
    await expect(panel.getByText('UNVERIFIED / NOT POSTED', { exact: true })).toBeVisible();
    await expect(summary.getByText('UNVERIFIED monthly estimate', { exact: true })).toBeVisible();
    await expect(summary.getByText('INR 879.50', { exact: true })).toBeVisible();
    const split = panel.getByRole('list', { name: 'Estimated department split in INR' });
    await expect(split).toContainText('Engineering / Technology / Business Services');
    await expect(split).toContainText('INR 800.00');
    await expect(panel.getByText('INR 79.50', { exact: true })).toBeVisible();
    await expect(unallocatedCost.getByText('DEMO', { exact: true })).toBeVisible();
    await expect(total.locator('.allocation-money-line')).toHaveText(['INR 100.00', 'USD 5.00']);
    await expect(page.getByRole('region', { name: 'Monthly allocation preview' })).toHaveCount(0);
    expect(fixture.requests.preview).toEqual([{ id: 44, month: '2026-11' }]);
    expect(fixture.requests.writes).toHaveLength(0);
});

test('rule amounts respect effective periods, approved status, and one total per subscription-month', async ({ page }) => {
    const fixture = await allocationFixture(page, { role: 'it_manager', includePlanningAndSample: true, includeRuleVersions: true });
    await page.goto(fixture.url + '?month=2026-11');
    const table = page.getByRole('table', { name: 'Allocation Rules', exact: true });
    await expect(table.getByRole('columnheader', { name: 'Posted', exact: true })).toHaveCount(0);
    const rows = name => table.getByRole('row').filter({ hasText: name });
    const estimated = row => row.getByRole('cell').nth(4);
    const seat = rows('Fixture Seat Subscription');
    const latest = seat.filter({ hasText: '2026-11-20' });
    const earlier = seat.filter({ hasText: '2026-11-01' });
    for (const ruleRow of [latest, earlier]) {
        await expect(ruleRow.getByRole('cell', { name: '2026-11-03', exact: true })).toBeVisible();
        await expect(ruleRow.locator('td')).toHaveCount(8);
        await expect(ruleRow.getByRole('group', { name: 'Official posted', exact: true })).toHaveCount(0);
        await expect(ruleRow.getByRole('group', { name: 'SAMPLE Posted', exact: true })).toHaveCount(0);
    }
    await expect(estimated(latest)).toHaveText('INR 4,000.00');
    await expect(estimated(earlier)).toHaveText('See monthly total on rule #404');
    await expect(seat.getByText('INR 3,920.00', { exact: true })).toHaveCount(0);
    await expect(seat.getByText('USD 14.00', { exact: true })).toHaveCount(0);
    const unallocatedCost = summaryCard(page, 'Unallocated Cost');
    await expect(unallocatedCost.getByText('OFFICIAL', { exact: true })).toBeVisible();
    await expect(unallocatedCost.getByText('DEMO', { exact: true })).toHaveCount(0);
    await expect(unallocatedCost.locator('.allocation-money-line')).toHaveCount(0);

    const sample = rows('Fixture Imported Domain');
    await expect(sample.getByText('No saved rule', { exact: true })).toBeVisible();
    await expect(sample.locator('td')).toHaveCount(8);
    await expect(estimated(sample)).toContainText('INR 879.50');
    await expect(estimated(sample)).toContainText('UNVERIFIED');
    await expect(sample.getByRole('group', { name: 'Official posted', exact: true })).toHaveCount(0);
    await expect(sample.getByRole('group', { name: 'SAMPLE Posted', exact: true })).toHaveCount(0);
    await expect(sample.getByText('INR 100.00', { exact: true })).toHaveCount(0);
    await expect(sample.getByText('USD 5.00', { exact: true })).toHaveCount(0);
    const demo = rows('Fixture Demo Subscription');
    await expect(estimated(demo)).toContainText('INR 2,500.00');
    await expect(estimated(demo)).toContainText('Illustrative estimate');
    await expect(demo.getByRole('group', { name: 'SAMPLE Posted', exact: true })).toHaveCount(0);
    await expect(demo.getByText('9,999.00', { exact: true })).toHaveCount(0);

    const scheduled = rows('Fixture Unconfirmed Contract');
    await expect(estimated(scheduled)).toHaveText('Outside selected period');
    await page.getByLabel('Allocation month').fill('2026-12');
    await expect(estimated(scheduled)).toHaveText('Missing price');
    await expect(scheduled.getByRole('group', { name: 'SAMPLE Posted', exact: true })).toHaveCount(0);
    await page.getByLabel('Allocation month').fill('2026-11');
    await chooseRecordedSubscription(page, 'Fixture Imported Domain (Draft)');
    await expect(unallocatedCost.getByText('DEMO', { exact: true })).toBeVisible();
    await expect(sample.getByRole('group', { name: 'SAMPLE Posted', exact: true })).toHaveCount(0);
    expect(fixture.requests.writes).toHaveLength(0);
});

test('keeps an open SAMPLE month read-only and refreshes a completed SAMPLE posting separately', async ({ page }) => {
    const fixture = await allocationFixture(page, { enableSamplePosting: true });
    await page.goto(fixture.url + '?month=2026-12');
    const preview = page.getByRole('region', { name: 'SAMPLE preview', exact: true });
    await expect(preview.getByRole('list', { name: 'SAMPLE preview department split in INR' })).toContainText('INR 70.00');
    await chooseRecordedSubscription(page, 'Fixture Fixed Subscription');
    await expect(preview.getByText('December SAMPLE posting opens January 1, 2027 UTC.')).toBeVisible();
    await expect(preview.getByRole('list', { name: 'SAMPLE preview department split in INR' })).toContainText('INR 70.00');
    await expect(preview.getByText('INR 30.00', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Post SAMPLE Month' })).toHaveCount(0);
    expect(fixture.requests.writes).toEqual([]);

    await page.getByLabel('Allocation month').fill('2026-11');
    await preview.getByRole('button', { name: 'Post SAMPLE Month' }).click();
    await preview.getByRole('button', { name: 'Confirm SAMPLE posting' }).click();
    await expect(page.getByText('SAMPLE month posted.', { exact: true })).toBeVisible();
    const unallocatedCost = summaryCard(page, 'Unallocated Cost');
    await expect(unallocatedCost.getByText('DEMO', { exact: true })).toBeVisible();
    await expect(unallocatedCost.locator('.allocation-money-line')).toHaveText('INR 30.00');
    const ruleRow = page.getByRole('table', { name: 'Allocation Rules', exact: true })
        .getByRole('row', { name: /Fixture Fixed Subscription/ });
    await expect(ruleRow.locator('td')).toHaveCount(8);
    await expect(ruleRow.getByRole('group', { name: 'SAMPLE Posted', exact: true })).toHaveCount(0);
    await expect(ruleRow.getByText('INR 100.00', { exact: true })).toHaveCount(0);
    const ledger = await openSelectedLedger(page);
    await expect(ledger.getByRole('region', { name: 'Sample ledger', exact: true })).toContainText('INR 70.00');
    await expect(page.getByRole('button', { name: 'Post SAMPLE Month' })).toHaveCount(0);
    await expect(page.getByLabel('Allocation month')).toHaveValue('2026-11');
    await expect(recordedPicker(page)).toHaveValue('Fixture Fixed Subscription');
    expect(fixture.requests.writes).toEqual([{ action: 'sample-post', payload: { month: '2026-11' } }]);
});

test('keeps archived history available while skipping months without a period or posting', async ({ page }) => {
    const { requests, url } = await allocationFixture(page, { includeArchivedHistory: true });
    await page.goto(url + '?subscriptionId=46&month=2026-12');
    const picker = recordedPicker(page);
    const archivedLabel = 'Fixture Archived Subscription (Archived)';
    await expect(page.getByText(/has no applicable financial period or saved posting for 2026-12/u)).toBeVisible();
    await expect(picker).toHaveValue('');
    await expect(calculateButton(page)).toBeDisabled();
    expect(requests.ledger).toHaveLength(0);

    await page.getByLabel('Allocation month').fill('2026-11');
    await expect(picker).toHaveValue(archivedLabel);
    await expect(calculateButton(page)).toBeEnabled();
    await page.reload();
    await expect(picker).toHaveValue(archivedLabel);

    await page.getByLabel('Allocation month').fill('2026-10');
    await expect(picker).toHaveValue(archivedLabel);
    const archivedRow = page.getByRole('table', { name: 'Allocation Rules', exact: true })
        .getByRole('row', { name: /Fixture Archived Subscription/ });
    await expect(archivedRow.locator('td')).toHaveCount(8);
    await expect(archivedRow.getByRole('group', { name: 'Official posted', exact: true })).toHaveCount(0);
    await expect(archivedRow.getByText('INR 12.34', { exact: true })).toHaveCount(0);

    await chooseRecordedSubscription(page, 'Fixture Seat Subscription');
    await expect(page.getByText('Allocation rule not configured', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Configure Allocation' })).toBeEnabled();
    await page.reload();
    await expect(picker).toHaveValue('Fixture Seat Subscription');
    expect(requests.writes).toHaveLength(0);
});

test('shows saved subscription ownership and the dates of financial periods covering each selected month', async ({ page }) => {
    const { requests, url } = await allocationFixture(page);
    await page.goto(url + '?month=2026-12');
    await chooseRecordedSubscription(page, 'Fixture Seat Subscription');
    const details = page.getByRole('region', { name: 'Selected subscription details', exact: true });
    const table = page.getByRole('table', { name: 'Allocation Rules', exact: true });
    const seatRow = table.getByRole('row').filter({ hasText: 'Fixture Seat Subscription' });
    await expect(table.getByRole('columnheader')).toHaveText([
        'Subscription', 'Owning Department', 'Owning Division', 'Financial Period Effective Date', 'Estimated Monthly',
        'Method', 'Rule effective dates', 'Actions',
    ]);
    const columns = await table.getByRole('columnheader').allTextContents();
    const cell = (row, name) => row.getByRole('cell').nth(columns.indexOf(name));
    const periodCell = cell(seatRow, 'Financial Period Effective Date');
    await expect(cell(seatRow, 'Owning Department')).toHaveText('Engineering');
    await expect(cell(seatRow, 'Owning Division')).toHaveText('Technology');
    await expect(cell(seatRow, 'Method')).toHaveText('No saved rule');
    await expect(cell(seatRow, 'Rule effective dates')).toHaveText('\u2014');
    await expect(page.getByRole('group', { name: 'Allocation configuration status' })).toHaveText('Not configured');
    await expect(periodCell.locator('time')).toHaveText(['2026-12-10', '2026-12-20']);
    await expect(details.getByText('Owning Department', { exact: true })).toBeVisible();
    await expect(details.getByText('Engineering', { exact: true })).toBeVisible();
    await expect(details.getByText('Technology', { exact: true })).toBeVisible();
    await expect(details.getByText('Effective Date', { exact: true })).toBeVisible();
    await expect(details.locator('time')).toHaveText(['2026-12-10', '2026-12-20']);
    await page.reload();
    await expect(details.locator('time')).toHaveText(['2026-12-10', '2026-12-20']);
    await expect(periodCell.locator('time')).toHaveText(['2026-12-10', '2026-12-20']);

    await page.getByLabel('Allocation month').fill('2026-11');
    await expect(details.locator('time')).toHaveText(['2026-11-03']);
    await expect(periodCell.locator('time')).toHaveText(['2026-11-03']);
    await expect(details.getByText('Engineering', { exact: true })).toBeVisible();
    await calculateButton(page).click();
    const preview = page.getByRole('region', { name: 'Monthly allocation preview' });
    await preview.getByText('Allocation breakdown', { exact: true }).click();
    const allocation = preview.getByRole('table', { name: 'Allocation breakdown' });
    await expect(allocation.getByRole('cell', { name: 'Engineering', exact: true })).toBeVisible();
    await expect(allocation.getByRole('cell', { name: 'IT', exact: true })).toBeVisible();
    await expect(details.getByText('IT', { exact: true })).toHaveCount(0);

    await chooseRecordedSubscription(page, 'Fixture Unconfirmed Contract (Draft)');
    const unassigned = table.getByRole('row').filter({ hasText: 'Fixture Unconfirmed Contract' });
    await expect(cell(unassigned, 'Owning Department')).toHaveText('Not assigned');
    await expect(cell(unassigned, 'Owning Division')).toHaveText('Not assigned');
    await expect(cell(unassigned, 'Financial Period Effective Date')).toHaveText('Not available');
    await expect(details.getByText('Not assigned', { exact: true })).toHaveCount(2);
    await expect(details.getByText('Not available', { exact: true })).toBeVisible();
    expect(requests.writes).toHaveLength(0);
});

test('shows the selected month rule statuses beside Configure Allocation', async ({ page }) => {
    const { requests, url } = await allocationFixture(page, { includeRuleVersions: true });
    await page.goto(url + '?subscriptionId=42&month=2026-10');
    const status = page.getByRole('group', { name: 'Allocation configuration status' });
    await expect(status).toHaveText('Scheduled');
    await expect(status.locator('..').getByRole('button', { name: 'Configure Allocation' })).toBeVisible();

    await page.getByLabel('Allocation month').fill('2026-11');
    await expect(status).toHaveText('Active');
    await page.getByLabel('Allocation month').fill('2026-12');
    await expect(status.getByText('Active', { exact: true })).toBeVisible();
    await expect(status.getByText('Ended', { exact: true })).toBeVisible();
    await expect(status.getByText('Scheduled', { exact: true })).toHaveCount(0);
    expect(requests.writes).toHaveLength(0);
});

test('shows two equal-width cost summary cards with a stacked dark mobile layout', async ({ page }) => {
    const fixture = await allocationFixture(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(fixture.url + '?subscriptionId=42&month=2026-12');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const summary = allocationSummary(page);
    await expect(summary.locator('dt')).toHaveText(['Estimated Monthly Cost', 'Unallocated Cost']);
    await expect(summary.getByText('Not posted', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('table', { name: 'Allocation Rules', exact: true })).toBeVisible();
    await expect(officialLedger(page)).toBeVisible();

    const cardBounds = () => summary.locator('.allocation-summary-card').evaluateAll(cards => cards.map(card => {
        const { width, top, bottom } = card.getBoundingClientRect();
        return { width, top, bottom };
    }));
    const [left, right] = await cardBounds();
    expect(Math.abs(left.width - right.width)).toBeLessThan(1);
    expect(left.top).toBe(right.top);

    await page.setViewportSize({ width: 390, height: 850 });
    const [upper, lower] = await cardBounds();
    expect(Math.abs(upper.width - lower.width)).toBeLessThan(1);
    expect(lower.top).toBeGreaterThan(upper.bottom);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(fixture.requests.writes).toHaveLength(0);
});

for (const entry of [
    { id: 42, method: 'dedicated', label: 'Dedicated subscription', targets: [], supersedeCurrent: false },
    { id: 41, method: 'equal', label: 'Fixed shared equal', targets: [{ departmentId: 11 }, { departmentId: 12 }], supersedeCurrent: true },
    { id: 41, method: 'license_based', label: 'Fixed shared license-based', targets: [{ departmentId: 11 }, { departmentId: 12 }], supersedeCurrent: true },
]) {
    test('saves and reloads ' + entry.label + ' through its allocation category', async ({ page }) => {
        const fixture = await allocationFixture(page);
        await page.goto(fixture.url + '?subscriptionId=' + entry.id + '&month=2026-11');
        await page.getByRole('button', { name: 'Configure Allocation', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Add allocation rule' });
        if (entry.method === 'dedicated') {
            await allocationCategory(dialog).selectOption('dedicated');
            await expect(dialog.getByRole('group', { name: 'Target departments' })).toHaveCount(0);
        } else {
            await chooseFixedSharedMethod(dialog, entry.method);
            await dialog.getByRole('combobox', { name: 'Department 1', exact: true }).selectOption('11');
            await dialog.getByRole('button', { name: 'Add department' }).click();
            await dialog.getByRole('combobox', { name: 'Department 2', exact: true }).selectOption('12');
        }
        await dialog.getByLabel('Effective from').fill('2026-11-01');
        if (entry.supersedeCurrent) await dialog.getByRole('checkbox', { name: /End the previous open rule/ }).check();
        await dialog.getByRole('button', { name: 'Save allocation rule' }).click();
        await expect(page.getByText('Allocation rule saved.')).toBeVisible();
        expect(fixture.requests.writes).toEqual([{ id: entry.id, payload: {
            method: entry.method, effectiveFrom: '2026-11-01', effectiveTo: null, targets: entry.targets,
            ...(entry.supersedeCurrent && { supersedeCurrent: true }),
        } }]);
        await page.reload();
        const row = page.getByRole('table', { name: 'Allocation Rules', exact: true }).getByRole('row').filter({ hasText: '2026-11-01' });
        await expect(row.getByRole('cell', { name: entry.label, exact: true })).toBeVisible();
    });
}
