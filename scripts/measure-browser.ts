// The app in a real browser, on a seeded history (scripts/seed-history.ts):
// how long the screens take to be usable, on a computer and on a phone-sized
// screen with the CPU slowed 4× (roughly a mid-range phone), for
// docs/performance.md.
//
//   npm run build
//   DATABASE_URL=postgres://…/ashtasks_perf_10y PORT=4320 STATIC_DIR=dist/client JOBS=off \
//     SESSION_SECRET=… BACKUP_ENCRYPTION_KEY=… node dist/server/index.mjs &
//   DATABASE_URL=postgres://…/ashtasks_perf_10y npm run measure:browser -- --url http://127.0.0.1:4320 --runs 5
//
// It signs in by making a session for the seeded owner directly in the
// database, so run it only against a seeded copy. It adds a few tasks.

import { chromium, type BrowserContext, type Page } from 'playwright';
import { openDb } from '../server/db/db';
import { createSession } from '../server/auth/sessions';
import { SESSION_COOKIE } from '../shared/api';

const args = process.argv.slice(2);
const arg = (name: string, d: string) => (args.includes(name) ? args[args.indexOf(name) + 1]! : d);
const URL_ = arg('--url', 'http://127.0.0.1:4320');
const RUNS = Number(arg('--runs', '5'));

interface Result { device: string; name: string; median: number; max: number; runs: number; unit: string; note?: string }
const results: Result[] = [];
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
const record = (device: string, name: string, xs: number[], note?: string, unit = 'ms') => {
  const r = { device, name, median: Math.round(median(xs)), max: Math.round(Math.max(...xs)), runs: xs.length, unit, ...(note ? { note } : {}) };
  results.push(r);
  console.error(`${device.padEnd(8)} ${name.padEnd(44)} median ${String(r.median).padStart(6)} ${unit}   max ${String(r.max).padStart(6)} ${unit}${note ? `   ${note}` : ''}`);
};
const timed = async (fn: () => Promise<unknown>) => { const s = performance.now(); await fn(); return performance.now() - s; };

async function main() {
  const db = await openDb({ databaseUrl: process.env.DATABASE_URL ?? null, dataDir: process.env.DATA_DIR });
  const me = (await db.one<{ id: number }>(`SELECT id FROM users ORDER BY id LIMIT 1`))!.id;
  const browser = await chromium.launch();
  const host = new URL(URL_).hostname;

  for (const device of ['desktop', 'phone'] as const) {
    const phone = device === 'phone';
    const fresh = async (): Promise<{ ctx: BrowserContext; page: Page }> => {
      const token = await createSession(db, me, { trusted: true, ip: '127.0.0.1', userAgent: 'measure-browser', deviceHash: null }, true);
      const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
      await ctx.addCookies([{ name: SESSION_COOKIE, value: token, domain: host, path: '/', httpOnly: true, sameSite: 'Lax' }]);
      const page = await ctx.newPage();
      if (phone) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
      return { ctx, page };
    };
    const heading = (page: Page, name: string | RegExp) => page.locator('main h1').filter({ hasText: name }).first().waitFor({ timeout: 120_000 });
    // the next frame drawn: what was just rendered is on screen
    const painted = (page: Page) => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    // moving inside the app, as a link does (no page load)
    const go = (page: Page, path: string) => page.evaluate((p) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
    // the server's answer to a request the app makes (the phone layout has no sync line on screen to watch)
    const answered = (page: Page, path: string, method = 'GET') => page.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === method && r.ok(), { timeout: 120_000 });
    const idle = (page: Page) => page.waitForLoadState('networkidle').catch(() => undefined);
    // an interaction is timed once the app has finished opening (its sync and first calculations), not while it's busy
    const settled = async (page: Page) => { await idle(page); await page.waitForTimeout(1000); };

    // a new device: nothing stored, the whole working set comes down, Today shows
    const cold: number[] = [], coldSynced: number[] = [], warm: number[] = [];
    let keep: { ctx: BrowserContext; page: Page } | null = null;
    for (let i = 0; i < RUNS; i++) {
      const f = await fresh();
      const s0 = performance.now();
      const sync = answered(f.page, '/api/sync');
      await f.page.goto(URL_); await heading(f.page, 'Today'); await painted(f.page);
      cold.push(performance.now() - s0);
      await sync; await painted(f.page);
      coldSynced.push(performance.now() - s0);
      await idle(f.page);
      // the same device again: opening the app with its copy stored
      warm.push(await timed(async () => { await f.page.reload(); await heading(f.page, 'Today'); await painted(f.page); }));
      if (keep) await keep.ctx.close();
      keep = f;
    }
    record(device, 'open, a new device (to Today)', cold);
    record(device, 'open, a new device (everything synced)', coldSynced);
    record(device, 'open again (stored copy, to Today)', warm);
    const { ctx, page } = keep!;
    await idle(page);

    // moving between the main screens
    for (const [name, path, h] of [['Overview', '/overview', 'Overview'], ['All tasks', '/tasks', 'All tasks'], ['Calendar (week)', '/calendar?view=week', /Calendar|December|November|January/],
      ['Insights', '/insights', 'Insights'], ['Today', '/', 'Today']] as const) {
      const xs: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        await go(page, '/whats-new'); await heading(page, /What/);
        xs.push(await timed(async () => {
          await go(page, path);
          await heading(page, h);
          if (path === '/tasks') await page.locator('main [role="listitem"], main li').first().waitFor({ timeout: 120_000 });
          if (path === '/insights') await page.locator('main table').first().waitFor({ timeout: 120_000 });
          await painted(page);
        }));
      }
      record(device, `go to ${name}`, xs);
    }

    // search, with the server's answer
    {
      const xs: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        await page.goto(URL_); await heading(page, 'Today'); await settled(page);
        await page.keyboard.press('ControlOrMeta+k');
        const box = page.getByRole('textbox', { name: 'Search' });
        await box.waitFor();
        xs.push(await timed(async () => { await box.fill(i % 2 ? 'boiler service' : 'dentist'); await page.getByRole('option').first().waitFor({ timeout: 60_000 }); }));
        await page.keyboard.press('Escape');
      }
      record(device, 'search (first result shown)', xs);
    }

    // a new task: shown, then saved to the server
    {
      const shown: number[] = [], saved: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        await page.goto(`${URL_}/inbox`); await page.locator('main h1').first().waitFor(); await settled(page);
        await page.keyboard.press('q');
        const box = page.getByRole('dialog', { name: 'Add a task' }).getByRole('textbox', { name: 'New task' });
        await box.waitFor();
        const title = `Measured ${device} ${Date.now()}`;
        await box.fill(title);
        const save = answered(page, '/api/ops', 'POST');
        const s = performance.now();
        await box.press('Enter');
        await page.keyboard.press('Escape');
        await page.locator('main').getByText(title).first().waitFor({ timeout: 60_000 });
        shown.push(performance.now() - s);
        await save;
        saved.push(performance.now() - s);
      }
      record(device, 'add a task (in the list)', shown);
      record(device, 'add a task (saved to the server)', saved);
    }

    // the calendar: the next week, and the next month
    for (const view of ['week', 'month'] as const) {
      const xs: number[] = [];
      await page.goto(`${URL_}/calendar?view=${view}`); await heading(page, /./); await settled(page);
      for (let i = 0; i < RUNS; i++) {
        const before = await page.locator('.cal-title').first().innerText();
        xs.push(await timed(async () => {
          await page.getByRole('button', { name: `Next ${view}` }).click();
          await page.waitForFunction((b) => document.querySelector('.cal-title')?.textContent !== b, before, { timeout: 60_000 });
          await painted(page);
        }));
      }
      record(device, `calendar: next ${view}`, xs);
    }

    // memory, on Today with everything loaded
    await page.goto(URL_); await heading(page, 'Today'); await idle(page);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('HeapProfiler.collectGarbage');
    await cdp.send('Performance.enable');
    const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
    const stored = await page.evaluate(async () => { const e = await navigator.storage.estimate(); return e.usage ?? 0; });
    record(device, 'JS heap after Today', [Math.round((m.JSHeapUsedSize ?? 0) / 1048576)], `stored on the device: ${(stored / 1048576).toFixed(1)} MB; DOM nodes ${m.Nodes}`, 'MB');

    // offline: the network off, the app opened again from what the device keeps
    {
      const xs: number[] = [];
      await page.waitForTimeout(1000); // the service worker installs on the first visit
      for (let i = 0; i < RUNS; i++) {
        await ctx.setOffline(true);
        xs.push(await timed(async () => { await page.reload(); await heading(page, 'Today'); }));
        await ctx.setOffline(false);
      }
      record(device, 'open offline (to Today)', xs);
    }
    await ctx.close();
  }
  await browser.close();
  await db.close();
  console.log(JSON.stringify({ url: URL_, runs: RUNS, results }));
}

main().catch((err: unknown) => { console.error(err); process.exit(1); });
