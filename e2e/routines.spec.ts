// Desktop, Phase 2: routines end to end on the production build, using your
// communication schedule. Set up Texts, WhatsApp and iMessage at 10 AM and
// 10 PM (one form, three routines in a Messages group) and email once a day;
// tick platforms on Today's session card; check a WhatsApp reply stays owed;
// tick one offline; tick the same one from two devices; see Upcoming stay calm;
// make a goal and a bill; pause and resume; and read the history. Last (Phase
// 3): a schedule change that drops today's open one, kept as an ordinary task.
//
// The account's zone is set so it's mid-morning there whenever this runs, so
// the morning session is open.
import { expect, test, type Page } from '@playwright/test';
import { morningZone, saved, setZone } from './helpers';

const session = (page: Page, label: RegExp) => page.locator('main').getByRole('region', { name: label });

test.describe.configure({ mode: 'serial' });

test('your messages: three platforms twice a day in one go, email once a day', async ({ page }) => {
  await page.goto('/');
  await setZone(page, morningZone());
  await page.goto('/routines');
  await expect(page.getByText('No routines yet')).toBeVisible();
  await page.getByRole('link', { name: /Messages/ }).click();

  // the preset fills in your schedule and picks Texts, WhatsApp and iMessage
  await expect(page.getByRole('radio', { name: 'Messages' })).toHaveAttribute('aria-checked', 'true');
  for (const p of ['Texts', 'WhatsApp', 'iMessage']) await expect(page.getByRole('button', { name: p })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('status').filter({ hasText: 'Every day at 10 AM and 10 PM' })).toBeVisible();
  // the preview shows exactly what Today will: this morning's (open now) and tonight's
  const preview = page.getByRole('complementary').getByRole('listitem');
  await expect(preview.first()).toContainText('10 AM · Morning · until 1 PM');
  await expect(preview.nth(1)).toContainText('10 PM · Evening');
  await page.getByRole('button', { name: 'Make 3 routines' }).click();
  await expect(page).toHaveURL(/\/routines$/);
  await expect(page.getByRole('status').filter({ hasText: 'Made 3 routines' })).toContainText('Made 3 routines: Texts, WhatsApp, iMessage');
  const group = page.getByRole('region', { name: 'Messages' });
  await expect(group.getByRole('link')).toHaveCount(3);

  // email: once a day, any time
  await page.goto('/routines/new?preset=communication');
  for (const p of ['Texts', 'WhatsApp', 'iMessage']) await page.getByRole('button', { name: p }).click();
  await page.getByRole('button', { name: 'Email' }).click();
  await page.getByRole('textbox', { name: 'When' }).fill('every day');
  await expect(page.getByRole('status').filter({ hasText: /^Every day$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Make the routine' }).click();
  await expect(group.getByRole('link')).toHaveCount(4);
  await expect(group.getByRole('link', { name: /Email/ })).toContainText('Every day');
  await saved(page);
});

test('Today: one card per session, a tick per platform; replies stay owed', async ({ page }) => {
  await page.goto('/inbox');
  await page.keyboard.press('q');
  await page.getByRole('textbox', { name: 'New task' }).fill('Reply to Sam on whatsapp about Saturday');
  await page.getByRole('textbox', { name: 'New task' }).press('Enter');
  await page.keyboard.press('Escape');

  await page.goto('/');
  const morning = session(page, /^Messages, Morning/);
  await expect(morning).toBeVisible();
  // each platform is a tick (a toggle button) in the session's card
  await expect(morning.locator('.tick-chip')).toHaveCount(3);
  await expect(session(page, /^Messages, Any time/)).toBeVisible(); // email
  await expect(morning).toContainText('0 of 3');
  await morning.getByRole('button', { name: /^WhatsApp, Morning/ }).click();
  await expect(morning.getByRole('button', { name: /^WhatsApp, Morning/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(morning).toContainText('1 of 3');
  // the morning and the evening are separate: tonight's WhatsApp is still to do
  await page.goto('/routines');
  await page.getByRole('link', { name: /^WhatsApp/ }).click();
  const coming = page.getByRole('region', { name: 'Coming up' });
  await expect(coming.getByRole('listitem').first()).toContainText('Evening');
  // the WhatsApp check never completes the WhatsApp reply
  await page.goto('/communications');
  const owed = page.getByRole('region', { name: 'Replies you owe' });
  await expect(owed.getByRole('listitem', { name: /Reply to Sam/ })).toBeVisible();
  await expect(page.getByRole('region', { name: /^Messages, Morning/ })).toContainText('1 of 3');
  await saved(page);
});

test('ticked offline, saved when back; the same tick from two devices is one occurrence', async ({ page, browser, context }) => {
  await page.goto('/');
  const morning = session(page, /^Messages, Morning/);
  await expect(morning).toBeVisible();
  await context.setOffline(true);
  await morning.getByRole('button', { name: /^iMessage, Morning/ }).click();
  await expect(morning.getByRole('button', { name: /^iMessage, Morning/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.me-card .sync')).toContainText('Offline');

  // meanwhile, a second device ticks Texts and (racing) iMessage too
  const other = await browser.newContext({ storageState: 'test-results/state.json' });
  const p2 = await other.newPage();
  await p2.goto('/');
  const m2 = session(p2, /^Messages, Morning/);
  await m2.getByRole('button', { name: /^Texts, Morning/ }).click();
  await m2.getByRole('button', { name: /^iMessage, Morning/ }).click();
  await saved(p2);

  await context.setOffline(false);
  await saved(page);
  await page.reload();
  // all three done: the session folds away with what's finished today
  await page.getByRole('button', { name: /Finished today/ }).click();
  await expect(morning).toContainText('3 of 3');
  // one row per platform for this morning, however many devices ticked it
  const ws = await (await page.request.get('/api/sync')).json() as { tasks: { title: string; occurrenceKey: string | null; status: string }[] };
  const imessage = ws.tasks.filter((t) => t.title === 'iMessage' && t.occurrenceKey?.endsWith('T10:00'));
  expect(imessage).toHaveLength(1);
  expect(imessage[0]!.status).toBe('done');
  await other.close();
});

test('a goal, a bill, Upcoming kept calm, and pausing with something open', async ({ page }) => {
  await page.goto('/routines/new?preset=habit');
  await page.getByRole('textbox', { name: 'Name' }).fill('Gym');
  await page.getByRole('textbox', { name: 'When' }).fill('4 times a week');
  await expect(page.getByRole('status').filter({ hasText: /4 times a week/i })).toBeVisible();
  await page.getByRole('button', { name: 'Make the routine' }).click();
  await expect(page.getByRole('heading', { name: 'Gym' })).toBeVisible();

  await page.goto('/routines/new?preset=bill');
  await page.getByRole('textbox', { name: 'Name' }).fill('Rent');
  await page.getByRole('textbox', { name: 'When' }).fill('monthly on the 1st');
  await page.getByRole('button', { name: /More options/ }).click();
  await expect(page.getByRole('radio', { name: /Carry each forward/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Make the routine' }).click();
  await expect(page.getByRole('heading', { name: 'Rent' })).toBeVisible();

  // Today: the gym goal counts up; it isn't done until the fourth
  await page.goto('/');
  const gym = page.locator('main').getByRole('listitem', { name: /^Gym/ });
  await gym.getByRole('button', { name: /Add one to Gym/ }).click();
  await expect(gym).toContainText('1 of 4');

  // Upcoming: the daily ones are one line, not on every day
  await page.goto('/upcoming');
  await expect(page.getByRole('button', { name: /Every day · Texts, WhatsApp, iMessage, Email/ })).toBeVisible();
  await expect(page.locator('main').getByText('Texts', { exact: true })).toHaveCount(0);

  // pause Texts while this morning's is done: nothing changes in its history, tonight's isn't owed
  await page.goto('/routines');
  await page.getByRole('link', { name: /^Texts/ }).click();
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('dialog', { name: 'Pause this routine' }).getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByText(/Paused until you resume/).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Coming up' })).toContainText('Nothing while it’s paused.');
  await page.getByRole('button', { name: 'Resume' }).first().click();
  await expect(page.getByRole('region', { name: 'Coming up' }).getByRole('listitem').first()).toContainText('Evening');
  await saved(page);
});

test('a schedule change that drops an open one offers to keep it as an ordinary task', async ({ page }) => {
  await page.goto('/');
  const zone = morningZone();
  await setZone(page, zone);
  await page.goto('/routines/new?preset=habit');
  await page.getByRole('textbox', { name: 'Name' }).fill('Glasses of water');
  await page.getByRole('textbox', { name: 'When' }).fill('every day 8 times a day');
  await page.getByRole('button', { name: 'Make the routine' }).click();
  await expect(page.getByRole('heading', { name: 'Glasses of water' })).toBeVisible();
  // today's: one glass so far (open, with progress)
  await page.goto('/');
  const water = page.locator('main').getByRole('listitem', { name: 'Glasses of water' });
  await water.getByRole('button', { name: 'Add one to Glasses of water' }).click();
  await expect(water).toContainText('1 of 8');
  await saved(page);
  // the routine moves to another weekday: today's isn't in the new schedule
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const today = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: zone }).format(new Date()).toLowerCase();
  const other = days[(days.indexOf(today) + 1) % 7]!;
  await page.goto('/routines');
  await page.getByRole('link', { name: /^Glasses of water/ }).click();
  await page.getByRole('link', { name: 'Edit' }).click();
  await page.getByRole('textbox', { name: 'When' }).fill(`every ${other} 8 times a day`);
  const keep = page.getByRole('group', { name: 'This open one isn’t in the new schedule' });
  await expect(keep).toBeVisible();
  await keep.getByRole('checkbox', { name: /^Keep .* as a task$/ }).check();
  await page.getByRole('button', { name: 'Save' }).click();
  await saved(page);
  // it's an ordinary task now, still on Today, ticked like any other
  await page.goto('/');
  await expect(page.locator('main').getByRole('listitem', { name: 'Glasses of water' }).getByRole('button', { name: 'Mark done: Glasses of water' })).toBeVisible();
  const ws = await (await page.request.get('/api/sync')).json() as { tasks: { title: string; kind: string; routineId: number | null; completedAt: string | null }[] };
  expect(ws.tasks.filter((t) => t.title === 'Glasses of water' && !t.completedAt).map((t) => t.kind)).toEqual(['task']);
});
