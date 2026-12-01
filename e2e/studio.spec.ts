// Desktop, Phase 5, as it would really go: building a recording studio (your
// own fields, a Board you drag, keyboard and Move-menu moves, Undo, the List
// and Timeline agreeing, a saved view), the studio saved as a template and
// made again with changes, monthly finances as a template that repeats, the
// weekly review resumed on another device, files on a task, a drafted
// follow-up that opens in your app, and the whole commitment history.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { saved } from './helpers';

const region = (page: Page, name: string) => page.locator('main').getByRole('region', { name, exact: true });
const column = (page: Page, name: string) => page.locator('main .board-col').filter({ has: page.getByRole('heading', { name, exact: true }) });
const card = (page: Page, title: string) => page.locator('main .board-card').filter({ hasText: title });
const second = (browser: Browser) => browser.newContext({ storageState: 'test-results/state.json' });

test.describe.configure({ mode: 'serial' });

test('building a recording studio: fields, a Board you drag and move by keyboard, Undo, the List and Timeline agree, a saved view', async ({ page }) => {
  // your own fields, made once in Settings
  await page.goto('/settings/fields');
  await page.getByRole('textbox', { name: 'New field' }).fill('Room');
  await page.getByRole('combobox', { name: 'Kind' }).selectOption('select');
  await page.getByRole('button', { name: 'Add the field' }).click();
  const room = page.locator('main section').filter({ has: page.getByRole('textbox', { name: 'Field name' }) }).first();
  for (const c of ['Live room', 'Control room']) {
    await room.getByRole('textbox', { name: 'New choice' }).fill(c);
    await room.getByRole('textbox', { name: 'New choice' }).press('Enter');
  }
  await expect(room.getByRole('textbox', { name: 'Choice', exact: true })).toHaveCount(2);

  // the project, its steps, and the Board
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Build the studio');
  await page.getByRole('textbox', { name: 'Project name' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Build the studio');
  const capture = page.locator('main .project-head').getByRole('textbox', { name: 'New task' });
  for (const t of ['Measure the room', 'Order panels', 'Wire the desk']) { await capture.fill(t); await capture.press('Enter'); }
  await saved(page);
  await page.getByRole('radio', { name: 'Board' }).click();
  await page.getByRole('combobox', { name: 'Columns by' }).selectOption('status');
  await expect(column(page, 'To do').locator('.board-card')).toHaveCount(3);

  // drag a card to Done
  await card(page, 'Measure the room').dragTo(column(page, 'Done').locator('.board-cards'));
  await expect(column(page, 'Done')).toContainText('Measure the room');
  // from the keyboard, announced
  await card(page, 'Order panels').getByRole('button', { name: 'Order panels', exact: true }).focus();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(column(page, 'Doing')).toContainText('Order panels');
  await expect(page.locator('main .board-wrap [aria-live="polite"]')).toContainText('moved to Doing');
  // with its Move menu (the phone's way, and anyone's)
  await card(page, 'Wire the desk').getByRole('button', { name: 'Move Wire the desk' }).click();
  await page.getByRole('menuitem', { name: 'Move to Waiting' }).click();
  await expect(column(page, 'Waiting')).toContainText('Wire the desk');
  // one Undo takes that move back
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).last().click();
  await expect(column(page, 'To do')).toContainText('Wire the desk');
  await saved(page);

  // the List agrees: the measured room is finished, the panels are in progress
  await page.getByRole('radio', { name: 'List' }).click();
  await expect(page.locator('main').getByRole('listitem', { name: 'Order panels' })).toBeVisible();
  await page.getByRole('button', { name: /^Finished/ }).click();
  await expect(page.locator('main').getByRole('listitem', { name: 'Measure the room' })).toBeVisible();

  // a span of work and a field value, from the task's panel
  await page.locator('main').getByRole('listitem', { name: 'Wire the desk' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Start and end' }).click();
  const today = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  await page.getByRole('textbox', { name: 'Starts' }).fill(iso(new Date(today.getTime() + 3 * 86400000)));
  await page.getByRole('textbox', { name: 'Ends' }).fill(iso(new Date(today.getTime() + 5 * 86400000)));
  await page.getByRole('button', { name: 'Fields' }).click();
  await page.getByRole('combobox', { name: 'Add a field' }).selectOption({ label: 'Room' });
  await page.getByRole('combobox', { name: 'Room' }).selectOption({ label: 'Control room' });
  await page.keyboard.press('Escape');
  await saved(page);

  // the Timeline shows that span as a bar, and lists what has no dates apart
  await page.getByRole('radio', { name: 'Timeline' }).click();
  await expect(page.locator('main .tl-bar[aria-label^="Wire the desk:"]')).toBeVisible();
  await expect(region(page, 'No dates yet')).toContainText('Order panels');

  // a filter by the field, kept as a view of the project
  await page.getByRole('radio', { name: 'List' }).click();
  await page.getByRole('textbox', { name: 'Filter this project' }).fill('field:Room="Control room"');
  await expect(page.locator('main').getByRole('listitem', { name: 'Wire the desk' })).toBeVisible();
  await expect(page.locator('main').getByRole('listitem', { name: 'Order panels' })).toHaveCount(0);
  await page.getByRole('button', { name: 'View options' }).click();
  await page.getByRole('menuitem', { name: 'Save as a view…' }).click();
  await page.getByRole('textbox', { name: 'View name' }).fill('Control room');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Saved views' }).getByRole('button', { name: 'Control room' })).toHaveAttribute('aria-pressed', 'true');
  await saved(page);
});

test('the studio as a template: made again with a step left out and one renamed; the template stays as it was', async ({ page }) => {
  await page.goto('/projects');
  await page.getByRole('link', { name: /Build the studio/ }).first().click();
  await page.getByRole('button', { name: 'Project actions' }).click();
  await page.getByRole('menuitem', { name: 'Save it as a template…' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('A studio');
  await page.getByRole('button', { name: 'Save the template' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('A studio');
  await saved(page);
  await page.getByRole('link', { name: 'Make a project' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Make a project');
  await page.getByRole('textbox', { name: 'Project name' }).fill('Build the garage studio');
  await page.getByRole('checkbox', { name: 'Include Measure the room' }).uncheck();
  const panels = page.locator('.plan-list li').filter({ hasText: 'Order panels' });
  await panels.getByRole('button', { name: 'Change' }).click();
  await panels.getByRole('textbox', { name: 'Title for this project' }).fill('Order foam panels');
  await page.getByRole('button', { name: 'Make the project' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Build the garage studio');
  await expect(page.locator('main').getByRole('listitem', { name: 'Order foam panels' })).toBeVisible();
  await expect(page.locator('main').getByRole('listitem', { name: 'Measure the room' })).toHaveCount(0);
  await saved(page);
  // the template itself is unchanged
  await page.goto('/templates');
  await page.getByRole('link', { name: /A studio/ }).click();
  await expect(page.getByRole('textbox', { name: 'Step' }).first()).toHaveValue('Measure the room');
});

test('monthly finances: a template from scratch that repeats makes its project through the routine', async ({ page }) => {
  await page.goto('/templates/new');
  await page.getByRole('textbox', { name: 'Template name' }).fill('Monthly finances');
  await page.getByRole('textbox', { name: 'Each project’s name' }).fill('Finances: {{month}} {{year}}');
  await page.getByRole('button', { name: 'Add a step' }).click();
  await page.getByRole('textbox', { name: 'Step' }).first().fill('Reconcile accounts');
  await page.getByRole('button', { name: 'Save the template' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Monthly finances');
  await saved(page);
  await page.getByRole('link', { name: 'Make it repeat' }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Monthly finances');
  await expect(page.getByRole('combobox', { name: 'Template' })).toHaveValue(/.+/);
  // every day, so today's is made now (a real one would be monthly)
  await page.getByRole('textbox', { name: 'When' }).fill('every day');
  await expect(page.getByRole('status').filter({ hasText: /^Every day/ })).toBeVisible();
  await page.getByRole('button', { name: 'Make the routine' }).click();
  await expect(page.getByRole('heading', { name: 'Monthly finances' })).toBeVisible();
  await saved(page);
  const month = new Date().toLocaleString('en-US', { month: 'long' });
  await expect(async () => {
    await page.goto('/projects');
    await expect(page.getByRole('link', { name: new RegExp(`Finances: ${month}`) }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
});

test('the weekly review: one step at a time, resumed on another device, finished', async ({ page, browser }) => {
  await page.goto('/review/week');
  await expect(page.getByRole('heading', { name: 'Weekly review', level: 1 })).toBeVisible();
  const steps = page.getByRole('navigation', { name: 'Steps' }).getByRole('button');
  expect(await steps.count()).toBeGreaterThanOrEqual(3);
  await page.getByRole('button', { name: /^Next:/ }).click();
  const at = (await page.locator('.review-step-title').innerText()).trim();
  await saved(page);
  // the other device opens the review at the same step
  const other = await second(browser);
  const p2 = await other.newPage();
  await p2.goto('/review/week');
  await expect(p2.locator('.review-step-title')).toHaveText(at);
  await other.close();
  // to the end, and finished
  await steps.last().click();
  await page.getByRole('button', { name: 'Finish the review' }).click();
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
});

test('a file on a task, contact details and a drafted follow-up that opens in your app, and the whole commitment history', async ({ page }) => {
  // a file: attached, listed, removed, and Undo brings it back
  await page.goto('/projects');
  await page.getByRole('link', { name: /Build the studio/ }).first().click();
  await page.getByRole('radio', { name: 'List' }).click();
  await page.getByRole('textbox', { name: 'Filter this project' }).fill('');
  await page.locator('main').getByRole('listitem', { name: 'Order panels' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Files' }).click();
  await page.locator('.detail input[type="file"]').setInputFiles({ name: 'quote.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 a quote') });
  await expect(page.locator('.detail .file-list')).toContainText('quote.pdf');
  await expect(page.locator('.detail .file-list a')).toHaveAttribute('href', /^\/api\/attachments\/\d+$/);
  await page.getByRole('button', { name: 'Remove quote.pdf' }).click();
  await expect(page.locator('.detail .file-list')).toHaveCount(0);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).last().click();
  await expect(page.locator('.detail .file-list')).toContainText('quote.pdf');
  await page.keyboard.press('Escape');

  // a person's phone, and Nudge's draft opens in Messages (nothing is sent)
  await page.goto('/people');
  await page.getByRole('button', { name: 'Add a person' }).first().click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Ortiz');
  await page.getByRole('textbox', { name: 'Name' }).press('Enter');
  await page.getByRole('link', { name: /^Ortiz/ }).first().click();
  await page.getByRole('textbox', { name: 'Number, address or link' }).fill('+1 555 010 0100');
  await page.getByRole('textbox', { name: 'Label' }).fill('Mobile');
  await page.getByRole('textbox', { name: 'Label' }).press('Enter');
  await expect(page.locator('.contact-list')).toContainText('+1 555 010 0100');
  await page.goto('/inbox');
  const quick = page.locator('main .capture-panel').getByRole('textbox', { name: 'New task' });
  await quick.fill('Ask @Ortiz to quote the wiring');
  await quick.press('Enter');
  await saved(page);
  await page.goto('/waiting');
  await page.locator('main').getByRole('listitem').filter({ hasText: 'quote the wiring' }).getByRole('button', { name: 'Followed up' }).click();
  const dialog = page.getByRole('dialog', { name: /You followed up with Ortiz/ });
  await dialog.getByRole('button', { name: /Draft a message to Ortiz/ }).click();
  await expect(dialog.getByRole('textbox', { name: 'Draft message' })).toHaveValue(/^Hi Ortiz/);
  await expect(dialog.getByRole('link', { name: 'Open in Messages' })).toHaveAttribute('href', /^sms:\+15550100100\?&body=Hi%20Ortiz/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // the whole history of kept and cancelled commitments, searchable
  await page.goto('/commitments');
  await page.getByRole('radio', { name: /Kept and cancelled/ }).click();
  await expect(page.getByRole('textbox', { name: 'Search kept and cancelled' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Kept or cancelled' })).toBeVisible();
});

test('the List: drag a row into place or into another section, move one by keyboard, and the Board shows the same order (R28)', async ({ page }) => {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Move the office');
  await page.getByRole('textbox', { name: 'Project name' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Move the office');
  const capture = page.locator('main .project-head').getByRole('textbox', { name: 'New task' });
  for (const t of ['Book the van', 'Pack the books', 'Label the boxes']) { await capture.fill(t); await capture.press('Enter'); }
  await page.getByRole('button', { name: 'Add a section' }).click();
  await page.getByRole('textbox', { name: 'Section name' }).fill('Moving day');
  await page.getByRole('textbox', { name: 'Section name' }).press('Enter');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await saved(page);
  const loose = page.locator('main [aria-label="No section"]');
  const order = (scope: ReturnType<Page['locator']>) => scope.locator('[data-order-row]').evaluateAll((rows) => rows.map((r) => r.getAttribute('aria-label')));
  // dragged to the top (with the list in view, as you'd see it: a drag that has to scroll the page first never starts)
  await loose.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await loose.getByRole('listitem', { name: 'Label the boxes' }).dragTo(loose.getByRole('listitem', { name: 'Book the van' }), { targetPosition: { x: 40, y: 3 } });
  await expect.poll(() => order(loose)).toEqual(['Label the boxes', 'Book the van', 'Pack the books']);
  // one down, from the keyboard, and announced
  await loose.getByRole('listitem', { name: 'Book the van' }).focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => order(loose)).toEqual(['Label the boxes', 'Pack the books', 'Book the van']);
  await expect(page.locator('main p.sr-only[aria-live="polite"]')).toHaveText('“Book the van” moved to No section, 3 of 3.');
  // dragged into a section; one Undo puts it back
  const moving = page.locator('main section[aria-label="Moving day"]');
  await loose.getByRole('listitem', { name: 'Pack the books' }).dragTo(moving);
  await expect(moving.getByRole('listitem', { name: 'Pack the books' })).toBeVisible();
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).last().click();
  await expect.poll(() => order(loose)).toEqual(['Label the boxes', 'Pack the books', 'Book the van']);
  await loose.getByRole('listitem', { name: 'Pack the books' }).dragTo(moving);
  await expect(moving.getByRole('listitem', { name: 'Pack the books' })).toBeVisible();
  await saved(page);
  // the Board, by section, has the same order
  await page.getByRole('radio', { name: 'Board' }).click();
  await page.getByRole('combobox', { name: 'Columns by' }).selectOption('section');
  await expect.poll(() => column(page, 'No section').locator('.card-open').allInnerTexts()).toEqual(['Label the boxes', 'Book the van']);
  await expect(column(page, 'Moving day')).toContainText('Pack the books');
});

test('starter templates: looking creates nothing; adding one makes an ordinary template of your own, and still no project (R32)', async ({ page }) => {
  const projectsBefore = (await (await page.request.get('/api/sync')).json() as { projects: unknown[] }).projects.length;
  await page.goto('/templates');
  const library = page.getByRole('region', { name: 'Starter templates' });
  for (const name of ['Moving home', 'Set up a room or studio', 'A trip', 'Monthly finances', 'Annual admin', 'Home maintenance', 'An event', 'A general project']) {
    await expect(library.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible();
  }
  await library.getByRole('link', { name: 'Look at it' }).nth(2).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('A trip');
  await expect(page.locator('main')).toContainText('Check passport and visa for {{destination}}');
  await expect(page.locator('main')).toContainText('due 28 days before the deadline');
  // nothing was added by looking
  expect((await (await page.request.get('/api/sync')).json() as { templates: { name: string }[] }).templates.some((t) => t.name === 'A trip')).toBe(false);
  await page.getByRole('button', { name: 'Add to my templates' }).click();
  await expect(page.getByRole('textbox', { name: 'Template name' })).toHaveValue('A trip');
  await saved(page);
  await page.goto('/templates');
  await expect(page.getByLabel('Your templates').getByRole('link', { name: /^A trip/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Starter templates' }).locator('.template-card').filter({ hasText: 'A trip' })).toContainText('In your templates');
  expect((await (await page.request.get('/api/sync')).json() as { projects: unknown[] }).projects.length).toBe(projectsBefore);
});
