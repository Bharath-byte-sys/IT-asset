import { defineConfig } from '@playwright/test';
export default defineConfig({
    testDir: './tests/ui-qa',
    outputDir: 'playwright-report/ui-audit/runs',
    timeout: 150_000,
    workers: 3,
    reporter: 'list',
    use: {
        baseURL: 'http://127.0.0.1:5176',
        browserName: 'chromium',
        channel: 'chrome',
        reducedMotion: 'reduce',
        screenshot: 'only-on-failure',
    },
    projects: [1920, 1440, 1280, 1024, 768, 425, 375, 320].map(width => ({
        name: String(width),
        use: { viewport: { width, height: width === 768 ? 1024 : 900 } },
    })),
    webServer: {
        command: 'npm run dev -- --host 127.0.0.1 --port 5176 --strictPort',
        url: 'http://127.0.0.1:5176',
        env: { VITE_AUTH_MODE: 'api', VITE_API_BASE_URL: 'http://127.0.0.1:5016/api/v1' },
        reuseExistingServer: false,
        timeout: 45_000,
    },
});
