// Projects and areas: what they say about themselves, computed from their tasks
// (never stored, so it can't drift).
//
// Progress is shown as counts, with milestones apart. A bare percentage would
// treat a two-minute call and a weekend's work as equal. So effort is shown
// only when estimates cover the work (most of the tasks have one), and the
// view says what it counts.
//
// Needs attention: five rules (product.md §10), each with its reason in plain
// words. A healthy project shows nothing.
//   overdue            its deadline has passed
//   milestone          a milestone's date has passed
//   at risk            the deadline is close and most of it is still open
//   stalled            nothing has happened on it for N days
//   no next action     nothing open you can do now (all waiting, blocked, or nothing left)
//
// The thresholds are yours (Settings), and a project can have its own, or
// switch a rule off (a slow-burn project that's never "stalled").

import { addDays, daysBetween } from '../time/civil';
import { type Area, type AttentionRuleName, type Project, type ProjectHealth, type Ref, type Task, TERMINAL } from './model';
import { logicalDate } from '../time/logicalday';

/** The defaults: stalled after 14 quiet days; at risk a week before the deadline with more than half open. */
export const DEFAULT_HEALTH: ProjectHealth = { stallDays: 14, riskDays: 7, riskShare: 0.5 };
export const STALL_DAYS = DEFAULT_HEALTH.stallDays;
export const RISK_DAYS = DEFAULT_HEALTH.riskDays;
/** effort is shown when at least this share of the tasks have an estimate */
export const EFFORT_COVERAGE = 0.8;

/** A project's thresholds: its own where it has them, else yours, else the defaults; and the rules it has switched off. */
export function healthOf(p: Pick<Project, 'health'>, yours: ProjectHealth | null | undefined): ProjectHealth & { off: AttentionRuleName[] } {
  const base = { ...DEFAULT_HEALTH, ...(yours ?? {}) };
  const own = p.health ?? {};
  return {
    stallDays: own.stallDays ?? base.stallDays, riskDays: own.riskDays ?? base.riskDays, riskShare: own.riskShare ?? base.riskShare, off: own.off ?? [],
  };
}

const live = (t: Task) => !t.deletedAt && t.kind !== 'occurrence';
const counted = (t: Task) => live(t) && t.status !== 'canceled' && t.status !== 'skipped';
const isDone = (t: Task) => t.status === 'done';
const isOpen = (t: Task) => live(t) && !TERMINAL.has(t.status);

/** A project's tasks (subtasks included), from everything on the device. */
export const tasksOf = (p: Pick<Project, 'id'>, tasks: Task[]) => tasks.filter((t) => t.projectId !== null && String(t.projectId) === String(p.id) && live(t));

export interface Progress {
  /** tasks (not milestones), cancelled ones left out */
  done: number;
  total: number;
  milestones: { done: number; total: number; next: Task | null };
  /** minutes estimated: done of total, when estimates cover the work (else null, and why) */
  effort: { doneMin: number; totalMin: number } | null;
  /** tasks without an estimate, when effort can't be shown */
  unestimated: number;
}

export function progressOf(tasks: Task[]): Progress {
  const work = tasks.filter((t) => counted(t) && t.kind !== 'milestone');
  const ms = tasks.filter((t) => counted(t) && t.kind === 'milestone');
  const estimated = work.filter((t) => t.estimateMin !== null && t.estimateMin > 0);
  const covered = work.length > 0 && estimated.length / work.length >= EFFORT_COVERAGE;
  const openMs = ms.filter((t) => !isDone(t)).sort((a, b) => (a.deadlineDate ?? '9').localeCompare(b.deadlineDate ?? '9'));
  return {
    done: work.filter(isDone).length,
    total: work.length,
    milestones: { done: ms.filter(isDone).length, total: ms.length, next: openMs[0] ?? null },
    effort: covered ? { doneMin: estimated.filter(isDone).reduce((n, t) => n + t.estimateMin!, 0), totalMin: estimated.reduce((n, t) => n + t.estimateMin!, 0) } : null,
    unestimated: work.length - estimated.length,
  };
}

/** Can this be worked on now? Not finished, not someday, not waiting on anyone, not blocked by an unfinished task, available. */
export function actionable(t: Task, byId: Map<string, Task>, today: string, selfId: Ref | null): boolean {
  if (!isOpen(t) || t.status === 'someday' || t.status === 'waiting') return false;
  if (t.availableDate && t.availableDate > today) return false;
  if (t.people.some((p) => (p.role === 'responsible' || p.role === 'waiting_on') && String(p.personId) !== String(selfId))) return false;
  return !t.dependsOn.some((d) => { const x = byId.get(String(d)); return !!x && isOpen(x); });
}

/** The next things you can do on a project: the first actionable task in each section, in order (subtasks before their parent's siblings). */
export function nextActions(p: Project, tasks: Task[], today: string, selfId: Ref | null, limit = 3): Task[] {
  const mine = tasksOf(p, tasks);
  const byId = new Map(tasks.map((t) => [String(t.id), t]));
  const sectionRank = new Map(p.sections.map((s) => [String(s.id), s.rank]));
  const order = (t: Task) => `${t.sectionId === null ? '' : sectionRank.get(String(t.sectionId)) ?? '~'}|${t.parentId === null ? t.rank : `${byId.get(String(t.parentId))?.rank ?? ''}.${t.rank}`}`;
  const can = mine.filter((t) => t.kind !== 'milestone' && actionable(t, byId, today, selfId)
    // a parent with open subtasks: the subtasks are the next steps
    && !mine.some((c) => c.parentId !== null && String(c.parentId) === String(t.id) && isOpen(c)));
  const firstPerSection = new Map<string, Task>();
  for (const t of can.sort((a, b) => order(a).localeCompare(order(b)))) {
    const k = String(t.sectionId);
    if (!firstPerSection.has(k)) firstPerSection.set(k, t);
  }
  return [...firstPerSection.values()].slice(0, limit);
}

export type AttentionRule = AttentionRuleName;
/** Why a project needs attention: the rule and its facts (the screen words them). */
export interface ProjectFlag {
  rule: AttentionRule;
  /** overdue: the deadline; milestone: its date; at risk: the deadline */
  date?: string;
  /** at risk: days left; stalled: days idle */
  days?: number;
  /** at risk, no next action: open tasks (of total) */
  open?: number;
  total?: number;
  /** milestone: its title */
  title?: string;
}

/** When anything last happened on it: a task made, changed or finished, or the project itself changed. */
export function lastActivity(p: Project, tasks: Task[]): string {
  let last = p.updatedAt;
  for (const t of tasksOf(p, tasks)) for (const at of [t.updatedAt, t.completedAt, t.createdAt]) if (at && at > last) last = at;
  return last;
}

/** What needs your attention on a project, with why. Only active and planned projects are checked. `health`: your thresholds (Settings). */
export function projectFlags(p: Project, tasks: Task[], ctx: { today: string; zone: string; rollover: string; selfId: Ref | null; health?: ProjectHealth | null }): ProjectFlag[] {
  if (p.deletedAt || p.archivedAt || p.status === 'done' || p.status === 'on_hold' || p.status === 'archived') return [];
  const h = healthOf(p, ctx.health);
  const on = (r: AttentionRule) => !h.off.includes(r);
  const mine = tasksOf(p, tasks);
  const open = mine.filter(isOpen);
  const flags: ProjectFlag[] = [];
  if (on('overdue') && p.deadlineDate && p.deadlineDate < ctx.today) flags.push({ rule: 'overdue', date: p.deadlineDate });
  const lateMs = open.filter((t) => t.kind === 'milestone' && t.deadlineDate && t.deadlineDate < ctx.today)
    .sort((a, b) => a.deadlineDate!.localeCompare(b.deadlineDate!));
  if (on('milestone') && lateMs.length) flags.push({ rule: 'milestone', title: lateMs[0]!.title, date: lateMs[0]!.deadlineDate! });
  const prog = progressOf(mine);
  if (on('at_risk') && p.deadlineDate && p.deadlineDate >= ctx.today && daysBetween(ctx.today, p.deadlineDate) <= h.riskDays && prog.total > 0 && (prog.total - prog.done) / prog.total > h.riskShare) {
    flags.push({ rule: 'at_risk', date: p.deadlineDate, days: daysBetween(ctx.today, p.deadlineDate), open: prog.total - prog.done, total: prog.total });
  }
  // days since anything happened, counted by your day (something at 1 AM belongs to the day you were finishing)
  const idle = daysBetween(logicalDate(new Date(lastActivity(p, tasks)), ctx.zone, ctx.rollover), ctx.today);
  if (on('stalled') && idle >= h.stallDays) flags.push({ rule: 'stalled', days: idle });
  if (on('no_next') && !nextActions(p, tasks, ctx.today, ctx.selfId, 1).length) flags.push({ rule: 'no_next', open: open.filter((t) => t.kind !== 'milestone').length });
  return flags;
}

/** An area's review: due when its cadence has passed since the last one (at once if it's never been reviewed). */
export function areaReviewDue(a: Area, today: string, zone: string, rollover: string): { due: boolean; nextOn: string | null } {
  if (!a.reviewEveryDays || a.deletedAt || a.archivedAt) return { due: false, nextOn: null };
  if (!a.lastReviewedAt) return { due: true, nextOn: today };
  const last = logicalDate(new Date(a.lastReviewedAt), zone, rollover);
  const nextOn = addDays(last, a.reviewEveryDays);
  return { due: nextOn <= today, nextOn };
}
