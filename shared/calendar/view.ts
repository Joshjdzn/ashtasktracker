// What the calendar draws, and where. Pure: the device builds its views from
// this (Day, Week, Month, Agenda), and the tests read it directly.
//
// Seven kinds, each with its own look and each can be hidden: events from your
// calendars, appointments (yours, or an event a task is tied to), scheduled
// tasks, hard deadlines, time blocks, routines, and tasks tied to an
// appointment (prep and follow-ups). A timed task without a length is drawn as
// a mark at its time: it's never given a duration it doesn't have.

import { addDays, addMonths, type CivilDate, minutesOf, monthStartOf, weekStartOf } from '../time/civil';
import { civilOf, resolve } from '../time/zone';
import type { Ref, Task } from '../tasks/model';
import type { Calendar, CalendarKind, CalendarView, CalEvent, TaskLink, TimeBlock } from './model';

export interface CalItem {
  /** unique in a view: ev:<id>, task:<id>, due:<id>, block:<id>, occ:<routine>:<key> */
  id: string;
  kind: CalendarKind;
  title: string;
  allDay: boolean;
  /** timed: instants */
  start: string | null;
  end: string | null;
  /** all-day (or a date without a time): first day, and the day after the last */
  startDate: CivilDate | null;
  endDate: CivilDate | null;
  /** a timed task with no length: a mark at its time, not a span */
  noLength: boolean;
  eventId?: Ref;
  taskId?: Ref;
  blockId?: Ref;
  routineId?: Ref;
  calendarId?: Ref;
  color: string | null;
  /** a second line: the calendar, "Prep for Dentist", "Due" */
  detail: string;
  done: boolean;
  cancelled: boolean;
  /** a task due the same day it's planned for */
  due: boolean;
  /** takes time from your availability */
  busy: boolean;
  /** a block changed here and in Google at once, or a write that keeps failing */
  attention: 'conflict' | 'failed' | null;
}

export interface ItemsInput {
  calendars: Calendar[];
  events: CalEvent[];
  /** your tasks (routine occurrences come separately) */
  tasks: Task[];
  blocks: TimeBlock[];
  links: TaskLink[];
  /** routine occurrences in the range (rows and planned ones) */
  occurrences?: { routineId: Ref; task: Task; planned: boolean }[];
  /** the same thing, however it's referred to (a key before the server answers, an id after) */
  key?: (ref: Ref) => string;
}

export const KIND_LABELS: Record<CalendarKind, string> = {
  events: 'Calendar events', appointments: 'Appointments', tasks: 'Scheduled tasks', deadlines: 'Deadlines', blocks: 'Time blocks', routines: 'Routines', linked: 'Prep and follow-ups',
};
const RELATION_WORDS: Record<TaskLink['relation'], string> = { prep: 'Prep for', followup: 'Follow-up to', during: 'During', related: 'For' };

/** The days a view covers: [from, to), and each day in it. */
export function rangeOf(view: CalendarView, date: CivilDate, weekStart: number, agendaDays = 14): { from: CivilDate; to: CivilDate; days: CivilDate[] } {
  let from: CivilDate, to: CivilDate;
  if (view === 'day') { from = date; to = addDays(date, 1); }
  else if (view === 'week') { from = weekStartOf(date, weekStart); to = addDays(from, 7); }
  else if (view === 'month') {
    from = weekStartOf(monthStartOf(date), weekStart);
    const last = addDays(addMonths(monthStartOf(date), 1), -1);
    to = addDays(weekStartOf(last, weekStart), 7);
  } else { from = date; to = addDays(date, agendaDays); }
  const days: CivilDate[] = [];
  for (let d = from; d < to; d = addDays(d, 1)) days.push(d);
  return { from, to, days };
}

/** Where the view goes with ← and →. */
export function step(view: CalendarView, date: CivilDate, by: 1 | -1, agendaDays = 14): CivilDate {
  if (view === 'day') return addDays(date, by);
  if (view === 'week') return addDays(date, 7 * by);
  if (view === 'month') return addMonths(monthStartOf(date), by);
  return addDays(date, agendaDays * by);
}

const instantIn = (from: CivilDate, to: CivilDate, zone: string) => ({ a: resolve(from, '00:00', zone).getTime(), b: resolve(to, '00:00', zone).getTime() });
const overlapsTimed = (s: string, e: string, r: { a: number; b: number }) => {
  const x = Date.parse(s), y = Math.max(Date.parse(e), x + 1);
  return x < r.b && y > r.a;
};

/** Everything in [from, to), sorted: all-day first, then by start. Hidden kinds and hidden calendars are left out. */
export function calendarItems(input: ItemsInput, from: CivilDate, to: CivilDate, zone: string, hidden: Iterable<CalendarKind> = []): CalItem[] {
  const k = input.key ?? ((r: Ref) => String(r));
  const off = new Set(hidden);
  const r = instantIn(from, to, zone);
  const cal = new Map(input.calendars.map((c) => [k(c.id), c]));
  const evById = new Map(input.events.map((e) => [k(e.id), e]));
  const taskById = new Map(input.tasks.map((t) => [k(t.id), t]));
  const linkOf = new Map<string, TaskLink>();
  for (const l of input.links) if (!l.deletedAt && !linkOf.has(k(l.taskId))) linkOf.set(k(l.taskId), l);
  const out: CalItem[] = [];
  const base = { noLength: false, color: null, detail: '', done: false, cancelled: false, due: false, busy: false, attention: null } as const;

  // events and appointments
  for (const e of input.events) {
    if (e.deletedAt || e.blockKey) continue;
    const c = cal.get(k(e.calendarId));
    if (!c || c.deletedAt || !c.shown) continue;
    const kind: CalendarKind = e.isAppointment ? 'appointments' : 'events';
    if (off.has(kind)) continue;
    // a cancelled event is gone; a cancelled appointment stays (struck through) while tasks are tied to it
    if (e.status === 'cancelled' && !(e.isAppointment && input.links.some((l) => !l.deletedAt && k(l.eventId) === k(e.id)))) continue;
    const inRange = e.allDay ? !!e.startDate && !!e.endDate && e.startDate < to && e.endDate > from : !!e.startAt && !!e.endAt && overlapsTimed(e.startAt, e.endAt, r);
    if (!inRange) continue;
    out.push({
      ...base, id: `ev:${k(e.id)}`, kind, title: e.title || '(No title)', allDay: e.allDay, start: e.allDay ? null : e.startAt, end: e.allDay ? null : e.endAt,
      startDate: e.allDay ? e.startDate : null, endDate: e.allDay ? e.endDate : null, eventId: e.id, calendarId: e.calendarId, color: c.color,
      detail: c.source === 'local' ? (e.location || '') : [c.name, e.location].filter(Boolean).join(' · '), cancelled: e.status === 'cancelled',
      busy: c.countsAsBusy && e.transparency === 'opaque' && e.status !== 'cancelled',
    });
  }

  // tasks: planned (at a time, or for a day) and due
  const taskItem = (t: Task, id: string, kind: CalendarKind, date: CivilDate, time: string | null, extra: Partial<CalItem>): CalItem | null => {
    if (date >= to || date < from) {
      if (!time) return null;
    }
    if (time) {
      const start = resolve(date, time, zone);
      const len = t.durationMin ?? t.estimateMin ?? null;
      const end = new Date(start.getTime() + (len ?? 0) * 60_000);
      if (!overlapsTimed(start.toISOString(), end.toISOString(), r)) return null;
      return { ...base, id, kind, title: t.title, allDay: false, start: start.toISOString(), end: end.toISOString(), startDate: null, endDate: null, noLength: !len, taskId: t.id, done: t.status === 'done', ...extra };
    }
    return { ...base, id, kind, title: t.title, allDay: true, start: null, end: null, startDate: date, endDate: addDays(date, 1), taskId: t.id, done: t.status === 'done', ...extra };
  };
  const skip = (t: Task) => t.deletedAt || t.status === 'canceled' || t.status === 'skipped' || t.status === 'missed';
  for (const t of input.tasks) {
    if (skip(t) || t.kind === 'occurrence') continue;
    const link = linkOf.get(k(t.id));
    const kind: CalendarKind = link ? 'linked' : 'tasks';
    const ev = link ? evById.get(k(link.eventId)) : undefined;
    const detail = link && ev ? `${RELATION_WORDS[link.relation]} ${ev.title}` : '';
    if (t.scheduledDate && !off.has(kind)) {
      const it = taskItem(t, `task:${k(t.id)}`, kind, t.scheduledDate, t.scheduledTime, { detail, due: t.deadlineDate === t.scheduledDate });
      if (it) out.push(it);
    }
    if (t.deadlineDate && t.deadlineDate !== t.scheduledDate && t.status !== 'done' && !off.has('deadlines')) {
      const it = taskItem(t, `due:${k(t.id)}`, 'deadlines', t.deadlineDate, t.deadlineTime, { detail: detail ? `Due · ${detail}` : 'Due', noLength: !!t.deadlineTime, end: null });
      if (it) out.push(it.start ? { ...it, end: it.start } : it);
    }
  }

  // routines
  if (!off.has('routines')) {
    for (const o of input.occurrences ?? []) {
      const t = o.task;
      if (skip(t) || !t.scheduledDate) continue;
      const it = taskItem(t, `occ:${k(o.routineId)}:${t.occurrenceKey ?? k(t.id)}`, 'routines', t.scheduledDate, t.scheduledTime, { routineId: o.routineId, taskId: o.planned ? undefined : t.id, detail: t.slotLabel ?? '' });
      if (it) out.push(it);
    }
  }

  // time blocks
  if (!off.has('blocks')) {
    for (const b of input.blocks) {
      if (b.deletedAt || !overlapsTimed(b.startAt, b.endAt, r)) continue;
      const t = taskById.get(k(b.taskId));
      if (!t || t.deletedAt) continue;
      out.push({
        ...base, id: `block:${k(b.id)}`, kind: 'blocks', title: t.title, allDay: false, start: b.startAt, end: b.endAt, startDate: null, endDate: null, blockId: b.id, taskId: t.id,
        detail: b.remoteState === 'conflict' ? 'Changed here and in Google' : b.remoteState === 'failed' ? 'Not in Google Calendar yet' : 'Time block', done: !!b.doneAt, busy: true,
        attention: b.remoteState === 'conflict' ? 'conflict' : b.remoteState === 'failed' ? 'failed' : null,
      });
    }
  }

  return out.sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start ?? a.startDate ?? '').localeCompare(b.start ?? b.startDate ?? '') || a.title.localeCompare(b.title));
}

/** The items on one day: all-day ones (and dates without a time), and timed ones. */
export function itemsOn(items: CalItem[], date: CivilDate, zone: string): { allDay: CalItem[]; timed: CalItem[] } {
  const next = addDays(date, 1);
  const r = instantIn(date, next, zone);
  const allDay: CalItem[] = [], timed: CalItem[] = [];
  for (const it of items) {
    if (it.allDay) { if (it.startDate! <= date && it.endDate! > date) allDay.push(it); }
    else if (it.noLength ? Date.parse(it.start!) >= r.a && Date.parse(it.start!) < r.b : overlapsTimed(it.start!, it.end!, r)) timed.push(it);
  }
  return { allDay, timed };
}

export interface Placed { item: CalItem; top: number; height: number; col: number; cols: number }

/** Minutes from the day's midnight, clipped to the day. */
export function minutesIn(date: CivilDate, iso: string, zone: string): number {
  const c = civilOf(new Date(iso), zone);
  return c.date < date ? 0 : c.date > date ? 1440 : minutesOf(c.time);
}

/**
 * Timed items laid out in a day column: top and height in minutes (a mark, or anything shorter, gets `minHeight` so
 * it can be read and tapped), side by side where they overlap.
 */
export function layoutDay(timed: CalItem[], date: CivilDate, zone: string, minHeight = 20): Placed[] {
  const spans = timed.map((item) => {
    const top = minutesIn(date, item.start!, zone);
    const end = item.noLength ? top : minutesIn(date, item.end!, zone);
    return { item, top, height: Math.max(minHeight, end - top), col: 0, cols: 1 };
  }).sort((a, b) => a.top - b.top || b.height - a.height);
  const out: Placed[] = [];
  let cluster: Placed[] = [];
  let clusterEnd = -1;
  const close = () => { const n = Math.max(1, ...cluster.map((p) => p.col + 1)); for (const p of cluster) p.cols = n; cluster = []; };
  for (const s of spans) {
    if (s.top >= clusterEnd) close();
    const used = new Set(cluster.filter((p) => p.top + p.height > s.top).map((p) => p.col));
    let col = 0;
    while (used.has(col)) col++;
    s.col = col;
    cluster.push(s);
    out.push(s);
    clusterEnd = Math.max(clusterEnd, s.top + s.height);
  }
  close();
  return out;
}

/** A tap on the grid as a time: the day's minute rounded to `snap`, as an instant. */
export function slotAt(date: CivilDate, minute: number, zone: string, snap = 15): string {
  const m = Math.max(0, Math.min(1440 - snap, Math.round(minute / snap) * snap));
  const hh = String(Math.floor(m / 60)).padStart(2, '0'), mm = String(m % 60).padStart(2, '0');
  return resolve(date, `${hh}:${mm}`, zone).toISOString();
}
