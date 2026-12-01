// Operations: every change a device makes, online or offline, is one of these.
// The device applies it to its own copy at once (so the app never waits),
// keeps it in an outbox, and sends it to POST /api/ops. Each op has its own id;
// the server applies each id exactly once, however often it's sent.
//
// Edits carry `base`: the values the device saw before changing them. A field
// that has changed on the server since then isn't overwritten; it comes back as
// a conflict for you to decide.

import { z } from 'zod';
import { CHANNELS, GROUP_BYS, NECESSITIES, PRESETS, PRIORITIES, ROLES, type Project, type Area, type Person, type SavedView, type Task, SORT_BYS, TaskFields, type NavPrefs, type Routine, type RoutineGroup, type RoutinePause, type RunningTimer, OPEN_ENDED, OVERVIEW_WIDGETS, type SyncedSettings } from './tasks/model';
import { POLICIES, RuleSpecSchema } from './recurrence/rule';
import { ItemNotifySchema } from './notify';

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
const RoutineFields = z.object({
  title: z.string().trim().min(1, 'A routine needs a name.').max(500),
  description: z.string().max(20000),
  groupId: ref.nullable(),
  areaId: ref.nullable(),
  projectId: ref.nullable(),
  preset: z.enum(PRESETS),
  status: z.enum(['active', 'ended']),
  priority: z.enum(PRIORITIES),
  necessity: z.enum(NECESSITIES),
  channel: z.enum(CHANNELS).nullable(),
  missedPolicy: z.enum(POLICIES),
  template: z.object({
    checklist: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    people: z.array(z.object({ personId: ref, role: z.enum(ROLES) })).max(30).optional(),
    description: z.string().max(20000).optional(),
  }),
  estimateMin: z.number().int().min(0).max(10000).nullable(),
  notify: ItemNotifySchema.nullable(),
  rank: z.string().min(1).max(64),
}).partial();
const GroupFields = z.object({ name: z.string().trim().min(1, 'Name the group.').max(80), color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable(), rank: z.string().min(1).max(64) }).partial();
const civil = TaskFields.shape.scheduledDate.unwrap().unwrap();
const PauseFields = z.object({ startsOn: civil, endsOn: civil.or(z.literal(OPEN_ENDED)), reason: z.string().max(200), exceptRoutines: z.array(ref).max(500) }).partial();
const OccurrenceChanges = z.object({ title: TaskFields.shape.title.unwrap(), scheduledDate: civil, scheduledTime: TaskFields.shape.scheduledTime.unwrap(), description: z.string().max(20000) }).partial();
/** an occurrence, named by its routine and its permanent key (it may not exist as a row yet) */
const occurrence = z.object({ routineRef: ref, key: z.string().min(1).max(40) });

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
  z.object({ ...base, type: z.literal('setting.set'), setting: z.discriminatedUnion('key', [
    z.object({ key: z.literal('overview'), value: z.object({ order: z.array(z.enum(OVERVIEW_WIDGETS)).max(30), hidden: z.array(z.enum(OVERVIEW_WIDGETS)).max(30) }).nullable() }),
    z.object({ key: z.literal('priorities'), value: z.object({ date: civil, refs: z.array(ref).max(3) }).nullable() }),
    z.object({ key: z.literal('reviewedOn'), value: civil.nullable() }),
  ]) }),
  // routines (docs/recurrence.md)
  z.object({ ...base, type: z.literal('routine.create'), key: uuid, fields: RoutineFields, rule: RuleSpecSchema, ruleKey: uuid }),
  z.object({ ...base, type: z.literal('routine.update'), ref, changes: RoutineFields, base: z.record(z.string(), z.unknown()) }),
  /** a new schedule from a date on ("this and future"; "all" is from today): past occurrences are untouched */
  z.object({ ...base, type: z.literal('routine.reschedule'), ref, ruleKey: uuid, rule: RuleSpecSchema, from: civil, keepAsTasks: z.array(z.string().max(40)).max(200).default([]) }),
  /** a temporary exception: a different schedule for a date range, then the usual one resumes */
  z.object({ ...base, type: z.literal('routine.exception'), ref, ruleKey: uuid, rule: RuleSpecSchema, from: civil, until: civil }),
  z.object({ ...base, type: z.literal('routine.exceptionRemove'), ref, versionRef: ref }),
  z.object({ ...base, type: z.literal('routine.delete'), ref }),
  z.object({ ...base, type: z.literal('group.create'), key: uuid, fields: GroupFields }),
  z.object({ ...base, type: z.literal('group.update'), ref, changes: GroupFields }),
  z.object({ ...base, type: z.literal('group.delete'), ref }),
  z.object({ ...base, type: z.literal('pause.create'), key: uuid, routineRef: ref.nullable(), groupRef: ref.nullable(), fields: PauseFields.required({ startsOn: true, endsOn: true }) }),
  z.object({ ...base, type: z.literal('pause.update'), ref, changes: PauseFields }),
  z.object({ ...base, type: z.literal('pause.delete'), ref }),
  z.object({ ...base, type: z.literal('occurrence.act'), occurrence, action: z.enum(['done', 'reopen', 'skip', 'progress', 'edit']), amount: z.number().min(-100000).max(100000).refine((n) => n !== 0).optional(), changes: OccurrenceChanges.optional() }),
  // progress toward any measured task, and timers
  z.object({ ...base, type: z.literal('progress.add'), taskRef: ref, amount: z.number().min(-100000).max(100000).refine((n) => n !== 0, 'Add something other than zero.'), note: z.string().max(500).optional() }),
  z.object({ ...base, type: z.literal('timer.start'), taskRef: ref.nullable(), occurrence: occurrence.nullable() }),
  /** stop the timer you saw running (taskRef): a stop sent late, after another device started a new one, doesn't end that one */
  z.object({ ...base, type: z.literal('timer.stop'), taskRef: ref.nullable().optional() }),
  /** time spent without the timer ("45 min yesterday"); negative corrects */
  z.object({ ...base, type: z.literal('time.add'), taskRef: ref, minutes: z.number().int().min(-1440).max(1440).refine((n) => n !== 0, 'Add some minutes.'), note: z.string().max(500).optional() }),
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
  /** settings this change set (only the keys it touched) */
  settings?: Partial<SyncedSettings>;
  routines?: Routine[];
  groups?: RoutineGroup[];
  pauses?: RoutinePause[];
  /** the running timer after this change (null: none running) */
  timer?: RunningTimer | null;
  /** tasks that left the working set (deleted) */
  removed?: string[];
  conflicts?: Conflict[];
  undo?: { undone: number; skipped: { entity: string; field: string; reason: string }[] };
  /** a failure: retry = try again later (server or network trouble); otherwise the op can never apply */
  error?: { message: string; code?: string; retry: boolean };
}
