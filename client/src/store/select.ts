// Reading the store: lists in their display order, and indexes built once per
// change (cached on the data object, so a hundred rows don't each scan every task).

import type { Area, Person, Project, Routine, RoutineGroup, RoutinePause, SavedView, Task } from '../../../shared/tasks/model';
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
 * Tasks not in the trash. Routine occurrences aren't here: they show in their
 * own places (Today's routines, Upcoming's summary, Routines), so repeating
 * things never crowd your lists.
 */
export const liveTasks = cached((d): Task[] => [...d.tasks.values()].filter((t) => !t.deletedAt && t.kind !== 'occurrence'));
/** Tasks and routine occurrences (the filter language can ask for occurrences with is:routine). */
export const allLiveTasks = cached((d): Task[] => [...d.tasks.values()].filter((t) => !t.deletedAt));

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
  for (const t of liveTasks(d)) {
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
export const activeProjects = cached((d): Project[] => projectList(d).filter((p) => p.status === 'active' || p.status === 'planning' || p.status === 'on_hold'));
export const areaList = cached((d): Area[] => [...d.areas.values()].filter((a) => !a.deletedAt).sort(byRank));
export const peopleList = cached((d): Person[] => [...d.people.values()].filter((p) => !p.deletedAt && !p.archivedAt).sort((a, b) => (a.isSelf ? -1 : b.isSelf ? 1 : a.name.localeCompare(b.name))));
export const viewList = cached((d): SavedView[] => [...d.views.values()].filter((v) => !v.deletedAt).sort(byRank));

/** Tasks in a project (any depth), live. */
export const tasksByProject = cached((d): Map<string, Task[]> => {
  const m = new Map<string, Task[]>();
  for (const t of liveTasks(d)) {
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
