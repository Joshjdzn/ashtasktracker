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

import type { Op } from '../../../shared/ops';
import {
  type Area, type ChecklistItem, DEFAULT_NAV, type NavPrefs, type Person, type Project, type Ref, type SavedView, type Task,
  type TaskChanges, TERMINAL, isLocalRef, NOT_AN_OCCURRENCE,
} from '../../../shared/tasks/model';
import { rankBetween } from '../../../shared/rank';
import type { OpResult } from '../../../shared/ops';

export interface Data {
  tasks: Map<string, Task>;
  projects: Map<string, Project>;
  areas: Map<string, Area>;
  people: Map<string, Person>;
  views: Map<string, SavedView>;
  tags: string[];
  nav: NavPrefs;
  /** key → id (as a string), for every row that has a key */
  keys: Map<string, string>;
}

/** One change waiting for the server, and when it was made. `preview` (undo only) is shown instead of `op`. */
export interface Entry { op: Op; at: string; preview?: Op[] }

export const emptyData = (): Data => ({ tasks: new Map(), projects: new Map(), areas: new Map(), people: new Map(), views: new Map(), tags: [], nav: DEFAULT_NAV, keys: new Map() });

type Keyed = { id: Ref; key: string | null };
const index = <T extends Keyed>(list: T[]) => new Map(list.map((r) => [String(r.id), r]));

export function fromLists(w: { tasks: Task[]; projects: Project[]; areas: Area[]; people: Person[]; views: SavedView[]; tags: string[]; nav: NavPrefs }): Data {
  const d: Data = { tasks: index(w.tasks), projects: index(w.projects), areas: index(w.areas), people: index(w.people), views: index(w.views), tags: [...w.tags], nav: w.nav, keys: new Map() };
  reindexKeys(d);
  return d;
}

export function toLists(d: Data) {
  return { tasks: [...d.tasks.values()], projects: [...d.projects.values()], areas: [...d.areas.values()], people: [...d.people.values()], views: [...d.views.values()], tags: d.tags, nav: d.nav };
}

function reindexKeys(d: Data) {
  d.keys = new Map();
  for (const m of [d.tasks, d.projects, d.areas, d.people, d.views] as Map<string, Keyed>[]) for (const [id, r] of m) if (r.key) d.keys.set(r.key, id);
  for (const p of d.projects.values()) for (const s of p.sections) if (s.key) d.keys.set(s.key, String(s.id));
}

/** A shallow working copy: new maps, the same records (records are replaced, never changed in place). */
export function copy(d: Data): Data {
  return { tasks: new Map(d.tasks), projects: new Map(d.projects), areas: new Map(d.areas), people: new Map(d.people), views: new Map(d.views), tags: d.tags, nav: d.nav, keys: new Map(d.keys) };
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

type Records = Pick<OpResult, 'tasks' | 'projects' | 'areas' | 'people' | 'views' | 'nav'> & { tags?: string[] };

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
  take(d.views, r.views);
  if (r.nav) d.nav = r.nav;
  addTags(d, [...(r.tags ?? []), ...(r.tasks ?? []).flatMap((t) => t.tags)]);
  return d;
}

// ── applying an operation ─────────────────────────────────────────────────

/** The view: confirmed plus every pending change, in order. */
export function project(confirmed: Data, outbox: Entry[]): Data {
  if (!outbox.length) return confirmed;
  const d = copy(confirmed);
  for (const e of outbox) {
    for (const op of e.preview ?? [e.op]) {
      try { apply(d, op, e.at); } catch { /* a change that no longer fits is shown as the server will decide */ }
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
    availableDate: f.availableDate ?? null, availableTime: f.availableTime ?? null, estimateMin: f.estimateMin ?? null,
    waitingFor: f.waitingFor ?? null, tags: f.tags ?? [], people: f.people ?? [], checklist: [], dependsOn: [],
    rank: f.rank ?? rankBetween(lastRank(siblings), null), source, timesPostponed: 0,
    completedAt: TERMINAL.has(status) ? at : null, createdAt: at, updatedAt: at, deletedAt: null, version: 0,
    ...NOT_AN_OCCURRENCE,
  };
}

/** A task with changes applied, with the same side effects as the server's. */
export function changed(d: Data, t: Task, changes: TaskChanges, at: string): Task {
  const c = canonFields(d, changes);
  const next: Task = { ...t };
  for (const [k, v] of Object.entries(c)) if (v !== undefined) (next as unknown as Record<string, unknown>)[k] = v;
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

function withChecklist(t: Task, list: ChecklistItem[]): Task {
  return { ...t, checklist: [...list].sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)) };
}

export function apply(d: Data, op: Op, at: string): void {
  const task = (ref: Ref) => find(d, d.tasks, ref);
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
        addTags(d, op.changes.tags);
        if (op.type === 'task.update' && op.completeSubtasks && op.changes.status && TERMINAL.has(op.changes.status)) {
          for (const s of d.tasks.values()) {
            if (sameRef(d, s.parentId, t.id) && !s.deletedAt && !s.completedAt) setTask(d, { ...s, status: op.changes.status, completedAt: at });
          }
        }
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
        deadlineDate: f.deadlineDate ?? null, rank: f.rank ?? rankBetween(lastRank(d.projects.values()), null), sections: [], completedAt: null, deletedAt: null, updatedAt: at,
      };
      d.projects.set(String(p.id), p);
      d.keys.set(op.key, String(p.id));
      return;
    }
    case 'project.update': {
      const p = find(d, d.projects, op.ref);
      if (!p) return;
      const next: Project = { ...p, ...op.changes, areaId: op.changes.areaId !== undefined ? canon(d, op.changes.areaId) : p.areaId } as Project;
      if (op.changes.status) next.completedAt = op.changes.status === 'done' ? at : null;
      d.projects.set(String(p.id), next);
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
      const a: Area = { id: `k:${op.key}`, key: op.key, name: op.fields.name ?? 'Area', color: op.fields.color ?? '#9D89EF', rank: op.fields.rank ?? rankBetween(lastRank(d.areas.values()), null), archivedAt: null, deletedAt: null, updatedAt: at };
      d.areas.set(String(a.id), a);
      d.keys.set(op.key, String(a.id));
      return;
    }
    case 'area.update': {
      const a = find(d, d.areas, op.ref);
      if (!a) return;
      const { archived, ...rest } = op.changes;
      d.areas.set(String(a.id), { ...a, ...rest, archivedAt: archived === undefined ? a.archivedAt : archived ? at : null });
      return;
    }
    case 'area.delete': {
      const a = find(d, d.areas, op.ref);
      if (a) d.areas.set(String(a.id), { ...a, deletedAt: at });
      return;
    }
    case 'person.create': {
      if (d.keys.has(op.key)) return;
      const p: Person = { id: `k:${op.key}`, key: op.key, name: op.fields.name ?? 'Someone', isSelf: false, relationship: op.fields.relationship ?? '', preferredChannel: op.fields.preferredChannel ?? null, archivedAt: null, deletedAt: null, updatedAt: at };
      d.people.set(String(p.id), p);
      d.keys.set(op.key, String(p.id));
      return;
    }
    case 'person.update': {
      const p = find(d, d.people, op.ref);
      if (p) d.people.set(String(p.id), { ...p, ...op.changes });
      return;
    }
    case 'view.create': {
      if (d.keys.has(op.key)) return;
      const f = op.fields;
      const v: SavedView = { id: `k:${op.key}`, key: op.key, name: f.name ?? 'View', query: f.query ?? '', groupBy: f.groupBy ?? 'none', sort: f.sort ?? 'smart', pinned: f.pinned ?? true, rank: f.rank ?? rankBetween(lastRank(d.views.values()), null), deletedAt: null, updatedAt: at };
      d.views.set(String(v.id), v);
      d.keys.set(op.key, String(v.id));
      return;
    }
    case 'view.update': {
      const v = find(d, d.views, op.ref);
      if (v) d.views.set(String(v.id), { ...v, ...op.changes });
      return;
    }
    case 'view.delete': {
      const v = find(d, d.views, op.ref);
      if (v) d.views.set(String(v.id), { ...v, deletedAt: at });
      return;
    }
    case 'nav.set': d.nav = op.nav; return;
    case 'undo': return; // only the server knows the whole batch; a preview stands in for it
  }
}

// ── undo, shown at once ───────────────────────────────────────────────────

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
        out.push({ id: id(), type: 'task.update', ref: t.id, changes: pick(t, Object.keys(op.changes)) as TaskChanges, base: {} });
        if (op.type === 'task.update' && op.completeSubtasks) {
          for (const s of before.tasks.values()) {
            if (sameRef(before, s.parentId, t.id) && !s.deletedAt && !s.completedAt) out.push({ id: id(), type: 'task.update', ref: s.id, changes: { status: s.status as NonNullable<TaskChanges['status']> }, base: {} });
          }
        }
      }
      return out;
    }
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
    case 'nav.set': return [{ id: id(), type: 'nav.set', nav: before.nav }];
    case 'project.create': return [{ id: id(), type: 'project.delete', ref: `k:${op.key}` }];
    case 'area.create': return [{ id: id(), type: 'area.delete', ref: `k:${op.key}` }];
    case 'view.create': return [{ id: id(), type: 'view.delete', ref: `k:${op.key}` }];
    default: return undefined;
  }
}
