import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERNAL_THEME_STORAGE_KEY, InternalThemeProvider } from "../src/modules/theme/InternalTheme.jsx";
import { InternalThemeToggle } from "../src/modules/theme/InternalThemeToggle.jsx";
function renderWorkspace() {
    return render(<>
      <section aria-label="Public content">Public content</section>
      <InternalThemeProvider>
        <InternalThemeToggle />
      </InternalThemeProvider>
    </>);
}
function themeButton() {
    return screen.getByRole('button', { name: 'Dark mode' });
}
function themeScope() {
    return themeButton().closest('.internal-theme');
}
describe('application theme', () => {
    beforeEach(() => {
        window.localStorage.removeItem(INTERNAL_THEME_STORAGE_KEY);
        delete document.documentElement.dataset.theme;
    });
    it('defaults to the system palette and lets the keyboard toggle the application theme', async () => {
        const user = userEvent.setup();
        renderWorkspace();
        expect(themeScope()).toHaveAttribute('data-theme', 'light');
        expect(themeButton()).toHaveAttribute('aria-pressed', 'false');
        await user.tab();
        expect(themeButton()).toHaveFocus();
        await user.keyboard('[Space]');
        expect(themeScope()).toHaveAttribute('data-theme', 'dark');
        expect(themeButton()).toHaveAttribute('aria-pressed', 'true');
        expect(window.localStorage.getItem(INTERNAL_THEME_STORAGE_KEY)).toBe('dark');
        expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
        expect(document.body).not.toHaveAttribute('data-theme');
        expect(screen.getByRole('region', { name: 'Public content' }).closest('.internal-theme')).toBeNull();
    });
    it('uses the saved theme on the first render and restores another saved selection on remount', async () => {
        const user = userEvent.setup();
        window.localStorage.setItem(INTERNAL_THEME_STORAGE_KEY, 'dark');
        const first = renderWorkspace();
        expect(themeScope()).toHaveAttribute('data-theme', 'dark');
        await user.click(themeButton());
        expect(window.localStorage.getItem(INTERNAL_THEME_STORAGE_KEY)).toBe('light');
        first.unmount();
        renderWorkspace();
        expect(themeScope()).toHaveAttribute('data-theme', 'light');
    });
    it('falls back to the system theme for an unrecognized stored value', () => {
        window.localStorage.setItem(INTERNAL_THEME_STORAGE_KEY, 'invalid');
        renderWorkspace();
        expect(themeScope()).toHaveAttribute('data-theme', 'light');
        expect(window.localStorage.getItem(INTERNAL_THEME_STORAGE_KEY)).toBe('invalid');
    });
    it('updates when the system changes until the user explicitly chooses a theme', async () => {
        const media = new window.EventTarget();
        media.matches = true;
        vi.stubGlobal('matchMedia', () => media);
        renderWorkspace();
        expect(themeScope()).toHaveAttribute('data-theme', 'dark');
        act(() => {
            media.matches = false;
            media.dispatchEvent(new Event('change'));
        });
        expect(themeScope()).toHaveAttribute('data-theme', 'light');
        await userEvent.setup().click(themeButton());
        act(() => {
            media.dispatchEvent(new Event('change'));
        });
        expect(themeScope()).toHaveAttribute('data-theme', 'dark');
    });
    it('keeps a usable in-memory selection if the browser denies storage access', async () => {
        const denyAccess = () => { throw new Error('Storage denied'); };
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denyAccess);
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denyAccess);
        renderWorkspace();
        expect(themeScope()).toHaveAttribute('data-theme', 'light');
        await userEvent.setup().click(themeButton());
        expect(themeScope()).toHaveAttribute('data-theme', 'dark');
    });
});
