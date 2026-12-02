// Capacity: how much time a day really has, and what's asking for it. Pure.
//
//   available  = your hours that day − protected time − busy events (with
//                their buffers), never below zero
//   scheduled  = time blocks: time you've reserved (known)
//   estimated  = the estimates of tasks planned or due that day, less what's
//                already blocked for them (estimated, not known)
//   unestimated tasks are counted, never given a length
//
// A day is overloaded when scheduled + estimated is more than available.
// Conflicts are flagged, never prevented: a block over a busy event, a block
// outside your hours, two busy events at once. Suggestions name a task you
// could move and a day with room; nothing moves until you say so.

import { addDays, type CivilDate, minutesOf, parts, weekdayOf } from '../time/civil';
import { civilOf } from '../time/zone';
import { type Task, TERMINAL } from '../tasks/model';
import type { Availability, CalEvent, TimeBlock } from './model';

export type Span = [number, number]; // minutes from the day's midnight

const clip = ([a, b]: Span): Span | null => { const s: Span = [Math.max(0, a), Math.min(1440, b)]; return s[1] > s[0] ? s : null; };
/** The union of spans, sorted and merged. */
export function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}
const total = (spans: Span[]) => spans.reduce((n, [a, b]) => n + (b - a), 0);
/** What of `spans` lies inside `within`. */
function intersect(spans: Span[], within: Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of merge(spans)) for (const [c, d] of within) { const s = clip([Math.max(a, c), Math.min(b, d)]); if (s) out.push(s); }
  return merge(out);
}
/** `spans` with `minus` taken out. */
function subtract(spans: Span[], minus: Span[]): Span[] {
  let rest = merge(spans);
  for (const [c, d] of merge(minus)) {
    rest = rest.flatMap(([a, b]): Span[] => (d <= a || c >= b ? [[a, b]] : [...(a < c ? [[a, c] as Span] : []), ...(d < b ? [[d, b] as Span] : [])]));
  }
  return rest;
}

/** An instant range as minutes of `date` where you are (clipped to the day). */
export function spanOn(date: CivilDate, startIso: string, endIso: string, zone: string): Span | null {
  const s = civilOf(new Date(startIso), zone), e = civilOf(new Date(endIso), zone);
  const a = s.date < date ? 0 : s.date > date ? 1440 : minutesOf(s.time);
  const b = e.date > date ? 1440 : e.date < date ? 0 : minutesOf(e.time);
  return clip([a, b]);
}

export interface DayInput {
  date: CivilDate;
  zone: string;
  availability: Availability;
  /** events from calendars that count as busy (cancelled and transparent ones are skipped here) */
  events: CalEvent[];
  blocks: TimeBlock[];
  /** open tasks planned for the day, or due that day with no planned day */
  tasks: Task[];
  /** today: count only from this minute of the day on (what's left), so the afternoon doesn't claim the morning's free time */
  fromMinute?: number;
}

export type Conflict =
  | { kind: 'block_over_event'; block: TimeBlock; event: CalEvent }
  | { kind: 'block_outside_hours'; block: TimeBlock }
  | { kind: 'double_booked'; a: CalEvent; b: CalEvent };

export interface DayCapacity {
  date: CivilDate;
  /** your hours that day, protected time and busy time taken out */
  workingMin: number;
  protectedMin: number;
  busyMin: number;
  availableMin: number;
  /** reserved in time blocks (known) */
  blockedMin: number;
  /** estimates still to place (estimated) */
  estimatedMin: number;
  /** tasks that day with no estimate: counted, never given a length */
  unestimated: Task[];
  /** what's left: available − blocked − estimated (negative when over) */
  freeMin: number;
  overloaded: boolean;
  conflicts: Conflict[];
  /** the open stretches left: your hours, less protected time, busy events (with buffers) and blocks; minutes of the day */
  openSpans: Span[];
}

// every day a device works out reads the same events' times: each is parsed once
const parsed = new Map<string, number>();
const instant = (iso: string) => { let t = parsed.get(iso); if (t === undefined) { if (parsed.size >= 50_000) parsed.clear(); t = Date.parse(iso); parsed.set(iso, t); } return t; };

const live = (e: CalEvent) => !e.deletedAt && e.status !== 'cancelled' && !e.blockKey;
const busyEvent = (e: CalEvent) => live(e) && e.transparency === 'opaque';

export function dayCapacity(d: DayInput): DayCapacity {
  const lo = Math.max(0, Math.min(1440, d.fromMinute ?? 0));
  const fromNow = (s: Span | null): Span | null => (s ? clip([Math.max(s[0], lo), s[1]]) : null);
  const hours: Span[] = merge((d.availability.days[String(weekdayOf(d.date)) as keyof Availability['days']] ?? []).map(([a, b]) => fromNow([minutesOf(a), minutesOf(b)])).filter((s): s is Span => !!s));
  const prot: Span[] = d.availability.protected.filter((p) => p.weekdays.includes(weekdayOf(d.date))).map((p) => [minutesOf(p.from), minutesOf(p.to)] as Span);
  // only what could touch this day, before the slower conversion to local time: a day's margin either side of the
  // date's UTC midnight covers every zone's offset, and spanOn then decides exactly (a device keeps months of events)
  const day = parts(d.date), midnight = Date.UTC(day.y, day.m - 1, day.d);
  const near = (startIso: string, endIso: string) => instant(endIso) > midnight - 86_400_000 && instant(startIso) < midnight + 2 * 86_400_000;
  const timed = d.events.filter((e) => busyEvent(e) && !e.allDay && e.startAt && e.endAt && near(e.startAt, e.endAt));
  const busyAllDay = d.events.some((e) => busyEvent(e) && e.allDay && e.startDate! <= d.date && e.endDate! > d.date);
  const eventSpans = timed.map((e) => ({ e, s: spanOn(d.date, e.startAt!, e.endAt!, d.zone) })).filter((x): x is { e: CalEvent; s: Span } => !!x.s);
  const buffer = d.availability.bufferMin;
  const busy: Span[] = busyAllDay ? [[0, 1440]] : merge(eventSpans.map(({ s }) => clip([s[0] - buffer, s[1] + buffer])!).filter(Boolean));
  const protectedIn = intersect(prot, hours);
  const afterProtected = subtract(hours, prot);
  const busyIn = intersect(busy, afterProtected);
  const available = subtract(afterProtected, busy);

  const blocks = d.blocks.filter((b) => !b.deletedAt && near(b.startAt, b.endAt)).map((b) => ({ b, s: fromNow(spanOn(d.date, b.startAt, b.endAt, d.zone)) })).filter((x): x is { b: TimeBlock; s: Span } => !!x.s);
  const blockedMin = total(merge(blocks.map((x) => x.s)));
  const blockedFor = new Map<string, number>();
  for (const { b, s } of blocks) blockedFor.set(String(b.taskId), (blockedFor.get(String(b.taskId)) ?? 0) + (s[1] - s[0]));
  const open = d.tasks.filter((t) => !t.deletedAt && !TERMINAL.has(t.status));
  let estimatedMin = 0;
  const unestimated: Task[] = [];
  for (const t of open) {
    if (!t.estimateMin) { if (!blockedFor.has(String(t.id))) unestimated.push(t); continue; }
    estimatedMin += Math.max(0, t.estimateMin - (blockedFor.get(String(t.id)) ?? 0) - Math.round((t.trackedMin ?? 0)));
  }

  const conflicts: Conflict[] = [];
  for (const { b, s } of blocks) {
    for (const { e, s: es } of eventSpans) if (s[0] < es[1] && es[0] < s[1]) conflicts.push({ kind: 'block_over_event', block: b, event: e });
    if (subtract([s], hours).length) conflicts.push({ kind: 'block_outside_hours', block: b });
  }
  for (let i = 0; i < eventSpans.length; i++) for (let j = i + 1; j < eventSpans.length; j++) {
    const a = eventSpans[i]!, b = eventSpans[j]!;
    if (a.s[0] < b.s[1] && b.s[0] < a.s[1]) conflicts.push({ kind: 'double_booked', a: a.e, b: b.e });
  }

  const availableMin = total(available);
  const freeMin = availableMin - blockedMin - estimatedMin;
  return {
    date: d.date, workingMin: total(hours), protectedMin: total(protectedIn), busyMin: total(busyIn), availableMin, blockedMin, estimatedMin, unestimated,
    freeMin, overloaded: freeMin < 0, conflicts, openSpans: subtract(available, blocks.map((x) => x.s)),
  };
}

/** The first open stretch of at least `minutes` starting at or after `after` (minutes of the day), or null: a suggestion, never booked by itself. */
export function findSlot(day: Pick<DayCapacity, 'openSpans'>, minutes: number, after = 0): Span | null {
  for (const [a, b] of day.openSpans) {
    const start = Math.max(a, Math.ceil(after / 15) * 15);
    if (b - start >= minutes) return [start, start + minutes];
  }
  return null;
}

/** The tasks that ask for a day's time: planned for it, or due that day with no planned day. */
export function tasksForDay(tasks: Task[], date: CivilDate): Task[] {
  return tasks.filter((t) => !t.deletedAt && !TERMINAL.has(t.status) && t.status !== 'someday' && t.kind !== 'occurrence'
    && (t.scheduledDate === date || (!t.scheduledDate && t.deadlineDate === date)));
}

export interface Suggestion { task: Task; from: CivilDate; to: CivilDate; minutes: number }

/**
 * For an overloaded day: tasks you could move, and the next day (within a week) with room for each. Only tasks that
 * can move without missing anything: not due that day or earlier, not a must, with an estimate. Never applied by itself.
 */
export function suggestMoves(day: DayCapacity, dayTasks: Task[], ahead: (date: CivilDate) => DayCapacity, max = 3): Suggestion[] {
  if (!day.overloaded) return [];
  const rank = { low: 0, normal: 1, high: 2, urgent: 3 } as const;
  const movable = dayTasks.filter((t) => t.estimateMin && t.scheduledDate === day.date && t.necessity !== 'must' && (!t.deadlineDate || t.deadlineDate > day.date))
    .sort((a, b) => rank[a.priority] - rank[b.priority] || (b.estimateMin ?? 0) - (a.estimateMin ?? 0));
  const out: Suggestion[] = [];
  let over = -day.freeMin;
  const room = new Map<CivilDate, number>();
  for (const t of movable) {
    if (over <= 0 || out.length >= max) break;
    for (let i = 1; i <= 7; i++) {
      const to = addDays(day.date, i);
      if (t.deadlineDate && to > t.deadlineDate) break;
      const free = room.get(to) ?? ahead(to).freeMin;
      if (free >= t.estimateMin!) {
        room.set(to, free - t.estimateMin!);
        out.push({ task: t, from: day.date, to, minutes: t.estimateMin! });
        over -= t.estimateMin!;
        break;
      }
    }
  }
  return out;
}
