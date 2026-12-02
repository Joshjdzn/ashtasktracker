// Phase 8 #7: every major screen through axe (WCAG 2.2 A and AA rules), on a
// computer and on a phone, with some data on it; and the keyboard: focus is
// visible, dialogs keep focus inside and give it back when they close.
// Serious and critical findings fail the test; every finding of any impact is
// written to test-results/a11y-<project>.json for docs/accessibility.md.
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { CSRF_HEADER } from '../shared/api';
import { spec } from '../shared/recurrence/rule';
import { addDays } from '../shared/time/civil';
import { logicalDate } from '../shared/time/logicalday';

const SCREENS: [string, string][] = [
  ['Today', '/'], ['Inbox', '/inbox'], ['Upcoming', '/upcoming'], ['Calendar', '/calendar'], ['Calendar: Month', '/calendar?view=month'],
  ['Calendar: Agenda', '/calendar?view=agenda'], ['Overview', '/overview'],
  ['All tasks', '/tasks'], ['Projects', '/projects'], ['Areas', '/areas'], ['People', '/people'], ['Routines', '/routines'],
  ['Communications', '/communications'], ['Waiting On', '/waiting'], ['Commitments', '/commitments'], ['Capture text', '/capture'],
  ['Suggestions', '/suggestions'], ['Ask', '/ask'], ['Insights', '/insights'], ['Archive', '/archive'], ['Templates', '/templates'],
  ['Weekly review', '/review/week'], ['Notifications', '/notifications'], ['What’s new', '/whats-new'],
  ['Settings', '/settings'], ['Settings: Security', '/settings/security'], ['Settings: Notifications', '/settings/notifications'],
  ['Settings: Calendar', '/settings/calendar'], ['Settings: Backups', '/settings/backups'], ['Settings: Status', '/settings/status'],
  ['Settings: Devices', '/settings/devices'], ['Settings: This device', '/settings/this-device'],
];

interface Finding { screen: string; id: string; impact: string | null; help: string; nodes: number; targets: string[] }

async function ops(page: Page, ...list: Record<string, unknown>[]) {
  const r = await page.request.post('/api/ops', { data: { ops: list.map((o) => ({ id: randomUUID(), ...o })) }, headers: { [CSRF_HEADER]: '1' } });
  const j = await r.json() as { results: { ok: boolean; people?: { id: number }[]; error?: unknown }[] };
  for (const x of j.results) expect(x.ok, JSON.stringify(x.error)).toBe(true);
  return j.results;
}

// enough of everything that each screen shows its rows, chips, sessions and meters, not just its empty state;
// it returns a clean-up, so the specs after this one see what they made and nothing of this one's
async function seed(page: Page): Promise<() => Promise<void>> {
  const today = logicalDate(new Date(), 'UTC'); // a day either way doesn't matter here
  const k = { books: randomUUID(), skip: randomUUID(), photos: randomUUID(), paint: randomUUID(), texts: randomUUID(), vitamins: randomUUID(), block: randomUUID() };
  const [p] = await ops(page, { type: 'person.create', key: randomUUID(), fields: { name: 'Dana Ruiz' } });
  const dana = p!.people![0]!.id;
  await ops(page,
    { type: 'task.create', key: k.books, fields: { title: 'Return the library books', status: 'open', priority: 'high', deadlineDate: addDays(today, -2) } },
    { type: 'task.create', key: k.skip, fields: { title: 'Ask Dana about the skip', status: 'waiting', people: [{ personId: dana, role: 'waiting_on' }] } },
    { type: 'task.create', key: k.photos, fields: { title: 'Send Dana the photos', status: 'open', deadlineDate: addDays(today, -1), people: [{ personId: dana, role: 'promised_to' }] } },
    { type: 'project.create', key: k.paint, fields: { name: 'Hallway paint' } },
    { type: 'routine.create', key: k.texts, ruleKey: randomUUID(), fields: { title: 'Texts', preset: 'communication' },
      rule: spec({ startDate: addDays(today, -3), freq: 'daily', times: [{ at: '09:00', label: 'Morning', after: 180 }, { at: '21:00', label: 'Evening', after: 60 }] }) },
    { type: 'routine.create', key: k.vitamins, ruleKey: randomUUID(), fields: { title: 'Vitamins' }, rule: spec({ startDate: addDays(today, -3), freq: 'daily' }) },
    // a time block an hour from now, so Today's calendar has one
    { type: 'block.create', key: k.block, taskRef: `k:${k.books}`, fields: { startAt: new Date(Date.now() + 3_600_000).toISOString(), endAt: new Date(Date.now() + 7_200_000).toISOString() } },
  );
  const r = await page.request.post('/api/notify/test', { data: { channel: 'bell' }, headers: { [CSRF_HEADER]: '1' } });
  expect(r.ok()).toBe(true);
  return async () => {
    await ops(page,
      { type: 'block.delete', ref: `k:${k.block}` },
      { type: 'task.delete', refs: [`k:${k.books}`, `k:${k.skip}`, `k:${k.photos}`] },
      { type: 'project.delete', ref: `k:${k.paint}` },
      { type: 'routine.delete', ref: `k:${k.texts}` },
      { type: 'routine.delete', ref: `k:${k.vitamins}` },
    );
  };
}

test('every major screen passes axe’s WCAG 2.2 A/AA rules with nothing serious or critical', async ({ page }, info) => {
  test.setTimeout(240_000);
  await page.goto('/');
  const cleanUp = await seed(page);
  const findings: Finding[] = [];
  try {
    for (const [screen, path] of SCREENS) {
      await page.goto(path);
      await expect(page.locator('main h1').first()).toBeVisible();
      await page.waitForLoadState('networkidle').catch(() => undefined);
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      for (const v of r.violations) findings.push({ screen, id: v.id, impact: v.impact ?? null, help: v.help, nodes: v.nodes.length, targets: v.nodes.slice(0, 5).map((n) => n.target.join(' ')) });
    }
  } finally {
    await cleanUp();
  }
  writeFileSync(`test-results/a11y-${info.project.name}.json`, JSON.stringify(findings, null, 1));
  expect(findings.filter((f) => f.impact === 'serious' || f.impact === 'critical'), JSON.stringify(findings, null, 1)).toEqual([]);
});

test('the keyboard: focus shows, and a dialog keeps focus inside and gives it back', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('main h1').first()).toBeVisible();
  // focus is visible on whatever Tab reaches
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    const shown = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return true;
      const s = getComputedStyle(el);
      return (s.outlineStyle !== 'none' && s.outlineWidth !== '0px') || s.boxShadow !== 'none';
    });
    expect(shown).toBe(true);
  }
  // the search dialog: focus starts inside, Tab stays inside, Escape returns it
  const opener = page.getByRole('button', { name: /Search/ }).first();
  if (await opener.isVisible()) {
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('dialog, [role="dialog"]'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '')).toMatch(/Search/);
  }
});
