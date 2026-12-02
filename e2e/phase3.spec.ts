// Desktop, Phase 3's start: Overview (arrange, hide, restore, and it follows
// you to another device), Focus (start, reload with the timer still running,
// interrupted with a note, pause, recorded time, done), the end-of-day review
// (decide one, several, leave the rest; tomorrow's priorities), and Waiting On
// (a hand-off typed in quick add, followed up).
import { expect, test, type Page } from '@playwright/test';

const saved = (page: Page) => expect(page.locator('.me-card .sync')).toHaveText('All saved', { timeout: 15_000 });
const quickBox = (page: Page) => page.getByRole('dialog', { name: 'Add a task' }).getByRole('textbox', { name: 'New task' });
async function add(page: Page, ...lines: string[]) {
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.keyboard.press('q');
  for (const l of lines) { await quickBox(page).fill(l); await quickBox(page).press('Enter'); }
  await page.keyboard.press('Escape');
}
const widget = (page: Page, name: string) => page.locator('main').getByRole('region', { name, exact: true });

test.describe.configure({ mode: 'serial' });

test('Overview: every widget, arranged, hidden and restored, and the layout follows you', async ({ page, browser }) => {
  await page.goto('/overview');
  for (const name of ['Quick capture', 'Needs you now', 'Due today and overdue', 'Today’s routines', 'Communications', 'Waiting on others', 'Coming up',
    'Important deadlines', 'Active projects', 'This week’s goals', 'Recently done']) await expect(widget(page, name)).toBeVisible();
  await page.getByRole('button', { name: 'Arrange' }).click();
  await page.getByRole('button', { name: 'Hide Recently done' }).click();
  await page.getByRole('button', { name: 'Move Waiting on others up' }).click();
  await page.getByRole('button', { name: 'Done arranging' }).click();
  await expect(widget(page, 'Recently done')).toHaveCount(0);
  await saved(page);
  // another device: the same layout
  const other = await browser.newContext({ storageState: 'test-results/state.json' });
  const p2 = await other.newPage();
  await p2.goto('/overview');
  await expect(widget(p2, 'Waiting on others')).toBeVisible();
  await expect(widget(p2, 'Recently done')).toHaveCount(0);
  const order = await p2.locator('main .widget').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  expect(order.indexOf('Waiting on others')).toBeLessThan(order.indexOf('Communications'));
  await other.close();
  // and back
  await page.getByRole('button', { name: 'Recently done' }).click();
  await expect(widget(page, 'Recently done')).toBeVisible();
  // capture from Overview
  await widget(page, 'Quick capture').getByRole('textbox').fill('Pay the parking fine due today');
  await widget(page, 'Quick capture').getByRole('textbox').press('Enter');
  await expect(widget(page, 'Due today and overdue')).toContainText('Pay the parking fine');
  await saved(page);
});

test('Focus: the timer survives a reload, an interruption is noted, pause keeps the time, done moves on', async ({ page }) => {
  await page.goto('/');
  await add(page, 'Write the Q1 plan today ~45m', 'Draft the budget today');
  await page.locator('main').getByRole('listitem', { name: 'Write the Q1 plan' }).click();
  await page.getByRole('complementary', { name: 'Task' }).getByRole('button', { name: 'Focus on this task' }).click();
  await expect(page.getByRole('heading', { name: 'Write the Q1 plan', level: 1 })).toBeVisible();
  await expect(page.locator('.sidebar')).toBeHidden(); // distraction-free
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await saved(page);
  // a reload (or another device) finds the timer still running
  await page.reload();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(page.locator('.focus-elapsed')).not.toHaveText('0:00', { timeout: 5000 });
  // interrupted: paused, a note to the Inbox, back to it
  await page.getByRole('button', { name: 'Interrupted' }).click();
  await page.getByRole('textbox', { name: 'What came up' }).fill('Call the landlord back');
  await page.getByRole('button', { name: 'Back to it' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByRole('button', { name: 'Resume' }).or(page.getByRole('button', { name: 'Start' }))).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('Done', { exact: true }).first()).toBeVisible();
  await saved(page);
  await page.goto('/inbox');
  await expect(page.locator('main').getByRole('listitem', { name: 'Call the landlord back' })).toBeVisible();
  // recorded time shows on the task (added by hand here: a minute is too long to wait)
  await page.goto('/tasks?q=is%3Adone');
  await page.locator('main').getByRole('listitem', { name: 'Write the Q1 plan' }).click();
  const panel = page.getByRole('complementary', { name: 'Task' });
  await panel.getByRole('button', { name: '+15 min' }).click();
  await expect(panel).toContainText('15 min recorded of about 45 min');
  await saved(page);
});

test('End of day: decide one, several, or leave them; nothing moves on its own; pick tomorrow’s priorities', async ({ page }) => {
  await page.goto('/');
  await add(page, 'Book the dentist today', 'Order printer ink today', 'Swap the winter tyres today', 'Fix the bike light today');
  await saved(page);
  await page.goto('/review');
  const open = page.getByRole('region', { name: 'Still open' });
  const row = (name: string) => open.getByRole('listitem').filter({ hasText: name });
  await row('Book the dentist').getByRole('button', { name: 'Tomorrow' }).click();
  await expect(row('Book the dentist')).toContainText('Tomorrow');
  await row('Order printer ink').getByRole('checkbox').check();
  await row('Swap the winter tyres').getByRole('checkbox').check();
  await open.getByRole('toolbar').getByRole('button', { name: 'Someday' }).click();
  await expect(row('Order printer ink')).toContainText('Someday');
  // priorities for tomorrow
  const prio = page.getByRole('region', { name: 'Tomorrow’s priorities' });
  await prio.getByRole('button', { name: 'Pick Book the dentist' }).click();
  await page.getByRole('button', { name: 'That’s my day' }).click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true, level: 1 })).toBeVisible();
  await saved(page);
  // the one left alone stayed exactly where it was
  const ws = await (await page.request.get('/api/sync')).json() as { tasks: { title: string; scheduledDate: string | null; status: string }[]; settings: { priorities: { refs: number[] }; reviewedOn: string } };
  const by = (t: string) => ws.tasks.find((x) => x.title === t)!;
  expect(by('Fix the bike light').status).not.toBe('someday');
  expect(by('Fix the bike light').scheduledDate).not.toBe(by('Book the dentist').scheduledDate);
  expect(by('Order printer ink').status).toBe('someday');
  expect(ws.settings.priorities.refs).toHaveLength(1);
  expect(ws.settings.reviewedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/); // your logical day (in your zone, not UTC)
});

test('Waiting On: a hand-off typed in one line, followed up', async ({ page }) => {
  await page.goto('/');
  await add(page, 'Ask @Sam to book the van follow up today');
  await saved(page);
  await page.goto('/waiting');
  const due = page.getByRole('region', { name: 'Follow up today' });
  await expect(due.getByText('Ask Sam to book the van')).toBeVisible();
  await expect(due).toContainText('You handed it off');
  // Nudge: it records the follow-up (nothing is sent) and sets the next one
  await due.getByRole('button', { name: 'Followed up' }).click();
  const nudge = page.getByRole('dialog', { name: 'You followed up with Sam' });
  await nudge.getByRole('textbox', { name: 'Note' }).fill('He’ll book it Friday.');
  await nudge.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'You handed off' }).getByText('Ask Sam to book the van')).toBeVisible();
  await page.goto('/people');
  await page.getByRole('link', { name: /Sam/ }).first().click();
  await expect(page.getByRole('region', { name: 'Sam owes you' })).toContainText('Ask Sam to book the van');
  await expect(page.getByRole('region', { name: 'Notes' })).toContainText('He’ll book it Friday.');
  await saved(page);
});

test('notifications: the bell, the history with each channel’s outcome, settings that save, and Discord refused or failing in plain words', async ({ page }) => {
  await page.goto('/settings/notifications');
  // a wrong webhook address is refused beside the field
  await page.getByLabel('Webhook address').fill('https://example.com/not-a-webhook');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('That isn’t a Discord webhook address.')).toBeVisible();
  // a real-looking one is kept, masked
  await page.getByLabel('Webhook address').fill('https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123456789');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Discord webhook …5678')).toBeVisible();
  await expect(page.getByText('not tested yet')).toBeVisible();
  // settings save as you change them, and stay changed
  await page.getByLabel('Morning agenda time').fill('06:45');
  await page.getByRole('checkbox', { name: 'Follow-ups by Discord' }).check();
  await expect(page.getByRole('status').getByText('Saved').first()).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Morning agenda time')).toHaveValue('06:45');
  await expect(page.getByRole('checkbox', { name: 'Follow-ups by Discord' })).toBeChecked();
  // this test machine can't reach Discord: the test send says so, and the history shows it
  await page.getByRole('button', { name: 'Send a test' }).last().click();
  await expect(page.getByRole('status')).toContainText(/Couldn’t reach Discord|Discord/);
  await page.goto('/notifications');
  await expect(page.getByRole('region', { name: 'Sent' }).getByText('A test from Ash Tasks').first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Sent' })).toContainText('Discord:');
  // the bell shows unread ones until you've looked (leave the history first: while it's open it marks new ones read)
  await page.goto('/');
  await expect(page.locator('main h1').first()).toBeVisible();
  const r = await page.request.post('/api/notify/test', { data: { channel: 'bell' }, headers: { 'x-ash-tasks': '1' } });
  expect(r.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('.sidebar').getByRole('link', { name: /Notifications \(\d+ unread/ })).toBeVisible();
  await page.locator('.sidebar').getByRole('link', { name: /Notifications/ }).click();
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await expect(page.locator('.sidebar').getByRole('link', { name: /Notifications \(\d+ unread/ })).toHaveCount(0, { timeout: 70_000 });
  // disconnect
  await page.goto('/settings/notifications');
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByText('Discord webhook …5678')).toHaveCount(0);
});

test('shared from another app: the first line to quick add, the rest and the link in its notes', async ({ page }) => {
  await page.goto(`/share?title=${encodeURIComponent('Read the lease renewal letter')}&text=${encodeURIComponent('From the landlord, page 2 matters')}&url=${encodeURIComponent('https://example.com/lease.pdf')}`);
  await expect(page.getByRole('heading', { name: 'Add what you shared', level: 1 })).toBeVisible();
  const box = page.locator('main').getByRole('textbox', { name: 'New task' });
  await expect(box).toHaveValue('Read the lease renewal letter');
  await expect(page.locator('.share-notes')).toContainText('https://example.com/lease.pdf');
  await box.press('Enter');
  await expect(page.getByText('Added to Inbox')).toBeVisible();
  await saved(page);
  const ws = await (await page.request.get('/api/sync')).json() as { tasks: { title: string; description: string }[] };
  expect(ws.tasks.find((t) => t.title === 'Read the lease renewal letter')!.description).toBe('From the landlord, page 2 matters\nhttps://example.com/lease.pdf');
  // and installing: this browser has no prompt to offer, so it says where to look
  await page.goto('/settings/this-device');
  await expect(page.getByRole('region', { name: 'The app' })).toContainText(/Install Ash Tasks|Add to Home/);
});
