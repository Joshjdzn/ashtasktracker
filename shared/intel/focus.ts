// What deserves your attention next, and why: Today's "Next up" and the
// Overview (docs/product.md §5, Your day). It is an ordering by plain rules, never a
// hidden score, and it never changes anything.
//
// Every candidate falls into the first tier whose rule it meets:
//   1 Can't wait   overdue; a deadline closer than 3 h (or twice what's left of
//                  its estimate); planned to start within 30 min; preparation
//                  for an appointment in the next 3 h
//   2 Due today    due today; a promise or request due by tomorrow; preparation
//                  for an appointment in the next day; a follow-up that's due;
//                  a routine whose window closes within the hour
//   3 Must do      planned for today and a must (yours, or urgent, or a
//                  commitment); unblocks something due within a week; a
//                  milestone due within 3 days
//   4 Could do     the rest of what's planned for today
// Within a tier: your priority (urgent, high, normal, low), then must before
// optional, then the earliest deadline, then the earliest planned time, then
// how many tasks wait for it, then your own order. So nothing you marked urgent,
// must, or due today is ever put below something that isn't, all else equal.
//
// Waiting and delegated tasks only come up when their follow-up is due; tasks
// not yet available, someday, or waiting for another open task never do (what
// they wait for comes up instead).

import { addDays, daysBetween } from '../time/civil';
import { civilOf, resolve } from '../time/zone';
import { findSlot } from '../calendar/capacity';
import type { CalEvent } from '../calendar/model';
import type { Task } from '../tasks/model';
import { isLive } from '../tasks/state';
import { clockWord, dayWord, mins, plural } from './words';
import { personFor, remainingMin, type World } from './world';

export type Tier = 1 | 2 | 3 | 4;
export const TIER_LABEL: Record<Tier, string> = { 1: 'Can’t wait', 2: 'Due today', 3: 'Must do', 4: 'Could do' };

/** How a task's timing binds you: a hard deadline, a planned day you can move, or optional. */
export type Flex = 'hard' | 'flexible' | 'optional';
export const FLEX_LABEL: Record<Flex, string> = { hard: 'Hard deadline', flexible: 'Flexible', optional: 'Optional' };

export type ReasonKind = 'overdue' | 'deadline' | 'scheduled' | 'carried' | 'commitment' | 'prep' | 'followup' | 'unblocks' | 'milestone' | 'priority' | 'must' | 'window' | 'fit';
export interface Reason { kind: ReasonKind; text: string }

export type Fit =
  | { kind: 'fits'; start: number; end: number }
  | { kind: 'short'; needMin: number; openMin: number }
  | { kind: 'unknown' };

export interface Recommendation {
  task: Task;
  tier: Tier;
  flex: Flex;
  reasons: Reason[];
  /** against what's left of today (only with an estimate: a length is never guessed) */
  fit: Fit;
  /** the appointment it prepares for, when that's why */
  event?: CalEvent;
}

/** The rules, in words, for "How this is ordered". */
export const ORDER_RULES: string[] = [
  'Can’t wait: overdue, a deadline within a few hours, starting within 30 minutes, or preparing for an appointment in the next 3 hours.',
  'Due today: due today, a promise or request due by tomorrow, preparing for an appointment in the next day, a follow-up that’s due, or a routine whose window is closing.',
  'Must do: planned for today and marked must (or urgent, or something you promised); it unblocks work due this week; or a milestone in the next 3 days.',
  'Could do: everything else planned for today.',
  'Within each group: your priority first, then must before optional, then the earliest deadline, the earliest planned time, how many tasks wait for it, and your own order.',
  'Lengths come only from your estimates. Nothing here changes a task: it only orders what you already have.',
];

const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 } as const;
const HOUR = 3_600_000;

export function flexOf(w: World, t: Task): Flex {
  const d = w.derived(t);
  if (t.deadlineDate || (d.commitment && t.expectedBy)) return 'hard';
  return d.necessity === 'must' ? 'flexible' : 'optional';
}

/** The appointment a task prepares for (its next one still ahead), if any. */
export function prepEvent(w: World, t: Task): { event: CalEvent; at: Date } | null {
  let best: { event: CalEvent; at: Date } | null = null;
  for (const l of w.linksOf(t)) {
    if (l.relation !== 'prep') continue;
    const e = w.event(l.eventId);
    if (!e || e.deletedAt || e.status === 'cancelled') continue;
    const at = eventStart(e, w.day.tz);
    if (!at || at.getTime() < w.day.now.getTime()) continue;
    if (!best || at < best.at) best = { event: e, at };
  }
  return best;
}

export function eventStart(e: Pick<CalEvent, 'startAt' | 'startDate' | 'allDay'>, tz: string): Date | null {
  if (e.startAt) return new Date(e.startAt);
  if (e.startDate) return resolve(e.startDate, '00:00', tz); // all-day: the start of its day where you are
  return null;
}

/** "Dentist, tomorrow 2 PM" */
export function eventWhen(w: World, e: CalEvent): string {
  if (e.allDay || !e.startAt) return `${e.title}, ${dayWord(e.startDate ?? w.day.today, w.day.today)}`;
  const c = civilOf(new Date(e.startAt), w.day.tz);
  return `${e.title}, ${dayWord(c.date, w.day.today)} ${clockWord(c.time)}`;
}

function deadlineText(w: World, t: Task): string {
  const date = t.deadlineDate!;
  if (t.deadlineTime) return date === w.day.today ? `Due by ${clockWord(t.deadlineTime)}` : `Due ${dayWord(date, w.day.today)} ${clockWord(t.deadlineTime)}`;
  return `Due ${dayWord(date, w.day.today)}`;
}

function ageText(ms: number): string {
  const h = ms / HOUR;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} min`;
  if (h < 24) return `${Math.round(h)} h`;
  return plural(Math.round(h / 24), 'day');
}

/** Everything about one task: its tier (or null: not for now) and the reasons. */
export function assess(w: World, t: Task): Recommendation | null {
  if (!isLive(t) || t.status === 'someday') return null;
  const d = w.derived(t);
  const now = w.day.now.getTime();
  const today = w.day.today;
  if (d.notYetAvailable) return null;
  if (t.kind === 'occurrence') return assessOccurrence(w, t);
  if (d.blocked) return null;
  if (t.status === 'inbox' && !t.scheduledDate && !t.deadlineDate) return null;
  const reasons: Reason[] = [];
  const tiers: Tier[] = [];
  const left = remainingMin(w, t);

  // waiting on someone: only when it's time to follow up
  if (d.delegated || d.waiting) {
    if (!t.followUpDate || t.followUpDate > today) return null;
    const who = personFor(w, t, ['waiting_on', 'responsible']);
    reasons.push({ kind: 'followup', text: `Follow up${who ? ` with ${who.name}` : ''}${t.followUpDate < today ? `, due ${dayWord(t.followUpDate, today)}` : ''}` });
    tiers.push(2);
  }

  if (d.overdue && d.deadlineAt) {
    // a deadline with a time: how long ago; a day's deadline: how many days
    reasons.push({ kind: 'overdue', text: `Overdue ${t.deadlineTime ? ageText(now - d.deadlineAt.getTime()) : plural(Math.max(1, daysBetween(t.deadlineDate!, today)), 'day')}` });
    tiers.push(1);
  }
  else if (d.deadlineAt) {
    const until = d.deadlineAt.getTime() - now;
    if (until <= Math.max(3 * HOUR, (left ?? 0) * 120_000)) { reasons.push({ kind: 'deadline', text: `${deadlineText(w, t)} (in ${ageText(until)})` }); tiers.push(1); }
    else if (d.dueToday) { reasons.push({ kind: 'deadline', text: deadlineText(w, t) }); tiers.push(2); }
    else if (t.deadlineDate! <= addDays(today, 7)) reasons.push({ kind: 'deadline', text: deadlineText(w, t) });
  }

  if (d.scheduledAt && d.scheduledToday) {
    reasons.push({ kind: 'scheduled', text: `Planned for ${clockWord(t.scheduledTime!)}` });
    if (d.scheduledAt.getTime() - now <= 30 * 60_000) tiers.push(1);
  } else if (d.carriedOver) {
    reasons.push({ kind: 'carried', text: `Carried over from ${dayWord(t.scheduledDate!, today)}${t.timesPostponed >= 3 ? `, moved ${t.timesPostponed} times` : ''}` });
  } else if (t.scheduledDate === today) reasons.push({ kind: 'scheduled', text: 'Planned for today' });

  if (d.commitment) {
    const promised = personFor(w, t, ['promised_to']);
    const asked = personFor(w, t, ['requester']);
    reasons.push({ kind: 'commitment', text: promised ? `You promised ${promised.name}` : asked ? `${asked.name} asked` : 'Someone’s counting on it' });
    const due = t.deadlineDate ?? t.expectedBy;
    if (due && due <= addDays(today, 1)) tiers.push(2);
  }

  const prep = prepEvent(w, t);
  if (prep) {
    const until = prep.at.getTime() - now;
    const allDayToday = prep.event.allDay && (prep.event.startDate ?? '') <= addDays(today, 1);
    if (until <= 3 * HOUR && !prep.event.allDay) { reasons.push({ kind: 'prep', text: `Preparation for ${eventWhen(w, prep.event)}` }); tiers.push(1); }
    else if (until <= 24 * HOUR || allDayToday) { reasons.push({ kind: 'prep', text: `Preparation for ${eventWhen(w, prep.event)}` }); tiers.push(2); }
  }

  const waitingOnThis = w.dependents(t);
  if (waitingOnThis.length) {
    const soon = waitingOnThis.map((x) => x.deadlineDate).filter((x): x is string => !!x).sort()[0];
    reasons.push({ kind: 'unblocks', text: `${plural(waitingOnThis.length, 'task')} ${waitingOnThis.length === 1 ? 'waits' : 'wait'} for this${soon ? `, one due ${dayWord(soon, today)}` : ''}` });
    if (soon && soon <= addDays(today, 7)) tiers.push(3);
  }

  if (t.kind === 'milestone' && t.deadlineDate && t.deadlineDate >= today && t.deadlineDate <= addDays(today, 3)) {
    const p = w.project(t.projectId);
    reasons.push({ kind: 'milestone', text: `Milestone${p ? ` of ${p.name}` : ''}` });
    tiers.push(3);
  }

  if (t.priority === 'urgent') reasons.push({ kind: 'priority', text: 'You marked it urgent' });
  else if (t.priority === 'high') reasons.push({ kind: 'priority', text: 'High priority' });
  if (t.necessity === 'must') reasons.push({ kind: 'must', text: 'You marked it must' });

  if (d.inToday && !d.delegated && !d.waiting) tiers.push(d.necessity === 'must' ? 3 : 4);
  if (!tiers.length) return null;

  const fit = fitToday(w, t, left);
  if (fit.kind === 'fits') reasons.push({ kind: 'fit', text: `~${mins(left!)}; open ${clockWord(fit.start)}–${clockWord(fit.end)}` });
  else if (fit.kind === 'short') reasons.push({ kind: 'fit', text: `Needs ~${mins(fit.needMin)}; ${fit.openMin ? `${mins(fit.openMin)} open` : 'no open time'} left today` });

  return { task: t, tier: Math.min(...tiers) as Tier, flex: flexOf(w, t), reasons, fit, ...(prep ? { event: prep.event } : {}) };
}

/** A routine's occurrence comes up only as its window closes. */
function assessOccurrence(w: World, t: Task): Recommendation | null {
  if (!t.windowEnd || t.scheduledDate !== w.day.today) return null;
  const now = w.day.now.getTime();
  const end = Date.parse(t.windowEnd), start = t.windowStart ? Date.parse(t.windowStart) : now;
  if (start > now || end <= now || end - now > HOUR) return null;
  const c = civilOf(new Date(end), w.day.tz);
  const r = w.routine(t.routineId);
  return {
    task: t, tier: 2, flex: r?.necessity === 'must' ? 'flexible' : 'optional', fit: { kind: 'unknown' },
    reasons: [{ kind: 'window', text: `Window closes ${clockWord(c.time)}` }],
  };
}

/** Does what's left of its estimate fit in today's open time? Unknown without an estimate. */
export function fitToday(w: World, t: Task, left = remainingMin(w, t)): Fit {
  if (left == null || left <= 0) return { kind: 'unknown' };
  const cap = w.capacity(w.nowDate);
  const slot = findSlot(cap, left, w.nowMin);
  if (slot) return { kind: 'fits', start: slot[0], end: slot[1] };
  const open = cap.openSpans.reduce((n, [a, b]) => n + Math.max(0, b - Math.max(a, w.nowMin)), 0);
  return { kind: 'short', needMin: left, openMin: open };
}

/** Compare two recommendations: tier, then the in-tier order in ORDER_RULES. */
export function compare(w: World, a: Recommendation, b: Recommendation): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  const pa = PRIORITY_RANK[a.task.priority], pb = PRIORITY_RANK[b.task.priority];
  if (pa !== pb) return pa - pb;
  const ma = w.derived(a.task).necessity === 'must' ? 0 : 1, mb = w.derived(b.task).necessity === 'must' ? 0 : 1;
  if (ma !== mb) return ma - mb;
  const time = (x: Date | null) => x?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const da = time(w.derived(a.task).deadlineAt), db = time(w.derived(b.task).deadlineAt);
  if (da !== db) return da - db;
  const sa = time(w.derived(a.task).scheduledAt), sb = time(w.derived(b.task).scheduledAt);
  if (sa !== sb) return sa - sb;
  const na = w.dependents(a.task).length, nb = w.dependents(b.task).length;
  if (na !== nb) return nb - na;
  if (a.task.rank !== b.task.rank) return a.task.rank < b.task.rank ? -1 : 1;
  return w.key(a.task.id) < w.key(b.task.id) ? -1 : 1;
}

/** Everything that deserves attention now, in order. `max` keeps the top few (Today shows three). */
export function recommend(w: World, max = Infinity): Recommendation[] {
  const occurrences = w.tasks.filter((t) => t.kind === 'occurrence' && isLive(t) && t.scheduledDate === w.day.today);
  const out: Recommendation[] = [];
  for (const t of [...w.open, ...occurrences]) {
    const r = assess(w, t);
    if (r) out.push(r);
  }
  out.sort((a, b) => compare(w, a, b));
  return out.slice(0, max);
}

/** The reasons as one line: "Due today · You promised Sam · ~45 min; open 2–2:45 PM" */
export const whyLine = (r: Pick<Recommendation, 'reasons'>, max = 3) => r.reasons.slice(0, max).map((x) => x.text).join(' · ');
