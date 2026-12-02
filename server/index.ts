// Start: configuration → database → migrations → the account → a startup
// snapshot (so every update is preceded by a backup) → jobs → listen.

import { buildApp } from './app';
import { ConfigError, loadConfig } from './config';
import { openDb } from './db/db';
import { migrate } from './db/migrate';
import { ensureOwner } from './owner';
import { createSnapshot } from './backup/snapshot';
import { startJobs } from './jobs/runner';
import { JOBS } from './jobs/index';
import { errorSummary } from './log';

process.on('unhandledRejection', (err) => console.error(`[process] unhandled rejection: ${errorSummary(err)}`));

async function main() {
  const config = loadConfig();
  for (const w of config.warnings) console.warn(`[config] ${w}`);
  const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir, ssl: config.pgSsl });
  const { applied } = await migrate(db);
  if (applied.length) console.log(`[db] applied migrations: ${applied.join(', ')}`);
  const owner = await ensureOwner(db, config);
  if (owner.created) console.log(`[auth] created the account ${config.ownerEmail}`);
  try {
    const snap = await createSnapshot(db, config, 'startup');
    console.log(snap.skipped ? '[backup] nothing changed since the last snapshot' : `[backup] startup snapshot ${snap.id}`);
  } catch (err) {
    console.error(`[backup] the startup snapshot failed: ${errorSummary(err)}`);
  }

  const app = await buildApp({ db, config });
  const stopJobs = config.jobs ? startJobs({ db, config, now: () => new Date() }, JOBS) : () => undefined;
  await app.listen({ port: config.port, host: config.host });
  console.log(`[web] Ash Tasks on http://${config.host}:${config.port}${config.staticDir ? '' : ' (API only; run Vite for the client)'}`);

  const shutdown = async () => {
    stopJobs();
    await app.close().catch(() => undefined);
    await db.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) console.error(`[config] ${err.message}`);
  else console.error('[start] failed:', err);
  process.exit(1);
});
