import { expect, test } from '@playwright/test';
import { staffDashboardFixture } from '../staff-dashboard-fixture.js';

const configuration = {
    paymentReminderConfigured: false, unusedCapacityConfigured: false,
    missing: [
        { key: 'paymentReminderDays', message: 'Configure the payment reminder period before payment checks can notify staff.' },
        { key: 'unusedCapacityThresholdPercent', message: 'Configure an unused capacity threshold before weekly alerts can run.' },
    ],
};

const catalogAuditEvents = [
    { id: '805', module: 'licenses', action: 'license_pool_created', recordId: '27',
        remarks: 'Created a license pool.', previousValues: null,
        newValues: { subscriptionId: 14, licensePoolId: 27, licenseTypeId: 18, licenseTypeName: 'Fixture Named Seat',
            purchasedQuantity: 12, status: 'active' } },
    { id: '804', module: 'licenses', action: 'license_type_created', recordId: '18',
        remarks: 'Created a license type.', previousValues: null,
        newValues: { code: 'fixture-seat', name: 'Fixture Named Seat', description: null, isExclusive: false, status: 'active' } },
    { id: '803', module: 'product_categories', action: 'product_category_updated', recordId: '16',
        remarks: 'Updated a product category.', previousValues: { categoryName: 'Fixture Category' },
        newValues: { categoryName: 'Fixture Design Tools' } },
];

async function fixture(page, role = 'admin') {
    const slug = role === 'admin' ? 'admin' : 'it-manager';
    const home = '/dashboard/' + slug;
    const user = { id: 71, displayName: 'Notification Fixture User', email: 'notify@example.test', role };
    const state = {
        notifications: [
            { id: '1', type: 'approval_requested', title: 'Approval requested', message: 'Subscription review requires a decision.',
                sourceModule: 'approvals', sourceRecordId: 11, createdAt: '2026-11-27T08:30:00.000Z', readAt: null,
                requestId: '11', navigationPath: home + '/subscriptions/approval-requests' },
            { id: '2', type: 'renewal_due', title: 'Renewal due in 15 days', message: 'Review the saved subscription term.',
                sourceModule: 'renewals', sourceRecordId: 42, createdAt: '2026-11-26T08:30:00.000Z', readAt: '2026-11-26T09:00:00.000Z',
                navigationPath: home + '/subscriptions/renewals' },
        ],
        notificationQueries: [], auditQueries: [], auditExports: [], writes: [],
    };
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice('/api/v1'.length);
        const method = request.method();
        const json = (body, status = 200) => route.fulfill({ status, json: body });
        if (path === '/auth/me') return json({ user, passwordChangeRequired: false });
        if (path === '/dashboards/' + slug) return json({ user, role, capabilities: role === 'admin' ? ['dashboard.admin.view', 'employees.view', 'users.manage', 'roles.manage', 'settings.manage'] : [] });
        if (path === '/dashboards/' + slug + '/overview') return json(staffDashboardFixture());
        if (path === '/auth/csrf') return json({ csrfToken: 'notifications-audit-csrf' });
        if (path === '/notifications' && method === 'GET') {
            const params = Object.fromEntries(url.searchParams);
            state.notificationQueries.push(params);
            let items = state.notifications;
            if (params.status === 'read') items = items.filter(item => item.readAt);
            if (params.status === 'unread') items = items.filter(item => !item.readAt);
            if (params.type) items = items.filter(item => item.type === params.type);
            return json({ items, unreadCount: state.notifications.filter(item => !item.readAt).length,
                availableTypes: ['approval_requested', 'renewal_due'], configuration,
                pagination: { page: 1, pageSize: Number(params.pageSize ?? 15), total: items.length, totalPages: 1 } });
        }
        if (path === '/notifications/mark-all-read' && method === 'POST') {
            expect(request.headers()['x-csrf-token']).toBe('notifications-audit-csrf');
            state.notifications = state.notifications.map(item => ({ ...item, readAt: item.readAt ?? '2026-11-27T10:00:00.000Z' }));
            state.writes.push(path); return json({ updated: 1 });
        }
        const notificationRead = /^\/notifications\/(\d+)\/read$/u.exec(path);
        if (notificationRead && method === 'POST') {
            expect(request.headers()['x-csrf-token']).toBe('notifications-audit-csrf');
            state.notifications = state.notifications.map(item => item.id === notificationRead[1]
                ? { ...item, readAt: '2026-11-27T10:00:00.000Z' } : item);
            state.writes.push(path); return json({ read: true });
        }
        if (path === '/audit-logs' && method === 'GET' && role === 'admin') {
            const params = Object.fromEntries(url.searchParams);
            state.auditQueries.push(params);
            const records = [
                ...catalogAuditEvents.map(event => ({
                    ...event, userId: '71', userName: user.displayName, occurredAt: '2026-11-27T07:30:00.000Z', ipAddress: '127.0.0.1',
                })),
                { id: '802', userId: '71', userName: user.displayName, module: 'organization',
                    action: 'division_buh_assigned', recordId: '53', occurredAt: '2026-11-27T07:20:00.000Z', ipAddress: '127.0.0.1',
                    remarks: 'Initial BUH assignment.', previousValues: { divisionName: 'Fixture Division', buhId: null },
                    newValues: { divisionName: 'Fixture Division', buhId: 17 } },
                { id: '801', userId: '71', userName: user.displayName, module: 'subscriptions',
                    action: 'updated', recordId: '52', occurredAt: '2026-11-27T07:10:00.000Z', ipAddress: '127.0.0.1',
                    remarks: 'Corrected renewal owner', previousValues: { ownerId: 4, status: 'draft' },
                    newValues: { ownerId: 8, status: 'draft' } },
            ];
            const items = records.filter(record => (!params.module || record.module === params.module)
                && (!params.action || record.action === params.action));
            return json({ items,
                filterOptions: { users: [{ id: '71', name: user.displayName }],
                    modules: [...new Set(records.map(record => record.module))].sort(),
                    actions: [...new Set(records.map(record => record.action))].sort() },
                pagination: { page: 1, pageSize: 15, total: items.length, totalPages: 1 } });
        }
        if (path === '/audit-logs/export' && method === 'GET' && role === 'admin') {
            state.auditExports.push(Object.fromEntries(url.searchParams));
            return route.fulfill({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                headers: { 'content-disposition': 'attachment; filename="audit-logs.xlsx"' }, body: Buffer.from('fixture workbook') });
        }
        throw new Error('Unexpected notifications/audit fixture request: ' + method + ' ' + path);
    });
    return { home, state };
}

test('Admin notification bell and inbox use scoped API data, filters, safe links, and read actions', async ({ page }) => {
    const { home, state } = await fixture(page);
    await page.goto(home);
    await page.getByRole('button', { name: 'Notifications, 1 unread notification' }).click();
    await expect(page.getByRole('region', { name: 'Recent notifications' }).getByText('Approval requested', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Recent notifications' }).getByRole('link', { name: 'Open', exact: true }).first())
        .toHaveAttribute('href', home + '/subscriptions/approval-requests?requestId=11');
    await page.getByRole('link', { name: 'View all notifications' }).click();
    await expect(page.getByRole('heading', { name: 'Notification inbox' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Approval requested' }).getByRole('link', { name: 'Open' }))
        .toHaveAttribute('href', home + '/subscriptions/approval-requests?requestId=11');
    await expect(page.getByText('Notification policy configuration required')).toBeVisible();
    await page.getByLabel('Notification type').selectOption('renewal_due');
    await expect(page.getByRole('cell', { name: /Renewal due in 15 days/u })).toBeVisible();
    expect(state.notificationQueries.at(-1)).toMatchObject({ type: 'renewal_due', status: 'all' });
    await page.getByLabel('Notification type').selectOption('');
    await page.getByRole('button', { name: 'Mark read', exact: true }).click();
    await expect(page.getByText('0 unread', { exact: true })).toBeVisible();
    expect(state.writes).toContain('/notifications/1/read');
});

test('Admin Audit Log supports server filters, detail comparison, and filtered Excel export', async ({ page }) => {
    const { home, state } = await fixture(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(home);
    const navigation = page.getByRole('navigation', { name: 'Admin navigation' });
    await expect(navigation.getByRole('button', { name: 'Organization Master' })).toHaveAttribute('aria-expanded', 'true');
    await expect(navigation.getByRole('link', { name: 'BUH Master' })).toBeVisible();
    await expect(navigation.getByRole('button', { name: 'Administration' })).toHaveAttribute('aria-expanded', 'true');
    await expect(navigation.getByRole('link', { name: 'Application Settings' })).toBeVisible();
    const auditLink = navigation.getByRole('link', { name: 'Audit Logs', exact: true });
    await auditLink.scrollIntoViewIfNeeded();
    await expect(auditLink).toBeInViewport();
    await auditLink.click();
    await expect(page.getByRole('heading', { name: 'Centralized audit log' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Corrected renewal owner' })).toBeVisible();
    await page.getByLabel('Module', { exact: true }).selectOption('subscriptions');
    await expect.poll(() => state.auditQueries.at(-1)).toMatchObject({ module: 'subscriptions', sort: 'occurredAt', direction: 'desc' });
    await page.getByRole('button', { name: 'View audit event 801' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('ownerId', { exact: true })).toBeVisible();
    await expect(dialog.getByText('4', { exact: true })).toBeVisible();
    await expect(dialog.getByText('8', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Excel' }).click();
    await expect((await download).suggestedFilename()).toBe('audit-logs.xlsx');
    expect(state.auditExports).toEqual([{ module: 'subscriptions', sort: 'occurredAt', direction: 'desc' }]);
});

test('Admin Audit Log filters organization events and shows the Division ownership change', async ({ page }) => {
    const { home, state } = await fixture(page);
    await page.goto(home + '/administration/audit-log');
    await page.getByLabel('Module', { exact: true }).selectOption('organization');
    await expect.poll(() => state.auditQueries.at(-1)).toMatchObject({ module: 'organization' });
    await expect(page.getByRole('button', { name: 'View audit event 801' })).toHaveCount(0);
    await expect(page.getByRole('cell', { name: 'division_buh_assigned', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View audit event 802' }).click();

    const dialog = page.getByRole('dialog', { name: 'organization: division_buh_assigned' });
    await expect(dialog.getByText('Notification Fixture User', { exact: true })).toBeVisible();
    await expect(dialog.getByText('53', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Initial BUH assignment.', { exact: true })).toBeVisible();
    const ownership = dialog.locator('.audit-comparison__row').filter({ hasText: 'buhId' });
    await expect(ownership.locator('pre')).toHaveText([String.fromCodePoint(0x2014), '17']);
});

const comparisons = {
    license_pool_created: { subscriptionId: ['—', '14'], licenseTypeName: ['—', 'Fixture Named Seat'],
        purchasedQuantity: ['—', '12'], status: ['—', 'active'] },
    license_type_created: { name: ['—', 'Fixture Named Seat'], isExclusive: ['—', 'No'] },
    product_category_updated: { categoryName: ['Fixture Category', 'Fixture Design Tools'] },
};

for (const event of catalogAuditEvents) {
    test('Admin Audit Log filters and displays ' + event.action, async ({ page }) => {
        const { home, state } = await fixture(page);
        await page.goto(home + '/administration/audit-log');
        await page.getByLabel('Module', { exact: true }).selectOption(event.module);
        await page.getByLabel('Action', { exact: true }).selectOption(event.action);
        await expect.poll(() => state.auditQueries.at(-1)).toMatchObject({ module: event.module, action: event.action });

        const detailButtons = page.getByRole('button', { name: /View audit event/u });
        await expect(detailButtons).toHaveCount(1);
        await page.getByRole('button', { name: 'View audit event ' + event.id }).click();

        const dialog = page.getByRole('dialog', { name: event.module + ': ' + event.action });
        await expect(dialog.getByText('Notification Fixture User', { exact: true })).toBeVisible();
        await expect(dialog.locator('.audit-dialog__metadata').getByText(event.recordId, { exact: true })).toBeVisible();
        for (const [field, values] of Object.entries(comparisons[event.action])) {
            const row = dialog.locator('.audit-comparison__row').filter({ has: page.getByText(field, { exact: true }) });
            await expect(row.locator('pre')).toHaveText(values);
        }
    });
}

test('IT Manager receives the shared inbox without Administration or policy links', async ({ page }) => {
    const { home } = await fixture(page, 'it_manager');
    await page.goto(home + '/notifications');
    await expect(page.getByRole('heading', { name: 'Notification inbox' })).toBeVisible();
    await expect(page.getByText('Notification policy configuration required')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Audit Logs', exact: true })).toHaveCount(0);
});
