// Desktop, Phase 6, without Google (that's google.spec.ts): a dentist's
// appointment and the tasks for it, the appointment moved and what you're asked
// about it; time blocked for a task by dragging, moved by dragging and with the
// keyboard, done and removed (the task stays); what's shown; a day's capacity
// (known time apart from estimates, nothing invented); and blocking time from a
// task's own detail.
import { logicalDate } from '../shared/time/logicalday';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { CSRF_HEADER } from '../shared/api';
import { addDays } from '../shared/time/civil';
import { saved, setZone } from './helpers';

test.describe.configure({ mode: 'serial' });

const ZONE = 'America/New_York';
// the app's day (it rolls over at 4 AM), so the tests agree with it whatever the time
const today = () => logicalDate(new Date(), ZONE);
/** a Wednesday about two weeks out (so nothing about "now" moves the grid) */
const wednesday = () => { let d = addDays(today(), 14); while (new Date(`${d}T12:00:00Z`).getUTCDay() !== 3) d = addDays(d, 1); return d; };
const PX = 48 / 60;

async function ops(page: Page, ...list: Record<string, unknown>[]) {
  const r = await page.request.post('/api/ops', { data: { ops: list.map((o) => ({ id: randomUUID(), ...o })) }, headers: { [CSRF_HEADER]: '1' } });
  const j = await r.json() as { results: { ok: boolean; tasks?: { id: number }[]; events?: { id: number }[]; error?: unknown }[] };
  for (const x of j.results) expect(x.ok, JSON.stringify(x.error)).toBe(true);
  return j.results;
}
const sheet = (page: Page) => page.locator('dialog[open]');
const region = (page: Page, name: string) => page.locator('main').getByRole('region', { name, exact: true });

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: 'test-results/state.json' });
  await page.goto('/');
  await setZone(page, ZONE);
  await page.close();
});

test('a dentist’s appointment, the tasks for it, and what you’re asked when it moves', async ({ page }) => {
  const day = wednesday();
  await page.goto(`/calendar?view=week&date=${day}`);
  await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  for (const v of ['Day', 'Week', 'Month', 'Agenda']) await expect(page.getByRole('group', { name: 'View' }).getByRole('button', { name: v })).toBeVisible();

  // a new appointment, made here
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await sheet(page).getByRole('tab', { name: 'Appointment' }).click();
  await sheet(page).getByLabel('What', { exact: true }).fill('Dentist');
  await sheet(page).getByLabel('Day', { exact: true }).fill(day);
  await sheet(page).getByLabel('From', { exact: true }).fill('14:00');
  await sheet(page).getByLabel('To', { exact: true }).fill('15:00');
  await sheet(page).getByRole('textbox', { name: /^Where/ }).fill('12 High St');
  await sheet(page).getByRole('button', { name: 'Add the appointment' }).click();

  // it opens, ready for the tasks it needs: documents two days before, leave 30 minutes before
  await expect(sheet(page).getByRole('heading', { name: 'Dentist' })).toBeVisible();
  await expect(sheet(page)).toContainText('2 PM – 3 PM');
  await sheet(page).getByLabel('Add a task for it').fill('Prepare the insurance documents');
  await sheet(page).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('status').getByText('Added “Prepare the insurance documents” for “Dentist”')).toBeVisible();
  await sheet(page).getByLabel('Add a task for it').fill('Leave for the dentist');
  await sheet(page).getByRole('radio', { name: '30 min before' }).click();
  await sheet(page).getByRole('button', { name: 'Add', exact: true }).click();
  const links = sheet(page).locator('.cal-link');
  await expect(links).toHaveCount(2);
  await expect(links.filter({ hasText: 'Prepare the insurance documents' })).toContainText('Due 2 days before');
  await expect(links.filter({ hasText: 'Leave for the dentist' })).toContainText('Planned for 30 min before');
  await expect(links.first()).toContainText('If it moves: ask me first');
  await sheet(page).getByRole('button', { name: 'Close' }).click();
  await saved(page);

  // on the week: the appointment, the trip there at 1:30, the documents due Monday
  await expect(page.getByRole('button', { name: /^Appointment: Dentist, 2 PM – 3 PM/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Prep and follow-up: Leave for the dentist, 1:30 PM/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Deadline: Prepare the insurance documents, All day/ })).toBeVisible();

  // the dentist moves to Thursday: nothing moves by itself; you're asked about each
  await page.getByRole('button', { name: /^Appointment: Dentist/ }).click();
  await sheet(page).getByRole('button', { name: 'Edit' }).click();
  await sheet(page).getByLabel('Day', { exact: true }).fill(addDays(day, 1));
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await sheet(page).getByRole('button', { name: 'Close' }).click();
  const asked = region(page, 'Appointments that changed');
  await expect(asked.locator('.cal-q')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Prep and follow-up: Leave for the dentist, 1:30 PM/ })).toBeVisible(); // still where it was
  await asked.locator('.cal-q').filter({ hasText: 'Leave for the dentist' }).getByRole('button', { name: 'Move it' }).click();
  await asked.locator('.cal-q').filter({ hasText: 'Prepare the insurance documents' }).getByRole('button', { name: 'Leave it' }).click();
  await expect(asked).toHaveCount(0);
  await saved(page);
  const thu = new Date(`${addDays(day, 1)}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  await expect(page.getByRole('group', { name: new RegExp(thu) }).getByRole('button', { name: /Leave for the dentist, 1:30 PM/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Deadline: Prepare the insurance documents/ })).toHaveCount(1); // left where it was, as you said
});

test('time blocked for a task by dragging; moved by dragging and with the keyboard; done; removed, and the task stays', async ({ page }) => {
  const day = wednesday();
  await ops(page, { type: 'task.create', key: randomUUID(), fields: { title: 'Write the quarterly report', scheduledDate: day, estimateMin: 90, status: 'open' } },
    { type: 'task.create', key: randomUUID(), fields: { title: 'Sort the receipts', scheduledDate: day, status: 'open' } });
  await page.goto(`/calendar?view=day&date=${day}`);
  const col = page.locator('.cal-col').first();
  await page.locator('.cal-scroll').evaluate((el) => { el.scrollTop = 9 * 48; });
  const box = (await col.boundingBox())!;
  // drag across 10:00–11:30
  await page.mouse.move(box.x + 40, box.y + 600 * PX + 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 650 * PX, { steps: 4 });
  await page.mouse.move(box.x + 40, box.y + 690 * PX, { steps: 4 });
  await page.mouse.up();
  await expect(sheet(page).getByRole('heading', { name: 'Block time' })).toBeVisible();
  await sheet(page).getByPlaceholder('Which task is this time for?').fill('quarterly');
  await sheet(page).getByPlaceholder('Which task is this time for?').press('Enter');
  await expect(sheet(page).getByLabel('For', { exact: true })).toHaveValue('90');
  await expect(sheet(page).getByLabel('From', { exact: true })).toHaveValue('10:00');
  await sheet(page).getByRole('button', { name: 'Block it' }).click();
  const block = page.getByRole('button', { name: /^Time block: Write the quarterly report/ });
  await expect(block).toHaveAccessibleName(/10 AM – 11:30 AM/);
  await saved(page);

  // a second block for the same task (the task isn't copied)
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await sheet(page).getByPlaceholder('Which task is this time for?').fill('quarterly');
  await sheet(page).getByPlaceholder('Which task is this time for?').press('Enter');
  await sheet(page).getByLabel('From', { exact: true }).fill('15:00');
  await sheet(page).getByLabel('For', { exact: true }).selectOption('30');
  await sheet(page).getByRole('button', { name: 'Block it' }).click();
  await expect(page.getByRole('button', { name: /^Time block: Write the quarterly report/ })).toHaveCount(2);

  // dragged an hour later
  const first = page.getByRole('button', { name: /^Time block: Write the quarterly report, 10 AM/ });
  const b = (await first.boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + 10);
  await page.mouse.down();
  await page.mouse.move(b.x + 20, b.y + 10 + 30 * PX, { steps: 4 });
  await page.mouse.move(b.x + 20, b.y + 10 + 60 * PX, { steps: 4 });
  await page.mouse.up();
  const moved = page.getByRole('button', { name: /^Time block: Write the quarterly report, 11 AM – 12:30 PM/ });
  await expect(moved).toBeVisible();
  // and a quarter hour later with the keyboard
  await moved.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.getByRole('button', { name: /^Time block: Write the quarterly report, 11:15 AM – 12:45 PM/ })).toBeVisible();
  await expect(page.getByRole('status').getByText('Moved the block for “Write the quarterly report”').first()).toBeVisible();

  // the day's time: blocked (known) apart from estimated; a task with no estimate is named, never sized
  const side = page.getByRole('complementary', { name: 'This day’s time' });
  await expect(side.locator('.cal-cap-nums')).toContainText('Blocked2 h');
  await expect(side).toContainText('1 task with no estimate isn’t counted: “Sort the receipts”');

  // done: its time is recorded on the task, the task stays open
  await page.getByRole('button', { name: /^Time block: Write the quarterly report, 11:15 AM/ }).click();
  await expect(sheet(page).getByText('A block done doesn’t finish the task')).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Block done' }).click();
  await expect(page.getByRole('status').getByText('Block done, its time recorded: “Write the quarterly report”')).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Remove the block' }).click();
  await expect(page.getByRole('status').getByText('Removed the block for “Write the quarterly report” (the task stays)')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Time block: Write the quarterly report/ })).toHaveCount(1);
  await saved(page);
  const sync = await (await page.request.get('/api/sync')).json() as { tasks: { title: string; status: string; trackedMin: number; deletedAt: string | null }[] };
  expect(sync.tasks.find((t) => t.title === 'Write the quarterly report')).toMatchObject({ status: 'open', trackedMin: 90, deletedAt: null });
});

test('Show hides a kind or a calendar; the week, month and agenda show the same things', async ({ page }) => {
  const day = wednesday();
  await page.goto(`/calendar?view=week&date=${day}`);
  await expect(page.getByRole('button', { name: /^Time block:/ })).toHaveCount(1);
  await page.getByRole('button', { name: /^Show/ }).click();
  await page.getByRole('dialog', { name: 'What the calendar shows' }).getByLabel('Time blocks').uncheck();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Time block:/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Show \(6 of 7\)/ })).toBeVisible();
  await page.getByRole('button', { name: /^Show/ }).click();
  await page.getByRole('dialog', { name: 'What the calendar shows' }).getByLabel('Time blocks').check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Time block:/ })).toHaveCount(1);

  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).click();
  await expect(page.getByRole('grid', { name: 'Month' }).getByRole('button', { name: /^Appointment: 2 PM Dentist, 2 PM – 3 PM/ })).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Agenda' }).click();
  await expect(page.locator('.cal-row.k-appointments', { hasText: 'Dentist' })).toBeVisible();
  // ← and → step through, T comes back
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(new RegExp(`date=${addDays(day, 14)}`));
  await page.keyboard.press('t');
  await expect(page).toHaveURL(new RegExp(`date=${today()}`));
});

test('from a task’s own detail: block time for it, and see it there', async ({ page }) => {
  const [made] = await ops(page, { type: 'task.create', key: randomUUID(), fields: { title: 'Plan the trip to Lisbon', status: 'open', estimateMin: 60 } });
  await page.goto(`/tasks?task=${made!.tasks![0]!.id}`);
  const detail = page.locator('.detail');
  await expect(detail.getByRole('textbox', { name: 'Title' })).toHaveValue('Plan the trip to Lisbon');
  await detail.getByRole('button', { name: 'More', exact: true }).click();
  await detail.getByRole('button', { name: 'Calendar', exact: true }).click();
  await detail.getByRole('button', { name: 'Block time' }).click();
  await expect(sheet(page).locator('.cal-chosen')).toContainText('Plan the trip to Lisbon');
  await sheet(page).getByLabel('Day', { exact: true }).fill(wednesday());
  await sheet(page).getByLabel('From', { exact: true }).fill('09:00');
  await sheet(page).getByRole('button', { name: 'Block it' }).click();
  await expect(detail.locator('.detail-cal-row')).toContainText('9 AM – 10 AM');
  await expect(detail).toContainText('1 h blocked of about 1 h needed');
});

test('readable offline from this device’s copy; the calendar in Today, the Overview and the end of the day', async ({ page, context }) => {
  // all-day appointments today and tomorrow (all day, so whatever time the test runs they're "today" and "tomorrow")
  await ops(page,
    { type: 'event.create', key: randomUUID(), fields: { title: 'Sofa delivery', allDay: true, startDate: today(), endDate: addDays(today(), 1), tz: ZONE } },
    { type: 'event.create', key: randomUUID(), fields: { title: 'Physio', allDay: true, startDate: addDays(today(), 1), endDate: addDays(today(), 2), tz: ZONE } });
  await page.goto('/');
  const lane = page.locator('#lane-calendar');
  await expect(lane).toContainText('On your calendar');
  await expect(lane.locator('.cal-digest')).toContainText('Sofa delivery');
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'This week’s time' })).toBeVisible();
  await expect(page.locator('.mini-list').filter({ hasText: 'Physio' })).toContainText('Appointment');
  await page.goto('/review');
  await expect(page.getByRole('region', { name: 'Tomorrow on your calendar' })).toContainText('Physio');

  // offline: the calendar reads from this device's copy
  await page.goto(`/calendar?view=week&date=${wednesday()}`);
  await expect(page.getByRole('button', { name: /^Appointment: Dentist/ })).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Agenda' }).click();
  await expect(page.locator('.cal-row.k-appointments', { hasText: 'Dentist' })).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).click();
  await expect(page.getByRole('grid', { name: 'Month' }).getByRole('button', { name: /^Appointment: 2 PM Dentist, 2 PM – 3 PM/ })).toBeVisible();
  await context.setOffline(false);
});

test('the weekly review’s calendar step: next week’s appointments, each day’s load, and the preparation still to do', async ({ page }) => {
  const day = addDays(today(), 3);
  const [ev] = await ops(page, { type: 'event.create', key: randomUUID(), fields: { title: 'Boiler service', allDay: true, startDate: day, endDate: addDays(day, 1), tz: ZONE } });
  const [t] = await ops(page, { type: 'task.create', key: randomUUID(), fields: { title: 'Clear the cupboard under the stairs', estimateMin: 30 } });
  await ops(page, { type: 'link.create', key: randomUUID(), taskRef: t!.tasks![0]!.id, eventRef: ev!.events![0]!.id,
    fields: { relation: 'prep', offset: { kind: 'local', days: -1, time: null }, moves: ['deadline'], onMove: 'ask' }, apply: true });
  await page.goto('/review/week');
  await expect(page.getByRole('heading', { name: 'Weekly review', level: 1 })).toBeVisible();
  await page.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Next week on your calendar/ }).click();
  const step = page.locator('main').getByRole('region', { name: 'Next week on your calendar' });
  await expect(step).toContainText('Boiler service');
  await expect(step).toContainText('Preparation for the week’s appointments');
  await expect(step).toContainText('Clear the cupboard under the stairs');
  await expect(step.locator('.cal-load').first()).toBeVisible();
  await expect(step.getByRole('link', { name: 'Open the week' })).toHaveAttribute('href', new RegExp(`view=week&date=${addDays(today(), 1)}`));
  await page.screenshot({ path: 'test-results/weekly-review-calendar.png', fullPage: true });
});
