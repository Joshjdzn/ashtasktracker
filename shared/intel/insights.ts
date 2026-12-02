// Insights (docs/product.md §15): what happened, counted plainly from your
// history. No scores, grades or streaks, and nothing that rewards finishing
// small things over important ones: each count sits beside the weight of the
// work (must, deadlines met, estimated time), and each says how it's counted.
// Every section is a table, so it can be read row by row and saved as CSV.
//
// Pure: the server loads the history (more than a device keeps) and calls this.

import { csvCell } from '../csv';
import { addDays, daysBetween, weekStartOf } from '../time/civil';
import type { Area, Project, Routine, Task } from '../tasks/model';
import { TERMINAL } from '../tasks/model';
import { projectFlags } from '../tasks/projects';
import type { ProjectHealth, Ref } from '../tasks/model';
import { logicalDate } from '../time/logicalday';

export interface TimeEntry { taskId: Ref; startedAt: string; endedAt: string }

export interface InsightsInput {
  /** the weeks covered: from the start of the week `weeks` back to today */
  today: string;
  zone: string;
  /** your day's rollover: what you did before it counts toward the day before */
  rollover: string;
  weekStart: number;
  weeks: number;
  selfId: Ref | null;
  /** open tasks, and those finished, planned or due in the range (occurrences included) */
  tasks: Task[];
  timeEntries: TimeEntry[];
  projects: Project[];
  areas: Area[];
  routines: Routine[];
  health: ProjectHealth | null;
}

export interface Table { columns: string[]; rows: (string | number)[][] }
export interface Section { id: string; title: string; how: string; summary: string; table: Table }

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');
const hours = (m: number) => Math.round((m / 60) * 10) / 10;
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2); };

export function insights(x: InsightsInput): Section[] {
  const k = (r: Ref | null | undefined) => (r == null ? '' : String(r));
  // a year's tasks ask for the same days and weeks many times: each is worked out once
  const days = new Map<string, string>(), weekStarts = new Map<string, string>();
  const day = (iso: string | null) => {
    if (!iso) return null;
    let d = days.get(iso);
    if (d === undefined) { d = logicalDate(new Date(iso), x.zone, x.rollover); days.set(iso, d); }
    return d;
  };
  const first = addDays(weekStartOf(x.today, x.weekStart), -7 * (x.weeks - 1));
  const weeks = Array.from({ length: x.weeks }, (_, i) => addDays(first, i * 7));
  const weekOf = (d: string | null) => {
    if (!d || d < first || d > x.today) return null;
    let w = weekStarts.get(d);
    if (w === undefined) { w = weekStartOf(d, x.weekStart); weekStarts.set(d, w); }
    return w;
  };
  const tasks = x.tasks.filter((t) => !t.deletedAt && t.kind !== 'occurrence');
  const occs = x.tasks.filter((t) => !t.deletedAt && t.kind === 'occurrence' && t.scheduledDate && t.scheduledDate >= first && t.scheduledDate < x.today);
  const done = tasks.filter((t) => t.status === 'done' && weekOf(day(t.completedAt)));
  const isMust = (t: Task) => t.necessity === 'must' || t.priority === 'urgent' || !!t.deadlineDate || t.people.some((p) => p.role === 'promised_to' || p.role === 'requester');
  const onTime = (t: Task) => !t.deadlineDate || (day(t.completedAt)! <= t.deadlineDate);
  const sections: Section[] = [];

  // 1. completion over time, beside the weight of what was done
  {
    const doneByWeek = new Map<string, Task[]>();
    for (const t of done) { const w = weekOf(day(t.completedAt))!; const list = doneByWeek.get(w); if (list) list.push(t); else doneByWeek.set(w, [t]); }
    const rows = weeks.map((w) => {
      const ws = doneByWeek.get(w) ?? [];
      const dl = ws.filter((t) => t.deadlineDate);
      return [w, ws.length, ws.filter(isMust).length, `${dl.filter(onTime).length} of ${dl.length}`, hours(ws.reduce((n, t) => n + (t.estimateMin ?? 0), 0))];
    });
    const total = done.length, must = done.filter(isMust).length;
    sections.push({ id: 'completed', title: 'Finished, week by week',
      how: 'Tasks marked done each week (routine occurrences are under Routines). “Must or promised” counts those you marked must or urgent, with a deadline, or promised to or asked by someone. Deadlines met: finished on or before their deadline day. Estimated hours: the estimates of what was finished (tasks without one add nothing).',
      summary: total ? `${total} finished in ${x.weeks} weeks; ${must} of them must-dos or promises.` : `Nothing finished in the last ${x.weeks} weeks.`,
      table: { columns: ['Week of', 'Finished', 'Must or promised', 'Deadlines met', 'Estimated hours'], rows } });
  }

  // 2. planned against done
  {
    const rows = weeks.map((w) => {
      const end = addDays(w, 6);
      const planned = tasks.filter((t) => t.scheduledDate && t.scheduledDate >= w && t.scheduledDate <= end && t.scheduledDate <= x.today);
      const doneIn = planned.filter((t) => t.status === 'done' && day(t.completedAt)! <= end);
      const moved = planned.filter((t) => !TERMINAL.has(t.status) && t.timesPostponed > 0);
      return [w, planned.length, doneIn.length, pct(doneIn.length, planned.length), moved.length];
    });
    sections.push({ id: 'planned', title: 'Planned and done',
      how: 'Tasks whose planned day falls in the week (as they stand now: a task moved to another week counts there), how many were done by the end of that week, and how many are still open after being moved at least once. A task you moved counts where it is now.',
      summary: 'How much of what you planned got done in its week.',
      table: { columns: ['Week of', 'Planned', 'Done that week', 'Share done', 'Open, moved before'], rows } });
  }

  // 3. routine consistency (no streaks)
  {
    const byRoutine = new Map<string, Task[]>();
    for (const o of occs) { const list = byRoutine.get(k(o.routineId)); if (list) list.push(o); else byRoutine.set(k(o.routineId), [o]); }
    const routineBy = new Map<string, Routine>();
    for (const q of x.routines) if (!routineBy.has(k(q.id))) routineBy.set(k(q.id), q);
    const rows = [...byRoutine.entries()].map(([rid, list]) => {
      const r = routineBy.get(rid);
      const inWindow = list.filter((o) => o.status === 'done' && (!o.windowEnd || (o.completedAt ?? '') <= o.windowEnd)).length;
      const late = list.filter((o) => o.status === 'done' && o.windowEnd && (o.completedAt ?? '') > o.windowEnd).length;
      const missed = list.filter((o) => o.status === 'missed').length, skipped = list.filter((o) => o.status === 'skipped').length;
      return [r?.title ?? 'A routine', list.length, inWindow, late, missed, skipped, pct(inWindow + late, list.length - skipped)];
    }).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    sections.push({ id: 'routines', title: 'Routines',
      how: 'Each routine’s occurrences due in these weeks (before today): done in their window, done after it, not done in their window, and skipped (on purpose, so they don’t count against the share). No streaks: one gap doesn’t undo the rest.',
      summary: rows.length ? `${rows.length} routines.` : 'No routine occurrences in these weeks.',
      table: { columns: ['Routine', 'Due', 'Done in window', 'Done late', 'Not done in window', 'Skipped', 'Share done'], rows } });
  }

  // 4. time by project and area (recorded)
  {
    const byTask = new Map(x.tasks.map((t) => [k(t.id), t]));
    const projectBy = new Map<string, Project>(), areaBy = new Map<string, Area>();
    for (const q of x.projects) if (!projectBy.has(k(q.id))) projectBy.set(k(q.id), q);
    for (const q of x.areas) if (!areaBy.has(k(q.id))) areaBy.set(k(q.id), q);
    const sum = new Map<string, number>();
    let total = 0;
    for (const e of x.timeEntries) {
      const d = day(e.endedAt);
      if (!d || d < first || d > x.today) continue;
      const m = Math.max(0, (Date.parse(e.endedAt) - Date.parse(e.startedAt)) / 60_000);
      const t = byTask.get(k(e.taskId));
      const p = t?.projectId != null ? projectBy.get(k(t.projectId)) : undefined;
      const a = areaBy.get(k(t?.areaId ?? p?.areaId ?? null));
      const key = `${a?.name ?? 'No area'}|${p?.name ?? (t?.kind === 'occurrence' ? 'Routines' : 'No project')}`;
      sum.set(key, (sum.get(key) ?? 0) + m);
      total += m;
    }
    const rows = [...sum.entries()].sort((a, b) => b[1] - a[1]).map(([key, m]) => { const [area, project] = key.split('|'); return [area!, project!, hours(m), pct(m, total)]; });
    sections.push({ id: 'time', title: 'Time recorded, by area and project',
      how: 'Time recorded with the timer, added by hand, or from time blocks you marked done, in these weeks, by the task’s project (and the project’s area, or the task’s own). Only recorded time: what you didn’t record isn’t here.',
      summary: total ? `${hours(total)} hours recorded.` : 'No time recorded in these weeks.',
      table: { columns: ['Area', 'Project', 'Hours', 'Share'], rows } });
  }

  // 5. estimated against recorded
  {
    const both = done.filter((t) => t.estimateMin && t.trackedMin > 0);
    const est = both.reduce((n, t) => n + t.estimateMin!, 0), rec = both.reduce((n, t) => n + t.trackedMin, 0);
    const rows = both.map((t) => [t.title, t.estimateMin!, t.trackedMin, t.trackedMin - t.estimateMin!])
      .sort((a, b) => Math.abs(Number(b[3])) - Math.abs(Number(a[3]))).slice(0, 15);
    sections.push({ id: 'estimates', title: 'Estimated and recorded',
      how: 'Finished tasks that have both an estimate and recorded time. The difference is recorded minus estimated (more than estimated is positive). Tasks without either aren’t compared.',
      summary: both.length ? `Across ${both.length} tasks, ${hours(rec)} hours recorded for ${hours(est)} estimated (${est ? `${Math.round((rec / est) * 100)}%` : '–'}).` : 'No finished task has both an estimate and recorded time yet.',
      table: { columns: ['Task', 'Estimated min', 'Recorded min', 'Difference min'], rows } });
  }

  // 6. overdue, by how long
  {
    const open = tasks.filter((t) => !TERMINAL.has(t.status) && t.status !== 'someday' && t.deadlineDate && t.deadlineDate < x.today);
    const buckets: [string, number, number][] = [['1–3 days', 1, 3], ['4–7 days', 4, 7], ['8–30 days', 8, 30], ['Over 30 days', 31, 100_000]];
    // every overdue task has a deadline, so here "must" means marked must or urgent, or promised
    const marked = (t: Task) => t.necessity === 'must' || t.priority === 'urgent' || t.people.some((p) => p.role === 'promised_to' || p.role === 'requester');
    const rows = buckets.map(([label, lo, hi]) => { const n = open.filter((t) => { const d = daysBetween(t.deadlineDate!, x.today); return d >= lo && d <= hi; }); return [label, n.length, n.filter(marked).length]; });
    sections.push({ id: 'overdue', title: 'Overdue now',
      how: 'Open tasks past their deadline day, by how long, and of those, the ones you marked must or urgent or promised someone. A miss isn’t a failure: these are the ones to finish, move, or let go.',
      summary: open.length ? `${open.length} overdue.` : 'Nothing is overdue.',
      table: { columns: ['Overdue by', 'Tasks', 'Marked must or promised'], rows } });
  }

  // 7. commitments kept
  {
    const self = k(x.selfId);
    const mine = (t: Task) => t.people.some((p) => (p.role === 'promised_to' || p.role === 'requester') && k(p.personId) !== self);
    const rows = weeks.map((w) => {
      const end = addDays(w, 6);
      const due = tasks.filter((t) => mine(t) && t.deadlineDate && t.deadlineDate >= w && t.deadlineDate <= end && t.deadlineDate < x.today);
      const kept = due.filter((t) => t.status === 'done' && onTime(t)).length;
      const late = due.filter((t) => t.status === 'done' && !onTime(t)).length;
      const moved = due.filter((t) => t.firstDueDate && t.firstDueDate !== t.deadlineDate).length;
      return [w, due.length, kept, late, moved, due.filter((t) => !TERMINAL.has(t.status)).length];
    });
    sections.push({ id: 'commitments', title: 'Promises and requests',
      how: 'What you promised someone or were asked to do, by the week it was due: kept on time, done late, renegotiated (its date was changed), still open. Due today or later isn’t counted yet.',
      summary: 'How your commitments to other people went.',
      table: { columns: ['Week due', 'Due', 'Kept on time', 'Done late', 'Renegotiated', 'Still open'], rows } });
  }

  // 8. waiting on others
  {
    const self = k(x.selfId);
    const theirs = (t: Task) => t.status === 'waiting' || t.people.some((p) => (p.role === 'waiting_on' || p.role === 'responsible') && k(p.personId) !== self);
    const closed = tasks.filter((t) => theirs(t) && t.status === 'done' && weekOf(day(t.completedAt)) && t.waitingSince)
      .map((t) => daysBetween(day(t.waitingSince)!, day(t.completedAt)!));
    const openWaits = tasks.filter((t) => theirs(t) && !TERMINAL.has(t.status)).map((t) => daysBetween(day(t.waitingSince ?? t.createdAt)!, x.today));
    sections.push({ id: 'waiting', title: 'Waiting on others',
      how: 'How long things you were waiting on took, from when you started waiting to when they were done (finished in these weeks), and how long what you’re waiting on now has been open. The middle value (median), so one long wait doesn’t skew it.',
      summary: `${closed.length} came back (median ${median(closed) ?? '–'} days); ${openWaits.length} still out (median ${median(openWaits) ?? '–'} days).`,
      table: { columns: ['', 'Count', 'Median days', 'Longest days'], rows: [['Came back', closed.length, median(closed) ?? '–', closed.length ? Math.max(...closed) : '–'], ['Still waiting', openWaits.length, median(openWaits) ?? '–', openWaits.length ? Math.max(...openWaits) : '–']] } });
  }

  // 9. projects finished and stalled
  {
    const finished = x.projects.filter((p) => !p.deletedAt && p.completedAt && weekOf(day(p.completedAt)));
    const stalled = x.projects.flatMap((p) => { const f = projectFlags(p, x.tasks, { today: x.today, zone: x.zone, rollover: x.rollover, selfId: x.selfId, health: x.health }).find((q) => q.rule === 'stalled'); return f ? [{ p, days: f.days ?? 0 }] : []; });
    const rows = [...finished.map((p) => [p.name, 'Finished', day(p.completedAt)!]), ...stalled.map(({ p, days }) => [p.name, 'Stalled', `quiet ${days} days`])];
    sections.push({ id: 'projects', title: 'Projects',
      how: 'Projects finished in these weeks, and active ones that have gone quiet (nothing done or changed for longer than your stall setting in Settings → Projects).',
      summary: `${finished.length} finished, ${stalled.length} stalled.`,
      table: { columns: ['Project', 'State', 'When'], rows } });
  }

  // 10. moved again and again
  {
    const often = tasks.filter((t) => !TERMINAL.has(t.status) && t.timesPostponed >= 3).sort((a, b) => b.timesPostponed - a.timesPostponed).slice(0, 15);
    sections.push({ id: 'moved', title: 'Moved again and again',
      how: 'Open tasks whose planned day has been moved three or more times. Worth a decision: do it, give it a real date, or drop it.',
      summary: often.length ? `${often.length} tasks moved three or more times.` : 'Nothing has been moved three or more times.',
      table: { columns: ['Task', 'Times moved', 'Planned for'], rows: often.map((t) => [t.title, t.timesPostponed, t.scheduledDate ?? '']) } });
  }
  return sections;
}

/** A table as CSV (shared/csv.ts: quoted where needed, never run as a formula). */
export function toCsv(t: Table): string {
  return [t.columns, ...t.rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}
