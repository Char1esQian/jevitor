import { test, expect } from '@playwright/test';

test('author allowlist persists, deduplicates handles, and supports removal', async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = [];
    window.chrome = {
      storage: {
        local: {
          async get(key) { return { [key]: JSON.parse(localStorage.getItem(key) || 'null') }; },
          async set(values) {
            const changes = {};
            for (const [key, value] of Object.entries(values)) {
              changes[key] = { newValue: value, oldValue: JSON.parse(localStorage.getItem(key) || 'null') };
              localStorage.setItem(key, JSON.stringify(value));
            }
            listeners.forEach(fn => fn(changes, 'local'));
          },
        },
        onChanged: { addListener: fn => listeners.push(fn) },
      },
    };
  });
  await page.goto('/src/options/options.html');
  const input = page.getByRole('textbox', { name: 'X handle', exact: true });
  await input.fill('@Trusted');
  await page.getByRole('button', { name: 'Always allow author', exact: true }).click();
  await expect(page.locator('#authorList li')).toHaveText('@trustedRemove');
  await input.fill('TRUSTED');
  await page.getByRole('button', { name: 'Always allow author', exact: true }).click();
  await expect(page.locator('#authorList li')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('#authorList li')).toHaveText('@trustedRemove');
  await page.getByRole('button', { name: 'Remove @trusted from always-allowed authors', exact: true }).click();
  await expect(page.locator('#authorList li')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#authorList li')).toHaveCount(0);
  await input.fill('not a handle');
  await page.getByRole('button', { name: 'Always allow author', exact: true }).click();
  await expect(page.locator('#authorStatus')).toContainText('valid X handle');
});
