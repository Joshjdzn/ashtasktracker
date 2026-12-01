// Making notes (shared by the note ops, Nudge, and the "Replied" entry a
// finished reply leaves on the person). Each is recorded in the op's batch,
// so one Undo takes it back with whatever made it.

import { badRequest } from '../http';
import type { Ref, Task } from '../../shared/tasks/model';
import { CHANNEL_LABEL } from '../../shared/tasks/model';
import type { Fields } from '../activity/record';
import { recordCreated } from '../activity/undo';
import { resolveRef } from '../tasks/load';
import type { OpCtx } from '../ops/handlers';

export interface NoteInput { personId?: Ref | null; taskId?: Ref | null; projectId?: Ref | null; kind?: string; body?: string; notedAt?: string }

export async function noteLinks(c: OpCtx, f: NoteInput): Promise<Fields> {
  const out: Fields = {};
  if (f.personId !== undefined) out.person_id = f.personId === null ? null : await resolveRef(c.db, c.userId, 'people', f.personId);
  if (f.taskId !== undefined) out.task_id = f.taskId === null ? null : await resolveRef(c.db, c.userId, 'tasks', f.taskId);
  if (f.projectId !== undefined) out.project_id = f.projectId === null ? null : await resolveRef(c.db, c.userId, 'projects', f.projectId);
  return out;
}

/** A note, once per key (a retried op makes nothing new). */
export async function createNote(c: OpCtx, key: string | null, fields: NoteInput): Promise<number> {
  if (key) {
    const had = await c.db.one<{ id: number }>(`SELECT id FROM notes WHERE user_id = $1 AND client_key = $2`, [c.userId, key]);
    if (had) return had.id;
  }
  if (!fields.body?.trim()) throw badRequest('Write something in the note.', { body: 'Write something in the note.' });
  const l = await noteLinks(c, fields);
  if (l.person_id == null && l.task_id == null && l.project_id == null) throw badRequest('A note belongs to someone, a task or a project.');
  const row = await c.db.one<{ id: number }>(
    `INSERT INTO notes (user_id, client_key, person_id, task_id, project_id, kind, body, noted_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [c.userId, key, l.person_id ?? null, l.task_id ?? null, l.project_id ?? null, fields.kind ?? 'note', fields.body.trim(), fields.notedAt ?? c.now.toISOString(), c.now.toISOString()]);
  await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'note', id: row!.id });
  return row!.id;
}

/** A reply finished (a task with a channel, to someone): "Replied" goes in their log. Returns the note's id, if one was made. */
export async function logReply(c: OpCtx, t: Task): Promise<number | null> {
  if (!t.channel) return null;
  const self = await c.db.one<{ id: number }>(`SELECT id FROM people WHERE user_id = $1 AND is_self`, [c.userId]);
  const to = t.people.find((p) => String(p.personId) !== String(self?.id) && p.role !== 'responsible' && p.role !== 'waiting_on');
  if (!to) return null;
  return createNote(c, null, { kind: 'replied', personId: to.personId, taskId: t.id, body: `${t.title} (${CHANNEL_LABEL[t.channel]})` });
}
