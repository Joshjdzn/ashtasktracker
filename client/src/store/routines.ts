// Reading routines in React: the agenda for a range of days (rows plus what's
// planned, from the shared engine), sessions of a group, and how an occurrence's
// window and state read.

import { useMemo } from 'react';
import { agenda, currentVersion, type Occ } from '../../../shared/recurrence/agenda';
import type { WindowCtx } from '../../../shared/recurrence/window';
import { addDays } from '../../../shared/time/civil';
import { civilOf } from '../../../shared/time/zone';
import type { Routine, RoutineGroup, RoutinePause, Task } from '../../../shared/tasks/model';
import { dayLabel, timeLabel } from '../format';
import { sameRef, type Data } from './local';
import { groupList, pauseList, routineList, rowsByRoutine } from './select';
import { useData, useDay } from './react';

export type { Occ };

export const ctxOfDay = (day: { tz: string; rollover: string; weekStart: number }): WindowCtx => ({ zone: day.tz, rollover: day.rollover, weekStart: day.weekStart });

/** Occurrences on [from, to] (rows and planned), plus open rows from before `from` (still owed) when asked. */
export function useAgenda(from: string, to: string, opts: { owed?: boolean } = {}): Occ[] {
  const data = useData();
  const day = useDay();
  return useMemo(() => {
    const ctx = ctxOfDay(day);
    const list = agenda({ routines: routineList(data), pauses: pauseList(data), rows: rowsByRoutine(data), from, to, now: day.now, ctx });
    if (!opts.owed) return list;
    const byId = new Map(routineList(data).map((r) => [String(r.id), r]));
    const listed = new Set(list.map((o) => `${String(o.routine.id)}|${o.task.occurrenceKey ?? ''}`));
    const owed: Occ[] = [];
    for (const [rid, rows] of rowsByRoutine(data)) {
      const routine = byId.get(rid);
      if (!routine) continue;
      for (const t of rows) {
        if (!t.deletedAt && !t.completedAt && (t.scheduledDate ?? '') < from && !listed.has(`${rid}|${t.occurrenceKey ?? ''}`)) owed.push({ routine, task: t, planned: false });
      }
    }
    return [...owed.sort((a, b) => (a.task.windowStart ?? '').localeCompare(b.task.windowStart ?? '')), ...list];
  }, [data, day, from, to, opts.owed]);
}

/** The group a routine is in (a deleted group counts as none). */
export function groupOf(data: Data, r: Routine): RoutineGroup | null {
  if (r.groupId == null) return null;
  return groupList(data).find((g) => sameRef(data, g.id, r.groupId)) ?? null;
}

/** The pause covering a routine today, if any (its own, its group's, or Away Mode). */
export function pausedBy(data: Data, r: Routine, today: string): RoutinePause | null {
  return pauseList(data).find((p) => p.startsOn <= today && today <= p.endsOn && (
    (p.routineId != null && sameRef(data, p.routineId, r.id))
    || (p.groupId != null && r.groupId != null && sameRef(data, p.groupId, r.groupId))
    || (p.routineId == null && p.groupId == null && !p.exceptRoutines.some((x) => sameRef(data, x, r.id))))) ?? null;
}

/** Away Mode in effect today (or starting later). */
export function awayPause(data: Data, today: string): RoutinePause | null {
  return pauseList(data).find((p) => p.routineId == null && p.groupId == null && p.endsOn >= today) ?? null;
}

/** "10 AM – 1 PM", "From 10 PM", "Any time today", "This week", "By Fri" */
export function windowText(t: Task, zone: string, today: string): string {
  if (!t.windowStart) return '';
  const s = civilOf(new Date(t.windowStart), zone);
  const e = t.windowEnd ? civilOf(new Date(Date.parse(t.windowEnd) - 1), zone) : null;
  const sameDay = e && (e.date === s.date || (e.date === addDays(s.date, 1) && e.time < '06:00'));
  if (t.scheduledTime) {
    const start = timeLabel(t.scheduledTime);
    const end = t.windowEnd ? timeLabel(civilOf(new Date(t.windowEnd), zone).time) : null;
    const day = t.scheduledDate && t.scheduledDate !== today ? `${dayLabel(t.scheduledDate, today)} ` : '';
    return end && sameDay ? `${day}${start} – ${end}` : `${day}${start}`;
  }
  if (t.occurrenceKey?.startsWith('g:')) return e && e.date > addDays(s.date, 8) ? 'This month' : 'This week';
  if (!e || sameDay) return t.scheduledDate && t.scheduledDate !== today ? dayLabel(t.scheduledDate, today) : 'Any time today';
  return `By ${dayLabel(e.date, today)}`;
}

export type OccState = 'done' | 'late' | 'skipped' | 'missed' | 'canceled' | 'overdue' | 'now' | 'later';

/** Where an occurrence stands, for its chip and its place in a list. */
export function occState(t: Task, now: Date): OccState {
  if (t.status === 'done') return t.completedAt && t.windowEnd && Date.parse(t.completedAt) > Date.parse(t.windowEnd) ? 'late' : 'done';
  if (t.status === 'skipped') return 'skipped';
  if (t.status === 'missed') return 'missed';
  if (t.status === 'canceled') return 'canceled';
  if (t.windowEnd && Date.parse(t.windowEnd) <= now.getTime()) return 'overdue';
  if (!t.windowStart || Date.parse(t.windowStart) <= now.getTime()) return 'now';
  return 'later';
}

export const CLOSED: ReadonlySet<OccState> = new Set(['done', 'late', 'skipped', 'missed', 'canceled']);

/** "Every day at 10 AM and 10 PM" etc., for the schedule in force today. */
export function scheduleOf(r: Routine, today: string) {
  return currentVersion(r, today)?.spec ?? null;
}

/** A group's sessions on a day: occurrences of its routines that share a slot (Morning, Evening, any time). */
export interface Session { key: string; label: string; start: string; items: Occ[] }

/** Sessions in the order you'd do them: one open now at a set time, then any-time ones, then later ones. */
export function sessionRank(s: Session, now: Date): number {
  const t = s.items[0]!.task;
  if (s.start && Date.parse(s.start) > now.getTime()) return 2;
  return t.scheduledTime ? 0 : 1;
}

export function sessionsOf(items: Occ[]): Session[] {
  const m = new Map<string, Session>();
  for (const o of items) {
    const t = o.task;
    const date = t.occurrenceKey?.startsWith('g:') ? t.occurrenceKey.slice(2) : t.scheduledDate ?? '';
    const slot = t.slotLabel ?? (t.scheduledTime ? timeLabel(t.scheduledTime) : t.occurrenceKey?.startsWith('g:') ? 'This week' : 'Any time');
    const key = `${date}|${t.slotLabel ?? t.scheduledTime ?? 'day'}`;
    if (!m.has(key)) m.set(key, { key, label: slot, start: t.windowStart ?? '', items: [] });
    const s = m.get(key)!;
    s.items.push(o);
    if ((t.windowStart ?? '') < s.start) s.start = t.windowStart ?? '';
  }
  for (const s of m.values()) s.items.sort((a, b) => a.routine.rank.localeCompare(b.routine.rank));
  return [...m.values()].sort((a, b) => a.start.localeCompare(b.start));
}
