// What a routine has on a range of days, as you'd see it: the occurrences that
// exist (rows the server made, or this device made by acting on one), and the
// ones still to come, worked out here from the same rules the server uses.
// The server only makes occurrences a few hours ahead, so a device shows the
// evening session at breakfast, next week in Upcoming, and keeps working
// offline. A planned one becomes a row the moment you act on it (both sides
// derive the same key), and rows always win over plans.

import { addDays, type CivilDate } from '../time/civil';
import { civilOf } from '../time/zone';
import { logicalDate } from '../time/logicalday';
import { NOT_AN_OCCURRENCE, type Ref, type Routine, type RoutinePause, type Task } from '../tasks/model';
import type { PauseRange } from './expand';
import type { LastOccurrence } from './next';
import { type Planned, plan, planNext } from './plan';
import { type RuleVersion, normalizeSpec } from './rule';
import type { WindowCtx } from './window';

export function versionsOf(r: Routine): RuleVersion[] {
  return r.rules.map((x) => ({ id: x.id, layer: x.layer, effectiveFrom: x.effectiveFrom, effectiveUntil: x.effectiveUntil, spec: normalizeSpec(x.spec) }));
}

const same = (a: Ref | null, b: Ref | null) => a !== null && b !== null && String(a) === String(b);

/** The pauses that apply to a routine: its own, its group's, and Away Mode unless it's kept going. */
export function pausesFor(r: Routine, pauses: RoutinePause[]): PauseRange[] {
  return pauses
    .filter((p) => !p.deletedAt && ((p.routineId !== null && same(p.routineId, r.id))
      || (p.groupId !== null && r.groupId !== null && same(p.groupId, r.groupId))
      || (p.routineId === null && p.groupId === null && !p.exceptRoutines.some((x) => same(x, r.id)))))
    .map((p) => ({ startsOn: p.startsOn, endsOn: p.endsOn }));
}

/** The base version governing a date. */
export function baseAt(versions: RuleVersion[], date: CivilDate): RuleVersion | undefined {
  return versions.filter((v) => v.layer === 'base' && v.effectiveFrom <= date && (!v.effectiveUntil || date < v.effectiveUntil))
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
}

/** The schedule in force today (or the latest one). */
export function currentVersion(r: Routine, today: CivilDate): RuleVersion | undefined {
  const versions = versionsOf(r);
  return baseAt(versions, today) ?? versions.filter((v) => v.layer === 'base').sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
}

/** An occurrence as a task record, before (or without) the server's row: what the server would make. */
export function plannedTask(r: Routine, p: Planned, zone: string): Task {
  const s = p.slot.version.spec;
  const shown = p.window.at ? civilOf(p.window.at, zone) : null;
  const at = new Date(0).toISOString();
  return {
    ...NOT_AN_OCCURRENCE,
    id: `k:${String(r.id)}|${p.slot.key}`, key: null, kind: 'occurrence', title: r.title, description: r.template.description ?? '', status: 'open',
    priority: r.priority, necessity: r.necessity, channel: r.channel, parentId: null, projectId: r.projectId, sectionId: null, areaId: r.areaId,
    scheduledDate: shown?.date ?? p.slot.date, scheduledTime: shown?.time ?? null, durationMin: null, deadlineDate: p.window.deadlineDate,
    deadlineTime: null, availableDate: null, availableTime: null, startDate: null, endDate: null, estimateMin: r.estimateMin, waitingFor: null, waitingSince: null,
    expectedBy: null, firstDueDate: null, followUpDate: null, followUpEveryDays: null, trackedMin: 0, notify: null, tags: r.template.tags ?? [],
    people: r.template.people ?? [], checklist: (r.template.checklist ?? []).map((text, i) => ({ id: `k:${String(r.id)}|${p.slot.key}|${i}`, key: null, text, done: false, rank: `m${String(i).padStart(3, '0')}` })),
    dependsOn: [], fields: {}, attachments: [], rank: r.rank, source: 'routine', timesPostponed: 0, completedAt: null, createdAt: at, updatedAt: at, deletedAt: null, version: -1,
    routineId: r.id, occurrenceKey: p.slot.key, slotLabel: p.slot.label, windowStart: p.window.start.toISOString(), windowEnd: p.window.end?.toISOString() ?? null,
    measure: s.measure, target: s.target, stretch: s.stretch, unit: s.unit, progress: 0, missedCount: 0, detached: false,
  };
}

/** The last after-completion occurrence, from the rows this device has and what the routine says. */
function lastOf(r: Routine, rows: Task[], ctx: WindowCtx): LastOccurrence | null {
  const seqRows = rows.filter((t) => t.occurrenceKey?.startsWith('n:')).sort((a, b) => Number(b.occurrenceKey!.slice(2)) - Number(a.occurrenceKey!.slice(2)));
  const row = seqRows[0];
  const known = r.lastOccurrence && (!row || Number(r.lastOccurrence.key.slice(2)) > Number(row.occurrenceKey!.slice(2))) ? r.lastOccurrence : null;
  const pick = known
    ? { seq: Number(known.key.slice(2)), date: known.date, completedAt: known.completedAt, status: known.status }
    : row ? { seq: Number(row.occurrenceKey!.slice(2)), date: row.scheduledDate ?? '', completedAt: row.completedAt, status: row.status } : null;
  if (!pick) return null;
  return { seq: pick.seq, dueDate: pick.date, doneOn: pick.completedAt && pick.status !== 'missed' ? logicalDate(new Date(pick.completedAt), ctx.zone, ctx.rollover) : null };
}

/**
 * The plan for one occurrence key (to make its row when you act on it before
 * the server has): the same answer the server's would be. Null when the key
 * isn't part of the schedule.
 */
export function planFor(r: Routine, allPauses: RoutinePause[], rows: Task[], key: string, now: Date, ctx: WindowCtx): Planned | null {
  const versions = versionsOf(r);
  if (!versions.length) return null;
  if (key.startsWith('n:')) {
    const base = versions.filter((v) => v.layer === 'base').sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
    if (!base) return null;
    const next = planNext(base, lastOf(r, rows, ctx), logicalDate(now, ctx.zone, ctx.rollover), ctx);
    return next.slot.key === key ? next : null;
  }
  const d = key.startsWith('g:') ? key.slice(2) : key.slice(0, 10);
  return plan(versions, pausesFor(r, allPauses), addDays(d, -1), addDays(d, 2), ctx).find((x) => x.slot.key === key) ?? null;
}

export interface Occ {
  routine: Routine;
  task: Task;
  /** not a row yet: planned from the schedule */
  planned: boolean;
}

export interface AgendaInput {
  routines: Routine[];
  pauses: RoutinePause[];
  /** each routine's occurrence rows (by String(routine id)) */
  rows: Map<string, Task[]>;
  /** the days, both included */
  from: CivilDate;
  to: CivilDate;
  now: Date;
  ctx: WindowCtx;
}

const dateOf = (t: Task) => (t.occurrenceKey?.startsWith('g:') ? t.occurrenceKey.slice(2) : t.scheduledDate ?? (t.windowStart ? t.windowStart.slice(0, 10) : ''));

/** On these days: its day, or for a goal (a week, a month) any part of its period. */
function inRange(t: Task, a: AgendaInput): boolean {
  if (t.occurrenceKey?.startsWith('g:')) {
    const last = t.windowEnd ? logicalDate(new Date(Date.parse(t.windowEnd) - 1), a.ctx.zone, a.ctx.rollover) : a.to;
    return t.occurrenceKey.slice(2) <= a.to && last >= a.from;
  }
  const d = dateOf(t);
  // a window that opens days before its date (a prep: "buy a gift", the week before) is on from the day it opens
  const opens = t.windowStart ? logicalDate(new Date(t.windowStart), a.ctx.zone, a.ctx.rollover) : d;
  if (opens < d) return opens <= a.to && d >= a.from;
  return d >= a.from && d <= a.to;
}

/** The most days any version's window opens before its date (flex windows), so planning looks that far ahead. */
export const opensEarly = (versions: RuleVersion[]): number =>
  Math.max(0, ...versions.map((v) => (v.spec.untimedWindow === 'flex' ? v.spec.windowBeforeDays ?? 0 : 0)));

/**
 * Every occurrence on [from, to]: rows whose day falls in it, and planned
 * ones that haven't closed yet. A planned one is left out when its window
 * closed already (the server records it), when its window had closed before
 * you made the routine (one still open then counts), while a shift-the-
 * schedule routine has one overdue (nothing new opens), and while paused.
 * Open rows from before `from` aren't included: ask for them by range.
 */
export function agenda(a: AgendaInput): Occ[] {
  const out: Occ[] = [];
  const today = logicalDate(a.now, a.ctx.zone, a.ctx.rollover);
  const nowMs = a.now.getTime();
  for (const r of a.routines) {
    if (r.deletedAt) continue;
    const rows = (a.rows.get(String(r.id)) ?? []).filter((t) => !t.deletedAt);
    const taken = new Set(rows.map((t) => t.occurrenceKey));
    for (const t of rows) if (inRange(t, a)) out.push({ routine: r, task: t, planned: false });
    if (r.status !== 'active') continue;
    const versions = versionsOf(r);
    if (!versions.length) continue;
    const current = baseAt(versions, today) ?? versions[versions.length - 1]!;
    const open = rows.filter((t) => !t.completedAt);
    if (current.spec.mode === 'after_completion') {
      if (open.length) continue;
      const next = planNext(current, lastOf(r, rows, a.ctx), today, a.ctx);
      const paused = pausesFor(r, a.pauses).some((p) => p.startsOn <= next.slot.date && next.slot.date <= p.endsOn);
      if (!paused && !taken.has(next.slot.key) && next.slot.date >= a.from && next.slot.date <= a.to) out.push({ routine: r, task: plannedTask(r, next, a.ctx.zone), planned: true });
      continue;
    }
    const grace = current.spec.graceMin * 60_000;
    if (r.missedPolicy === 'shift' && open.some((t) => t.windowEnd && Date.parse(t.windowEnd) + grace <= nowMs)) continue;
    const created = Date.parse(r.createdAt);
    // a goal's period can start before `from` (this week began on Monday); plan's range is end-exclusive
    const lo = versions.some((v) => v.spec.mode === 'goal') ? addDays(a.from, -31) : a.from;
    for (const p of plan(versions, pausesFor(r, a.pauses), lo, addDays(a.to, 1 + opensEarly(versions)), a.ctx)) {
      if (taken.has(p.slot.key)) continue;
      if (p.slot.date > a.to && !inRange(plannedTask(r, p, a.ctx.zone), a)) continue;
      if (p.slot.key.startsWith('g:') && !inRange({ occurrenceKey: p.slot.key, windowEnd: p.window.end?.toISOString() ?? null } as Task, a)) continue;
      const end = p.window.end?.getTime() ?? Infinity;
      if (end <= nowMs) continue;
      const start = p.window.start.getTime();
      if (start < created && end <= created) continue;
      out.push({ routine: r, task: plannedTask(r, p, a.ctx.zone), planned: true });
    }
  }
  return out.sort((x, y) => (x.task.windowStart ?? '').localeCompare(y.task.windowStart ?? '') || x.routine.rank.localeCompare(y.routine.rank));
}

/** Is it time for this one: its window has opened and not closed (or it's overdue and still open)? */
export function isCurrent(t: Task, now: Date): boolean {
  if (t.completedAt) return false;
  return !t.windowStart || Date.parse(t.windowStart) <= now.getTime();
}

/** Closed and not done in its window (still open: keep-the-latest or carry-forward), or already recorded as missed. */
export function isOverdue(t: Task, now: Date): boolean {
  return !t.completedAt && !!t.windowEnd && Date.parse(t.windowEnd) <= now.getTime();
}

/** Done after its window closed. */
export function doneLate(t: Task): boolean {
  return t.status === 'done' && !!t.completedAt && !!t.windowEnd && Date.parse(t.completedAt) > Date.parse(t.windowEnd);
}
