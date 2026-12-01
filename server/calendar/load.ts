// Calendars, events, links and time blocks as the API sends them (every query
// scoped by user), the local calendar for appointments made here, and each
// entity's history spec (so changes go through history and Undo).

import type { Db } from '../db/db';
import { notFound } from '../http';
import { registerUndoable } from '../activity/undo';
import { LOCAL_CALENDAR_KEY } from '../../shared/calendar/keys';
import type { CalEvent, Calendar, LinkDate, LinkOffset, RemoteState, TaskLink, TimeBlock } from '../../shared/calendar/model';
import type { GoogleStatus, Ref } from '../../shared/tasks/model';

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());

const CAL_COLS = `id, client_key, source, account_email, external_id, name, color, tz, access_role, selected, shown, counts_as_busy, is_write_target,
  synced_at, sync_error, deleted_at, updated_at`;
type CalRow = {
  id: number; client_key: string | null; source: Calendar['source']; account_email: string | null; external_id: string | null; name: string; color: string | null;
  tz: string | null; access_role: string | null; selected: boolean; shown: boolean; counts_as_busy: boolean; is_write_target: boolean;
  synced_at: string | null; sync_error: string | null; deleted_at: string | null; updated_at: string;
};
const toCalendar = (r: CalRow): Calendar => ({
  id: Number(r.id), key: r.client_key, source: r.source, accountEmail: r.account_email, externalId: r.external_id, name: r.name, color: r.color, tz: r.tz,
  accessRole: r.access_role, selected: r.selected, shown: r.shown, countsAsBusy: r.counts_as_busy, isWriteTarget: r.is_write_target,
  syncedAt: iso(r.synced_at), syncError: r.sync_error, deletedAt: iso(r.deleted_at), updatedAt: iso(r.updated_at)!,
});
export async function loadCalendars(db: Db, userId: number, where = 'TRUE', params: unknown[] = []): Promise<Calendar[]> {
  return (await db.query<CalRow>(`SELECT ${CAL_COLS} FROM calendars WHERE user_id = $1 AND (${where}) ORDER BY source, name, id`, [userId, ...params])).map(toCalendar);
}

const EVENT_COLS = `id, client_key, calendar_id, external_id, recurring_event_id, original_start, title, description, location, all_day, start_at, end_at,
  to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, tz, status, transparency, is_appointment, block_key, html_link,
  deleted_at, updated_at`;
type EventRow = {
  id: number; client_key: string | null; calendar_id: number; external_id: string | null; recurring_event_id: string | null; original_start: string | null;
  title: string; description: string; location: string; all_day: boolean; start_at: string | null; end_at: string | null; start_date: string | null; end_date: string | null;
  tz: string | null; status: CalEvent['status']; transparency: CalEvent['transparency']; is_appointment: boolean; block_key: string | null; html_link: string | null;
  deleted_at: string | null; updated_at: string;
};
const toEvent = (r: EventRow): CalEvent => ({
  id: Number(r.id), key: r.client_key, calendarId: Number(r.calendar_id), externalId: r.external_id, recurringEventId: r.recurring_event_id, originalStart: r.original_start,
  title: r.title, description: r.description, location: r.location, allDay: r.all_day, startAt: iso(r.start_at), endAt: iso(r.end_at), startDate: r.start_date, endDate: r.end_date,
  tz: r.tz, status: r.status, transparency: r.transparency, isAppointment: r.is_appointment, blockKey: r.block_key, htmlLink: r.html_link,
  deletedAt: iso(r.deleted_at), updatedAt: iso(r.updated_at)!,
});
export async function loadEvents(db: Db, userId: number, where = 'TRUE', params: unknown[] = []): Promise<CalEvent[]> {
  return (await db.query<EventRow>(`SELECT ${EVENT_COLS} FROM events WHERE user_id = $1 AND (${where}) ORDER BY coalesce(start_at, start_date::timestamptz), id`, [userId, ...params])).map(toEvent);
}
/** The events a device keeps: a month back to six months ahead, and any appointment or event a task is tied to. */
export const EVENT_WINDOW = `deleted_at IS NULL AND (is_appointment OR id IN (SELECT event_id FROM task_event_links WHERE deleted_at IS NULL)
  OR (all_day AND end_date >= (now() - interval '35 days')::date AND start_date <= (now() + interval '190 days')::date)
  OR (NOT all_day AND end_at >= now() - interval '35 days' AND start_at <= now() + interval '190 days'))`;

const LINK_COLS = `l.id, l.client_key, l.task_id, l.event_id, l.relation, l.anchor, l.offset_kind, l.offset_min, l.offset_days, to_char(l.offset_time, 'HH24:MI') AS offset_time,
  l.moves, l.on_move, l.on_cancel, l.applied_start, l.applied_end, l.applied_status, l.pinned_at, l.decided_at, l.deleted_at, l.updated_at`;
type LinkRow = {
  id: number; client_key: string | null; task_id: number; event_id: number; relation: TaskLink['relation']; anchor: TaskLink['anchor']; offset_kind: LinkOffset['kind'];
  offset_min: number | null; offset_days: number | null; offset_time: string | null; moves: LinkDate[]; on_move: TaskLink['onMove']; on_cancel: TaskLink['onCancel'];
  applied_start: string | null; applied_end: string | null; applied_status: string | null; pinned_at: string | null; decided_at: string | null; deleted_at: string | null; updated_at: string;
};
const offsetOf = (r: LinkRow): LinkOffset => (r.offset_kind === 'elapsed' ? { kind: 'elapsed', minutes: r.offset_min ?? 0 }
  : r.offset_kind === 'local' ? { kind: 'local', days: r.offset_days ?? 0, time: r.offset_time } : { kind: 'none' });
const toLink = (r: LinkRow): TaskLink => ({
  id: Number(r.id), key: r.client_key, taskId: Number(r.task_id), eventId: Number(r.event_id), relation: r.relation, anchor: r.anchor, offset: offsetOf(r),
  moves: r.moves, onMove: r.on_move, onCancel: r.on_cancel, appliedStart: iso(r.applied_start), appliedEnd: iso(r.applied_end), appliedStatus: r.applied_status,
  pinnedAt: iso(r.pinned_at), decidedAt: iso(r.decided_at), deletedAt: iso(r.deleted_at), updatedAt: iso(r.updated_at)!,
});
export async function loadLinks(db: Db, userId: number, where = 'TRUE', params: unknown[] = []): Promise<TaskLink[]> {
  return (await db.query<LinkRow>(`SELECT ${LINK_COLS} FROM task_event_links l JOIN tasks t ON t.id = l.task_id WHERE t.user_id = $1 AND (${where}) ORDER BY l.id`, [userId, ...params])).map(toLink);
}

const BLOCK_COLS = `id, client_key, task_id, start_at, end_at, done_at, remote_state, remote_error, remote_start, remote_end, deleted_at, updated_at`;
type BlockRow = {
  id: number; client_key: string | null; task_id: number; start_at: string; end_at: string; done_at: string | null; remote_state: RemoteState; remote_error: string | null;
  remote_start: string | null; remote_end: string | null; deleted_at: string | null; updated_at: string;
};
const toBlock = (r: BlockRow): TimeBlock => ({
  id: Number(r.id), key: r.client_key, taskId: Number(r.task_id), startAt: iso(r.start_at)!, endAt: iso(r.end_at)!, doneAt: iso(r.done_at),
  remoteState: r.remote_state, remoteError: r.remote_error, remoteStart: r.remote_state === 'conflict' ? iso(r.remote_start) : null,
  remoteEnd: r.remote_state === 'conflict' ? iso(r.remote_end) : null, deletedAt: iso(r.deleted_at), updatedAt: iso(r.updated_at)!,
});
export async function loadBlocks(db: Db, userId: number, where = 'TRUE', params: unknown[] = []): Promise<TimeBlock[]> {
  return (await db.query<BlockRow>(`SELECT ${BLOCK_COLS} FROM time_blocks WHERE user_id = $1 AND (${where}) ORDER BY start_at, id`, [userId, ...params])).map(toBlock);
}
/** The blocks a device keeps: a month back onward, and every block of an open task. */
export const BLOCK_WINDOW = `deleted_at IS NULL AND (end_at >= now() - interval '35 days' OR task_id IN (SELECT id FROM tasks WHERE completed_at IS NULL))`;

/** Google's connection, without anything secret. */
export async function loadGoogleStatus(db: Db, userId: number): Promise<GoogleStatus | null> {
  const r = await db.one<{ account_email: string; status: GoogleStatus['status']; scopes: string[]; last_error: string | null; next_attempt_at: string | null; synced: string | null }>(
    `SELECT a.account_email, a.status, a.scopes, a.last_error, a.next_attempt_at,
            (SELECT max(c.synced_at) FROM calendars c WHERE c.user_id = a.user_id AND c.source = 'google' AND c.account_email = a.account_email) AS synced
       FROM calendar_accounts a WHERE a.user_id = $1 AND a.status <> 'disconnected' ORDER BY a.updated_at DESC LIMIT 1`, [userId]);
  if (!r) return null;
  return {
    accountEmail: r.account_email, status: r.status, canRead: r.scopes.some((s) => s.endsWith('calendar.events.readonly')),
    canWrite: r.scopes.some((s) => s.endsWith('calendar.app.created')), lastError: r.last_error, nextAttemptAt: iso(r.next_attempt_at), lastSyncAt: iso(r.synced),
  };
}

export { LOCAL_CALENDAR_KEY };

/** The calendar appointments made here go in, made the first time it's needed. */
export async function localCalendar(db: Db, userId: number): Promise<number> {
  const row = await db.one<{ id: number }>(
    `INSERT INTO calendars (user_id, client_key, source, name, selected, shown, counts_as_busy) VALUES ($1, $2, 'local', 'Appointments', true, true, true)
     ON CONFLICT (user_id, client_key) DO UPDATE SET deleted_at = NULL RETURNING id`, [userId, LOCAL_CALENDAR_KEY]);
  return row!.id;
}

export async function resolveLink(db: Db, userId: number, ref: Ref): Promise<number> {
  const row = typeof ref === 'number'
    ? await db.one<{ id: number }>(`SELECT l.id FROM task_event_links l JOIN tasks t ON t.id = l.task_id WHERE l.id = $1 AND t.user_id = $2`, [ref, userId])
    : await db.one<{ id: number }>(`SELECT l.id FROM task_event_links l JOIN tasks t ON t.id = l.task_id WHERE l.client_key = $1 AND t.user_id = $2`, [ref.slice(2), userId]);
  if (!row) throw notFound('That link');
  return row.id;
}

// ── history (Undo) ──

/**
 * After any change to a block (Undo included): its copy in Google is queued, if there's a calendar to write to; and
 * time it recorded goes when it's no longer done.
 */
async function queueBlock(db: Db, id: number, userId: number) {
  // time recorded by a done block goes only when the block is marked not done: removing a block you did never erases time you spent
  await db.query(`DELETE FROM time_entries e USING time_blocks b WHERE e.block_id = b.id AND b.id = $1 AND b.user_id = $2 AND b.done_at IS NULL`, [id, userId]);
  await db.query(
    `UPDATE time_blocks b SET remote_state = CASE WHEN EXISTS (SELECT 1 FROM calendars c WHERE c.user_id = $2 AND c.is_write_target AND c.deleted_at IS NULL) OR b.remote_id IS NOT NULL
                                                  THEN 'pending' ELSE 'none' END,
            next_attempt_at = now(), attempts = 0, remote_error = NULL
      WHERE b.id = $1 AND b.user_id = $2 AND b.remote_state <> 'conflict'`, [id, userId]);
}

registerUndoable('event', {
  table: 'events', owner: 'user_id = $2', label: 'appointment', softDelete: true,
  fields: {
    title: { read: 'title', label: 'the title' }, description: { read: 'description', label: 'the notes' }, location: { read: 'location', label: 'the place' },
    all_day: { read: 'all_day', label: 'all day' }, start_at: { read: 'start_at', label: 'the start' }, end_at: { read: 'end_at', label: 'the end' },
    start_date: { read: `to_char(start_date, 'YYYY-MM-DD')`, label: 'the first day' }, end_date: { read: `to_char(end_date, 'YYYY-MM-DD')`, label: 'the last day' },
    tz: { read: 'tz', label: 'the time zone' }, status: { read: 'status', label: 'the status' }, is_appointment: { read: 'is_appointment', label: 'whether it’s an appointment' },
    transparency: { read: 'transparency', label: 'busy or free' },
  },
  linked: [['all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'tz']],
});
registerUndoable('link', {
  table: 'task_event_links', owner: 'task_id IN (SELECT id FROM tasks WHERE user_id = $2)', label: 'link to an appointment', softDelete: true,
  fields: {
    relation: { read: 'relation', label: 'what it is for' }, anchor: { read: 'anchor', label: 'start or end' }, offset_kind: { read: 'offset_kind', label: 'its timing' },
    offset_min: { read: 'offset_min', label: 'its timing' }, offset_days: { read: 'offset_days', label: 'its timing' }, offset_time: { read: `to_char(offset_time, 'HH24:MI')`, label: 'its timing' },
    moves: { read: 'moves', label: 'which dates follow' }, on_move: { read: 'on_move', label: 'when it moves' }, on_cancel: { read: 'on_cancel', label: 'when it’s cancelled' },
    applied_start: { read: 'applied_start', label: 'the appointment it was set from' }, applied_end: { read: 'applied_end', label: 'the appointment it was set from' },
    applied_status: { read: 'applied_status', label: 'the appointment it was set from' }, pinned_at: { read: 'pinned_at', label: 'a date set by hand' },
    decided_at: { read: 'decided_at', label: 'your answer' },
  },
  linked: [['offset_kind', 'offset_min', 'offset_days', 'offset_time'], ['applied_start', 'applied_end', 'applied_status', 'decided_at']],
});
registerUndoable('block', {
  table: 'time_blocks', owner: 'user_id = $2', label: 'time block', softDelete: true,
  fields: { start_at: { read: 'start_at', label: 'the start' }, end_at: { read: 'end_at', label: 'the end' }, done_at: { read: 'done_at', label: 'done' } },
  linked: [['start_at', 'end_at']],
  afterWrite: queueBlock,
});
registerUndoable('calendar', {
  table: 'calendars', owner: 'user_id = $2', label: 'calendar',
  fields: {
    shown: { read: 'shown', label: 'whether it’s shown' }, selected: { read: 'selected', label: 'whether it’s synced' },
    counts_as_busy: { read: 'counts_as_busy', label: 'whether it counts as busy' }, color: { read: 'color', label: 'the colour' }, name: { read: 'name', label: 'the name' },
  },
});

export { queueBlock };
