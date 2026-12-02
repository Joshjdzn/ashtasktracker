// History you can undo, safely.
//
// writeWithHistory() is how every edit is made: it reads the fields before,
// writes, reads them again, and records only what changed, in the values the
// database actually holds. Undo compares against exactly those values.
//
// undoBatch() replays a batch backwards in one transaction, reverting only what
// nobody has changed since:
//   · an update reverts each field whose current value still equals the value
//     that change wrote; a field changed since (another device, sync, a later
//     action) is left alone and reported. Linked fields (a status and its
//     completion time) go back together or not at all
//   · a creation is removed (soft delete) only if the row is unchanged since
//   · a deletion is restored
// The undo is itself a batch (undo_of), so it can be undone too.

import type { Db } from '../db/db';
import { conflict, notFound } from '../http';
import type { UndoResult } from '../../shared/api';
import { type Actor, type Fields, newBatch, record, sameValue } from './record';

export interface VirtualField {
  label: string;
  read(db: Db, id: number): Promise<unknown>;
  write(db: Db, id: number, value: unknown, userId: number): Promise<void>;
}

/**
 * What undo may touch. Table, column and predicate text come only from here,
 * never from a request.
 */
export interface EntitySpec {
  table: string;
  /** SQL that limits the row to the user's own ($2 = user id) */
  owner: string;
  label: string;
  /** json: a jsonb column (values are written as JSON text, so an array stays an array) */
  fields: Record<string, { read: string; label: string; json?: boolean }>;
  virtual?: Record<string, VirtualField>;
  /** fields that are reverted together or not at all */
  linked?: string[][];
  softDelete?: boolean;
  /** derived values to bring back in line after a write (resolved instants) */
  afterWrite?: (db: Db, id: number, userId: number, at?: Date) => Promise<void>;
}

export const UNDOABLE: Record<string, EntitySpec> = {
  profile: {
    table: 'users',
    owner: 'id = $2',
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

export function registerUndoable(name: string, spec: EntitySpec) {
  UNDOABLE[name] = spec;
}

/** The undoable fields of one row (columns and virtual), or null if it isn't the user's. */
export async function readFields(db: Db, spec: EntitySpec, id: number, userId: number): Promise<(Fields & { deleted_at?: unknown }) | null> {
  const cols = Object.entries(spec.fields).map(([name, f]) => `${f.read} AS ${name}`).join(', ');
  const row = await db.one<Fields>(`SELECT ${cols}${spec.softDelete ? ', deleted_at' : ''} FROM ${spec.table} WHERE id = $1 AND ${spec.owner}`, [id, userId]);
  if (!row) return null;
  for (const [name, v] of Object.entries(spec.virtual ?? {})) row[name] = await v.read(db, id);
  return row;
}

/**
 * Write some fields of a row and record the change. `values` are the new
 * values by field name (columns or virtual). Returns the before/after of what
 * actually changed (empty when nothing did).
 */
export async function writeWithHistory(db: Db, o: {
  userId: number; actor: Actor; batchId: string; entity: string; id: number; action?: string; values: Fields; extraSql?: string;
  /** when the change was made (a device's time for a change sent later); derived values use it */
  at?: Date;
}): Promise<{ before: Fields; after: Fields }> {
  const spec = UNDOABLE[o.entity];
  if (!spec) throw new Error(`no undo spec for ${o.entity}`);
  const before = await readFields(db, spec, o.id, o.userId);
  if (!before) throw notFound(`That ${spec.label}`);
  const cols = Object.keys(o.values).filter((k) => k in spec.fields);
  if (cols.length || o.extraSql) {
    const sets = [...cols.map((c, i) => `${c} = $${i + 3}`), ...(o.extraSql ? [o.extraSql] : [])].join(', ');
    const param = (c: string) => { const v = o.values[c]; return spec.fields[c]!.json && v != null && typeof v !== 'string' ? JSON.stringify(v) : v; };
    await db.query(`UPDATE ${spec.table} SET ${sets} WHERE id = $1 AND ${spec.owner}`, [o.id, o.userId, ...cols.map(param)]);
  }
  for (const [name, v] of Object.entries(spec.virtual ?? {})) if (name in o.values) await v.write(db, o.id, o.values[name], o.userId);
  await spec.afterWrite?.(db, o.id, o.userId, o.at);
  const after = (await readFields(db, spec, o.id, o.userId))!;
  const b: Fields = {}, a: Fields = {};
  for (const k of [...Object.keys(spec.fields), ...Object.keys(spec.virtual ?? {})]) {
    if (!sameValue(before[k], after[k])) { b[k] = before[k] ?? null; a[k] = after[k] ?? null; }
  }
  if (Object.keys(a).length) await record(db, { userId: o.userId, actor: o.actor, batchId: o.batchId, entity: o.entity, entityId: o.id, action: o.action ?? 'updated', before: b, after: a });
  return { before: b, after: a };
}

/** Record a row's creation, with its fields as created (undo removes it only if they're unchanged). */
export async function recordCreated(db: Db, o: { userId: number; actor: Actor; batchId: string; entity: string; id: number }) {
  const spec = UNDOABLE[o.entity]!;
  const after = await readFields(db, spec, o.id, o.userId);
  if (after) delete after.deleted_at;
  await record(db, { userId: o.userId, actor: o.actor, batchId: o.batchId, entity: o.entity, entityId: o.id, action: 'created', after });
}

interface LogRow { id: number; entity: string; entity_id: number | null; action: string; before: Fields | null; after: Fields | null; undone_at: string | null }

export async function undoBatch(db: Db, userId: number, batchId: string, actor: Actor = 'me', undoBatchId: string = newBatch()): Promise<UndoResult & { batchId: string; touched: { entity: string; id: number }[] }> {
  return db.tx(async (t) => {
    const rows = await t.query<LogRow>(
      `SELECT id, entity, entity_id, action, before, after, undone_at FROM activity_log
        WHERE batch_id = $1 AND user_id = $2 ORDER BY id DESC FOR UPDATE`,
      [batchId, userId],
    );
    if (!rows.length) throw notFound('That change');
    if (rows.some((r) => r.undone_at)) throw conflict('That change was already undone.', 'already_undone');

    const result: UndoResult = { undone: 0, skipped: [] };
    const touched: { entity: string; id: number }[] = [];

    for (const row of rows) {
      const spec = UNDOABLE[row.entity];
      if (!spec || row.entity_id == null) {
        result.skipped.push({ entity: row.entity, field: '', reason: 'This kind of change can’t be undone.' });
        continue;
      }
      const current = await readFields(t, spec, row.entity_id, userId);
      if (!current) {
        result.skipped.push({ entity: spec.label, field: '', reason: 'It no longer exists.' });
        continue;
      }
      const labelOf = (f: string) => spec.fields[f]?.label ?? spec.virtual?.[f]?.label ?? f;

      if (row.action !== 'created' && row.action !== 'deleted' && row.action !== 'restored' && row.before && row.after) {
        const ok = new Set<string>();
        for (const [field, wrote] of Object.entries(row.after)) {
          if (!(field in spec.fields) && !(field in (spec.virtual ?? {}))) continue;
          if (sameValue(current[field], wrote)) ok.add(field);
          else result.skipped.push({ entity: spec.label, field: labelOf(field), reason: 'It was changed again afterwards, so that newer change was kept.' });
        }
        // linked fields: all of a group goes back, or none of it
        for (const group of spec.linked ?? []) {
          const present = group.filter((f) => f in row.after!);
          if (present.length && !present.every((f) => ok.has(f))) present.forEach((f) => ok.delete(f));
        }
        const values = Object.fromEntries([...ok].map((f) => [f, row.before![f] ?? null]));
        if (Object.keys(values).length) {
          const w = await writeWithHistory(t, { userId, actor, batchId: undoBatchId, entity: row.entity, id: row.entity_id, action: 'updated', values });
          await t.query(`UPDATE activity_log SET undo_of = $1 WHERE batch_id = $2 AND user_id = $3`, [batchId, undoBatchId, userId]);
          result.undone += Object.keys(w.after).length || Object.keys(values).length;
          touched.push({ entity: row.entity, id: row.entity_id });
        }
      } else if (row.action === 'created' && spec.softDelete) {
        const unchanged = !row.after || Object.keys(row.after).every((k) => !(k in spec.fields || k in (spec.virtual ?? {})) || sameValue(current[k], row.after![k]));
        if (!unchanged || current.deleted_at) {
          result.skipped.push({ entity: spec.label, field: '', reason: 'It was changed after it was created, so it was kept.' });
          continue;
        }
        await t.query(`UPDATE ${spec.table} SET deleted_at = now() WHERE id = $1 AND ${spec.owner}`, [row.entity_id, userId]);
        await spec.afterWrite?.(t, row.entity_id, userId);
        await record(t, { userId, actor, batchId: undoBatchId, entity: row.entity, entityId: row.entity_id, action: 'deleted', undoOf: batchId });
        result.undone += 1;
        touched.push({ entity: row.entity, id: row.entity_id });
      } else if (row.action === 'deleted' && spec.softDelete) {
        await t.query(`UPDATE ${spec.table} SET deleted_at = NULL WHERE id = $1 AND ${spec.owner}`, [row.entity_id, userId]);
        await spec.afterWrite?.(t, row.entity_id, userId);
        await record(t, { userId, actor, batchId: undoBatchId, entity: row.entity, entityId: row.entity_id, action: 'restored', undoOf: batchId });
        result.undone += 1;
        touched.push({ entity: row.entity, id: row.entity_id });
      } else if (row.action === 'restored' && spec.softDelete) {
        await t.query(`UPDATE ${spec.table} SET deleted_at = now() WHERE id = $1 AND ${spec.owner}`, [row.entity_id, userId]);
        await spec.afterWrite?.(t, row.entity_id, userId);
        await record(t, { userId, actor, batchId: undoBatchId, entity: row.entity, entityId: row.entity_id, action: 'deleted', undoOf: batchId });
        result.undone += 1;
        touched.push({ entity: row.entity, id: row.entity_id });
      } else {
        result.skipped.push({ entity: spec.label, field: '', reason: 'This kind of change can’t be undone.' });
      }
    }

    await t.query(`UPDATE activity_log SET undone_at = now() WHERE batch_id = $1 AND user_id = $2`, [batchId, userId]);
    return { ...result, batchId: undoBatchId, touched };
  });
}
