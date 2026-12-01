// Phone (390 px): the tab bar, no sideways scroll, and 44 px touch targets.
import { expect, test, type Page } from '@playwright/test';
import { noSidewaysScroll } from './helpers';

test('every page fits the phone, with a thumb-reach tab bar', async ({ page }) => {
  for (const path of ['/', '/inbox', '/upcoming', '/tasks', '/projects', '/areas', '/people', '/archive', '/settings', '/settings/profile', '/settings/navigation',
    '/settings/security', '/settings/devices', '/settings/tokens', '/settings/backups', '/whats-new', '/routines', '/routines/new',
    '/routines/new?preset=communication', '/communications', '/focus', '/overview', '/review', '/waiting', '/notifications', '/settings/notifications', '/settings/this-device', '/commitments', '/archive?view=projects',
    `/share?text=${encodeURIComponent('A long shared note with a link https://example.com/a/very/long/path/that/should/wrap/rather/than/scroll/sideways?q=1')}`]) {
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
  // four sections, and everything else under More
  await expect(tabs.getByRole('link')).toHaveCount(4);
  await tabs.getByRole('button', { name: 'More' }).tap();
  await page.getByRole('dialog', { name: 'Go to' }).getByRole('link', { name: 'Settings' }).tap();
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

const row = (page: Page, title: string) => page.locator('main').getByRole('listitem', { name: title });

test('capture with the + button, open a task full screen, and go back', async ({ page }) => {
  await page.goto('/');
  const fab = page.getByRole('button', { name: 'New task' }).last();
  const fb = (await fab.boundingBox())!;
  expect(fb.width).toBeGreaterThanOrEqual(44);
  await fab.tap();
  const box = page.getByRole('dialog', { name: 'Add a task' }).getByRole('textbox', { name: 'New task' });
  await box.fill('Text Sam the new address');
  await box.press('Enter');
  await page.getByRole('dialog', { name: 'Add a task' }).press('Escape');
  const r = row(page, 'Text Sam the new address');
  await expect(r).toBeVisible();
  const check = r.getByRole('button', { name: /Mark done/ });
  const cb = (await check.boundingBox())!;
  expect(cb.width).toBeGreaterThanOrEqual(44);
  expect(cb.height).toBeGreaterThanOrEqual(44);
  await r.tap();
  const panel = page.getByRole('complementary', { name: 'Task' });
  await expect(panel.getByRole('textbox', { name: 'Title' })).toHaveValue('Text Sam the new address');
  const pb = (await panel.boundingBox())!;
  expect(pb.width).toBe(390); // the whole screen
  await noSidewaysScroll(page);
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
});

test('a long press selects; the bulk bar moves several tasks at once', async ({ page }) => {
  await page.goto('/inbox');
  for (const t of ['Hang the mirror', 'Fix the squeaky door']) {
    await page.getByRole('button', { name: 'New task' }).last().tap();
    const box = page.getByRole('dialog', { name: 'Add a task' }).getByRole('textbox', { name: 'New task' });
    await box.fill(t);
    await box.press('Enter');
    await page.getByRole('dialog', { name: 'Add a task' }).press('Escape');
  }
  const longPress = async (title: string) => {
    await row(page, title).dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
    await page.waitForTimeout(600);
    await row(page, title).dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
  };
  await longPress('Hang the mirror');
  // with something selected, a tap selects too
  await row(page, 'Fix the squeaky door').tap();
  const bar = page.getByRole('toolbar', { name: '2 selected' });
  await expect(bar).toBeVisible();
  await noSidewaysScroll(page);
  await bar.getByRole('button', { name: 'Tomorrow' }).tap();
  await expect(page.getByRole('status').getByText('Moved to Tomorrow: 2 tasks')).toBeVisible();
  await expect(row(page, 'Hang the mirror')).toHaveCount(0);
  await page.goto('/upcoming');
  await expect(row(page, 'Fix the squeaky door')).toBeVisible();
});

test('routines on a phone: the editor, the session card and its ticks fit and are easy to hit', async ({ page }) => {
  await page.goto('/routines/new?preset=communication');
  await expect(page.locator('h1')).toHaveText('New routine');
  await noSidewaysScroll(page);
  for (const chip of await page.locator('.pchip, .day-picks button').all()) {
    const b = await chip.boundingBox();
    if (b) expect(b.height).toBeGreaterThanOrEqual(44);
  }
  // the save button stays within reach above the tab bar
  const save = page.getByRole('button', { name: /Make (3 routines|the routine)/ });
  await expect(save).toBeInViewport();
  await page.goto('/routines');
  if (await page.getByText('No routines yet').isVisible()) {
    await page.goto('/routines/new?preset=communication');
    await page.getByRole('button', { name: 'Make 3 routines' }).tap();
    await expect(page).toHaveURL(/\/routines$/);
  }
  await page.goto('/');
  const card = page.locator('main .session').first();
  await expect(card).toBeVisible();
  await noSidewaysScroll(page);
  for (const tick of await card.locator('.tick-chip').all()) {
    const b = await tick.boundingBox();
    expect(b!.height).toBeGreaterThanOrEqual(44);
    expect(b!.width).toBeGreaterThanOrEqual(44);
  }
});

test('a person, a project and an area on a phone: everything fits, and Nudge and notes are easy to use', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New task' }).first().tap();
  const box = page.getByRole('dialog', { name: 'Add a task' }).getByRole('textbox', { name: 'New task' });
  await box.fill('Ask @Rafa to bring the ladder follow up today +"Paint the hallway" ^Home');
  await box.press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.locator('.me-card .sync, .sync').first()).toBeAttached();
  await page.goto('/people');
  await page.getByRole('link', { name: /^Rafa/ }).first().tap();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Rafa');
  await noSidewaysScroll(page);
  const notes = page.locator('main').getByRole('region', { name: 'Notes', exact: true });
  await notes.getByRole('textbox', { name: 'New note' }).fill('Has a long ladder and a van.');
  await notes.getByRole('button', { name: 'Add' }).tap();
  await expect(notes).toContainText('Has a long ladder');
  await page.locator('main').getByRole('region', { name: 'Rafa owes you' }).getByRole('button', { name: 'Followed up' }).tap();
  const dlg = page.getByRole('dialog', { name: 'You followed up with Rafa' });
  await expect(dlg).toBeVisible();
  await noSidewaysScroll(page);
  for (const b of await dlg.getByRole('radio').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  await dlg.getByRole('button', { name: 'Save' }).tap();
  await page.goto('/projects');
  await page.getByRole('link', { name: /Paint the hallway/ }).first().tap();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Paint the hallway');
  await noSidewaysScroll(page);
  await page.goto('/areas');
  await page.getByRole('link', { name: /^Home/ }).first().tap();
  await noSidewaysScroll(page);
});
