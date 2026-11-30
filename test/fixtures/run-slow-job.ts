// A second process for test/jobs.test.ts: runs a slow job against the same
// PostgreSQL schema and prints the outcome (ran, locked or already_ran).
import { openPostgres } from '../../server/db/db';
import { runJob, everyHours } from '../../server/jobs/runner';
import { loadConfig } from '../../server/config';

const db = await openPostgres(process.env.TEST_DATABASE_URL!, { searchPath: process.env.TEST_SCHEMA! });
const config = loadConfig({ NODE_ENV: 'test', SESSION_SECRET: 's'.repeat(48), STATIC_DIR: '' });
const now = () => new Date('2026-12-01T15:00:00Z');
const result = await runJob({ db, config, now }, {
  name: 'slow', period: everyHours(3), run: async () => { await new Promise((r) => setTimeout(r, 1500)); },
});
console.log(result);
await db.close();
