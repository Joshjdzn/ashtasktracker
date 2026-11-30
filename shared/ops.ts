// Operations: every change a device makes, online or offline, is one of these.
// The device applies it to its own copy at once (so the app never waits),
// keeps it in an outbox, and sends it to POST /api/ops. Each op has its own id;
// the server applies each id exactly once, however often it's sent.
//
// Edits carry `base`: the values the device saw before changing them. A field
// that has changed on the server since then isn't overwritten; it comes back as
// a conflict for you to decide.

import { z } from 'zod';
import { CHANNELS, GROUP_BYS, type Project, type Area, type Person, type SavedView, type Task, SORT_BYS, TaskFields, type NavPrefs } from './tasks/model';

const uuid = z.uuid();
/** when the change was made on the device (offline changes arrive later); the server keeps it within reason */
const base = { id: uuid, at: z.iso.datetime().optional() };
const ref = TaskFields.shape.parentId.unwrap().unwrap();

const ProjectFields = z.object({
  name: z.string().trim().min(1, 'A project needs a name.').max(200),
  areaId: ref.nullable(),
  status: z.enum(['planning', 'active', 'on_hold', 'done', 'archived']),
  outcome: z.string().max(2000),
  deadlineDate: TaskFields.shape.deadlineDate.unwrap(),
  rank: z.string().min(1).max(64),
}).partial();
const AreaFields = z.object({ name: z.string().trim().min(1, 'An area needs a name.').max(120), color: z.string().regex(/^#[0-9A-Fa-f]{6}$/), rank: z.string().min(1).max(64), archived: z.boolean() }).partial();
const PersonFields = z.object({ name: z.string().trim().min(1, 'A person needs a name.').max(160), relationship: z.string().max(80), preferredChannel: z.enum(CHANNELS).nullable() }).partial();
const ViewFields = z.object({ name: z.string().trim().min(1, 'Name the view.').max(80), query: z.string().max(1000), groupBy: z.enum(GROUP_BYS), sort: z.enum(SORT_BYS), pinned: z.boolean(), rank: z.string().min(1).max(64) }).partial();
const SectionFields = z.object({ name: z.string().trim().min(1, 'A section needs a name.').max(120), rank: z.string().min(1).max(64) }).partial();
const ChecklistFields = z.object({ text: z.string().trim().min(1).max(500), done: z.boolean(), rank: z.string().min(1).max(64) }).partial();
const NavSchema = z.object({ order: z.array(z.string().max(80)).max(60), hidden: z.array(z.string().max(80)).max(60), tabs: z.array(z.string().max(80)).max(4) });

export const OpSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('task.create'), key: uuid, fields: TaskFields }),
  z.object({ ...base, type: z.literal('task.update'), ref, changes: TaskFields, base: z.record(z.string(), z.unknown()), completeSubtasks: z.boolean().optional() }),
  z.object({ ...base, type: z.literal('task.bulkCreate'), items: z.array(z.object({ key: uuid, parentKey: uuid.nullable(), fields: TaskFields })).min(1).max(200) }),
  z.object({ ...base, type: z.literal('task.bulkUpdate'), refs: z.array(ref).min(1).max(500), changes: TaskFields, bases: z.record(z.string(), z.record(z.string(), z.unknown())) }),
  z.object({ ...base, type: z.literal('task.delete'), refs: z.array(ref).min(1).max(500) }),
  z.object({ ...base, type: z.literal('task.restore'), refs: z.array(ref).min(1).max(500) }),
  z.object({ ...base, type: z.literal('checklist.add'), taskRef: ref, key: uuid, text: z.string().trim().min(1).max(500), rank: z.string().min(1).max(64) }),
  z.object({ ...base, type: z.literal('checklist.update'), taskRef: ref, ref, changes: ChecklistFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('checklist.delete'), taskRef: ref, ref }),
  z.object({ ...base, type: z.literal('dependency.add'), taskRef: ref, dependsOnRef: ref }),
  z.object({ ...base, type: z.literal('dependency.remove'), taskRef: ref, dependsOnRef: ref }),
  z.object({ ...base, type: z.literal('project.create'), key: uuid, fields: ProjectFields }),
  z.object({ ...base, type: z.literal('project.update'), ref, changes: ProjectFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('project.delete'), ref }),
  z.object({ ...base, type: z.literal('section.create'), projectRef: ref, key: uuid, fields: SectionFields }),
  z.object({ ...base, type: z.literal('section.update'), projectRef: ref, ref, changes: SectionFields }),
  z.object({ ...base, type: z.literal('section.delete'), projectRef: ref, ref }),
  z.object({ ...base, type: z.literal('area.create'), key: uuid, fields: AreaFields }),
  z.object({ ...base, type: z.literal('area.update'), ref, changes: AreaFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('area.delete'), ref }),
  z.object({ ...base, type: z.literal('person.create'), key: uuid, fields: PersonFields }),
  z.object({ ...base, type: z.literal('person.update'), ref, changes: PersonFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('view.create'), key: uuid, fields: ViewFields }),
  z.object({ ...base, type: z.literal('view.update'), ref, changes: ViewFields }),
  z.object({ ...base, type: z.literal('view.delete'), ref }),
  z.object({ ...base, type: z.literal('nav.set'), nav: NavSchema }),
  z.object({ ...base, type: z.literal('undo'), batchId: uuid }),
]);
export type Op = z.infer<typeof OpSchema>;
export type OpType = Op['type'];
export const MAX_OPS_PER_REQUEST = 100;

export interface Conflict { field: string; mine: unknown; theirs: unknown }

/** What came back for one op: the records it changed (so the device can take the server's version). */
export interface OpResult {
  id: string;
  ok: boolean;
  /** the batch to pass to undo; it's the op's own id */
  batchId?: string;
  tasks?: Task[];
  projects?: Project[];
  areas?: Area[];
  people?: Person[];
  views?: SavedView[];
  nav?: NavPrefs;
  /** tasks that left the working set (deleted) */
  removed?: string[];
  conflicts?: Conflict[];
  undo?: { undone: number; skipped: { entity: string; field: string; reason: string }[] };
  /** a failure: retry = try again later (server or network trouble); otherwise the op can never apply */
  error?: { message: string; code?: string; retry: boolean };
}
