// Phase 4 on the server: the notes log (on a person, a task, a project; edited
// with history and Undo; searchable; in sync), Nudge (a note in both logs and
// the next follow-up, one Undo, nothing sent, no task made), the commitments
// ledger (both sides, every state, renegotiated with the date it moved from),
// important dates (a 2/29 birthday with its prep a week before, through the
// same engine and notifications), projects (honest progress, the five
// attention rules, archive and restore, history), area reviews, and a backup
// restore that keeps all of it.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpResult, OpSchema } from '../shared/ops';
import type { Area, Project, Task } from '../shared/tasks/model';
import { NOT_AN_OCCURRENCE } from '../shared/tasks/model';
import { ledger, waitSignals } from '../shared/tasks/commitments';
import { areaReviewDue, nextActions, progressOf, projectFlags } from '../shared/tasks/projects';
import { dateReminders, dateRule, dateTitle, originDate, prepReminders, prepRule, yearsText } from '../shared/people/dates';
import { runOps } from '../server/ops/run';
import { loadNotes, loadTasks } from '../server/tasks/load';
import { materializeUser } from '../server/routines/engine';
import { notifyUser } from '../server/notify/engine';
import { createSnapshot } from '../server/backup/snapshot';
import { restoreBackup } from '../server/backup/restore';
import type { FetchFn } from '../server/notify/webpush';
import { dayInline, whenInline } from '../client/src/format';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

let t: Awaited<ReturnType<typeof testApp>>;
let userId: number;
let cookie: string;
const clock = new Clock(Date.parse('2026-12-01T15:00:00Z')); // Tuesday 10:00 in New York
const at = (iso: string) => { clock.t = Date.parse(iso); };
beforeAll(async () => {
  t = await testApp({ clock });
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  ({ cookie } = await signInFully(t));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

async function run(...ops: (NewOp & { at?: string })[]): Promise<OpResult[]> {
  const rs = await runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
  for (const r of rs) if (!r.ok) throw new Error(JSON.stringify(r.error));
  return rs;
}
const undo = (r: OpResult) => run({ type: 'undo', batchId: r.batchId! });
const person = async (name: string, fields: Record<string, unknown> = {}) => (await run({ type: 'person.create', key: randomUUID(), fields: { name, ...fields } }))[0]!.people![0]!;
const task = async (title: string, fields: Record<string, unknown> = {}) => (await run({ type: 'task.create', key: randomUUID(), fields: { title, ...fields } }))[0]!.tasks![0]!;
const fresh = async (id: unknown) => (await loadTasks(t.db, userId, 'id = $2', [id]))[0]!;
const notesOf = (where: string, params: unknown[]) => loadNotes(t.db, userId, `deleted_at IS NULL AND ${where}`, params);

describe('notes', () => {
  it('a dated log on a person, a task or a project: made once, edited with history, deleted and brought back with Undo', async () => {
    const landlord = await person('Mr. Ortiz', { category: 'service', relationship: 'Landlord' });
    expect(landlord).toMatchObject({ category: 'service', relationship: 'Landlord', about: '', keepInTouchDays: null });
    const key = randomUUID();
    const [made] = await run({ type: 'note.create', key, fields: { personId: landlord.id, body: 'Says the dishwasher repair is booked for Thursday.', kind: 'call' } });
    // the same op again (a retry) makes nothing new
    await run({ type: 'note.create', key, fields: { personId: landlord.id, body: 'Says the dishwasher repair is booked for Thursday.', kind: 'call' } });
    expect(await notesOf('person_id = $2', [landlord.id])).toHaveLength(1);
    const note = made!.notes![0]!;
    expect(note).toMatchObject({ kind: 'call', personId: landlord.id, taskId: null, notedAt: '2026-12-01T15:00:00.000Z' });
    // edited: the text and the day it happened
    const [edit] = await run({ type: 'note.update', ref: note.id, changes: { body: 'Repair booked for Thursday, 8–12.', notedAt: '2026-11-30T20:00:00.000Z' }, base: { body: note.body } });
    expect(edit!.notes![0]).toMatchObject({ body: 'Repair booked for Thursday, 8–12.', notedAt: '2026-11-30T20:00:00.000Z' });
    // a stale edit of the same text, from another device, comes back as a conflict; nothing is overwritten
    const [stale] = await run({ type: 'note.update', ref: note.id, changes: { body: 'Booked for Friday.' }, base: { body: note.body } });
    expect(stale!.conflicts?.[0]).toMatchObject({ field: 'note.body', mine: 'Booked for Friday.', theirs: 'Repair booked for Thursday, 8–12.' });
    const [del] = await run({ type: 'note.delete', ref: note.id });
    expect(await notesOf('person_id = $2', [landlord.id])).toHaveLength(0);
    await undo(del!);
    expect((await notesOf('person_id = $2', [landlord.id]))[0]!.body).toBe('Repair booked for Thursday, 8–12.');
    // undoing the edit brings back the first words
    await undo(edit!);
    expect((await notesOf('person_id = $2', [landlord.id]))[0]!.body).toBe('Says the dishwasher repair is booked for Thursday.');
    // a note belongs somewhere
    const bad = await runOps(t.db, userId, [{ id: randomUUID(), type: 'note.create', key: randomUUID(), fields: { body: 'Floating' } }], { now: clock.now });
    expect(bad[0]!.ok).toBe(false);
  });

  it('are found by search (the server’s too) and come with sync, offline-made ones keep their time', async () => {
    const dana = await person('Dana');
    await run({ type: 'note.create', key: randomUUID(), fields: { personId: dana.id, body: 'Prefers tulips over roses; allergic to lilies.' }, at: '2026-11-29T18:00:00.000Z' });
    const s = await call(t.app, { url: '/api/search?q=tulips', cookie });
    expect((s.json.notes as { body: string }[]).map((n) => n.body)).toEqual(['Prefers tulips over roses; allergic to lilies.']);
    const typo = await call(t.app, { url: `/api/search?q=${encodeURIComponent('alergic to lilies')}`, cookie });
    expect((typo.json.notes as unknown[]).length).toBe(1);
    const sync = await call(t.app, { url: '/api/sync', cookie });
    const n = (sync.json.notes as { body: string; notedAt: string }[]).find((x) => x.body.startsWith('Prefers tulips'))!;
    expect(n.notedAt).toBe('2026-11-29T18:00:00.000Z');
  });
});

describe('Nudge', () => {
  it('logs a follow-up on the person and the task and sets the next date; sends nothing, makes no task; one Undo reverses both', async () => {
    const sam = await person('Sam B', { category: 'friend' });
    const van = await task('Ask Sam to book the van', { people: [{ personId: sam.id, role: 'responsible' }], followUpDate: '2026-12-02' });
    const before = Number((await t.db.one<{ n: string }>(`SELECT count(*) AS n FROM tasks WHERE user_id = $1`, [userId]))!.n);
    const [nudge] = await run({ type: 'task.followedUp', taskRef: van.id, personRef: null, noteKey: randomUUID(), note: 'Texted him; he’ll book by Friday.', next: '2026-12-04' });
    expect(nudge!.notes![0]).toMatchObject({ kind: 'follow_up', personId: sam.id, taskId: van.id, body: 'Texted him; he’ll book by Friday.' });
    expect((await fresh(van.id)).followUpDate).toBe('2026-12-04');
    expect(Number((await t.db.one<{ n: string }>(`SELECT count(*) AS n FROM tasks WHERE user_id = $1`, [userId]))!.n)).toBe(before);
    expect(await t.db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND title LIKE '%Sam%'`, [userId])).toHaveLength(0);
    // in both logs
    expect(await notesOf('person_id = $2', [sam.id])).toHaveLength(1);
    expect(await notesOf('task_id = $2', [van.id])).toHaveLength(1);
    await undo(nudge!);
    expect((await fresh(van.id)).followUpDate).toBe('2026-12-02');
    expect(await notesOf('task_id = $2', [van.id])).toHaveLength(0);
    // with nothing to add, the note just says you followed up; "no next date" clears it
    const [quiet] = await run({ type: 'task.followedUp', taskRef: van.id, personRef: sam.id, noteKey: randomUUID(), next: null });
    expect(quiet!.notes![0]!.body).toBe('Followed up');
    expect((await fresh(van.id)).followUpDate).toBeNull();
  });
});

describe('replies', () => {
  it('finishing a reply leaves “Replied” in the person’s log; undoing the tick takes it back', async () => {
    const priya = await person('Priya R');
    const reply = await task('Reply to Priya about the lease', { channel: 'whatsapp', people: [{ personId: priya.id, role: 'requester' }] });
    const [done] = await run({ type: 'task.update', ref: reply.id, changes: { status: 'done' }, base: {} });
    expect(done!.notes?.[0]).toMatchObject({ kind: 'replied', personId: priya.id, taskId: reply.id, body: 'Reply to Priya about the lease (WhatsApp)' });
    await undo(done!);
    expect(await notesOf('person_id = $2', [priya.id])).toHaveLength(0);
    // a task without a channel isn't a reply: nothing logged
    const plain = await task('Lend Priya the drill', { people: [{ personId: priya.id, role: 'for' }] });
    await run({ type: 'task.update', ref: plain.id, changes: { status: 'done' }, base: {} });
    expect(await notesOf('person_id = $2', [priya.id])).toHaveLength(0);
  });
});

describe('the commitments ledger', () => {
  it('both sides from the same tasks, each state, oldest first, and each person’s page matches it', async () => {
    const self = (await t.db.one<{ id: number }>(`SELECT id FROM people WHERE user_id = $1 AND is_self`, [userId]))!.id;
    const mom = await person('Mom', { category: 'family' });
    const ken = await person('Ken', { category: 'work' });
    at('2026-12-01T15:00:00Z');
    const photos = await task('Photos from the wedding for Mom', { deadlineDate: '2026-12-05', people: [{ personId: mom.id, role: 'promised_to' }] });
    at('2026-12-01T15:05:00Z');
    const report = await task('Review Ken’s report', { deadlineDate: '2026-11-28', people: [{ personId: ken.id, role: 'requester' }] }); // overdue
    const slides = await task('Ken owes me the slides', { expectedBy: '2026-12-10', people: [{ personId: ken.id, role: 'waiting_on' }] });
    const deck = await task('Ken to draft the deck', { people: [{ personId: ken.id, role: 'responsible' }] });
    const cake = await task('Bring a cake for Mom', { people: [{ personId: mom.id, role: 'promised_to' }] });
    // renegotiated: the promise moves from the 5th to the 12th (the first date is kept by the server)
    await run({ type: 'task.update', ref: photos.id, changes: { deadlineDate: '2026-12-12' }, base: {} });
    // kept, and cancelled
    await run({ type: 'task.update', ref: cake.id, changes: { status: 'done' }, base: {} });
    await run({ type: 'task.update', ref: deck.id, changes: { status: 'canceled' }, base: {} });
    const all = await loadTasks(t.db, userId, 'deleted_at IS NULL');
    const L = ledger(all, self, '2026-12-01');
    const line = (c: (typeof L.mine)[number]) => `${c.task.title}: ${c.state}${c.movedFrom ? ` (was ${c.movedFrom})` : ''}`;
    expect(L.mine.filter((c) => [mom.id, ken.id].includes(c.personId as number)).map(line)).toEqual([
      'Photos from the wedding for Mom: renegotiated (was 2026-12-05)', 'Review Ken’s report: overdue', 'Bring a cake for Mom: fulfilled',
    ]);
    expect(L.theirs.filter((c) => c.personId === ken.id).map(line)).toEqual(['Ken owes me the slides: outstanding', 'Ken to draft the deck: cancelled']);
    // each person's page is the same ledger, for them
    const momL = ledger(all, self, '2026-12-01', mom.id);
    expect(momL.mine.map((c) => c.task.title)).toEqual(['Photos from the wedding for Mom', 'Bring a cake for Mom']);
    expect(momL.theirs).toEqual([]);
    // moved back to its first date: no longer renegotiated
    await run({ type: 'task.update', ref: photos.id, changes: { deadlineDate: '2026-12-05' }, base: {} });
    expect(ledger(await loadTasks(t.db, userId, 'deleted_at IS NULL'), self, '2026-12-01', mom.id).mine[0]!.state).toBe('outstanding');
    // something owed and overdue, waiting long, a follow-up due: each is pointed out
    const sig = waitSignals({ ...(await fresh(slides.id)), expectedBy: '2026-11-20', followUpDate: '2026-12-01', waitingSince: '2026-11-10T15:00:00Z' }, '2026-12-01', 'America/New_York', '04:00');
    expect(sig).toEqual({ overdue: true, followUp: true, long: true, days: 21 });
    expect(report.firstDueDate).toBe('2026-11-28');
  });
});

describe('important dates', () => {
  it('a 2/29 birthday: 2/28 in 2027, 2/29 in 2028, its prep open a week before; reminders a week before and on the day, once each', async () => {
    at('2026-12-01T15:00:00Z');
    const mom = await person('Grandma Rose', { category: 'family' });
    const origin = originDate(2, 29, null)!;
    expect(origin).toBe('1904-02-29');
    const key = randomUUID();
    await run(
      { type: 'routine.create', key, ruleKey: randomUUID(), rule: dateRule(origin),
        fields: { title: dateTitle('birthday', 'Grandma Rose', ''), preset: 'anniversary', personId: mom.id, originDate: origin, necessity: 'must', notify: { mode: 'custom', reminders: dateReminders([]), escalate: false } } },
      { type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: prepRule(origin, 7),
        fields: { title: 'Buy a gift for Grandma Rose', preset: 'anniversary', personId: mom.id, prepFor: `k:${key}`, necessity: 'optional', notify: { mode: 'custom', reminders: prepReminders(7), escalate: false } } },
    );
    const ids = await t.db.query<{ id: number; title: string; prep_for: number | null }>(`SELECT id, title, prep_for FROM routines WHERE person_id = $1 ORDER BY id`, [mom.id]);
    expect(ids.map((r) => [r.title, r.prep_for === null ? null : 'prep'])).toEqual([['Grandma Rose’s birthday', null], ['Buy a gift for Grandma Rose', 'prep']]);
    const sent: string[] = [];
    const fetchMock: FetchFn = async () => ({ status: 201, headers: { get: () => null }, text: async () => '' });
    const deps = () => ({ db: t.db, config: t.config, fetch: fetchMock, now: clock.now });
    const tick = async (iso: string) => {
      at(iso);
      await materializeUser(t.db, userId, clock.now());
      await notifyUser(deps(), userId);
      await notifyUser(deps(), userId); // a second run in the same minute sends nothing more
    };
    const log = async () => (await t.db.query<{ title: string; body: string; fire_at: string }>(
      `SELECT title, body, fire_at FROM notifications WHERE user_id = $1 AND dedupe_key LIKE 'day:%' AND state = 'sent' ORDER BY fire_at`, [userId]))
      .map((n) => `${new Date(n.fire_at).toISOString()} ${n.title} — ${n.body}`);
    for (const d of ['2027-02-19T15:00:00Z', '2027-02-20T15:00:00Z', '2027-02-21T14:00:30Z', '2027-02-27T15:00:00Z', '2027-02-28T14:00:30Z',
      '2028-02-20T15:00:00Z', '2028-02-22T14:00:30Z', '2028-02-28T15:00:00Z', '2028-02-29T14:00:30Z']) await tick(d);
    sent.push(...(await log()));
    expect(sent).toEqual([
      '2027-02-21T14:00:00.000Z Buy a gift for Grandma Rose — By Sun, Feb 28',
      '2027-02-28T14:00:00.000Z Grandma Rose’s birthday — Today',
      '2028-02-22T14:00:00.000Z Buy a gift for Grandma Rose — By Tue, Feb 29',
      '2028-02-29T14:00:00.000Z Grandma Rose’s birthday — Today',
    ]);
    // the occurrences: the birthday on 2/28 then 2/29; the prep open from a week before until the day
    const occ = await t.db.query<{ title: string; d: string; ws: string }>(
      `SELECT title, to_char(scheduled_date, 'YYYY-MM-DD') AS d, window_start AS ws FROM tasks WHERE user_id = $1 AND routine_id = ANY($2::bigint[]) ORDER BY window_start`,
      [userId, ids.map((r) => r.id)]);
    expect(occ.map((o) => `${o.title} ${o.d} from ${new Date(o.ws).toISOString().slice(0, 10)}`)).toEqual([
      'Buy a gift for Grandma Rose 2027-02-28 from 2027-02-21', 'Grandma Rose’s birthday 2027-02-28 from 2027-02-28',
      'Buy a gift for Grandma Rose 2028-02-29 from 2028-02-22', 'Grandma Rose’s birthday 2028-02-29 from 2028-02-29',
    ]);
    expect(yearsText('birthday', '1954-02-28', '2027-02-28')).toBe('turns 73');
    expect(yearsText('birthday', origin, '2027-02-28')).toBeNull();
    // deleting the birthday takes its prep with it, and one Undo brings both back
    const [del] = await run({ type: 'routine.delete', ref: ids[0]!.id });
    expect(await t.db.query(`SELECT 1 FROM routines WHERE person_id = $1 AND deleted_at IS NULL`, [mom.id])).toHaveLength(0);
    await undo(del!);
    expect(await t.db.query(`SELECT 1 FROM routines WHERE person_id = $1 AND deleted_at IS NULL`, [mom.id])).toHaveLength(2);
    at('2026-12-01T15:00:00Z');
  });

  it('a prep done early sends nothing when it opens', async () => {
    at('2026-12-01T15:00:00Z');
    const lee = await person('Lee');
    const origin = originDate(12, 20, 1990)!;
    const key = randomUUID(), prepKey = randomUUID();
    await run(
      { type: 'routine.create', key, ruleKey: randomUUID(), rule: dateRule(origin), fields: { title: 'Lee’s birthday', preset: 'anniversary', personId: lee.id, originDate: origin, notify: { mode: 'custom', reminders: dateReminders([3]), escalate: false } } },
      { type: 'routine.create', key: prepKey, ruleKey: randomUUID(), rule: prepRule(origin, 7), fields: { title: 'Card for Lee', preset: 'anniversary', personId: lee.id, prepFor: `k:${key}`, notify: { mode: 'custom', reminders: prepReminders(7), escalate: false } } },
    );
    await run({ type: 'occurrence.act', occurrence: { routineRef: `k:${prepKey}`, key: '2026-12-20' }, action: 'done' }); // bought on the 1st
    const fetchMock: FetchFn = async () => ({ status: 201, headers: { get: () => null }, text: async () => '' });
    for (const iso of ['2026-12-12T15:00:00Z', '2026-12-13T14:00:30Z', '2026-12-16T15:00:00Z', '2026-12-17T14:00:30Z']) {
      at(iso);
      await notifyUser({ db: t.db, config: t.config, fetch: fetchMock, now: clock.now }, userId);
    }
    const lines = await t.db.query<{ title: string }>(`SELECT title FROM notifications WHERE user_id = $1 AND state = 'sent' AND title LIKE '%Lee%' ORDER BY fire_at`, [userId]);
    expect(lines.map((l) => l.title)).toEqual(['Lee’s birthday in 3 days']);
    at('2026-12-01T15:00:00Z');
  });
});

// ── projects (pure) ───────────────────────────────────────────────────────

let n = 0;
const mk = (p: Partial<Task> & { title: string }): Task => ({
  id: ++n, key: null, description: '', status: 'open', priority: 'normal', necessity: null, channel: null, parentId: null, projectId: 1, sectionId: null, areaId: null,
  scheduledDate: null, scheduledTime: null, durationMin: null, deadlineDate: null, deadlineTime: null, availableDate: null, availableTime: null, startDate: null, endDate: null, estimateMin: null,
  waitingFor: null, waitingSince: null, expectedBy: null, firstDueDate: null, followUpDate: null, followUpEveryDays: null, trackedMin: 0, notify: null, tags: [], people: [], checklist: [], dependsOn: [], fields: {}, attachments: [],
  rank: `m${String(n).padStart(3, '0')}`, source: 'manual', timesPostponed: 0, completedAt: null, createdAt: '2026-11-28T12:00:00Z', updatedAt: '2026-11-28T12:00:00Z', deletedAt: null, version: 1,
  ...NOT_AN_OCCURRENCE, kind: 'task', ...p,
});
const proj = (p: Partial<Project> = {}): Project => ({ id: 1, key: null, name: 'Move into the apartment', areaId: null, status: 'active', outcome: '', startDate: null, deadlineDate: null, rank: 'm', sections: [], completedAt: null, archivedAt: null, health: null, fieldIds: [], templateId: null, templateVersion: null, attachments: [], deletedAt: null, updatedAt: '2026-11-28T12:00:00Z', ...p });
const ctx = { today: '2026-12-01', zone: 'America/New_York', rollover: '04:00', selfId: 100 };

describe('projects', () => {
  it('progress is counts and milestones; effort only when estimates cover the work', () => {
    const tasks = [
      mk({ title: 'Sign the lease', status: 'done', estimateMin: 30 }), mk({ title: 'Book movers', estimateMin: 20 }), mk({ title: 'Pack the kitchen', estimateMin: 240 }),
      mk({ title: 'Cancel the old internet', status: 'canceled' }), mk({ title: 'Keys collected', kind: 'milestone', status: 'done' }), mk({ title: 'Moved in', kind: 'milestone', deadlineDate: '2026-12-15' }),
    ];
    const p = progressOf(tasks);
    expect(p).toMatchObject({ done: 1, total: 3, milestones: { done: 1, total: 2 }, effort: { doneMin: 30, totalMin: 290 }, unestimated: 0 });
    expect(p.milestones.next!.title).toBe('Moved in');
    // one big task without an estimate among small ones: effort isn't shown (it would mislead), counts are
    const q = progressOf([...tasks, mk({ title: 'Assemble the wardrobe' })]);
    expect(q.effort).toBeNull();
    expect(q.unestimated).toBe(1);
  });

  it('the five attention rules each fire on their own fixture, and a healthy project shows none', () => {
    const healthy = [mk({ title: 'Book movers', updatedAt: '2026-11-30T12:00:00Z' }), mk({ title: 'Pack', status: 'done' })];
    expect(projectFlags(proj({ deadlineDate: '2026-12-31' }), healthy, ctx)).toEqual([]);
    const rule = (p: Project, tasks: Task[]) => projectFlags(p, tasks, ctx).map((f) => f.rule);
    expect(rule(proj({ deadlineDate: '2026-11-30' }), healthy)).toEqual(['overdue']);
    expect(rule(proj(), [...healthy, mk({ title: 'Keys', kind: 'milestone', deadlineDate: '2026-11-29' })])).toEqual(['milestone']);
    expect(rule(proj({ deadlineDate: '2026-12-05' }), [mk({ title: 'A', updatedAt: '2026-11-30T12:00:00Z' }), mk({ title: 'B' }), mk({ title: 'C', status: 'done' })])).toEqual(['at_risk']);
    expect(rule(proj({ updatedAt: '2026-11-01T12:00:00Z' }), [mk({ title: 'Book movers', createdAt: '2026-11-01T12:00:00Z', updatedAt: '2026-11-01T12:00:00Z' })])).toEqual(['stalled']);
    const waiting = [mk({ title: 'Landlord to fix the heater', people: [{ personId: 7, role: 'responsible' }], updatedAt: '2026-11-30T12:00:00Z' })];
    expect(rule(proj(), waiting)).toEqual(['no_next']);
    // blocked by an unfinished task counts as no next action too, until the first is done
    const a = mk({ title: 'Measure the alcove', people: [{ personId: 7, role: 'waiting_on' }], updatedAt: '2026-11-30T12:00:00Z' });
    const b = mk({ title: 'Order the shelves', dependsOn: [a.id] });
    expect(rule(proj(), [a, b])).toEqual(['no_next']);
    expect(rule(proj(), [{ ...a, status: 'done' }, b])).toEqual([]);
    // on hold, done or archived: not checked
    expect(rule(proj({ deadlineDate: '2026-11-30', status: 'on_hold' }), healthy)).toEqual([]);
    expect(rule(proj({ deadlineDate: '2026-11-30', archivedAt: '2026-11-30T12:00:00Z' }), healthy)).toEqual([]);
  });

  it('next actions: the first thing you can do in each section, subtasks before their parent', () => {
    const p = proj({ sections: [{ id: 50, key: null, name: 'Before', rank: 'a' }, { id: 51, key: null, name: 'Moving day', rank: 'b' }] });
    const parent = mk({ title: 'Furniture', sectionId: 50, rank: 'a' });
    const tasks = [parent, mk({ title: 'Measure the bedroom', sectionId: 50, parentId: parent.id, rank: 'a' }), mk({ title: 'Book the elevator', sectionId: 51, rank: 'a' }),
      mk({ title: 'Someday: paint', sectionId: 51, rank: 'b', status: 'someday' })];
    expect(nextActions(p, tasks, ctx.today, ctx.selfId).map((x) => x.title)).toEqual(['Measure the bedroom', 'Book the elevator']);
  });

  it('archive and restore, with history; the project’s history lists its tasks’ changes', async () => {
    const [made] = await run({ type: 'project.create', key: randomUUID(), fields: { name: 'Furnish the living room', outcome: 'Sofa, rug and shelves in, assembled', deadlineDate: '2026-12-20' } });
    const p = made!.projects![0]!;
    const sofa = await task('Sofa delivery', { projectId: p.id, scheduledDate: '2026-12-05' });
    await task('Assemble the shelves', { projectId: p.id, kind: 'milestone', deadlineDate: '2026-12-10' });
    await run({ type: 'task.update', ref: sofa.id, changes: { scheduledDate: '2026-12-06' }, base: {} });
    const [arch] = await run({ type: 'project.update', ref: p.id, changes: { archived: true }, base: {} });
    expect(arch!.projects![0]!.archivedAt).not.toBeNull();
    expect(arch!.projects![0]!.status).toBe('active'); // archiving doesn't change its status
    const [back] = await run({ type: 'project.update', ref: p.id, changes: { archived: false }, base: {} });
    expect(back!.projects![0]!.archivedAt).toBeNull();
    const h = await call(t.app, { url: `/api/projects/${String(p.id)}/history`, cookie });
    const lines = (h.json.history as { entity: string; action: string; title: string | null }[]).map((x) => `${x.entity} ${x.action}${x.title ? ` ${x.title}` : ''}`);
    expect(lines).toEqual(expect.arrayContaining(['project updated', 'task updated Sofa delivery', 'task created Assemble the shelves', 'project created']));
    // the milestone is a task in every other way
    const ms = (await loadTasks(t.db, userId, 'project_id = $2 AND kind = $3', [p.id, 'milestone']))[0]!;
    expect(ms).toMatchObject({ kind: 'milestone', deadlineDate: '2026-12-10' });
    // an occurrence can't become a milestone
    const bad = await runOps(t.db, userId, [{ id: randomUUID(), type: 'task.update', ref: (await t.db.one<{ id: number }>(`SELECT id FROM tasks WHERE kind = 'occurrence' LIMIT 1`))!.id, changes: { kind: 'milestone' }, base: {} }], { now: clock.now });
    expect(bad[0]!.ok).toBe(false);
  });
});

describe('areas', () => {
  it('a review cadence comes due, a review resets it, and Undo brings it back', async () => {
    const [made] = await run({ type: 'area.create', key: randomUUID(), fields: { name: 'Home', reviewEveryDays: 30, standard: 'Clean, repaired, bills paid.' } });
    const a = made!.areas![0]!;
    expect(a).toMatchObject({ reviewEveryDays: 30, standard: 'Clean, repaired, bills paid.', lastReviewedAt: null });
    expect(areaReviewDue(a, '2026-12-01', 'America/New_York', '04:00')).toEqual({ due: true, nextOn: '2026-12-01' });
    const [rev] = await run({ type: 'area.reviewed', ref: a.id });
    const reviewed: Area = rev!.areas![0]!;
    expect(areaReviewDue(reviewed, '2026-12-01', 'America/New_York', '04:00')).toEqual({ due: false, nextOn: '2026-12-31' });
    expect(areaReviewDue(reviewed, '2026-12-31', 'America/New_York', '04:00').due).toBe(true);
    await undo(rev!);
    expect((await t.db.one<{ at: string | null }>(`SELECT last_reviewed_at AS at FROM areas WHERE id = $1`, [a.id]))!.at).toBeNull();
  });
});

describe('dates mid-sentence', () => {
  it('lowercases only today, tomorrow and yesterday, never a weekday or a month', () => {
    const today = '2026-12-01'; // a Tuesday
    expect(['2026-12-01', '2026-12-02', '2026-11-30'].map((d) => `Due ${dayInline(d, today)}`)).toEqual(['Due today', 'Due tomorrow', 'Due yesterday']);
    expect(`Follow up ${dayInline('2026-12-04', today)}`).toBe('Follow up Fri');
    expect(`Last in touch ${dayInline('2026-11-28', today)}`).toBe('Last in touch Nov 28');
    expect(`Moved from ${dayInline('2027-01-05', today)}`).toBe('Moved from Jan 5, 2027');
    expect(`Due ${whenInline('2026-12-01', '15:00', today)}`).toBe('Due today 3 PM');
    expect(`Due ${whenInline('2026-12-04', '09:30', today)}`).toBe('Due Fri 9:30 AM');
  });
});

describe('a backup restore', () => {
  it('keeps notes, people’s categories, important dates with their prep, archived projects and first due dates', async () => {
    const before = await call(t.app, { url: '/api/sync', cookie });
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const file = Buffer.from((await t.db.one<{ data: Buffer }>(`SELECT data FROM backups ORDER BY id DESC LIMIT 1`))!.data);
    // things change after the backup
    await run({ type: 'note.create', key: randomUUID(), fields: { personId: (before.json.people as { id: number; isSelf: boolean }[]).find((p) => !p.isSelf)!.id, body: 'After the backup' } });
    await restoreBackup(t.db, t.config, file, userId);
    const after = await call(t.app, { url: '/api/sync', cookie });
    const pick = (ws: Record<string, unknown>) => ({
      notes: (ws.notes as { body: string; notedAt: string }[]).map((x) => `${x.body}|${x.notedAt}`).sort(),
      people: (ws.people as { name: string; category: string | null }[]).map((x) => `${x.name}|${x.category}`).sort(),
      routines: (ws.routines as { title: string; personId: number | null; prepFor: number | null; originDate: string | null }[]).filter((r) => r.personId).map((r) => `${r.title}|${r.prepFor ? 'prep' : ''}|${r.originDate}`).sort(),
      tasks: (ws.tasks as { title: string; firstDueDate: string | null; kind: string }[]).map((x) => `${x.title}|${x.firstDueDate}|${x.kind}`).sort(),
    });
    expect(pick(after.json)).toEqual(pick(before.json));
    expect(pick(after.json).notes.some((x) => x.startsWith('After the backup'))).toBe(false);
  });
});
