// Slowing down guessing, counted from login_attempts (so a restart resets
// nothing). Every check of a password, a code (authenticator or recovery) or a
// passkey goes through `guarded`:
//
//   1. under one lock, the limits are checked and the attempt is written down
//      as a failure, so requests sent all at once are counted one by one;
//   2. the secret is checked (outside the lock: scrypt is slow);
//   3. only then is the attempt marked a success.
//
// Wrong passwords and wrong codes are counted apart, so a right password never
// clears the count of wrong codes (someone who has your password can't keep
// guessing codes by signing in again).
//
// A known device (one you've finished signing in on before, recognised by its
// device cookie) has its own allowance, so a stranger's failures can't lock
// you out of it. Everything else shares the stranger limits: per address, per
// account and across all accounts (an address can be forged; the account and
// global ceilings can't).

import type { Db } from '../db/db';
import { tooMany } from '../http';

export type AttemptKind = 'password' | 'code' | 'passkey';
export interface Attempt {
  kind: AttemptKind;
  ip: string;
  /** the email (lower case); '' when not known yet (a passkey before it's checked) */
  account: string;
  /** a known device's hash (see knownDevice); null for a stranger */
  device: string | null;
}

export const WINDOW_MIN = 15;
/** Failures allowed in the window, per bucket. */
export const LIMITS = {
  /** a known device, per kind */
  device: 10,
  /** strangers, per address (passwords and passkeys) */
  ip: 10,
  /** strangers, per account */
  account: { password: 10, code: 5, passkey: 10 },
  /** strangers' wrong codes per account in a day: an authenticator code can't be worked through */
  codesPerDay: 20,
  /** strangers, across every account */
  global: { password: 200, code: 50, passkey: 200 },
} as const;

interface Bucket { where: string; params: unknown[]; limit: number; minutes: number }

function buckets(a: Attempt): Bucket[] {
  const kind = a.kind;
  if (a.device) {
    const own = { where: `kind = $K AND device = $1`, params: [a.device], limit: LIMITS.device, minutes: WINDOW_MIN };
    // codes from a known device have a daily ceiling too (a stolen session or laptop can't work through them)
    return a.kind === 'code' ? [own, { ...own, limit: LIMITS.codesPerDay, minutes: 24 * 60 }] : [own];
  }
  const out: Bucket[] = [];
  const stranger = `kind = $K AND device IS NULL`;
  if (kind !== 'code') out.push({ where: `${stranger} AND ip = $1`, params: [a.ip], limit: LIMITS.ip, minutes: WINDOW_MIN });
  if (a.account) {
    out.push({ where: `${stranger} AND account = $1`, params: [a.account], limit: LIMITS.account[kind], minutes: WINDOW_MIN });
    if (kind === 'code') out.push({ where: `${stranger} AND account = $1`, params: [a.account], limit: LIMITS.codesPerDay, minutes: 24 * 60 });
  }
  out.push({ where: stranger, params: [], limit: LIMITS.global[kind], minutes: WINDOW_MIN });
  return out;
}

/** Throws 429 with a wait time if this attempt must wait. Failures count since the last success in the same bucket. */
async function check(db: Db, a: Attempt): Promise<void> {
  let wait = 0;
  for (const b of buckets(a)) {
    const n = b.params.length;
    const where = b.where.replace(/\$K/g, `$${n + 1}`);
    const minutes = `$${n + 2}`;
    const r = await db.one<{ n: number; first: string | null }>(
      `WITH since AS (SELECT greatest(now() - make_interval(mins => ${minutes}),
                                      coalesce((SELECT max(at) FROM login_attempts WHERE ok AND ${where}), '-infinity')) AS t)
       SELECT count(*)::int AS n, min(at) AS first FROM login_attempts, since WHERE NOT ok AND ${where} AND at > since.t`,
      [...b.params, a.kind, b.minutes]);
    if (r && r.n >= b.limit && r.first) wait = Math.max(wait, (Date.parse(r.first) + b.minutes * 60_000 - Date.now()) / 1000);
  }
  if (wait > 0) {
    const mins = Math.ceil(wait / 60);
    const when = mins >= 120 ? `${Math.ceil(mins / 60)} hours` : `${mins} minute${mins === 1 ? '' : 's'}`;
    throw tooMany(`Too many tries. Wait ${when} and try again.`, wait);
  }
}

/**
 * Check a secret under the limits: `verify` returns something truthy for a success. Its result is returned
 * (null for a failure); a 429 is thrown when this attempt must wait, before `verify` runs.
 */
export async function guarded<T>(db: Db, a: Attempt, verify: () => Promise<T | null | false | undefined>): Promise<T | null> {
  const id = await db.tx(async (t) => {
    // one at a time: the check and the record can't be split by a request arriving in between
    await t.query(`SELECT pg_advisory_xact_lock(hashtext('ash-tasks:sign-in'))`);
    await check(t, a);
    const row = await t.one<{ id: number }>(
      `INSERT INTO login_attempts (ip, account, ok, kind, device) VALUES ($1, $2, false, $3, $4) RETURNING id`, [a.ip, a.account, a.kind, a.device]);
    return row!.id;
  });
  const result = await verify();
  if (!result) return null;
  await db.query(`UPDATE login_attempts SET ok = true WHERE id = $1`, [id]);
  return result;
}

/** Wrong codes for this account in the last day, from any device (for Devices, and a notice). */
export async function codeFailures(db: Db, account: string): Promise<{ n: number; last: string | null; ips: string[] }> {
  const r = await db.one<{ n: number; last: string | null; ips: string[] | null }>(
    `SELECT count(*)::int AS n, max(at) AS last, array_agg(DISTINCT ip) AS ips FROM login_attempts
      WHERE NOT ok AND kind = 'code' AND account = $1 AND at > now() - interval '1 day'`, [account]);
  return { n: r?.n ?? 0, last: r?.last ?? null, ips: (r?.ips ?? []).filter(Boolean).slice(0, 5) };
}
