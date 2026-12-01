import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './scripts/browser',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:8766', headless: true, screenshot: 'only-on-failure' },
  projects: [
    { name: 'chrome', testIgnore: '**/ios.spec.js', use: { channel: 'chrome' } },
    { name: 'iphone-webkit', testMatch: '**/ios.spec.js', use: { ...devices['iPhone 13'], browserName: 'webkit' } },
  ],
  webServer: { command: 'node scripts/serve-fixtures.mjs', url: 'http://127.0.0.1:8766/scripts/fixtures/overlay.html', reuseExistingServer: false },
});
