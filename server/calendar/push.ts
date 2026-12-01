// Time blocks out to the Ash Tasks calendar in Google (and only there): made,
// moved and removed as you change them here. Each write is checked against
// the copy Google had (If-Match), so a block changed in Google meanwhile is
// never overwritten: it becomes a conflict for you to settle. A new block is
// looked for first by the private marker it carries, so a retry or a restore
// never makes a second copy. Failures are retried with backoff and shown.

import type { SyncDeps } from './sync';
import { type GEvent, type GoogleClient, GoogleError } from './google';

const MAX_ATTEMPTS = 8;

interface BlockRow {
  id: number; client_key: string | null; task_id: number; start_at: string; end_at: string; deleted_at: string | null; remote_id: string | null; remote_etag: string | null;
  remote_start: string | null; remote_end: string | null; attempts: number; title: string; task_gone: boolean;
}

/** Write every block waiting to go to Google (a few at a time; the next run carries on). */
export async function pushBlocks(d: SyncDeps, client: GoogleClient, userId: number, email: string, limit = 25): Promise<{ written: number; failed: number }> {
  const target = await d.db.one<{ external_id: string }>(
    `SELECT external_id FROM calendars WHERE user_id = $1 AND source = 'google' AND account_email = $2 AND is_write_target AND deleted_at IS NULL`, [userId, email]);
  if (!target) return { written: 0, failed: 0 };
  const now = d.now();
  const rows = await d.db.query<BlockRow>(
    `SELECT b.id, b.client_key, b.task_id, b.start_at, b.end_at, b.deleted_at, b.remote_id, b.remote_etag, b.remote_start, b.remote_end, b.attempts, t.title,
            (t.deleted_at IS NOT NULL) AS task_gone
       FROM time_blocks b JOIN tasks t ON t.id = b.task_id
      WHERE b.user_id = $1 AND b.remote_state = 'pending' AND (b.next_attempt_at IS NULL OR b.next_attempt_at <= $2)
      ORDER BY b.next_attempt_at NULLS FIRST, b.id LIMIT ${Math.max(1, Math.min(limit, 100))}`, [userId, now.toISOString()]);
  let written = 0, failed = 0;
  for (const b of rows) {
    try {
      await pushOne(d, client, target.external_id, b);
      written++;
    } catch (err) {
      const e = err instanceof GoogleError ? err : new GoogleError('unavailable', (err as Error).message);
      if (e.kind === 'needs_reauth') throw e;
      failed++;
      const attempts = b.attempts + 1;
      const wait = Math.max(e.retryAfterSec ?? 0, Math.min(3600, 60 * 2 ** Math.min(attempts - 1, 6)));
      await d.db.query(`UPDATE time_blocks SET attempts = $2, next_attempt_at = $3, remote_error = $4, remote_state = $5 WHERE id = $1`,
        [b.id, attempts, new Date(now.getTime() + wait * 1000).toISOString(), `Couldn’t write it to Google Calendar: ${e.message}`.slice(0, 300), attempts >= MAX_ATTEMPTS ? 'failed' : 'pending']);
      if (e.kind === 'rate_limited' || e.kind === 'unavailable') break; // Google is struggling: the rest wait for the next run
    }
  }
  return { written, failed };
}

async function pushOne(d: SyncDeps, client: GoogleClient, calendarId: string, b: BlockRow) {
  const key = b.client_key ?? `id:${b.id}`;
  const done = async (g: GEvent | null) => {
    if (!g) {
      await d.db.query(`UPDATE time_blocks SET remote_state = 'none', remote_id = NULL, remote_etag = NULL, remote_start = NULL, remote_end = NULL, remote_error = NULL, attempts = 0 WHERE id = $1`, [b.id]);
      return;
    }
    await d.db.query(`UPDATE time_blocks SET remote_state = 'synced', remote_id = $2, remote_etag = $3, remote_start = $4, remote_end = $5, remote_error = NULL, attempts = 0 WHERE id = $1`,
      [b.id, g.id, g.etag ?? null, b.start_at, b.end_at]);
  };
  // removed (or its task was): out of Google too
  if (b.deleted_at || b.task_gone) {
    if (b.remote_id) await client.deleteEvent(calendarId, b.remote_id).catch((err) => { if (!(err instanceof GoogleError && (err.kind === 'not_found' || err.kind === 'gone'))) throw err; });
    await done(null);
    return;
  }
  const base = d.config.publicUrl?.replace(/\/+$/, '');
  const body = {
    summary: b.title,
    description: `Time set aside in Ash Tasks for “${b.title}”.${base ? `\n${base}/?task=${b.task_id}` : ''}`,
    start: { dateTime: new Date(b.start_at).toISOString() }, end: { dateTime: new Date(b.end_at).toISOString() },
    transparency: 'opaque',
    extendedProperties: { private: { ashBlock: key, ashTask: String(b.task_id) } },
  };
  let remoteId = b.remote_id;
  if (!remoteId) {
    // already there (a write that timed out after Google made it, or a restore)? Use that one
    const found = await client.findByPrivate(calendarId, 'ashBlock', key);
    const live = found.find((g) => g.status !== 'cancelled');
    if (!live) { await done(await client.insertEvent(calendarId, body)); return; }
    remoteId = live.id;
    await d.db.query(`UPDATE time_blocks SET remote_id = $2, remote_etag = $3 WHERE id = $1`, [b.id, live.id, live.etag ?? null]);
    b.remote_etag = live.etag ?? null;
  }
  try {
    await done(await client.patchEvent(calendarId, remoteId, body, b.remote_etag));
  } catch (err) {
    if (!(err instanceof GoogleError)) throw err;
    if (err.kind === 'not_found' || err.kind === 'gone') { await done(await client.insertEvent(calendarId, body)); return; }
    if (err.kind !== 'precondition') throw err;
    // changed in Google since we last saw it: if Google's times are now ours, nothing to do; otherwise it's yours to settle
    const g = await client.getEvent(calendarId, remoteId);
    const gs = g.start?.dateTime ? new Date(g.start.dateTime).toISOString() : null, ge = g.end?.dateTime ? new Date(g.end.dateTime).toISOString() : null;
    if (gs && ge && Date.parse(gs) === Date.parse(b.start_at) && Date.parse(ge) === Date.parse(b.end_at)) { await done(g); return; }
    await d.db.query(`UPDATE time_blocks SET remote_state = 'conflict', remote_start = $2, remote_end = $3, remote_etag = $4, remote_error = NULL WHERE id = $1`,
      [b.id, gs, ge, g.etag ?? null]);
  }
}
