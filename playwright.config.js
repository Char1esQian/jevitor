import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './scripts/browser',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:8766', channel: 'chrome', headless: true, screenshot: 'only-on-failure' },
  webServer: { command: 'node scripts/serve-fixtures.mjs', url: 'http://127.0.0.1:8766/scripts/fixtures/overlay.html', reuseExistingServer: false },
});
