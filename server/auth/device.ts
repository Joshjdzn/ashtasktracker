// The device cookie: a random token this browser keeps for 400 days (the most
// browsers allow), separate from the session. Once a sign-in on it is complete
// (sessions.device_hash), the device is *known*: its failed attempts count in
// its own allowance (server/auth/throttle.ts), so a stranger guessing your
// password elsewhere can't lock you out here. A lockdown forgets every device
// but the one it's run from. Only its hash is stored.

import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/db';

const NAME = 'ash_tasks_device';
const SECURE_NAME = '__Host-ash_tasks_device';
const MAX_AGE = 400 * 86_400;

export const deviceHash = (token: string) => createHash('sha256').update(`device:${token}`).digest('hex');

/** This browser's device token (made now if it has none, and set on the reply). */
export function deviceOf(req: FastifyRequest, reply: FastifyReply, secure: boolean): { hash: string } {
  const name = secure ? SECURE_NAME : NAME;
  let token = req.cookies[name];
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    token = randomBytes(32).toString('base64url');
    void reply.setCookie(name, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: MAX_AGE });
  }
  return { hash: deviceHash(token) };
}

/** The device's hash if you've finished signing in on it before; null for a device you haven't. */
export async function knownDevice(db: Db, userId: number | undefined, hash: string): Promise<string | null> {
  if (!userId) return null;
  const row = await db.one(`SELECT 1 FROM sessions WHERE user_id = $1 AND device_hash = $2 AND mfa_at IS NOT NULL LIMIT 1`, [userId, hash]);
  return row ? hash : null;
}

/** The device's hash if anyone has finished signing in on it (before the account is known: signing in with a passkey). */
export async function knownDeviceAny(db: Db, hash: string): Promise<string | null> {
  const row = await db.one(`SELECT 1 FROM sessions WHERE device_hash = $1 AND mfa_at IS NOT NULL LIMIT 1`, [hash]);
  return row ? hash : null;
}
