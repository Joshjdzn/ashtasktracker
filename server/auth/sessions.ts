// Database-backed sessions. The cookie holds a random 256-bit token; only its
// SHA-256 is stored, so a database leak can't be replayed as a sign-in. A
// session is *partial* until the second factor passes (mfa_at is null), and a
// partial session can reach nothing but the sign-in endpoints.

import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/db';
import type { SessionInfo } from '../../shared/api';

export const SESSION_DAYS = 30;
export const REAUTH_MINUTES = 10;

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
  disabled_at: string | null;
}

export const USER_COLUMNS = `u.id, u.email, u.display_name, u.role, u.password_hash, u.totp_secret_sealed, u.totp_pending_sealed,
  u.totp_enabled_at, u.totp_last_step, u.recovery_codes, u.home_tz, u.current_tz, u.week_start,
  to_char(u.day_rollover, 'HH24:MI') AS day_rollover, u.disabled_at`;

export interface SessionRow {
  id: string;
  user_id: number;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  mfa_at: string | null;
}

export async function createSession(db: Db, userId: number, meta: { ip: string; userAgent: string }): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, ip, user_agent)
     VALUES ($1, $2, now() + make_interval(days => $3), $4, $5)`,
    [userId, tokenHash(token), SESSION_DAYS, meta.ip, meta.userAgent],
  );
  return token;
}

/** The live session and its user for a cookie token, sliding the expiry forward; null if none. */
export async function lookupSession(db: Db, token: string | undefined): Promise<{ session: SessionRow; user: UserRow } | null> {
  if (!token || token.length > 100) return null;
  const row = await db.one<SessionRow & { u: UserRow }>(
    `SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at, s.mfa_at, row_to_json(x) AS u
       FROM sessions s
       JOIN LATERAL (SELECT ${USER_COLUMNS} FROM users u WHERE u.id = s.user_id) x ON true
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [tokenHash(token)],
  );
  if (!row || row.u.disabled_at) return null;
  // Slide the expiry at most once a minute, so every request doesn't write.
  if (Date.now() - Date.parse(row.last_seen_at) > 60_000) {
    await db.query(
      `UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(days => $2) WHERE id = $1`,
      [row.id, SESSION_DAYS],
    );
  }
  const { u, ...session } = row;
  return { session, user: u };
}

export async function markMfa(db: Db, sessionId: string): Promise<void> {
  await db.query(`UPDATE sessions SET mfa_at = now() WHERE id = $1`, [sessionId]);
}

export async function revokeSession(db: Db, userId: number, sessionId: string): Promise<boolean> {
  const rows = await db.query(
    `UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
    [sessionId, userId],
  );
  return rows.length > 0;
}

export async function revokeOtherSessions(db: Db, userId: number, keepId: string | null): Promise<number> {
  const rows = await db.query(
    `UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid) RETURNING id`,
    [userId, keepId],
  );
  return rows.length;
}

export async function listSessions(db: Db, userId: number, currentId: string): Promise<SessionInfo[]> {
  const rows = await db.query<{ id: string; created_at: string; last_seen_at: string; user_agent: string; ip: string }>(
    `SELECT id, created_at, last_seen_at, user_agent, ip FROM sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND mfa_at IS NOT NULL
      ORDER BY last_seen_at DESC`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, current: r.id === currentId, createdAt: r.created_at, lastSeenAt: r.last_seen_at, userAgent: r.user_agent, ip: r.ip }));
}
