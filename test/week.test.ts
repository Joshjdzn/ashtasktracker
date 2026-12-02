// Phase 8 #10: a whole week, as it would run. Monday 7 to Sunday 13 December
// 2026 in New York, the real background jobs (routines, notifications, backups,
// cleanup) every quarter of an hour from 6 AM to midnight, against mock push and
// Discord, while you live it on two devices: communications and chores, an
// appointment and its preparation, a project with a dependency, promises both
// ways and a follow-up, a time block that records its time, a message captured
// from the iPhone Shortcut, suggestions, the end-of-day and weekly reviews, a
// change made offline on the laptop and sent later (and one that conflicts),
// Discord failing and then gone, and on Thursday a restore from the night's
// backup after a mistaken delete. Then: what was sent, once each; nothing
// duplicated; Settings → Status shows what needs you; Insights counts the week.
// Runs on PGlite and, in CI, on PostgreSQL (TEST_DATABASE_URL).

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { OpSchema } from '../shared/ops';
import type { SystemStatus } from '../shared/api';
import type { Task } from '../shared/tasks/model';
import { DEFAULT_NOTIFY } from '../shared/notify';
import { spec } from '../shared/recurrence/rule';
import { civilOf } from '../shared/time/zone';
import { runOps } from '../server/ops/run';
import type { FetchFn } from '../server/notify/webpush';
import { discordSealer, saveDiscord, saveNotifySettings } from '../server/notify/settings';
import { setNotifyFetch } from '../server/routes/notify';
import { backupJob, cleanupJob, notifyJob, routinesJob } from '../server/jobs/index';
import { runJob } from '../server/jobs/runner';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

const ZONE = 'America/New_York';
const clock = new Clock(Date.parse('2026-12-07T01:00:00Z')); // Sunday 6 December, 8 PM in New York
/** A wall time in New York in December (UTC−5). */
const nyc = (date: string, time: string) => { const [h, m] = time.split(':').map(Number) as [number, number]; return Date.parse(`${date}T00:00:00Z`) + ((h + 5) * 60 + m) * 60_000; };
const iso = (date: string, time: string) => new Date(nyc(date, time)).toISOString();
const DAYS = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];

interface Sent { channel: 'phone' | 'discord'; at: string; status: number }
const sent: Sent[] = [];
let discordAnswer = 200;
const fetchMock: FetchFn = async (url) => {
  const channel = url.includes('discord') ? 'discord' : 'phone';
  const status = channel === 'discord' ? discordAnswer : 201;
  const { date, time } = civilOf(clock.now(), ZONE);
  sent.push({ channel, at: `${date} ${time}`, status });
  return { status, headers: { get: () => null }, text: async () => '' };
};

let t: Awaited<ReturnType<typeof testApp>>;
let userId: number;
let cookie: string;
const ids: Record<string, number> = {};
async function run(...ops: NewOp[]) {
  const rs = await runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
  for (const r of rs) if (!r.ok) throw new Error(JSON.stringify(r.error));
  return rs;
}
/** A device sends its changes through the API, as the app does (with the time each was made, for one made offline). */
const send = async (ops: (NewOp & { at?: string; id?: string })[]) => {
  const r = await call(t.app, { url: '/api/ops', body: { ops: ops.map((o) => ({ id: o.id ?? randomUUID(), ...o })) }, cookie });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json.results as { ok: boolean; conflicts?: unknown[]; error?: unknown }[];
};
/** The jobs, every quarter of an hour, until a wall time. */
async function until(date: string, time: string) {
  const end = nyc(date, time);
  while (clock.t + 15 * 60_000 <= end) {
    clock.t += 15 * 60_000;
    const ctx = { db: t.db, config: t.config, now: clock.now };
    for (const job of [routinesJob, notifyJob, backupJob, cleanupJob]) {
      const r = await runJob(ctx, job);
      expect(['ran', 'already_ran', 'not_due']).toContain(r);
    }
  }
}
const occ = (routine: string, key: string, action: 'done' | 'skip' = 'done') => run({ type: 'occurrence.act', occurrence: { routineRef: ids[routine]!, key }, action });
const task = async (title: string, fields: Record<string, unknown> = {}) => {
  const [r] = await run({ type: 'task.create', key: randomUUID(), fields: { title, ...fields } });
  ids[title] = Number(r!.tasks![0]!.id);
  return ids[title]!;
};
const row = (id: number) => t.db.one<{ title: string; status: string; priority: string; deleted_at: string | null; completed_at: string | null }>(`SELECT title, status, priority, deleted_at, completed_at FROM tasks WHERE id = $1`, [id]);

beforeAll(async () => {
  t = await testApp({ clock });
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  await t.db.query(`UPDATE users SET current_tz = $2, home_tz = $2 WHERE id = $1`, [userId, ZONE]);
  setNotifyFetch(fetchMock);
  ({ cookie } = await signInFully(t));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe('a whole week', () => {
  it('runs a week of real life on two devices, with a failing integration and a restore, and nothing is lost or sent twice', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // ── Sunday evening: set up ────────────────────────────────────────────
    await saveNotifySettings(t.db, userId, DEFAULT_NOTIFY);
    await saveDiscord(t.db, userId, { sealed: discordSealer(t.config).seal('https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123456789'), status: 'ok', lastError: null, lastSuccessAt: null, label: 'phone' });
    await t.db.query(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://fcm.googleapis.com/fcm/send/phone', $2, $3)`,
      [userId, 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg']);
    const routine = async (title: string, rule: ReturnType<typeof spec>, fields: Record<string, unknown> = {}) => {
      const [r] = await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), fields: { title, ...fields }, rule });
      ids[title] = Number(r!.routines![0]!.id);
    };
    await routine('Texts', spec({ startDate: '2026-12-07', freq: 'daily', times: [{ at: '10:00', after: 180 }, { at: '20:00', after: 120 }] }), { preset: 'communication' });
    await routine('Vitamins', spec({ startDate: '2026-12-07', freq: 'daily', times: [{ at: '08:00', after: 120 }] }), { necessity: 'must', notify: { mode: 'default', reminders: [], escalate: true } });
    await routine('Bins out', spec({ startDate: '2026-12-07', freq: 'weekly', byWeekday: ['TU'] }), { necessity: 'must' });
    await routine('Laundry', spec({ startDate: '2026-12-07', freq: 'weekly', byWeekday: ['SA'] }), { necessity: 'optional' });
    const [ken] = await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Ken Moss' } });
    const [priya] = await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Priya Shah' } });
    const kenId = ken!.people![0]!.id, priyaId = priya!.people![0]!.id;
    const [proj] = await run({ type: 'project.create', key: randomUUID(), fields: { name: 'Hallway paint', deadlineDate: '2026-12-11' } });
    const projectId = proj!.projects![0]!.id;
    const buy = await task('Buy the paint', { projectId, scheduledDate: '2026-12-08', estimateMin: 45 });
    const paint = await task('Paint the hallway', { projectId, scheduledDate: '2026-12-12', estimateMin: 240 });
    await run({ type: 'dependency.add', taskRef: paint, dependsOnRef: buy });
    await task('Send Priya the lease', { deadlineDate: '2026-12-08', people: [{ personId: priyaId, role: 'promised_to' }] });
    await task('The slides from Ken', { followUpDate: '2026-12-09', people: [{ personId: kenId, role: 'waiting_on' }] });
    await task('Draft the report', { scheduledDate: '2026-12-07', estimateMin: 90 });
    const [dentist] = await run({ type: 'event.create', key: randomUUID(), fields: { title: 'Dentist', startAt: iso('2026-12-09', '14:30'), endAt: iso('2026-12-09', '15:15'), tz: ZONE } });
    const dentistId = dentist!.events![0]!.id;
    const card = await task('Find the insurance card');
    await run({ type: 'link.create', key: randomUUID(), taskRef: card, eventRef: dentistId, fields: { relation: 'prep', offset: { kind: 'local', days: -1, time: null } }, apply: true });
    expect((await t.db.one<{ d: string }>(`SELECT scheduled_date AS d FROM tasks WHERE id = $1`, [card]))!.d).toBe('2026-12-08'); // the day before

    // ── Monday ──────────────────────────────────────────────────────────────
    await until('2026-12-07', '08:10'); await occ('Vitamins', '2026-12-07T08:00');
    const [block] = await run({ type: 'block.create', key: randomUUID(), taskRef: ids['Draft the report']!, fields: { startAt: iso('2026-12-07', '09:00'), endAt: iso('2026-12-07', '10:30') } });
    await until('2026-12-07', '10:40'); await occ('Texts', '2026-12-07T10:00');
    await run({ type: 'block.done', ref: block!.blocks![0]!.id, done: true, record: true });
    // the iPhone Shortcut: a capture token, and a line captured from the share sheet (and retried: still one task)
    await t.db.query(`UPDATE sessions SET mfa_at = now()`);
    const token = String((await call(t.app, { url: '/api/tokens', body: { name: 'iPhone Shortcut', scopes: ['capture'] }, cookie })).json.token);
    const shortcut = { authorization: `Bearer ${token}`, 'idempotency-key': 'mon-1' };
    for (let i = 0; i < 2; i++) expect((await call(t.app, { url: '/api/capture', body: { text: 'Ask Priya about the parking permit by friday' }, headers: shortcut, csrf: false })).status).toBe(200);
    // the laptop syncs once, then goes offline at lunch with a change of its own
    const laptop = (await call(t.app, { url: '/api/sync', cookie })).json as { cursor: string; epoch: string };
    const offlineAt = iso('2026-12-07', '12:30');
    await until('2026-12-07', '20:15'); await occ('Texts', '2026-12-07T20:00');
    await run({ type: 'task.update', ref: ids['Draft the report']!, changes: { status: 'done' }, base: {} });
    await run({ type: 'setting.set', setting: { key: 'reviewedOn', value: '2026-12-07' } });

    // ── Tuesday ─────────────────────────────────────────────────────────────
    await until('2026-12-08', '08:05'); await occ('Vitamins', '2026-12-08T08:00');
    // the phone makes buying the paint urgent; the laptop's offline edits (made Monday) arrive now
    await send([{ type: 'task.update', ref: buy, changes: { priority: 'urgent' }, base: { priority: 'normal' } }]);
    const late = await send([
      { type: 'task.update', ref: buy, changes: { title: 'Buy the paint and rollers' }, base: { title: 'Buy the paint' }, at: offlineAt },
      { type: 'task.update', ref: buy, changes: { priority: 'low' }, base: { priority: 'normal' }, at: offlineAt },
    ]);
    expect(late.every((r) => r.ok)).toBe(true);
    expect(late[1]!.conflicts).toEqual([{ field: 'priority', mine: 'low', theirs: 'urgent' }]); // not overwritten: it's asked about
    expect(await row(buy)).toMatchObject({ title: 'Buy the paint and rollers', priority: 'urgent' });
    await run({ type: 'task.update', ref: buy, changes: { status: 'done' }, base: {} });
    await run({ type: 'task.update', ref: ids['Send Priya the lease']!, changes: { status: 'done' }, base: {} });
    await run({ type: 'task.update', ref: card, changes: { status: 'done' }, base: {} });
    // Discord starts failing in the afternoon, then the webhook is deleted
    await until('2026-12-08', '13:00'); discordAnswer = 500;
    await until('2026-12-08', '19:30'); await occ('Bins out', '2026-12-08');
    discordAnswer = 404;
    await until('2026-12-08', '23:45');

    // ── Wednesday: Ken hasn't sent the slides; the dentist ────────────────
    await until('2026-12-09', '09:00');
    await run({ type: 'task.followedUp', taskRef: ids['The slides from Ken']!, personRef: kenId, noteKey: randomUUID(), note: 'Texted Ken', next: '2026-12-11' });
    await occ('Vitamins', '2026-12-09T08:00');
    await until('2026-12-09', '23:45');
    const beforeMistake = (await t.db.one<{ id: number }>(`SELECT max(id) AS id FROM backups`))!.id;

    // ── Thursday: a mistaken delete, then a restore from the night's backup ─
    await until('2026-12-10', '07:00');
    const keep = await t.db.query<{ id: number }>(`SELECT id FROM tasks WHERE user_id = $1 AND kind = 'task' AND deleted_at IS NULL ORDER BY id`, [userId]);
    await run({ type: 'task.delete', refs: keep.map((r) => r.id) });
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE user_id = $1 AND kind = 'task' AND deleted_at IS NULL`, [userId]))!.n).toBe(0);
    const latest = (await t.db.one<{ id: number }>(`SELECT max(id) AS id FROM backups`))!.id;
    expect(latest).toBeGreaterThanOrEqual(beforeMistake);
    const good = (await t.db.one<{ id: number }>(`SELECT max(id) AS id FROM backups WHERE created_at < $1::timestamptz`, [iso('2026-12-10', '06:59')]))!.id;
    await t.db.query(`UPDATE sessions SET mfa_at = now()`);
    const restored = await call(t.app, { url: `/api/backups/${good}/restore`, body: {}, cookie });
    expect(restored.status, JSON.stringify(restored.json)).toBe(200);
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE user_id = $1 AND kind = 'task' AND deleted_at IS NULL`, [userId]))!.n).toBe(keep.length);
    // the laptop, back online, is told to load everything again (its cursor's epoch is gone)
    const after = (await call(t.app, { url: `/api/sync?since=${encodeURIComponent(laptop.cursor)}&epoch=${laptop.epoch}`, cookie })).json as { full: boolean };
    expect(after.full).toBe(true);
    // and the Shortcut's retry of Monday's capture still makes nothing new
    expect((await call(t.app, { url: '/api/capture', body: { text: 'Ask Priya about the parking permit by friday' }, headers: shortcut, csrf: false })).status).toBe(200);
    expect((await t.db.query(`SELECT 1 FROM tasks WHERE title ILIKE 'Ask Priya about the parking permit%' AND deleted_at IS NULL`)).length).toBe(1);
    await occ('Vitamins', '2026-12-10T08:00');
    await until('2026-12-10', '23:45');

    // ── Friday: the weekly review; Saturday: painting and laundry; Sunday ──
    await until('2026-12-11', '17:00');
    await run({ type: 'review.save', kind: 'weekly', period: '2026-12-07', step: 'done', completed: true });
    await until('2026-12-12', '11:00');
    await run({ type: 'task.update', ref: paint, changes: { status: 'done' }, base: {} });
    await occ('Laundry', '2026-12-12');
    await until('2026-12-13', '23:45');

    // ── The week, checked ───────────────────────────────────────────────────
    // routines: one occurrence per slot, never two; the ones you did are done, the rest weren't done in their window
    const occs = await t.db.query<{ title: string; n: number; done: number; missed: number }>(
      `SELECT r.title, count(*)::int AS n, count(*) FILTER (WHERE t.status = 'done')::int AS done, count(*) FILTER (WHERE t.status = 'missed')::int AS missed
         FROM tasks t JOIN routines r ON r.id = t.routine_id WHERE t.user_id = $1 AND t.kind = 'occurrence' AND t.window_start < $2 GROUP BY r.title ORDER BY r.title`, [userId, iso('2026-12-14', '00:00')]);
    const byName = Object.fromEntries(occs.map((o) => [o.title, o]));
    expect(byName.Vitamins).toMatchObject({ n: 7, done: 4 });
    expect(byName.Texts!.n).toBe(14);
    expect(byName['Bins out']).toMatchObject({ n: 1, done: 1 });
    expect(byName.Laundry).toMatchObject({ n: 1, done: 1 });
    expect((await t.db.query(`SELECT routine_id, occurrence_key FROM tasks WHERE kind = 'occurrence' GROUP BY 1, 2 HAVING count(*) > 1`)).length).toBe(0);
    // the morning agenda and the evening review: once a day each, never twice
    // (the planner plans 48 hours ahead, so next Monday's agenda already exists: count the ones due this week)
    const daily = await t.db.query<{ category: string; n: number; days: number }>(
      `SELECT category, count(*)::int AS n, count(DISTINCT (fire_at AT TIME ZONE 'America/New_York')::date)::int AS days FROM notifications
        WHERE user_id = $1 AND category IN ('agenda', 'review') AND fire_at < $2 GROUP BY category`, [userId, iso('2026-12-14', '00:00')]);
    expect(daily.find((c) => c.category === 'agenda')).toMatchObject({ n: DAYS.length, days: DAYS.length });
    for (const c of daily) expect(c.n, c.category).toBe(c.days);
    expect((await t.db.query(`SELECT dedupe_key FROM notifications GROUP BY user_id, dedupe_key HAVING count(*) > 1`)).length).toBe(0);
    // nothing reached the phone in quiet hours (22:30–07:00), and push kept working while Discord failed
    expect(sent.filter((s) => s.channel === 'phone' && (s.at.slice(11) >= '22:30' || s.at.slice(11) < '07:00'))).toEqual([]);
    expect(sent.some((s) => s.channel === 'phone' && s.at > '2026-12-09')).toBe(true);
    // Discord: marked broken after the webhook went, and not called again; Status says so
    const lastDiscord = sent.filter((s) => s.channel === 'discord').at(-1);
    expect(lastDiscord?.status).toBe(404);
    const status = (await call(t.app, { url: '/api/status', cookie })).json as unknown as SystemStatus;
    expect(status.items.find((i) => i.id === 'discord')).toMatchObject({ state: 'attention', detail: expect.stringMatching(/stopped accepting messages/) });
    expect(status.items.find((i) => i.id === 'job:backup')!.state).toBe('ok');
    expect(status.items.find((i) => i.id === 'backups')!.state).toBe('ok');
    // the time block recorded its time; the prep task was done the day before the dentist; the follow-up moved on
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM time_entries WHERE user_id = $1 AND source = 'block'`, [userId]))!.n).toBe(1);
    expect((await t.db.one<{ d: string }>(`SELECT follow_up_date AS d FROM tasks WHERE id = $1`, [ids['The slides from Ken']!]))!.d).toBe('2026-12-11');
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM notes WHERE user_id = $1 AND body = 'Texted Ken'`, [userId]))!.n).toBe(1);
    // the week as Insights counts it, and the weekly review is recorded
    const ins = (await call(t.app, { url: '/api/insights?weeks=1', cookie })).json as { sections: { id: string; table: { rows: unknown[][] } }[] };
    const finished = ins.sections.find((s) => s.id === 'completed')!.table.rows.at(-1)!;
    expect(Number(finished[1])).toBeGreaterThanOrEqual(4);
    expect(await t.db.one(`SELECT step, completed_at IS NOT NULL AS done FROM reviews WHERE user_id = $1 AND period_start = '2026-12-07'`, [userId])).toEqual({ step: 'done', done: true });
    // the project finished, its tasks in order (Buy before Paint)
    const done = await t.db.query<{ id: number; at: string }>(`SELECT id, completed_at AS at FROM tasks WHERE id = ANY($1::bigint[]) ORDER BY completed_at`, [[buy, paint]]);
    expect(done.map((d) => Number(d.id))).toEqual([buy, paint]);
    const all = (await call(t.app, { url: '/api/sync', cookie })).json as { tasks: Task[] };
    expect(all.tasks.filter((x) => x.title === 'Buy the paint and rollers')).toHaveLength(1);
    vi.restoreAllMocks();
  }, 600_000);
});
