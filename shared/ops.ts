// Operations: every change a device makes, online or offline, is one of these.
// The device applies it to its own copy at once (so the app never waits),
// keeps it in an outbox, and sends it to POST /api/ops. Each op has its own id;
// the server applies each id exactly once, however often it's sent.
//
// Edits carry `base`: the values the device saw before changing them. A field
// that has changed on the server since then isn't overwritten; it comes back as
// a conflict for you to decide.

import { z } from 'zod';
import { CHANNELS, ContactSchema, GROUP_BYS, HealthOverridesSchema, HealthSchema, LAYOUTS, NECESSITIES, NOTE_KINDS, PERSON_CATEGORIES, PRESETS, PRIORITIES, PROJECT_STATUSES, ROLES, type Note, type Project, type Area, type Person, type Review, type SavedView, type Task, SORT_BYS, TaskFields, type NavPrefs, type Routine, type RoutineGroup, type RoutinePause, type RunningTimer, OPEN_ENDED, OVERVIEW_WIDGETS, type SyncedSettings, ZOOMS } from './tasks/model';
import { POLICIES, RuleSpecSchema } from './recurrence/rule';
import { ItemNotifySchema } from './notify';
import { type CustomField, FIELD_TYPES, FieldNameSchema, FieldOptionsSchema } from './fields';
import { InstanceInputSchema, type Template, TemplatePayloadSchema } from './templates/model';
import { PROPOSAL_SOURCES, SUGGESTION_FEEDBACK, SUGGESTION_KINDS, type SuggestionState } from './intel/kinds';
import { AvailabilitySchema, BlockFields, type CalEvent, type Calendar, CalendarPrefsSchema, EventFields, LinkFields, type TaskLink, type TimeBlock } from './calendar/model';

export const MAX_OPS_PER_REQUEST = 100;
const uuid = z.uuid();
/** when the change was made on the device (offline changes arrive later); the server keeps it within reason */
const base = { id: uuid, at: z.iso.datetime().optional() };
const ref = TaskFields.shape.parentId.unwrap().unwrap();

const fieldKey = z.string().regex(/^field:(\d+|k:[0-9a-f-]{36})$/) as unknown as z.ZodType<`field:${string}`>;
const ProjectFields = z.object({
  name: z.string().trim().min(1, 'A project needs a name.').max(200),
  areaId: ref.nullable(),
  status: z.enum(PROJECT_STATUSES),
  outcome: z.string().max(2000),
  startDate: TaskFields.shape.startDate.unwrap(),
  deadlineDate: TaskFields.shape.deadlineDate.unwrap(),
  /** its own attention thresholds (null: yours) */
  health: HealthOverridesSchema.nullable(),
  /** the custom fields its views show */
  fieldIds: z.array(ref).max(20),
  rank: z.string().min(1).max(64),
  /** archive (out of active lists, with its tasks) or restore */
  archived: z.boolean(),
}).partial();
const AreaFields = z.object({
  name: z.string().trim().min(1, 'An area needs a name.').max(120), color: z.string().regex(/^#[0-9A-Fa-f]{6}$/), rank: z.string().min(1).max(64), archived: z.boolean(),
  standard: z.string().max(2000), reviewEveryDays: z.number().int().min(1).max(366).nullable(),
}).partial();
const PersonFields = z.object({
  name: z.string().trim().min(1, 'A person needs a name.').max(160), relationship: z.string().max(80), preferredChannel: z.enum(CHANNELS).nullable(),
  category: z.enum(PERSON_CATEGORIES).nullable(), about: z.string().max(20000), keepInTouchDays: z.number().int().min(1).max(730).nullable(), archived: z.boolean(),
  contacts: z.array(ContactSchema).max(20),
}).partial();
const NoteFields = z.object({
  personId: ref.nullable(), taskId: ref.nullable(), projectId: ref.nullable(), kind: z.enum(NOTE_KINDS),
  body: z.string().trim().min(1, 'Write something in the note.').max(20000), notedAt: z.iso.datetime(),
}).partial();
const ViewFields = z.object({
  name: z.string().trim().min(1, 'Name the view.').max(80), query: z.string().max(1000), groupBy: z.union([z.enum(GROUP_BYS), fieldKey]), sort: z.union([z.enum(SORT_BYS), fieldKey]),
  pinned: z.boolean(), rank: z.string().min(1).max(64),
  layout: z.enum(LAYOUTS), projectId: ref.nullable(),
  options: z.object({ cardFields: z.array(ref).max(8).optional(), zoom: z.enum(ZOOMS).optional(), showDone: z.boolean().optional() }),
}).partial();
const CustomFieldFields = z.object({ name: FieldNameSchema, type: z.enum(FIELD_TYPES), options: FieldOptionsSchema, rank: z.string().min(1).max(64) }).partial();
const TemplateFields = z.object({ name: z.string().trim().min(1, 'Name the template.').max(200), description: z.string().max(2000), payload: TemplatePayloadSchema }).partial();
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
  /** a recurring project: each occurrence makes a project from this template */
  creates: z.enum(['task', 'project']),
  templateId: ref.nullable(),
  carryCap: z.number().int().min(1).max(50).nullable(),
  template: z.object({
    checklist: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    people: z.array(z.object({ personId: ref, role: z.enum(ROLES) })).max(30).optional(),
    description: z.string().max(20000).optional(),
  }),
  estimateMin: z.number().int().min(0).max(10000).nullable(),
  notify: ItemNotifySchema.nullable(),
  /** an important date of this person's (a birthday) */
  personId: ref.nullable(),
  /** a prep routine for that date's routine (buy a gift) */
  prepFor: ref.nullable(),
  /** the original date (year 1904 when unknown) */
  originDate: TaskFields.shape.scheduledDate.unwrap().nullable(),
  rank: z.string().min(1).max(64),
}).partial();
const GroupFields = z.object({ name: z.string().trim().min(1, 'Name the group.').max(80), color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable(), rank: z.string().min(1).max(64) }).partial();
const civil = TaskFields.shape.scheduledDate.unwrap().unwrap();
const PauseFields = z.object({ startsOn: civil, endsOn: civil.or(z.literal(OPEN_ENDED)), reason: z.string().max(200), exceptRoutines: z.array(ref).max(500) }).partial();
const OccurrenceChanges = z.object({ title: TaskFields.shape.title.unwrap(), scheduledDate: civil, scheduledTime: TaskFields.shape.scheduledTime.unwrap(), description: z.string().max(20000) }).partial();
/** an occurrence, named by its routine and its permanent key (it may not exist as a row yet) */
const occurrence = z.object({ routineRef: ref, key: z.string().min(1).max(40) });

const NavSchema = z.object({ order: z.array(z.string().max(80)).max(60), hidden: z.array(z.string().max(80)).max(60), tabs: z.array(z.string().max(80)).max(4) });

/**
 * The ops a proposal may contain (an accepted suggestion, captured text, a
 * schedule or an assistant's change you approved): creating and editing only.
 * Nothing that deletes, undoes, changes settings or reaches another account.
 */
const APPLYABLE = [
  z.object({ ...base, type: z.literal('task.create'), key: uuid, fields: TaskFields }),
  z.object({ ...base, type: z.literal('task.update'), ref, changes: TaskFields, base: z.record(z.string(), z.unknown()), completeSubtasks: z.boolean().optional() }),
  /** different changes to several tasks, as one step (a Board move of several cards, a Timeline shift with what waits for it) */
  z.object({ ...base, type: z.literal('task.updateEach'), items: z.array(z.object({ ref, changes: TaskFields, base: z.record(z.string(), z.unknown()) })).min(1).max(200) }),
  z.object({ ...base, type: z.literal('checklist.add'), taskRef: ref, key: uuid, text: z.string().trim().min(1).max(500), rank: z.string().min(1).max(64) }),
  z.object({ ...base, type: z.literal('dependency.add'), taskRef: ref, dependsOnRef: ref }),
  z.object({ ...base, type: z.literal('project.create'), key: uuid, fields: ProjectFields }),
  z.object({ ...base, type: z.literal('person.create'), key: uuid, fields: PersonFields }),
  z.object({ ...base, type: z.literal('note.create'), key: uuid, fields: NoteFields }),
  /** Nudge: you followed up (with someone, on a task): a note in both logs, and the next follow-up date (null: none). Sends nothing. */
  z.object({ ...base, type: z.literal('task.followedUp'), taskRef: ref, personRef: ref.nullable(), noteKey: uuid, note: z.string().trim().max(20000).optional(), next: TaskFields.shape.followUpDate.unwrap().nullable() }),
  z.object({ ...base, type: z.literal('event.create'), key: uuid, fields: EventFields }),
  /** tie a task to an appointment; with apply, its dates are set from the appointment now */
  z.object({ ...base, type: z.literal('link.create'), key: uuid, taskRef: ref, eventRef: ref, fields: LinkFields, apply: z.boolean().optional() }),
  z.object({ ...base, type: z.literal('block.create'), key: uuid, taskRef: ref, fields: BlockFields }),
  z.object({ ...base, type: z.literal('project.update'), ref, changes: ProjectFields, base: z.record(z.string(), z.unknown()) }),
  /** an area reviewed: its cadence starts again */
  z.object({ ...base, type: z.literal('area.reviewed'), ref }),
  z.object({ ...base, type: z.literal('routine.create'), key: uuid, fields: RoutineFields, rule: RuleSpecSchema, ruleKey: uuid }),
] as const;
export const ApplyableOpSchema = z.discriminatedUnion('type', APPLYABLE);
export type ApplyableOp = z.infer<typeof ApplyableOpSchema>;
export const APPLYABLE_TYPES: ReadonlySet<string> = new Set(APPLYABLE.map((o) => o.shape.type.value));

/** A suggestion, as a decision about it names it: its kind, what it's about ("task:12", "date:2026-12-11"), and its facts. */
export const SuggestionRefSchema = z.object({
  kind: z.enum(SUGGESTION_KINDS),
  subjects: z.array(z.string().regex(/^(task|project|person|area|event|routine):(\d+|k:[0-9a-f-]{36})$|^date:\d{4}-\d{2}-\d{2}$/)).min(1).max(10),
  fingerprint: z.string().min(1).max(500),
});
export type SuggestionRef = z.infer<typeof SuggestionRefSchema>;

export const OpSchema = z.discriminatedUnion('type', [
  ...APPLYABLE,
  /** several changes you approved, made as one (one Undo): an accepted suggestion, what you kept from captured text, a schedule, an assistant's proposal */
  z.object({ ...base, type: z.literal('proposal.apply'), source: z.enum(PROPOSAL_SOURCES), label: z.string().trim().min(1).max(200),
    ops: z.array(ApplyableOpSchema).min(1).max(MAX_OPS_PER_REQUEST), suggestion: SuggestionRefSchema.optional() }),
  /** a suggestion dismissed (with what was wrong with it, if you say), snoozed to a day, rated, or brought back */
  z.object({ ...base, type: z.literal('suggestion.act'), suggestion: SuggestionRefSchema, action: z.enum(['dismiss', 'snooze', 'feedback', 'reopen']),
    until: civil.optional(), feedback: z.enum(SUGGESTION_FEEDBACK).optional(), note: z.string().trim().max(500).optional() }),
  z.object({ ...base, type: z.literal('task.bulkCreate'), items: z.array(z.object({ key: uuid, parentKey: uuid.nullable(), fields: TaskFields })).min(1).max(200) }),
  z.object({ ...base, type: z.literal('task.bulkUpdate'), refs: z.array(ref).min(1).max(500), changes: TaskFields, bases: z.record(z.string(), z.record(z.string(), z.unknown())) }),
  z.object({ ...base, type: z.literal('task.delete'), refs: z.array(ref).min(1).max(500) }),
  z.object({ ...base, type: z.literal('task.restore'), refs: z.array(ref).min(1).max(500) }),
  z.object({ ...base, type: z.literal('checklist.update'), taskRef: ref, ref, changes: ChecklistFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('checklist.delete'), taskRef: ref, ref }),
  z.object({ ...base, type: z.literal('dependency.remove'), taskRef: ref, dependsOnRef: ref }),
  z.object({ ...base, type: z.literal('project.delete'), ref }),
  z.object({ ...base, type: z.literal('section.create'), projectRef: ref, key: uuid, fields: SectionFields }),
  z.object({ ...base, type: z.literal('section.update'), projectRef: ref, ref, changes: SectionFields }),
  z.object({ ...base, type: z.literal('section.delete'), projectRef: ref, ref }),
  z.object({ ...base, type: z.literal('area.create'), key: uuid, fields: AreaFields }),
  z.object({ ...base, type: z.literal('area.update'), ref, changes: AreaFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('area.delete'), ref }),
  z.object({ ...base, type: z.literal('person.update'), ref, changes: PersonFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('view.create'), key: uuid, fields: ViewFields }),
  z.object({ ...base, type: z.literal('view.update'), ref, changes: ViewFields }),
  z.object({ ...base, type: z.literal('view.delete'), ref }),
  z.object({ ...base, type: z.literal('nav.set'), nav: NavSchema }),
  z.object({ ...base, type: z.literal('setting.set'), setting: z.discriminatedUnion('key', [
    z.object({ key: z.literal('overview'), value: z.object({ order: z.array(z.enum(OVERVIEW_WIDGETS)).max(30), hidden: z.array(z.enum(OVERVIEW_WIDGETS)).max(30) }).nullable() }),
    z.object({ key: z.literal('priorities'), value: z.object({ date: civil, refs: z.array(ref).max(3) }).nullable() }),
    z.object({ key: z.literal('reviewedOn'), value: civil.nullable() }),
    z.object({ key: z.literal('projectHealth'), value: HealthSchema.nullable() }),
    z.object({ key: z.literal('availability'), value: AvailabilitySchema.nullable() }),
    z.object({ key: z.literal('calendar'), value: CalendarPrefsSchema.nullable() }),
  ]) }),
  // routines (docs/recurrence.md)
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
  z.object({ ...base, type: z.literal('occurrence.act'), occurrence, action: z.enum(['done', 'reopen', 'skip', 'progress', 'edit', 'keep']), amount: z.number().min(-100000).max(100000).refine((n) => n !== 0).optional(), changes: OccurrenceChanges.optional() }),
  // progress toward any measured task, and timers
  z.object({ ...base, type: z.literal('progress.add'), taskRef: ref, amount: z.number().min(-100000).max(100000).refine((n) => n !== 0, 'Add something other than zero.'), note: z.string().max(500).optional() }),
  z.object({ ...base, type: z.literal('timer.start'), taskRef: ref.nullable(), occurrence: occurrence.nullable() }),
  /** stop the timer you saw running (taskRef): a stop sent late, after another device started a new one, doesn't end that one */
  z.object({ ...base, type: z.literal('timer.stop'), taskRef: ref.nullable().optional() }),
  /** time spent without the timer ("45 min yesterday"); negative corrects */
  z.object({ ...base, type: z.literal('time.add'), taskRef: ref, minutes: z.number().int().min(-1440).max(1440).refine((n) => n !== 0, 'Add some minutes.'), note: z.string().max(500).optional() }),
  // notes: a dated log on a person, a task or a project
  z.object({ ...base, type: z.literal('note.update'), ref, changes: NoteFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('note.delete'), ref }),
  // custom fields: definitions (values travel on tasks)
  z.object({ ...base, type: z.literal('field.create'), key: uuid, fields: CustomFieldFields.required({ name: true, type: true }) }),
  z.object({ ...base, type: z.literal('field.update'), ref, changes: CustomFieldFields.omit({ type: true }) }),
  z.object({ ...base, type: z.literal('field.delete'), ref }),
  // templates
  z.object({ ...base, type: z.literal('template.create'), key: uuid, fields: TemplateFields.required({ name: true, payload: true }) }),
  z.object({ ...base, type: z.literal('template.update'), ref, changes: TemplateFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('template.delete'), ref }),
  /** a project from a template: the version you previewed, your start, deadline, variables and changes */
  z.object({ ...base, type: z.literal('template.instantiate'), key: uuid, templateRef: ref, version: z.number().int().min(1), input: InstanceInputSchema }),
  /** the weekly review: where you are, what you picked, done */
  z.object({ ...base, type: z.literal('review.save'), kind: z.literal('weekly'), period: civil, step: z.string().max(40).optional(),
    progress: z.object({ seen: z.array(z.string().max(40)).max(20).optional(), priorities: z.array(ref).max(7).optional(), captured: z.number().int().min(0).max(1000).optional() }).optional(),
    completed: z.boolean().optional() }),
  // attachments (uploaded with POST /api/attachments; deleting and restoring are ops, so Undo works)
  z.object({ ...base, type: z.literal('attachment.delete'), ref }),
  z.object({ ...base, type: z.literal('attachment.restore'), ref }),
  // the calendar (Phase 6): appointments made here, tasks tied to them, time blocks, which calendars show
  z.object({ ...base, type: z.literal('event.update'), ref, changes: EventFields.partial(), base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('event.delete'), ref }),
  /** a Google event you treat as an appointment (or stop treating as one) */
  z.object({ ...base, type: z.literal('event.mark'), ref, appointment: z.boolean() }),
  z.object({ ...base, type: z.literal('link.update'), ref, changes: LinkFields, apply: z.boolean().optional() }),
  z.object({ ...base, type: z.literal('link.delete'), ref }),
  /** the appointment changed and you were asked: move the task (or leave it); cancelled: cancel, keep or unlink */
  z.object({ ...base, type: z.literal('link.decide'), ref, action: z.enum(['move', 'leave', 'cancel', 'keep', 'unlink']) }),
  z.object({ ...base, type: z.literal('block.update'), ref, changes: BlockFields, base: z.record(z.string(), z.unknown()) }),
  z.object({ ...base, type: z.literal('block.delete'), ref }),
  /** this block's time is over (or not); with record, its length is added to the task's recorded time */
  z.object({ ...base, type: z.literal('block.done'), ref, done: z.boolean(), record: z.boolean().optional() }),
  /** a block changed here and in Google at once: keep Google's times or yours */
  z.object({ ...base, type: z.literal('block.resolve'), ref, keep: z.enum(['google', 'mine']) }),
  z.object({ ...base, type: z.literal('calendar.update'), ref, changes: z.object({
    shown: z.boolean().optional(), selected: z.boolean().optional(), countsAsBusy: z.boolean().optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), name: z.string().trim().min(1).max(200).optional(),
  }) }),
  z.object({ ...base, type: z.literal('undo'), batchId: uuid }),
]);
export type Op = z.infer<typeof OpSchema>;
export type OpType = Op['type'];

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
  notes?: Note[];
  views?: SavedView[];
  fields?: CustomField[];
  templates?: Template[];
  reviews?: Review[];
  calendars?: Calendar[];
  events?: CalEvent[];
  links?: TaskLink[];
  blocks?: TimeBlock[];
  nav?: NavPrefs;
  /** settings this change set (only the keys it touched) */
  settings?: Partial<SyncedSettings>;
  routines?: Routine[];
  groups?: RoutineGroup[];
  pauses?: RoutinePause[];
  /** the running timer after this change (null: none running) */
  timer?: RunningTimer | null;
  /** your decisions about suggestions this change made */
  suggestionStates?: SuggestionState[];
  /** tasks that left the working set (deleted) */
  removed?: string[];
  conflicts?: Conflict[];
  undo?: { undone: number; skipped: { entity: string; field: string; reason: string }[] };
  /** a failure: retry = try again later (server or network trouble); otherwise the op can never apply */
  error?: { message: string; code?: string; retry: boolean };
}
