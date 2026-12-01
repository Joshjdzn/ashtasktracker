// Phase 6, pure: when a task tied to an appointment falls (elapsed or local,
// across a clock change and in another zone), what happens when the
// appointment moves or is cancelled, and a day's capacity.

import { describe, expect, it } from 'vitest';
import { NOT_AN_OCCURRENCE, type Task } from '../shared/tasks/model';
import type { CalEvent, TaskLink, TimeBlock } from '../shared/calendar/model';
import { DEFAULT_AVAILABILITY } from '../shared/calendar/model';
import { anchorPoint, decide, eventTimes, linkDates, linkQuestions, linkState } from '../shared/calendar/links';
import { dayCapacity, suggestMoves, tasksForDay } from '../shared/calendar/capacity';

const NY = 'America/New_York';
let n = 0;
export function mkTask(p: Partial<Task> & { title: string }): Task {
  n++;
  return {
    id: n, key: null, description: '', status: 'open', priority: 'normal', necessity: null, channel: null, parentId: null, projectId: null, sectionId: null, areaId: null,
    scheduledDate: null, scheduledTime: null, durationMin: null, deadlineDate: null, deadlineTime: null, availableDate: null, availableTime: null, startDate: null, endDate: null,
    estimateMin: null, waitingFor: null, waitingSince: null, expectedBy: null, firstDueDate: null, followUpDate: null, followUpEveryDays: null, trackedMin: 0, notify: null,
    tags: [], people: [], checklist: [], dependsOn: [], fields: {}, attachments: [], rank: `m${String(n).padStart(3, '0')}`, source: 'manual',
    timesPostponed: 0, completedAt: null, createdAt: '2026-11-28T12:00:00Z', updatedAt: '2026-11-28T12:00:00Z', deletedAt: null, version: 1, ...NOT_AN_OCCURRENCE, kind: 'task', ...p,
  };
}
export function mkEvent(p: Partial<CalEvent> & { title: string }): CalEvent {
  n++;
  return {
    id: n, key: null, calendarId: 1, externalId: null, recurringEventId: null, originalStart: null, description: '', location: '', allDay: false,
    startAt: null, endAt: null, startDate: null, endDate: null, tz: NY, status: 'confirmed', transparency: 'opaque', isAppointment: true, blockKey: null, htmlLink: null,
    deletedAt: null, updatedAt: '2026-11-28T12:00:00Z', ...p,
  };
}
export function mkLink(p: Partial<TaskLink> & { taskId: TaskLink['taskId']; eventId: TaskLink['eventId'] }): TaskLink {
  n++;
  return {
    id: n, key: null, relation: 'prep', anchor: 'start', offset: { kind: 'none' }, moves: ['scheduled'], onMove: 'ask', onCancel: 'ask',
    appliedStart: null, appliedEnd: null, appliedStatus: null, pinnedAt: null, decidedAt: null, deletedAt: null, updatedAt: '2026-11-28T12:00:00Z', ...p,
  };
}
const block = (taskId: number, startAt: string, endAt: string): TimeBlock => ({
  id: ++n, key: null, taskId, startAt, endAt, doneAt: null, remoteState: 'none', remoteError: null, remoteStart: null, remoteEnd: null, deletedAt: null, updatedAt: '',
});

describe('a task tied to an appointment: when it falls', () => {
  // the dentist, Monday 15 March 2027, 10:00 to 11:00 in New York
  const dentist = mkEvent({ title: 'Dentist', startAt: '2027-03-15T14:00:00Z', endAt: '2027-03-15T15:00:00Z' });

  it('your four examples: documents two days before, leave 30 minutes before, a follow-up an hour after, review the next day', () => {
    expect(linkDates({ anchor: 'start', offset: { kind: 'local', days: -2, time: null }, moves: ['deadline'] }, dentist, NY)).toEqual({ deadlineDate: '2027-03-13', deadlineTime: null });
    expect(linkDates({ anchor: 'start', offset: { kind: 'elapsed', minutes: -30 }, moves: ['scheduled'] }, dentist, NY)).toEqual({ scheduledDate: '2027-03-15', scheduledTime: '09:30' });
    expect(linkDates({ anchor: 'end', offset: { kind: 'elapsed', minutes: 60 }, moves: ['scheduled'] }, dentist, NY)).toEqual({ scheduledDate: '2027-03-15', scheduledTime: '12:00' });
    expect(linkDates({ anchor: 'end', offset: { kind: 'local', days: 1, time: '09:00' }, moves: ['scheduled'] }, dentist, NY)).toEqual({ scheduledDate: '2027-03-16', scheduledTime: '09:00' });
    expect(linkDates({ anchor: 'start', offset: { kind: 'none' }, moves: ['scheduled'] }, dentist, NY)).toBeNull();
  });

  it('elapsed time is exact across a clock change; local days keep the wall time you said', () => {
    // an early flight, 03:30 on the morning the clocks go forward (14 March 2027)
    const flight = mkEvent({ title: 'Flight', startAt: '2027-03-14T07:30:00Z', endAt: '2027-03-14T10:00:00Z' });
    expect(anchorPoint(flight, 'start', NY)).toMatchObject({ date: '2027-03-14', time: '03:30' });
    // two hours before by the clock on the wall is 00:30 (an hour less passed, since 2 AM didn't happen)
    expect(linkDates({ anchor: 'start', offset: { kind: 'elapsed', minutes: -120 }, moves: ['scheduled'] }, flight, NY)).toEqual({ scheduledDate: '2027-03-14', scheduledTime: '00:30' });
    expect(linkDates({ anchor: 'start', offset: { kind: 'local', days: -1, time: '20:00' }, moves: ['scheduled'] }, flight, NY)).toEqual({ scheduledDate: '2027-03-13', scheduledTime: '20:00' });
  });

  it('an appointment in another zone lands at the right moment where you are', () => {
    // 09:00 in Lisbon on 10 June is 04:00 in New York
    const meeting = mkEvent({ title: 'Meeting in Lisbon', startAt: '2027-06-10T08:00:00Z', endAt: '2027-06-10T09:00:00Z', tz: 'Europe/Lisbon' });
    expect(linkDates({ anchor: 'start', offset: { kind: 'elapsed', minutes: -60 }, moves: ['scheduled'] }, meeting, NY)).toEqual({ scheduledDate: '2027-06-10', scheduledTime: '03:00' });
    expect(linkDates({ anchor: 'start', offset: { kind: 'elapsed', minutes: -60 }, moves: ['scheduled'] }, meeting, 'Europe/Lisbon')).toEqual({ scheduledDate: '2027-06-10', scheduledTime: '08:00' });
  });

  it('an all-day appointment: from its first day, or after its last', () => {
    const delivery = mkEvent({ title: 'Sofa delivery', allDay: true, startDate: '2027-04-02', endDate: '2027-04-03' });
    expect(linkDates({ anchor: 'start', offset: { kind: 'local', days: -1, time: '18:00' }, moves: ['scheduled'] }, delivery, NY)).toEqual({ scheduledDate: '2027-04-01', scheduledTime: '18:00' });
    expect(linkDates({ anchor: 'end', offset: { kind: 'local', days: 1, time: null }, moves: ['scheduled'] }, delivery, NY)).toEqual({ scheduledDate: '2027-04-03', scheduledTime: null });
    expect(eventTimes(delivery)).toEqual({ start: '2027-04-02T00:00:00.000Z', end: '2027-04-03T00:00:00.000Z' });
  });
});

describe('when the appointment changes', () => {
  const before = mkEvent({ title: 'Dentist', startAt: '2027-03-15T14:00:00Z', endAt: '2027-03-15T15:00:00Z' });
  const applied = { appliedStart: '2027-03-15T14:00:00.000Z', appliedEnd: '2027-03-15T15:00:00.000Z', appliedStatus: 'confirmed' };
  const moved = { ...before, startAt: '2027-03-17T19:00:00Z', endAt: '2027-03-17T20:00:00Z' };
  const prep = (p: Partial<TaskLink> = {}, t: Partial<Task> = {}) => {
    const task = mkTask({ title: 'Prepare documents', deadlineDate: '2027-03-13', ...t });
    return { task, link: mkLink({ taskId: task.id, eventId: before.id, offset: { kind: 'local', days: -2, time: null }, moves: ['deadline'], ...applied, ...p }) };
  };

  it('unchanged: nothing to do; moved: the link’s choice (move, ask, or leave)', () => {
    const a = prep();
    expect(linkState(a.link, before)).toBe('current');
    expect(decide(a.link, a.task, before, NY)).toEqual({ kind: 'none' });
    expect(linkState(a.link, moved)).toBe('moved');
    expect(decide(a.link, a.task, moved, NY)).toEqual({ kind: 'move', auto: false, changes: { deadlineDate: '2027-03-15', deadlineTime: null } });
    expect(decide(prep({ onMove: 'auto' }).link, a.task, moved, NY)).toMatchObject({ kind: 'move', auto: true });
    expect(decide(prep({ onMove: 'never' }).link, a.task, moved, NY)).toEqual({ kind: 'settle', why: 'leave' });
  });

  it('completed, in-progress and hand-set tasks never move', () => {
    for (const [p, t] of [[{}, { status: 'done' as const }], [{}, { status: 'in_progress' as const }], [{ pinnedAt: '2027-03-10T12:00:00Z' }, {}]] as const) {
      const x = prep(p, t);
      expect(decide({ ...x.link, onMove: 'auto' }, x.task, moved, NY)).toEqual({ kind: 'settle', why: 'unmovable' });
    }
  });

  it('a move that leaves the task’s dates where they are is settled quietly (a later start time on the same day, for a date-only prep)', () => {
    const x = prep();
    const sameDay = { ...before, startAt: '2027-03-15T18:00:00Z', endAt: '2027-03-15T19:00:00Z' };
    expect(decide(x.link, x.task, sameDay, NY)).toEqual({ kind: 'settle', why: 'unchanged' });
  });

  it('cancelled or deleted: on cancel decides (ask, cancel, keep, unlink); once settled, it isn’t asked again', () => {
    const x = prep();
    const gone = { ...before, status: 'cancelled' as const };
    expect(decide(x.link, x.task, gone, NY)).toEqual({ kind: 'cancelled', action: 'ask' });
    expect(decide({ ...x.link, onCancel: 'cancel' }, x.task, null, NY)).toEqual({ kind: 'cancelled', action: 'cancel' });
    expect(decide({ ...x.link, appliedStatus: 'cancelled' }, x.task, gone, NY)).toEqual({ kind: 'none' });
    expect(decide(x.link, { ...x.task, status: 'done' }, gone, NY)).toEqual({ kind: 'settle', why: 'unmovable' });
  });

  it('one appointment, several tasks: each follows its own link; questions list the ones set to ask', () => {
    const a = prep();
    const leave = mkTask({ title: 'Leave', scheduledDate: '2027-03-15', scheduledTime: '09:30' });
    const leaveLink = mkLink({ taskId: leave.id, eventId: before.id, offset: { kind: 'elapsed', minutes: -30 }, moves: ['scheduled'], onMove: 'auto', ...applied });
    const after = mkTask({ title: 'Book the next check-up', scheduledDate: '2027-03-16' });
    const afterLink = mkLink({ taskId: after.id, eventId: before.id, anchor: 'end', offset: { kind: 'local', days: 1, time: null }, ...applied });
    const tasks = new Map([a.task, leave, after].map((t) => [String(t.id), t]));
    const qs = linkQuestions([a.link, leaveLink, afterLink], (id) => tasks.get(String(id)), () => moved, NY);
    expect(qs.map((q) => `${q.task.title}: ${JSON.stringify(q.changes)}`)).toEqual([
      'Prepare documents: {"deadlineDate":"2027-03-15","deadlineTime":null}',
      'Book the next check-up: {"scheduledDate":"2027-03-18","scheduledTime":null}',
    ]);
    expect(decide(leaveLink, leave, moved, NY)).toEqual({ kind: 'move', auto: true, changes: { scheduledDate: '2027-03-17', scheduledTime: '14:30' } });
  });
});

describe('capacity', () => {
  const day = '2026-12-07'; // a Monday
  const at = (hhmm: string) => new Date(Date.parse(`${day}T${hhmm}:00-05:00`)).toISOString();
  const call = mkEvent({ title: 'Weekly call', startAt: at('10:00'), endAt: at('11:00'), isAppointment: false });

  it('available is your hours less protected time and busy events with their buffers; blocks are known, estimates apart, unestimated counted', () => {
    const a = mkTask({ title: 'Write the report', scheduledDate: day, estimateMin: 90 });
    const b = mkTask({ title: 'Call the bank', scheduledDate: day, estimateMin: 45 });
    const c = mkTask({ title: 'Sort the photos', scheduledDate: day });
    const birthday = mkEvent({ title: 'Mum’s birthday', allDay: true, startDate: day, endDate: '2026-12-08', transparency: 'transparent' });
    const cancelled = mkEvent({ title: 'Old meeting', startAt: at('15:00'), endAt: at('16:00'), status: 'cancelled' });
    const cap = dayCapacity({ date: day, zone: NY, availability: DEFAULT_AVAILABILITY, events: [call, birthday, cancelled], blocks: [block(Number(a.id), at('14:00'), at('15:00'))], tasks: [a, b, c] });
    // 9 to 5 is 480; lunch 45; the call 60 plus 10 either side
    expect(cap).toMatchObject({ workingMin: 480, protectedMin: 45, busyMin: 80, availableMin: 355, blockedMin: 60, estimatedMin: 30 + 45, freeMin: 355 - 60 - 75, overloaded: false });
    expect(cap.unestimated.map((t) => t.title)).toEqual(['Sort the photos']);
    expect(cap.conflicts).toEqual([]);
  });

  it('flags conflicts (never prevents them): a block over a busy event, a block outside your hours, two events at once', () => {
    const t = mkTask({ title: 'Draft', scheduledDate: day, estimateMin: 60 });
    const dentist = mkEvent({ title: 'Dentist', startAt: at('10:30'), endAt: at('11:30') });
    const cap = dayCapacity({ date: day, zone: NY, availability: DEFAULT_AVAILABILITY, events: [call, dentist], tasks: [t],
      blocks: [block(Number(t.id), at('10:15'), at('10:45')), block(Number(t.id), at('18:00'), at('19:00'))] });
    expect(cap.conflicts.map((c) => c.kind).sort()).toEqual(['block_outside_hours', 'block_over_event', 'block_over_event', 'double_booked']);
  });

  it('today counts from now: the afternoon doesn’t claim the morning’s free time, and a block that’s over isn’t time set aside any more', () => {
    const t = mkTask({ title: 'Write the report', scheduledDate: day, estimateMin: 120 });
    const input = { date: day, zone: NY, availability: DEFAULT_AVAILABILITY, events: [call], tasks: [t], blocks: [block(Number(t.id), at('09:00'), at('10:00')), block(Number(t.id), at('15:00'), at('16:00'))] };
    const whole = dayCapacity(input);
    const afterLunch = dayCapacity({ ...input, fromMinute: 14 * 60 });
    expect(whole).toMatchObject({ availableMin: 355, blockedMin: 120 });
    // 2 PM to 5 PM; the 3 PM block is still ahead; of the 2 h it needs, 1 h isn't placed (the morning's block counts once it's marked done, as recorded time)
    expect(afterLunch).toMatchObject({ workingMin: 180, availableMin: 180, blockedMin: 60, estimatedMin: 60 });
    expect(afterLunch.openSpans).toEqual([[14 * 60, 15 * 60], [16 * 60, 17 * 60]]);
  });

  it('a day off has no time; an all-day busy event takes the whole day', () => {
    const sunday = dayCapacity({ date: '2026-12-06', zone: NY, availability: DEFAULT_AVAILABILITY, events: [], blocks: [], tasks: [mkTask({ title: 'Read', scheduledDate: '2026-12-06', estimateMin: 30 })] });
    expect(sunday).toMatchObject({ availableMin: 0, estimatedMin: 30, overloaded: true });
    const away = mkEvent({ title: 'Out of office', allDay: true, startDate: day, endDate: '2026-12-08' });
    expect(dayCapacity({ date: day, zone: NY, availability: DEFAULT_AVAILABILITY, events: [away], blocks: [], tasks: [] }).availableMin).toBe(0);
  });

  it('an overloaded day suggests moving the least pressing tasks to the next day with room, never past a deadline or a must', () => {
    const big = (title: string, p: Partial<Task> = {}) => mkTask({ title, scheduledDate: day, estimateMin: 180, ...p });
    const tasks = [big('Plan the trip', { priority: 'low' }), big('Quarterly taxes', { necessity: 'must' }), big('Fix the shelf', { deadlineDate: day }), big('Clean the garage', { priority: 'normal' })];
    const input = (date: string) => ({ date, zone: NY, availability: DEFAULT_AVAILABILITY, events: date === day ? [call] : [], blocks: [], tasks: tasksForDay(tasks, date) });
    const cap = dayCapacity(input(day));
    expect(cap.overloaded).toBe(true);
    const s = suggestMoves(cap, tasksForDay(tasks, day), (d) => dayCapacity(input(d)));
    expect(s.map((x) => `${x.task.title} → ${x.to}`)).toEqual(['Plan the trip → 2026-12-08', 'Clean the garage → 2026-12-08']);
  });
});
