// Phase 6, pure: what the calendar draws for a range (each kind, hidden kinds
// and calendars, cancelled appointments, timed tasks without a length), the
// ranges the views cover, and how overlapping items share a day column.

import { describe, expect, it } from 'vitest';
import { NOT_AN_OCCURRENCE, type Task } from '../shared/tasks/model';
import type { Calendar, CalEvent, TaskLink, TimeBlock } from '../shared/calendar/model';
import { calendarItems, itemsOn, layoutDay, rangeOf, slotAt, step } from '../shared/calendar/view';

const NY = 'America/New_York';
let n = 100;
const task = (p: Partial<Task> & { title: string }): Task => ({
  id: ++n, key: null, description: '', status: 'open', priority: 'normal', necessity: null, channel: null, parentId: null, projectId: null, sectionId: null, areaId: null,
  scheduledDate: null, scheduledTime: null, durationMin: null, deadlineDate: null, deadlineTime: null, availableDate: null, availableTime: null, startDate: null, endDate: null,
  estimateMin: null, waitingFor: null, waitingSince: null, expectedBy: null, firstDueDate: null, followUpDate: null, followUpEveryDays: null, trackedMin: 0, notify: null,
  tags: [], people: [], checklist: [], dependsOn: [], fields: {}, attachments: [], rank: 'm', source: 'manual',
  timesPostponed: 0, completedAt: null, createdAt: '', updatedAt: '', deletedAt: null, version: 1, ...NOT_AN_OCCURRENCE, kind: 'task', ...p,
});
const cal = (p: Partial<Calendar> & { id: number; name: string }): Calendar => ({
  key: null, source: 'google', accountEmail: 'me@example.com', externalId: p.name, color: '#3b82f6', tz: NY, accessRole: 'owner', selected: true, shown: true, countsAsBusy: true,
  isWriteTarget: false, syncedAt: null, syncError: null, deletedAt: null, updatedAt: '', ...p,
});
const ev = (p: Partial<CalEvent> & { title: string }): CalEvent => ({
  id: ++n, key: null, calendarId: 1, externalId: null, recurringEventId: null, originalStart: null, description: '', location: '', allDay: false,
  startAt: null, endAt: null, startDate: null, endDate: null, tz: NY, status: 'confirmed', transparency: 'opaque', isAppointment: false, blockKey: null, htmlLink: null,
  deletedAt: null, updatedAt: '', ...p,
});
const link = (taskId: number, eventId: number, p: Partial<TaskLink> = {}): TaskLink => ({
  id: ++n, key: null, taskId, eventId, relation: 'prep', anchor: 'start', offset: { kind: 'none' }, moves: ['scheduled'], onMove: 'ask', onCancel: 'ask',
  appliedStart: null, appliedEnd: null, appliedStatus: null, pinnedAt: null, decidedAt: null, deletedAt: null, updatedAt: '', ...p,
});
const blk = (taskId: number, startAt: string, endAt: string, p: Partial<TimeBlock> = {}): TimeBlock => ({
  id: ++n, key: null, taskId, startAt, endAt, doneAt: null, remoteState: 'synced', remoteError: null, remoteStart: null, remoteEnd: null, deletedAt: null, updatedAt: '', ...p,
});

describe('ranges', () => {
  it('day, week (from your first weekday), the month’s whole weeks, and two weeks of agenda; ← and → step by each', () => {
    expect(rangeOf('day', '2027-03-10', 1)).toMatchObject({ from: '2027-03-10', to: '2027-03-11' });
    expect(rangeOf('week', '2027-03-10', 1)).toMatchObject({ from: '2027-03-08', to: '2027-03-15' });
    expect(rangeOf('week', '2027-03-10', 0)).toMatchObject({ from: '2027-03-07', to: '2027-03-14' });
    const m = rangeOf('month', '2027-03-10', 1);
    expect(m).toMatchObject({ from: '2027-03-01', to: '2027-04-05' });
    expect(m.days.length % 7).toBe(0);
    expect(rangeOf('agenda', '2027-03-10', 1).days.length).toBe(14);
    expect(step('month', '2027-01-31', 1)).toBe('2027-02-01');
    expect(step('week', '2027-03-10', -1)).toBe('2027-03-03');
  });
});

describe('what’s drawn', () => {
  const work = cal({ id: 1, name: 'Work' });
  const family = cal({ id: 2, name: 'Family', countsAsBusy: false });
  const hiddenCal = cal({ id: 3, name: 'Holidays', shown: false });
  const local = cal({ id: 4, name: 'Appointments', source: 'local', accountEmail: null });

  const standup = ev({ title: 'Stand-up', calendarId: 1, startAt: '2027-03-10T14:00:00Z', endAt: '2027-03-10T14:15:00Z' });
  const dinner = ev({ title: 'Family dinner', calendarId: 2, startAt: '2027-03-10T23:00:00Z', endAt: '2027-03-11T01:00:00Z' });
  const holiday = ev({ title: 'A holiday', calendarId: 3, allDay: true, startDate: '2027-03-10', endDate: '2027-03-11' });
  const dentist = ev({ title: 'Dentist', calendarId: 4, isAppointment: true, startAt: '2027-03-10T19:00:00Z', endAt: '2027-03-10T20:00:00Z', location: '12 High St' });
  const cancelledCall = ev({ title: 'Call with the bank', calendarId: 1, isAppointment: true, status: 'cancelled', startAt: '2027-03-10T16:00:00Z', endAt: '2027-03-10T16:30:00Z' });
  const cancelledParty = ev({ title: 'Party', calendarId: 1, status: 'cancelled', startAt: '2027-03-10T22:00:00Z', endAt: '2027-03-10T23:00:00Z' });
  const blockCopy = ev({ title: 'Report', calendarId: 1, blockKey: 'abc', startAt: '2027-03-10T15:00:00Z', endAt: '2027-03-10T16:00:00Z' });
  const conference = ev({ title: 'Conference', calendarId: 1, allDay: true, startDate: '2027-03-09', endDate: '2027-03-12' });

  const report = task({ title: 'Write the report', scheduledDate: '2027-03-10', estimateMin: 120 });
  const call = task({ title: 'Call the plumber', scheduledDate: '2027-03-10', scheduledTime: '09:00' });
  const booked = task({ title: 'Pack the bag', scheduledDate: '2027-03-10', scheduledTime: '13:00', durationMin: 30 });
  const docs = task({ title: 'Bring the insurance card', deadlineDate: '2027-03-09' });
  const taxes = task({ title: 'File taxes', scheduledDate: '2027-03-10', deadlineDate: '2027-03-10' });
  const cancelled = task({ title: 'Old plan', status: 'canceled', scheduledDate: '2027-03-10' });
  const done = task({ title: 'Book the car', status: 'done', scheduledDate: '2027-03-10', deadlineDate: '2027-03-11' });
  const bankPrep = task({ title: 'Print the statements', scheduledDate: '2027-03-10' });
  const gym = task({ title: 'Gym', scheduledDate: '2027-03-10', scheduledTime: '07:00', durationMin: 60, kind: 'occurrence', routineId: 9, occurrenceKey: '2027-03-10' });

  const input = {
    calendars: [work, family, hiddenCal, local], events: [standup, dinner, holiday, dentist, cancelledCall, cancelledParty, blockCopy, conference],
    tasks: [report, call, booked, docs, taxes, cancelled, done, bankPrep, gym],
    blocks: [blk(Number(report.id), '2027-03-10T15:00:00Z', '2027-03-10T16:00:00Z', { remoteState: 'conflict' })],
    links: [link(Number(docs.id), Number(dentist.id)), link(Number(bankPrep.id), Number(cancelledCall.id))],
    occurrences: [{ routineId: 9, task: gym, planned: false }],
  };

  it('each kind, as itself, in order: all-day first, then by time', () => {
    const items = calendarItems(input, '2027-03-08', '2027-03-15', NY);
    const by = (title: string) => items.filter((i) => i.title === title);
    expect(by('Stand-up')[0]).toMatchObject({ kind: 'events', detail: 'Work', busy: true });
    expect(by('Family dinner')[0]).toMatchObject({ kind: 'events', busy: false }); // that calendar doesn't count as busy
    expect(by('Dentist')[0]).toMatchObject({ kind: 'appointments', detail: '12 High St', busy: true });
    expect(by('A holiday')).toEqual([]); // a hidden calendar
    expect(by('Party')).toEqual([]); // cancelled, and nothing tied to it
    expect(by('Call with the bank')[0]).toMatchObject({ kind: 'appointments', cancelled: true }); // cancelled, but a task is tied to it
    expect(by('Report')).toEqual([]); // the Google copy of a block is drawn as the block
    expect(by('Conference')[0]).toMatchObject({ allDay: true, startDate: '2027-03-09', endDate: '2027-03-12' });

    expect(by('Write the report').map((i) => [i.kind, i.allDay])).toEqual([['tasks', true], ['blocks', false]]);
    expect(by('Write the report').find((i) => i.kind === 'blocks')).toMatchObject({ attention: 'conflict', busy: true });
    // a time with no length: a mark, not an invented hour
    expect(by('Call the plumber')[0]).toMatchObject({ kind: 'tasks', allDay: false, start: '2027-03-10T14:00:00.000Z', end: '2027-03-10T14:00:00.000Z', noLength: true });
    expect(by('Pack the bag')[0]).toMatchObject({ end: '2027-03-10T18:30:00.000Z', noLength: false });
    expect(by('Bring the insurance card')[0]).toMatchObject({ kind: 'deadlines', detail: 'Due · Prep for Dentist', startDate: '2027-03-09' });
    expect(by('File taxes')).toEqual([expect.objectContaining({ kind: 'tasks', due: true })]); // due the day it's planned: once, marked due
    expect(by('Old plan')).toEqual([]);
    expect(by('Book the car')).toEqual([expect.objectContaining({ kind: 'tasks', done: true })]); // done: no deadline left to show
    expect(by('Print the statements')[0]).toMatchObject({ kind: 'linked', detail: 'Prep for Call with the bank' });
    expect(by('Gym')).toEqual([expect.objectContaining({ kind: 'routines', routineId: 9 })]); // a routine, once (not also as a task)
    expect(items.findIndex((i) => !i.allDay)).toBeGreaterThan(items.findLastIndex((i) => i.allDay));
  });

  it('hidden kinds are left out', () => {
    const items = calendarItems(input, '2027-03-08', '2027-03-15', NY, ['events', 'blocks', 'deadlines', 'routines']);
    expect(new Set(items.map((i) => i.kind))).toEqual(new Set(['appointments', 'tasks', 'linked']));
  });

  it('a day’s items, and only what overlaps it (an evening event that runs past midnight is on both days)', () => {
    const items = calendarItems(input, '2027-03-08', '2027-03-15', NY);
    const wed = itemsOn(items, '2027-03-10', NY), thu = itemsOn(items, '2027-03-11', NY);
    expect(wed.allDay.map((i) => i.title).sort()).toEqual(['Book the car', 'Conference', 'File taxes', 'Print the statements', 'Write the report']);
    expect(thu.allDay.map((i) => i.title)).toEqual(['Conference']);
    expect(thu.timed.map((i) => i.title)).toEqual([]); // dinner ends 8 PM in New York the same day
    expect(wed.timed.map((i) => i.title)).toContain('Family dinner');
  });
});

describe('a day column', () => {
  it('overlapping items side by side, the rest full width; marks get room to be read and tapped', () => {
    const items = calendarItems({
      calendars: [cal({ id: 1, name: 'Work' })], tasks: [task({ title: 'Mark', scheduledDate: '2027-03-10', scheduledTime: '13:00' })], blocks: [], links: [],
      events: [
        ev({ title: 'A', startAt: '2027-03-10T14:00:00Z', endAt: '2027-03-10T15:00:00Z' }),
        ev({ title: 'B', startAt: '2027-03-10T14:30:00Z', endAt: '2027-03-10T15:30:00Z' }),
        ev({ title: 'C', startAt: '2027-03-10T15:00:00Z', endAt: '2027-03-10T16:00:00Z' }),
        ev({ title: 'D', startAt: '2027-03-10T20:00:00Z', endAt: '2027-03-10T21:00:00Z' }),
      ],
    }, '2027-03-10', '2027-03-11', NY);
    const placed = layoutDay(itemsOn(items, '2027-03-10', NY).timed, '2027-03-10', NY);
    const at = (t: string) => placed.find((p) => p.item.title === t)!;
    expect(at('A')).toMatchObject({ top: 540, height: 60, col: 0, cols: 2 });
    expect(at('B')).toMatchObject({ top: 570, col: 1, cols: 2 });
    expect(at('C')).toMatchObject({ top: 600, col: 0, cols: 2 }); // A has ended: C takes its column
    expect(at('D')).toMatchObject({ col: 0, cols: 1 });
    expect(at('Mark')).toMatchObject({ top: 780, height: 20, cols: 1 });
  });

  it('a tap becomes a time, snapped to a quarter hour, in your zone (across the clock change too)', () => {
    expect(slotAt('2027-03-10', 9 * 60 + 7, NY)).toBe('2027-03-10T14:00:00.000Z');
    expect(slotAt('2027-03-15', 9 * 60 + 8, NY)).toBe('2027-03-15T13:15:00.000Z');
  });
});
