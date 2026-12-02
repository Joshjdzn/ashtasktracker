// Google Calendar against a stand-in for Google (test/fake-google.ts): the
// connection (scopes, PKCE, a one-time state, sealed tokens), reading events
// (first and incremental syncs, expired sync tokens, repeats and their
// exceptions, all-day events, clock changes, events moved between calendars),
// appointments changed in Google and the tasks tied to them, time blocks
// written to the Ash Tasks calendar (and only there), failures and backoff,
// a revoked grant and reconnecting, push notifications, a restore, another
// account, and disconnecting.
//
// Mocked: none of this shows Google itself behaves the same way. That's the
// real-account checklist in docs/plan.md (Phase 6), still to be done.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpResult, OpSchema } from '../shared/ops';
import { linkQuestions } from '../shared/calendar/links';
import { civilOf } from '../shared/time/zone';
import { runOps } from '../server/ops/run';
import { loadTasks } from '../server/tasks/load';
import { loadBlocks, loadEvents, loadLinks } from '../server/calendar/load';
import { GoogleClient, SCOPES, loadAccount } from '../server/calendar/google';
import { pushBlocks } from '../server/calendar/push';
import { syncAccount, syncAll, WRITE_MARKER, type SyncDeps } from '../server/calendar/sync';
import { sealer } from '../server/crypto/seal';
import { hashPassword } from '../server/auth/password';
import { createSnapshot } from '../server/backup/snapshot';
import { restoreBackup } from '../server/backup/restore';
import { runJob } from '../server/jobs/runner';
import { googleJob } from '../server/jobs/index';
import { Clock, call, codeAt, signInFully, testApp, testConfig } from './helpers';
import { FakeGoogle } from './fake-google';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

const ME = 'me@example.com';
const WORK = 'work@group.calendar.google.com';
const HOLIDAYS = 'holidays@group.v.calendar.google.com';
const NY = 'America/New_York';
const at = (iso: string, timeZone = NY) => ({ dateTime: iso, timeZone });
const H = 3_600_000;

const clock = new Clock(Date.parse('2027-03-01T15:00:00Z')); // Monday 10:00 in New York; the clocks go forward on 14 March
const fake = new FakeGoogle();
fake.clock = clock.now;
fake.account(ME).calendar(ME, WORK, 'Work').calendar(ME, HOLIDAYS, 'Holidays', 'reader');
/** every calendar an event was written to (made, changed or deleted in), across the whole file */
const written = new Set<string>();
const fakeFetch = fake.fetch;
fake.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname);
  if (m && m[2] !== 'watch' && ['POST', 'PATCH', 'PUT', 'DELETE'].includes((init.method ?? 'GET').toUpperCase())) written.add(decodeURIComponent(m[1]!));
  return fakeFetch(input, init);
}) as typeof fetch;

let t: Awaited<ReturnType<typeof testApp>>;
let deps: SyncDeps;
let userId: number;
let cookie: string;
let accountId: number;
beforeAll(async () => {
  const config = testConfig({ GOOGLE_CLIENT_ID: fake.clientId, GOOGLE_CLIENT_SECRET: fake.clientSecret, GOOGLE_BASE_URL: fake.base, PUBLIC_URL: 'https://ash.example.com' });
  t = await testApp({ config, clock, fetch: fake.fetch });
  deps = { db: t.db, config: t.config, seal: sealer(config.sessionSecret, 'stored-secrets'), fetch: fake.fetch, now: clock.now };
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  ({ cookie } = await signInFully(t));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

// ── helpers ──

async function run(...ops: NewOp[]): Promise<OpResult[]> {
  const rs = await runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
  for (const r of rs) if (!r.ok) throw new Error(JSON.stringify(r.error));
  return rs;
}
const task = async (title: string, fields: Record<string, unknown> = {}) => (await run({ type: 'task.create', key: randomUUID(), fields: { title, ...fields } }))[0]!.tasks![0]!;
const fresh = async (id: unknown) => (await loadTasks(t.db, userId, 'id = $2', [id]))[0]!;
/** an event's rows here, by Google's id (one per calendar it's been in) */
const rows = (externalId: string, uid = userId) => loadEvents(t.db, uid, 'external_id = $2', [externalId]);
const row = async (externalId: string) => (await rows(externalId)).find((e) => e.status !== 'cancelled') ?? (await rows(externalId))[0]!;
const tie = async (taskId: unknown, eventId: unknown, fields: Record<string, unknown>) =>
  (await run({ type: 'link.create', key: randomUUID(), taskRef: taskId as number, eventRef: eventId as number, fields: fields as never, apply: true }))[0]!.links![0]!;
const block = async (taskId: unknown, startAt: string, endAt: string) =>
  (await run({ type: 'block.create', key: randomUUID(), taskRef: taskId as number, fields: { startAt, endAt } }))[0]!.blocks![0]!;
const blockRow = (id: unknown) => t.db.one<{ remote_state: string; remote_id: string | null; remote_etag: string | null; remote_start: string | null; remote_error: string | null; attempts: number;
  next_attempt_at: string | null; start_at: string; end_at: string; deleted_at: string | null; client_key: string }>(`SELECT * FROM time_blocks WHERE id = $1`, [id]).then((r) => r!);
const iso = (v: string | null | undefined) => (v ? new Date(v).toISOString() : null);
const sync = (o: { force?: boolean } = { force: true }) => syncAccount(deps, accountId, o);
const appCal = (owner = ME) => fake.calendarsOf(owner).find((c) => c.id.startsWith('app-'))!.id;
const liveInApp = (owner = ME) => fake.eventsIn(appCal(owner)).filter((e) => e.status !== 'cancelled');
const count = async (sql: string, params: unknown[] = []) => Number((await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params))!.n);

/** Connect as Google's consent screen would: start here, "allow" (or not) at Google, back to the callback. */
async function connect(as: string, email: string, opts: { grant?: string[]; deny?: boolean; tamper?: boolean } = {}) {
  const start = await call(t.app, { url: '/api/google/connect', body: {}, cookie: as });
  expect(start.status).toBe(200);
  const back = new URL(fake.authorize(String(start.json.url), { email, ...opts }));
  if (opts.tamper) back.searchParams.set('state', 'not-the-state-we-sent');
  const callback = back.pathname + back.search;
  const res = await call(t.app, { url: callback, cookie: as });
  expect(res.status).toBe(302);
  const landed = new URL(String(res.headers.location), 'https://ash.example.com');
  expect(landed.pathname).toBe('/settings/calendar');
  return { result: landed.searchParams.get('google'), callback };
}

// ── connecting ──

describe('connecting', () => {
  it('asks for the three narrow scopes, with PKCE and a one-time state, offline access and the consent screen', async () => {
    const r = await call(t.app, { url: '/api/google/connect', body: {}, cookie });
    const u = new URL(String(r.json.url));
    expect(u.origin + u.pathname).toBe(`${fake.base}/o/oauth2/v2/auth`);
    expect(u.searchParams.get('scope')!.split(' ').sort()).toEqual([...SCOPES].sort());
    // never the whole calendar: nothing that can change your other calendars or events
    expect(u.searchParams.get('scope')).not.toMatch(/auth\/calendar(\s|$)|calendar\.events(\s|$)/);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('redirect_uri')).toBe('https://ash.example.com/api/google/callback');
    expect(u.searchParams.get('state')!.length).toBeGreaterThanOrEqual(43);
    // the callback is yours alone: without your session it's refused
    expect((await call(t.app, { url: `/api/google/callback?code=x&state=${u.searchParams.get('state')}` })).status).toBe(401);
  });

  it('declined, a forged state, or too little access: nothing is saved, and a partial grant is handed back to Google', async () => {
    expect((await connect(cookie, ME, { deny: true })).result).toBe('denied');
    expect((await connect(cookie, ME, { tamper: true })).result).toBe('expired');
    fake.calls = [];
    expect((await connect(cookie, ME, { grant: ['https://www.googleapis.com/auth/calendar.app.created'] })).result).toBe('scopes');
    expect(fake.calls).toContain('POST /revoke');
    expect(await count('calendar_accounts')).toBe(0);
    expect(await count('calendars WHERE source = \'google\'')).toBe(0);
  });

  it('allowed: the account saved with its tokens sealed, your calendars listed (your main one chosen), and an Ash Tasks calendar made for time blocks', async () => {
    const c = await connect(cookie, ME);
    expect(c.result).toBe('connected');
    // the same answer can't be used twice
    const again = await call(t.app, { url: c.callback, cookie });
    expect(String(again.headers.location)).toContain('google=expired');

    const acc = (await t.db.one<{ id: number; status: string; scopes: string[]; refresh_token_sealed: string; access_token_sealed: string }>(`SELECT * FROM calendar_accounts`))!;
    accountId = Number(acc.id);
    expect(acc.status).toBe('connected');
    expect([...acc.scopes].sort()).toEqual([...SCOPES].sort());
    expect(acc.refresh_token_sealed).not.toMatch(/rt-/);
    expect(acc.access_token_sealed).not.toMatch(/at-/);
    expect(deps.seal.unseal(acc.refresh_token_sealed)).toMatch(/^rt-/);

    const cals = await t.db.query<{ external_id: string; name: string; selected: boolean; counts_as_busy: boolean; is_write_target: boolean }>(
      `SELECT external_id, name, selected, counts_as_busy, is_write_target FROM calendars WHERE user_id = $1 AND source = 'google' ORDER BY id`, [userId]);
    expect(cals.find((x) => x.external_id === ME)).toMatchObject({ selected: true, is_write_target: false });
    expect(cals.find((x) => x.external_id === WORK)).toMatchObject({ selected: false });
    expect(cals.find((x) => x.external_id === HOLIDAYS)).toMatchObject({ selected: false, counts_as_busy: false });
    const mine = cals.find((x) => x.is_write_target)!;
    expect(mine).toMatchObject({ name: 'Ash Tasks', selected: true, counts_as_busy: false });
    const made = fake.calendarsOf(ME).find((x) => x.id === mine.external_id)!;
    expect(made.description).toContain(WRITE_MARKER);
  });
});

// ── reading events ──

describe('reading events', () => {
  it('first sync: timed, all-day and repeating events in the window, across the clock change; nothing older, nothing from calendars you didn’t choose', async () => {
    fake.pageSize = 2; // several pages
    fake.add(ME, { id: 'dentist', summary: 'Dentist', start: at('2027-03-10T19:00:00Z'), end: at('2027-03-10T20:00:00Z'), location: '12 High St' });
    fake.add(ME, { id: 'birthday', summary: 'Mum’s birthday', start: { date: '2027-03-12' }, end: { date: '2027-03-13' } });
    fake.add(ME, { id: 'conference', summary: 'Design conference', start: { date: '2027-03-20' }, end: { date: '2027-03-23' } });
    fake.add(ME, { id: 'gym', summary: 'Gym', start: at('2027-03-01T12:00:00Z'), end: at('2027-03-01T13:00:00Z'), recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR'] });
    fake.add(ME, { id: 'london', summary: 'Call with the London office', start: at('2027-03-29T08:00:00Z', 'Europe/London'), end: at('2027-03-29T09:00:00Z', 'Europe/London') });
    fake.add(ME, { id: 'oldtrip', summary: 'Trip last spring', start: { date: '2026-05-01' }, end: { date: '2026-05-08' } });
    fake.add(WORK, { id: 'standup', summary: 'Stand-up', start: at('2027-03-02T14:00:00Z'), end: at('2027-03-02T14:15:00Z') });

    const r = await call(t.app, { url: '/api/google/sync', body: {}, cookie });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ status: 'ok' });
    expect(r.json.google).toMatchObject({ accountEmail: ME, status: 'connected' });

    expect(await row('dentist')).toMatchObject({ title: 'Dentist', location: '12 High St', startAt: '2027-03-10T19:00:00.000Z', allDay: false, isAppointment: false, tz: NY });
    expect(await row('birthday')).toMatchObject({ allDay: true, startDate: '2027-03-12', endDate: '2027-03-13', startAt: null });
    expect(await row('conference')).toMatchObject({ startDate: '2027-03-20', endDate: '2027-03-23' });
    expect(await row('london')).toMatchObject({ startAt: '2027-03-29T08:00:00.000Z', tz: 'Europe/London' });
    expect(await rows('oldtrip')).toEqual([]);
    expect(await rows('standup')).toEqual([]);

    // every Gym repeat at 07:00 in New York, on both sides of the clock change, within the 400 days ahead
    const gym = await loadEvents(t.db, userId, 'recurring_event_id = $2', ['gym']);
    expect(gym.length).toBeGreaterThan(160);
    for (const g of gym) expect(civilOf(new Date(g.startAt!), NY).time).toBe('07:00');
    expect(gym.find((g) => g.startAt!.startsWith('2027-03-12'))!.startAt).toBe('2027-03-12T12:00:00.000Z');
    expect(gym.find((g) => g.startAt!.startsWith('2027-03-15'))!.startAt).toBe('2027-03-15T11:00:00.000Z');
    expect(Date.parse(gym.at(-1)!.startAt!)).toBeLessThan(clock.t + 401 * 24 * H);
    expect(new Set(gym.map((g) => g.externalId)).size).toBe(gym.length);
  });

  it('a second run fetches only what changed, and writes nothing when nothing did', async () => {
    const before = await t.db.one<{ n: number; latest: string }>(`SELECT count(*)::int AS n, max(updated_at) AS latest FROM events`);
    const history = await count('activity_log');
    fake.calls = [];
    const r = await sync();
    expect(r).toMatchObject({ status: 'ok', changed: 0 });
    expect(await t.db.one(`SELECT count(*)::int AS n, max(updated_at) AS latest FROM events`)).toEqual(before);
    expect(await count('activity_log')).toBe(history);
    expect(fake.calls.filter((c) => c.includes('/instances'))).toEqual([]);
  });

  it('changes made in Google arrive: moved, cancelled, added, one repeat moved and another cancelled', async () => {
    fake.change(ME, 'dentist', { start: at('2027-03-11T19:00:00Z'), end: at('2027-03-11T20:00:00Z') });
    fake.remove(ME, 'birthday');
    fake.add(ME, { id: 'wardrobe', summary: 'Wardrobe delivery', start: at('2027-03-18T14:00:00Z'), end: at('2027-03-18T18:00:00Z') });
    fake.exception(ME, 'gym', '2027-03-05T12:00:00.000Z', { start: at('2027-03-05T13:00:00Z'), end: at('2027-03-05T14:00:00Z') });
    fake.exception(ME, 'gym', '2027-03-08T12:00:00.000Z', 'cancelled');
    const gymRows = await count('events WHERE recurring_event_id = \'gym\'');
    const r = await sync();
    expect(r.status).toBe('ok');
    expect(await row('dentist')).toMatchObject({ startAt: '2027-03-11T19:00:00.000Z' });
    expect(await row('birthday')).toMatchObject({ status: 'cancelled' });
    expect(await row('wardrobe')).toMatchObject({ title: 'Wardrobe delivery', startAt: '2027-03-18T14:00:00.000Z' });
    expect(await row('gym_20270305T120000Z')).toMatchObject({ startAt: '2027-03-05T13:00:00.000Z', originalStart: '2027-03-05T12:00:00.000Z', status: 'confirmed' });
    expect(await row('gym_20270308T120000Z')).toMatchObject({ status: 'cancelled' });
    expect(await count('events WHERE recurring_event_id = \'gym\'')).toBe(gymRows); // the same rows, nothing twice
  });

  it('two runs at once still make each event once', async () => {
    fake.add(ME, { id: 'haircut', summary: 'Haircut', start: at('2027-03-09T17:00:00Z'), end: at('2027-03-09T17:45:00Z') });
    await Promise.all([sync(), sync()]);
    expect((await rows('haircut')).length).toBe(1);
  });

  it('a sync token Google no longer accepts: a full listing finds what was deleted meanwhile, and keeps every row and link', async () => {
    const dentist = await row('dentist');
    const card = await task('Bring the insurance card');
    const l = await tie(card.id, dentist.id, { relation: 'prep', offset: { kind: 'local', days: -1, time: null }, moves: ['deadline'], onMove: 'auto', onCancel: 'ask' });
    expect(await fresh(card.id)).toMatchObject({ deadlineDate: '2027-03-10' });
    const total = await count('events');
    fake.expireSyncTokens(ME);
    fake.purge(ME, 'haircut'); // deleted long enough ago that Google no longer lists it
    fake.calls = [];
    expect((await sync()).status).toBe('ok');
    expect(fake.calls.filter((c) => c === 'GET /calendar/v3/calendars/me%40example.com/events').length).toBeGreaterThanOrEqual(2); // refused, then listed in full
    expect(await row('haircut')).toMatchObject({ status: 'cancelled' });
    expect((await row('dentist')).id).toBe(dentist.id);
    expect(await count('events')).toBe(total);
    expect((await loadLinks(t.db, userId, 'l.id = $2', [l.id]))[0]).toMatchObject({ eventId: dentist.id, deletedAt: null });
    expect(await fresh(card.id)).toMatchObject({ deadlineDate: '2027-03-10' });
  });
});

// ── appointments changed in Google ──

describe('appointments changed in Google, and the tasks tied to them', () => {
  it('a delivery rescheduled: tasks set to follow move, the one set to ask waits for you, and a date you set yourself stays', async () => {
    const wardrobe = await row('wardrobe'); // Thursday 18 March, 10:00–14:00 in New York
    const hallway = await task('Clear the hallway');
    const measure = await task('Measure the doorway');
    const check = await task('Check the wardrobe for damage');
    const helper = await task('Ask Alex to help carry it');
    await tie(hallway.id, wardrobe.id, { relation: 'prep', offset: { kind: 'local', days: -1, time: '18:00' }, moves: ['scheduled'], onMove: 'auto' });
    const lm = await tie(measure.id, wardrobe.id, { relation: 'prep', offset: { kind: 'local', days: -2, time: null }, moves: ['deadline'], onMove: 'ask' });
    await tie(check.id, wardrobe.id, { relation: 'followup', offset: { kind: 'elapsed', minutes: 60 }, moves: ['scheduled'], onMove: 'auto' });
    await tie(helper.id, wardrobe.id, { relation: 'prep', offset: { kind: 'local', days: -3, time: null }, moves: ['deadline'], onMove: 'auto' });
    expect(await fresh(hallway.id)).toMatchObject({ scheduledDate: '2027-03-17', scheduledTime: '18:00' });
    expect(await fresh(check.id)).toMatchObject({ scheduledDate: '2027-03-18', scheduledTime: '15:00' });
    expect((await loadEvents(t.db, userId, 'id = $2', [wardrobe.id]))[0]!.isAppointment).toBe(true);
    // you pick Alex's deadline yourself
    await run({ type: 'task.update', ref: helper.id, changes: { deadlineDate: '2027-03-12' }, base: {} });

    fake.change(ME, 'wardrobe', { start: at('2027-03-19T14:00:00Z'), end: at('2027-03-19T18:00:00Z') });
    expect((await sync()).status).toBe('ok');
    expect(await fresh(hallway.id)).toMatchObject({ scheduledDate: '2027-03-18', scheduledTime: '18:00' });
    expect(await fresh(check.id)).toMatchObject({ scheduledDate: '2027-03-19', scheduledTime: '15:00' });
    expect(await fresh(measure.id)).toMatchObject({ deadlineDate: '2027-03-16' });
    expect(await fresh(helper.id)).toMatchObject({ deadlineDate: '2027-03-12' });
    const tasks = await loadTasks(t.db, userId, 'TRUE');
    const events = await loadEvents(t.db, userId);
    const qs = linkQuestions(await loadLinks(t.db, userId), (id) => tasks.find((x) => x.id === id), (id) => events.find((e) => e.id === id), NY);
    expect(qs.map((q) => [q.link.id, q.why, q.changes?.deadlineDate])).toEqual([[lm.id, 'moved', '2027-03-17']]);
    // what moved them is in your history, as the calendar's doing
    expect(await count(`activity_log WHERE entity = 'task' AND entity_id = $1 AND actor = 'sync'`, [String(hallway.id)])).toBe(1);
    // and you're told once, through your notifications: what moved with it, and what's yours to decide
    const told = await t.db.query<{ title: string; body: string; category: string; link: string }>(`SELECT title, body, category, link FROM notifications WHERE dedupe_key LIKE 'apptchange:%'`);
    expect(told).toEqual([{ title: 'Wardrobe delivery moved to Fri, Mar 19, 10 AM', category: 'reminder', link: '/calendar?view=day&date=2027-03-19',
      body: expect.stringMatching(/^Moved with it: (Clear the hallway, Check the wardrobe for damage|Check the wardrobe for damage, Clear the hallway)\. Yours to decide: Measure the doorway\.$/) }]);
    await sync();
    expect(await count(`notifications WHERE dedupe_key LIKE 'apptchange:%'`)).toBe(1);
  });

  it('an appointment cancelled in Google: you’re asked about the tasks set to ask, a finished prep task is left alone, and one set to cancel is cancelled', async () => {
    const dentist = await row('dentist');
    const referral = await task('Print the referral letter');
    const leave = await task('Leave for the dentist');
    await tie(referral.id, dentist.id, { relation: 'prep', offset: { kind: 'local', days: -2, time: null }, moves: ['deadline'], onCancel: 'cancel' });
    await tie(leave.id, dentist.id, { relation: 'prep', offset: { kind: 'elapsed', minutes: -30 }, moves: ['scheduled'], onCancel: 'cancel' });
    await run({ type: 'task.update', ref: referral.id, changes: { status: 'done' }, base: {} });

    fake.remove(ME, 'dentist');
    expect((await sync()).status).toBe('ok');
    expect(await fresh(referral.id)).toMatchObject({ status: 'done' });
    expect(await fresh(leave.id)).toMatchObject({ status: 'canceled' });
    const tasks = await loadTasks(t.db, userId, 'TRUE');
    const events = await loadEvents(t.db, userId);
    const qs = linkQuestions(await loadLinks(t.db, userId), (id) => tasks.find((x) => x.id === id), (id) => events.find((e) => e.id === id), NY);
    expect(qs.filter((q) => q.why === 'cancelled').map((q) => tasks.find((x) => x.id === q.link.taskId)!.title)).toEqual(['Bring the insurance card']);
  });

  it('one repeat of a weekly call moved in Google: only the task tied to that repeat follows', async () => {
    fake.add(ME, { id: 'weeklycall', summary: 'Weekly call with Sam', start: at('2027-03-02T20:00:00Z'), end: at('2027-03-02T20:30:00Z'), recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'] });
    await sync();
    const notes = await task('Prepare notes for the call');
    const agenda = await task('Send the agenda');
    await tie(notes.id, (await row('weeklycall_20270323T190000Z')).id, { relation: 'prep', offset: { kind: 'elapsed', minutes: -60 }, moves: ['scheduled'], onMove: 'auto' });
    await tie(agenda.id, (await row('weeklycall_20270330T190000Z')).id, { relation: 'prep', offset: { kind: 'elapsed', minutes: -120 }, moves: ['scheduled'], onMove: 'auto' });
    expect(await fresh(notes.id)).toMatchObject({ scheduledDate: '2027-03-23', scheduledTime: '14:00' });

    fake.exception(ME, 'weeklycall', '2027-03-23T19:00:00.000Z', { start: at('2027-03-23T20:00:00Z'), end: at('2027-03-23T20:30:00Z') });
    await sync();
    expect(await fresh(notes.id)).toMatchObject({ scheduledDate: '2027-03-23', scheduledTime: '15:00' });
    expect(await fresh(agenda.id)).toMatchObject({ scheduledDate: '2027-03-30', scheduledTime: '13:00' });
  });

  it('an event moved to another calendar keeps its tasks: the link goes with it, nothing moves, nothing is asked', async () => {
    fake.add(ME, { id: 'physio', summary: 'Physio', start: at('2027-03-25T13:00:00Z'), end: at('2027-03-25T14:00:00Z') });
    const work = (await t.db.one<{ id: number }>(`SELECT id FROM calendars WHERE external_id = $1`, [WORK]))!.id;
    await run({ type: 'calendar.update', ref: work, changes: { selected: true } });
    await sync();
    expect((await rows('standup')).length).toBe(1); // the Work calendar is read now that you chose it
    const stretches = await task('Do the stretches');
    const l = await tie(stretches.id, (await row('physio')).id, { relation: 'prep', offset: { kind: 'local', days: -1, time: null }, moves: ['deadline'], onMove: 'ask' });

    fake.move(ME, WORK, 'physio');
    await sync();
    const both = await rows('physio');
    const live = both.find((e) => e.status === 'confirmed')!;
    expect(both.length).toBe(2);
    expect(live.calendarId).toBe(work);
    expect((await loadLinks(t.db, userId, 'l.id = $2', [l.id]))[0]).toMatchObject({ eventId: live.id, appliedStart: '2027-03-25T13:00:00.000Z' });
    expect(await fresh(stretches.id)).toMatchObject({ deadlineDate: '2027-03-24' });
    const tasks = await loadTasks(t.db, userId, 'TRUE');
    const events = await loadEvents(t.db, userId);
    expect(linkQuestions(await loadLinks(t.db, userId), (id) => tasks.find((x) => x.id === id), (id) => events.find((e) => e.id === id), NY)
      .filter((q) => q.link.id === l.id)).toEqual([]);
  });
});

// ── time blocks ──

describe('time blocks in the Ash Tasks calendar', () => {
  let report: Awaited<ReturnType<typeof task>>;
  let b1: Awaited<ReturnType<typeof block>>;

  it('a block is written there once, carrying its private marker, and its own copy coming back changes nothing', async () => {
    report = await task('Write the quarterly report', { estimateMin: 240 });
    b1 = await block(report.id, '2027-03-02T14:00:00Z', '2027-03-02T16:00:00Z');
    expect((await blockRow(b1.id)).remote_state).toBe('pending');
    await sync();
    const r = await blockRow(b1.id);
    expect(r.remote_state).toBe('synced');
    const live = liveInApp();
    expect(live.length).toBe(1);
    expect(live[0]).toMatchObject({ id: r.remote_id, summary: 'Write the quarterly report', extendedProperties: { private: { ashBlock: r.client_key, ashTask: String(report.id) } } });
    expect(live[0]!.description).toContain('https://ash.example.com/?task=');
    const history = await count('activity_log');
    await sync();
    expect(await count('activity_log')).toBe(history);
    expect(liveInApp().length).toBe(1);
    // a block is your time, not an event: it isn't listed among events
    expect(await count('events WHERE calendar_id = (SELECT id FROM calendars WHERE is_write_target)')).toBe(0);
  });

  it('a second block for the same task; moved and removed here, they follow in Google; the task is never copied or deleted', async () => {
    const b2 = await block(report.id, '2027-03-03T14:00:00Z', '2027-03-03T15:00:00Z');
    await sync();
    expect(liveInApp().length).toBe(2);
    await run({ type: 'block.update', ref: b1.id, changes: { startAt: '2027-03-02T15:00:00Z', endAt: '2027-03-02T17:00:00Z' }, base: {} });
    await run({ type: 'block.delete', ref: b2.id });
    await sync();
    const live = liveInApp();
    expect(live.length).toBe(1);
    expect(live[0]!.start!.dateTime).toBe('2027-03-02T15:00:00.000Z');
    expect((await blockRow(b1.id)).remote_state).toBe('synced');
    expect(await count(`tasks WHERE title = 'Write the quarterly report'`)).toBe(1);
    expect(await fresh(report.id)).toMatchObject({ deletedAt: null, status: 'inbox' });
  });

  it('moved in Google: moved here, and your history says so; deleted in Google: the block goes, the task stays', async () => {
    const remote = (await blockRow(b1.id)).remote_id!;
    fake.change(appCal(), remote, { start: { dateTime: '2027-03-02T18:00:00Z' }, end: { dateTime: '2027-03-02T20:00:00Z' } });
    await sync();
    expect(await blockRow(b1.id)).toMatchObject({ remote_state: 'synced' });
    expect(iso((await blockRow(b1.id)).start_at)).toBe('2027-03-02T18:00:00.000Z');
    expect(await count(`activity_log WHERE entity = 'block' AND entity_id = $1 AND actor = 'sync'`, [String(b1.id)])).toBe(1);

    fake.remove(appCal(), remote);
    await sync();
    expect((await blockRow(b1.id)).deleted_at).not.toBeNull();
    expect(await fresh(report.id)).toMatchObject({ deletedAt: null });
  });

  it('changed in both places at once: kept as a conflict for you to settle, either way', async () => {
    const b = await block(report.id, '2027-03-04T14:00:00Z', '2027-03-04T15:00:00Z');
    await sync();
    const remote = (await blockRow(b.id)).remote_id!;
    // Google's change is seen first (while listing)
    fake.change(appCal(), remote, { start: { dateTime: '2027-03-04T16:00:00Z' }, end: { dateTime: '2027-03-04T17:00:00Z' } });
    await run({ type: 'block.update', ref: b.id, changes: { startAt: '2027-03-04T13:00:00Z', endAt: '2027-03-04T14:00:00Z' }, base: {} });
    await sync();
    expect(await blockRow(b.id)).toMatchObject({ remote_state: 'conflict' });
    expect(iso((await blockRow(b.id)).remote_start)).toBe('2027-03-04T16:00:00.000Z');
    expect(iso((await blockRow(b.id)).start_at)).toBe('2027-03-04T13:00:00.000Z');
    await run({ type: 'block.resolve', ref: b.id, keep: 'google' });
    expect(await blockRow(b.id)).toMatchObject({ remote_state: 'synced' });
    expect(iso((await blockRow(b.id)).start_at)).toBe('2027-03-04T16:00:00.000Z');

    // Google's change lands between listing and writing: the write is refused (If-Match), so it's a conflict too
    await run({ type: 'block.update', ref: b.id, changes: { startAt: '2027-03-04T19:00:00Z', endAt: '2027-03-04T20:00:00Z' }, base: {} });
    fake.change(appCal(), remote, { start: { dateTime: '2027-03-04T21:00:00Z' }, end: { dateTime: '2027-03-04T22:00:00Z' } });
    const client = new GoogleClient(t.db, t.config.google!, deps.seal, (await loadAccount(t.db, deps.seal, accountId))!, fake.fetch, clock.now);
    await pushBlocks(deps, client, userId, ME);
    expect(await blockRow(b.id)).toMatchObject({ remote_state: 'conflict' });
    expect(fake.eventsIn(appCal()).find((e) => e.id === remote)!.start!.dateTime).toBe('2027-03-04T21:00:00Z');
    await run({ type: 'block.resolve', ref: b.id, keep: 'mine' });
    await sync();
    expect(await blockRow(b.id)).toMatchObject({ remote_state: 'synced' });
    expect(fake.eventsIn(appCal()).find((e) => e.id === remote)!.start!.dateTime).toBe('2027-03-04T19:00:00.000Z');
  });

  it('a failed write is retried with backoff; a write whose answer was lost is never made twice; after eight tries it’s shown as failed', async () => {
    const insert = /^POST \/calendar\/v3\/calendars\/[^/]+\/events$/;
    const lisbon = await task('Plan the trip to Lisbon');
    fake.fail(insert, 503);
    const b = await block(lisbon.id, '2027-03-05T14:00:00Z', '2027-03-05T15:00:00Z');
    expect((await sync()).status).toBe('ok'); // the rest of the sync carries on
    const r = await blockRow(b.id);
    expect(r).toMatchObject({ remote_state: 'pending', attempts: 1 });
    expect(r.remote_error).toMatch(/^Couldn’t write it to Google Calendar/);
    expect(Date.parse(r.next_attempt_at!) - clock.t).toBe(60_000);
    fake.calls = [];
    await sync();
    expect(fake.calls.filter((c) => insert.test(c))).toEqual([]); // not yet
    clock.advance(61_000);
    await sync();
    expect(await blockRow(b.id)).toMatchObject({ remote_state: 'synced', attempts: 0, remote_error: null });

    // Google made it, but its answer never came back: the retry finds it by its marker
    fake.fail(insert, 503, 1, { after: 'apply' });
    const b3 = await block(lisbon.id, '2027-03-06T14:00:00Z', '2027-03-06T15:00:00Z');
    await sync();
    const key = (await blockRow(b3.id)).client_key;
    expect((await blockRow(b3.id)).remote_state).toBe('pending');
    clock.advance(61_000);
    await sync();
    expect(await blockRow(b3.id)).toMatchObject({ remote_state: 'synced' });
    expect(liveInApp().filter((e) => e.extendedProperties?.private?.ashBlock === key).length).toBe(1);

    fake.fail(insert, 500, 8);
    const b4 = await block(lisbon.id, '2027-03-07T14:00:00Z', '2027-03-07T15:00:00Z');
    for (let i = 0; i < 8; i++) { await sync(); clock.advance(3601_000); }
    expect(await blockRow(b4.id)).toMatchObject({ remote_state: 'failed', attempts: 8 });
    expect((await loadBlocks(t.db, userId, 'id = $2', [b4.id]))[0]!.remoteError).toMatch(/Couldn’t write it/);
  });

  it('nothing but the Ash Tasks calendar has been written to', () => {
    expect([...written]).toEqual([appCal()]);
  });
});

// ── failures ──

describe('when Google struggles', () => {
  it('a rate limit backs off as long as Google asks, then carries on', async () => {
    fake.fail(/^GET \/calendar\/v3\/users\/me\/calendarList$/, 429, 1, { retryAfter: 300 });
    expect(await sync()).toMatchObject({ status: 'rate_limited' });
    const a = (await t.db.one<{ failures: number; next_attempt_at: string; status: string; last_error: string }>(`SELECT * FROM calendar_accounts WHERE id = $1`, [accountId]))!;
    expect(a).toMatchObject({ failures: 1, status: 'connected' });
    expect(Date.parse(a.next_attempt_at) - clock.t).toBe(300_000);
    fake.calls = [];
    expect(await sync({})).toMatchObject({ status: 'waiting' });
    expect(fake.calls).toEqual([]);
    clock.advance(301_000);
    expect(await sync({})).toMatchObject({ status: 'ok' });
    expect(await t.db.one(`SELECT failures, next_attempt_at, last_error FROM calendar_accounts WHERE id = $1`, [accountId])).toEqual({ failures: 0, next_attempt_at: null, last_error: null });
  });

  it('a 403 “rate limit exceeded” is a rate limit too; an outage waits longer each time', async () => {
    fake.fail(/^GET \/calendar\/v3\/users\/me\/calendarList$/, 403);
    expect(await sync()).toMatchObject({ status: 'rate_limited' });
    fake.fail(/^GET \/calendar\/v3\/users\/me\/calendarList$/, 503, 2);
    expect(await sync()).toMatchObject({ status: 'unavailable' });
    const next = async () => Date.parse((await t.db.one<{ next_attempt_at: string }>(`SELECT next_attempt_at FROM calendar_accounts WHERE id = $1`, [accountId]))!.next_attempt_at) - clock.t;
    expect(await next()).toBe(120_000); // the second failure in a row
    expect(await sync()).toMatchObject({ status: 'unavailable' });
    expect(await next()).toBe(240_000);
    expect(await sync()).toMatchObject({ status: 'ok' });
    // what you see meanwhile
    expect((await call(t.app, { url: '/api/sync', cookie })).json.google).toMatchObject({ status: 'connected' });
  });

  it('an expired access token is renewed quietly and saved sealed', async () => {
    const before = deps.seal.unseal((await t.db.one<{ s: string }>(`SELECT access_token_sealed AS s FROM calendar_accounts WHERE id = $1`, [accountId]))!.s);
    fake.expireAccess();
    fake.calls = [];
    expect(await sync()).toMatchObject({ status: 'ok' });
    expect(fake.calls).toContain('POST /token');
    const after = deps.seal.unseal((await t.db.one<{ s: string }>(`SELECT access_token_sealed AS s FROM calendar_accounts WHERE id = $1`, [accountId]))!.s);
    expect(after).not.toBe(before);
  });

  it('access revoked at Google: you’re asked to reconnect, once, and nothing more is tried until you do', async () => {
    fake.revokeAll();
    expect(await sync()).toMatchObject({ status: 'needs_reauth' });
    expect(await syncAll(deps)).toMatchObject({ accounts: 0 });
    expect(await sync({})).toMatchObject({ status: 'skipped' });
    const notes = await t.db.query<{ title: string; link: string; category: string }>(`SELECT title, link, category FROM notifications WHERE user_id = $1 AND dedupe_key LIKE 'system:google-reauth:%'`, [userId]);
    expect(notes).toEqual([{ title: 'Reconnect Google Calendar', link: '/settings/calendar', category: 'system' }]);
    expect((await call(t.app, { url: '/api/sync', cookie })).json.google).toMatchObject({ status: 'needs_reauth' });
  });

  it('connecting again picks up where it left off: the same account, calendars, events and blocks, nothing twice', async () => {
    const before = { events: await count('events'), calendars: await count('calendars'), blocks: await count('time_blocks WHERE deleted_at IS NULL'), inGoogle: liveInApp().length };
    const target = (await t.db.one<{ id: number }>(`SELECT id FROM calendars WHERE is_write_target`))!.id;
    fake.add(ME, { id: 'optician', summary: 'Optician', start: at('2027-03-26T15:00:00Z'), end: at('2027-03-26T15:30:00Z') });
    expect((await connect(cookie, ME)).result).toBe('connected');
    expect(await count('calendar_accounts')).toBe(1);
    expect((await t.db.one<{ status: string }>(`SELECT status FROM calendar_accounts WHERE id = $1`, [accountId]))!.status).toBe('connected');
    expect(await sync()).toMatchObject({ status: 'ok' });
    expect(await count('calendars')).toBe(before.calendars);
    expect((await t.db.one<{ id: number }>(`SELECT id FROM calendars WHERE is_write_target`))!.id).toBe(target);
    expect(await count('events')).toBe(before.events + 1);
    expect(await count('time_blocks WHERE deleted_at IS NULL')).toBe(before.blocks);
    expect(liveInApp().length).toBe(before.inGoogle);
  });
});

// ── push ──

describe('push notifications from Google', () => {
  const hook = (headers: Record<string, string>) => call(t.app, { method: 'POST', url: '/hooks/google/calendar', csrf: false, headers: { 'x-goog-resource-state': 'exists', ...headers } });
  const dirty = async () => (await t.db.one<{ dirty_at: string | null }>(`SELECT dirty_at FROM calendars WHERE user_id = $1 AND external_id = $2`, [userId, ME]))!.dirty_at;

  it('each chosen calendar is watched at your address; a push with the channel’s own token marks it for the next run, anything else is ignored', async () => {
    const cal = (await t.db.one<{ watch_channel_id: string; watch_resource_id: string }>(`SELECT watch_channel_id, watch_resource_id FROM calendars WHERE user_id = $1 AND external_id = $2`, [userId, ME]))!;
    const ch = fake.channels.get(cal.watch_channel_id)!;
    expect(ch).toMatchObject({ calendarId: ME, address: 'https://ash.example.com/hooks/google/calendar' });
    await t.db.query(`UPDATE calendars SET dirty_at = NULL`);

    expect((await hook({ 'x-goog-channel-id': cal.watch_channel_id, 'x-goog-channel-token': 'guess', 'x-goog-resource-id': ch.resourceId })).status).toBe(200);
    expect(await dirty()).toBeNull();
    expect((await hook({ 'x-goog-channel-id': randomUUID(), 'x-goog-channel-token': ch.token })).status).toBe(200);
    expect(await dirty()).toBeNull();
    expect((await hook({ 'x-goog-channel-id': cal.watch_channel_id, 'x-goog-channel-token': ch.token, 'x-goog-resource-id': 'someone-else' })).status).toBe(200);
    expect(await dirty()).toBeNull();
    expect((await hook({ 'x-goog-channel-id': cal.watch_channel_id, 'x-goog-channel-token': ch.token, 'x-goog-resource-id': ch.resourceId })).status).toBe(200);
    expect(await dirty()).not.toBeNull();
    // and that calendar is read on the next run, without waiting the ten minutes
    fake.add(ME, { id: 'plumber', summary: 'Plumber', start: at('2027-03-27T14:00:00Z'), end: at('2027-03-27T16:00:00Z') });
    clock.advance(60_000);
    await sync({});
    expect((await rows('plumber')).length).toBe(1);
  });
});

// ── the job ──

describe('the job', () => {
  it('runs once a minute under its lock; a second run in the same minute does nothing', async () => {
    clock.advance(60_000);
    const ctx = { db: t.db, config: t.config, now: clock.now, fetch: fake.fetch };
    expect(await runJob(ctx, googleJob)).toBe('ran');
    expect(await runJob(ctx, googleJob)).toBe('already_ran');
  });
});

// ── a restore ──

describe('restoring a backup', () => {
  it('duplicates nothing, here or in Google; a block made since is found again in Google, not made twice', async () => {
    const reading = await task('Read the lease renewal');
    const snap = await createSnapshot(t.db, t.config, 'manual', { force: true, now: clock.now() });
    const later = await block(reading.id, '2027-03-08T14:00:00Z', '2027-03-08T15:00:00Z');
    await sync();
    const laterKey = (await blockRow(later.id)).client_key;
    const eventIds = (await t.db.query<{ id: number }>(`SELECT id FROM events`)).map((r) => Number(r.id));
    const before = { blocks: await count('time_blocks WHERE deleted_at IS NULL'), inGoogle: liveInApp().length, links: await count('task_event_links WHERE deleted_at IS NULL') };

    const file = (await t.db.one<{ data: Buffer }>(`SELECT data FROM backups WHERE id = $1`, [snap.id]))!.data;
    await restoreBackup(t.db, t.config, Buffer.from(file), userId);
    expect(await count('time_blocks WHERE client_key = $1', [laterKey])).toBe(0);
    expect(await count('calendars WHERE sync_token IS NOT NULL')).toBe(0);

    expect(await sync()).toMatchObject({ status: 'ok' });
    // every event kept its row (so links still point at it); the only new rows are repeats that came into the 400-day window as time passed
    const after = await t.db.query<{ id: number; start_at: string | null }>(`SELECT id, start_at FROM events`);
    expect(eventIds.every((id) => after.some((a) => Number(a.id) === id))).toBe(true);
    for (const a of after.filter((x) => !eventIds.includes(Number(x.id)))) expect(Date.parse(a.start_at!)).toBeGreaterThan(clock.t + 399 * 24 * H);
    expect(await count('time_blocks WHERE deleted_at IS NULL')).toBe(before.blocks);
    expect(await t.db.one(`SELECT remote_state FROM time_blocks WHERE client_key = $1`, [laterKey])).toEqual({ remote_state: 'synced' });
    expect(liveInApp().length).toBe(before.inGoogle);
    expect(await count('task_event_links WHERE deleted_at IS NULL')).toBe(before.links);
    expect(await sync()).toMatchObject({ status: 'ok', changed: 0 });
  });
});

// ── another account ──

describe('another account', () => {
  const SAM = 'sam@example.com';
  let samCookie: string;
  let samId: number;

  it('their Google account, calendars and events never reach you; your sign-in to Google can’t be finished as them; their push can’t mark your calendar', async () => {
    samId = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id`, [SAM, await hashPassword('another long passphrase, for Sam')]))!.id;
    const login = await call(t.app, { url: '/api/auth/login', body: { email: SAM, password: 'another long passphrase, for Sam' } });
    const start = await call(t.app, { url: '/api/auth/enrol/start', body: {}, cookie: login.cookie });
    const enrolled = await call(t.app, { url: '/api/auth/enrol/confirm', body: { code: codeAt(String(start.json.secret), clock.t) }, cookie: login.cookie });
    expect(enrolled.status).toBe(200);
    samCookie = enrolled.cookie!;
    fake.account(SAM);
    fake.add(SAM, { id: 'samprivate', summary: 'Sam’s private appointment', start: at('2027-03-09T15:00:00Z'), end: at('2027-03-09T16:00:00Z') });

    // you start connecting, but the answer comes back to Sam's session: refused
    const mine = await call(t.app, { url: '/api/google/connect', body: {}, cookie });
    const back = new URL(fake.authorize(String(mine.json.url), { email: ME }));
    const crossed = await call(t.app, { url: back.pathname + back.search, cookie: samCookie });
    expect(String(crossed.headers.location)).toContain('google=expired');

    expect((await connect(samCookie, SAM)).result).toBe('connected');
    const samAccount = (await t.db.one<{ id: number }>(`SELECT id FROM calendar_accounts WHERE user_id = $1`, [samId]))!.id;
    expect(await syncAccount(deps, Number(samAccount), { force: true })).toMatchObject({ status: 'ok' });
    expect((await rows('samprivate', samId)).length).toBe(1);
    expect(await rows('samprivate')).toEqual([]);
    const s = await call(t.app, { url: '/api/sync', cookie });
    expect(JSON.stringify(s.json)).not.toContain('Sam’s private appointment');
    expect(JSON.stringify(s.json)).not.toContain(SAM);
    expect(s.json.google).toMatchObject({ accountEmail: ME });

    const theirs = (await t.db.one<{ watch_channel_id: string }>(`SELECT watch_channel_id FROM calendars WHERE user_id = $1 AND external_id = $2`, [samId, SAM]))!.watch_channel_id;
    const mineCh = (await t.db.one<{ watch_channel_id: string }>(`SELECT watch_channel_id FROM calendars WHERE user_id = $1 AND external_id = $2`, [userId, ME]))!.watch_channel_id;
    await t.db.query(`UPDATE calendars SET dirty_at = NULL`);
    await call(t.app, { method: 'POST', url: '/hooks/google/calendar', csrf: false, headers: { 'x-goog-channel-id': mineCh, 'x-goog-channel-token': fake.channels.get(theirs)!.token } });
    expect(await count('calendars WHERE dirty_at IS NOT NULL')).toBe(0);
    // and Sam's blocks would go to Sam's own Ash Tasks calendar, never yours
    expect(appCal(SAM)).not.toBe(appCal(ME));
  });

  it('disconnecting: access revoked at Google, the tokens deleted, its calendars hidden, the events your tasks are tied to kept', async () => {
    const links = await count('task_event_links WHERE deleted_at IS NULL');
    fake.calls = [];
    const r = await call(t.app, { url: '/api/google/disconnect', body: {}, cookie });
    expect(r.status).toBe(200);
    expect(r.json.google).toBeNull();
    expect(fake.calls).toContain('POST /revoke');
    expect(await t.db.one(`SELECT status, refresh_token_sealed, access_token_sealed FROM calendar_accounts WHERE id = $1`, [accountId]))
      .toEqual({ status: 'disconnected', refresh_token_sealed: null, access_token_sealed: null });
    expect(await count('calendars WHERE user_id = $1 AND source = \'google\' AND deleted_at IS NULL', [userId])).toBe(0);
    expect(await count('task_event_links WHERE deleted_at IS NULL')).toBe(links);
    expect(await count('time_blocks WHERE user_id = $1 AND remote_state <> \'none\'', [userId])).toBe(0);
    // Sam is still connected, and only Sam's account is synced now
    expect(await syncAll(deps)).toMatchObject({ accounts: 1 });
    expect((await call(t.app, { url: '/api/sync', cookie })).json.google).toBeNull();
    expect((await call(t.app, { url: '/api/sync', cookie: samCookie })).json.google).toMatchObject({ accountEmail: SAM, status: 'connected' });
  });
});
