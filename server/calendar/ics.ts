// ICS (RFC 5545), both ways (ARCHITECTURE.md §11):
//
//   · your private feed: tasks with a day, deadlines, time blocks and the
//     appointments you made here, for other calendar apps to subscribe to (an
//     address with a secret in it; only its hash is kept);
//   · read-only subscriptions to other calendars' ICS addresses (a school
//     calendar, a shared family one, a work calendar Google doesn't sync):
//     fetched every hour, their events kept like Google's, repeats expanded by
//     the same engine routines use (shared/recurrence), in the same window.
//
// Fetching an address you give is careful: https only (webcal: is https),
// public addresses only (the host's every address is checked, and again at
// each redirect, so the server can't be pointed at itself or its network),
// 5 MB at most, 20 seconds at most. The address is sealed at rest, since such
// addresses often carry a secret of their own.

import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Db } from '../db/db';
import type { Sealer } from '../crypto/seal';
import { addDays, type CivilDate, daysBetween, isRealDate } from '../../shared/time/civil';
import { civilOf, isValidZone, resolve } from '../../shared/time/zone';
import { fromRRule } from '../../shared/recurrence/rrule';
import { scheduleDates } from '../../shared/recurrence/expand';
import { newBatch } from '../activity/record';
import { followEvents } from './sync';

export class IcsError extends Error {}

// ── reading ──

export interface IcsTime { date: CivilDate; time: string | null; zone: string | null; utc: boolean }
export interface IcsEvent {
  uid: string; summary: string; description: string; location: string; status: string; transp: string;
  start: IcsTime; end: IcsTime | null; durationMs: number | null; rrule: string | null; exdates: IcsTime[]; recurrenceId: IcsTime | null;
}

/** Outlook's zone names, for the ones it commonly sends. */
const WINDOWS_ZONES: Record<string, string> = {
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles', 'GMT Standard Time': 'Europe/London', 'W. Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris', 'Central Europe Standard Time': 'Europe/Budapest', 'AUS Eastern Standard Time': 'Australia/Sydney',
  'Tokyo Standard Time': 'Asia/Tokyo', 'India Standard Time': 'Asia/Kolkata', 'China Standard Time': 'Asia/Shanghai', 'UTC': 'UTC',
};

const unescape = (v: string) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

function parseTime(value: string, params: Record<string, string>): IcsTime | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (!isRealDate(date)) return null;
  if (!m[4] || params.VALUE === 'DATE') return { date, time: null, zone: null, utc: false };
  const tzid = params.TZID?.replace(/^"|"$/g, '') ?? null;
  const zone = tzid ? (isValidZone(tzid) ? tzid : WINDOWS_ZONES[tzid] ?? null) : null;
  return { date, time: `${m[4]}:${m[5]}`, zone, utc: !!m[7] };
}

function parseDuration(v: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const ms = (((Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 24 + Number(m[4] ?? 0)) * 60 + Number(m[5] ?? 0)) * 60_000 + Number(m[6] ?? 0) * 1000;
  return m[1] === '-' ? -ms : ms;
}

/** A calendar's events (VEVENTs; alarms and the rest ignored). */
export function parseIcs(text: string): IcsEvent[] {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out: IcsEvent[] = [];
  let ev: Partial<IcsEvent> | null = null;
  let depth = 0;
  for (const line of lines) {
    if (!line) continue;
    const colon = (() => { let q = false; for (let i = 0; i < line.length; i++) { if (line[i] === '"') q = !q; else if (line[i] === ':' && !q) return i; } return -1; })();
    if (colon < 0) continue;
    const [rawName, ...rawParams] = line.slice(0, colon).split(';');
    const name = rawName!.toUpperCase();
    const value = line.slice(colon + 1);
    const params = Object.fromEntries(rawParams.map((p) => { const i = p.indexOf('='); return [p.slice(0, i).toUpperCase(), p.slice(i + 1)]; }));
    if (name === 'BEGIN') {
      if (value.toUpperCase() === 'VEVENT' && !ev) { ev = { exdates: [], summary: '', description: '', location: '', status: 'CONFIRMED', transp: 'OPAQUE', end: null, durationMs: null, rrule: null, recurrenceId: null }; depth = 0; }
      else if (ev) depth++;
      continue;
    }
    if (name === 'END') {
      if (ev && depth > 0) { depth--; continue; }
      if (ev && value.toUpperCase() === 'VEVENT') { if (ev.uid && ev.start) out.push(ev as IcsEvent); ev = null; }
      continue;
    }
    if (!ev || depth > 0) continue;
    switch (name) {
      case 'UID': ev.uid = value.trim().slice(0, 900); break;
      case 'SUMMARY': ev.summary = unescape(value).slice(0, 1000); break;
      case 'DESCRIPTION': ev.description = unescape(value).slice(0, 20000); break;
      case 'LOCATION': ev.location = unescape(value).slice(0, 1000); break;
      case 'STATUS': ev.status = value.trim().toUpperCase(); break;
      case 'TRANSP': ev.transp = value.trim().toUpperCase(); break;
      case 'DTSTART': ev.start = parseTime(value, params) ?? undefined; break;
      case 'DTEND': ev.end = parseTime(value, params); break;
      case 'DURATION': ev.durationMs = parseDuration(value); break;
      case 'RRULE': ev.rrule = value.trim(); break;
      case 'EXDATE': for (const v of value.split(',')) { const t = parseTime(v, params); if (t) ev.exdates!.push(t); } break;
      case 'RECURRENCE-ID': ev.recurrenceId = parseTime(value, params); break;
    }
  }
  return out;
}

// ── as rows, inside a window ──

export interface IcsRow {
  externalId: string; title: string; description: string; location: string; allDay: boolean;
  startAt: string | null; endAt: string | null; startDate: CivilDate | null; endDate: CivilDate | null; tz: string | null;
  status: 'confirmed' | 'tentative' | 'cancelled'; transparency: 'opaque' | 'transparent'; icalUid: string; recurringEventId: string | null; originalStart: string | null;
}

const MAX_ROWS = 5000;
const instantOf = (t: IcsTime, zone: string) => (t.utc ? new Date(Date.UTC(+t.date.slice(0, 4), +t.date.slice(5, 7) - 1, +t.date.slice(8, 10), +t.time!.slice(0, 2), +t.time!.slice(3, 5))) : resolve(t.date, t.time!, t.zone ?? zone));
const compact = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/**
 * Every event (and repeat) overlapping [from, to): one row each, by a stable id (the UID, and the repeat's original
 * start), so a refresh updates rows instead of adding them. A repeat pattern the engine can't read keeps its first date
 * only (counted in `unsupported`).
 */
export function icsRows(events: IcsEvent[], from: Date, to: Date, zone: string): { rows: IcsRow[]; unsupported: number } {
  const rows = new Map<string, IcsRow>();
  let unsupported = 0;
  const masters = new Map<string, IcsEvent>(), overrides: IcsEvent[] = [];
  for (const e of events) {
    if (e.recurrenceId) overrides.push(e);
    else if (!masters.has(e.uid)) masters.set(e.uid, e);
  }
  const make = (e: IcsEvent, startOverride: IcsTime | null, id: string, series: string | null, original: string | null): IcsRow | null => {
    const s = startOverride ?? e.start;
    const allDay = s.time === null;
    let row: IcsRow;
    const base = { externalId: id, title: e.summary || '(No title)', description: e.description, location: e.location, icalUid: e.uid, recurringEventId: series, originalStart: original,
      status: (e.status === 'CANCELLED' ? 'cancelled' : e.status === 'TENTATIVE' ? 'tentative' : 'confirmed') as IcsRow['status'], transparency: (e.transp === 'TRANSPARENT' ? 'transparent' : 'opaque') as IcsRow['transparency'] };
    if (allDay) {
      // the span of the master, moved with this repeat
      const days = e.end && e.end.time === null ? Math.max(1, daysBetween(e.start.date, e.end.date))
        : e.durationMs ? Math.max(1, Math.round(e.durationMs / 86_400_000)) : 1;
      row = { ...base, allDay: true, startAt: null, endAt: null, startDate: s.date, endDate: addDays(s.date, days), tz: null };
      if (!(row.startDate! < civilOf(to, zone).date && row.endDate! > civilOf(from, zone).date)) return null;
    } else {
      const start = instantOf(s, zone);
      const len = e.end && e.end.time !== null ? instantOf(e.end, zone).getTime() - instantOf(e.start, zone).getTime() : e.durationMs ?? 0;
      const end = new Date(start.getTime() + Math.max(0, len));
      if (!(start < to && end.getTime() >= from.getTime())) return null;
      row = { ...base, allDay: false, startAt: start.toISOString(), endAt: end.toISOString(), startDate: null, endDate: null, tz: s.zone ?? (s.utc ? 'UTC' : zone) };
    }
    return row;
  };
  const keyOf = (t: IcsTime) => (t.time === null ? t.date.replace(/-/g, '') : compact(instantOf(t, zone).toISOString()));

  for (const e of masters.values()) {
    if (rows.size >= MAX_ROWS) break;
    if (!e.rrule) { const r = make(e, null, e.uid, null, null); if (r) rows.set(r.externalId, r); continue; }
    const startZone = e.start.zone ?? (e.start.utc ? 'UTC' : zone);
    const local = e.start.time === null ? { date: e.start.date, time: null } : civilOf(instantOf(e.start, zone), startZone);
    let dates: CivilDate[] = [];
    try {
      const spec = fromRRule(e.rrule, { date: local.date, time: local.time });
      const last = civilOf(to, startZone).date;
      dates = scheduleDates(spec, spec.startDate, addDays(last, 1), 1);
      if (spec.count) dates = dates.slice(0, spec.count);
      // the series' own start is always its first occurrence (RFC 5545), even off-pattern
      if (!dates.includes(local.date)) dates.unshift(local.date);
    } catch { unsupported++; dates = [local.date]; }
    const ex = new Set(e.exdates.map(keyOf));
    for (const date of dates) {
      if (rows.size >= MAX_ROWS) break;
      const inst: IcsTime = local.time === null ? { date, time: null, zone: null, utc: false } : { date, time: local.time, zone: startZone, utc: false };
      const key = keyOf(inst);
      if (ex.has(key)) continue;
      const original = inst.time === null ? date : instantOf(inst, zone).toISOString();
      const r = make(e, inst, `${e.uid}_${key}`, e.uid, original);
      if (r) rows.set(r.externalId, r);
    }
  }
  // a repeat changed (or cancelled) on its own: it replaces that repeat
  for (const o of overrides) {
    const key = keyOf(o.recurrenceId!);
    const id = `${o.uid}_${key}`;
    const original = o.recurrenceId!.time === null ? o.recurrenceId!.date : instantOf(o.recurrenceId!, zone).toISOString();
    const r = make(o, null, id, o.uid, original);
    if (r) rows.set(id, r);
    else rows.delete(id);
  }
  return { rows: [...rows.values()], unsupported };
}

// ── fetching an address safely ──

const MAX_BYTES = 5 * 1024 * 1024;
export type Lookup = (host: string) => Promise<{ address: string }[]>;
const systemLookup: Lookup = (host) => dnsLookup(host, { all: true, verbatim: true });

/** A public internet address (not this machine, its network, link-local, carrier NAT, multicast or reserved ranges). */
export function isPublicIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32)
      || (a === 192 && (b === 168 || (b === 0 && ip.startsWith('192.0.0.')))) || (a === 198 && (b === 18 || b === 19)) || a >= 224);
  }
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return isPublicIp(mapped[1]!);
    return !(v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v) || v.startsWith('64:ff9b:') || v.startsWith('100::') || v.startsWith('2001:db8'));
  }
  return false;
}

export function icsAddress(input: string): URL {
  let u: URL;
  try { u = new URL(input.trim().replace(/^webcals?:\/\//i, 'https://')); } catch { throw new IcsError('That isn’t a web address.'); }
  if (u.protocol !== 'https:') throw new IcsError('Use an https:// (or webcal://) address.');
  if (u.username || u.password) throw new IcsError('Use an address without a name and password in it.');
  return u;
}

async function checkHost(u: URL, lookup: Lookup) {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [host] : (await lookup(host).catch(() => { throw new IcsError('That address’s server couldn’t be found.'); })).map((a) => a.address);
  if (!addrs.length || !addrs.every(isPublicIp)) throw new IcsError('That address points at a private network, which Ash Tasks won’t fetch.');
}

/** Fetch a calendar from an address: https, public, at most 5 MB, redirects checked the same way. */
export async function fetchIcs(address: string, deps: { fetch: typeof fetch; lookup?: Lookup }): Promise<string> {
  let u = icsAddress(address);
  for (let hop = 0; hop < 4; hop++) {
    await checkHost(u, deps.lookup ?? systemLookup);
    let res: Response;
    try {
      res = await deps.fetch(u.href, { redirect: 'manual', headers: { accept: 'text/calendar, */*;q=0.5' }, signal: AbortSignal.timeout(20_000) });
    } catch { throw new IcsError('That address didn’t answer.'); }
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get('location');
      if (!to) throw new IcsError('That address sent Ash Tasks somewhere it didn’t say.');
      u = icsAddress(new URL(to, u).href);
      continue;
    }
    if (!res.ok) throw new IcsError(`That address answered ${res.status}${res.status === 404 ? ' (not found)' : res.status === 401 || res.status === 403 ? ' (it needs a sign-in Ash Tasks doesn’t have)' : ''}.`);
    const reader = res.body?.getReader();
    if (!reader) throw new IcsError('That address sent nothing.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) { await reader.cancel(); throw new IcsError('That calendar is over 5 MB, too big to keep in step.'); }
      chunks.push(value);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new IcsError('That address didn’t send a calendar (an ICS file).');
    return text;
  }
  throw new IcsError('That address redirected too many times.');
}

// ── keeping a subscription in step ──

export interface IcsDeps { db: Db; seal: Sealer; fetch: typeof fetch; lookup?: Lookup; now: () => Date }
export const ICS_REFRESH_MINUTES = 60;
const DAY = 86_400_000;

/** Fetch, read and store one subscription's events; returns the ids of rows that changed (for tasks tied to them). */
export async function refreshIcs(d: IcsDeps, cal: { id: number; user_id: number; ics_url_sealed: string }): Promise<{ changed: number[]; unsupported: number }> {
  const now = d.now();
  const zone = (await d.db.one<{ tz: string }>(`SELECT current_tz AS tz FROM users WHERE id = $1`, [cal.user_id]))!.tz;
  const text = await fetchIcs(d.seal.unseal(cal.ics_url_sealed), d);
  const from = new Date(now.getTime() - 90 * DAY), to = new Date(now.getTime() + 400 * DAY);
  const { rows, unsupported } = icsRows(parseIcs(text), from, to, zone);
  const changed: number[] = [];
  const seen: string[] = [];
  for (const r of rows) {
    seen.push(r.externalId);
    const etag = createHash('sha256').update(JSON.stringify(r)).digest('base64url').slice(0, 27);
    const cur = await d.db.one<{ id: number; etag: string | null; deleted_at: string | null }>(`SELECT id, etag, deleted_at FROM events WHERE calendar_id = $1 AND external_id = $2`, [cal.id, r.externalId]);
    if (cur && cur.etag === etag && !cur.deleted_at) continue;
    const values = [r.title, r.description, r.location, r.allDay, r.startAt, r.endAt, r.startDate, r.endDate, r.tz, r.status, r.transparency, r.icalUid, r.recurringEventId, r.originalStart, etag];
    if (cur) {
      await d.db.query(`UPDATE events SET title = $2, description = $3, location = $4, all_day = $5, start_at = $6, end_at = $7, start_date = $8, end_date = $9, tz = $10, status = $11,
                          transparency = $12, ical_uid = $13, recurring_event_id = $14, original_start = $15, etag = $16, deleted_at = NULL WHERE id = $1`, [cur.id, ...values]);
      changed.push(Number(cur.id));
    } else {
      const ins = await d.db.one<{ id: number }>(
        `INSERT INTO events (user_id, calendar_id, external_id, title, description, location, all_day, start_at, end_at, start_date, end_date, tz, status, transparency,
                             ical_uid, recurring_event_id, original_start, etag)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) ON CONFLICT (calendar_id, external_id) DO NOTHING RETURNING id`,
        [cal.user_id, cal.id, r.externalId, ...values]);
      if (ins) changed.push(Number(ins.id));
    }
  }
  // gone from the calendar (within the window: what's older stays as it was)
  const gone = await d.db.query<{ id: number }>(
    `UPDATE events SET status = 'cancelled' WHERE calendar_id = $1 AND status <> 'cancelled' AND NOT (external_id = ANY($2::text[]))
       AND coalesce(end_at, end_date::timestamptz) >= $3 RETURNING id`, [cal.id, seen, from.toISOString()]);
  for (const g of gone) changed.push(Number(g.id));
  await d.db.query(`UPDATE calendars SET synced_at = $2, full_synced_at = $2, dirty_at = NULL, sync_error = $3 WHERE id = $1`,
    [cal.id, now.toISOString(), unsupported ? `${unsupported} repeating event${unsupported === 1 ? '' : 's'} use a pattern Ash Tasks can’t repeat; only the first date is shown.` : null]);
  return { changed, unsupported };
}

// ── your private feed ──

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const utc = (iso: string | Date) => compact(new Date(iso).toISOString());
const day = (d: CivilDate) => d.replace(/-/g, '');
/** Lines longer than 75 octets folded (RFC 5545 §3.1). */
function fold(line: string): string {
  const b = Buffer.from(line, 'utf8');
  if (b.length <= 75) return line;
  const out: string[] = [];
  let i = 0, first = true;
  while (i < b.length) {
    let n = Math.min(first ? 75 : 74, b.length - i);
    while (n > 0 && i + n < b.length && (b[i + n]! & 0xc0) === 0x80) n--; // never split a character
    out.push((first ? '' : ' ') + b.subarray(i, i + n).toString('utf8'));
    i += n; first = false;
  }
  return out.join('\r\n');
}

/** Your feed: open tasks with a day (and their deadlines), your time blocks, and the appointments you made here. Google's events aren't repeated (they're in Google). */
export async function buildFeed(db: Db, userId: number, now: Date): Promise<string> {
  const zone = (await db.one<{ tz: string }>(`SELECT current_tz AS tz FROM users WHERE id = $1`, [userId]))!.tz;
  const from = new Date(now.getTime() - 60 * DAY), to = new Date(now.getTime() + 400 * DAY);
  const fromDate = civilOf(from, zone).date, toDate = civilOf(to, zone).date;
  const stamp = utc(now);
  const ev: string[][] = [];
  const tasks = await db.query<{ id: number; title: string; description: string; scheduled_date: string | null; scheduled_time: string | null; duration_min: number | null; deadline_date: string | null; deadline_time: string | null }>(
    `SELECT id, title, description, to_char(scheduled_date, 'YYYY-MM-DD') AS scheduled_date, to_char(scheduled_time, 'HH24:MI') AS scheduled_time, duration_min,
            to_char(deadline_date, 'YYYY-MM-DD') AS deadline_date, to_char(deadline_time, 'HH24:MI') AS deadline_time
       FROM tasks WHERE user_id = $1 AND deleted_at IS NULL AND completed_at IS NULL AND status NOT IN ('canceled','skipped','missed','someday')
        AND ((scheduled_date BETWEEN $2 AND $3) OR (deadline_date BETWEEN $2 AND $3))`, [userId, fromDate, toDate]);
  for (const t of tasks) {
    if (t.scheduled_date && t.scheduled_date >= fromDate && t.scheduled_date <= toDate) {
      const when = t.scheduled_time
        ? [`DTSTART:${utc(resolve(t.scheduled_date, t.scheduled_time, zone))}`, ...(t.duration_min ? [`DURATION:PT${t.duration_min}M`] : [])]
        : [`DTSTART;VALUE=DATE:${day(t.scheduled_date)}`, `DTEND;VALUE=DATE:${day(addDays(t.scheduled_date, 1))}`];
      ev.push([`UID:task-${t.id}@ash-tasks`, ...when, `SUMMARY:${esc(t.title)}`, 'TRANSP:TRANSPARENT', 'CATEGORIES:Task', ...(t.description ? [`DESCRIPTION:${esc(t.description.slice(0, 2000))}`] : [])]);
    }
    if (t.deadline_date && t.deadline_date !== t.scheduled_date && t.deadline_date >= fromDate && t.deadline_date <= toDate) {
      const when = t.deadline_time ? [`DTSTART:${utc(resolve(t.deadline_date, t.deadline_time, zone))}`] : [`DTSTART;VALUE=DATE:${day(t.deadline_date)}`, `DTEND;VALUE=DATE:${day(addDays(t.deadline_date, 1))}`];
      ev.push([`UID:due-${t.id}@ash-tasks`, ...when, `SUMMARY:${esc(`Due: ${t.title}`)}`, 'TRANSP:TRANSPARENT', 'CATEGORIES:Deadline']);
    }
  }
  const blocks = await db.query<{ id: number; title: string; start_at: string; end_at: string }>(
    `SELECT b.id, t.title, b.start_at, b.end_at FROM time_blocks b JOIN tasks t ON t.id = b.task_id
      WHERE b.user_id = $1 AND b.deleted_at IS NULL AND t.deleted_at IS NULL AND b.end_at >= $2 AND b.start_at <= $3`, [userId, from.toISOString(), to.toISOString()]);
  for (const b of blocks) ev.push([`UID:block-${b.id}@ash-tasks`, `DTSTART:${utc(b.start_at)}`, `DTEND:${utc(b.end_at)}`, `SUMMARY:${esc(b.title)}`, 'TRANSP:OPAQUE', 'CATEGORIES:Time block']);
  const appts = await db.query<{ id: number; title: string; location: string; description: string; all_day: boolean; start_at: string | null; end_at: string | null; start_date: string | null; end_date: string | null; status: string }>(
    `SELECT e.id, e.title, e.location, e.description, e.all_day, e.start_at, e.end_at, to_char(e.start_date, 'YYYY-MM-DD') AS start_date, to_char(e.end_date, 'YYYY-MM-DD') AS end_date, e.status
       FROM events e JOIN calendars c ON c.id = e.calendar_id
      WHERE e.user_id = $1 AND c.source = 'local' AND e.deleted_at IS NULL AND e.status <> 'cancelled'
        AND ((e.all_day AND e.end_date >= $2 AND e.start_date <= $3) OR (NOT e.all_day AND e.end_at >= $4 AND e.start_at <= $5))`,
    [userId, fromDate, toDate, from.toISOString(), to.toISOString()]);
  for (const a of appts) {
    const when = a.all_day ? [`DTSTART;VALUE=DATE:${day(a.start_date!)}`, `DTEND;VALUE=DATE:${day(a.end_date!)}`] : [`DTSTART:${utc(a.start_at!)}`, `DTEND:${utc(a.end_at!)}`];
    ev.push([`UID:appt-${a.id}@ash-tasks`, ...when, `SUMMARY:${esc(a.title)}`, ...(a.location ? [`LOCATION:${esc(a.location)}`] : []), ...(a.description ? [`DESCRIPTION:${esc(a.description.slice(0, 2000))}`] : []), 'TRANSP:OPAQUE', 'CATEGORIES:Appointment']);
  }
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Ash Tasks//Calendar feed//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Ash Tasks', `X-WR-TIMEZONE:${zone}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT30M', 'X-PUBLISHED-TTL:PT30M'];
  for (const e of ev) lines.push('BEGIN:VEVENT', `DTSTAMP:${stamp}`, ...e, 'END:VEVENT');
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** Every subscription that's due (hourly, or marked by you): fetched, stored, and tied tasks followed. A failure is noted on the calendar and tried again in an hour. */
export async function syncIcsAll(d: IcsDeps): Promise<{ calendars: number; changed: number; failed: number }> {
  const now = d.now();
  const due = await d.db.query<{ id: number; user_id: number; ics_url_sealed: string }>(
    `SELECT id, user_id, ics_url_sealed FROM calendars WHERE source = 'ics' AND deleted_at IS NULL AND selected AND ics_url_sealed IS NOT NULL
        AND (dirty_at IS NOT NULL OR synced_at IS NULL OR synced_at < $1) ORDER BY synced_at NULLS FIRST, id LIMIT 20`,
    [new Date(now.getTime() - ICS_REFRESH_MINUTES * 60_000).toISOString()]);
  let changed = 0, failed = 0;
  for (const cal of due) {
    const r = await syncOneIcs(d, cal);
    if (r.error) failed++;
    changed += r.changed;
  }
  return { calendars: due.length, changed, failed };
}

/** One subscription now: its events, then the tasks tied to what changed. Never throws: a failure is kept on the calendar for you to see. */
export async function syncOneIcs(d: IcsDeps, cal: { id: number; user_id: number; ics_url_sealed: string }): Promise<{ changed: number; error: string | null }> {
  const now = d.now();
  try {
    const r = await refreshIcs(d, cal);
    const userId = Number(cal.user_id);
    await followEvents({ db: d.db, now: d.now, userId, ops: { db: d.db, userId, batchId: newBatch(), actor: 'sync', now } }, r.changed);
    return { changed: r.changed.length, error: null };
  } catch (err) {
    const message = err instanceof IcsError ? err.message : 'It couldn’t be updated just now; Ash Tasks tries again in an hour.';
    await d.db.query(`UPDATE calendars SET synced_at = $2, dirty_at = NULL, sync_error = $3 WHERE id = $1`, [cal.id, now.toISOString(), message]);
    return { changed: 0, error: message };
  }
}
