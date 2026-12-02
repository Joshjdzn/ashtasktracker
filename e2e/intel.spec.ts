// Desktop, Phase 7: Today's briefing (what to do first, and why), a suggestion
// accepted, undone, dismissed with feedback, brought back and snoozed; pasted
// text read into proposals, edited, deselected and added as one change (and
// undone), offline too; questions answered from your records; insights with
// how each is counted and a CSV; time found for a task; Settings → AI with no
// provider. Screenshots for the report go to test-results/.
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

async function ops(page: Page, ...list: Record<string, unknown>[]) {
  const r = await page.request.post('/api/ops', { data: { ops: list.map((o) => ({ id: randomUUID(), ...o })) }, headers: { [CSRF_HEADER]: '1' } });
  const j = await r.json() as { results: { ok: boolean; tasks?: { id: number }[]; people?: { id: number }[]; error?: unknown }[] };
  for (const x of j.results) expect(x.ok, JSON.stringify(x.error)).toBe(true);
  return j.results;
}
const region = (page: Page, name: string) => page.locator('main').getByRole('region', { name, exact: true });

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: 'test-results/state.json' });
  await page.goto('/');
  await setZone(page, ZONE);
  const [p] = await ops(page, { type: 'person.create', key: randomUUID(), fields: { name: 'Priya Navarro' } });
  const priya = p!.people![0]!.id;
  await ops(page,
    { type: 'task.create', key: randomUUID(), fields: { title: 'Pay the water bill', deadlineDate: addDays(today(), -2), status: 'open' } },
    { type: 'task.create', key: randomUUID(), fields: { title: 'Send Priya the floor plans', deadlineDate: addDays(today(), -1), status: 'open', people: [{ personId: priya, role: 'promised_to' }] } },
    { type: 'task.create', key: randomUUID(), fields: { title: 'Quote for the fence', status: 'waiting', people: [{ personId: priya, role: 'waiting_on' }] } },
  );
  await page.close();
});

test('Today’s briefing: what to do first and why, and how the order works', async ({ page }) => {
  await page.goto('/');
  const brief = region(page, 'Your day');
  await expect(brief).toBeVisible();
  await expect(brief.getByText('Pay the water bill')).toBeVisible();
  await expect(brief.getByText('Can’t wait').first()).toBeVisible();
  await expect(brief.getByText('Overdue 2 days')).toBeVisible();
  await expect(brief.getByText('You promised Priya Navarro')).toBeVisible();
  await expect(brief.getByText('Hard deadline').first()).toBeVisible();
  await brief.getByRole('button', { name: 'How this is ordered' }).click();
  await expect(brief.getByText(/^Within each group: your priority first/)).toBeVisible();
  await page.screenshot({ path: 'test-results/phase7-today-briefing.png', fullPage: true });
});

test('a suggestion: accepted and undone, dismissed with a reason and brought back, snoozed', async ({ page }) => {
  await page.goto('/suggestions');
  const card = page.getByRole('article', { name: 'Your promise to Priya Navarro is overdue: “Send Priya the floor plans”' });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Finish it, or tell Priya Navarro where it stands and set a new date.');
  await page.screenshot({ path: 'test-results/phase7-suggestions.png', fullPage: true });

  // accept: its action, as one change, with Undo
  await card.getByRole('button', { name: 'New date: tomorrow' }).click();
  await expect(card).toBeHidden();
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(card).toBeVisible();
  await saved(page);

  // dismiss, saying it's already handled; it's set aside, and can come back
  await card.getByRole('button', { name: 'Dismiss, or say why' }).click();
  await page.getByRole('menuitem', { name: 'Dismiss: already handled' }).click();
  await expect(card).toBeHidden();
  await page.getByRole('button', { name: /^Show \d/ }).click();
  const aside = page.locator('.aside-row', { hasText: 'Send Priya the floor plans' });
  await expect(aside).toContainText('Dismissed · Already handled');
  await aside.getByRole('button', { name: 'Bring back' }).click();
  await expect(card).toBeVisible();

  // snooze until tomorrow
  await card.getByRole('button', { name: 'Not now' }).click();
  await page.getByRole('menuitem', { name: 'Tomorrow' }).click();
  await expect(card).toBeHidden();
  await expect(page.locator('.aside-row', { hasText: 'Send Priya the floor plans' })).toContainText('Snoozed until tomorrow');
  await saved(page);
});

test('capture text: proposals with their words, a two-way date settled, edited, one left out, added as one change and undone', async ({ page }) => {
  await page.goto('/capture');
  await page.getByLabel('Text').fill(`From: Priya Navarro
Subject: Garage

Hi! Could you send me the inventory by Friday? I'll book the skip for next Tuesday.
Please confirm the access code before 3/4. The movers come on Saturday at 8am.`);
  await page.getByRole('button', { name: 'Read it' }).click();
  const list = page.locator('.cap-list');
  await expect(list.locator('.cap-item')).toHaveCount(4);
  await expect(page.getByText('From Priya Navarro.')).toBeVisible();
  // each says where it came from, what was said and what was worked out
  const send = list.locator('.cap-item').filter({ has: page.locator('input[value="Send Priya the inventory"]') });
  await expect(send).toContainText('Asked by Priya Navarro');
  await expect(send.getByText('Could you send me the inventory by Friday?')).toBeVisible();
  // a date that reads two ways: choose one
  const code = list.locator('.cap-item').filter({ has: page.locator('input[value="Confirm the access code"]') });
  await expect(code).toContainText('“3/4” could be');
  await code.getByRole('button', { name: /Mar 4$/ }).click();
  await expect(code).not.toContainText('could be');
  await expect(code).toContainText(/Due \w{3}, Mar 4/);
  // edit a title; leave the appointment out
  await send.getByLabel('Title').fill('Send Priya the garage inventory');
  await list.locator('.cap-item').filter({ hasText: 'Movers' }).getByRole('checkbox').uncheck();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/phase7-capture-review.png', fullPage: true });
  await page.getByRole('button', { name: 'Add 3' }).click();
  await expect(page.getByRole('status').getByText('Added 3 tasks from captured text')).toBeVisible();
  await expect(page.getByRole('link', { name: 'See your Inbox' })).toBeVisible();
  // within the app (Undo is kept for this visit)
  await page.locator('.sidebar').getByRole('link', { name: 'All tasks' }).click();
  await expect(page.getByText('Send Priya the garage inventory')).toBeVisible();
  await expect(page.getByText('Priya: book the skip')).toBeVisible();
  await saved(page);
  // one Undo takes all three back
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByText('Send Priya the garage inventory')).toBeHidden();
  await expect(page.getByText('Priya: book the skip')).toBeHidden();
  await saved(page);
});

test('capture text offline: read and added on the device, saved when back online', async ({ page, context }) => {
  await page.goto('/capture');
  await expect(page.getByLabel('Text')).toBeVisible();
  await context.setOffline(true);
  await page.getByLabel('Text').fill('- order the tiles by Friday\n- call the electrician');
  await page.getByRole('button', { name: 'Read it' }).click();
  await page.getByRole('button', { name: 'Add 2' }).click();
  await expect(page.getByRole('status').getByText('Added 2 tasks from captured text')).toBeVisible();
  await page.locator('.sidebar').getByRole('link', { name: 'All tasks' }).click();
  await expect(page.getByText('Order the tiles')).toBeVisible();
  await expect(page.locator('.me-card .sync')).toContainText('Offline');
  await context.setOffline(false);
  await saved(page);
});

test('ask: the common questions answered from your records, with how', async ({ page }) => {
  await page.goto('/ask');
  await page.getByRole('button', { name: 'What am I waiting on other people for?' }).click();
  const answer = page.getByRole('region', { name: 'What am I waiting on other people for?' });
  await expect(answer).toContainText('You’re waiting on 1 thing');
  await expect(answer.getByRole('link', { name: 'Quote for the fence' })).toBeVisible();
  await answer.getByRole('button', { name: 'How this was worked out' }).click();
  await expect(answer).toContainText('Answered on this device, without AI.');
  await page.getByLabel('Your question').fill('What is the meaning of life?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('region', { name: 'What is the meaning of life?' })).toContainText('The rules don’t know that question.');
  await page.screenshot({ path: 'test-results/phase7-ask.png', fullPage: true });
});

test('insights: each says how it’s counted, and saves as CSV', async ({ page }) => {
  await page.goto('/insights');
  await expect(page.getByRole('heading', { name: 'Insights', level: 1 })).toBeVisible();
  const first = page.locator('main').getByRole('region', { name: 'Finished, week by week', exact: true });
  await expect(first).toBeVisible();
  await first.getByRole('button', { name: 'How it’s counted' }).click();
  await expect(first).toContainText('Tasks marked done each week');
  // counts line up on the right under their headers; words stay on the left
  await expect(first.getByRole('columnheader', { name: 'Finished', exact: true })).toHaveCSS('text-align', 'right');
  await expect(first.getByRole('columnheader', { name: 'Week of' })).toHaveCSS('text-align', 'left');
  const overdue = page.locator('main').getByRole('region', { name: 'Overdue now', exact: true });
  const download = page.waitForEvent('download');
  await overdue.getByRole('button', { name: 'Save Overdue now as CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^ash-tasks-overdue-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);
  // no scores or streaks among the figures (the page only says it has none)
  await expect(page.locator('main table, main h2').filter({ hasText: /score|streak|grade/i })).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/phase7-insights.png', fullPage: true });
});

test('find time for a task: open time before its deadline, blocked only when you choose', async ({ page }) => {
  const [r] = await ops(page, { type: 'task.create', key: randomUUID(), fields: { title: 'Draft the grant report', estimateMin: 60, deadlineDate: addDays(today(), 5), status: 'open' } });
  await page.goto(`/tasks?task=${r!.tasks![0]!.id}`);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Calendar', exact: true }).click();
  await page.getByRole('button', { name: 'Find time' }).click();
  await expect(page.getByText(/^Open time for about 1 h, from your hours and calendar, before its deadline/)).toBeVisible();
  await page.locator('.find-row').first().getByRole('button', { name: 'Block it' }).click();
  await expect(page.locator('.detail-cal-row', { hasText: 'Time block' })).toBeVisible();
  await saved(page);
});

test('Settings → AI without a provider: it says so, and everything else works', async ({ page }) => {
  await page.goto('/settings/ai');
  await expect(page.locator('main').getByRole('region', { name: 'Not set up' })).toBeVisible();
  await expect(page.getByText('Ash Tasks works fully without it.')).toBeVisible();
  await page.goto('/capture');
  await expect(page.getByRole('button', { name: 'Read with AI' })).toHaveCount(0);
});
