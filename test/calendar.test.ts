// Phase 6 through the API (no Google here; that's test/google.test.ts):
// appointments made here, tasks tied to them, time blocks, calendars and
// settings, history and Undo, sync, and one account never reaching another's.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpResult, OpSchema } from '../shared/ops';
import type { CalEvent, TaskLink, TimeBlock } from '../shared/calendar/model';
import { runOps } from '../server/ops/run';
import { loadTasks } from '../server/tasks/load';
import { loadBlocks, loadEvents, loadLinks } from '../server/calendar/load';
import { planUser } from '../server/notify/engine';
import { loadNotifySettings } from '../server/notify/settings';
import { userTime } from '../server/routines/engine';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

let t: Awaited<ReturnType<typeof testApp>>;
let userId: number;
let cookie: string;
const clock = new Clock(Date.parse('2027-03-08T15:00:00Z')); // Monday 10:00 in New York
beforeAll(async () => {
  t = await testApp({ clock });
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  ({ cookie } = await signInFully(t));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

async function run(...ops: NewOp[]): Promise<OpResult[]> {
  const rs = await runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
  for (const r of rs) if (!r.ok) throw new Error(JSON.stringify(r.error));
  return rs;
}
async function refused(op: NewOp, as = userId): Promise<string> {
  const [r] = await runOps(t.db, as, [{ id: randomUUID(), ...op }], { now: clock.now });
  if (r!.ok) throw new Error('expected a refusal');
  return r!.error!.message;
}
const undo = (r: OpResult) => run({ type: 'undo', batchId: r.batchId! });
const task = async (title: string, fields: Record<string, unknown> = {}) => (await run({ type: 'task.create', key: randomUUID(), fields: { title, ...fields } }))[0]!.tasks![0]!;
const fresh = async (id: unknown) => (await loadTasks(t.db, userId, 'id = $2', [id]))[0]!;
const ev = async (id: unknown) => (await loadEvents(t.db, userId, 'id = $2', [id]))[0]!;
const link = async (id: unknown) => (await loadLinks(t.db, userId, 'l.id = $2', [id]))[0]!;
const appointment = async (title: string, startAt: string, endAt: string) =>
  (await run({ type: 'event.create', key: randomUUID(), fields: { title, startAt, endAt, tz: 'America/New_York' } }))[0]!.events![0]! as CalEvent;
const tie = async (taskId: unknown, eventId: unknown, fields: Record<string, unknown>, apply = true) =>
  (await run({ type: 'link.create', key: randomUUID(), taskRef: taskId as number, eventRef: eventId as number, fields: fields as never, apply }))[0]!.links![0]! as TaskLink;

describe('appointments made here, and the tasks tied to them', () => {
  it('the dentist: documents two days before, leave 30 minutes before, a follow-up the next day; moving it moves them as each link says, in one Undo', async () => {
    const dentist = await appointment('Dentist', '2027-03-15T14:00:00Z', '2027-03-15T15:00:00Z');
    expect(dentist).toMatchObject({ isAppointment: true, tz: 'America/New_York' });
    const docs = await task('Prepare the insurance documents');
    const leave = await task('Leave for the dentist');
    const book = await task('Book the next check-up');
    const l1 = await tie(docs.id, dentist.id, { relation: 'prep', offset: { kind: 'local', days: -2, time: null }, moves: ['deadline'], onMove: 'ask' });
    const l2 = await tie(leave.id, dentist.id, { relation: 'prep', offset: { kind: 'elapsed', minutes: -30 }, moves: ['scheduled'], onMove: 'auto' });
    const l3 = await tie(book.id, dentist.id, { relation: 'followup', offset: { kind: 'local', days: 1, time: '09:00' }, moves: ['scheduled'], onMove: 'auto' });
    expect(await fresh(docs.id)).toMatchObject({ deadlineDate: '2027-03-13', deadlineTime: null });
    expect(await fresh(leave.id)).toMatchObject({ scheduledDate: '2027-03-15', scheduledTime: '09:30' });
    expect(await fresh(book.id)).toMatchObject({ scheduledDate: '2027-03-16', scheduledTime: '09:00' });
    expect(l3).toMatchObject({ anchor: 'end', appliedStart: '2027-03-15T14:00:00.000Z' });

    // moved to Wednesday at 3 PM: the two set to move follow; the one set to ask waits for you
    const [m] = await run({ type: 'event.update', ref: dentist.id, changes: { startAt: '2027-03-17T19:00:00Z', endAt: '2027-03-17T20:00:00Z' }, base: {} });
    expect(await fresh(leave.id)).toMatchObject({ scheduledDate: '2027-03-17', scheduledTime: '14:30' });
    expect(await fresh(book.id)).toMatchObject({ scheduledDate: '2027-03-18', scheduledTime: '09:00' });
    expect(await fresh(docs.id)).toMatchObject({ deadlineDate: '2027-03-13' });
    expect((await link(l1.id)).appliedStart).toBe('2027-03-15T14:00:00.000Z');
    expect((await link(l2.id)).appliedStart).toBe('2027-03-17T19:00:00.000Z');
    expect(m!.tasks!.map((x) => x.title).sort()).toEqual(['Book the next check-up', 'Leave for the dentist']);
    // asked: move it
    await run({ type: 'link.decide', ref: l1.id, action: 'move' });
    expect(await fresh(docs.id)).toMatchObject({ deadlineDate: '2027-03-15' });
    expect((await link(l1.id)).decidedAt).not.toBeNull();

    // one Undo of the move puts the appointment and the two tasks that followed it back
    await undo(m!);
    expect(await ev(dentist.id)).toMatchObject({ startAt: '2027-03-15T14:00:00.000Z' });
    expect(await fresh(leave.id)).toMatchObject({ scheduledDate: '2027-03-15', scheduledTime: '09:30' });
    expect(await fresh(book.id)).toMatchObject({ scheduledDate: '2027-03-16' });
  });

  it('a date you set yourself is never moved by the appointment; done and in-progress tasks aren’t either', async () => {
    const call = await appointment('Call with the accountant', '2027-03-22T18:00:00Z', '2027-03-22T18:30:00Z');
    const notes = await task('Gather the receipts');
    const agenda = await task('Write the agenda');
    const printed = await task('Print the forms');
    const ln = await tie(notes.id, call.id, { offset: { kind: 'local', days: -3, time: null }, moves: ['scheduled'], onMove: 'auto' });
    await tie(agenda.id, call.id, { offset: { kind: 'local', days: -1, time: null }, moves: ['scheduled'], onMove: 'auto' });
    await tie(printed.id, call.id, { offset: { kind: 'local', days: -1, time: null }, moves: ['scheduled'], onMove: 'auto' });
    // you move "Gather the receipts" yourself: its link is pinned (and Undo would unpin it)
    await run({ type: 'task.update', ref: notes.id, changes: { scheduledDate: '2027-03-18' }, base: {} });
    expect((await link(ln.id)).pinnedAt).not.toBeNull();
    await run({ type: 'task.update', ref: agenda.id, changes: { status: 'in_progress' }, base: {} });
    await run({ type: 'task.update', ref: printed.id, changes: { status: 'done' }, base: {} });
    await run({ type: 'event.update', ref: call.id, changes: { startAt: '2027-03-24T18:00:00Z', endAt: '2027-03-24T18:30:00Z' }, base: {} });
    expect((await fresh(notes.id)).scheduledDate).toBe('2027-03-18');
    expect((await fresh(agenda.id)).scheduledDate).toBe('2027-03-21');
    expect((await fresh(printed.id)).scheduledDate).toBe('2027-03-21');
    // and none of them is asked about: each link is settled
    const links = await loadLinks(t.db, userId, 'l.event_id = $2', [call.id]);
    expect(links.every((l) => l.appliedStart === '2027-03-24T18:00:00.000Z')).toBe(true);
  });

  it('a cancelled appointment follows each link’s “on cancel”: cancel the task, keep it, unlink, or ask', async () => {
    const delivery = await appointment('Sofa delivery', '2027-04-02T13:00:00Z', '2027-04-02T17:00:00Z');
    const clear = await task('Clear the living room');
    const tip = await task('Get cash for the tip');
    const rug = await task('Move the rug');
    const ask = await task('Tell the neighbours');
    const lc = await tie(clear.id, delivery.id, { offset: { kind: 'local', days: -1, time: '18:00' }, onCancel: 'cancel' });
    const lk = await tie(tip.id, delivery.id, { offset: { kind: 'local', days: -1, time: null }, onCancel: 'keep' });
    const lu = await tie(rug.id, delivery.id, { offset: { kind: 'local', days: -1, time: null }, onCancel: 'unlink' });
    const la = await tie(ask.id, delivery.id, { offset: { kind: 'local', days: -1, time: null }, onCancel: 'ask' });
    const [d] = await run({ type: 'event.delete', ref: delivery.id });
    expect((await fresh(clear.id)).status).toBe('canceled');
    expect((await fresh(tip.id)).status).toBe('inbox');
    expect((await link(lk.id)).appliedStatus).toBe('cancelled');
    expect((await link(lu.id)).deletedAt).not.toBeNull();
    expect((await link(la.id)).appliedStatus).toBe('confirmed'); // still to ask you
    await run({ type: 'link.decide', ref: la.id, action: 'keep' });
    expect((await link(la.id)).appliedStatus).toBe('cancelled');
    expect((await fresh(ask.id)).status).toBe('inbox');
    // Undo of the deletion: the appointment, the cancelled task and the links come back
    await undo(d!);
    expect((await ev(delivery.id)).deletedAt).toBeNull();
    expect((await fresh(clear.id)).status).toBe('inbox');
    expect((await link(lc.id)).appliedStatus).toBe('confirmed');
    expect((await link(lu.id)).deletedAt).toBeNull();
  });

  it('several tasks, one appointment; an all-day appointment; a change made elsewhere first is a conflict, not an overwrite', async () => {
    const move = (await run({ type: 'event.create', key: randomUUID(), fields: { title: 'Moving day', allDay: true, startDate: '2027-05-01' } }))[0]!.events![0]!;
    expect(move).toMatchObject({ allDay: true, startDate: '2027-05-01', endDate: '2027-05-02' });
    const pack = await task('Pack the kitchen');
    await tie(pack.id, move.id, { offset: { kind: 'local', days: -1, time: '19:00' }, moves: ['scheduled'] });
    expect(await fresh(pack.id)).toMatchObject({ scheduledDate: '2027-04-30', scheduledTime: '19:00' });
    const [r] = await run({ type: 'event.update', ref: move.id, changes: { title: 'Moving day (new flat)' }, base: { title: 'Moving day (old)' } });
    expect(r!.conflicts).toEqual([{ field: 'event.title', mine: 'Moving day (new flat)', theirs: 'Moving day' }]);
    expect((await ev(move.id)).title).toBe('Moving day');
    expect(await refused({ type: 'link.create', key: randomUUID(), taskRef: pack.id, eventRef: move.id, fields: { relation: 'prep' } })).toMatch(/already tied/);
  });
});

describe('time blocks', () => {
  it('several blocks for one task, moved and removed without touching the task; done can record its time, and Undo takes that back', async () => {
    const report = await task('Write the quarterly report', { estimateMin: 240 });
    const [a] = await run({ type: 'block.create', key: randomUUID(), taskRef: report.id, fields: { startAt: '2027-03-09T14:00:00Z', endAt: '2027-03-09T16:00:00Z' } });
    const [b] = await run({ type: 'block.create', key: randomUUID(), taskRef: report.id, fields: { startAt: '2027-03-10T14:00:00Z', endAt: '2027-03-10T15:30:00Z' } });
    const blockA = a!.blocks![0]! as TimeBlock;
    expect(blockA).toMatchObject({ remoteState: 'none' }); // no Google calendar to write to yet
    expect((await loadBlocks(t.db, userId, 'task_id = $2 AND deleted_at IS NULL', [report.id])).length).toBe(2);
    await run({ type: 'block.update', ref: blockA.id, changes: { startAt: '2027-03-09T15:00:00Z', endAt: '2027-03-09T17:00:00Z' }, base: { startAt: blockA.startAt, endAt: blockA.endAt } });
    // a stale move (made before that one) comes back as a conflict
    const [stale] = await run({ type: 'block.update', ref: blockA.id, changes: { startAt: '2027-03-09T18:00:00Z', endAt: '2027-03-09T19:00:00Z' }, base: { startAt: blockA.startAt, endAt: blockA.endAt } });
    expect(stale!.conflicts?.[0]?.field).toBe('block.time');
    const [done] = await run({ type: 'block.done', ref: blockA.id, done: true, record: true });
    expect((await fresh(report.id))).toMatchObject({ status: 'inbox', trackedMin: 120 });
    // recorded once, however often it's sent
    await run({ type: 'block.done', ref: blockA.id, done: true, record: true });
    expect((await fresh(report.id)).trackedMin).toBe(120);
    // removing a block you did keeps the time you spent (only "not done" takes it back)
    const [gone] = await run({ type: 'block.delete', ref: blockA.id });
    expect((await fresh(report.id)).trackedMin).toBe(120);
    await undo(gone!);
    await undo(done!);
    expect((await fresh(report.id)).trackedMin).toBe(0);
    await run({ type: 'block.delete', ref: b!.blocks![0]!.id });
    expect((await fresh(report.id)).deletedAt).toBeNull();
    expect((await loadBlocks(t.db, userId, 'task_id = $2 AND deleted_at IS NULL', [report.id])).length).toBe(1);
    expect(await refused({ type: 'block.create', key: randomUUID(), taskRef: report.id, fields: { startAt: '2027-03-09T16:00:00Z', endAt: '2027-03-09T15:00:00Z' } })).toMatch(/ends after it starts/);
  });
});

describe('settings, sync and privacy', () => {
  it('your availability and calendar choices are synced settings', async () => {
    await run({ type: 'setting.set', setting: { key: 'availability', value: { days: { 1: [['08:00', '12:00'], ['13:00', '16:00']] }, bufferMin: 15, protected: [] } } });
    await run({ type: 'setting.set', setting: { key: 'calendar', value: { hidden: ['routines'], appointmentReminderMin: 60, blockReminders: true } } });
    const s = await call(t.app, { url: '/api/sync', cookie });
    expect(s.json.settings).toMatchObject({ availability: { bufferMin: 15 }, calendar: { hidden: ['routines'], appointmentReminderMin: 60 } });
    expect((s.json.calendars as { source: string; name: string }[]).map((c) => `${c.source}:${c.name}`)).toEqual(['local:Appointments']);
    expect((s.json.events as CalEvent[]).some((e) => e.title === 'Dentist')).toBe(true);
    expect((s.json.links as TaskLink[]).length).toBeGreaterThan(0);
    expect((s.json.blocks as TimeBlock[]).length).toBeGreaterThan(0);
    expect(s.json.google).toBeNull();
  });

  it('another account can’t see, tie to, move or block anything of yours', async () => {
    const other = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('other@example.com', 'x') RETURNING id`))!.id;
    const mine = (await loadEvents(t.db, userId, 'title = $2', ['Dentist']))[0]!;
    const theirTask = (await runOps(t.db, other, [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Theirs' } }], { now: clock.now }))[0]!.tasks![0]!;
    expect(await refused({ type: 'event.update', ref: mine.id, changes: { title: 'x' }, base: {} }, other)).toMatch(/That appointment/);
    expect(await refused({ type: 'link.create', key: randomUUID(), taskRef: theirTask.id, eventRef: mine.id, fields: {} }, other)).toMatch(/That appointment/);
    const myBlock = (await loadBlocks(t.db, userId))[0]!;
    expect(await refused({ type: 'block.delete', ref: myBlock.id }, other)).toMatch(/That time block/);
    expect(await refused({ type: 'calendar.update', ref: mine.calendarId, changes: { shown: false } }, other)).toMatch(/That calendar/);
    expect((await loadEvents(t.db, other)).length).toBe(0);
  });
});

describe('reminders, through your notifications', () => {
  const pending = (prefix: string) => t.db.query<{ dedupe_key: string; fire_at: string; title: string; body: string; subject_ids: number[]; state: string }>(
    `SELECT dedupe_key, fire_at, title, body, subject_ids, state FROM notifications WHERE user_id = $1 AND dedupe_key LIKE $2 ORDER BY fire_at`, [userId, `${prefix}%`]);
  const plan = async () => planUser(t.db, userId, clock.now(), await loadNotifySettings(t.db, userId), await userTime(t.db, userId));
  const prefs = (value: Record<string, unknown>) => run({ type: 'setting.set', setting: { key: 'calendar', value: { hidden: [], appointmentReminderMin: 30, blockReminders: false, ...value } as never } });

  it('before each appointment as you set it (moved or cancelled, the reminder follows), and when a time block starts if you ask', async () => {
    await prefs({ appointmentReminderMin: 30 });
    const physio = await appointment('Physio', '2027-03-09T14:00:00Z', '2027-03-09T15:00:00Z'); // tomorrow 9 AM
    await run({ type: 'event.update', ref: physio.id, changes: { location: 'Bridge St clinic' }, base: {} });
    await plan();
    const [a] = (await pending(`appt:${String(physio.id)}:`)).filter((n) => n.state === 'pending');
    expect(a).toMatchObject({ title: 'Physio', body: 'At 9 AM · Bridge St clinic' });
    expect(Date.parse(a!.fire_at)).toBe(Date.parse('2027-03-09T13:30:00Z'));
    // once, however often the planner runs
    await plan();
    expect((await pending(`appt:${String(physio.id)}:`)).length).toBe(1);
    // an hour before instead: the old one is cancelled, the new one planned
    await prefs({ appointmentReminderMin: 60 });
    await plan();
    expect((await pending(`appt:${String(physio.id)}:`)).map((n) => [n.dedupe_key.split(':')[2], n.state])).toEqual([['60', 'pending'], ['30', 'canceled']]);
    // cancelled: nothing left to send
    await run({ type: 'event.delete', ref: physio.id });
    await plan();
    expect((await pending(`appt:${String(physio.id)}:`)).every((n) => n.state === 'canceled')).toBe(true);

    // time blocks: off unless you ask; then at the block's start, and only while the task is open
    const write = await task('Write the grant application', { status: 'open' });
    await run({ type: 'block.create', key: randomUUID(), taskRef: write.id, fields: { startAt: '2027-03-09T18:00:00Z', endAt: '2027-03-09T19:30:00Z' } });
    await plan();
    expect(await pending('block:')).toEqual([]);
    await prefs({ blockReminders: true });
    await plan();
    const b = (await pending('block:')).find((n) => n.title === 'Write the grant application');
    expect(b).toMatchObject({ body: 'Time set aside: 1 PM – 2:30 PM', state: 'pending' });
    expect(b!.subject_ids.map(Number)).toEqual([Number(write.id)]);
  });
});
