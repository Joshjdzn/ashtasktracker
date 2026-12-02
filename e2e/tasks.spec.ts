// Desktop, Phase 1: the daily flows a person actually does, end to end on the
// production build. Capture by typing a sentence, paste a moving plan, finish
// and undo, edit in the side panel, work offline and come back, settle a
// conflict between two devices, search with a typo, and save a view.
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { CSRF_HEADER } from '../shared/api';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Add a task' });
const quickBox = (page: Page) => dialog(page).getByRole('textbox', { name: 'New task' });
const row = (page: Page, title: string | RegExp) => page.locator('main').getByRole('listitem', { name: title }).last(); // on Today, the lane's row (its copy in Your day at the top comes first)
const saved = (page: Page) => expect(page.locator('.me-card .sync')).toHaveText('All saved', { timeout: 15_000 });

/** Quick add, as with the keyboard: q, type, Enter (once per line), Escape. */
async function add(page: Page, ...lines: string[]) {
  await open(page);
  for (const l of lines) { await quickBox(page).fill(l); await quickBox(page).press('Enter'); }
  await page.keyboard.press('Escape');
}

/** Wait until the app is open, then press q. */
async function open(page: Page) {
  await expect(page.locator('main h1')).toBeVisible();
  await page.keyboard.press('q');
  await expect(quickBox(page)).toBeFocused();
}

async function paste(target: ReturnType<Page['locator']>, text: string) {
  await target.evaluate((el, t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
}

test('quick add understands a sentence, shows what it understood, and every chip can be taken back', async ({ page }) => {
  await page.goto('/inbox');
  await open(page);
  await quickBox(page).fill('Renew passport by dec 18 5pm @Mom ~45m #admin !high');
  const chips = dialog(page).getByLabel('Understood');
  await expect(chips.getByRole('button', { name: /^Due Dec 18 5 PM/ })).toBeVisible();
  await expect(chips.getByRole('button', { name: /^about 45 min/ })).toBeVisible();
  await expect(chips.getByRole('button', { name: /^High priority/ })).toBeVisible();
  // "#admin" was meant literally: take the chip back, and the words stay in the title
  await chips.getByRole('button', { name: /^admin, from “#admin”/ }).click();
  await expect(dialog(page).locator('.capture-title-preview')).toContainText('Renew passport Mom #admin');
  await quickBox(page).press('Enter');
  // Enter saves and stays open, ready for the next one
  await expect(quickBox(page)).toHaveValue('');
  await expect(quickBox(page)).toBeFocused();
  await expect(dialog(page).getByText('Renew passport Mom #admin')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.goto('/upcoming');
  const r = row(page, 'Renew passport Mom #admin');
  await expect(r).toContainText('Due Dec 18 5 PM');
  await expect(r).toContainText('with Mom');
  await saved(page);
});

test('a pasted moving plan becomes a project with sections and subtasks, and one Undo removes it', async ({ page }) => {
  await page.goto('/');
  await open(page);
  await paste(quickBox(page), `Packing:
- kitchen boxes #packing
  - wrap the glasses
- books
Paperwork:
- forward mail with USPS by dec 10
- cancel the old internet by dec 15`);
  await dialog(page).getByRole('textbox', { name: 'Apply to all' }).fill('+"Move flat"');
  // the page's "Today" doesn't apply to a pasted plan unless you turn it on
  await expect(dialog(page).getByRole('button', { name: 'Add to Today' })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Add 5 tasks' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('navigation', { name: 'Projects' }).getByRole('link', { name: /Move flat/ }).click();
  await expect(page.getByRole('region', { name: 'Packing' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Paperwork' }).getByRole('listitem')).toHaveCount(2);
  const glasses = row(page, 'Wrap the glasses');
  await expect(glasses).toHaveCSS('margin-left', '22px'); // a subtask, under "Kitchen boxes"
  await saved(page);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByRole('status').getByText(/Undone: added 5 tasks/)).toBeVisible();
  await expect(row(page, 'Kitchen boxes')).toHaveCount(0);
  await saved(page);
});

test('finish from Today with one tap; Undo brings it back', async ({ page }) => {
  await page.goto('/');
  await add(page, 'Water the plants');
  const r = row(page, 'Water the plants');
  await expect(r).toBeVisible();
  await r.getByRole('button', { name: 'Mark done: Water the plants' }).click();
  await expect(page.getByRole('status').getByText('Done: “Water the plants”')).toBeVisible();
  await expect(row(page, 'Water the plants')).toHaveCount(0);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).last().click();
  await expect(row(page, 'Water the plants')).toBeVisible();
  // keys: focus the row, d marks it done
  await row(page, 'Water the plants').focus();
  await page.keyboard.press('d');
  await expect(row(page, 'Water the plants')).toHaveCount(0);
  await saved(page);
});

test('the side panel edits a task in place, and shows only what is set', async ({ page }) => {
  await page.goto('/inbox');
  await add(page, 'Assemble the desk');
  await row(page, 'Assemble the desk').click();
  const panel = page.getByRole('complementary', { name: 'Task' });
  await expect(panel.getByRole('textbox', { name: 'Title' })).toHaveValue('Assemble the desk');
  // nothing set yet: no empty fields, just "Add"
  await expect(panel.locator('.frow')).toHaveCount(0);
  await panel.getByRole('textbox', { name: 'Title' }).fill('Assemble the standing desk');
  await panel.getByRole('textbox', { name: 'Title' }).press('Enter');
  await panel.getByRole('button', { name: 'Deadline' }).click();
  const dates = page.getByRole('dialog', { name: 'Deadline' });
  await dates.getByRole('textbox', { name: 'Type a date' }).fill('dec 24');
  await dates.getByRole('textbox', { name: 'Type a date' }).press('Enter');
  await expect(panel.getByRole('button', { name: /Thursday, Dec 24/ })).toBeVisible();
  await panel.getByRole('button', { name: 'Checklist' }).click();
  await paste(panel.getByRole('textbox', { name: 'Add a checklist item' }), '- screws\n- allen key\n- level');
  await expect(panel.locator('.check-list li')).toHaveCount(3);
  await saved(page);
  await page.reload();
  await expect(panel.getByRole('textbox', { name: 'Title' })).toHaveValue('Assemble the standing desk');
  await expect(panel.locator('.check-list li')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('works offline, opens offline, and saves everything when back', async ({ page, context, browser }) => {
  await page.goto('/');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await add(page, 'Buy picture hooks #errands');
  await saved(page);

  await context.setOffline(true);
  await add(page, 'Call the landlord about the keys');
  await row(page, 'Buy picture hooks').getByRole('button', { name: /Mark done/ }).click();
  await expect(page.locator('.me-card .sync')).toHaveText('Offline · 2 to save');
  // closing and reopening while offline: the app opens from this device's copy, changes still waiting
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(row(page, 'Call the landlord about the keys')).toBeVisible();
  await expect(page.locator('.me-card .sync')).toContainText('2 to save');

  await context.setOffline(false);
  await saved(page);
  // another device sees both changes
  const other = await browser.newContext({ storageState: 'test-results/state.json' });
  const p2 = await other.newPage();
  await p2.goto('/');
  await expect(row(p2, 'Call the landlord about the keys')).toBeVisible();
  await p2.goto('/archive');
  await expect(row(p2, 'Buy picture hooks')).toBeVisible();
  await other.close();
});

test('two devices change the same title: nothing is overwritten without asking', async ({ page, browser }) => {
  await page.goto('/inbox');
  await add(page, 'Book the movers');
  await saved(page);
  const other = await browser.newContext({ storageState: 'test-results/state.json' });
  const p2 = await other.newPage();
  await p2.goto('/inbox');
  await expect(row(p2, 'Book the movers')).toBeVisible();
  await expect(p2.locator('.me-card .sync')).toHaveText('All saved');

  // the second device goes offline and renames it
  await other.setOffline(true);
  await row(p2, 'Book the movers').click();
  const t2 = p2.getByRole('complementary', { name: 'Task' }).getByRole('textbox', { name: 'Title' });
  await t2.fill('Book the movers for Saturday 8am');
  await t2.press('Enter');
  // meanwhile this device renames it too
  await row(page, 'Book the movers').click();
  const t1 = page.getByRole('complementary', { name: 'Task' }).getByRole('textbox', { name: 'Title' });
  await t1.fill('Book the movers (two men, a van)');
  await t1.press('Enter');
  await saved(page);

  // back online: the second device is asked, and keeps its own
  await other.setOffline(false);
  const card = p2.getByRole('region', { name: 'Changes to decide' });
  await expect(card).toContainText('Changed on another device', { timeout: 15_000 });
  await expect(card).toContainText('“Book the movers for Saturday 8am”');
  await expect(card).toContainText('“Book the movers (two men, a van)”');
  await card.getByRole('button', { name: 'Keep mine' }).click();
  await expect(p2.locator('.me-card .sync')).toHaveText('All saved', { timeout: 15_000 });
  await other.close();
  await page.reload();
  await expect(row(page, 'Book the movers for Saturday 8am')).toBeVisible();
});

test('search forgives typos, and a filter can be saved as a view', async ({ page }) => {
  await page.goto('/');
  await add(page, 'Pick up dry cleaning tomorrow #errands', 'Return the library books #errands');
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('textbox', { name: 'Search' }).fill('dry claening');
  await expect(page.getByRole('option', { name: /Pick up dry cleaning/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('complementary', { name: 'Task' }).getByRole('textbox', { name: 'Title' })).toHaveValue('Pick up dry cleaning');
  await page.keyboard.press('Escape');

  await page.goto('/tasks');
  await page.getByRole('textbox', { name: 'Filter' }).fill('#errands');
  await expect(row(page, 'Return the library books')).toBeVisible();
  await page.getByRole('button', { name: 'Save as a view' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Errands');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Errands' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Errands' })).toBeVisible();
  await saved(page);
});

test('your views and your navigation follow you to another device', async ({ page, browser }) => {
  await page.goto('/settings/navigation');
  await page.getByRole('button', { name: 'Hide Areas' }).click();
  // past Ask, Insights and Communications, then past People
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Move Archive up' }).click();
  await saved(page);
  const other = await browser.newContext({ storageState: 'test-results/state.json' });
  const p2 = await other.newPage();
  await p2.goto('/');
  const nav = p2.getByRole('navigation', { name: 'Sections' }).first();
  await expect(nav.getByRole('link', { name: 'Archive' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Areas' })).toHaveCount(0);
  const order = (await nav.getByRole('link').allInnerTexts()).map((t) => t.split('\n')[0]!.trim());
  expect(order.indexOf('Archive')).toBeLessThan(order.indexOf('People'));
  // the view saved on this device is pinned there too
  await expect(p2.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Errands' })).toBeVisible();
  await other.close();
  await page.getByRole('button', { name: 'Back to the original' }).click();
  await saved(page);
});

test('a long list shows its first 100 tasks, and the rest when you ask', async ({ page }) => {
  await page.goto('/');
  const items = Array.from({ length: 105 }, (_, i) => ({ key: randomUUID(), parentKey: null, fields: { title: `Box ${String(i + 1).padStart(3, '0')} to the loft`, tags: ['loft'], status: 'open' } }));
  const r = await page.request.post('/api/ops', { data: { ops: [{ id: randomUUID(), type: 'task.bulkCreate', items }] }, headers: { [CSRF_HEADER]: '1' } });
  expect(r.ok()).toBe(true);
  await page.goto('/tasks?q=%23loft');
  const rows = page.locator('main').getByRole('listitem', { name: /^Box \d+ to the loft$/ });
  await expect(rows).toHaveCount(100);
  await page.getByRole('button', { name: 'Show 5 more' }).click();
  await expect(rows).toHaveCount(105);
  await expect(page.getByRole('button', { name: /^Show all/ })).toHaveCount(0);
});
