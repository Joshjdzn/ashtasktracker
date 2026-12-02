// Syncing a Google account (ARCHITECTURE.md §11). For each calendar you chose:
//
//   · the events are listed by series (singleEvents=false), with a sync
//     token, so each run fetches only what changed; Google expands each
//     recurring series itself (events.instances) inside the window Ash Tasks
//     keeps (90 days back to 400 ahead), moved, edited and cancelled
//     repeats included, so nothing depends on expanding an endless series;
//   · a token Google no longer accepts (410) means a full listing, which also
//     finds what was deleted meanwhile; each event keeps its row (by Google's
//     id), so links survive and nothing is duplicated;
//   · an unchanged event (same etag) is never written again;
//   · the Ash Tasks calendar's own events are your time blocks: a block moved
//     or deleted in Google is moved or deleted here (the task never is), and
//     one changed in both places at once is a conflict for you to settle.
//
// After the account's calendars are done, tasks tied to changed events follow
// their links (an event moved to another calendar takes its links with it).
// Failures: rate limits and outages back off (Google's Retry-After honoured),
// a revoked or expired grant asks you to connect again, once.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Config } from '../config';
import type { Db } from '../db/db';
import type { Sealer } from '../crypto/seal';
import { newBatch } from '../activity/record';
import { writeWithHistory } from '../activity/undo';
import type { OpCtx } from '../ops/handlers';
import { type GCalendar, type GEvent, GoogleClient, GoogleError, loadAccount } from './google';
import { propagateEvent, softDelete } from './propagate';
import { loadEvents, loadLinks } from './load';
import { loadTasks } from '../tasks/load';
import { decide } from '../../shared/calendar/links';
import { civilOf, resolve } from '../../shared/time/zone';
import { parts } from '../../shared/time/civil';
import { loadNotifySettings } from '../notify/settings';
import { pushBlocks } from './push';

export interface SyncDeps { db: Db; config: Config; seal: Sealer; fetch: typeof fetch; now: () => Date }

const DAY = 86_400_000;
export const WINDOW_BACK_DAYS = 90;
export const WINDOW_AHEAD_DAYS = 400;
/** polling: a calendar not pushed to us is checked this often */
export const POLL_MINUTES = 10;
/** the calendar list (names, colours, new and removed calendars) is refreshed this often */
const LIST_HOURS = 6;
export const WRITE_MARKER = 'ash-tasks:time-blocks';
const BLOCK_PROP = 'ashBlock';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// ── an event as a row ──

interface EventCols {
  title: string; description: string; location: string; all_day: boolean; start_at: string | null; end_at: string | null; start_date: string | null; end_date: string | null;
  tz: string | null; status: string; transparency: string; ical_uid: string | null; recurring_event_id: string | null; original_start: string | null; html_link: string | null;
  etag: string | null; remote_updated_at: string | null;
}
function colsOf(g: GEvent, calTz: string | null): EventCols | null {
  const allDay = !!g.start?.date;
  if (!allDay && (!g.start?.dateTime || !g.end?.dateTime)) return null;
  if (allDay && (!g.start?.date || !g.end?.date)) return null;
  return {
    title: (g.summary ?? '').slice(0, 1000), description: (g.description ?? '').slice(0, 20000), location: (g.location ?? '').slice(0, 1000), all_day: allDay,
    start_at: allDay ? null : new Date(g.start!.dateTime!).toISOString(), end_at: allDay ? null : new Date(g.end!.dateTime!).toISOString(),
    start_date: allDay ? g.start!.date! : null, end_date: allDay ? (g.end!.date! > g.start!.date! ? g.end!.date! : addDay(g.start!.date!)) : null,
    tz: g.start?.timeZone ?? calTz, status: g.status ?? 'confirmed', transparency: g.transparency ?? 'opaque', ical_uid: g.iCalUID ?? null,
    recurring_event_id: g.recurringEventId ?? null, original_start: g.originalStartTime?.dateTime ?? g.originalStartTime?.date ?? null, html_link: g.htmlLink && /^https:\/\//.test(g.htmlLink) ? g.htmlLink.slice(0, 2000) : null,
    etag: g.etag ?? null, remote_updated_at: g.updated ?? null,
  };
}
const addDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + DAY).toISOString().slice(0, 10);

interface Ctx { d: SyncDeps; client: GoogleClient; userId: number; email: string; changed: Set<number>; ops: OpCtx }

/** Insert or update one event; returns its id, and notes it as changed when its times or status did. Nothing is written when its etag is the same. */
async function upsert(c: Ctx, calId: number, calTz: string | null, g: GEvent): Promise<number | null> {
  const cols = colsOf(g, calTz);
  const cur = await c.d.db.one<{ id: number; etag: string | null; deleted_at: string | null; start_at: string | null; end_at: string | null; start_date: string | null; end_date: string | null; status: string }>(
    `SELECT id, etag, deleted_at, start_at, end_at, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, status
       FROM events WHERE calendar_id = $1 AND external_id = $2`, [calId, g.id]);
  if (!cols) {
    // a cancelled repeat carries no times: it's marked cancelled where it's known
    if (cur && g.status === 'cancelled' && cur.status !== 'cancelled') { await c.d.db.query(`UPDATE events SET status = 'cancelled', etag = $2 WHERE id = $1`, [cur.id, g.etag ?? null]); c.changed.add(cur.id); }
    return cur?.id ?? null;
  }
  if (cur && cur.etag && cur.etag === cols.etag && !cur.deleted_at) return cur.id;
  const values = [cols.title, cols.description, cols.location, cols.all_day, cols.start_at, cols.end_at, cols.start_date, cols.end_date, cols.tz, cols.status, cols.transparency,
    cols.ical_uid, cols.recurring_event_id, cols.original_start, cols.html_link, cols.etag, cols.remote_updated_at];
  if (cur) {
    await c.d.db.query(
      `UPDATE events SET title = $2, description = $3, location = $4, all_day = $5, start_at = $6, end_at = $7, start_date = $8, end_date = $9, tz = $10, status = $11,
                         transparency = $12, ical_uid = $13, recurring_event_id = $14, original_start = $15, html_link = $16, etag = $17, remote_updated_at = $18, deleted_at = NULL
        WHERE id = $1`, [cur.id, ...values]);
    const iso = (v: string | null) => (v ? new Date(v).toISOString() : null);
    if (iso(cur.start_at) !== cols.start_at || iso(cur.end_at) !== cols.end_at || cur.start_date !== cols.start_date || cur.end_date !== cols.end_date || cur.status !== cols.status || cur.deleted_at) c.changed.add(cur.id);
    return cur.id;
  }
  const row = await c.d.db.one<{ id: number }>(
    `INSERT INTO events (user_id, calendar_id, external_id, title, description, location, all_day, start_at, end_at, start_date, end_date, tz, status, transparency,
                         ical_uid, recurring_event_id, original_start, html_link, etag, remote_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
     ON CONFLICT (calendar_id, external_id) DO NOTHING RETURNING id`, [c.userId, calId, g.id, ...values]);
  if (row) c.changed.add(row.id);
  return row?.id ?? null;
}

/** Cancel the rows Google says are gone: an event, or a whole series and its repeats. */
async function cancel(c: Ctx, calId: number, externalId: string, series: boolean) {
  const rows = await c.d.db.query<{ id: number }>(
    `UPDATE events SET status = 'cancelled' WHERE calendar_id = $1 AND (external_id = $2 ${series ? 'OR recurring_event_id = $2' : ''}) AND status <> 'cancelled' RETURNING id`, [calId, externalId]);
  for (const r of rows) c.changed.add(r.id);
}

/** A recurring series' repeats in [from, to), as Google expands them; repeats it no longer has there are cancelled. */
async function expand(c: Ctx, calId: number, calExt: string, calTz: string | null, masterId: string, from: Date, to: Date) {
  const items = await c.client.instances(calExt, masterId, from.toISOString(), to.toISOString());
  const seen: string[] = [];
  for (const g of items) {
    seen.push(g.id);
    if (g.status === 'cancelled' && !colsOf(g, calTz)) { await cancel(c, calId, g.id, false); continue; }
    await upsert(c, calId, calTz, { ...g, recurringEventId: g.recurringEventId ?? masterId });
  }
  const gone = await c.d.db.query<{ id: number }>(
    `UPDATE events SET status = 'cancelled'
      WHERE calendar_id = $1 AND recurring_event_id = $2 AND status <> 'cancelled' AND NOT (external_id = ANY($3::text[]))
        AND coalesce(start_at, start_date::timestamptz) >= $4 AND coalesce(start_at, start_date::timestamptz) < $5 RETURNING id`,
    [calId, masterId, seen, from.toISOString(), to.toISOString()]);
  for (const r of gone) c.changed.add(r.id);
  await c.d.db.query(`INSERT INTO event_series (calendar_id, series_id, expanded_until) VALUES ($1, $2, $3)
                      ON CONFLICT (calendar_id, series_id) DO UPDATE SET expanded_until = greatest(event_series.expanded_until, $3)`, [calId, masterId, to.toISOString()]);
}

/** Does a series have repeats in the window at all? (Its UNTIL before the window, or its start after it: no call needed.) */
function seriesInWindow(g: GEvent, from: Date, to: Date): boolean {
  const start = Date.parse(g.start?.dateTime ?? `${g.start?.date ?? ''}T00:00:00Z`);
  if (Number.isFinite(start) && start >= to.getTime()) return false;
  const until = (g.recurrence ?? []).map((r) => /UNTIL=(\d{4})(\d{2})(\d{2})/.exec(r)).find(Boolean);
  if (until && Date.parse(`${until[1]}-${until[2]}-${until[3]}T23:59:59Z`) < from.getTime()) return false;
  return true;
}

// ── time blocks: the Ash Tasks calendar's own events ──

async function blockFromGoogle(c: Ctx, calId: number, g: GEvent) {
  const key = g.extendedProperties?.private?.[BLOCK_PROP];
  if (!key) return;
  const b = await c.d.db.one<{ id: number; remote_state: string; remote_etag: string | null; remote_start: string | null; remote_end: string | null; deleted_at: string | null;
    start_at: string; end_at: string; task_id: number }>(
    `SELECT id, remote_state, remote_etag, remote_start, remote_end, deleted_at, start_at, end_at, task_id FROM time_blocks
      WHERE user_id = $1 AND (client_key::text = $2 OR id::text = $2)`, [c.userId, key]);
  const cols = colsOf(g, null);
  if (!b) {
    // not here (a restore went back past it): kept if its task still is, otherwise taken out of the Ash Tasks calendar
    const taskRef = g.extendedProperties?.private?.ashTask;
    const task = taskRef ? await c.d.db.one<{ id: number }>(`SELECT id FROM tasks WHERE id::text = $1 AND user_id = $2 AND deleted_at IS NULL`, [taskRef, c.userId]) : null;
    if (g.status === 'cancelled') return;
    if (task && cols?.start_at && cols.end_at && /^[0-9a-f-]{36}$/.test(key)) {
      await c.d.db.query(`INSERT INTO time_blocks (user_id, client_key, task_id, start_at, end_at, remote_state, remote_id, remote_etag, remote_start, remote_end)
                          VALUES ($1, $2, $3, $4, $5, 'synced', $6, $7, $4, $5) ON CONFLICT (user_id, client_key) DO NOTHING`,
        [c.userId, key, task.id, cols.start_at, cols.end_at, g.id, g.etag ?? null]);
    } else {
      const cal = await c.d.db.one<{ external_id: string }>(`SELECT external_id FROM calendars WHERE id = $1`, [calId]);
      await c.client.deleteEvent(cal!.external_id, g.id).catch((err) => { if (!(err instanceof GoogleError && err.kind === 'not_found')) throw err; });
    }
    return;
  }
  if (b.remote_etag && g.etag === b.remote_etag) return; // our own write, coming back
  if (g.status === 'cancelled') {
    // deleted in Google: the block goes (never the task); unless it was changed here meanwhile, then it's made again
    if (b.remote_state === 'pending' && !b.deleted_at) { await c.d.db.query(`UPDATE time_blocks SET remote_id = NULL, remote_etag = NULL WHERE id = $1`, [b.id]); return; }
    if (!b.deleted_at) await softDelete(c.ops, 'block', b.id);
    await c.d.db.query(`UPDATE time_blocks SET remote_state = 'none', remote_id = NULL, remote_etag = NULL WHERE id = $1`, [b.id]);
    return;
  }
  if (!cols?.start_at || !cols.end_at) return;
  if (b.remote_state === 'pending') {
    // Google has what was last written there (only its version moved on), or already has your new times (a write whose
    // answer was lost), or the block is going: nothing to settle, so the write goes ahead against Google's current version
    const same = (x: string | null, y: string | null) => !!x && !!y && Date.parse(x) === Date.parse(y);
    if (b.deleted_at || (same(cols.start_at, b.remote_start) && same(cols.end_at, b.remote_end)) || (same(cols.start_at, b.start_at) && same(cols.end_at, b.end_at))) {
      await c.d.db.query(`UPDATE time_blocks SET remote_id = $2, remote_etag = $3 WHERE id = $1`, [b.id, g.id, g.etag ?? null]);
      return;
    }
    // changed here and in Google at once: kept as a conflict for you to settle (Google's times saved beside yours)
    await c.d.db.query(`UPDATE time_blocks SET remote_state = 'conflict', remote_start = $2, remote_end = $3, remote_etag = $4, remote_id = $5 WHERE id = $1`,
      [b.id, cols.start_at, cols.end_at, g.etag ?? null, g.id]);
    return;
  }
  if (Date.parse(b.start_at) !== Date.parse(cols.start_at) || Date.parse(b.end_at) !== Date.parse(cols.end_at)) {
    await writeWithHistory(c.d.db, { userId: c.userId, actor: 'sync', batchId: c.ops.batchId, at: c.ops.now, entity: 'block', id: b.id, values: { start_at: cols.start_at, end_at: cols.end_at } });
  }
  await c.d.db.query(`UPDATE time_blocks SET remote_state = 'synced', remote_id = $2, remote_etag = $3, remote_start = $4, remote_end = $5, remote_error = NULL WHERE id = $1`,
    [b.id, g.id, g.etag ?? null, cols.start_at, cols.end_at]);
}

// ── a calendar ──

async function syncCalendar(c: Ctx, cal: { id: number; external_id: string; tz: string | null; sync_token: string | null; is_write_target: boolean }) {
  const now = c.d.now();
  const from = new Date(now.getTime() - WINDOW_BACK_DAYS * DAY), to = new Date(now.getTime() + WINDOW_AHEAD_DAYS * DAY);
  let token = cal.sync_token;
  let full = !token;
  const seen = new Set<string>();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      let pageToken: string | null = null;
      let next: string | undefined;
      do {
        const page = await c.client.listEvents(cal.external_id, { syncToken: full ? null : token, pageToken });
        for (const g of page.items ?? []) {
          seen.add(g.id);
          if (cal.is_write_target && g.extendedProperties?.private?.[BLOCK_PROP]) { await blockFromGoogle(c, cal.id, g); continue; }
          if (g.status === 'cancelled') { await cancel(c, cal.id, g.id, !g.recurringEventId); continue; }
          if (g.recurrence?.length) { if (seriesInWindow(g, from, to)) await expand(c, cal.id, cal.external_id, cal.tz, g.id, from, to); continue; }
          const end = Date.parse(g.end?.dateTime ?? `${g.end?.date ?? '1970-01-01'}T00:00:00Z`);
          const known = await c.d.db.one(`SELECT 1 FROM events WHERE calendar_id = $1 AND external_id = $2`, [cal.id, g.id]);
          if (end >= from.getTime() || known) await upsert(c, cal.id, cal.tz, g);
        }
        pageToken = page.nextPageToken ?? null;
        next = page.nextSyncToken;
      } while (pageToken);
      if (full) {
        // a full listing: anything Google no longer has (deleted while we weren't looking) is cancelled here, by id
        const gone = await c.d.db.query<{ id: number }>(
          `UPDATE events SET status = 'cancelled' WHERE calendar_id = $1 AND status <> 'cancelled' AND external_id IS NOT NULL
             AND NOT (external_id = ANY($2::text[])) AND NOT (coalesce(recurring_event_id, '') = ANY($2::text[])) RETURNING id`, [cal.id, [...seen]]);
        for (const r of gone) c.changed.add(r.id);
      }
      await c.d.db.query(`UPDATE calendars SET sync_token = $2, synced_at = $3, ${full ? 'full_synced_at = $3,' : ''} sync_error = NULL, dirty_at = NULL WHERE id = $1`,
        [cal.id, next ?? token, now.toISOString()]);
      return;
    } catch (err) {
      if (err instanceof GoogleError && err.kind === 'gone' && !full) { full = true; token = null; seen.clear(); continue; }
      throw err;
    }
  }
}

/** Repeats further ahead as time passes: each series is fetched again once its window's end comes within a week. */
async function extendSeries(c: Ctx, cal: { id: number; external_id: string; tz: string | null }) {
  const now = c.d.now();
  const to = new Date(now.getTime() + WINDOW_AHEAD_DAYS * DAY);
  const due = await c.d.db.query<{ series_id: string; expanded_until: string }>(
    `SELECT series_id, expanded_until FROM event_series WHERE calendar_id = $1 AND expanded_until < $2 LIMIT 50`, [cal.id, new Date(to.getTime() - 7 * DAY).toISOString()]);
  for (const s of due) await expand(c, cal.id, cal.external_id, cal.tz, s.series_id, new Date(s.expanded_until), to);
}

// ── the account's calendars ──

/** The calendar list: names, colours, new calendars (not synced until you choose them), and removed ones. */
export async function refreshCalendars(d: SyncDeps, client: GoogleClient, userId: number, email: string): Promise<GCalendar[]> {
  const list = await client.listCalendars();
  for (const g of list) {
    const name = (g.summaryOverride ?? g.summary ?? 'Calendar').slice(0, 200);
    await d.db.query(
      `INSERT INTO calendars (user_id, source, account_email, external_id, name, color, tz, access_role, selected, shown, counts_as_busy)
       VALUES ($1, 'google', $2, $3, $4, $5, $6, $7, $8, true, $9)
       ON CONFLICT (user_id, account_email, external_id) WHERE source = 'google'
       DO UPDATE SET name = $4, color = coalesce(calendars.color, $5), tz = $6, access_role = $7, deleted_at = NULL`,
      [userId, email, g.id, name, g.backgroundColor ?? null, g.timeZone ?? null, g.accessRole ?? null, !!g.primary, g.accessRole === 'owner' || g.accessRole === 'writer']);
  }
  // gone from your list in Google: no longer synced or shown (their events stay, so links keep them)
  await d.db.query(`UPDATE calendars SET deleted_at = $3, selected = false, sync_token = NULL WHERE user_id = $1 AND source = 'google' AND account_email = $2 AND deleted_at IS NULL
                      AND NOT (external_id = ANY($4::text[]))`, [userId, email, d.now().toISOString(), list.map((g) => g.id)]);
  await d.db.query(`UPDATE calendar_accounts SET listed_at = $3 WHERE user_id = $1 AND account_email = $2`, [userId, email, d.now().toISOString()]);
  return list;
}

/** Ash Tasks' own calendar, for time blocks: the one it made (found again by its marker), or a new one. */
export async function ensureWriteCalendar(d: SyncDeps, client: GoogleClient, userId: number, email: string, list: GCalendar[] | null): Promise<number | null> {
  if (!client.account.scopes.some((s) => s.endsWith('calendar.app.created'))) return null;
  const cur = await d.db.one<{ id: number; external_id: string }>(
    `SELECT id, external_id FROM calendars WHERE user_id = $1 AND source = 'google' AND account_email = $2 AND is_write_target AND deleted_at IS NULL`, [userId, email]);
  if (cur && (!list || list.some((g) => g.id === cur.external_id))) return cur.id;
  const found = (list ?? []).find((g) => (g.description ?? '').includes(WRITE_MARKER));
  const tz = (await d.db.one<{ tz: string }>(`SELECT current_tz AS tz FROM users WHERE id = $1`, [userId]))!.tz;
  const g = found ?? await client.insertCalendar('Ash Tasks', `Time you’ve set aside for tasks in Ash Tasks. (${WRITE_MARKER})`, tz);
  await d.db.query(`UPDATE calendars SET is_write_target = false WHERE user_id = $1 AND is_write_target`, [userId]);
  const row = await d.db.one<{ id: number }>(
    `INSERT INTO calendars (user_id, source, account_email, external_id, name, tz, access_role, selected, shown, counts_as_busy, is_write_target)
     VALUES ($1, 'google', $2, $3, 'Ash Tasks', $4, 'owner', true, true, false, true)
     ON CONFLICT (user_id, account_email, external_id) WHERE source = 'google' DO UPDATE SET is_write_target = true, selected = true, deleted_at = NULL RETURNING id`,
    [userId, email, g.id, tz]);
  // a new calendar to write to: every block goes there (again), found by its marker if it's already there
  await d.db.query(`UPDATE time_blocks SET remote_state = 'pending', remote_id = CASE WHEN $2 THEN remote_id ELSE NULL END, remote_etag = NULL, next_attempt_at = now(), attempts = 0
                     WHERE user_id = $1 AND deleted_at IS NULL AND remote_state <> 'conflict'`, [userId, !!found]);
  return row!.id;
}

/** Push to us when a calendar changes (an https address is needed; without one, polling every 10 minutes). */
async function ensureWatch(c: Ctx, cal: { id: number; external_id: string; watch_channel_id: string | null; watch_resource_id: string | null; watch_expires_at: string | null }) {
  const base = c.d.config.publicUrl;
  if (!base || !base.startsWith('https://')) return;
  const now = c.d.now().getTime();
  if (cal.watch_channel_id && cal.watch_expires_at && Date.parse(cal.watch_expires_at) > now + DAY) return;
  if (cal.watch_channel_id && cal.watch_resource_id) await c.client.stopChannel(cal.watch_channel_id, cal.watch_resource_id).catch(() => undefined);
  const id = randomUUID(), token = randomBytes(24).toString('base64url');
  const r = await c.client.watch(cal.external_id, { id, token, address: `${base.replace(/\/+$/, '')}/hooks/google/calendar` });
  await c.d.db.query(`UPDATE calendars SET watch_channel_id = $2, watch_token_hash = $3, watch_resource_id = $4, watch_expires_at = $5 WHERE id = $1`,
    [cal.id, id, sha(token), r.resourceId, r.expiration ? new Date(Number(r.expiration)).toISOString() : new Date(now + 7 * DAY).toISOString()]);
}

/** A push from Google: the channel's token checked (its hash, in constant time); the calendar is synced on the next run. */
export async function onPush(db: Db, h: { channelId?: string; token?: string; resourceId?: string }): Promise<boolean> {
  if (!h.channelId || !h.token || !/^[0-9a-f-]{36}$/.test(h.channelId)) return false;
  const cal = await db.one<{ id: number; watch_token_hash: string | null; watch_resource_id: string | null }>(
    `SELECT id, watch_token_hash, watch_resource_id FROM calendars WHERE watch_channel_id = $1`, [h.channelId]);
  if (!cal?.watch_token_hash) return false;
  const a = Buffer.from(cal.watch_token_hash, 'hex'), b = Buffer.from(sha(h.token), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b) || (cal.watch_resource_id && h.resourceId && h.resourceId !== cal.watch_resource_id)) return false;
  await db.query(`UPDATE calendars SET dirty_at = now() WHERE id = $1`, [cal.id]);
  return true;
}

// ── after a sync: tasks tied to what changed ──

async function followChanges(c: Ctx) {
  await followEvents({ db: c.d.db, now: c.d.now, userId: c.userId, ops: c.ops }, c.changed);
}

/** After any calendar's events changed (Google's, or a subscription's): tasks tied to them follow their links, and you're told once. */
export async function followEvents(x: { db: Db; now: () => Date; userId: number; ops: OpCtx }, changed: Iterable<number>) {
  for (const id of changed) {
    const ev = await x.db.one<{ id: number; status: string; ical_uid: string | null; calendar_id: number }>(`SELECT id, status, ical_uid, calendar_id FROM events WHERE id = $1`, [id]);
    if (!ev) continue;
    let target = ev.id;
    // gone from one calendar but in another (an event moved between calendars): its links go with it
    if (ev.status === 'cancelled' && ev.ical_uid) {
      const twin = await x.db.one<{ id: number }>(
        `SELECT id FROM events WHERE user_id = $1 AND ical_uid = $2 AND id <> $3 AND status <> 'cancelled' AND deleted_at IS NULL AND recurring_event_id IS NOT DISTINCT FROM (SELECT recurring_event_id FROM events WHERE id = $3)
          ORDER BY updated_at DESC LIMIT 1`, [x.userId, ev.ical_uid, ev.id]);
      if (twin) {
        const moved = await x.db.query<{ id: number }>(`UPDATE task_event_links SET event_id = $2 WHERE event_id = $1 AND deleted_at IS NULL RETURNING id`, [ev.id, twin.id]);
        if (moved.length) target = twin.id;
      }
    }
    const touched = await propagateEvent(x.ops, target);
    await noticeChange(x, target, touched.tasks);
  }
}

async function noticeChange(c: { db: Db; now: () => Date; userId: number }, eventId: number, moved: number[]) {
  const [ev] = await loadEvents(c.db, c.userId, 'id = $2', [eventId]);
  if (!ev || !ev.isAppointment) return;
  const zone = (await c.db.one<{ tz: string }>(`SELECT current_tz AS tz FROM users WHERE id = $1`, [c.userId]))!.tz;
  const links = await loadLinks(c.db, c.userId, 'l.event_id = $2 AND l.deleted_at IS NULL', [eventId]);
  const asks: string[] = [];
  for (const l of links) {
    const [t] = await loadTasks(c.db, c.userId, 'id = $2', [l.taskId]);
    if (!t) continue;
    const d = decide(l, t, ev, zone);
    if ((d.kind === 'move' && !d.auto) || (d.kind === 'cancelled' && d.action === 'ask')) asks.push(t.title);
  }
  const movedTitles = moved.length ? (await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [moved])).map((t) => t.title) : [];
  if (!asks.length && !movedTitles.length) return;
  const gone = ev.status === 'cancelled' || !!ev.deletedAt;
  const when = ev.allDay ? `${ev.startDate}` : ev.startAt!;
  const at = ev.allDay ? civilOf(resolve(ev.startDate!, '12:00', zone), zone) : civilOf(new Date(ev.startAt!), zone);
  const { y, m, d } = parts(at.date);
  const dayText = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const whenText = ev.allDay ? `to ${dayText}` : `to ${dayText}, ${new Date(ev.startAt!).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone }).replace(':00', '')}`;
  const body = [movedTitles.length ? `Moved with it: ${movedTitles.join(', ')}.` : '', asks.length ? `Yours to decide: ${asks.join(', ')}.` : ''].filter(Boolean).join(' ');
  const s = await loadNotifySettings(c.db, c.userId);
  await c.db.query(
    `INSERT INTO notifications (user_id, dedupe_key, category, planned, priority, title, body, link, subject_ids, channels, fire_at)
     VALUES ($1, $2, 'reminder', false, 'normal', $3, $4, $5, '{}', $6, $7) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
    [c.userId, `apptchange:${eventId}:${gone ? 'cancelled' : when}`, (gone ? `${ev.title} was cancelled` : `${ev.title} moved ${whenText}`).slice(0, 300), body.slice(0, 2000),
      `/calendar?view=day&date=${at.date}`, s.channels.reminder, c.now().toISOString()]);
}

/** Sync one account: its calendar list now and then, each chosen calendar when due (or pushed), series further ahead, your blocks out. */
export async function syncAccount(d: SyncDeps, accountId: number, opts: { force?: boolean } = {}): Promise<{ status: string; changed: number; error?: string }> {
  const db = d.db;
  const acc = await db.one<{ user_id: number; account_email: string; status: string; listed_at: string | null; failures: number; next_attempt_at: string | null }>(
    `SELECT user_id, account_email, status, listed_at, failures, next_attempt_at FROM calendar_accounts WHERE id = $1`, [accountId]);
  if (!acc || acc.status === 'needs_reauth' || acc.status === 'disconnected' || !d.config.google) return { status: 'skipped', changed: 0 };
  const now = d.now();
  if (!opts.force && acc.next_attempt_at && Date.parse(acc.next_attempt_at) > now.getTime()) return { status: 'waiting', changed: 0 };
  const account = await loadAccount(db, d.seal, accountId);
  const client = new GoogleClient(db, d.config.google, d.seal, account!, d.fetch, d.now);
  const userId = Number(acc.user_id);
  const c: Ctx = { d, client, userId, email: acc.account_email, changed: new Set(), ops: { db, userId, batchId: newBatch(), actor: 'sync', now } };
  try {
    let list: GCalendar[] | null = null;
    if (opts.force || !acc.listed_at || Date.parse(acc.listed_at) < now.getTime() - LIST_HOURS * 3_600_000) list = await refreshCalendars(d, client, userId, acc.account_email);
    await ensureWriteCalendar(d, client, userId, acc.account_email, list);
    const cals = await db.query<{ id: number; external_id: string; tz: string | null; sync_token: string | null; is_write_target: boolean; synced_at: string | null; dirty_at: string | null;
      watch_channel_id: string | null; watch_resource_id: string | null; watch_expires_at: string | null }>(
      `SELECT id, external_id, tz, sync_token, is_write_target, synced_at, dirty_at, watch_channel_id, watch_resource_id, watch_expires_at
         FROM calendars WHERE user_id = $1 AND source = 'google' AND account_email = $2 AND selected AND deleted_at IS NULL ORDER BY is_write_target DESC, id`, [userId, acc.account_email]);
    for (const cal of cals) {
      const due = opts.force || !cal.sync_token || !!cal.dirty_at || !cal.synced_at || Date.parse(cal.synced_at) < now.getTime() - POLL_MINUTES * 60_000;
      if (due) await syncCalendar(c, cal);
      await extendSeries(c, cal);
      await ensureWatch(c, cal).catch((err) => db.query(`UPDATE calendars SET sync_error = $2 WHERE id = $1`, [cal.id, `Push updates aren’t on (${(err as Error).message}); checking every ${POLL_MINUTES} minutes.`.slice(0, 300)]));
    }
    await followChanges(c);
    await pushBlocks(d, client, userId, acc.account_email);
    await db.query(`UPDATE calendar_accounts SET status = 'connected', failures = 0, next_attempt_at = NULL, last_error = NULL WHERE id = $1`, [accountId]);
    return { status: 'ok', changed: c.changed.size };
  } catch (err) {
    await followChanges(c).catch(() => undefined);
    const e = err instanceof GoogleError ? err : new GoogleError('unavailable', (err as Error).message);
    if (e.kind === 'needs_reauth') {
      await db.query(`UPDATE calendar_accounts SET status = 'needs_reauth', last_error = $2, last_error_at = $3 WHERE id = $1`, [accountId, e.message, now.toISOString()]);
      await db.query(`INSERT INTO notifications (user_id, dedupe_key, category, planned, priority, title, body, link, channels, fire_at)
                      VALUES ($1, $2, 'system', false, 'high', 'Reconnect Google Calendar', $3, '/settings/calendar', ARRAY['bell','push'], $4)
                      ON CONFLICT (user_id, dedupe_key) DO NOTHING`, [userId, `system:google-reauth:${accountId}:${now.toISOString().slice(0, 10)}`,
        'Google stopped accepting Ash Tasks’ access, so your calendar isn’t updating. Connect it again in Settings → Calendar.', now.toISOString()]);
      return { status: 'needs_reauth', changed: c.changed.size, error: e.message };
    }
    const failures = acc.failures + 1;
    const wait = Math.max(e.retryAfterSec ?? 0, Math.min(3600, 60 * 2 ** Math.min(failures - 1, 6)));
    await db.query(`UPDATE calendar_accounts SET status = $5, failures = $2, next_attempt_at = $3, last_error = $4, last_error_at = $6 WHERE id = $1`,
      [accountId, failures, new Date(now.getTime() + wait * 1000).toISOString(), e.message, e.kind === 'refused' ? 'error' : 'connected', now.toISOString()]);
    return { status: e.kind, changed: c.changed.size, error: e.message };
  }
}

/** Every connected account that's due (the job, each minute; its own lock keeps runs apart). */
export async function syncAll(d: SyncDeps): Promise<{ accounts: number; changed: number }> {
  if (!d.config.google) return { accounts: 0, changed: 0 };
  const accounts = await d.db.query<{ id: number }>(`SELECT id FROM calendar_accounts WHERE status IN ('connected','error') ORDER BY id`);
  let changed = 0;
  for (const a of accounts) changed += (await syncAccount(d, Number(a.id))).changed;
  return { accounts: accounts.length, changed };
}
