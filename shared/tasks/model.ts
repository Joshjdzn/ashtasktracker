// The shape of tasks and everything around them, as the client and the server
// exchange them. A task travels with its children (checklist, people, tags,
// dependencies) as one record. That's what sync sends and what an edit
// returns, so the device never has to stitch pieces together.

import { z } from 'zod';
import { isRealDate, isWallTime } from '../time/civil';
import type { Measure, Policy, RuleSpec } from '../recurrence/rule';
import { type ItemNotify, ItemNotifySchema } from '../notify';

export const STATUSES = ['inbox', 'open', 'in_progress', 'waiting', 'someday', 'done', 'skipped', 'canceled', 'missed'] as const;
export type Status = (typeof STATUSES)[number];
export const TERMINAL: ReadonlySet<Status> = new Set(['done', 'skipped', 'canceled', 'missed']);
export const PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const NECESSITIES = ['must', 'optional'] as const;
export type Necessity = (typeof NECESSITIES)[number];
export const CHANNELS = ['text', 'imessage', 'whatsapp', 'email', 'call', 'discord', 'other'] as const;
export type Channel = (typeof CHANNELS)[number];
export const ROLES = ['requester', 'promised_to', 'responsible', 'involved', 'waiting_on', 'for'] as const;
export type Role = (typeof ROLES)[number];

export const CHANNEL_LABEL: Record<Channel, string> = {
  text: 'Text', imessage: 'iMessage', whatsapp: 'WhatsApp', email: 'Email', call: 'Call', discord: 'Discord', other: 'Other',
};
export const ROLE_LABEL: Record<Role, string> = {
  requester: 'Asked by', promised_to: 'Promised to', responsible: 'Delegated to', involved: 'With', waiting_on: 'Owed by', for: 'For',
};

/**
 * A reference to a row: the server's id, or "k:<uuid>" for one this device
 * created that the server may not have yet. The server resolves both.
 */
export type Ref = number | `k:${string}`;
export const isLocalRef = (r: Ref | string | null | undefined): r is `k:${string}` => typeof r === 'string' && r.startsWith('k:');

export interface ChecklistItem { id: Ref; key: string | null; text: string; done: boolean; rank: string }
export interface TaskPerson { personId: Ref; role: Role }

export interface Task {
  id: Ref;
  /** the key the device that created it chose (a uuid), so it can match its own copy */
  key: string | null;
  /** 'occurrence': one occurrence of a routine (docs/recurrence.md); 'milestone': a project's checkpoint (a task in every other way) */
  kind: 'task' | 'milestone' | 'occurrence';
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  necessity: Necessity | null;
  channel: Channel | null;
  parentId: Ref | null;
  projectId: Ref | null;
  sectionId: Ref | null;
  areaId: Ref | null;
  scheduledDate: string | null;
  scheduledTime: string | null; // 'HH:MM'
  durationMin: number | null;
  deadlineDate: string | null;
  deadlineTime: string | null;
  availableDate: string | null;
  availableTime: string | null;
  estimateMin: number | null;
  waitingFor: string | null;
  /** when it started waiting on someone (delegated, or owed to you) */
  waitingSince: string | null;
  /** when what's owed to you is due */
  expectedBy: string | null;
  /** the first date it was due (deadline, or expected): kept when it moves, so a renegotiated commitment says from what */
  firstDueDate: string | null;
  /** the day to follow up, and how often after that */
  followUpDate: string | null;
  followUpEveryDays: number | null;
  /** minutes recorded with the timer or added by hand (a running timer adds to it on screen) */
  trackedMin: number;
  /** its own reminders (null: your defaults) */
  notify: ItemNotify | null;
  tags: string[];
  people: TaskPerson[];
  checklist: ChecklistItem[];
  dependsOn: Ref[];
  rank: string;
  source: string;
  timesPostponed: number;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  version: number;
  // ── routine occurrences (null / defaults for ordinary tasks) ──
  routineId: Ref | null;
  occurrenceKey: string | null;
  /** "Morning", "Evening" */
  slotLabel: string | null;
  /** when it's on time: [windowStart, windowEnd) */
  windowStart: string | null;
  windowEnd: string | null;
  /** how it completes: tick it, or reach a target (times, minutes, an amount) */
  measure: Measure;
  target: number | null;
  stretch: number | null;
  unit: string | null;
  progress: number;
  /** keep-the-latest: how many before it were missed */
  missedCount: number;
  /** edited on its own, so schedule changes leave it alone */
  detached: boolean;
}

/** The occurrence fields of an ordinary task. */
export const NOT_AN_OCCURRENCE = {
  kind: 'task', routineId: null, occurrenceKey: null, slotLabel: null, windowStart: null, windowEnd: null,
  measure: 'check', target: null, stretch: null, unit: null, progress: 0, missedCount: 0, detached: false,
} as const satisfies Partial<Task>;

export interface Area {
  id: Ref; key: string | null; name: string; color: string; rank: string;
  /** "what good looks like here" */
  standard: string;
  /** review it every N days (null: no reviews), and when it last was */
  reviewEveryDays: number | null; lastReviewedAt: string | null;
  archivedAt: string | null; deletedAt: string | null; updatedAt: string;
}
export const PROJECT_STATUSES = ['planning', 'active', 'on_hold', 'done'] as const;
export interface Project {
  id: Ref; key: string | null; name: string; areaId: Ref | null; status: (typeof PROJECT_STATUSES)[number] | 'archived'; outcome: string;
  deadlineDate: string | null; rank: string; sections: Section[]; completedAt: string | null;
  /** archived: out of active lists (with its tasks), kept whole; restoring clears it */
  archivedAt: string | null;
  deletedAt: string | null; updatedAt: string;
}
export interface Section { id: Ref; key: string | null; name: string; rank: string }
export const PERSON_CATEGORIES = ['family', 'friend', 'work', 'contractor', 'service', 'other'] as const;
export type PersonCategory = (typeof PERSON_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<PersonCategory, string> = { family: 'Family', friend: 'Friends', work: 'Work', contractor: 'Contractors', service: 'Services', other: 'Other' };
export interface Person {
  id: Ref; key: string | null; name: string; isSelf: boolean; relationship: string; preferredChannel: Channel | null;
  /** optional: family, friends, work, contractors, services */
  category: PersonCategory | null;
  /** a few lines about them (not the dated log: that's notes) */
  about: string;
  /** be in touch at least every N days (null: no nudge) */
  keepInTouchDays: number | null;
  archivedAt: string | null; deletedAt: string | null; updatedAt: string;
}
export const NOTE_KINDS = ['note', 'follow_up', 'call', 'message', 'meeting', 'replied'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
/** A follow-up note with nothing more to say (the kind says it all) */
export const FOLLOWED_UP = 'Followed up';
export const NOTE_KIND_LABEL: Record<NoteKind, string> = { note: 'Note', follow_up: 'Followed up', call: 'Call', message: 'Message', meeting: 'Met', replied: 'Replied' };
/** A dated note: on a person, a task or a project (a follow-up on Sam's task is in both logs). */
export interface Note {
  id: Ref; key: string | null; personId: Ref | null; taskId: Ref | null; projectId: Ref | null; kind: NoteKind; body: string;
  /** when it happened (yours to change) */
  notedAt: string; createdAt: string; updatedAt: string; deletedAt: string | null;
}
export const PRESETS = ['communication', 'chore', 'bill', 'maintenance', 'habit', 'work', 'admin', 'anniversary', 'custom'] as const;
export type Preset = (typeof PRESETS)[number];
export interface RoutineTemplate {
  checklist?: string[];
  tags?: string[];
  people?: TaskPerson[];
  description?: string;
}
export interface RuleVersionRecord { id: Ref; key: string | null; layer: 'base' | 'override'; effectiveFrom: string; effectiveUntil: string | null; spec: RuleSpec }
export interface Routine {
  id: Ref; key: string | null; title: string; description: string; groupId: Ref | null; areaId: Ref | null; projectId: Ref | null;
  preset: Preset; status: 'active' | 'ended'; priority: Priority; necessity: Necessity; channel: Channel | null; missedPolicy: Policy;
  template: RoutineTemplate; estimateMin: number | null; rules: RuleVersionRecord[]; lastCompletedAt: string | null;
  /** its own reminders (null: your defaults) */
  notify: ItemNotify | null;
  /** an important date of someone's (a birthday, an anniversary) */
  personId: Ref | null;
  /** a prep routine (buy a gift) for that date's routine */
  prepFor: Ref | null;
  /** the original date (year 1904: unknown), for "turns 61" */
  originDate: string | null;
  /** after-completion routines: the latest occurrence (the next is planned from it) */
  lastOccurrence: { key: string; date: string; completedAt: string | null; status: Status } | null;
  rank: string; createdAt: string; updatedAt: string; deletedAt: string | null; version: number;
}
export interface RoutineGroup { id: Ref; key: string | null; name: string; color: string | null; rank: string; deletedAt: string | null; updatedAt: string }
/** A pause: one routine, a group, or (both null) everything: Away Mode. endsOn 9999-12-31 = until you resume. */
export interface RoutinePause {
  id: Ref; key: string | null; routineId: Ref | null; groupId: Ref | null; startsOn: string; endsOn: string; reason: string;
  exceptRoutines: Ref[]; deletedAt: string | null; updatedAt: string;
}
export const OPEN_ENDED = '9999-12-31';
export interface RunningTimer { id: number; taskId: Ref; startedAt: string }

export interface SavedView { id: Ref; key: string | null; name: string; query: string; groupBy: GroupBy; sort: SortBy; pinned: boolean; rank: string; deletedAt: string | null; updatedAt: string }
export const GROUP_BYS = ['none', 'area', 'project', 'day', 'priority', 'status', 'tag'] as const;
export type GroupBy = (typeof GROUP_BYS)[number];
export const SORT_BYS = ['smart', 'due', 'scheduled', 'created', 'title', 'priority'] as const;
export type SortBy = (typeof SORT_BYS)[number];

/** Navigation: the order of sidebar items, hidden ones, and which four sit in the phone tab bar. */
export interface NavPrefs { order: string[]; hidden: string[]; tabs: string[] }
export const NAV_ITEMS = ['overview', 'today', 'inbox', 'upcoming', 'routines', 'tasks', 'waiting', 'commitments', 'projects', 'areas', 'people', 'communications', 'archive'] as const;
export const DEFAULT_NAV: NavPrefs = { order: [...NAV_ITEMS], hidden: [], tabs: ['today', 'inbox', 'upcoming', 'routines'] };

/** Overview: which widgets, in what order (ids from OVERVIEW_WIDGETS). */
export const OVERVIEW_WIDGETS = ['capture', 'attention', 'due', 'routines', 'comms', 'waiting', 'upcoming', 'deadlines', 'projects', 'goals', 'wins'] as const;
export type OverviewWidget = (typeof OVERVIEW_WIDGETS)[number];
export interface OverviewPrefs { order: OverviewWidget[]; hidden: OverviewWidget[] }
export const DEFAULT_OVERVIEW: OverviewPrefs = { order: [...OVERVIEW_WIDGETS], hidden: [] };
/** Up to three tasks you picked for a day (in the end-of-day review, for tomorrow). */
export interface Priorities { date: string; refs: Ref[] }
/** The small settings that travel with your data. `reviewedOn`: the last day you finished the end-of-day review. */
export interface SyncedSettings { overview: OverviewPrefs | null; priorities: Priorities | null; reviewedOn: string | null }
export const NO_SETTINGS: SyncedSettings = { overview: null, priorities: null, reviewedOn: null };

/** Everything a device keeps: sync's answer. */
export interface WorkingSet {
  settings: SyncedSettings;
  tasks: Task[];
  routines: Routine[];
  groups: RoutineGroup[];
  pauses: RoutinePause[];
  timer: RunningTimer | null;
  projects: Project[];
  areas: Area[];
  people: Person[];
  notes: Note[];
  tags: string[];
  views: SavedView[];
  nav: NavPrefs;
  /** pass back as `since` for the next delta; `epoch` changes when a restore makes deltas meaningless */
  cursor: string;
  epoch: string;
  full: boolean;
}

// ── edits: which task fields can be changed, and their validation ─────────

const date = z.string().refine(isRealDate, 'Use a real date.').nullable();
const time = z.string().refine(isWallTime, 'Use a time like 14:30.').nullable();
const ref = z.union([z.number().int().positive(), z.string().regex(/^k:[0-9a-f-]{36}$/) as unknown as z.ZodType<`k:${string}`>]);

export const TaskFields = z.object({
  title: z.string().trim().min(1, 'A task needs a title.').max(500),
  description: z.string().max(20000),
  status: z.enum(STATUSES).refine((s) => s !== 'missed', 'Only routines can mark something missed.'),
  priority: z.enum(PRIORITIES),
  necessity: z.enum(NECESSITIES).nullable(),
  channel: z.enum(CHANNELS).nullable(),
  parentId: ref.nullable(),
  projectId: ref.nullable(),
  sectionId: ref.nullable(),
  areaId: ref.nullable(),
  scheduledDate: date,
  scheduledTime: time,
  durationMin: z.number().int().min(1).max(1440).nullable(),
  deadlineDate: date,
  deadlineTime: time,
  availableDate: date,
  availableTime: time,
  estimateMin: z.number().int().min(0).max(10000).nullable(),
  waitingFor: z.string().trim().max(200).nullable(),
  expectedBy: date,
  followUpDate: date,
  followUpEveryDays: z.number().int().min(1).max(365).nullable(),
  notify: ItemNotifySchema.nullable(),
  /** a project's milestone, or an ordinary task */
  kind: z.enum(['task', 'milestone']),
  tags: z.array(z.string().trim().min(1).max(60)).max(30),
  people: z.array(z.object({ personId: ref, role: z.enum(ROLES) })).max(30),
  rank: z.string().min(1).max(64),
}).partial();
export type TaskChanges = z.infer<typeof TaskFields>;
export const TASK_FIELD_NAMES = Object.keys(TaskFields.shape) as (keyof TaskChanges)[];
