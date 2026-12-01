// History. Every change is recorded with who made it (you, a job, sync, AI,
// the API), what it touched, and the changed fields' values before and after.
// One user action is one batch, so Undo reverses the whole action at once.

import { randomUUID } from 'node:crypto';
import type { Db } from '../db/db';

export type Actor = 'me' | 'job' | 'sync' | 'ai' | 'api' | 'automation' | 'system';
export type Fields = Record<string, unknown>;

export interface ChangeEntry {
  userId: number | null;
  actor: Actor;
  batchId: string;
  entity: string;
  entityId: number | null;
  action: string;
  before?: Fields | null;
  after?: Fields | null;
  versionAfter?: number | null;
  undoOf?: string | null;
}

export const newBatch = () => randomUUID();

export async function record(db: Db, e: ChangeEntry): Promise<void> {
  await db.query(
    `INSERT INTO activity_log (user_id, actor, batch_id, entity, entity_id, action, before, after, version_after, undo_of)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [e.userId, e.actor, e.batchId, e.entity, e.entityId, e.action,
      e.before ? JSON.stringify(e.before) : null, e.after ? JSON.stringify(e.after) : null, e.versionAfter ?? null, e.undoOf ?? null],
  );
}

/** Only the fields whose value actually changes, as before/after pairs (or null when nothing changes). */
export function diff(current: Fields, next: Fields): { before: Fields; after: Fields } | null {
  const before: Fields = {}, after: Fields = {};
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined) continue;
    if (!sameValue(current[k], v)) {
      before[k] = current[k] ?? null;
      after[k] = v;
    }
  }
  return Object.keys(after).length ? { before, after } : null;
}

/**
 * Equal as stored values. Objects compare by their keys and values, not the
 * keys' order: history keeps values as jsonb, which reorders keys, so a
 * person's role read back from history must still equal the one on the task.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  return canonical(a) === canonical(b);
}
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) =>
  (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) : x));
