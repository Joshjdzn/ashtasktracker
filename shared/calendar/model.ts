// The calendar's model, shared by the server and the device: calendars (your
// Google ones, and a local one for appointments made here), events (Google's
// mirrored, and your appointments), tasks tied to an appointment (prep, a
// follow-up), time blocks (time reserved for a task), and your availability
// (working hours, buffers, protected time) for capacity.
//
// Times: an event is either timed (instants, with the zone it was set in) or
// all-day (civil dates, the end exclusive as Google has it). A link's offset is
// either elapsed ("30 minutes before") or local ("2 days before, at 9 AM",
// "the next day"): see shared/calendar/links.ts.

import { z } from 'zod';
import { isRealDate, isWallTime } from '../time/civil';
import { isValidZone } from '../time/zone';
import { type Ref, TaskFields } from '../tasks/model';

const ref = TaskFields.shape.parentId.unwrap().unwrap();

export const CALENDAR_SOURCES = ['google', 'local', 'ics'] as const;
export type CalendarSource = (typeof CALENDAR_SOURCES)[number];

export interface Calendar {
  id: Ref;
  key: string | null;
  source: CalendarSource;
  accountEmail: string | null;
  externalId: string | null;
  name: string;
  color: string | null;
  tz: string | null;
  /** Google: owner, writer, reader, freeBusyReader */
  accessRole: string | null;
  /** synced (a Google calendar you chose); a local one always is */
  selected: boolean;
  /** shown in the views */
  shown: boolean;
  /** its events take time from your availability */
  countsAsBusy: boolean;
  /** the Ash Tasks calendar: where time blocks are written */
  isWriteTarget: boolean;
  syncedAt: string | null;
  syncError: string | null;
  deletedAt: string | null;
  updatedAt: string;
}

export const EVENT_STATUSES = ['confirmed', 'tentative', 'cancelled'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export interface CalEvent {
  id: Ref;
  key: string | null;
  calendarId: Ref;
  externalId: string | null;
  /** an instance of a recurring event: its series, and its slot in it */
  recurringEventId: string | null;
  originalStart: string | null;
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  /** timed: instants */
  startAt: string | null;
  endAt: string | null;
  /** all-day: the first day, and the day after the last */
  startDate: string | null;
  endDate: string | null;
  tz: string | null;
  status: EventStatus;
  transparency: 'opaque' | 'transparent';
  /** made here, or marked: an appointment (Google events are external unless a task is tied to them) */
  isAppointment: boolean;
  /** an Ash Tasks time block's copy in Google (shown as the block, not as an event) */
  blockKey: string | null;
  htmlLink: string | null;
  deletedAt: string | null;
  updatedAt: string;
}

export const LINK_RELATIONS = ['prep', 'followup', 'during', 'related'] as const;
export type LinkRelation = (typeof LINK_RELATIONS)[number];
export const LINK_DATES = ['scheduled', 'deadline', 'available'] as const;
export type LinkDate = (typeof LINK_DATES)[number];
export const ON_MOVE = ['auto', 'ask', 'never'] as const;
export const ON_CANCEL = ['ask', 'cancel', 'keep', 'unlink'] as const;

/** How a linked task is timed from its appointment: not at all, by elapsed minutes, or by local days (and a time). */
export type LinkOffset =
  | { kind: 'none' }
  | { kind: 'elapsed'; minutes: number }
  | { kind: 'local'; days: number; time: string | null };

export interface TaskLink {
  id: Ref;
  key: string | null;
  taskId: Ref;
  eventId: Ref;
  relation: LinkRelation;
  /** from the appointment's start or its end */
  anchor: 'start' | 'end';
  offset: LinkOffset;
  /** which of the task's dates follow the appointment */
  moves: LinkDate[];
  onMove: (typeof ON_MOVE)[number];
  onCancel: (typeof ON_CANCEL)[number];
  /** the appointment's times (and status) as the task's dates were last set from: a difference is a change to apply or ask about */
  appliedStart: string | null;
  appliedEnd: string | null;
  appliedStatus: string | null;
  /** you set one of its dates yourself: never moved by the appointment again */
  pinnedAt: string | null;
  decidedAt: string | null;
  deletedAt: string | null;
  updatedAt: string;
}

export const REMOTE_STATES = ['none', 'pending', 'synced', 'failed', 'conflict'] as const;
export type RemoteState = (typeof REMOTE_STATES)[number];

export interface TimeBlock {
  id: Ref;
  key: string | null;
  taskId: Ref;
  startAt: string;
  endAt: string;
  /** this block's time is over and counted; the task itself may still be open */
  doneAt: string | null;
  /** its copy in the Ash Tasks calendar: none (not connected), waiting to be written, written, failed, or changed in both places */
  remoteState: RemoteState;
  remoteError: string | null;
  /** Google's times when it was also changed there (a conflict to settle) */
  remoteStart: string | null;
  remoteEnd: string | null;
  deletedAt: string | null;
  updatedAt: string;
}

// ── your availability: working hours, buffers, protected time ──

const wall = z.string().refine(isWallTime, 'Use a time like 09:00.');
export const RangeSchema = z.tuple([wall, wall]).refine(([a, b]) => a < b, 'The end has to be after the start.');
export const ProtectedSchema = z.object({
  label: z.string().trim().min(1).max(60),
  /** 0 = Sunday … 6 = Saturday */
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  from: wall,
  to: wall,
}).refine((p) => p.from < p.to, 'The end has to be after the start.');
export const AvailabilitySchema = z.object({
  /** by weekday (0 = Sunday): the hours you'll take on work, one or two ranges; none is a day off */
  days: z.partialRecord(z.enum(['0', '1', '2', '3', '4', '5', '6']), z.array(RangeSchema).max(3)),
  /** kept free before and after each busy event */
  bufferMin: z.number().int().min(0).max(120).default(0),
  /** time that isn't for tasks (lunch, school run, a focus morning kept clear) */
  protected: z.array(ProtectedSchema).max(20).default([]),
});
export type Availability = z.infer<typeof AvailabilitySchema>;
export const DEFAULT_AVAILABILITY: Availability = {
  days: { 0: [], 1: [['09:00', '17:00']], 2: [['09:00', '17:00']], 3: [['09:00', '17:00']], 4: [['09:00', '17:00']], 5: [['09:00', '17:00']], 6: [] },
  bufferMin: 10,
  protected: [{ label: 'Lunch', weekdays: [1, 2, 3, 4, 5], from: '12:30', to: '13:15' }],
};

// ── what the calendar shows ──

/** The kinds of thing the calendar draws, each its own look, each can be hidden. */
export const CALENDAR_KINDS = ['events', 'appointments', 'tasks', 'deadlines', 'blocks', 'routines', 'linked'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];
export const CALENDAR_VIEWS = ['day', 'week', 'month', 'agenda'] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];
export const CalendarPrefsSchema = z.object({
  hidden: z.array(z.enum(CALENDAR_KINDS)).max(CALENDAR_KINDS.length).default([]),
  /** minutes before an appointment to be reminded (null: no reminder) */
  appointmentReminderMin: z.number().int().min(0).max(1440).nullable().default(30),
  /** a reminder when a time block starts */
  blockReminders: z.boolean().default(false),
});
export type CalendarPrefs = z.infer<typeof CalendarPrefsSchema>;
export const DEFAULT_CALENDAR_PREFS: CalendarPrefs = { hidden: [], appointmentReminderMin: 30, blockReminders: false };

// ── ops' fields ──

const instant = z.iso.datetime({ offset: true });
const date = z.string().refine(isRealDate, 'Use a date like 2026-12-01.');
const zone = z.string().refine(isValidZone, 'That isn’t a time zone.');

/** An appointment made here: timed (start, end, the zone it's in) or all-day (first day, and the day after the last). */
export const EventFields = z.object({
  title: z.string().trim().min(1, 'An appointment needs a title.').max(1000),
  description: z.string().max(20000).optional(),
  location: z.string().max(1000).optional(),
  allDay: z.boolean().optional(),
  startAt: instant.nullable().optional(),
  endAt: instant.nullable().optional(),
  startDate: date.nullable().optional(),
  endDate: date.nullable().optional(),
  tz: zone.nullable().optional(),
  status: z.enum(EVENT_STATUSES).optional(),
  calendarId: ref.optional(),
});
export type EventFieldsInput = z.infer<typeof EventFields>;

export const LinkOffsetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('elapsed'), minutes: z.number().int().min(-525600).max(525600) }),
  z.object({ kind: z.literal('local'), days: z.number().int().min(-366).max(366), time: wall.nullable() }),
]);

export const LinkFields = z.object({
  relation: z.enum(LINK_RELATIONS).optional(),
  anchor: z.enum(['start', 'end']).optional(),
  offset: LinkOffsetSchema.optional(),
  moves: z.array(z.enum(LINK_DATES)).max(3).optional(),
  onMove: z.enum(ON_MOVE).optional(),
  onCancel: z.enum(ON_CANCEL).optional(),
});
export type LinkFieldsInput = z.infer<typeof LinkFields>;

export const BlockFields = z.object({
  startAt: instant,
  endAt: instant,
}).refine((b) => Date.parse(b.endAt) > Date.parse(b.startAt), 'A block ends after it starts.')
  .refine((b) => Date.parse(b.endAt) - Date.parse(b.startAt) <= 24 * 3_600_000, 'A block is a day long at most.');
