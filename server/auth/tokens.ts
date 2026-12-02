// API tokens for things that can't sign in: an iOS Shortcut, a backup fetcher.
// "at_" + 32 random bytes, shown once; only the SHA-256 is stored. Each token
// carries scopes and is sent as "Authorization: Bearer at_…" (never a cookie, so
// cross-site requests can't use it).

import { randomBytes } from 'node:crypto';
import type { Db } from '../db/db';
import type { ApiTokenInfo, TokenScope } from '../../shared/api';
import { tokenHash } from './sessions';

/** `expiresInDays`: it stops working that many days from now (null: until it's revoked). */
export async function createToken(db: Db, userId: number, name: string, scopes: TokenScope[], expiresInDays: number | null = null): Promise<{ token: string; info: ApiTokenInfo }> {
  const token = `at_${randomBytes(32).toString('base64url')}`;
  const prefix = token.slice(0, 10);
  const row = await db.one<{ id: number; created_at: string; expires_at: string | null }>(
    `INSERT INTO api_tokens (user_id, name, prefix, token_hash, scopes, expires_at)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(days => $6::int) END) RETURNING id, created_at, expires_at`,
    [userId, name, prefix, tokenHash(token), scopes, expiresInDays],
  );
  return { token, info: { id: row!.id, name, prefix, scopes, createdAt: row!.created_at, lastUsedAt: null, expiresAt: row!.expires_at } };
}

export async function verifyToken(db: Db, token: string): Promise<{ id: number; userId: number; scopes: TokenScope[] } | null> {
  if (!token.startsWith('at_') || token.length > 100) return null;
  const row = await db.one<{ id: number; user_id: number; scopes: TokenScope[] }>(
    `UPDATE api_tokens t SET last_used_at = now()
       FROM users u
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())
        AND u.id = t.user_id AND u.disabled_at IS NULL
      RETURNING t.id, t.user_id, t.scopes`,
    [tokenHash(token)],
  );
  return row ? { id: row.id, userId: row.user_id, scopes: row.scopes } : null;
}

export async function listTokens(db: Db, userId: number): Promise<ApiTokenInfo[]> {
  const rows = await db.query<{ id: number; name: string; prefix: string; scopes: TokenScope[]; created_at: string; last_used_at: string | null; expires_at: string | null }>(
    `SELECT id, name, prefix, scopes, created_at, last_used_at, expires_at FROM api_tokens
      WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, prefix: r.prefix, scopes: r.scopes, createdAt: r.created_at, lastUsedAt: r.last_used_at, expiresAt: r.expires_at }));
}

export async function revokeToken(db: Db, userId: number, id: number): Promise<boolean> {
  const rows = await db.query(`UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`, [id, userId]);
  return rows.length > 0;
}
