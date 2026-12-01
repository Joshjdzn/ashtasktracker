// The Timeline: a project's tasks on the calendar, with only the dates they
// really have. A span (start to end) is a bar; a scheduled day is a dot; a
// deadline is a flag; a milestone is a diamond. A task with none of these is
// listed apart, never placed on an invented date or given a length.
//
// It also says what's likely to slip, and why: overdue, planned after its own
// deadline or the project's, waiting for something planned to finish later,
// or waiting for something overdue. And what a move would affect: the tasks
// that wait for it (they're never moved without you saying so).

import { addDays, daysBetween } from '../time/civil';
import { type Project, type Ref, type Task, TERMINAL } from './model';

export interface Placed {
  task: Task;
  /** a span of work */
  bar: { from: string; to: string } | null;
  /** the day it's planned for */
  dot: string | null;
  /** its deadline */
  flag: string | null;
  /** a milestone's day (its deadline, else its scheduled day) */
  diamond: string | null;
}

const open = (t: Task) => !t.deletedAt && !TERMINAL.has(t.status);

/** Where a task sits on the Timeline (null: it has no dates, so it's listed apart). */
export function place(t: Task): Placed | null {
  if (t.kind === 'milestone') {
    const d = t.deadlineDate ?? t.scheduledDate ?? t.endDate ?? t.startDate;
    return d ? { task: t, bar: null, dot: null, flag: null, diamond: d } : null;
  }
  const bar = t.startDate && t.endDate ? { from: t.startDate, to: t.endDate } : t.startDate ? { from: t.startDate, to: t.startDate } : t.endDate ? { from: t.endDate, to: t.endDate } : null;
  const dot = t.scheduledDate && !(bar && t.scheduledDate >= bar.from && t.scheduledDate <= bar.to) ? t.scheduledDate : null;
  const flag = t.deadlineDate;
  if (!bar && !dot && !flag) return null;
  return { task: t, bar, dot, flag, diamond: null };
}

/** When it's planned to be finished: its end, else its scheduled day, else its deadline. */
export const plannedFinish = (t: Task) => t.endDate ?? t.scheduledDate ?? t.deadlineDate ?? t.startDate;
/** When it's planned to start: its start, else its scheduled day. */
export const plannedStart = (t: Task) => t.startDate ?? t.scheduledDate;

export type SlipReason =
  | { why: 'overdue'; date: string }
  | { why: 'after_deadline'; date: string; deadline: string }
  | { why: 'after_project'; date: string; deadline: string }
  | { why: 'waits_on_later'; on: Task; date: string }
  | { why: 'waits_on_overdue'; on: Task };

/** Why an open task is likely to slip (empty: it isn't). `byId` finds what it waits for. */
export function slipReasons(t: Task, byId: Map<Ref, Task>, today: string, project?: Pick<Project, 'deadlineDate'>): SlipReason[] {
  if (!open(t)) return [];
  const out: SlipReason[] = [];
  if (t.deadlineDate && t.deadlineDate < today) out.push({ why: 'overdue', date: t.deadlineDate });
  const finish = t.endDate ?? t.scheduledDate;
  if (finish && t.deadlineDate && finish > t.deadlineDate) out.push({ why: 'after_deadline', date: finish, deadline: t.deadlineDate });
  const last = finish ?? t.deadlineDate;
  if (last && project?.deadlineDate && last > project.deadlineDate) out.push({ why: 'after_project', date: last, deadline: project.deadlineDate });
  const start = plannedStart(t) ?? t.deadlineDate;
  for (const ref of t.dependsOn) {
    const d = byId.get(ref);
    if (!d || !open(d)) continue;
    if (d.deadlineDate && d.deadlineDate < today) { out.push({ why: 'waits_on_overdue', on: d }); continue; }
    const theirs = plannedFinish(d);
    if (start && theirs && theirs >= start) out.push({ why: 'waits_on_later', on: d, date: theirs });
  }
  return out;
}

/** Everything that waits for these tasks, directly or through others. */
export function dependentsOf(ids: Ref[], tasks: Task[]): Task[] {
  const want = new Set(ids.map(String));
  const out: Task[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of tasks) {
      if (want.has(String(t.id)) || t.deletedAt) continue;
      if (t.dependsOn.some((d) => want.has(String(d)))) { want.add(String(t.id)); out.push(t); grew = true; }
    }
  }
  return out;
}

/** Moving a task's dates by `days`: its dates, moved (only the ones it has). */
export function shiftDates(t: Task, days: number): Partial<Pick<Task, 'startDate' | 'endDate' | 'scheduledDate' | 'deadlineDate'>> {
  const out: Partial<Pick<Task, 'startDate' | 'endDate' | 'scheduledDate' | 'deadlineDate'>> = {};
  for (const k of ['startDate', 'endDate', 'scheduledDate', 'deadlineDate'] as const) if (t[k]) out[k] = addDays(t[k]!, days);
  return out;
}

/**
 * What a move would mean for the tasks that wait for it: those that would
 * then start before it's planned to finish. They're shown, and moved only if
 * you choose to (by the same number of days).
 */
export function moveConflicts(t: Task, moved: Partial<Task>, tasks: Task[]): Task[] {
  const after = { ...t, ...moved } as Task;
  const finish = plannedFinish(after);
  if (!finish) return [];
  return dependentsOf([t.id], tasks).filter((d) => {
    if (!open(d) || !d.dependsOn.some((x) => String(x) === String(t.id))) return false;
    const start = plannedStart(d) ?? d.deadlineDate;
    return !!start && start <= finish;
  });
}

/** The days a Timeline shows: from its earliest date (or today) to its latest, with a little room either side. */
export function timelineRange(placed: Placed[], today: string, project?: Pick<Project, 'startDate' | 'deadlineDate'>): { from: string; to: string } {
  const dates = [today, ...(project?.startDate ? [project.startDate] : []), ...(project?.deadlineDate ? [project.deadlineDate] : [])];
  for (const p of placed) for (const d of [p.bar?.from, p.bar?.to, p.dot, p.flag, p.diamond]) if (d) dates.push(d);
  dates.sort();
  const from = addDays(dates[0]!, -3);
  let to = addDays(dates[dates.length - 1]!, 4);
  if (daysBetween(from, to) < 21) to = addDays(from, 21);
  return { from, to };
}
