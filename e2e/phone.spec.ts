// Phone (390 px): the tab bar, no sideways scroll, and 44 px touch targets.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { morningZone, noSidewaysScroll, saved, setZone } from './helpers';

test('every page fits the phone, with a thumb-reach tab bar', async ({ page }) => {
  for (const path of ['/', '/inbox', '/upcoming', '/tasks', '/projects', '/areas', '/people', '/archive', '/settings', '/settings/profile', '/settings/navigation',
    '/settings/security', '/settings/devices', '/settings/tokens', '/settings/backups', '/whats-new', '/routines', '/routines/new',
    '/routines/new?preset=communication', '/communications', '/focus', '/overview', '/review', '/waiting', '/notifications', '/settings/notifications', '/settings/this-device', '/commitments', '/archive?view=projects', '/templates', '/templates/starters/travel',
    '/calendar?view=day', '/calendar?view=week', '/calendar?view=month', '/calendar?view=agenda', '/settings/calendar',
    '/suggestions', '/capture', '/ask', '/insights', '/settings/ai', '/review/week',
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

// a task's row in the lists (on Today, the last one: its copy in Your day at the top comes first)
const row = (page: Page, title: string) => page.locator('main').getByRole('listitem', { name: title }).last();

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
  // mid-morning where you are, so the morning session is on Today whichever specs ran before
  await setZone(page, morningZone());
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
  await expect(page.locator('h1')).toHaveText('Routines'); // it loads on its own, so wait before asking whether it's empty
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

test('a project as a Board, a Timeline, a template preview and the weekly review on a phone: Move instead of drag, long-press to select, and everything fits', async ({ page }) => {
  const big = async (l: Locator) => {
    const b = (await l.boundingBox())!;
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(b.width).toBeGreaterThanOrEqual(44);
  };
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().tap();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Set up the flat');
  await page.getByRole('textbox', { name: 'Project name' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Set up the flat');
  const capture = page.locator('main .project-head').getByRole('textbox', { name: 'New task' });
  for (const t of ['Book the movers', 'Set up internet', 'Buy curtains']) { await capture.fill(t); await capture.press('Enter'); }
  await saved(page);
  await noSidewaysScroll(page);

  // the Board: one column at a time to swipe through, and the Move menu instead of dragging
  await page.getByRole('radio', { name: 'Board' }).tap();
  await page.getByRole('combobox', { name: 'Columns by' }).selectOption('status');
  await noSidewaysScroll(page);
  const col = (name: string) => page.locator('main .board-col').filter({ has: page.getByRole('heading', { name, exact: true }) });
  await expect(col('To do').locator('.board-card')).toHaveCount(3);
  const move = page.getByRole('button', { name: 'Move Book the movers' });
  await big(move);
  await move.tap();
  const to = page.getByRole('menuitem', { name: 'Move to Doing' });
  await big(to);
  await to.tap();
  await expect(col('Doing')).toContainText('Book the movers');
  // a card added in a column lands there
  await big(col('Doing').getByRole('button', { name: 'Add a card' }));
  await col('Doing').getByRole('button', { name: 'Add a card' }).tap();
  await col('Doing').getByRole('textbox', { name: 'New card in Doing' }).fill('Measure the windows');
  await col('Doing').getByRole('textbox', { name: 'New card in Doing' }).press('Enter');
  await expect(col('Doing').locator('.board-card')).toHaveCount(2);
  // a long press selects a card, and the selection's bar edits them together
  for (const title of ['Set up internet', 'Buy curtains']) {
    const c = page.locator('main .board-card').filter({ hasText: title });
    await c.dispatchEvent('pointerdown', { pointerType: 'touch' });
    await page.waitForTimeout(600);
    await c.dispatchEvent('pointerup', { pointerType: 'touch' });
  }
  const bar = page.getByRole('toolbar', { name: '2 selected' });
  await expect(bar).toBeVisible();
  await noSidewaysScroll(page);
  await bar.getByRole('button', { name: 'Tomorrow' }).tap();
  await expect(bar).toBeHidden();
  await saved(page);

  // the Timeline: the two planned for tomorrow are on it; tasks without dates are listed apart, never given made-up ones
  await page.getByRole('radio', { name: 'Timeline' }).tap();
  for (const title of ['Set up internet', 'Buy curtains']) await expect(page.locator(`main [aria-label^="${title}:"]`)).toBeAttached();
  // tomorrow's dot sits just after the today line (the label column is narrower on a phone; the line must follow it)
  const line = (await page.locator('main .tl-today').boundingBox())!;
  const dot = (await page.locator('main [aria-label^="Buy curtains:"]').boundingBox())!;
  const gap = dot.x + dot.width / 2 - (line.x + line.width / 2);
  expect(gap).toBeGreaterThan(0);
  expect(gap).toBeLessThan(40); // a day is 18 px at the default zoom
  const undated = page.locator('main').getByRole('region', { name: 'No dates yet' });
  await expect(undated).toContainText('Book the movers');
  await expect(undated).not.toContainText('Buy curtains');
  await noSidewaysScroll(page);

  // saved as a template, and its preview before making a project from it
  await page.getByRole('button', { name: 'Project actions' }).tap();
  await page.getByRole('menuitem', { name: 'Save it as a template…' }).tap();
  await page.getByRole('textbox', { name: 'Name' }).fill('Moving flat');
  await page.getByRole('button', { name: 'Save the template' }).tap();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Moving flat');
  await noSidewaysScroll(page);
  await saved(page);
  await page.getByRole('link', { name: 'Make a project' }).tap();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Make a project');
  await noSidewaysScroll(page);
  await expect(page.locator('.plan-list li')).toHaveCount(4);
  await big(page.getByRole('button', { name: 'Make the project' }));

  // the weekly review, a step at a time
  await page.goto('/review/week');
  await expect(page.getByRole('heading', { name: 'Weekly review', level: 1 })).toBeVisible();
  await noSidewaysScroll(page);
  for (const s of await page.getByRole('navigation', { name: 'Steps' }).getByRole('button').all()) expect((await s.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const next = page.getByRole('button', { name: /^Next:/ });
  await big(next);
  await next.tap();
  await noSidewaysScroll(page);
});

test('a project’s List on a phone: each row has a Move button (no dragging needed) that moves it up, down or into a section', async ({ page }) => {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().tap();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Paint the bedroom');
  await page.getByRole('textbox', { name: 'Project name' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Paint the bedroom');
  const capture = page.locator('main .project-head').getByRole('textbox', { name: 'New task' });
  for (const t of ['Buy paint', 'Tape the edges']) { await capture.fill(t); await capture.press('Enter'); }
  await page.getByRole('button', { name: 'Add a section' }).tap();
  await page.getByRole('textbox', { name: 'Section name' }).fill('Weekend');
  await page.getByRole('textbox', { name: 'Section name' }).press('Enter');
  await page.getByRole('button', { name: 'Done', exact: true }).tap();
  await saved(page);
  await noSidewaysScroll(page);
  const loose = page.locator('main [aria-label="No section"]');
  const order = () => loose.locator('[data-order-row]').evaluateAll((rows) => rows.map((r) => r.getAttribute('aria-label')));
  const move = page.getByRole('button', { name: 'Move Tape the edges' });
  const b = (await move.boundingBox())!;
  expect(b.height).toBeGreaterThanOrEqual(44);
  expect(b.width).toBeGreaterThanOrEqual(44);
  await move.tap();
  await page.getByRole('menuitem', { name: 'Move up' }).tap();
  await expect.poll(order).toEqual(['Tape the edges', 'Buy paint']);
  await page.getByRole('button', { name: 'Move Buy paint' }).tap();
  await page.getByRole('menuitem', { name: 'Move to Weekend' }).tap();
  await expect(page.locator('main section[aria-label="Weekend"]').getByRole('listitem', { name: 'Buy paint' })).toBeVisible();
  await noSidewaysScroll(page);
});

test('the calendar on a phone: the week above the day, a tap on empty time makes something there, the week as a list, the month with dots, all thumb-sized', async ({ page }) => {
  // a quiet evening three weeks out (other tests leave routines in the mornings)
  const day = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
  await page.goto(`/calendar?view=day&date=${day}`);
  await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  // the week strip: seven days, each a 44 px target
  const strip = page.getByRole('group', { name: 'This week' });
  await expect(strip.getByRole('button')).toHaveCount(7);
  for (const b of await strip.getByRole('button').all()) await bigEnough(b);
  for (const b of await page.getByRole('group', { name: 'View' }).getByRole('button').all()) await bigEnough(b);
  await bigEnough(page.getByRole('button', { name: /^Previous/ }));
  await bigEnough(page.getByRole('button', { name: /^Next/ }));
  // tap empty time: a sheet to block it for a task, or make an appointment
  await page.locator('.cal-scroll').evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.scrollTop = 20 * 48; });
  const col = (await page.locator('.cal-col').first().boundingBox())!;
  await page.touchscreen.tap(col.x + col.width / 2, col.y + 21 * 48 + 10);
  const sheet = page.locator('dialog[open]');
  await expect(sheet.getByRole('heading', { name: 'Block time' })).toBeVisible();
  await expect(sheet.getByLabel('From', { exact: true })).toHaveValue('21:00');
  await sheet.getByRole('tab', { name: 'Appointment' }).tap();
  await sheet.getByLabel('What', { exact: true }).fill('Gym session');
  await sheet.getByRole('button', { name: 'Add the appointment' }).tap();
  await expect(sheet.getByRole('heading', { name: 'Gym session' })).toBeVisible();
  await noSidewaysScroll(page);
  await sheet.getByRole('button', { name: 'Close' }).tap();
  await saved(page);
  await expect(page.getByRole('button', { name: /^Appointment: Gym session, 9 PM – 10 PM/ })).toBeVisible();

  // the week: each day a list, with its free time
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Week' }).tap();
  await expect(page.locator('.cal-list-day')).toHaveCount(7);
  await expect(page.locator('.cal-row', { hasText: 'Gym session' })).toBeVisible();
  await bigEnough(page.locator('.cal-row', { hasText: 'Gym session' }));
  await noSidewaysScroll(page);

  // the month: dots, and the day you tap listed below
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).tap();
  const cells = page.getByRole('grid', { name: 'Month' }).getByRole('gridcell');
  for (const c of (await cells.all()).slice(0, 7)) await bigEnough(c);
  await expect(page.locator('.cal-list-day .cal-row', { hasText: 'Gym session' })).toBeVisible();
  await noSidewaysScroll(page);
});

async function bigEnough(l: Locator) {
  const b = await l.boundingBox();
  expect(b!.height).toBeGreaterThanOrEqual(44);
  expect(b!.width).toBeGreaterThanOrEqual(36);
}

test('capture text, suggestions and ask on a phone: everything fits, and every control is easy to tap', async ({ page }) => {
  await page.goto('/capture');
  await page.getByLabel('Text').fill(`From: Ken Moss
Subject: Slides

Can you review the slides by Thursday? I'll send the final numbers tomorrow. Please confirm the room before 3/4.`);
  await page.getByRole('button', { name: 'Read it' }).tap();
  await expect(page.locator('.cap-item')).toHaveCount(3);
  await noSidewaysScroll(page);
  for (const el of await page.locator('.cap-item .cap-check, .cap-actions .btn, .cap-flag .btn').all()) {
    const b = await el.boundingBox();
    if (b) expect(Math.max(b.height, b.width), await el.getAttribute('aria-label') ?? '').toBeGreaterThanOrEqual(22);
  }
  for (const el of await page.locator('.cap-actions .btn').all()) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: 'test-results/phase7-phone-capture.png', fullPage: true });
  await page.getByRole('button', { name: /^Add \d/ }).tap();
  await saved(page);

  await page.goto('/ask');
  await page.getByRole('button', { name: 'What should I prepare for tomorrow?' }).tap();
  await expect(page.getByRole('region', { name: 'What should I prepare for tomorrow?' })).toBeVisible();
  await noSidewaysScroll(page);

  await page.goto('/suggestions');
  await expect(page.locator('h1')).toHaveText('Suggestions');
  await noSidewaysScroll(page);
  for (const el of await page.locator('.sugg-actions .btn').all()) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: 'test-results/phase7-phone-suggestions.png', fullPage: true });

  await page.goto('/insights');
  await expect(page.locator('main').getByRole('region', { name: 'Finished, week by week', exact: true })).toBeVisible();
  await noSidewaysScroll(page);
  await page.screenshot({ path: 'test-results/phase7-phone-insights.png', fullPage: true });
});
