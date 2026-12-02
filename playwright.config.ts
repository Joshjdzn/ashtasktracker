import { defineConfig } from '@playwright/test';

// End-to-end tests against the production build (npm run test:e2e builds first),
// on a fresh embedded database, at desktop and phone widths.
const PORT = 4317;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'off' },
  projects: [
    { name: 'setup', testMatch: /setup\.ts$/, use: { viewport: { width: 1280, height: 800 } } },
    { name: 'desktop', testMatch: /(app|tasks|security|routines|phase3|settle-in|studio|workday|calendar|google|intel|passkeys|a11y)\.spec\.ts$/, dependencies: ['setup'], use: { viewport: { width: 1280, height: 800 }, storageState: 'test-results/state.json' } },
    {
      name: 'phone', testMatch: /(phone|workday|passkeys|a11y)\.spec\.ts$/, dependencies: ['setup'],
      use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3, storageState: 'test-results/state.json' },
    },
  ],
  webServer: [{
    // a stand-in for Google (e2e/fake-google-server.ts): Google is never called from the tests
    command: 'npx tsx e2e/fake-google-server.ts',
    url: 'http://127.0.0.1:4318/healthz',
    reuseExistingServer: false,
    timeout: 60_000,
  }, {
    command: 'rm -rf data/e2e && node dist/server/index.mjs',
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: 'data/e2e', STATIC_DIR: 'dist/client', JOBS: 'off',
      SESSION_SECRET: 'e2e-'.repeat(12), BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString('base64'),
      OWNER_EMAIL: 'owner@example.com', OWNER_PASSWORD: 'correct horse battery staple',
      GOOGLE_CLIENT_ID: 'e2e-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'e2e-secret', GOOGLE_BASE_URL: 'http://127.0.0.1:4318',
    },
  }],
});
