import { existsSync } from 'node:fs';
import { test, expect } from '@playwright/test';
function isBackendRequest(requestUrl) {
    const url = new URL(requestUrl);
    return url.pathname.startsWith('/api/') || url.port === '5000';
}
const originalMascotExists = existsSync(new URL('../../src/assets/otter-mascot.png', import.meta.url));
const viewports = [
    { width: 1920, height: 1080 },
    { width: 1440, height: 900 },
    { width: 1440, height: 768 },
    { width: 1280, height: 800 },
    { width: 1024, height: 768 },
    { width: 768, height: 1024 },
    { width: 425, height: 900 },
    { width: 375, height: 812 },
    { width: 320, height: 568 },
];
for (const { width, height } of viewports) {
    test('responsive layout at ' + width + 'x' + height, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height });
        await page.goto('/');
        await expect(page).toHaveURL(/\/login$/);
        await expect(page.getByRole('heading', { name: 'IT Asset Management System' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
        await expect(page.getByText('Subscription & License Management', { exact: true })).toBeVisible();
        await expect(page.getByText(/Temporary placeholder|Original image needed|^Otter mascot$/)).toHaveCount(0);
        await expect(page.locator('.placeholder-art, .mascot-placeholder, .lucide-hard-hat')).toHaveCount(0);
        await expect(page.getByRole('listitem')).toHaveText([
            'Subscriptions', 'Vendors & Products', 'Licenses',
            'Organization', 'Finance & Renewals', 'Reports',
        ]);
        if (originalMascotExists) {
            await expect(page.locator('.mascot-image')).toBeVisible();
            await expect.poll(() => page.locator('.mascot-image').evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
        }
        else {
            await expect(page.locator('.mascot-image')).toHaveCount(0);
            testInfo.annotations.push({
                type: 'missing original image',
                description: 'Place the supplied PNG at frontend/src/assets/otter-mascot.png.',
            });
        }
        const geometry = await page.evaluate(() => {
            const selectors = [
                '.brand-copy', '.brand-footer', '.login-card', '.orbit-line', '.mascot-stage',
                ...Array.from({ length: 6 }, (_, index) => '.feature-badge:nth-child(' + (index + 1) + ')'),
            ];
            const rects = selectors.map((selector) => {
                const element = document.querySelector(selector);
                const rect = element.getBoundingClientRect();
                return {
                    selector, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
                    width: rect.width, height: rect.height, fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
                };
            });
            return {
                viewportWidth: innerWidth, viewportHeight: innerHeight,
                scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight,
                rects,
            };
        });
        expect(geometry.scrollWidth).toBeLessThanOrEqual(width);
        for (const rect of geometry.rects) {
            expect(rect.left, rect.selector + ' left edge').toBeGreaterThanOrEqual(0);
            expect(rect.right, rect.selector + ' right edge').toBeLessThanOrEqual(width);
            expect(rect.top, rect.selector + ' top edge').toBeGreaterThanOrEqual(0);
            expect(rect.bottom, rect.selector + ' bottom edge').toBeLessThanOrEqual(geometry.scrollHeight + 1);
            expect(rect.width, rect.selector + ' width').toBeGreaterThan(0);
            expect(rect.height, rect.selector + ' height').toBeGreaterThan(0);
            if (rect.selector.includes('feature-badge'))
                expect(rect.fontSize).toBeGreaterThanOrEqual(12);
        }
        const orbitRects = geometry.rects.filter((rect) => /feature-badge|mascot-stage/.test(rect.selector));
        for (let i = 0; i < orbitRects.length; i++) {
            for (let j = i + 1; j < orbitRects.length; j++) {
                const a = orbitRects[i], b = orbitRects[j];
                const overlaps = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
                    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
                expect(overlaps, a.selector + ' overlaps ' + b.selector).toBe(false);
            }
        }
        const ring = geometry.rects.find((rect) => rect.selector === '.orbit-line');
        const mascot = geometry.rects.find((rect) => rect.selector === '.mascot-stage');
        expect(Math.abs(ring.width - ring.height)).toBeLessThan(1);
        expect(Math.abs((ring.left + ring.right) / 2 - (mascot.left + mascot.right) / 2)).toBeLessThan(1);
        expect(Math.abs((ring.top + ring.bottom) / 2 - (mascot.top + mascot.bottom) / 2)).toBeLessThan(1);
        const brand = await page.locator('.brand-section').boundingBox();
        const card = await page.locator('.login-card').boundingBox();
        if (width >= 1024) {
            expect(brand.x + brand.width).toBeLessThan(card.x);
            expect(geometry.scrollHeight, 'desktop fits without unnecessary scrolling').toBeLessThanOrEqual(height);
        }
        else {
            expect(card.y + card.height, 'login form precedes decorative branding').toBeLessThan(brand.y);
        }
        await expect(page.getByRole('button', { name: 'Login', exact: true })).toBeInViewport();
        await page.screenshot({ path: testInfo.outputPath('login-' + width + 'x' + height + '.png'), fullPage: true });
    });
}
test('optimized otter loads without cropping and keeps the original PNG fallback', async ({ page }) => {
    test.skip(!originalMascotExists, 'Original PNG is missing at frontend/src/assets/otter-mascot.png.');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    const mascot = page.locator('.mascot-image');
    await expect(mascot).toBeVisible();
    await expect(mascot).toHaveCSS('object-fit', 'contain');
    await expect(mascot).toHaveCSS('object-position', '50% 50%');
    await expect(mascot).toHaveAttribute('src', /otter-mascot\.png$/);
    await expect(mascot).toHaveAttribute('loading', 'lazy');
    await expect.poll(() => mascot.evaluate((image) => image.currentSrc))
        .toMatch(/otter-mascot\.webp$/);
    await expect.poll(() => mascot.evaluate((image) => image.naturalWidth)).toBe(640);
    await expect.poll(() => mascot.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
});
test('validation, keyboard submission, loading and no backend/session side effects', async ({ page }) => {
    const authRequests = [];
    const pageErrors = [];
    page.on('request', (request) => {
        if (isBackendRequest(request.url()))
            authRequests.push(request.url());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto('/');
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(page.getByText('Enter your official email.')).toBeVisible();
    await expect(page.getByText('Enter your password.')).toBeVisible();
    await expect(page.getByLabel('Official Email', { exact: true })).toBeFocused();
    await page.getByLabel('Official Email', { exact: true }).fill('bad-email');
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(page.getByText('Enter a valid email address.')).toBeVisible();
    await page.getByLabel('Official Email', { exact: true }).fill('sample@example.test');
    const password = page.getByLabel('Password', { exact: true });
    await password.fill('  sample preview  ');
    await page.getByRole('button', { name: 'Show password' }).click();
    await expect(password).toHaveAttribute('type', 'text');
    await expect(password).toHaveValue('  sample preview  ');
    await page.getByRole('button', { name: 'Hide password' }).click();
    await expect(password).toHaveAttribute('type', 'password');
    await password.press('Enter');
    await expect(page.getByRole('button', { name: 'Login', exact: true })).toBeDisabled();
    await expect(page.getByRole('status')).toContainText('Form validated. Backend authentication will be connected later.');
    await expect(password).toHaveValue('');
    await expect(page).toHaveURL(/\/login$/);
    expect(authRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(await page.evaluate(() => ({
        local: localStorage.length, session: sessionStorage.length, cookies: document.cookie,
    }))).toEqual({ local: 0, session: 0, cookies: '' });
    await expect(page.getByRole('button', { name: /Sign In/i })).toHaveCount(0);
    await expect(page.getByText(/Sign in to IT Asset Management/i)).toHaveCount(0);
});
test('login only offers Change Password, validates the masked form, and restores focus', async ({ page }) => {
    const requests = [];
    page.on('request', request => {
        if (isBackendRequest(request.url())) requests.push(request.url());
    });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Forgot password?' })).toHaveCount(0);
    const trigger = page.getByRole('button', { name: 'Change password', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Change password' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Official Email', { exact: true })).toBeFocused();
    await dialog.getByRole('button', { name: 'Change password', exact: true }).click();
    await expect(dialog.getByText('Enter your official email.')).toBeVisible();
    await dialog.getByLabel('Official Email', { exact: true }).fill('sample@example.test');
    for (const label of ['Old Password', 'New Password', 'Confirm New Password']) {
        await expect(dialog.getByLabel(label, { exact: true })).toHaveAttribute('type', 'password');
    }
    await dialog.getByLabel('Old Password', { exact: true }).fill('old sample passphrase');
    await dialog.getByLabel('New Password', { exact: true }).fill('new sample passphrase');
    await dialog.getByLabel('Confirm New Password', { exact: true }).fill('different sample passphrase');
    await dialog.getByRole('button', { name: 'Change password', exact: true }).click();
    await expect(dialog.getByText('Passwords do not match.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await dialog.getByRole('button', { name: 'Back to login' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
    expect(requests).toEqual([]);
});
