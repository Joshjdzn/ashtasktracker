// A whole day in the browser, on the desktop and on a phone: capture the
// morning's things from Overview (a bill, a promise, something owed, a hand-off
// to follow up, a piece of work, a call), add a daily habit, tick it on Today,
// pay the bill, work on the write-up in Focus, follow up the hand-off from
// Waiting On, then review the day in the evening: the call moves to tomorrow
// (because you chose it) and becomes tomorrow's priority, and Overview shows
// what got done. On the phone every page on the way fits at 390 px.
import { expect, test, type Page } from '@playwright/test';
import { morningZone, noSidewaysScroll, saved, setZone } from './helpers';

const widget = (page: Page, name: string) => page.locator('main').getByRole('region', { name, exact: true });
// on Today, the lane's row (its copy in Your day at the top comes first); exact, so "Floss" isn't "Pay the Floss subscription"
const row = (page: Page, name: string | RegExp) => page.locator('main').getByRole('listitem', { name, exact: true }).last();

test('a whole day: morning capture, routines, focus, follow-ups, the evening review', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  // names of your own for each run, so the desktop and phone days don't meet
  const [them, other, habit] = phone ? ['Maya', 'Jon', 'Stretch'] : ['Rosa', 'Theo', 'Floss'];
  const tap = (l: ReturnType<Page['locator']>) => (phone ? l.tap() : l.click());
  const fits = async () => { if (phone) await noSidewaysScroll(page); };

  // ── morning: Overview ───────────────────────────────────────────────────
  await page.goto('/');
  await setZone(page, morningZone());
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
  await fits();
  const capture = widget(page, 'Quick capture').getByRole('textbox');
  for (const line of [`Pay the ${habit} subscription due today`, `Promised @${them} the lease by tomorrow`, `@${other} owes me the slides`,
    `Ask @${other} to book the venue follow up today`, `Write the ${habit} write-up today ~30m`, `Call ${them} about the keys today`]) {
    await capture.fill(line);
    await capture.press('Enter');
  }
  await saved(page);
  await expect(widget(page, 'Due today and overdue')).toContainText(`Pay the ${habit} subscription`);
  await expect(widget(page, 'Important deadlines')).toContainText(`Promised ${them} the lease`);

  // ── a daily habit, ticked on Today ──────────────────────────────────────
  await page.goto('/routines/new?preset=habit');
  await fits();
  await page.getByRole('textbox', { name: 'Name' }).fill(habit);
  await page.getByRole('textbox', { name: 'When' }).fill('every day');
  await expect(page.getByRole('status').filter({ hasText: /^Every day/ })).toBeVisible();
  await tap(page.getByRole('button', { name: 'Make the routine' }));
  await expect(page.getByRole('heading', { name: habit })).toBeVisible();
  await page.goto('/');
  await fits();
  await tap(row(page, habit).getByRole('button', { name: `Mark done: ${habit}` }));
  // done: it folds away under "Finished today"
  const routines = page.locator('main').getByRole('region', { name: 'Routines' });
  // (other specs' routines share this account, so: this one, not the count)
  await expect(routines.getByRole('listitem', { name: habit })).toHaveCount(0);
  await tap(routines.getByRole('button', { name: /Finished today · \d+/ }));
  await expect(routines.getByRole('listitem', { name: habit }).getByRole('button', { name: `Mark not done: ${habit}` })).toBeVisible();
  // the bill, paid
  await tap(row(page, `Pay the ${habit} subscription`).getByRole('button', { name: `Mark done: Pay the ${habit} subscription` }));
  await saved(page);

  // ── the write-up, in Focus ──────────────────────────────────────────────
  await tap(row(page, `Write the ${habit} write-up`));
  await tap(page.getByRole('button', { name: 'Focus on this task' }));
  await expect(page.getByRole('heading', { name: `Write the ${habit} write-up`, level: 1 })).toBeVisible();
  await fits();
  await tap(page.getByRole('button', { name: 'Start' }));
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await saved(page);
  await tap(page.getByRole('button', { name: 'Pause' }));
  await tap(page.getByRole('button', { name: 'Done' }));
  await saved(page);

  // ── Waiting On: the hand-off, followed up ───────────────────────────────
  await page.goto('/waiting');
  await fits();
  const due = page.getByRole('region', { name: 'Follow up today' });
  const venue = due.getByRole('listitem').filter({ hasText: `Ask ${other} to book the venue` });
  await tap(venue.getByRole('button', { name: 'Followed up' }));
  await tap(page.getByRole('dialog', { name: `You followed up with ${other}` }).getByRole('button', { name: 'Save' }));
  await expect(page.getByRole('region', { name: 'You handed off' })).toContainText(`Ask ${other} to book the venue`);
  await expect(page.getByRole('region', { name: 'Owed to you' })).toContainText(`${other} owes me the slides`);
  await saved(page);

  // ── evening: the review ─────────────────────────────────────────────────
  await page.goto('/review');
  await fits();
  await expect(page.getByRole('region', { name: 'What you got done' })).toContainText(`Pay the ${habit} subscription`);
  await expect(page.getByRole('region', { name: 'What you got done' })).toContainText(`Write the ${habit} write-up`);
  const open = page.getByRole('region', { name: 'Still open' });
  const keys = open.getByRole('listitem').filter({ hasText: `Call ${them} about the keys` });
  await tap(keys.getByRole('button', { name: 'Tomorrow' }));
  await expect(keys).toContainText('Tomorrow');
  await tap(page.getByRole('region', { name: 'Tomorrow’s priorities' }).getByRole('button', { name: `Pick Call ${them} about the keys` }));
  await tap(page.getByRole('button', { name: 'That’s my day' }));
  await expect(page.getByRole('heading', { name: 'Today', exact: true, level: 1 })).toBeVisible();
  await saved(page);

  // what the server has: only what you chose moved; the call is tomorrow's priority, the promise still due tomorrow
  const ws = await (await page.request.get('/api/sync')).json() as { tasks: { id: number; title: string; scheduledDate: string | null; completedAt: string | null; trackedMin: number }[]; settings: { priorities: { date: string; refs: number[] } } };
  const by = (title: string) => ws.tasks.find((x) => x.title === title)!;
  const call = by(`Call ${them} about the keys`);
  expect(ws.settings.priorities.refs).toContain(call.id); // (with the desktop day's pick, on the phone: one account)
  expect(call.scheduledDate).toBe(ws.settings.priorities.date);
  expect(by(`Promised ${them} the lease`).completedAt).toBeNull();
  expect(by(`Pay the ${habit} subscription`).completedAt).not.toBeNull();
  expect(by(`Write the ${habit} write-up`).completedAt).not.toBeNull();
  expect(by(`${other} owes me the slides`).completedAt).toBeNull();

  // Overview, at the end of it
  await page.goto('/overview');
  await expect(widget(page, 'Recently done')).toContainText(`Write the ${habit} write-up`);
  await expect(widget(page, 'Today’s routines')).not.toContainText(habit); // it lists only what's still to do
  await fits();
});
