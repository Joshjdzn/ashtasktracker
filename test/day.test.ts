// A whole day, as it would run: the real background jobs (routines and
// notifications) every five minutes from 6 AM to the next morning in New York,
// against mock push services and Discord, while you work through the day:
// vitamins (escalated when ignored), your Messages twice, a follow-up snoozed,
// two reminders at once, a busy push service, an old laptop that unsubscribed,
// done from a notification, a timer, a server outage, the evening review, and
// something due in quiet hours. Then: exactly which messages reached your
// phone and Discord, when, and that nothing was sent twice or in quiet hours.

import { randomUUID } from 'node:crypto';
import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpSchema } from '../shared/ops';
import { DEFAULT_NOTIFY } from '../shared/notify';
import { spec } from '../shared/recurrence/rule';
import { civilOf } from '../shared/time/zone';
import { runOps } from '../server/ops/run';
import type { FetchFn } from '../server/notify/webpush';
import { discordSealer, saveDiscord, saveNotifySettings } from '../server/notify/settings';
import { setNotifyFetch } from '../server/routes/notify';
import { notifyJob, routinesJob } from '../server/jobs/index';
import { runJob } from '../server/jobs/runner';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

// the browser's side of a push subscription (RFC 8291's test keys), to read what was sent
const UA = { priv: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', pub: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
function readPush(body: Buffer): { title: string; body: string } {
  const salt = body.subarray(0, 16), idlen = body[20]!, asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(UA.priv, 'base64url'));
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(UA.pub, 'base64url'), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(asPublic), Buffer.from(UA.auth, 'base64url'), info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const out = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(out.subarray(0, out.lastIndexOf(2)).toString()) as { title: string; body: string };
}

const ZONE = 'America/New_York';
const clock = new Clock(Date.parse('2026-12-08T01:00:00Z')); // Monday 8 PM: setting up for Tuesday
const local = () => civilOf(clock.now(), ZONE);
/** Move to a wall time in New York (Tuesday unless a date is given). */
const at = (time: string, date = '2026-12-08') => {
  const [h, m] = time.split(':').map(Number) as [number, number];
  // New York is UTC−5 in December
  clock.t = Date.parse(`${date}T00:00:00Z`) + ((h + 5) * 60 + m) * 60_000;
};

interface Got { channel: 'phone' | 'laptop' | 'discord'; when: string; title: string; body: string }
const got: Got[] = [];
const statusNext = { phone: [] as number[], laptop: [] as number[], discord: [] as number[] };
const fetchMock: FetchFn = async (url, init) => {
  const channel = url.includes('discord') ? 'discord' : url.includes('/phone') ? 'phone' : 'laptop';
  const status = statusNext[channel].shift() ?? (channel === 'discord' ? 200 : channel === 'laptop' ? 410 : 201);
  const { date, time } = local();
  if (status < 300) {
    const msg = channel === 'discord'
      ? (() => { const e = (JSON.parse(init.body as string) as { embeds: { title: string; description?: string }[] }).embeds[0]!; return { title: e.title, body: e.description ?? '' }; })()
      : readPush(init.body as Buffer);
    got.push({ channel, when: `${date.slice(8)} ${time}`, title: msg.title, body: msg.body });
  }
  return { status, headers: { get: (n: string) => (n.toLowerCase() === 'retry-after' && status === 503 ? '60' : null) }, text: async () => '' };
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
/** The two jobs, as the server runs them each minute (and a second time, as a second process would: it does nothing). */
async function tick() {
  const ctx = { db: t.db, config: t.config, now: clock.now };
  for (const job of [routinesJob, notifyJob]) {
    expect(await runJob(ctx, job)).toBe('ran');
    expect(await runJob(ctx, job)).toBe('already_ran');
  }
}
/** Let the day run until a wall time, the jobs every five minutes (skipping an outage). */
async function until(time: string, date = '2026-12-08', down?: [string, string]) {
  const end = (() => { const save = clock.t; at(time, date); const e = clock.t; clock.t = save; return e; })();
  while (clock.t + 5 * 60_000 <= end) {
    clock.t += 5 * 60_000;
    const now = local().time;
    if (down && now >= down[0] && now < down[1]) continue;
    await tick();
  }
}
const notif = (title: string, category?: string) => t.db.one<{ id: number }>(
  `SELECT id FROM notifications WHERE user_id = $1 AND title = $2 ${category ? 'AND category = $3' : ''} ORDER BY id DESC LIMIT 1`,
  category ? [userId, title, category] : [userId, title]);

beforeAll(async () => {
  t = await testApp({ clock });
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  await t.db.query(`UPDATE users SET current_tz = $2, home_tz = $2 WHERE id = $1`, [userId, ZONE]);
  setNotifyFetch(fetchMock);
  ({ cookie } = await signInFully(t));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe('a whole day', () => {
  it('sends what you need, when you need it, once; nothing in quiet hours; nothing you’ve already done', async () => {
    // ── Monday evening: set up ──────────────────────────────────────────────
    await saveNotifySettings(t.db, userId, DEFAULT_NOTIFY); // agenda 7:30, review 21:00, quiet 22:30–07:00, escalation by Discord
    await saveDiscord(t.db, userId, { sealed: discordSealer(t.config).seal('https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123456789'), status: 'ok', lastError: null, lastSuccessAt: null, label: 'phone' });
    for (const endpoint of ['https://fcm.googleapis.com/fcm/send/phone', 'https://updates.push.services.mozilla.com/wpush/v2/laptop']) {
      await t.db.query(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)`, [userId, endpoint, UA.pub, UA.auth]);
    }
    const [g] = await run({ type: 'group.create', key: randomUUID(), fields: { name: 'Messages' } });
    const twice = spec({ startDate: '2026-12-08', freq: 'daily', times: [{ at: '10:00', label: 'Morning', after: 180 }, { at: '22:00', label: 'Evening', after: 60 }] });
    for (const name of ['Texts', 'WhatsApp', 'iMessage']) {
      const [r] = await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), fields: { title: name, groupId: g!.groups![0]!.id, preset: 'communication' }, rule: twice });
      ids[name] = Number(r!.routines![0]!.id);
    }
    const [email] = await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), fields: { title: 'Email', preset: 'communication' }, rule: spec({ startDate: '2026-12-08', freq: 'daily' }) });
    ids.Email = Number(email!.routines![0]!.id);
    const [vit] = await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), fields: { title: 'Vitamins', necessity: 'must', notify: { mode: 'default', reminders: [], escalate: true } },
      rule: spec({ startDate: '2026-12-08', freq: 'daily', times: [{ at: '08:00', after: 120 }] }) });
    ids.Vitamins = Number(vit!.routines![0]!.id);
    const [ken] = await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Ken' } });
    const [priya] = await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Priya' } });
    const task = async (title: string, fields: Record<string, unknown>) => { const [r] = await run({ type: 'task.create', key: randomUUID(), fields: { title, ...fields } }); ids[title] = Number(r!.tasks![0]!.id); };
    await task('Call the dentist', { scheduledDate: '2026-12-08', scheduledTime: '09:30' });
    await task('Pick up the parcel', { scheduledDate: '2026-12-08', scheduledTime: '09:30' });
    await task('Submit the expense report', { scheduledDate: '2026-12-08', deadlineDate: '2026-12-08', deadlineTime: '17:00', estimateMin: 45 });
    await task('The slides for Thursday', { followUpDate: '2026-12-08', people: [{ personId: ken!.people![0]!.id, role: 'waiting_on' }] });
    await task('Send Priya the lease', { scheduledDate: '2026-12-08', deadlineDate: '2026-12-08', people: [{ personId: priya!.people![0]!.id, role: 'promised_to' }] });
    await task('Water the plants', { scheduledDate: '2026-12-08', scheduledTime: '14:00' });
    await task('Put the bins out', { scheduledDate: '2026-12-08', scheduledTime: '23:00' });

    // ── Tuesday ─────────────────────────────────────────────────────────────
    at('06:00');
    await until('08:40');                       // agenda 7:30; vitamins 8:00, ignored, so escalated at 8:30
    await run({ type: 'occurrence.act', occurrence: { routineRef: ids.Vitamins!, key: '2026-12-08T08:00' }, action: 'done' });
    await until('09:05');                       // Ken's follow-up at 9:00: snoozed for an hour
    expect((await call(t.app, { url: `/api/notifications/${(await notif('The slides for Thursday', 'follow_up'))!.id}/act`, body: { action: 'snooze', minutes: 60 }, cookie })).status).toBe(200);
    await until('09:40');                       // the dentist and the parcel together, as one
    expect((await call(t.app, { url: `/api/notifications/${(await notif('Call the dentist', 'reminder'))!.id}/act`, body: { action: 'done' }, cookie })).status).toBe(200);
    statusNext.phone.push(503);                 // the push service is busy at 10:00: retried after its Retry-After
    await until('10:20');
    await run({ type: 'occurrence.act', occurrence: { routineRef: ids.WhatsApp!, key: '2026-12-08T10:00' }, action: 'done' });
    await run({ type: 'occurrence.act', occurrence: { routineRef: ids.Texts!, key: '2026-12-08T10:00' }, action: 'done' });
    await run({ type: 'occurrence.act', occurrence: { routineRef: ids.Email!, key: '2026-12-08' }, action: 'done' });
    await run({ type: 'task.update', ref: ids['Pick up the parcel']!, changes: { status: 'done' }, base: {} });
    await until('12:00');
    await run({ type: 'timer.start', taskRef: ids['Submit the expense report']!, occurrence: null });
    await until('12:50');
    await run({ type: 'timer.stop', taskRef: ids['Submit the expense report']! });
    await until('16:10', '2026-12-08', ['12:55', '16:05']); // the server is down 12:55–16:05
    await run({ type: 'task.update', ref: ids['Submit the expense report']!, changes: { status: 'done' }, base: {} });
    await until('21:20');                       // the review reminder at 21:00
    // the review: the lease moves to tomorrow (your choice), one priority, the day marked reviewed
    await run({ type: 'task.update', ref: ids['Send Priya the lease']!, changes: { scheduledDate: '2026-12-09', deadlineDate: '2026-12-09' }, base: {} });
    await run({ type: 'setting.set', setting: { key: 'priorities', value: { date: '2026-12-09', refs: [ids['Send Priya the lease']!] } } });
    await run({ type: 'setting.set', setting: { key: 'reviewedOn', value: '2026-12-08' } });
    await until('21:50');
    await run({ type: 'occurrence.act', occurrence: { routineRef: ids.Texts!, key: '2026-12-08T22:00' }, action: 'done' }); // ahead of the evening session
    await until('07:45', '2026-12-09');         // the evening session, the bins in quiet hours, the morning

    // ── what reached you ────────────────────────────────────────────────────
    const line = (g: Got) => `${g.channel} ${g.when} ${g.title}${g.body ? ` — ${g.body}` : ''}`;
    expect(got.map(line)).toEqual([
      // the morning agenda is Today's briefing (shared/intel/briefing.ts): what to do first and why, and the open time
      'phone 08 07:30 Your day — First: “Submit the expense report” (due by 5 PM); “Send Priya the lease” (due today); “The slides for Thursday” (follow up with Ken); and 4 more. 7 h 15 open today.',
      'phone 08 08:00 Vitamins — At 8 AM',
      'discord 08 08:30 Still to do: Vitamins — At 8 AM',            // ignored for 30 minutes, so once more by Discord; done at 8:40, nothing more
      'phone 08 09:00 The slides for Thursday — Follow up with Ken',
      'phone 08 09:30 2 reminders — Call the dentist · Pick up the parcel', // two at once: one message
      'phone 08 10:05 The slides for Thursday — Follow up with Ken',   // the snooze, an hour later
      'phone 08 10:05 Messages · Morning — Texts, WhatsApp, iMessage', // the push service was busy at 10:00: retried, on its own
      'phone 08 16:05 Submit the expense report — Due at 5 PM',       // due at 4:00, during the outage: late, but still useful
      'phone 08 21:00 Time to review your day — Two minutes: what you did, what’s left, and tomorrow’s priorities.',
      'phone 08 22:00 Messages · Evening — WhatsApp, iMessage',        // Texts was done early
      'phone 09 07:00 Put the bins out — Due at 11 PM · held for quiet hours',
      'phone 09 07:30 Your day — First: “Send Priya the lease” (due today); “The slides for Thursday” (follow up with Ken, due yesterday); “Water the plants” (carried over from yesterday); and 1 more. 7 h 15 open today.',
    ]);
    // nothing reached a phone in quiet hours, nothing twice
    expect(got.filter((g) => g.channel === 'phone' && g.when.slice(3) >= '22:30' && g.when.startsWith('08'))).toEqual([]);
    expect(got.filter((g) => g.channel === 'phone' && g.when.startsWith('09') && g.when.slice(3) < '07:00')).toEqual([]);
    // the old laptop unsubscribed: switched off at the first try, and never tried again
    const laptop = await t.db.one<{ disabled_at: string | null }>(`SELECT disabled_at FROM push_subscriptions WHERE endpoint LIKE '%laptop'`);
    expect(laptop!.disabled_at).not.toBeNull();
    const laptopTries = await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM deliveries d JOIN push_subscriptions p ON d.channel = 'push' AND d.target = p.id::text WHERE p.endpoint LIKE '%laptop' AND d.attempts > 0`);
    expect(laptopTries!.n).toBe(1);
    // the plants were due during the outage, and were too late by the time it ended: kept in the history, not sent
    const h = (await call(t.app, { url: '/api/notifications', cookie })).json as { notifications: { title: string; state: string; note: string | null; deliveries: { channel: string; state: string }[] }[]; failing: number };
    const plants = h.notifications.find((n) => n.title === 'Water the plants')!;
    expect(plants).toMatchObject({ state: 'stale', note: expect.stringContaining('too late'), deliveries: [] });
    // the bins: in the app at 11 PM, on the phone at 7 AM
    const bins = h.notifications.find((n) => n.title === 'Put the bins out')!;
    expect(bins.deliveries.map((d) => `${d.channel}:${d.state}`)).toEqual(expect.arrayContaining(['bell:sent', 'push:sent']));
    // and the day itself: the time recorded, what was done, what moved (only because you moved it)
    const tasks = await t.db.query<{ title: string; status: string; scheduled_date: string | null }>(`SELECT title, status, to_char(scheduled_date, 'YYYY-MM-DD') AS scheduled_date FROM tasks WHERE user_id = $1 AND kind = 'task' ORDER BY id`, [userId]);
    expect(tasks.map((x) => `${x.title}: ${x.status} ${x.scheduled_date ?? ''}`.trim())).toEqual([
      'Call the dentist: done 2026-12-08', 'Pick up the parcel: done 2026-12-08', 'Submit the expense report: done 2026-12-08',
      'The slides for Thursday: open', 'Send Priya the lease: open 2026-12-09', 'Water the plants: open 2026-12-08', 'Put the bins out: open 2026-12-08',
    ]);
    // Ken's slides: still waiting on Ken (snoozed, not followed up), so tomorrow's agenda counted it
    expect(await t.db.one<{ waiting: boolean }>(`SELECT waiting_since IS NOT NULL AS waiting FROM tasks WHERE id = $1`, [ids['The slides for Thursday']!])).toEqual({ waiting: true });
    const tracked = await t.db.one<{ min: number }>(`SELECT (sum(extract(epoch FROM ended_at - started_at)) / 60)::float8 AS min FROM time_entries WHERE task_id = $1`, [ids['Submit the expense report']!]);
    expect(tracked!.min).toBe(50);
    // iMessage's morning session wasn't done in its window; Texts and WhatsApp were
    const occ = await t.db.query<{ title: string; status: string }>(`SELECT title, status FROM tasks WHERE user_id = $1 AND occurrence_key = '2026-12-08T10:00' ORDER BY title COLLATE "C"`, [userId]);
    expect(occ.map((o) => `${o.title}: ${o.status}`)).toEqual(['Texts: done', 'WhatsApp: done', 'iMessage: missed']);
  });
});
