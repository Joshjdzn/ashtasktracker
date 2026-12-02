// Database-backed sessions. The cookie holds a random 256-bit token; only its
// SHA-256 is stored, so a database leak can't be replayed as a sign-in. A
// session is *partial* until the second factor passes (mfa_at is null), and a
// partial session can reach nothing but the sign-in endpoints.

import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/db';
import type { SessionInfo } from '../../shared/api';
import { conflict } from '../http';

/**
 * A trusted device ("keep me signed in") stays signed in for the account's
 * trusted_days after its last use: 90 by default, or 365 if you choose. Any
 * other session lasts UNTRUSTED_HOURS from its last use.
 */
export const TRUSTED_DAYS_DEFAULT = 90;
export const TRUSTED_DAY_CHOICES = [90, 365] as const;
export const UNTRUSTED_HOURS = 12;
export const REAUTH_MINUTES = 10;
/** A password-only (partial) session has this long to finish signing in. */
export const PARTIAL_MINUTES = 10;
/** However often it's used, a session ends this long after it began: then the password and a code again. */
export const MAX_SESSION_DAYS = 400;
export const sessionMaxAgeSeconds = (trusted: boolean, trustedDays: number) => (trusted ? trustedDays * 86_400 : UNTRUSTED_HOURS * 3_600);

export const tokenHash = (token: string) => createHash('sha256').update(token).digest();

export interface UserRow {
  id: number;
  email: string;
  display_name: string;
  role: string;
  password_hash: string;
  totp_secret_sealed: string | null;
  totp_pending_sealed: string | null;
  totp_enabled_at: string | null;
  totp_last_step: number | null;
  recovery_codes: string[];
  home_tz: string;
  current_tz: string;
  week_start: number;
  day_rollover: string; // 'HH:MM'
  trusted_days: number;
  disabled_at: string | null;
  /** how many passkeys the account has */
  passkeys: number;
}

export const USER_COLUMNS = `u.id, u.email, u.display_name, u.role, u.password_hash, u.totp_secret_sealed, u.totp_pending_sealed,
  u.totp_enabled_at, u.totp_last_step, u.recovery_codes, u.home_tz, u.current_tz, u.week_start,
  to_char(u.day_rollover, 'HH24:MI') AS day_rollover, u.trusted_days, u.disabled_at,
  (SELECT count(*)::int FROM passkeys p WHERE p.user_id = u.id) AS passkeys`;

export interface SessionRow {
  id: string;
  user_id: number;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  mfa_at: string | null;
  trusted: boolean;
  /** this browser's device cookie, hashed (server/auth/device.ts) */
  device_hash: string | null;
}

export interface SessionMeta { ip: string; userAgent: string; trusted: boolean; deviceHash: string | null }

/**
 * A new session. `complete` (both factors done, or a passkey): it lasts as long as a trusted or untrusted session;
 * otherwise it's partial, and has PARTIAL_MINUTES to finish signing in.
 */
export async function createSession(db: Db, userId: number, meta: SessionMeta, complete = false): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (user_id, token_hash, trusted, expires_at, ip, user_agent, device_hash, mfa_at)
     VALUES ($1, $2, $3, now() + CASE WHEN NOT $7 THEN make_interval(mins => ${PARTIAL_MINUTES})
                                      WHEN $3 THEN make_interval(days => (SELECT trusted_days FROM users WHERE id = $1))
                                      ELSE make_interval(hours => ${UNTRUSTED_HOURS}) END, $4, $5, $6, CASE WHEN $7 THEN now() END)`,
    [userId, tokenHash(token), meta.trusted, meta.ip, meta.userAgent, meta.deviceHash, complete],
  );
  return token;
}

/**
 * The second factor passed on a partial session: a new session (and token) takes its place, so a token someone
 * else planted before you signed in is never the one that's signed in. Returns the new token.
 */
export async function completeSignIn(db: Db, partial: SessionRow, userId: number): Promise<string> {
  return db.tx(async (t) => {
    const p = await t.one<{ trusted: boolean; ip: string; user_agent: string; device_hash: string | null }>(
      `UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING trusted, ip, user_agent, device_hash`, [partial.id, userId]);
    // two ways of finishing at once (a code and a passkey): the second is told, not given a server error
    if (!p) throw conflict('You’re already signed in on this device. Reload the page.');
    return createSession(t, userId, { trusted: p.trusted, ip: p.ip, userAgent: p.user_agent, deviceHash: p.device_hash }, true);
  });
}

/**
 * The live session and its user for a cookie token, sliding the expiry forward
 * (a trusted device: the account's trusted_days from now; otherwise 12 hours). `slid` says the
 * cookie should be re-sent so the browser keeps it as long. Null if none.
 */
export async function lookupSession(db: Db, token: string | undefined): Promise<{ session: SessionRow; user: UserRow; slid: boolean } | null> {
  if (!token || token.length > 100) return null;
  const row = await db.one<SessionRow & { u: UserRow }>(
    `SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at, s.mfa_at, s.trusted, s.device_hash, row_to_json(x) AS u
       FROM sessions s
       JOIN LATERAL (SELECT ${USER_COLUMNS} FROM users u WHERE u.id = s.user_id) x ON true
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND s.created_at > now() - make_interval(days => ${MAX_SESSION_DAYS})`,
    [tokenHash(token)],
  );
  if (!row || row.u.disabled_at) return null;
  // Slide the expiry at most once a minute, so every request doesn't write.
  let slid = false;
  if (row.mfa_at && Date.now() - Date.parse(row.last_seen_at) > 60_000) {
    await db.query(
      `UPDATE sessions SET last_seen_at = now(),
              expires_at = least(created_at + make_interval(days => ${MAX_SESSION_DAYS}),
                                 now() + CASE WHEN trusted THEN make_interval(days => $2) ELSE make_interval(hours => ${UNTRUSTED_HOURS}) END)
        WHERE id = $1`, [row.id, row.u.trusted_days]);
    slid = true;
  }
  const { u, ...session } = row;
  return { session, user: u, slid };
}

/** Change how long trusted devices stay signed in. Shortening it applies to every trusted session at once. */
export async function setTrustedDays(db: Db, userId: number, days: number): Promise<void> {
  await db.query(`UPDATE users SET trusted_days = $2 WHERE id = $1`, [userId, days]);
  await db.query(
    `UPDATE sessions SET expires_at = least(expires_at, last_seen_at + make_interval(days => $2))
      WHERE user_id = $1 AND trusted AND revoked_at IS NULL`, [userId, days]);
}

export async function markMfa(db: Db, sessionId: string): Promise<void> {
  await db.query(`UPDATE sessions SET mfa_at = now() WHERE id = $1`, [sessionId]);
}

/** Push on the devices of these sessions stops too: a signed-out phone shows nothing more on its lock screen. */
async function stopPush(db: Db, userId: number, sessionIds: string[]): Promise<void> {
  if (!sessionIds.length) return;
  await db.query(
    `UPDATE push_subscriptions SET disabled_at = now(), disabled_reason = 'signed out'
      WHERE user_id = $1 AND session_id = ANY($2::uuid[]) AND disabled_at IS NULL`, [userId, sessionIds]);
}

export async function revokeSession(db: Db, userId: number, sessionId: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
    [sessionId, userId],
  );
  await stopPush(db, userId, rows.map((r) => r.id));
  return rows.length > 0;
}

export async function revokeOtherSessions(db: Db, userId: number, keepId: string | null): Promise<number> {
  const rows = await db.query<{ id: string }>(
    `UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid) RETURNING id`,
    [userId, keepId],
  );
  await stopPush(db, userId, rows.map((r) => r.id));
  // push from sessions that ended on their own (expired) stops along with the rest
  await db.query(
    `UPDATE push_subscriptions p SET disabled_at = now(), disabled_reason = 'signed out'
      WHERE p.user_id = $1 AND p.disabled_at IS NULL AND ($2::uuid IS NULL OR p.session_id IS DISTINCT FROM $2::uuid)`, [userId, keepId]);
  return rows.length;
}

export async function listSessions(db: Db, userId: number, currentId: string): Promise<SessionInfo[]> {
  // sign-ins still waiting for a code are listed too (someone with your password shows up here)
  const rows = await db.query<{ id: string; created_at: string; last_seen_at: string; user_agent: string; ip: string; trusted: boolean; partial: boolean }>(
    `SELECT id, created_at, last_seen_at, user_agent, ip, trusted, mfa_at IS NULL AS partial FROM sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
      ORDER BY last_seen_at DESC`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, current: r.id === currentId, createdAt: r.created_at, lastSeenAt: r.last_seen_at, userAgent: r.user_agent, ip: r.ip, trusted: r.trusted, partial: r.partial }));
}
