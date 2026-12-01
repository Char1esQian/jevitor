import { test, expect } from '@playwright/test';

test('blocked content stays hidden when X replaces article classes on hover', async ({ page }) => {
  await page.goto('/scripts/fixtures/overlay.html?host-layout&details&rerender');
  const post = page.locator('#a1 > .post');
  await expect(post).toBeHidden();
  await page.locator('.jevitor-title').hover();
  await expect(post).toBeHidden();
  expect(await page.locator('#a1').evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(160);
});

test('surviving card protects content even when all article markers are reset', async ({ page }) => {
  await page.goto('/scripts/fixtures/overlay.html?host-layout&details');
  await page.locator('#a1').evaluate(el => {
    el.className = 'host-layout';
    delete el.dataset.jevitorCover;
    delete el.dataset.jevitorState;
  });
  await expect(page.locator('.post')).toBeHidden();
  expect(await page.locator('#a1').evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(160);
});

test('removing the card does not expose a blocked post', async ({ page }) => {
  await page.goto('/scripts/fixtures/overlay.html?host-layout&details');
  await page.locator('.jevitor-overlay').evaluate(el => el.remove());
  await expect(page.locator('.post')).toBeHidden();
});

async function open(page, mode = 'hold', extra = '') {
  await page.goto(`/scripts/fixtures/overlay.html?host-layout&details&rerender&mode=${mode}${extra}`);
  await expect(page.locator('.jevitor-reveal')).toBeVisible();
  await page.clock.install();
}
async function fullSize(page) {
  await expect(page.locator('.post')).toBeVisible();
  const height = await page.locator('#a1').evaluate(el => ({ actual: el.getBoundingClientRect().height, original: Number(el.dataset.originalHeight) }));
  expect(height.actual).toBe(height.original);
  await expect(page.getByRole('button', { name: 'Hide again', exact: true })).toBeVisible();
}
async function pointerReveal(page) {
  await page.locator('.jevitor-reveal').hover();
  await page.mouse.down();
  await page.clock.runFor(2100);
  await page.mouse.up();
}

test('keyboard hold cancels on release, ignores repeat, and can hide and reveal again', async ({ page }) => {
  await open(page);
  const reveal = page.locator('.jevitor-reveal');
  await reveal.focus();
  await page.keyboard.down('Space');
  await page.clock.runFor(900);
  await page.keyboard.up('Space');
  await page.clock.runFor(2500);
  await expect(page.locator('.post')).toBeHidden();
  await page.keyboard.down('Enter');
  await page.clock.runFor(1000);
  await page.keyboard.down('Enter');
  await page.clock.runFor(1100);
  await page.keyboard.down('Enter');
  await page.clock.runFor(200);
  await page.keyboard.up('Enter');
  await fullSize(page);
  await expect(page.getByRole('button', { name: 'Hide again', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.post')).toBeHidden();
  await expect(reveal).toBeFocused();
  await page.keyboard.down('Space');
  await page.clock.runFor(2100);
  await page.keyboard.up('Space');
  await fullSize(page);
});

test('losing keyboard focus cancels a pending hold', async ({ page }) => {
  await open(page);
  await page.locator('.jevitor-reveal').focus();
  await page.keyboard.down('Space');
  await page.clock.runFor(1000);
  await page.keyboard.press('Tab');
  await page.clock.runFor(2500);
  await page.keyboard.up('Space');
  await expect(page.locator('.post')).toBeHidden();
});

test('pointer hold and hide again preserve the original post size', async ({ page }) => {
  await open(page);
  for (let round = 0; round < 2; round++) {
    await pointerReveal(page);
    await fullSize(page);
    await page.getByRole('button', { name: 'Hide again', exact: true }).click();
    await expect(page.locator('.post')).toBeHidden();
  }
});

for (const mode of ['confirm', 'delay']) {
  test(`${mode} reveal works again after re-hiding`, async ({ page }) => {
    await open(page, mode);
    for (let round = 0; round < 2; round++) {
      await page.locator('.jevitor-reveal').click();
      if (mode === 'confirm') await page.locator('.jevitor-reveal').click();
      else await page.clock.runFor(1100);
      await fullSize(page);
      await page.getByRole('button', { name: 'Hide again', exact: true }).click();
      await expect(page.locator('.post')).toBeHidden();
    }
  });
}

test('timed reveal re-hides, and manual hiding cancels the old timeout', async ({ page }) => {
  await open(page, 'timed');
  await pointerReveal(page);
  await fullSize(page);
  await page.clock.runFor(1000);
  await page.getByRole('button', { name: 'Hide again', exact: true }).click();
  await pointerReveal(page);
  await page.clock.runFor(1000);
  await fullSize(page);
  await page.clock.runFor(2100);
  await expect(page.locator('.post')).toBeHidden();
});

test('remounting clears timers from the removed overlay', async ({ page }) => {
  await open(page, 'delay');
  await page.locator('.jevitor-reveal').click();
  await page.clock.runFor(500);
  await page.getByRole('button', { name: 'Remount overlay', exact: true }).click();
  await page.clock.runFor(2000);
  await expect(page.locator('.post')).toBeHidden();
  await expect(page.locator('.jevitor-overlay')).toHaveCount(1);
  await page.locator('.jevitor-reveal').click();
  await page.clock.runFor(1100);
  await fullSize(page);
});

test('allow-author action passes a normalized handle and removes the cover', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Always allow this author', exact: true }).click();
  await expect(page.locator('#a1')).toHaveAttribute('data-allowed-author', '@dailydosesero');
  await expect(page.locator('.post')).toBeVisible();
  await expect(page.locator('.jevitor-overlay')).toHaveCount(0);
});

test('narrow cards do not overflow and their score breakdown stays usable', async ({ page }) => {
  await open(page, 'confirm', '&width=320');
  await page.getByRole('button', { name: '📊 why was this filtered?', exact: true }).click();
  await expect(page.locator('.jevitor-detailspanel')).toBeVisible();
  expect(await page.locator('#a1').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(page.locator('.post')).toBeHidden();
});

test('releasing a successful hold never opens a clickable post underneath', async ({ page }) => {
  await open(page, 'hold', '&clickable');
  await pointerReveal(page);
  await fullSize(page);
  await expect(page.locator('#a1')).not.toHaveAttribute('data-entered', 'true');
  expect(page.url()).toContain('/scripts/fixtures/overlay.html');
  // A separate intentional click after releasing still opens the post.
  await page.locator('#a1 > .post').click();
  await expect(page.locator('#a1')).toHaveAttribute('data-entered', 'true');
});

test('an early release does not open the post or reveal its content', async ({ page }) => {
  await open(page, 'hold', '&clickable');
  await page.locator('.jevitor-reveal').hover();
  await page.mouse.down();
  await page.clock.runFor(700);
  await page.mouse.up();
  await page.clock.runFor(2200);
  await expect(page.locator('.post')).toBeHidden();
  await expect(page.locator('#a1')).not.toHaveAttribute('data-entered', 'true');
});
