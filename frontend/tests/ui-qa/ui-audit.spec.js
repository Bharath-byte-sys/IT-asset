import { expect, test } from '@playwright/test';
import { adminHome, adminNavigation, adminPages } from "../../src/modules/admin/admin-navigation.js";
import { organizationPages } from "../../src/modules/admin/organization/organizationPages.js";
import { recordPages } from "../../src/modules/admin/records/recordPages.js";
import { displayName, sampleEmail, samplePassword, useSyntheticApi } from "./audit-fixtures.js";
const captureWidths = [1440, 320];
const screenshotDir = 'playwright-report/ui-audit/screenshots';
async function checkLayout(page, heading) {
    await expect(page.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByRole('main')).toHaveCount(1);
    const geometry = await page.evaluate(() => {
        const outside = [...document.querySelectorAll('main button, main input, main select')].filter(element => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && (rect.left < -1 || rect.right > innerWidth + 1)
                && !element.closest('table');
        }).map(element => element.textContent?.trim() || element.getAttribute('aria-label') || element.id);
        const unlabelled = [...document.querySelectorAll('main input:not([type=hidden]), main select')]
            .filter(element => element.getClientRects().length && !element.labels?.length && !element.getAttribute('aria-label')
            && !element.getAttribute('aria-labelledby')).map(element => element.id);
        return { width: innerWidth, documentWidth: document.documentElement.scrollWidth, outside, unlabelled };
    });
    expect(geometry.documentWidth, 'Page width at ' + page.url()).toBeLessThanOrEqual(geometry.width);
    expect(geometry.outside, 'Controls outside the viewport').toEqual([]);
    expect(geometry.unlabelled, 'Inputs without an accessible label').toEqual([]);
}
async function capture(page, key) {
    const width = page.viewportSize().width;
    if (!captureWidths.includes(width))
        return;
    await page.screenshot({ path: screenshotDir + '/' + key + '-' + width + '.png', fullPage: true, animations: 'disabled' });
}
async function openSidebar(page) {
    const toggle = page.getByRole('button', { name: 'Open navigation' });
    if (await toggle.isVisible())
        await toggle.click();
    return page.getByRole('navigation', { name: 'Admin navigation' });
}
async function inspectRecord(page, key, exercise) {
    const record = recordPages[key];
    const connected = ['subscriptions', 'vendors', 'products', 'product-categories', 'cost-centers'].includes(key);
    const table = page.getByRole('table', { name: record.heading });
    await expect(table.getByRole('columnheader')).toHaveText([...record.columns]);
    await expect(table.locator('tbody tr')).toHaveCount(0);
    if (key === 'product-categories') {
        for (const label of ['Total Categories', 'Active Categories', 'Inactive Categories']) {
            const metric = page.locator('.product-category-summary > div').filter({ has: page.getByText(label, { exact: true }) });
            await expect(metric.locator('dd')).toHaveText('0');
        }
    }
    await expect(page.getByText(connected ? 'No ' + record.subject + ' found.' : 'No data connected yet', { exact: true })).toBeVisible();
    if (!exercise)
        return;
    const search = page.getByRole('searchbox', { name: 'Search ' + record.subject });
    await search.fill('synthetic search query');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText(connected ? 'No records match your search or filters.' : 'synthetic search query', { exact: true })).toBeVisible();
    const filter = page.getByRole('button', { name: 'Filter', exact: true });
    await filter.click();
    const select = page.getByRole('combobox', { name: record.filter.label });
    await select.selectOption({ label: record.filter.options[0] });
    await select.press('Escape');
    await expect(filter).toBeFocused();
    await expect(select).toBeHidden();
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    for (const action of [record.primaryAction, record.previewAction]) {
        if (!action)
            continue;
        const trigger = page.getByRole('button', { name: action, exact: true });
        await trigger.click();
        const dialog = page.getByRole('dialog', { name: action });
        const saveLabel = { subscriptions: 'Save Draft', vendors: 'Save Vendor', products: 'Save Product',
            'product-categories': 'Save Category', 'cost-centers': 'Save Cost Center' }[key];
        if (saveLabel) {
            await expect(dialog.getByRole('button', { name: saveLabel, exact: true })).toBeVisible();
            if (key === 'products') {
                await expect(dialog.getByText('No matching choices.', { exact: true })).toBeVisible();
                await expect(dialog.getByRole('alert')).toHaveCount(0);
            }
        } else {
            await expect(dialog.getByText('Coming soon', { exact: true })).toBeVisible();
        }
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
    }
    for (const action of connected ? [] : (record.recordActions ?? [])) {
        await expect(page.getByRole('button', { name: action, exact: true })).toBeDisabled();
    }
}
async function signIn(page, password = samplePassword) {
    await page.getByLabel('Official Email').fill(sampleEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Login', exact: true }).click();
}
test('every admin destination, sidebar, and admin UI controls', async ({ page }) => {
    const width = page.viewportSize().width;
    const exercise = captureWidths.includes(width);
    const fixture = await useSyntheticApi(page);
    fixture.state.role = 'admin';
    await page.goto(adminHome);
    await expect(page.getByRole('heading', { name: 'IT Admin Dashboard', level: 1 })).toBeVisible();
    expect(adminPages.map(({ key }) => key)).toEqual([
        'overview', 'buh', 'divisions', 'departments', 'cost-centers', 'employees', 'users', 'roles', 'settings', 'audit-log',
        'notifications', 'subscriptions', 'cost-allocation', 'domains', 'approval-requests', 'renewals',
        'allocations', 'license-pools', 'exit-queue', 'vendors', 'products', 'product-categories', 'reports',
    ]);
    if (exercise) {
        const drawerTrigger = page.getByRole('button', { name: 'Open navigation' });
        if (await drawerTrigger.isVisible()) {
            await drawerTrigger.click();
            await expect(page.getByRole('dialog', { name: 'Admin sidebar' })).toBeVisible();
            await capture(page, 'admin-mobile-drawer');
            await page.keyboard.press('Escape');
            await expect(drawerTrigger).toBeFocused();
        }
        else {
            await page.getByRole('button', { name: 'Collapse sidebar' }).click();
            await expect(page.getByRole('link', { name: 'Dashboard Overview' })).toBeVisible();
            await page.getByRole('button', { name: 'Expand sidebar' }).click();
        }
    }
    for (const group of adminNavigation) {
        for (const item of group.pages) {
            await test.step(item.label, async () => {
                const nav = await openSidebar(page);
                if (group.pages.length > 1) {
                    const toggle = nav.getByRole('button', { name: group.label, exact: true });
                    if (await toggle.getAttribute('aria-expanded') === 'false')
                        await toggle.click();
                }
                const link = nav.getByRole('link', { name: item.label, exact: true });
                await link.click();
                await expect(page).toHaveURL('http://127.0.0.1:5176' + adminHome + (item.segment ? '/' + item.segment : ''));
                await checkLayout(page, item.key === 'overview' ? 'IT Admin Dashboard' : item.label);
                const currentNav = await openSidebar(page);
                const activeLink = currentNav.getByRole('link', { name: item.label, exact: true });
                await expect(activeLink).toHaveAttribute('aria-current', 'page');
                if (item.key === 'domains') {
                    await expect(activeLink.locator('svg.lucide-globe')).toHaveAttribute('aria-hidden', 'true');
                }
                const closeDrawer = page.getByRole('button', { name: 'Close navigation' });
                if (await closeDrawer.isVisible())
                    await closeDrawer.click();
                await capture(page, 'admin-' + item.key);
                if (item.key !== 'audit-log' && item.key in recordPages)
                    await inspectRecord(page, item.key, exercise);
                if (item.key === 'domains') {
                    await expect(page.getByRole('table', { name: 'Domain directory', exact: true })).toBeVisible();
                    await expect(page.getByText('Total Domains', { exact: true })).toBeVisible();
                    await expect(page.getByRole('button', { name: 'Add Domain', exact: true })).toBeEnabled();
                }
                if (item.key === 'allocations') {
                    await expect(page.getByRole('table', { name: 'License allocation register' }).getByRole('columnheader')).toHaveCount(16);
                    await expect(page.getByText('No license allocations found.', { exact: true })).toBeVisible();
                    await expect(page.getByRole('button', { name: 'Allocate License', exact: true })).toHaveCount(0);
                }
                if (item.key === 'license-pools') {
                    const table = page.getByRole('table', { name: 'License pool register' });
                    await expect(table.getByRole('columnheader', { name: 'Pool ID', exact: true })).toBeVisible();
                    await expect(table.getByText('No license pools found.', { exact: true })).toBeVisible();
                    await expect(page.getByRole('button', { name: 'Add License Pool', exact: true })).toHaveCount(0);
                }
                if (item.key === 'exit-queue') {
                    await expect(page.getByRole('table', { name: 'License exit queue' }).getByRole('columnheader')).toHaveCount(9);
                    await expect(page.getByText('No licenses await reclamation.', { exact: true })).toBeVisible();
                }
                if (item.key === 'employees') {
                    const table = page.getByRole('table', { name: 'Employee directory' });
                    await expect(table.getByRole('columnheader')).toHaveText(['Employee ID', 'Employee Name', 'Official Email',
                        'BUH', 'Division', 'Department', 'Designation', 'Reporting Manager', 'Employment Status', 'Actions']);
                    await expect(page.getByText('No employees found.', { exact: true })).toBeVisible();
                } else if (item.key in organizationPages) {
                    const directory = organizationPages[item.key];
                    const table = page.getByRole('table', { name: directory.heading });
                    await expect(table.getByRole('columnheader')).toHaveText(directory.columns);
                    if (item.key === 'buh') {
                        await expect(table.getByRole('columnheader')).toHaveCount(5);
                        await expect(table.getByRole('columnheader', { name: 'BUH Code', exact: true })).toHaveCount(0);
                        await expect(table.locator('tbody tr')).toHaveCount(0);
                    }
                    await expect(page.getByText(directory.empty, { exact: true })).toBeVisible();
                }
                if (item.key === 'approval-requests') {
                    await expect(page.getByText('No approval requests found.', { exact: true })).toBeVisible();
                    await expect(page.getByRole('button', { name: /^(approve|reject)$/i })).toHaveCount(0);
                }
                const emptyMessages = {
                    notifications: 'No notifications match the selected filters.',
                    'cost-allocation': 'No subscriptions are available for cost allocation.',
                    renewals: 'No renewals match the selected filters.',
                    users: 'No user accounts found.',
                    'audit-log': 'No centralized audit events have been recorded.',
                };
                if (emptyMessages[item.key]) await expect(page.getByText(emptyMessages[item.key], { exact: true })).toBeVisible();
                if (item.key === 'audit-log')
                    await expect(page.getByRole('button', { name: 'Export Excel', exact: true })).toBeEnabled();
                if (item.key === 'overview') {
                    for (const panel of ['Monthly subscription expenditure', 'BUH-wise expenditure',
                        'Division-wise expenditure', 'Department-wise expenditure', 'Vendor-wise expenditure',
                        'Subscription category-wise expenditure', 'License utilization percentage', 'Upcoming renewal schedule']) {
                        await expect(page.getByRole('heading', { name: panel, exact: true })).toBeVisible();
                    }
                    for (const label of ['Total Active Vendors', 'Total Active Subscriptions', 'Total Purchased Seats',
                        'Total Allocated Seats', 'Total Available Seats', 'Total Monthly Recurring Cost', 'Total Annualized Cost',
                        'Renewals Due in 30 Days', 'Expired Subscriptions', 'Unallocated License Percentage']) {
                        await expect(page.locator('main').getByText(label, { exact: true }).first()).toBeVisible();
                    }
                }
                if (item.key === 'reports' && exercise) {
                    const type = page.getByRole('combobox', { name: 'Report type' });
                    await expect(type.getByRole('option')).toHaveCount(2);
                    await type.selectOption('department-expenditure');
                    await expect(page.getByRole('columnheader', { name: 'Approved expenditure' })).toBeVisible();
                    await page.getByLabel('From date', { exact: true }).fill('2026-11-20');
                    await page.getByLabel('Through date', { exact: true }).fill('2026-11-19');
                    await expect(page.getByRole('alert')).toContainText(/date/i);
                    await page.getByLabel('Through date', { exact: true }).fill('2026-11-21');
                    await expect(page.getByRole('alert')).toHaveCount(0);
                    await page.getByRole('button', { name: 'Apply filters' }).click();
                    await expect(page.getByRole('button', { name: 'Export Excel', exact: true })).toBeEnabled();
                    await expect(page.getByRole('button', { name: 'Export PDF', exact: true })).toBeEnabled();
                }
                if (item.key === 'roles') {
                    const table = page.getByRole('table', { name: 'Permission matrix' });
                    await expect(table.getByRole('columnheader')).toHaveText(['Permission', 'IT Admin', 'IT Manager', 'Business User']);
                    await expect(table.getByRole('row', { name: /Open Admin dashboard/ }).getByRole('cell'))
                        .toHaveText(['Required', 'Not granted', 'Not granted']);
                    await expect(table.getByRole('row', { name: /View licenses/ }).getByRole('cell'))
                        .toHaveText(['Not granted', 'Granted', 'Not granted']);
                }
                if (item.key === 'settings') {
                    await expect(page.getByRole('heading', { name: 'Notification policy and schedules' })).toBeVisible();
                    await expect(page.getByRole('button', { name: 'Save notification policy' })).toBeVisible();
                    await expect(page.getByText('Additional settings', { exact: true })).toBeVisible();
                }
                await page.reload();
                await expect(page).toHaveURL(adminHome + (item.segment ? '/' + item.segment : ''));
                await checkLayout(page, item.key === 'overview' ? 'IT Admin Dashboard' : item.label);
            });
        }
    }
    const profile = page.getByLabel('Account menu');
    await profile.click();
    await expect(page.getByText(sampleEmail, { exact: true })).toBeVisible();
    await capture(page, 'admin-profile');
    await page.keyboard.press('Escape');
    await expect(profile).toBeFocused();
    await profile.click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(fixture.calls).toContain('POST /auth/logout');
    expect(fixture.calls.filter(call => call.startsWith('POST'))).toEqual(['POST /auth/logout']);
    fixture.verify();
});
test('sign-in, recovery, password change, and all assigned role routes', async ({ page }) => {
    const fixture = await useSyntheticApi(page);
    await page.goto('/login');
    await checkLayout(page, 'Welcome back');
    await capture(page, 'login');
    await expect(page.locator('.mascot-image')).toBeVisible();
    await expect.poll(() => page.locator('.mascot-image').evaluate((node) => node.complete && node.naturalWidth > 0)).toBe(true);
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(page.getByLabel('Official Email')).toBeFocused();
    const forgot = page.getByRole('button', { name: 'Forgot password?' });
    await forgot.click();
    const recovery = page.getByRole('dialog');
    await expect(recovery.getByLabel('Official Email')).toBeFocused();
    await capture(page, 'password-recovery');
    await recovery.getByLabel('Official Email').fill(sampleEmail);
    await recovery.getByRole('button', { name: /reset|instructions/i }).filter({ hasText: /reset|instructions/i }).click();
    await expect(recovery.getByText(/contact the local operator/i)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(forgot).toBeFocused();
    await signIn(page, 'invalid audit password');
    await expect(page.getByText('Invalid email or password.', { exact: true })).toBeVisible();
    fixture.state.changeRequired = true;
    await signIn(page);
    await expect(page).toHaveURL(/\/change-password$/);
    await checkLayout(page, 'Change your password');
    await capture(page, 'change-password');
    await page.goto(adminHome + '/organization/employees');
    await expect(page).toHaveURL(/\/change-password$/);
    await page.getByLabel('New password', { exact: true }).fill(samplePassword);
    await page.getByRole('button', { name: 'Show new password', exact: true }).click();
    await expect(page.getByLabel('New password', { exact: true })).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Hide new password', exact: true }).click();
    await page.getByLabel('Password confirmation', { exact: true }).fill('different audit phrase');
    await page.getByRole('button', { name: 'Change password', exact: true }).click();
    await expect(page.getByText('Passwords do not match.', { exact: true })).toBeVisible();
    await page.getByLabel('Password confirmation', { exact: true }).fill(samplePassword);
    await page.getByRole('button', { name: 'Change password', exact: true }).click();
    await expect(page.getByText('Password changed. Sign in with your new password.', { exact: true })).toBeVisible();
    const roles = [
        ['admin', '/dashboard/admin', 'IT Admin Dashboard'],
        ['it_manager', '/dashboard/it-manager', 'IT Manager Dashboard'],
        ['business_user', '/dashboard/business-user', 'Business User Dashboard'],
    ];
    for (const [role, url, title] of roles) {
        fixture.state.nextRole = role;
        await signIn(page);
        await expect(page).toHaveURL('http://127.0.0.1:5176' + url);
        await checkLayout(page, title);
        if (role !== 'admin') {
            if (role === 'it_manager') {
                await expect(page.getByLabel('Account menu')).toHaveAccessibleDescription(displayName + ', IT Manager');
            } else {
                await expect(page.getByText(displayName, { exact: true })).toBeVisible();
            }
            await capture(page, role);
            await page.goto(adminHome + '/administration/users');
            await expect(page).toHaveURL('http://127.0.0.1:5176' + url);
            await expect(page.getByRole('navigation', { name: 'Admin navigation' })).toHaveCount(0);
        }
        await page.reload();
        await checkLayout(page, title);
        if (role !== 'business_user')
            await page.getByLabel('Account menu').click();
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await expect(page).toHaveURL(/\/login$/);
    }
    fixture.verify();
});
test('staff session changes refresh already open tabs', async ({ page }) => {
    const fixture = await useSyntheticApi(page);
    fixture.state.role = 'it_manager';
    await page.goto('/dashboard/it-manager');
    await checkLayout(page, 'IT Manager Dashboard');
    await expect(page.getByRole('link', { name: 'Audit Logs', exact: true })).toHaveCount(0);

    const signInTab = await page.context().newPage();
    await signInTab.goto('/dashboard/it-manager');
    await checkLayout(signInTab, 'IT Manager Dashboard');
    await signInTab.getByLabel('Account menu').click();
    await signInTab.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(signInTab).toHaveURL(/\/login$/);
    await expect(page).toHaveURL(/\/login$/, { timeout: 4_000 });

    fixture.state.nextRole = 'admin';
    await signIn(signInTab);
    await expect(signInTab).toHaveURL(/\/dashboard\/admin$/);
    await expect(page).toHaveURL(/\/dashboard\/admin$/);
    const nav = await openSidebar(page);
    for (const label of ['BUH Master', 'Divisions', 'Departments', 'Cost Centers', 'Employees',
        'Users', 'Roles & Permissions', 'Application Settings', 'Audit Logs']) {
        await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('navigation', { name: 'IT Manager navigation' })).toHaveCount(0);
    await signInTab.reload();
    await checkLayout(signInTab, 'IT Admin Dashboard');

    // A restored page must reconcile its role even if it missed the change notification.
    fixture.state.role = 'it_manager';
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect(page).toHaveURL(/\/dashboard\/it-manager$/);
    await checkLayout(page, 'IT Manager Dashboard');
    await expect(page.getByRole('navigation', { name: 'Admin navigation' })).toHaveCount(0);
    fixture.verify();
});
test('fallback screens, keyboard focus, and genuine session expiry', async ({ page }) => {
    const fixture = await useSyntheticApi(page);
    let resumeSession;
    fixture.state.sessionDelay = new Promise(resolve => { resumeSession = resolve; });
    await page.goto('/');
    await checkLayout(page, 'Checking your session');
    await expect(page.getByRole('status')).toContainText('Confirming your access');
    await capture(page, 'session-loading');
    fixture.state.sessionDelay = null;
    resumeSession();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto('/unavailable-page');
    await checkLayout(page, 'Page not found');
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await capture(page, 'unmatched-route');
    await page.getByRole('link', { name: 'Go to sign in' }).click();
    await expect(page).toHaveURL(/\/login$/);
    fixture.state.sessionFailure = 'network';
    await page.reload();
    await checkLayout(page, 'Unable to check your session');
    await expect(page.getByRole('alert')).toContainText('Could not reach the API');
    await capture(page, 'connection-error');
    fixture.state.sessionFailure = null;
    await page.getByRole('button', { name: 'Try again' }).click();
    await checkLayout(page, 'Welcome back');
    fixture.state.sessionFailure = 'denied';
    await page.reload();
    await checkLayout(page, 'Session check denied');
    await capture(page, 'session-denied');
    fixture.state.sessionFailure = null;
    fixture.state.role = 'admin';
    fixture.state.dashboardFailure = 403;
    await page.goto(adminHome);
    await checkLayout(page, 'Access denied');
    await expect(page.getByRole('navigation', { name: 'Admin navigation' })).toHaveCount(0);
    await capture(page, 'access-denied');
    fixture.state.dashboardFailure = 503;
    await page.getByRole('button', { name: 'Try again' }).click();
    await checkLayout(page, 'Unable to load your dashboard');
    await capture(page, 'dashboard-error');
    fixture.state.dashboardFailure = null;
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.goto(adminHome + '/unavailable-section');
    await checkLayout(page, 'Page not found');
    await capture(page, 'admin-unmatched-route');
    await page.getByRole('link', { name: 'Back to Dashboard Overview' }).click();
    await checkLayout(page, 'IT Admin Dashboard');
    fixture.state.dashboardFailure = 401;
    await page.reload();
    await checkLayout(page, 'Welcome back');
    await expect(page.getByRole('status').filter({ hasText: 'Your session expired. Sign in again.' })).toBeVisible();
    await capture(page, 'session-expired');
    fixture.verify();
});
test('shared text and focus tokens meet contrast thresholds', async ({ page }) => {
    const fixture = await useSyntheticApi(page);
    await page.goto('/login');
    await checkLayout(page, 'Welcome back');
    const ratios = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        function luminance(token) {
            const hex = style.getPropertyValue('--ui-' + token).trim().slice(1);
            const rgb = hex.length === 3 ? [...hex].map(value => value + value) : hex.match(/../g);
            const srgb = rgb.map(value => Number.parseInt(value, 16) / 255);
            const [r, g, b] = srgb.map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
            return .2126 * r + .7152 * g + .0722 * b;
        }
        function ratio(first, second) {
            const [low, high] = [luminance(first), luminance(second)].sort((a, b) => a - b);
            return (high + .05) / (low + .05);
        }
        return { text: ratio('text', 'surface'), muted: ratio('muted', 'canvas'), accent: ratio('accent', 'surface'),
            danger: ratio('danger', 'accent-soft'), focus: ratio('focus', 'surface'), control: ratio('control-border', 'surface') };
    });
    expect(ratios.text).toBeGreaterThanOrEqual(4.5);
    expect(ratios.muted).toBeGreaterThanOrEqual(4.5);
    expect(ratios.accent).toBeGreaterThanOrEqual(4.5);
    expect(ratios.danger).toBeGreaterThanOrEqual(4.5);
    expect(ratios.focus).toBeGreaterThanOrEqual(3);
    expect(ratios.control).toBeGreaterThanOrEqual(3);
    fixture.verify();
});
