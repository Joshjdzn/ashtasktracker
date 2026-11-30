// Conflict-safe undo. A batch is replayed backwards in one transaction, and
// only what nobody has changed since is reverted:
//   · an update reverts each field whose current value still equals the value
//     that change wrote; a field changed since (another device, sync, a later
//     action) is left alone and reported
//   · a creation is removed (soft delete) only if the row is unchanged since
//   · a deletion is restored
// The undo is itself a batch (undo_of), so it can be undone too.

import type { Db } from '../db/db';
import { conflict, notFound } from '../http';
import type { UndoResult } from '../../shared/api';
import { type Actor, type Fields, newBatch, record, sameValue } from './record';

/**
 * What undo may touch. Each entity names its table, the column that scopes it
 * to a user, and how each undoable field is read and written. Table and column
 * names come only from here, never from a request.
 */
interface EntitySpec {
  table: string;
  ownerColumn: string;
  label: string;
  fields: Record<string, { read: string; label: string }>;
  softDelete?: boolean;
}

export const UNDOABLE: Record<string, EntitySpec> = {
  profile: {
    table: 'users',
    ownerColumn: 'id',
    label: 'your profile',
    fields: {
      display_name: { read: 'display_name', label: 'your name' },
      current_tz: { read: 'current_tz', label: 'the current time zone' },
      home_tz: { read: 'home_tz', label: 'the home time zone' },
      day_rollover: { read: `to_char(day_rollover, 'HH24:MI')`, label: 'the day rollover' },
      week_start: { read: 'week_start', label: 'the first day of the week' },
    },
  },
};

interface LogRow {
  id: number;
  entity: string;
  entity_id: number | null;
  action: string;
  before: Fields | null;
  after: Fields | null;
  undone_at: string | null;
}

export async function undoBatch(db: Db, userId: number, batchId: string, actor: Actor = 'me'): Promise<UndoResult & { batchId: string }> {
  return db.tx(async (t) => {
    const rows = await t.query<LogRow>(
      `SELECT id, entity, entity_id, action, before, after, undone_at FROM activity_log
        WHERE batch_id = $1 AND user_id = $2 ORDER BY id DESC FOR UPDATE`,
      [batchId, userId],
    );
    if (!rows.length) throw notFound('That change');
    if (rows.some((r) => r.undone_at)) throw conflict('That change was already undone.', 'already_undone');

    const undoBatchId = newBatch();
    const result: UndoResult = { undone: 0, skipped: [] };

    for (const row of rows) {
      const spec = UNDOABLE[row.entity];
      if (!spec || row.entity_id == null) {
        result.skipped.push({ entity: row.entity, field: '', reason: 'This kind of change can’t be undone.' });
        continue;
      }
      const cols = Object.entries(spec.fields).map(([name, f]) => `${f.read} AS ${name}`).join(', ');
      const current = await t.one<Fields>(
        `SELECT ${cols}${spec.softDelete ? ', deleted_at' : ''} FROM ${spec.table} WHERE id = $1 AND ${spec.ownerColumn} = $2 FOR UPDATE`,
        [row.entity_id, userId],
      );
      if (!current) {
        result.skipped.push({ entity: spec.label, field: '', reason: 'It no longer exists.' });
        continue;
      }

      if (row.action === 'updated' && row.before && row.after) {
        const revert: Fields = {}, revertedFrom: Fields = {};
        for (const [field, wrote] of Object.entries(row.after)) {
          const f = spec.fields[field];
          if (!f) continue;
          if (sameValue(current[field], wrote)) {
            revert[field] = row.before[field] ?? null;
            revertedFrom[field] = current[field];
          } else {
            result.skipped.push({ entity: spec.label, field: f.label, reason: 'It was changed again afterwards, so that newer change was kept.' });
          }
        }
        const names = Object.keys(revert);
        if (names.length) {
          const sets = names.map((n, i) => `${n} = $${i + 3}`).join(', ');
          await t.query(`UPDATE ${spec.table} SET ${sets} WHERE id = $1 AND ${spec.ownerColumn} = $2`, [row.entity_id, userId, ...names.map((n) => revert[n])]);
          await record(t, { userId, actor, batchId: undoBatchId, entity: row.entity, entityId: row.entity_id, action: 'updated', before: revertedFrom, after: revert, undoOf: batchId });
          result.undone += names.length;
        }
      } else if (row.action === 'created' && spec.softDelete) {
        const unchanged = row.after ? Object.keys(row.after).every((k) => !(k in spec.fields) || sameValue(current[k], row.after![k])) : true;
        if (!unchanged || current.deleted_at) {
          result.skipped.push({ entity: spec.label, field: '', reason: 'It was changed after it was created, so it was kept.' });
          continue;
        }
        await t.query(`UPDATE ${spec.table} SET deleted_at = now() WHERE id = $1 AND ${spec.ownerColumn} = $2`, [row.entity_id, userId]);
        await record(t, { userId, actor, batchId: undoBatchId, entity: row.entity, entityId: row.entity_id, action: 'deleted', undoOf: batchId });
        result.undone += 1;
      } else if (row.action === 'deleted' && spec.softDelete) {
        await t.query(`UPDATE ${spec.table} SET deleted_at = NULL WHERE id = $1 AND ${spec.ownerColumn} = $2`, [row.entity_id, userId]);
        await record(t, { userId, actor, batchId: undoBatchId, entity: row.entity, entityId: row.entity_id, action: 'restored', undoOf: batchId });
        result.undone += 1;
      } else {
        result.skipped.push({ entity: spec.label, field: '', reason: 'This kind of change can’t be undone.' });
      }
    }

    await t.query(`UPDATE activity_log SET undone_at = now() WHERE batch_id = $1 AND user_id = $2`, [batchId, userId]);
    return { ...result, batchId: undoBatchId };
  });
}
