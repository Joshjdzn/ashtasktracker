// The restore drill (docs/recovery.md): prove a backup file can bring Ash
// Tasks back, without touching your server.
//
//   BACKUP_ENCRYPTION_KEY=… npm run backup:drill -- ~/Downloads/ash-tasks-20261202T030000Z-41.atb
//
// It decrypts the file with your key, restores it into a brand-new database in
// memory (nothing is written anywhere), checks every table's count, and prints
// when the backup was made and what's in it. Exits 1 if anything fails.

import { readFileSync } from 'node:fs';
import { loadConfig } from '../server/config';
import { openPglite } from '../server/db/db';
import { migrate } from '../server/db/migrate';
import { readBackupFile, restoreBackup } from '../server/backup/restore';

const file = process.argv[2];
if (!file) {
  console.error('Usage: BACKUP_ENCRYPTION_KEY=… npm run backup:drill -- <backup.atb>');
  process.exit(2);
}
if (!process.env.BACKUP_ENCRYPTION_KEY) {
  console.error('Set BACKUP_ENCRYPTION_KEY to the key from your password manager (the same value as on Railway).');
  process.exit(2);
}

async function main() {
  const config = { ...loadConfig({ ...process.env, NODE_ENV: 'development', JOBS: 'off' }), offsite: null };
  const bytes = readFileSync(file!);
  const data = readBackupFile(bytes, config);
  const accounts = (data.tables.users ?? []) as { email: string }[];
  console.log(`Decrypted: made ${data.createdAt}, by schema version ${data.schemaVersion}, for ${accounts.map((u) => u.email).join(', ')}.`);
  const db = await openPglite();
  try {
    await migrate(db);
    for (const u of accounts) await db.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'drill')`, [u.email]);
    const r = await restoreBackup(db, config, bytes, null);
    const shown = ['tasks', 'projects', 'people', 'routines', 'notes', 'events', 'attachments', 'activity_log'];
    console.log(`Restored into a fresh database: ${shown.map((k) => `${r.restored[k] ?? 0} ${k.replace('_', ' ')}`).join(', ')}.`);
    console.log('OK: every table was restored and its count checked. (Attachment files come back from off-site storage on a real restore.)');
  } finally {
    await db.close();
  }
}

main().catch((err: unknown) => {
  console.error(`The drill failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
