// Signs in once (enrolling two-step verification on the fresh database) and saves
// the session for the other projects. Codes can't be reused, so signing in again
// in every test would collide within one 30-second step.
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { base32Decode, hotp, stepAt } from '../server/auth/totp';

test('sign in and set up two-step verification', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith('http://127.0.0.1:4317')) external.push(r.url()); });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Email').fill('owner@example.com');
  await page.getByLabel('Password').fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Set up two-step sign-in' })).toBeVisible();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  await page.getByText('Can’t scan? Enter the key instead').click();
  const secret = (await page.getByLabel('Setup key').innerText()).replace(/\s/g, '');
  await page.getByLabel('Code from the app').fill(hotp(base32Decode(secret), stepAt(Date.now())));
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();

  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem')).toHaveCount(10);
  // kept for tests that need a separate sign-in of their own (each code works once)
  const codes = await page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allInnerTexts();
  const continueBtn = page.getByRole('button', { name: 'Continue' });
  await expect(continueBtn).toBeDisabled();
  await page.getByLabel('I’ve saved these codes somewhere safe').check();
  await continueBtn.click();

  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  expect(external).toEqual([]);
  await page.context().storageState({ path: 'test-results/state.json' });
  writeFileSync('test-results/totp-secret.txt', secret);
  writeFileSync('test-results/recovery-codes.json', JSON.stringify(codes.map((c) => c.trim())));
});
