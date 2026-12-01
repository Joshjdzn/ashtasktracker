// Shared by the specs: waiting for everything to be saved, a zone where it's
// mid-morning right now (so morning sessions are open whenever the tests run),
// and the phone's no-sideways-scroll check.
import { expect, type Page } from '@playwright/test';
import { CSRF_HEADER } from '../shared/api';

export const saved = (page: Page) => expect(page.locator('.me-card .sync')).toHaveText('All saved', { timeout: 15_000 });

/** A zone where it's between 10:00 and 12:00 right now (so the morning session is open). */
export function morningZone(): string {
  const zones = ['Pacific/Pago_Pago', 'Pacific/Honolulu', 'America/Anchorage', 'America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York',
    'America/Halifax', 'America/Argentina/Buenos_Aires', 'Atlantic/South_Georgia', 'Atlantic/Azores', 'Europe/London', 'Europe/Paris', 'Africa/Cairo',
    'Europe/Moscow', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Brisbane', 'Pacific/Noumea',
    'Asia/Kamchatka', 'Pacific/Tongatapu', 'Pacific/Kiritimati'];
  const hourIn = (z: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: z }).format(new Date()));
  const minute = new Date().getUTCMinutes();
  const want = minute < 45 ? 10 : 11; // well inside 10:00–13:00 for the length of the test
  return zones.find((z) => hourIn(z) === want) ?? zones.find((z) => hourIn(z) === 10 || hourIn(z) === 11)!;
}

export async function setZone(page: Page, zone: string) {
  const res = await page.request.patch('/api/me/profile', { data: { currentTz: zone }, headers: { [CSRF_HEADER]: '1' } });
  expect(res.ok()).toBe(true);
}

export async function noSidewaysScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll).toBeLessThanOrEqual(width);
}
