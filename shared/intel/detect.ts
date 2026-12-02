// Proactive suggestions: useful things to do, found in your own records by
// plain rules (docs/product.md §15.1). Each one says what it noticed and why,
// and offers an action you approve (made through the usual operations, so it's
// one Undo), or Dismiss, Snooze, and a word on whether it helped.
//
// Each suggestion has a stable key (its kind and what it's about: "duplicate|
// task:12|task:40") and a fingerprint of the facts behind it (the due date,
// the titles, how far over a day is, in coarse steps). A dismissed suggestion
// stays dismissed until its fingerprint changes, that is, until its facts
// change materially; a snoozed one comes back on its day. Nothing here runs
// an action by itself.

import { logicalDate } from '../time/logicalday';
import { addDays, daysBetween } from '../time/civil';
import { civilOf } from '../time/zone';
import type { Op, ApplyableOp, SuggestionRef } from '../ops';
import type { Task } from '../tasks/model';
import { areaReviewDue, lastActivity, nextActions, projectFlags } from '../tasks/projects';
import { waitSignals } from '../tasks/commitments';
import { trigramSimilarity, trigrams } from '../search/fuzzy';
import type { SuggestionKind, SuggestionState } from './kinds';
import { eventWhen } from './focus';
import { deadlineRisks, lighten, prepGaps, projectRisks, sessionsFor, Taken, unblockers } from './schedule';
import { clockWord, dayWord, list, mins, plural, quoted } from './words';
import { personFor, type World } from './world';

export interface SuggestedAction {
  label: string;
  /** what accepting does, in operations you approve (one Undo) */
  ops: ApplyableOp[];
}

export interface Suggestion extends SuggestionRef {
  key: string;
  title: string;
  why: string;
  /** may be mentioned in the one suggestions notice a day */
  urgent: boolean;
  /** where to look at it */
  link: string;
  actions: SuggestedAction[];
  /** for ordering: the date it's about (earliest first) */
  date: string;
}

export const KIND_LABEL: Record<SuggestionKind, string> = {
  commitment_overdue: 'Overdue promise', no_response: 'No reply yet', schedule_follow_up: 'Follow-up', project_stalled: 'Stalled project',
  deadline_capacity: 'Not enough time', project_capacity: 'Project at risk', prep_unfinished: 'Preparation', routine_missed: 'Routine',
  area_neglected: 'Neglected area', duplicate: 'Possible duplicate', bottleneck: 'Holding others up', overloaded_day: 'Overloaded day', large_task: 'Large task',
};

/** The order kinds are listed in (most pressing first), after urgency. */
const KIND_ORDER: SuggestionKind[] = ['commitment_overdue', 'prep_unfinished', 'deadline_capacity', 'project_capacity', 'overloaded_day', 'bottleneck', 'no_response',
  'schedule_follow_up', 'large_task', 'duplicate', 'project_stalled', 'routine_missed', 'area_neglected'];

/** A task this long (3 h or more) with a deadline in the next ten days is worth splitting into sessions. */
export const LARGE_TASK_MIN = 180;

export const suggestionKey = (kind: SuggestionKind, subjects: string[]) => `${kind}|${subjects.join('|')}`;

/** Coarse steps for an amount of time short or over, so a few minutes' change isn't "new". */
export const band = (min: number) => (min < 60 ? 'under 1h' : min < 180 ? '1-3h' : min < 480 ? '3-8h' : '8h+');

/** An op without its id (each gets a fresh one). */
export type NewApplyable = ApplyableOp extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;
const op = (w: World, o: NewApplyable): ApplyableOp => ({ ...o, id: w.newKey() });
type TaskChanges = Extract<ApplyableOp, { type: 'task.update' }>['changes'];
/** An edit to a task, carrying the values it had (so a change made meanwhile elsewhere comes back as a conflict, not overwritten). */
export const update = (w: World, t: Task, changes: TaskChanges): ApplyableOp =>
  op(w, { type: 'task.update', ref: t.id, changes, base: Object.fromEntries(Object.keys(changes).map((k) => [k, (t as unknown as Record<string, unknown>)[k]])) });
const taskLink = (w: World, t: Task) => `/tasks?task=${encodeURIComponent(w.key(t.id))}`;

/** Every suggestion the rules make now (before your dismissals and snoozes are applied: see visible()). */
export function detect(w: World): Suggestion[] {
  const out: Suggestion[] = [];
  const add = (s: Omit<Suggestion, 'key'>) => out.push({ ...s, key: suggestionKey(s.kind, s.subjects) });
  const today = w.day.today;
  const taken = new Taken();

  // ── commitments ──
  for (const t of w.open) {
    const d = w.derived(t);
    // a promise or request you owe, past its date
    if (d.commitment && t.deadlineDate && t.deadlineDate < today) {
      const promised = personFor(w, t, ['promised_to']), asked = personFor(w, t, ['requester']);
      const who = promised ?? asked;
      add({
        kind: 'commitment_overdue', subjects: [`task:${w.key(t.id)}`], fingerprint: `due=${t.deadlineDate}`, date: t.deadlineDate, urgent: true, link: taskLink(w, t),
        title: `${promised ? `Your promise to ${promised.name}` : asked ? `${asked.name}’s request` : 'A promise'} is overdue: ${quoted(t.title)}`,
        why: `It was due ${dayWord(t.deadlineDate, today)} (${plural(daysBetween(t.deadlineDate, today), 'day')} ago). Finish it, or tell ${who?.name ?? 'them'} where it stands and set a new date.`,
        actions: [
          { label: 'New date: tomorrow', ops: [update(w, t, { deadlineDate: addDays(today, 1) })] },
          { label: 'Mark done', ops: [update(w, t, { status: 'done' })] },
        ],
      });
    }
    // waiting on someone
    if (d.waiting || d.delegated) {
      const s = waitSignals(t, today, w.day.tz, w.day.rollover);
      const who = personFor(w, t, ['waiting_on', 'responsible']);
      const since = logicalDate(new Date(t.waitingSince ?? t.createdAt), w.day.tz, w.day.rollover);
      if (!t.followUpDate && (s.overdue || s.long)) {
        const followed = { taskRef: t.id, personRef: who?.id ?? null, noteKey: w.newKey(), next: addDays(today, 3) };
        add({
          kind: 'no_response', subjects: [`task:${w.key(t.id)}`], fingerprint: `since=${since}|expected=${t.expectedBy ?? ''}`, date: t.expectedBy ?? since, urgent: false, link: taskLink(w, t),
          title: `${who ? `${who.name} hasn’t` : 'No one has'} come back on ${quoted(t.title)}`,
          why: `You’ve been waiting ${plural(s.days, 'day')} (since ${dayWord(since, today)})${t.expectedBy ? `; it was expected ${dayWord(t.expectedBy, today)}` : ''}. A follow-up keeps it moving.`,
          actions: [
            { label: 'I followed up (again in 3 days)', ops: [op(w, { type: 'task.followedUp', ...followed })] },
            { label: 'Remind me Friday', ops: [update(w, t, { followUpDate: nextWeekday(today, 5) })] },
          ],
        });
      } else if (!t.followUpDate && !t.expectedBy && s.days >= 3) {
        add({
          kind: 'schedule_follow_up', subjects: [`task:${w.key(t.id)}`], fingerprint: `since=${since}`, date: since, urgent: false, link: taskLink(w, t),
          title: `Set a follow-up for ${quoted(t.title)}`,
          why: `You’ve been waiting on ${who?.name ?? 'someone'} for ${plural(s.days, 'day')} with no date to check in.`,
          actions: [
            { label: `Follow up ${dayWord(addDays(today, 2), today)}`, ops: [update(w, t, { followUpDate: addDays(today, 2) })] },
            { label: 'Follow up next week', ops: [update(w, t, { followUpDate: addDays(today, 7) })] },
          ],
        });
      }
    }
  }

  // ── projects ──
  for (const p of w.projects) {
    const flags = projectFlags(p, w.tasks, { today, zone: w.day.tz, rollover: w.day.rollover, selfId: w.day.selfId, health: w.health });
    const stalled = flags.find((f) => f.rule === 'stalled');
    if (stalled) {
      const last = logicalDate(new Date(lastActivity(p, w.tasks)), w.day.tz, w.day.rollover);
      const next = nextActions(p, w.tasks, today, w.day.selfId, 1)[0];
      add({
        kind: 'project_stalled', subjects: [`project:${w.key(p.id)}`], fingerprint: `last=${last}`, date: last, urgent: false, link: `/projects/${encodeURIComponent(w.key(p.id))}`,
        title: `${p.name} has been quiet for ${plural(stalled.days ?? 0, 'day')}`,
        why: `Nothing was done or changed on it since ${dayWord(last, today)}. ${next ? `Its next step is ${quoted(next.title)}.` : 'It has no next step yet.'}`,
        actions: [
          ...(next ? [{ label: `Plan ${quoted(next.title, 28)} for tomorrow`, ops: [update(w, next, { scheduledDate: addDays(today, 1), ...(next.status === 'inbox' ? { status: 'open' as const } : {}) })] }] : []),
          { label: 'Put it on hold', ops: [op(w, { type: 'project.update', ref: p.id, changes: { status: 'on_hold' }, base: { status: p.status } })] },
        ],
      });
    }
  }
  for (const r of projectRisks(w)) {
    add({
      kind: 'project_capacity', subjects: [`project:${w.key(r.project.id)}`], fingerprint: `due=${r.due}|short=${band(r.shortMin)}`, date: r.due, urgent: daysBetween(today, r.due) <= 3,
      link: `/projects/${encodeURIComponent(w.key(r.project.id))}`, title: `${r.project.name} may not fit before ${dayWord(r.due, today)}`, why: r.why, actions: [],
    });
  }

  // ── time ──
  for (const r of deadlineRisks(w)) {
    const moves = [] as ReturnType<typeof lighten>;
    for (let d = w.nowDate; d < r.due && moves.length < 3; d = addDays(d, 1)) moves.push(...lighten(w, d, { taken, max: 3 - moves.length }).filter((m) => m.to > r.due));
    add({
      kind: 'deadline_capacity', subjects: [`date:${r.due}`], fingerprint: `${r.tasks.map((t) => w.key(t.id)).sort().join(',')}|short=${band(r.shortMin)}`, date: r.due,
      urgent: daysBetween(today, r.due) <= 2, link: `/calendar?view=week&date=${r.due}`,
      title: `Not enough time before ${dayWord(r.due, today)}’s deadlines`, why: r.why,
      actions: moves.length ? [{ label: `Move ${plural(moves.length, 'optional task')} after ${dayWord(r.due, today)}`, ops: moves.map((m) => update(w, m.task, { scheduledDate: m.to })) }] : [],
    });
  }
  for (let i = 0; i < 7; i++) {
    const date = addDays(today, i);
    const cap = w.capacity(date);
    if (!cap.overloaded) continue;
    const moves = lighten(w, date, { taken });
    if (!moves.length) continue;
    add({
      kind: 'overloaded_day', subjects: [`date:${date}`], fingerprint: `over=${band(-cap.freeMin)}|${moves.map((m) => w.key(m.task.id)).sort().join(',')}`, date, urgent: false,
      link: `/calendar?view=day&date=${date}`, title: `${cap.date === today ? 'Today' : dayWord(date, today).replace(/^./, (c) => c.toUpperCase())} is over by ${mins(-cap.freeMin)}`,
      why: `Planned estimates and time blocks come to more than the ${mins(cap.availableMin)} open in your hours. ${moves.map((m) => `${quoted(m.task.title, 32)} is optional and could move to ${dayWord(m.to, today)}`).join('; ')}.`,
      actions: [{ label: moves.length === 1 ? `Move it to ${dayWord(moves[0]!.to, today)}` : `Move ${plural(moves.length, 'task')}`, ops: moves.map((m) => update(w, m.task, { scheduledDate: m.to })) }],
    });
  }
  for (const g of prepGaps(w, 48, taken)) {
    const start = g.at.toISOString();
    add({
      kind: 'prep_unfinished', subjects: [`event:${w.key(g.event.id)}`], fingerprint: `at=${start}|${g.tasks.map((t) => w.key(t.id)).sort().join(',')}`, date: civilOf(g.at, w.day.tz).date,
      urgent: g.at.getTime() - w.day.now.getTime() <= 24 * 3_600_000, link: `/calendar?view=day&date=${civilOf(g.at, w.day.tz).date}`,
      title: `Prepare for ${eventWhen(w, g.event)}`, why: g.why,
      actions: g.slots.length ? [{ label: g.slots.length === 1 ? `Set aside ${dayWord(g.slots[0]!.date, today)} ${clockWord(g.slots[0]!.start)}` : `Set aside time for ${plural(g.slots.length, 'task')}`,
        ops: g.slots.map((s) => op(w, { type: 'block.create', key: w.newKey(), taskRef: s.task.id, fields: { startAt: s.startAt, endAt: s.endAt } })) }] : [],
    });
  }
  for (const u of unblockers(w)) {
    if (u.waiting.length < 2 && !(u.soonest && u.soonest <= addDays(today, 3))) continue;
    const t = u.task;
    add({
      kind: 'bottleneck', subjects: [`task:${w.key(t.id)}`], fingerprint: `waiting=${u.waiting.map((x) => w.key(x.id)).sort().join(',')}`, date: u.soonest ?? today, urgent: false, link: taskLink(w, t),
      title: `${plural(u.waiting.length, 'task')} ${u.waiting.length === 1 ? 'waits' : 'wait'} for ${quoted(t.title)}`, why: `${u.why} Doing it first frees them up.`,
      actions: t.scheduledDate && t.scheduledDate <= today ? [] : [{ label: 'Plan it for today', ops: [update(w, t, { scheduledDate: today, ...(t.status === 'inbox' ? { status: 'open' as const } : {}) })] }],
    });
  }
  for (const t of w.open) {
    if (!t.deadlineDate || t.deadlineDate < today || daysBetween(today, t.deadlineDate) > 10 || (t.estimateMin ?? 0) < LARGE_TASK_MIN || w.blocksOf(t).some((b) => !b.doneAt)) continue;
    const plan = sessionsFor(w, t, { taken });
    if (!('sessions' in plan) || !plan.sessions.length) continue;
    add({
      kind: 'large_task', subjects: [`task:${w.key(t.id)}`], fingerprint: `due=${t.deadlineDate}|need=${band(plan.neededMin)}`, date: t.deadlineDate, urgent: false, link: taskLink(w, t),
      title: `Split ${quoted(t.title)} into sessions`, why: `It’s estimated at ${mins(t.estimateMin ?? 0)} and due ${dayWord(t.deadlineDate, today)}. ${plan.why}`,
      actions: [{ label: `Block ${plural(plan.sessions.length, 'session')}`, ops: plan.sessions.map((s) => op(w, { type: 'block.create', key: w.newKey(), taskRef: t.id, fields: { startAt: s.startAt, endAt: s.endAt } })) }],
    });
  }

  // ── routines, areas, duplicates ──
  for (const r of w.routines) {
    if (r.deletedAt || r.status !== 'active') continue;
    const closed = w.tasks.filter((t) => t.routineId != null && w.key(t.routineId) === w.key(r.id) && ['done', 'missed', 'skipped'].includes(t.status) && t.scheduledDate && t.scheduledDate >= addDays(today, -14))
      .sort((a, b) => (a.scheduledDate! < b.scheduledDate! ? -1 : 1));
    const missed = closed.filter((t) => t.status === 'missed').length;
    const lastThree = closed.slice(-3);
    if (!(closed.length >= 4 && missed / closed.length >= 0.5) && !(lastThree.length === 3 && lastThree.every((t) => t.status === 'missed'))) continue;
    const rule = r.rules.at(-1);
    add({
      kind: 'routine_missed', subjects: [`routine:${w.key(r.id)}`], fingerprint: `rule=${rule ? `${String(rule.id)}@${rule.effectiveFrom}` : 'none'}`, date: today, urgent: false,
      link: `/routines/${encodeURIComponent(w.key(r.id))}`, title: `${quoted(r.title)} is often not done in its window`,
      why: `Not done in its window ${missed} of the last ${plural(closed.length, 'time')} (two weeks). Its window, how often it repeats, or a pause might suit you better.`, actions: [],
    });
  }
  for (const a of w.areas) {
    if (a.deletedAt || a.archivedAt) continue;
    const inArea = (t: Task) => (t.areaId != null && w.key(t.areaId) === w.key(a.id)) || (!!t.projectId && w.project(t.projectId)?.areaId != null && w.key(w.project(t.projectId)!.areaId!) === w.key(a.id));
    const open = w.open.filter(inArea);
    if (!open.length) continue;
    const done = w.tasks.filter((t) => t.status === 'done' && t.completedAt && inArea(t) && logicalDate(new Date(t.completedAt), w.day.tz, w.day.rollover) >= addDays(today, -14));
    const oldest = open.map((t) => logicalDate(new Date(t.createdAt), w.day.tz, w.day.rollover)).sort()[0]!;
    const review = areaReviewDue(a, today, w.day.tz, w.day.rollover);
    if (done.length || daysBetween(oldest, today) < 14) continue;
    const late = open.filter((t) => w.derived(t).overdue || w.derived(t).carriedOver);
    add({
      kind: 'area_neglected', subjects: [`area:${w.key(a.id)}`], fingerprint: `open=${band(open.length * 60)}|review=${review.nextOn ?? ''}`, date: oldest, urgent: false,
      link: `/areas/${encodeURIComponent(w.key(a.id))}`, title: `${a.name} hasn’t had attention in a while`,
      why: `Nothing in ${a.name} was done in the last two weeks; ${plural(open.length, 'task')} ${open.length === 1 ? 'is' : 'are'} open${late.length ? `, ${late.length} overdue or carried over (${list(late.slice(0, 2).map((t) => quoted(t.title, 32)))})` : ''}.${review.due ? ' Its review is due.' : ''}`,
      actions: review.due ? [{ label: 'Mark it reviewed', ops: [op(w, { type: 'area.reviewed', ref: a.id })] }] : [],
    });
  }
  for (const [a, b, sim] of duplicates(w)) {
    const [older, newer] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
    add({
      kind: 'duplicate', subjects: [`task:${w.key(older.id)}`, `task:${w.key(newer.id)}`], fingerprint: `${norm(older.title)}|${norm(newer.title)}`, date: today, urgent: false, link: taskLink(w, older),
      title: `These look like the same task: ${quoted(older.title, 32)} and ${quoted(newer.title, 32)}`,
      why: `Their titles are ${Math.round(sim * 100)}% alike${older.projectId ? `, both in ${w.project(older.projectId)?.name ?? 'one project'}` : ''}. Keep the older one and cancel the newer, or dismiss this if they’re different.`,
      actions: [{ label: 'Cancel the newer one', ops: [update(w, newer, { status: 'canceled' })] }],
    });
  }

  return out.sort((x, y) => Number(y.urgent) - Number(x.urgent) || KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind) || x.date.localeCompare(y.date) || x.key.localeCompare(y.key));
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'to', 'a', 'an', 'of', 'on', 'in', 'at', 'my', 'our', 'your', 'about']);
export const DUPLICATE_SIMILARITY = 0.75;

/** Pairs of open tasks whose titles are nearly the same (same project, or both in none), neither inside the other. */
export function duplicates(w: World): [Task, Task, number][] {
  // each title's words, normal form and trigrams, worked out once (not once per pair)
  const cands = w.open.filter((t) => t.kind === 'task');
  const facts = cands.map((t) => {
    const n = norm(t.title);
    return {
      t, n, words: [...new Set(n.split(' ').filter((x) => x.length >= 3 && !STOP.has(x)))], grams: trigrams(t.title), key: w.key(t.id),
      project: String(t.projectId != null ? w.key(t.projectId) : ''), parent: t.parentId != null ? w.key(t.parentId) : null,
    };
  });
  const index = new Map<string, number[]>();
  for (const [i, a] of facts.entries()) for (const x of a.words) { const list = index.get(x); if (list) list.push(i); else index.set(x, [i]); }
  // a pair is looked at once, from its earlier task (the order and the cap on comparisons are as they always were)
  const seen = new Int32Array(facts.length).fill(-1);
  const out: [Task, Task, number][] = [];
  let checks = 0;
  for (const [i, a] of facts.entries()) {
    for (const x of a.words) {
      for (const j of index.get(x) ?? []) {
        if (j <= i || seen[j] === i || checks > 50_000) continue;
        seen[j] = i;
        checks++;
        const b = facts[j]!;
        if (a.project !== b.project) continue;
        if ((a.parent !== null && a.parent === b.key) || (b.parent !== null && b.parent === a.key)) continue;
        const sim = a.n === b.n ? 1 : trigramSimilarity(a.grams, b.grams);
        if (sim >= DUPLICATE_SIMILARITY) out.push([a.t, b.t, sim]);
      }
    }
  }
  return out;
}

const nextWeekday = (from: string, weekday: number) => { let d = addDays(from, 1); while (new Date(`${d}T12:00:00Z`).getUTCDay() !== weekday) d = addDays(d, 1); return d; };

// ── your decisions about them ────────────────────────────────────────────────

export type { SuggestionState };

/** Is a suggestion shown, given what you decided about it? Dismissed or accepted: not until its facts change. Snoozed: not before its day. */
export function visible(s: Pick<Suggestion, 'key' | 'fingerprint'>, state: SuggestionState | undefined, today: string): boolean {
  if (!state || state.state === 'open') return true;
  if (state.state === 'snoozed') return !state.until || state.until <= today;
  return state.fingerprint !== s.fingerprint;
}

/** The suggestions to show: those you haven't set aside. */
export function shown(all: Suggestion[], states: Map<string, SuggestionState>, today: string): Suggestion[] {
  return all.filter((s) => visible(s, states.get(s.key), today));
}

export { refOf } from './kinds';
export type { Op };
