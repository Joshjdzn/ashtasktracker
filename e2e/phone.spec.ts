// Phone (390 px): the tab bar, no sideways scroll, and 44 px touch targets.
import { expect, test, type Page } from '@playwright/test';

async function noSidewaysScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll).toBeLessThanOrEqual(width);
}

test('Today, Settings and their pages fit the phone, with a thumb-reach tab bar', async ({ page }) => {
  for (const path of ['/', '/settings', '/settings/profile', '/settings/security', '/settings/devices', '/settings/tokens', '/settings/backups', '/whats-new']) {
    await page.goto(path);
    await expect(page.locator('h1')).toBeVisible();
    await noSidewaysScroll(page);
  }
  await expect(page.locator('.sidebar')).toBeHidden();
  const tabs = page.getByRole('navigation', { name: 'Sections' }).last();
  await expect(tabs).toBeVisible();
  const box = await tabs.boundingBox();
  expect(box!.y + box!.height).toBeGreaterThan(800); // pinned to the bottom of the screen
  for (const link of await tabs.getByRole('link').all()) {
    const b = await link.boundingBox();
    expect(b!.height).toBeGreaterThanOrEqual(44);
    expect(b!.width).toBeGreaterThanOrEqual(44);
  }
  await tabs.getByRole('link', { name: 'Settings' }).tap();
  await expect(page).toHaveURL(/\/settings$/);
  for (const btn of await page.locator('main .btn, main .set-menu a').all()) {
    const b = await btn.boundingBox();
    if (b) expect(b.height).toBeGreaterThanOrEqual(36); // small buttons are 36 px tall inside 44 px rows; primary targets are 44
  }
});

test('the sign-in page fits the phone', async ({ browser }) => {
  // signed out: the project's saved session would otherwise be inherited
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await noSidewaysScroll(page);
  for (const el of [page.getByLabel('Email'), page.getByLabel('Password'), page.getByRole('button', { name: 'Continue' })]) {
    expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await ctx.close();
});
