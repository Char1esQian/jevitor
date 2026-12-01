import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = [], handlers = [];
    window.chrome = {
      runtime: {
        getURL: path => new URL('/dist/ios-extension/' + path, location.origin).href,
        onInstalled: { addListener() {} },
        onMessage: { addListener: fn => handlers.push(fn) },
        sendMessage: message => new Promise(resolve => {
          for (const handler of handlers) if (handler(message, {}, resolve)) return;
          resolve({ ok: false });
        }),
        openOptionsPage() {},
      },
      storage: {
        local: {
          async get(key) { return { [key]: JSON.parse(localStorage.getItem(key) || 'null') }; },
          async set(values) {
            const changes = {};
            for (const [key, value] of Object.entries(values)) {
              changes[key] = { newValue: value };
              localStorage.setItem(key, JSON.stringify(value));
            }
            listeners.forEach(fn => fn(changes, 'local'));
          },
        },
        onChanged: { addListener: fn => listeners.push(fn) },
      },
    };
  });
});

test('iPhone profile exposes only supported backends and persists its key', async ({ page }) => {
  await page.goto('/dist/ios-extension/src/options/options.html');
  await expect(page.locator('#backend option')).toHaveCount(2);
  await expect(page.locator('#xfbAuto')).not.toBeChecked();
  await expect(page.getByText('iPhone personal test:', { exact: false })).toBeVisible();
  await page.locator('#googleKey').fill('ios-test-key');
  await page.locator('#googleKey').dispatchEvent('change');
  await page.reload();
  await expect(page.locator('#googleKey')).toHaveValue('ios-test-key');
});

test('packaged content filters locally, survives hover resets, and reveals at full size', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/scripts/fixtures/ios.html');
  const bait = page.locator('#bait');
  await expect(bait).toHaveAttribute('data-jevitor-cover', 'blocked');
  await expect(page.locator('#normal > .post')).toBeVisible();
  await expect(bait.locator('.post')).toBeHidden();
  await bait.evaluate(el => { el.className = ''; });
  await expect(bait.locator('.post')).toBeHidden();
  const reveal = bait.locator('.jevitor-reveal');
  expect((await reveal.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await page.clock.install();
  await reveal.dispatchEvent('pointerdown', { button: 0, pointerType: 'touch', pointerId: 1 });
  await page.clock.runFor(3100);
  await reveal.dispatchEvent('pointerup', { button: 0, pointerType: 'touch', pointerId: 1 });
  await expect(bait.locator('.post')).toBeVisible();
  await bait.getByRole('button', { name: 'Hide again', exact: true }).tap();
  await expect(bait.locator('.post')).toBeHidden();
  expect(errors).toEqual([]);
});

test('packaged background relays Google requests with no author identity and sanitizes media', async ({ page }) => {
  let request;
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    request = route.request().postDataJSON();
    const answers = Object.fromEntries(Object.keys(request.questions).map(key => [key, { type: 'noul', noul: 0.02 }]));
    await route.fulfill({ json: { answers } });
  });
  await page.goto('/scripts/fixtures/ios.html');
  await expect(page.locator('#bait')).toHaveAttribute('data-jevitor-cover', 'blocked');
  const result = await page.evaluate(async () => {
    const { loadSettings, saveSettings } = await import('/dist/ios-extension/src/storage/settings.js');
    const settings = await loadSettings();
    settings.google.apiKey = 'ios-test-key';
    await saveSettings(settings);
    return chrome.runtime.sendMessage({ type: 'jevitor:classify', input: {
      id: 'private-id', author: '@privateauthor', url: 'https://x.com/privateauthor/status/100',
      text: 'A normal picture.', hasMedia: true, mediaKind: 'image',
      mediaUrls: ['http://127.0.0.1/private', 'https://evil.example/track', 'https://pbs.twimg.com/profile_images/avatar.jpg', 'https://pbs.twimg.com/media/valid?format=jpg'],
    } });
  });
  expect(result.ok).toBe(true);
  expect(request.input.filter(block => block.type === 'image')).toHaveLength(1);
  expect(JSON.stringify(request)).not.toContain('privateauthor');
  expect(JSON.stringify(request)).not.toContain('private-id');
  expect(JSON.stringify(request)).not.toContain('evil.example');
});

test('packaged always-allow author action updates the actual content pipeline', async ({ page }) => {
  await page.goto('/scripts/fixtures/ios.html');
  const bait = page.locator('#bait');
  await expect(bait).toHaveAttribute('data-jevitor-cover', 'blocked');
  await bait.getByRole('button', { name: 'Always allow this author', exact: true }).tap();
  await expect(bait.locator('.post')).toBeVisible();
  await expect(bait.locator('.jevitor-overlay')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('jevitor.settings.v1')).allowedAuthors)).toEqual(['@testauthor']);
});

test('fixture server rejects environment files and encoded path traversal', async ({ request }) => {
  for (const path of ['/.env', '/src/%2e%2e%2f.env', '/dist/ios-extension/%2e%2e%2f%2e%2e%2f.env']) {
    expect((await request.get(path)).status()).toBe(404);
  }
});

test('touch hold consumes the release click before the post navigation handler', async ({ page }) => {
  await page.goto('/scripts/fixtures/ios.html');
  const bait = page.locator('#bait');
  await expect(bait).toHaveAttribute('data-jevitor-cover', 'blocked');
  await bait.evaluate(el => el.addEventListener('click', () => { el.dataset.entered = 'true'; }, true));
  await page.clock.install();
  const reveal = bait.locator('.jevitor-reveal');
  await reveal.dispatchEvent('pointerdown', { button: 0, pointerType: 'touch', pointerId: 1 });
  await page.clock.runFor(3100);
  await expect(bait.locator('.jevitor-gesture-shield')).toBeAttached();
  await bait.dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 1 });
  await bait.locator('.post').dispatchEvent('click', { detail: 1 });
  await expect(bait).not.toHaveAttribute('data-entered', 'true');
  await expect(bait.locator('.post')).toBeVisible();
  await bait.locator('.post').tap();
  await expect(bait).toHaveAttribute('data-entered', 'true');
});
