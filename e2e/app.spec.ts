// Desktop: the design system, the shell, settings with undo, devices, backups,
// no third-party requests, and the PWA (installable, and usable offline).
import { expect, test } from '@playwright/test';

const ORIGIN = 'http://127.0.0.1:4317';

test('uses the ecosystem design tokens and self-hosted fonts, with no outside requests', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith(ORIGIN)) external.push(r.url()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  const tokens = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (n: string) => css.getPropertyValue(n).trim();
    return { bg: v('--bg'), sidebar: v('--sidebar'), panel: v('--panel'), salmon: v('--salmon'), yellow: v('--yellow'), red: v('--red'), mint: v('--mint'), rPanel: v('--r-panel') };
  });
  // SCALE Media's values (client/src/styles/tokens.css, ARCHITECTURE.md §3)
  const lower = Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, v.toLowerCase()])); // the CSS minifier lowercases hex
  expect(lower).toEqual({ bg: '#0b0b0d', sidebar: '#141416', panel: '#19191d', salmon: '#f2a599', yellow: '#f4ed70', red: '#f16c63', mint: '#60d1be', rPanel: '28px' });
  await page.evaluate(() => document.fonts.ready);
  const fonts = await page.evaluate(() => ({
    body: getComputedStyle(document.body).fontFamily,
    h1: getComputedStyle(document.querySelector('h1')!).fontFamily,
    interLoaded: document.fonts.check('16px "Inter Variable"'),
    bricolageLoaded: document.fonts.check('44px "Bricolage Grotesque Variable"'),
  }));
  expect(fonts.body).toMatch(/^"Inter Variable"/);
  expect(fonts.h1).toMatch(/^"Bricolage Grotesque Variable"/);
  expect(fonts.interLoaded && fonts.bricolageLoaded).toBe(true);
  await expect(page.locator('.nav a.active')).toHaveCSS('background-color', 'rgb(242, 165, 153)'); // salmon active item
  expect(external).toEqual([]);
});

test('settings: change the time zone, then undo it', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('link', { name: /Profile & time/ }).click();
  const zone = page.getByLabel('Current time zone');
  await expect(zone).toHaveValue('America/New_York');
  await zone.selectOption('Europe/London');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').getByText('Saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Current time zone')).toHaveValue('Europe/London');
  await page.getByLabel('Current time zone').selectOption('Asia/Tokyo');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('status').getByText('Undone.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Current time zone')).toHaveValue('Europe/London');
});

test('devices list this browser, and backups list the startup snapshot', async ({ page }) => {
  await page.goto('/settings/devices');
  await expect(page.getByText('This device')).toBeVisible();
  await page.goto('/settings/backups');
  await expect(page.getByText('At start-up').first()).toBeVisible();
  await expect(page.getByText(/Not connected yet/)).toBeVisible();
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.getByText('You made it').first()).toBeVisible();
});

test('is installable, and opens offline from this device’s copy', async ({ page, context }) => {
  await page.goto('/');
  const manifest = await (await page.request.get('/manifest.webmanifest')).json();
  expect(manifest).toMatchObject({ name: 'Ash Tasks', display: 'standalone', start_url: '/' });
  for (const icon of manifest.icons as { src: string }[]) expect((await page.request.get(icon.src)).ok()).toBe(true);
  // wait for the service worker to take control
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await expect(page.locator('.me-card .sync')).toHaveText('All saved');

  await context.setOffline(true);
  await page.reload();
  // the app opens with this device's copy, and says it's offline
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(page.locator('.me-card .sync')).toContainText('Offline');
  // back online: it reconnects by itself (no button press needed)
  await context.setOffline(false);
  await expect(page.locator('.me-card .sync')).toHaveText('All saved');
});
