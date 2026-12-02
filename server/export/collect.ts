// What the export (R30) holds: every row that's yours, from every table of
// personal data, read in the same order as a backup (server/backup/snapshot.ts)
// but only your account's rows, and without anything that's a credential.
//
// Every table must be exported (BACKUP_TABLES) or listed in NOT_EXPORTED with
// the reason; a test fails on a new table that's neither. Within an exported
// table, columns that hold credentials or bookkeeping (SECRET_COLUMN) are left
// out, and the account row is only its profile.

import type { Db } from '../db/db';
import { BACKUP_TABLES, storedColumns, type Row } from '../backup/snapshot';

/** Tables left out of the export, and why (in plain words; the README lists them). */
export const NOT_EXPORTED: Record<string, string> = {
  schema_migrations: 'the database’s own bookkeeping',
  sessions: 'sign-in sessions are credentials',
  login_attempts: 'sign-in security records',
  api_tokens: 'access tokens are credentials (their names and permissions are in your history)',
  app_settings: 'the server’s own keys and settings',
  request_keys: 'protection against the same change being sent twice',
  job_runs: 'background job bookkeeping',
  backups: 'the encrypted disaster-recovery copies themselves (download them from Settings → Backups)',
  notifications: 'reminders already sent, which the app plans again from your tasks',
  deliveries: 'where each reminder was sent, and when',
  push_subscriptions: 'each device’s browser holds its own',
  blobs: 'attachment contents: they’re the files under attachments/',
  backup_ops: 'bookkeeping about backups',
  offsite_snapshots: 'bookkeeping about off-site backups',
  offsite_files: 'bookkeeping about off-site backups',
  offsite_cleanup_runs: 'bookkeeping about off-site backups',
  calendar_accounts: 'Google sign-in tokens are credentials (your calendars and their events are included)',
  oauth_states: 'sign-ins in progress',
  event_series: 'how far Google’s repeating events have been read',
  calendar_feeds: 'your private calendar feed’s secret address',
  ai_requests: 'a count of AI requests for your limits (no text is kept)',
  passkeys: 'passkeys are credentials',
  webauthn_challenges: 'passkey sign-ins in progress',
};

/** Columns that hold credentials or internal bookkeeping, in any table: never exported. */
export const SECRET_COLUMN = /password|totp|recovery|secret|sealed|token|_hash$|^watch_|^idempotency_key$|^search$/;

/** The exported columns of a table (its stored columns, less SECRET_COLUMN). */
async function columnsOf(db: Db, table: string): Promise<string[]> {
  return (await storedColumns(db, table)).map((c) => c.name).filter((n) => !SECRET_COLUMN.test(n));
}

/** Every table of yours, in foreign-key order, keyed by table name. */
export async function collect(db: Db, userId: number): Promise<Record<string, Row[]>> {
  // one consistent view, like a backup: a change made meanwhile is in all of the export or none of it
  return db.snapshot((s) => collectFrom(s, userId));
}

async function collectFrom(db: Db, userId: number): Promise<Record<string, Row[]>> {
  const out: Record<string, Row[]> = {};
  for (const t of BACKUP_TABLES) {
    const cols = t.columns
      ? Object.entries(t.columns).map(([as, expr]) => `${expr} AS ${as}`).join(', ')
      : (await columnsOf(db, t.name)).join(', ');
    // identifiers come from the fixed list above; the account is the only parameter
    const mine = t.userColumn ? `${t.userColumn} = $1` : `${t.parent!.column} IN (SELECT id FROM ${t.parent!.table} WHERE user_id = $1)`;
    out[t.name] = await db.query<Row>(`SELECT ${cols} FROM ${t.name} WHERE ${mine}${t.where ? ` AND ${t.where}` : ''} ORDER BY ${t.orderBy}`, [userId]);
  }
  return out;
}
