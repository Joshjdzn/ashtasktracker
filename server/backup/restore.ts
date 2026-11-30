// Restoring a snapshot or an uploaded backup file. In order:
//   1. decrypt and check the file (a wrong key or any tampering is refused)
//   2. snapshot the present first, so the restore itself can be undone
//   3. in one transaction: match accounts by email, replace each table's rows
//      for those accounts in foreign-key order, move id sequences past them,
//      and check the counts against the file
// Works on a brand-new database too (disaster recovery): the account created
// from OWNER_EMAIL is matched by email, and every row is re-pointed to it.

import { gunzipSync } from 'node:zlib';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { SCHEMA_VERSION } from '../db/migrate';
import { badRequest } from '../http';
import { newBatch, record } from '../activity/record';
import { BackupFileError, decryptBackup } from './crypto';
import { BACKUP_TABLES, type BackupData, type Row, createSnapshot } from './snapshot';

export function readBackupFile(file: Buffer, config: Config): BackupData {
  let data: BackupData;
  try {
    data = JSON.parse(gunzipSync(decryptBackup(file, config.backupKey, config.backupKeyId)).toString('utf8')) as BackupData;
  } catch (err) {
    if (err instanceof BackupFileError) throw badRequest(err.message);
    throw badRequest('That backup could not be read.');
  }
  if (data?.format !== 'ash-tasks-backup' || data.version !== 1 || typeof data.tables !== 'object') {
    throw badRequest("That file isn't an Ash Tasks backup.");
  }
  if (Number(data.schemaVersion) > Number(SCHEMA_VERSION)) {
    throw badRequest('That backup comes from a newer version of Ash Tasks. Update this server first, then restore.');
  }
  return data;
}

export interface RestoreResult {
  safetySnapshotId: number | null;
  restored: Record<string, number>;
  accounts: number;
}

export async function restoreBackup(db: Db, config: Config, file: Buffer, actorUserId: number | null): Promise<RestoreResult> {
  const data = readBackupFile(file, config);
  const safety = await createSnapshot(db, config, 'before_restore', { force: true });

  const restored = await db.tx(async (t) => {
    // accounts: matched by email; ids may differ on a new database
    const map = new Map<number, number>();
    const userSpec = BACKUP_TABLES.find((s) => s.mode === 'profile')!;
    for (const u of data.tables[userSpec.name] ?? []) {
      const here = await t.one<{ id: number }>(`SELECT id FROM users WHERE lower(email) = lower($1)`, [u.email]);
      if (!here) continue;
      map.set(Number(u.id), here.id);
      await t.query(
        `UPDATE users SET display_name = $2, home_tz = $3, current_tz = $4, week_start = $5, day_rollover = $6,
                          working_hours = $7, daily_capacity_min = $8 WHERE id = $1`,
        [here.id, u.display_name, u.home_tz, u.current_tz, u.week_start, u.day_rollover, JSON.stringify(u.working_hours), u.daily_capacity_min],
      );
    }
    if (!map.size) throw badRequest('None of the accounts in that backup exist here. Start the server with OWNER_EMAIL set to the backup’s email first.');
    const ids = [...map.values()];

    const tables = BACKUP_TABLES.filter((s) => s.mode === 'replace');
    for (const spec of [...tables].reverse()) {
      await t.query(`DELETE FROM ${spec.name} WHERE (${spec.userColumn} = ANY($1::bigint[]) OR ${spec.userColumn} IS NULL)${spec.where ? ` AND ${spec.where}` : ''}`, [ids]);
    }
    const counts: Record<string, number> = { users: map.size };
    for (const spec of tables) {
      const rows = (data.tables[spec.name] ?? [])
        .map((r): Row | null => {
          const owner = r[spec.userColumn];
          if (owner == null) return r;
          const mapped = map.get(Number(owner));
          return mapped ? { ...r, [spec.userColumn]: mapped } : null;
        })
        .filter((r): r is Row => r !== null);
      const cols = Object.keys(spec.columns);
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const params: unknown[] = [];
        const tuples = chunk.map((r) => `(${cols.map((c) => {
          const v = r[c];
          params.push(spec.jsonColumns?.includes(c) && v != null ? JSON.stringify(v) : v ?? null);
          return `$${params.length}`;
        }).join(', ')})`);
        await t.query(`INSERT INTO ${spec.name} (${cols.join(', ')}) VALUES ${tuples.join(', ')}`, params);
      }
      if (spec.sequenceOf) {
        await t.query(`SELECT setval(pg_get_serial_sequence('${spec.name}', '${spec.sequenceOf}'), greatest((SELECT max(${spec.sequenceOf}) FROM ${spec.name}), 1))`);
      }
      const n = await t.one<{ n: number }>(
        `SELECT count(*)::int8 AS n FROM ${spec.name} WHERE (${spec.userColumn} = ANY($1::bigint[]) OR ${spec.userColumn} IS NULL)${spec.where ? ` AND ${spec.where}` : ''}`, [ids]);
      if (n?.n !== rows.length) throw new Error(`restore check failed for ${spec.name}: expected ${rows.length}, found ${n?.n}`);
      counts[spec.name] = rows.length;
    }
    await record(t, {
      userId: actorUserId, actor: actorUserId ? 'me' : 'system', batchId: newBatch(), entity: 'backup', entityId: safety.id,
      action: 'restored', after: { from: data.createdAt, counts },
    });
    return counts;
  });
  return { safetySnapshotId: safety.id, restored, accounts: restored.users ?? 0 };
}
