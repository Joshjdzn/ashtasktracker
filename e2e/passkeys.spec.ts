// R14 in the browser, on desktop and phone: Chromium's virtual authenticator
// stands in for Touch ID or a phone's screen lock. Add a passkey in Settings →
// Security, sign out, sign in with it alone; at the code step, use it instead
// of a code; remove it, and it no longer signs in. Real devices (an iPhone, an
// Android phone, a Mac) are a setup check (docs/production.md).
//
// Passkeys need a domain (an IP address can't be a relying party), so this
// runs at localhost, where the app's other tests' sign-in doesn't apply: it
// signs in with a spare recovery code from setup, and adds the passkey with
// another.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const LOCAL = 'http://localhost:4317';
const CSRF = { 'x-ash-tasks': '1' };
const codes = () => JSON.parse(readFileSync('test-results/recovery-codes.json', 'utf8')) as string[];

async function withPassword(page: Page) {
  await page.getByLabel('Email').fill('owner@example.com');
  await page.getByLabel('Password').fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Continue' }).click();
}

test('passkeys: add one, sign in with it alone or instead of a code, remove it', async ({ browser }, info) => {
  const phone = info.project.name === 'phone';
  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ...(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } }),
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  // sign in the usual way (a spare recovery code: 4 on desktop, 5 on the phone)
  await page.goto(LOCAL);
  await withPassword(page);
  await page.getByRole('button', { name: 'Use a recovery code' }).click();
  await page.getByLabel('Recovery code').fill(codes()[phone ? 5 : 4]!);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

  // add a passkey on this device
  await page.goto(`${LOCAL}/settings/security`);
  const panel = page.getByRole('region', { name: 'Passkeys' });
  await expect(panel).toContainText('No passkeys yet.');
  await panel.getByLabel('Name (optional)').fill(phone ? 'Phone' : 'Laptop');
  // adding one needs a code typed for it (here another spare recovery code: 6 on desktop, 7 on the phone)
  await panel.getByLabel('Code from your app').fill(codes()[phone ? 7 : 6]!);
  await panel.getByRole('button', { name: 'Add a passkey on this device' }).click();
  await expect(panel.getByText(phone ? 'Phone' : 'Laptop', { exact: true })).toBeVisible();
  await expect(panel).toContainText('Not used yet');
  await page.screenshot({ path: `test-results/phase8-passkeys${phone ? '-phone' : ''}.png`, fullPage: true });

  // signed out, the passkey alone signs in
  expect((await page.request.post(`${LOCAL}/api/auth/logout`, { headers: CSRF })).ok()).toBe(true);
  await page.goto(LOCAL);
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

  // after a password, instead of a code
  expect((await page.request.post(`${LOCAL}/api/auth/logout`, { headers: CSRF })).ok()).toBe(true);
  await page.goto(LOCAL);
  await withPassword(page);
  await page.getByRole('button', { name: 'Use a passkey instead' }).click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

  // removed, it can't sign in any more
  await page.goto(`${LOCAL}/settings/security`);
  await expect(panel).toContainText('Last used');
  await panel.getByRole('button', { name: /^Remove / }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(panel).toContainText('No passkeys yet.');
  expect((await page.request.post(`${LOCAL}/api/auth/logout`, { headers: CSRF })).ok()).toBe(true);
  await page.goto(LOCAL);
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('alert')).toContainText('That passkey didn’t work here');
  await ctx.close();
});
