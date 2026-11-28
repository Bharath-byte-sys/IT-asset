import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/directory-e2e',
  timeout: 30_000,
  workers: 1,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5176', browserName: 'chromium', channel: 'chrome', headless: true, screenshot: 'only-on-failure' },
  webServer: {
    env: { VITE_AUTH_MODE: 'api', VITE_API_BASE_URL: '/api/v1' },
    command: 'npm run dev -- --host 127.0.0.1 --port 5176 --strictPort',
    url: 'http://127.0.0.1:5176',
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
