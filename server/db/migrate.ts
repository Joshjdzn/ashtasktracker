// Append-only migrations. Never edit one that has shipped: add the next file
// and list it below. Each runs once, in its own transaction, under a lock so
// two processes starting together take turns.

import type { Db } from './db';
import m001 from './migrations/001_foundation';
import m002 from './migrations/002_trusted_devices';
import m003 from './migrations/003_library';
import m004 from './migrations/004_tasks';
import m005 from './migrations/005_trusted_days';
import m006 from './migrations/006_routines';
import m007 from './migrations/007_people_time';
import m008 from './migrations/008_notifications';
import m009 from './migrations/009_people_projects';
import m010 from './migrations/010_project_tools';
import m011 from './migrations/011_offsite_retention';
import m012 from './migrations/012_calendar';
import m013 from './migrations/013_calendar_feeds';
import m014 from './migrations/014_intelligence';
import m015 from './migrations/015_hardening';
import m016 from './migrations/016_passkey_addresses';
import m017 from './migrations/017_foreign_key_indexes';
import m018 from './migrations/018_sync_indexes';

export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  { version: 1, name: 'foundation', sql: m001 },
  { version: 2, name: 'trusted_devices', sql: m002 },
  { version: 3, name: 'library', sql: m003 },
  { version: 4, name: 'tasks', sql: m004 },
  { version: 5, name: 'trusted_days', sql: m005 },
  { version: 6, name: 'routines', sql: m006 },
  { version: 7, name: 'people_time', sql: m007 },
  { version: 8, name: 'notifications', sql: m008 },
  { version: 9, name: 'people_projects', sql: m009 },
  { version: 10, name: 'project_tools', sql: m010 },
  { version: 11, name: 'offsite_retention', sql: m011 },
  { version: 12, name: 'calendar', sql: m012 },
  { version: 13, name: 'calendar_feeds', sql: m013 },
  { version: 14, name: 'intelligence', sql: m014 },
  { version: 15, name: 'hardening', sql: m015 },
  { version: 16, name: 'passkey_addresses', sql: m016 },
  { version: 17, name: 'foreign_key_indexes', sql: m017 },
  { version: 18, name: 'sync_indexes', sql: m018 },
];

/** The newest migration this code knows: recorded in every backup. */
export const SCHEMA_VERSION = String(MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0);

export async function migrate(db: Db): Promise<{ applied: string[] }> {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    const did = await db.tx(async (t) => {
      await t.query(`SELECT pg_advisory_xact_lock(hashtextextended('migrations', 0))`);
      if (await t.one(`SELECT 1 FROM schema_migrations WHERE version = $1`, [m.version])) return false;
      await t.exec(m.sql);
      await t.query(`INSERT INTO schema_migrations (version, name) VALUES ($1, $2)`, [m.version, m.name]);
      return true;
    });
    if (did) applied.push(`${String(m.version).padStart(3, '0')}_${m.name}`);
  }
  return { applied };
}
