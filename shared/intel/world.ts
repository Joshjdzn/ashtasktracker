// What the rules in shared/intel/ read: your own records, as the device keeps
// them (or the server loads them for the morning agenda), plus the day. Built
// once per change; everything derived from it (a day's capacity, what depends
// on what) is worked out lazily and kept for the rest of that pass.
//
// Nothing here changes data. Every function in shared/intel/ is pure: the same
// records and the same moment give the same answer on the device and the
// server, offline or not, with or without an AI provider.

import { dayCapacity, type DayCapacity, tasksForDay } from '../calendar/capacity';
import type { Availability, CalEvent, Calendar, TaskLink, TimeBlock } from '../calendar/model';
import { DEFAULT_AVAILABILITY } from '../calendar/model';
import { type Area, type Person, type Project, type ProjectHealth, type Ref, type Routine, type Task } from '../tasks/model';
import { type DayContext, derive, type Derived, isLive } from '../tasks/state';
import { minutesOf } from '../time/civil';
import { civilOf } from '../time/zone';

export interface WorldInput {
  day: DayContext;
  /** every task the device keeps (open ones, and those finished in the last two weeks), routine occurrences included */
  tasks: Task[];
  projects: Project[];
  areas: Area[];
  people: Person[];
  calendars: Calendar[];
  events: CalEvent[];
  links: TaskLink[];
  blocks: TimeBlock[];
  routines: Routine[];
  availability: Availability | null;
  health: ProjectHealth | null;
  /** a row's canonical id as a string (a device's "k:" reference becomes the server id once it's known) */
  key?: (r: Ref) => string;
  /** new uuids for what a proposal would create (tests pass their own, for repeatable answers) */
  newKey?: () => string;
}

export interface World extends WorldInput {
  key: (r: Ref) => string;
  newKey: () => string;
  availability: Availability;
  /** the calendar date and minutes since midnight now, where you are (a day's capacity counts from here) */
  nowDate: string;
  nowMin: number;
  task(r: Ref | null | undefined): Task | undefined;
  project(r: Ref | null | undefined): Project | undefined;
  person(r: Ref | null | undefined): Person | undefined;
  area(r: Ref | null | undefined): Area | undefined;
  event(r: Ref | null | undefined): CalEvent | undefined;
  routine(r: Ref | null | undefined): Routine | undefined;
  derived(t: Task): Derived;
  /** open tasks (not occurrences) that wait for this one to be done */
  dependents(t: Task): Task[];
  /** the open tasks this one waits for */
  blockers(t: Task): Task[];
  /** a day's capacity: today from now on, other days whole */
  capacity(date: string): DayCapacity;
  /** your open tasks: not finished, not in the trash, not a routine occurrence, not in an archived project */
  open: Task[];
  /** the links tied to a task */
  linksOf(t: Task): TaskLink[];
  /** the time blocks for a task (not in the trash) */
  blocksOf(t: Task): TimeBlock[];
  /** busy calendars' events (the ones capacity counts) */
  busyEvents: CalEvent[];
}

export function world(input: WorldInput): World {
  const key = input.key ?? ((r: Ref) => String(r));
  const index = <T extends { id: Ref; key: string | null }>(rows: T[]) => {
    const m = new Map<string, T>();
    for (const r of rows) { m.set(key(r.id), r); if (r.key) m.set(`k:${r.key}`, r); }
    return (r: Ref | null | undefined) => (r == null ? undefined : m.get(key(r)) ?? m.get(String(r)));
  };
  const task = index(input.tasks), project = index(input.projects), person = index(input.people), area = index(input.areas);
  const event = index(input.events), routine = index(input.routines);
  const archived = new Set(input.projects.filter((p) => p.archivedAt || p.status === 'archived' || p.deletedAt).map((p) => key(p.id)));
  const open = input.tasks.filter((t) => isLive(t) && t.kind !== 'occurrence' && !(t.projectId != null && archived.has(key(t.projectId))));
  const byId = new Map<Ref, Task>();
  for (const t of input.tasks) { byId.set(t.id, t); if (t.key) byId.set(`k:${t.key}`, t); }
  const derivedCache = new Map<Task, Derived>();
  const derived = (t: Task) => { let d = derivedCache.get(t); if (!d) { d = derive(t, input.day, byId); derivedCache.set(t, d); } return d; };
  let deps: Map<string, Task[]> | null = null;
  const dependents = (t: Task) => {
    if (!deps) {
      deps = new Map();
      for (const x of open) for (const dep of x.dependsOn) { const k = key(dep); deps.set(k, [...(deps.get(k) ?? []), x]); }
    }
    return deps.get(key(t.id)) ?? [];
  };
  const blockers = (t: Task) => t.dependsOn.map((r) => task(r)).filter((x): x is Task => !!x && isLive(x));
  const busyCals = new Set(input.calendars.filter((c) => c.countsAsBusy && !c.deletedAt).map((c) => key(c.id)));
  const busyEvents = input.events.filter((e) => busyCals.has(key(e.calendarId)));
  const availability = input.availability ?? DEFAULT_AVAILABILITY;
  const here = civilOf(input.day.now, input.day.tz);
  const nowDate = here.date, nowMin = minutesOf(here.time);
  const caps = new Map<string, DayCapacity>();
  const capacity = (date: string) => {
    let c = caps.get(date);
    if (!c) {
      c = dayCapacity({ date, zone: input.day.tz, availability, events: busyEvents, blocks: input.blocks, tasks: tasksForDay(open, date), fromMinute: date === nowDate ? nowMin : date < nowDate ? 1440 : undefined });
      caps.set(date, c);
    }
    return c;
  };
  const linksByTask = new Map<string, TaskLink[]>();
  for (const l of input.links) if (!l.deletedAt) linksByTask.set(key(l.taskId), [...(linksByTask.get(key(l.taskId)) ?? []), l]);
  const blocksByTask = new Map<string, TimeBlock[]>();
  for (const b of input.blocks) if (!b.deletedAt) blocksByTask.set(key(b.taskId), [...(blocksByTask.get(key(b.taskId)) ?? []), b]);
  return {
    ...input, key, newKey: input.newKey ?? (() => globalThis.crypto.randomUUID()), availability, nowDate, nowMin, task, project, person, area, event, routine, derived, dependents, blockers, capacity, open, busyEvents,
    linksOf: (t) => linksByTask.get(key(t.id)) ?? [],
    blocksOf: (t) => blocksByTask.get(key(t.id)) ?? [],
  };
}

/** The open minutes a task still needs: its estimate, less what's recorded and what finished time blocks gave it. Null with no estimate: never guessed. */
export function remainingMin(w: World, t: Task): number | null {
  if (!t.estimateMin) return null;
  const done = w.blocksOf(t).filter((b) => b.doneAt).reduce((n, b) => n + Math.max(0, (Date.parse(b.endAt) - Date.parse(b.startAt)) / 60_000), 0);
  // a block marked done records its time onto the task (trackedMin), so count the larger of the two, not both
  return Math.max(0, t.estimateMin - Math.max(t.trackedMin ?? 0, Math.round(done)));
}

/** Minutes still reserved in time blocks from now on (not done). */
export function reservedMin(w: World, t: Task): number {
  const now = w.day.now.getTime();
  return w.blocksOf(t).filter((b) => !b.doneAt && Date.parse(b.endAt) > now)
    .reduce((n, b) => n + (Date.parse(b.endAt) - Math.max(now, Date.parse(b.startAt))) / 60_000, 0);
}

/** The person's name for a role on a task, other than you. */
export function personFor(w: World, t: Task, roles: string[]): Person | undefined {
  const p = t.people.find((x) => roles.includes(x.role) && (w.day.selfId == null || w.key(x.personId) !== w.key(w.day.selfId)));
  return p ? w.person(p.personId) : undefined;
}
