import { staffDashboardGrants } from '../staff-dashboard-fixture.js';
import { expect, test } from '@playwright/test';

const methods = ['dedicated', 'seat_based', 'equal', 'license_based', 'percentage', 'manual'];
const notice = 'DEMO \u2014 Not Actual Company Expenditure';
const department = { id: 11, departmentName: 'Fixture Engineering', divisionId: 21, divisionName: 'Fixture Technology',
    buhId: 31, buhName: 'Fixture Business Services', allocatedSeats: 18 };
const presets = [
    [48, 'Microsoft 365', '12000.00', 30, 18, 12],
    [41, 'Slack', '6000.00', 20, 12, 8],
    [49, 'Cursor', '12000.00', 12, 7, 5],
    [40, 'Claude Code', '10000.00', 10, 6, 4],
    [44, 'DocuSign', '7500.00', 15, 8, 7],
    [46, 'Keka', '5000.00', 25, 15, 10],
].map(([id, productName, defaultMonthlyCost, purchasedSeats, allocatedSeats, availableSeats]) => ({
    id, subscriptionName: productName + ' fixture', productName, defaultMonthlyCost, purchasedSeats, allocatedSeats, availableSeats,
    defaultRule: { method: 'seat_based', targets: [] }, currency: 'INR', asOf: '2026-11-27',
    pendingSeats: 0, unattributedSeats: 0, owningDepartmentId: null, departments: [department],
}));

function fixtureResult(preset, draft) {
    const { id, asOf, purchasedSeats, allocatedSeats, availableSeats, currency } = preset;
    const method = draft.method ?? 'seat_based';
    const allocated = {
        departmentId: 11, departmentName: department.departmentName, divisionId: 21, divisionName: department.divisionName,
        buhId: 31, buhName: department.buhName, method, bucket: 'allocated', currency, amount: '7200.00',
        costCenterId: 71, costCenterName: 'Fixture Cloud Services', costCenterCode: 'FIXTURE-CC-01',
        seatCount: method === 'seat_based' ? allocatedSeats : null, allocationPercentage: '60.0000',
    };
    return { subscriptionId: id, month: draft.month, asOf, mode: 'demo_snapshot', method, notice,
        metrics: { monthlyCostPerSeat: method === 'seat_based' ? '400.00' : null, annualizedRecurringCost: '144000.00' },
        seats: { purchased: purchasedSeats, allocated: allocatedSeats, pending: 0, available: availableSeats, unattributed: 0 },
        seatSnapshot: {
            asOf, poolCount: 1, purchased: purchasedSeats, allocated: allocatedSeats, pending: 0,
            occupied: allocatedSeats, available: availableSeats, unattributed: 0, unverified: 0,
            utilizationPercentage: 100 * allocatedSeats / purchasedSeats,
            pools: [{ poolId: 601, licenseType: 'Fixture Demo Named Seat', purchased: purchasedSeats, assigned: allocatedSeats,
                pending: 0, occupied: allocatedSeats, available: availableSeats,
                utilizationPercentage: 100 * allocatedSeats / purchasedSeats,
                financial: { currency, pricedQuantity: purchasedSeats, monthlyEquivalent: draft.monthlyCost ?? preset.defaultMonthlyCost,
                    monthlyCostPerSeat: method === 'seat_based' ? '400.00' : null } }],
        },
        totals: [{ currency, recognizedAmount: draft.monthlyCost ?? preset.defaultMonthlyCost, allocatedAmount: '7200.00',
            unusedAmount: '4800.00', pendingAmount: '0.00', unattributedAmount: '0.00', reconciled: true }],
        lines: [allocated, { method, bucket: 'unused', currency, amount: '4800.00', seatCount: availableSeats,
            allocationPercentage: '40.0000' }],
        rollups: {
            departments: [{ id: department.id, name: department.departmentName, currency, amount: '7200.00' }],
            divisions: [{ id: department.divisionId, name: department.divisionName, currency, amount: '7200.00' }],
            buhs: [{ id: department.buhId, name: department.buhName, currency, amount: '7200.00' }],
        },
        issues: [], postingStatus: 'demo_only', posted: false,
    };
}

async function demoFixture(page, { role = 'admin', enabled = true } = {}) {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const user = { id: 'demo-fixture', email: 'demo-fixture@example.test', displayName: 'Fixture Operator', role };
    const state = { requests: [], draftRequests: [], demoCatalog: 0, ledger: [], unexpected: [] };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        state.requests.push({ method, path });
        if (path === '/auth/me') return route.fulfill({ json: { user, passwordChangeRequired: false } });
        if (path === '/dashboards/' + slug) return route.fulfill({ json: { user, role, capabilities: staffDashboardGrants[user.role] } });
        if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'demo-csrf' } });
        if (path === '/notifications') return route.fulfill({ json: { items: [], unreadCount: 0, availableTypes: [],
            configuration: { paymentReminderConfigured: false, unusedCapacityConfigured: false, missing: [] },
            pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1 } } });
        if (path === '/cost-allocation/catalog') return route.fulfill({ json: {
            subscriptions: presets.map(preset => ({ id: preset.id, subscriptionName: preset.subscriptionName,
                isDemo: true, status: 'active', pricingModel: 'per_seat' })),
            departments: [department], actions: { configure: role === 'admin', ...(enabled && { demoPreview: true }) },
        } });
        if (path === '/cost-allocation/demo/catalog') {
            state.demoCatalog++;
            return route.fulfill({ json: { subscriptions: presets, methods, notice } });
        }
        const match = /^\/cost-allocation\/subscriptions\/(\d+)\/(demo-preview|ledger)$/.exec(path);
        if (match) {
            const preset = presets.find(item => item.id === Number(match[1]));
            expect(preset).toBeDefined();
            if (match[2] === 'ledger') {
                expect(method).toBe('GET');
                state.ledger.push({ id: preset.id, month: url.searchParams.get('month') });
                return route.fulfill({ json: { subscriptionId: preset.id, month: url.searchParams.get('month'),
                    status: 'unposted', items: [] } });
            }
            expect(method).toBe('POST');
            expect(request.headers()['x-csrf-token']).toBe('demo-csrf');
            const draft = request.postDataJSON();
            expect(draft.month).toMatch(/^\d{4}-\d{2}$/u);
            state.draftRequests.push({ id: preset.id, draft });
            if (draft.method === 'percentage' && draft.targets[0].percentage === '55.00') {
                return route.fulfill({ status: 400, json: { error: { code: 'INVALID_COST_ALLOCATION',
                    message: 'Department percentages must add up to exactly 100%.' } } });
            }
            return route.fulfill({ json: fixtureResult(preset, draft) });
        }
        state.unexpected.push({ method, path });
        return route.fulfill({ status: 500, json: { error: { code: 'UNEXPECTED_FIXTURE_REQUEST' } } });
    });
    await page.goto('/dashboard/' + slug + '/subscriptions/cost-allocation');
    return state;
}

const control = page => page.getByRole('button', { name: 'Demo Preview', exact: true });
const simulated = page => page.getByRole('region', { name: 'Simulated allocation preview' });

async function verifySimulatedMethod(page, method) {
    const result = simulated(page);
    const summary = result.getByText('Allocation breakdown', { exact: true });
    const lines = result.getByRole('table', { name: 'Allocation breakdown' });
    if (await summary.evaluate(element => !element.parentElement.open)) await summary.click();
    await expect(lines.getByRole('row').filter({ hasText: 'Fixture Engineering' })).toContainText(method);
}

test('renders the six development presets and keeps Microsoft 365 simulation separate from the ledger', async ({ page }) => {
    await page.setViewportSize({ width: 430, height: 850 });
    await page.emulateMedia({ colorScheme: 'light' });
    const state = await demoFixture(page);
    await expect(page.getByRole('combobox', { name: 'Subscription', exact: true })).toBeVisible();
    expect(state.demoCatalog).toBe(0);
    await control(page).click();
    await expect(page.getByText(notice, { exact: true })).toBeVisible();
    const selector = page.getByRole('combobox', { name: 'Demo subscription', exact: true });
    await selector.click();
    await expect(page.getByRole('listbox').getByRole('option')).toHaveText([
        'Microsoft 365 (#48)', 'Slack (#41)', 'Cursor (#49)', 'Claude Code (#40)', 'DocuSign (#44)', 'Keka (#46)',
    ]);
    await page.getByRole('option', { name: 'Microsoft 365 (#48)', exact: true }).click();
    await page.getByRole('button', { name: /^Preview Calculation$/i }).click();
    const result = simulated(page);
    const totals = result.getByRole('region', { name: 'INR totals' });
    for (const [label, value] of [
        ['Simulated Monthly Cost', 'INR 12,000.00'], ['Allocated Cost', 'INR 7,200.00'], ['Unused License Cost', 'INR 4,800.00'],
        ['Pending Reservation Cost', 'INR 0.00'], ['Unattributed Cost', 'INR 0.00'], ['Reconciliation Status', 'Reconciled'],
    ]) await expect(totals.getByText(label, { exact: true }).locator('xpath=ancestor-or-self::dt/following-sibling::dd')).toHaveText(value);
    for (const [label, value] of [
        ['Purchased Seats', '30'], ['Assigned Seats', '18'],
        ['Pending Reservations', '0'], ['Occupied Seats', '18'], ['Available Seats', '12'],
    ]) await expect(result.getByText(label, { exact: true }).locator('xpath=ancestor-or-self::dt/following-sibling::dd')).toHaveText(value);
    await result.getByText('Allocation breakdown', { exact: true }).click();
    for (const [label, value] of [
        ['Monthly cost per purchased seat', 'INR 400.00'], ['Annualized recurring cost', 'INR 1,44,000.00'],
    ]) await expect(result.getByText(label, { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(value);
    const pools = result.getByRole('table', { name: 'License Pool Breakdown' });
    await expect(pools.getByRole('row', { name: /Fixture Demo Named Seat/ })).toContainText('INR 12,000.00');
    await expect(pools.getByRole('row', { name: /^Total\b/ }).getByRole('cell', { name: '12', exact: true })).toBeVisible();
    const lines = result.getByRole('table', { name: 'Allocation breakdown' });
    await expect(lines.getByRole('row').filter({ hasText: 'Fixture Engineering' }).getByRole('cell')).toHaveText([
        'Fixture Business Services', 'Fixture Technology', 'Fixture Engineering', 'Fixture Cloud Services / FIXTURE-CC-01',
        '18', '60.0000%', 'Shared per-seat', 'Allocated', '7,200.00', 'INR',
    ]);
    await expect(lines.getByRole('row').filter({ hasText: 'Unallocated' })).not.toContainText('FIXTURE-CC-01');
    for (const label of ['Department', 'Division', 'BUH']) {
        const chart = result.getByRole('region', { name: label + ' Expenditure' });
        await expect(chart.getByText('INR 7,200.00', { exact: true })).toBeVisible();
    }
    const ledger = page.getByRole('region', { name: 'Official Ledger' });
    await expect(ledger.getByText('Unposted')).toBeVisible();
    await expect(ledger.getByText(/Accounting approval pending/i)).toBeVisible();
    await expect(ledger.getByText(/No ledger entries have been posted for 2026-11/i)).toBeVisible();
    await expect(ledger.getByText('INR 7,200.00')).toHaveCount(0);
    expect(state.draftRequests).toEqual([{ id: 48, draft: { month: '2026-11' } }]);
    expect(state.ledger).toEqual([{ id: 48, month: '2026-11' }]);
    expect(state.requests.filter(request => request.method === 'POST')).toEqual([
        { method: 'POST', path: '/cost-allocation/subscriptions/48/demo-preview' },
    ]);
    expect(state.unexpected).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Dark mode' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(totals.getByText('INR 7,200.00', { exact: true })).toBeVisible();
    await expect(page.getByText(notice, { exact: true })).toBeVisible();
    await selector.fill('slack');
    await page.getByRole('option', { name: 'Slack (#41)', exact: true }).click();
    await expect(result).toHaveCount(0);
    await page.getByRole('button', { name: 'Recorded Data', exact: true }).click();
    await control(page).click();
    await expect(selector).toHaveValue('Slack (#41)');
    await expect(result).toHaveCount(0);
});

test('admin uses the existing rule dialog for temporary overrides and sees backend validation', async ({ page }) => {
    const state = await demoFixture(page);
    await control(page).click();
    const open = page.getByRole('button', { name: 'Configure demo rule' });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Configure demo rule' });
    const method = dialog.getByRole('combobox', { name: 'Allocation method' });
    await expect(method.getByRole('option')).toHaveText(['Select a method', 'Dedicated subscription', 'Shared per-seat',
        'Fixed shared equal', 'Fixed shared license-based', 'Fixed shared percentage', 'Fixed shared manual']);
    await method.selectOption('percentage');
    await dialog.getByRole('combobox', { name: 'Department 1', exact: true }).selectOption('11');
    const share = dialog.getByLabel('Percentage for department 1');
    await share.fill('55.00');
    await dialog.getByRole('button', { name: 'Apply and preview' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Department percentages must add up to exactly 100%.');
    await share.fill('100.00');
    await dialog.getByRole('button', { name: 'Apply and preview' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
    await verifySimulatedMethod(page, 'Fixed shared percentage');
    expect(state.draftRequests.at(-1)).toEqual({ id: 48, draft: {
        month: '2026-11', method: 'percentage', monthlyCost: '12000.00', targets: [{ departmentId: 11, percentage: '100.00' }],
    } });
    await page.getByRole('button', { name: 'Restore preset' }).click();
    await expect(simulated(page)).toHaveCount(0);
    await open.click();
    await method.selectOption('dedicated');
    await dialog.getByRole('combobox', { name: 'Demo owning department' }).selectOption('11');
    await dialog.getByRole('button', { name: 'Apply and preview' }).click();
    await verifySimulatedMethod(page, 'Dedicated subscription');
    expect(state.draftRequests.at(-1)).toEqual({ id: 48, draft: {
        month: '2026-11', method: 'dedicated', monthlyCost: '12000.00', targets: [], dedicatedDepartmentId: 11,
    } });
    for (const [mode, display] of [['equal', 'Fixed shared equal'], ['license_based', 'Fixed shared license-based'], ['manual', 'Fixed shared manual']]) {
        await open.click();
        await method.selectOption(mode);
        await dialog.getByRole('combobox', { name: 'Department 1', exact: true }).selectOption('11');
        const target = { departmentId: 11 };
        if (mode === 'manual') {
            target.amount = '12000.00';
            await dialog.getByLabel('Manual amount for department 1').fill(target.amount);
        }
        await dialog.getByRole('button', { name: 'Apply and preview' }).click();
        await expect(dialog).toHaveCount(0);
        await verifySimulatedMethod(page, display);
        expect(state.draftRequests.at(-1)).toEqual({ id: 48, draft: {
            month: '2026-11', method: mode, monthlyCost: '12000.00', targets: [target],
        } });
    }
    expect(state.unexpected).toEqual([]);
});

test('Manager previews server defaults and cannot edit temporary rules', async ({ page }) => {
    if (process.env.COST_ALLOCATION_CAPTURE === '1') {
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.setViewportSize({ width: 1920, height: 1080 });
        test.info().annotations.push({ type: 'data source', description: 'Isolated browser fixture; API responses are intercepted' });
    }
    const state = await demoFixture(page, { role: 'it_manager' });
    await control(page).click();
    await page.getByRole('button', { name: /^Preview Calculation$/i }).click();
    await expect(simulated(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Configure demo rule' })).toHaveCount(0);
    if (process.env.COST_ALLOCATION_CAPTURE === '1') {
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
        await expect(simulated(page).getByRole('table', { name: 'License Pool Breakdown' })).toBeVisible();
        await expect(page.getByRole('region', { name: 'Official Ledger' }).getByText(/Accounting approval pending/i)).toBeVisible();
        await page.mouse.move(0, 0);
        await page.screenshot({ path: test.info().outputPath('demo-preview.png'), fullPage: true, animations: 'disabled' });
    }
    await expect(page.getByRole('button', { name: /Post allocation|Close month/ })).toHaveCount(0);
    expect(state.draftRequests).toEqual([{ id: 48, draft: { month: '2026-11' } }]);
    expect(state.unexpected).toEqual([]);
});

test('Demo Preview sends the selected month while keeping the source snapshot date', async ({ page }) => {
    const state = await demoFixture(page);
    await control(page).click();
    const month = page.getByLabel('Allocation month');
    await expect(month).toHaveValue('2026-11');
    await month.fill('2026-10');
    await page.getByRole('button', { name: /^Preview Calculation$/i }).click();
    await expect(simulated(page).getByRole('table', { name: 'License Pool Breakdown' })).toBeVisible();
    await expect(simulated(page).getByText(/2026-11-27/).first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Official Ledger' }).getByText(/2026-10/)).toBeVisible();
    expect(state.draftRequests).toEqual([{ id: 48, draft: { month: '2026-10' } }]);
    expect(state.ledger).toContainEqual({ id: 48, month: '2026-10' });
    expect(state.unexpected).toEqual([]);
});

test('Demo Preview is absent when the server has not enabled it', async ({ page }) => {
    const state = await demoFixture(page, { enabled: false });
    await expect(page.getByRole('combobox', { name: 'Subscription', exact: true })).toBeVisible();
    await expect(control(page)).toHaveCount(0);
    expect(state.demoCatalog).toBe(0);
    expect(state.draftRequests).toEqual([]);
});
