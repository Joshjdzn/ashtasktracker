// When an appointment changes, its linked tasks follow their links, once
// (shared/calendar/links.ts decides): moved now (auto), left for you to decide
// (ask: the question is derived from the data, so nothing is queued), left
// alone (never, or a task that's done, in progress or has a date you set), or,
// when it's cancelled, the task cancelled, kept or unlinked. Each change goes
// through history in the caller's batch: moving your own appointment and the
// tasks that follow it is one Undo. A date you change by hand pins its link.

import type { Db } from '../db/db';
import { UNDOABLE, writeWithHistory } from '../activity/undo';
import { record } from '../activity/record';
import { decide, eventTimes, type LinkedDates } from '../../shared/calendar/links';
import type { LinkDate } from '../../shared/calendar/model';
import type { TaskChanges } from '../../shared/tasks/model';
import type { OpCtx } from '../ops/handlers';
import { updateTask } from '../ops/handlers';
import { loadTask } from '../tasks/load';
import { loadEvents, loadLinks } from './load';

export const userZone = async (db: Db, userId: number) => (await db.one<{ tz: string }>(`SELECT current_tz AS tz FROM users WHERE id = $1`, [userId]))!.tz;

/** Record that the task's dates now follow the appointment as it is (or that its cancellation was dealt with). */
export async function settleLink(c: OpCtx, linkId: number, ev: { allDay: boolean; startAt: string | null; endAt: string | null; startDate: string | null; endDate: string | null; status: string; deletedAt: string | null } | null, decided = false) {
  const t = ev ? eventTimes(ev) : { start: null, end: null };
  const status = !ev || ev.deletedAt ? 'cancelled' : ev.status;
  await writeWithHistory(c.db, {
    userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'link', id: linkId,
    values: { applied_start: t.start, applied_end: t.end, applied_status: status, ...(decided ? { decided_at: c.now.toISOString() } : {}) },
  });
}

/** A linked task's dates from the appointment, as an ordinary change (not pinning its own link). */
export async function moveLinkedTask(c: OpCtx, taskId: number, changes: LinkedDates): Promise<void> {
  await updateTask(c, taskId, changes as TaskChanges, {}, { fromLink: true });
}

export async function cancelLinkedTask(c: OpCtx, taskId: number) {
  await updateTask(c, taskId, { status: 'canceled' }, {}, { fromLink: true });
}

/** Into the trash, with history (Undo brings it back), and anything derived brought in line (a block's Google copy). */
export async function softDelete(c: OpCtx, entity: 'event' | 'link' | 'block', id: number): Promise<boolean> {
  const spec = UNDOABLE[entity]!;
  const rows = await c.db.query(`UPDATE ${spec.table} SET deleted_at = $3 WHERE id = $1 AND ${spec.owner} AND deleted_at IS NULL RETURNING id`, [id, c.userId, c.now.toISOString()]);
  if (!rows.length) return false;
  await spec.afterWrite?.(c.db, id, c.userId, c.now);
  await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity, entityId: id, action: 'deleted' });
  return true;
}

export async function unlink(c: OpCtx, linkId: number) {
  await softDelete(c, 'link', linkId);
}

/**
 * Apply what each of an appointment's links says now that it changed. Returns the tasks and links it touched.
 * Links set to ask are left (you're asked); everything else is settled once.
 */
export async function propagateEvent(c: OpCtx, eventId: number): Promise<{ tasks: number[]; links: number[] }> {
  const zone = await userZone(c.db, c.userId);
  const [ev] = await loadEvents(c.db, c.userId, 'id = $2', [eventId]);
  const links = await loadLinks(c.db, c.userId, 'l.event_id = $2 AND l.deleted_at IS NULL', [eventId]);
  const touched = { tasks: [] as number[], links: [] as number[] };
  for (const l of links) {
    const task = await loadTask(c.db, c.userId, Number(l.taskId));
    const d = decide(l, task, ev ?? null, zone);
    const id = Number(l.id);
    if (d.kind === 'none') continue;
    if (d.kind === 'move' && !d.auto) continue;
    if (d.kind === 'cancelled' && d.action === 'ask') continue;
    if (d.kind === 'move') { await moveLinkedTask(c, Number(task.id), d.changes); touched.tasks.push(Number(task.id)); }
    if (d.kind === 'cancelled' && d.action === 'cancel') { await cancelLinkedTask(c, Number(task.id)); touched.tasks.push(Number(task.id)); }
    if (d.kind === 'cancelled' && d.action === 'unlink') await unlink(c, id);
    else await settleLink(c, id, ev ?? null);
    touched.links.push(id);
  }
  return touched;
}

/** You changed a task's date yourself: its links that move that date never move it again (in the same batch, so Undo unpins). */
export async function pinLinks(c: OpCtx, taskId: number, changed: (keyof TaskChanges)[]) {
  const dates: LinkDate[] = [];
  if (changed.some((k) => k === 'scheduledDate' || k === 'scheduledTime')) dates.push('scheduled');
  if (changed.some((k) => k === 'deadlineDate' || k === 'deadlineTime')) dates.push('deadline');
  if (changed.some((k) => k === 'availableDate' || k === 'availableTime')) dates.push('available');
  if (!dates.length) return;
  const rows = await c.db.query<{ id: number }>(
    `SELECT id FROM task_event_links WHERE task_id = $1 AND deleted_at IS NULL AND pinned_at IS NULL AND moves && $2::text[]`, [taskId, dates]);
  for (const r of rows) {
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'link', id: r.id, values: { pinned_at: c.now.toISOString() } });
  }
}
