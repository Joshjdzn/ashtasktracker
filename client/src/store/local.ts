// The device's copy of your tasks, and what an operation does to it.
//
// What the screen shows is always
//     confirmed (the server's last word)  +  the outbox (changes not yet confirmed)
// recomputed from scratch whenever either changes. So a change appears at once,
// and when the server answers, its version simply replaces the guess: a
// refusal or a conflict can never leave the device believing something the
// server doesn't. The server runs the same rules (server/ops/handlers.ts);
// these mirror them closely enough for the guess to be right.
//
// A row this device created has id "k:<key>" until the server's copy, carrying
// the same key, arrives. References are kept canonical: the server id once
// it's known, otherwise "k:<key>".

import type { Op, SuggestionRef } from '../../../shared/ops';
import type { SuggestionState } from '../../../shared/intel/kinds';
import {
  type Area, type ChecklistItem, DEFAULT_NAV, FOLLOWED_UP, type NavPrefs, type Note, type Person, type Project, type Ref, type Routine, type RoutineGroup, type RoutinePause,
  type RunningTimer, type SavedView, type SyncedSettings, type Task, type TaskChanges, TERMINAL, isLocalRef, NOT_AN_OCCURRENCE, NO_SETTINGS,
} from '../../../shared/tasks/model';
import { rankBetween } from '../../../shared/rank';
import type { OpResult } from '../../../shared/ops';
import type { WindowCtx } from '../../../shared/recurrence/window';
import { planFor, plannedTask } from '../../../shared/recurrence/agenda';
import { resolve } from '../../../shared/time/zone';
import type { CustomField, FieldValue } from '../../../shared/fields';
import { InstanceInputSchema, type Template, TemplatePayloadSchema } from '../../../shared/templates/model';
import { planProject } from '../../../shared/templates/plan';
import type { GoogleStatus, Review } from '../../../shared/tasks/model';
import type { CalEvent, Calendar, TaskLink, TimeBlock } from '../../../shared/calendar/model';
import { decide, eventTimes, linkDates } from '../../../shared/calendar/links';
import { LOCAL_CALENDAR_KEY } from '../../../shared/calendar/keys';
import { addDays } from '../../../shared/time/civil';
import { logicalDate } from '../../../shared/time/logicalday';

export interface Data {
  tasks: Map<string, Task>;
  projects: Map<string, Project>;
  areas: Map<string, Area>;
  people: Map<string, Person>;
  /** dated notes on people, tasks and projects */
  notes: Map<string, Note>;
  views: Map<string, SavedView>;
  /** your custom fields and templates */
  fields: Map<string, CustomField>;
  templates: Map<string, Template>;
  /** weekly reviews, by "weekly:<period start>" */
  reviews: Map<string, Review>;
  /** the calendar: calendars, events (Google's and your appointments), tasks tied to them, time blocks */
  calendars: Map<string, Calendar>;
  events: Map<string, CalEvent>;
  links: Map<string, TaskLink>;
  blocks: Map<string, TimeBlock>;
  /** Google's connection (nothing secret) */
  google: GoogleStatus | null;
  /** what you decided about suggestions, by key (the suggestions themselves are made from the rest) */
  suggestions: Map<string, SuggestionState>;
  routines: Map<string, Routine>;
  groups: Map<string, RoutineGroup>;
  pauses: Map<string, RoutinePause>;
  /** the timer running now, if any (one at a time) */
  timer: RunningTimer | null;
  /** overview layout, tomorrow's priorities, the last review */
  settings: SyncedSettings;
  tags: string[];
  nav: NavPrefs;
  /** key → id (as a string), for every row that has a key */
  keys: Map<string, string>;
}

/** One change waiting for the server, and when it was made. `preview` (undo only) is shown instead of `op`. */
export interface Entry { op: Op; at: string; preview?: Op[] }

export const emptyData = (): Data => ({
  tasks: new Map(), projects: new Map(), areas: new Map(), people: new Map(), notes: new Map(), views: new Map(), fields: new Map(), templates: new Map(), reviews: new Map(),
  calendars: new Map(), events: new Map(), links: new Map(), blocks: new Map(), google: null, suggestions: new Map(),
  routines: new Map(), groups: new Map(), pauses: new Map(), timer: null, settings: NO_SETTINGS, tags: [], nav: DEFAULT_NAV, keys: new Map(),
});
const reviewKey = (r: Pick<Review, 'kind' | 'periodStart'>) => `${r.kind}:${r.periodStart}`;

type Keyed = { id: Ref; key: string | null };
const index = <T extends Keyed>(list: T[]) => new Map(list.map((r) => [String(r.id), r]));

type Lists = {
  tasks: Task[]; projects: Project[]; areas: Area[]; people: Person[]; views: SavedView[]; tags: string[]; nav: NavPrefs;
  routines?: Routine[]; groups?: RoutineGroup[]; pauses?: RoutinePause[]; timer?: RunningTimer | null; settings?: SyncedSettings; notes?: Note[];
  fields?: CustomField[]; templates?: Template[]; reviews?: Review[];
  calendars?: Calendar[]; events?: CalEvent[]; links?: TaskLink[]; blocks?: TimeBlock[]; google?: GoogleStatus | null;
  suggestionStates?: SuggestionState[];
};

/** From what sync sends (or this device saved; a copy saved before routines existed has none). */
export function fromLists(w: Lists): Data {
  const d: Data = {
    tasks: index(w.tasks), projects: index(w.projects), areas: index(w.areas), people: index(w.people), notes: index(w.notes ?? []), views: index(w.views),
    fields: index(w.fields ?? []), templates: index(w.templates ?? []), reviews: new Map((w.reviews ?? []).map((r) => [reviewKey(r), r])),
    calendars: index(w.calendars ?? []), events: index(w.events ?? []), links: index(w.links ?? []), blocks: index(w.blocks ?? []), google: w.google ?? null,
    suggestions: new Map((w.suggestionStates ?? []).map((s) => [s.key, s])),
    routines: index(w.routines ?? []), groups: index(w.groups ?? []), pauses: index(w.pauses ?? []), timer: w.timer ?? null,
    settings: { ...NO_SETTINGS, ...(w.settings ?? {}) }, tags: [...w.tags], nav: w.nav, keys: new Map(),
  };
  reindexKeys(d);
  return d;
}

export function toLists(d: Data): Required<Lists> {
  return {
    tasks: [...d.tasks.values()], projects: [...d.projects.values()], areas: [...d.areas.values()], people: [...d.people.values()], notes: [...d.notes.values()], views: [...d.views.values()],
    fields: [...d.fields.values()], templates: [...d.templates.values()], reviews: [...d.reviews.values()],
    calendars: [...d.calendars.values()], events: [...d.events.values()], links: [...d.links.values()], blocks: [...d.blocks.values()], google: d.google,
    suggestionStates: [...d.suggestions.values()],
    routines: [...d.routines.values()], groups: [...d.groups.values()], pauses: [...d.pauses.values()], timer: d.timer, settings: d.settings, tags: d.tags, nav: d.nav,
  };
}

function reindexKeys(d: Data) {
  d.keys = new Map();
  for (const m of [d.tasks, d.projects, d.areas, d.people, d.notes, d.views, d.fields, d.templates, d.routines, d.groups, d.pauses, d.calendars, d.events, d.links, d.blocks] as Map<string, Keyed>[]) for (const [id, r] of m) if (r.key) d.keys.set(r.key, id);
  for (const t of d.tasks.values()) for (const a of t.attachments) if (a.key) d.keys.set(a.key, String(a.id));
  for (const p of d.projects.values()) for (const s of p.sections) if (s.key) d.keys.set(s.key, String(s.id));
  for (const r of d.routines.values()) for (const v of r.rules) if (v.key) d.keys.set(v.key, String(v.id));
}

/** A shallow working copy: new maps, the same records (records are replaced, never changed in place). */
export function copy(d: Data): Data {
  return {
    tasks: new Map(d.tasks), projects: new Map(d.projects), areas: new Map(d.areas), people: new Map(d.people), notes: new Map(d.notes), views: new Map(d.views),
    fields: new Map(d.fields), templates: new Map(d.templates), reviews: new Map(d.reviews),
    calendars: new Map(d.calendars), events: new Map(d.events), links: new Map(d.links), blocks: new Map(d.blocks), google: d.google, suggestions: new Map(d.suggestions),
    routines: new Map(d.routines), groups: new Map(d.groups), pauses: new Map(d.pauses), timer: d.timer, settings: d.settings, tags: d.tags, nav: d.nav, keys: new Map(d.keys),
  };
}

// ── references ────────────────────────────────────────────────────────────

/** The canonical form of a reference: the server id when this device knows it. */
export function canon(d: Data, ref: Ref): Ref;
export function canon(d: Data, ref: Ref | null): Ref | null;
export function canon(d: Data, ref: Ref | null): Ref | null {
  if (ref == null || !isLocalRef(ref)) return ref;
  const id = d.keys.get(ref.slice(2));
  if (id === undefined) return ref;
  return /^\d+$/.test(id) ? Number(id) : (id as Ref);
}

export function find<T extends Keyed>(d: Data, map: Map<string, T>, ref: Ref | string | null | undefined): T | undefined {
  if (ref == null) return undefined;
  const direct = map.get(String(ref));
  if (direct) return direct;
  if (isLocalRef(ref)) { const id = d.keys.get(ref.slice(2)); return id === undefined ? undefined : map.get(id); }
  return undefined;
}

export const sameRef = (d: Data, a: Ref | null, b: Ref | null) => a != null && b != null && String(canon(d, a)) === String(canon(d, b));

// ── merging what the server sends ─────────────────────────────────────────

type Records = Pick<OpResult, 'tasks' | 'projects' | 'areas' | 'people' | 'notes' | 'views' | 'nav' | 'routines' | 'groups' | 'pauses' | 'timer' | 'fields' | 'templates' | 'reviews'
  | 'calendars' | 'events' | 'links' | 'blocks' | 'suggestionStates'> & { tags?: string[]; settings?: Partial<SyncedSettings>; google?: GoogleStatus | null };

/** Take the server's versions. A task only moves forward (a late, older copy never replaces a newer one). */
export function merge(base: Data, r: Records): Data {
  const d = copy(base);
  for (const t of r.tasks ?? []) {
    const cur = d.tasks.get(String(t.id));
    if (!cur || t.version >= cur.version) d.tasks.set(String(t.id), t);
    if (t.key) d.keys.set(t.key, String(t.id));
    for (const c of t.checklist) if (c.key) d.keys.set(c.key, String(c.id));
  }
  const take = <T extends Keyed & { updatedAt: string }>(map: Map<string, T>, list: T[] | undefined) => {
    for (const x of list ?? []) {
      const cur = map.get(String(x.id));
      if (!cur || x.updatedAt >= cur.updatedAt) map.set(String(x.id), x);
      if (x.key) d.keys.set(x.key, String(x.id));
    }
  };
  take(d.projects, r.projects);
  for (const p of r.projects ?? []) for (const s of p.sections) if (s.key) d.keys.set(s.key, String(s.id));
  take(d.areas, r.areas);
  take(d.people, r.people);
  take(d.notes, r.notes);
  take(d.views, r.views);
  take(d.fields, r.fields);
  take(d.templates, r.templates);
  for (const x of r.reviews ?? []) {
    const cur = d.reviews.get(reviewKey(x));
    if (!cur || x.updatedAt >= cur.updatedAt) d.reviews.set(reviewKey(x), x);
  }
  take(d.calendars, r.calendars);
  take(d.events, r.events);
  take(d.links, r.links);
  take(d.blocks, r.blocks);
  if (r.google !== undefined) d.google = r.google;
  for (const x of r.suggestionStates ?? []) {
    const cur = d.suggestions.get(x.key);
    if (!cur || x.updatedAt >= cur.updatedAt) d.suggestions.set(x.key, x);
  }
  take(d.routines, r.routines);
  for (const x of r.routines ?? []) for (const v of x.rules) if (v.key) d.keys.set(v.key, String(v.id));
  take(d.groups, r.groups);
  take(d.pauses, r.pauses);
  if (r.timer !== undefined) d.timer = r.timer;
  if (r.settings) d.settings = { ...d.settings, ...r.settings };
  if (r.nav) d.nav = r.nav;
  addTags(d, [...(r.tags ?? []), ...(r.tasks ?? []).flatMap((t) => t.tags)]);
  return d;
}

// ── applying an operation ─────────────────────────────────────────────────

/** The view: confirmed plus every pending change, in order. `ctx` (your zone and day) is for routine occurrences. */
export function project(confirmed: Data, outbox: Entry[], ctx?: WindowCtx): Data {
  if (!outbox.length) return confirmed;
  const d = copy(confirmed);
  for (const e of outbox) {
    for (const op of e.preview ?? [e.op]) {
      try { apply(d, op, e.at, ctx); } catch { /* a change that no longer fits is shown as the server will decide */ }
    }
  }
  return d;
}

const hasContext = (f: TaskChanges) => !!(f.projectId || f.areaId || f.scheduledDate || f.deadlineDate || f.availableDate || f.parentId || f.people?.length);

function addTags(d: Data, tags: string[] | undefined) {
  if (!tags?.length) return;
  const have = new Set(d.tags.map((t) => t.toLowerCase()));
  const more: string[] = [];
  for (const t of tags) if (!have.has(t.toLowerCase())) { have.add(t.toLowerCase()); more.push(t); }
  if (more.length) d.tags = [...d.tags, ...more].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

function canonFields(d: Data, f: TaskChanges): TaskChanges {
  const out: TaskChanges = { ...f };
  for (const k of ['parentId', 'projectId', 'sectionId', 'areaId'] as const) if (out[k] !== undefined) out[k] = canon(d, out[k] ?? null);
  if (out.people) out.people = out.people.map((p) => ({ ...p, personId: canon(d, p.personId) }));
  if (out.tags) out.tags = [...new Map(out.tags.map((t) => [t.trim().toLowerCase(), t.trim()])).values()];
  return out;
}

function lastRank(list: Iterable<{ rank: string }>): string | null {
  let max: string | null = null;
  for (const x of list) if (max === null || x.rank > max) max = x.rank;
  return max;
}

export function newTask(d: Data, key: string, fields: TaskChanges, at: string, source = 'quick_add'): Task {
  const f = canonFields(d, fields);
  const status = f.status ?? (hasContext(f) ? 'open' : 'inbox');
  const siblings = [...d.tasks.values()].filter((t) => String(t.parentId) === String(f.parentId ?? null));
  return {
    id: `k:${key}`, key, title: f.title ?? 'Untitled', description: f.description ?? '', status, priority: f.priority ?? 'normal',
    necessity: f.necessity ?? null, channel: f.channel ?? null, parentId: f.parentId ?? null, projectId: f.projectId ?? null,
    sectionId: f.sectionId ?? null, areaId: f.areaId ?? null, scheduledDate: f.scheduledDate ?? null, scheduledTime: f.scheduledTime ?? null,
    durationMin: f.durationMin ?? null, deadlineDate: f.deadlineDate ?? null, deadlineTime: f.deadlineTime ?? null,
    availableDate: f.availableDate ?? null, availableTime: f.availableTime ?? null, startDate: f.startDate ?? null, endDate: f.endDate ?? null, estimateMin: f.estimateMin ?? null,
    waitingFor: f.waitingFor ?? null, waitingSince: f.people?.some((p) => p.role === 'responsible' || p.role === 'waiting_on') || f.status === 'waiting' ? at : null,
    expectedBy: f.expectedBy ?? null, firstDueDate: f.deadlineDate ?? f.expectedBy ?? null, followUpDate: f.followUpDate ?? null,
    followUpEveryDays: f.followUpEveryDays ?? null, trackedMin: 0, notify: f.notify ?? null, tags: f.tags ?? [], people: f.people ?? [], checklist: [], dependsOn: [],
    fields: withValues({}, f.fields), attachments: [],
    rank: f.rank ?? rankBetween(lastRank(siblings), null), source, timesPostponed: 0,
    completedAt: TERMINAL.has(status) ? at : null, createdAt: at, updatedAt: at, deletedAt: null, version: 0,
    ...NOT_AN_OCCURRENCE,
    kind: f.kind ?? 'task',
  };
}

/** Values with a change applied: a field set to null is cleared, fields not named are left alone. */
export function withValues(cur: Record<string, FieldValue>, patch: Record<string, FieldValue | null> | undefined): Record<string, FieldValue> {
  if (!patch) return cur;
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete next[k]; else next[k] = v; }
  return next;
}

/** A task with changes applied, with the same side effects as the server's. */
export function changed(d: Data, t: Task, changes: TaskChanges, at: string): Task {
  const c = canonFields(d, changes);
  const next: Task = { ...t };
  for (const [k, v] of Object.entries(c)) if (v !== undefined && k !== 'fields') (next as unknown as Record<string, unknown>)[k] = v;
  if (c.fields) next.fields = withValues(t.fields, c.fields);
  if (c.projectId !== undefined && c.sectionId === undefined && String(c.projectId) !== String(t.projectId)) next.sectionId = null;
  if (c.status) {
    if (TERMINAL.has(c.status) && !TERMINAL.has(t.status)) next.completedAt = at;
    if (!TERMINAL.has(c.status)) next.completedAt = null;
  }
  if (c.scheduledDate === null) next.scheduledTime = null;
  if (c.deadlineDate === null) next.deadlineTime = null;
  if (c.availableDate === null) next.availableTime = null;
  const later = (a: string | null | undefined, b: string | null) => typeof a === 'string' && b !== null && a > b;
  if (later(c.scheduledDate, t.scheduledDate) || later(c.deadlineDate, t.deadlineDate)) next.timesPostponed = t.timesPostponed + 1;
  // the same derived fields the server keeps: the first due date, and waiting since
  next.firstDueDate = t.firstDueDate ?? next.deadlineDate ?? next.expectedBy ?? null;
  const waits = next.status === 'waiting' || next.people.some((p) => p.role === 'responsible' || p.role === 'waiting_on');
  next.waitingSince = waits ? (t.waitingSince ?? at) : null;
  return next;
}

function descendants(d: Data, ids: string[]): string[] {
  const out = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of d.tasks.values()) {
      if (t.parentId != null && out.has(String(canon(d, t.parentId))) && !out.has(String(t.id))) { out.add(String(t.id)); grew = true; }
    }
  }
  return [...out];
}

const setTask = (d: Data, t: Task) => { d.tasks.set(String(t.id), t); };

// ── tasks tied to appointments, as the server does it (server/calendar/propagate.ts) ──

const linkSettled = (d: Data, l: TaskLink, ev: CalEvent | undefined, at: string, decided = false) => {
  const t = ev ? eventTimes(ev) : { start: null, end: null };
  d.links.set(String(l.id), { ...l, appliedStart: t.start, appliedEnd: t.end, appliedStatus: !ev || ev.deletedAt ? 'cancelled' : ev.status, ...(decided ? { decidedAt: at } : {}), updatedAt: at });
};

/** An appointment changed: each task tied to it follows its link (moved when set to; cancelled or untied as it says); the rest wait as questions. */
function followLinks(d: Data, eventRef: Ref, at: string, ctx?: WindowCtx) {
  const ev = find(d, d.events, eventRef);
  if (!ev || !ctx) return;
  for (const l of [...d.links.values()]) {
    if (l.deletedAt || !sameRef(d, l.eventId, ev.id)) continue;
    const t = find(d, d.tasks, l.taskId);
    if (!t) continue;
    const dec = decide(l, t, ev, ctx.zone);
    if (dec.kind === 'none' || (dec.kind === 'move' && !dec.auto) || (dec.kind === 'cancelled' && dec.action === 'ask')) continue;
    if (dec.kind === 'move') setTask(d, changed(d, t, dec.changes as TaskChanges, at));
    if (dec.kind === 'cancelled' && dec.action === 'cancel') setTask(d, changed(d, t, { status: 'canceled' }, at));
    if (dec.kind === 'cancelled' && dec.action === 'unlink') { d.links.set(String(l.id), { ...l, deletedAt: at, updatedAt: at }); continue; }
    linkSettled(d, l, ev, at);
  }
}

/** You set a task's date yourself: links that move that date never move it again (server: pinLinks). */
function pinLinks(d: Data, t: Task, changes: TaskChanges, at: string) {
  const keys = Object.keys(changes);
  const dates = [keys.some((k) => k === 'scheduledDate' || k === 'scheduledTime') ? 'scheduled' : '', keys.some((k) => k === 'deadlineDate' || k === 'deadlineTime') ? 'deadline' : '',
    keys.some((k) => k === 'availableDate' || k === 'availableTime') ? 'available' : ''].filter(Boolean);
  if (!dates.length) return;
  for (const l of d.links.values()) {
    if (!l.deletedAt && !l.pinnedAt && sameRef(d, l.taskId, t.id) && l.moves.some((m) => dates.includes(m))) d.links.set(String(l.id), { ...l, pinnedAt: at, updatedAt: at });
  }
}

/** A suggestion's key here: its kind and subjects, each row named by its server id once known (as the server names it). */
export function suggestionKeyOf(d: Data, s: SuggestionRef): string {
  return `${s.kind}|${s.subjects.map((x) => {
    const i = x.indexOf(':');
    const rest = x.slice(i + 1);
    return isLocalRef(rest) ? `${x.slice(0, i)}:${String(canon(d, rest))}` : x;
  }).join('|')}`;
}

function setSuggestion(d: Data, s: SuggestionRef, values: Partial<SuggestionState>, at: string) {
  const key = suggestionKeyOf(d, s);
  const cur = d.suggestions.get(key) ?? { key, kind: s.kind, fingerprint: s.fingerprint, state: 'open', until: null, feedback: null, note: '', updatedAt: at };
  d.suggestions.set(key, { ...cur, ...values, updatedAt: at });
}

function withChecklist(t: Task, list: ChecklistItem[]): Task {
  return { ...t, checklist: [...list].sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)) };
}

export function apply(d: Data, op: Op, at: string, ctx?: WindowCtx): void {
  const task = (ref: Ref) => find(d, d.tasks, ref);
  if (applyRoutineOp(d, op, at, ctx)) return;
  switch (op.type) {
    case 'task.create': {
      if (d.keys.has(op.key)) return;
      const t = newTask(d, op.key, op.fields, at);
      setTask(d, t);
      d.keys.set(op.key, String(t.id));
      addTags(d, t.tags);
      return;
    }
    case 'task.bulkCreate': {
      for (const item of op.items) {
        if (d.keys.has(item.key)) continue;
        const fields = item.parentKey ? { ...item.fields, parentId: `k:${item.parentKey}` as Ref } : item.fields;
        const t = newTask(d, item.key, fields, at, 'bulk');
        setTask(d, t);
        d.keys.set(item.key, String(t.id));
        addTags(d, t.tags);
      }
      return;
    }
    case 'task.update':
    case 'task.bulkUpdate': {
      const refs = op.type === 'task.update' ? [op.ref] : op.refs;
      for (const ref of refs) {
        const t = task(ref);
        if (!t || t.deletedAt) continue;
        setTask(d, changed(d, t, op.changes, at));
        pinLinks(d, t, op.changes, at);
        addTags(d, op.changes.tags);
        if (op.type === 'task.update' && op.completeSubtasks && op.changes.status && TERMINAL.has(op.changes.status)) {
          for (const s of d.tasks.values()) {
            if (sameRef(d, s.parentId, t.id) && !s.deletedAt && !s.completedAt) setTask(d, { ...s, status: op.changes.status, completedAt: at });
          }
        }
      }
      return;
    }
    case 'task.updateEach': {
      for (const item of op.items) {
        const t = task(item.ref);
        if (!t || t.deletedAt) continue;
        setTask(d, changed(d, t, item.changes, at));
        addTags(d, item.changes.tags);
      }
      return;
    }
    case 'task.delete': {
      const ids = op.refs.map((r) => task(r)).filter((t): t is Task => !!t).map((t) => String(t.id));
      for (const id of descendants(d, ids)) { const t = d.tasks.get(id)!; if (!t.deletedAt) setTask(d, { ...t, deletedAt: at }); }
      return;
    }
    case 'task.restore': {
      for (const r of op.refs) { const t = task(r); if (t?.deletedAt) setTask(d, { ...t, deletedAt: null }); }
      return;
    }
    case 'checklist.add': {
      const t = task(op.taskRef);
      if (!t || d.keys.has(op.key)) return;
      setTask(d, withChecklist(t, [...t.checklist, { id: `k:${op.key}`, key: op.key, text: op.text, done: false, rank: op.rank }]));
      d.keys.set(op.key, `k:${op.key}`);
      return;
    }
    case 'checklist.update': {
      const t = task(op.taskRef);
      if (!t) return;
      const target = String(canon(d, op.ref));
      setTask(d, withChecklist(t, t.checklist.map((i) => (String(i.id) === target || (isLocalRef(op.ref) && i.key === op.ref.slice(2)) ? { ...i, ...op.changes } : i))));
      return;
    }
    case 'checklist.delete': {
      const t = task(op.taskRef);
      if (!t) return;
      const target = String(canon(d, op.ref));
      setTask(d, { ...t, checklist: t.checklist.filter((i) => !(String(i.id) === target || (isLocalRef(op.ref) && i.key === op.ref.slice(2)))) });
      return;
    }
    case 'dependency.add':
    case 'dependency.remove': {
      const t = task(op.taskRef);
      if (!t) return;
      const dep = canon(d, op.dependsOnRef);
      const rest = t.dependsOn.filter((x) => String(canon(d, x)) !== String(dep));
      setTask(d, { ...t, dependsOn: op.type === 'dependency.add' ? [...rest, dep] : rest });
      return;
    }
    case 'project.create': {
      if (d.keys.has(op.key)) return;
      const f = op.fields;
      const p: Project = {
        id: `k:${op.key}`, key: op.key, name: f.name ?? 'Project', areaId: canon(d, f.areaId ?? null), status: f.status ?? 'active', outcome: f.outcome ?? '',
        startDate: f.startDate ?? null, deadlineDate: f.deadlineDate ?? null, rank: f.rank ?? rankBetween(lastRank(d.projects.values()), null), sections: [], completedAt: null,
        archivedAt: f.archived ? at : null, health: f.health ?? null, fieldIds: (f.fieldIds ?? []).map((x) => canon(d, x)), templateId: null, templateVersion: null, attachments: [],
        deletedAt: null, updatedAt: at,
      };
      d.projects.set(String(p.id), p);
      d.keys.set(op.key, String(p.id));
      return;
    }
    case 'project.update': {
      const p = find(d, d.projects, op.ref);
      if (!p) return;
      const { archived, fieldIds, ...rest } = op.changes;
      const next: Project = { ...p, ...rest, areaId: rest.areaId !== undefined ? canon(d, rest.areaId) : p.areaId, updatedAt: at } as Project;
      if (fieldIds) next.fieldIds = fieldIds.map((x) => canon(d, x));
      if (rest.status) next.completedAt = rest.status === 'done' ? at : null;
      if (archived !== undefined && archived !== !!p.archivedAt) next.archivedAt = archived ? at : null;
      d.projects.set(String(p.id), next);
      // a recurring project finished: its occurrence is done too
      if (rest.status === 'done') for (const t of d.tasks.values()) if (sameRef(d, t.spawnedProjectId, p.id) && !t.completedAt) setTask(d, { ...t, status: 'done', completedAt: at });
      return;
    }
    case 'project.delete': {
      const p = find(d, d.projects, op.ref);
      if (!p) return;
      d.projects.set(String(p.id), { ...p, deletedAt: at });
      const ids = [...d.tasks.values()].filter((t) => sameRef(d, t.projectId, p.id) && !t.deletedAt).map((t) => String(t.id));
      for (const id of descendants(d, ids)) { const t = d.tasks.get(id)!; if (!t.deletedAt) setTask(d, { ...t, deletedAt: at }); }
      return;
    }
    case 'section.create': {
      const p = find(d, d.projects, op.projectRef);
      if (!p || d.keys.has(op.key)) return;
      const s = { id: `k:${op.key}` as Ref, key: op.key, name: op.fields.name ?? 'Section', rank: op.fields.rank ?? rankBetween(lastRank(p.sections), null) };
      d.projects.set(String(p.id), { ...p, sections: [...p.sections, s].sort((a, b) => (a.rank < b.rank ? -1 : 1)) });
      d.keys.set(op.key, String(s.id));
      return;
    }
    case 'section.update':
    case 'section.delete': {
      const p = find(d, d.projects, op.projectRef);
      if (!p) return;
      const target = String(canon(d, op.ref));
      if (op.type === 'section.update') {
        d.projects.set(String(p.id), { ...p, sections: p.sections.map((s) => (String(s.id) === target ? { ...s, ...op.changes } : s)).sort((a, b) => (a.rank < b.rank ? -1 : 1)) });
      } else {
        d.projects.set(String(p.id), { ...p, sections: p.sections.filter((s) => String(s.id) !== target) });
        for (const t of d.tasks.values()) if (t.sectionId != null && String(canon(d, t.sectionId)) === target) setTask(d, { ...t, sectionId: null });
      }
      return;
    }
    case 'area.create': {
      if (d.keys.has(op.key)) return;
      const a: Area = {
        id: `k:${op.key}`, key: op.key, name: op.fields.name ?? 'Area', color: op.fields.color ?? '#9D89EF', rank: op.fields.rank ?? rankBetween(lastRank(d.areas.values()), null),
        standard: op.fields.standard ?? '', reviewEveryDays: op.fields.reviewEveryDays ?? null, lastReviewedAt: null, archivedAt: null, deletedAt: null, updatedAt: at,
      };
      d.areas.set(String(a.id), a);
      d.keys.set(op.key, String(a.id));
      return;
    }
    case 'area.update': {
      const a = find(d, d.areas, op.ref);
      if (!a) return;
      const { archived, ...rest } = op.changes;
      d.areas.set(String(a.id), { ...a, ...rest, archivedAt: archived === undefined ? a.archivedAt : archived ? at : null, updatedAt: at });
      return;
    }
    case 'area.reviewed': {
      const a = find(d, d.areas, op.ref);
      if (a) d.areas.set(String(a.id), { ...a, lastReviewedAt: at, updatedAt: at });
      return;
    }
    case 'area.delete': {
      const a = find(d, d.areas, op.ref);
      if (a) d.areas.set(String(a.id), { ...a, deletedAt: at });
      return;
    }
    case 'person.create': {
      if (d.keys.has(op.key)) return;
      const f = op.fields;
      const p: Person = {
        id: `k:${op.key}`, key: op.key, name: f.name ?? 'Someone', isSelf: false, relationship: f.relationship ?? '', preferredChannel: f.preferredChannel ?? null,
        category: f.category ?? null, about: f.about ?? '', keepInTouchDays: f.keepInTouchDays ?? null, contacts: f.contacts ?? [], archivedAt: null, deletedAt: null, updatedAt: at,
      };
      d.people.set(String(p.id), p);
      d.keys.set(op.key, String(p.id));
      return;
    }
    case 'person.update': {
      const p = find(d, d.people, op.ref);
      if (!p) return;
      const { archived, ...rest } = op.changes;
      d.people.set(String(p.id), { ...p, ...rest, archivedAt: archived === undefined ? p.archivedAt : archived ? at : null, updatedAt: at });
      return;
    }
    case 'note.create': {
      if (d.keys.has(op.key)) return;
      const f = op.fields;
      const n: Note = {
        id: `k:${op.key}`, key: op.key, personId: canon(d, f.personId ?? null), taskId: canon(d, f.taskId ?? null), projectId: canon(d, f.projectId ?? null),
        kind: f.kind ?? 'note', body: (f.body ?? '').trim(), notedAt: f.notedAt ?? at, createdAt: at, updatedAt: at, deletedAt: null,
      };
      d.notes.set(String(n.id), n);
      d.keys.set(op.key, String(n.id));
      return;
    }
    case 'note.update': {
      const n = find(d, d.notes, op.ref);
      if (!n) return;
      const c = op.changes;
      d.notes.set(String(n.id), {
        ...n, ...(c.body !== undefined ? { body: c.body.trim() } : {}), ...(c.kind ? { kind: c.kind } : {}), ...(c.notedAt ? { notedAt: c.notedAt } : {}),
        personId: c.personId !== undefined ? canon(d, c.personId) : n.personId, taskId: c.taskId !== undefined ? canon(d, c.taskId) : n.taskId,
        projectId: c.projectId !== undefined ? canon(d, c.projectId) : n.projectId, updatedAt: at,
      });
      return;
    }
    case 'note.delete': {
      const n = find(d, d.notes, op.ref);
      if (n) d.notes.set(String(n.id), { ...n, deletedAt: at });
      return;
    }
    case 'task.followedUp': {
      const t = find(d, d.tasks, op.taskRef);
      if (!t) return;
      const person = op.personRef ?? t.people.find((p) => p.role === 'responsible' || p.role === 'waiting_on')?.personId ?? t.people.find((p) => p.role !== 'involved')?.personId ?? null;
      if (!d.keys.has(op.noteKey)) {
        const n: Note = { id: `k:${op.noteKey}`, key: op.noteKey, personId: canon(d, person), taskId: t.id, projectId: null, kind: 'follow_up', body: op.note?.trim() || FOLLOWED_UP, notedAt: at, createdAt: at, updatedAt: at, deletedAt: null };
        d.notes.set(String(n.id), n);
        d.keys.set(op.noteKey, String(n.id));
      }
      setTask(d, { ...t, followUpDate: op.next, updatedAt: at });
      return;
    }
    case 'view.create': {
      if (d.keys.has(op.key)) return;
      const f = op.fields;
      const v: SavedView = {
        id: `k:${op.key}`, key: op.key, name: f.name ?? 'View', query: f.query ?? '', groupBy: f.groupBy ?? 'none', sort: f.sort ?? 'smart', pinned: f.pinned ?? !f.projectId,
        rank: f.rank ?? rankBetween(lastRank(d.views.values()), null), layout: f.layout ?? 'list', projectId: canon(d, f.projectId ?? null), options: f.options ?? {}, deletedAt: null, updatedAt: at,
      };
      d.views.set(String(v.id), v);
      d.keys.set(op.key, String(v.id));
      return;
    }
    case 'view.update': {
      const v = find(d, d.views, op.ref);
      if (v) d.views.set(String(v.id), { ...v, ...op.changes, ...(op.changes.projectId !== undefined ? { projectId: canon(d, op.changes.projectId) } : {}), updatedAt: at });
      return;
    }
    // ── the calendar ──
    case 'event.create': {
      if (d.keys.has(op.key)) return;
      const f = op.fields;
      const local = [...d.calendars.values()].find((c) => c.source === 'local' && !c.deletedAt);
      const calendarId = canon(d, f.calendarId ?? local?.id ?? `k:${LOCAL_CALENDAR_KEY}`);
      if (!local && !f.calendarId) {
        const cal: Calendar = { id: `k:${LOCAL_CALENDAR_KEY}`, key: LOCAL_CALENDAR_KEY, source: 'local', accountEmail: null, externalId: null, name: 'Appointments', color: null, tz: null,
          accessRole: null, selected: true, shown: true, countsAsBusy: true, isWriteTarget: false, syncedAt: null, syncError: null, deletedAt: null, updatedAt: at };
        d.calendars.set(String(cal.id), cal);
        d.keys.set(LOCAL_CALENDAR_KEY, String(cal.id));
      }
      const allDay = f.allDay ?? false;
      const start = f.startAt ?? null;
      const e: CalEvent = {
        id: `k:${op.key}`, key: op.key, calendarId, externalId: null, recurringEventId: null, originalStart: null, title: f.title, description: f.description ?? '', location: f.location ?? '',
        allDay, startAt: allDay ? null : start, endAt: allDay ? null : f.endAt ?? (start ? new Date(Date.parse(start) + 3_600_000).toISOString() : null),
        startDate: allDay ? f.startDate ?? null : null, endDate: allDay ? f.endDate ?? (f.startDate ? addDays(f.startDate, 1) : null) : null, tz: f.tz ?? null,
        status: f.status ?? 'confirmed', transparency: allDay ? 'transparent' : 'opaque', isAppointment: true, blockKey: null, htmlLink: null, deletedAt: null, updatedAt: at,
      };
      d.events.set(String(e.id), e);
      d.keys.set(op.key, String(e.id));
      return;
    }
    case 'event.update': {
      const e = find(d, d.events, op.ref);
      if (!e) return;
      const ch = op.changes;
      const next: CalEvent = { ...e, updatedAt: at };
      for (const k of ['title', 'description', 'location', 'status', 'tz'] as const) if (ch[k] !== undefined) (next as unknown as Record<string, unknown>)[k] = ch[k];
      if (ch.allDay !== undefined) { if (ch.allDay !== e.allDay) next.transparency = ch.allDay ? 'transparent' : 'opaque'; next.allDay = ch.allDay; }
      if (next.allDay) {
        if (ch.startDate !== undefined) next.startDate = ch.startDate;
        if (ch.endDate !== undefined) next.endDate = ch.endDate;
        if (next.startDate && (!next.endDate || next.endDate <= next.startDate)) next.endDate = addDays(next.startDate, 1);
        next.startAt = null; next.endAt = null;
      } else {
        const len = e.startAt && e.endAt ? Date.parse(e.endAt) - Date.parse(e.startAt) : 3_600_000;
        if (ch.startAt !== undefined) next.startAt = ch.startAt;
        next.endAt = ch.endAt ?? (ch.startAt && next.startAt ? new Date(Date.parse(next.startAt) + len).toISOString() : next.endAt);
        next.startDate = null; next.endDate = null;
      }
      d.events.set(String(e.id), next);
      followLinks(d, e.id, at, ctx);
      return;
    }
    case 'event.delete': {
      const e = find(d, d.events, op.ref);
      if (e) { d.events.set(String(e.id), { ...e, deletedAt: at, updatedAt: at }); followLinks(d, e.id, at, ctx); }
      return;
    }
    case 'event.mark': {
      const e = find(d, d.events, op.ref);
      if (e) d.events.set(String(e.id), { ...e, isAppointment: op.appointment, updatedAt: at });
      return;
    }
    case 'link.create': {
      if (d.keys.has(op.key)) return;
      const ev = find(d, d.events, op.eventRef);
      const t = ev ? eventTimes(ev) : { start: null, end: null };
      const f = op.fields;
      const l: TaskLink = {
        id: `k:${op.key}`, key: op.key, taskId: canon(d, op.taskRef), eventId: canon(d, op.eventRef), relation: f.relation ?? 'prep', anchor: f.anchor ?? (f.relation === 'followup' ? 'end' : 'start'),
        offset: f.offset ?? { kind: 'none' }, moves: f.moves ?? ['scheduled'], onMove: f.onMove ?? 'ask', onCancel: f.onCancel ?? 'ask', appliedStart: t.start, appliedEnd: t.end,
        appliedStatus: ev?.status ?? null, pinnedAt: null, decidedAt: null, deletedAt: null, updatedAt: at,
      };
      d.links.set(String(l.id), l);
      d.keys.set(op.key, String(l.id));
      if (ev && !ev.isAppointment) d.events.set(String(ev.id), { ...ev, isAppointment: true, updatedAt: at });
      // dated from it now, as asked
      const task = find(d, d.tasks, op.taskRef);
      const want = op.apply && ev && ctx ? linkDates(l, ev, ctx.zone) : null;
      if (task && want) setTask(d, changed(d, task, want as TaskChanges, at));
      return;
    }
    case 'link.update': {
      const l = find(d, d.links, op.ref);
      if (l) d.links.set(String(l.id), { ...l, ...op.changes, ...(op.apply ? { pinnedAt: null } : {}), updatedAt: at });
      return;
    }
    case 'link.delete': {
      const l = find(d, d.links, op.ref);
      if (l) d.links.set(String(l.id), { ...l, deletedAt: at, updatedAt: at });
      return;
    }
    case 'link.decide': {
      const l = find(d, d.links, op.ref);
      if (!l) return;
      if (op.action === 'unlink') { d.links.set(String(l.id), { ...l, deletedAt: at, updatedAt: at }); return; }
      const ev = find(d, d.events, l.eventId);
      const task = find(d, d.tasks, l.taskId);
      if (op.action === 'move' && task && ctx) {
        const dec = decide({ ...l, onMove: 'auto' }, task, ev ?? null, ctx.zone);
        if (dec.kind === 'move') setTask(d, changed(d, task, dec.changes as TaskChanges, at));
      }
      if (op.action === 'cancel' && task && !TERMINAL.has(task.status)) setTask(d, changed(d, task, { status: 'canceled' }, at));
      linkSettled(d, l, ev, at, true);
      return;
    }
    case 'block.create': {
      if (d.keys.has(op.key)) return;
      const b: TimeBlock = {
        id: `k:${op.key}`, key: op.key, taskId: canon(d, op.taskRef), startAt: op.fields.startAt, endAt: op.fields.endAt, doneAt: null,
        remoteState: d.google?.status === 'connected' && d.google.canWrite ? 'pending' : 'none', remoteError: null, remoteStart: null, remoteEnd: null, deletedAt: null, updatedAt: at,
      };
      d.blocks.set(String(b.id), b);
      d.keys.set(op.key, String(b.id));
      return;
    }
    case 'block.update': {
      const b = find(d, d.blocks, op.ref);
      if (b) d.blocks.set(String(b.id), { ...b, startAt: op.changes.startAt, endAt: op.changes.endAt, remoteState: b.remoteState === 'none' ? 'none' : 'pending', updatedAt: at });
      return;
    }
    case 'block.delete': {
      const b = find(d, d.blocks, op.ref);
      if (b) d.blocks.set(String(b.id), { ...b, deletedAt: at, updatedAt: at });
      return;
    }
    case 'block.done': {
      const b = find(d, d.blocks, op.ref);
      if (!b) return;
      d.blocks.set(String(b.id), { ...b, doneAt: op.done ? at : null, updatedAt: at });
      const t = find(d, d.tasks, b.taskId);
      const mins = Math.round((Date.parse(b.endAt) - Date.parse(b.startAt)) / 60_000);
      if (t && op.record && op.done && !b.doneAt) setTask(d, { ...t, trackedMin: t.trackedMin + mins });
      return;
    }
    case 'block.resolve': {
      const b = find(d, d.blocks, op.ref);
      if (!b) return;
      d.blocks.set(String(b.id), op.keep === 'google' && b.remoteStart && b.remoteEnd
        ? { ...b, startAt: b.remoteStart, endAt: b.remoteEnd, remoteState: 'synced', remoteStart: null, remoteEnd: null, updatedAt: at }
        : { ...b, remoteState: 'pending', remoteStart: null, remoteEnd: null, updatedAt: at });
      return;
    }
    case 'calendar.update': {
      const c = find(d, d.calendars, op.ref);
      if (c) d.calendars.set(String(c.id), { ...c, ...op.changes, color: op.changes.color !== undefined ? op.changes.color : c.color, updatedAt: at });
      return;
    }
    case 'field.create': {
      if (d.keys.has(op.key)) return;
      const f: CustomField = {
        id: `k:${op.key}`, key: op.key, name: op.fields.name, type: op.fields.type, options: op.fields.options ?? {}, rank: op.fields.rank ?? rankBetween(lastRank(d.fields.values()), null),
        deletedAt: null, updatedAt: at,
      };
      d.fields.set(String(f.id), f);
      d.keys.set(op.key, String(f.id));
      return;
    }
    case 'field.update': {
      const f = find(d, d.fields, op.ref);
      if (f) d.fields.set(String(f.id), { ...f, ...op.changes, updatedAt: at });
      return;
    }
    case 'field.delete': {
      const f = find(d, d.fields, op.ref);
      if (f) d.fields.set(String(f.id), { ...f, deletedAt: at });
      return;
    }
    case 'template.create': {
      if (d.keys.has(op.key)) return;
      const t: Template = {
        id: `k:${op.key}`, key: op.key, name: op.fields.name, description: op.fields.description ?? '', kind: 'project', payload: withDefaults(op.fields.payload), version: 1,
        lastUsedAt: null, createdAt: at, updatedAt: at, deletedAt: null,
      };
      d.templates.set(String(t.id), t);
      d.keys.set(op.key, String(t.id));
      return;
    }
    case 'template.update': {
      const t = find(d, d.templates, op.ref);
      if (!t) return;
      d.templates.set(String(t.id), { ...t, ...op.changes, ...(op.changes.payload ? { payload: withDefaults(op.changes.payload), version: t.version + 1 } : {}), updatedAt: at });
      return;
    }
    case 'template.delete': {
      const t = find(d, d.templates, op.ref);
      if (t) d.templates.set(String(t.id), { ...t, deletedAt: at });
      return;
    }
    case 'template.instantiate': {
      const tpl = find(d, d.templates, op.templateRef);
      if (!tpl || d.keys.has(op.key)) return;
      makeProject(d, tpl, op.key, op.input, at);
      return;
    }
    case 'review.save': {
      const k = `${op.kind}:${op.period}`;
      const cur = d.reviews.get(k);
      const progress = { ...(cur?.progress ?? {}), ...(op.progress ?? {}), ...(op.progress?.priorities ? { priorities: op.progress.priorities.map((r) => canon(d, r)) } : {}) };
      d.reviews.set(k, {
        id: cur?.id ?? `k:${k}` as Ref, kind: op.kind, periodStart: op.period, step: op.step ?? cur?.step ?? '', progress, startedAt: cur?.startedAt ?? at,
        completedAt: op.completed === undefined ? cur?.completedAt ?? null : op.completed ? cur?.completedAt ?? at : null, updatedAt: at,
      });
      return;
    }
    case 'attachment.delete': {
      const target = String(canon(d, op.ref));
      const gone = (list: Task['attachments']) => list.filter((a) => String(a.id) !== target && !(isLocalRef(op.ref) && a.key === op.ref.slice(2)));
      for (const t of d.tasks.values()) if (t.attachments.some((a) => String(a.id) === target || (isLocalRef(op.ref) && a.key === op.ref.slice(2)))) setTask(d, { ...t, attachments: gone(t.attachments) });
      for (const p of d.projects.values()) if (p.attachments.some((a) => String(a.id) === target)) d.projects.set(String(p.id), { ...p, attachments: gone(p.attachments) });
      return;
    }
    case 'attachment.restore': return; // the server sends the task (or project) back with it
    case 'view.delete': {
      const v = find(d, d.views, op.ref);
      if (v) d.views.set(String(v.id), { ...v, deletedAt: at });
      return;
    }
    case 'nav.set': d.nav = op.nav; return;
    case 'setting.set': {
      const s = op.setting;
      d.settings = { ...d.settings, [s.key]: s.key === 'priorities' && s.value ? { ...s.value, refs: s.value.refs.map((r) => canon(d, r)) } : s.value };
      return;
    }
    case 'proposal.apply': {
      // what you approved, made here at once, step by step (the server does the same, as one batch)
      for (const sub of op.ops) apply(d, sub, at, ctx);
      if (op.suggestion) setSuggestion(d, op.suggestion, { state: 'accepted', until: null, fingerprint: op.suggestion.fingerprint }, at);
      return;
    }
    case 'suggestion.act': {
      const s = op.suggestion;
      if (op.action === 'dismiss') setSuggestion(d, s, { state: 'dismissed', until: null, fingerprint: s.fingerprint, ...(op.feedback ? { feedback: op.feedback } : {}) }, at);
      else if (op.action === 'snooze') setSuggestion(d, s, { state: 'snoozed', until: op.until ?? null, fingerprint: s.fingerprint }, at);
      else if (op.action === 'reopen') setSuggestion(d, s, { state: 'open', until: null }, at);
      else if (op.feedback) setSuggestion(d, s, { feedback: op.feedback }, at);
      return;
    }
    case 'undo': return; // only the server knows the whole batch; a preview stands in for it
    default: return;
  }
}

/** A template's steps with every default filled in, as the server stores them (an op carries them as you wrote them). */
function withDefaults(p: Template['payload']): Template['payload'] {
  const r = TemplatePayloadSchema.safeParse(p);
  return r.success ? r.data : p;
}

/** A project from a template, made here as the server will make it (the same keys, from planProject). */
function makeProject(d: Data, tpl: Template, key: string, input: Extract<Op, { type: 'template.instantiate' }>['input'], at: string) {
  const plan = planProject(tpl.payload, InstanceInputSchema.parse(input), key);
  const project: Project = {
    id: `k:${key}`, key, name: plan.name, areaId: canon(d, plan.areaId), status: 'active', outcome: plan.outcome, startDate: plan.startDate, deadlineDate: plan.deadlineDate,
    rank: rankBetween(lastRank(d.projects.values()), null), completedAt: null, archivedAt: null, health: null, fieldIds: plan.fieldIds.map((x) => canon(d, x)),
    templateId: tpl.id, templateVersion: tpl.version, attachments: [], deletedAt: null, updatedAt: at,
    sections: plan.sections.map((s) => ({ id: `k:${s.key}` as Ref, key: s.key, name: s.name, rank: s.rank })),
  };
  d.projects.set(String(project.id), project);
  d.keys.set(key, String(project.id));
  for (const s of plan.sections) d.keys.set(s.key, `k:${s.key}`);
  const people = (refs: Task['people']) => refs.filter((p) => !!find(d, d.people, p.personId));
  for (const t of plan.tasks) {
    const task = newTask(d, t.key, {
      ...t.fields, people: people(t.fields.people ?? []), status: 'open', projectId: project.id,
      sectionId: t.sectionKey ? (`k:${t.sectionKey}` as Ref) : null, parentId: t.parentKey ? (`k:${t.parentKey}` as Ref) : null,
    }, at, 'template');
    setTask(d, withChecklist({ ...task, dependsOn: t.dependsOn.map((k) => `k:${k}` as Ref) }, t.checklist.map((c) => ({ id: `k:${c.key}` as Ref, key: c.key, text: c.text, done: false, rank: c.rank }))));
    d.keys.set(t.key, String(task.id));
    addTags(d, task.tags);
  }
  d.templates.set(String(tpl.id), { ...tpl, lastUsedAt: at });
}

// ── routines, occurrences, progress and timers ────────────────────────────

/** A routine's occurrence rows. */
export function occurrenceRows(d: Data, routine: Routine): Task[] {
  return [...d.tasks.values()].filter((t) => t.kind === 'occurrence' && sameRef(d, t.routineId, routine.id));
}

function occurrenceRow(d: Data, routine: Routine, key: string): Task | undefined {
  return [...d.tasks.values()].find((t) => t.kind === 'occurrence' && t.occurrenceKey === key && sameRef(d, t.routineId, routine.id));
}

/** The occurrence's row, made here from the schedule if the server hasn't sent it yet (as the server does). */
function ensureOccurrence(d: Data, routine: Routine, key: string, at: string, ctx?: WindowCtx): Task | undefined {
  const have = occurrenceRow(d, routine, key);
  if (have) return have;
  if (!ctx || routine.deletedAt) return undefined;
  const p = planFor(routine, [...d.pauses.values()], occurrenceRows(d, routine), key, new Date(at), ctx);
  if (!p) return undefined;
  const t: Task = { ...plannedTask(routine, p, ctx.zone), createdAt: at, updatedAt: at, version: 0 };
  setTask(d, t);
  return t;
}

/** Progress toward a target: reaching it completes; a correction below it reopens. */
function withProgress(t: Task, amount: number, at: string): Task {
  const progress = Math.max(0, t.progress + amount);
  const next: Task = { ...t, progress };
  if (t.target && progress >= t.target && !TERMINAL.has(t.status)) { next.status = 'done'; next.completedAt = at; }
  else if (t.target && progress < t.target && t.status === 'done') { next.status = 'open'; next.completedAt = null; }
  return next;
}

/** Stop the running timer (unless it started after `at`: a late stop doesn't end a newer timer). Minutes are recorded, and count toward a duration target. */
function stopTimer(d: Data, at: string) {
  if (!d.timer || Date.parse(d.timer.startedAt) > Date.parse(at)) return;
  const t = find(d, d.tasks, d.timer.taskId);
  const minutes = Math.round((Date.parse(at) - Date.parse(d.timer.startedAt)) / 60_000);
  if (t && !t.deletedAt && minutes > 0) {
    const counted = { ...t, trackedMin: t.trackedMin + minutes };
    setTask(d, t.measure === 'duration' && t.target ? withProgress(counted, minutes, at) : counted);
  }
  d.timer = null;
}

const DAY_FIELDS = ['groupId', 'areaId', 'projectId'] as const;

/** After a schedule change: pending occurrences from `from` (to `until`) follow it, as the server's reconcile does. */
function reconcileLocal(d: Data, r: Routine, from: string, until: string | null, at: string, ctx: WindowCtx | undefined, keep: string[] = []) {
  if (!ctx) return;
  for (const t of occurrenceRows(d, r)) {
    const date = t.occurrenceKey?.startsWith('g:') ? t.occurrenceKey.slice(2) : t.scheduledDate ?? '';
    if (t.completedAt || t.deletedAt || t.detached || date < from || (until && date >= until)) continue;
    if (t.windowEnd && Date.parse(t.windowEnd) <= Date.parse(at)) continue;
    const p = planFor(r, [...d.pauses.values()], occurrenceRows(d, r), t.occurrenceKey!, new Date(at), ctx);
    if (p) setTask(d, { ...t, windowStart: p.window.start.toISOString(), windowEnd: p.window.end?.toISOString() ?? null, slotLabel: p.slot.label });
    else if (keep.includes(t.occurrenceKey!)) setTask(d, { ...t, ...NOT_AN_OCCURRENCE, status: 'open' });
    else setTask(d, { ...t, status: 'canceled', completedAt: at });
  }
}

/** Applies a routine-side op and returns true; false for any other op. */
function applyRoutineOp(d: Data, op: Op, at: string, ctx?: WindowCtx): boolean {
  const routine = (ref: Ref) => find(d, d.routines, ref);
  const putRoutine = (r: Routine) => { d.routines.set(String(r.id), r); };
  switch (op.type) {
    case 'routine.create': {
      if (d.keys.has(op.key)) return true;
      const f = op.fields;
      const r: Routine = {
        id: `k:${op.key}`, key: op.key, title: f.title ?? 'Routine', description: f.description ?? '', groupId: canon(d, f.groupId ?? null),
        areaId: canon(d, f.areaId ?? null), projectId: canon(d, f.projectId ?? null), preset: f.preset ?? 'custom', status: f.status ?? 'active',
        priority: f.priority ?? 'normal', necessity: f.necessity ?? 'must', channel: f.channel ?? null, missedPolicy: f.missedPolicy ?? 'expire',
        template: f.template ?? {}, estimateMin: f.estimateMin ?? null, notify: f.notify ?? null, lastCompletedAt: null, lastOccurrence: null,
        personId: canon(d, f.personId ?? null), prepFor: canon(d, f.prepFor ?? null), originDate: f.originDate ?? null,
        creates: f.creates ?? 'task', templateId: canon(d, f.templateId ?? null), carryCap: f.carryCap ?? null,
        rules: [{ id: `k:${op.ruleKey}`, key: op.ruleKey, layer: 'base', effectiveFrom: op.rule.startDate, effectiveUntil: null, spec: op.rule }],
        rank: f.rank ?? rankBetween(lastRank(d.routines.values()), null), createdAt: at, updatedAt: at, deletedAt: null, version: 0,
      };
      putRoutine(r);
      d.keys.set(op.key, String(r.id));
      d.keys.set(op.ruleKey, `k:${op.ruleKey}`);
      return true;
    }
    case 'routine.update': {
      const r = routine(op.ref);
      if (!r) return true;
      const next = { ...r, ...op.changes, updatedAt: at } as Routine;
      for (const k of DAY_FIELDS) if (op.changes[k] !== undefined) next[k] = canon(d, op.changes[k] ?? null);
      if (op.changes.personId !== undefined) next.personId = canon(d, op.changes.personId);
      if (op.changes.prepFor !== undefined) next.prepFor = canon(d, op.changes.prepFor);
      if (op.changes.templateId !== undefined) next.templateId = canon(d, op.changes.templateId);
      putRoutine(next);
      if (op.changes.status === 'ended') {
        for (const t of occurrenceRows(d, r)) if (!t.completedAt && !t.deletedAt && (!t.windowEnd || Date.parse(t.windowEnd) > Date.parse(at))) setTask(d, { ...t, status: 'canceled', completedAt: at });
      }
      return true;
    }
    case 'routine.reschedule': {
      const r = routine(op.ref);
      if (!r) return true;
      const rules = r.rules.flatMap((v) => v.layer !== 'base' ? [v] : v.effectiveFrom >= op.from ? [] : !v.effectiveUntil || v.effectiveUntil > op.from ? [{ ...v, effectiveUntil: op.from }] : [v]);
      const next: Routine = { ...r, rules: [...rules, { id: `k:${op.ruleKey}`, key: op.ruleKey, layer: 'base', effectiveFrom: op.from, effectiveUntil: null, spec: op.rule }], updatedAt: at };
      putRoutine(next);
      d.keys.set(op.ruleKey, `k:${op.ruleKey}`);
      reconcileLocal(d, next, op.from, null, at, ctx, op.keepAsTasks);
      return true;
    }
    case 'routine.exception': {
      const r = routine(op.ref);
      if (!r) return true;
      const next: Routine = { ...r, rules: [...r.rules, { id: `k:${op.ruleKey}`, key: op.ruleKey, layer: 'override', effectiveFrom: op.from, effectiveUntil: op.until, spec: op.rule }], updatedAt: at };
      putRoutine(next);
      d.keys.set(op.ruleKey, `k:${op.ruleKey}`);
      reconcileLocal(d, next, op.from, op.until, at, ctx);
      return true;
    }
    case 'routine.exceptionRemove': {
      const r = routine(op.ref);
      if (!r) return true;
      const target = String(canon(d, op.versionRef));
      const gone = r.rules.find((v) => String(v.id) === target || (isLocalRef(op.versionRef) && v.key === op.versionRef.slice(2)));
      if (!gone) return true;
      const next: Routine = { ...r, rules: r.rules.filter((v) => v !== gone), updatedAt: at };
      putRoutine(next);
      reconcileLocal(d, next, gone.effectiveFrom, gone.effectiveUntil, at, ctx);
      return true;
    }
    case 'routine.delete': {
      const r = routine(op.ref);
      if (!r) return true;
      // an important date's prep goes with it
      for (const x of [r, ...[...d.routines.values()].filter((p) => !p.deletedAt && sameRef(d, p.prepFor, r.id))]) {
        putRoutine({ ...x, deletedAt: at });
        for (const t of occurrenceRows(d, x)) if (!t.completedAt && !t.deletedAt) setTask(d, { ...t, deletedAt: at });
      }
      return true;
    }
    case 'group.create': {
      if (d.keys.has(op.key)) return true;
      const g: RoutineGroup = { id: `k:${op.key}`, key: op.key, name: op.fields.name ?? 'Group', color: op.fields.color ?? null, rank: op.fields.rank ?? rankBetween(lastRank(d.groups.values()), null), deletedAt: null, updatedAt: at };
      d.groups.set(String(g.id), g);
      d.keys.set(op.key, String(g.id));
      return true;
    }
    case 'group.update': {
      const g = find(d, d.groups, op.ref);
      if (g) d.groups.set(String(g.id), { ...g, ...op.changes, updatedAt: at });
      return true;
    }
    case 'group.delete': {
      const g = find(d, d.groups, op.ref);
      if (g) d.groups.set(String(g.id), { ...g, deletedAt: at });
      return true;
    }
    case 'pause.create': {
      if (d.keys.has(op.key)) return true;
      const f = op.fields;
      const p: RoutinePause = {
        id: `k:${op.key}`, key: op.key, routineId: canon(d, op.routineRef), groupId: canon(d, op.groupRef), startsOn: f.startsOn, endsOn: f.endsOn,
        reason: f.reason ?? '', exceptRoutines: (f.exceptRoutines ?? []).map((x) => canon(d, x)), deletedAt: null, updatedAt: at,
      };
      d.pauses.set(String(p.id), p);
      d.keys.set(op.key, String(p.id));
      // open occurrences in it that would expire anyway close as skipped (as the server does)
      for (const r of d.routines.values()) {
        const covered = p.routineId != null ? sameRef(d, p.routineId, r.id) : p.groupId != null ? sameRef(d, p.groupId, r.groupId) : !p.exceptRoutines.some((x) => sameRef(d, x, r.id));
        if (!covered || r.missedPolicy !== 'expire') continue;
        for (const t of occurrenceRows(d, r)) {
          if (!t.completedAt && !t.deletedAt && t.scheduledDate && t.scheduledDate >= p.startsOn && t.scheduledDate <= p.endsOn) setTask(d, { ...t, status: 'skipped', completedAt: at });
        }
      }
      return true;
    }
    case 'pause.update': {
      const p = find(d, d.pauses, op.ref);
      if (p) d.pauses.set(String(p.id), { ...p, ...op.changes, exceptRoutines: op.changes.exceptRoutines ? op.changes.exceptRoutines.map((x) => canon(d, x)) : p.exceptRoutines, updatedAt: at });
      return true;
    }
    case 'pause.delete': {
      const p = find(d, d.pauses, op.ref);
      if (p) d.pauses.set(String(p.id), { ...p, deletedAt: at });
      return true;
    }
    case 'occurrence.act': {
      const r = routine(op.occurrence.routineRef);
      if (!r) return true;
      const t = ensureOccurrence(d, r, op.occurrence.key, at, ctx);
      if (!t || t.deletedAt) return true;
      switch (op.action) {
        case 'done':
          if (t.status !== 'done') { setTask(d, { ...t, status: 'done', completedAt: at }); putRoutine({ ...r, lastCompletedAt: at }); }
          break;
        case 'skip':
          if (!TERMINAL.has(t.status)) setTask(d, { ...t, status: 'skipped', completedAt: at });
          break;
        case 'reopen':
          if (TERMINAL.has(t.status)) setTask(d, { ...t, status: 'open', completedAt: null });
          break;
        case 'progress':
          if (op.amount) setTask(d, withProgress(t, op.amount, at));
          break;
        case 'keep':
        case 'edit': {
          const ch = op.changes ?? {};
          const next: Task = op.action === 'keep' ? { ...t, decidedAt: at, detached: t.detached || Object.keys(ch).length > 0 } : { ...t, detached: true };
          if (ch.title) next.title = ch.title;
          if (ch.description !== undefined) next.description = ch.description;
          if ((ch.scheduledDate || ch.scheduledTime) && ctx) {
            const date = ch.scheduledDate ?? t.scheduledDate ?? logicalDate(new Date(at), ctx.zone, ctx.rollover);
            const time = ch.scheduledTime ?? t.scheduledTime;
            const was = t.scheduledDate ? resolve(t.scheduledDate, t.scheduledTime ?? ctx.rollover, ctx.zone).getTime() : Date.parse(t.windowStart ?? at);
            const delta = resolve(date, time ?? ctx.rollover, ctx.zone).getTime() - was;
            next.scheduledDate = date;
            next.scheduledTime = time;
            if (t.windowStart) next.windowStart = new Date(Date.parse(t.windowStart) + delta).toISOString();
            if (t.windowEnd) next.windowEnd = new Date(Date.parse(t.windowEnd) + delta).toISOString();
          }
          setTask(d, next);
          break;
        }
      }
      return true;
    }
    case 'progress.add': {
      const t = find(d, d.tasks, op.taskRef);
      if (t && !t.deletedAt) setTask(d, withProgress(t, op.amount, at));
      return true;
    }
    case 'timer.start': {
      if (d.timer && Date.parse(d.timer.startedAt) > Date.parse(at)) return true; // a newer timer wins
      stopTimer(d, at);
      let t: Task | undefined;
      if (op.occurrence) { const r = routine(op.occurrence.routineRef); t = r ? ensureOccurrence(d, r, op.occurrence.key, at, ctx) : undefined; }
      else if (op.taskRef !== null) t = find(d, d.tasks, op.taskRef);
      if (t) d.timer = { id: 0, taskId: t.id, startedAt: at };
      return true;
    }
    case 'timer.stop': {
      const meant = op.taskRef != null ? find(d, d.tasks, op.taskRef) : undefined;
      if (op.taskRef != null && (!d.timer || !meant || !sameRef(d, d.timer.taskId, meant.id))) return true;
      stopTimer(d, at);
      return true;
    }
    case 'time.add': {
      const t = find(d, d.tasks, op.taskRef);
      if (!t || t.deletedAt) return true;
      const counted = { ...t, trackedMin: Math.max(0, t.trackedMin + op.minutes) };
      setTask(d, t.measure === 'duration' && t.target ? withProgress(counted, op.minutes, at) : counted);
      return true;
    }
    default: return false;
  }
}

// ── undo, shown at once ───────────────────────────────────────────────────

/** The changes that put a task back as it was (custom fields: just the ones the change named). */
function undoChanges(t: Task, changes: TaskChanges): TaskChanges {
  const out = pick(t, Object.keys(changes).filter((k) => k !== 'fields')) as TaskChanges;
  if (changes.fields) out.fields = Object.fromEntries(Object.keys(changes.fields).map((k) => [k, t.fields[k] ?? null]));
  return out;
}

let n = 0;
const localId = () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`;
const pick = (t: object, keys: string[]) => Object.fromEntries(keys.map((k) => [k, (t as Record<string, unknown>)[k]]));

/**
 * What undoing an op looks like, worked out from what was there before it, so
 * Undo shows at once. Never sent: the server undoes the real batch, and its
 * answer replaces this. Undefined when the change can't be previewed.
 */
export function previewUndo(before: Data, op: Op): Op[] | undefined {
  const id = localId;
  switch (op.type) {
    case 'task.create': return [{ id: id(), type: 'task.delete', refs: [`k:${op.key}`] }];
    case 'task.bulkCreate': return [{ id: id(), type: 'task.delete', refs: op.items.map((i) => `k:${i.key}` as Ref) }];
    case 'task.update':
    case 'task.bulkUpdate': {
      const refs = op.type === 'task.update' ? [op.ref] : op.refs;
      const out: Op[] = [];
      for (const ref of refs) {
        const t = find(before, before.tasks, ref);
        if (!t) continue;
        out.push({ id: id(), type: 'task.update', ref: t.id, changes: undoChanges(t, op.changes), base: {} });
        if (op.type === 'task.update' && op.completeSubtasks) {
          for (const s of before.tasks.values()) {
            if (sameRef(before, s.parentId, t.id) && !s.deletedAt && !s.completedAt) out.push({ id: id(), type: 'task.update', ref: s.id, changes: { status: s.status as NonNullable<TaskChanges['status']> }, base: {} });
          }
        }
      }
      return out;
    }
    case 'proposal.apply': {
      // each step's undo, last first (and a suggestion you accepted, back)
      const out: Op[] = [];
      for (const sub of [...op.ops].reverse()) {
        const back = previewUndo(before, sub);
        if (!back) return undefined;
        out.push(...back);
      }
      if (op.suggestion) out.push({ id: id(), type: 'suggestion.act', suggestion: op.suggestion, action: 'reopen' });
      return out;
    }
    case 'suggestion.act': return op.action === 'feedback' || op.action === 'reopen' ? undefined : [{ id: id(), type: 'suggestion.act', suggestion: op.suggestion, action: 'reopen' }];
    case 'task.updateEach': {
      const out: Op[] = [];
      for (const item of op.items) {
        const t = find(before, before.tasks, item.ref);
        if (t) out.push({ id: id(), type: 'task.update', ref: t.id, changes: undoChanges(t, item.changes), base: {} });
      }
      return out;
    }
    case 'field.create': return [{ id: id(), type: 'field.delete', ref: `k:${op.key}` }];
    case 'field.update': {
      const f = find(before, before.fields, op.ref);
      return f ? [{ id: id(), type: 'field.update', ref: op.ref, changes: pick(f, Object.keys(op.changes)) }] : undefined;
    }
    case 'template.create': return [{ id: id(), type: 'template.delete', ref: `k:${op.key}` }];
    case 'template.update': {
      const t = find(before, before.templates, op.ref);
      return t ? [{ id: id(), type: 'template.update', ref: op.ref, changes: pick(t, Object.keys(op.changes)), base: {} }] : undefined;
    }
    case 'template.instantiate': return [{ id: id(), type: 'project.delete', ref: `k:${op.key}` }];
    case 'attachment.delete': return [{ id: id(), type: 'attachment.restore', ref: op.ref }];
    case 'task.delete': {
      const ids = descendants(before, op.refs.map((r) => find(before, before.tasks, r)).filter((t): t is Task => !!t && !t.deletedAt).map((t) => String(t.id)));
      return [{ id: id(), type: 'task.restore', refs: ids.map((x) => (/^\d+$/.test(x) ? Number(x) : (x as Ref))) }];
    }
    case 'task.restore': return [{ id: id(), type: 'task.delete', refs: op.refs }];
    case 'checklist.add': return [{ id: id(), type: 'checklist.delete', taskRef: op.taskRef, ref: `k:${op.key}` }];
    case 'checklist.update': {
      const t = find(before, before.tasks, op.taskRef);
      const item = t?.checklist.find((i) => String(i.id) === String(canon(before, op.ref)) || (isLocalRef(op.ref) && i.key === op.ref.slice(2)));
      return item ? [{ id: id(), type: 'checklist.update', taskRef: op.taskRef, ref: op.ref, changes: pick(item, Object.keys(op.changes)), base: {} }] : undefined;
    }
    case 'dependency.add': return [{ id: id(), type: 'dependency.remove', taskRef: op.taskRef, dependsOnRef: op.dependsOnRef }];
    case 'dependency.remove': return [{ id: id(), type: 'dependency.add', taskRef: op.taskRef, dependsOnRef: op.dependsOnRef }];
    case 'project.update': {
      const p = find(before, before.projects, op.ref);
      return p ? [{ id: id(), type: 'project.update', ref: op.ref, changes: pick(p, Object.keys(op.changes)), base: {} }] : undefined;
    }
    case 'person.update': {
      const p = find(before, before.people, op.ref);
      return p ? [{ id: id(), type: 'person.update', ref: op.ref, changes: pick(p, Object.keys(op.changes)), base: {} }] : undefined;
    }
    case 'view.update': {
      const v = find(before, before.views, op.ref);
      return v ? [{ id: id(), type: 'view.update', ref: op.ref, changes: pick(v, Object.keys(op.changes)) }] : undefined;
    }
    case 'note.create': return [{ id: id(), type: 'note.delete', ref: `k:${op.key}` }];
    case 'note.update': {
      const n = find(before, before.notes, op.ref);
      return n ? [{ id: id(), type: 'note.update', ref: op.ref, changes: pick(n, Object.keys(op.changes)), base: {} }] : undefined;
    }
    case 'task.followedUp': {
      const t = find(before, before.tasks, op.taskRef);
      return t ? [{ id: id(), type: 'note.delete', ref: `k:${op.noteKey}` }, { id: id(), type: 'task.update', ref: t.id, changes: { followUpDate: t.followUpDate }, base: {} }] : undefined;
    }
    case 'nav.set': return [{ id: id(), type: 'nav.set', nav: before.nav }];
    case 'setting.set': return [{ id: id(), type: 'setting.set', setting: { key: op.setting.key, value: before.settings[op.setting.key] } as typeof op.setting }];
    case 'project.create': return [{ id: id(), type: 'project.delete', ref: `k:${op.key}` }];
    case 'area.create': return [{ id: id(), type: 'area.delete', ref: `k:${op.key}` }];
    case 'view.create': return [{ id: id(), type: 'view.delete', ref: `k:${op.key}` }];
    case 'routine.create': return [{ id: id(), type: 'routine.delete', ref: `k:${op.key}` }];
    case 'routine.update': {
      const r = find(before, before.routines, op.ref);
      return r ? [{ id: id(), type: 'routine.update', ref: op.ref, changes: pick(r, Object.keys(op.changes)), base: {} }] : undefined;
    }
    case 'group.create': return [{ id: id(), type: 'group.delete', ref: `k:${op.key}` }];
    case 'pause.create': return [{ id: id(), type: 'pause.delete', ref: `k:${op.key}` }];
    case 'pause.update': {
      const p = find(before, before.pauses, op.ref);
      return p ? [{ id: id(), type: 'pause.update', ref: op.ref, changes: pick(p, Object.keys(op.changes)) }] : undefined;
    }
    case 'occurrence.act': {
      const r = find(before, before.routines, op.occurrence.routineRef);
      const t = r ? occurrenceRow(before, r, op.occurrence.key) : undefined;
      const back = (action: 'done' | 'reopen' | 'skip' | 'progress', amount?: number): Op[] => [{ id: id(), type: 'occurrence.act', occurrence: op.occurrence, action, ...(amount ? { amount } : {}) }];
      if (op.action === 'done' || op.action === 'skip') return t && TERMINAL.has(t.status) ? [] : back('reopen');
      if (op.action === 'reopen') return t?.status === 'done' ? back('done') : t?.status === 'skipped' ? back('skip') : undefined;
      if (op.action === 'progress' && op.amount) return back('progress', -op.amount);
      return undefined;
    }
    case 'progress.add': return [{ id: id(), type: 'progress.add', taskRef: op.taskRef, amount: -op.amount }];
    default: return undefined;
  }
}
