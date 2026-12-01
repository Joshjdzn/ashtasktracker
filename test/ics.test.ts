// ICS both ways: reading other calendars (folded lines, escapes, zones —
// including Outlook's names — all-day and floating times, repeats with COUNT,
// UNTIL, EXDATE and changed or cancelled repeats, across a clock change),
// fetching an address safely (https, public addresses only, redirects checked,
// size capped), subscriptions through the API (a re-run writes nothing, a
// changed event moves the tasks tied to it, one account never reaches
// another's), and your private feed (only to its secret; a new one turns the
// old one off).

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IcsError, buildFeed, fetchIcs, icsRows, isPublicIp, parseIcs, syncIcsAll, type Lookup } from '../server/calendar/ics';
import { runOps } from '../server/ops/run';
import { loadEvents, loadLinks } from '../server/calendar/load';
import { loadTasks } from '../server/tasks/load';
import { sealer } from '../server/crypto/seal';
import { hashPassword } from '../server/auth/password';
import { Clock, call, codeAt, signInFully, testApp } from './helpers';

const NY = 'America/New_York';
const ics = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...events, 'END:VCALENDAR'].join('\r\n');
const vevent = (lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');

describe('reading a calendar', () => {
  it('folded lines, escapes, alarms skipped; UTC, zoned (Outlook’s names too), floating and all-day times', () => {
    const text = ics(
      vevent(['UID:a@x', 'SUMMARY:Parents\\, teachers\\; and a\\nnew line', 'DESCRIPTION:A long description that goes on and on and is folded by the', '  server at seventy-five octets', 'DTSTART:20270310T190000Z', 'DTEND:20270310T200000Z',
        'BEGIN:VALARM', 'ACTION:DISPLAY', 'SUMMARY:Not this', 'END:VALARM', 'LOCATION:Room 4']),
      vevent(['UID:b@x', 'SUMMARY:Review', 'DTSTART;TZID=Europe/London:20270329T090000', 'DURATION:PT1H30M']),
      vevent(['UID:c@x', 'SUMMARY:Outlook meeting', 'DTSTART;TZID="Pacific Standard Time":20270311T100000', 'DTEND;TZID="Pacific Standard Time":20270311T110000']),
      vevent(['UID:d@x', 'SUMMARY:Half term', 'DTSTART;VALUE=DATE:20270215', 'DTEND;VALUE=DATE:20270220']),
      vevent(['UID:e@x', 'SUMMARY:Floating', 'DTSTART:20270312T080000']),
      vevent(['SUMMARY:No UID, so not kept', 'DTSTART:20270312T080000Z']),
    );
    const ev = parseIcs(text);
    expect(ev.map((e) => e.uid)).toEqual(['a@x', 'b@x', 'c@x', 'd@x', 'e@x']);
    expect(ev[0]).toMatchObject({ summary: 'Parents, teachers; and a\nnew line', location: 'Room 4', description: 'A long description that goes on and on and is folded by the server at seventy-five octets' });
    const { rows } = icsRows(ev, new Date('2027-01-01T00:00:00Z'), new Date('2027-12-31T00:00:00Z'), NY);
    const by = (id: string) => rows.find((r) => r.externalId === id)!;
    expect(by('a@x')).toMatchObject({ startAt: '2027-03-10T19:00:00.000Z', endAt: '2027-03-10T20:00:00.000Z', allDay: false });
    expect(by('b@x')).toMatchObject({ startAt: '2027-03-29T08:00:00.000Z', endAt: '2027-03-29T09:30:00.000Z', tz: 'Europe/London' }); // BST from the 28th
    expect(by('c@x')).toMatchObject({ startAt: '2027-03-11T18:00:00.000Z', tz: 'America/Los_Angeles' });
    expect(by('d@x')).toMatchObject({ allDay: true, startDate: '2027-02-15', endDate: '2027-02-20' });
    expect(by('e@x')).toMatchObject({ startAt: '2027-03-12T13:00:00.000Z', endAt: '2027-03-12T13:00:00.000Z' }); // floating: your zone; no end: a moment
  });

  it('repeats: weekly with COUNT, a skipped date, one moved and one cancelled; daily UNTIL; yearly all-day; the wall time kept across the clock change', () => {
    const text = ics(
      vevent(['UID:swim@x', 'SUMMARY:Swimming', 'DTSTART;TZID=America/New_York:20270302T170000', 'DTEND;TZID=America/New_York:20270302T180000', 'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=5',
        'EXDATE;TZID=America/New_York:20270309T170000']),
      vevent(['UID:swim@x', 'RECURRENCE-ID;TZID=America/New_York:20270316T170000', 'SUMMARY:Swimming (gala)', 'DTSTART;TZID=America/New_York:20270317T180000', 'DTEND;TZID=America/New_York:20270317T200000']),
      vevent(['UID:swim@x', 'RECURRENCE-ID;TZID=America/New_York:20270323T170000', 'SUMMARY:Swimming', 'STATUS:CANCELLED', 'DTSTART;TZID=America/New_York:20270323T170000']),
      vevent(['UID:camp@x', 'SUMMARY:Camp', 'DTSTART:20270705T130000Z', 'DTEND:20270705T200000Z', 'RRULE:FREQ=DAILY;UNTIL=20270709T235959Z']),
      vevent(['UID:bday@x', 'SUMMARY:Gran’s birthday', 'DTSTART;VALUE=DATE:20270420', 'RRULE:FREQ=YEARLY']),
      vevent(['UID:odd@x', 'SUMMARY:Every hour', 'DTSTART:20270301T090000Z', 'RRULE:FREQ=HOURLY;COUNT=3']),
    );
    const { rows, unsupported } = icsRows(parseIcs(text), new Date('2027-01-01T00:00:00Z'), new Date('2029-01-01T00:00:00Z'), NY);
    const swim = rows.filter((r) => r.recurringEventId === 'swim@x').sort((a, b) => a.externalId.localeCompare(b.externalId));
    expect(swim.map((r) => [r.originalStart, r.startAt, r.status, r.title])).toEqual([
      ['2027-03-02T22:00:00.000Z', '2027-03-02T22:00:00.000Z', 'confirmed', 'Swimming'],
      ['2027-03-16T21:00:00.000Z', '2027-03-17T22:00:00.000Z', 'confirmed', 'Swimming (gala)'], // moved to Wednesday 6 PM
      ['2027-03-23T21:00:00.000Z', '2027-03-23T21:00:00.000Z', 'cancelled', 'Swimming'],
      ['2027-03-30T21:00:00.000Z', '2027-03-30T21:00:00.000Z', 'confirmed', 'Swimming'], // 5 PM, after the clock change: 21:00 UTC
    ]); // the 9th skipped; five in all, counting the skipped one
    expect(rows.filter((r) => r.recurringEventId === 'camp@x').map((r) => r.startAt!.slice(0, 10))).toEqual(['2027-07-05', '2027-07-06', '2027-07-07', '2027-07-08', '2027-07-09']);
    expect(rows.filter((r) => r.recurringEventId === 'bday@x').map((r) => [r.startDate, r.endDate])).toEqual([['2027-04-20', '2027-04-21'], ['2028-04-20', '2028-04-21']]);
    expect(unsupported).toBe(1);
    expect(rows.filter((r) => r.recurringEventId === 'odd@x').length).toBe(1); // only its first, and said so
  });
});

describe('fetching an address safely', () => {
  const publicHost: Lookup = async () => [{ address: '93.184.216.34' }];
  const ok = (body: string) => (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;

  it('public addresses only: not this machine, its network, link-local or private v6, however it’s written', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::'])
      expect(isPublicIp(ip), ip).toBe(false);
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) expect(isPublicIp(ip), ip).toBe(true);
  });

  it('https only; a private host, a redirect to one, an oversize answer or something that isn’t a calendar is refused', async () => {
    await expect(fetchIcs('http://calendar.example.com/a.ics', { fetch: ok(ics()), lookup: publicHost })).rejects.toThrow(/https/);
    await expect(fetchIcs('https://127.0.0.1/a.ics', { fetch: ok(ics()) })).rejects.toThrow(/private network/);
    await expect(fetchIcs('https://intranet.example.com/a.ics', { fetch: ok(ics()), lookup: async () => [{ address: '10.0.0.5' }] })).rejects.toThrow(/private network/);
    await expect(fetchIcs('https://calendar.example.com/a.ics', { fetch: ok(ics()), lookup: async () => [{ address: '93.184.216.34' }, { address: '127.0.0.1' }] })).rejects.toThrow(/private network/);
    const redirect = (async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } })) as unknown as typeof fetch;
    await expect(fetchIcs('https://calendar.example.com/a.ics', { fetch: redirect, lookup: publicHost })).rejects.toThrow(/private network/);
    await expect(fetchIcs('https://calendar.example.com/a.ics', { fetch: ok('x'.repeat(6 * 1024 * 1024)), lookup: publicHost })).rejects.toThrow(/over 5 MB/);
    await expect(fetchIcs('https://calendar.example.com/a.ics', { fetch: ok('<html>sign in</html>'), lookup: publicHost })).rejects.toThrow(/didn’t send a calendar/);
    await expect(fetchIcs('https://user:pw@calendar.example.com/a.ics', { fetch: ok(ics()), lookup: publicHost })).rejects.toBeInstanceOf(IcsError);
    expect(await fetchIcs('webcal://calendar.example.com/a.ics', { fetch: ok(ics()), lookup: publicHost })).toContain('BEGIN:VCALENDAR');
  });
});

describe('subscriptions and your feed, through the API', () => {
  const clock = new Clock(Date.parse('2027-03-08T15:00:00Z'));
  let school = ics(
    vevent(['UID:inset@school', 'SUMMARY:Inset day', 'DTSTART;VALUE=DATE:20270312', 'DTEND;VALUE=DATE:20270313']),
    vevent(['UID:play@school', 'SUMMARY:School play', 'DTSTART;TZID=America/New_York:20270318T180000', 'DTEND;TZID=America/New_York:20270318T200000']),
  );
  const fetched: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => { fetched.push(String(input)); return new Response(school, { status: 200 }); }) as unknown as typeof fetch;
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  let userId: number;
  beforeAll(async () => {
    t = await testApp({ clock, fetch: fakeFetch, lookup: async () => [{ address: '93.184.216.34' }] });
    userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
    ({ cookie } = await signInFully(t));
  });
  afterAll(async () => { await t.app.close(); await t.db.close(); });
  const deps = () => ({ db: t.db, seal: sealer(t.config.sessionSecret, 'stored-secrets'), fetch: fakeFetch, lookup: async () => [{ address: '93.184.216.34' }], now: clock.now });

  it('subscribing checks the address first, keeps it sealed, and brings its events in; a private address is refused', async () => {
    const bad = await call(t.app, { url: '/api/calendar/subscriptions', body: { name: 'Router', url: 'https://192.168.1.1/cal.ics' }, cookie });
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({ error: { fields: { url: expect.stringMatching(/private network/) } } });
    const r = await call(t.app, { url: '/api/calendar/subscriptions', body: { name: 'School', url: 'webcal://school.example.com/calendar.ics?key=s3cret' }, cookie });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ changed: 2, error: null });
    const cal = (await t.db.one<{ ics_url_sealed: string; source: string; counts_as_busy: boolean }>(`SELECT ics_url_sealed, source, counts_as_busy FROM calendars WHERE name = 'School'`))!;
    expect(cal.ics_url_sealed).not.toContain('s3cret');
    expect(cal).toMatchObject({ source: 'ics', counts_as_busy: true });
    expect(fetched.at(-1)).toBe('https://school.example.com/calendar.ics?key=s3cret');
    expect((await loadEvents(t.db, userId, 'title = $2', ['School play']))[0]).toMatchObject({ startAt: '2027-03-18T22:00:00.000Z', isAppointment: false });
    // a phone sees it like any calendar
    const s = await call(t.app, { url: '/api/sync', cookie });
    expect((s.json.calendars as { name: string; source: string }[]).some((c) => c.name === 'School' && c.source === 'ics')).toBe(true);
  });

  it('every hour after (a re-run writes nothing); a changed event moves the task tied to it, and you’re told once', async () => {
    const play = (await loadEvents(t.db, userId, 'title = $2', ['School play']))[0]!;
    const [made] = await runOps(t.db, userId, [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Iron the costume' } }], { now: clock.now });
    const costume = made!.tasks![0]!;
    await runOps(t.db, userId, [{ id: randomUUID(), type: 'link.create', key: randomUUID(), taskRef: costume.id, eventRef: play.id, fields: { relation: 'prep', offset: { kind: 'local', days: -1, time: '19:00' }, moves: ['scheduled'], onMove: 'auto' }, apply: true }], { now: clock.now });
    expect((await loadTasks(t.db, userId, 'id = $2', [costume.id]))[0]).toMatchObject({ scheduledDate: '2027-03-17', scheduledTime: '19:00' });

    expect(await syncIcsAll(deps())).toMatchObject({ calendars: 0 }); // not due yet
    clock.advance(61 * 60_000);
    const latest = await t.db.one(`SELECT max(updated_at) AS u FROM events`);
    expect(await syncIcsAll(deps())).toMatchObject({ calendars: 1, changed: 0 });
    expect(await t.db.one(`SELECT max(updated_at) AS u FROM events`)).toEqual(latest);

    school = school.replace('20270318T180000', '20270319T180000').replace('20270318T200000', '20270319T200000').replace(/BEGIN:VEVENT\r\nUID:inset@school[\s\S]*?END:VEVENT\r\n/, '');
    clock.advance(61 * 60_000);
    expect(await syncIcsAll(deps())).toMatchObject({ calendars: 1, changed: 2 });
    expect((await loadTasks(t.db, userId, 'id = $2', [costume.id]))[0]).toMatchObject({ scheduledDate: '2027-03-18', scheduledTime: '19:00' });
    expect((await loadEvents(t.db, userId, 'title = $2', ['Inset day']))[0]!.status).toBe('cancelled');
    expect(await t.db.query(`SELECT title, body FROM notifications WHERE dedupe_key LIKE 'apptchange:%'`)).toEqual([{ title: 'School play moved to Fri, Mar 19, 6 PM', body: 'Moved with it: Iron the costume.' }]);
    expect((await loadLinks(t.db, userId, 'l.event_id = $2', [play.id]))[0]!.appliedStart).toBe('2027-03-19T22:00:00.000Z');
  });

  it('a feed that stops answering is noted on the calendar and tried again in an hour; you can refresh it yourself', async () => {
    const saved = school;
    school = 'not a calendar';
    const cal = (await t.db.one<{ id: number }>(`SELECT id FROM calendars WHERE name = 'School'`))!.id;
    const r = await call(t.app, { url: `/api/calendar/subscriptions/${cal}/refresh`, body: {}, cookie });
    expect(r.json.result).toMatchObject({ changed: 0, error: 'That address didn’t send a calendar (an ICS file).' });
    expect((r.json.calendars as { name: string; syncError: string }[]).find((c) => c.name === 'School')!.syncError).toMatch(/didn’t send a calendar/);
    expect((await loadEvents(t.db, userId, 'title = $2', ['School play']))[0]!.status).toBe('confirmed'); // nothing lost meanwhile
    school = saved;
    expect((await call(t.app, { url: `/api/calendar/subscriptions/${cal}/refresh`, body: {}, cookie })).json.result).toMatchObject({ error: null });
  });

  it('your private feed: made with a recent code, only to its secret, with your tasks, blocks and appointments; a new one turns the old one off', async () => {
    const [m] = await runOps(t.db, userId, [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Pay the deposit; and, the rest', scheduledDate: '2027-03-09', scheduledTime: '10:00', deadlineDate: '2027-03-12' } }], { now: clock.now });
    await runOps(t.db, userId, [{ id: randomUUID(), type: 'block.create', key: randomUUID(), taskRef: m!.tasks![0]!.id, fields: { startAt: '2027-03-09T15:00:00Z', endAt: '2027-03-09T16:00:00Z' } },
      { id: randomUUID(), type: 'event.create', key: randomUUID(), fields: { title: 'Dentist', startAt: '2027-03-10T19:00:00Z', endAt: '2027-03-10T20:00:00Z', tz: NY } }], { now: clock.now });
    expect((await call(t.app, { url: '/api/calendar/feed', cookie })).json).toMatchObject({ active: false });
    const made = await call(t.app, { url: '/api/calendar/feed', body: {}, cookie });
    const url = new URL(String(made.json.url));
    expect(url.pathname).toMatch(/^\/ics\/[A-Za-z0-9_-]{43}\.ics$/);
    expect(await t.db.one(`SELECT count(*)::int AS n FROM calendar_feeds WHERE token_hash LIKE $1`, [`%${url.pathname.slice(5, 20)}%`])).toEqual({ n: 0 }); // only a hash is kept
    const res = await t.app.inject({ url: url.pathname });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/calendar/);
    const body = res.body.replace(/\r\n /g, '');
    expect(body).toContain('SUMMARY:Pay the deposit\\; and\\, the rest');
    expect(body).toContain('DTSTART:20270309T150000Z'); // the task at 10 AM in New York, and its block
    expect(body).toContain('SUMMARY:Due: Pay the deposit\\; and\\, the rest');
    expect(body).toContain('SUMMARY:Dentist');
    expect(body).not.toContain('School play'); // subscribed calendars aren't repeated
    expect(res.body.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    expect((await t.app.inject({ url: `/ics/${'A'.repeat(43)}.ics` })).statusCode).toBe(404);
    const again = await call(t.app, { url: '/api/calendar/feed', body: {}, cookie });
    expect((await t.app.inject({ url: url.pathname })).statusCode).toBe(404);
    expect((await t.app.inject({ url: new URL(String(again.json.url)).pathname })).statusCode).toBe(200);
    await call(t.app, { method: 'DELETE', url: '/api/calendar/feed', cookie });
    expect((await t.app.inject({ url: new URL(String(again.json.url)).pathname })).statusCode).toBe(404);
    expect(await buildFeed(t.db, userId, clock.now())).toContain('BEGIN:VCALENDAR');
  });

  it('another account can’t refresh or remove your subscription, or see its events', async () => {
    const other = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('sam@example.com', $1) RETURNING id`, [await hashPassword('another long passphrase, for Sam')]))!.id;
    const login = await call(t.app, { url: '/api/auth/login', body: { email: 'sam@example.com', password: 'another long passphrase, for Sam' } });
    const start = await call(t.app, { url: '/api/auth/enrol/start', body: {}, cookie: login.cookie });
    await call(t.app, { url: '/api/auth/enrol/confirm', body: { code: codeAt(String(start.json.secret), clock.t) }, cookie: login.cookie });
    const cal = (await t.db.one<{ id: number }>(`SELECT id FROM calendars WHERE name = 'School'`))!.id;
    expect((await call(t.app, { url: `/api/calendar/subscriptions/${cal}/refresh`, body: {}, cookie: login.cookie })).status).toBe(404);
    expect((await call(t.app, { method: 'DELETE', url: `/api/calendar/subscriptions/${cal}`, cookie: login.cookie })).status).toBe(404);
    expect((await loadEvents(t.db, other)).length).toBe(0);
    // and you can: unsubscribing hides it (an event your task is tied to is kept for it)
    const gone = await call(t.app, { method: 'DELETE', url: `/api/calendar/subscriptions/${cal}`, cookie });
    expect(gone.status).toBe(200);
    expect(await t.db.one(`SELECT deleted_at IS NOT NULL AS gone, ics_url_sealed FROM calendars WHERE id = $1`, [cal])).toEqual({ gone: true, ics_url_sealed: null });
    expect((await loadEvents(t.db, userId, 'title = $2', ['School play'])).length).toBe(1);
  });
});
