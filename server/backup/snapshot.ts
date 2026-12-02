// Snapshots: every table of personal data, exported as JSON, gzipped and
// encrypted (crypto.ts), stored in `backups`. Not included: sessions, sign-in
// attempts, API tokens, sealed secrets, request keys and job bookkeeping. They
// are security, not data, so a rollback can never lock you out or bring back a
// revoked token.
//
// Every table must be listed either in BACKUP_TABLES (in foreign-key order) or
// in NOT_BACKED_UP. A test fails when a migration adds a table to neither.

import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { SCHEMA_VERSION } from '../db/migrate';
import { encryptBackup } from './crypto';
import { snapshotsToKeep } from './retention';
import { markBackedUp } from './blobs';

export interface TableSpec {
  name: string;
  /** 'profile': matched by email and updated, never inserted or deleted (users) */
  mode: 'profile' | 'replace';
  /** the column holding the owner; null for a child table, which goes and comes back with its parent */
  userColumn: string | null;
  /** a child table's parent, for counting what was restored */
  parent?: { table: string; column: string };
  where?: string;
  orderBy: string;
  /** a serial id column to move past the restored rows */
  sequence?: string;
  /** columns pointing at the same table: inserted empty, then filled in (a subtask can come before its parent) */
  selfRefs?: string[];
  /** explicit columns (profile only); otherwise every stored column, read from the database */
  columns?: Record<string, string>;
}

/** Every table of personal data, in foreign-key order (parents first). */
export const BACKUP_TABLES: TableSpec[] = [
  {
    name: 'users', mode: 'profile', userColumn: 'id', orderBy: 'id',
    columns: {
      id: 'id', email: 'email', display_name: 'display_name', home_tz: 'home_tz', current_tz: 'current_tz',
      week_start: 'week_start', day_rollover: `to_char(day_rollover, 'HH24:MI')`, working_hours: 'working_hours',
      daily_capacity_min: 'daily_capacity_min', created_at: 'created_at',
    },
  },
  { name: 'user_settings', mode: 'replace', userColumn: 'user_id', where: 'NOT secret', orderBy: 'user_id, key' },
  { name: 'activity_log', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'templates', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'template_versions', mode: 'replace', userColumn: null, parent: { table: 'templates', column: 'template_id' }, orderBy: 'template_id, version' },
  { name: 'custom_fields', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'areas', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'projects', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'project_sections', mode: 'replace', userColumn: null, parent: { table: 'projects', column: 'project_id' }, orderBy: 'id', sequence: 'id' },
  { name: 'people', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'tags', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'saved_views', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'routine_groups', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'routines', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id', selfRefs: ['prep_for'] },
  { name: 'routine_rules', mode: 'replace', userColumn: null, parent: { table: 'routines', column: 'routine_id' }, orderBy: 'id', sequence: 'id' },
  { name: 'routine_pauses', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'tasks', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id', selfRefs: ['parent_id', 'carried_into_id'] },
  { name: 'checklist_items', mode: 'replace', userColumn: null, parent: { table: 'tasks', column: 'task_id' }, orderBy: 'id', sequence: 'id' },
  { name: 'task_dependencies', mode: 'replace', userColumn: null, parent: { table: 'tasks', column: 'task_id' }, orderBy: 'task_id, depends_on_id' },
  { name: 'task_people', mode: 'replace', userColumn: null, parent: { table: 'tasks', column: 'task_id' }, orderBy: 'task_id, person_id, role' },
  { name: 'task_tags', mode: 'replace', userColumn: null, parent: { table: 'tasks', column: 'task_id' }, orderBy: 'task_id, tag_id' },
  { name: 'progress_entries', mode: 'replace', userColumn: null, parent: { table: 'tasks', column: 'task_id' }, orderBy: 'id', sequence: 'id' },
  // time blocks before time entries: a block's recorded time names its block
  { name: 'time_blocks', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'time_entries', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'notes', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'task_field_values', mode: 'replace', userColumn: null, parent: { table: 'tasks', column: 'task_id' }, orderBy: 'task_id, field_id' },
  { name: 'reviews', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  // the attachment rows; their content stays in blobs, which outlive any backup that names them (§13)
  { name: 'attachments', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  // calendars and the events in them (Google's mirrored, with your appointments) and the tasks tied to them (time blocks
  // are above); a restore clears each calendar's sync token, so the next sync checks everything against Google (§11)
  { name: 'calendars', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'events', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
  { name: 'task_event_links', mode: 'replace', userColumn: null, parent: { table: 'tasks', column: 'task_id' }, orderBy: 'id', sequence: 'id' },
  // what you decided about suggestions (dismissed, snoozed, accepted), so a restore doesn't bring back ones you set aside
  { name: 'suggestion_states', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequence: 'id' },
];

// notifications and deliveries are a log the planner remakes; push subscriptions belong to a device's browser (it subscribes again)
// blobs: attachment content, stored once by its SHA-256 and kept while any snapshot names it (a snapshot holds the
// rows, not the bytes, so it stays small); it goes off-site on its own (server/backup/blobs.ts)
// backup_ops, offsite_snapshots, offsite_files and offsite_cleanup_runs: bookkeeping about the backups themselves (R33)
// calendar_accounts hold sealed Google tokens (reconnecting finds the calendars again by email); oauth_states are
// sign-ins in progress; event_series is how far each series has been fetched (fetched again after a restore)
// ai_requests: a usage log of AI requests (counts and sizes only), which the limits are counted from
// passkeys and webauthn_challenges: credentials, like sessions and tokens (a rollback can't bring back one you removed)
export const NOT_BACKED_UP = ['schema_migrations', 'sessions', 'login_attempts', 'api_tokens', 'app_settings', 'request_keys', 'job_runs', 'backups', 'notifications', 'deliveries', 'push_subscriptions', 'blobs',
  'backup_ops', 'offsite_snapshots', 'offsite_files', 'offsite_cleanup_runs', 'calendar_accounts', 'oauth_states', 'event_series', 'calendar_feeds', 'ai_requests',
  'passkeys', 'webauthn_challenges'];

/** The attachment content (SHA-256) a snapshot's rows name. */
export const blobRefsOf = (tables: Record<string, Row[]>): string[] =>
  [...new Set((tables.attachments ?? []).map((a) => String(a.sha256)).filter((s) => /^[0-9a-f]{64}$/.test(s)))].sort();

/**
 * Run a backup operation with a marker the off-site cleanup can see (from any process): it never deletes while one is
 * open. The marker is committed before the work starts and closed when it ends, however it ends.
 */
export async function backupOp<T>(db: Db, kind: 'snapshot' | 'restore' | 'offsite_upload', fn: () => Promise<T>): Promise<T> {
  const op = await db.one<{ id: number }>(`INSERT INTO backup_ops (kind) VALUES ($1) RETURNING id`, [kind]);
  try {
    return await fn();
  } finally {
    await db.query(`UPDATE backup_ops SET finished_at = now() WHERE id = $1`, [op!.id]);
  }
}

export type Row = Record<string, unknown>;
export interface BackupData {
  format: 'ash-tasks-backup';
  version: 1;
  schemaVersion: string;
  createdAt: string;
  tables: Record<string, Row[]>;
}

/** A table's stored (not generated) columns, and which of them are json. */
export async function storedColumns(db: Db, table: string): Promise<{ name: string; json: boolean }[]> {
  const rows = await db.query<{ column_name: string; data_type: string }>(
    `SELECT column_name, data_type FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`, [table]);
  return rows.map((r) => ({ name: r.column_name, json: r.data_type === 'jsonb' || r.data_type === 'json' }));
}

/** Every table, read from one consistent view (db.snapshot): a change made meanwhile is in all of it or none of it. */
export async function exportTables(db: Db): Promise<Record<string, Row[]>> {
  return db.snapshot(async (s) => {
    const tables: Record<string, Row[]> = {};
    for (const t of BACKUP_TABLES) tables[t.name] = await tableRows(s, t);
    return tables;
  });
}

/** One table's rows, as a snapshot holds them. */
async function tableRows(db: Db, t: TableSpec): Promise<Row[]> {
  const cols = t.columns
    ? Object.entries(t.columns).map(([as, expr]) => `${expr} AS ${as}`).join(', ')
    : (await storedColumns(db, t.name)).map((c) => c.name).join(', ');
  return db.query<Row>(`SELECT ${cols} FROM ${t.name}${t.where ? ` WHERE ${t.where}` : ''} ORDER BY ${t.orderBy}`);
}

export type SnapshotReason = 'scheduled' | 'startup' | 'manual' | 'before_restore' | 'before_import' | 'uploaded';

/**
 * Take a snapshot. Unless forced, nothing is stored when the data is the same
 * as the newest snapshot's. Old snapshots are pruned to the retention ladder.
 */
export async function createSnapshot(db: Db, config: Config, reason: SnapshotReason, opts: { force?: boolean; now?: Date } = {})
  : Promise<{ id: number; skipped: false } | { id: number | null; skipped: true }> {
  return backupOp(db, 'snapshot', () => takeSnapshot(db, config, reason, opts));
}

async function takeSnapshot(db: Db, config: Config, reason: SnapshotReason, opts: { force?: boolean; now?: Date })
  : Promise<{ id: number; skipped: false } | { id: number | null; skipped: true }> {
  const now = opts.now ?? new Date();
  // One table at a time, from one consistent view: each is read, written into the file and let go before the next,
  // so a long history never sits in memory whole (ten years: ~700 MB at the peak before, docs/performance.md).
  // The file is the JSON of a BackupData, byte for byte, and the hash is of {schemaVersion, tables}, as it always was.
  const head = JSON.stringify({ format: 'ash-tasks-backup', version: 1, schemaVersion: SCHEMA_VERSION, createdAt: now.toISOString() } satisfies Omit<BackupData, 'tables'>);
  const hash = createHash('sha256').update(`{"schemaVersion":${JSON.stringify(SCHEMA_VERSION)},"tables":{`);
  const gzip = createGzip();
  const chunks: Buffer[] = [];
  gzip.on('data', (c: Buffer) => chunks.push(c));
  const ended = new Promise<void>((ok, fail) => { gzip.on('end', ok); gzip.on('error', fail); });
  const write = (text: string) => new Promise<void>((ok, fail) => { gzip.write(text, (err) => (err ? fail(err) : ok())); });
  const counts: Record<string, number> = {};
  let refs: string[] = [];
  await write(`${head.slice(0, -1)},"tables":{`);
  await db.snapshot(async (s) => {
    for (const [i, t] of BACKUP_TABLES.entries()) {
      const rows = await tableRows(s, t);
      counts[t.name] = rows.length;
      if (t.name === 'attachments') refs = blobRefsOf({ attachments: rows });
      const part = `${i ? ',' : ''}${JSON.stringify(t.name)}:${JSON.stringify(rows)}`;
      hash.update(part);
      await write(part);
    }
  });
  hash.update('}}');
  gzip.end('}}');
  await ended;
  // the attachment files these rows name must outlive this snapshot (server/backup/blobs.ts)
  await markBackedUp(db, now, refs);
  const sha = hash.digest();
  if (!opts.force) {
    const latest = await db.one<{ id: number; sha256: Buffer }>(`SELECT id, sha256 FROM backups ORDER BY created_at DESC, id DESC LIMIT 1`);
    if (latest && Buffer.from(latest.sha256).equals(sha)) return { id: latest.id, skipped: true };
  }
  const file = encryptBackup(Buffer.concat(chunks), config.backupKey, config.backupKeyId);
  const row = await db.one<{ id: number }>(
    `INSERT INTO backups (created_at, reason, sha256, size_bytes, data, key_id, table_counts, schema_version, blob_refs)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [now.toISOString(), reason, sha, file.length, file, config.backupKeyId, JSON.stringify(counts), SCHEMA_VERSION, refs],
  );
  await pruneSnapshots(db, config, now);
  return { id: row!.id, skipped: false };
}

export async function pruneSnapshots(db: Db, config: Config, now: Date): Promise<number> {
  const list = await db.query<{ id: number; created_at: string; pinned: boolean }>(`SELECT id, created_at, pinned FROM backups`);
  const keep = snapshotsToKeep(list.map((b) => ({ id: b.id, createdAt: b.created_at, pinned: b.pinned })), now, config.defaultTz);
  const drop = list.filter((b) => !keep.has(b.id)).map((b) => b.id);
  if (drop.length) await db.query(`DELETE FROM backups WHERE id = ANY($1::bigint[])`, [drop]);
  return drop.length;
}
