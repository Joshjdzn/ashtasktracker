// The stand-in for Google that the end-to-end tests talk to (Playwright starts
// it beside the app, which points GOOGLE_BASE_URL here). It's test/fake-google.ts
// over HTTP: Google's sign-in (it agrees as me@example.com straight away), the
// token and revoke endpoints, and the Calendar API. POST /__control makes the
// changes you'd make in Google Calendar, and reports what's there, for a test
// to check. Never used outside tests (the app refuses GOOGLE_BASE_URL in
// production).
import { createServer } from 'node:http';
import { FakeGoogle } from '../test/fake-google';
import { addDays } from '../shared/time/civil';
import { resolve } from '../shared/time/zone';

const PORT = Number(process.env.FAKE_GOOGLE_PORT ?? 4318);
const ME = 'me@example.com', WORK = 'work@group.calendar.google.com', NY = 'America/New_York';
const fake = new FakeGoogle();
fake.base = `http://127.0.0.1:${PORT}`;
fake.clientId = 'e2e-client.apps.googleusercontent.com';
fake.clientSecret = 'e2e-secret';
fake.account(ME).calendar(ME, WORK, 'Work');

const today = new Intl.DateTimeFormat('en-CA', { timeZone: NY }).format(new Date());
const at = (days: number, time: string) => ({ dateTime: resolve(addDays(today, days), time, NY).toISOString(), timeZone: NY });
fake.add(ME, { id: 'delivery', summary: 'Furniture delivery', start: at(3, '10:00'), end: at(3, '14:00'), location: '14 Elm Rd' });
fake.add(ME, { id: 'gym', summary: 'Gym session', start: at(1, '07:00'), end: at(1, '08:00') });
fake.add(ME, { id: 'standup', summary: 'Team stand-up', start: at(-7, '09:30'), end: at(-7, '09:45'), recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'] });
fake.add(WORK, { id: 'conference', summary: 'Design conference', start: { date: addDays(today, 5) }, end: { date: addDays(today, 8) } });
let deny = false;

const read = (req: import('node:http').IncomingMessage) => new Promise<string>((ok) => { let b = ''; req.on('data', (c: Buffer) => { b += c.toString(); }); req.on('end', () => ok(b)); });

createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', fake.base);
    if (url.pathname === '/healthz') { res.end('ok'); return; }
    // Google's consent screen, answered at once
    if (url.pathname === '/o/oauth2/v2/auth') {
      res.writeHead(302, { location: fake.authorize(url.href, { email: ME, deny }) }).end();
      return;
    }
    if (url.pathname === '/__control' && req.method === 'POST') {
      const c = JSON.parse(await read(req)) as { do: string; calendar?: string; id?: string; days?: number; from?: string; to?: string; deny?: boolean };
      const cal = c.calendar === 'app' ? fake.calendarsOf(ME).find((x) => x.id.startsWith('app-'))!.id : c.calendar ?? ME;
      if (c.do === 'move-time') fake.change(cal, c.id!, { start: at(c.days!, c.from!), end: at(c.days!, c.to!) });
      if (c.do === 'remove') fake.remove(cal, c.id!);
      if (c.do === 'deny') deny = !!c.deny;
      if (c.do === 'revoke') fake.revokeAll();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ calendars: fake.calendarsOf(ME).map((x) => x.id), app: fake.calendarsOf(ME).filter((x) => x.id.startsWith('app-')).flatMap((x) => fake.eventsIn(x.id)) }));
      return;
    }
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await read(req);
    const headers = Object.fromEntries(Object.entries(req.headers).filter((e): e is [string, string] => typeof e[1] === 'string'));
    const r = await fake.fetch(url.href, { method: req.method, headers, body });
    res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
    res.end(Buffer.from(await r.arrayBuffer()));
  })().catch((err: unknown) => { res.writeHead(500).end(String(err)); });
}).listen(PORT, '127.0.0.1');
