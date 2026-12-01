// What this device keeps, and when it lets go: a session that ends removes the
// copy (unsaved changes wait for you to sign back in), signing out removes
// everything, and after a restore, changes made before it wait for a decision.
// Each test signs in separately (with a recovery code), so ending its session
// doesn't touch the other tests.
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';

const codes = () => JSON.parse(readFileSync('test-results/recovery-codes.json', 'utf8')) as string[];
const saved = (page: Page) => expect(page.locator('.me-card .sync')).toHaveText('All saved', { timeout: 15_000 });
const CSRF = { 'x-ash-tasks': '1' };

async function signIn(browser: Browser, code: string) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto('/');
  await signInHere(page, code);
  return { ctx, page };
}

async function signInHere(page: Page, code: string) {
  await page.getByLabel('Email').fill('owner@example.com');
  await page.getByLabel('Password').fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Use a recovery code' }).click();
  await page.getByLabel('Recovery code').fill(code);
  await page.getByRole('button', { name: /Continue|Verify|Sign in/ }).last().click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await saved(page);
}

async function addTask(page: Page, title: string) {
  await page.keyboard.press('q');
  const box = page.getByRole('dialog', { name: 'Add a task' }).getByRole('textbox', { name: 'New task' });
  await box.fill(title);
  await box.press('Enter');
  await page.keyboard.press('Escape');
}

/** Keys this origin keeps: localStorage, and the IndexedDB store the app uses. */
async function deviceKeys(page: Page): Promise<{ ls: string[]; idb: string[] }> {
  return page.evaluate(`(async () => {
    const ls = Object.keys(localStorage);
    const idb = await new Promise((resolve) => {
      const open = indexedDB.open('ash-tasks');
      open.onerror = () => resolve([]);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('state')) { db.close(); resolve([]); return; }
        const req = db.transaction('state').objectStore('state').getAllKeys();
        req.onsuccess = () => { db.close(); resolve(req.result.map(String)); };
        req.onerror = () => { db.close(); resolve([]); };
      };
    });
    return { ls, idb };
  })()`);
}

const exists = async (page: Page, title: string) => {
  const r = await page.request.get(`/api/search?q=${encodeURIComponent(title)}`, { headers: CSRF });
  return ((await r.json()) as { tasks: { title: string; deletedAt: string | null }[] }).tasks.some((t) => t.title === title && !t.deletedAt);
};

test('a session that ends removes this device’s copy, and unsaved changes wait for you to sign back in', async ({ browser, page: main }) => {
  const [c1, c2] = codes();
  const { ctx, page } = await signIn(browser, c1!);
  await addTask(page, 'Renew the parking permit');
  await saved(page);
  expect((await deviceKeys(page)).idb.some((k) => k.startsWith('ws:'))).toBe(true);

  await ctx.setOffline(true);
  await addTask(page, 'Ask about the storage unit');
  await expect(page.locator('.me-card .sync')).toHaveText('Offline · 1 to save');

  // the session is signed out from another device
  const list = (await (await main.request.get('/api/sessions', { headers: CSRF })).json()) as { sessions: { id: string; current: boolean; lastSeenAt: string }[] };
  const other = list.sessions.filter((s) => !s.current).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))[0]!;
  expect((await main.request.delete(`/api/sessions/${other.id}`, { headers: CSRF })).ok()).toBe(true);

  await ctx.setOffline(false);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('status').filter({ hasText: 'hasn’t been saved yet' })).toContainText('1 change made on this device');
  const keys = await deviceKeys(page);
  expect(keys.idb.filter((k) => k.startsWith('ws:'))).toEqual([]);        // the copy is gone
  expect(keys.ls.filter((k) => k === 'at.boot')).toEqual([]);              // and the cached profile
  // the unsaved change waits, sealed: nothing readable is left in the browser's storage, and the screen shows only a count
  expect(keys.ls.filter((k) => k.startsWith('at.op:'))).toEqual([]);
  expect(keys.idb.filter((k) => k.startsWith('op:'))).toEqual([]);
  const sealed = keys.ls.filter((k) => k.startsWith('at.sealed:'));
  expect(sealed).toHaveLength(1);
  const raw = await page.evaluate((k) => localStorage.getItem(k), sealed[0]!);
  expect(raw).not.toContain('storage unit');
  expect(raw).not.toContain('task.create');
  expect(await page.locator('body').innerText()).not.toContain('storage unit');

  // another account's sealed changes on the same device: never opened or sent as you, and removed when you sign in
  await page.evaluate((v) => localStorage.setItem('at.sealed:987654:abc', v), JSON.stringify({ ...JSON.parse(raw!) as object, n: 2 }));

  await signInHere(page, c2!);
  await expect.poll(() => exists(main, 'Ask about the storage unit')).toBe(true);
  await expect(page.getByText('2 unsaved changes left on this device by another account were removed.')).toBeVisible();
  expect((await deviceKeys(page)).ls.filter((k) => k.startsWith('at.op:') || k.startsWith('at.sealed:'))).toEqual([]);

  // signing out removes everything this device kept
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  const after = await deviceKeys(page);
  expect(after.idb.filter((k) => /^(ws|op):/.test(k))).toEqual([]);
  expect(after.ls.filter((k) => /^at\.(op|boot|refused|sealed)/.test(k))).toEqual([]);
  await ctx.close();
});

test('after a restore, changes made before it wait for your decision', async ({ browser, page: main }) => {
  const [, , c3, c4] = codes();
  const { ctx, page } = await signIn(browser, c3!);
  const snap = (await (await main.request.post('/api/backups', { headers: CSRF, data: {} })).json()) as { id: number };

  await ctx.setOffline(true);
  await addTask(page, 'Made just before the restore');
  await expect(page.locator('.me-card .sync')).toHaveText('Offline · 1 to save');

  // restore the snapshot (a sensitive action: it asks for a code)
  let r = await main.request.post(`/api/backups/${snap.id}/restore`, { headers: CSRF, data: {} });
  if (r.status() === 403) {
    expect((await main.request.post('/api/auth/reauth', { headers: CSRF, data: { code: c4 } })).ok()).toBe(true);
    r = await main.request.post(`/api/backups/${snap.id}/restore`, { headers: CSRF, data: {} });
  }
  expect(r.ok()).toBe(true);

  await ctx.setOffline(false);
  const alert = page.getByRole('alert').filter({ hasText: 'Your tasks were restored from a backup' });
  await expect(alert).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.me-card .sync')).toHaveText('Waiting for you');
  expect(await exists(main, 'Made just before the restore')).toBe(false); // nothing sent while it waits
  await alert.getByRole('button', { name: 'Discard it' }).click();
  await saved(page);
  expect(await exists(main, 'Made just before the restore')).toBe(false);
  await ctx.close();
});
