// The calendar's ops: appointments made here (Google's are read only: change
// those in Google Calendar), tasks tied to an appointment, time blocks, and
// which calendars show and sync. Every change goes through history, so Undo
// works; moving or cancelling your own appointment applies its links in the
// same batch (server/calendar/propagate.ts).

import { addDays } from '../../shared/time/civil';
import { decide, eventTimes, linkDates } from '../../shared/calendar/links';
import type { CalEvent, EventFieldsInput, LinkOffset } from '../../shared/calendar/model';
import type { Conflict, Op } from '../../shared/ops';
import type { Ref } from '../../shared/tasks/model';
import { TERMINAL } from '../../shared/tasks/model';
import { recordCreated, writeWithHistory } from '../activity/undo';
import type { Fields } from '../activity/record';
import { badRequest, conflict } from '../http';
import type { CalendarOpType, Handlers, OpCtx, Result } from '../ops/handlers';
import { loadTask, loadTasks, resolveRef } from '../tasks/load';
import { LOCAL_CALENDAR_KEY, loadBlocks, loadCalendars, loadEvents, loadLinks, localCalendar, queueBlock, resolveLink } from './load';
import { cancelLinkedTask, moveLinkedTask, propagateEvent, settleLink, softDelete, unlink, userZone } from './propagate';

type Out = Result;
const uniq = (xs: number[]) => [...new Set(xs)];

async function out(c: OpCtx, o: { events?: number[]; links?: number[]; blocks?: number[]; tasks?: number[]; calendars?: number[] }): Promise<Out> {
  return {
    events: o.events?.length ? await loadEvents(c.db, c.userId, 'id = ANY($2::bigint[])', [uniq(o.events)]) : undefined,
    links: o.links?.length ? await loadLinks(c.db, c.userId, 'l.id = ANY($2::bigint[])', [uniq(o.links)]) : undefined,
    blocks: o.blocks?.length ? await loadBlocks(c.db, c.userId, 'id = ANY($2::bigint[])', [uniq(o.blocks)]) : undefined,
    tasks: o.tasks?.length ? await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [uniq(o.tasks)]) : undefined,
    calendars: o.calendars?.length ? await loadCalendars(c.db, c.userId, 'id = ANY($2::bigint[])', [uniq(o.calendars)]) : undefined,
  };
}

/** The local calendar an appointment goes in: the one named (it must be yours and local), or "Appointments". */
async function calendarFor(c: OpCtx, ref: Ref | undefined): Promise<number> {
  if (ref === undefined || ref === `k:${LOCAL_CALENDAR_KEY}`) return localCalendar(c.db, c.userId);
  const id = await resolveRef(c.db, c.userId, 'calendars', ref);
  const cal = await c.db.one<{ source: string }>(`SELECT source FROM calendars WHERE id = $1`, [id]);
  if (cal?.source !== 'local') throw badRequest('Appointments go in a calendar of your own here; Google events are made in Google Calendar.');
  return id;
}

/** An appointment's times as columns: timed (an end after its start, an hour by default) or all-day (first day, the day after the last). */
async function timesOf(c: OpCtx, f: Partial<EventFieldsInput>, cur: CalEvent | null): Promise<Fields> {
  const allDay = f.allDay ?? cur?.allDay ?? false;
  if (allDay) {
    const start = f.startDate ?? cur?.startDate ?? (f.startAt ? f.startAt.slice(0, 10) : null);
    if (!start) throw badRequest('An all-day appointment needs its day.');
    const end = f.endDate ?? (f.startDate && cur?.startDate && cur.endDate ? addDays(start, Math.max(1, daysBetweenDates(cur.startDate, cur.endDate))) : cur?.endDate && !f.startDate ? cur.endDate : addDays(start, 1));
    if (end <= start) throw badRequest('An appointment ends after it starts.');
    return { all_day: true, start_date: start, end_date: end, start_at: null, end_at: null };
  }
  const start = f.startAt ?? cur?.startAt;
  if (!start) throw badRequest('An appointment needs a start time.');
  const lengthMs = cur?.startAt && cur.endAt && !f.endAt ? Date.parse(cur.endAt) - Date.parse(cur.startAt) : 3_600_000;
  const end = f.endAt ?? new Date(Date.parse(start) + lengthMs).toISOString();
  if (Date.parse(end) < Date.parse(start)) throw badRequest('An appointment ends after it starts.');
  const tz = f.tz ?? cur?.tz ?? await userZone(c.db, c.userId);
  return { all_day: false, start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), start_date: null, end_date: null, tz };
}
const daysBetweenDates = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

const offsetCols = (o: LinkOffset): Fields => ({
  offset_kind: o.kind, offset_min: o.kind === 'elapsed' ? o.minutes : null, offset_days: o.kind === 'local' ? o.days : null, offset_time: o.kind === 'local' ? o.time : null,
});

async function eventRow(c: OpCtx, id: number): Promise<CalEvent> {
  const [ev] = await loadEvents(c.db, c.userId, 'id = $2', [id]);
  if (!ev) throw badRequest('That appointment isn’t here.');
  return ev;
}
async function isLocal(c: OpCtx, ev: CalEvent) {
  return (await c.db.one<{ source: string }>(`SELECT source FROM calendars WHERE id = $1 AND user_id = $2`, [ev.calendarId, c.userId]))?.source === 'local';
}

export const CALENDAR_HANDLERS: Pick<Handlers, CalendarOpType> = {
  // ── appointments made here ──
  async 'event.create'(c, op) {
    const had = await c.db.one<{ id: number }>(`SELECT id FROM events WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (had) return out(c, { events: [had.id] });
    const cal = await calendarFor(c, op.fields.calendarId);
    const t = await timesOf(c, op.fields, null);
    const row = await c.db.one<{ id: number }>(
      // an all-day appointment doesn't take the whole day's time (as in Google, it shows as free); a timed one does
      `INSERT INTO events (user_id, calendar_id, client_key, title, description, location, all_day, start_at, end_at, start_date, end_date, tz, status, is_appointment, transparency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, CASE WHEN $7 THEN 'transparent' ELSE 'opaque' END) RETURNING id`,
      [c.userId, cal, op.key, op.fields.title, op.fields.description ?? '', op.fields.location ?? '', t.all_day, t.start_at, t.end_at, t.start_date, t.end_date,
        t.tz ?? null, op.fields.status ?? 'confirmed']);
    await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'event', id: row!.id });
    return out(c, { events: [row!.id], calendars: [cal] });
  },

  async 'event.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'events', op.ref);
    const cur = await eventRow(c, id);
    if (!(await isLocal(c, cur))) throw badRequest('That event is in Google Calendar: change it there, and it updates here.');
    if (cur.deletedAt) throw badRequest('That appointment was deleted.');
    const conflicts: Conflict[] = [];
    const ch: Partial<EventFieldsInput> = { ...op.changes };
    // a change made on another device since you saw it comes back as a conflict, never an overwrite
    for (const [k, seen] of Object.entries(op.base)) {
      const now = (cur as unknown as Record<string, unknown>)[k];
      const differs = typeof seen === 'string' && typeof now === 'string' && /At$/.test(k) ? Date.parse(seen) !== Date.parse(now) : JSON.stringify(seen ?? null) !== JSON.stringify(now ?? null);
      if (differs && k in ch) { conflicts.push({ field: `event.${k}`, mine: (ch as Record<string, unknown>)[k], theirs: now }); delete (ch as Record<string, unknown>)[k]; }
    }
    const values: Fields = {};
    if (ch.title !== undefined) values.title = ch.title;
    if (ch.description !== undefined) values.description = ch.description;
    if (ch.location !== undefined) values.location = ch.location;
    if (ch.status !== undefined) values.status = ch.status;
    if (['allDay', 'startAt', 'endAt', 'startDate', 'endDate', 'tz'].some((k) => k in ch)) Object.assign(values, await timesOf(c, ch, cur));
    if (ch.allDay !== undefined && ch.allDay !== cur.allDay) values.transparency = ch.allDay ? 'transparent' : 'opaque';
    let touched = { tasks: [] as number[], links: [] as number[] };
    if (Object.keys(values).length) {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'event', id, values });
      touched = await propagateEvent(c, id);
    }
    return { ...(await out(c, { events: [id], ...touched })), conflicts: conflicts.length ? conflicts : undefined };
  },

  async 'event.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'events', op.ref);
    const cur = await eventRow(c, id);
    if (!(await isLocal(c, cur))) throw badRequest('That event is in Google Calendar: delete it there.');
    if (cur.deletedAt) return out(c, { events: [id] });
    await softDelete(c, 'event', id);
    const touched = await propagateEvent(c, id);
    return out(c, { events: [id], ...touched });
  },

  async 'event.mark'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'events', op.ref);
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'event', id, values: { is_appointment: op.appointment } });
    return out(c, { events: [id] });
  },

  // ── tasks tied to an appointment ──
  async 'link.create'(c, op) {
    const taskId = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const had = await c.db.one<{ id: number }>(`SELECT id FROM task_event_links WHERE task_id = $1 AND client_key = $2`, [taskId, op.key]);
    if (had) return out(c, { links: [had.id], tasks: [taskId] });
    const eventId = await resolveRef(c.db, c.userId, 'events', op.eventRef);
    const ev = await eventRow(c, eventId);
    if (ev.deletedAt || ev.status === 'cancelled') throw badRequest('That appointment was cancelled.');
    const f = op.fields;
    const offset = f.offset ?? { kind: 'none' as const };
    const times = eventTimes(ev);
    const o = offsetCols(offset);
    let row: { id: number } | null | undefined;
    try {
      row = await c.db.one<{ id: number }>(
        `INSERT INTO task_event_links (client_key, task_id, event_id, relation, anchor, offset_kind, offset_min, offset_days, offset_time, moves, on_move, on_cancel,
                                       applied_start, applied_end, applied_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [op.key, taskId, eventId, f.relation ?? 'prep', f.anchor ?? (f.relation === 'followup' ? 'end' : 'start'), o.offset_kind, o.offset_min, o.offset_days, o.offset_time,
          f.moves ?? ['scheduled'], f.onMove ?? 'ask', f.onCancel ?? 'ask', times.start, times.end, ev.status]);
    } catch (err) {
      if (/task_event_links_one/.test(String((err as Error).message))) throw conflict('That task is already tied to that appointment that way.');
      throw err;
    }
    await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'link', id: row!.id });
    // a Google event a task is tied to is one of your appointments now
    if (!ev.isAppointment) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'event', id: eventId, values: { is_appointment: true } });
    if (op.apply) {
      const want = linkDates({ anchor: (f.anchor ?? (f.relation === 'followup' ? 'end' : 'start')), offset, moves: f.moves ?? ['scheduled'] }, ev, await userZone(c.db, c.userId));
      if (want) await moveLinkedTask(c, taskId, want);
    }
    return out(c, { links: [row!.id], tasks: [taskId], events: [eventId] });
  },

  async 'link.update'(c, op) {
    const id = await resolveLink(c.db, c.userId, op.ref);
    const [cur] = await loadLinks(c.db, c.userId, 'l.id = $2', [id]);
    if (!cur || cur.deletedAt) throw badRequest('That link was removed.');
    const ch = op.changes;
    const values: Fields = {};
    if (ch.relation !== undefined) values.relation = ch.relation;
    if (ch.anchor !== undefined) values.anchor = ch.anchor;
    if (ch.offset !== undefined) Object.assign(values, offsetCols(ch.offset));
    if (ch.moves !== undefined) values.moves = ch.moves;
    if (ch.onMove !== undefined) values.on_move = ch.onMove;
    if (ch.onCancel !== undefined) values.on_cancel = ch.onCancel;
    // timing changed by you: it follows the appointment again (a hand-set date no longer stands in its way)
    if (op.apply) values.pinned_at = null;
    if (Object.keys(values).length) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'link', id, values });
    const tasks: number[] = [];
    if (op.apply) {
      const ev = await eventRow(c, Number(cur.eventId));
      const want = linkDates({ anchor: ch.anchor ?? cur.anchor, offset: ch.offset ?? cur.offset, moves: ch.moves ?? cur.moves }, ev, await userZone(c.db, c.userId));
      if (want) { await moveLinkedTask(c, Number(cur.taskId), want); tasks.push(Number(cur.taskId)); }
      await settleLink(c, id, ev);
    }
    return out(c, { links: [id], tasks });
  },

  async 'link.delete'(c, op) {
    const id = await resolveLink(c.db, c.userId, op.ref);
    const [cur] = await loadLinks(c.db, c.userId, 'l.id = $2', [id]);
    if (cur && !cur.deletedAt) await unlink(c, id);
    return out(c, { links: [id] });
  },

  async 'link.decide'(c, op) {
    const id = await resolveLink(c.db, c.userId, op.ref);
    const [l] = await loadLinks(c.db, c.userId, 'l.id = $2', [id]);
    if (!l || l.deletedAt) throw badRequest('That link was removed.');
    const task = await loadTask(c.db, c.userId, Number(l.taskId));
    const [ev] = await loadEvents(c.db, c.userId, 'id = $2', [l.eventId]);
    const tasks: number[] = [];
    if (op.action === 'unlink') { await unlink(c, id); return out(c, { links: [id] }); }
    if (op.action === 'move') {
      const d = decide({ ...l, onMove: 'auto' }, task, ev ?? null, await userZone(c.db, c.userId));
      if (d.kind === 'move') { await moveLinkedTask(c, Number(task.id), d.changes); tasks.push(Number(task.id)); }
    }
    if (op.action === 'cancel' && !TERMINAL.has(task.status)) { await cancelLinkedTask(c, Number(task.id)); tasks.push(Number(task.id)); }
    await settleLink(c, id, ev ?? null, true);
    return out(c, { links: [id], tasks });
  },

  // ── time blocks ──
  async 'block.create'(c, op) {
    const had = await c.db.one<{ id: number }>(`SELECT id FROM time_blocks WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (had) return out(c, { blocks: [had.id] });
    const taskId = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const row = await c.db.one<{ id: number }>(`INSERT INTO time_blocks (user_id, client_key, task_id, start_at, end_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [c.userId, op.key, taskId, op.fields.startAt, op.fields.endAt]);
    await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'block', id: row!.id });
    await queueBlock(c.db, row!.id, c.userId);
    return out(c, { blocks: [row!.id] });
  },

  async 'block.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'time_blocks', op.ref);
    const [cur] = await loadBlocks(c.db, c.userId, 'id = $2', [id]);
    if (!cur || cur.deletedAt) throw badRequest('That time block was removed.');
    const seen = op.base as { startAt?: string; endAt?: string };
    if ((seen.startAt && Date.parse(seen.startAt) !== Date.parse(cur.startAt)) || (seen.endAt && Date.parse(seen.endAt) !== Date.parse(cur.endAt))) {
      return { ...(await out(c, { blocks: [id] })), conflicts: [{ field: 'block.time', mine: op.changes, theirs: { startAt: cur.startAt, endAt: cur.endAt } }] };
    }
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'block', id, values: { start_at: op.changes.startAt, end_at: op.changes.endAt } });
    return out(c, { blocks: [id] });
  },

  async 'block.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'time_blocks', op.ref);
    const [cur] = await loadBlocks(c.db, c.userId, 'id = $2', [id]);
    if (cur && !cur.deletedAt) await softDelete(c, 'block', id);
    return out(c, { blocks: [id], tasks: cur ? [Number(cur.taskId)] : [] });
  },

  async 'block.done'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'time_blocks', op.ref);
    const [b] = await loadBlocks(c.db, c.userId, 'id = $2', [id]);
    if (!b || b.deletedAt) throw badRequest('That time block was removed.');
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'block', id, values: { done_at: op.done ? c.now.toISOString() : null } });
    // its length counted toward the task's recorded time, once (it goes again if the block is no longer done)
    if (op.done && op.record) {
      await c.db.query(`INSERT INTO time_entries (user_id, task_id, started_at, ended_at, source, note, block_id) VALUES ($1, $2, $3, $4, 'block', '', $5)
                        ON CONFLICT (block_id) WHERE block_id IS NOT NULL DO NOTHING`, [c.userId, b.taskId, b.startAt, b.endAt, id]);
    }
    return out(c, { blocks: [id], tasks: [Number(b.taskId)] });
  },

  async 'block.resolve'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'time_blocks', op.ref);
    const r = await c.db.one<{ remote_state: string; remote_start: string | null; remote_end: string | null }>(
      `SELECT remote_state, remote_start, remote_end FROM time_blocks WHERE id = $1 AND user_id = $2`, [id, c.userId]);
    // a write that gave up (after eight tries): "try again" queues it afresh
    if (r?.remote_state === 'failed' && op.keep === 'mine') {
      await c.db.query(`UPDATE time_blocks SET remote_state = 'pending', next_attempt_at = now(), attempts = 0, remote_error = NULL WHERE id = $1`, [id]);
      return out(c, { blocks: [id] });
    }
    if (r?.remote_state !== 'conflict') return out(c, { blocks: [id] });
    if (op.keep === 'google' && r.remote_start && r.remote_end) {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'block', id, values: { start_at: r.remote_start, end_at: r.remote_end } });
      await c.db.query(`UPDATE time_blocks SET remote_state = 'synced', remote_error = NULL WHERE id = $1`, [id]);
    } else {
      // yours: written over Google's (it was seen; its etag is the one the write checks against)
      await c.db.query(`UPDATE time_blocks SET remote_state = 'pending', next_attempt_at = now(), attempts = 0, remote_error = NULL WHERE id = $1`, [id]);
    }
    return out(c, { blocks: [id] });
  },

  // ── calendars: shown, synced, busy ──
  async 'calendar.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'calendars', op.ref);
    const ch = op.changes;
    const values: Fields = {};
    if (ch.shown !== undefined) values.shown = ch.shown;
    if (ch.selected !== undefined) values.selected = ch.selected;
    if (ch.countsAsBusy !== undefined) values.counts_as_busy = ch.countsAsBusy;
    if (ch.color !== undefined) values.color = ch.color;
    if (ch.name !== undefined) values.name = ch.name;
    if (Object.keys(values).length) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'calendar', id, values });
    // chosen to sync: checked in full on the next sync; no longer synced: it stops (its events stay, hidden, so links keep them)
    if (ch.selected !== undefined) await c.db.query(`UPDATE calendars SET sync_token = NULL, dirty_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE id = $1`, [id, ch.selected]);
    return out(c, { calendars: [id] });
  },
};

export type { Op };
