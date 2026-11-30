// Snapshots: every table of personal data, exported as JSON, gzipped and
// encrypted (crypto.ts), stored in `backups`. Not included: sessions, sign-in
// attempts, API tokens, sealed secrets, request keys and job bookkeeping. They
// are security, not data, so a rollback can never lock you out or bring back a
// revoked token.
//
// Every table must be listed either in BACKUP_TABLES (in foreign-key order) or
// in NOT_BACKED_UP. A test fails when a migration adds a table to neither.

import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { SCHEMA_VERSION } from '../db/migrate';
import { encryptBackup } from './crypto';
import { snapshotsToKeep } from './retention';

export interface TableSpec {
  name: string;
  /** column expressions as exported (a read expression may format a value) */
  columns: Record<string, string>;
  jsonColumns?: string[];
  userColumn: string;
  where?: string;
  orderBy: string;
  /** 'profile': matched by email and updated, never inserted or deleted (users) */
  mode: 'profile' | 'replace';
  /** a serial id column to move past the restored rows */
  sequenceOf?: string;
}

export const BACKUP_TABLES: TableSpec[] = [
  {
    name: 'users', mode: 'profile', userColumn: 'id', orderBy: 'id',
    columns: {
      id: 'id', email: 'email', display_name: 'display_name', home_tz: 'home_tz', current_tz: 'current_tz',
      week_start: 'week_start', day_rollover: `to_char(day_rollover, 'HH24:MI')`, working_hours: 'working_hours',
      daily_capacity_min: 'daily_capacity_min', created_at: 'created_at',
    },
    jsonColumns: ['working_hours'],
  },
  {
    name: 'user_settings', mode: 'replace', userColumn: 'user_id', where: 'NOT secret', orderBy: 'user_id, key',
    columns: { user_id: 'user_id', key: 'key', value: 'value', updated_at: 'updated_at' },
    jsonColumns: ['value'],
  },
  {
    name: 'activity_log', mode: 'replace', userColumn: 'user_id', orderBy: 'id', sequenceOf: 'id',
    columns: {
      id: 'id', user_id: 'user_id', at: 'at', actor: 'actor', batch_id: 'batch_id', entity: 'entity', entity_id: 'entity_id',
      action: 'action', before: 'before', after: 'after', version_after: 'version_after', undone_at: 'undone_at', undo_of: 'undo_of',
    },
    jsonColumns: ['before', 'after'],
  },
];

export const NOT_BACKED_UP = ['schema_migrations', 'sessions', 'login_attempts', 'api_tokens', 'app_settings', 'request_keys', 'job_runs', 'backups'];

export type Row = Record<string, unknown>;
export interface BackupData {
  format: 'ash-tasks-backup';
  version: 1;
  schemaVersion: string;
  createdAt: string;
  tables: Record<string, Row[]>;
}

export async function exportTables(db: Db): Promise<Record<string, Row[]>> {
  const tables: Record<string, Row[]> = {};
  for (const t of BACKUP_TABLES) {
    const cols = Object.entries(t.columns).map(([as, expr]) => `${expr} AS ${as}`).join(', ');
    tables[t.name] = await db.query<Row>(`SELECT ${cols} FROM ${t.name}${t.where ? ` WHERE ${t.where}` : ''} ORDER BY ${t.orderBy}`);
  }
  return tables;
}

export type SnapshotReason = 'scheduled' | 'startup' | 'manual' | 'before_restore' | 'before_import' | 'uploaded';

/**
 * Take a snapshot. Unless forced, nothing is stored when the data is the same
 * as the newest snapshot's. Old snapshots are pruned to the retention ladder.
 */
export async function createSnapshot(db: Db, config: Config, reason: SnapshotReason, opts: { force?: boolean; now?: Date } = {})
  : Promise<{ id: number; skipped: false } | { id: number | null; skipped: true }> {
  const now = opts.now ?? new Date();
  const tables = await exportTables(db);
  const hashed = JSON.stringify({ schemaVersion: SCHEMA_VERSION, tables });
  const sha = createHash('sha256').update(hashed).digest();
  if (!opts.force) {
    const latest = await db.one<{ id: number; sha256: Buffer }>(`SELECT id, sha256 FROM backups ORDER BY created_at DESC, id DESC LIMIT 1`);
    if (latest && Buffer.from(latest.sha256).equals(sha)) return { id: latest.id, skipped: true };
  }
  const data: BackupData = { format: 'ash-tasks-backup', version: 1, schemaVersion: SCHEMA_VERSION, createdAt: now.toISOString(), tables };
  const file = encryptBackup(gzipSync(Buffer.from(JSON.stringify(data))), config.backupKey, config.backupKeyId);
  const counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));
  const row = await db.one<{ id: number }>(
    `INSERT INTO backups (created_at, reason, sha256, size_bytes, data, key_id, table_counts, schema_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [now.toISOString(), reason, sha, file.length, file, config.backupKeyId, JSON.stringify(counts), SCHEMA_VERSION],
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
