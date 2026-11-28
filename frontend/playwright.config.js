import { defineConfig } from '@playwright/test';
export default defineConfig({
    testDir: './tests/e2e',
    timeout: 30_000,
    fullyParallel: false,
    workers: 1,
    reporter: 'list',
    use: {
        baseURL: 'http://127.0.0.1:5175',
        browserName: 'chromium',
        channel: 'chrome',
        headless: true,
        screenshot: 'only-on-failure',
    },
    webServer: {
        env: { VITE_AUTH_MODE: 'mock' },
        command: 'npm run dev -- --host 127.0.0.1 --port 5175 --strictPort',
        url: 'http://127.0.0.1:5175',
        reuseExistingServer: false,
        timeout: 30_000,
    },
});
