import { expect, test } from '@playwright/test';
import { adminHome, adminNavigation } from "../../src/modules/admin/admin-navigation.js";
import { sampleEmail, samplePassword, useSyntheticApi } from "./audit-fixtures.js";
const storageKey = 'it_asset_internal_theme';
const scope = '.internal-theme';
const roleDashboards = [
    { role: 'it_manager', path: '/dashboard/it-manager', heading: 'IT Manager Dashboard' },
    { role: 'business_user', path: '/dashboard/business-user', heading: 'Business User Dashboard' },
];
const themeToggle = (page) => page.getByRole('button', { name: 'Dark mode', exact: true });
async function checkTheme(page, theme) {
    await expect(page.locator(scope)).toHaveCount(1);
    await expect(page.locator(scope)).toHaveAttribute('data-theme', theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator('body')).not.toHaveAttribute('data-theme', /.+/);
}
async function checkToggle(page, theme) {
    await checkTheme(page, theme);
    const toggle = themeToggle(page);
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', String(theme === 'dark'));
    await expect(toggle.locator(theme === 'dark' ? 'svg.lucide-sun' : 'svg.lucide-moon')).toBeVisible();
    const box = await toggle.boundingBox();
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    expect(box).not.toBeNull();
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
}
async function checkHeading(page, heading) {
    await expect(page.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    const geometry = await page.evaluate(() => ({
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        main: document.querySelector('main').clientWidth,
        mainContent: document.querySelector('main').scrollWidth,
    }));
    expect(geometry.document, 'document horizontal overflow at ' + page.url()).toBeLessThanOrEqual(geometry.viewport);
    expect(geometry.mainContent, 'main content horizontal overflow at ' + page.url()).toBeLessThanOrEqual(geometry.main + 1);
}
async function checkSurface(surface, theme) {
    await expect(surface).toBeVisible();
    const colors = await surface.evaluate(element => {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        function paint(color) {
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
        }
        function luminance() {
            const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data)
                .slice(0, 3)
                .map(channel => channel / 255)
                .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
            return .2126 * r + .7152 * g + .0722 * b;
        }
        for (let node = element; node; node = node.parentElement) {
            paint(getComputedStyle(node).backgroundColor);
            context.globalCompositeOperation = 'destination-over';
        }
        paint('#fff');
        const background = luminance();
        context.globalCompositeOperation = 'source-over';
        paint(getComputedStyle(element).color);
        const foreground = luminance();
        return {
            background,
            contrast: (Math.max(background, foreground) + .05) / (Math.min(background, foreground) + .05),
        };
    });
    if (theme === 'dark')
        expect(colors.background, 'near-black surface').toBeLessThan(.05);
    else
        expect(colors.background, 'light surface').toBeGreaterThan(.65);
    expect(colors.contrast, 'text contrast').toBeGreaterThanOrEqual(4.5);
}
async function checkPublic(page, heading, surface, theme = 'dark') {
    await checkHeading(page, heading);
    await checkTheme(page, theme);
    if (surface !== '.ui-status-panel')
        await checkToggle(page, theme);
    await checkSurface(page.locator(surface), theme);
}
async function checkStored(page, theme) {
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(theme);
}
async function activeNavigation(page) {
    const open = page.getByRole('button', { name: 'Open navigation' });
    if (await open.isVisible())
        await open.click();
    return page.getByRole('navigation', { name: 'Admin navigation' });
}
async function signIn(page) {
    await page.getByLabel('Official Email', { exact: true }).fill(sampleEmail);
    await page.getByLabel('Password', { exact: true }).fill(samplePassword);
    await page.getByRole('button', { name: 'Login', exact: true }).click();
}
test('all Admin destinations have readable surfaces in both themes', async ({ page, baseURL }) => {
    const fixture = await useSyntheticApi(page, baseURL);
    fixture.state.role = 'admin';
    await page.goto(adminHome);
    await checkHeading(page, 'IT Admin Dashboard');
    for (const theme of ['light', 'dark']) {
        if (theme === 'dark')
            await themeToggle(page).click();
        await checkToggle(page, theme);
        for (const group of adminNavigation) {
            for (const item of group.pages) {
                await test.step(theme + ' ' + item.label, async () => {
                    const navigation = await activeNavigation(page);
                    if (group.pages.length > 1) {
                        const section = navigation.getByRole('button', { name: group.label, exact: true });
                        if (await section.getAttribute('aria-expanded') === 'false')
                            await section.click();
                    }
                    await navigation.getByRole('link', { name: item.label, exact: true }).click();
                    const destination = adminHome + (item.segment ? '/' + item.segment : '');
                    await expect(page).toHaveURL(url => url.pathname === destination);
                    await checkHeading(page, item.key === 'overview' ? 'IT Admin Dashboard' : item.label);
                    await checkToggle(page, theme);
                    const surface = item.key === 'overview' ? '.admin-overview__metric'
                        : ['reports', 'settings'].includes(item.key) ? '.admin-tools__panel' : '.admin-records-card';
                    await checkSurface(page.locator(surface).first(), theme);
                    const headerCell = page.locator('main table thead th').first();
                    if (await headerCell.isVisible())
                        await checkSurface(headerCell, theme);
                });
            }
        }
        await checkSurface(page.locator('.admin-header'), theme);
    }
    await checkStored(page, 'dark');
    expect(fixture.calls.filter(call => call.startsWith('POST'))).toEqual([]);
    fixture.verify();
});
async function checkRoleHeader(page, manager) {
    const selector = manager ? ':scope > button, :scope > details > summary' : 'nav a, :scope > button';
    const controls = await page.locator(manager ? '.admin-header-actions' : '.dashboard-header-actions')
        .evaluate((element, controlSelector) => [...element.querySelectorAll(controlSelector)].map(control => {
            const { top, height } = control.getBoundingClientRect();
            return top + height / 2;
        }), selector);
    expect(controls).toHaveLength(manager ? 2 : 3);
    expect(Math.max(...controls) - Math.min(...controls), 'visible header controls align in one row').toBeLessThanOrEqual(1);
}
test('IT Manager and Business User can switch themes within their own dashboards', async ({ page, baseURL }) => {
    const fixture = await useSyntheticApi(page, baseURL);
    for (const { role, path, heading } of roleDashboards) {
        await test.step(heading, async () => {
            fixture.state.role = role;
            await page.goto(path);
            await checkHeading(page, heading);
            await checkToggle(page, 'light');
            const manager = role === 'it_manager';
            const card = manager ? page.locator('.admin-overview__metric').first() : page.locator('.dashboard-card');
            const header = page.locator(manager ? '.admin-header' : '.dashboard-header');
            await checkSurface(card, 'light');
            await checkRoleHeader(page, manager);
            const requests = [...fixture.calls];
            await themeToggle(page).click();
            await checkToggle(page, 'dark');
            await checkSurface(header, 'dark');
            await checkSurface(card, 'dark');
            await checkRoleHeader(page, manager);
            expect(fixture.calls).toEqual(requests);
            await page.goto(adminHome + '/organization/employees');
            await expect(page).toHaveURL(url => url.pathname === path);
            await checkHeading(page, heading);
            await checkToggle(page, 'dark');
            await expect(page.getByRole('navigation', { name: 'Admin navigation' })).toHaveCount(0);
            await themeToggle(page).click();
            await checkToggle(page, 'light');
        });
    }
    expect(fixture.calls.filter(call => call.startsWith('POST'))).toEqual([]);
    fixture.verify();
});
test('Admin drawer, sidebar, profile, forms, and previews follow both themes', async ({ page, baseURL }) => {
    const fixture = await useSyntheticApi(page, baseURL);
    fixture.state.role = 'admin';
    await page.goto(adminHome + '/subscriptions');
    await checkHeading(page, 'All Subscriptions');
    for (const theme of ['light', 'dark']) {
        if (theme === 'dark')
            await themeToggle(page).click();
        await checkToggle(page, theme);
        const drawerTrigger = page.getByRole('button', { name: 'Open navigation' });
        if (await drawerTrigger.isVisible()) {
            await drawerTrigger.click();
            const drawer = page.getByRole('dialog', { name: 'Admin sidebar' });
            await checkSurface(drawer, theme);
            await expect(drawer.getByRole('link', { name: 'All Subscriptions', exact: true })).toHaveAttribute('aria-current', 'page');
            await page.keyboard.press('Escape');
            await expect(drawer).toBeHidden();
            await expect(drawerTrigger).toBeFocused();
        }
        else {
            await checkSurface(page.locator('.admin-desktop-sidebar'), theme);
            const collapse = page.getByRole('button', { name: 'Collapse sidebar' });
            await collapse.click();
            await expect(page.getByRole('link', { name: 'Dashboard Overview', exact: true })).toBeVisible();
            await page.getByRole('button', { name: 'Expand sidebar' }).click();
        }
        const profile = page.getByLabel('Account menu');
        await profile.click();
        await checkSurface(page.locator('.admin-profile-panel'), theme);
        await expect(page.getByText(sampleEmail, { exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(profile).toBeFocused();
        const search = page.getByRole('searchbox', { name: 'Search subscriptions' });
        await checkSurface(search, theme);
        await search.fill('synthetic theme search');
        await expect(search).toHaveValue('synthetic theme search');
        const filter = page.getByRole('button', { name: 'Filter', exact: true });
        await filter.click();
        const status = page.getByRole('combobox', { name: 'Status', exact: true });
        await checkSurface(status, theme);
        await status.selectOption({ label: 'Active' });
        await status.press('Escape');
        await expect(filter).toBeFocused();
        await expect(status).toBeHidden();
        await page.getByRole('button', { name: 'Clear search and filters' }).click();
        const add = page.getByRole('button', { name: 'Add Subscription', exact: true });
        await add.click();
        const preview = page.getByRole('dialog', { name: 'Add Subscription' });
        await checkSurface(preview, theme);
        await expect(preview.getByRole('button', { name: 'Save Draft', exact: true })).toBeDisabled();
        await page.keyboard.press('Escape');
        await expect(preview).toBeHidden();
        await expect(add).toBeFocused();
    }
    await page.goto(adminHome + '/reports');
    await page.getByRole('combobox', { name: 'Report type' }).selectOption('department-expenditure');
    await checkSurface(page.getByLabel('From date', { exact: true }), 'dark');
    await checkSurface(page.getByLabel('Through date', { exact: true }), 'dark');
    expect(fixture.calls.filter(call => call.startsWith('POST'))).toEqual([]);
    fixture.verify();
});
test('system and saved themes apply from first paint and across authentication screens', async ({ page, baseURL }) => {
    const fixture = await useSyntheticApi(page, baseURL);
    fixture.state.role = 'admin';
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => {
        const observations = [];
        Object.defineProperty(window, '__dashboardThemeObservations', { value: observations });
        new MutationObserver(() => {
            const seen = document.querySelector('.internal-theme')?.getAttribute('data-theme') ?? 'public';
            if (observations[observations.length - 1] !== seen)
                observations.push(seen);
        }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-theme'] });
    });
    await page.goto(adminHome);
    await checkHeading(page, 'IT Admin Dashboard');
    await checkToggle(page, 'dark');
    const palette = await page.locator('html').evaluate(element => {
        const style = getComputedStyle(element);
        return [style.backgroundColor, style.getPropertyValue('--ui-input').trim()];
    });
    expect(palette).toEqual(['rgb(10, 10, 12)', '#1c1c22']);
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), storageKey)).toBeNull();
    const toggle = themeToggle(page);
    await page.keyboard.press('Tab');
    await toggle.focus();
    await page.keyboard.press('Space');
    await checkToggle(page, 'light');
    await expect(toggle).toBeFocused();
    const focusVisible = await toggle.evaluate(button => {
        const style = getComputedStyle(button);
        return button.matches(':focus-visible')
            && ((style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 2) || style.boxShadow !== 'none');
    });
    expect(focusVisible).toBe(true);
    await toggle.press('Enter');
    await checkToggle(page, 'dark');
    await checkStored(page, 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    let finishDashboardRequest;
    const dashboardGate = new Promise(resolve => { finishDashboardRequest = resolve; });
    const waitForDashboard = '**/api/v1/dashboards/admin';
    await page.route(waitForDashboard, async (route) => {
        if (route.request().method() === 'GET')
            await dashboardGate;
        await route.fallback();
    });
    try {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await checkHeading(page, 'Loading your dashboard');
        await checkTheme(page, 'dark');
        await checkSurface(page.locator('.ui-status-panel'), 'dark');
    }
    finally {
        finishDashboardRequest();
    }
    await checkHeading(page, 'IT Admin Dashboard');
    await page.unroute(waitForDashboard);
    await checkToggle(page, 'dark');
    const firstWorkspaceTheme = await page.evaluate(() => window.__dashboardThemeObservations
        .find(theme => theme !== 'public'));
    expect(firstWorkspaceTheme).toBe('dark');
    await page.getByLabel('Account menu').click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await checkPublic(page, 'Welcome back', '.login-card');
    await expect(page.locator('.mascot-image')).toBeVisible();
    await checkStored(page, 'dark');
    await themeToggle(page).click();
    await checkPublic(page, 'Welcome back', '.login-card', 'light');
    await themeToggle(page).click();
    await checkPublic(page, 'Welcome back', '.login-card');
    const changePassword = page.getByRole('button', { name: 'Change password', exact: true });
    await changePassword.click();
    const passwordDialog = page.getByRole('dialog', { name: 'Change password' });
    await checkSurface(passwordDialog, 'dark');
    await checkSurface(passwordDialog.getByLabel('Official Email', { exact: true }), 'dark');
    await page.keyboard.press('Escape');
    await expect(changePassword).toBeFocused();
    fixture.state.changeRequired = true;
    await signIn(page);
    await expect(page).toHaveURL(/\/change-password$/);
    await checkPublic(page, 'Change your password', '.password-change-card');
    await checkStored(page, 'dark');
    await page.getByLabel('New password', { exact: true }).fill(samplePassword);
    await page.getByLabel('Password confirmation', { exact: true }).fill(samplePassword);
    await page.getByRole('button', { name: 'Change password', exact: true }).click();
    await checkPublic(page, 'Welcome back', '.login-card');
    await expect(page.getByRole('status')).toContainText('Password changed.');
    await signIn(page);
    await checkHeading(page, 'IT Admin Dashboard');
    await checkToggle(page, 'dark');
    fixture.state.dashboardFailure = 503;
    await page.reload();
    await checkHeading(page, 'Unable to load your dashboard');
    await checkTheme(page, 'dark');
    await checkSurface(page.locator('.ui-status-panel'), 'dark');
    await page.goto(adminHome + '/invalid-theme-test-route');
    await checkHeading(page, 'Unable to load your dashboard');
    fixture.state.dashboardFailure = null;
    await page.getByRole('button', { name: 'Try again' }).click();
    await checkHeading(page, 'Page not found');
    await checkTheme(page, 'dark');
    await checkSurface(page.locator('.ui-status-panel'), 'dark');
    fixture.state.dashboardFailure = 401;
    await page.goto(adminHome);
    await checkPublic(page, 'Welcome back', '.login-card');
    await expect(page.getByRole('status')).toContainText('Your session expired.');
    await checkStored(page, 'dark');
    let finishSessionRequest;
    fixture.state.sessionDelay = new Promise(resolve => { finishSessionRequest = resolve; });
    try {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await checkPublic(page, 'Checking your session', '.ui-status-panel');
    }
    finally {
        finishSessionRequest();
        fixture.state.sessionDelay = null;
    }
    await checkPublic(page, 'Welcome back', '.login-card');
    fixture.state.sessionFailure = 'network';
    await page.reload();
    await checkPublic(page, 'Unable to check your session', '.ui-status-panel');
    fixture.state.sessionFailure = 'denied';
    await page.reload();
    await checkPublic(page, 'Session check denied', '.ui-status-panel');
    fixture.state.sessionFailure = null;
    await page.goto('/unknown-public-theme-test-route');
    await checkPublic(page, 'Page not found', '.ui-status-panel');
    expect(fixture.calls.filter(call => call.startsWith('POST'))).toEqual([
        'POST /auth/logout', 'POST /auth/login', 'POST /auth/change-password', 'POST /auth/login',
    ]);
    fixture.verify();
});
test('invalid and unavailable theme storage fall back safely', async ({ page, baseURL }) => {
    const fixture = await useSyntheticApi(page, baseURL);
    await page.goto('/login');
    await checkHeading(page, 'Welcome back');
    await page.evaluate(key => localStorage.setItem(key, 'invalid-theme'), storageKey);
    fixture.state.role = 'business_user';
    await page.goto('/dashboard/business-user');
    await checkHeading(page, 'Business User Dashboard');
    await checkToggle(page, 'light');
    await page.addInitScript(key => {
        const read = Storage.prototype.getItem;
        const write = Storage.prototype.setItem;
        Storage.prototype.getItem = function (name) {
            if (name === key)
                throw new DOMException('Storage unavailable', 'SecurityError');
            return read.call(this, name);
        };
        Storage.prototype.setItem = function (name, value) {
            if (name === key)
                throw new DOMException('Storage unavailable', 'SecurityError');
            return write.call(this, name, value);
        };
    }, storageKey);
    await page.reload();
    await checkHeading(page, 'Business User Dashboard');
    await checkToggle(page, 'light');
    await themeToggle(page).click();
    await checkToggle(page, 'dark');
    await page.reload();
    await checkHeading(page, 'Business User Dashboard');
    await checkToggle(page, 'light');
    expect(fixture.calls.filter(call => call.startsWith('POST'))).toEqual([]);
    fixture.verify();
});
