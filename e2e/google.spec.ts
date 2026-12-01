// Desktop, Phase 6, with Google: against the stand-in at 127.0.0.1:4318
// (e2e/fake-google-server.ts), never Google itself. Connecting (your code,
// then Google's consent), choosing calendars, events arriving, a furniture
// delivery a task is tied to moving in Google and what you're asked, a time
// block written to the Ash Tasks calendar and moved there, the page on a
// phone, and disconnecting. Mocked: the real-account checklist (docs/plan.md
// Phase 6 #11) is still the proof for Google itself.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { CSRF_HEADER } from '../shared/api';
import { addDays } from '../shared/time/civil';
import { noSidewaysScroll, saved, setZone } from './helpers';

test.describe.configure({ mode: 'serial' });

const ZONE = 'America/New_York';
const CSRF = { [CSRF_HEADER]: '1' };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date());
const control = async (page: Page, body: Record<string, unknown>) =>
  (await (await page.request.post('http://127.0.0.1:4318/__control', { data: body })).json()) as { app: { id: string; summary: string; start: { dateTime: string } }[] };
const updateNow = async (page: Page) => {
  const r = await page.request.post('/api/google/sync', { headers: CSRF, data: {} });
  expect(r.ok()).toBe(true);
  expect(((await r.json()) as { result: { status: string } }).result.status).toBe('ok');
};
const sheet = (page: Page) => page.locator('dialog[open]');

test('connecting Google Calendar: your code, Google’s consent, your calendars listed and your main one synced', async ({ page }) => {
  await page.goto('/');
  await setZone(page, ZONE);
  // a sensitive setting: confirmed with a code (a spare recovery code from setup)
  const codes = JSON.parse(readFileSync('test-results/recovery-codes.json', 'utf8')) as string[];
  expect((await page.request.post('/api/auth/reauth', { headers: CSRF, data: { code: codes[9] } })).ok()).toBe(true);

  await page.goto('/settings/calendar');
  const panel = page.getByRole('region', { name: 'Google Calendar' });
  await expect(panel.getByText('Beta', { exact: true })).toBeVisible();
  await expect(panel.getByText('can’t change')).toBeVisible();
  await panel.getByRole('button', { name: 'Connect Google Calendar' }).click();
  await expect(page).toHaveURL(/\/settings\/calendar$/);
  await expect(page.getByText('Google Calendar is connected.')).toBeVisible();
  const cals = page.getByRole('table', { name: 'Your Google calendars' });
  await expect(cals.getByRole('checkbox', { name: 'Sync me@example.com' })).toBeChecked();
  await expect(cals.getByRole('checkbox', { name: 'Sync Work' })).not.toBeChecked();
  await expect(cals.getByRole('row').filter({ hasText: 'Ash Tasks' })).toContainText('Where your time blocks go');

  await page.getByRole('button', { name: 'Update now' }).click();
  await expect(page.getByRole('status').getByText('Google Calendar is up to date.')).toBeVisible();
  // the Work calendar too
  await cals.getByRole('checkbox', { name: 'Sync Work' }).check();
  await saved(page);
  await page.getByRole('button', { name: 'Update now' }).click();
  await expect(page.getByRole('status').getByText('Google Calendar is up to date.').last()).toBeVisible();
});

test('Google’s events in the calendar; a furniture delivery with a task tied to it moves in Google, and you decide', async ({ page }) => {
  const delivery = addDays(today(), 3);
  await page.goto(`/calendar?view=week&date=${delivery}`);
  await expect(page.getByText(/Google Calendar \(me@example\.com\), updated/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Calendar event: Furniture delivery, 10 AM – 2 PM/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Calendar event: Team stand-up, 9:30 AM/ }).first()).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).click();
  await expect(page.getByRole('button', { name: /^Calendar event: Design conference/ }).first()).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Week' }).click();

  // a Google event is read-only here; tie a task to it
  await page.getByRole('button', { name: /^Calendar event: Furniture delivery/ }).click();
  await expect(sheet(page).getByText('Change it in Google Calendar; it updates here.')).toBeVisible();
  await expect(sheet(page).getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await sheet(page).getByLabel('Add a task for it').fill('Clear the hallway');
  await sheet(page).getByRole('radio', { name: 'The next day' }).click(); // a follow-up: check it all arrived
  await sheet(page).getByLabel('Add a task for it').fill('Measure the doorway');
  await sheet(page).getByRole('radio', { name: '2 days before' }).click();
  await sheet(page).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(sheet(page).locator('.cal-link')).toHaveCount(1);
  await sheet(page).getByRole('button', { name: 'Close' }).click();
  await saved(page);
  await expect(page.getByRole('button', { name: /^Appointment: Furniture delivery/ })).toBeVisible(); // a task is tied to it now

  // moved a day later in Google: nothing moves by itself; you're asked, and told once
  await control(page, { do: 'move-time', id: 'delivery', days: 4, from: '11:00', to: '15:00' });
  await updateNow(page);
  await page.reload();
  const asked = page.locator('main').getByRole('region', { name: 'Appointments that changed', exact: true });
  await expect(asked.locator('.cal-q')).toContainText('Measure the doorway');
  await asked.getByRole('button', { name: 'Move it' }).click();
  await expect(asked).toHaveCount(0);
  // (the notice about it is planned once, test/google.test.ts; sending it is the notification job's, which is off here)
});

test('a time block goes to the Ash Tasks calendar in Google; moved there, it moves here', async ({ page }) => {
  const day = addDays(today(), 2);
  const r = await page.request.post('/api/ops', { headers: CSRF, data: { ops: [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Assemble the wardrobe', scheduledDate: day, estimateMin: 120, status: 'open' } }] } });
  expect(r.ok()).toBe(true);
  await page.goto(`/calendar?view=day&date=${day}`);
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await sheet(page).getByPlaceholder('Which task is this time for?').fill('wardrobe');
  await sheet(page).getByPlaceholder('Which task is this time for?').press('Enter');
  await sheet(page).getByLabel('From', { exact: true }).fill('13:00');
  await expect(sheet(page).getByText('It goes to your Ash Tasks calendar in Google too.')).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Block it' }).click();
  await saved(page);
  await updateNow(page);
  const there = (await control(page, { do: 'state' })).app.filter((e) => e.summary === 'Assemble the wardrobe');
  expect(there.length).toBe(1);

  // moved to the evening in Google
  await control(page, { do: 'move-time', calendar: 'app', id: there[0]!.id, days: 2, from: '18:00', to: '20:00' });
  await updateNow(page);
  await page.reload();
  await expect(page.getByRole('button', { name: /^Time block: Assemble the wardrobe, 6 PM – 8 PM/ })).toBeVisible();
  await page.getByRole('button', { name: /^Time block: Assemble the wardrobe/ }).click();
  await expect(sheet(page).getByText('In your Ash Tasks calendar in Google.')).toBeVisible();
});

test('on a phone, Settings → Calendar fits; disconnecting revokes access and hides Google’s calendars, and your tasks stay', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings/calendar');
  await expect(page.getByRole('table', { name: 'Your Google calendars' })).toBeVisible();
  await noSidewaysScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('dialog', { name: 'Disconnect Google Calendar?' })).toContainText('revoked');
  await page.getByRole('dialog', { name: 'Disconnect Google Calendar?' }).getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('status').getByText('Google Calendar is disconnected, and its access revoked.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Google Calendar' })).toBeVisible();
  await page.goto(`/calendar?view=week&date=${addDays(today(), 3)}`);
  await expect(page.getByRole('button', { name: /Team stand-up/ })).toHaveCount(0);
  const sync = await (await page.request.get('/api/sync')).json() as { tasks: { title: string; deletedAt: string | null }[]; google: unknown };
  expect(sync.google).toBeNull();
  expect(sync.tasks.find((t) => t.title === 'Measure the doorway')).toMatchObject({ deletedAt: null });
});
