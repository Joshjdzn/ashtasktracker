// Restoring a snapshot or an uploaded backup file. In order:
//   1. decrypt and check the file (a wrong key or any tampering is refused)
//   2. snapshot the present first, so the restore itself can be undone
//   3. in one transaction, with timestamp triggers standing aside: match
//      accounts by email, remove their rows (children go with their parents),
//      put the backup's rows back in foreign-key order, move id sequences past
//      them, check the counts, and change the sync epoch so every device reloads
// Works on a brand-new database too (disaster recovery): the account created
// from OWNER_EMAIL is matched by email, and every row is re-pointed to it.

import { gunzipSync } from 'node:zlib';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { SCHEMA_VERSION } from '../db/migrate';
import { badRequest } from '../http';
import { newBatch, record } from '../activity/record';
import { BackupFileError, decryptBackup } from './crypto';
import { BACKUP_TABLES, type BackupData, type Row, backupOp, createSnapshot, storedColumns } from './snapshot';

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
  // while it runs, the off-site cleanup deletes nothing (R33)
  return backupOp(db, 'restore', () => restore(db, config, file, actorUserId));
}

async function restore(db: Db, config: Config, file: Buffer, actorUserId: number | null): Promise<RestoreResult> {
  const data = readBackupFile(file, config);
  const safety = await createSnapshot(db, config, 'before_restore', { force: true });

  const restored = await db.tx(async (t) => {
    await t.query(`SELECT set_config('ash.restoring', 'on', true)`);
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
    // remove: owner tables, children last-in-first-out (their parents' deletes take the children)
    for (const spec of [...tables].reverse()) {
      if (!spec.userColumn) continue;
      await t.query(`DELETE FROM ${spec.name} WHERE (${spec.userColumn} = ANY($1::bigint[]) OR ${spec.userColumn} IS NULL)${spec.where ? ` AND ${spec.where}` : ''}`, [ids]);
    }
    const counts: Record<string, number> = { users: map.size };
    for (const spec of tables) {
      const here = await storedColumns(t, spec.name);
      const json = new Set(here.filter((c) => c.json).map((c) => c.name));
      const rows = (data.tables[spec.name] ?? [])
        .map((r): Row | null => {
          if (!spec.userColumn) return r;
          const owner = r[spec.userColumn];
          if (owner == null) return r;
          const mapped = map.get(Number(owner));
          return mapped ? { ...r, [spec.userColumn]: mapped } : null;
        })
        .filter((r): r is Row => r !== null);
      const cols = here.map((c) => c.name).filter((c) => rows.length === 0 || c in rows[0]!);
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const params: unknown[] = [];
        const tuples = chunk.map((r) => `(${cols.map((c) => {
          let v = r[c] ?? null;
          if (spec.selfRefs?.includes(c)) v = null;
          params.push(json.has(c) && v != null ? JSON.stringify(v) : v);
          return `$${params.length}`;
        }).join(', ')})`);
        await t.query(`INSERT INTO ${spec.name} (${cols.join(', ')}) VALUES ${tuples.join(', ')}`, params);
      }
      for (const ref of spec.selfRefs ?? []) {
        for (const r of rows.filter((x) => x[ref] != null)) await t.query(`UPDATE ${spec.name} SET ${ref} = $2 WHERE id = $1`, [r.id, r[ref]]);
      }
      if (spec.sequence) {
        await t.query(`SELECT setval(pg_get_serial_sequence('${spec.name}', '${spec.sequence}'), greatest((SELECT max(${spec.sequence}) FROM ${spec.name}), 1))`);
      }
      const n = spec.userColumn
        ? await t.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM ${spec.name} WHERE (${spec.userColumn} = ANY($1::bigint[]) OR ${spec.userColumn} IS NULL)${spec.where ? ` AND ${spec.where}` : ''}`, [ids])
        : await t.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM ${spec.name} c JOIN ${spec.parent!.table} p ON p.id = c.${spec.parent!.column} WHERE p.user_id = ANY($1::bigint[])`, [ids]);
      if (n?.n !== rows.length) throw new Error(`restore check failed for ${spec.name}: expected ${rows.length}, found ${n?.n}`);
      counts[spec.name] = rows.length;
    }
    // every device reloads from scratch: what changed underneath them can't come as a delta
    await t.query(`UPDATE users SET sync_epoch = gen_random_uuid() WHERE id = ANY($1::bigint[])`, [ids]);
    // calendars: the sync tokens and push channels in the backup are stale; the next sync checks everything against
    // Google by each event's id, so nothing is duplicated and every link keeps its event (ARCHITECTURE.md §11)
    await t.query(`UPDATE calendars SET sync_token = NULL, dirty_at = now(), watch_channel_id = NULL, watch_token_hash = NULL, watch_resource_id = NULL, watch_expires_at = NULL
                    WHERE user_id = ANY($1::bigint[])`, [ids]);
    await t.query(`DELETE FROM event_series WHERE calendar_id IN (SELECT id FROM calendars WHERE user_id = ANY($1::bigint[]))`, [ids]);
    await t.query(`SELECT set_config('ash.restoring', 'off', true)`);
    await record(t, {
      userId: actorUserId, actor: actorUserId ? 'me' : 'system', batchId: newBatch(), entity: 'backup', entityId: safety.id,
      action: 'restored', after: { from: data.createdAt, counts },
    });
    return counts;
  });
  return { safetySnapshotId: safety.id, restored, accounts: restored.users ?? 0 };
}
