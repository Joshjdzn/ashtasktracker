// Records for the pure tests (shared/intel and friends): a task, an event, a
// link, a block, a project, a person, an area, a routine, and a world of them
// at a moment in New York.

import { NOT_AN_OCCURRENCE, type Area, type Person, type Project, type Ref, type Routine, type Task } from '../shared/tasks/model';
import type { Availability, CalEvent, Calendar, TaskLink, TimeBlock } from '../shared/calendar/model';
import { DEFAULT_AVAILABILITY } from '../shared/calendar/model';
import { logicalDate } from '../shared/time/logicalday';
import { world, type World } from '../shared/intel/world';

export const NY = 'America/New_York';
let n = 1000;
const at = '2026-11-01T12:00:00Z';

export function mkTask(p: Partial<Task> & { title: string }): Task {
  n++;
  return {
    id: n, key: null, description: '', status: 'open', priority: 'normal', necessity: null, channel: null, parentId: null, projectId: null, sectionId: null, areaId: null,
    scheduledDate: null, scheduledTime: null, durationMin: null, deadlineDate: null, deadlineTime: null, availableDate: null, availableTime: null, startDate: null, endDate: null,
    estimateMin: null, waitingFor: null, waitingSince: null, expectedBy: null, firstDueDate: null, followUpDate: null, followUpEveryDays: null, trackedMin: 0, notify: null,
    tags: [], people: [], checklist: [], dependsOn: [], fields: {}, attachments: [], rank: `m${String(n).padStart(5, '0')}`, source: 'manual',
    timesPostponed: 0, completedAt: null, createdAt: at, updatedAt: at, deletedAt: null, version: 1, ...NOT_AN_OCCURRENCE, kind: 'task', ...p,
  };
}
export function mkEvent(p: Partial<CalEvent> & { title: string }): CalEvent {
  n++;
  return {
    id: n, key: null, calendarId: 1, externalId: null, recurringEventId: null, originalStart: null, description: '', location: '', allDay: false,
    startAt: null, endAt: null, startDate: null, endDate: null, tz: NY, status: 'confirmed', transparency: 'opaque', isAppointment: true, blockKey: null, htmlLink: null,
    deletedAt: null, updatedAt: at, ...p,
  };
}
export function mkLink(p: Partial<TaskLink> & { taskId: Ref; eventId: Ref }): TaskLink {
  n++;
  return {
    id: n, key: null, relation: 'prep', anchor: 'start', offset: { kind: 'none' }, moves: [], onMove: 'ask', onCancel: 'ask',
    appliedStart: null, appliedEnd: null, appliedStatus: null, pinnedAt: null, decidedAt: null, deletedAt: null, updatedAt: at, ...p,
  };
}
export const mkBlock = (taskId: Ref, startAt: string, endAt: string, p: Partial<TimeBlock> = {}): TimeBlock => ({
  id: ++n, key: null, taskId, startAt, endAt, doneAt: null, remoteState: 'none', remoteError: null, remoteStart: null, remoteEnd: null, deletedAt: null, updatedAt: at, ...p,
});
export function mkProject(p: Partial<Project> & { name: string }): Project {
  n++;
  return {
    id: n, key: null, areaId: null, status: 'active', outcome: '', startDate: null, deadlineDate: null, rank: `p${n}`, sections: [], completedAt: null, archivedAt: null,
    health: null, fieldIds: [], templateId: null, templateVersion: null, attachments: [], deletedAt: null, updatedAt: at, ...p,
  };
}
export function mkPerson(p: Partial<Person> & { name: string }): Person {
  n++;
  return { id: n, key: null, isSelf: false, relationship: '', preferredChannel: null, contacts: [], category: null, about: '', keepInTouchDays: null, archivedAt: null, deletedAt: null, updatedAt: at, ...p };
}
export function mkArea(p: Partial<Area> & { name: string }): Area {
  n++;
  return { id: n, key: null, color: '#888888', rank: `a${n}`, standard: '', reviewEveryDays: null, lastReviewedAt: null, archivedAt: null, deletedAt: null, updatedAt: at, ...p };
}
export function mkRoutine(p: Partial<Routine> & { title: string }): Routine {
  n++;
  return {
    id: n, key: null, description: '', groupId: null, areaId: null, projectId: null, preset: 'chore', status: 'active', priority: 'normal', necessity: 'optional', channel: null,
    missedPolicy: 'carry_one', template: {}, estimateMin: null, rules: [{ id: n + 5000, key: null, layer: 'base', effectiveFrom: '2026-10-01', effectiveUntil: null, spec: {} as never }],
    lastCompletedAt: null, creates: 'task', templateId: null, carryCap: null, notify: null, personId: null, prepFor: null, originDate: null, lastOccurrence: null,
    rank: `r${n}`, createdAt: at, updatedAt: at, deletedAt: null, version: 1, ...p,
  };
}
export const CALENDAR: Calendar = {
  id: 1, key: null, source: 'local', accountEmail: null, externalId: null, name: 'Appointments', color: null, tz: NY, accessRole: null,
  selected: true, shown: true, countsAsBusy: true, isWriteTarget: false, syncedAt: null, syncError: null, deletedAt: null, updatedAt: at,
};

export const ME = mkPerson({ name: 'Me', isSelf: true });

/** Weekdays 9 to 5 (the default), no protected time, no buffer: easy to count. */
export const NINE_TO_FIVE: Availability = { ...DEFAULT_AVAILABILITY, protected: [], bufferMin: 0 };

export interface Scene {
  now: string;
  tasks?: Task[]; projects?: Project[]; areas?: Area[]; people?: Person[]; events?: CalEvent[]; links?: TaskLink[]; blocks?: TimeBlock[]; routines?: Routine[];
  availability?: Availability;
}

/** A world at `now` (an instant) in New York, with you as ME. */
export function mkWorld(s: Scene): World {
  const now = new Date(s.now);
  let k = 0;
  return world({
    day: { now, today: logicalDate(now, NY, '04:00'), tz: NY, rollover: '04:00', selfId: ME.id, weekStart: 1 },
    tasks: s.tasks ?? [], projects: s.projects ?? [], areas: s.areas ?? [], people: [ME, ...(s.people ?? [])], calendars: [CALENDAR], events: s.events ?? [],
    links: s.links ?? [], blocks: s.blocks ?? [], routines: s.routines ?? [], availability: s.availability ?? NINE_TO_FIVE, health: null,
    newKey: () => `00000000-0000-4000-8000-${String(++k).padStart(12, '0')}`,
  });
}
