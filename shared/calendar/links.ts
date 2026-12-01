// Tasks tied to an appointment: when they fall, and what to do when the
// appointment changes. Pure: the server and the device give the same answer.
//
// A link times its task from the appointment's start or end, either by elapsed
// time ("30 minutes before", "an hour after it ends") or by local calendar days
// ("2 days before", "the next day at 9 AM"). Elapsed time is exact across a
// clock change; local days keep the wall time you said. Times are worked out
// in your current zone (tasks' times are floating, like the rest of the app),
// from the appointment's instant, so an appointment elsewhere lands right.
//
// A link remembers the appointment's times (and status) as its task's dates
// were last set from. When they differ, the appointment moved or was
// cancelled: the link's "on move" (move it, ask, leave it) or "on cancel" (ask,
// cancel the task, keep it, unlink) decides, once. Completed, in-progress and
// hand-set tasks are never moved.

import { addDays, type CivilDate, type WallTime } from '../time/civil';
import { civilOf, resolve } from '../time/zone';
import { type Ref, type Task, TERMINAL } from '../tasks/model';
import type { CalEvent, LinkDate, TaskLink } from './model';

type EventTimes = Pick<CalEvent, 'allDay' | 'startAt' | 'endAt' | 'startDate' | 'endDate'>;

/** The appointment's start or end: as an instant, and as a day and time where you are. */
export function anchorPoint(ev: EventTimes, anchor: 'start' | 'end', zone: string): { at: Date; date: CivilDate; time: WallTime | null } | null {
  if (ev.allDay) {
    if (!ev.startDate || !ev.endDate) return null;
    // all day: the start is its first morning, the end is the start of the day after its last
    const date = anchor === 'start' ? ev.startDate : addDays(ev.endDate, -1);
    return { at: resolve(anchor === 'start' ? ev.startDate : ev.endDate, '00:00', zone), date, time: null };
  }
  const iso = anchor === 'start' ? ev.startAt : ev.endAt;
  if (!iso) return null;
  const at = new Date(iso);
  const c = civilOf(at, zone);
  return { at, date: c.date, time: c.time };
}

export type LinkedDates = Partial<Record<'scheduledDate' | 'scheduledTime' | 'deadlineDate' | 'deadlineTime' | 'availableDate' | 'availableTime', string | null>>;

/** The dates a link gives its task from this appointment (only the ones it moves). Null: it isn't timed by the appointment. */
export function linkDates(link: Pick<TaskLink, 'anchor' | 'offset' | 'moves'>, ev: EventTimes, zone: string): LinkedDates | null {
  if (link.offset.kind === 'none' || !link.moves.length) return null;
  const a = anchorPoint(ev, link.anchor, zone);
  if (!a) return null;
  let date: CivilDate, time: WallTime | null;
  if (link.offset.kind === 'elapsed') {
    const c = civilOf(new Date(a.at.getTime() + link.offset.minutes * 60_000), zone);
    date = c.date; time = c.time;
  } else {
    date = addDays(a.date, link.offset.days);
    time = link.offset.time;
  }
  const out: LinkedDates = {};
  const put = (d: LinkDate) => {
    if (d === 'scheduled') { out.scheduledDate = date; out.scheduledTime = time; }
    if (d === 'deadline') { out.deadlineDate = date; out.deadlineTime = time; }
    if (d === 'available') { out.availableDate = date; out.availableTime = time; }
  };
  for (const d of link.moves) put(d);
  return out;
}

/** An event's times as a link records them: instants for timed events, midnight UTC for an all-day event's dates. */
export function eventTimes(ev: EventTimes): { start: string | null; end: string | null } {
  if (ev.allDay) return { start: ev.startDate ? `${ev.startDate}T00:00:00.000Z` : null, end: ev.endDate ? `${ev.endDate}T00:00:00.000Z` : null };
  return { start: ev.startAt ? new Date(ev.startAt).toISOString() : null, end: ev.endAt ? new Date(ev.endAt).toISOString() : null };
}
const same = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));

export type LinkState = 'current' | 'moved' | 'cancelled';

/** Has the appointment changed since the task's dates were set from it? */
export function linkState(link: Pick<TaskLink, 'appliedStart' | 'appliedEnd' | 'appliedStatus'>, ev: (EventTimes & Pick<CalEvent, 'status' | 'deletedAt'>) | null | undefined): LinkState {
  const gone = !ev || !!ev.deletedAt || ev.status === 'cancelled';
  if (gone) return link.appliedStatus === 'cancelled' ? 'current' : 'cancelled';
  const t = eventTimes(ev);
  return same(t.start, link.appliedStart) && same(t.end, link.appliedEnd) ? 'current' : 'moved';
}

/** What the task's moved dates would be now, and whether any differ from what it has. */
export function wouldMove(task: Task, link: Pick<TaskLink, 'anchor' | 'offset' | 'moves'>, ev: EventTimes, zone: string): LinkedDates | null {
  const want = linkDates(link, ev, zone);
  if (!want) return null;
  const differs = (Object.keys(want) as (keyof LinkedDates)[]).some((k) => (task[k] ?? null) !== (want[k] ?? null));
  return differs ? want : null;
}

/** Never moved by an appointment: done, cancelled, in progress, or a date you set yourself. */
export const unmovable = (task: Pick<Task, 'status' | 'deletedAt'>, link: Pick<TaskLink, 'pinnedAt'>) =>
  !!task.deletedAt || TERMINAL.has(task.status) || task.status === 'in_progress' || !!link.pinnedAt;

/** What should happen to one link now. */
export type LinkDecision =
  | { kind: 'none' }
  /** the appointment moved: move the task (on its own, or when you say so) */
  | { kind: 'move'; auto: boolean; changes: LinkedDates }
  /** it moved, but this task stays: nothing to move, or it's never moved (done, in progress, set by hand) or set to leave */
  | { kind: 'settle'; why: 'unchanged' | 'unmovable' | 'leave' }
  /** cancelled: cancel the task, keep it, unlink, or ask */
  | { kind: 'cancelled'; action: 'ask' | 'cancel' | 'keep' | 'unlink' };

export function decide(link: TaskLink, task: Task, ev: (CalEvent | null | undefined), zone: string): LinkDecision {
  if (link.deletedAt) return { kind: 'none' };
  const state = linkState(link, ev);
  if (state === 'current') return { kind: 'none' };
  if (state === 'cancelled') {
    if (TERMINAL.has(task.status) || task.deletedAt) return { kind: 'settle', why: 'unmovable' };
    return { kind: 'cancelled', action: link.onCancel };
  }
  if (unmovable(task, link)) return { kind: 'settle', why: 'unmovable' };
  if (link.onMove === 'never') return { kind: 'settle', why: 'leave' };
  const changes = wouldMove(task, link, ev!, zone);
  if (!changes) return { kind: 'settle', why: 'unchanged' };
  return { kind: 'move', auto: link.onMove === 'auto', changes };
}

export interface LinkQuestion {
  link: TaskLink;
  task: Task;
  event: CalEvent | null;
  why: 'moved' | 'cancelled';
  /** for a move: the task's new dates */
  changes: LinkedDates | null;
}

/** What you're asked about: links set to ask whose appointment moved or was cancelled, oldest change first. */
export function linkQuestions(links: TaskLink[], taskOf: (id: Ref) => Task | undefined, eventOf: (id: Ref) => CalEvent | undefined, zone: string): LinkQuestion[] {
  const out: LinkQuestion[] = [];
  for (const l of links) {
    const task = taskOf(l.taskId);
    if (!task) continue;
    const ev = eventOf(l.eventId) ?? null;
    const d = decide(l, task, ev, zone);
    if (d.kind === 'move' && !d.auto) out.push({ link: l, task, event: ev, why: 'moved', changes: d.changes });
    if (d.kind === 'cancelled' && d.action === 'ask') out.push({ link: l, task, event: ev, why: 'cancelled', changes: null });
  }
  return out;
}
