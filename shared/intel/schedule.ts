// Scheduling help from the calendar and capacity you already have
// (shared/calendar/capacity.ts): open time for a task, splitting a long one
// into sessions, moving optional work off an overloaded day, time to prepare
// for an appointment, what to do first because others wait for it, and too
// little time before a deadline, a task's or a project's (R35).
//
// The rules every proposal keeps (a property test checks them over generated weeks):
//   · a length comes only from an estimate (what's left of it): never guessed;
//   · a slot lies inside your open time that day (your hours, less protected
//     time, busy events with their buffers, and time blocks), from now on, and
//     within that day's free time (what's left after other planned estimates);
//   · it starts no earlier than the task is available and ends by its deadline;
//   · a task waiting on another open task is placed only after that one's own
//     planned time, and not at all when that one isn't planned;
//   · proposals made together never overlap or overfill a day;
//   · moving work off a day: only optional work, never past its deadline or a
//     date something waiting on it needs, only to a day with room.
// Nothing here is applied: each comes back as a proposal you approve.

import { addDays, daysBetween, minutesOf } from '../time/civil';
import { civilOf, resolve } from '../time/zone';
import { spanOn, type Span } from '../calendar/capacity';
import type { CalEvent, TimeBlock } from '../calendar/model';
import type { Project, Task } from '../tasks/model';
import { isLive } from '../tasks/state';
import { eventWhen, flexOf, prepEvent, type Flex } from './focus';
import { clockWord, dayWord, list, mins, plural, quoted, wall } from './words';
import { remainingMin, reservedMin, type World } from './world';

export const SESSION_MAX_MIN = 90;
export const SESSION_MIN_MIN = 30;
export const HORIZON_DAYS = 14;

export interface Slot {
  date: string;
  /** minutes of that day */
  start: number;
  end: number;
  startAt: string;
  endAt: string;
}
export interface SlotProposal extends Slot { task: Task; minutes: number; why: string }

/** Time already promised to proposals in this pass, per day, so several never overlap or overfill a day. */
export class Taken {
  private spans = new Map<string, Span[]>();
  private used = new Map<string, number>();
  take(date: string, s: Span) { this.spans.set(date, [...(this.spans.get(date) ?? []), s]); this.used.set(date, (this.used.get(date) ?? 0) + (s[1] - s[0])); }
  spansOn(date: string): Span[] { return this.spans.get(date) ?? []; }
  usedOn(date: string): number { return this.used.get(date) ?? 0; }
  /** minutes taken off a day by moves (a task moved away frees its estimate; moved in, uses it) */
  shift(date: string, minutes: number) { this.used.set(date, (this.used.get(date) ?? 0) + minutes); }
}

const subtract = (spans: Span[], minus: Span[]): Span[] => {
  let rest = spans.map((s) => [s[0], s[1]] as Span);
  for (const [c, d] of minus) rest = rest.flatMap(([a, b]): Span[] => (d <= a || c >= b ? [[a, b]] : [...(a < c ? [[a, c] as Span] : []), ...(d < b ? [[d, b] as Span] : [])]));
  return rest;
};

/** The earliest moment a task may be worked on, and why later than now; null when it can't be placed (waiting on something unplanned). */
export function earliestStart(w: World, t: Task): { at: Date; after: string | null } | null {
  let at = w.day.now;
  let after: string | null = null;
  const d = w.derived(t);
  if (d.availableAt && d.availableAt > at) { at = d.availableAt; after = `available ${dayWord(civilOf(at, w.day.tz).date, w.day.today)}`; }
  for (const b of w.blockers(t)) {
    const end = plannedEnd(w, b);
    if (!end) return null;
    if (end > at) { at = end; after = `after ${quoted(b.title, 32)}`; }
  }
  return { at, after };
}

/** When a task's own planned time ends: its last time block, its scheduled time plus its estimate, or the end of its planned day. */
function plannedEnd(w: World, t: Task): Date | null {
  const blocks = w.blocksOf(t).filter((b) => !b.doneAt).map((b) => Date.parse(b.endAt));
  if (blocks.length) return new Date(Math.max(...blocks));
  const d = w.derived(t);
  if (d.scheduledAt) return new Date(d.scheduledAt.getTime() + (t.estimateMin ?? t.durationMin ?? 0) * 60_000);
  if (t.scheduledDate) return resolve(addDays(t.scheduledDate, 1), '00:00', w.day.tz);
  return null;
}

/** How much more of a day proposals may use: its free time (after other planned estimates), plus this task's own estimate if it's planned that day. */
function roomOn(w: World, t: Task, date: string, taken: Taken): number {
  const cap = w.capacity(date);
  const own = cap.estimatedMin > 0 && (t.scheduledDate === date || (!t.scheduledDate && t.deadlineDate === date)) ? Math.min(cap.estimatedMin, remainingMin(w, t) ?? 0) : 0;
  return cap.freeMin + own - taken.usedOn(date);
}

/** Open spans of a day still free for a proposal (less what's taken), clipped to [from, to) minutes. */
function openOn(w: World, date: string, from: number, to: number, taken: Taken): Span[] {
  return subtract(w.capacity(date).openSpans, taken.spansOn(date))
    .map(([a, b]): Span => [Math.max(a, from), Math.min(b, to)])
    .filter(([a, b]) => b > a);
}

/** The latest moment a task's time may end: its deadline, or the horizon. */
function latestEnd(w: World, t: Task, horizon = HORIZON_DAYS): Date {
  const d = w.derived(t);
  const far = resolve(addDays(w.day.today, horizon + 1), '00:00', w.day.tz);
  return d.deadlineAt && d.deadlineAt < far ? d.deadlineAt : far;
}

/** Day by day from `from` to `to` (instants), the minutes of each day inside the range. */
function daysBetweenInstants(w: World, from: Date, to: Date): { date: string; lo: number; hi: number }[] {
  const a = civilOf(from, w.day.tz), b = civilOf(to, w.day.tz);
  const out: { date: string; lo: number; hi: number }[] = [];
  for (let date = a.date; date <= b.date; date = addDays(date, 1)) {
    out.push({ date, lo: date === a.date ? Math.ceil(minutesOf(a.time) / 15) * 15 : 0, hi: date === b.date ? minutesOf(b.time) : 1440 });
    if (out.length > 400) break;
  }
  return out;
}

function slot(w: World, date: string, start: number, end: number): Slot {
  const at = (m: number) => (m >= 1440 ? resolve(addDays(date, 1), '00:00', w.day.tz) : resolve(date, wall(m), w.day.tz)).toISOString();
  return { date, start, end, startAt: at(start), endAt: at(end) };
}

export type NoSlots = { reason: 'no_estimate' | 'already_planned' | 'waiting' | 'no_room'; text: string };

/**
 * Open time for a task: up to `max` options on different days, the earliest first, each long enough for what's left of
 * its estimate (less time already blocked for it), before its deadline. `taken` is shared when several are placed together.
 */
export function slotsFor(w: World, t: Task, o: { max?: number; taken?: Taken; horizon?: number; before?: Date } = {}): SlotProposal[] | NoSlots {
  const left = remainingMin(w, t);
  if (left == null) return { reason: 'no_estimate', text: 'It has no estimate, so there’s no length to look for. Add one to find time.' };
  const need = Math.ceil((left - reservedMin(w, t)) / 15) * 15;
  if (need <= 0) return { reason: 'already_planned', text: 'Its estimate is already covered by time blocks.' };
  const from = earliestStart(w, t);
  if (!from) return { reason: 'waiting', text: `It waits for ${list(w.blockers(t).map((b) => quoted(b.title, 32)))}, which ${w.blockers(t).length === 1 ? 'isn’t' : 'aren’t'} planned yet.` };
  const latest = latestEnd(w, t, o.horizon);
  const until = o.before && o.before < latest ? o.before : latest;
  const taken = o.taken ?? new Taken();
  const out: SlotProposal[] = [];
  for (const { date, lo, hi } of daysBetweenInstants(w, from.at, until)) {
    if (out.length >= (o.max ?? 3)) break;
    if (roomOn(w, t, date, taken) < need) continue;
    const span = openOn(w, date, lo, hi, taken).find(([a, b]) => b - a >= need);
    if (!span) continue;
    const s = slot(w, date, span[0], span[0] + need);
    taken.take(date, [s.start, s.end]);
    const why = [`${mins(need)} open ${dayWord(date, w.day.today)} ${clockWord(s.start)}–${clockWord(s.end)}`];
    if (o.before && o.before < latest) why.push(`before ${clockWord(civilOf(o.before, w.day.tz).time)} ${dayWord(civilOf(o.before, w.day.tz).date, w.day.today)}`);
    else if (t.deadlineDate) why.push(`before its deadline ${dayWord(t.deadlineDate, w.day.today)}`);
    if (from.after) why.push(from.after);
    out.push({ ...s, task: t, minutes: need, why: why.join(', ') });
  }
  if (!out.length) return { reason: 'no_room', text: `There’s no ${mins(need)} stretch open${t.deadlineDate ? ` before its deadline ${dayWord(t.deadlineDate, w.day.today)}` : ` in the next ${HORIZON_DAYS} days`}.` };
  return out;
}

export interface SessionPlan { task: Task; sessions: SlotProposal[]; neededMin: number; placedMin: number; why: string }

/**
 * A long task (more than 90 minutes left of its estimate) as work sessions: equal parts of at most 90 minutes, one a day,
 * from now until its deadline (or two weeks). Says so when they don't all fit.
 */
export function sessionsFor(w: World, t: Task, o: { taken?: Taken } = {}): SessionPlan | NoSlots {
  const left = remainingMin(w, t);
  if (left == null) return { reason: 'no_estimate', text: 'It has no estimate, so it can’t be split into sessions. Add one first.' };
  const need = left - reservedMin(w, t);
  if (need <= SESSION_MAX_MIN) return { reason: 'already_planned', text: need <= 0 ? 'Its estimate is already covered by time blocks.' : `What’s left (${mins(need)}) fits in one session.` };
  const n = Math.ceil(need / SESSION_MAX_MIN);
  const each = Math.max(SESSION_MIN_MIN, Math.ceil(need / n / 15) * 15);
  const from = earliestStart(w, t);
  if (!from) return { reason: 'waiting', text: `It waits for ${list(w.blockers(t).map((b) => quoted(b.title, 32)))}, which isn’t planned yet.` };
  const taken = o.taken ?? new Taken();
  const sessions: SlotProposal[] = [];
  let placed = 0;
  for (const { date, lo, hi } of daysBetweenInstants(w, from.at, latestEnd(w, t))) {
    if (placed >= need) break;
    const len = Math.min(each, Math.ceil((need - placed) / 15) * 15);
    if (roomOn(w, t, date, taken) < len) continue;
    const span = openOn(w, date, lo, hi, taken).find(([a, b]) => b - a >= len);
    if (!span) continue;
    const s = slot(w, date, span[0], span[0] + len);
    taken.take(date, [s.start, s.end]);
    sessions.push({ ...s, task: t, minutes: len, why: `${mins(len)} ${dayWord(date, w.day.today)} ${clockWord(s.start)}–${clockWord(s.end)}` });
    placed += len;
  }
  const short = need - placed;
  const why = short > 0
    ? `${plural(sessions.length, 'session')} fit${sessions.length === 1 ? 's' : ''} before ${t.deadlineDate ? `its deadline ${dayWord(t.deadlineDate, w.day.today)}` : 'the next two weeks are out'}; ${mins(short)} still needs a place.`
    : `${mins(need)} as ${plural(sessions.length, 'session')} of up to ${mins(each)}${t.deadlineDate ? `, all before its deadline ${dayWord(t.deadlineDate, w.day.today)}` : ''}.`;
  return { task: t, sessions, neededMin: need, placedMin: placed, why };
}

const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface MoveProposal { task: Task; from: string; to: string; minutes: number; flex: Flex; why: string }

/**
 * An overloaded day: optional tasks planned for it that could move to a later day with room. Never a must, a commitment,
 * or anything due that day; never past a deadline, never past a date something waiting on it needs; only with an estimate.
 */
export function lighten(w: World, date: string, o: { max?: number; taken?: Taken } = {}): MoveProposal[] {
  const cap = w.capacity(date);
  if (!cap.overloaded) return [];
  const taken = o.taken ?? new Taken();
  const rank = { low: 0, normal: 1, high: 2, urgent: 3 } as const;
  const movable = w.open.filter((t) => t.scheduledDate === date && t.estimateMin && flexOf(w, t) === 'optional' && t.priority !== 'urgent'
    && !w.derived(t).commitment && !w.derived(t).blocked && (!t.deadlineDate || t.deadlineDate > date) && !w.blocksOf(t).some((b) => !b.doneAt))
    .sort((a, b) => rank[a.priority] - rank[b.priority] || (b.estimateMin ?? 0) - (a.estimateMin ?? 0) || (a.rank < b.rank ? -1 : 1));
  const out: MoveProposal[] = [];
  let over = -cap.freeMin - taken.usedOn(date);
  for (const t of movable) {
    if (over <= 0 || out.length >= (o.max ?? 3)) break;
    const need = remainingMin(w, t) ?? 0;
    if (need <= 0) continue;
    // the latest it may move to: its deadline, and the day before anything waiting on it is due or planned
    let limit = t.deadlineDate ?? addDays(date, 7);
    for (const dep of w.dependents(t)) for (const x of [dep.deadlineDate, dep.scheduledDate]) if (x && addDays(x, -1) < limit) limit = addDays(x, -1);
    for (let i = 1; i <= 7; i++) {
      const to = addDays(date, i);
      if (to > limit) break;
      const c = w.capacity(to);
      if (c.freeMin - taken.usedOn(to) >= need && c.openSpans.some(([a, b]) => b - a >= Math.min(need, SESSION_MAX_MIN))) {
        taken.shift(to, need);
        taken.shift(date, -need);
        out.push({ task: t, from: date, to, minutes: need, flex: 'optional', why: `${cap1(dayWord(date, w.day.today))} is over by ${mins(over)}; ${quoted(t.title, 32)} is optional (~${mins(need)}) and ${dayWord(to, w.day.today)} has ${mins(c.freeMin - taken.usedOn(to) + need)} free${t.deadlineDate ? `, before its deadline ${dayWord(t.deadlineDate, w.day.today)}` : ''}.` });
        over -= need;
        break;
      }
    }
  }
  return out;
}

// ── too little time before a deadline (tasks', and projects': R35) ──────────

export interface CapacityRisk {
  /** the deadline */
  due: string;
  /** estimated work due by then (what's left of each estimate) */
  demandMin: number;
  /** your free time from now to the end of that day (your hours less busy time and others' blocks) */
  supplyMin: number;
  shortMin: number;
  /** the tasks due by then, with estimates */
  tasks: Task[];
  /** due by then with no estimate: not counted (never guessed) */
  unestimated: Task[];
  why: string;
}

/** When a task is due for capacity's sake: its own deadline, or its project's when it has none. Waiting and delegated work is someone else's time. */
export function dueFor(w: World, t: Task): string | null {
  const d = w.derived(t);
  if (d.delegated || d.waiting || t.status === 'someday') return null;
  if (t.deadlineDate) return t.deadlineDate < w.day.today ? w.day.today : t.deadlineDate;
  const p = w.project(t.projectId);
  if (p?.deadlineDate && (p.status === 'active' || p.status === 'planning') && !p.archivedAt && !p.deletedAt) return p.deadlineDate < w.day.today ? w.day.today : p.deadlineDate;
  return null;
}

/** Your free time from now to the end of `to`: open hours less busy time, plus time blocked for `forTasks` (it's theirs to use). */
export function supplyUntil(w: World, to: string, forTasks: Set<string>): number {
  let n = 0;
  for (let date = w.nowDate; date <= to; date = addDays(date, 1)) {
    const c = w.capacity(date);
    let mineBlocked = 0;
    for (const b of w.blocks) {
      if (b.deletedAt || !forTasks.has(w.key(b.taskId))) continue;
      const s = spanOn(date, b.startAt, b.endAt, w.day.tz);
      if (s) mineBlocked += Math.max(0, s[1] - Math.max(s[0], date === w.nowDate ? w.nowMin : 0));
    }
    n += Math.max(0, c.availableMin - c.blockedMin + mineBlocked);
    if (daysBetween(w.nowDate, date) > 120) break;
  }
  return n;
}

/**
 * Deadlines in the next `horizon` days that the estimated work due by them won't fit before: cumulative, so three things
 * due Friday and one due Monday are counted together for Monday. Each says what it counted and what it couldn't.
 */
export function deadlineRisks(w: World, horizon = HORIZON_DAYS): CapacityRisk[] {
  const last = addDays(w.day.today, horizon);
  const due = new Map<string, Task[]>();
  for (const t of w.open) { const d = dueFor(w, t); if (d && d <= last) due.set(d, [...(due.get(d) ?? []), t]); }
  const out: CapacityRisk[] = [];
  let worst = 0;
  const upTo: Task[] = [];
  for (const date of [...due.keys()].sort()) {
    upTo.push(...due.get(date)!);
    const r = riskAt(w, date, upTo);
    // report a date when it's short, and later ones only when they're shorter still (not the same shortfall again)
    if (r.shortMin > 0 && r.shortMin >= worst + 30) { out.push(r); worst = r.shortMin; }
  }
  return out;
}

function riskAt(w: World, date: string, tasks: Task[]): CapacityRisk {
  const est = tasks.filter((t) => t.estimateMin), unestimated = tasks.filter((t) => !t.estimateMin);
  const demandMin = est.reduce((n, t) => n + (remainingMin(w, t) ?? 0), 0);
  const supplyMin = supplyUntil(w, date, new Set(tasks.map((t) => w.key(t.id))));
  const shortMin = Math.max(0, demandMin - supplyMin);
  const why = `${plural(est.length, 'task')} due by ${dayWord(date, w.day.today)} need about ${mins(demandMin)} (from their estimates); you have ${mins(supplyMin)} free in your hours until then`
    + `${shortMin ? `, ${mins(shortMin)} short` : ''}.${unestimated.length ? ` ${plural(unestimated.length, 'more has', 'more have')} no estimate and ${unestimated.length === 1 ? 'isn’t' : 'aren’t'} counted.` : ''}`;
  return { due: date, demandMin, supplyMin, shortMin, tasks: est, unestimated, why };
}

export interface ProjectRisk extends CapacityRisk { project: Project; projectMin: number; otherMin: number; projectUnestimated: number }

/**
 * Projects whose remaining estimated work, with everything else due by their deadline, won't fit in your free time
 * before it (R35). Tasks without their own deadline count at the project's. Projects within 60 days.
 */
export function projectRisks(w: World): ProjectRisk[] {
  const out: ProjectRisk[] = [];
  for (const p of w.projects) {
    if (!p.deadlineDate || p.deletedAt || p.archivedAt || !(p.status === 'active' || p.status === 'planning')) continue;
    if (p.deadlineDate < w.day.today || daysBetween(w.day.today, p.deadlineDate) > 60) continue;
    const mine = w.open.filter((t) => t.projectId != null && w.key(t.projectId) === w.key(p.id) && dueFor(w, t));
    if (!mine.length) continue;
    const all = w.open.filter((t) => { const d = dueFor(w, t); return !!d && d <= p.deadlineDate!; });
    const r = riskAt(w, p.deadlineDate, all);
    if (r.shortMin <= 0) continue;
    const projectMin = mine.reduce((n, t) => n + (remainingMin(w, t) ?? 0), 0);
    if (!projectMin) continue;
    const otherMin = r.demandMin - projectMin;
    const projectUnestimated = mine.filter((t) => !t.estimateMin).length;
    const why = `${p.name} is due ${dayWord(p.deadlineDate, w.day.today)}: its open tasks need about ${mins(projectMin)}${otherMin > 0 ? `, and ${mins(otherMin)} of other work is due by then` : ''}; you have ${mins(r.supplyMin)} free in your hours until then, ${mins(r.shortMin)} short.`
      + `${projectUnestimated ? ` ${plural(projectUnestimated, 'of its tasks has', 'of its tasks have')} no estimate and ${projectUnestimated === 1 ? 'isn’t' : 'aren’t'} counted.` : ''}`;
    out.push({ ...r, project: p, projectMin, otherMin, projectUnestimated, why });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}

// ── preparing for appointments; doing first what unblocks others ───────────

export interface PrepGap { event: CalEvent; at: Date; tasks: Task[]; slots: SlotProposal[]; why: string }

/** Appointments in the next `hours` with preparation still open, and time before each for the prep that has an estimate. */
export function prepGaps(w: World, hours = 48, taken = new Taken()): PrepGap[] {
  const now = w.day.now.getTime();
  const byEvent = new Map<string, { event: CalEvent; at: Date; tasks: Task[] }>();
  for (const t of w.open) {
    const p = prepEvent(w, t);
    if (!p || p.at.getTime() - now > hours * 3_600_000) continue;
    const k = w.key(p.event.id);
    const g = byEvent.get(k) ?? { event: p.event, at: p.at, tasks: [] };
    g.tasks.push(t);
    byEvent.set(k, g);
  }
  const out: PrepGap[] = [];
  for (const g of [...byEvent.values()].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const slots: SlotProposal[] = [];
    for (const t of g.tasks) {
      if (w.blocksOf(t).some((b) => !b.doneAt) || (t.scheduledDate && t.scheduledTime)) continue;
      const r = slotsFor(w, t, { max: 1, taken, horizon: 2, before: g.at });
      if (Array.isArray(r)) slots.push(...r);
    }
    const unplanned = g.tasks.filter((t) => !(t.scheduledDate && t.scheduledTime) && !w.blocksOf(t).some((b) => !b.doneAt));
    out.push({ ...g, slots, why: `${eventWhen(w, g.event)}: ${plural(g.tasks.length, 'preparation task')} still open (${list(g.tasks.slice(0, 3).map((t) => quoted(t.title, 32)))})${unplanned.length ? `, ${unplanned.length === g.tasks.length ? 'none' : `${g.tasks.length - unplanned.length}`} with time set aside` : ''}.` });
  }
  return out;
}

export interface Unblocker { task: Task; waiting: Task[]; soonest: string | null; why: string }

/** Open tasks others wait for: those holding up two or more, or one due within a week. The soonest-needed first. */
export function unblockers(w: World): Unblocker[] {
  const out: Unblocker[] = [];
  for (const t of w.open) {
    if (!isLive(t)) continue;
    const waiting = w.dependents(t);
    if (!waiting.length) continue;
    const soonest = waiting.flatMap((x) => [x.deadlineDate, x.scheduledDate]).filter((x): x is string => !!x).sort()[0] ?? null;
    if (waiting.length < 2 && !(soonest && soonest <= addDays(w.day.today, 7))) continue;
    out.push({ task: t, waiting, soonest, why: `${list(waiting.slice(0, 3).map((x) => quoted(x.title, 32)))}${waiting.length > 3 ? ` and ${waiting.length - 3} more` : ''} ${waiting.length === 1 ? 'waits' : 'wait'} for it${soonest ? `; the first is needed ${dayWord(soonest, w.day.today)}` : ''}.` });
  }
  return out.sort((a, b) => (a.soonest ?? '9999').localeCompare(b.soonest ?? '9999') || b.waiting.length - a.waiting.length);
}

/** Blocks for a set of slots, as the op the proposal will carry (keys added by whoever applies it). */
export const blockFields = (s: Slot) => ({ startAt: s.startAt, endAt: s.endAt });
export type { TimeBlock };
