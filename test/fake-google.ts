// A stand-in for Google (OAuth and Calendar API v3) that follows Google's
// documented behaviour for the calls Ash Tasks makes, with things you'd do in
// Google Calendar (add, move, cancel, move between calendars, edit one repeat)
// and failures to inject (rate limits, outages, expired sync tokens, a revoked
// grant). Mocked: a real account's checklist (docs/plan.md Phase 6 #11) is
// still the only proof Google itself behaves this way.

import { randomBytes, createHash } from 'node:crypto';
import { addDays, weekdayOf } from '../shared/time/civil';
import { civilOf, resolve } from '../shared/time/zone';
import type { GEvent, GTime } from '../server/calendar/google';

interface FEvent extends GEvent { seq: number; calendarId: string }
interface FCal { id: string; summary: string; description: string; timeZone: string; accessRole: string; primary: boolean; owner: string }

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const compactUtc = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export class FakeGoogle {
  base = 'https://google.test';
  clock = () => new Date();
  clientId = 'test-client.apps.googleusercontent.com';
  clientSecret = 'test-secret';
  pageSize = 250;
  private seq = 0;
  private cals = new Map<string, FCal>();
  private events = new Map<string, FEvent>(); // key: `${calendarId}/${eventId}`
  private codes = new Map<string, { email: string; scopes: string[]; challenge: string; redirect: string }>();
  private refresh = new Map<string, { email: string; scopes: string[]; revoked: boolean }>();
  private access = new Map<string, { email: string; scopes: string[]; expires: number }>();
  private tokenFloor = new Map<string, number>(); // sync tokens below this seq are expired (410)
  private failures: { re: RegExp; status: number; times: number; retryAfter?: number; after?: 'apply' }[] = [];
  channels = new Map<string, { calendarId: string; token: string; address: string; resourceId: string }>();
  /** every API call, as "METHOD /path" */
  calls: string[] = [];

  // ── accounts and calendars, as they are in Google ──
  account(email: string, opts: { timeZone?: string } = {}) {
    this.cals.set(email, { id: email, summary: email, description: '', timeZone: opts.timeZone ?? 'America/New_York', accessRole: 'owner', primary: true, owner: email });
    return this;
  }
  calendar(owner: string, id: string, summary: string, accessRole = 'owner') {
    this.cals.set(id, { id, summary, description: '', timeZone: 'America/New_York', accessRole, primary: false, owner });
    return this;
  }
  calendarsOf(owner: string) { return [...this.cals.values()].filter((c) => c.owner === owner); }
  eventsIn(calendarId: string) { return [...this.events.values()].filter((e) => e.calendarId === calendarId); }

  private put(calendarId: string, e: GEvent): FEvent {
    const f: FEvent = { ...e, calendarId, seq: ++this.seq, etag: `"${this.seq}"`, updated: this.clock().toISOString(), iCalUID: e.iCalUID ?? `${e.id}@google.com` };
    this.events.set(`${calendarId}/${e.id}`, f);
    return f;
  }
  /** an event as you'd add it in Google Calendar */
  add(calendarId: string, e: Partial<GEvent> & { summary: string; start: GTime; end: GTime }): FEvent {
    const id = e.id ?? `ev${randomBytes(6).toString('hex')}`;
    return this.put(calendarId, { status: 'confirmed', ...e, id });
  }
  change(calendarId: string, id: string, patch: Partial<GEvent>) {
    const cur = this.events.get(`${calendarId}/${id}`);
    if (!cur) throw new Error(`no event ${id}`);
    return this.put(calendarId, { ...cur, ...patch });
  }
  remove(calendarId: string, id: string) { return this.change(calendarId, id, { status: 'cancelled' }); }
  /** long deleted: Google no longer lists it at all, not even as cancelled */
  purge(calendarId: string, id: string) { this.events.delete(`${calendarId}/${id}`); }
  /** Google's "move to another calendar": the same id (and iCalUID) there; gone from here */
  move(from: string, to: string, id: string) {
    const cur = this.events.get(`${from}/${id}`)!;
    this.put(from, { ...cur, status: 'cancelled' });
    return this.put(to, { ...cur, status: 'confirmed' });
  }
  /** one repeat of a series changed (or cancelled): an exception with the repeat's own id */
  exception(calendarId: string, masterId: string, originalStart: string, patch: Partial<GEvent> | 'cancelled') {
    const master = this.events.get(`${calendarId}/${masterId}`)!;
    const allDay = !!master.start?.date;
    const id = `${masterId}_${allDay ? originalStart.replace(/-/g, '') : compactUtc(originalStart)}`;
    const base = this.instanceAt(master, originalStart);
    return this.put(calendarId, { ...base, ...(patch === 'cancelled' ? { status: 'cancelled' } : patch), id, recurringEventId: masterId,
      originalStartTime: allDay ? { date: originalStart } : { dateTime: originalStart, timeZone: master.start?.timeZone } });
  }
  expireSyncTokens(calendarId: string) { this.tokenFloor.set(calendarId, this.seq + 1); }
  /** you revoke Ash Tasks' access in your Google account (or it expires) */
  revokeAll() { for (const r of this.refresh.values()) r.revoked = true; this.access.clear(); }
  expireAccess() { for (const a of this.access.values()) a.expires = 0; }
  /** the next matching calls fail (status, how many times); 'apply' fails *after* doing it (a lost answer) */
  fail(re: RegExp, status: number, times = 1, opts: { retryAfter?: number; after?: 'apply' } = {}) { this.failures.push({ re, status, times, ...opts }); }

  // ── recurring series: expanded in the event's zone (so a clock change keeps the wall time) ──
  private instanceAt(master: FEvent, originalStart: string): GEvent {
    const allDay = !!master.start?.date;
    if (allDay) {
      const len = (Date.parse(`${master.end!.date}T00:00:00Z`) - Date.parse(`${master.start!.date}T00:00:00Z`)) / 86_400_000;
      return { ...master, id: `${master.id}_${originalStart.replace(/-/g, '')}`, recurrence: undefined, start: { date: originalStart }, end: { date: addDays(originalStart, len) } };
    }
    const len = Date.parse(master.end!.dateTime!) - Date.parse(master.start!.dateTime!);
    return {
      ...master, id: `${master.id}_${compactUtc(originalStart)}`, recurrence: undefined,
      start: { dateTime: new Date(originalStart).toISOString(), timeZone: master.start!.timeZone }, end: { dateTime: new Date(Date.parse(originalStart) + len).toISOString(), timeZone: master.end!.timeZone },
    };
  }
  /** the repeats of a series between two instants (DAILY / WEEKLY with BYDAY, INTERVAL, COUNT, UNTIL) */
  private repeats(master: FEvent, from: number, to: number): string[] {
    const rule = Object.fromEntries((master.recurrence ?? []).find((r) => r.startsWith('RRULE:'))!.slice(6).split(';').map((p) => p.split('=') as [string, string]));
    const allDay = !!master.start?.date;
    const zone = master.start?.timeZone ?? 'America/New_York';
    const first = allDay ? master.start!.date! : civilOf(new Date(master.start!.dateTime!), zone).date;
    const time = allDay ? null : civilOf(new Date(master.start!.dateTime!), zone).time;
    const interval = Number(rule.INTERVAL ?? 1);
    const byday = rule.BYDAY ? rule.BYDAY.split(',').map((d) => DAYS.indexOf(d)) : [weekdayOf(first)];
    const until = rule.UNTIL ? Date.parse(`${rule.UNTIL.slice(0, 4)}-${rule.UNTIL.slice(4, 6)}-${rule.UNTIL.slice(6, 8)}T23:59:59Z`) : Infinity;
    const count = rule.COUNT ? Number(rule.COUNT) : Infinity;
    const out: string[] = [];
    let n = 0;
    for (let i = 0; i < 3000 && n < count; i++) {
      const day = addDays(first, i);
      const weeks = Math.floor(i / 7);
      const ok = rule.FREQ === 'DAILY' ? i % interval === 0 : byday.includes(weekdayOf(day)) && weeks % interval === 0;
      if (!ok) continue;
      const at = allDay ? Date.parse(`${day}T00:00:00Z`) : resolve(day, time!, zone).getTime();
      if (at > until) break;
      n++;
      if (at >= from && at < to) out.push(allDay ? day : new Date(at).toISOString());
      if (at >= to) break;
    }
    return out;
  }

  // ── the wire ──
  fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    this.calls.push(`${method} ${path}`);
    const f = this.failures.find((x) => x.times > 0 && x.re.test(`${method} ${path}`));
    const failNow = f && f.after !== 'apply';
    if (failNow) { f.times--; return this.json({ error: { errors: [{ reason: f.status === 403 ? 'rateLimitExceeded' : 'backendError' }], message: 'fake failure' } }, f.status, f.retryAfter); }
    const res = await this.route(method, url, init);
    if (f && f.after === 'apply') { f.times--; return this.json({ error: { message: 'the answer was lost' } }, f.status); }
    return res;
  }) as unknown as typeof fetch;

  private json(body: unknown, status = 200, retryAfter?: number) {
    return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': String(retryAfter) } : {}) } });
  }

  /** What Google's consent screen does when you allow (or not): the redirect back, with a code. */
  authorize(authUrl: string, opts: { email: string; grant?: string[]; deny?: boolean }): string {
    const u = new URL(authUrl);
    const redirect = u.searchParams.get('redirect_uri')!, state = u.searchParams.get('state')!;
    if (opts.deny) return `${redirect}?error=access_denied&state=${encodeURIComponent(state)}`;
    const code = `code-${randomBytes(8).toString('hex')}`;
    this.codes.set(code, { email: opts.email, scopes: opts.grant ?? u.searchParams.get('scope')!.split(' '), challenge: u.searchParams.get('code_challenge')!, redirect });
    return `${redirect}?code=${code}&state=${encodeURIComponent(state)}&scope=${encodeURIComponent((opts.grant ?? []).join(' '))}`;
  }

  private async route(method: string, url: URL, init: RequestInit): Promise<Response> {
    const p = url.pathname;
    const form = () => new URLSearchParams(String(init.body ?? ''));
    if (p === '/token') {
      const f = form();
      if (f.get('client_id') !== this.clientId || f.get('client_secret') !== this.clientSecret) return this.json({ error: 'invalid_client' }, 401);
      if (f.get('grant_type') === 'authorization_code') {
        const c = this.codes.get(f.get('code') ?? '');
        if (!c || c.redirect !== f.get('redirect_uri')) return this.json({ error: 'invalid_grant' }, 400);
        if (createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return this.json({ error: 'invalid_grant', error_description: 'PKCE' }, 400);
        this.codes.delete(f.get('code')!);
        const rt = `rt-${randomBytes(12).toString('hex')}`, at = `at-${randomBytes(12).toString('hex')}`;
        this.refresh.set(rt, { email: c.email, scopes: c.scopes, revoked: false });
        this.access.set(at, { email: c.email, scopes: c.scopes, expires: this.clock().getTime() + 3600_000 });
        return this.json({ access_token: at, expires_in: 3600, refresh_token: rt, scope: c.scopes.join(' '), token_type: 'Bearer' });
      }
      if (f.get('grant_type') === 'refresh_token') {
        const r = this.refresh.get(f.get('refresh_token') ?? '');
        if (!r || r.revoked) return this.json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
        const at = `at-${randomBytes(12).toString('hex')}`;
        this.access.set(at, { email: r.email, scopes: r.scopes, expires: this.clock().getTime() + 3600_000 });
        return this.json({ access_token: at, expires_in: 3600, scope: r.scopes.join(' '), token_type: 'Bearer' });
      }
      return this.json({ error: 'unsupported_grant_type' }, 400);
    }
    if (p === '/revoke') {
      const t = form().get('token') ?? '';
      const r = this.refresh.get(t); if (r) r.revoked = true;
      this.access.delete(t);
      return this.json({});
    }
    // the Calendar API: a valid access token, with the scope each call needs
    const auth = (init.headers as Record<string, string> | undefined)?.authorization ?? '';
    const a = this.access.get(auth.replace(/^Bearer /, ''));
    if (!a || a.expires < this.clock().getTime()) return this.json({ error: { message: 'Invalid Credentials' } }, 401);
    const can = (scope: string) => a.scopes.some((s) => s.endsWith(scope));
    const api = p.replace(/^\/calendar\/v3/, '');
    if (method === 'GET' && api === '/users/me/calendarList') {
      if (!can('calendarlist.readonly')) return this.json({ error: { message: 'scope' } }, 403);
      return this.json({ items: this.calendarsOf(a.email).map((c) => ({ id: c.id, summary: c.summary, description: c.description, timeZone: c.timeZone, accessRole: c.accessRole, primary: c.primary || undefined })) });
    }
    if (method === 'POST' && api === '/calendars') {
      if (!can('calendar.app.created')) return this.json({ error: { message: 'scope' } }, 403);
      const b = JSON.parse(String(init.body)) as { summary: string; description: string; timeZone: string };
      const id = `app-${randomBytes(6).toString('hex')}@group.calendar.google.com`;
      this.cals.set(id, { id, summary: b.summary, description: b.description, timeZone: b.timeZone, accessRole: 'owner', primary: false, owner: a.email });
      return this.json({ id, summary: b.summary, description: b.description, timeZone: b.timeZone });
    }
    if (method === 'POST' && api === '/channels/stop') return new Response(null, { status: 204 });
    const m = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?(?:\/(instances|watch))?$/.exec(api);
    if (!m) return this.json({ error: { message: 'not found' } }, 404);
    const calId = decodeURIComponent(m[1]!), eventId = m[2] ? decodeURIComponent(m[2]) : null, sub = m[3];
    const cal = this.cals.get(calId);
    if (!cal || cal.owner !== a.email) return this.json({ error: { message: 'Not Found' } }, 404);
    const writable = cal.id.startsWith('app-');
    const q = url.searchParams;
    if (eventId === 'watch' || sub === 'watch') {
      const b = JSON.parse(String(init.body)) as { id: string; token: string; address: string };
      const resourceId = `res-${randomBytes(4).toString('hex')}`;
      this.channels.set(b.id, { calendarId: calId, token: b.token, address: b.address, resourceId });
      return this.json({ id: b.id, resourceId, expiration: String(this.clock().getTime() + 7 * 86_400_000) });
    }
    if (method === 'GET' && !eventId) {
      const prop = q.get('privateExtendedProperty');
      let list = this.eventsIn(calId);
      if (prop) {
        const [k, v] = prop.split('=') as [string, string];
        list = list.filter((e) => e.extendedProperties?.private?.[k] === v && (q.get('showDeleted') === 'true' || e.status !== 'cancelled'));
        return this.json({ items: list });
      }
      const sync = q.get('syncToken');
      if (sync) {
        const [c, s] = sync.split(':');
        if (c !== calId || Number(s) < (this.tokenFloor.get(calId) ?? 0)) return this.json({ error: { errors: [{ reason: 'fullSyncRequired' }], message: 'Sync token is no longer valid' } }, 410);
        list = list.filter((e) => e.seq > Number(s));
      } else if (q.get('showDeleted') !== 'true') list = list.filter((e) => e.status !== 'cancelled');
      list.sort((x, y) => x.seq - y.seq);
      const start = Number(q.get('pageToken') ?? 0), size = Math.min(this.pageSize, Number(q.get('maxResults') ?? 250));
      const page = list.slice(start, start + size);
      const more = start + size < list.length;
      return this.json({ items: page, ...(more ? { nextPageToken: String(start + size) } : { nextSyncToken: `${calId}:${this.seq}` }) });
    }
    if (method === 'GET' && eventId && sub === 'instances') {
      const master = this.events.get(`${calId}/${eventId}`);
      if (!master || master.status === 'cancelled') return this.json({ error: { message: 'Not Found' } }, master ? 410 : 404);
      const from = Date.parse(q.get('timeMin')!), to = Date.parse(q.get('timeMax')!);
      const items: GEvent[] = [];
      const exceptions = this.eventsIn(calId).filter((e) => e.recurringEventId === eventId);
      for (const at of this.repeats(master, from, to)) {
        const inst = this.instanceAt(master, at);
        const ex = exceptions.find((e) => e.id === inst.id);
        if (ex && ex.status === 'cancelled') { if (q.get('showDeleted') === 'true') items.push({ id: ex.id, status: 'cancelled', recurringEventId: eventId, etag: ex.etag }); continue; }
        items.push(ex ? { ...ex } : { ...inst, recurringEventId: eventId, originalStartTime: inst.start, etag: master.etag });
      }
      return this.json({ items });
    }
    if (method === 'GET' && eventId) {
      const e = this.events.get(`${calId}/${eventId}`);
      return e ? this.json(e) : this.json({ error: { message: 'Not Found' } }, 404);
    }
    // writing: only to a calendar the app made (calendar.app.created)
    if (!writable || !can('calendar.app.created')) return this.json({ error: { errors: [{ reason: 'forbidden' }], message: 'Forbidden' } }, 403);
    if (method === 'POST' && !eventId) {
      const b = JSON.parse(String(init.body)) as GEvent;
      return this.json(this.add(calId, { ...b, summary: b.summary ?? '', start: b.start!, end: b.end! }));
    }
    const cur = eventId ? this.events.get(`${calId}/${eventId}`) : undefined;
    if (!cur || cur.status === 'cancelled') return this.json({ error: { message: 'Not Found' } }, cur ? 410 : 404);
    const ifMatch = (init.headers as Record<string, string>)['if-match'];
    if (ifMatch && ifMatch !== cur.etag) return this.json({ error: { errors: [{ reason: 'conditionNotMet' }], message: 'Precondition Failed' } }, 412);
    if (method === 'PATCH') return this.json(this.put(calId, { ...cur, ...(JSON.parse(String(init.body)) as GEvent) }));
    if (method === 'DELETE') { this.remove(calId, cur.id); return new Response(null, { status: 204 }); }
    return this.json({ error: { message: 'unsupported' } }, 400);
  }
}
