// Reading the store: lists in their display order, and indexes built once per
// change (cached on the data object, so a hundred rows don't each scan every task).

import type { Area, Note, Person, Project, Ref, Routine, RoutineGroup, RoutinePause, SavedView, Task } from '../../../shared/tasks/model';
import type { CustomField } from '../../../shared/fields';
import type { Template } from '../../../shared/templates/model';
import { type Data, canon } from './local';

function cached<T>(fn: (d: Data) => T): (d: Data) => T {
  const cache = new WeakMap<Data, T>();
  return (d) => {
    let v = cache.get(d);
    if (v === undefined) { v = fn(d); cache.set(d, v); }
    return v;
  };
}

const byRank = (a: { rank: string }, b: { rank: string }) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);

/**
 * Records by reference, the way tasks name them: the server id (a number), or
 * "k:<key>" for one made here (both, once the server has it). The device's own
 * maps are keyed by strings, which a number never finds.
 */
function byRef<T extends { id: Ref; key: string | null }>(m: Map<string, T>): Map<Ref, T> {
  const out = new Map<Ref, T>();
  for (const r of m.values()) {
    out.set(r.id, r);
    if (r.key) out.set(`k:${r.key}`, r);
  }
  return out;
}
export const taskById = cached((d): Map<Ref, Task> => byRef(d.tasks));
export const projectById = cached((d): Map<Ref, Project> => byRef(d.projects));
export const areaById = cached((d): Map<Ref, Area> => byRef(d.areas));
export const personById = cached((d): Map<Ref, Person> => byRef(d.people));
export const fieldList = cached((d): CustomField[] => [...d.fields.values()].filter((f) => !f.deletedAt).sort(byRank));
export const templateList = cached((d): Template[] => [...d.templates.values()].filter((t) => !t.deletedAt).sort((x, y) => x.name.localeCompare(y.name)));

/** Projects you've archived (by id as a string): their tasks leave your lists until you restore them. */
export const archivedProjectIds = cached((d): Set<string> => new Set([...d.projects.values()].filter((p) => p.archivedAt || p.status === 'archived').map((p) => String(p.id))));
const inArchived = (d: Data, t: Task) => t.projectId != null && archivedProjectIds(d).has(String(canon(d, t.projectId)));

/** Every task not in the trash, archived projects' included (a project's own page lists them). */
export const storedTasks = cached((d): Task[] => [...d.tasks.values()].filter((t) => !t.deletedAt && t.kind !== 'occurrence'));
/**
 * Tasks not in the trash or an archived project. Routine occurrences aren't
 * here: they show in their own places (Today's routines, Upcoming's summary,
 * Routines), so repeating things never crowd your lists.
 */
export const liveTasks = cached((d): Task[] => storedTasks(d).filter((t) => !inArchived(d, t)));
/** Tasks and routine occurrences (the filter language can ask for occurrences with is:routine). */
export const allLiveTasks = cached((d): Task[] => [...d.tasks.values()].filter((t) => !t.deletedAt && !inArchived(d, t)));

export const routineList = cached((d): Routine[] => [...d.routines.values()].filter((r) => !r.deletedAt).sort(byRank));
export const groupList = cached((d): RoutineGroup[] => [...d.groups.values()].filter((g) => !g.deletedAt).sort(byRank));
export const pauseList = cached((d): RoutinePause[] => [...d.pauses.values()].filter((p) => !p.deletedAt));
/** Each routine's occurrence rows, by String(routine id). */
export const rowsByRoutine = cached((d): Map<string, Task[]> => {
  const m = new Map<string, Task[]>();
  for (const t of d.tasks.values()) {
    if (t.kind !== 'occurrence' || t.routineId == null) continue;
    const k = String(canon(d, t.routineId));
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(t);
  }
  return m;
});

/** Subtasks of each task, by rank (keys are canonical ids as strings). */
export const childIndex = cached((d): Map<string, Task[]> => {
  const m = new Map<string, Task[]>();
  for (const t of storedTasks(d)) {
    if (t.parentId == null) continue;
    const k = String(canon(d, t.parentId));
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(t);
  }
  for (const list of m.values()) list.sort(byRank);
  return m;
});

export const childCounts = cached((d): Map<string, { open: number; all: number }> => {
  const m = new Map<string, { open: number; all: number }>();
  for (const [k, list] of childIndex(d)) m.set(k, { all: list.length, open: list.filter((t) => !t.completedAt).length });
  return m;
});

export const projectList = cached((d): Project[] => [...d.projects.values()].filter((p) => !p.deletedAt).sort(byRank));
export const activeProjects = cached((d): Project[] => projectList(d).filter((p) => !p.archivedAt && (p.status === 'active' || p.status === 'planning' || p.status === 'on_hold')));
/** Notes not deleted, newest first. */
export const noteList = cached((d): Note[] => [...d.notes.values()].filter((n) => !n.deletedAt).sort((a, b) => b.notedAt.localeCompare(a.notedAt)));
export const areaList = cached((d): Area[] => [...d.areas.values()].filter((a) => !a.deletedAt).sort(byRank));
export const peopleList = cached((d): Person[] => [...d.people.values()].filter((p) => !p.deletedAt && !p.archivedAt).sort((a, b) => (a.isSelf ? -1 : b.isSelf ? 1 : a.name.localeCompare(b.name))));
export const viewList = cached((d): SavedView[] => [...d.views.values()].filter((v) => !v.deletedAt).sort(byRank));

/** Tasks in a project (any depth), not in the trash (an archived project's too). */
export const tasksByProject = cached((d): Map<string, Task[]> => {
  const m = new Map<string, Task[]>();
  for (const t of storedTasks(d)) {
    if (t.projectId == null) continue;
    const k = String(canon(d, t.projectId));
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(t);
  }
  for (const list of m.values()) list.sort(byRank);
  return m;
});

/** What a capture line can name: live projects, areas and people. */
export const captureNames = cached((d) => ({
  projects: activeProjects(d).map((p) => ({ id: p.id, name: p.name })),
  areas: areaList(d).filter((a) => !a.archivedAt).map((a) => ({ id: a.id, name: a.name })),
  people: peopleList(d).filter((p) => !p.isSelf).map((p) => ({ id: p.id, name: p.name })),
}));
