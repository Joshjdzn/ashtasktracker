// Google Calendar's API, for one connected account: the access token (kept
// fresh with the sealed refresh token), and the calls Ash Tasks makes, each
// turning Google's answers into errors the sync can act on:
//
//   NeedsReauth   the refresh token was revoked or expired: you're asked to
//                 connect again (nothing more is tried until you do)
//   RateLimited   Google said slow down (429, or 403 with a rate-limit reason)
//   Unavailable   Google or the network is having trouble (5xx, a timeout)
//   Gone          a sync token Google no longer accepts (410): sync in full
//   Precondition  someone changed it first (412, If-Match)
//   NotFound      it isn't there (404)
//
// Scopes asked for are the fewest that work: see the calendar list, read
// events, and manage only the calendars this app makes (its "Ash Tasks"
// calendar). Nothing here can change any other calendar or event.

import type { GoogleConfig } from '../config';
import type { Db } from '../db/db';
import type { Sealer } from '../crypto/seal';

export const SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.app.created',
] as const;

export class GoogleError extends Error {
  constructor(public kind: 'needs_reauth' | 'rate_limited' | 'unavailable' | 'gone' | 'precondition' | 'not_found' | 'refused', message: string, public retryAfterSec: number | null = null) {
    super(message);
  }
}

export interface GoogleAccount { id: number; userId: number; email: string; accessToken: string | null; accessExpiresAt: string | null; refreshToken: string | null; scopes: string[] }

export async function loadAccount(db: Db, seal: Sealer, id: number): Promise<GoogleAccount | null> {
  const r = await db.one<{ id: number; user_id: number; account_email: string; access_token_sealed: string | null; access_expires_at: string | null; refresh_token_sealed: string | null; scopes: string[] }>(
    `SELECT id, user_id, account_email, access_token_sealed, access_expires_at, refresh_token_sealed, scopes FROM calendar_accounts WHERE id = $1`, [id]);
  if (!r) return null;
  return {
    id: Number(r.id), userId: Number(r.user_id), email: r.account_email, accessToken: r.access_token_sealed ? seal.unseal(r.access_token_sealed) : null,
    accessExpiresAt: r.access_expires_at, refreshToken: r.refresh_token_sealed ? seal.unseal(r.refresh_token_sealed) : null, scopes: r.scopes,
  };
}

/** A Google API error's reason, when it says one (rateLimitExceeded, …). */
async function reason(res: Response): Promise<{ reason: string | null; message: string }> {
  const text = await res.text().catch(() => '');
  try {
    const j = JSON.parse(text) as { error?: { errors?: { reason?: string }[]; message?: string; status?: string } | string; error_description?: string };
    if (typeof j.error === 'string') return { reason: j.error, message: j.error_description ?? j.error };
    return { reason: j.error?.errors?.[0]?.reason ?? j.error?.status ?? null, message: j.error?.message ?? `Google answered ${res.status}` };
  } catch { return { reason: null, message: `Google answered ${res.status}` }; }
}

/** Turn a failed answer into the error the sync acts on. */
async function failure(res: Response): Promise<GoogleError> {
  const r = await reason(res);
  const retry = Number(res.headers.get('retry-after')) || null;
  if (res.status === 401) return new GoogleError('needs_reauth', 'Google no longer accepts Ash Tasks’ access.');
  if (res.status === 429 || (res.status === 403 && /rate|quota/i.test(r.reason ?? ''))) return new GoogleError('rate_limited', 'Google asked Ash Tasks to slow down.', retry);
  if (res.status >= 500) return new GoogleError('unavailable', `Google isn’t answering properly (${res.status}).`, retry);
  if (res.status === 410) return new GoogleError('gone', 'Google needs a full sync.');
  if (res.status === 412) return new GoogleError('precondition', 'It was changed in Google first.');
  if (res.status === 404) return new GoogleError('not_found', 'It isn’t in Google any more.');
  return new GoogleError('refused', `Google refused: ${r.message}`.slice(0, 300));
}

export class GoogleClient {
  constructor(private db: Db, private g: GoogleConfig, private seal: Sealer, public account: GoogleAccount, private fetchImpl: typeof fetch, private now: () => Date) {}

  private async token(force = false): Promise<string> {
    const a = this.account;
    if (!force && a.accessToken && a.accessExpiresAt && Date.parse(a.accessExpiresAt) > this.now().getTime() + 60_000) return a.accessToken;
    if (!a.refreshToken) throw new GoogleError('needs_reauth', 'Ash Tasks has no way to reach Google for this account any more.');
    let res: Response;
    try {
      res = await this.fetchImpl(this.g.tokenUrl, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: a.refreshToken, client_id: this.g.clientId, client_secret: this.g.clientSecret }).toString(),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) { throw new GoogleError('unavailable', `Google couldn’t be reached (${(err as Error).message}).`); }
    if (!res.ok) {
      const r = await reason(res);
      if (res.status === 400 && /invalid_grant/.test(r.reason ?? '')) throw new GoogleError('needs_reauth', 'Google’s access for Ash Tasks was revoked or expired.');
      throw res.status >= 500 ? new GoogleError('unavailable', `Google’s sign-in isn’t answering (${res.status}).`) : new GoogleError('refused', `Google refused to refresh access: ${r.message}`);
    }
    const j = await res.json() as { access_token: string; expires_in: number; refresh_token?: string; scope?: string };
    a.accessToken = j.access_token;
    a.accessExpiresAt = new Date(this.now().getTime() + j.expires_in * 1000).toISOString();
    if (j.refresh_token) a.refreshToken = j.refresh_token;
    await this.db.query(`UPDATE calendar_accounts SET access_token_sealed = $2, access_expires_at = $3, refresh_token_sealed = $4 WHERE id = $1`,
      [a.id, this.seal.seal(a.accessToken), a.accessExpiresAt, this.seal.seal(a.refreshToken)]);
    return a.accessToken;
  }

  /** One call: JSON in and out, a fresh token once on 401, Google's failures as GoogleErrors. */
  async call<T>(method: string, path: string, opts: { query?: Record<string, string | undefined>; body?: unknown; ifMatch?: string | null } = {}): Promise<T> {
    const q = new URLSearchParams(Object.entries(opts.query ?? {}).filter((e): e is [string, string] => e[1] !== undefined)).toString();
    const url = `${this.g.apiBase}${path}${q ? `?${q}` : ''}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers: Record<string, string> = { authorization: `Bearer ${await this.token(attempt > 0)}` };
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      if (opts.ifMatch) headers['if-match'] = opts.ifMatch;
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(30_000) });
      } catch (err) { throw new GoogleError('unavailable', `Google couldn’t be reached (${(err as Error).message}).`); }
      if (res.status === 401 && attempt === 0) continue;
      if (!res.ok) throw await failure(res);
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as T;
    }
    throw new GoogleError('needs_reauth', 'Google no longer accepts Ash Tasks’ access.');
  }

  listCalendars() { return this.pages<GCalendar>('/users/me/calendarList', { maxResults: '250', showHidden: 'true' }); }
  insertCalendar(summary: string, description: string, timeZone: string) { return this.call<GCalendar>('POST', '/calendars', { body: { summary, description, timeZone } }); }
  /** One page of a calendar's events (the series, not their repeats): a full listing, or the changes since a sync token. */
  listEvents(calendarId: string, o: { syncToken?: string | null; pageToken?: string | null }) {
    return this.call<GEventList>('GET', `/calendars/${encodeURIComponent(calendarId)}/events`, {
      query: { maxResults: '250', singleEvents: 'false', showDeleted: o.syncToken ? undefined : 'true', syncToken: o.syncToken ?? undefined, pageToken: o.pageToken ?? undefined },
    });
  }
  /** A recurring event's repeats in a window, as Google expands them (moved, edited and cancelled ones included). */
  instances(calendarId: string, eventId: string, timeMin: string, timeMax: string) {
    return this.pages<GEvent>(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}/instances`, { timeMin, timeMax, showDeleted: 'true', maxResults: '2500' });
  }
  getEvent(calendarId: string, eventId: string) { return this.call<GEvent>('GET', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`); }
  /** Ash Tasks' own events (time blocks) found by the private property it wrote. */
  findByPrivate(calendarId: string, key: string, value: string) {
    return this.pages<GEvent>(`/calendars/${encodeURIComponent(calendarId)}/events`, { privateExtendedProperty: `${key}=${value}`, showDeleted: 'false', maxResults: '50' });
  }
  insertEvent(calendarId: string, body: unknown) { return this.call<GEvent>('POST', `/calendars/${encodeURIComponent(calendarId)}/events`, { body }); }
  patchEvent(calendarId: string, eventId: string, body: unknown, etag: string | null) {
    return this.call<GEvent>('PATCH', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { body, ifMatch: etag });
  }
  deleteEvent(calendarId: string, eventId: string) { return this.call<void>('DELETE', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`); }
  watch(calendarId: string, channel: { id: string; token: string; address: string }) {
    return this.call<{ id: string; resourceId: string; expiration?: string }>('POST', `/calendars/${encodeURIComponent(calendarId)}/events/watch`, { body: { ...channel, type: 'web_hook' } });
  }
  stopChannel(id: string, resourceId: string) { return this.call<void>('POST', '/channels/stop', { body: { id, resourceId } }); }

  private async pages<T>(path: string, query: Record<string, string>): Promise<T[]> {
    const out: T[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < 200; i++) {
      const r = await this.call<{ items?: T[]; nextPageToken?: string }>('GET', path, { query: { ...query, pageToken } });
      out.push(...(r.items ?? []));
      if (!r.nextPageToken) return out;
      pageToken = r.nextPageToken;
    }
    return out;
  }
}

// ── what Google sends (the parts Ash Tasks reads) ──

export interface GCalendar { id: string; summary: string; summaryOverride?: string; description?: string; timeZone?: string; backgroundColor?: string; accessRole?: string; primary?: boolean; deleted?: boolean }
export interface GTime { dateTime?: string; date?: string; timeZone?: string }
export interface GEvent {
  id: string; status?: 'confirmed' | 'tentative' | 'cancelled'; etag?: string; summary?: string; description?: string; location?: string; htmlLink?: string;
  start?: GTime; end?: GTime; recurrence?: string[]; recurringEventId?: string; originalStartTime?: GTime; iCalUID?: string; transparency?: 'opaque' | 'transparent';
  updated?: string; extendedProperties?: { private?: Record<string, string> };
}
export interface GEventList { items?: GEvent[]; nextPageToken?: string; nextSyncToken?: string; timeZone?: string }

/** Revoke a token (disconnecting). Best effort: it's gone here either way. */
export async function revoke(g: GoogleConfig, token: string, fetchImpl: typeof fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(g.revokeUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString(), signal: AbortSignal.timeout(15_000) });
    return res.ok;
  } catch { return false; }
}
