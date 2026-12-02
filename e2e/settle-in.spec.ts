// Desktop, Phase 4, as it would really go: moving into the Elm Street
// apartment (a project with sections, milestones, a furniture delivery the
// assembly waits on, archive and restore), the landlord (a service provider,
// notes, a hand-off nudged), money owed and a promise renegotiated (the
// ledger), Mom's birthday with its prep, a neglected area reviewed, notes
// made offline, and two devices writing to the same person at once.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { saved } from './helpers';

const quickBox = (page: Page) => page.getByRole('dialog', { name: 'Add a task' }).getByRole('textbox', { name: 'New task' });
async function add(page: Page, ...lines: string[]) {
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.keyboard.press('q');
  for (const l of lines) { await quickBox(page).fill(l); await quickBox(page).press('Enter'); }
  await page.keyboard.press('Escape');
}
const row = (page: Page, name: string | RegExp) => page.locator('main').getByRole('listitem', { name }).last(); // on Today, the lane's row (its copy in Your day at the top comes first)
const region = (page: Page, name: string) => page.locator('main').getByRole('region', { name, exact: true });
async function person(page: Page, name: string) {
  await page.goto('/people');
  await page.getByRole('link', { name: new RegExp(`^${name.split(' ')[0]}`) }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
}
const second = (browser: Browser) => browser.newContext({ storageState: 'test-results/state.json' });

test.describe.configure({ mode: 'serial' });

test('moving into the apartment: sections, milestones, a delivery the assembly waits on, honest progress, archive and restore', async ({ page }) => {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Move into Elm Street');
  await page.getByRole('textbox', { name: 'Project name' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Move into Elm Street');
  await page.getByRole('button', { name: 'Add what “done” looks like' }).click();
  await page.getByRole('textbox', { name: 'What done looks like' }).fill('Moved in, old place handed back, deposit returned.');
  await page.getByRole('textbox', { name: 'What done looks like' }).blur();
  // milestones and steps
  const ms = region(page, 'Milestones').getByRole('textbox', { name: 'New task' });
  await ms.fill('Keys collected by dec 10');
  await ms.press('Enter');
  const box = page.locator('main .project-head').getByRole('textbox', { name: 'New task' });
  for (const t of ['Book the movers ~20m', 'Wardrobe delivery', 'Assemble the wardrobe ~2h', 'Change the address with the bank ~15m']) { await box.fill(t); await box.press('Enter'); }
  await saved(page);
  await expect(region(page, 'Milestones')).toContainText('Keys collected');
  // the assembly waits for the delivery (and the delivery is the furniture shop's to do)
  await row(page, 'Assemble the wardrobe').click();
  const panel = page.getByRole('complementary', { name: 'Task' });
  await panel.getByRole('button', { name: 'More', exact: true }).click();
  await panel.getByRole('button', { name: 'Waits for a task' }).click();
  await page.getByRole('dialog', { name: 'Waits for' }).getByRole('textbox').fill('Wardrobe delivery');
  await page.getByRole('dialog', { name: 'Waits for' }).getByRole('option', { name: /Wardrobe delivery/ }).click();
  await expect(panel).toContainText('Wardrobe delivery');
  await page.keyboard.press('Escape');
  // progress is a count of tasks, and the milestone apart; no single percentage
  await expect(page.locator('main .project-head')).toContainText('0 of 4 tasks done · 0 of 1 milestone');
  await expect(page.locator('main .project-head .next-actions')).toContainText('Book the movers');
  await expect(page.locator('main .project-head .next-actions')).not.toContainText('Assemble the wardrobe');
  await row(page, 'Book the movers').getByRole('button', { name: 'Mark done: Book the movers' }).click();
  await expect(page.locator('main .project-head')).toContainText('1 of 4 tasks done');
  await saved(page);
  // archive: gone from your lists (and its tasks), kept whole; restore brings it back
  await page.getByRole('button', { name: 'Project actions' }).click();
  await page.getByRole('menuitem', { name: 'Archive it (and its tasks)' }).click();
  await expect(page.getByText(/Archived today/)).toBeVisible();
  await saved(page);
  await page.goto('/tasks');
  await expect(row(page, 'Wardrobe delivery')).toHaveCount(0);
  await page.goto('/archive?view=projects');
  await expect(page.getByRole('link', { name: 'Move into Elm Street' })).toBeVisible();
  await page.getByRole('button', { name: 'Restore' }).first().click();
  await saved(page);
  await page.goto('/tasks');
  await expect(row(page, 'Wardrobe delivery')).toBeVisible();
  // the project's history lists what happened
  await page.goto('/projects');
  await page.getByRole('link', { name: /Move into Elm Street/ }).first().click();
  await page.getByRole('button', { name: 'History' }).click();
  await expect(region(page, 'History')).toContainText('Finished “Book the movers”');
});

test('the landlord: a service provider with notes, a repair handed off, and a nudge that sends nothing', async ({ page }) => {
  await page.goto('/');
  await add(page, 'Ask @"Mr Ortiz" to fix the radiator follow up today', 'Promised @"Mr Ortiz" the signed lease by tomorrow');
  await saved(page);
  await person(page, 'Mr Ortiz');
  await page.getByRole('combobox', { name: 'Category' }).selectOption('service');
  await page.getByRole('textbox', { name: 'Relationship' }).fill('Landlord');
  await page.getByRole('textbox', { name: 'Relationship' }).blur();
  // a note, without making a task
  const notes = region(page, 'Notes');
  await notes.getByRole('radio', { name: 'Call' }).click();
  await notes.getByRole('textbox', { name: 'New note' }).fill('Says the plumber can come Thursday 8–12; spare key with the super.');
  await notes.getByRole('textbox', { name: 'New note' }).press('Enter');
  await expect(notes).toContainText('spare key with the super');
  // what's between you, both ways
  await expect(region(page, 'You owe Mr Ortiz')).toContainText('Promised Mr Ortiz the signed lease');
  await expect(region(page, 'Mr Ortiz owes you')).toContainText('Ask Mr Ortiz to fix the radiator');
  // nudge: a note in both logs and the next follow-up; no new task
  const before = await page.locator('main').getByRole('listitem').count();
  await region(page, 'Mr Ortiz owes you').getByRole('button', { name: 'Followed up' }).click();
  const dlg = page.getByRole('dialog', { name: 'You followed up with Mr Ortiz' });
  await dlg.getByRole('textbox', { name: 'Note' }).fill('Texted him the photos of the radiator.');
  await dlg.getByRole('radio', { name: 'In a week' }).click();
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(notes).toContainText('Texted him the photos of the radiator.');
  await saved(page);
  expect(await page.locator('main').getByRole('listitem').count()).toBe(before + 1); // the note, nothing else
  // the note is found by search
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('dialog', { name: 'Search' }).getByRole('textbox', { name: 'Search' }).fill('spare key super');
  await expect(page.getByRole('option', { name: /spare key with the super/ })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('money owed and a promise moved: the ledger keeps both sides straight', async ({ page }) => {
  await page.goto('/');
  await add(page, '@Kenji owes me $40 for the movers by fri', 'Promised @Kenji the spare chairs by tomorrow');
  await saved(page);
  await page.goto('/commitments');
  await expect(region(page, 'You owe')).toContainText('Promised Kenji the spare chairs');
  await expect(region(page, 'Owed to you')).toContainText('Kenji owes me $40 for the movers');
  // the promise moves to a later day: it's "renegotiated", and says from when
  await region(page, 'You owe').getByRole('button', { name: /^Promised Kenji the spare chairs/ }).click();
  const panel = page.getByRole('complementary', { name: 'Task' });
  await panel.getByRole('button', { name: /^Tomorrow ·/ }).click();
  const dates = page.getByRole('dialog', { name: 'Deadline' });
  await dates.getByRole('textbox', { name: 'Type a date' }).fill('dec 31');
  await dates.getByRole('textbox', { name: 'Type a date' }).press('Enter');
  await expect(panel.getByRole('button', { name: /Dec 31/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await saved(page);
  await page.getByRole('radio', { name: /^Moved/ }).click();
  await expect(region(page, 'You owe')).toContainText('Moved from');
  // kept: it moves to Kept
  await page.getByRole('radio', { name: /^Open/ }).click();
  await region(page, 'You owe').getByRole('button', { name: 'Kept: Promised Kenji the spare chairs' }).click();
  await page.getByRole('radio', { name: /^Kept and cancelled/ }).click();
  await expect(region(page, 'You owed')).toContainText('Kept');
  await saved(page);
});

test('Mom’s birthday: a yearly date with a reminder a week before and a prep task', async ({ page }) => {
  await page.goto('/');
  await add(page, 'Call @Mom about Sunday lunch');
  await saved(page);
  await person(page, 'Mom');
  await page.getByRole('button', { name: 'Add a date' }).click();
  await page.getByRole('combobox', { name: 'Month' }).selectOption('5');
  await page.getByRole('spinbutton', { name: 'Day' }).fill('14');
  await page.getByRole('textbox', { name: 'Year' }).fill('1958');
  await page.getByRole('button', { name: 'Add the date' }).click();
  const dates = region(page, 'Important dates');
  await expect(dates).toContainText('Mom’s birthday');
  await expect(dates).toContainText(/turns \d+/);
  await expect(dates).toContainText('a week before');
  await expect(dates).toContainText('prep: Buy a gift for Mom');
  await saved(page);
  // it's a routine like any other (no second scheduler)
  await page.goto('/routines');
  await expect(page.getByRole('link', { name: /Mom’s birthday/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Buy a gift for Mom/ })).toBeVisible();
});

test('a neglected area: a review comes due, lists what to look at, and Reviewed starts the clock again', async ({ page }) => {
  await page.goto('/areas');
  await page.getByRole('button', { name: 'New area' }).first().click();
  await page.getByRole('textbox', { name: 'Area name' }).fill('Car');
  await page.getByRole('textbox', { name: 'Area name' }).press('Enter');
  await page.getByRole('link', { name: /^Car/ }).click();
  await page.locator('main .project-head').getByRole('textbox', { name: 'New task' }).fill('Renew the registration by nov 20');
  await page.locator('main .project-head').getByRole('textbox', { name: 'New task' }).press('Enter');
  await page.getByRole('combobox', { name: 'How often to review it' }).selectOption('30');
  const review = region(page, 'Review');
  await expect(review).toContainText('Time for a review');
  await expect(review).toContainText('1 overdue task: “Renew the registration”');
  await review.getByRole('button', { name: 'Reviewed' }).click();
  await expect(review).toContainText(/Last reviewed today; next/);
  await saved(page);
});

test('offline: a note and a nudge made with no connection are saved when it’s back; two devices at once both keep their notes', async ({ page, context, browser }) => {
  await page.goto('/');
  await add(page, 'Ask @Bea to return the drill follow up today');
  await saved(page);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await person(page, 'Bea');
  await context.setOffline(true);
  const notes = region(page, 'Notes');
  await notes.getByRole('textbox', { name: 'New note' }).fill('Saw her at the market; drill’s in her car.');
  await notes.getByRole('textbox', { name: 'New note' }).press('Enter');
  await region(page, 'Bea owes you').getByRole('button', { name: 'Followed up' }).click();
  await page.getByRole('dialog', { name: 'You followed up with Bea' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.me-card .sync')).toContainText('Offline');
  await context.setOffline(false);
  await saved(page);
  // another device sees both, and adds its own at the same time as this one
  const other = await second(browser);
  const p2 = await other.newPage();
  await person(p2, 'Bea');
  await expect(region(p2, 'Notes')).toContainText('drill’s in her car');
  await expect(region(p2, 'Notes')).toContainText('Followed up');
  await region(p2, 'Notes').getByRole('textbox', { name: 'New note' }).fill('From the phone: she’ll drop it Saturday.');
  await region(page, 'Notes').getByRole('textbox', { name: 'New note' }).fill('From the laptop: remind her about the bits too.');
  await Promise.all([region(p2, 'Notes').getByRole('textbox', { name: 'New note' }).press('Enter'), region(page, 'Notes').getByRole('textbox', { name: 'New note' }).press('Enter')]);
  await saved(page);
  await saved(p2);
  await page.reload();
  await expect(region(page, 'Notes')).toContainText('she’ll drop it Saturday');
  await expect(region(page, 'Notes')).toContainText('remind her about the bits');
  await other.close();
});
